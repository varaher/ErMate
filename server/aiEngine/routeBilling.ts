/**
 * server/aiEngine/routeBilling.ts
 *
 * Coordinated execution + durable idempotent credit billing bridge for
 * Phase 2 Clinical AI Engine route handlers.
 *
 * Prevents double-charging between Express `meterCredits` middleware and
 * `chargeCreditsIdempotently`, resolves authenticated workspace boundaries
 * server-side, and guarantees <= 1 deduction per verified chargeable success
 * (and 0 on incomplete/rejected/failed/exempt requests).
 */

import { randomUUID } from "node:crypto";
import type { Response } from "express";
import { CREDIT_COSTS, type CreditAction } from "../../src/lib/pricing.ts";
import type { AuthRequest } from "../../src/middleware/auth.ts";
import { chargeCreditsIdempotently, type IdempotentChargeResult } from "./billing.ts";
import { executeClinicalAiTask, type EngineOptions } from "./engine.ts";
import { resolveSectionExecutionConfig, type ClinicalAiWorkflowSection } from "./featureGates.ts";
import type {
  ClinicalAiContext,
  ClinicalAiRequest,
  ClinicalAiResponse,
  ClinicalAiTaskId,
} from "./types.ts";

export interface RouteExecutionParams<T = any> {
  req: AuthRequest;
  res: Response;
  db: any;
  section: ClinicalAiWorkflowSection;
  taskId: ClinicalAiTaskId;
  action?: CreditAction;
  sourceText: string;
  systemPrompt?: string;
  buildPrompt?: ClinicalAiRequest["buildPrompt"];
  hasImageInput?: boolean;
  context?: Omit<ClinicalAiContext, "uid" | "workspaceId" | "requestId">;
  engineOptions?: EngineOptions;
  skipUsageLogging?: boolean;
}

export interface RouteExecutionResult<T = any> {
  aiRes: ClinicalAiResponse<T>;
  billingResult: IdempotentChargeResult | null;
  requestId: string;
  workspaceId: string | null;
  creditExempt: boolean;
  workspaceConflict: boolean;
}

export function extractStableRequestId(req: AuthRequest): string {
  const hdr = req.headers?.["x-idempotency-key"];
  const rawHdr = Array.isArray(hdr) ? hdr[0] : hdr;
  if (typeof rawHdr === "string") {
    const clean = rawHdr.trim().replace(/[^a-zA-Z0-9._:-]/g, "").slice(0, 128);
    if (clean) return clean;
  }
  const rawBody = req.body?.requestId;
  if (typeof rawBody === "string") {
    const clean = rawBody.trim().replace(/[^a-zA-Z0-9._:-]/g, "").slice(0, 128);
    if (clean) return clean;
  }
  return randomUUID();
}

/**
 * Resolves the authenticated user's authoritative workspace from server-side
 * membership (`team_members/{uid}`) or verified token claim, NEVER trusting an
 * unverified client workspace ID.
 */
export async function resolveServerWorkspaceId(db: any, req: AuthRequest): Promise<string | null> {
  const uid = String(req.user?.uid || "").trim();
  const tokenHospital = typeof req.user?.hospitalId === "string" && req.user.hospitalId.trim()
    ? req.user.hospitalId.trim()
    : null;
  if (!uid || !db) return tokenHospital;

  try {
    const memberSnap = await db.collection("team_members").doc(uid).get();
    if (memberSnap?.exists) {
      const m = memberSnap.data() || {};
      const st = String(m.status || "").trim().toLowerCase();
      if ((st === "active" || st === "active (joined)") && m.membershipVerified === true) {
        const ws = String(m.hospitalId || m.teamId || "").trim();
        if (ws) return ws;
      }
    }
  } catch {
    // Fail safe to token claim / null ("individual")
  }
  return tokenHospital;
}

export async function executeMeteredClinicalTask<T = any>(
  params: RouteExecutionParams<T>
): Promise<RouteExecutionResult<T>> {
  const { req, res, db, section, taskId } = params;
  const locals: Record<string, any> =
    (res as any).locals && typeof (res as any).locals === "object"
      ? (res as any).locals
      : ((res as any).locals = {});

  // Prevent meterCredits middleware from also running deductCredits on res.on("finish")
  locals.aiEngineBillingHandled = true;

  const uid = String(req.user?.uid || "").trim();
  const requestId = extractStableRequestId(req);
  const workspaceId = await resolveServerWorkspaceId(db, req);
  const caseWorkspaceId = params.context?.caseWorkspaceId
    ? String(params.context.caseWorkspaceId).trim()
    : null;

  // Enforce strict server workspace isolation if both actor workspace & case workspace exist
  if (workspaceId && caseWorkspaceId && workspaceId !== caseWorkspaceId) {
    const cfg = resolveSectionExecutionConfig(section, taskId);
    const blockedRes: ClinicalAiResponse<T> = {
      ok: false,
      taskId,
      mode: cfg.mode,
      verificationStatus: "policy_blocked",
      requiresClinicianReview: true,
      sourceCorrections: [],
      deidentifiedSource: "",
      promptDigestSha256: "",
      phiStrippedCount: 0,
      attempts: [],
      fallbackUsed: false,
      totalLatencyMs: 0,
      totalCostInr: 0,
      validationWarnings: [],
      billing: {
        chargeable: false,
        reason: "policy_blocked",
        commitToken: randomUUID(),
        committed: false,
        uid: uid || null,
        workspaceId,
        taskId,
        requestId,
      },
      safeError: {
        code: "POLICY_BLOCKED",
        message: "Target case belongs to a different workspace and cannot be processed.",
      },
    };
    return {
      aiRes: blockedRes,
      billingResult: null,
      requestId,
      workspaceId,
      creditExempt: locals.creditCheckStatus === "free",
      workspaceConflict: true,
    };
  }

  const cfg = resolveSectionExecutionConfig(section, taskId);
  const mergedContext: ClinicalAiContext = {
    ...(params.context || {}),
    uid: uid || null,
    workspaceId,
    caseWorkspaceId,
    requestId,
  };

  const aiRes = await executeClinicalAiTask<T>(
    {
      taskId,
      sourceText: params.sourceText,
      systemPrompt: params.systemPrompt,
      buildPrompt: params.buildPrompt,
      hasImageInput: params.hasImageInput,
      mode: cfg.mode,
      overrideModelLadder: cfg.overrideModelLadder,
      context: mergedContext,
      skipUsageLogging: params.skipUsageLogging,
    },
    params.engineOptions
  );

  const action = params.action;
  const cost = action ? CREDIT_COSTS[action] : 0;
  const creditExempt = !action || cost <= 0 || locals.creditCheckStatus === "free";

  let billingResult: IdempotentChargeResult | null = null;
  if (
    !creditExempt &&
    db &&
    uid &&
    action &&
    cost > 0 &&
    aiRes.ok &&
    aiRes.verificationStatus === "verified_ai_success" &&
    aiRes.billing.chargeable &&
    aiRes.billing.reason === "verified_ai_success"
  ) {
    billingResult = await chargeCreditsIdempotently(db, {
      uid,
      workspaceId,
      taskId,
      requestId,
      action,
      cost,
      receipt: aiRes.billing,
    });
  }

  return {
    aiRes,
    billingResult,
    requestId,
    workspaceId,
    creditExempt,
    workspaceConflict: false,
  };
}
