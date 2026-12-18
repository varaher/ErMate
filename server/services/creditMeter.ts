import type { NextFunction, Response } from "express";
import { CREDIT_COSTS, FREE_STARTER_CREDITS, type CreditAction } from "../../src/lib/pricing.ts";
import { GRACE_DAYS } from "../../src/lib/access.ts";

/**
 * AI credit metering.
 *  - Not metered: case sheet, saving/viewing, triage, handover PDF, team, logbook.
 *  - Credits work the same for ErMate Free and Pro doctors (26 Nov 2026): buying and using credits never needs Pro.
 *  - A credit is deducted ONLY after a successful AI response, never for failed / simulated / fallback replies.
 *  - Fails OPEN for care: unknown balance, lookup errors, team members and the platform admin are never blocked.
 *  - Balance is server-owned (users/{uid}.aiCredits). Nothing the client sends is ever read.
 */
const PLATFORM_ADMIN_EMAIL = "varahgrp@gmail.com";

export type MeterDecision =
  | { allow: true; reason: "ok" | "unknown_balance" | "exempt" }
  | { allow: false; balance: number; required: number };

export function decideAccess(stored: unknown, cost: number): MeterDecision {
  if (cost <= 0) return { allow: true, reason: "ok" };
  if (typeof stored !== "number" || !Number.isFinite(stored)) return { allow: true, reason: "unknown_balance" };
  if (stored < cost) return { allow: false, balance: Math.max(0, stored), required: cost };
  return { allow: true, reason: "ok" };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * True when the stored plan is Individual Pro and its paid period PLUS the grace window has ended.
 * Matches the app (access.ts GRACE_DAYS), so a doctor in grace keeps Pro on every device. Credits are NOT touched.
 */
export function isPlanExpired(user: any, now: number = Date.now()): boolean {
  const tier = typeof user?.subscriptionTier === "string" ? user.subscriptionTier.toLowerCase() : "";
  if (!tier.includes("individual pro")) return false;
  const exp = typeof user?.tierExpiresAt === "string" ? Date.parse(user.tierExpiresAt) : NaN;
  return Number.isFinite(exp) && exp + GRACE_DAYS * DAY_MS < now;
}

/**
 * Free credits need a verified email (stops throw-away accounts farming the free balance).
 * Anyone who has paid, or holds an active paid plan, is never gated by this.
 */
export function needsEmailVerification(user: any, tokenEmailVerified: unknown): boolean {
  if (tokenEmailVerified === true) return false;
  if (user?.hasPurchased === true) return false;
  return true;
}

/** Lazy downgrade when a paid period ends. Re-checked inside a transaction; remaining credits are kept. */
export async function downgradeIfExpired(db: any, uid: string, now: Date = new Date()): Promise<boolean> {
  const ref = db.collection("users").doc(uid);
  return db.runTransaction(async (tx: any) => {
    const snap = await tx.get(ref);
    if (!snap.exists || !isPlanExpired(snap.data(), now.getTime())) return false;
    tx.update(ref, { subscriptionTier: "Free Standard", planExpiredAt: now.toISOString() });
    return true;
  });
}

/**
 * Older accounts were created before credits existed and have no balance (which used to mean unlimited AI).
 * Give them the standard starter balance once, atomically. Never overwrites an existing numeric balance.
 */
export async function grantLegacyCredits(db: any, uid: string, now: Date = new Date()): Promise<number | undefined> {
  const ref = db.collection("users").doc(uid);
  return db.runTransaction(async (tx: any) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return undefined;
    const cur = snap.data()?.aiCredits;
    if (typeof cur === "number" && Number.isFinite(cur)) return cur;
    tx.update(ref, { aiCredits: FREE_STARTER_CREDITS, legacyCreditsGrantedAt: now.toISOString() });
    return FREE_STARTER_CREDITS;
  });
}

/** Only genuine verified successes are charged. Errors, fallbacks, heuristics, and incomplete review drafts are free. */
export function shouldChargeResponse(status: number, body: any): boolean {
  if (status < 200 || status >= 300) return false;
  if (body && typeof body === "object") {
    if (body.simulated === true || body.fallback === true) return false;
    if (body.isHeuristicFallback === true) return false;
    if (body.incomplete === true || body.requiresClinicianReview === true || body.reviewRequired === true) return false;
    if (body.extractionStatus === "failed" || body.extractionStatus === "incomplete") return false;
    if (body.billing && typeof body.billing === "object" && body.billing.chargeable === false) return false;
    if (typeof body.verificationStatus === "string" && body.verificationStatus !== "verified_ai_success") return false;
    if (body.success === false) return false;
    if (typeof body.error === "string" && body.error && body.success !== true) return false;
  }
  return true;
}

