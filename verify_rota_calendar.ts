/**
 * verify_rota_calendar.ts — EXECUTED tests for optional Google Calendar reconciliation (Rota Part 2C, 4 Dec 2026).
 *   npx tsx verify_rota_calendar.ts
 * Runs the real planCalendarSync / runCalendarActions against an in-memory Google Calendar and link store.
 */
import { readFileSync } from "fs";
import { planCalendarSync, runCalendarActions, dutyVersion, type CalDuty, type CalLink, type CalApi } from "./src/lib/calendarReconcile";
import { dateWindows } from "./src/lib/rotaPlanner";

let passed = 0, failed = 0;
const t = (name: string, ok: boolean, extra = "") => { if (ok) passed++; else { failed++; console.log(`FAIL ${name}${extra ? " — " + extra : ""}`); } };
const IST = (d: string) => new Date(Date.parse(`${d}+05:30`)).toISOString();
const D = (id: string, email: string, s: string, e: string, type = "Morning"): CalDuty => ({ id, doctorEmail: email, shiftType: type, startIso: IST(s), endIso: IST(e) });

// in-memory Google Calendar + ErMate link store
function world() {
  const events = new Map<string, { attendees: string[]; start: string; end: string; summary: string }>();
  const invites: string[] = []; // every email Google would send (new / update / cancel)
  let n = 0, failNext = 0, authDead = false, goneOnce = new Set<string>();
  const counter = { calls: 0 };
  const api: CalApi = {
    create: async (d) => {
      counter.calls++;
      if (authDead) return { success: false, error: "401 Invalid Credentials", authExpired: true };
      if (failNext > 0) { failNext--; return { success: false, error: "Rate limit" }; }
      const id = `ev${++n}`; events.set(id, { attendees: [d.doctorEmail], start: d.startIso, end: d.endIso, summary: d.shiftType });
      invites.push(`new:${d.doctorEmail}`); return { success: true, eventId: id };
    },
    update: async (id, d) => {
      if (authDead) return { success: false, error: "401", authExpired: true };
      if (goneOnce.has(id) || !events.has(id)) { goneOnce.delete(id); return { success: false, gone: true }; }
      if (failNext > 0) { failNext--; return { success: false, error: "Backend error" }; }
      events.set(id, { attendees: [d.doctorEmail], start: d.startIso, end: d.endIso, summary: d.shiftType });
      invites.push(`update:${d.doctorEmail}`); return { success: true };
    },
    remove: async (id) => {
      if (authDead) return { success: false, error: "401", authExpired: true };
      if (failNext > 0) { failNext--; return { success: false, error: "Backend error" }; }
      const ev = events.get(id); events.delete(id); if (ev) invites.push(`cancel:${ev.attendees[0]}`); return { success: true };
    },
  };
  const links = new Map<string, { eventId: string; version: string; status: string }>();
  let duties = new Map<string, CalDuty>(); // ErMate's active duties (all dates)
  const linkView = (): CalLink[] => [...links.entries()].map(([aid, l]) => ({ assignmentId: aid, ...l, duty: duties.get(aid) || null }));
  const sync = async () => {
    const actions = planCalendarSync([...duties.values()], linkView());
    const sum = await runCalendarActions(actions, api);
    for (const l of sum.links) links.set(l.assignmentId, { eventId: l.eventId, version: l.version, status: l.status });
    return sum;
  };
  return { events, invites, api, links, sync, counter, set: (list: CalDuty[]) => { duties = new Map(list.map((d) => [d.id, d])); },
    failNext: (k: number) => { failNext = k; }, kill: () => { authDead = true; }, revive: () => { authDead = false; }, gone: (id: string) => goneOnce.add(id), drop: (id: string) => events.delete(id) };
}

async function main() {
  const A = D("d1", "a@x.in", "2026-12-04T08:00:00", "2026-12-04T14:00:00");
  const B = D("d2", "b@x.in", "2026-12-05T08:00:00", "2026-12-05T14:00:00");
  {
    const w = world(); w.set([A, B]);
    const s1 = await w.sync();
    t("new duties → one invite each", s1.created === 2 && w.events.size === 2 && w.invites.length === 2);
    const s2 = await w.sync();
    t("sync again (same rota) → nothing sent, no duplicates", s2.unchanged === 2 && s2.created + s2.updated + s2.cancelled === 0 && w.events.size === 2 && w.invites.length === 2);
    const evA = w.links.get("d1")!.eventId;
    w.set([{ ...A, startIso: IST("2026-12-04T10:00:00"), endIso: IST("2026-12-04T16:00:00") }, B]);
    const s3 = await w.sync();
    t("duty time changed → SAME event updated (no new event)", s3.updated === 1 && s3.created === 0 && w.links.get("d1")!.eventId === evA && w.events.get(evA)!.start === IST("2026-12-04T10:00:00") && w.events.size === 2);
    w.set([{ ...A, doctorEmail: "c@x.in", startIso: IST("2026-12-04T10:00:00"), endIso: IST("2026-12-04T16:00:00") }, B]);
    const s4 = await w.sync();
    t("duty given to another doctor → same event, attendee changed", s4.updated === 1 && w.events.get(evA)!.attendees[0] === "c@x.in" && w.events.size === 2);
    w.set([B]);
    const s5 = await w.sync();
    t("duty cancelled → its event cancelled", s5.cancelled === 1 && !w.events.has(evA) && w.links.get("d1")!.status === "deleted" && w.invites.includes("cancel:c@x.in"));
    const s6 = await w.sync();
    t("after cancel, sync again → nothing (cancel not repeated)", s6.cancelled === 0 && s6.created === 0);
    w.set([B, A]);
    const s7 = await w.sync();
    t("cancelled duty restored → invited again", s7.created === 1 && w.events.size === 2);
  }
  {
    const w = world(); w.set([A, B]);
    w.failNext(1);
    const s1 = await w.sync();
    t("one invite fails → reported, the other goes", s1.created === 1 && s1.failed === 1 && /Rate limit/.test(s1.firstError));
    const s2 = await w.sync();
    t("RETRY: failed invite sent on the next sync, the good one not repeated", s2.created === 1 && s2.unchanged === 1 && w.events.size === 2 && w.invites.length === 2);
  }
  {
    const w = world(); w.set([A, B]); await w.sync();
    w.set([{ ...A, endIso: IST("2026-12-04T15:00:00") }, { ...B, endIso: IST("2026-12-05T15:00:00") }]);
    w.failNext(1);
    const s1 = await w.sync();
    t("failed update reported", s1.updated === 1 && s1.failed === 1);
    const s2 = await w.sync();
    t("failed update retried next time (same event)", s2.updated === 1 && s2.created === 0 && w.events.size === 2);
  }
  {
    const w = world(); w.set([A, B]); await w.sync();
    const ev = w.links.get("d2")!.eventId; w.drop(ev);
    w.set([A, { ...B, endIso: IST("2026-12-05T16:00:00") }]);
    const s = await w.sync();
    t("event deleted by hand in Google → recreated once", s.created === 1 && w.events.size === 2 && w.links.get("d2")!.eventId !== ev);
  }
  {
    const w = world(); w.set([A, B]); w.kill();
    const s1 = await w.sync();
    t("Google sign-in expired → stops calling Google after the first refusal, nothing marked done", s1.authExpired && s1.created === 0 && s1.failed === 2 && w.counter.calls === 1, String(w.counter.calls));
    w.revive();
    const s2 = await w.sync();
    t("after reconnecting → everything sent once", s2.created === 2 && w.events.size === 2);
  }
  {
    const w = world(); w.set([A]); await w.sync();
    const del = planCalendarSync([], [{ assignmentId: "d1", eventId: "ev1", version: dutyVersion(A), status: "ok", duty: A }]);
    t("duty moved OUTSIDE the dates shown is kept (not cancelled)", del.length === 1 && del[0].kind === "skip");
    const mv = planCalendarSync([], [{ assignmentId: "d1", eventId: "ev1", version: "old", status: "ok", duty: A }]);
    t("…and updated if it changed", mv[0].kind === "update");
  }
  t("version covers doctor, start, end, shift", dutyVersion(A) !== dutyVersion({ ...A, doctorEmail: "z@x.in" }) && dutyVersion(A) !== dutyVersion({ ...A, endIso: B.endIso }) && dutyVersion(A) !== dutyVersion({ ...A, shiftType: "Night" }));
  t("date windows ≤ 60 days", dateWindows("2026-12-01", "2027-03-15", 60).length === 2 && dateWindows("2026-12-01", "2026-12-31", 60).length === 1);
}

// wiring
const routes = readFileSync("server/routes/team.routes.ts", "utf8");
const cal = routes.slice(routes.indexOf('router.get("/rota/calendar-links"'), routes.indexOf('router.get("/rota/my-shifts"'));
t("links: Team Admin / HOD / Rota Manager only", /rotaEditor\(req\.user!\.uid\)/.test(cal) && /rotaEditor\(uid\)/.test(cal));
t("links: only this team's duties can be linked", /\.teamId === teamId\) mineTeam\.set/.test(cal));
t("links: current duty state returned (moved / cancelled detected)", /active \? \{ id: String\(d\.id\)/.test(cal));
t("links: per Google account; other accounts reported", /calLinkId\(teamId, aid, owner\)/.test(cal) && /otherOwners/.test(cal));
const svc = readFileSync("src/services/rotaCalendarSync.ts", "utf8");
t("sync reads duties from the server (never local rows)", /fetchTeamDuties\(from, to\)/.test(svc));
t("duplicate safety net: looks for an existing event tagged with the duty id before inviting", /findEventByPrivateProp\(token, "ermateDutyId", d\.id\)/.test(svc) && /privateProps: \{ ermateDutyId: d\.id \}/.test(svc));
const gc = readFileSync("src/services/googleCalendar.ts", "utf8");
t("updates / cancels tell attendees", /events\/\$\{encodeURIComponent\(eventId\)\}\?sendUpdates=all/.test(gc));
t("no new Google permission (calendar.events only)", !/auth\/calendar"|auth\/calendar\.readonly|calendar\.settings/.test(gc + readFileSync("src/services/googleWorkspace.ts", "utf8")));
const modal = readFileSync("src/components/shared/WorkspaceRotaSyncModal.tsx", "utf8");
t("send screen: Calendar only after ErMate saved, via reconciliation", modal.indexOf("publishRota(rowsToSync") < modal.indexOf("syncRotaCalendar(confirmedToken") && !/createGoogleCalendarEvent/.test(modal));
const planner = readFileSync("src/components/RotaPlanner.tsx", "utf8");
t("planner: Sync / Retry button; blocked while changes are unsent; ErMate unaffected by Calendar errors", /Sync Google Calendar/.test(planner) && /"Retry"/.test(planner) && /disabled=\{!!cal\?\.running \|\| changes > 0\}/.test(planner) && /The rota in ErMate is not affected/.test(planner));

const ws = readFileSync("src/services/googleWorkspace.ts", "utf8");
const calOnly = ws.slice(ws.indexOf("export async function authenticateCalendarOnly"), ws.indexOf("export function clearCalendarOnlyToken"));
t("planner Calendar sync asks Google for Calendar ONLY (no Drive — avoids the restricted-scope warning)", /authenticateCalendarOnly\(\)/.test(planner) && /calendar\.events/.test(calOnly) && !/drive|spreadsheets/.test(calOnly));

main().then(() => { console.log(`${passed} passed, ${failed} failed`); if (failed) process.exit(1); }).catch((e) => { console.error(e); process.exit(1); });