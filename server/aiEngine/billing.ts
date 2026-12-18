/**
 * server/aiEngine/billing.ts
 *
 * AI-16: Durable, transactional, idempotent credit billing for the Clinical AI Engine.
 *
 * Guarantees:
 *  1. Deterministic idempotency key derived from (uid, workspaceId, taskId, requestId).
 *  2. Atomic Firestore transaction across:
 *       - creditChargeIdempotency/{idempotencyKey}  (durable lock & receipt)
 *       - users/{uid}                               (aiCredits balance)
 *       - creditUsage/{idempotencyKey}              (usage ledger row)
 *  3. Duplicate retries, concurrent races, or server restarts NEVER double-charge.
 *  4. Non-chargeable responses (incomplete clinician review, source-corrected drafts,
 *     validation failures, heuristic fallbacks, policy blocks, provider failures)
 *     ALWAYS charge 0 credits and never write a debit.
 */

import { createHash } from "node:crypto";
import type { BillingReceipt, ClinicalAiTaskId } from "./types.ts";

export interface IdempotentChargeParams {
  uid: string;
  workspaceId?: string | null;
  taskId: ClinicalAiTaskId;
  requestId: string;
  action: string;
  cost: number;
  payloadHash?: string;
  receipt: BillingReceipt;
  now?: Date;
}

export interface IdempotentChargeResult {
  charged: number;
  duplicate: boolean;
  idempotencyKey: string;
  balanceAfter?: number;
  skippedReason?:
    | "not_chargeable"
    | "invalid_params"
    | "unknown_balance"
    | "insufficient_credits"
    | "scope_mismatch"
    | "payload_mismatch";
}

function canonicalizeValue(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeValue(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeValue(obj[k])}`).join(",")}}`;
}

/**
 * Computes a one-way SHA-256 hex digest of canonical request parameters so
 * idempotency records can detect payload reuse conflicts without persisting PHI.
 */
export function computeBillingPayloadHash(input: unknown): string {
  return createHash("sha256").update(canonicalizeValue(input), "utf8").digest("hex");
}

/**
 * Computes a Firestore-safe, deterministic idempotency document key scoped to
 * (uid, workspaceId, taskId, requestId).
 */
export function buildBillingIdempotencyKey(params: {
  uid?: string | null;
  workspaceId?: string | null;
  taskId: ClinicalAiTaskId;
  requestId: string;
}): string {
  const uid = String(params.uid || "anon").trim();
  const ws = String(params.workspaceId || "individual").trim();
  const task = String(params.taskId || "unknown").trim();
  const reqId = String(params.requestId || "").trim();
  const hash = createHash("sha256")
    .update(`${uid}|${ws}|${task}|${reqId}`, "utf8")
    .digest("hex")
    .slice(0, 40);
  return `chg_${hash}`;
}

function normalizeScopeWorkspace(ws: string | null | undefined): string {
  const s = String(ws || "").trim();
  return s || "individual";
}

export type ExecutionIdempotencyClaimResult =
  | { status: "claimed"; idempotencyKey: string; payloadHash: string }
  | {
      status: "completed";
      idempotencyKey: string;
      payloadHash: string;
      balanceAfter?: number;
      resultDigest?: string;
      completedAt?: string;
      persistedCaseId?: string;
    }
  | { status: "conflict"; idempotencyKey: string; reason: "payload_mismatch" | "in_progress" };

const STALE_LOCK_MS = 90_000;

export async function claimExecutionIdempotency(
  db: any,
  params: {
    uid: string;
    workspaceId?: string | null;
    taskId: ClinicalAiTaskId;
    requestId: string;
    action?: string;
    payloadHash: string;
    now?: Date;
  }
): Promise<ExecutionIdempotencyClaimResult> {
  const uid = String(params.uid || "").trim();
  const requestId = String(params.requestId || "").trim();
  const idempotencyKey = buildBillingIdempotencyKey({
    uid,
    workspaceId: params.workspaceId,
    taskId: params.taskId,
    requestId,
  });

  if (!db || !uid || !requestId) {
    return { status: "claimed", idempotencyKey, payloadHash: params.payloadHash };
  }

  const now = params.now || new Date();
  const idempRef = db.collection("creditChargeIdempotency").doc(idempotencyKey);

  return db.runTransaction(async (tx: any): Promise<ExecutionIdempotencyClaimResult> => {
    const snap = await tx.get(idempRef);
    if (snap?.exists) {
      const existing = snap.data() || {};
      if (existing.payloadHash && existing.payloadHash !== params.payloadHash) {
        return { status: "conflict", idempotencyKey, reason: "payload_mismatch" };
      }
      if (
        existing.status === "completed" ||
        (!existing.status && typeof existing.cost === "number")
      ) {
        return {
          status: "completed",
          idempotencyKey,
          payloadHash: params.payloadHash,
          balanceAfter: typeof existing.balanceAfter === "number" ? existing.balanceAfter : undefined,
          resultDigest: typeof existing.resultDigest === "string" ? existing.resultDigest : undefined,
          completedAt: typeof existing.at === "string" ? existing.at : undefined,
          persistedCaseId: typeof existing.persistedCaseId === "string" ? existing.persistedCaseId : undefined,
        };
      }
      if (existing.status === "in_progress") {
        const lockMs = typeof existing.lockAt === "string" ? Date.parse(existing.lockAt) : NaN;
        if (Number.isFinite(lockMs) && now.getTime() - lockMs < STALE_LOCK_MS) {
          return { status: "conflict", idempotencyKey, reason: "in_progress" };
        }
      }
    }

    tx.set(idempRef, {
      status: "in_progress",
      idempotencyKey,
      payloadHash: params.payloadHash,
      uid,
      workspaceId: params.workspaceId || null,
      taskId: params.taskId,
      requestId,
      action: params.action || null,
      lockAt: now.toISOString(),
    });
    return { status: "claimed", idempotencyKey, payloadHash: params.payloadHash };
  });
}

export async function finalizeExecutionIdempotency(
  db: any,
  params: {
    uid: string;
    workspaceId?: string | null;
    taskId: ClinicalAiTaskId;
    requestId: string;
    action?: string;
    payloadHash: string;
    status: "completed" | "failed_released";
    cost?: number;
    resultDigest?: string;
    persistedCaseId?: string;
    now?: Date;
  }
): Promise<void> {
  const uid = String(params.uid || "").trim();
  const requestId = String(params.requestId || "").trim();
  if (!db || !uid || !requestId) return;

  const idempotencyKey = buildBillingIdempotencyKey({
    uid,
    workspaceId: params.workspaceId,
    taskId: params.taskId,
    requestId,
  });
  const now = params.now || new Date();
  const idempRef = db.collection("creditChargeIdempotency").doc(idempotencyKey);

  await db.runTransaction(async (tx: any) => {
    const snap = await tx.get(idempRef);
    const existing = snap?.exists ? snap.data() || {} : null;
    if (existing?.status === "completed") return;
    if (existing?.payloadHash && existing.payloadHash !== params.payloadHash) return;
    tx.set(idempRef, {
      status: params.status,
      idempotencyKey,
      payloadHash: params.payloadHash,
      uid,
      workspaceId: params.workspaceId || null,
      taskId: params.taskId,
      requestId,
      action: params.action || null,
      cost: params.cost ?? 0,
      ...(params.resultDigest ? { resultDigest: params.resultDigest } : {}),
      ...(params.persistedCaseId ? { persistedCaseId: params.persistedCaseId } : {}),
      at: now.toISOString(),
    });
  });
}

/**
 * Atomically deducts credits at most once for a given (uid, workspaceId, taskId, requestId)
 * using Firestore transaction semantics. Safe across concurrent retries and process restarts.
 *
 * Strictly validates that the BillingReceipt's scope (uid, workspaceId, taskId, requestId,
 * and idempotencyKey) matches the authenticated request — never trusting a mismatched or
 * replayed receipt from another user, workspace, task, or request.
 */
