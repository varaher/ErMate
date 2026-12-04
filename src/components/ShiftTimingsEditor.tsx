import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, Plus, RotateCcw, Trash2 } from "lucide-react";
import { codesToText, textToCodes, duplicateCodes } from "../lib/rotaGrid";

/**
 * Shift timings editor (Rota stabilization Part 1, 3 Dec 2026). NEW FILE.
 * One editor for the team's shift slots, used by the Rota tab and the "Edit shift timings" pop-up.
 *  - ROTA-01: anyone the parent says can edit (Team Admin, HOD, Rota Manager) can edit; others read only.
 *  - ROTA-08: "Saved" is shown only after the save really succeeded; a failed save keeps the editor open
 *    with the reason.
 *  - ROTA-09: start / end are picked with time pickers (no free text); a shift that ends at or before it
 *    starts is marked "ends next day"; a shift still assigned to doctors cannot be deleted until they are
 *    moved; restoring the default template asks first.
 * Stored shape stays compatible with older screens: { id, name, time: "HH:MM - HH:MM" | "Off Duty", color }
 * plus start, end and overnight.
 */

export interface ShiftSlot {
  id: string;
  name: string;
  time: string;
  color: string;
  start?: string;
  end?: string;
  overnight?: boolean;
  offDuty?: boolean;
  /** 4 Dec 2026: the short forms this hospital's rota uses for this shift ("M", "MOR"). On the off-duty slot:
   *  every "not a duty" form (O, OFF, L, CL, CO …). Read by the rota upload — never guessed. */
  codes?: string[];
}

interface Props {
  shifts: ShiftSlot[];
  defaultShifts: ShiftSlot[];
  colorOptions: { label: string; color: string }[];
  canEdit: boolean;
  /** Active team members (for "in use" checks). */
  members: { name?: string; shift?: string; status?: string }[];
  /** Must reject (throw) when the save did not happen. `baseShifts` = what this editor started from. */
  onSave: (next: ShiftSlot[], baseShifts: ShiftSlot[]) => Promise<void>;
  onSaved?: () => void;
  compact?: boolean;
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const isOffText = (t: string) => /off/i.test(t);

/** Reads "08:00 - 14:00" (or start/end fields) into a slot with explicit start, end and overnight. */
export function normalizeShiftSlot(s: any): ShiftSlot {
  const time = String(s?.time || "").trim();
  let start = String(s?.start || "");
  let end = String(s?.end || "");
  if (!start || !end) {
    const m = time.match(/(\d{1,2}):(\d{2})\s*[-–to]+\s*(\d{1,2}):(\d{2})/i);
    if (m) {
      start = `${m[1].padStart(2, "0")}:${m[2]}`;
      end = `${m[3].padStart(2, "0")}:${m[4]}`;
    }
  }
  const offDuty = s?.offDuty === true || (!start && isOffText(time)) || String(s?.id || "") === "off";
  const valid = HHMM.test(start) && HHMM.test(end);
  const codes = Array.isArray(s?.codes) ? textToCodes(s.codes.join(",")) : [];
  return {
    codes,
    id: String(s?.id || ""),
    name: String(s?.name || ""),
    color: String(s?.color || ""),
    offDuty,
    start: offDuty ? "" : valid ? start : start,
    end: offDuty ? "" : valid ? end : end,
    overnight: !offDuty && valid ? end <= start : false,
    time: offDuty ? "Off Duty" : valid ? `${start} - ${end}` : time,
  };
}

function hoursOf(start: string, end: string): string {
  if (!HHMM.test(start) || !HHMM.test(end)) return "";
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  let mins = eh * 60 + em - (sh * 60 + sm);
  if (mins <= 0) mins += 24 * 60;
  const h = mins / 60;
  return `${Number.isInteger(h) ? h : h.toFixed(1)} h`;
}

/** Problems that block saving. Never silently defaults a missing time. */
export function validateShiftSlots(list: ShiftSlot[]): string[] {
  const errors: string[] = [];
  const names = new Set<string>();
  if (list.length === 0) errors.push("Keep at least one shift.");
  list.forEach((s, i) => {
    const label = s.name.trim() || `Shift ${i + 1}`;
    if (!s.name.trim()) errors.push(`Shift ${i + 1} needs a name.`);
    const key = s.name.trim().toLowerCase();
    if (key && names.has(key)) errors.push(`Two shifts are called "${s.name.trim()}".`);
    names.add(key);
    if (!s.offDuty) {
      if (!HHMM.test(String(s.start || ""))) errors.push(`${label}: choose a start time.`);
      if (!HHMM.test(String(s.end || ""))) errors.push(`${label}: choose an end time.`);
      if (HHMM.test(String(s.start || "")) && s.start === s.end) errors.push(`${label}: start and end cannot be the same.`);
    }
  });
  for (const c of duplicateCodes(list)) errors.push(`The short form "${c}" is used for two shifts. Keep it on one.`);
  return errors;
}

/** The stored form of a slot (keeps the old "time" text for older screens). */
export function toStoredSlot(s: ShiftSlot): ShiftSlot {
  const codes = textToCodes((s.codes || []).join(","));
  if (s.offDuty) return { id: s.id, name: s.name.trim(), color: s.color, time: "Off Duty", offDuty: true, codes };
  return {
    id: s.id, name: s.name.trim(), color: s.color, codes,
    start: s.start, end: s.end, overnight: String(s.end) <= String(s.start),
    time: `${s.start} - ${s.end}`,
  };
}

const isActiveStatus = (st: unknown) => ["active", "active (joined)"].includes(String(st || "").trim().toLowerCase());

export default function ShiftTimingsEditor({ shifts, defaultShifts, colorOptions, canEdit, members, onSave, onSaved, compact }: Props) {
  const base = useMemo(() => shifts.map(normalizeShiftSlot), [shifts]);
  const [rows, setRows] = useState<ShiftSlot[]>(base);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [blockedDelete, setBlockedDelete] = useState("");
  const [conflict, setConflict] = useState(false);
  // ROTA-12: the timings this edit STARTED from. Frozen while there are unsaved edits, so a live update from
  // another admin can never silently become our "base" (which would let our save overwrite theirs).
  const editBaseRef = useRef<ShiftSlot[]>(shifts);

  // Follow live changes from other admins while this editor has no unsaved edits.
  useEffect(() => { if (!dirty) { setRows(base); editBaseRef.current = shifts; } }, [base, dirty]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadTheirVersion = () => {
    editBaseRef.current = shifts;
    setRows(base);
    setDirty(false); setConflict(false);
    setStatus({ ok: true, text: "Loaded the latest timings. Make your change again if it is still needed." });
  };

  const inUse = (id: string) => members.filter(m => isActiveStatus(m.status) && String(m.shift || "") === id);

  const update = (id: string, patch: Partial<ShiftSlot>) => {
    setRows(prev => prev.map(r => (r.id === id ? { ...r, ...patch } : r)));
    setDirty(true); setStatus(null);
  };

  const add = () => {
    const id = `custom_${Date.now().toString(36)}`;
    setRows(prev => [...prev, { id, name: "", time: "", color: colorOptions[0]?.color || "", start: "", end: "", overnight: false }]);
    setDirty(true); setStatus(null);
  };

  const remove = (id: string) => {
    const users = inUse(id);
    if (users.length) {
      const names = users.slice(0, 4).map(m => m.name || "a doctor").join(", ");
      setBlockedDelete(`${users.length} doctor${users.length === 1 ? " is" : "s are"} on this shift (${names}${users.length > 4 ? "…" : ""}). Move them to another shift first.`);
      return;
    }
    setBlockedDelete("");
    setRows(prev => prev.filter(r => r.id !== id));
    setDirty(true); setStatus(null);
  };

  const restoreDefaults = () => {
    const keepIds = new Set(defaultShifts.map(d => d.id));
    const stranded = rows.filter(r => !keepIds.has(r.id) && inUse(r.id).length > 0);
    if (stranded.length) {
      setBlockedDelete(`Doctors are on ${stranded.map(s => `"${s.name}"`).join(", ")}, which the default template does not have. Move them first.`);
      setConfirmRestore(false);
      return;
    }
    setRows(defaultShifts.map(normalizeShiftSlot));
    setDirty(true); setConfirmRestore(false); setStatus(null);
  };

  const errors = validateShiftSlots(rows);

  const save = async () => {
    if (!canEdit || saving) return;
    if (errors.length) { setStatus({ ok: false, text: errors[0] }); return; }
    setSaving(true); setStatus(null);
    try {
      await onSave(rows.map(toStoredSlot), editBaseRef.current);
      editBaseRef.current = rows.map(toStoredSlot);
      setDirty(false); setConflict(false);
      setStatus({ ok: true, text: "Saved. Every member of your team now sees these timings." });
      onSaved?.();
    } catch (e: any) {
      if (/someone else changed/i.test(String(e?.message || ""))) {
        setConflict(true); // keep the user's edits on screen; let them choose
        setStatus({ ok: false, text: "Someone else changed the shift timings while you were editing. Nothing was saved. Load their version, then make your change again." });
      } else {
        setStatus({ ok: false, text: e?.message || "Could not save. Nothing was changed — please try again." });
      }
    } finally {
      setSaving(false);
    }
  };

  const input = "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1 text-xs text-slate-900 dark:text-white disabled:opacity-60";

  return (
    <div className="space-y-3" data-testid="shift-timings-editor">
      {!canEdit && (
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          Only the Team Admin, HOD or a Rota Manager can change shift timings. You can view them here.
        </p>
      )}

      <div className="space-y-2">
        {rows.map((s) => {
          const used = inUse(s.id).length;
          return (
            <div key={s.id} className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl space-y-2">
              <div className="flex items-center gap-2">
                <input
                  type="text" value={s.name} disabled={!canEdit} maxLength={40}
                  placeholder="Shift name (e.g. Morning)"
                  onChange={(e) => update(s.id, { name: e.target.value })}
                  className={`${input} flex-1 font-bold`}
                />
                {canEdit && (
                  <button type="button" onClick={() => remove(s.id)} title="Delete shift"
                    className="p-1.5 text-slate-400 hover:text-rose-600 rounded-lg cursor-pointer">
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1 text-[11px] text-slate-500">
                  <input type="checkbox" checked={!!s.offDuty} disabled={!canEdit}
                    onChange={(e) => update(s.id, e.target.checked ? { offDuty: true, start: "", end: "" } : { offDuty: false })} />
                  Off duty (no hours)
                </label>
                {!s.offDuty && (
                  <>
                    <input type="time" value={s.start || ""} disabled={!canEdit} aria-label="Start time"
                      onChange={(e) => update(s.id, { start: e.target.value })} className={`${input} font-mono`} />
                    <span className="text-xs text-slate-400">to</span>
                    <input type="time" value={s.end || ""} disabled={!canEdit} aria-label="End time"
                      onChange={(e) => update(s.id, { end: e.target.value })} className={`${input} font-mono`} />
                    {HHMM.test(String(s.start)) && HHMM.test(String(s.end)) && s.start !== s.end && (
                      <span className="text-[10px] font-mono text-slate-500">
                        {hoursOf(String(s.start), String(s.end))}{String(s.end) < String(s.start) || s.end === "00:00" ? " · ends next day" : ""}
                      </span>
                    )}
                  </>
                )}
                {colorOptions.length > 0 && (
                  <select value={s.color} disabled={!canEdit} onChange={(e) => update(s.id, { color: e.target.value })}
                    className={`${input} text-[10px] font-bold`}>
                    {colorOptions.map((c, i) => <option key={i} value={c.color}>{c.label}</option>)}
                  </select>
                )}
                {used > 0 && <span className="text-[10px] text-slate-400">{used} on this shift</span>}
              </div>
              <label className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500" data-testid="shift-codes">
                <span className="font-semibold">{s.offDuty ? "Short forms that mean no duty" : "Short forms in your rota"}</span>
                <CodesInput value={s.codes} disabled={!canEdit} placeholder={s.offDuty ? "O, OFF, L, CL, CO" : "e.g. M, MOR"}
                  onChange={(codes) => update(s.id, { codes })} className={`${input} font-mono flex-1 min-w-[140px]`} />
              </label>
            </div>
          );
        })}
      </div>

      {blockedDelete && <p className="text-[11px] text-amber-700 dark:text-amber-400">{blockedDelete}</p>}

      {canEdit && (
        <div className={`flex flex-wrap items-center gap-2 ${compact ? "" : "pt-1"}`}>
          <button type="button" onClick={add}
            className="px-3 py-1.5 border border-indigo-200 dark:border-indigo-900 text-indigo-700 dark:text-indigo-300 font-bold text-xs rounded-xl flex items-center gap-1 cursor-pointer">
            <Plus className="w-3.5 h-3.5" /> Add shift
          </button>
          {!confirmRestore ? (
            <button type="button" onClick={() => setConfirmRestore(true)}
              className="px-3 py-1.5 text-slate-500 font-bold text-xs rounded-xl flex items-center gap-1 cursor-pointer">
              <RotateCcw className="w-3.5 h-3.5" /> Restore default timings
            </button>
          ) : (
            <span className="flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300">
              Replace with the default template?
              <button type="button" onClick={restoreDefaults} className="font-bold text-rose-600">Yes, restore</button>
              <button type="button" onClick={() => setConfirmRestore(false)} className="font-bold text-slate-500">No</button>
            </span>
          )}
          <div className="flex-1" />
          <button type="button" onClick={() => void save()} disabled={saving || !dirty}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-bold text-xs rounded-xl flex items-center gap-1.5 cursor-pointer">
            <Check className="w-3.5 h-3.5" /> {saving ? "Saving…" : "Save shift timings"}
          </button>
        </div>
      )}

      {canEdit && dirty && errors.length > 0 && <p className="text-[11px] text-rose-600">{errors[0]}</p>}
      {status && (
        <p className={`text-xs font-bold px-3 py-2 rounded-xl ${status.ok ? "text-emerald-700 bg-emerald-50 border border-emerald-200" : "text-rose-700 bg-rose-50 border border-rose-200"}`}>
          {status.text}
          {conflict && !status.ok && (
            <button type="button" onClick={loadTheirVersion} className="ml-2 underline" data-testid="shift-load-theirs">Load their version</button>
          )}
        </p>
      )}
    </div>
  );
}
/** Comma-separated short forms; keeps what the user typed until they leave the box. */
function CodesInput({ value, onChange, disabled, placeholder, className }: { value?: string[]; onChange: (c: string[]) => void; disabled?: boolean; placeholder: string; className: string }) {
  const [text, setText] = useState(codesToText(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => { if (!focused) setText(codesToText(value)); }, [value, focused]);
  return (
    <input type="text" value={text} disabled={disabled} placeholder={placeholder} maxLength={80} aria-label="Short forms"
      onFocus={() => setFocused(true)}
      onChange={(e) => { setText(e.target.value); onChange(textToCodes(e.target.value)); }}
      onBlur={() => { setFocused(false); setText(codesToText(textToCodes(text))); }}
      className={className} />
  );
}