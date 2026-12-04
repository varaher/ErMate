/**
 * Rota planner helpers (Rota Part 2A, 3 Dec 2026). NEW FILE. Pure — tested in verify_rota_part2a.ts.
 * The planner prepares a DRAFT of changes (add / edit / cancel) and sends it through the SAME preview + publish
 * engine as an uploaded rota. Nothing here writes anything.
 * Times are India time (IST, +05:30, no daylight saving).
 */

export interface PlannerDuty { id: string; doctorEmail: string; shiftType: string; startIso: string; endIso: string }
export interface DraftAdd { tempId: string; doctorEmail: string; shiftType: string; startIso: string; endIso: string }
export interface Draft {
  adds: DraftAdd[];
  edits: Record<string, { doctorEmail: string; shiftType: string; startIso: string; endIso: string }>; // by existing id
  cancels: string[]; // existing ids
}
export type PlannerView = "day" | "week" | "month";
export interface PlannerRow extends PlannerDuty { kind: "existing" | "new" | "edited" | "cancelled"; tempId?: string; original?: PlannerDuty }

export const emptyDraft = (): Draft => ({ adds: [], edits: {}, cancels: [] });
export const draftSize = (d: Draft) => d.adds.length + Object.keys(d.edits).length + d.cancels.length;

const IST = 330 * 60 * 1000;
/** "2026-12-04" + "20:00" (IST) → ISO instant */
export function istIso(date: string, hhmm: string): string {
  return new Date(Date.parse(`${date}T${hhmm}:00+05:30`)).toISOString();
}
export const istDate = (iso: string) => new Date(Date.parse(iso) + IST).toISOString().slice(0, 10);
export const istTime = (iso: string) => new Date(Date.parse(iso) + IST).toISOString().slice(11, 16);
export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}

/** Duty times for a date + start/end clock times. End at or before start = ends next morning (overnight). */
export function dutyTimes(date: string, start: string, end: string): { startIso: string; endIso: string } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end)) return null;
  const startIso = istIso(date, start);
  const endIso = istIso(end <= start ? addDays(date, 1) : date, end);
  return { startIso, endIso };
}

/** Visible dates for a view. Week starts Monday. Month = the calendar month of the anchor. */
export function viewDates(view: PlannerView, anchor: string): string[] {
  if (view === "day") return [anchor];
  if (view === "week") {
    const dow = (new Date(`${anchor}T00:00:00Z`).getUTCDay() + 6) % 7; // Mon=0
    const mon = addDays(anchor, -dow);
    return Array.from({ length: 7 }, (_, i) => addDays(mon, i));
  }
  const first = `${anchor.slice(0, 7)}-01`;
  const out: string[] = [];
  for (let d = first; d.slice(0, 7) === first.slice(0, 7); d = addDays(d, 1)) out.push(d);
  return out;
}
export function shiftAnchor(view: PlannerView, anchor: string, dir: 1 | -1): string {
  if (view === "day") return addDays(anchor, dir);
  if (view === "week") return addDays(anchor, 7 * dir);
  const [y, m] = anchor.split("-").map(Number);
  const nm = m - 1 + dir;
  const ny = y + Math.floor(nm / 12);
  return `${ny}-${String(((nm % 12) + 12) % 12 + 1).padStart(2, "0")}-01`;
}

/** Existing duties with the draft applied, for display. Cancelled ones stay visible (struck through). */
export function mergeDraft(existing: PlannerDuty[], draft: Draft): PlannerRow[] {
  const cancel = new Set(draft.cancels);
  const rows: PlannerRow[] = existing.map((e) => {
    if (cancel.has(e.id)) return { ...e, kind: "cancelled" as const };
    const ed = draft.edits[e.id];
    if (ed) return { id: e.id, ...ed, kind: "edited" as const, original: e };
    return { ...e, kind: "existing" as const };
  });
  for (const a of draft.adds) rows.push({ id: "", tempId: a.tempId, doctorEmail: a.doctorEmail, shiftType: a.shiftType, startIso: a.startIso, endIso: a.endIso, kind: "new" });
  return rows.sort((a, b) => Date.parse(a.startIso) - Date.parse(b.startIso) || a.doctorEmail.localeCompare(b.doctorEmail));
}

/** Keys (id or tempId) of rows that overlap another live row of the same doctor. */
export function findOverlaps(rows: PlannerRow[]): Set<string> {
  const out = new Set<string>();
  const live = rows.filter((r) => r.kind !== "cancelled");
  const byDoc = new Map<string, PlannerRow[]>();
  for (const r of live) { const k = r.doctorEmail.toLowerCase(); if (!byDoc.has(k)) byDoc.set(k, []); byDoc.get(k)!.push(r); }
  for (const list of byDoc.values()) {
    list.sort((a, b) => Date.parse(a.startIso) - Date.parse(b.startIso));
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      if (Date.parse(list[j].startIso) >= Date.parse(list[i].endIso)) break;
      out.add(list[i].id || list[i].tempId!); out.add(list[j].id || list[j].tempId!);
    }
  }
  return out;
}

/** Rows that belong on a date: duties that START on that IST date (a night duty belongs to its start date). */
export const rowsForDate = (rows: PlannerRow[], date: string) => rows.filter((r) => istDate(r.startIso) === date);

/** The draft as a publish request for the shared engine. Edits carry assignmentId (stable identity). */
export function draftToSend(draft: Draft): { shifts: { doctorEmail: string; shiftType: string; startIso: string; endIso: string; assignmentId?: string }[]; cancelIds: string[] } {
  const shifts = [
    ...Object.entries(draft.edits).map(([id, e]) => ({ ...e, assignmentId: id })),
    ...draft.adds.map((a) => ({ doctorEmail: a.doctorEmail, shiftType: a.shiftType, startIso: a.startIso, endIso: a.endIso })),
  ];
  return { shifts, cancelIds: [...draft.cancels] };
}
/** IST date of an ISO instant (alias for screens that also import the server-named helper). */
export const istDateKeyClient = (iso: string) => (Number.isFinite(Date.parse(iso)) ? istDate(iso) : "");
/** Split from..to (IST dates) into windows of at most `maxDays` days (the server reads ≤ 62 days at a time). */
export function dateWindows(from: string, to: string, maxDays: number): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  for (let f = from; f <= to; f = addDays(f, maxDays)) {
    const end = addDays(f, maxDays - 1);
    out.push({ from: f, to: end < to ? end : to });
  }
  return out;
}