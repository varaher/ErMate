/**
 * verify_teams_reaudit3.ts — third Teams re-audit (A07, A01, A19, A21, A22, A26, A24), 16 Dec 2026.
 * (A25 handover screen is the Handover section's work; only the bed side is tested here.)
 * PART A — EXECUTED on the in-memory Firestore (real route handlers / real helpers). No Firebase.
 * PART B — STATIC source checks (firestore.rules, React screens). Rules still need a Firebase-side test.
 *
 * Run:  npx tsx --import ./test_support/register.mjs verify_teams_reaudit3.ts
 */
import fs from "fs";
import teamRouter from "./server/routes/team.routes.ts";
import adminRouter from "./server/routes/admin.routes.ts";
import { fakeDb } from "./test_support/fakeFirestore.ts";
import { OWNER_EMAIL } from "./src/lib/access.ts";
import { platformAdminCheck } from "./server/services/platformAdmin.ts";
import { occupiesBed } from "./server/services/bedCapacity.ts";

let passed = 0, failed = 0, sPassed = 0, sFailed = 0;
const ok = (c: boolean, n: string, extra = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${c || !extra ? "" : "  — " + extra}`); c ? passed++ : failed++; };
const sok = (c: boolean, n: string) => { console.log(`${c ? "PASS" : "FAIL"}  [static] ${n}`); c ? sPassed++ : sFailed++; };

function handlerOf(router: any, method: string, path: string) {
  const l = router.stack.find((x: any) => x.route?.path === path && x.route.methods[method]);
  if (!l) throw new Error(`no route ${method} ${path}`);
  return l.route.stack[l.route.stack.length - 1].handle;
}
async function run(h: any, user: any, body: any = {}) {
  const out: any = { status: 200, body: undefined };
  const res: any = { status(n: number) { out.status = n; return res; }, json(b: any) { out.body = b; return res; }, setHeader() {} };
  await h({ body, params: {}, query: {}, headers: {}, user }, res);
  return out;
}
const doctor = (uid: string) => ({ uid, email: `${uid}@test.local`, email_verified: true, name: uid });
const team = (path: string) => handlerOf(teamRouter, "post", path);
const admin = (path: string, method = "post") => handlerOf(adminRouter, method, path);

const T = "team_alpha";
const member = (uid: string, extra: any = {}) => ({ id: uid, uid, email: `${uid}@test.local`, name: uid, teamId: T, hospitalId: T, hospitalName: "Alpha Hospital", teamName: "Alpha ER", status: "active", membershipVerified: true, role: "Consultant", isTeamAdmin: false, teamRole: "member", ...extra });
const adminM = (uid: string, extra: any = {}) => member(uid, { isTeamAdmin: true, teamRole: "admin", ...extra });
function reset(capacity = 40) {
  fakeDb.store.clear(); fakeDb.failWrites(null);
  fakeDb.seed(`teams/${T}`, { id: T, teamName: "Alpha ER", hospitalName: "Alpha Hospital", hospitalNameKey: "alpha-hospital", department: "Emergency Medicine", erPhysicalBedCapacity: capacity, settingsRevision: 1 });
  fakeDb.seed(`hospital_shifts/${T}`, { id: T, hospitalId: T, hospital: "Alpha Hospital", erPhysicalBedCapacity: capacity, shifts: [] });
  fakeDb.seed("team_members/adminA", adminM("adminA"));
}
const capNow = () => fakeDb.read(`hospital_shifts/${T}`)?.erPhysicalBedCapacity;

async function main() {
  console.log("── A25 (bed side) · a discharge DECISION does not free the bed; leaving does ──");
  const leftEr = { status: "Discharged", leftErAt: new Date().toISOString(), leftErByUid: "adminA" };
  ok(occupiesBed({ status: "Active", bedNo: "38", dispositionDetails: { dispositionType: "Discharge" } }) && !occupiesBed({ status: "Active", bedNo: "38", ...leftEr }), "A25. bed held after a discharge decision, freed once the patient has left");
  reset(40);
  fakeDb.seed("cases/dc", { id: "dc", bedNo: "36", status: "Active", workspaceType: "hospital", hospitalId: T, dispositionDetails: { dispositionType: "Discharge" } });
  let r = await run(team("/bed-capacity"), doctor("adminA"), { capacity: 30 });
  ok(r.status === 409 && capNow() === 40, "A25. discharge decided, still in bed 36 → capacity 30 refused");
  fakeDb.seed("cases/dc", { ...fakeDb.read("cases/dc"), ...leftEr });
  r = await run(team("/bed-capacity"), doctor("adminA"), { capacity: 30 });
  ok(r.status === 200 && capNow() === 30, "A25. after Left ER → capacity 30 allowed", JSON.stringify(r.body));

  console.log("── A01 · one verified platform-admin policy ──");
  ok(platformAdminCheck({ email: OWNER_EMAIL, email_verified: true, uid: "u" }, "") === "ok", "A01. owner email, verified → admin");
  ok(platformAdminCheck({ email: OWNER_EMAIL, email_verified: false, uid: "u" }, "") === "email_not_verified", "A01. owner email NOT verified → refused");
  ok(platformAdminCheck({ email: OWNER_EMAIL, email_verified: true, uid: "intruder" }, "realUid") === "not_admin", "A01. allowlist set and uid not on it → refused");
  ok(platformAdminCheck({ email: "someone@else.test", email_verified: true }, "") === "not_admin", "A01. other email → refused");
  reset();
  r = await run(team("/update-team"), { uid: "fakeOwner", email: OWNER_EMAIL, email_verified: false, name: "x" }, { teamId: T, teamName: "Hijacked" });
  ok(r.status >= 400 && fakeDb.read(`teams/${T}`)?.teamName === "Alpha ER", "A01. Team API: unverified owner-email account cannot change another team", `${r.status}`);
  r = await run(team("/update-team"), { uid: "owner", email: OWNER_EMAIL, email_verified: true, name: "x" }, { teamId: T, teamName: "Alpha Emergency" });
  ok(r.status === 200 && fakeDb.read(`teams/${T}`)?.teamName === "Alpha Emergency", "A01. verified platform admin still can (support path kept)", JSON.stringify(r.body));

  console.log("── A19 · conflicting team ids are refused ──");
  reset();
  fakeDb.seed("team_members/adminA", adminM("adminA", { hospitalId: "team_other" })); // teamId says alpha, hospitalId says other
  fakeDb.seed("team_members/adminB", adminM("adminB"));
  r = await run(team("/update-team"), doctor("adminA"), { teamId: T, teamName: "Renamed by conflict" });
  ok(r.status >= 400 && fakeDb.read(`teams/${T}`)?.teamName === "Alpha ER", "A19. admin whose teamId and hospitalId disagree cannot change team settings", `${r.status}`);
  r = await run(team("/bed-capacity"), doctor("adminA"), { capacity: 20 });
  ok(r.status >= 400 && capNow() === 40, "A19. …nor bed capacity", `${r.status}`);
  r = await run(team("/update-team"), doctor("adminB"), { teamId: T, teamName: "Alpha ER Two" });
  ok(r.status === 200, "A19. a clean admin of the same team still can");

  console.log("── A21 · legacy aliases count toward occupied beds ──");
  reset(40);
  fakeDb.seed("team_members/adminA", adminM("adminA", { legacyHospitalNames: ["Alpha Hosp (old)"] }));
  fakeDb.seed("cases/old", { id: "old", bedNo: "38", status: "Active", hospital: "Alpha Hosp (old)" });
  r = await run(team("/bed-capacity"), doctor("adminA"), { capacity: 30 });
  ok(r.status === 409 && /38/.test(r.body?.error || "") && capNow() === 40, "A21. old case under a member's legacy hospital name still protects bed 38", JSON.stringify(r.body));
  fakeDb.seed("cases/modern", { id: "modern", bedNo: "39", status: "Active", workspaceType: "hospital", hospitalId: "team_other", hospital: "Alpha Hosp (old)" });
  fakeDb.seed("cases/old", { id: "old", bedNo: "38", status: "Discharged", hospital: "Alpha Hosp (old)" });
  r = await run(team("/bed-capacity"), doctor("adminA"), { capacity: 30 });
  ok(r.status === 200, "A21. another team's modern case with the same name does not block", JSON.stringify(r.body));

  console.log("── A22 · revision-safe member copies ──");
  reset();
  fakeDb.seed("team_members/doc", member("doc"));
  fakeDb.seed("users/doc", { name: "doc", teamName: "Alpha ER" });
  const realTx = fakeDb.runTransaction.bind(fakeDb);
  let calls = 0;
  (fakeDb as any).runTransaction = async (fn: any) => {
    calls++;
    // After the save's own transaction, before the first member copy: a NEWER save lands.
    if (calls === 2) fakeDb.seed(`teams/${T}`, { ...fakeDb.read(`teams/${T}`), teamName: "Name Two", settingsRevision: (fakeDb.read(`teams/${T}`)?.settingsRevision || 0) + 1 });
    return realTx(fn);
  };
  r = await run(team("/update-team"), doctor("adminA"), { teamId: T, teamName: "Name One" });
  (fakeDb as any).runTransaction = realTx;
  ok(r.status === 200, "A22. older save completes", JSON.stringify(r.body));
  ok(fakeDb.read("team_members/doc")?.teamName === "Name Two" && fakeDb.read("users/doc")?.teamName === "Name Two", "A22. member copies get the NEWER name, never the older one (built from settings read in the copy's own transaction)");
  r = await run(team("/update-team"), doctor("adminA"), { teamId: T, teamName: "Name Two" });
  ok(r.status === 200 && fakeDb.read("team_members/doc")?.teamName === "Name Two" && fakeDb.read("users/doc")?.teamName === "Name Two" && fakeDb.read("team_members/doc")?.teamSettingsRevision === fakeDb.read(`teams/${T}`)?.settingsRevision,
    "A22. saving the current values again writes the newest copies with their revision");
  reset();
  fakeDb.seed("team_members/mover", member("mover", { teamId: "team_other", hospitalId: "team_other", teamName: "Other" }));
  await run(team("/update-team"), doctor("adminA"), { teamId: T, teamName: "Alpha Three" });
  ok(fakeDb.read("team_members/mover")?.teamName === "Other", "A22. a member of another team is never overwritten");

  console.log("── A26 · district assignment ──");
  const setLoc = (body: any) => run(admin("/team-location"), { uid: "owner", email: OWNER_EMAIL, email_verified: true }, body);
  const seedTwoTeams = () => {
    fakeDb.store.clear();
    fakeDb.seed("teams/tA", { id: "tA", teamName: "GH ER", hospitalName: "General Hospital", hospitalNameKey: "general-hospital", district: "Thrissur" });
    fakeDb.seed("team_members/a1", { status: "active", membershipVerified: true, teamId: "tA", hospitalId: "tA" });
    fakeDb.seed("teams/tB", { id: "tB", teamName: "GH Casualty", hospitalName: "General Hospital", hospitalNameKey: "general-hospital", district: null });
    fakeDb.seed("team_members/b1", { status: "active", membershipVerified: true, teamId: "tB", hospitalId: "tB" });
    fakeDb.seed("hospital_team_locks/name_general-hospital", { teams: { tA: { teamId: "tA", nameKey: "general-hospital", district: "Thrissur" }, tB: { teamId: "tB", nameKey: "general-hospital", district: "" } } });
    fakeDb.seed("hospital_directory/d1", { name: "General Hospital", district: "Thrissur" });
    fakeDb.seed("hospital_directory/d2", { name: "General Hospital", district: "Kollam" });
  };
  seedTwoTeams();
  r = await setLoc({ teamId: "tB", district: "thrissur" });
  ok(r.status === 409 && r.body?.code === "DISTRICT_CONFLICT" && !fakeDb.read("teams/tB")?.district, "A26. same district as another live team of this hospital → refused (no second team)", JSON.stringify(r.body));
  r = await setLoc({ teamId: "tB", district: "  kollam " });
  ok(r.status === 200 && fakeDb.read("teams/tB")?.district === "Kollam" && fakeDb.read("hospital_team_locks/name_general-hospital")?.teams?.tB?.district === "Kollam", "A26. typed 'kollam' saved with the directory's spelling 'Kollam' (team + reservation)", JSON.stringify(r.body));
  seedTwoTeams();
  r = await setLoc({ teamId: "tB", district: "Palakkad" });
  ok(r.status === 409 && r.body?.code === "DISTRICT_NOT_IN_DIRECTORY" && (r.body?.directoryDistricts || []).join() === "Kollam,Thrissur", "A26. district not listed for this hospital → asks to confirm, shows the directory's districts", JSON.stringify(r.body));
  r = await setLoc({ teamId: "tB", district: "Palakkad", allowNewDistrict: true });
  ok(r.status === 200 && fakeDb.read("teams/tB")?.district === "Palakkad", "A26. …saved after the admin confirms");
  const lock = fakeDb.read("hospital_team_locks/name_general-hospital")!;
  delete lock.teams.tB;
  fakeDb.seed("hospital_team_locks/name_general-hospital", lock);
  const auditsBefore = [...fakeDb.store.keys()].filter((k) => k.startsWith("teamAuditLog/")).length;
  r = await setLoc({ teamId: "tB", district: "Palakkad" });
  ok(r.status === 200 && r.body.unchanged === true && r.body.repaired === true && fakeDb.read("hospital_team_locks/name_general-hospital")?.teams?.tB?.district === "Palakkad", "A26. same district again repairs a missing reservation entry", JSON.stringify(r.body));
  ok([...fakeDb.store.keys()].filter((k) => k.startsWith("teamAuditLog/")).length === auditsBefore, "A26. …without a new audit row");
  r = await setLoc({ teamId: "tB", district: "Palakkad" });
  ok(r.body.unchanged === true && r.body.repaired === false, "A26. nothing to repair → nothing written");

  console.log("── A24 · payment scans report failure ──");
  fakeDb.store.clear();
  fakeDb.seed("teams/tA", { id: "tA", teamName: "A", hospitalName: "General Hospital" });
  fakeDb.seed("team_members/x", member("x", { teamId: "tA", hospitalId: "tA", isTeamAdmin: true, teamRole: "admin" }));
  const origCollection = (fakeDb as any).collection.bind(fakeDb);
  (fakeDb as any).collection = (pth: string) => {
    const c = origCollection(pth);
    if (pth === "paymentIntents") { const bad: any = Object.create(c); bad.where = () => ({ limit: () => ({ get: async () => { throw new Error("index missing"); } }) }); return bad; }
    return c;
  };
  const h = await run(admin("/team-health", "get"), { uid: "owner" });
  (fakeDb as any).collection = origCollection;
  const st = h.body?.scanStatus || {};
  ok(h.status === 200 && st["paymentIntents (needs review)"]?.status === "failed" && h.body?.scanComplete === false, "A24. a failed payment query is reported as FAILED (page still loads)", JSON.stringify(st));
  ok(st["creditLedger (team seats)"]?.status === "complete" && st["hospital_directory"]?.status === "complete", "A24. other payment / directory scans report complete");

  console.log("── A07 · no second same-name team while old name-only records exist ──");
  const createTeam = (uid: string) => run(team("/create-team"), doctor(uid), { teamName: `${uid} ER`, hospitalName: "General Hospital", department: "Emergency Medicine" });
  const seedA07 = () => {
    fakeDb.store.clear();
    fakeDb.seed("teams/tA", { id: "tA", teamName: "GH ER", hospitalName: "General Hospital", hospitalNameKey: "general-hospital", district: "Thrissur", createdByUid: "a1" });
    fakeDb.seed("team_members/a1", { id: "a1", uid: "a1", status: "active", membershipVerified: true, teamId: "tA", hospitalId: "tA", hospitalName: "General Hospital" });
    fakeDb.seed("hospital_team_locks/name_general-hospital", { teams: { tA: { teamId: "tA", nameKey: "general-hospital", district: "Thrissur" } } });
    fakeDb.seed("users/drKollam", { name: "Kollam doc", workplaceName: "General Hospital", district: "Kollam" });
  };
  seedA07();
  fakeDb.seed("cases/legacy1", { id: "legacy1", hospital: "General Hospital", status: "Active", bedNo: "4" });
  r = await createTeam("drKollam");
  ok(r.status === 409 && r.body?.code === "LEGACY_RECORDS_REVIEW" && !fakeDb.read("team_members/drKollam"), "A07. Kollam doctor blocked while an old name-only case exists", JSON.stringify(r.body));
  seedA07();
  fakeDb.seed("handovers/h1", { hospital: "General Hospital" });
  r = await createTeam("drKollam");
  ok(r.status === 409 && r.body?.code === "LEGACY_RECORDS_REVIEW", "A07. …also for an old name-only handover record");
  seedA07();
  fakeDb.seed("cases/modern1", { id: "modern1", hospital: "General Hospital", workspaceType: "hospital", hospitalId: "tA", status: "Active" });
  r = await createTeam("drKollam");
  ok(r.status === 200 && !!fakeDb.read("team_members/drKollam"), "A07. modern (team-id) records do not block — creation works once no name-only records remain", JSON.stringify(r.body));
  r = await run(team("/create-team"), doctor("drSolo"), { teamName: "Solo ER", hospitalName: "Unique Medical College", department: "Emergency Medicine" });
  ok(r.status === 200, "A07. a hospital with no same-name team is unaffected");

  console.log("── PART B · static ──");
  const rules = fs.readFileSync("firestore.rules", "utf8");
  sok(/function isPlatformAdmin\(\)[\s\S]{0,400}email_verified', false\) == true/.test(rules), "A01. rules: platform admin needs a verified email");
  sok(/function teamIdsAgree\(m\)/.test(rules) && (rules.match(/return teamIdsAgree\(m\) && m\.get\('status', ''\)/g) || []).length === 5, "A19. rules: all 5 member checks refuse conflicting team ids");
  const team_ = fs.readFileSync("server/routes/team.routes.ts", "utf8");
  sok(!/=== PLATFORM_ADMIN_EMAIL;\n\}/.test(team_) && team_.includes("return isVerifiedPlatformAdmin(req.user as any);"), "A01. Team APIs use the shared verified check");
  sok(/const memberTeamId = \(m: any\) => \{[\s\S]{0,200}if \(tid && hid && tid !== hid\) return "";/.test(team_) && !/caller\.teamId \|\| caller\.hospitalId/.test(team_), "A19. server: no authority path picks one of two conflicting ids");
  const server = fs.readFileSync("server.ts", "utf8");
  sok(/function requirePlatformAdmin[\s\S]{0,200}isVerifiedPlatformAdmin\(req\.user/.test(server), "A01. AI-rules routes use the same check");
  const ui = fs.readFileSync("src/admin/sections.tsx", "utf8");
  sok(ui.includes('e?.code !== "DISTRICT_NOT_IN_DIRECTORY"') && ui.includes("allowNewDistrict: true") && ui.includes("<datalist"), "A26. UI: directory districts offered; a new one needs a second confirm");

  console.log(`\n${passed} passed, ${failed} failed  (executed behavioural tests)`);
  console.log(`${sPassed} passed, ${sFailed} failed  (static source checks)`);
  process.exit(failed || sFailed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });