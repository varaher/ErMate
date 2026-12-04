import React, { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { fetchTeamDuties, previewRota, publishRota, TeamDuty, RotaPreview } from "../services/rotashifts";
import { normalizeShiftSlot } from "./ShiftTimingsEditor";
import { authenticateCalendarOnly, clearCalendarOnlyToken } from "../services/googleWorkspace";
import { syncRotaCalendar, RotaCalendarResult } from "../services/rotaCalendarSync";
import {
  Draft, PlannerRow, PlannerView, draftSize, draftToSend, dutyTimes, emptyDraft, findOverlaps, istDate, istTime,
  mergeDraft, rowsForDate, shiftAnchor, viewDates,
} from "../lib/rotaPlanner";

/**
 * Rota planner (Rota Part 2A, 3 Dec 2026). NEW FILE.
 * Day / week / month view of the SENT rota. Team Admin / HOD / Rota Manager can add a duty (from a hospital
 * shift or custom times), edit it (reschedule or give it to another doctor — the duty keeps its identity),
 * or cancel it, then Review & send. Sending uses the SAME preview + publish engine as an uploaded rota.
 * Everyone else sees the rota read-only.
 */

interface Props {
  members: { email: string; name: string }[];
  shifts: any[];          // hospital shift templates
  canEdit: boolean;
  onSent?: () => void;
}
const card = "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl";
const input = "text-[11px] px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100";
const todayIst = () => istDate(new Date().toISOString());
const fmtDay = (d: string) => new Date(`${d}T00:00:00+05:30`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
const fmt12 = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });

interface FormState { key: string; date: string; doctorEmail: string; slotId: string; start: string; end: string; shiftType: string }

export default function RotaPlanner({ members, shifts, canEdit, onSent }: Props) {
  const [view, setView] = useState<PlannerView>("week");
  const [anchor, setAnchor] = useState(todayIst());
  const [duties, setDuties] = useState<TeamDuty[]>([]);
  const [loadedAt, setLoadedAt] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<Draft>(emptyDraft());
  const [form, setForm] = useState<FormState | null>(null);
  // Part 2C: optional Google Calendar sync for the dates on screen (create / update / cancel / retry).
  const [cal, setCal] = useState<{ running?: boolean; done?: number; total?: number; result?: RotaCalendarResult; error?: string } | null>(null);
  const syncCalendar = async () => {
    setCal({ running: true, done: 0, total: 0 });
    try {
      const token = await authenticateCalendarOnly(); // Calendar permission only (no Drive)
      const result = await syncRotaCalendar(token, from, to, nameOf, (d, t) => setCal({ running: true, done: d, total: t }));
      if (result.authExpired) clearCalendarOnlyToken(); // next Retry asks Google again
      setCal({ result });
    } catch (e: any) {
      setCal({ error: e?.message || "Could not reach Google Calendar." });
    }
  };
  const [review, setReview] = useState<{ preview?: RotaPreview; error?: string; conflicts?: string[]; sending?: boolean; done?: string } | null>(null);

  const slots = useMemo(() => (shifts || []).map(normalizeShiftSlot).filter((s) => !s.offDuty && s.start && s.end), [shifts]);
  const dates = useMemo(() => viewDates(view, anchor), [view, anchor]);
  const from = dates[0], to = dates[dates.length - 1];
  const nameOf = (email: string) => members.find((m) => m.email.toLowerCase() === email.toLowerCase())?.name || email;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetchTeamDuties(from, to);
      setDuties(r.duties); setLoadedAt(Date.now()); setError("");
    } catch (e: any) {
      if (e?.status === 401 || e?.status === 403) { setDuties([]); setLoadedAt(0); setDraft(emptyDraft()); } // left the team: clear
      setError(e?.message || "Could not load the rota.");
    }
    finally { setLoading(false); }
  }, [from, to]);
  useEffect(() => { load(); }, [load]);

  const rows = useMemo(() => mergeDraft(duties, draft), [duties, draft]);
  const overlaps = useMemo(() => findOverlaps(rows), [rows]);
  const changes = draftSize(draft);
  const stale = loadedAt > 0 && Date.now() - loadedAt > 10 * 60 * 1000;

  // ── draft actions ──
  const openAdd = (date: string) => setForm({ key: "new", date, doctorEmail: members[0]?.email || "", slotId: slots[0]?.id || "custom", start: slots[0]?.start || "08:00", end: slots[0]?.end || "14:00", shiftType: slots[0]?.name || "" });
  const openEdit = (r: PlannerRow) => {
    const slot = slots.find((s) => s.name === r.shiftType && s.start === istTime(r.startIso) && s.end === istTime(r.endIso));
    setForm({ key: r.id || r.tempId!, date: istDate(r.startIso), doctorEmail: r.doctorEmail, slotId: slot?.id || "custom", start: istTime(r.startIso), end: istTime(r.endIso), shiftType: r.shiftType });
  };
  const saveForm = () => {
    if (!form) return;
    const slot = slots.find((s) => s.id === form.slotId);
    const start = slot ? slot.start! : form.start, end = slot ? slot.end! : form.end;
    const shiftType = (slot ? slot.name : form.shiftType.trim()) || "Duty";
    const times = dutyTimes(form.date, start, end);
    if (!times || !form.doctorEmail) return;
    const duty = { doctorEmail: form.doctorEmail.toLowerCase(), shiftType, ...times };
    setDraft((d) => {
      if (form.key === "new") return { ...d, adds: [...d.adds, { tempId: `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, ...duty }] };
      if (d.adds.some((a) => a.tempId === form.key)) return { ...d, adds: d.adds.map((a) => (a.tempId === form.key ? { ...a, ...duty } : a)) };
      const orig = duties.find((x) => x.id === form.key);
      const same = orig && orig.doctorEmail === duty.doctorEmail && orig.startIso === duty.startIso && orig.endIso === duty.endIso && orig.shiftType === duty.shiftType;
      const edits = { ...d.edits };
      if (same) delete edits[form.key]; else edits[form.key] = duty;
      return { ...d, edits };
    });
    setForm(null); setReview(null);
  };
  const cancelRow = (r: PlannerRow) => {
    setDraft((d) => r.kind === "new"
      ? { ...d, adds: d.adds.filter((a) => a.tempId !== r.tempId) }
      : { ...d, cancels: [...new Set([...d.cancels, r.id])], edits: Object.fromEntries(Object.entries(d.edits).filter(([k]) => k !== r.id)) });
    setReview(null);
  };
  const undoRow = (r: PlannerRow) => {
    setDraft((d) => ({ ...d, cancels: d.cancels.filter((x) => x !== r.id), edits: Object.fromEntries(Object.entries(d.edits).filter(([k]) => k !== r.id)) }));
    setReview(null);
  };

  // ── review & send (same engine as upload) ──
  const startReview = async () => {
    setReview({});
    const { shifts: send, cancelIds } = draftToSend(draft);
    try {
      const p = await previewRota(send as any, { cancelIds });
      setReview({ preview: p });
    } catch (e: any) { setReview({ error: e?.message || "Could not check the changes.", conflicts: e?.conflicts || [] }); }
  };
  const send = async () => {
    if (!review?.preview) return;
    const { shifts: s, cancelIds } = draftToSend(draft);
    setReview({ ...review, sending: true });
    try {
      const r = await publishRota(s as any, { cancelIds, expectedRevision: review.preview.revision });
      setDraft(emptyDraft());
      setReview({ done: `Sent. ${r.counts?.new || 0} new · ${r.counts?.changed || 0} changed · ${r.counts?.cancelled || 0} cancelled.` });
      await load();
      onSent?.();
    } catch (e: any) {
      setReview({ error: e?.message || "Could not send.", conflicts: e?.conflicts || [] });
      if (e?.code === "ROTA_CHANGED") load();
    }
  };

  const Row = ({ r }: { r: PlannerRow }) => {
    const key = r.id || r.tempId!;
    const tag = r.kind === "new" ? "New" : r.kind === "edited" ? "Edited" : r.kind === "cancelled" ? "Cancel" : "";
    return (
      <div className={`p-2 rounded-xl border text-[11px] ${overlaps.has(key) ? "border-rose-300 bg-rose-50 dark:bg-rose-950/20" : "border-slate-100 dark:border-slate-800"} ${r.kind === "cancelled" ? "opacity-60" : ""}`}>
        <div className="flex items-center justify-between gap-2">
          <span className={`font-semibold text-slate-800 dark:text-slate-100 truncate ${r.kind === "cancelled" ? "line-through" : ""}`}>{nameOf(r.doctorEmail)}</span>
          {tag && <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300">{tag}</span>}
        </div>
        <p className={`text-slate-500 ${r.kind === "cancelled" ? "line-through" : ""}`}>{r.shiftType} · {fmt12(r.startIso)} – {fmt12(r.endIso)}{istDate(r.endIso) !== istDate(r.startIso) ? " (next day)" : ""}</p>
        {r.kind === "edited" && r.original && (r.original.doctorEmail !== r.doctorEmail || r.original.startIso !== r.startIso || r.original.endIso !== r.endIso) && (
          <p className="text-[10px] text-slate-400">Was: {nameOf(r.original.doctorEmail)} · {fmtDay(istDate(r.original.startIso))} {fmt12(r.original.startIso)}–{fmt12(r.original.endIso)}</p>
        )}
        {overlaps.has(key) && <p className="text-[10px] text-rose-600">Overlaps another duty of this doctor</p>}
        {canEdit && (
          <div className="flex gap-3 mt-1">
            {r.kind !== "cancelled" && <button type="button" onClick={() => openEdit(r)} className="text-blue-600 font-semibold">Edit</button>}
            {r.kind !== "cancelled" && <button type="button" onClick={() => cancelRow(r)} className="text-rose-600 font-semibold">{r.kind === "new" ? "Remove" : "Cancel duty"}</button>}
            {(r.kind === "cancelled" || r.kind === "edited") && <button type="button" onClick={() => undoRow(r)} className="text-slate-500 font-semibold">Undo</button>}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className={`${card} p-4 md:p-5 space-y-3`} data-testid="rota-planner">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <CalendarDays className="w-4 h-4 text-indigo-500" />
          <h2 className="text-sm font-bold text-slate-900 dark:text-white">Rota planner</h2>
        </div>
        <div className="flex rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden">
          {(["day", "week", "month"] as PlannerView[]).map((v) => (
            <button key={v} type="button" onClick={() => setView(v)} className={`px-2.5 py-1 text-[11px] font-bold ${view === v ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900" : "text-slate-600 dark:text-slate-300"}`}>{v === "day" ? "Day" : v === "week" ? "Week" : "Month"}</button>
          ))}
        </div>
      </div>
      <div className="flex items-center justify-between gap-2">
        <button type="button" onClick={() => setAnchor(shiftAnchor(view, anchor, -1))} className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Previous"><ChevronLeft className="w-4 h-4" /></button>
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">{from === to ? fmtDay(from) : `${fmtDay(from)} – ${fmtDay(to)}`}</span>
          <input type="date" value={anchor} onChange={(e) => e.target.value && setAnchor(e.target.value)} className={input} aria-label="Go to date" />
        </div>
        <button type="button" onClick={() => setAnchor(shiftAnchor(view, anchor, 1))} className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Next"><ChevronRight className="w-4 h-4" /></button>
      </div>
      {error && <p className="text-xs text-rose-600">{error}</p>}
      {stale && <p className="text-[11px] text-amber-600">Loaded {Math.round((Date.now() - loadedAt) / 60000)} min ago. <button type="button" onClick={load} className="underline">Reload</button></p>}
      {loading && !loadedAt && <p className="text-xs text-slate-400">Loading…</p>}

      <div className={view === "month" ? "space-y-2 max-h-[60vh] overflow-y-auto pr-1" : "space-y-2"}>
        {dates.map((d) => {
          const list = rowsForDate(rows, d);
          if (view === "month" && list.length === 0 && !canEdit) return null;
          return (
            <div key={d} className="space-y-1">
              <div className="flex items-center justify-between">
                <p className={`text-[11px] font-bold ${d === todayIst() ? "text-indigo-600" : "text-slate-700 dark:text-slate-200"}`}>{fmtDay(d)}{d === todayIst() ? " · Today" : ""}</p>
                {canEdit && <button type="button" onClick={() => openAdd(d)} className="text-[10px] font-semibold text-emerald-600 flex items-center gap-0.5"><Plus className="w-3 h-3" />Add duty</button>}
              </div>
              {list.length === 0 ? <p className="text-[10px] text-slate-400">No duties</p> : list.map((r) => <Row key={r.id || r.tempId} r={r} />)}
            </div>
          );
        })}
      </div>

      {form && (
        <div className="p-3 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/50 dark:bg-indigo-950/20 space-y-2" data-testid="rota-planner-form">
          <p className="text-[11px] font-bold text-slate-800 dark:text-slate-100">{form.key === "new" ? "Add duty" : "Edit duty"}</p>
          <div className="grid grid-cols-2 gap-2">
            <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} className={input} />
            <select value={form.doctorEmail} onChange={(e) => setForm({ ...form, doctorEmail: e.target.value })} className={input}>
              {members.map((m) => <option key={m.email} value={m.email}>{m.name || m.email}</option>)}
            </select>
            <select value={form.slotId} onChange={(e) => { const s = slots.find((x) => x.id === e.target.value); setForm({ ...form, slotId: e.target.value, ...(s ? { start: s.start!, end: s.end!, shiftType: s.name } : {}) }); }} className={`${input} col-span-2`}>
              {slots.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.start}–{s.end}</option>)}
              <option value="custom">Custom times…</option>
            </select>
            {form.slotId === "custom" && (
              <>
                <input type="text" value={form.shiftType} maxLength={40} placeholder="Duty name" onChange={(e) => setForm({ ...form, shiftType: e.target.value })} className={`${input} col-span-2`} />
                <input type="time" value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} className={input} />
                <input type="time" value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} className={input} />
              </>
            )}
          </div>
          {form.slotId === "custom" && form.end && form.start && form.end <= form.start && <p className="text-[10px] text-slate-500">Ends the next morning.</p>}
          <div className="flex gap-2">
            <button type="button" onClick={saveForm} disabled={!form.doctorEmail || !form.date || (form.slotId === "custom" && (!form.start || !form.end || form.start === form.end))} className="text-[11px] font-bold px-3 py-1 rounded-lg bg-indigo-600 text-white disabled:opacity-50">Add to changes</button>
            <button type="button" onClick={() => setForm(null)} className="text-[11px] text-slate-500">Close</button>
          </div>
          {form.key !== "new" && <p className="text-[10px] text-slate-400">Changing the doctor gives this duty to them; the first doctor is told it was moved.</p>}
        </div>
      )}

      {canEdit && (changes > 0 || review) && (
        <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 space-y-2" data-testid="rota-planner-review">
          {!review && (
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] text-slate-700 dark:text-slate-200">{changes} change{changes === 1 ? "" : "s"} not sent yet{overlaps.size ? " · fix overlaps first" : ""}</p>
              <div className="flex gap-2">
                <button type="button" onClick={() => setDraft(emptyDraft())} className="text-[11px] text-slate-500">Discard</button>
                <button type="button" onClick={startReview} disabled={overlaps.size > 0} className="text-[11px] font-bold px-3 py-1 rounded-lg bg-emerald-600 text-white disabled:opacity-50">Review & send</button>
              </div>
            </div>
          )}
          {review && !review.preview && !review.error && !review.done && <p className="text-[11px] text-slate-400">Checking…</p>}
          {review?.error && (
            <div className="space-y-1">
              <p className="text-[11px] text-rose-600">{review.error}</p>
              {(review.conflicts || []).map((c, i) => <p key={i} className="text-[10px] text-rose-600">• {c}</p>)}
              <button type="button" onClick={() => setReview(null)} className="text-[11px] underline text-slate-600">Back to changes</button>
            </div>
          )}
          {review?.preview && (
            <div className="space-y-1">
              <p className="text-[11px] text-slate-700 dark:text-slate-200"><b>What changes:</b> {review.preview.counts.new} new · {review.preview.counts.changed} changed · {review.preview.counts.cancelled} cancelled</p>
              {review.preview.transfers.map((t) => <p key={t.id} className="text-[10px] text-slate-600">• {nameOf(t.from)} → {nameOf(t.to)} ({fmtDay(istDate(t.startIso))} {fmt12(t.startIso)})</p>)}
              {review.preview.toCancel.map((c, i) => <p key={i} className="text-[10px] text-rose-600">• Cancel: {nameOf(c.doctorEmail)} · {c.shiftType} · {fmtDay(istDate(c.startIso))} {fmt12(c.startIso)}</p>)}
              <div className="flex gap-2 pt-1">
                <button type="button" onClick={() => setReview(null)} className="text-[11px] text-slate-500">Back</button>
                <button type="button" onClick={send} disabled={review.sending} className="text-[11px] font-bold px-3 py-1 rounded-lg bg-emerald-600 text-white disabled:opacity-50">{review.sending ? "Sending…" : "Send to team"}</button>
              </div>
            </div>
          )}
          {review?.done && (
            <div className="flex items-center justify-between">
              <p className="text-[11px] text-emerald-700 dark:text-emerald-300">{review.done}</p>
              <button type="button" onClick={() => setReview(null)} className="text-[11px] text-slate-500">OK</button>
            </div>
          )}
        </div>
      )}
      {canEdit && (
        <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 space-y-1.5" data-testid="rota-calendar-sync">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-bold text-slate-700 dark:text-slate-200">Google Calendar (optional)</p>
            <button type="button" onClick={syncCalendar} disabled={!!cal?.running || changes > 0} className="text-[11px] font-bold px-3 py-1 rounded-lg border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 disabled:opacity-50">
              {cal?.running ? `Syncing… ${cal.total ? `${cal.done}/${cal.total}` : ""}` : cal?.result?.failed ? "Retry" : "Sync Google Calendar"}
            </button>
          </div>
          <p className="text-[10px] text-slate-500">Makes your Google Calendar match this rota for the dates shown: new duties are invited, changed or reassigned duties update the same event, cancelled duties are cancelled. No repeat invites.{changes > 0 ? " Send your changes first." : ""}</p>
          {cal?.result && (
            <p className="text-[11px] text-slate-700 dark:text-slate-200">
              {cal.result.created} invited · {cal.result.updated} updated · {cal.result.cancelled} cancelled · {cal.result.unchanged} already up to date{cal.result.failed ? ` · ${cal.result.failed} failed` : ""}
            </p>
          )}
          {cal?.result?.failed ? <p className="text-[10px] text-rose-600">{cal.result.authExpired ? "Google sign-in expired. Tap Retry to connect again." : `Some changes did not go: ${cal.result.firstError}. Tap Retry.`}</p> : null}
          {cal?.result?.linkSaveError && <p className="text-[10px] text-amber-600">{cal.result.linkSaveError}</p>}
          {cal?.result && cal.result.otherOwners.length > 0 && <p className="text-[10px] text-amber-600">Another Google account ({cal.result.otherOwners.join(", ")}) also syncs this team's rota. Use one account, or doctors may get two invites.</p>}
          {cal?.error && <p className="text-[10px] text-rose-600">{cal.error} The rota in ErMate is not affected.</p>}
        </div>
      )}
      <p className="text-[10px] text-slate-400">The rota shows who is scheduled. It does not mark anyone present — doctors check in themselves.</p>
    </div>
  );
}