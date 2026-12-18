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
import {
  buildBillingIdempotencyKey,
  chargeCreditsIdempotently,
  claimExecutionIdempotency,
  computeBillingPayloadHash,
  finalizeExecutionIdempotency,
  type IdempotentChargeResult,
} from "./billing.ts";
import { executeClinicalAiTask, type EngineOptions } from "./engine.ts";
import { resolveSectionExecutionConfig, type ClinicalAiWorkflowSection } from "./featureGates.ts";
import type {
  AdapterErrorCode,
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

interface InFlightEntry {
  payloadHash: string;
  promise: Promise<RouteExecutionResult<any>>;
}

interface CompletedReplayEntry {
  payloadHash: string;
  result: RouteExecutionResult<any>;
  cachedAt: number;
}

const DB_SENTINEL = {};
const inFlightByDb = new WeakMap<object, Map<string, InFlightEntry>>();
const completedByDb = new WeakMap<object, Map<string, CompletedReplayEntry>>();
const REPLAY_TTL_MS = 30 * 60_000;
const MAX_REPLAY_ENTRIES = 500;

function getDbScopeMaps(db: any): {
  inFlight: Map<string, InFlightEntry>;
  completed: Map<string, CompletedReplayEntry>;
} {
  const key = db && typeof db === "object" ? (db as object) : DB_SENTINEL;
  let inFlight = inFlightByDb.get(key);
  if (!inFlight) {
    inFlight = new Map();
    inFlightByDb.set(key, inFlight);
  }
  let completed = completedByDb.get(key);
  if (!completed) {
    completed = new Map();
    completedByDb.set(key, completed);
  }
  return { inFlight, completed };
}

function storeCompletedReplay(
  completed: Map<string, CompletedReplayEntry>,
  idempotencyKey: string,
  payloadHash: string,
  result: RouteExecutionResult<any>
) {
  if (completed.size >= MAX_REPLAY_ENTRIES) {
    const oldestKey = completed.keys().next().value;
    if (oldestKey) completed.delete(oldestKey);
  }
  completed.set(idempotencyKey, {
    payloadHash,
    result,
    cachedAt: Date.now(),
  });
}

function buildBlockedResponse<T>(params: {
  section: ClinicalAiWorkflowSection;
  taskId: ClinicalAiTaskId;
  uid: string;
  workspaceId: string | null;
  requestId: string;
  idempotencyKey?: string;
  code: AdapterErrorCode;
  message: string;
}): ClinicalAiResponse<T> {
  const cfg = resolveSectionExecutionConfig(params.section, params.taskId);
  return {
    ok: false,
    taskId: params.taskId,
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
      uid: params.uid || null,
      workspaceId: params.workspaceId,
      taskId: params.taskId,
      requestId: params.requestId,
      ...(params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : {}),
    },
    safeError: {
      code: params.code,
      message: params.message,
    },
  };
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
  const tokenHospital =
    typeof req.user?.hospitalId === "string" && req.user.hospitalId.trim()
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
      return null;
    }
  } catch {
    // Fail safe to token claim / null ("individual")
  }
  return tokenHospital;
}

export interface RecoveryStoreEntry<T = any> {
  payloadHash: string;
  value: T;
  cachedAt: number;
}

export interface ExecutionIdempotencyResult<T> {
  status: "executed" | "replayed" | "conflict" | "already_completed";
  code?: "IDEMPOTENCY_CONFLICT" | "REQUEST_IN_PROGRESS" | "ALREADY_COMPLETED";
  message?: string;
  duplicate: boolean;
  idempotencyKey: string;
  balanceAfter?: number;
  resultRecovered?: boolean;
  recoveryMode?: "recovered_from_store" | "reconcile_without_recharge";
  chargeProtection?: "no_additional_credit_charged";
  resultDigest?: string;
  completedAt?: string;
  persistedCaseId?: string;
  value?: T;
}

