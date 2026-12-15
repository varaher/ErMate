/**
 * verify_teams_batch4.ts — Teams Batch 4 part 1 (15 Dec 2026).
 * PART A — EXECUTED: the admin Team Health report (server/routes/admin.routes.ts GET /team-health) on the
 *          in-memory Firestore — A01 / A07 / A13 read-only checks; confirms the report writes nothing.
 * PART B — STATIC: firestore.rules changes (A02 / A14) and the app code that must keep working with them.
 *          Rules cannot be executed here (no emulator); test them once in Firebase after publishing.
 *
 * Run:  npx tsx --import ./test_support/register.mjs verify_teams_batch4.ts
 */
import fs from "fs";
import adminRouter from "./server/routes/admin.routes.ts";
import { fakeDb } from "./test_support/fakeFirestore.ts";

let passed = 0, failed = 0, sPassed = 0, sFailed = 0;
const ok = (c: boolean, n: string, extra = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${c || !extra ? "" : "  — " + extra}`); c ? passed++ : failed++; };
const sok = (c: boolean, n: string) => { console.log(`${c ? "PASS" : "FAIL"}  [static] ${n}`); c ? sPassed++ : sFailed++; };

const layer = (adminRouter as any).stack.find((l: any) => l.route?.path === "/team-health");
async function health(): Promise<any> {
  const out: any = { status: 200, body: null };
  const res: any = { status(n: number) { out.status = n; return res; }, json(b: any) { out.body = b; return res; }, setHeader() {} };
  await layer.route.stack[layer.route.stack.length - 1].handle({ user: { uid: "platform", email: "varahgrp@gmail.com" }, query: {}, body: {} }, res);
  return out;
}
const m = (uid: string, team: string, extra: any = {}) => ({ uid, id: uid, email: `${uid}@x`, name: uid, teamId: team, hospitalId: team, hospitalName: team === "tA" ? "General Hospital" : "City Hospital", status: "active", membershipVerified: true, role: "Consultant", ...extra });

async function main() {
  console.log("── PART A · Team Health read-only checks ──");
  fakeDb.store.clear();
  fakeDb.seed("teams/tA", { id: "tA", teamName: "GH Thrissur", hospitalName: "General Hospital", district: "Thrissur", hospitalNameKey: "general-hospital" });
  fakeDb.seed("teams/tB", { id: "tB", teamName: "GH Kochi", hospitalName: "General Hospital", hospitalNameKey: "general-hospital" }); // no district, no directory id
  fakeDb.seed("teams/tC", { id: "tC", teamName: "City ER", hospitalName: "City Hospital", district: "Kollam", hospitalNameKey: "city-hospital" });
  fakeDb.seed("team_members/a1", m("a1", "tA", { isTeamAdmin: true, teamRole: "admin" }));
  fakeDb.seed("team_members/b1", m("b1", "tB", { hospitalName: "General Hospital", isTeamAdmin: true, teamRole: "admin" }));
  fakeDb.seed("team_members/c1", m("c1", "tC", { isTeamAdmin: true, teamRole: "admin" }));
  fakeDb.seed("team_members/ghost", m("ghost", "tC", { isTeamAdmin: true, teamRole: "admin", membershipVerified: false }));
  fakeDb.seed("team_members/caps", m("caps", "tC", { status: "ACTIVE" }));
  fakeDb.seed("team_members/split", m("split", "tC", { teamId: "tX" }));
  fakeDb.seed("team_members/legacyName", m("legacyName", "tC", { legacyHospitalNames: ["City Hosp (old)"] }));
  // old records shared by hospital name
  fakeDb.seed("cases/old1", { hospital: "General Hospital", status: "Active" });          // tA and tB both match → ambiguous
  fakeDb.seed("cases/old2", { hospital: "General Hospital", status: "Discharged" });
  fakeDb.seed("handovers/h1", { hospital: "General Hospital" });
  fakeDb.seed("cases/old3", { hospital: "City Hosp (old)" });                              // one team via legacy name
  fakeDb.seed("cases/old4", { hospital: "Closed Nursing Home" });                          // no team
  fakeDb.seed("cases/new1", { hospital: "General Hospital", workspaceType: "hospital", hospitalId: "tA" }); // modern: not counted
  const before = JSON.stringify([...fakeDb.store.entries()]);

  const r = await health();
  const d = r.body || {};
  ok(r.status === 200, "report builds", JSON.stringify(d).slice(0, 200));
  ok(JSON.stringify([...fakeDb.store.entries()]) === before, "report changes NO data (read-only)");

  ok(d.unverifiedAdmins?.length === 1 && d.unverifiedAdmins[0].uid === "ghost", "A01: unapproved admin listed (ghost only)", JSON.stringify(d.unverifiedAdmins));
  ok(d.statusSpellingMismatch?.length === 1 && d.statusSpellingMismatch[0].rawStatus === "ACTIVE", "A01: status spelling the rules reject listed (ACTIVE)", JSON.stringify(d.statusSpellingMismatch));
  ok(d.conflictingTeamIds?.length === 1 && d.conflictingTeamIds[0].uid === "split", "A01: hospitalId ≠ teamId listed", JSON.stringify(d.conflictingTeamIds));

  ok(d.nameOnlyHospitalMatches?.length === 1 && d.nameOnlyHospitalMatches[0].nameKey === "general-hospital" && d.nameOnlyHospitalMatches[0].missingLocation === 1,
    "A13: team with no district / directory id flagged (blocks every 'General Hospital')", JSON.stringify(d.nameOnlyHospitalMatches));
  ok(!(d.nameOnlyHospitalMatches || []).some((x: any) => x.nameKey === "city-hospital"), "A13: team with a district is not flagged");

  const byName = new Map((d.legacyHospitalRecords || []).map((x: any) => [x.hospitalName, x]));
  const gh: any = byName.get("General Hospital");
  ok(gh?.verdict === "ambiguous" && gh?.records === 3 && gh?.counts?.cases === 2 && gh?.counts?.handovers === 1 && gh?.teams?.length === 2,
    "A07: 'General Hospital' old records = ambiguous (2 teams match), 3 records, modern case not counted", JSON.stringify(gh));
  ok((byName.get("City Hosp (old)") as any)?.verdict === "one_team", "A07: legacy alias matched to exactly one team → one team");
  ok((byName.get("Closed Nursing Home") as any)?.verdict === "orphan", "A07: name with no team → no team");
  ok(d.legacySummary?.ambiguous === 1 && d.legacySummary?.oneTeam === 1 && d.legacySummary?.orphan === 1 && d.legacySummary?.records === 5, "A07: summary counts", JSON.stringify(d.legacySummary));
  ok((d.legacyHospitalRecords || [])[0]?.verdict === "ambiguous", "A07: ambiguous names listed first");
  ok(!JSON.stringify(d.legacyHospitalRecords || []).match(/"status"|"bedNo"|"patient"/), "A07: report carries counts only — no case content");

  console.log("── PART B · rules (static) ──");
  const rules = fs.readFileSync("firestore.rules", "utf8");
  const users = rules.slice(rules.indexOf("match /users/{userId}"), rules.indexOf("match /icuUnits/"));
  for (const f of ["hospitalId", "teamId", "isRotaManager", "rotaManager", "isAdmin"]) {
    sok(users.includes(`!('${f}' in incoming())`) && users.includes(`incoming().get('${f}', null) == existing().get('${f}', null)`), `A14 users: '${f}' cannot be set at sign-up or changed by the app`);
  }
  sok(/match \/teams\/\{teamId\} \{[\s\S]{0,400}allow read: if isPlatformAdmin\(\) \|\| hasActiveHospitalMembership\(uid\(\), teamId\);/.test(rules), "A02 teams: own approved members + platform admin only");
  const shifts = rules.slice(rules.indexOf("match /hospital_shifts/{hospitalId}"), rules.indexOf("allow create, update", rules.indexOf("match /hospital_shifts/{hospitalId}")));
  sok(/allow read: if isLoggedIn\(\) && canAccessLegacyHospital\(hospitalId\);/.test(shifts), "A02 hospital_shifts: own hospital's approved members + platform admin only");
  sok(/allow read: if isLoggedIn\(\);/.test(rules.slice(rules.indexOf("match /hospital_subscriptions/"), rules.indexOf("match /hospital_subscriptions/") + 200)), "A02 hospital_subscriptions unchanged on purpose (keyed by hospital-name slug; see report)");

  console.log("── PART B · app code that must keep working with the new rules (static) ──");
  const src = (p: string) => fs.readFileSync(p, "utf8");
  const appFiles = ["src/App.tsx", "src/components/SignUpView.tsx", "src/components/MockLoginView.tsx", "src/lib/writingStyleBackend.ts", "src/components/OnboardingProfileView.tsx", "src/components/MoreView.tsx", "src/components/ProfileSettingsView.tsx"];
  const writesAuthority = appFiles.filter((p) => /(updatePayload|initialPayload|newProfile|stamp)\.(hospitalId|teamId|isRotaManager|rotaManager|isAdmin)\s*=/.test(src(p)) || /(setDoc|updateDoc)\(doc\(db, "users"[^)]*\)[^;]*\b(hospitalId|teamId|isRotaManager|rotaManager|isAdmin)\s*:/.test(src(p)));
  sok(writesAuthority.length === 0, `app never writes team-authority fields into users/{uid} (${writesAuthority.join(", ") || "none"})`);
  const clientTeamsReads = appFiles.concat(["src/components/TeamRosterBoard.tsx", "src/services/teamInviteService.ts"]).filter((p) => /doc\(db, "teams"|collection\(db, "teams"\)/.test(src(p)));
  sok(clientTeamsReads.length === 0, "app never reads teams/* directly (server does)");
  const app = src("src/App.tsx");
  sok(/doc\(\s*db,\s*"hospital_shifts",\s*trustedHospitalId\s*\)/.test(app), "app reads hospital_shifts only for the trusted (own) team id");

  console.log(`\n${passed} passed, ${failed} failed  (executed behavioural tests)`);
  console.log(`${sPassed} passed, ${sFailed} failed  (static source checks)`);
  process.exit(failed || sFailed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });