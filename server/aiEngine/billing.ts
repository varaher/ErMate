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
  receipt: BillingReceipt;
  now?: Date;
}

export interface IdempotentChargeResult {
  charged: number;
  duplicate: boolean;
  idempotencyKey: string;
  balanceAfter?: number;
  skippedReason?: "not_chargeable" | "invalid_params" | "unknown_balance" | "scope_mismatch";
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
      return {
        charged: 0,
        duplicate: true,
        idempotencyKey,
        balanceAfter: typeof existing.balanceAfter === "number" ? existing.balanceAfter : undefined,
      };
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

    const charged = Math.min(cost, Math.max(0, before));
    const after = before - charged;
    const at = now.toISOString();

    const record = {
      idempotencyKey,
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
