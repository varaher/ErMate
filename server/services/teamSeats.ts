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
 * Checkout coordination (PAY-TEAM-01/05/07/08): team_plan_checkouts/{teamId} holds the team's open checkouts.
 * While the admin's team order is open, nobody it covers can start a self seat, and the admin cannot start
 * while a member's self-seat order is open. A second tap or a second device gets the SAME open order back.
 * A checkout stays open while its order could still be paid: it is released only when the order is fulfilled,
 * or — after CHECKOUT_HOLD_MS — when Razorpay itself confirms no payment was authorised or captured on it
 * (the intent is then marked "abandoned"). Time alone never releases an order. Every release or replace
 * checks the order id / reservation id, so a late webhook or a failed request never clears a newer checkout.
 * Razorpay Checkout is opened with a 15-minute timeout (TeamPlanCard), shorter than the hold.
 * If an abandoned order is still paid later (e.g. a delayed UPI approval), the money is kept: the payment is
 * applied and flagged for review as a second payment for the same period — never discarded.
 *
 * ErMate Team Subscription Policy V1 (approved by Neeraj, 2 Dec 2026):
 *  - One common 30-day cycle per team. Full seat ₹300 (GST incl.); proration ₹10 per uncovered day.
 *  - A doctor with their own Individual Pro (₹600 starter / ₹350 AutoPay already switched off) keeps every
 *    purchased day; in the admin's payment they are charged only for the days of the UPCOMING team cycle
 *    after their own paid-through date: ₹0 if their plan covers the whole cycle, ₹10 × uncovered days if it
 *    ends inside the cycle, ₹300 if it has ended. Days are counted by IST calendar date:
 *    uncovered days = IST date of cycle end − IST date of their paid-through date (0–30).
 *  - A doctor whose ₹350 AutoPay is still live is NOT charged (their own renewal is unresolved) until they
 *    confirm "Switch to Team Plan" (cancels future ₹350 renewals, keeps paid days) — then the rule above applies.
 *  - Doctors approved mid-cycle are covered free until the next renewal; doctors paying their own ₹300 seat
 *    keep their own renewal date and are never in the admin's bill.
 *  - The exact per-doctor breakdown is frozen in the payment intent; the webhook validates the captured
 *    amount against it, never against the roster at payment time.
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
/** ₹10 per day = ₹300 / 30 days, in paise. */
export const PER_DAY_PAISE = Math.round(TEAM_SEAT.amountPaisePerSeat / TEAM_SEAT.periodDays);
const IST_OFFSET_MS = 330 * 60 * 1000;
/** IST calendar day number of an instant. */
const istDay = (t: number) => Math.floor((t + IST_OFFSET_MS) / DAY_MS);
/**
 * Days of the upcoming team cycle NOT covered by the doctor's own plan (0–30), by IST calendar date.
 * ownEnd <= cycleStart → full cycle (30); ownEnd >= cycleEnd → 0.
 */
export function uncoveredDays(ownEnd: number, cycleStart: number, cycleEnd: number): number {
  const full = TEAM_SEAT.periodDays;
  if (!ownEnd || ownEnd <= cycleStart) return full;
  if (ownEnd >= cycleEnd) return 0;
  return Math.max(0, Math.min(full, istDay(cycleEnd) - istDay(ownEnd)));
}

/** Same rule as isTeamAdmin() in server/routes/team.routes.ts. */
function isAdminMember(m: any): boolean {
  if (!m || !isActive(m.status)) return false;
  // TEAM-A01 (16 Dec 2026): paying for the team is an admin action — the membership must be approved.
  if (m.membershipVerified !== true) return false;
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
  /** Policy V1 billing for the upcoming team cycle. */
  plan: "none" | "own_pro" | "autopay_350" | "own_seat";
  paidThrough: string;     // own plan's paid-through date ("" if none)
  coverStart: string;      // when team-funded access starts for billing
  billableDays: number;    // 0–30
  amountPaise: number;     // billableDays × ₹10
}

/**
 * PAY-TEAM-11: the paid-until date a new payment would extend — "" when nothing is running (first payment
 * or a lapsed plan). Taken at order time (intent.periodBase) and again at fulfilment: another payment for
 * the same period happened in between exactly when the value at fulfilment is non-empty and different.
 * Two legitimate payments months apart after a lapse both see "" and are NOT flagged.
 */
