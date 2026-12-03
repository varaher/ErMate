import { createHash } from "crypto";
import { normalizeShift, ROTA_MAX_SHIFTS_PER_PUBLISH } from "../../src/lib/rotasync.ts";

/**
 * Rota publishing plan (Rota stabilization Part 1, 3 Dec 2026). NEW FILE. Pure — no database calls.
 *
 * ROTA-03: before this, sending a changed rota left the old duty in place (8 AM moved to 10 AM → both
 * reminders; a removed or reassigned duty kept reminding the old doctor).
 * ROTA-11 (revised 3 Dec 2026): sending ADDS or UPDATES duties by default and cancels nothing. Only when the
 * admin explicitly chooses "replace" AND picks a date range (from–to) is every active duty of this team on
 * those dates that is not in the new rota CANCELLED (kept for history, status "cancelled"), so its reminder
 * stops. The range is never guessed from the file. Duties outside the chosen dates are never touched.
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
  cancels: { id: string; doctorEmail: string; startIso: string; shiftType: string; moved: boolean }[];
  counts: { new: number; changed: number; unchanged: number; moved: number; cancelled: number };
  /** Doctors whose duties changed (new, changed, moved or cancelled) — for "rota updated" notices. */
  affectedEmails: string[];
}

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
/** Checks an admin-chosen replace range. Returns an error message, or "" when it is usable. */
export function checkReplaceRange(range: any, shifts: PublishShift[], maxDays = 62): string {
  if (!range || !DAY_KEY.test(String(range.from || "")) || !DAY_KEY.test(String(range.to || ""))) return "Choose the first and last date to replace.";
  if (range.from > range.to) return "The first date must be before the last date.";
  const span = (Date.parse(`${range.to}T00:00:00Z`) - Date.parse(`${range.from}T00:00:00Z`)) / 86400000 + 1;
  if (!Number.isFinite(span) || span > maxDays) return `Replace at most ${maxDays} days at a time.`;
  const outside = shifts.filter(s => { const d = istDateKey(s.startIso); return !d || d < range.from || d > range.to; }).length;
  if (outside) return `${outside} dut${outside === 1 ? "y is" : "ies are"} outside the dates you chose. Widen the dates or remove those rows.`;
  return "";
}

/** A fingerprint of this team's current duties — preview and send must see the same one (ROTA-15). */
export function rotaRevision(existing: ExistingDuty[]): string {
  const rows = existing
    .map((e: any) => `${e.id}:${e.status || "active"}:${e.publishedAt || ""}:${e.startIso || ""}:${e.endIso || ""}`)
    .sort();
  return createHash("sha256").update(rows.join("\n")).digest("hex").slice(0, 20);
}

/**
 * replaceRange = null → add / update only (default, nothing cancelled).
 * replaceRange = { from, to } (IST dates, already checked) → also cancel this team's active duties on those
 * dates that are not in `shifts`.
 */
export function planRotaPublish(teamId: string, shifts: PublishShift[], existing: ExistingDuty[], replaceRange: { from: string; to: string } | null): RotaPlan {
  const range = replaceRange;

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
  if (range) {
    for (const e of byId.values()) {
      if (e.status === "cancelled" || newIds.has(e.id) || !e.startIso) continue;
      const d = istDateKey(e.startIso);
      if (!d || d < range.from || d > range.to) continue; // outside the dates of this rota: untouched
      const email = String(e.doctorEmail || "");
      const isMove = newDocDay.has(`${email}|${d}`);
      if (isMove) moved++;
      cancels.push({ id: e.id, doctorEmail: email, startIso: e.startIso, shiftType: String(e.shiftType || ""), moved: isMove });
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

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Preview + publish (ROTA-10/11/15). The database is passed in so these run against a test database too.
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const ROTA_MAX_WRITES = 450;
export type RotaResult = { status: number; body: any };
export interface RotaDeps { isTeamAdmin: (m: any) => boolean; isActiveStatus: (s: unknown) => boolean; now?: () => string }
const activeVerified = (deps: RotaDeps, m: any) => !!m && deps.isActiveStatus(m.status) && m.membershipVerified === true;
const teamOf = (m: any) => String(m?.teamId || m?.hospitalId || "").trim();

async function prepareRota(db: any, read: (q: any) => Promise<any>, uid: string, caller: any, body: any, deps: RotaDeps): Promise<
  | { ok: false; res: RotaResult }
  | { ok: true; teamId: string; valid: PublishShift[]; skipped: number; roster: Map<string, string>; replaceRange: { from: string; to: string } | null; fileRange: { from: string; to: string } | null }
> {
  const fail = (status: number, b: any) => ({ ok: false as const, res: { status, body: b } });
  if (!caller) return fail(403, { error: "Join or create a team before sending a rota." });
  if (!activeVerified(deps, caller) || !(deps.isTeamAdmin(caller) || caller.isRotaManager === true || caller.rotaManager === true)) {
    return fail(403, { error: "Only the Team Admin, HOD or Rota Manager can send the rota." });
  }
  const teamId = teamOf(caller);
  if (!teamId) return fail(400, { error: "Your team could not be found." });

  const incoming = Array.isArray(body?.shifts) ? body.shifts : [];
  if (incoming.length === 0) return fail(400, { error: "No shifts to send." });
  if (incoming.length > ROTA_MAX_SHIFTS_PER_PUBLISH) return fail(400, { error: `Send at most ${ROTA_MAX_SHIFTS_PER_PUBLISH} shifts at a time.` });

  // Only real, active, VERIFIED members of THIS team can receive a shift. An AI-read email is never trusted alone.
  const membersSnap = await read(db.collection("team_members").where("hospitalId", "==", teamId));
  const roster = new Map<string, string>(); // email -> uid
  membersSnap.docs.forEach((d: any) => {
    const m = d.data();
    if (activeVerified(deps, m) && m.email) roster.set(String(m.email).trim().toLowerCase(), d.id);
  });

  const valid: PublishShift[] = [];
  let skipped = 0;
  const seen = new Set<string>();
  for (const raw of incoming) {
    const shift = normalizeShift(raw);
    if (!shift || !roster.has(shift.doctorEmail)) { skipped++; continue; }
    const key = `${shift.doctorEmail}|${shift.startIso}`;
    if (seen.has(key)) continue;
    seen.add(key);
    valid.push(shift);
  }
  if (valid.length === 0) return fail(400, { error: "None of these shifts belong to doctors in your team.", skipped });

  const days = valid.map((v) => istDateKey(v.startIso)).filter(Boolean).sort();
  const fileRange = days.length ? { from: days[0], to: days[days.length - 1] } : null;

  let replaceRange: { from: string; to: string } | null = null;
  if (body?.replace === true) {
    if (skipped > 0) {
      return fail(400, { error: `${skipped} row${skipped === 1 ? "" : "s"} could not be matched to doctors in your team. Fix or remove them before replacing dates — otherwise their duties would be wrongly cancelled.`, skipped });
    }
    const problem = checkReplaceRange(body?.range, valid);
    if (problem) return fail(400, { error: problem });
    replaceRange = { from: String(body.range.from), to: String(body.range.to) };
  }
  return { ok: true, teamId, valid, skipped, roster, replaceRange, fileRange };
}

/**
 * ROTA-16: the confirmation token binds the EXACT reviewed send — the team's current duties, the checked
 * assignments (who / shift / start / end), the mode (add or replace) and the replace dates. Publishing anything
 * different from what was previewed is refused.
 */
export function previewToken(existing: ExistingDuty[], valid: PublishShift[], replaceRange: { from: string; to: string } | null): string {
  const rows = valid.map((v) => `${v.doctorEmail}|${v.shiftType}|${v.startIso}|${v.endIso}`).sort();
  const mode = replaceRange ? `replace:${replaceRange.from}..${replaceRange.to}` : "add";
  return createHash("sha256").update(`${rotaRevision(existing)}\n${mode}\n${rows.join("\n")}`).digest("hex").slice(0, 24);
}
const changeWrites = (p: RotaPlan) => p.upserts.filter((u) => u.isNew || u.isChanged).length + p.cancels.length;
const readQuery = (q: any) => q.get();

/** ROTA-10: read-only. Never writes. */
export async function runRotaPreview(db: any, uid: string, caller: any, body: any, deps: RotaDeps): Promise<RotaResult> {
  const prep = await prepareRota(db, readQuery, uid, caller, body, deps);
  if (prep.ok === false) return prep.res;
  const existingSnap = await db.collection("rota_shifts").where("teamId", "==", prep.teamId).get();
  const existing = existingSnap.docs.map((d: any) => ({ id: d.id, ...(d.data() as any) }));
  const plan = planRotaPublish(prep.teamId, prep.valid, existing, prep.replaceRange);
  const writes = changeWrites(plan);
  if (writes > ROTA_MAX_WRITES) {
    return { status: 400, body: { error: `Too many changes in one send (${writes}). Send fewer dates at a time.` } };
  }
  return {
    status: 200,
    body: {
      success: true,
      preview: true,
      revision: previewToken(existing, prep.valid, prep.replaceRange), // ROTA-16
      replace: !!prep.replaceRange,
      range: prep.replaceRange,
      fileRange: prep.fileRange,
      counts: plan.counts,
      // Every duty that would be cancelled — never cut short (at most ROTA_MAX_WRITES, checked above).
      toCancel: plan.cancels.map((c) => ({ doctorEmail: c.doctorEmail, startIso: c.startIso, shiftType: c.shiftType, moved: c.moved })),
      skipped: prep.skipped,
      doctors: new Set(prep.valid.map((v) => v.doctorEmail)).size,
    },
  };
}

export interface CommittedAssignment { id: string; doctorEmail: string; shiftType: string; startIso: string; endIso: string; change: "new" | "changed" | "unchanged" }

/**
 * ROTA-15/16/17: needs the preview token. Inside ONE transaction it re-reads the publisher's membership, the
 * team roster and the team's duties, re-checks everything, confirms the token still matches, then writes all
 * or nothing. ROTA-18: returns the committed assignments so Calendar uses only server-confirmed duties.
 * (`caller` from outside is only a quick pre-check; the transaction's own read decides.)
 */
export async function runRotaPublish(db: any, uid: string, caller: any, body: any, deps: RotaDeps): Promise<RotaResult & { plan?: RotaPlan; teamId?: string; replaceRange?: any; skipped?: number }> {
  if (body?.dryRun === true) return { status: 400, body: { error: "Use the preview to check changes." } };
  const pre = await prepareRota(db, readQuery, uid, caller, body, deps);
  if (pre.ok === false) return pre.res;
  const expectedRevision = String(body?.expectedRevision || "");
  if (!expectedRevision) return { status: 400, body: { error: "Check the changes (preview) before sending." } };

  const publishedAt = deps.now ? deps.now() : new Date().toISOString();
  try {
    const out = await db.runTransaction(async (tx: any) => {
      const read = (q: any) => tx.get(q);
      const meSnap = await tx.get(db.collection("team_members").doc(uid));
      const me = meSnap.exists ? meSnap.data() : null;
      const prep = await prepareRota(db, read, uid, me, body, deps); // ROTA-17: authority + roster re-checked here
      if (prep.ok === false) throw Object.assign(new Error(prep.res.body?.error || "Could not send the rota."), { status: prep.res.status, body: prep.res.body });
      if (prep.teamId !== pre.teamId) throw Object.assign(new Error("Your team changed. Check the rota again."), { status: 409 });
      const { teamId, valid, roster, replaceRange } = prep;
      const existingSnap = await tx.get(db.collection("rota_shifts").where("teamId", "==", teamId));
      const existing = existingSnap.docs.map((d: any) => ({ id: d.id, ...(d.data() as any) }));
      if (previewToken(existing, valid, replaceRange) !== expectedRevision) {
        throw Object.assign(new Error("The rota or the team changed since you checked it (or the rows differ from what you checked). Check the changes again before sending."), { status: 409 });
      }
      const p = planRotaPublish(teamId, valid, existing, replaceRange);
      const writes = changeWrites(p);
      if (writes > ROTA_MAX_WRITES) {
        throw Object.assign(new Error(`Too many changes in one send (${writes}). Send fewer dates at a time.`), { status: 400 });
      }
      const teamName = String(me.teamName || me.hospitalName || me.hospital || "Your team").slice(0, 120);
      for (const u of p.upserts) {
        if (!u.isNew && !u.isChanged) continue; // unchanged: nothing to write, no "rota updated" notice
        tx.set(db.collection("rota_shifts").doc(u.id), {
          id: u.id, teamId, teamName,
          doctorEmail: u.shift.doctorEmail,
          doctorUid: roster.get(u.shift.doctorEmail) || "",
          shiftType: u.shift.shiftType, startIso: u.shift.startIso, endIso: u.shift.endIso,
          status: "active", publishedBy: uid, publishedAt,
        });
      }
      for (const c of p.cancels) {
        tx.set(db.collection("rota_shifts").doc(c.id), {
          status: "cancelled", cancelledAt: publishedAt, cancelledBy: uid,
          cancelReason: c.moved ? "moved" : "removed_from_rota",
          publishedAt, // so the doctor's ErMate sees a change and tells them
        }, { merge: true });
      }
      return { plan: p, teamId, replaceRange, skipped: prep.skipped, valid };
    });
    const plan: RotaPlan = out.plan;
    const assignments: CommittedAssignment[] = plan.upserts.map((u) => ({
      id: u.id, doctorEmail: u.shift.doctorEmail, shiftType: u.shift.shiftType, startIso: u.shift.startIso, endIso: u.shift.endIso,
      change: u.isNew ? "new" : u.isChanged ? "changed" : "unchanged",
    }));
    return {
      status: 200,
      body: { success: true, saved: plan.upserts.length, skipped: out.skipped, doctors: new Set(out.valid.map((v: PublishShift) => v.doctorEmail)).size, counts: plan.counts, range: out.replaceRange, assignments },
      plan, teamId: out.teamId, replaceRange: out.replaceRange, skipped: out.skipped,
    };
  } catch (e: any) {
    if (e?.status === 409) return { status: 409, body: { error: e.message, code: "ROTA_CHANGED" } };
    if (e?.status === 400 || e?.status === 403) return { status: e.status, body: e.body || { error: e.message } };
    throw e;
  }
}