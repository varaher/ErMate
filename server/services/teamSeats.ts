import crypto from "crypto";
import { TEAM_SEAT, TEAM_SEAT_PLAN_KEYS } from "../../src/lib/pricing.ts";
import { LIVE_STATUSES } from "./autopay.ts";

/**
 * ErMate Team plan — ₹300 per member per month (2 Dec 2026). NEW FILE.
 *
 * Two ways to pay, never both for the same doctor:
 *  - "team": a Team Admin pays ₹300 × billable members in one payment.
 *  - "self": a member pays ₹300 for themselves.
 * Billable = active, verified members of the team, EXCEPT members who pay for themselves (live self seat)
 * or already have the ₹350 AutoPay live. A member already covered by the team cannot buy a seat.
 *
 * Coverage is written by the signed webhook ONLY, onto team_members/{uid}:
 *   teamPlanUntil (ISO) + teamPlanSource ("team" | "self")
 * Clients cannot write those fields (firestore.rules allow members to change only `shift`).
 * team_plans/{teamId} holds the team payment state; it has no client rule, so only the server reads it.
 * A seat gives Pro access only: ZERO AI credits.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const RENEW_WINDOW_MS = TEAM_SEAT.renewWindowDays * DAY_MS;

const isActive = (s: unknown) => ["active", "active (joined)"].includes(String(s || "").trim().toLowerCase());
const HOD = new Set(["hod", "hod / department lead", "hod / shift lead"]);
const teamIdOf = (m: any) => String(m?.teamId || m?.hospitalId || "").trim();
const ms = (v: unknown) => { const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : 0; };
const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });

/** Same rule as isTeamAdmin() in server/routes/team.routes.ts. */
function isAdminMember(m: any): boolean {
  if (!m || !isActive(m.status)) return false;
  if (m.isTeamAdmin === true || m.teamRole === "admin" || m.isAdmin === true) return true;
  return m.membershipVerified === true && HOD.has(String(m.role || "").trim().toLowerCase());
}

export function isTeamSeatPlanKey(planKey: unknown): boolean {
  return typeof planKey === "string" && TEAM_SEAT_PLAN_KEYS.includes(planKey);
}

interface SeatMember {
  uid: string;
  name: string;
  role: string;
  billable: boolean;
  reason: "" | "pays_self" | "autopay_350";
  coveredUntil: string;
  source: string;
}

interface TeamContext {
  me: any;
  uid: string;
  teamId: string;
  teamName: string;
  isAdmin: boolean;
  paidUntil: string;
  members: SeatMember[];
  billable: SeatMember[];
}

async function loadContext(db: any, uid: string, now: number): Promise<{ ok: true; ctx: TeamContext } | { ok: false; code: string; message: string }> {
  const meSnap = await db.collection("team_members").doc(uid).get();
  const me = meSnap.exists ? meSnap.data() || {} : null;
  if (!me || !isActive(me.status) || me.membershipVerified !== true) {
    return { ok: false, code: "NO_TEAM", message: "Create or join a team first." };
  }
  const teamId = teamIdOf(me);
  if (!teamId) return { ok: false, code: "NO_TEAM", message: "Create or join a team first." };

  const [planSnap, teamSnap, membersSnap] = await Promise.all([
    db.collection("team_plans").doc(teamId).get(),
    db.collection("teams").doc(teamId).get(),
    db.collection("team_members").where("hospitalId", "==", teamId).get(),
  ]);
  const raw = membersSnap.docs
    .map((d: any) => ({ uid: d.id, ...(d.data() || {}) }))
    .filter((m: any) => isActive(m.status) && m.membershipVerified === true);

  const autopay = new Map<string, string>();
  const refs = raw.map((m: any) => db.collection("autopaySubscriptions").doc(m.uid));
  for (let i = 0; i < refs.length; i += 300) {
    const chunk = refs.slice(i, i + 300);
    if (!chunk.length) continue;
    const snaps = await db.getAll(...chunk);
    snaps.forEach((s: any) => { if (s.exists) autopay.set(s.id, String(s.data()?.status || "")); });
  }

  const members: SeatMember[] = raw.map((m: any) => {
    const selfLive = m.teamPlanSource === "self" && ms(m.teamPlanUntil) > now;
    const ap = (LIVE_STATUSES as readonly string[]).includes(autopay.get(m.uid) || "");
    return {
      uid: m.uid,
      name: String(m.name || m.email || "Doctor"),
      role: String(m.role || ""),
      billable: !selfLive && !ap,
      reason: selfLive ? "pays_self" : ap ? "autopay_350" : "",
      coveredUntil: ms(m.teamPlanUntil) > now ? String(m.teamPlanUntil) : "",
      source: ms(m.teamPlanUntil) > now ? String(m.teamPlanSource || "") : "",
    };
  });

  const plan = planSnap.exists ? planSnap.data() || {} : {};
  const team = teamSnap.exists ? teamSnap.data() || {} : {};
  return {
    ok: true,
    ctx: {
      me, uid, teamId,
      teamName: String(team.teamName || me.teamName || me.hospitalName || "Your team"),
      isAdmin: isAdminMember(me),
      paidUntil: String(plan.paidUntil || ""),
      members,
      billable: members.filter(m => m.billable),
    },
  };
}

export interface TeamPlanView {
  available: boolean;
  teamId?: string;
  teamName?: string;
  pricePerSeatPaise: number;
  isAdmin?: boolean;
  teamPaidUntil?: string;
  billableCount?: number;
  amountPaise?: number;
  canAdminPay?: boolean;
  adminPayReason?: string;
  excluded?: { name: string; reason: string }[];
  members?: { name: string; role: string; covered: boolean; until: string; source: string; billable: boolean }[];
  myCoveredUntil?: string;
  mySource?: string;
  canSelfPay?: boolean;
  selfPayReason?: string;
  message?: string;
}

function adminBlock(ctx: TeamContext, now: number): string {
  if (!ctx.isAdmin) return "Only a Team Admin can pay for the whole team.";
  if (ctx.billable.length === 0) return "Every member already pays for themselves. Nothing to pay.";
  if (ctx.billable.length > TEAM_SEAT.maxSeats) return "This team is larger than the online limit. Please contact support.";
  if (ms(ctx.paidUntil) - now > RENEW_WINDOW_MS) return `Team plan is paid until ${day(ctx.paidUntil)}. You can renew from ${TEAM_SEAT.renewWindowDays} days before.`;
  return "";
}

function selfBlock(ctx: TeamContext, now: number): string {
  const mine = ctx.members.find(m => m.uid === ctx.uid);
  if (!mine) return "Create or join a team first.";
  if (mine.reason === "autopay_350") return "You already have the ₹350 AutoPay. Cancel it in your plan settings to switch to the ₹300 team seat.";
  if (mine.source === "team" && mine.coveredUntil) return `Your team already covers you until ${day(mine.coveredUntil)}.`;
  if (mine.source === "self" && ms(mine.coveredUntil) - now > RENEW_WINDOW_MS) return `Your seat is paid until ${day(mine.coveredUntil)}. You can renew from ${TEAM_SEAT.renewWindowDays} days before.`;
  return "";
}

export async function getTeamPlanView(db: any, uid: string, now: number = Date.now()): Promise<TeamPlanView> {
  const r = await loadContext(db, uid, now);
  if (r.ok === false) return { available: false, pricePerSeatPaise: TEAM_SEAT.amountPaisePerSeat, message: r.message };
  const ctx = r.ctx;
  const mine = ctx.members.find(m => m.uid === uid);
  const aBlock = adminBlock(ctx, now);
  const sBlock = selfBlock(ctx, now);
  const reasonText = (x: SeatMember) => (x.reason === "pays_self" ? "Pays for themselves" : "Has ₹350 AutoPay");
  return {
    available: true,
    teamId: ctx.teamId,
    teamName: ctx.teamName,
    pricePerSeatPaise: TEAM_SEAT.amountPaisePerSeat,
    isAdmin: ctx.isAdmin,
    teamPaidUntil: ms(ctx.paidUntil) > 0 ? ctx.paidUntil : "",
    billableCount: ctx.billable.length,
    amountPaise: ctx.billable.length * TEAM_SEAT.amountPaisePerSeat,
    canAdminPay: ctx.isAdmin && !aBlock,
    adminPayReason: ctx.isAdmin ? aBlock : "",
    excluded: ctx.isAdmin ? ctx.members.filter(m => !m.billable).map(m => ({ name: m.name, reason: reasonText(m) })) : undefined,
    members: ctx.isAdmin
      ? ctx.members.map(m => ({ name: m.name, role: m.role, covered: !!m.coveredUntil, until: m.coveredUntil, source: m.source, billable: m.billable }))
      : undefined,
    myCoveredUntil: mine?.coveredUntil || "",
    mySource: mine?.source || "",
    canSelfPay: !sBlock,
    selfPayReason: sBlock,
  };
}

export type CreateSeatOrderResult =
  | { status: "created"; orderId: string; amount: number; currency: "INR"; seats: number; planKey: string }
  | { status: "error"; http: number; message: string };

/** Creates a one-time Razorpay order for the team (admin) or for the caller (self). Amount is computed here only. */
export async function createTeamSeatOrder(db: any, rz: any, uid: string, mode: "team" | "self", now: number = Date.now()): Promise<CreateSeatOrderResult> {
  const r = await loadContext(db, uid, now);
  if (r.ok === false) return { status: "error", http: 400, message: r.message };
  const ctx = r.ctx;

  let seats = 1;
  let coveredUids: string[] = [uid];
  let planKey: string = TEAM_SEAT.planKeySelf;
  if (mode === "team") {
    const block = adminBlock(ctx, now);
    if (block) return { status: "error", http: ctx.isAdmin ? 409 : 403, message: block };
    seats = ctx.billable.length;
    coveredUids = ctx.billable.map(m => m.uid);
    planKey = TEAM_SEAT.planKeyTeam;
  } else {
    const block = selfBlock(ctx, now);
    if (block) return { status: "error", http: 409, message: block };
  }
  const amount = seats * TEAM_SEAT.amountPaisePerSeat;

  const order = await rz.orders.create({
    amount,
    currency: "INR",
    receipt: `emt_${crypto.randomUUID().replace(/-/g, "").slice(0, 30)}`,
    notes: { app: "ermate", firebaseUid: uid, planKey, teamId: ctx.teamId, seats: String(seats) },
  });

  await db.collection("paymentIntents").doc(order.id).set({
    orderId: order.id,
    uid,
    planKey,
    teamId: ctx.teamId,
    seats,
    coveredUids,
    amountPaise: amount,
    credits: 0,
    currency: "INR",
    status: "created",
    createdAt: new Date(now).toISOString(),
  });

  return { status: "created", orderId: order.id, amount, currency: "INR", seats, planKey };
}

/** True when this Razorpay order is a Team plan order (so the normal ₹600 / recharge fulfilment must not touch it). */
export async function isTeamSeatOrder(db: any, orderId: unknown): Promise<boolean> {
  if (typeof orderId !== "string" || !orderId) return false;
  const snap = await db.collection("paymentIntents").doc(orderId).get();
  return snap.exists && isTeamSeatPlanKey(snap.data()?.planKey);
}

export type SeatFulfillResult =
  | { status: "fulfilled"; covered: number }
  | { status: "duplicate" }
  | { status: "unknown_order" }
  | { status: "mismatch"; reason: string };

/**
 * Signed-webhook fulfilment for a captured Team plan payment. Idempotent (intent status + creditLedger/{paymentId}).
 * Everything is read and written in ONE transaction.
 */
export async function fulfillTeamSeatPayment(db: any, payment: any, now: Date = new Date()): Promise<SeatFulfillResult> {
  const orderId: string | undefined = payment?.order_id;
  const paymentId: string | undefined = payment?.id;
  if (!orderId || !paymentId) return { status: "unknown_order" };
  const intentRef = db.collection("paymentIntents").doc(orderId);
  const ledgerRef = db.collection("creditLedger").doc(paymentId);
  const nowMs = now.getTime();

  return db.runTransaction(async (tx: any): Promise<SeatFulfillResult> => {
    const intentSnap = await tx.get(intentRef);
    if (!intentSnap.exists) return { status: "unknown_order" };
    const intent = intentSnap.data() || {};
    if (!isTeamSeatPlanKey(intent.planKey)) return { status: "unknown_order" };
    if (intent.status === "fulfilled") return { status: "duplicate" };
    const ledgerSnap = await tx.get(ledgerRef);
    if (ledgerSnap.exists) return { status: "duplicate" };

    const teamId = String(intent.teamId || "");
    const seats = Number(intent.seats);
    const uids: string[] = Array.isArray(intent.coveredUids) ? intent.coveredUids.map(String) : [];
    const isTeam = intent.planKey === TEAM_SEAT.planKeyTeam;

    let mismatch = "";
    if (!teamId) mismatch = "no team on intent";
    else if (!Number.isInteger(seats) || seats < 1 || seats > TEAM_SEAT.maxSeats) mismatch = `bad seat count ${intent.seats}`;
    else if (uids.length !== seats) mismatch = "seat list does not match seat count";
    else if (!isTeam && (seats !== 1 || uids[0] !== intent.uid)) mismatch = "self seat must cover only the payer";
    else if (intent.amountPaise !== seats * TEAM_SEAT.amountPaisePerSeat) mismatch = "intent amount differs from price table";
    else if (Number(payment.amount) !== intent.amountPaise) mismatch = `captured amount ${payment.amount} != expected ${intent.amountPaise}`;
    else if (String(payment.currency || "").toUpperCase() !== "INR") mismatch = `currency ${payment.currency}`;
    else if (payment.status && payment.status !== "captured") mismatch = `payment status ${payment.status}`;

    // Reads must all happen before writes.
    const planRef = db.collection("team_plans").doc(teamId || "_none");
    const planSnap = mismatch ? null : await tx.get(planRef);
    const memberSnaps: any[] = mismatch ? [] : await Promise.all(uids.map(u => tx.get(db.collection("team_members").doc(u))));

    if (!mismatch && !isTeam) {
      const m = memberSnaps[0]?.exists ? memberSnaps[0].data() : null;
      if (!m || !isActive(m.status) || teamIdOf(m) !== teamId) mismatch = "payer is no longer an active member of this team";
    }
    if (mismatch) {
      tx.update(intentRef, { status: "mismatch", mismatchReason: mismatch, razorpayPaymentId: paymentId, updatedAt: now.toISOString() });
      return { status: "mismatch", reason: mismatch };
    }

    let newUntil: string;
    let covered = 0;
    if (isTeam) {
      const cur = planSnap?.exists ? ms(planSnap.data()?.paidUntil) : 0;
      newUntil = new Date(Math.max(cur, nowMs) + TEAM_SEAT.periodDays * DAY_MS).toISOString();
      memberSnaps.forEach((snap: any, i: number) => {
        if (!snap?.exists) return;
        const m = snap.data() || {};
        if (!isActive(m.status) || teamIdOf(m) !== teamId) return;          // left the team since the order
        if (m.teamPlanSource === "self" && ms(m.teamPlanUntil) > nowMs) return; // started paying themselves
        tx.update(snap.ref, { teamPlanUntil: newUntil, teamPlanSource: "team", updatedAt: now.toISOString() });
        covered++;
      });
      tx.set(planRef, {
        teamId, paidUntil: newUntil, seats, paidByUid: intent.uid, coveredUids: uids,
        lastPaymentId: paymentId, lastOrderId: orderId, amountPaise: intent.amountPaise, updatedAt: now.toISOString(),
      }, { merge: true });
    } else {
      const m = memberSnaps[0].data() || {};
      const cur = m.teamPlanSource === "self" ? ms(m.teamPlanUntil) : 0;
      newUntil = new Date(Math.max(cur, nowMs) + TEAM_SEAT.periodDays * DAY_MS).toISOString();
      tx.update(memberSnaps[0].ref, { teamPlanUntil: newUntil, teamPlanSource: "self", updatedAt: now.toISOString() });
      covered = 1;
    }

    tx.update(intentRef, { status: "fulfilled", fulfilledAt: now.toISOString(), razorpayPaymentId: paymentId, paidUntil: newUntil, coveredCount: covered });
    tx.set(ledgerRef, {
      paymentId, orderId, uid: intent.uid, planKey: intent.planKey, kind: "team_seat", source: isTeam ? "team_admin" : "self",
      teamId, seats, coveredCount: covered, paidUntil: newUntil,
      amountPaise: intent.amountPaise, creditsGranted: 0, balanceBefore: null, balanceAfter: null, createdAt: now.toISOString(),
    });
    return { status: "fulfilled", covered };
  });
}