/**
 * verify_teams_batch3_behaviour.ts — Teams Batch 3 (15 Dec 2026).
 * PART A — EXECUTED behavioural tests: real route handlers + pure services on the in-memory Firestore
 *          (test_support/fakeFirestore.ts). No Firebase, no network.
 * PART B — STATIC source checks (rules / app wiring that cannot be executed here), listed separately.
 *
 * Run:  npx tsx --import ./test_support/register.mjs verify_teams_batch3_behaviour.ts
 */
import fs from "fs";
import router from "./server/routes/team.routes.ts";
import { fakeDb } from "./test_support/fakeFirestore.ts";
import { checkBedCapacity, occupiedBeds } from "./server/services/bedCapacity.ts";
import { computeDutyBoard } from "./server/services/dutyBoard.ts";

let passed = 0, failed = 0, sPassed = 0, sFailed = 0;
const ok = (c: boolean, n: string, extra = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${c || !extra ? "" : "  — " + extra}`); c ? passed++ : failed++; };
const sok = (c: boolean, n: string) => { console.log(`${c ? "PASS" : "FAIL"}  [static] ${n}`); c ? sPassed++ : sFailed++; };

const handlers = new Map<string, any>();
for (const layer of (router as any).stack) {
  if (!layer.route) continue;
  handlers.set(`${Object.keys(layer.route.methods)[0].toUpperCase()} ${layer.route.path}`, layer.route.stack[layer.route.stack.length - 1].handle);
}
async function call(route: string, uid: string, body: any = {}): Promise<{ status: number; body: any }> {
  const out = { status: 200, body: undefined as any };
  const res: any = { status(n: number) { out.status = n; return res; }, json(b: any) { out.body = b; return res; } };
  await handlers.get(route)!({ body, params: {}, headers: {}, query: {}, user: { uid, email: `${uid}@test.local`, email_verified: true, name: uid } }, res);
  return out;
}
const T = "team_alpha";
const member = (uid: string, extra: any = {}) => ({ id: uid, uid, email: `${uid}@test.local`, name: uid, teamId: T, hospitalId: T, hospitalName: "Alpha Hospital", teamName: "Alpha ER", status: "active", membershipVerified: true, role: "Consultant", isTeamAdmin: false, teamRole: "member", ...extra });
const admin = (uid: string, extra: any = {}) => member(uid, { isTeamAdmin: true, teamRole: "admin", ...extra });
const kase = (id: string, bedNo: string, extra: any = {}) => ({ id, bedNo, status: "Active", workspaceType: "hospital", hospitalId: T, ...extra });
const audit = (type: string) => fakeDb.list("teamAuditLog").filter((a) => a.data.eventType === type).length;
function reset(capacity = 30) {
  fakeDb.store.clear(); fakeDb.failWrites(null);
  fakeDb.seed(`teams/${T}`, { id: T, teamName: "Alpha ER", hospitalName: "Alpha Hospital", department: "Emergency Medicine", erPhysicalBedCapacity: capacity });
  fakeDb.seed(`hospital_shifts/${T}`, { id: T, hospitalId: T, hospital: "Alpha Hospital", teamName: "Alpha ER", erPhysicalBedCapacity: capacity, shifts: [] });
  fakeDb.seed("team_members/adminA", admin("adminA"));
}
const cap = () => ({ shifts: fakeDb.read(`hospital_shifts/${T}`)?.erPhysicalBedCapacity, team: fakeDb.read(`teams/${T}`)?.erPhysicalBedCapacity });

async function main() {
  console.log("── PART A · bed capacity (A09 / A10) ──");
  reset();
  let r = await call("POST /bed-capacity", "adminA", { capacity: 40 });
  ok(r.status === 200 && cap().shifts === 40 && cap().team === 40 && audit("BED_CAPACITY_CHANGED") === 1, "B1. Team Admin sets 40 → shift settings + team copy + audit together", JSON.stringify(r));
  const a = fakeDb.list("teamAuditLog").find((x) => x.data.eventType === "BED_CAPACITY_CHANGED")?.data;
  ok(a?.from === 30 && a?.to === 40 && a?.actorUid === "adminA", "B1. audit records from → to and who");

  reset();
  fakeDb.seed("team_members/rm", member("rm", { isRotaManager: true, rotaManager: true }));
  fakeDb.seed("team_members/doc", member("doc"));
  fakeDb.seed("team_members/ghost", admin("ghost", { membershipVerified: false }));
  fakeDb.seed("team_members/pend", member("pend", { status: "pending_approval", membershipVerified: false }));
  ok((await call("POST /bed-capacity", "rm", { capacity: 35 })).status === 200 && cap().shifts === 35, "B2. Rota Manager can change capacity");
  const denied = await Promise.all(["doc", "ghost", "pend", "stranger"].map((u) => call("POST /bed-capacity", u, { capacity: 50 })));
  ok(denied.every((x) => x.status === 403) && cap().shifts === 35, "B2. plain member / unapproved admin / pending / non-member refused", denied.map((d) => d.status).join(","));

  reset(40);
  fakeDb.seed("cases/c1", kase("c1", "32B"));
  fakeDb.seed("cases/c2", kase("c2", "12"));
  r = await call("POST /bed-capacity", "adminA", { capacity: 30 });
  ok(r.status === 409 && r.body?.code === "BEDS_IN_USE" && /32B/.test(r.body?.error || "") && cap().shifts === 40, "B3. lowering below an occupied bed (32B) is refused, nothing changes", JSON.stringify(r.body));
  ok((await call("POST /bed-capacity", "adminA", { capacity: 32 })).status === 200 && cap().shifts === 32, "B3. lowering exactly to the highest occupied bed is allowed");

  reset(40);
  fakeDb.seed("cases/d1", kase("d1", "35", { status: "Discharged" }));
  fakeDb.seed("cases/d2", kase("d2", "36", { archivedAt: "2026-12-14T00:00:00Z" }));
  ok((await call("POST /bed-capacity", "adminA", { capacity: 20 })).status === 200, "B4. discharged / archived patients do not block");
  // TEAM-A21 (15 Dec 2026): a disposition decision is not departure — a boarding patient still holds the bed.
  reset(40);
  fakeDb.seed("cases/d3", kase("d3", "37", { dispositionDetails: { dispositionType: "Admit" } }));
  const b4 = await call("POST /bed-capacity", "adminA", { capacity: 30 });
  ok(b4.status === 409 && /37/.test(b4.body?.error || ""), "B4. a dispositioned (Admit, still in ER) patient DOES block", JSON.stringify(b4.body));

  reset(40);
  fakeDb.seed("cases/o1", kase("o1", "38", { hospitalId: "team_other" }));
  ok((await call("POST /bed-capacity", "adminA", { capacity: 20 })).status === 200, "B5. another team's patient does not block");

  reset(40);
  fakeDb.onceAfterTxRead(`hospital_shifts/${T}`, () => fakeDb.commit([{ kind: "set", path: "cases/late", data: kase("late", "25") } as any]));
  r = await call("POST /bed-capacity", "adminA", { capacity: 20 });
  ok(r.status === 409 && cap().shifts === 40 && fakeDb.txAttempts > 0, "B6. patient admitted to bed 25 while lowering to 20 → retried, then refused", JSON.stringify(r.body));

  reset();
  fakeDb.failWrites((p) => p.startsWith("teamAuditLog/"));
  r = await call("POST /bed-capacity", "adminA", { capacity: 45 });
  fakeDb.failWrites(null);
  ok(r.status === 500 && cap().shifts === 30 && cap().team === 30, "B7. audit write fails → capacity unchanged everywhere", JSON.stringify(r));

  reset(40);
  fakeDb.seed("cases/c1", kase("c1", "33"));
  r = await call("POST /update-team", "adminA", { teamId: T, teamName: "Alpha Emergency", department: "Emergency Medicine", erPhysicalBedCapacity: 30 });
  ok(r.status === 409 && fakeDb.read(`teams/${T}`)?.teamName === "Alpha ER" && cap().shifts === 40, "B8. Team Settings with capacity below a patient → whole save refused (name unchanged too)", JSON.stringify(r.body));

  reset();
  fakeDb.seed("team_members/doc", member("doc"));
  fakeDb.seed(`teamInvites/h1`, { id: "h1", tokenHash: "h1", teamId: T, teamName: "Alpha ER", invitedEmail: null });
  fakeDb.seed(`teams/${T}`, { ...fakeDb.read(`teams/${T}`), activeInviteTokenHash: "h1" });
  r = await call("POST /update-team", "adminA", { teamId: T, teamName: "Alpha Emergency", department: "Emergency Medicine", erPhysicalBedCapacity: 36 });
  ok(r.status === 200 && r.body.mirrorsComplete === true && fakeDb.read(`teams/${T}`)?.teamName === "Alpha Emergency" && cap().shifts === 36 && cap().team === 36
    && fakeDb.read("teamInvites/h1")?.teamName === "Alpha Emergency" && audit("TEAM_UPDATED") === 1, "B9. Team Settings: team, shift settings, invite name and audit saved together", JSON.stringify(r.body));
  ok(fakeDb.read("team_members/doc")?.teamName === "Alpha Emergency" && fakeDb.read("users/doc")?.erPhysicalBedCapacity === 36, "B9. member copies refreshed afterwards");

  reset();
  fakeDb.seed("team_members/doc", member("doc"));
  fakeDb.failWrites((p) => p.startsWith("users/"));
  r = await call("POST /update-team", "adminA", { teamId: T, teamName: "Alpha Emergency", department: "Emergency Medicine", erPhysicalBedCapacity: 30 });
  fakeDb.failWrites(null);
  ok(r.status === 200 && r.body.mirrorsComplete === false && fakeDb.read(`teams/${T}`)?.teamName === "Alpha Emergency", "B10. member copies fail → settings still saved, reply says so", JSON.stringify(r.body));

  reset();
  fakeDb.onceAfterTxRead("team_members/adminA", () => fakeDb.commit([{ kind: "update", path: "team_members/adminA", data: { isTeamAdmin: false, teamRole: "member" } } as any]));
  r = await call("POST /update-team", "adminA", { teamId: T, teamName: "Hijack", department: "Emergency Medicine" });
  ok(r.status === 403 && fakeDb.read(`teams/${T}`)?.teamName === "Alpha ER", "B11. admin rights lost mid-save → refused, nothing written", JSON.stringify(r));

  reset();
  r = await call("POST /bed-capacity", "adminA", { capacity: 30 });
  ok(r.status === 200 && r.body.unchanged === true && audit("BED_CAPACITY_CHANGED") === 0, "B12. same capacity → no write, no audit");

  ok(checkBedCapacity(0, []) !== "" && checkBedCapacity(1001, []) !== "" && checkBedCapacity(1.5, []) !== "" && checkBedCapacity(1, []) === "" && checkBedCapacity(1000, []) === "", "B13. capacity must be a whole number 1–1000");
  ok(occupiedBeds([kase("x", "Bed 7a"), kase("y", "11 B"), kase("z", "")]).highest === 11, "B13. bed numbers read the same way MATE reads them (7A, 11B, blank ignored)");
  const nb = await call("POST /bed-capacity", "adminA", { capacity: "abc" });
  ok(nb.status === 400, "B13. non-number refused by the endpoint");

  console.log("── PART A · duty board strict team match (A11 step 2) ──");
  const now = Date.now();
  const iso = (h: number) => new Date(now + h * 3600_000).toISOString();
  const duty = (uid: string) => ({ id: `d_${uid}`, doctorUid: uid, doctorEmail: `${uid}@x`, shiftType: "Day", startIso: iso(-2), endIso: iso(6), status: "active", teamId: T });
  const sess = (hospitalId: string, extra: any = {}) => ({ status: "active", start: iso(-2), end: iso(6), startedAt: iso(-2), hospitalId, ...extra });
  const mem = (u: string) => ({ uid: u, name: u, email: `${u}@x`, designation: "" });
  const board = computeDutyBoard({
    teamId: T, now,
    members: ["tagged", "untagged", "otherteam", "offUntagged", "overridden", "endedUntagged"].map(mem),
    duties: ["tagged", "untagged", "otherteam", "overridden", "endedUntagged"].map(duty),
    sessions: {
      tagged: sess(T) as any,
      untagged: sess("") as any,
      otherteam: sess("team_other") as any,
      offUntagged: sess("") as any,
      overridden: sess("") as any,
      endedUntagged: { status: "ended", start: iso(-2), end: iso(6), startedAt: iso(-2), endedAt: iso(-1), hospitalId: "" } as any,
    },
    overrides: [{ uid: "overridden", status: "present", reason: "on floor", byUid: "adminA", setAt: iso(-1), expiresAt: iso(3) }],
  });
  const row = (u: string) => board.rows.find((x) => x.uid === u)!;
  ok(row("tagged").effective === "checked_in" && !row("tagged").unlinkedCheckIn, "D1. check-in with this team's id → checked in");
  ok(row("untagged").effective === "awaiting" && row("untagged").unlinkedCheckIn === true, "D2. check-in with no team id → NOT checked in, flagged 'not linked'");
  ok(row("otherteam").effective === "awaiting" && !row("otherteam").unlinkedCheckIn, "D4. check-in for another team → not counted, not flagged");
  ok(row("offUntagged").effective === "off" && row("offUntagged").unlinkedCheckIn === true, "D3. off-rota doctor with unlinked check-in is flagged (shown under 'Also')");
  ok(row("overridden").effective === "checked_in" && row("overridden").override?.status === "present", "D5. admin 'present' override still works for an unlinked check-in");
  ok(row("endedUntagged").effective === "awaiting", "D6. an unlinked check-out does not count as checked out");
  ok(board.counts.checkedIn === 2 && board.counts.unlinkedCheckIn === 2, "D2. counts: checked in = tagged + overridden; not linked = 2 (overridden not double-flagged)", JSON.stringify(board.counts));

  reset();
  fakeDb.seed("team_members/doc", member("doc"));
  fakeDb.seed("rota_shifts/r1", { id: "r1", teamId: T, doctorUid: "doc", doctorEmail: "doc@test.local", shiftType: "Day", startIso: iso(-2), endIso: iso(6), status: "active" });
  fakeDb.seed("users/doc/meta/activeDutySession", sess(""));
  r = await call("GET /duty-board", "adminA");
  const dr = r.body?.rows?.find((x: any) => x.uid === "doc");
  ok(r.status === 200 && dr?.effective === "awaiting" && dr?.unlinkedCheckIn === true && r.body.counts.unlinkedCheckIn === 1, "D7. GET /duty-board end to end: unlinked check-in shown, not counted", JSON.stringify(dr));
  fakeDb.seed("users/doc/meta/activeDutySession", sess(T));
  r = await call("GET /duty-board", "adminA");
  ok(r.body?.rows?.find((x: any) => x.uid === "doc")?.effective === "checked_in", "D7. after checking in again (with team id) → checked in");

  console.log("── PART B · static source checks ──");
  const rules = fs.readFileSync("firestore.rules", "utf8");
  const shiftsRule = rules.slice(rules.indexOf("match /hospital_shifts/{hospitalId}"), rules.indexOf("allow delete: if false;", rules.indexOf("match /hospital_shifts/{hospitalId}")));
  // TEAM-A20 (15 Dec 2026): stricter form — also blocks deleting the field.
  sok(/incoming\(\)\.get\('erPhysicalBedCapacity', null\) == \(resource == null \? null : resource\.data\.get\('erPhysicalBedCapacity', null\)\)/.test(shiftsRule), "rules: the app can keep but never change or delete bed capacity in hospital_shifts");
  sok(/incoming\(\)\.get\('teamName', null\) == \(resource == null \? null : resource\.data\.get\('teamName', null\)\)/.test(shiftsRule), "rules: teamName lock (P0-5) still present, deletion blocked too");
  const app = fs.readFileSync("src/App.tsx", "utf8");
  const h = app.slice(app.indexOf("const handleUpdateErPhysicalBedCapacity"), app.indexOf("\n};\n", app.indexOf("const handleUpdateErPhysicalBedCapacity")));
  sok(/authenticatedFetch\("\/api\/team\/bed-capacity"/.test(h) && !/setDoc\(/.test(h), "app: capacity saved only through the server endpoint");
  sok(/const teamOwnsBedCapacity = dutyTeamIdFrom\(selfMembership\) !== "";/.test(app) && /validCapacity !== undefined && !teamOwnsBedCapacity/.test(app), "app: profile save never overrides the team's capacity");
  const more = fs.readFileSync("src/components/MoreView.tsx", "utf8");
  sok(/const canEditFacility = isAdminUser \|\| isCanonicalVerifiedHod \|\| isCanonicalTeamEditor;/.test(more), "MoreView: Team Admin / Rota Manager can edit facility (matches server)");
  sok(/disabled=\{isMembershipActive && !isAdminUser\}/.test(more), "MoreView: profile capacity field read-only in a team");
  const ui = fs.readFileSync("src/components/DutyBoard.tsx", "utf8");
  sok(/data-testid="duty-unlinked-note"/.test(ui) && /r\.unlinkedCheckIn && !r\.override/.test(ui), "duty board UI: unlinked check-ins explained");
  const svc = fs.readFileSync("src/services/dutyBoardService.ts", "utf8");
  sok(/unlinkedCheckIn\?: boolean/.test(svc), "duty board client type tolerates older servers (optional field)");

  console.log(`\n${passed} passed, ${failed} failed  (executed behavioural tests)`);
  console.log(`${sPassed} passed, ${sFailed} failed  (static source checks)`);
  process.exit(failed || sFailed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });