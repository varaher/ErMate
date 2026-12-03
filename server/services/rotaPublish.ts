import { createHash } from "crypto";

/**
 * Rota publishing plan (Rota stabilization Part 1, 3 Dec 2026). NEW FILE. Pure — no database calls.
 *
 * ROTA-03: before this, sending a changed rota left the old duty in place (8 AM moved to 10 AM → both
 * reminders; a removed or reassigned duty kept reminding the old doctor). Now a publish covers the IST
 * dates it contains. With `replace` on, every active duty of this team on those dates that is not in the
 * new rota is CANCELLED (kept for history, status "cancelled"), so its reminder stops. Duties on other
 * dates are never touched (a partial upload cannot erase unrelated weeks).
 *
 * Duty identity stays the same as before — team + doctor email + start time — so re-sending an
 * unchanged rota rewrites nothing and never duplicates.
 */

export interface PublishShift { doctorEmail: string; shiftType: string; startIso: string; endIso: string }
export interface ExistingDuty {
  id: string;
  teamId?: string;
  doctorEmail?: string;
  shiftType?: string;
  startIso?: string;
  endIso?: string;
  status?: string;
}

const IST_OFFSET_MS = 330 * 60 * 1000;
/** IST calendar date (YYYY-MM-DD) of an instant. */
export function istDateKey(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  return new Date(t + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function dutyId(teamId: string, doctorEmail: string, startIso: string): string {
  return createHash("sha256").update(`${teamId}|${doctorEmail}|${startIso}`).digest("hex").slice(0, 40);
}

export interface RotaPlan {
  range: { from: string; to: string } | null;
  upserts: { id: string; shift: PublishShift; isNew: boolean; isChanged: boolean }[];
  cancels: { id: string; doctorEmail: string; startIso: string; moved: boolean }[];
  counts: { new: number; changed: number; unchanged: number; moved: number; cancelled: number };
  /** Doctors whose duties changed (new, changed, moved or cancelled) — for "rota updated" notices. */
  affectedEmails: string[];
}

export function planRotaPublish(teamId: string, shifts: PublishShift[], existing: ExistingDuty[], replace: boolean): RotaPlan {
  const days = shifts.map(s => istDateKey(s.startIso)).filter(Boolean).sort();
  const range = days.length ? { from: days[0], to: days[days.length - 1] } : null;

  const byId = new Map<string, ExistingDuty>();
  for (const e of existing) if (e && e.id && (!e.teamId || e.teamId === teamId)) byId.set(e.id, e);

  const affected = new Set<string>();
  const upserts: RotaPlan["upserts"] = [];
  const newIds = new Set<string>();
  const newDocDay = new Set<string>(); // doctor|date that has a duty in the new rota
  let unchanged = 0, changed = 0, created = 0;

  for (const s of shifts) {
    const id = dutyId(teamId, s.doctorEmail, s.startIso);
    if (newIds.has(id)) continue; // same duty twice in one upload
    newIds.add(id);
    newDocDay.add(`${s.doctorEmail}|${istDateKey(s.startIso)}`);
    const old = byId.get(id);
    const active = old && old.status !== "cancelled";
    if (active && old!.endIso === s.endIso && String(old!.shiftType || "") === s.shiftType) {
      unchanged++;
      upserts.push({ id, shift: s, isNew: false, isChanged: false });
      continue;
    }
    if (active) changed++; else created++;
    affected.add(s.doctorEmail);
    upserts.push({ id, shift: s, isNew: !active, isChanged: !!active });
  }

  const cancels: RotaPlan["cancels"] = [];
  let moved = 0;
  if (replace && range) {
    for (const e of byId.values()) {
      if (e.status === "cancelled" || newIds.has(e.id) || !e.startIso) continue;
      const d = istDateKey(e.startIso);
      if (!d || d < range.from || d > range.to) continue; // outside the dates of this rota: untouched
      const email = String(e.doctorEmail || "");
      const isMove = newDocDay.has(`${email}|${d}`);
      if (isMove) moved++;
      cancels.push({ id: e.id, doctorEmail: email, startIso: e.startIso, moved: isMove });
      if (email) affected.add(email);
    }
  }
  return {
    range,
    upserts,
    cancels,
    // A moved duty is one cancelled + one created on the same day for the same doctor: count it once, as "moved".
    counts: { new: Math.max(0, created - moved), changed, unchanged, moved, cancelled: cancels.length - moved },
    affectedEmails: [...affected],
  };
}