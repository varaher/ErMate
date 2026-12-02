import React, { useCallback, useEffect, useRef, useState } from "react";
import { auth } from "../firebase";

/**
 * ₹300 Team plan card (2 Dec 2026). NEW FILE. Shown on the Team page for active team members.
 *  - Team Admin: "Pay ₹X for N members" (one payment covers everyone who does not pay for themselves).
 *  - Any member: "Pay ₹300 for myself" — hidden when the team already covers them.
 * The server computes every amount and decides who is billable. Access is granted only by the signed webhook.
 */

type View = {
  available: boolean;
  paymentsEnabled?: boolean;
  message?: string;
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
  /** PAY-TEAM-05: a checkout this doctor opened that is not finished (from the server, so it survives reload/devices). */
  myOpenOrder?: { orderId: string; mode: "team" | "self"; amountPaise: number; startedAt: string } | null;
  blockedBy?: string;
  /** Policy V1: the admin's per-doctor bill for the upcoming cycle. */
  bill?: {
    cycleStart: string;
    nextRenewal: string;
    lines: { uid: string; name: string; role: string; plan: string; paidThrough: string; coverStart: string; billableDays: number; amountPaise: number; note: string }[];
    fullSeats: number;
    proratedSeats: number;
    notCharged: number;
    totalPaise: number;
  };
  selfSeatStartsOn?: string;
  /** Policy V1 Rule 3: this doctor is on the ₹350 AutoPay and can switch. */
  mySwitch?: { paidThrough: string; teamPaidUntil: string; fundedBy: "team" | "not_yet" } | null;
};

const rupees = (paise?: number) => `₹${((paise || 0) / 100).toLocaleString("en-IN")}`;
const day = (iso?: string) =>
  iso ? new Date(iso).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" }) : "";

let checkoutScript: Promise<void> | undefined;
function loadCheckout(): Promise<void> {
  if ((window as any).Razorpay) return Promise.resolve();
  if (checkoutScript) return checkoutScript;
  checkoutScript = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    const timer = window.setTimeout(() => fail(), 15000);
    const fail = () => {
      window.clearTimeout(timer); script.remove(); checkoutScript = undefined;
      reject(new Error("Checkout could not load. Check your connection and try again."));
    };
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.onload = () => { window.clearTimeout(timer); resolve(); };
    script.onerror = fail;
    document.body.appendChild(script);
  });
  return checkoutScript;
}

async function call(path: string, body?: any): Promise<any> {
  const user = auth.currentUser;
  if (!user) throw new Error("Please sign in again.");
  const token = await user.getIdToken();
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Something went wrong. Please try again.");
  return data;
}

