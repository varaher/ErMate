import React, { useEffect, useState } from "react";
import { Bell } from "lucide-react";
import { auth } from "../firebase";
import { getInboxState, subscribeInbox, InboxState, NotifPrefs } from "../lib/teamInboxStore";
import { markInboxRead, refreshInbox, saveNotifPrefs } from "../services/teamNotifications";

/**
 * Team → Notifications (Rota Part 2B · in-app, 3 Dec 2026). NEW FILE.
 * The doctor's saved team notifications (same on every device) and their reminder settings.
 */
const card = "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl";
const fmt = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });

export function TeamNotifications() {
  const uid = auth.currentUser?.uid || "";
  const [st, setSt] = useState<InboxState>(() => getInboxState(uid));
  const [showAll, setShowAll] = useState(false);
  const [msg, setMsg] = useState("");
  useEffect(() => {
    setSt(getInboxState(uid));
    const off = subscribeInbox(() => setSt(getInboxState(uid)));
    if (uid) refreshInbox(uid).catch(() => {});
    return off;
  }, [uid]);

  const save = async (next: NotifPrefs) => {
    setMsg("");
    try { await saveNotifPrefs(uid, next); setMsg("Saved."); } catch (e: any) { setMsg(e?.message || "Could not save."); }
  };
  const items = showAll ? st.items : st.items.slice(0, 5);
  const p = st.prefs;

  return (
    <div className={`${card} p-4 md:p-5 space-y-3`} data-testid="team-notifications">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Bell className="w-4 h-4 text-indigo-500" />
          <h2 className="text-sm font-bold text-slate-900 dark:text-white">Notifications</h2>
          {st.unread > 0 && <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-rose-500 text-white">{st.unread}</span>}
        </div>
        {st.unread > 0 && <button type="button" onClick={() => markInboxRead(uid, { all: true }).catch(() => {})} className="text-[11px] font-semibold text-blue-600">Mark all read</button>}
      </div>

      {!st.loadedAt && !st.error && <p className="text-xs text-slate-400">Loading…</p>}
      {st.error && <p className="text-[11px] text-amber-600">{st.loadedAt ? `Could not refresh — showing the list from ${fmt(new Date(st.loadedAt).toISOString())}.` : "Could not load notifications. Check your connection."}</p>}
      {st.loadedAt > 0 && st.items.length === 0 && <p className="text-xs text-slate-500">No team notifications yet. You'll see rota changes and team updates here.</p>}
      <div className="space-y-1.5">
        {items.map((i) => (
          <button key={i.id} type="button" onClick={() => !i.read && markInboxRead(uid, { ids: [i.id] }).catch(() => {})}
            className={`w-full text-left p-2 rounded-xl border ${i.read ? "border-slate-100 dark:border-slate-800" : "border-indigo-200 bg-indigo-50/60 dark:border-indigo-800 dark:bg-indigo-950/20"}`}>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">{!i.read && <span className="inline-block w-1.5 h-1.5 rounded-full bg-indigo-500 mr-1.5 align-middle" />}{i.title}</span>
              <span className="shrink-0 text-[10px] text-slate-400">{fmt(i.createdAt)}</span>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-300">{i.message}</p>
          </button>
        ))}
      </div>
      {st.items.length > 5 && <button type="button" onClick={() => setShowAll((v) => !v)} className="text-[11px] font-semibold text-blue-600">{showAll ? "Show fewer" : `Show all (${st.items.length})`}</button>}

      <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2" data-testid="notif-settings">
        <p className="text-[11px] font-bold text-slate-700 dark:text-slate-200">Settings</p>
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[11px] text-slate-600 dark:text-slate-300">Remind me before my duty</span>
          {([15, 30, 60] as const).map((m) => (
            <button key={m} type="button" disabled={!p.reminders} onClick={() => save({ ...p, reminderLeadMin: m })}
              className={`text-[11px] font-bold px-2 py-0.5 rounded-lg border disabled:opacity-40 ${p.reminderLeadMin === m ? "bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900" : "border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300"}`}>
              {m === 60 ? "1 hour" : `${m} min`}
            </button>
          ))}
        </div>
        {([
          ["reminders", "Duty reminders"],
          ["rota", "Rota changes (new, moved, cancelled duties)"],
          ["team", "Team updates (approvals)"],
        ] as const).map(([k, label]) => (
          <label key={k} className="flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300">
            <input type="checkbox" checked={p[k]} onChange={(e) => save({ ...p, [k]: e.target.checked })} />
            {label}
          </label>
        ))}
        {msg && <p className="text-[10px] text-slate-500">{msg}</p>}
        <p className="text-[10px] text-slate-400">Pop-ups and reminders work while ErMate is open. When it is closed, Google Calendar reminds you if your team syncs the rota to Calendar (accept the first invite once). Turning a kind off stops its pop-ups; it still appears in this list.</p>
      </div>
    </div>
  );
}