/**
 * verify_duty_board.ts — EXECUTED tests for the duty board (Rota Part 2 · Step 3, 3 Dec 2026).
 *   npx tsx verify_duty_board.ts
 * Runs the real computeDutyBoard / checkOverride; source checks for the route and screen wiring.
 */
import { readFileSync } from "fs";
import { computeDutyBoard, checkOverride, sessionActiveNow, UPCOMING_HOURS, type BoardDuty, type BoardMember, type BoardSession } from "./server/services/dutyBoard";

let passed = 0, failed = 0;
const t = (name: string, ok: boolean, extra = "") => { if (ok) passed++; else { failed++; console.log(`FAIL ${name}${extra ? " — " + extra : ""}`); } };

const T = "team1";
const IST = (d: string) => Date.parse(`${d}+05:30`); // "2026-12-04T10:30:00"
const iso = (d: string) => new Date(IST(d)).toISOString();
const M = (uid: string, name = uid): BoardMember => ({ uid, name, email: `${uid}@x.in`, designation: "Resident" });
const D = (uid: string, s: string, e: string, extra: Partial<BoardDuty> = {}): BoardDuty => ({ id: `${uid}${s}`, doctorUid: uid, doctorEmail: `${uid}@x.in`, shiftType: "Morning", startIso: iso(s), endIso: iso(e), status: "active", teamId: T, ...extra });
const S = (s: string, e: string, extra: Partial<BoardSession> = {}): BoardSession => ({ status: "active", start: iso(s), end: iso(e), startedAt: iso(s), endedAt: null, hospitalId: T, ...extra });
const board = (now: string, members: BoardMember[], duties: BoardDuty[], sessions: Record<string, BoardSession | null> = {}, overrides: any[] = []) =>
  computeDutyBoard({ teamId: T, now: IST(now), members, duties, sessions, overrides });
const st = (b: any, uid: string) => b.rows.find((r: any) => r.uid === uid)?.status;

// core categories
{
  const b = board("2026-12-04T10:30:00",
    [M("A"), M("B"), M("C"), M("E"), M("F"), M("G")],
    [D("A", "2026-12-04T08:00:00", "2026-12-04T18:00:00"), D("B", "2026-12-04T08:00:00", "2026-12-04T18:00:00"),
     D("C", "2026-12-04T08:00:00", "2026-12-04T18:00:00"), D("E", "2026-12-04T18:00:00", "2026-12-05T08:00:00", { shiftType: "Night" })],
    { A: S("2026-12-04T08:00:00", "2026-12-04T18:00:00"),
      C: S("2026-12-04T08:00:00", "2026-12-04T18:00:00", { status: "ended", endedAt: iso("2026-12-04T10:00:00") }),
      F: S("2026-12-04T08:00:00", "2026-12-04T18:00:00") });
  t("scheduled + checked in → Checked in", st(b, "A") === "checked_in");
  t("scheduled, no check-in → Awaiting (NOT present)", st(b, "B") === "awaiting");
  t("scheduled, checked out of this duty → Checked out", st(b, "C") === "checked_out");
  t("night shift later today → Upcoming", st(b, "E") === "upcoming");
  t("checked in but not on the rota → Unscheduled checked in", st(b, "F") === "unscheduled_checked_in");
  t("no duty, no check-in → Off", st(b, "G") === "off");
  t("counts: scheduled 3, checked in 1, awaiting 1, out 1", b.counts.scheduledNow === 3 && b.counts.checkedIn === 1 && b.counts.awaiting === 1 && b.counts.checkedOut === 1, JSON.stringify(b.counts));
  t("groups by shift for scheduled-now duties", b.groups.length === 1 && b.groups[0].uids.length === 3);
  t("rows ordered: checked in first, off last", b.rows[0].status === "checked_in" && b.rows[b.rows.length - 1].status === "off");
}
// midnight boundaries
{
  const night = D("N", "2026-12-04T20:00:00", "2026-12-05T08:00:00", { shiftType: "Night" });
  t("night duty at 23:59 → scheduled", st(board("2026-12-04T23:59:00", [M("N")], [night]), "N") === "awaiting");
  t("night duty at 00:01 next day → still scheduled", st(board("2026-12-05T00:01:00", [M("N")], [night]), "N") === "awaiting");
  t("night duty at 07:59 → still scheduled", st(board("2026-12-05T07:59:00", [M("N")], [night]), "N") === "awaiting");
  t("at 08:00 sharp the night duty has ended", st(board("2026-12-05T08:00:00", [M("N")], [night]), "N") === "off");
  t("at 08:00 sharp the morning duty has started", st(board("2026-12-05T08:00:00", [M("N")], [D("N", "2026-12-05T08:00:00", "2026-12-05T14:00:00")]), "N") === "awaiting");
  const s = S("2026-12-04T20:00:00", "2026-12-05T08:00:00");
  t("night check-in still active after midnight", st(board("2026-12-05T02:00:00", [M("N")], [night], { N: s }), "N") === "checked_in");
  t("expired session (shift over) is not checked in", !sessionActiveNow(s, T, IST("2026-12-05T08:30:00")));
}
// shift changes / cancellation / other teams
{
  const moved = D("A", "2026-12-04T08:00:00", "2026-12-04T14:00:00", { status: "cancelled" });
  const now10 = D("A", "2026-12-04T10:00:00", "2026-12-04T16:00:00");
  t("cancelled duty ignored; moved duty used", st(board("2026-12-04T09:00:00", [M("A")], [moved, now10]), "A") === "upcoming");
  t("…and at 10:30 the moved duty is the current one", st(board("2026-12-04T10:30:00", [M("A")], [moved, now10]), "A") === "awaiting");
  t("another team's duty never counts", st(board("2026-12-04T10:30:00", [M("A")], [D("A", "2026-12-04T08:00:00", "2026-12-04T18:00:00", { teamId: "team2" })]), "A") === "off");
  t("check-in at another team is not checked in here", st(board("2026-12-04T10:30:00", [M("A")], [D("A", "2026-12-04T08:00:00", "2026-12-04T18:00:00")], { A: S("2026-12-04T08:00:00", "2026-12-04T18:00:00", { hospitalId: "team2" }) }), "A") === "awaiting");
  t("duty transferred to B → A off, B scheduled", (() => { const b = board("2026-12-04T10:30:00", [M("A"), M("B")], [D("B", "2026-12-04T08:00:00", "2026-12-04T18:00:00")]); return st(b, "A") === "off" && st(b, "B") === "awaiting"; })());
  t("old duty without doctorUid matched by email", st(board("2026-12-04T10:30:00", [M("A")], [D("A", "2026-12-04T08:00:00", "2026-12-04T18:00:00", { doctorUid: "" })]), "A") === "awaiting");
  t("duty for a removed member does not appear", board("2026-12-04T10:30:00", [M("A")], [D("Z", "2026-12-04T08:00:00", "2026-12-04T18:00:00")]).counts.scheduledNow === 0);
  t(`upcoming only within ${UPCOMING_HOURS} h`, st(board("2026-12-04T05:00:00", [M("A")], [D("A", "2026-12-04T18:00:00", "2026-12-05T08:00:00")]), "A") === "off");
  t("bad duty times are ignored", st(board("2026-12-04T10:30:00", [M("A")], [{ ...D("A", "2026-12-04T08:00:00", "2026-12-04T18:00:00"), endIso: "x" }]), "A") === "off");
}
// overrides
{
  const duty = D("B", "2026-12-04T08:00:00", "2026-12-04T18:00:00");
  const o = { uid: "B", status: "present", reason: "Phone dead, on floor", byUid: "ADM", byName: "Dr Admin", setAt: iso("2026-12-04T09:00:00"), expiresAt: iso("2026-12-04T18:00:00") };
  const b = board("2026-12-04T10:30:00", [M("B")], [duty], {}, [o]);
  t("override shown with reason and who set it", b.rows[0].override?.status === "present" && b.rows[0].override?.byName === "Dr Admin");
  t("override keeps the doctor's real status underneath", st(b, "B") === "awaiting");
  t("override changes what the board shows and counts (marked present)", b.rows[0].effective === "checked_in" && b.counts.checkedIn === 1 && b.counts.awaiting === 0);
  const ab = board("2026-12-04T10:30:00", [M("A")], [D("A", "2026-12-04T08:00:00", "2026-12-04T18:00:00")], { A: S("2026-12-04T08:00:00", "2026-12-04T18:00:00") }, [{ ...o, uid: "A", status: "absent" }]);
  t("checked in but marked absent → shown awaiting, real status still checked in", ab.rows[0].effective === "awaiting" && ab.rows[0].status === "checked_in");
  const offd = board("2026-12-04T10:30:00", [M("B")], [duty], {}, [{ ...o, status: "off" }]);
  // TEAM-A23 (15 Dec 2026): marking a scheduled doctor off changes attendance, not the rota — still 1 scheduled,
  // not counted as present or awaiting, and still listed under their shift.
  t("marked off duty → off, not present/awaiting, but still counted as scheduled (rota unchanged)", offd.rows[0].effective === "off" && offd.counts.scheduledNow === 1 && offd.counts.awaiting === 0 && offd.counts.checkedIn === 0 && offd.groups.length === 1);
  t("unscheduled doctor marked present → 'not on rota' present", board("2026-12-04T10:30:00", [M("Q")], [], {}, [{ ...o, uid: "Q" }]).rows[0].effective === "unscheduled_checked_in");
  const expired = board("2026-12-04T18:30:00", [M("B")], [duty], {}, [o]);
  t("expired override disappears", expired.rows[0].override === null);
  const now = IST("2026-12-04T10:30:00");
  t("override needs a valid status", checkOverride({ status: "maybe", reason: "abc", expiresAt: iso("2026-12-04T12:00:00") }, now) !== "");
  t("override needs a reason", checkOverride({ status: "absent", reason: "", expiresAt: iso("2026-12-04T12:00:00") }, now) !== "");
  t("override needs a future end", checkOverride({ status: "absent", reason: "sick", expiresAt: iso("2026-12-04T09:00:00") }, now) !== "");
  t("override at most 24 h", checkOverride({ status: "absent", reason: "sick", expiresAt: iso("2026-12-06T10:30:00") }, now) !== "");
  t("valid override accepted", checkOverride({ status: "absent", reason: "sick", expiresAt: iso("2026-12-04T18:00:00") }, now) === "");
}