/** Atomic deduction + usage ledger entry. Never goes below zero. Supports optional durable idempotencyKey. */
export async function deductCredits(
  db: any,
  uid: string,
  action: string,
  cost: number,
  now: Date = new Date(),
  idempotencyKey?: string
): Promise<{ charged: number; balanceAfter?: number; duplicate?: boolean }> {
  if (!uid || cost <= 0) return { charged: 0 };
  const userRef = db.collection("users").doc(uid);
  const cleanKey = typeof idempotencyKey === "string" && idempotencyKey.trim() ? idempotencyKey.trim().slice(0, 128) : "";
  const idempRef = cleanKey ? db.collection("creditChargeIdempotency").doc(cleanKey) : null;
  const usageRef = cleanKey ? db.collection("creditUsage").doc(cleanKey) : db.collection("creditUsage").doc();
  return db.runTransaction(async (tx: any) => {
    const idempSnap = idempRef ? await tx.get(idempRef) : null;
    const snap = await tx.get(userRef);
    if (idempSnap?.exists) {
      const prev = idempSnap.data() || {};
      if (prev.status === "completed" || (!prev.status && typeof prev.cost === "number")) {
        return {
          charged: 0,
          balanceAfter: typeof prev.balanceAfter === "number" ? prev.balanceAfter : undefined,
          duplicate: true,
        };
      }
    }
    if (!snap.exists) return { charged: 0 };
    const before = snap.data()?.aiCredits;
    if (typeof before !== "number" || !Number.isFinite(before)) return { charged: 0 };
    const charged = Math.min(cost, Math.max(0, before));
    const after = before - charged;
    const entry = {
      status: "completed",
      uid,
      action,
      cost: charged,
      requested: cost,
      balanceBefore: before,
      balanceAfter: after,
      at: now.toISOString(),
      ...(cleanKey ? { idempotencyKey: cleanKey } : {}),
    };
    if (idempRef) tx.set(idempRef, entry);
    tx.update(userRef, { aiCredits: after });
    tx.set(usageRef, entry);
    return { charged, balanceAfter: after };
  });
}

/** Same slug the app uses to find a hospital's subscription document. */
export function hospitalSlug(name: unknown): string {
  return String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "-").replace(/^-+|-+$/g, "");
}

/**
 * ONE coverage rule, shared with what the app shows:
 * a team member is covered (no personal credits used) only when they are an ACTIVE, VERIFIED member
 * AND their hospital has an ACTIVE paid subscription. Anyone else uses their own credits.
 * If the subscription cannot be read we fail open (never block care on a lookup error).
 */
export async function isTeamCovered(db: any, member: any): Promise<boolean> {
  const st = String(member?.status || "").trim().toLowerCase();
  if (!((st === "active" || st === "active (joined)") && member?.membershipVerified === true)) return false;
  const ids = Array.from(new Set([member.hospitalId, member.teamId, hospitalSlug(member.hospital)].map(x => String(x || "").trim()).filter(Boolean)));
  if (ids.length === 0) return false;
  let lookupFailed = false;
  for (const id of ids) {
    try {
      const sub = await db.collection("hospital_subscriptions").doc(id).get();
      if (sub.exists && sub.data()?.active === true) return true;
    } catch { lookupFailed = true; }
  }
  return lookupFailed;
}

async function isExempt(db: any, uid: string, email: string): Promise<boolean> {
  if (email && email.toLowerCase() === PLATFORM_ADMIN_EMAIL) return true;
  try {
    const m = await db.collection("team_members").doc(uid).get();
    if (m.exists && await isTeamCovered(db, m.data() || {})) return true; // covered by an active hospital plan
  } catch { /* fail open below */ }
  return false;
}

export const EMAIL_NOT_VERIFIED_MESSAGE =
  "Verify your email to use AI features. Open More > Team & Subscription and tap Resend verification email. Your case sheet, saving and printing still work.";
