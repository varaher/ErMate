import crypto from "crypto";
import { TEAM_SEAT, TEAM_SEAT_PLAN_KEYS } from "../../src/lib/pricing.ts";
import { LIVE_STATUSES } from "./autopay.ts";

/**
 * ErMate Team plan — ₹300 per member per month (2 Dec 2026; payment-integrity revision after re-audit).
 *
 * Two ways to pay, never both for the same doctor:
 *  - "team": a Team Admin pays ₹300 × billable members in one payment.
 *  - "self": a member pays ₹300 for their own seat.
 *
 * Billable (charged in the admin's payment) = active, verified members of the team EXCEPT doctors who:
 *  - pay for their own seat (users/{uid}.selfSeatUntil in the future), or
 *  - have the ₹350 AutoPay live, or
 *  - have their own Individual Pro period running (₹600 starter etc.) — left out until it ends
 *    (Neeraj, 2 Dec 2026). They are still COVERED by the team payment at no charge, so there is no
 *    gap when their own period ends mid-month (same rule as doctors who join mid-month).
 *
 * Where coverage lives (written only by the signed webhook):
 *  - team-funded:  team_members/{uid}.teamPlanUntil + teamPlanSource "team" (ends when they leave the team)
 *  - self-funded:  users/{uid}.selfSeatUntil  — the doctor's own purchase, kept if they leave or change
 *                  team (Neeraj, 2 Dec 2026); mirrored on team_members for the roster view.
 *  Clients cannot write any of these (firestore.rules: team_members allows only `shift`; users locks
 *  selfSeatUntil / tierExpiresAt / hasPurchased).
 *
 * Checkout coordination (PAY-TEAM-01/05): team_plan_checkouts/{teamId} holds the team's open checkouts
 * for CHECKOUT_HOLD_MS. While the admin's team order is open, nobody it covers can start a self seat, and
 * the admin cannot start while a member's self-seat order is open. A second tap or a second device gets the
 * SAME open order back instead of a new one. Open checkouts are shown again after reload / on other devices.
 *
 * A seat gives Pro access only: ZERO AI credits.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const RENEW_WINDOW_MS = TEAM_SEAT.renewWindowDays * DAY_MS;
export const CHECKOUT_HOLD_MS = 20 * 60 * 1000;

const isActive = (s: unknown) => ["active", "active (joined)"].includes(String(s || "").trim().toLowerCase());
const HOD = new Set(["hod", "hod / department lead", "hod / shift lead"]);
const teamIdOf = (m: any) => String(m?.teamId || m?.hospitalId || "").trim();
const ms = (v: unknown) => { const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : 0; };
const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });
const isProTier = (tier: unknown) => String(tier || "").toLowerCase().includes("individual pro");

/** Same rule as isTeamAdmin() in server/routes/team.routes.ts. */
function isAdminMember(m: any): boolean {
  if (!m || !isActive(m.status)) return false;
  if (m.isTeamAdmin === true || m.teamRole === "admin" || m.isAdmin === true) return true;
  return m.membershipVerified === true && HOD.has(String(m.role || "").trim().toLowerCase());
}

/** The end of a doctor's own self-paid seat (users doc is the source; older seats only on team_members). */
function selfSeatEnd(user: any, member: any): number {
  const fromUser = ms(user?.selfSeatUntil);
  const fromMember = member?.teamPlanSource === "self" ? ms(member?.teamPlanUntil) : 0;
  return Math.max(fromUser, fromMember);
}

/** End of the doctor's own Individual Pro period (₹600 starter / ₹350). Open-ended legacy grants count as running. */
function ownPlanEnd(user: any, now: number): number {
  if (!isProTier(user?.subscriptionTier)) return 0;
  const end = ms(user?.tierExpiresAt);
  return end || (user?.tierExpiresAt ? 0 : now + 365 * DAY_MS);
}

export function isTeamSeatPlanKey(planKey: unknown): boolean {
  return typeof planKey === "string" && TEAM_SEAT_PLAN_KEYS.includes(planKey);
}