// wiring
const routes = readFileSync("server/routes/team.routes.ts", "utf8");
const dbRoute = routes.slice(routes.indexOf('router.get("/duty-board"'), routes.indexOf('router.post("/duty-board/override"'));
const ovRoute = routes.slice(routes.indexOf('router.post("/duty-board/override"'), routes.indexOf('router.post("/create-team"'));
t("board: only active verified members of the caller's team", /membershipVerified === true \? memberTeamId\(me\)/.test(routes) && /isActiveStatus\(m\.status\) && m\.membershipVerified === true/.test(dbRoute));
t("board: session data trimmed to status/times only", /status: d\.status, start: d\.start, end: d\.end, startedAt: d\.startedAt/.test(dbRoute));
t("override: only Team Admin / HOD / Rota Manager", /canOverrideDuty\(me\)/.test(ovRoute) && /isTeamAdmin\(m\) \|\| m\?\.isRotaManager === true/.test(routes));
t("override: target must be an active verified member of the same team", /memberTeamId\(target\) !== teamId/.test(ovRoute));
t("override: audit log entries", /DUTY_OVERRIDE_SET/.test(ovRoute) && /DUTY_OVERRIDE_CLEARED/.test(ovRoute));
t("override never writes rota_shifts or duty sessions", !/rota_shifts|activeDutySession/.test(ovRoute));
const ui = readFileSync("src/components/DutyBoard.tsx", "utf8");
t("screen explains rota ≠ present", /Being on the rota does not mark anyone present/.test(ui));
t("screen: override form says the rota is not changed", /Changes only the board, not the rota/.test(ui));
t("screen: overridden status is labelled 'marked' and shows ErMate's own status", /" · marked"/.test(ui) && /ErMate shows:/.test(ui));
const board2 = readFileSync("src/components/TeamRosterBoard.tsx", "utf8");
t("Team overview shows the duty board", /<DutyBoard onCounts=\{setBoardCounts\} \/>/.test(board2));
t("'on duty' count = checked in (not just on the rota)", /boardCounts \? boardCounts\.checkedIn : onDutyMembers\.length/.test(board2));

console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);