function runningBase(untilMs: number, now: number): string {
  return untilMs > now ? new Date(untilMs).toISOString() : "";
}

/** One frozen line of the admin's bill (stored in the payment intent). */
export interface BillLine {
  uid: string;
  name: string;
  role: string;
  plan: SeatMember["plan"];
  paidThrough: string;
  coverStart: string;
  billableDays: number;
  amountPaise: number;
}

interface OpenCheckout { orderId: string; uid: string; at: number; uids?: string[]; amount?: number; seats?: number }

interface TeamContext {
  me: any;
  uid: string;
  teamId: string;
  teamName: string;
  isAdmin: boolean;
  paidUntil: string;
  cycleStart: number;
  cycleEnd: number;
  members: SeatMember[];
  billable: SeatMember[];
  autopayStatus: Map<string, string>;
  users: Map<string, any>;
}

/** The upcoming team cycle a payment made now would buy. */
function upcomingCycle(paidUntil: string, now: number): { cycleStart: number; cycleEnd: number } {
  const cycleStart = Math.max(ms(paidUntil), now);
  return { cycleStart, cycleEnd: cycleStart + TEAM_SEAT.periodDays * DAY_MS };
}

const toLine = (m: SeatMember): BillLine => ({
  uid: m.uid, name: m.name, role: m.role, plan: m.plan, paidThrough: m.paidThrough,
  coverStart: m.coverStart, billableDays: m.billableDays, amountPaise: m.amountPaise,
});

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

function classify(m: any, user: any, autopayStatus: string, now: number, cycleStart: number, cycleEnd: number): SeatMember {
  const selfEnd = selfSeatEnd(user, m);
  const ap = (LIVE_STATUSES as readonly string[]).includes(autopayStatus || "");
  const own = ownPlanEnd(user, now);
  const teamEnd = m.teamPlanSource === "team" ? ms(m.teamPlanUntil) : 0;
  const coveredEnd = Math.max(teamEnd, selfEnd);
  const isoOr = (t: number) => (t > 0 ? new Date(t).toISOString() : "");

  let reason: Reason = "";
  let reasonUntil = "";
  let plan: SeatMember["plan"] = "none";
  let billableDays: number = TEAM_SEAT.periodDays;
  let coverStart = new Date(cycleStart).toISOString();
  if (selfEnd > now) {
    reason = "pays_self"; reasonUntil = isoOr(selfEnd); plan = "own_seat"; billableDays = 0; coverStart = "";
  } else if (ap) {
    // Own ₹350 renewal unresolved: never charged in the admin's bill until they switch (Policy V1, Rule 3).
    reason = "autopay_350"; reasonUntil = isoOr(own); plan = "autopay_350"; billableDays = 0; coverStart = "";
  } else if (own > now) {
    plan = "own_pro";
    billableDays = uncoveredDays(own, cycleStart, cycleEnd);
    if (billableDays === 0) { reason = "own_plan"; reasonUntil = isoOr(own); coverStart = ""; }
    else if (own > cycleStart) coverStart = isoOr(own);
  }
  return {
    uid: m.uid,
    name: String(m.name || m.email || "Doctor"),
    role: String(m.role || ""),
    billable: billableDays > 0,
    reason,
    reasonUntil,
    coveredUntil: coveredEnd > now ? new Date(coveredEnd).toISOString() : "",
    source: coveredEnd > now ? (selfEnd >= teamEnd ? "self" : "team") : "",
    plan,
    paidThrough: plan === "own_pro" || plan === "autopay_350" ? isoOr(own) : plan === "own_seat" ? isoOr(selfEnd) : "",
    coverStart,
    billableDays,
    amountPaise: billableDays * PER_DAY_PAISE,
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

  const plan = planSnap.exists ? planSnap.data() || {} : {};
  const team = teamSnap.exists ? teamSnap.data() || {} : {};
  const paidUntil = String(plan.paidUntil || "");
  const { cycleStart, cycleEnd } = upcomingCycle(paidUntil, now);
  const members = raw.map((m: any) => classify(m, users.get(m.uid), String(autopay.get(m.uid)?.status || ""), now, cycleStart, cycleEnd));
  const autopayStatus = new Map<string, string>(ids.map((id: string) => [id, String(autopay.get(id)?.status || "")]));
  return {
    ok: true,
    ctx: {
      me, uid, teamId,
      teamName: String(team.teamName || me.teamName || me.hospitalName || "Your team"),
      isAdmin: isAdminMember(me),
      paidUntil,
      cycleStart,
      cycleEnd,
      members,
      billable: members.filter(m => m.billable),
      autopayStatus,
      users,
    },
  };
}

/** Open (unexpired, unpaid) checkouts of a team. Reads each order's intent so finished orders are ignored. */
async function openCheckouts(read: (ref: any) => Promise<any>, db: any, data: any, now: number): Promise<{ team: OpenCheckout | null; self: Map<string, OpenCheckout> }> {
  const isOpen = async (c: any): Promise<boolean> => {
    if (!c || typeof c !== "object") return false;
    const orderId = String(c.orderId || "");
    if (!orderId) return false;
    // A reservation whose order was never created (server stopped mid-way) is released after 2 minutes.
    if (orderId.startsWith("starting_")) return now - Number(c.at || 0) < 2 * 60 * 1000;
    // PAY-TEAM-07: open until fulfilled / mismatched / confirmed abandoned with Razorpay — never by time alone.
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

/**
 * PAY-TEAM-07: for checkouts older than CHECKOUT_HOLD_MS whose intent is still "created", ask Razorpay
 * whether the order can still turn into money. Only when the order has no authorised / captured payment
 * (and is not "paid") is the intent marked "abandoned", which releases the checkout. Any doubt (API error)
 * keeps it open. Runs outside transactions (network); the transaction then reads the intent status.
 */
async function reconcileStaleCheckouts(db: any, rz: any, teamId: string, now: number): Promise<void> {
  if (!rz) return;
  const snap = await db.collection("team_plan_checkouts").doc(teamId).get();
  if (!snap.exists) return;
  const data = snap.data() || {};
  const entries: any[] = [data.team, ...Object.values<any>(data.self || {})];
  for (const c of entries) {
    if (!c || typeof c !== "object") continue;
    const orderId = String(c.orderId || "");
    if (!orderId || orderId.startsWith("starting_")) continue;
    if (now - Number(c.at || 0) <= CHECKOUT_HOLD_MS) continue;
    const intentRef = db.collection("paymentIntents").doc(orderId);
    const intentSnap = await intentRef.get();
    if (!intentSnap.exists || intentSnap.data()?.status !== "created") continue;
    try {
      const order = await rz.orders.fetch(orderId);
      if (order?.status === "paid") continue; // captured — the webhook will fulfil it
      const payments = await rz.orders.fetchPayments(orderId);
      const items: any[] = Array.isArray(payments?.items) ? payments.items : [];
      // Keep open while any payment could still turn into money (authorised / captured / still in progress).
      if (items.some(p => ["authorized", "captured", "created", "pending"].includes(String(p?.status || "")))) continue;
      await db.runTransaction(async (tx: any) => {
        const fresh = await tx.get(intentRef);
        if (fresh.exists && fresh.data()?.status === "created") {
          tx.update(intentRef, { status: "abandoned", abandonedAt: new Date(now).toISOString(), razorpayOrderStatus: String(order?.status || "") });
        }
      });
    } catch (err: any) {
      console.warn(`[teamSeats] could not check order ${orderId}; keeping it open:`, err?.message || err);
    }
  }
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
  /** Policy V1: the admin's per-doctor bill for the upcoming cycle (admins only). */
  bill?: {
    cycleStart: string;
    nextRenewal: string;
    lines: (BillLine & { note: string })[];
    fullSeats: number;
    proratedSeats: number;
    notCharged: number;
    totalPaise: number;
  };
  /** PAY-TEAM-12: if this doctor buys an own seat now, it starts on this date (after days already paid). */
  selfSeatStartsOn?: string;
  /** Policy V1 Rule 3: this doctor has a live ₹350 AutoPay and can switch to the Team Plan. */
  mySwitch?: { paidThrough: string; teamPaidUntil: string; fundedBy: "team" | "not_yet" } | null;
  message?: string;
}

function reasonText(x: SeatMember): string {
  if (x.reason === "pays_self") return `Pays for own seat${x.reasonUntil ? ` until ${day(x.reasonUntil)}` : ""}`;
  if (x.reason === "autopay_350") return "On ₹350 AutoPay — not charged until they switch to Team Plan";
  if (x.reason === "own_plan") return `Own Pro plan covers this cycle (until ${day(x.reasonUntil)})`;
  return "";
}

function lineNote(x: SeatMember): string {
  if (x.billableDays === 0) return reasonText(x);
  if (x.plan === "own_pro" && x.billableDays < TEAM_SEAT.periodDays) return `Own plan until ${day(x.paidThrough)} · team pays ${x.billableDays} day${x.billableDays === 1 ? "" : "s"} × ₹${PER_DAY_PAISE / 100}`;
  return "Full month";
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
  if (mine.reason === "autopay_350") return "You are on the ₹350 AutoPay. Use \"Switch to Team Plan\" below — your paid days are kept.";
  if (mine.source === "team" && mine.coveredUntil) return `Your team already covers you until ${day(mine.coveredUntil)}.`;
  if (mine.reason === "pays_self" && ms(mine.reasonUntil) - now > RENEW_WINDOW_MS) return `Your seat is paid until ${day(mine.reasonUntil)}. You can renew from ${TEAM_SEAT.renewWindowDays} days before.`;
  return "";
}

export async function getTeamPlanView(db: any, uid: string, now: number = Date.now(), rz: any = null): Promise<TeamPlanView> {
  const r = await loadContext(db, uid, now);
  if (r.ok === false) return { available: false, pricePerSeatPaise: TEAM_SEAT.amountPaisePerSeat, message: r.message };
  const ctx = r.ctx;
  await reconcileStaleCheckouts(db, rz, ctx.teamId, now);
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
    amountPaise: ctx.billable.reduce((sum, m) => sum + m.amountPaise, 0),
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
    bill: ctx.isAdmin ? {
      cycleStart: new Date(ctx.cycleStart).toISOString(),
      nextRenewal: new Date(ctx.cycleEnd).toISOString(),
      lines: ctx.members.map(m => ({ ...toLine(m), note: lineNote(m) })),
      fullSeats: ctx.members.filter(m => m.billableDays === TEAM_SEAT.periodDays).length,
      proratedSeats: ctx.members.filter(m => m.billableDays > 0 && m.billableDays < TEAM_SEAT.periodDays).length,
      notCharged: ctx.members.filter(m => m.billableDays === 0).length,
      totalPaise: ctx.billable.reduce((sum, m) => sum + m.amountPaise, 0),
    } : undefined,
    selfSeatStartsOn: (() => {
      const u = ctx.users.get(uid);
      const start = Math.max(selfSeatEnd(u, ctx.me), ownPlanEnd(u, now), now);
      return start > now + 60_000 ? new Date(start).toISOString() : "";
    })(),
    mySwitch: mine?.reason === "autopay_350"
      ? { paidThrough: mine.paidThrough, teamPaidUntil: ms(ctx.paidUntil) > now ? ctx.paidUntil : "", fundedBy: ms(ctx.paidUntil) > now ? "team" : "not_yet" }
      : null,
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
  // Policy V1: the frozen per-doctor bill (team) — the webhook checks the captured amount against it.
  const lines: BillLine[] = mode === "team" ? ctx.billable.map(toLine) : [];
  const amount = mode === "team"
    ? lines.reduce((sum, l) => sum + l.amountPaise, 0)
    : TEAM_SEAT.amountPaisePerSeat;

  // The period this payment extends: a second paid order for the same period is flagged at fulfilment.
  const mineNow = ctx.members.find(m => m.uid === uid);
  const periodBase = mode === "team"
    ? runningBase(ms(ctx.paidUntil), now)
    : runningBase(selfSeatEnd(ctx.users.get(uid), ctx.me), now);

  // 0. PAY-TEAM-07: release checkouts whose old order Razorpay confirms can no longer be paid.
  await reconcileStaleCheckouts(db, rz, ctx.teamId, now);

  // 1. Reserve the checkout (or find the open one) in a transaction, re-checking eligibility inside it.
  const coRef = db.collection("team_plan_checkouts").doc(ctx.teamId);
  const placeholder = `starting_${crypto.randomUUID()}`;
  const reserve: any = await db.runTransaction(async (tx: any) => {
    const snap = await tx.get(coRef);
    const open = await openCheckouts((ref: any) => tx.get(ref), db, snap.exists ? snap.data() : null, now);

    // PAY-TEAM-13: the payer must still be an active, verified member of this team (and an admin for "team").
    const payerSnap = await tx.get(db.collection("team_members").doc(uid));
    const payerNow = payerSnap.exists ? payerSnap.data() || {} : null;
    if (!payerNow || !isActive(payerNow.status) || payerNow.membershipVerified !== true || teamIdOf(payerNow) !== ctx.teamId) {
      return { kind: "busy", message: "Your team membership changed. Please refresh." };
    }
    if (mode === "team" && !isAdminMember(payerNow)) {
      return { kind: "busy", message: "You are no longer a Team Admin, so you cannot pay for the team." };
    }
    if (mode === "team" && coveredUids.length) {
      const rosterNow = await tx.getAll(...coveredUids.map(u => db.collection("team_members").doc(u)));
      const gone = rosterNow.some((d: any) => {
        const m = d.exists ? d.data() || {} : null;
        return !m || !isActive(m.status) || m.membershipVerified !== true || teamIdOf(m) !== ctx.teamId;
      });
      if (gone) return { kind: "busy", message: "A member left the team just now. Please refresh to see the new amount." };
    }

    // Fresh reads so a payment that completed a moment ago is seen (stale billing context).
    if (mode === "team") {
      const planSnap = await tx.get(db.collection("team_plans").doc(ctx.teamId));
      const paidUntil = planSnap.exists ? String(planSnap.data()?.paidUntil || "") : "";
      if (ms(paidUntil) - now > RENEW_WINDOW_MS) return { kind: "busy", message: `Team plan is already paid until ${day(paidUntil)}.` };
      if (paidUntil !== ctx.paidUntil) return { kind: "busy", message: "The team plan was just paid. Please refresh." };
      const userSnaps: any[] = coveredUids.length ? await tx.getAll(...coveredUids.map(u => db.collection("users").doc(u))) : [];
      const apSnaps: any[] = coveredUids.length ? await tx.getAll(...coveredUids.map(u => db.collection("autopaySubscriptions").doc(u))) : [];
      if (userSnaps.some((u: any) => u.exists && ms(u.data()?.selfSeatUntil) > now)) {
        return { kind: "busy", message: "A member just paid for their own seat. Please refresh to see the new amount." };
      }
      // A member's own plan / AutoPay changed since the bill was shown → the bill would be wrong.
      const changed = lines.some((l, i) => {
        const fresh = classify({ uid: l.uid }, userSnaps[i]?.exists ? userSnaps[i].data() : null,
          String(apSnaps[i]?.exists ? apSnaps[i].data()?.status || "" : ""), now, ctx.cycleStart, ctx.cycleEnd);
        return fresh.amountPaise !== l.amountPaise;
      });
      if (changed) return { kind: "busy", message: "A member's own plan changed just now. Please refresh to see the new amount." };
    } else {
      const [uSnap, mSnap] = await Promise.all([
        tx.get(db.collection("users").doc(uid)),
        tx.get(db.collection("team_members").doc(uid)),
      ]);
      const m = mSnap.exists ? mSnap.data() || {} : {};
      if (m.teamPlanSource === "team" && ms(m.teamPlanUntil) > now) return { kind: "busy", message: `Your team already covers you until ${day(m.teamPlanUntil)}.` };
      const own = selfSeatEnd(uSnap.exists ? uSnap.data() : null, m);
      if (own - now > RENEW_WINDOW_MS) return { kind: "busy", message: `Your seat is already paid until ${day(new Date(own).toISOString())}.` };
    }

    if (mode === "team") {
      if (open.team) {
        if (open.team.orderId.startsWith("starting_")) return { kind: "busy", message: "A payment is being started on another device. Try again in a minute." };
        if (open.team.uid !== uid) return { kind: "busy", message: "Another Team Admin has started paying for the team. Please wait for it to finish." };
        // Same admin: reopen the SAME order (its own amount). Doctors added since are covered free until next month.
        return { kind: "reuse", orderId: open.team.orderId, seats: Number(open.team.seats || seats), amount: Number(open.team.amount || amount) };
      }
      const selfOpen = coveredUids.filter(u => open.self.has(u));
      if (selfOpen.length) return { kind: "busy", message: "A member is paying for their own seat right now. Try again in a few minutes." };
      tx.set(coRef, { team: { orderId: placeholder, uid, at: now, uids: coveredUids, amount, seats }, updatedAt: new Date(now).toISOString() }, { merge: true });
    } else {
      if (open.team && (open.team.uids || []).includes(uid)) return { kind: "busy", message: "Your Team Admin is paying for the team right now." };
      const mine = open.self.get(uid);
      if (mine) {
        if (mine.orderId.startsWith("starting_")) return { kind: "busy", message: "A payment is being started on another device. Try again in a minute." };
        return { kind: "reuse", orderId: mine.orderId, seats: 1, amount: TEAM_SEAT.amountPaisePerSeat };
      }
      tx.set(coRef, { self: { [uid]: { orderId: placeholder, uid, at: now } }, updatedAt: new Date(now).toISOString() }, { merge: true });
    }
    return { kind: "reserved" };
  });

  if (reserve.kind === "busy") return { status: "error", http: 409, message: reserve.message };
  if (reserve.kind === "reuse") {
    return { status: "reused", orderId: reserve.orderId, amount: reserve.amount, currency: "INR", seats: reserve.seats, planKey };
  }

  // 2. Create the Razorpay order and its intent. The reservation is replaced or released ONLY if it is
  //    still OUR placeholder (PAY-TEAM-08) — never someone else's newer checkout.
  const field = mode === "team" ? "team" : `self.${uid}`;
  const entryOf = (data: any) => (mode === "team" ? data?.team : data?.self?.[uid]);
  const swapIfMine = async (value: any) => {
    await db.runTransaction(async (tx: any) => {
      const snap = await tx.get(coRef);
      if (snap.exists && String(entryOf(snap.data())?.orderId || "") === placeholder) {
        tx.update(coRef, { [field]: value, updatedAt: new Date().toISOString() });
      }
    });
  };
  let order: any;
  try {
    order = await rz.orders.create({
      amount,
      currency: "INR",
      receipt: `emt_${crypto.randomUUID().replace(/-/g, "").slice(0, 30)}`,
      notes: { app: "ermate", firebaseUid: uid, planKey, teamId: ctx.teamId, seats: String(seats) },
    });
  } catch (err) {
    await swapIfMine(null).catch(() => undefined);
    throw err;
  }
  // The order exists at Razorpay from here on: record it before anything else can fail.
  await db.collection("paymentIntents").doc(order.id).set({
    orderId: order.id,
    uid,
    planKey,
    teamId: ctx.teamId,
    seats,
    coveredUids,
    periodBase,
    ...(mode === "team" ? {
      billLines: lines,
      cycleStart: new Date(ctx.cycleStart).toISOString(),
      cycleEnd: new Date(ctx.cycleEnd).toISOString(),
      pricing: { fullSeatPaise: TEAM_SEAT.amountPaisePerSeat, perDayPaise: PER_DAY_PAISE, dayRule: "IST calendar date" },
    } : {}),
    amountPaise: amount,
    credits: 0,
    currency: "INR",
    status: "created",
    createdAt: new Date(now).toISOString(),
  });
  const entry = mode === "team"
    ? { orderId: order.id, uid, at: now, uids: coveredUids, amount, seats }
    : { orderId: order.id, uid, at: now };
  await swapIfMine(entry);
  return { status: "created", orderId: order.id, amount, currency: "INR", seats, planKey };
}

/**
 * Policy V1 Rule 3 — "Switch to Team Plan" for a team member on the live ₹350 AutoPay.
 * Uses the EXISTING cancelAutopay (passed in) to stop future ₹350 renewals now; paid days are kept
 * (users.tierExpiresAt is not touched). No new mandate is created. If the cancellation cannot be
 * confirmed, nothing changes: the doctor stays on ₹350 and stays out of the admin's bill.
 */
export async function switchToTeamPlan(
  db: any, uid: string,
  cancel: (reason: string) => Promise<{ status: string; message?: string }>,
  now: number = Date.now(),
): Promise<{ ok: true; paidThrough: string; message: string } | { ok: false; http: number; message: string }> {
  const r = await loadContext(db, uid, now);
  if (r.ok === false) return { ok: false, http: 400, message: r.message };
  const mine = r.ctx.members.find(m => m.uid === uid);
  if (!mine || mine.reason !== "autopay_350") {
    return { ok: false, http: 409, message: "There is no ₹350 AutoPay to switch from." };
  }
  const result = await cancel("switch_to_team_plan");
  if (result.status !== "cancelled" && result.status !== "none") {
    return { ok: false, http: 502, message: result.message || "Could not stop the ₹350 AutoPay right now. Nothing was changed — please try again." };
  }
  await db.collection("teamAuditLog").doc().set({
    eventType: "SWITCH_TO_TEAM_PLAN", actorUid: uid, teamId: r.ctx.teamId,
    paidThrough: mine.paidThrough || null, createdAt: new Date(now).toISOString(),
  });
  const until = mine.paidThrough ? day(mine.paidThrough) : "";
  return {
    ok: true,
    paidThrough: mine.paidThrough,
    message: `Done. Your ₹350 AutoPay is stopped — you will not be charged again.${until ? ` Your paid days continue until ${until}.` : ""} After that, your team plan covers you when your Team Admin pays.`,
  };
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
    // "abandoned" intents are still fulfilled: Razorpay said no payment existed, but one arrived later
    // (e.g. a delayed UPI approval). The money is kept and the payment is flagged for review below.
    const wasAbandoned = intent.status === "abandoned";
    const ledgerSnap = await tx.get(ledgerRef);
    if (ledgerSnap.exists) return { status: "duplicate" };

    const teamId = String(intent.teamId || "");
    const seats = Number(intent.seats);
    const chargedUids: string[] = Array.isArray(intent.coveredUids) ? intent.coveredUids.map(String) : [];
    const isTeam = intent.planKey === TEAM_SEAT.planKeyTeam;
    const payer = String(intent.uid || "");

    // Policy V1: a team intent carries its frozen per-doctor bill; the amount is checked against THAT.
    const billLines: any[] | null = isTeam && Array.isArray(intent.billLines) ? intent.billLines : null;
    const linesOk = (ls: any[]) => ls.every((l: any) =>
      Number.isInteger(l?.billableDays) && l.billableDays >= 1 && l.billableDays <= TEAM_SEAT.periodDays &&
      l.amountPaise === l.billableDays * PER_DAY_PAISE);
    const expectedAmount = billLines
      ? billLines.reduce((sum: number, l: any) => sum + Number(l?.amountPaise || 0), 0)
      : seats * TEAM_SEAT.amountPaisePerSeat; // intents made before Policy V1: full seats only

    let mismatch = "";
    if (!teamId) mismatch = "no team on intent";
    else if (!Number.isInteger(seats) || seats < 1 || seats > TEAM_SEAT.maxSeats) mismatch = `bad seat count ${intent.seats}`;
    else if (chargedUids.length !== seats) mismatch = "seat list does not match seat count";
    else if (!isTeam && (seats !== 1 || chargedUids[0] !== payer)) mismatch = "self seat must cover only the payer";
    else if (billLines && (billLines.length !== seats || !linesOk(billLines) || billLines.some((l: any, i: number) => l.uid !== chargedUids[i]))) mismatch = "bill lines do not match the price rules";
    else if (intent.amountPaise !== expectedAmount) mismatch = "intent amount differs from its bill";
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
    // PAY-TEAM-07/11: did another payment extend the SAME period since this order was made?
    const payerUser = users.get(payer) || {};
    const baseNow = isTeam
      ? runningBase(planSnap?.exists ? ms(planSnap.data()?.paidUntil) : 0, nowMs)
      : runningBase(selfSeatEnd(payerUser, payerMemberSnap?.exists ? payerMemberSnap.data() : null), nowMs);
    const periodChanged = intent.periodBase !== undefined && baseNow !== "" && baseNow !== String(intent.periodBase || "");
    const lastOtherOrder = isTeam ? String(planSnap?.data()?.lastOrderId || "") : String(payerUser.selfSeatLastOrderId || "");
    const samePeriodPaid = periodChanged ? [lastOtherOrder || "unknown"] : [];
    const intentCreatedMs = ms(intent.createdAt);
    // Policy V1: did a charged doctor's own plan renew / AutoPay restart during checkout? (overlap → review)
    const apSnaps: any[] = isTeam && chargedUids.length ? await tx.getAll(...chargedUids.map(u => db.collection("autopaySubscriptions").doc(u))) : [];
    const apLive = new Set<string>(apSnaps.filter((s: any) => s.exists && (LIVE_STATUSES as readonly string[]).includes(String(s.data()?.status || ""))).map((s: any) => s.id));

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
      // PAY-TEAM-09 (policy, Neeraj 2 Dec 2026): doctors left out of the bill because they have their own
      // ₹600 / ₹350 Pro period are still covered by the team payment, free, so there is no gap when their
      // own period ends mid-month. Recorded separately from genuinely new members.
      const coveredWithoutCharge: string[] = [];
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
        if (!chargedUids.includes(d.id)) {
          const joinedMs = ms(m.approvedAt) || ms(m.joinedAt);
          if (joinedMs && intentCreatedMs && joinedMs > intentCreatedMs) joinedDuringCheckout.push(d.id); // new: free until next payment
          else coveredWithoutCharge.push(d.id);                                                        // own plan / AutoPay: free cover
        }
      }
      const leftBeforePayment = chargedUids.filter(u => !activeIds.has(u));
      const ownPlanChangedDuringCheckout = (billLines || []).filter((l: any) => {
        const u = users.get(l.uid) || {};
        const ownNow = ownPlanEnd(u, nowMs);
        return apLive.has(l.uid) || (ownNow > 0 && ownNow > (ms(l.paidThrough) || 0) && ownNow > ms(intent.cycleStart || "") );
      }).map((l: any) => l.uid);
      covered = coveredUids.length;
      Object.assign(review, {
        chargedSeats: seats,
        chargedUids,
        coveredUids,
        coveredCount: covered,
        overpaidSeats: selfPayingCharged.length + leftBeforePayment.length + ownPlanChangedDuringCheckout.length,
        ownPlanChangedDuringCheckout,
        billedPaise: intent.amountPaise,
        cycleStartAtOrder: intent.cycleStart || null,
        cycleEndAtOrder: intent.cycleEnd || null,
        selfPayingCharged,
        leftBeforePayment,
        joinedDuringCheckout,
        coveredWithoutCharge,
      });
      tx.set(planRef, {
        teamId, paidUntil: newUntil, seats, paidByUid: payer, chargedUids, coveredUids,
        lastPaymentId: paymentId, lastOrderId: orderId, amountPaise: intent.amountPaise, updatedAt: nowIso,
      }, { merge: true });
    } else {
      const user = users.get(payer) || {};
      const m = payerMemberSnap?.exists ? payerMemberSnap.data() || {} : null;
      const cur = selfSeatEnd(user, m);
      // PAY-TEAM-12: an own seat starts after every day the doctor already paid for (own seat or own
      // Individual Pro), so no purchased day overlaps another.
      const ownPro = ownPlanEnd(user, nowMs);
      newUntil = new Date(Math.max(cur, ownPro, nowMs) + TEAM_SEAT.periodDays * DAY_MS).toISOString();
      // The doctor's own purchase lives on users/{uid} and survives leaving / changing team.
      tx.set(db.collection("users").doc(payer), { selfSeatUntil: newUntil, selfSeatLastOrderId: orderId }, { merge: true });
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

    review.samePeriodPaidOrders = samePeriodPaid;
    review.paidAfterAbandoned = wasAbandoned;
    const needsReview = Number(review.overpaidSeats || 0) > 0 || samePeriodPaid.length > 0 || wasAbandoned;
    // PAY-TEAM-08: release the checkout ONLY if it is this order's checkout — a late webhook for an older
    // order must never clear a newer checkout.
    const field = isTeam ? "team" : `self.${payer}`;
    const coEntry = coSnap.exists ? (isTeam ? coSnap.data()?.team : coSnap.data()?.self?.[payer]) : null;
    if (coEntry && String(coEntry.orderId || "") === orderId) tx.update(coRef, { [field]: null, updatedAt: nowIso });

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