export const INSUFFICIENT_CREDITS_MESSAGE =
  "AI credits finished. Your case sheet, saving and printing still work. Recharge in More > Team & Subscription to use AI features.";

export type CreditCheck =
  | { status: "charge" }                       // allowed; deduct after a genuine success
  | { status: "free" }                         // allowed; exempt or lookup failed (fails open for care)
  | { status: "email_not_verified" }
  | { status: "insufficient"; balance: number; required: number };

/**
 * The one pre-flight credit check, shared by the HTTP middleware and the realtime voice stream.
 * Same rules as before: exempt users and lookup errors are never blocked.
 */
export async function checkCreditAccess(
  db: any, uid: string, email: string, emailVerified: unknown, action: CreditAction
): Promise<CreditCheck> {
  const cost = CREDIT_COSTS[action];
  if (!uid || cost <= 0) return { status: "free" };
  try {
    if (await isExempt(db, uid, email)) return { status: "free" };
    const snap = await db.collection("users").doc(uid).get();
    const userData = snap.exists ? snap.data() : undefined;
    let stored = userData?.aiCredits;
    if (userData && isPlanExpired(userData)) {
      await downgradeIfExpired(db, uid).catch((e: any) => console.warn(`[credit-meter:${action}] expiry downgrade failed:`, e?.message || e));
    }
    if (userData && needsEmailVerification(userData, emailVerified)) return { status: "email_not_verified" };
    if (userData && (typeof stored !== "number" || !Number.isFinite(stored))) {
      try { stored = await grantLegacyCredits(db, uid); }
      catch (e: any) { console.warn(`[credit-meter:${action}] legacy credit grant failed; not blocking:`, e?.message || e); }
    }
    const decision = decideAccess(stored, cost);
    if (decision.allow === false) return { status: "insufficient", balance: decision.balance, required: decision.required };
    return { status: "charge" };
  } catch (e: any) {
    console.warn(`[credit-meter:${action}] lookup failed; not blocking clinical use:`, e?.message || e);
    return { status: "free" };
  }
}

/** Express middleware factory. Mount AFTER requireAuth. */
export function meterCredits(action: CreditAction, getDb: () => any) {
  const cost = CREDIT_COSTS[action];
  return async (req: any, res: Response, next: NextFunction) => {
    const uid = String(req.user?.uid || "");
    if (!uid || cost <= 0) return next();
    let db: any;
    try { db = getDb(); } catch { return next(); }

    const locals: Record<string, any> =
      (res as any).locals && typeof (res as any).locals === "object"
        ? (res as any).locals
        : ((res as any).locals = {});
    locals.creditMeterAction = action;
    locals.creditMeterCost = cost;

    const check = await checkCreditAccess(db, uid, String(req.user?.email || ""), req.user?.email_verified, action);
    locals.creditCheckStatus = check.status;
    if (check.status === "free") return next();
    if (check.status === "email_not_verified") {
      return res.status(403).json({ success: false, code: "EMAIL_NOT_VERIFIED", error: EMAIL_NOT_VERIFIED_MESSAGE });
    }
    if (check.status === "insufficient") {
      return res.status(402).json({
        success: false,
        code: "INSUFFICIENT_CREDITS",
        error: INSUFFICIENT_CREDITS_MESSAGE,
        balance: check.balance,
        required: check.required,
      });
    }

    // Charge after the response is sent, only if it succeeded (and only if route did not already commit idempotent billing).
    let captured: any = undefined;
    const origJson = res.json.bind(res);
    (res as any).json = (body: any) => { captured = body; return origJson(body); };
    let charged = false;
    res.on("finish", () => {
      if (charged) return;
      charged = true;
      if (locals.aiEngineBillingHandled === true) return;
      if (!shouldChargeResponse(res.statusCode, captured)) return;
      const reqId = typeof req.headers?.["x-idempotency-key"] === "string" && req.headers["x-idempotency-key"].trim()
        ? req.headers["x-idempotency-key"].trim()
        : typeof req.body?.requestId === "string" && req.body.requestId.trim()
        ? req.body.requestId.trim()
        : undefined;
      deductCredits(db, uid, action, cost, new Date(), reqId).catch((e: any) =>
        console.error(`[credit-meter:${action}] deduction failed for ${uid}:`, e?.message || e));
    });
    return next();
  };
}