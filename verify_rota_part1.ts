/**
 * verify_rota_part1.ts — EXECUTED tests for Rota stabilization Part 1 (3 Dec 2026).
 *   npx tsx verify_rota_part1.ts
 * Runs the real rota publishing plan and the real shift-timing rules; source checks for the wiring.
 */
import { readFileSync } from "fs";
import { planRotaPublish, dutyId, istDateKey, type ExistingDuty, type PublishShift } from "./server/services/rotaPublish";
import { normalizeShiftSlot, validateShiftSlots, toStoredSlot } from "./src/components/ShiftTimingsEditor";

let passed = 0, failed = 0;
const t = (name: string, ok: boolean, extra = "") => { if (ok) passed++; else { failed++; console.log(`FAIL ${name}${extra ? " — " + extra : ""}`); } };

const T = "team1";
const sh = (email: string, startIso: string, endIso: string, shiftType = "Morning"): PublishShift => ({ doctorEmail: email, shiftType, startIso, endIso });
const asExisting = (s: PublishShift, status = "active"): ExistingDuty => ({ id: dutyId(T, s.doctorEmail, s.startIso), teamId: T, status, ...s });

// 4 Dec 08:00–14:00 IST = 02:30–08:30 UTC
const A8 = sh("a@x.in", "2026-12-04T02:30:00.000Z", "2026-12-04T08:30:00.000Z");
const A10 = sh("a@x.in", "2026-12-04T04:30:00.000Z", "2026-12-04T10:30:00.000Z");
const B8 = sh("b@x.in", "2026-12-04T02:30:00.000Z", "2026-12-04T08:30:00.000Z");
const C5 = sh("c@x.in", "2026-12-05T02:30:00.000Z", "2026-12-05T08:30:00.000Z");
const A20 = sh("a@x.in", "2026-12-20T02:30:00.000Z", "2026-12-20T08:30:00.000Z"); // other week

// ROTA-03
{
  const p = planRotaPublish(T, [A8, C5], [asExisting(A8), asExisting(C5)], true);
  t("same rota sent again → nothing new, nothing cancelled", p.counts.unchanged === 2 && p.cancels.length === 0 && p.counts.new === 0);
}
{
  const p = planRotaPublish(T, [A10, C5], [asExisting(A8), asExisting(C5)], true);
  t("8 AM moved to 10 AM → old 8 AM duty cancelled (no double reminder)", p.cancels.some(c => c.id === dutyId(T, A8.doctorEmail, A8.startIso)));
  t("…counted once as moved", p.counts.moved === 1 && p.counts.new === 0 && p.counts.cancelled === 0, JSON.stringify(p.counts));
}
{
  const p = planRotaPublish(T, [B8, C5], [asExisting(A8), asExisting(C5)], true);
  const old = p.cancels.find(c => c.id === dutyId(T, A8.doctorEmail, A8.startIso));
  t("duty given to another doctor → first doctor's duty cancelled", !!old && old.doctorEmail === "a@x.in");
  t("…both doctors are told", p.affectedEmails.includes("a@x.in") && p.affectedEmails.includes("b@x.in"));
}
{
  const p = planRotaPublish(T, [C5, sh("a@x.in", "2026-12-03T02:30:00.000Z", "2026-12-03T08:30:00.000Z")], [asExisting(A8), asExisting(C5)], true);
  t("duty removed from the rota (date inside the range) → cancelled", p.cancels.some(c => c.id === dutyId(T, A8.doctorEmail, A8.startIso) && !c.moved));
}
{
  const p = planRotaPublish(T, [A8, C5], [asExisting(A8), asExisting(C5), asExisting(A20)], true);
  t("duties on other dates are never touched", !p.cancels.some(c => c.id === dutyId(T, A20.doctorEmail, A20.startIso)));
}
{
  const p = planRotaPublish(T, [A10], [asExisting(A8)], false);
  t("replace off → nothing cancelled", p.cancels.length === 0);
}
{
  const p = planRotaPublish(T, [A8, A8, A8], [], true);
  t("same duty three times in one file → one duty", p.upserts.length === 1 && p.counts.new === 1);
}
{
  const p = planRotaPublish(T, [A8], [asExisting(A8, "cancelled")], true);
  t("a cancelled duty put back → active again (new)", p.upserts[0].isNew === true);
}
{
  const other = { ...asExisting(A8), teamId: "team2" };
  const p = planRotaPublish(T, [C5], [other], true);
  t("another team's duties are ignored", p.cancels.length === 0);
}
t("IST date: 23:30 IST on 4 Dec is 4 Dec", istDateKey("2026-12-04T18:00:00.000Z") === "2026-12-04");
t("IST date: 00:30 IST on 5 Dec is 5 Dec", istDateKey("2026-12-04T19:00:00.000Z") === "2026-12-05");
{
  // night shift 4 Dec 20:00 → 5 Dec 08:00 belongs to 4 Dec (its start date)
  const N = sh("a@x.in", "2026-12-04T14:30:00.000Z", "2026-12-05T02:30:00.000Z", "Night");
  const p = planRotaPublish(T, [N], [], true);
  t("night shift belongs to the date it starts", p.range?.from === "2026-12-04" && p.range?.to === "2026-12-04");
}

// ROTA-09 shift timing rules
{
  const n = normalizeShiftSlot({ id: "night", name: "Night", time: "20:00 - 08:00", color: "x" });
  t("'20:00 - 08:00' read as start 20:00, end 08:00, overnight", n.start === "20:00" && n.end === "08:00" && n.overnight === true);
  const off = normalizeShiftSlot({ id: "off", name: "Off Shift", time: "Off Duty" });
  t("'Off Duty' read as an off-duty slot", off.offDuty === true && off.time === "Off Duty");
  t("missing time → cannot save (never defaulted)", validateShiftSlots([{ id: "x", name: "S3", time: "", color: "", start: "", end: "" }]).some(e => /start time/.test(e)));
  t("same start and end → cannot save", validateShiftSlots([{ id: "x", name: "S3", time: "", color: "", start: "08:00", end: "08:00" }]).length > 0);
  t("two shifts with the same name → cannot save", validateShiftSlots([
    { id: "a", name: "Day", time: "", color: "", start: "08:00", end: "14:00" },
    { id: "b", name: "day", time: "", color: "", start: "14:00", end: "20:00" },
  ]).some(e => /Two shifts/.test(e)));
  t("no shifts → cannot save", validateShiftSlots([]).length > 0);
  const stored = toStoredSlot({ id: "d2", name: " D2 ", time: "", color: "c", start: "18:00", end: "08:00" });
  t("stored slot keeps the old 'time' text for older screens", stored.time === "18:00 - 08:00" && stored.overnight === true && stored.name === "D2");
  t("valid set saves", validateShiftSlots([
    { id: "a", name: "Day", time: "", color: "", start: "08:00", end: "18:00" },
    { id: "b", name: "Night", time: "", color: "", start: "18:00", end: "08:00" },
    { id: "off", name: "Off", time: "Off Duty", color: "", offDuty: true },
  ]).length === 0);
}

// Wiring (source checks)
const app = readFileSync("src/App.tsx", "utf8");
const saveFn = app.slice(app.indexOf("const handleUpdateHospitalShifts"), app.indexOf("const handleUpdateErPhysicalBedCapacity"));
t("ROTA-01: Team Admin / Rota Manager may save shift timings", /membership\.isTeamAdmin === true/.test(saveFn) && /membership\.isRotaManager === true/.test(saveFn));
t("ROTA-08: a failed save is passed back to the editor", /throw err instanceof Error \? err/.test(saveFn));
t("ROTA-08: another admin's newer save is not overwritten", /runTransaction\(db,/.test(saveFn) && /Someone else changed the shift timings/.test(saveFn));
const board = readFileSync("src/components/TeamRosterBoard.tsx", "utf8");
t("ROTA-09: unknown shift is never shown as the first shift", !/\|\| activeShifts\[0\]/.test(board) && (board.match(/\|\| UNSET_SHIFT/g) || []).length === 3);
t("ROTA-09: no free-text 'Duty Hours' box left", !/placeholder="e\.g\. 08:00 - 16:00"/.test(board) && !/placeholder="e\.g\. 07:00 - 15:00"/.test(board));
t("ROTA-01: editor permission = Team Admin or Rota Manager", /const canEditShifts = isRotaManager \|\| isUserTeamAdmin;/.test(board));
const editor = readFileSync("src/components/ShiftTimingsEditor.tsx", "utf8");
t("editor uses time pickers", (editor.match(/type="time"/g) || []).length >= 2);
t("editor blocks deleting a shift that doctors are on", /Move them to another shift first/.test(editor));
t("'Saved' shown only after the save succeeds", /await onSave\(rows\.map\(toStoredSlot\), shifts\);\s*setDirty\(false\);\s*setStatus\(\{ ok: true/.test(editor));
const hook = readFileSync("src/hooks/userotashiftalerts.ts", "utf8");
t("ROTA-06: reminder memory per account", /ermate_rota_pinged:\$\{uid\}/.test(hook) && /ermate_rota_seen_publish:\$\{uid\}/.test(hook));
t("ROTA-06: no reminders from an old cached rota", /STALE_AFTER_MS/.test(hook) && /now - lastOkRef\.current > STALE_AFTER_MS/.test(hook));
const routes = readFileSync("server/routes/team.routes.ts", "utf8");
const my = routes.slice(routes.indexOf('router.get("/rota/my-shifts"'), routes.indexOf('router.post("/create-team"'));
t("ROTA-04: my-shifts uses the current active verified team", /membershipVerified === true \? memberTeamId\(me\)/.test(my) && /teamId \|\| ""\) === myTeamId/.test(my));
t("ROTA-04/03: cancelled duties never remind", /s\.status !== "cancelled"/.test(my));
const pub = routes.slice(routes.indexOf('router.post("/rota/publish"'), routes.indexOf('router.get("/rota/my-shifts"'));
t("publish: cancelled duties kept for history (status, not deleted)", /status: "cancelled"/.test(pub) && !/\.delete\(\)/.test(pub));
t("publish: dry run changes nothing", /if \(dryRun\) \{\s*return res\.json/.test(pub));
const modal = readFileSync("src/components/shared/WorkspaceRotaSyncModal.tsx", "utf8");
t("ErMate rota saved BEFORE Google Calendar", modal.indexOf("publishRota(rowsToSync") < modal.indexOf("createGoogleCalendarEvent(confirmedToken"));
t("send screen shows what changes", /rota-change-preview/.test(modal));
const guides = readFileSync("src/components/TeamGuides.tsx", "utf8");
t("guides: hide choice is per account", /ermate\.guide\.\$\{name\}\.\$\{VERSION\}:\$\{auth\.currentUser\?\.uid/.test(guides));
t("guides: no claim of reminders while the app is closed", !/app is closed|phone is locked/i.test(guides.replace(/cannot ring|while ErMate is open/g, "")));

console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);