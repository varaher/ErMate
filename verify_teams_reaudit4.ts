/**
 * verify_teams_reaudit4.ts — Teams-only re-audit of 94dd521 (A07, A01, A19, A21, A22), 16 Dec 2026.
 * PART A — EXECUTED on the in-memory Firestore (real route handlers). No Firebase.
 * PART B — STATIC source checks.
 *
 * Run:  npx tsx --import ./test_support/register.mjs verify_teams_reaudit4.ts
 */
import fs from "fs";
import teamRouter from "./server/routes/team.routes.ts";
import { fakeDb } from "./test_support/fakeFirestore.ts";
import { OWNER_EMAIL } from "./src/lib/access.ts";
import { legacyNameRecordsExist, LEGACY_SCAN_PAGE } from "./server/services/hospitalTeamMatch.ts";

let passed = 0, failed = 0, sPassed = 0, sFailed = 0;
const ok = (c: boolean, n: string, extra = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${c || !extra ? "" : "  — " + extra}`); c ? passed++ : failed++; };
const sok = (c: boolean, n: string) => { console.log(`${c ? "PASS" : "FAIL"}  [static] ${n}`); c ? sPassed++ : sFailed++; };

function handlerOf(path: string, method = "post") {
  const l = (teamRouter as any).stack.find((x: any) => x.route?.path === path && x.route.methods[method]);
  if (!l) throw new Error(`no route ${method} ${path}`);
  return l.route.stack[l.route.stack.length - 1].handle;
}
async function call(path: string, uid: string, body: any = {}, user?: any, method = "post") {
  const out: any = { status: 200, body: undefined };
  const res: any = { status(n: number) { out.status = n; return res; }, json(b: any) { out.body = b; return res; }, setHeader() {} };
  await handlerOf(path, method)({ body, params: {}, query: {}, headers: {}, user: user || { uid, email: `${uid}@test.local`, email_verified: true, name: uid } }, res);
  return out;
}
const T = "team_alpha";
const member = (uid: string, extra: any = {}) => ({ id: uid, uid, email: `${uid}@test.local`, name: uid, teamId: T, hospitalId: T, hospitalName: "Alpha Hospital", teamName: "Alpha ER", status: "active", membershipVerified: true, role: "Consultant", isTeamAdmin: false, teamRole: "member", ...extra });
const admin = (uid: string, extra: any = {}) => member(uid, { isTeamAdmin: true, teamRole: "admin", ...extra });
function reset(capacity = 40) {
  fakeDb.store.clear(); fakeDb.failWrites(null);
  fakeDb.seed(`teams/${T}`, { id: T, teamName: "Alpha ER", hospitalName: "Alpha Hospital", hospitalNameKey: "alpha-hospital", department: "Emergency Medicine", erPhysicalBedCapacity: capacity, settingsRevision: 1 });
  fakeDb.seed(`hospital_shifts/${T}`, { id: T, hospitalId: T, hospital: "Alpha Hospital", erPhysicalBedCapacity: capacity, shifts: [] });
  fakeDb.seed("team_members/adminA", admin("adminA"));
}

async function main() {
  console.log("── A07 · full legacy scan (P0) ──");
  fakeDb.store.clear();
  const N = LEGACY_SCAN_PAGE + 40;
  for (let i = 0; i < N; i++) fakeDb.seed(`cases/a${String(i).padStart(5, "0")}`, { hospital: "General Hospital", workspaceType: "hospital", hospitalId: "tA" });
  ok(await legacyNameRecordsExist(fakeDb as any, ["General Hospital"]) === false, `A07. ${N} modern cases only → no legacy records`);
  fakeDb.seed("cases/zz-legacy", { hospital: "General Hospital", status: "Active" }); // sorts after every modern one
  ok(await legacyNameRecordsExist(fakeDb as any, ["General Hospital"]) === true, `A07. one old case hidden behind ${N} modern ones is FOUND (old check read only 25)`);
  fakeDb.store.clear();
  fakeDb.seed("quick_paste_patients/q1", { hospital: "Name 24" });
  ok(await legacyNameRecordsExist(fakeDb as any, Array.from({ length: 25 }, (_, i) => `Name ${i}`)) === true, "A07. the 25th name is checked (no cap on names)");
  const brokenDb: any = { collection: () => ({ where: () => ({ orderBy: () => ({ limit: () => ({ get: async () => { throw new Error("index missing"); } }) }) }) }) };
  ok(await legacyNameRecordsExist(brokenDb, ["General Hospital"]) === true, "A07. a failed lookup counts as 'records exist' (fails closed)");

  console.log("── A07 · privacy check is concurrency-safe in create-team ──");
  const seedRace = () => {
    fakeDb.store.clear();
    fakeDb.seed("users/drThrissur", { name: "T", workplaceName: "General Hospital", district: "Thrissur" });
    fakeDb.seed("users/drKollam", { name: "K", workplaceName: "General Hospital", district: "Kollam" });
  };
  seedRace();
  fakeDb.seed("cases/legacy1", { hospital: "General Hospital", status: "Active", bedNo: "3" });
  const body = (uid: string) => ({ teamName: `${uid} ER`, hospitalName: "General Hospital", department: "Emergency Medicine" });
  const [r1, r2] = await Promise.all([call("/create-team", "drThrissur", body("drThrissur")), call("/create-team", "drKollam", body("drKollam"))]);
  const codes = [r1, r2].map((r) => r.status).sort().join(",");
  const created = ["drThrissur", "drKollam"].filter((u) => fakeDb.read(`team_members/${u}`)?.status === "active");
  ok(codes === "200,409" && created.length === 1 && [r1, r2].some((r) => r.body?.code === "LEGACY_RECORDS_REVIEW"), "A07. two same-name hospitals creating AT THE SAME MOMENT with an old record present → only one team; the other is refused", `${codes} ${JSON.stringify([r1.body, r2.body])}`);
  seedRace();
  const [s1, s2] = await Promise.all([call("/create-team", "drThrissur", body("drThrissur")), call("/create-team", "drKollam", body("drKollam"))]);
  ok(s1.status === 200 && s2.status === 200, "A07. without old records both districts can still create their teams", `${s1.status}/${s2.status} ${JSON.stringify([s1.body, s2.body])}`);

  console.log("── A01 · Team Admin power needs an APPROVED membership ──");
  reset();
  fakeDb.seed("team_members/unapproved", admin("unapproved", { membershipVerified: false }));
  let r = await call("/update-team", "unapproved", { teamId: T, teamName: "Taken over" });
  ok(r.status >= 400 && fakeDb.read(`teams/${T}`)?.teamName === "Alpha ER", "A01. unapproved admin flag cannot change team settings", `${r.status}`);
  r = await call("/bed-capacity", "unapproved", { capacity: 10 });
  ok(r.status >= 400 && fakeDb.read(`hospital_shifts/${T}`)?.erPhysicalBedCapacity === 40, "A01. …nor bed capacity", `${r.status}`);
  const jr = await call("/request-join", "joiner", { hospitalId: T, role: "resident" });
  ok(jr.status === 200 && fakeDb.read("team_members/joiner")?.status === "pending_approval", "A01. (setup) a real join request is pending", JSON.stringify(jr.body));
  r = await call("/approve-member", "unapproved", { memberId: "joiner", hospitalId: T });
  ok(r.status >= 400 && fakeDb.read("team_members/joiner")?.status === "pending_approval", "A01. …nor approve a join request", `${r.status}`);
  r = await call("/approve-member", "adminA", { memberId: "joiner", hospitalId: T });
  ok(r.status === 200 && fakeDb.read("team_members/joiner")?.membershipVerified === true, "A01. (control) the approved admin CAN approve with the same request", `${r.status} ${JSON.stringify(r.body)}`);
  r = await call("/set-team-admin", "unapproved", { memberId: "adminA", isTeamAdmin: false });
  ok(r.status >= 400 && fakeDb.read("team_members/adminA")?.isTeamAdmin === true, "A01. …nor remove another admin", `${r.status}`);
  fakeDb.seed("roleChangeRequests/rq1", { requestedBy: "adminA", status: "pending", teamId: T, requestedRole: "hod" });
  r = await call("/role-requests/decide", "unapproved", { requestId: "rq1", decision: "approve" });
  ok(r.status >= 400 && fakeDb.read("roleChangeRequests/rq1")?.status === "pending", "A01. …nor decide a role request", `${r.status}`);
  r = await call("/role-requests", "unapproved", {}, undefined, "get");
  ok(r.body?.canReview === false, "A01. …and is not shown requests to review");
  r = await call("/update-team", "adminA", { teamId: T, teamName: "Alpha Emergency" });
  ok(r.status === 200, "A01. an approved Team Admin still can");

  console.log("── A19 · role requests need one clear team ──");
  reset();
  fakeDb.seed("team_members/split", member("split", { hospitalId: "team_other" }));
  r = await call("/role-requests/create", "split", { requestedRole: "hod", reason: "I am the head of department here." });
  ok(r.status === 409 && r.body?.code === "TEAM_ID_CONFLICT" && ![...fakeDb.store.keys()].some((k) => k.startsWith("roleChangeRequests/")), "A19. conflicting teamId / hospitalId → request refused, nothing saved", JSON.stringify(r.body));
  fakeDb.seed("team_members/noteam", { id: "noteam", uid: "noteam", status: "active", membershipVerified: true, role: "Consultant" });
  r = await call("/role-requests/create", "noteam", { requestedRole: "hod", reason: "I am the head of department here." });
  ok(r.status === 409, "A19. no team id at all → refused");
  fakeDb.seed("roleChangeRequests/old", { requestedBy: "noteam", status: "pending", teamId: "", requestedRole: "hod" });
  r = await call("/role-requests/decide", "owner", { requestId: "old", decision: "approve" }, { uid: "owner", email: OWNER_EMAIL, email_verified: true });
  ok(r.status >= 400 && fakeDb.read("roleChangeRequests/old")?.status === "pending" && fakeDb.read("team_members/noteam")?.role === "Consultant", "A19. an old request with an EMPTY team id cannot be approved (even by the platform admin)", `${r.status}`);
  fakeDb.seed("team_members/doc", member("doc"));
  r = await call("/role-requests/create", "doc", { requestedRole: "hod", reason: "I am the head of department here." });
  const reqId = r.body?.id;
  ok(r.status === 200 && fakeDb.read(`roleChangeRequests/${reqId}`)?.teamId === T, "A19. a clean member's request still works, with its team id");
  r = await call("/role-requests/decide", "adminA", { requestId: reqId, decision: "reject" });
  ok(r.status === 200 && fakeDb.read(`roleChangeRequests/${reqId}`)?.status === "rejected", "A19. …and its own Team Admin can decide it");

  console.log("── A21 · no silent cap on legacy aliases ──");
  reset(40);
  const aliases = Array.from({ length: 25 }, (_, i) => `Alpha old name ${i + 1}`);
  fakeDb.seed("team_members/adminA", admin("adminA", { legacyHospitalNames: aliases }));
  fakeDb.seed("cases/old25", { id: "old25", bedNo: "38", status: "Active", hospital: aliases[24] });
  r = await call("/bed-capacity", "adminA", { capacity: 30 });
  ok(r.status === 409 && /38/.test(r.body?.error || ""), "A21. case under the 25th legacy alias still protects bed 38 (old code stopped at 20)", JSON.stringify(r.body));
  reset(40);
  fakeDb.seed("team_members/byTeamId", member("byTeamId", { hospitalId: "", legacyHospitalNames: ["Alpha older"] }));
  fakeDb.seed("cases/oldT", { id: "oldT", bedNo: "37", status: "Active", hospital: "Alpha older" });
  r = await call("/bed-capacity", "adminA", { capacity: 30 });
  ok(r.status === 409 && /37/.test(r.body?.error || ""), "A21. alias of a member linked only by teamId is counted too", JSON.stringify(r.body));

  console.log("── A22 · copies built from one consistent read ──");
  reset();
  fakeDb.seed("team_members/doc", member("doc"));
  fakeDb.seed("users/doc", { name: "doc" });
  const realTx = fakeDb.runTransaction.bind(fakeDb);
  let calls = 0;
  (fakeDb as any).runTransaction = async (fn: any) => {
    calls++;
    if (calls === 2) {
      // a newer save (name AND capacity) lands after this save's own transaction, before the member copy
      fakeDb.seed(`teams/${T}`, { ...fakeDb.read(`teams/${T}`), teamName: "Newer", settingsRevision: 9 });
      fakeDb.seed(`hospital_shifts/${T}`, { ...fakeDb.read(`hospital_shifts/${T}`), erPhysicalBedCapacity: 44 });
    }
    return realTx(fn);
  };
  r = await call("/update-team", "adminA", { teamId: T, teamName: "Older" });
  (fakeDb as any).runTransaction = realTx;
  const u = fakeDb.read("users/doc") || {};
  ok(r.status === 200 && u.teamName === "Newer" && u.erPhysicalBedCapacity === 44 && u.teamSettingsRevision === 9 && fakeDb.read("team_members/doc")?.teamSettingsRevision === 9,
    "A22. name, capacity and revision on the copy all come from the same (newest) settings", JSON.stringify(u));

  console.log("── PART B · static ──");
  const src = fs.readFileSync("server/routes/team.routes.ts", "utf8");
  const authorityCalls = (src.match(/hasTeamAdminAuthority\((caller|creator|me|member)\)/g) || []).length;
  sok(/const hasTeamAdminAuthority = \(m: any\) => !!m && isTeamAdmin\(m\) && m\.membershipVerified === true && memberTeamId\(m\) !== ""/.test(src) && authorityCalls >= 13, `A01. every caller-side admin check uses hasTeamAdminAuthority (${authorityCalls} uses)`);
  sok(!/!isTeamAdmin\(caller\)/.test(src) && !/!isTeamAdmin\(creator\)/.test(src), "A01. no caller check left on the bare admin flag");
  sok(/const canOverrideDuty = \(m: any\) => !!m && isActiveStatus\(m\.status\) && m\.membershipVerified === true && memberTeamId\(m\) !== ""/.test(src), "A01. duty board / bed capacity / rota rights need an approved membership");
  const seats = fs.readFileSync("server/services/teamSeats.ts", "utf8");
  sok(/function isAdminMember[\s\S]{0,200}if \(m\.membershipVerified !== true\) return false;/.test(seats), "A01. paying for the team needs an approved admin");
  const rota = fs.readFileSync("server/services/rotaPublish.ts", "utf8");
  sok(/const teamOf = \(m: any\) => \{[\s\S]{0,200}return tid && hid && tid !== hid \? "" :/.test(rota), "A19. rota publishing refuses conflicting team ids");
  sok(!/names\.slice\(0, 20\)/.test(src) && !/\.slice\(0, 20\)/.test(fs.readFileSync("server/services/hospitalTeamMatch.ts", "utf8")), "A21/A07. no 20-name caps left");
  sok(/const ts = await tx\.get\(teamRef\);\s*const ss = await tx\.get\(shiftRef\);/.test(src), "A22. each copy's transaction reads teams AND hospital_shifts");

  console.log(`\n${passed} passed, ${failed} failed  (executed behavioural tests)`);
  console.log(`${sPassed} passed, ${sFailed} failed  (static source checks)`);
  process.exit(failed || sFailed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });