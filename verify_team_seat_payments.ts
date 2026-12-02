/**
 * verify_team_seat_payments.ts — EXECUTED behaviour tests for the ₹300 Team plan (2 Dec 2026, Team Phase 3).
 * Runs the real server/services/teamSeats.ts against an in-memory Firestore and a fake Razorpay.
 * Transactions run one at a time (like Firestore's serialised conflicting transactions), so "two admins at
 * once" is tested as two calls whose second one sees the first one's reservation.
 *   npx tsx verify_team_seat_payments.ts
 */
import { readFileSync } from "fs";
import { createTeamSeatOrder, fulfillTeamSeatPayment, getTeamPlanView, CHECKOUT_HOLD_MS } from "./server/services/teamSeats";
import { computeAccess } from "./src/lib/access";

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
const captured = (orderId: string, amount: number, id: string) => ({ id, order_id: orderId, amount, currency: "INR", status: "captured" });

async function main() {
  // 1. Billing: A, B, E billable; C (own plan) and D (own seat) left out.
  {
    const db = makeDb(seed());
    const v = await getTeamPlanView(db, "A", NOW);
    t("billable = A, B, E (3 × ₹300)", v.billableCount === 3 && v.amountPaise === 90000, JSON.stringify(v.excluded));
    t("C left out: own Pro plan", !!v.excluded?.some(x => x.name === "C" && /Own Pro plan/.test(x.reason)));
    t("D left out: pays own seat", !!v.excluded?.some(x => x.name === "D" && /own seat/.test(x.reason)));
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
    const f = await fulfillTeamSeatPayment(db, captured((s1 as any).orderId, 30000, "pay_s1"), new Date(NOW + 2000));
    t("self seat fulfilled", f.status === "fulfilled");
    t("self seat saved on the doctor's account (survives leaving)", !!db.store["users/B"].selfSeatUntil);
    t("checkout released after fulfilment", !db.store["team_plan_checkouts/T1"].self?.B);
    const dup = await fulfillTeamSeatPayment(db, captured((s1 as any).orderId, 30000, "pay_s1"), new Date(NOW + 3000));
    t("duplicate webhook → no second extension", dup.status === "duplicate");
    const v = await getTeamPlanView(db, "A", NOW + 4000);
    t("after B pays own seat, admin bill = A, E only", v.billableCount === 2);
  }

  // 7. Team payment covers everyone except own-seat payers; C covered free (policy), not counted as 'joined'.
  {
    const db = makeDb(seed()); const rz = makeRz();
    const o = await createTeamSeatOrder(db, rz, "A", "team", NOW);
    const f = await fulfillTeamSeatPayment(db, captured((o as any).orderId, 90000, "pay_t1"), new Date(NOW + 1000));
    const rec = db.store[`paymentIntents/${(o as any).orderId}`].reconciliation;
    t("team payment fulfilled", f.status === "fulfilled" && (f as any).needsReview === false, JSON.stringify(rec));
    t("A, B, C, E covered by team", ["A", "B", "C", "E"].every(u => db.store[`team_members/${u}`].teamPlanSource === "team"));
    t("D (own seat) not overwritten", db.store["team_members/D"].teamPlanSource === "self");
    t("C recorded as covered without charge (own plan), not as a new joiner", rec.coveredWithoutCharge.includes("C") && !rec.joinedDuringCheckout.includes("C"));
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
    const f = await fulfillTeamSeatPayment(db, captured((o as any).orderId, 90000, "pay_t2"), new Date(NOW + 1000));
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
    const lateOld = await fulfillTeamSeatPayment(db, captured((old as any).orderId, 90000, "pay_old"), new Date(later + 1000));
    t("late payment on abandoned order is kept and applied", lateOld.status === "fulfilled");
    t("…and flagged for review", db.store[`paymentIntents/${(old as any).orderId}`].needsReview === true);
    t("late webhook did NOT clear the newer checkout", db.store["team_plan_checkouts/T1"].team?.orderId === (fresh as any).orderId);
    const newer = await fulfillTeamSeatPayment(db, captured((fresh as any).orderId, 90000, "pay_new"), new Date(later + 2000));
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
    await fulfillTeamSeatPayment(db, captured((o as any).orderId, 90000, "pay_x"), new Date(NOW + 1000));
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

  // 15. Source checks (Team Health / independent HOD / leave keeps own seat / checkout timeout).
  const admin = readFileSync("server/routes/admin.routes.ts", "utf8");
  t("Team Health effective admin uses exact HOD labels only", /const effectiveAdmin[\s\S]{0,400}TEAM_HEALTH_HOD_ROLES\.has/.test(admin) && !/const effectiveAdmin[\s\S]{0,400}isHodDesignation/.test(admin));
  const prof = readFileSync("src/components/ProfileSettingsView.tsx", "utf8");
  t("independent doctor never gets HOD navigation", /if \(!selfActive && emailStr !== "varahgrp@gmail.com"\) return "independent";/.test(prof));
  const routes = readFileSync("server/routes/team.routes.ts", "utf8");
  t("leave and removal keep an own seat", (routes.match(/keepOwnSeatPatch\(/g) || []).length >= 3);
  const card = readFileSync("src/components/TeamPlanCard.tsx", "utf8");
  t("checkout window closes after 15 minutes", /timeout: 900/.test(card));

  console.log(`${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });