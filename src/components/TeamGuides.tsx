import React, { useState } from "react";
import { HelpCircle } from "lucide-react";
import { auth } from "../firebase";
import { getMyShiftsState, refreshMyShifts, subscribeMyShifts, MyShiftsState } from "../services/rotashifts";

/**
 * "How Teams works" and "How Rota works" guide cards (Rota stabilization Part 1, 3 Dec 2026). NEW FILE.
 * Same look and "Got it, hide" behaviour as How OPD works. The hide choice is remembered per signed-in
 * account and guide version, so hiding it never hides it for another doctor on a shared device.
 * The text describes only what works today (reminders arrive while ErMate is open).
 */

const card = "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl";
const VERSION = "v7";

function useGuide(name: string): [boolean, () => void, () => void] {
  const key = `ermate.guide.${name}.${VERSION}:${auth.currentUser?.uid || "anon"}`;
  const [show, setShow] = useState<boolean>(() => {
    try { return localStorage.getItem(key) !== "hidden"; } catch { return true; }
  });
  const hide = () => { setShow(false); try { localStorage.setItem(key, "hidden"); } catch { /* ignore */ } };
  const open = () => { setShow(true); try { localStorage.removeItem(key); } catch { /* ignore */ } };
  return [show, hide, open];
}

function GuideCard({ title, steps, onHide, testId }: { title: string; steps: [string, string][]; onHide: () => void; testId: string }) {
  return (
    <div className={`${card} p-4 space-y-2`} role="note" aria-label={title} data-testid={testId}>
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
          <HelpCircle className="w-4 h-4 text-indigo-600" aria-hidden="true" /> {title}
        </h2>
        <button type="button" onClick={onHide} className="min-h-[32px] px-2 text-xs font-semibold text-slate-600 dark:text-slate-400">Got it, hide</button>
      </div>
      <ol className="space-y-1.5">
        {steps.map(([t, d], i) => (
          <li key={t} className="flex gap-2.5">
            <span className="w-5 h-5 shrink-0 rounded-full bg-indigo-100 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 text-[11px] font-bold flex items-center justify-center">{i + 1}</span>
            <p className="text-[12.5px] text-slate-700 dark:text-slate-300"><span className="font-semibold text-slate-900 dark:text-white">{t}.</span> {d}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}

function ShowLink({ label, onOpen }: { label: string; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="text-xs font-semibold text-indigo-700 dark:text-indigo-300 flex items-center gap-1 px-1">
      <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" /> {label}
    </button>
  );
}

/** stage: "independent" (no team), "pending" (request waiting), "member", "admin" (Team Admin / HOD / Rota Manager). */
export function HowTeamsWorks({ stage }: { stage: "independent" | "pending" | "member" | "admin" }) {
  const [show, hide, open] = useGuide("teams");
  if (!show) return <ShowLink label="How Teams works" onOpen={open} />;
  const steps: [string, string][] = [
    ["Create or join",
      stage === "pending"
        ? "Your request has been sent. The Team Admin approves it and confirms your designation."
        : "If your hospital has no team yet, create one — you become its Team Admin. If it already has one, request to join from the hospital search or an invite link."],
    ["Invite and approve",
      stage === "admin"
        ? "Share the invite link, approve requests and confirm each doctor's designation. Each doctor uses their own ErMate account."
        : "The Team Admin approves requests and confirms designations. Each doctor uses their own ErMate account."],
    ["Shift timings",
      stage === "admin"
        ? "Set your hospital's own shift names and hours (Rota → Edit shift timings). They apply only to your team."
        : "The Team Admin, HOD or a Rota Manager sets your hospital's shift names and hours."],
    ["Rota",
      stage === "admin"
        ? "Upload the monthly rota (Excel, CSV, photo, or Google Sheets), check it, and send it to the team."
        : "When the rota is sent, your duties appear in Team → Rota."],
    ["Reminders", "While ErMate is open, it tells you when your rota changes and reminds you before each duty (30 minutes by default — change it in Team → Notifications)."],
    ["When ErMate is closed", "If your team uses Google Calendar, your duties come as Calendar invites to the email in your ErMate profile (use your Gmail). Accept the first invite once — after that, every rota and change appears in your Google Calendar by itself, and its app reminds you before each duty."],
    ["Plan", "₹300 per doctor per month. Your Team Admin can pay for everyone, or you can pay for your own seat. Doctors on the ₹350 plan can switch — paid days and AI credits are kept."],
    ["Your records", "Your personal cases stay yours. Team members see only what the team shares."],
  ];
  return <GuideCard title="How Teams works" steps={steps} onHide={hide} testId="how-teams-works" />;
}

export function HowRotaWorks({ canEdit }: { canEdit: boolean }) {
  const [show, hide, open] = useGuide("rota");
  if (!show) return <ShowLink label="How Rota works" onOpen={open} />;
  const steps: [string, string][] = canEdit
    ? [
        ["Shift timings", "Open Edit shift timings. Keep the default template or set your hospital's own hours. Night shifts that end the next morning are marked automatically."],
        ["Short forms first", "In Shift timings, add each shift with its times and the short forms your rota uses (for example M, A, N1, G1, 12HR), and the short forms that mean off or leave (O, L, CL…). Done once; ErMate then reads your grid rota exactly."],
        ["Prepare", "Upload the monthly rota — Excel, CSV, PDF, photo or Google Sheets — or build it in the Rota planner (day, week or month view): Add duty from a hospital shift or custom times."],
        ["Edit a duty", "In the planner, Edit changes the time or gives the duty to another doctor (they are both told); Cancel duty removes just that one. Overlapping duties for one doctor are flagged and cannot be sent."],
        ["Review", "Check each doctor, date and time. ErMate shows what will be new, changed, moved or removed."],
        ["Send", "Send to your team. ErMate adds new duties and updates changed ones — nothing else is removed."],
        ["Change later", "To redo a period, tick Replace and choose the dates. Duties on those dates that are not in the new file are cancelled, so old reminders stop."],
        ["Reminders", "Doctors are reminded before each duty while ErMate is open (30 minutes by default; each doctor can change it)."],
        ["Google Calendar (optional)", "Sync Google Calendar in the Rota planner makes your Google Calendar match the rota: new duties are invited, changed or reassigned duties update the same event, cancelled duties are cancelled. Re-syncing never sends repeat invites; if something fails, tap Retry. Ask each doctor to use their Gmail in their ErMate profile and to accept the first invite, so later ones are added to their calendar automatically."],
        ["Duty board", "Overview shows who is scheduled now (from the sent rota) and who has checked in. Being on the rota does not mark anyone present. You can mark a doctor present, absent or off duty for a set time with a reason — the rota is not changed."],
      ]
    : [
        ["Your duties", "Your duties appear here when the Team Admin or Rota Manager sends the rota. The Rota planner shows the whole team's rota by day, week or month."],
        ["Changes", "If a duty is moved or cancelled, ErMate tells you and the old reminder stops."],
        ["Reminders", "While ErMate is open, you are reminded before each duty — 30 minutes by default; change it in Team → Notifications."],
        ["When ErMate is closed", "If your Team Admin syncs Google Calendar, your duties arrive as Calendar invites to the email in your ErMate profile. Accept the first invite once; after that they appear in your Google Calendar automatically and its app reminds you."],
        ["Check in", "Being on the rota does not mark you present. Start your duty in ErMate when you arrive — the duty board then shows you as checked in."],
        ["Notifications", "Team → Notifications keeps your rota changes and team updates on every device. Choose your duty reminder there: 15 min, 30 min or 1 hour before."],
      ];
  return <GuideCard title="How Rota works" steps={steps} onHide={hide} testId="how-rota-works" />;
}

/**
 * The signed-in doctor's own upcoming duties (current team only — checked on the server).
 * ROTA-13: reads the SAME shared copy the reminders use, refreshes when the screen opens, when the app comes
 * back to the front, and every 5 minutes; resets when the account changes.
 */
export function MyUpcomingDuties() {
  const uid = auth.currentUser?.uid || "";
  const [st, setSt] = useState<MyShiftsState>(() => getMyShiftsState(uid));
  React.useEffect(() => {
    setSt(getMyShiftsState(uid));
    const off = subscribeMyShifts((next) => { if (next.uid === uid || !next.uid) setSt(getMyShiftsState(uid)); });
    const load = () => { if (uid) refreshMyShifts(uid).catch(() => {}); };
    load();
    const onVis = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", onVis);
    const t = setInterval(load, 5 * 60 * 1000);
    return () => { off(); document.removeEventListener("visibilitychange", onVis); clearInterval(t); };
  }, [uid]);
  const state = {
    loading: !st.loadedAt && !st.error,
    error: st.error && !st.loadedAt ? "Could not load your duties. Check your connection." : "",
    shifts: st.shifts.filter((s) => Date.parse(s.endIso) > Date.now()).slice(0, 10),
  };
  const fmt = (iso: string) => new Date(iso).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });
  const time = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });
  return (
    <div className={`${card} p-4 space-y-2`} data-testid="my-upcoming-duties">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-slate-900 dark:text-white">My upcoming duties</h2>
        <button type="button" onClick={() => uid && refreshMyShifts(uid).catch(() => {})} disabled={st.loading} className="text-[11px] font-semibold text-blue-600 disabled:opacity-50">{st.loading ? "Refreshing…" : "Refresh"}</button>
      </div>
      {st.error && st.loadedAt ? <p className="text-[11px] text-amber-600">Could not refresh — showing the last loaded list.</p> : null}
      {state.loading ? <p className="text-xs text-slate-400">Loading…</p>
        : state.error ? <p className="text-xs text-rose-600">{state.error}</p>
        : state.shifts.length === 0 ? <p className="text-xs text-slate-500">No duties sent to you yet.</p>
        : (
          <ul className="space-y-1">
            {state.shifts.map((s) => (
              <li key={s.id} className="flex justify-between gap-2 text-xs text-slate-700 dark:text-slate-300">
                <span className="font-semibold">{s.shiftType}</span>
                <span className="text-slate-500">{fmt(s.startIso)} – {time(s.endIso)}</span>
              </li>
            ))}
          </ul>
        )}
    </div>
  );
}