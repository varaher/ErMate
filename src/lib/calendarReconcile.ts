/**
 * Google Calendar reconciliation (Rota Part 2C, 4 Dec 2026). NEW FILE. Pure + injectable — tested directly.
 *
 * ErMate's rota is the source of truth. For the chosen dates, for ONE Google account:
 *   duty with no event (or whose last create failed)        → create
 *   duty whose event shows an older version (time / doctor)  → update the same event (attendees too)
 *   duty whose last update failed                            → update again (retry)
 *   event whose duty was cancelled / is no longer this team's → cancel (delete) the event, attendees told
 *   event already up to date                                 → nothing (no duplicate invite)
 * Results are saved as links so the next run knows what each event shows.
 */
export interface CalDuty { id: string; doctorEmail: string; shiftType: string; startIso: string; endIso: string }
export interface CalLink { assignmentId: string; eventId: string; version: string; status: string; duty: CalDuty | null }
export type CalAction =
  | { kind: "create"; duty: CalDuty }
  | { kind: "update"; duty: CalDuty; eventId: string }
  | { kind: "delete"; assignmentId: string; eventId: string; startIso?: string }
  | { kind: "skip"; assignmentId: string };

export const dutyVersion = (d: CalDuty) => `${d.doctorEmail.toLowerCase()}|${d.startIso}|${d.endIso}|${d.shiftType}`;

export function planCalendarSync(duties: CalDuty[], links: CalLink[]): CalAction[] {
  const actions: CalAction[] = [];
  const byId = new Map(links.map((l) => [l.assignmentId, l]));
  const seen = new Set<string>();
  for (const d of duties) {
    seen.add(d.id);
    const l = byId.get(d.id);
    if (!l || !l.eventId || l.status === "deleted") { actions.push({ kind: "create", duty: d }); continue; }
    if (l.status === "ok" && l.version === dutyVersion(d)) { actions.push({ kind: "skip", assignmentId: d.id }); continue; }
    actions.push({ kind: "update", duty: d, eventId: l.eventId });
  }
  for (const l of links) {
    if (seen.has(l.assignmentId) || !l.eventId || l.status === "deleted") continue;
    if (l.duty) {
      // still an active duty, but now outside the chosen dates: keep its event in step too
      if (l.status === "ok" && l.version === dutyVersion(l.duty)) actions.push({ kind: "skip", assignmentId: l.assignmentId });
      else actions.push({ kind: "update", duty: l.duty, eventId: l.eventId });
    } else {
      actions.push({ kind: "delete", assignmentId: l.assignmentId, eventId: l.eventId });
    }
  }
  return actions;
}

export interface CalApi {
  create: (d: CalDuty) => Promise<{ success: boolean; eventId?: string; error?: string; authExpired?: boolean }>;
  update: (eventId: string, d: CalDuty) => Promise<{ success: boolean; gone?: boolean; error?: string; authExpired?: boolean }>;
  remove: (eventId: string) => Promise<{ success: boolean; error?: string; authExpired?: boolean }>;
}
export interface SavedLink { assignmentId: string; eventId: string; version: string; status: "ok" | "failed" | "deleted"; error?: string; startIso?: string }
export interface CalSummary { created: number; updated: number; cancelled: number; unchanged: number; failed: number; firstError: string; authExpired: boolean; links: SavedLink[] }

export async function runCalendarActions(actions: CalAction[], api: CalApi, onProgress?: (done: number, total: number) => void): Promise<CalSummary> {
  const sum: CalSummary = { created: 0, updated: 0, cancelled: 0, unchanged: 0, failed: 0, firstError: "", authExpired: false, links: [] };
  const fail = (e?: string, auth?: boolean) => { sum.failed++; if (!sum.firstError && e) sum.firstError = e; if (auth) sum.authExpired = true; };
  let done = 0;
  const work = actions.filter((a) => a.kind !== "skip");
  sum.unchanged = actions.length - work.length;
  for (const a of work) {
    if (sum.authExpired) { // sign-in expired: stop calling Google; everything left is marked to retry
      if (a.kind === "create") sum.links.push({ assignmentId: a.duty.id, eventId: "", version: "", status: "failed", error: "Google sign-in expired", startIso: a.duty.startIso });
      else if (a.kind === "update") sum.links.push({ assignmentId: a.duty.id, eventId: a.eventId, version: "", status: "failed", error: "Google sign-in expired", startIso: a.duty.startIso });
      sum.failed++;
      continue;
    }
    if (a.kind === "create") {
      const r = await api.create(a.duty);
      if (r.success && r.eventId) { sum.created++; sum.links.push({ assignmentId: a.duty.id, eventId: r.eventId, version: dutyVersion(a.duty), status: "ok", startIso: a.duty.startIso }); }
      else { fail(r.error, r.authExpired); sum.links.push({ assignmentId: a.duty.id, eventId: "", version: "", status: "failed", error: r.error || "", startIso: a.duty.startIso }); }
    } else if (a.kind === "update") {
      const r = await api.update(a.eventId, a.duty);
      if (r.success) { sum.updated++; sum.links.push({ assignmentId: a.duty.id, eventId: a.eventId, version: dutyVersion(a.duty), status: "ok", startIso: a.duty.startIso }); }
      else if (r.gone) { // someone deleted the event in Google: make a new one
        const c = await api.create(a.duty);
        if (c.success && c.eventId) { sum.created++; sum.links.push({ assignmentId: a.duty.id, eventId: c.eventId, version: dutyVersion(a.duty), status: "ok", startIso: a.duty.startIso }); }
        else { fail(c.error, c.authExpired); sum.links.push({ assignmentId: a.duty.id, eventId: "", version: "", status: "failed", error: c.error || "", startIso: a.duty.startIso }); }
      } else { fail(r.error, r.authExpired); sum.links.push({ assignmentId: a.duty.id, eventId: a.eventId, version: "", status: "failed", error: r.error || "", startIso: a.duty.startIso }); }
    } else if (a.kind === "delete") {
      const r = await api.remove(a.eventId);
      if (r.success) { sum.cancelled++; sum.links.push({ assignmentId: a.assignmentId, eventId: a.eventId, version: "", status: "deleted" }); }
      else fail(r.error, r.authExpired); // link unchanged → retried next time
    }
    done++;
    onProgress?.(done, work.length);
  }
  return sum;
}