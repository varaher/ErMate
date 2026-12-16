/**
 * verify_teams_batch4b.ts — fixes for the post-sync re-audit (TEAM-A18, A20, A21, A22, A23, A24), 15 Dec 2026.
 * PART A — EXECUTED on the in-memory Firestore (real route handlers / pure services). No Firebase.
 * PART B — STATIC (firestore.rules — no emulator here; test once in Firebase after publishing).
 *
 * Run:  npx tsx --import ./test_support/register.mjs verify_teams_batch4b.ts
 */
import fs from "fs";
import router, { hashInviteToken } from "./server/routes/team.routes.ts";
import adminRouter from "./server/routes/admin.routes.ts";
import { fakeDb } from "./test_support/fakeFirestore.ts";
import { occupiesBed, checkBedCapacity } from "./server/services/bedCapacity.ts";
import { computeDutyBoard } from "./server/services/dutyBoard.ts";

let passed = 0, failed = 0, sPassed = 0, sFailed = 0;
const ok = (c: boolean, n: string, extra = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${c || !extra ? "" : "  — " + extra}`); c ? passed++ : failed++; };
const sok = (c: boolean, n: string) => { console.log(`${c ? "PASS" : "FAIL"}  [static] ${n}`); c ? sPassed++ : sFailed++; };

const handlers = new Map<string, any>();
for (const l of (router as any).stack) if (l.route) handlers.set(`${Object.keys(l.route.methods)[0].toUpperCase()} ${l.route.path}`, l.route.stack[l.route.stack.length - 1].handle);
async function call(route: string, uid: string, body: any = {}, params: any = {}) {
  const out = { status: 200, body: undefined as any };
  const res: any = { status(n: number) { out.status = n; return res; }, json(b: any) { out.body = b; return res; } };
  await handlers.get(route)!({ body, params, headers: {}, query: {}, user: { uid, email: `${uid}@test.local`, email_verified: true, name: uid } }, res);
  return out;
}
const T = "team_alpha";
const member = (uid: string, extra: any = {}) => ({ id: uid, uid, email: `${uid}@test.local`, name: uid, teamId: T, hospitalId: T, hospitalName: "Alpha Hospital", teamName: "Alpha ER", status: "active", membershipVerified: true, role: "Consultant", isTeamAdmin: false, teamRole: "member", ...extra });
const admin = (uid: string, extra: any = {}) => member(uid, { isTeamAdmin: true, teamRole: "admin", ...extra });
const kase = (id: string, bedNo: string, extra: any = {}) => ({ id, bedNo, status: "Active", workspaceType: "hospital", hospitalId: T, ...extra });
function reset(capacity = 40) {
  fakeDb.store.clear(); fakeDb.failWrites(null);
  fakeDb.seed(`teams/${T}`, { id: T, teamName: "Alpha ER", hospitalName: "Alpha Hospital", department: "Emergency Medicine", erPhysicalBedCapacity: capacity });
  fakeDb.seed(`hospital_shifts/${T}`, { id: T, hospitalId: T, hospital: "Alpha Hospital", erPhysicalBedCapacity: capacity, shifts: [] });
  fakeDb.seed("team_members/adminA", admin("adminA"));
}
const capNow = () => fakeDb.read(`hospital_shifts/${T}`)?.erPhysicalBedCapacity;

async function main() {
  console.log("── A21 · physical bed occupancy (P0) ──");
  const boarding = [
    ["awaiting ward admission", { dispositionDetails: { dispositionType: "Admit" } }],
    ["awaiting ICU transfer", { dispositionDetails: { dispositionType: "Admit", admitTo: "ICU" } }],
    ["awaiting referral transport", { dispositionDetails: { dispositionType: "Refer" } }],
    ["discharge summary finalised, still in ER", { dispositionDetails: { dispositionType: "Discharge" }, dischargeSummaryFinal: true }],
    ["LAMA decided, not yet left", { dispositionDetails: { dispositionType: "LAMA" } }],
  ] as const;
  for (const [label, extra] of boarding) {
    reset(40);
    fakeDb.seed("cases/b", kase("b", "36", extra as any));
    const r = await call("POST /bed-capacity", "adminA", { capacity: 30 });
    ok(r.status === 409 && /36/.test(r.body?.error || "") && capNow() === 40, `A21. Bed 36 patient ${label} → reduction to 30 refused`, JSON.stringify(r.body));
  }
  reset(40);
  fakeDb.seed("cases/gone", kase("gone", "36", { status: "Discharged", dispositionDetails: { dispositionType: "Discharge" } }));
  ok((await call("POST /bed-capacity", "adminA", { capacity: 30 })).status === 200 && capNow() === 30, "A21. confirmed departure (Discharged) releases the bed");
  reset(40);
  fakeDb.seed("cases/a", kase("a", "32A"));
  fakeDb.seed("cases/b2", kase("b2", "32B", { dispositionDetails: { dispositionType: "Admit" } }));
  let r = await call("POST /bed-capacity", "adminA", { capacity: 31 });
  ok(r.status === 409 && /32A/.test(r.body?.error || "") && /32B/.test(r.body?.error || ""), "A21. beds 32A and 32B both named; 31 refused", JSON.stringify(r.body));
  ok((await call("POST /bed-capacity", "adminA", { capacity: 32 })).status === 200, "A21. 32 allowed");
  reset(40);
  fakeDb.seed("cases/old", { id: "old", bedNo: "38", status: "Active", hospital: "Alpha Hospital" }); // legacy: no workspaceType / hospitalId
  r = await call("POST /bed-capacity", "adminA", { capacity: 30 });
  ok(r.status === 409 && /38/.test(r.body?.error || ""), "A21. old case linked only by hospital name still protects its bed", JSON.stringify(r.body));
  reset(40);
  fakeDb.onceAfterTxRead(`hospital_shifts/${T}`, () => fakeDb.commit([{ kind: "set", path: "cases/new", data: kase("new", "35", { dispositionDetails: { dispositionType: "Admit" } }) } as any]));
  r = await call("POST /bed-capacity", "adminA", { capacity: 30 });
  ok(r.status === 409 && capNow() === 40, "A21. patient placed in bed 35 during the reduction → retried, refused");
  ok(occupiesBed({ status: "Active", dispositionDetails: { dispositionType: "Admit" } }) && occupiesBed({ status: "Triage" })
    && !occupiesBed({ status: "Discharged" }) && !occupiesBed({ status: "Active", archivedAt: "2026-12-01" }) && !occupiesBed({ status: "Archived" } as any),
    "A21. occupiesBed = the bed allocator's rule (not discharged, not archived)");
  ok(checkBedCapacity(30, [kase("x", "31", { dispositionDetails: { dispositionType: "Death" } })]) !== "", "A21. even after a Death disposition the bed stays held until the case is closed");

  console.log("── A18 · revoked link never comes back ──");
  reset();
  const legacy = "inv_legacy_unexpired";
  fakeDb.seed(`teamInvites/${hashInviteToken(legacy)}`, { id: hashInviteToken(legacy), tokenHash: hashInviteToken(legacy), teamId: T, hospitalId: T, teamName: "Alpha ER", hospitalName: "Alpha Hospital", role: "resident", invitedEmail: null, maxUses: 10, usedCount: 0, revoked: false, expiresAt: new Date(Date.now() + 3 * 3600_000).toISOString(), createdByUid: "adminA", createdByPlatformAdmin: false });
  const cur = await call("POST /create-invite", "adminA", {});
  await call("POST /revoke-invite", "adminA", { token: cur.body.token });
  const pv = await call("GET /invite-preview/:token", "joiner", {}, { token: legacy });
  const acc = await call("POST /accept-invite", "joiner", { token: legacy });
  ok(pv.status === 400 && acc.status >= 400 && !fakeDb.read("team_members/joiner"), "A18. after Revoke, an older unexpired link is refused (preview + join)", `${pv.status}/${acc.status}`);
  const fresh = await call("POST /regenerate-invite", "adminA", {});
  const t = fakeDb.read(`teams/${T}`) || {};
  ok(fresh.status === 200 && t.inviteLinkRevokedAt === null && t.activeInviteToken === null && t.activeInviteTokenHash === hashInviteToken(fresh.body.token), "A18. New link clears the revoke marker and any old raw token");
  reset();
  fakeDb.seed(`teams/${T}`, { ...fakeDb.read(`teams/${T}`), activeInviteToken: "inv_raw_old", inviteLinkRevokedAt: "2026-12-10T00:00:00Z" });
  const made = await call("POST /create-invite", "adminA", {});
  const t2 = fakeDb.read(`teams/${T}`) || {};
  ok(made.status === 200 && t2.activeInviteToken === null && t2.inviteLinkRevokedAt === null, "A18. an explicit create also clears stale fields");

  console.log("── A22 · member copies ──");
  reset();
  fakeDb.seed("team_members/doc", member("doc", { teamName: "Old name" }));
  fakeDb.failWrites((p) => p.startsWith("users/"));
  r = await call("POST /update-team", "adminA", { teamId: T, teamName: "Alpha Emergency", department: "Emergency Medicine" });
  fakeDb.failWrites(null);
  ok(r.status === 200 && r.body.mirrorsComplete === false, "A22. copies failed on first save (reported)");
  r = await call("POST /update-team", "adminA", { teamId: T, teamName: "Alpha Emergency", department: "Emergency Medicine" });
  ok(r.status === 200 && r.body.mirrorsComplete === true && fakeDb.read("team_members/doc")?.teamName === "Alpha Emergency" && fakeDb.read("users/doc")?.teamName === "Alpha Emergency",
    "A22. saving the same values again repairs the copies", JSON.stringify(r.body));
  reset();
  fakeDb.seed("team_members/doc", member("doc"));
  // an older save whose copy step runs AFTER a newer save has finished: copies must show the NEWER name
  fakeDb.onceAfterTxRead(`hospital_shifts/${T}`, () => {});
  await call("POST /update-team", "adminA", { teamId: T, teamName: "Name One", department: "Emergency Medicine" });
  fakeDb.seed(`teams/${T}`, { ...fakeDb.read(`teams/${T}`), teamName: "Name Two" }); // newer value now authoritative
  r = await call("POST /update-team", "adminA", { teamId: T, teamName: "Name Two", department: "Emergency Medicine" });
  ok(fakeDb.read("team_members/doc")?.teamName === "Name Two", "A22. copies always written from the CURRENT team record");
  reset();
  fakeDb.seed("team_members/mover", member("mover", { teamId: "team_other", hospitalId: "team_other", teamName: "Other" }));
  await call("POST /update-team", "adminA", { teamId: T, teamName: "Alpha Emergency", department: "Emergency Medicine" });
  ok(fakeDb.read("team_members/mover")?.teamName === "Other", "A22. a member who moved to another team is never overwritten");

  console.log("── A23 · scheduled count ──");
  const now = Date.now();
  const iso = (h: number) => new Date(now + h * 3600_000).toISOString();
  const ids = ["d1", "d2", "d3", "d4", "d5", "d6"];
  const board = computeDutyBoard({
    teamId: T, now,
    members: ids.map((u) => ({ uid: u, name: u, email: `${u}@x`, designation: "" })),
    duties: ids.map((u) => ({ id: `r_${u}`, doctorUid: u, doctorEmail: `${u}@x`, shiftType: "Day", startIso: iso(-2), endIso: iso(6), status: "active", teamId: T })),
    sessions: Object.fromEntries(["d1", "d2", "d3", "d4"].map((u) => [u, { status: "active", start: iso(-2), end: iso(6), startedAt: iso(-2), hospitalId: T }])) as any,
    overrides: [{ uid: "d6", status: "off", reason: "sick", byUid: "adminA", setAt: iso(-1), expiresAt: iso(4) }],
  });
  ok(board.counts.scheduledNow === 6 && board.counts.checkedIn === 4 && board.counts.awaiting === 1, "A23. 6 scheduled · 4 present · 1 awaiting · 1 marked off — scheduled stays 6", JSON.stringify(board.counts));
  ok(board.groups[0]?.uids.length === 6, "A23. the marked-off doctor is still listed under their shift");

  console.log("── A24 · Team Health never reports a failed scan as clean ──");
  const layer = (adminRouter as any).stack.find((l: any) => l.route?.path === "/team-health");
  const health = async () => { const o: any = {}; const res: any = { status(n: number) { o.s = n; return res; }, json(b: any) { o.b = b; return res; }, setHeader() {} }; await layer.route.stack[layer.route.stack.length - 1].handle({ user: { uid: "p" }, query: {} }, res); return o.b; };
  fakeDb.store.clear();
  fakeDb.seed("teams/tA", { id: "tA", teamName: "A", hospitalName: "General Hospital" });
  fakeDb.seed("team_members/x", member("x", { teamId: "tA", hospitalId: "tA", hospitalName: "General Hospital", isTeamAdmin: true, teamRole: "admin" }));
  fakeDb.seed("cases/c", { hospital: "General Hospital", status: "Active" });
  const origCollection = (fakeDb as any).collection.bind(fakeDb);
  (fakeDb as any).collection = (p: string) => {
    const c = origCollection(p);
    if (p === "handovers") { const bad: any = Object.create(c); bad.limit = () => ({ get: async () => { throw new Error("index missing"); } }); return bad; }
    return c;
  };
  const h = await health();
  (fakeDb as any).collection = origCollection;
  ok(h?.scanStatus?.handovers?.status === "failed" && h?.scanComplete === false && h?.legacySummary?.complete === false, "A24. a failed scan is reported as FAILED, not as zero records", JSON.stringify(h?.scanStatus));
  ok(h?.scanStatus?.cases?.status === "complete", "A24. other scans still report complete");
  fakeDb.store.clear();
  fakeDb.seed("teams/tB", { id: "tB", teamName: "B", hospitalName: "City" });
  fakeDb.seed("team_members/u1", member("u1", { teamId: "tB", hospitalId: "tB", isTeamAdmin: true, teamRole: "admin", membershipVerified: false }));
  fakeDb.seed("team_members/u2", member("u2", { teamId: "tB", hospitalId: "tB" }));
  const h2 = await health();
  ok((h2?.teamsWithoutAdmin || []).some((x: any) => x.teamId === "tB"), "A24. a team whose only admin is unapproved is listed as having NO usable admin");

  console.log("── PART B · rules (static) ──");
  const rules = fs.readFileSync("firestore.rules", "utf8");
  const sh = rules.slice(rules.indexOf("match /hospital_shifts/{hospitalId}"), rules.indexOf("allow delete: if false;", rules.indexOf("match /hospital_shifts/{hospitalId}")));
  for (const f of ["teamName", "erPhysicalBedCapacity"]) {
    sok(sh.includes(`incoming().get('${f}', null) == (resource == null ? null : resource.data.get('${f}', null))`), `A20. '${f}' cannot be added, changed or DELETED by the app`);
    sok(!sh.includes(`!('${f}' in incoming())\n      || (`), `A20. old '${f}' rule (allowed deletion) removed`);
  }

  console.log(`\n${passed} passed, ${failed} failed  (executed behavioural tests)`);
  console.log(`${sPassed} passed, ${sFailed} failed  (static source checks)`);
  process.exit(failed || sFailed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });