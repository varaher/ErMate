import React, { useState } from "react";
import { authenticatedFetch } from "../services/authenticatedFetch";

/**
 * Teams Beta (4 Dec 2026). NEW FILE. A small "Beta" mark beside Teams (not the whole app), a one-line note,
 * and Report an issue — the report lands in the platform admin's Activity feed.
 */
export function BetaBadge({ className = "" }: { className?: string }) {
  return <span className={`inline-block align-middle text-[9px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200 ${className}`}>Beta</span>;
}

export function TeamsBetaNote() {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [state, setState] = useState<"" | "sending" | "sent" | "error">("");
  const send = async () => {
    setState("sending");
    try {
      const r = await authenticatedFetch("/api/team/report-issue", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, page: "team" }) });
      if (!r.ok) throw new Error();
      setState("sent"); setText("");
    } catch { setState("error"); }
  };
  return (
    <div className="p-3 rounded-2xl border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/20 space-y-2" data-testid="teams-beta-note">
      <div className="flex items-start gap-2">
        <BetaBadge className="mt-0.5" />
        <p className="text-xs text-amber-900 dark:text-amber-200 flex-1">Teams is currently in beta. We are refining invitations, rota synchronization and team workflows based on clinician feedback.</p>
        <button type="button" onClick={() => { setOpen((v) => !v); setState(""); }} className="text-xs font-bold text-amber-800 dark:text-amber-200 underline shrink-0">Report an issue</button>
      </div>
      {open && (
        <div className="space-y-2">
          <label className="sr-only" htmlFor="teams-issue">What went wrong?</label>
          <textarea id="teams-issue" value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} rows={3}
            placeholder="What went wrong? (No patient details, please.)"
            className="w-full text-sm px-3 py-2 rounded-xl border border-amber-200 dark:border-amber-800 bg-white dark:bg-slate-900" />
          <div className="flex items-center gap-2">
            <button type="button" onClick={send} disabled={state === "sending" || text.trim().length < 5} className="min-h-[40px] px-4 rounded-xl bg-amber-600 text-white text-xs font-bold disabled:opacity-50">{state === "sending" ? "Sending…" : "Send"}</button>
            {state === "sent" && <span className="text-xs text-emerald-700 dark:text-emerald-300">Thanks — sent to the ErMate team.</span>}
            {state === "error" && <span className="text-xs text-rose-600">Could not send. Try again.</span>}
          </div>
        </div>
      )}
    </div>
  );
}