export async function chargeCreditsIdempotently(
  db: any,
  params: IdempotentChargeParams
): Promise<IdempotentChargeResult> {
  const uid = String(params.uid || "").trim();
  const requestId = String(params.requestId || "").trim();
  const cost = Number(params.cost || 0);
  const now = params.now || new Date();
  const authWorkspace = normalizeScopeWorkspace(params.workspaceId);

  // ALWAYS derive the authoritative idempotency key from the authenticated request scope
  const expectedKey = buildBillingIdempotencyKey({
    uid,
    workspaceId: params.workspaceId,
    taskId: params.taskId,
    requestId,
  });

  // Never charge non-verified / incomplete / heuristic / failed / policy-blocked outputs
  if (!params.receipt || params.receipt.chargeable !== true || params.receipt.reason !== "verified_ai_success") {
    return {
      charged: 0,
      duplicate: false,
      idempotencyKey: expectedKey,
      skippedReason: "not_chargeable",
    };
  }

  if (!db || !uid || !requestId || !Number.isFinite(cost) || cost <= 0) {
    return {
      charged: 0,
      duplicate: false,
      idempotencyKey: expectedKey,
      skippedReason: "invalid_params",
    };
  }

  // Strict scope validation: receipt must match authenticated (uid, workspaceId, taskId, requestId, idempotencyKey)
  const receipt = params.receipt;
  const receiptUid = String(receipt.uid || "").trim();
  const receiptWorkspace = normalizeScopeWorkspace(receipt.workspaceId);
  const receiptTask = String(receipt.taskId || "").trim();
  const receiptReqId = String(receipt.requestId || "").trim();
  const receiptKey = String(receipt.idempotencyKey || "").trim();

  if (
    (receiptUid && receiptUid !== uid) ||
    (receipt.workspaceId !== undefined && receiptWorkspace !== authWorkspace) ||
    (receiptTask && receiptTask !== params.taskId) ||
    (receiptReqId && receiptReqId !== requestId) ||
    (receiptKey && receiptKey !== expectedKey)
  ) {
    return {
      charged: 0,
      duplicate: false,
      idempotencyKey: expectedKey,
      skippedReason: "scope_mismatch",
    };
  }

  const idempotencyKey = expectedKey;

  const idempRef = db.collection("creditChargeIdempotency").doc(idempotencyKey);
  const userRef = db.collection("users").doc(uid);
  const usageRef = db.collection("creditUsage").doc(idempotencyKey);

  const txResult: IdempotentChargeResult = await db.runTransaction(async (tx: any) => {
    // Read both docs before any writes (Firestore transaction requirement)
    const idempSnap = await tx.get(idempRef);
    const userSnap = await tx.get(userRef);

    if (idempSnap.exists) {
      const existing = idempSnap.data() || {};
      if (params.payloadHash && existing.payloadHash && existing.payloadHash !== params.payloadHash) {
        return {
          charged: 0,
          duplicate: false,
          idempotencyKey,
          skippedReason: "payload_mismatch",
        };
      }
      if (
        existing.status === "completed" ||
        (!existing.status && typeof existing.cost === "number")
      ) {
        return {
          charged: 0,
          duplicate: true,
          idempotencyKey,
          balanceAfter: typeof existing.balanceAfter === "number" ? existing.balanceAfter : undefined,
        };
      }
    }

    if (!userSnap.exists) {
      return {
        charged: 0,
        duplicate: false,
        idempotencyKey,
        skippedReason: "unknown_balance",
      };
    }

    const before = userSnap.data()?.aiCredits;
    if (typeof before !== "number" || !Number.isFinite(before)) {
      return {
        charged: 0,
        duplicate: false,
        idempotencyKey,
        skippedReason: "unknown_balance",
      };
    }

    if (before < cost) {
      return {
        charged: 0,
        duplicate: false,
        idempotencyKey,
        balanceAfter: before,
        skippedReason: "insufficient_credits",
      };
    }

    const charged = cost;
    const after = before - charged;
    const at = now.toISOString();

    const record = {
      status: "completed",
      idempotencyKey,
      ...(params.payloadHash ? { payloadHash: params.payloadHash } : {}),
      uid,
      workspaceId: params.workspaceId || null,
      taskId: params.taskId,
      requestId,
      action: params.action,
      cost: charged,
      requested: cost,
      balanceBefore: before,
      balanceAfter: after,
      commitToken: params.receipt.commitToken,
      at,
    };

    tx.set(idempRef, record);
    tx.update(userRef, { aiCredits: after });
    tx.set(usageRef, record);

    return {
      charged,
      duplicate: false,
      idempotencyKey,
      balanceAfter: after,
    };
  });

  if (txResult.charged > 0 || txResult.duplicate) {
    params.receipt.committed = true;
    params.receipt.idempotencyKey = idempotencyKey;
  }

  return txResult;
}