const genericInFlightByDb = new WeakMap<object, Map<string, { payloadHash: string; promise: Promise<ExecutionIdempotencyResult<any>> }>>();
const genericCompletedByDb = new WeakMap<object, Map<string, { payloadHash: string; value: any; cachedAt: number }>>();

function getGenericDbScopeMaps(db: any) {
  const key = db && typeof db === "object" ? (db as object) : DB_SENTINEL;
  let inFlight = genericInFlightByDb.get(key);
  if (!inFlight) {
    inFlight = new Map();
    genericInFlightByDb.set(key, inFlight);
  }
  let completed = genericCompletedByDb.get(key);
  if (!completed) {
    completed = new Map();
    genericCompletedByDb.set(key, completed);
  }
  return { inFlight, completed };
}

/**
 * Shared pre-execution idempotency coordinator for non-`executeMeteredClinicalTask`
 * endpoints (e.g., full `/api/scribe-chat` turn and approved Handover vision OCR).
 * Reuses `buildBillingIdempotencyKey`, `claimExecutionIdempotency`, and
 * `finalizeExecutionIdempotency` so duplicate concurrency, payload mismatches, and
 * cold-cache restart replays behave identically across every AI route.
 */
export async function withExecutionIdempotency<T>(params: {
  db: any;
  uid: string;
  workspaceId?: string | null;
  taskId: ClinicalAiTaskId;
  requestId: string;
  action?: string;
  payloadHash: string;
  persistedCaseId?: string;
  /** Optional shared cross-worker recovery cache (in-memory LRU by default per DB instance). */
  recoveryStore?: Map<string, RecoveryStoreEntry<T>>;
  execute: () => Promise<{
    value: T;
    shouldComplete: boolean;
    finalizeCost?: number;
  }>;
}): Promise<ExecutionIdempotencyResult<T>> {
  const { db, uid, workspaceId, taskId, requestId, action, payloadHash, persistedCaseId, recoveryStore, execute } = params;
  const idempotencyKey = buildBillingIdempotencyKey({ uid, workspaceId, taskId, requestId });
  const { inFlight, completed: localCompleted } = getGenericDbScopeMaps(db);
  const completed = recoveryStore || localCompleted;

  const existingFlight = inFlight.get(idempotencyKey);
  if (existingFlight) {
    if (existingFlight.payloadHash !== payloadHash) {
      return {
        status: "conflict",
        code: "IDEMPOTENCY_CONFLICT",
        message: "This request identifier is already in use for different clinical input.",
        duplicate: false,
        idempotencyKey,
      };
    }
    const shared = await existingFlight.promise;
    return {
      ...shared,
      status: shared.status === "executed" ? "replayed" : shared.status,
      duplicate: true,
    };
  }

  const runPromise = (async (): Promise<ExecutionIdempotencyResult<T>> => {
    try {
      const cached = completed.get(idempotencyKey);
      if (cached && Date.now() - cached.cachedAt < REPLAY_TTL_MS) {
        if (cached.payloadHash !== payloadHash) {
          return {
            status: "conflict",
            code: "IDEMPOTENCY_CONFLICT",
            message: "This request identifier was already used with different clinical input.",
            duplicate: false,
            idempotencyKey,
          };
        }
        return {
          status: "replayed",
          duplicate: true,
          idempotencyKey,
          resultRecovered: true,
          recoveryMode: "recovered_from_store",
          chargeProtection: "no_additional_credit_charged",
          value: cached.value,
        };
      }

      const claim = await claimExecutionIdempotency(db, {
        uid,
        workspaceId,
        taskId,
        requestId,
        action,
        payloadHash,
      });

      if (claim.status === "conflict") {
        const code = claim.reason === "payload_mismatch" ? "IDEMPOTENCY_CONFLICT" : "REQUEST_IN_PROGRESS";
        const message =
          claim.reason === "payload_mismatch"
            ? "This request identifier was already used with different clinical input."
            : "A duplicate clinical request with this identifier is currently in progress.";
        return { status: "conflict", code, message, duplicate: false, idempotencyKey };
      }

      if (claim.status === "completed") {
        return {
          status: "already_completed",
          code: "ALREADY_COMPLETED",
          message: "This operation has already completed; no additional credits were charged.",
          duplicate: true,
          idempotencyKey,
          balanceAfter: claim.balanceAfter,
          resultRecovered: false,
          recoveryMode: "reconcile_without_recharge",
          chargeProtection: "no_additional_credit_charged",
          resultDigest: claim.resultDigest,
          completedAt: claim.completedAt,
          persistedCaseId: claim.persistedCaseId,
        };
      }

      const outcome = await execute();
      if (outcome.shouldComplete) {
        const resultDigest = computeBillingPayloadHash(outcome.value ?? null);
        await finalizeExecutionIdempotency(db, {
          uid,
          workspaceId,
          taskId,
          requestId,
          action,
          payloadHash,
          status: "completed",
          cost: outcome.finalizeCost ?? 0,
          resultDigest,
          persistedCaseId,
        }).catch(() => undefined);
        if (completed.size >= MAX_REPLAY_ENTRIES) {
          const oldest = completed.keys().next().value;
          if (oldest) completed.delete(oldest);
        }
        completed.set(idempotencyKey, { payloadHash, value: outcome.value, cachedAt: Date.now() });
      } else {
        await finalizeExecutionIdempotency(db, {
          uid,
          workspaceId,
          taskId,
          requestId,
          action,
          payloadHash,
          status: "failed_released",
          cost: 0,
        }).catch(() => undefined);
      }

      return {
        status: "executed",
        duplicate: false,
        idempotencyKey,
        value: outcome.value,
      };
    } catch (err) {
      await finalizeExecutionIdempotency(db, {
        uid,
        workspaceId,
        taskId,
        requestId,
        action,
        payloadHash,
        status: "failed_released",
        cost: 0,
      }).catch(() => undefined);
      throw err;
    } finally {
      inFlight.delete(idempotencyKey);
    }
  })();

  inFlight.set(idempotencyKey, { payloadHash, promise: runPromise });
  return runPromise;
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
  const isExemptReq = !params.action || (CREDIT_COSTS[params.action] || 0) <= 0 || locals.creditCheckStatus === "free";

  // Enforce strict server workspace isolation if both actor workspace & case workspace exist
  if (workspaceId && caseWorkspaceId && workspaceId !== caseWorkspaceId) {
    const blockedRes = buildBlockedResponse<T>({
      section,
      taskId,
      uid,
      workspaceId,
      requestId,
      code: "POLICY_BLOCKED",
      message: "Target case belongs to a different workspace and cannot be processed.",
    });
    return {
      aiRes: blockedRes,
      billingResult: null,
      requestId,
      workspaceId,
      creditExempt: isExemptReq,
      workspaceConflict: true,
    };
  }

  const idempotencyKey = buildBillingIdempotencyKey({
    uid,
    workspaceId,
    taskId,
    requestId,
  });
  const reqBody = req.body && typeof req.body === "object" ? req.body : {};
  const caseIdForHash =
    typeof reqBody.caseId === "string" && reqBody.caseId.trim()
      ? reqBody.caseId.trim()
      : typeof reqBody.inUseCaseId === "string" && reqBody.inUseCaseId.trim()
      ? reqBody.inUseCaseId.trim()
      : typeof reqBody.focusCaseId === "string" && reqBody.focusCaseId.trim()
      ? reqBody.focusCaseId.trim()
      : null;
  const caseRevisionForHash =
    reqBody.expectedCaseRevision !== undefined && reqBody.expectedCaseRevision !== null
      ? String(reqBody.expectedCaseRevision).trim()
      : reqBody.caseRevision !== undefined && reqBody.caseRevision !== null
      ? String(reqBody.caseRevision).trim()
      : null;

  const payloadHash = computeBillingPayloadHash({
    section,
    taskId,
    action: params.action || null,
    sourceText: params.sourceText,
    hasImageInput: Boolean(params.hasImageInput),
    caseWorkspaceId: caseWorkspaceId || null,
    caseId: caseIdForHash,
    caseRevision: caseRevisionForHash,
  });

  const { inFlight, completed } = getDbScopeMaps(db);

  // Coalesce concurrent requests sharing the same idempotencyKey BEFORE any await
  const existingFlight = inFlight.get(idempotencyKey);
  if (existingFlight) {
    if (existingFlight.payloadHash !== payloadHash) {
      return {
        aiRes: buildBlockedResponse<T>({
          section,
          taskId,
          uid,
          workspaceId,
          requestId,
          idempotencyKey,
          code: "IDEMPOTENCY_CONFLICT",
          message: "This request identifier is already in use for different clinical input.",
        }),
        billingResult: null,
        requestId,
        workspaceId,
        creditExempt: isExemptReq,
        workspaceConflict: false,
      };
    }
    const shared = await existingFlight.promise;
    return {
      ...shared,
      billingResult: shared.billingResult
        ? { ...shared.billingResult, duplicate: true, charged: 0 }
        : null,
    };
  }

  const runPromise = (async (): Promise<RouteExecutionResult<T>> => {
    try {
      const cached = completed.get(idempotencyKey);
      if (cached && Date.now() - cached.cachedAt < REPLAY_TTL_MS) {
        if (cached.payloadHash !== payloadHash) {
          return {
            aiRes: buildBlockedResponse<T>({
              section,
              taskId,
              uid,
              workspaceId,
              requestId,
              idempotencyKey,
              code: "IDEMPOTENCY_CONFLICT",
              message: "This request identifier was already used with different clinical input.",
            }),
            billingResult: null,
            requestId,
            workspaceId,
            creditExempt: isExemptReq,
            workspaceConflict: false,
          };
        }
        return {
          ...cached.result,
          billingResult: cached.result.billingResult
            ? { ...cached.result.billingResult, duplicate: true, charged: 0 }
            : { charged: 0, duplicate: true, idempotencyKey },
        };
      }

      // Claim durable in_progress lock in Firestore
      const claim = await claimExecutionIdempotency(db, {
        uid,
        workspaceId,
        taskId,
        requestId,
        action: params.action,
        payloadHash,
      });

      if (claim.status === "conflict") {
        const code = claim.reason === "payload_mismatch" ? "IDEMPOTENCY_CONFLICT" : "REQUEST_IN_PROGRESS";
        const message =
          claim.reason === "payload_mismatch"
            ? "This request identifier was already used with different clinical input."
            : "A duplicate clinical request with this identifier is currently in progress.";
        return {
          aiRes: buildBlockedResponse<T>({
            section,
            taskId,
            uid,
            workspaceId,
            requestId,
            idempotencyKey,
            code,
            message,
          }),
          billingResult: null,
          requestId,
          workspaceId,
          creditExempt: isExemptReq,
          workspaceConflict: false,
        };
      }

      if (claim.status === "completed") {
        // Completed in another worker or prior to server restart (zero PHI stored in Firestore).
        // Never re-run provider or re-charge; report explicit already-completed status.
        return {
          aiRes: buildBlockedResponse<T>({
            section,
            taskId,
            uid,
            workspaceId,
            requestId,
            idempotencyKey,
            code: "ALREADY_COMPLETED",
            message: "This operation has already completed; no additional credits were charged.",
          }),
          billingResult: {
            charged: 0,
            duplicate: true,
            idempotencyKey,
            balanceAfter: claim.balanceAfter,
          },
          requestId,
          workspaceId,
          creditExempt: isExemptReq,
          workspaceConflict: false,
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
        try {
          billingResult = await chargeCreditsIdempotently(db, {
            uid,
            workspaceId,
            taskId,
            requestId,
            action,
            cost,
            payloadHash,
            receipt: aiRes.billing,
          });
        } catch {
          await finalizeExecutionIdempotency(db, {
            uid,
            workspaceId,
            taskId,
            requestId,
            action,
            payloadHash,
            status: "failed_released",
            cost: 0,
          }).catch(() => undefined);
          return {
            aiRes: buildBlockedResponse<T>({
              section,
              taskId,
              uid,
              workspaceId,
              requestId,
              idempotencyKey,
              code: "BILLING_TRANSACTION_FAILED",
              message: "Credit accounting could not be completed. Please retry this operation.",
            }),
            billingResult: null,
            requestId,
            workspaceId,
            creditExempt,
            workspaceConflict: false,
          };
        }

        if (billingResult.skippedReason === "payload_mismatch") {
          return {
            aiRes: buildBlockedResponse<T>({
              section,
              taskId,
              uid,
              workspaceId,
              requestId,
              idempotencyKey,
              code: "IDEMPOTENCY_CONFLICT",
              message: "This request identifier was already used with different clinical input.",
            }),
            billingResult: null,
            requestId,
            workspaceId,
            creditExempt,
            workspaceConflict: false,
          };
        }

        if (billingResult.skippedReason === "insufficient_credits") {
          await finalizeExecutionIdempotency(db, {
            uid,
            workspaceId,
            taskId,
            requestId,
            action,
            payloadHash,
            status: "failed_released",
            cost: 0,
          }).catch(() => undefined);
          return {
            aiRes: buildBlockedResponse<T>({
              section,
              taskId,
              uid,
              workspaceId,
              requestId,
              idempotencyKey,
              code: "INSUFFICIENT_CREDITS",
              message: "Insufficient AI credits to complete this paid clinical request.",
            }),
            billingResult,
            requestId,
            workspaceId,
            creditExempt,
            workspaceConflict: false,
          };
        }

        if (!billingResult.duplicate && (billingResult.charged <= 0 || Boolean(billingResult.skippedReason))) {
          await finalizeExecutionIdempotency(db, {
            uid,
            workspaceId,
            taskId,
            requestId,
            action,
            payloadHash,
            status: "failed_released",
            cost: 0,
          }).catch(() => undefined);
          return {
            aiRes: buildBlockedResponse<T>({
              section,
              taskId,
              uid,
              workspaceId,
              requestId,
              idempotencyKey,
              code: "BILLING_TRANSACTION_FAILED",
              message: "Credit accounting could not be verified. Please retry this operation.",
            }),
            billingResult,
            requestId,
            workspaceId,
            creditExempt,
            workspaceConflict: false,
          };
        }
      } else if (aiRes.ok && aiRes.verificationStatus === "verified_ai_success") {
        await finalizeExecutionIdempotency(db, {
          uid,
          workspaceId,
          taskId,
          requestId,
          action,
          payloadHash,
          status: "completed",
          cost: 0,
        });
      } else {
        // Release claim on failure / incomplete clinician review / policy block so retry succeeds with 0 charge
        await finalizeExecutionIdempotency(db, {
          uid,
          workspaceId,
          taskId,
          requestId,
          action,
          payloadHash,
          status: "failed_released",
          cost: 0,
        });
      }

      const finalOut: RouteExecutionResult<T> = {
        aiRes,
        billingResult,
        requestId,
        workspaceId,
        creditExempt,
        workspaceConflict: false,
      };

      if (aiRes.ok && aiRes.verificationStatus === "verified_ai_success") {
        storeCompletedReplay(completed, idempotencyKey, payloadHash, finalOut);
      }

      return finalOut;
    } catch (err) {
      await finalizeExecutionIdempotency(db, {
        uid,
        workspaceId,
        taskId,
        requestId,
        action: params.action,
        payloadHash,
        status: "failed_released",
        cost: 0,
      }).catch(() => undefined);
      throw err;
    } finally {
      inFlight.delete(idempotencyKey);
    }
  })();

  inFlight.set(idempotencyKey, { payloadHash, promise: runPromise });
  return runPromise;
}
