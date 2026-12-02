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
          {!!view.excluded?.length && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Not in your bill (already paying): {view.excluded.map(x => `${x.name} (${x.reason})`).join(", ")}
            </p>
          )}
          <button
            type="button"
            disabled={!view.paymentsEnabled || !!busy || !(view.canAdminPay || view.myOpenOrder?.mode === "team")}
            onClick={() => void pay("team")}
            className={`${btn} bg-indigo-600 hover:bg-indigo-500 text-white`}
          >
            {busy === "team" ? "Opening payment…" : view.myOpenOrder?.mode === "team" ? `Pay again — finish ${rupees(view.myOpenOrder.amountPaise)}` : `Pay ${rupees(view.amountPaise)} for ${view.billableCount || 0} member${view.billableCount === 1 ? "" : "s"}`}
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

      {(view.canSelfPay || !view.isAdmin || view.myOpenOrder?.mode === "self") && (
        <div className="space-y-2">
          <button
            type="button"
            disabled={!view.paymentsEnabled || !!busy || !(view.canSelfPay || view.myOpenOrder?.mode === "self")}
            onClick={() => void pay("self")}
            className={`${btn} border border-indigo-200 dark:border-indigo-900 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40`}
          >
            {busy === "self" ? "Opening payment…" : view.myOpenOrder?.mode === "self" ? `Pay again — finish ${rupees(view.pricePerSeatPaise)}` : `Pay ${rupees(view.pricePerSeatPaise)} for myself (30 days)`}
          </button>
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