type Reason = "" | "pays_self" | "autopay_350" | "own_plan";

interface SeatMember {
  uid: string;
  name: string;
  role: string;
  billable: boolean;
  reason: Reason;
  reasonUntil: string;
  coveredUntil: string;
  source: string;
}

interface OpenCheckout { orderId: string; uid: string; at: number; uids?: string[]; amount?: number; seats?: number }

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

async function getAllDocs(db: any, collection: string, ids: string[]): Promise<Map<string, any>> {
  const out = new Map<string, any>();
  const refs = ids.map(id => db.collection(collection).doc(id));
  for (let i = 0; i < refs.length; i += 300) {
    const chunk = refs.slice(i, i + 300);
    if (!chunk.length) continue;
    const snaps = await db.getAll(...chunk);
    snaps.forEach((s: any) => { if (s.exists) out.set(s.id, s.data() || {}); });
  }
  return out;
}

function classify(m: any, user: any, autopayStatus: string, now: number): SeatMember {
  const selfEnd = selfSeatEnd(user, m);
  const ap = (LIVE_STATUSES as readonly string[]).includes(autopayStatus || "");
  const own = ownPlanEnd(user, now);
  let reason: Reason = "";
  let reasonUntil = "";
  if (selfEnd > now) { reason = "pays_self"; reasonUntil = new Date(selfEnd).toISOString(); }
  else if (ap) reason = "autopay_350";
  else if (own > now) { reason = "own_plan"; reasonUntil = new Date(own).toISOString(); }
  const teamEnd = m.teamPlanSource === "team" ? ms(m.teamPlanUntil) : 0;
  const coveredEnd = Math.max(teamEnd, selfEnd);
  return {
    uid: m.uid,
    name: String(m.name || m.email || "Doctor"),
    role: String(m.role || ""),
    billable: reason === "",
    reason,
    reasonUntil,
    coveredUntil: coveredEnd > now ? new Date(coveredEnd).toISOString() : "",
    source: coveredEnd > now ? (selfEnd >= teamEnd ? "self" : "team") : "",
  };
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
  const ids = raw.map((m: any) => m.uid);
  const [users, autopay] = await Promise.all([getAllDocs(db, "users", ids), getAllDocs(db, "autopaySubscriptions", ids)]);

  const members = raw.map((m: any) => classify(m, users.get(m.uid), String(autopay.get(m.uid)?.status || ""), now));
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

/** Open (unexpired, unpaid) checkouts of a team. Reads each order's intent so finished orders are ignored. */
async function openCheckouts(read: (ref: any) => Promise<any>, db: any, data: any, now: number): Promise<{ team: OpenCheckout | null; self: Map<string, OpenCheckout> }> {
  const isOpen = async (c: any): Promise<boolean> => {
    if (!c || typeof c !== "object") return false;
    if (now - Number(c.at || 0) > CHECKOUT_HOLD_MS) return false;
    const orderId = String(c.orderId || "");
    if (!orderId) return false;
    if (orderId.startsWith("starting_")) return now - Number(c.at || 0) < 60 * 1000;
    const snap = await read(db.collection("paymentIntents").doc(orderId));
    return snap.exists && snap.data()?.status === "created";
  };
  const team = (await isOpen(data?.team)) ? (data.team as OpenCheckout) : null;
  const self = new Map<string, OpenCheckout>();
  for (const [u, c] of Object.entries<any>(data?.self || {})) {
    if (await isOpen(c)) self.set(u, c as OpenCheckout);
  }
  return { team, self };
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
  /** A checkout this doctor started that is not finished yet (survives reload, logout and other devices). */
  myOpenOrder?: { orderId: string; mode: "team" | "self"; amountPaise: number; startedAt: string } | null;
  /** Someone else's open checkout that blocks paying right now. */
  blockedBy?: string;
  message?: string;
}

function reasonText(x: SeatMember): string {
  if (x.reason === "pays_self") return `Pays for own seat${x.reasonUntil ? ` until ${day(x.reasonUntil)}` : ""}`;
  if (x.reason === "autopay_350") return "Has ₹350 AutoPay";
  if (x.reason === "own_plan") return `Own Pro plan until ${day(x.reasonUntil)}`;
  return "";
}

function adminBlock(ctx: TeamContext, now: number): string {
  if (!ctx.isAdmin) return "Only a Team Admin can pay for the whole team.";
  if (ctx.billable.length === 0) return "Every member already has their own plan. Nothing to pay now.";
  if (ctx.billable.length > TEAM_SEAT.maxSeats) return "This team is larger than the online limit. Please contact support.";
  if (ms(ctx.paidUntil) - now > RENEW_WINDOW_MS) return `Team plan is paid until ${day(ctx.paidUntil)}. You can renew from ${TEAM_SEAT.renewWindowDays} days before.`;
  return "";
}

function selfBlock(ctx: TeamContext, now: number): string {
  const mine = ctx.members.find(m => m.uid === ctx.uid);
  if (!mine) return "Create or join a team first.";
  if (mine.reason === "autopay_350") return "You already have the ₹350 AutoPay. Cancel it in your plan settings to switch to the ₹300 team seat.";
  if (mine.source === "team" && mine.coveredUntil) return `Your team already covers you until ${day(mine.coveredUntil)}.`;
  if (mine.reason === "pays_self" && ms(mine.reasonUntil) - now > RENEW_WINDOW_MS) return `Your seat is paid until ${day(mine.reasonUntil)}. You can renew from ${TEAM_SEAT.renewWindowDays} days before.`;
  return "";
}

export async function getTeamPlanView(db: any, uid: string, now: number = Date.now()): Promise<TeamPlanView> {
  const r = await loadContext(db, uid, now);
  if (r.ok === false) return { available: false, pricePerSeatPaise: TEAM_SEAT.amountPaisePerSeat, message: r.message };
  const ctx = r.ctx;
  const mine = ctx.members.find(m => m.uid === uid);

  const coSnap = await db.collection("team_plan_checkouts").doc(ctx.teamId).get();
  const open = await openCheckouts((ref: any) => ref.get(), db, coSnap.exists ? coSnap.data() : null, now);
  let myOpenOrder: TeamPlanView["myOpenOrder"] = null;
  let blockedBy = "";
  if (open.team && open.team.uid === uid && !open.team.orderId.startsWith("starting_")) {
    myOpenOrder = { orderId: open.team.orderId, mode: "team", amountPaise: Number(open.team.amount || 0), startedAt: new Date(open.team.at).toISOString() };
  } else if (open.self.get(uid) && !open.self.get(uid)!.orderId.startsWith("starting_")) {
    const c = open.self.get(uid)!;
    myOpenOrder = { orderId: c.orderId, mode: "self", amountPaise: TEAM_SEAT.amountPaisePerSeat, startedAt: new Date(c.at).toISOString() };
  } else if (open.team && open.team.uid !== uid) {
    blockedBy = "A Team Admin has started paying for the team. Please wait a few minutes, then refresh.";
  }
  const selfOpenOthers = [...open.self.keys()].filter(u => u !== uid);

  const aBlock = adminBlock(ctx, now) ||
    (ctx.isAdmin && selfOpenOthers.some(u => ctx.billable.some(b => b.uid === u))
      ? "A member is paying for their own seat right now. Try again in a few minutes." : "");
  const sBlock = selfBlock(ctx, now) || (open.team && open.team.uid !== uid ? "Your Team Admin is paying for the team right now." : "");

  return {
    available: true,
    teamId: ctx.teamId,
    teamName: ctx.teamName,
    pricePerSeatPaise: TEAM_SEAT.amountPaisePerSeat,
    isAdmin: ctx.isAdmin,
    teamPaidUntil: ms(ctx.paidUntil) > 0 ? ctx.paidUntil : "",
    billableCount: ctx.billable.length,
    amountPaise: ctx.billable.length * TEAM_SEAT.amountPaisePerSeat,
    canAdminPay: ctx.isAdmin && !aBlock && !myOpenOrder,
    adminPayReason: ctx.isAdmin ? aBlock : "",
    excluded: ctx.isAdmin ? ctx.members.filter(m => !m.billable).map(m => ({ name: m.name, reason: reasonText(m) })) : undefined,
    members: ctx.isAdmin
      ? ctx.members.map(m => ({ name: m.name, role: m.role, covered: !!m.coveredUntil, until: m.coveredUntil, source: m.source, billable: m.billable }))
      : undefined,
    myCoveredUntil: mine?.coveredUntil || "",
    mySource: mine?.source || "",
    canSelfPay: !sBlock && !myOpenOrder,
    selfPayReason: sBlock,
    myOpenOrder,
    blockedBy,
  };
}

export type CreateSeatOrderResult =
  | { status: "created" | "reused"; orderId: string; amount: number; currency: "INR"; seats: number; planKey: string }
  | { status: "error"; http: number; message: string };

/**
 * Creates (or returns the already open) one-time Razorpay order for the team (admin) or the caller (self).
 * The amount and the seat list are computed here only. A transaction on team_plan_checkouts/{teamId}
 * makes sure two devices / two admins / admin + member cannot open overlapping checkouts.
 */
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

  // 1. Reserve the checkout (or find the open one) in a transaction.
  const coRef = db.collection("team_plan_checkouts").doc(ctx.teamId);
  const placeholder = `starting_${crypto.randomUUID()}`;
  const reserve = await db.runTransaction(async (tx: any) => {
    const snap = await tx.get(coRef);
    const open = await openCheckouts((ref: any) => tx.get(ref), db, snap.exists ? snap.data() : null, now);
    if (mode === "team") {
      if (open.team) {
        if (open.team.orderId.startsWith("starting_")) return { kind: "busy", message: "A payment is being started on another device. Try again in a minute." };
        if (open.team.uid !== uid) return { kind: "busy", message: "Another Team Admin has started paying for the team. Please wait a few minutes." };
        if (Number(open.team.amount) === amount) return { kind: "reuse", orderId: open.team.orderId, seats: Number(open.team.seats || seats) };
        return { kind: "busy", message: "Your earlier payment for a different team size is still open. Finish or close it, then try again in 20 minutes." };
      }
      const selfOpen = coveredUids.filter(u => open.self.has(u));
      if (selfOpen.length) return { kind: "busy", message: "A member is paying for their own seat right now. Try again in a few minutes." };
      tx.set(coRef, { team: { orderId: placeholder, uid, at: now, uids: coveredUids, amount, seats }, updatedAt: new Date(now).toISOString() }, { merge: true });
    } else {
      if (open.team && (open.team.uids || []).includes(uid)) return { kind: "busy", message: "Your Team Admin is paying for the team right now." };
      const mine = open.self.get(uid);
      if (mine) {
        if (mine.orderId.startsWith("starting_")) return { kind: "busy", message: "A payment is being started on another device. Try again in a minute." };
        return { kind: "reuse", orderId: mine.orderId, seats: 1 };
      }
      tx.set(coRef, { self: { [uid]: { orderId: placeholder, uid, at: now } }, updatedAt: new Date(now).toISOString() }, { merge: true });
    }
    return { kind: "reserved" };
  });

  if (reserve.kind === "busy") return { status: "error", http: 409, message: reserve.message };
  if (reserve.kind === "reuse") {
    return { status: "reused", orderId: reserve.orderId, amount, currency: "INR", seats: reserve.seats, planKey };
  }

  // 2. Create the Razorpay order and its intent; release the reservation if that fails.
  const clear = async () => {
    const field = mode === "team" ? "team" : `self.${uid}`;
    await coRef.update({ [field]: null }).catch(() => undefined);
  };
  try {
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
    const entry = mode === "team"
      ? { team: { orderId: order.id, uid, at: now, uids: coveredUids, amount, seats } }
      : { self: { [uid]: { orderId: order.id, uid, at: now } } };
    await coRef.set({ ...entry, updatedAt: new Date().toISOString() }, { merge: true });
    return { status: "created", orderId: order.id, amount, currency: "INR", seats, planKey };
  } catch (err) {
    await clear();
    throw err;
  }
}

/** True when this Razorpay order is a Team plan order (so the normal ₹600 / recharge fulfilment must not touch it). */
export async function isTeamSeatOrder(db: any, orderId: unknown): Promise<boolean> {
  if (typeof orderId !== "string" || !orderId) return false;
  const snap = await db.collection("paymentIntents").doc(orderId).get();
  return snap.exists && isTeamSeatPlanKey(snap.data()?.planKey);
}

export type SeatFulfillResult =
  | { status: "fulfilled"; covered: number; needsReview: boolean }
  | { status: "duplicate" }
  | { status: "unknown_order" }
  | { status: "mismatch"; reason: string };

/**
 * Signed-webhook fulfilment for a captured Team plan payment. Idempotent (intent status + creditLedger/{paymentId}).
 * Everything is read and written in ONE transaction. Never refunds or changes the captured payment:
 * when charged seats and covered doctors differ, the payment is marked needsReview with the details,
 * and it appears in the admin portal's Team Health page.
 */
export async function fulfillTeamSeatPayment(db: any, payment: any, now: Date = new Date()): Promise<SeatFulfillResult> {
  const orderId: string | undefined = payment?.order_id;
  const paymentId: string | undefined = payment?.id;
  if (!orderId || !paymentId) return { status: "unknown_order" };
  const intentRef = db.collection("paymentIntents").doc(orderId);
  const ledgerRef = db.collection("creditLedger").doc(paymentId);
  const nowMs = now.getTime();
  const nowIso = now.toISOString();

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
    const chargedUids: string[] = Array.isArray(intent.coveredUids) ? intent.coveredUids.map(String) : [];
    const isTeam = intent.planKey === TEAM_SEAT.planKeyTeam;
    const payer = String(intent.uid || "");

    let mismatch = "";
    if (!teamId) mismatch = "no team on intent";
    else if (!Number.isInteger(seats) || seats < 1 || seats > TEAM_SEAT.maxSeats) mismatch = `bad seat count ${intent.seats}`;
    else if (chargedUids.length !== seats) mismatch = "seat list does not match seat count";
    else if (!isTeam && (seats !== 1 || chargedUids[0] !== payer)) mismatch = "self seat must cover only the payer";
    else if (intent.amountPaise !== seats * TEAM_SEAT.amountPaisePerSeat) mismatch = "intent amount differs from price table";
    else if (Number(payment.amount) !== intent.amountPaise) mismatch = `captured amount ${payment.amount} != expected ${intent.amountPaise}`;
    else if (String(payment.currency || "").toUpperCase() !== "INR") mismatch = `currency ${payment.currency}`;
    else if (payment.status && payment.status !== "captured") mismatch = `payment status ${payment.status}`;
    if (mismatch) {
      tx.update(intentRef, { status: "mismatch", mismatchReason: mismatch, razorpayPaymentId: paymentId, needsReview: true, updatedAt: nowIso });
      return { status: "mismatch", reason: mismatch };
    }

    // ---- Reads (all before any write) ----
    const coRef = db.collection("team_plan_checkouts").doc(teamId);
    const coSnap = await tx.get(coRef);
    const planRef = db.collection("team_plans").doc(teamId);
    const planSnap = isTeam ? await tx.get(planRef) : null;
    const teamMembersSnap = isTeam ? await tx.get(db.collection("team_members").where("hospitalId", "==", teamId)) : null;
    const payerMemberSnap = !isTeam ? await tx.get(db.collection("team_members").doc(payer)) : null;
    const userIds = isTeam
      ? (teamMembersSnap!.docs as any[]).map((d: any) => d.id)
      : [payer];
    const userSnaps: any[] = userIds.length ? await tx.getAll(...userIds.map(u => db.collection("users").doc(u))) : [];
    const users = new Map<string, any>(userSnaps.filter((s: any) => s.exists).map((s: any) => [s.id, s.data() || {}]));

    // ---- Writes ----
    let newUntil: string;
    const review: Record<string, any> = {};
    let covered = 0;

    if (isTeam) {
      const cur = planSnap?.exists ? ms(planSnap.data()?.paidUntil) : 0;
      newUntil = new Date(Math.max(cur, nowMs) + TEAM_SEAT.periodDays * DAY_MS).toISOString();
      const coveredUids: string[] = [];
      const selfPayingCharged: string[] = [];
      const joinedDuringCheckout: string[] = [];
      const activeIds = new Set<string>();
      for (const d of teamMembersSnap!.docs as any[]) {
        const m = d.data() || {};
        if (!isActive(m.status) || m.membershipVerified !== true || teamIdOf(m) !== teamId) continue;
        activeIds.add(d.id);
        if (selfSeatEnd(users.get(d.id), m) > nowMs) {          // pays for their own seat: never overwrite
          if (chargedUids.includes(d.id)) selfPayingCharged.push(d.id);
          continue;
        }
        tx.update(d.ref, { teamPlanUntil: newUntil, teamPlanSource: "team", updatedAt: nowIso });
        coveredUids.push(d.id);
        if (!chargedUids.includes(d.id)) joinedDuringCheckout.push(d.id); // free until next payment (agreed policy)
      }
      const leftBeforePayment = chargedUids.filter(u => !activeIds.has(u));
      covered = coveredUids.length;
      Object.assign(review, {
        chargedSeats: seats,
        chargedUids,
        coveredUids,
        coveredCount: covered,
        overpaidSeats: selfPayingCharged.length + leftBeforePayment.length,
        selfPayingCharged,
        leftBeforePayment,
        joinedDuringCheckout,
      });
      tx.set(planRef, {
        teamId, paidUntil: newUntil, seats, paidByUid: payer, chargedUids, coveredUids,
        lastPaymentId: paymentId, lastOrderId: orderId, amountPaise: intent.amountPaise, updatedAt: nowIso,
      }, { merge: true });
    } else {
      const user = users.get(payer) || {};
      const m = payerMemberSnap?.exists ? payerMemberSnap.data() || {} : null;
      const cur = selfSeatEnd(user, m);
      newUntil = new Date(Math.max(cur, nowMs) + TEAM_SEAT.periodDays * DAY_MS).toISOString();
      // The doctor's own purchase lives on users/{uid} and survives leaving / changing team.
      tx.set(db.collection("users").doc(payer), { selfSeatUntil: newUntil }, { merge: true });
      const stillMember = !!m && isActive(m.status) && teamIdOf(m) === teamId;
      if (stillMember) {
        tx.update(payerMemberSnap!.ref, { teamPlanUntil: newUntil, teamPlanSource: "self", updatedAt: nowIso });
      }
      const teamCovered = !!m && m.teamPlanSource === "team" && ms(m.teamPlanUntil) > nowMs;
      covered = 1;
      Object.assign(review, {
        chargedSeats: 1, coveredCount: 1,
        overpaidSeats: teamCovered ? 1 : 0,
        paidWhileTeamCovered: teamCovered,
        leftBeforePayment: stillMember ? [] : [payer],
      });
    }

    const needsReview = Number(review.overpaidSeats || 0) > 0;
    const field = isTeam ? "team" : `self.${payer}`;
    if (coSnap.exists) tx.update(coRef, { [field]: null, updatedAt: nowIso });

    tx.update(intentRef, {
      status: "fulfilled", fulfilledAt: nowIso, razorpayPaymentId: paymentId, paidUntil: newUntil,
      coveredCount: covered, needsReview, reconciliation: review,
    });
    tx.set(ledgerRef, {
      paymentId, orderId, uid: payer, planKey: intent.planKey, kind: "team_seat", source: isTeam ? "team_admin" : "self",
      teamId, seats, coveredCount: covered, paidUntil: newUntil, needsReview, reconciliation: review,
      amountPaise: intent.amountPaise, creditsGranted: 0, balanceBefore: null, balanceAfter: null, createdAt: nowIso,
    });
    return { status: "fulfilled", covered, needsReview };
  });
}