export default function TeamPlanCard() {
  const [view, setView] = useState<View | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState<"" | "team" | "self">("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [pendingOrder, setPendingOrder] = useState("");
  const [showMembers, setShowMembers] = useState(false);
  const [showBill, setShowBill] = useState(false);
  const [confirmSwitch, setConfirmSwitch] = useState(false);
  const [switching, setSwitching] = useState(false);
  const alive = useRef(true);

  const load = useCallback(async () => {
    setLoadError("");
    try {
      const v: View = await call("/api/payments/team-plan");
      if (!alive.current) return;
      setView(v);
      // PAY-TEAM-05: an unfinished checkout from before a reload / on another device.
      if (v.myOpenOrder?.orderId) {
        setPendingOrder((cur) => cur || v.myOpenOrder!.orderId);
        setMessage((cur) => cur || `A payment of ${rupees(v.myOpenOrder!.amountPaise)} you started is not confirmed yet. Tap Check payment. If you did not finish paying, you can complete it with Pay again.`);
      } else {
        setPendingOrder("");
      }
    } catch (e: any) {
      if (alive.current) setLoadError(e.message || "Could not load the team plan.");
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => { alive.current = false; };
  }, [load]);

  const confirm = async (orderId: string) => {
    setPendingOrder(orderId);
    setMessage("Confirming your payment…");
    for (let i = 0; i < 8; i++) {
      if (!alive.current) return;
      try {
        const r = await call(`/api/payments/orders/${encodeURIComponent(orderId)}`);
        if (r.status === "fulfilled") {
          setPendingOrder(""); setMessage("Payment confirmed. The team plan is active.");
          await load();
          return;
        }
        if (r.status === "mismatch") {
          setPendingOrder("");
          setError(`This payment needs support review. Order: ${orderId}. Please do not pay again.`);
          setMessage("");
          return;
        }
      } catch { /* keep trying */ }
      await new Promise(r => window.setTimeout(r, 4000));
    }
    setMessage(`Confirmation is pending. Tap Check payment in a minute. Order: ${orderId}. Please do not pay again.`);
  };

  const pay = async (mode: "team" | "self") => {
    if (busy) return;
    // An open checkout of mine: reopen the SAME order (the server returns it), never a second one.
    if (pendingOrder && view?.myOpenOrder?.mode !== mode) return;
    setBusy(mode); setError(""); setMessage("");
    try {
      await loadCheckout();
      const order = await call("/api/payments/team-plan/order", { mode });
      if (!order.orderId || !order.keyId || order.currency !== "INR" || !Number.isInteger(order.amount) || order.amount <= 0) {
        throw new Error("Invalid checkout response. Please contact support.");
      }
      const expected = view?.myOpenOrder?.mode === mode ? view.myOpenOrder.amountPaise
        : mode === "team" ? view?.amountPaise : view?.pricePerSeatPaise;
      if (order.amount !== expected) {
        setBusy("");
        await load();
        setError("The team changed since this page opened. Please check the new amount and tap Pay again.");
        return;
      }
      const rz = new (window as any).Razorpay({
        key: order.keyId, order_id: order.orderId, amount: order.amount, currency: order.currency,
        name: "ErMate",
        description: mode === "team" ? `Team plan · ${order.seats} member${order.seats === 1 ? "" : "s"} · 30 days` : "Team seat for myself · 30 days",
        prefill: { email: auth.currentUser?.email || "" },
        theme: { color: "#4f46e5" },
        // PAY-TEAM-07: the checkout closes after 15 minutes (shorter than the server's 20-minute hold),
        // so an old payment window cannot be paid long after the app moved on.
        timeout: 900,
        handler: () => { setBusy(""); void confirm(order.orderId); },
        modal: { ondismiss: () => setBusy("") },
      });
      rz.on("payment.failed", () => setError("Payment was not completed. You can retry in checkout or close it."));
      rz.open();
    } catch (e: any) {
      setError(e.message || "Could not start the payment.");
      setBusy("");
    }
  };

  // Policy V1 Rule 3: stop the ₹350 AutoPay (existing cancel flow), keep paid days.
  const doSwitch = async () => {
    if (switching) return;
    setSwitching(true); setError(""); setMessage("");
    try {
      const r = await call("/api/payments/team-plan/switch", { confirm: true });
      setConfirmSwitch(false);
      setMessage(r.message || "Switched to the Team Plan.");
      await load();
    } catch (e: any) {
      setError(e.message || "Could not switch right now. Nothing was changed.");
    } finally {
      setSwitching(false);
    }
  };

  if (loadError) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-2">
        <p className="text-sm font-bold text-slate-900 dark:text-white">Team plan</p>
        <p className="text-xs text-rose-600">{loadError}</p>
        <button type="button" onClick={() => void load()} className="text-xs font-bold text-indigo-600 hover:underline">Try again</button>
      </div>
    );
  }
  if (!view) {
    return <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 text-xs text-slate-500">Loading team plan…</div>;
  }
  if (!view.available) return null;

  const covered = !!view.myCoveredUntil;
  const btn = "w-full rounded-xl px-4 py-2.5 text-sm font-bold transition disabled:opacity-50 disabled:cursor-not-allowed";

  return (
    <section data-testid="team-plan-card" className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4 shadow-xs">
      <div className="flex items-start justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
        <div>
          <p className="text-xs font-black uppercase font-mono tracking-wider text-slate-900 dark:text-white">Team plan</p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {rupees(view.pricePerSeatPaise)} per doctor per month, GST included. All Pro features. AI uses credits.
          </p>
        </div>
        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full font-mono whitespace-nowrap ${covered ? "text-emerald-700 bg-emerald-50" : "text-slate-600 bg-slate-100 dark:bg-slate-800 dark:text-slate-300"}`}>
          {covered ? `Covered to ${day(view.myCoveredUntil)}` : "Not covered"}
        </span>
      </div>

      {covered && (
        <p className="text-xs text-slate-600 dark:text-slate-300">
          {view.mySource === "self" ? "You pay for your own seat." : "Your Team Admin pays for your seat."}
        </p>
      )}

      {view.isAdmin && (
        <div className="space-y-2">
          <p className="text-xs text-slate-600 dark:text-slate-300">
            {view.teamPaidUntil ? `Team plan paid until ${day(view.teamPaidUntil)}. ` : ""}
            {view.billableCount
              ? `Paying now covers ${view.billableCount} member${view.billableCount === 1 ? "" : "s"} for 30 days.`
              : ""}
            {" "}Doctors who join later are covered until the next payment, and counted from then.
          </p>
          {view.bill && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-2" data-testid="team-plan-bill">
              <div className="flex items-start justify-between gap-2">
                <p className="text-[11px] text-slate-600 dark:text-slate-300">
                  Cycle {day(view.bill.cycleStart)} → next renewal {day(view.bill.nextRenewal)}.{" "}
                  {view.bill.fullSeats} full · {view.bill.proratedSeats} part-month · {view.bill.notCharged} not charged
                </p>
                <button type="button" onClick={() => setShowBill(b => !b)} className="text-[11px] font-bold text-indigo-600 hover:underline whitespace-nowrap">
                  {showBill ? "Hide bill" : "See bill"}
                </button>
              </div>
              {showBill && (
                <div className="overflow-x-auto">
                  <table className="w-full text-[11px] text-left">
                    <thead className="text-slate-500">
                      <tr>
                        <th className="py-1 pr-2 font-semibold">Doctor</th>
                        <th className="py-1 pr-2 font-semibold">Own plan until</th>
                        <th className="py-1 pr-2 font-semibold">Team pays from</th>
                        <th className="py-1 pr-2 font-semibold text-right">Days</th>
                        <th className="py-1 font-semibold text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="text-slate-700 dark:text-slate-300">
                      {view.bill.lines.map((l) => (
                        <tr key={l.uid} className="border-t border-slate-100 dark:border-slate-800 align-top">
                          <td className="py-1 pr-2">
                            Dr {l.name}{l.role ? <span className="text-slate-400"> · {l.role}</span> : null}
                            <div className="text-[10px] text-slate-400">{l.note}</div>
                          </td>
                          <td className="py-1 pr-2">{l.paidThrough ? day(l.paidThrough) : "—"}</td>
                          <td className="py-1 pr-2">{l.billableDays > 0 ? day(l.coverStart || view.bill!.cycleStart) : "—"}</td>
                          <td className="py-1 pr-2 text-right">{l.billableDays}</td>
                          <td className="py-1 text-right font-semibold">{rupees(l.amountPaise)}</td>
                        </tr>
                      ))}
                      <tr className="border-t border-slate-200 dark:border-slate-700">
                        <td className="py-1 pr-2 font-bold" colSpan={4}>Total (GST included)</td>
                        <td className="py-1 text-right font-bold">{rupees(view.bill.totalPaise)}</td>
                      </tr>
                    </tbody>
                  </table>
                  <p className="text-[10px] text-slate-400 mt-1">
                    ₹300 per doctor per month. A doctor with their own plan is charged ₹10 per day only for the days after it ends,
                    up to the next renewal. Doctors on the ₹350 AutoPay are not charged until they switch.
                  </p>
                </div>
              )}
            </div>
          )}
          <button
            type="button"
            disabled={!view.paymentsEnabled || !!busy || !(view.canAdminPay || view.myOpenOrder?.mode === "team")}
            onClick={() => void pay("team")}
            className={`${btn} bg-indigo-600 hover:bg-indigo-500 text-white`}
          >
            {busy === "team" ? "Opening payment…" : view.myOpenOrder?.mode === "team" ? `Pay again — finish ${rupees(view.myOpenOrder.amountPaise)}` : `Pay ${rupees(view.amountPaise)} for this cycle`}
          </button>
          {view.adminPayReason && <p className="text-[11px] text-slate-500 dark:text-slate-400">{view.adminPayReason}</p>}
          {!!view.members?.length && (
            <button type="button" onClick={() => setShowMembers(s => !s)} className="text-[11px] font-bold text-indigo-600 hover:underline">
              {showMembers ? "Hide members" : "Who is covered"}
            </button>
          )}
          {showMembers && (
            <ul className="text-[11px] text-slate-600 dark:text-slate-300 space-y-1">
              {view.members!.map((m, i) => (
                <li key={i} className="flex justify-between gap-2">
                  <span>Dr {m.name}</span>
                  <span className="text-slate-500">
                    {m.covered ? `Covered to ${day(m.until)}${m.source === "self" ? " (own)" : ""}` : "Not covered"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {view.mySwitch && (
        <div data-testid="team-plan-switch" className="rounded-xl border border-indigo-200 dark:border-indigo-900 p-3 space-y-2">
          <p className="text-xs font-bold text-slate-900 dark:text-white">Switch to Team Plan</p>
          <ul className="text-[11px] text-slate-600 dark:text-slate-300 space-y-0.5">
            <li>Now: Individual Pro — ₹350/month (AutoPay)</li>
            <li>Your paid days continue{view.mySwitch.paidThrough ? ` until ${day(view.mySwitch.paidThrough)}` : ""} — none are lost.</li>
            <li>
              After that: Team Plan, {view.mySwitch.fundedBy === "team"
                ? "paid by your Team Admin"
                : "once your Team Admin pays (or you pay ₹300 for your own seat)"}.
            </li>
            <li>Your AI credits stay as they are.</li>
            <li>Future ₹350 charges stop. No new mandate is created.</li>
          </ul>
          {!confirmSwitch ? (
            <button type="button" onClick={() => setConfirmSwitch(true)} className={`${btn} bg-indigo-600 hover:bg-indigo-500 text-white`}>
              Switch to Team Plan
            </button>
          ) : (
            <div className="flex gap-2">
              <button type="button" disabled={switching} onClick={() => void doSwitch()} className={`${btn} bg-indigo-600 hover:bg-indigo-500 text-white`}>
                {switching ? "Switching…" : "Confirm — stop ₹350 AutoPay"}
              </button>
              <button type="button" disabled={switching} onClick={() => setConfirmSwitch(false)} className={`${btn} border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300`}>
                Not now
              </button>
            </div>
          )}
        </div>
      )}

      {(view.canSelfPay || (!view.isAdmin && !view.mySwitch) || view.myOpenOrder?.mode === "self") && (
        <div className="space-y-2">
          <button
            type="button"
            disabled={!view.paymentsEnabled || !!busy || !(view.canSelfPay || view.myOpenOrder?.mode === "self")}
            onClick={() => void pay("self")}
            className={`${btn} border border-indigo-200 dark:border-indigo-900 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40`}
          >
            {busy === "self" ? "Opening payment…" : view.myOpenOrder?.mode === "self" ? `Pay again — finish ${rupees(view.pricePerSeatPaise)}` : `Pay ${rupees(view.pricePerSeatPaise)} for myself (30 days)`}
          </button>
          {view.canSelfPay && view.selfSeatStartsOn && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Your own seat starts on {day(view.selfSeatStartsOn)}, after the days you have already paid for — none overlap.
            </p>
          )}
          {!view.canSelfPay && view.selfPayReason && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400">{view.selfPayReason}</p>
          )}
        </div>
      )}

      {view.blockedBy && <p className="text-[11px] text-amber-600">{view.blockedBy}</p>}
      {!view.paymentsEnabled && <p className="text-[11px] text-amber-600">Payments are not switched on yet.</p>}
      {message && <p className="text-xs text-emerald-700 dark:text-emerald-400">{message}</p>}
      {error && <p className="text-xs text-rose-600">{error}</p>}
      {pendingOrder && (
        <button type="button" onClick={() => void confirm(pendingOrder)} className="text-xs font-bold text-indigo-600 hover:underline">
          Check payment
        </button>
      )}
      <p className="text-[10px] text-slate-400">
        Paid once a month. Renew in the last 7 days of the paid period. Nobody is charged twice for the same doctor.
      </p>
    </section>
  );
}