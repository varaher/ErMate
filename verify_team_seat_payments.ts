/**
 * verify_team_seat_payments.ts — EXECUTED behaviour tests for the ₹300 Team plan (2 Dec 2026, Team Phase 3).
 * Runs the real server/services/teamSeats.ts against an in-memory Firestore and a fake Razorpay.
 * Transactions run one at a time (like Firestore's serialised conflicting transactions), so "two admins at
 * once" is tested as two calls whose second one sees the first one's reservation.
 *   npx tsx verify_team_seat_payments.ts
 */
import { readFileSync } from "fs";
import { createTeamSeatOrder, fulfillTeamSeatPayment, getTeamPlanView, switchToTeamPlan, uncoveredDays, CHECKOUT_HOLD_MS, PER_DAY_PAISE } from "./server/services/teamSeats";
import { computeAccess } from "./src/lib/access";
import { handleSubscriptionEvent } from "./server/services/autopay";

let passed = 0, failed = 0;
const t = (name: string, ok: boolean, extra = "") => { if (ok) passed++; else { failed++; console.log(`FAIL ${name}${extra ? " — " + extra : ""}`); } };

// ───────────── in-memory Firestore (docs, merge, dotted updates, equality queries, getAll, transactions) ─────────────
const clone = (v: any) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
function deepMerge(a: any, b: any): any {
  const out = { ...(a || {}) };
  for (const [k, v] of Object.entries(b || {})) {
    out[k] = v && typeof v === "object" && !Array.isArray(v) && out[k] && typeof out[k] === "object" && !Array.isArray(out[k]) ? deepMerge(out[k], v) : v;
  }
  return out;
}
function setPath(obj: any, path: string, value: any) {
  const parts = path.split(".");
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) { o[parts[i]] = o[parts[i]] && typeof o[parts[i]] === "object" ? o[parts[i]] : {}; o = o[parts[i]]; }
  o[parts[parts.length - 1]] = value;
}
function makeDb(seed: Record<string, any>) {
  const store: Record<string, any> = clone(seed);
  let queue: Promise<any> = Promise.resolve();
  const snapOf = (path: string) => {
    const id = path.split("/").pop()!;
    return { id, exists: path in store, ref: ref(path), data: () => clone(store[path]) };
  };
  const applySet = (path: string, d: any, opts?: any) => { store[path] = opts?.merge ? deepMerge(store[path], clone(d)) : clone(d); };
  const applyUpdate = (path: string, d: any) => {
    if (!(path in store)) throw new Error(`update on missing doc ${path}`);
    const cur = clone(store[path]);
    for (const [k, v] of Object.entries(d)) setPath(cur, k, clone(v));
    store[path] = cur;
  };
  function ref(path: string): any {
    return {
      path, id: path.split("/").pop(),
      get: async () => snapOf(path),
      set: async (d: any, o?: any) => applySet(path, d, o),
      update: async (d: any) => applyUpdate(path, d),
    };
  }
  function query(col: string, filters: [string, any][]): any {
    return {
      _query: true,
      where: (f: string, _op: string, v: any) => query(col, [...filters, [f, v]]),
      get: async () => ({
        docs: Object.keys(store)
          .filter(p => p.startsWith(col + "/") && p.split("/").length === 2)
          .filter(p => filters.every(([f, v]) => store[p]?.[f] === v))
          .map(snapOf),
      }),
    };
  }
  const db: any = {
    store,
    collection: (c: string) => ({ doc: (id: string) => ref(`${c}/${id}`), where: (f: string, op: string, v: any) => query(c, [[f, v]]) }),
    getAll: async (...refs: any[]) => refs.map(r => snapOf(r.path)),
    runTransaction: (fn: any) => {
      const run = queue.then(async () => {
        const writes: Array<() => void> = [];
        const tx = {
          get: async (r: any) => (r._query ? r.get() : snapOf(r.path)),
          getAll: async (...refs: any[]) => refs.map(r => snapOf(r.path)),
          set: (r: any, d: any, o?: any) => { writes.push(() => applySet(r.path, d, o)); },
          update: (r: any, d: any) => { writes.push(() => applyUpdate(r.path, d)); },
        };
        const out = await fn(tx);
        writes.forEach(w => w());
        return out;
      });
      queue = run.catch(() => {});
      return run;
    },
  };
  return db;
}

// ───────────── fake Razorpay ─────────────
function makeRz() {
  let n = 0;
  const orders: Record<string, { status: string; payments: any[] }> = {};
  const rz: any = {
    failNext: false,
    orders: {
      create: async (body: any) => {
        if (rz.failNext) { rz.failNext = false; throw new Error("razorpay down"); }
        const id = `order_${++n}`;
        orders[id] = { status: "created", payments: [] };
        return { id, amount: body.amount, currency: body.currency };
      },
      fetch: async (id: string) => ({ id, status: orders[id]?.status || "created" }),
      fetchPayments: async (id: string) => ({ items: orders[id]?.payments || [] }),
    },
    _orders: orders,
  };
  return rz;
}

// ───────────── seed: team T1 with A (admin), B, C (own ₹600 plan), D (own ₹300 seat), E (2nd admin) ─────────────
const NOW = Date.parse("2026-12-02T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();
const member = (uid: string, over: any = {}) => ({
  uid, name: uid, email: `${uid}@x.in`, hospitalId: "T1", teamId: "T1", status: "active", membershipVerified: true,
  role: "Resident", approvedAt: iso(NOW - 40 * DAY), ...over,
});
const seed = () => ({
  "teams/T1": { teamName: "City Hospital ER" },
  "team_members/A": member("A", { isTeamAdmin: true, teamRole: "admin", role: "Consultant" }),
  "team_members/B": member("B"),
  "team_members/C": member("C"),
  "team_members/D": member("D", { teamPlanSource: "self", teamPlanUntil: iso(NOW + 20 * DAY) }),
  "team_members/E": member("E", { isTeamAdmin: true, teamRole: "admin" }),
  "users/A": {}, "users/B": {}, "users/E": {},
  "users/C": { subscriptionTier: "Individual Pro", tierExpiresAt: iso(NOW + 10 * DAY) },
  "users/D": { selfSeatUntil: iso(NOW + 20 * DAY) },
});
const AMT = 110000; // seed bill under Policy V1 (see test 1)
const captured = (orderId: string, amount: number, id: string) => ({ id, order_id: orderId, amount, currency: "INR", status: "captured" });

async function main() {
  // 1. Policy V1 bill: A, B, E full (₹300); C has 10 days of own plan left → 20 days × ₹10 = ₹200; D own seat → ₹0.
  {
    const db = makeDb(seed());
    const v = await getTeamPlanView(db, "A", NOW);
    const line = (u: string) => v.bill!.lines.find(l => l.uid === u)!;
    t("bill total = 3 × ₹300 + ₹200 = ₹1,100", v.amountPaise === 110000 && v.bill?.totalPaise === 110000, JSON.stringify(v.bill?.lines));
    t("C (own plan, 10 days left) → 20 days × ₹10 = ₹200", line("C").billableDays === 20 && line("C").amountPaise === 20000);
    t("C's team cover starts when their own plan ends", line("C").coverStart === line("C").paidThrough);
    t("D (own ₹300 seat) → ₹0, not in the bill", line("D").amountPaise === 0 && /own seat/.test(line("D").note));
    t("bill counts: 3 full, 1 part-month, 1 not charged", v.bill?.fullSeats === 3 && v.bill?.proratedSeats === 1 && v.bill?.notCharged === 1);
  }

  // 2–4. Same admin twice → same order; second admin → refused; member self-pay while team checkout open → refused.
  {
    const db = makeDb(seed()); const rz = makeRz();
    const o1 = await createTeamSeatOrder(db, rz, "A", "team", NOW);
    const o2 = await createTeamSeatOrder(db, rz, "A", "team", NOW + 1000);
    t("first team order created", o1.status === "created");
    t("same admin, second tap/device → SAME order", o2.status === "reused" && (o2 as any).orderId === (o1 as any).orderId);
    const o3 = await createTeamSeatOrder(db, rz, "E", "team", NOW + 2000);
    t("second admin at the same time → refused", o3.status === "error" && (o3 as any).http === 409);
    const o4 = await createTeamSeatOrder(db, rz, "B", "self", NOW + 3000);
    t("member self-pay while admin pays for them → refused", o4.status === "error" && /Team Admin is paying/.test((o4 as any).message));
    const view = await getTeamPlanView(db, "A", NOW + 4000);
    t("open checkout survives reload (myOpenOrder from server)", view.myOpenOrder?.orderId === (o1 as any).orderId);
  }

  // 5–6. Member self-pay open → admin refused; then webhook fulfil, duplicate webhook.
  {
    const db = makeDb(seed()); const rz = makeRz();
    const s1 = await createTeamSeatOrder(db, rz, "B", "self", NOW);
    const a1 = await createTeamSeatOrder(db, rz, "A", "team", NOW + 1000);
    t("admin refused while a billable member's own payment is open", a1.status === "error" && /own seat/.test((a1 as any).message));
    const f = await fulfillTeamSeatPayment(db, captured((s1 as any).orderId, (s1 as any).amount, "pay_s1"), new Date(NOW + 2000));
    t("self seat fulfilled", f.status === "fulfilled");
    t("self seat saved on the doctor's account (survives leaving)", !!db.store["users/B"].selfSeatUntil);
    t("checkout released after fulfilment", !db.store["team_plan_checkouts/T1"].self?.B);
    const dup = await fulfillTeamSeatPayment(db, captured((s1 as any).orderId, (s1 as any).amount, "pay_s1"), new Date(NOW + 3000));
    t("duplicate webhook → no second extension", dup.status === "duplicate");
    const v = await getTeamPlanView(db, "A", NOW + 4000);
    t("after B pays own seat, B leaves the admin's bill (A, C part-month, E)", v.billableCount === 3 && !v.bill!.lines.find(l => l.uid === "B")!.amountPaise);
  }

  // 7. Team payment covers everyone except own-seat payers; C covered free (policy), not counted as 'joined'.
  {
    const db = makeDb(seed()); const rz = makeRz();
    const o = await createTeamSeatOrder(db, rz, "A", "team", NOW);
    const f = await fulfillTeamSeatPayment(db, captured((o as any).orderId, AMT, "pay_t1"), new Date(NOW + 1000));
    const rec = db.store[`paymentIntents/${(o as any).orderId}`].reconciliation;
    t("team payment fulfilled", f.status === "fulfilled" && (f as any).needsReview === false, JSON.stringify(rec));
    t("A, B, C, E covered by team", ["A", "B", "C", "E"].every(u => db.store[`team_members/${u}`].teamPlanSource === "team"));
    t("D (own seat) not overwritten", db.store["team_members/D"].teamPlanSource === "self");
    t("frozen bill stored in the payment (C: 20 days)", db.store[`paymentIntents/${(o as any).orderId}`].billLines.find((l: any) => l.uid === "C").billableDays === 20);
    t("team_plans paid until +30 days", Date.parse(db.store["team_plans/T1"].paidUntil) === NOW + 1000 + 30 * DAY);
    t("checkout released", !db.store["team_plan_checkouts/T1"].team);
  }

  // 8. Membership changes during checkout: B leaves, F joins after the order → F counted as new joiner, B flagged.
  {
    const s = seed(); const db = makeDb(s); const rz = makeRz();
    const o = await createTeamSeatOrder(db, rz, "A", "team", NOW);
    db.store["team_members/B"].status = "inactive";
    db.store["team_members/F"] = member("F", { approvedAt: iso(NOW + 500) });
    db.store["users/F"] = {};
    const f = await fulfillTeamSeatPayment(db, captured((o as any).orderId, AMT, "pay_t2"), new Date(NOW + 1000));
    const rec = db.store[`paymentIntents/${(o as any).orderId}`].reconciliation;
    t("member who left before payment → flagged for review", (f as any).needsReview === true && rec.leftBeforePayment.includes("B"));
    t("member who joined during checkout → covered as new joiner", rec.joinedDuringCheckout.includes("F") && db.store["team_members/F"].teamPlanSource === "team");
  }

  // 9. Stale checkout: Razorpay shows an AUTHORISED payment → stays open, second admin still refused.
  {
    const db = makeDb(seed()); const rz = makeRz();
    const o = await createTeamSeatOrder(db, rz, "A", "team", NOW);
    rz._orders[(o as any).orderId].status = "attempted";
    rz._orders[(o as any).orderId].payments = [{ status: "authorized" }];
    const later = NOW + CHECKOUT_HOLD_MS + 60_000;
    const e = await createTeamSeatOrder(db, rz, "E", "team", later);
    t("expired hold but payment authorised at Razorpay → still blocked", e.status === "error");
    t("intent not abandoned", db.store[`paymentIntents/${(o as any).orderId}`].status === "created");
  }

  // 10. Stale checkout with NO payment → abandoned, new order allowed; old order paid late → applied + flagged,
  //     and the late webhook does NOT clear the newer checkout. Then the newer order is paid → same-period flag.
  {
    const db = makeDb(seed()); const rz = makeRz();
    const old = await createTeamSeatOrder(db, rz, "A", "team", NOW);
    const later = NOW + CHECKOUT_HOLD_MS + 60_000;
    const fresh = await createTeamSeatOrder(db, rz, "E", "team", later);
    t("old unpaid order abandoned after Razorpay check → new order allowed", fresh.status === "created" && db.store[`paymentIntents/${(old as any).orderId}`].status === "abandoned");
    const lateOld = await fulfillTeamSeatPayment(db, captured((old as any).orderId, AMT, "pay_old"), new Date(later + 1000));
    t("late payment on abandoned order is kept and applied", lateOld.status === "fulfilled");
    t("…and flagged for review", db.store[`paymentIntents/${(old as any).orderId}`].needsReview === true);
    t("late webhook did NOT clear the newer checkout", db.store["team_plan_checkouts/T1"].team?.orderId === (fresh as any).orderId);
    const newer = await fulfillTeamSeatPayment(db, captured((fresh as any).orderId, (fresh as any).amount, "pay_new"), new Date(later + 2000));
    const rec = db.store[`paymentIntents/${(fresh as any).orderId}`].reconciliation;
    t("second payment for the same month → flagged (money kept, cover extended)", newer.status === "fulfilled" && rec.samePeriodPaidOrders.includes((old as any).orderId));
  }

  // 11. Failed order creation releases only its own reservation; next attempt succeeds.
  {
    const db = makeDb(seed()); const rz = makeRz();
    rz.failNext = true;
    let threw = false;
    try { await createTeamSeatOrder(db, rz, "A", "team", NOW); } catch { threw = true; }
    t("Razorpay failure surfaces", threw);
    t("reservation released after failure", !db.store["team_plan_checkouts/T1"]?.team);
    const ok = await createTeamSeatOrder(db, rz, "A", "team", NOW + 1000);
    t("next attempt succeeds", ok.status === "created");
  }

  // 12. Stale billing context: plan paid between page load and tap → refused, no second order.
  {
    const db = makeDb(seed()); const rz = makeRz();
    const o = await createTeamSeatOrder(db, rz, "A", "team", NOW);
    await fulfillTeamSeatPayment(db, captured((o as any).orderId, AMT, "pay_x"), new Date(NOW + 1000));
    const again = await createTeamSeatOrder(db, rz, "E", "team", NOW + 2000);
    t("team already paid → second admin refused", again.status === "error" && /paid until/.test((again as any).message));
    const self = await createTeamSeatOrder(db, rz, "B", "self", NOW + 3000);
    t("member covered by team cannot buy own seat", self.status === "error" && /team already covers/.test((self as any).message));
  }

  // 13. Amount mismatch → not applied, flagged.
  {
    const db = makeDb(seed()); const rz = makeRz();
    const o = await createTeamSeatOrder(db, rz, "A", "team", NOW);
    const f = await fulfillTeamSeatPayment(db, captured((o as any).orderId, 1000, "pay_bad"), new Date(NOW + 1000));
    t("wrong captured amount → mismatch, no cover", f.status === "mismatch" && !db.store["team_plans/T1"]);
  }

  // 14. Own seat keeps Pro outside a team; team-funded seat does not.
  {
    const own = computeAccess({ accountCreatedAt: "2026-01-01T00:00:00Z", email: "x@y.in", selfSeatUntil: iso(Date.now() + 10 * DAY), liveAt: "2026-01-01T00:00:00Z" });
    t("own ₹300 seat → Pro even with no team", own.isPro === true && own.state === "paid");
  }

  // 16. Policy V1 proration table: own plan with R days left at cycle start → (30 − R) × ₹10, by IST date.
  {
    const start = Date.parse("2026-12-10T06:30:00.000Z"); // 12:00 IST
    const end = start + 30 * DAY;
    const cases: [number, number][] = [[0, 30], [1, 29], [10, 20], [15, 15], [29, 1], [30, 0], [31, 0], [60, 0]];
    for (const [left, days] of cases) {
      const got = uncoveredDays(left === 0 ? start - 1000 : start + left * DAY, start, end);
      t(`own plan ${left} days left → team pays ${days} days (₹${days * 10})`, got === days, `got ${got}`);
    }
    t("₹10 per day", PER_DAY_PAISE === 1000);
    // Late evening vs early morning end: counted by IST calendar date, not by hours.
    const lateEvening = Date.parse("2026-12-20T17:00:00.000Z");  // 22:30 IST on 20 Dec
    const earlyMorning = Date.parse("2026-12-20T00:30:00.000Z"); // 06:00 IST on 20 Dec
    t("same IST date → same day count", uncoveredDays(lateEvening, start, end) === uncoveredDays(earlyMorning, start, end));
  }

  // 17. Own plan outlasting the cycle → ₹0 now; next renewal charges only the remaining days.
  {
    const s0: any = seed();
    s0["users/C"] = { subscriptionTier: "Individual Pro", tierExpiresAt: iso(NOW + 35 * DAY) };
    const db = makeDb(s0); const rz = makeRz();
    const v1 = await getTeamPlanView(db, "A", NOW);
    t("own plan 35 days left → ₹0 this cycle", v1.bill!.lines.find(l => l.uid === "C")!.amountPaise === 0);
    const o = await createTeamSeatOrder(db, rz, "A", "team", NOW);
    await fulfillTeamSeatPayment(db, captured((o as any).orderId, (o as any).amount, "pay_c1"), new Date(NOW));
    const renewAt = NOW + 25 * DAY; // inside the 7-day renewal window
    const v2 = await getTeamPlanView(db, "A", renewAt);
    const c2 = v2.bill!.lines.find(l => l.uid === "C")!;
    t("next renewal: C charged only the 25 days after own plan ends (₹250)", c2.billableDays === 25 && c2.amountPaise === 25000, `${c2.billableDays}`);
    t("early renewal starts the new cycle at the current paid-until date", v2.bill!.cycleStart === db.store["team_plans/T1"].paidUntil);
  }

  // 18. ₹350 AutoPay live → never charged; switch stops AutoPay → prorated; failed switch changes nothing.
  {
    const s0: any = seed();
    s0["users/B"] = { subscriptionTier: "Individual Pro", tierExpiresAt: iso(NOW + 15 * DAY) };
    s0["autopaySubscriptions/B"] = { status: "active" };
    const db = makeDb(s0);
    const v1 = await getTeamPlanView(db, "A", NOW);
    t("₹350 AutoPay live → not charged", v1.bill!.lines.find(l => l.uid === "B")!.amountPaise === 0);
    const vb = await getTeamPlanView(db, "B", NOW);
    t("doctor on ₹350 AutoPay sees Switch to Team Plan", !!vb.mySwitch && vb.mySwitch.paidThrough === iso(NOW + 15 * DAY));
    const failed = await switchToTeamPlan(db, "B", async () => ({ status: "error", message: "rz down" }), NOW);
    t("failed AutoPay cancel → error, nothing changed", failed.ok === false && db.store["autopaySubscriptions/B"].status === "active");
    const ok = await switchToTeamPlan(db, "B", async () => { db.store["autopaySubscriptions/B"].status = "cancelled"; return { status: "cancelled" }; }, NOW);
    t("switch succeeds and keeps paid days", ok.ok === true && db.store["users/B"].tierExpiresAt === iso(NOW + 15 * DAY));
    const v2 = await getTeamPlanView(db, "A", NOW);
    const b2 = v2.bill!.lines.find(l => l.uid === "B")!;
    t("after switch: B charged 15 days (₹150)", b2.billableDays === 15 && b2.amountPaise === 15000);
    const notOnAutopay = await switchToTeamPlan(db, "A", async () => ({ status: "cancelled" }), NOW);
    t("switch refused when there is no ₹350 AutoPay", notOnAutopay.ok === false);
  }

  // 19. Own plan renewed during checkout → payment kept, flagged; frozen bill tampered → mismatch.
  {
    const db = makeDb(seed()); const rz = makeRz();
    const o = await createTeamSeatOrder(db, rz, "A", "team", NOW);
    db.store["users/C"].tierExpiresAt = iso(NOW + 40 * DAY); // C bought their own plan again mid-checkout
    const f = await fulfillTeamSeatPayment(db, captured((o as any).orderId, (o as any).amount, "pay_r1"), new Date(NOW + 1000));
    const rec = db.store[`paymentIntents/${(o as any).orderId}`].reconciliation;
    t("own plan renewed during checkout → flagged for review", (f as any).needsReview === true && rec.ownPlanChangedDuringCheckout.includes("C"));

    const db2 = makeDb(seed()); const rz2 = makeRz();
    const o2 = await createTeamSeatOrder(db2, rz2, "A", "team", NOW);
    db2.store[`paymentIntents/${(o2 as any).orderId}`].billLines[0].amountPaise = 100; // tampered line
    const f2 = await fulfillTeamSeatPayment(db2, captured((o2 as any).orderId, (o2 as any).amount, "pay_r2"), new Date(NOW + 1000));
    t("bill line breaking the price rules → mismatch, no cover", f2.status === "mismatch" && !db2.store["team_plans/T1"]);

    const db3 = makeDb(seed()); const rz3 = makeRz();
    const o3 = await createTeamSeatOrder(db3, rz3, "A", "team", NOW);
    db3.store[`paymentIntents/${(o3 as any).orderId}`].amountPaise = 999900; // total no longer matches its own bill
    const f3 = await fulfillTeamSeatPayment(db3, captured((o3 as any).orderId, 999900, "pay_r3"), new Date(NOW + 1000));
    t("payment total different from its frozen bill → mismatch, no cover", f3.status === "mismatch" && !db3.store["team_plans/T1"]);
  }

  // 20. Bill changed between screen and tap (member's own plan changed) → refused, no order.
  {
    const db = makeDb(seed()); const rz = makeRz();
    await getTeamPlanView(db, "A", NOW);
    // createTeamSeatOrder re-reads inside the locked step; simulate the change landing right before it.
    const realGetAll = db.runTransaction;
    let first = true;
    db.runTransaction = (fn: any) => { if (first) { first = false; db.store["users/C"].tierExpiresAt = iso(NOW + 2 * DAY); } return realGetAll(fn); };
    const r = await createTeamSeatOrder(db, rz, "A", "team", NOW);
    t("own plan changed just before payment → refused with refresh message", r.status === "error" && /changed just now/.test((r as any).message), JSON.stringify(r));
  }

  // 21. PAY-TEAM-11: a payment after the plan LAPSED is a new period, not a duplicate.
  {
    const db = makeDb(seed()); const rz = makeRz();
    const o1 = await createTeamSeatOrder(db, rz, "A", "team", NOW);
    await fulfillTeamSeatPayment(db, captured((o1 as any).orderId, (o1 as any).amount, "pay_l1"), new Date(NOW));
    const later = NOW + 70 * DAY; // first cycle ended 40 days ago
    const o2 = await createTeamSeatOrder(db, rz, "A", "team", later);
    const f2 = await fulfillTeamSeatPayment(db, captured((o2 as any).orderId, (o2 as any).amount, "pay_l2"), new Date(later + 1000));
    const rec = db.store[`paymentIntents/${(o2 as any).orderId}`].reconciliation;
    t("payment after a lapse → NOT flagged as same-period", f2.status === "fulfilled" && rec.samePeriodPaidOrders.length === 0, JSON.stringify(rec.samePeriodPaidOrders));
  }

  // 22. PAY-TEAM-12: own seat bought while own Individual Pro runs → starts after it (no overlap).
  {
    const s0: any = seed();
    s0["users/B"] = { subscriptionTier: "Individual Pro", tierExpiresAt: iso(NOW + 15 * DAY) };
    const db = makeDb(s0); const rz = makeRz();
    const v = await getTeamPlanView(db, "B", NOW);
    t("doctor told the own seat starts after their paid days", v.selfSeatStartsOn === iso(NOW + 15 * DAY));
    const o = await createTeamSeatOrder(db, rz, "B", "self", NOW);
    await fulfillTeamSeatPayment(db, captured((o as any).orderId, (o as any).amount, "pay_sp"), new Date(NOW));
    t("own seat runs to own-plan end + 30 days (45 days total)", db.store["users/B"].selfSeatUntil === iso(NOW + 45 * DAY), db.store["users/B"].selfSeatUntil);
  }

  // 23. PAY-TEAM-13: admin loses authority / a charged member leaves between screen and checkout → refused.
  {
    const db = makeDb(seed()); const rz = makeRz();
    const real = db.runTransaction; let first = true;
    db.runTransaction = (fn: any) => { if (first) { first = false; db.store["team_members/A"].isTeamAdmin = false; db.store["team_members/A"].teamRole = "member"; } return real(fn); };
    const r = await createTeamSeatOrder(db, rz, "A", "team", NOW);
    t("admin removed just before checkout → refused", r.status === "error" && /no longer a Team Admin/.test((r as any).message), JSON.stringify(r));

    const db2 = makeDb(seed()); const rz2 = makeRz();
    const real2 = db2.runTransaction; let first2 = true;
    db2.runTransaction = (fn: any) => { if (first2) { first2 = false; db2.store["team_members/B"].status = "inactive"; } return real2(fn); };
    const r2 = await createTeamSeatOrder(db2, rz2, "A", "team", NOW);
    t("charged member left just before checkout → refused, refresh", r2.status === "error" && /left the team/.test((r2 as any).message), JSON.stringify(r2));
  }

  // 24. PAY-TEAM-14: ₹350 renewal already in progress when the doctor switched → kept, paid days extended, visible.
  {
    const s0: any = seed();
    s0["users/B"] = { subscriptionTier: "Individual Pro", tierExpiresAt: iso(NOW + 1 * DAY) };
    s0["autopaySubscriptions/B"] = { status: "active", razorpaySubscriptionId: "sub_B" };
    const db = makeDb(s0);
    await switchToTeamPlan(db, "B", async () => {
      db.store["autopaySubscriptions/B"] = { ...db.store["autopaySubscriptions/B"], status: "cancelled", cancelledAt: iso(NOW), cancelReason: "switch_to_team_plan" };
      return { status: "cancelled" };
    }, NOW);
    const ev = {
      event: "subscription.charged",
      payload: {
        subscription: { entity: { id: "sub_B", plan_id: "plan_350", notes: { app: "ermate", firebaseUid: "B" } } },
        payment: { entity: { id: "pay_late350", amount: 35000, currency: "INR", status: "captured" } },
      },
    };
    const r = await handleSubscriptionEvent(db, ev, { planId: "plan_350", now: new Date(NOW + 60_000) });
    t("late ₹350 charge after switch is kept (not lost)", r.status === "fulfilled" && !!db.store["creditLedger/pay_late350"], JSON.stringify(r));
    t("…and the doctor keeps those extra paid days", Date.parse(db.store["users/B"].tierExpiresAt) > NOW + 25 * DAY);
    const ap = db.store["autopaySubscriptions/B"];
    t("…and it is visible for review (charged after switch)", ap.status === "cancelled" && Date.parse(ap.lastChargedAt) > Date.parse(ap.cancelledAt));
    const v = await getTeamPlanView(db, "A", NOW + 120_000);
    const b = v.bill!.lines.find(l => l.uid === "B")!;
    t("admin bill moves B's team start after the extra paid days", b.billableDays < 30 && b.paidThrough === db.store["users/B"].tierExpiresAt);
  }

  // 15. Source checks (Team Health / independent HOD / leave keeps own seat / checkout timeout).
  const admin = readFileSync("server/routes/admin.routes.ts", "utf8");
  t("Team Health effective admin uses exact HOD labels only", /const effectiveAdmin[\s\S]{0,400}TEAM_HEALTH_HOD_ROLES\.has/.test(admin) && !/const effectiveAdmin[\s\S]{0,400}isHodDesignation/.test(admin));
  const prof = readFileSync("src/components/ProfileSettingsView.tsx", "utf8");
  t("independent doctor never gets HOD navigation", /if \(!selfActive && emailStr !== "varahgrp@gmail.com"\) return "independent";/.test(prof));
  const routes = readFileSync("server/routes/team.routes.ts", "utf8");
  t("leave and removal keep an own seat", (routes.match(/keepOwnSeatPatch\(/g) || []).length >= 3);
  const card = readFileSync("src/components/TeamPlanCard.tsx", "utf8");
  t("checkout window closes after 15 minutes", /timeout: 900/.test(card));
  t("Team Health lists ₹350 charged after Switch to Team Plan", /cancelReason", "==", "switch_to_team_plan"/.test(admin));

  console.log(`${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });