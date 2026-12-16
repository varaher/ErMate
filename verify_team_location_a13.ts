/**
 * verify_team_location_a13.ts — TEAM-A13 option A (Neeraj, 16 Dec 2026).
 * Keep "one team per hospital". The platform admin gives a name-only team its district on Team Health;
 * after that, the same hospital name in ANOTHER district can create its own team, the same district cannot.
 * PART A executed on the in-memory Firestore (real handlers). PART B static (UI).
 *
 * Run:  npx tsx --import ./test_support/register.mjs verify_team_location_a13.ts
 */
import fs from "fs";
import teamRouter from "./server/routes/team.routes.ts";
import adminRouter from "./server/routes/admin.routes.ts";
import { fakeDb } from "./test_support/fakeFirestore.ts";

let passed = 0, failed = 0, sPassed = 0, sFailed = 0;
const ok = (c: boolean, n: string, extra = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${c || !extra ? "" : "  — " + extra}`); c ? passed++ : failed++; };
const sok = (c: boolean, n: string) => { console.log(`${c ? "PASS" : "FAIL"}  [static] ${n}`); c ? sPassed++ : sFailed++; };

function handlerOf(router: any, method: string, path: string) {
  const l = router.stack.find((x: any) => x.route?.path === path && x.route.methods[method]);
  if (!l) throw new Error(`no route ${method} ${path}`);
  return l.route.stack[l.route.stack.length - 1].handle;
}
async function run(h: any, uid: string, body: any = {}) {
  const out: any = { status: 200, body: undefined };
  const res: any = { status(n: number) { out.status = n; return res; }, json(b: any) { out.body = b; return res; }, setHeader() {} };
  await h({ body, params: {}, query: {}, headers: {}, user: { uid, email: `${uid}@test.local`, email_verified: true, name: uid } }, res);
  return out;
}
const setLocation = (body: any) => run(handlerOf(adminRouter, "post", "/team-location"), "platform", body);
const health = async () => (await run(handlerOf(adminRouter, "get", "/team-health"), "platform")).body;
const createTeam = (uid: string) => run(handlerOf(teamRouter, "post", "/create-team"), uid, { teamName: `${uid} ER`, hospitalName: "General Hospital", department: "Emergency Medicine" });

const T = "team_gh_old";
function seed() {
  fakeDb.store.clear(); fakeDb.failWrites(null);
  // An older team saved with no district / directory id, whose creator has no district either.
  fakeDb.seed(`teams/${T}`, { id: T, teamName: "GH ER", hospitalName: "General Hospital", hospitalNameKey: "general-hospital", createdByUid: "creator", district: null, hospitalDirectoryId: null });
  fakeDb.seed("users/creator", { name: "Creator", workplaceName: "General Hospital", district: "Thrissur" });
  fakeDb.seed("team_members/creator", { id: "creator", uid: "creator", teamId: T, hospitalId: T, hospitalName: "General Hospital", status: "active", membershipVerified: true, isTeamAdmin: true, teamRole: "admin" });
  fakeDb.seed("hospital_team_locks/name_general-hospital", { teams: { [T]: { teamId: T, nameKey: "general-hospital", district: "", directoryId: "" } } });
  // Doctors elsewhere with a hospital of the same name.
  fakeDb.seed("users/drKollam", { name: "Kollam doc", workplaceName: "General Hospital", district: "Kollam" });
  fakeDb.seed("users/drThrissur", { name: "Thrissur doc", workplaceName: "General Hospital", district: "Thrissur" });
}

async function main() {
  console.log("── PART A · executed ──");
  seed();
  // Before: the name-only team blocks every district.
  let r = await createTeam("drKollam");
  ok(r.status === 409 && r.body?.code === "HOSPITAL_TEAM_EXISTS", "before: Kollam doctor is wrongly told General Hospital already has a team", JSON.stringify(r.body));
  let h = await health();
  const row = (h?.nameOnlyHospitalMatches || []).find((x: any) => x.nameKey === "general-hospital");
  ok(!!row && row.teams[0]?.suggestedDistrict === "Thrissur", "Team Health flags the team and suggests the creator's district (Thrissur)", JSON.stringify(row));

  ok((await setLocation({ teamId: T, district: "" })).status === 400, "empty district refused");
  ok((await setLocation({ teamId: T, district: "12345" })).status === 400, "district with no letters refused");
  ok((await setLocation({ teamId: T, district: "x".repeat(81) })).status === 400, "district over 80 characters refused");
  ok((await setLocation({ teamId: "team_missing", district: "Thrissur" })).status === 404, "unknown team refused (404)");
  ok(fakeDb.read(`teams/${T}`)?.district === null, "refused calls change nothing");

  r = await setLocation({ teamId: T, district: "  Thrissur " });
  const team = fakeDb.read(`teams/${T}`) || {};
  const lock = fakeDb.read("hospital_team_locks/name_general-hospital") || {};
  ok(r.status === 200 && team.district === "Thrissur", "district saved on the team (trimmed)", JSON.stringify(r.body));
  ok(lock.teams?.[T]?.district === "Thrissur" && lock.teams?.[T]?.nameKey === "general-hospital", "the hospital reservation entry gets the same district");
  const audit = [...fakeDb.store.keys()].filter((k) => k.startsWith("teamAuditLog/")).map((k) => fakeDb.read(k) as any).filter((v) => v?.action === "set_team_district");
  ok(audit.length === 1 && audit[0].to === "Thrissur" && audit[0].from === null, "one audit row (from none → Thrissur)", JSON.stringify(audit));
  r = await setLocation({ teamId: T, district: "Thrissur" });
  ok(r.status === 200 && r.body.unchanged === true && [...fakeDb.store.keys()].filter((k) => k.startsWith("teamAuditLog/")).length === 1, "saving the same district again changes nothing");

  // After: other district can create; same district still blocked.
  r = await createTeam("drKollam");
  ok(r.status === 200 && !!fakeDb.read("team_members/drKollam"), "after: Kollam doctor CAN create a General Hospital team", JSON.stringify(r.body));
  r = await createTeam("drThrissur");
  ok(r.status === 409 && r.body?.code === "HOSPITAL_TEAM_EXISTS", "after: Thrissur doctor is still told to join the existing team", JSON.stringify(r.body));

  h = await health();
  const after = (h?.nameOnlyHospitalMatches || []).find((x: any) => x.nameKey === "general-hospital");
  ok(!after, "Team Health no longer flags it", JSON.stringify(after));
  const members = fakeDb.read("team_members/creator") || {};
  ok(members.teamId === T && members.status === "active", "members, cases and payments are untouched");

  console.log("── PART B · static ──");
  const admin = fs.readFileSync("server/routes/admin.routes.ts", "utf8");
  const ui = fs.readFileSync("src/admin/sections.tsx", "utf8");
  sok(/router\.use\(requireAuth, requirePlatformAdminVerified\)/.test(admin) && admin.indexOf('router.post("/team-location"') > admin.indexOf("router.use(requireAuth, requirePlatformAdminVerified)"), "the action is platform-admin only");
  sok(/router\.post\("\/team-location"[\s\S]{0,4000}runTransaction/.test(admin), "team and reservation are written in one transaction");
  sok(ui.includes("function SetTeamDistrict") && ui.includes('api("/team-location"') && /window\.confirm\(`Set the district of/.test(ui), "UI: confirmed 'Save district' on each flagged team");

  console.log(`\n${passed} passed, ${failed} failed  (executed behavioural tests)`);
  console.log(`${sPassed} passed, ${sFailed} failed  (static source checks)`);
  process.exit(failed || sFailed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });