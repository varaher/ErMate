/**
 * Duty board (Rota Part 2 · Step 3, 3 Dec 2026). NEW FILE.
 *
 * Three separate things, never mixed:
 *   1. Hospital shift configuration — standard timings (hospital_shifts).
 *   2. Published rota — who is SCHEDULED (rota_shifts, actual start/end ISO times, so night shifts across
 *      midnight are handled by time, not by date).
 *   3. Actual duty — who has CHECKED IN (users/{uid}/meta/activeDutySession, started by the doctor).
 * Being scheduled never marks a doctor present. A manual override (Team Admin / HOD / Rota Manager) changes
 * only what the board SHOWS, with reason, time, expiry and an audit entry — it never edits the rota.
 *
 * The board calculation is a pure function (computeDutyBoard) so it is tested directly.
 */

export type BoardStatus =
  | "checked_in"            // scheduled now and checked in
  | "awaiting"              // scheduled now, not checked in
  | "checked_out"           // scheduled now, already checked out of this duty
  | "unscheduled_checked_in"// checked in but not on the rota now
  | "upcoming"              // next duty starts within UPCOMING_HOURS
  | "off";                  // nothing now or soon

export type OverrideStatus = "present" | "absent" | "off";

export interface BoardMember { uid: string; name: string; email: string; designation?: string }
export interface BoardDuty { id: string; doctorUid?: string; doctorEmail: string; shiftType: string; startIso: string; endIso: string; status?: string; teamId?: string }
export interface BoardSession { status?: string; start?: string; end?: string; startedAt?: string; endedAt?: string | null; hospitalId?: string; shiftName?: string }
export interface BoardOverride { uid: string; status: OverrideStatus; reason: string; byUid: string; byName?: string; setAt: string; expiresAt: string }

export interface BoardRow {
  uid: string; name: string; designation: string;
  status: BoardStatus;   // what the doctor's own check-in + the rota say
  effective: BoardStatus; // what the board shows and counts (= status, unless an admin override applies)
  duty: { shiftType: string; startIso: string; endIso: string } | null;      // the duty this status is about
  checkedInAt: string; checkedOutAt: string;
  override: { status: OverrideStatus; reason: string; byName: string; setAt: string; expiresAt: string } | null;
}
export interface DutyBoard {
  now: string;
  rows: BoardRow[];
  counts: { scheduledNow: number; checkedIn: number; awaiting: number; checkedOut: number; unscheduledCheckedIn: number; upcoming: number; off: number };
  groups: { shiftType: string; startIso: string; endIso: string; uids: string[] }[]; // scheduled-now duties grouped by shift
}

export const UPCOMING_HOURS = 12;
export const OVERRIDE_MAX_HOURS = 24;

const t = (iso?: string | null) => { const n = Date.parse(String(iso || "")); return Number.isFinite(n) ? n : NaN; };

/** Is the doctor's own duty session active right now (and for this team)? */
export function sessionActiveNow(s: BoardSession | null | undefined, teamId: string, now: number): boolean {
  if (!s || s.status !== "active") return false;
  if (s.hospitalId && s.hospitalId !== teamId) return false; // checked in at another team
  const start = t(s.start), end = t(s.end);
  return Number.isFinite(start) && Number.isFinite(end) && now >= start && now < end;
}

export function computeDutyBoard(input: {
  teamId: string;
  now: number;
  members: BoardMember[];
  duties: BoardDuty[];
  sessions: Record<string, BoardSession | null>;
  overrides?: BoardOverride[];
}): DutyBoard {
  const { teamId, now, members } = input;
  const byEmail = new Map(members.map((m) => [m.email.trim().toLowerCase(), m.uid]));
  const live = input.duties.filter((d) => d.status !== "cancelled" && (!d.teamId || d.teamId === teamId));
  const dutiesOf = (uid: string) => live
    .filter((d) => (d.doctorUid ? d.doctorUid === uid : byEmail.get(String(d.doctorEmail || "").trim().toLowerCase()) === uid))
    .filter((d) => Number.isFinite(t(d.startIso)) && Number.isFinite(t(d.endIso)) && t(d.endIso) > t(d.startIso))
    .sort((a, b) => t(a.startIso) - t(b.startIso));
  const overrides = new Map<string, BoardOverride>();
  for (const o of input.overrides || []) if (t(o.expiresAt) > now) overrides.set(o.uid, o);

  const rows: BoardRow[] = members.map((m) => {
    const mine = dutiesOf(m.uid);
    const current = mine.find((d) => now >= t(d.startIso) && now < t(d.endIso)) || null;
    const next = mine.find((d) => t(d.startIso) > now && t(d.startIso) - now <= UPCOMING_HOURS * 3600_000) || null;
    const s = input.sessions[m.uid] || null;
    const active = sessionActiveNow(s, teamId, now);
    // checked out of the CURRENT duty: a session for this team that ended after the duty began
    const endedThisDuty = !!current && !!s && s.status === "ended" && (!s.hospitalId || s.hospitalId === teamId)
      && Number.isFinite(t(s.endedAt)) && t(s.endedAt) >= t(current.startIso) && t(s.endedAt) <= now;

    let status: BoardStatus;
    if (current && active) status = "checked_in";
    else if (!current && active) status = "unscheduled_checked_in";
    else if (current && endedThisDuty) status = "checked_out";
    else if (current) status = "awaiting";
    else if (next) status = "upcoming";
    else status = "off";

    const duty = current || next;
    const o = overrides.get(m.uid);
    // Override = an admin's statement about ACTUAL presence (e.g. phone dead, on the floor). It changes what the
    // board shows and counts — clearly marked — but never the rota or the doctor's own session.
    let effective: BoardStatus = status;
    if (o?.status === "present") effective = current ? "checked_in" : "unscheduled_checked_in";
    else if (o?.status === "absent") effective = current ? "awaiting" : (next ? "upcoming" : "off");
    else if (o?.status === "off") effective = "off";
    return {
      uid: m.uid, name: m.name || m.email, designation: m.designation || "",
      status, effective,
      duty: duty ? { shiftType: duty.shiftType, startIso: duty.startIso, endIso: duty.endIso } : null,
      checkedInAt: active ? String(s?.startedAt || "") : "",
      checkedOutAt: endedThisDuty ? String(s?.endedAt || "") : "",
      override: o ? { status: o.status, reason: o.reason, byName: o.byName || "", setAt: o.setAt, expiresAt: o.expiresAt } : null,
    };
  });

  const counts = { scheduledNow: 0, checkedIn: 0, awaiting: 0, checkedOut: 0, unscheduledCheckedIn: 0, upcoming: 0, off: 0 };
  for (const r of rows) {
    const e = r.effective;
    if (e === "checked_in") { counts.checkedIn++; counts.scheduledNow++; }
    else if (e === "awaiting") { counts.awaiting++; counts.scheduledNow++; }
    else if (e === "checked_out") { counts.checkedOut++; counts.scheduledNow++; }
    else if (e === "unscheduled_checked_in") counts.unscheduledCheckedIn++;
    else if (e === "upcoming") counts.upcoming++;
    else counts.off++;
  }


  const gmap = new Map<string, { shiftType: string; startIso: string; endIso: string; uids: string[] }>();
  for (const r of rows) {
    if (!r.duty || !["checked_in", "awaiting", "checked_out"].includes(r.effective)) continue;
    const k = `${r.duty.shiftType}|${r.duty.startIso}|${r.duty.endIso}`;
    if (!gmap.has(k)) gmap.set(k, { ...r.duty, uids: [] });
    gmap.get(k)!.uids.push(r.uid);
  }
  const groups = [...gmap.values()].sort((a, b) => t(a.startIso) - t(b.startIso));
  const order: Record<BoardStatus, number> = { checked_in: 0, awaiting: 1, checked_out: 2, unscheduled_checked_in: 3, upcoming: 4, off: 5 };
  rows.sort((a, b) => order[a.effective] - order[b.effective] || a.name.localeCompare(b.name));
  return { now: new Date(now).toISOString(), rows, counts, groups };
}

/** Checks a manual override request. Returns an error message or "". */
export function checkOverride(body: any, now: number): string {
  if (!["present", "absent", "off"].includes(String(body?.status))) return "Choose Present, Absent or Off duty.";
  const reason = String(body?.reason || "").trim();
  if (reason.length < 3) return "Write a short reason.";
  if (reason.length > 200) return "Keep the reason under 200 characters.";
  const exp = t(body?.expiresAt);
  if (!Number.isFinite(exp) || exp <= now) return "Choose when this ends.";
  if (exp - now > OVERRIDE_MAX_HOURS * 3600_000) return `An override can last at most ${OVERRIDE_MAX_HOURS} hours.`;
  return "";
}