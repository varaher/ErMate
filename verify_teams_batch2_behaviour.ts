/**
 * verify_teams_batch2_behaviour.ts — EXECUTED behavioural tests for Teams Batch 2 (15 Dec 2026).
 *
 * Runs the real route handlers from server/routes/team.routes.ts against an in-memory Firestore
 * (test_support/fakeFirestore.ts) with real optimistic-transaction behaviour. No Firebase, no network.
 *
 * Run:  npx tsx --import ./test_support/register.mjs verify_teams_batch2_behaviour.ts
 * (Static source checks live separately in verify_teams_batch2_2026_12_15.ts.)
 */
import router, { hashInviteToken } from "./server/routes/team.routes.ts";
import { fakeDb } from "./test_support/fakeFirestore.ts";
import { dutyTeamIdFrom } from "./src/lib/dutyTeamId.ts";
import { computeDutyBoard } from "./server/services/dutyBoard.ts";

let passed = 0, failed = 0;
const ok = (c: boolean, n: string, extra = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${c || !extra ? "" : "  — " + extra}`); c ? passed++ : failed++; };

// ── tiny harness ──
const handlers = new Map<string, any>();
for (const layer of (router as any).stack) {
  if (!layer.route) continue;
  const m = Object.keys(layer.route.methods)[0];
  handlers.set(`${m.toUpperCase()} ${layer.route.path}`, layer.route.stack[layer.route.stack.length - 1].handle);
}
type Res = { status: number; body: any };
async function call(route: string, uid: string, body: any = {}, params: any = {}): Promise<Res> {
  const h = handlers.get(route);
  if (!h) throw new Error(`no route ${route}`);
  const out: Res = { status: 200, body: undefined };
  const res: any = { status(n: number) { out.status = n; return res; }, json(b: any) { out.body = b; return res; } };
  const req: any = { body, params, headers: {}, query: {}, user: { uid, email: uid === "platform" ? "varahgrp@gmail.com" : `${uid}@test.local`, email_verified: true, name: uid.toUpperCase() } };
  await h(req, res);
  return out;
}
const T = "team_alpha";
const T2 = "team_beta";
const member = (uid: string, extra: any = {}) => ({
  id: uid, uid, email: `${uid}@test.local`, name: uid.toUpperCase(), teamId: T, hospitalId: T,
  hospitalName: "Alpha Hospital", teamName: "Alpha ER", status: "active", membershipVerified: true,
  role: "Consultant", isTeamAdmin: false, teamRole: "member", ...extra,
});
const admin = (uid: string, extra: any = {}) => member(uid, { isTeamAdmin: true, teamRole: "admin", ...extra });
function reset() {
  fakeDb.store.clear();
  fakeDb.failWrites(null);
  fakeDb.seed(`teams/${T}`, { id: T, teamName: "Alpha ER", hospitalName: "Alpha Hospital", department: "Emergency Medicine" });
  fakeDb.seed(`teams/${T2}`, { id: T2, teamName: "Beta ER", hospitalName: "Beta Hospital", department: "Emergency Medicine" });
}
const notesFor = (uid: string) => fakeDb.list(`user_notifications/${uid}/items`).length;
const audit = (type: string) => fakeDb.list("teamAuditLog").filter((a) => a.data.eventType === type).length;
const teamLinkInvites = (teamId: string) => fakeDb.list("teamInvites").filter((i) => i.data.teamId === teamId && !i.data.invitedEmail);
const live = (xs: { data: any }[]) => xs.filter((x) => !x.data.revoked);

async function main() {
  console.log("── A06 join requests ──");
  // 1. same-team pending retry
  reset();
  fakeDb.seed("team_members/adminA", admin("adminA"));
  let r = await call("POST /request-join", "doc1", { hospitalId: T, role: "resident" });
  const notesAfterFirst = notesFor("adminA");
  const auditAfterFirst = audit("TEAM_JOIN_REQUESTED");
  r = await call("POST /request-join", "doc1", { hospitalId: T, role: "resident" });
  ok(r.status === 200 && r.body?.outcome === "already_pending" && r.body?.teamId === T && r.body?.status === "pending_approval",
    "1. same-team retry → idempotent success with team id + pending status", JSON.stringify(r));
  ok(fakeDb.read("team_members/doc1")?.teamId === T && fakeDb.read("team_members/doc1")?.status === "pending_approval", "1. request record unchanged");
  // 4. no duplicate notification on retry
  ok(notesAfterFirst === 1 && notesFor("adminA") === 1, "4. retry sends no second notification", `${notesAfterFirst}→${notesFor("adminA")}`);
  ok(audit("TEAM_JOIN_REQUESTED") === auditAfterFirst, "4. retry writes no second audit entry");

  // 2 + 3. different-team pending
  fakeDb.seed("team_members/adminB", admin("adminB", { teamId: T2, hospitalId: T2, hospitalName: "Beta Hospital", teamName: "Beta ER" }));
  r = await call("POST /request-join", "doc1", { hospitalId: T2, role: "resident" });
  ok(r.status === 409 && r.body?.code === "PENDING_OTHER" && r.body?.otherTeam === "Alpha ER", "2. pending for another team → 409 PENDING_OTHER with that team", JSON.stringify(r));
  ok(fakeDb.read("team_members/doc1")?.teamId === T, "2. existing request untouched");
  ok(notesFor("adminB") === 0, "3. the unrelated team's admin is not notified");

  // active member cannot request
  fakeDb.seed("team_members/doc2", member("doc2"));
  r = await call("POST /request-join", "doc2", { hospitalId: T2 });
  ok(r.status === 400 && /active verified hospital membership/i.test(r.body?.error || ""), "A06: an active member is refused");

  console.log("── A03/A04/A05 invitation lifecycle ──");
  // 5. concurrent reusable link creation
  reset();
  fakeDb.seed("team_members/adminA", admin("adminA"));
  fakeDb.seed("team_members/adminC", admin("adminC"));
  const [c1, c2] = await Promise.all([call("POST /create-invite", "adminA", {}), call("POST /create-invite", "adminC", {})]);
  ok(c1.status === 200 && c2.status === 200 && c1.body.token && c1.body.token === c2.body.token, "5. two admins at once get the SAME link", `${c1.body?.token} vs ${c2.body?.token}`);
  ok(teamLinkInvites(T).length === 1 && fakeDb.read(`team_invite_links/${T}`)?.token === c1.body.token, "5. exactly one team link exists and it is the recorded one");
  ok(audit("TEAM_INVITE_CREATED") === 1, "5. one creation audit entry");

  // 6. concurrent regeneration
  const [g1, g2] = await Promise.all([call("POST /regenerate-invite", "adminA", {}), call("POST /regenerate-invite", "adminC", {})]);
  const liveLinks = live(teamLinkInvites(T));
  const currentHash = fakeDb.read(`teams/${T}`)?.activeInviteTokenHash;
  ok(g1.status === 200 && g2.status === 200 && liveLinks.length === 1, "6. two regenerations at once leave ONE working link", `live=${liveLinks.length}`);
  ok(liveLinks[0]?.id === currentHash && fakeDb.read(`team_invite_links/${T}`)?.tokenHash === currentHash, "6. that link is the current one everywhere");

  // 7. personal invitation revocation leaves the team link alone
  const teamTokenBefore = fakeDb.read(`team_invite_links/${T}`)?.token;
  const p1 = await call("POST /create-invite", "adminA", { invitedEmail: "newdoc@test.local" });
  ok(p1.status === 200 && p1.body.expiresAt && p1.body.token !== teamTokenBefore, "7. personal invite made (7-day expiry, separate token)");
  const rv = await call("POST /revoke-invite", "adminA", { token: p1.body.token });
  ok(rv.status === 200, "7. personal invite revoked");
  ok(fakeDb.read(`teams/${T}`)?.activeInviteTokenHash === currentHash && fakeDb.read(`team_invite_links/${T}`)?.token === teamTokenBefore && !fakeDb.read(`teams/${T}`)?.inviteLinkRevokedAt,
    "7. team link still current after revoking a personal invite");
  const again = await call("POST /create-invite", "adminA", { noCreateAfterRevoke: true });
  ok(again.body?.token === teamTokenBefore, "7. Team screen still gets the same team link");

  // 8. revoking an older link after regeneration never clears the newer current link
  reset();
  fakeDb.seed("team_members/adminA", admin("adminA"));
  const l1 = await call("POST /create-invite", "adminA", {});
  const l2 = await call("POST /regenerate-invite", "adminA", {});
  const rvOld = await call("POST /revoke-invite", "adminA", { token: l1.body.token });
  ok(rvOld.status === 200 && fakeDb.read(`teams/${T}`)?.activeInviteTokenHash === hashInviteToken(l2.body.token) && fakeDb.read(`team_invite_links/${T}`)?.token === l2.body.token,
    "8. revoking the old link leaves the new link current");

  // 9. superseded links are refused (preview + accept), including a leftover that was never revoked
  fakeDb.seed("team_members/joiner", undefined as any); fakeDb.store.delete("team_members/joiner");
  let acc = await call("POST /accept-invite", "joiner", { token: l1.body.token });
  ok(acc.status >= 400, "9. replaced link (revoked) cannot be used", JSON.stringify(acc.body));
  const leftover = "inv_leftover_race_token";
  fakeDb.seed(`teamInvites/${hashInviteToken(leftover)}`, { id: hashInviteToken(leftover), tokenHash: hashInviteToken(leftover), teamId: T, hospitalId: T, hospitalName: "Alpha Hospital", teamName: "Alpha ER", role: "resident", invitedEmail: null, maxUses: null, usedCount: 0, revoked: false, expiresAt: null, createdByUid: "adminA", createdByPlatformAdmin: false });
  const pv = await call("GET /invite-preview/:token", "joiner", {}, { token: leftover });
  ok(pv.status === 400 && /replaced by a newer one/.test(pv.body?.error || ""), "9. preview refuses a superseded (never revoked) link", JSON.stringify(pv.body));
  acc = await call("POST /accept-invite", "joiner", { token: leftover });
  ok(acc.status >= 400 && /replaced by a newer one/.test(acc.body?.error || "") && !fakeDb.read("team_members/joiner"), "9. accept refuses a superseded link; no membership written", JSON.stringify(acc.body));
  acc = await call("POST /accept-invite", "joiner", { token: l2.body.token });
  ok(acc.status === 200 && fakeDb.read("team_members/joiner")?.status === "pending_approval", "9. the current link still works (admin approval still required)", JSON.stringify(acc.body));
  // legacy 6-hour link still works only while no newer link exists
  reset();
  fakeDb.seed("team_members/adminA", admin("adminA"));
  const legacy = "inv_legacy_6h";
  fakeDb.seed(`teamInvites/${hashInviteToken(legacy)}`, { id: hashInviteToken(legacy), tokenHash: hashInviteToken(legacy), teamId: T, hospitalId: T, teamName: "Alpha ER", hospitalName: "Alpha Hospital", role: "resident", invitedEmail: null, maxUses: 10, usedCount: 0, revoked: false, expiresAt: new Date(Date.now() + 3 * 3600_000).toISOString(), createdByUid: "adminA", createdByPlatformAdmin: false });
  fakeDb.seed(`teams/${T}`, { ...fakeDb.read(`teams/${T}`), activeInviteTokenHash: hashInviteToken(legacy) });
  acc = await call("POST /accept-invite", "legacyDoc", { token: legacy });
  ok(acc.status === 200, "9. legacy time-limited link that is still current keeps working", JSON.stringify(acc.body));

  // no automatic new link after an explicit revoke
  reset();
  fakeDb.seed("team_members/adminA", admin("adminA"));
  const k1 = await call("POST /create-invite", "adminA", {});
  await call("POST /revoke-invite", "adminA", { token: k1.body.token });
  const reopen = await call("POST /create-invite", "adminA", { noCreateAfterRevoke: true });
  ok(reopen.status === 200 && !reopen.body.token && reopen.body.revoked === true && live(teamLinkInvites(T)).length === 0, "Revoke → reopening the Team screen makes NO new link", JSON.stringify(reopen.body));
  const fresh = await call("POST /regenerate-invite", "adminA", {});
  const reopen2 = await call("POST /create-invite", "adminA", { noCreateAfterRevoke: true });
  ok(fresh.status === 200 && reopen2.body.token === fresh.body.token, "\"New link\" makes one, and the Team screen then shows it");

  // 10. failed transaction leaves no partial records
  reset();
  fakeDb.seed("team_members/adminA", admin("adminA"));
  fakeDb.failWrites((p) => p.startsWith("teamAuditLog/"));
  const failed1 = await call("POST /create-invite", "adminA", {});
  fakeDb.failWrites(null);
  ok(failed1.status >= 400 && fakeDb.list("teamInvites").length === 0 && !fakeDb.read(`team_invite_links/${T}`) && !fakeDb.read(`teams/${T}`)?.activeInviteTokenHash,
    "10. audit write fails → no invite, no link record, no team change", JSON.stringify(failed1));

  // permission removed inside the transaction
  reset();
  fakeDb.seed("team_members/adminA", admin("adminA"));
  fakeDb.onceAfterTxRead("team_members/adminA", () => fakeDb.commit([{ kind: "update", path: "team_members/adminA", data: { isTeamAdmin: false, teamRole: "member" } } as any]));
  const lost = await call("POST /create-invite", "adminA", {});
  ok(lost.status === 403 && fakeDb.list("teamInvites").length === 0, "A03: admin rights lost mid-request → refused, nothing written", JSON.stringify(lost));

  console.log("── A08 last verified admin ──");
  // 11. unverified admin is not a replacement
  reset();
  fakeDb.seed("team_members/adminA", admin("adminA"));
  fakeDb.seed("team_members/ghost", admin("ghost", { membershipVerified: false }));
  fakeDb.seed("team_members/docC", member("docC"));
  r = await call("POST /leave", "adminA");
  ok(r.status >= 400 && /sole active Team Admin/.test(r.body?.error || "") && fakeDb.read("team_members/adminA")?.status === "active", "11. unapproved admin not counted → sole admin cannot leave", JSON.stringify(r.body));

  // 12. legacy record found through teamId only
  reset();
  fakeDb.seed("team_members/adminA", admin("adminA"));
  const legacyAdmin = admin("adminL"); delete (legacyAdmin as any).hospitalId;
  fakeDb.seed("team_members/adminL", legacyAdmin);
  fakeDb.seed("team_members/docC", member("docC"));
  r = await call("POST /leave", "adminA");
  ok(r.status === 200 && fakeDb.read("team_members/adminA")?.status === "inactive", "12. admin filed only by teamId is counted → leaving allowed", JSON.stringify(r.body));

  // 13. conflicting hospitalId / teamId fails closed
  reset();
  fakeDb.seed("team_members/adminA", admin("adminA"));
  fakeDb.seed("team_members/adminX", admin("adminX", { hospitalId: T, teamId: "team_other" }));
  fakeDb.seed("team_members/docC", member("docC"));
  r = await call("POST /leave", "adminA");
  ok(r.status >= 400 && fakeDb.read("team_members/adminA")?.status === "active", "13. admin with conflicting team ids not counted → refused", JSON.stringify(r.body));
  r = await call("POST /remove-member", "adminX", { memberId: "adminA" });
  ok(r.status >= 400 && fakeDb.read("team_members/adminA")?.status === "active", "13. conflicting record cannot remove the real admin either", JSON.stringify(r.body));

  // 14. concurrent demotion: the team never ends up with no admin
  reset();
  fakeDb.seed("team_members/adminA", admin("adminA"));
  fakeDb.seed("team_members/adminB", admin("adminB"));
  fakeDb.seed("team_members/docC", member("docC"));
  const [d1, d2] = await Promise.all([
    call("POST /set-team-admin", "adminA", { memberId: "adminB", isTeamAdmin: false }),
    call("POST /set-team-admin", "adminB", { memberId: "adminA", isTeamAdmin: false }),
  ]);
  const admins = ["adminA", "adminB"].filter((u) => fakeDb.read(`team_members/${u}`)?.isTeamAdmin === true);
  ok(admins.length === 1 && [d1.status, d2.status].filter((s) => s === 200).length === 1, "14. two admins demoting each other at once → exactly one succeeds, one admin remains", `${d1.status}/${d2.status} admins=${admins}`);
  // concurrent removal
  reset();
  fakeDb.seed("team_members/adminA", admin("adminA"));
  fakeDb.seed("team_members/adminB", admin("adminB"));
  fakeDb.seed("team_members/docC", member("docC"));
  const [x1, x2] = await Promise.all([
    call("POST /remove-member", "adminA", { memberId: "adminB" }),
    call("POST /remove-member", "adminB", { memberId: "adminA" }),
  ]);
  const activeAdmins = ["adminA", "adminB"].filter((u) => fakeDb.read(`team_members/${u}`)?.status === "active");
  ok(activeAdmins.length === 1, "14. two admins removing each other at once → one admin remains", `${x1.status}/${x2.status} active=${activeAdmins}`);

  // 15. sole member leaves an empty team
  reset();
  fakeDb.seed("team_members/adminA", admin("adminA"));
  r = await call("POST /leave", "adminA");
  ok(r.status === 200 && fakeDb.read("team_members/adminA")?.status === "inactive", "15. the only person in a team can leave it", JSON.stringify(r.body));

  console.log("── A12 duty override ──");
  const overrideBody = { uid: "docC", status: "present", reason: "Covering bay 3", expiresAt: new Date(Date.now() + 2 * 3600_000).toISOString() };
  // 16. failed audit write → no override
  reset();
  fakeDb.seed("team_members/adminA", admin("adminA"));
  fakeDb.seed("team_members/docC", member("docC"));
  fakeDb.failWrites((p) => p.startsWith("teamAuditLog/"));
  r = await call("POST /duty-board/override", "adminA", overrideBody);
  fakeDb.failWrites(null);
  ok(r.status === 500 && fakeDb.list("team_duty_overrides").length === 0, "16. audit write fails → no override saved", JSON.stringify(r));
  r = await call("POST /duty-board/override", "adminA", overrideBody);
  ok(r.status === 200 && fakeDb.list("team_duty_overrides").length === 1 && audit("DUTY_OVERRIDE_SET") === 1, "16. normal override saves override + audit together");
  fakeDb.failWrites((p) => p.startsWith("teamAuditLog/"));
  r = await call("POST /duty-board/override/clear", "adminA", { uid: "docC" });
  fakeDb.failWrites(null);
  ok(r.status === 500 && fakeDb.list("team_duty_overrides").length === 1, "16. clear with failed audit → override kept");

  // 17. permission revoked while setting an override
  reset();
  fakeDb.seed("team_members/adminA", admin("adminA"));
  fakeDb.seed("team_members/docC", member("docC"));
  fakeDb.onceAfterTxRead("team_members/adminA", () => fakeDb.commit([{ kind: "update", path: "team_members/adminA", data: { isTeamAdmin: false, teamRole: "member" } } as any]));
  r = await call("POST /duty-board/override", "adminA", overrideBody);
  ok(r.status === 403 && fakeDb.list("team_duty_overrides").length === 0 && audit("DUTY_OVERRIDE_SET") === 0, "17. rights removed mid-request → refused, nothing written", JSON.stringify(r));
  // override never touches the rota or the doctor's session
  reset();
  fakeDb.seed("team_members/adminA", admin("adminA"));
  fakeDb.seed("team_members/docC", member("docC"));
  fakeDb.seed("rota_shifts/d1", { id: "d1", teamId: T, doctorUid: "docC", status: "active" });
  fakeDb.seed("users/docC/meta/activeDutySession", { status: "active", hospitalId: T });
  await call("POST /duty-board/override", "adminA", overrideBody);
  ok(fakeDb.read("rota_shifts/d1")?.status === "active" && fakeDb.read("users/docC/meta/activeDutySession")?.status === "active", "A12: override leaves rota and duty session unchanged");

  console.log("── A11 check-in team (step 1) ──");
  // 18 / 19
  ok(dutyTeamIdFrom({ status: "active", membershipVerified: true, teamId: T, hospitalId: T }) === T, "18. approved team member → check-in records the team id");
  ok(dutyTeamIdFrom({ status: "Active (Joined)", membershipVerified: true, hospitalId: T }) === T, "18. legacy status spelling still resolves the team");
  ok(dutyTeamIdFrom(null) === "" && dutyTeamIdFrom({ status: "pending_approval", membershipVerified: false, teamId: T }) === ""
    && dutyTeamIdFrom({ status: "active", membershipVerified: false, teamId: T }) === "" && dutyTeamIdFrom({ status: "inactive", membershipVerified: true, teamId: T }) === "",
    "19. individual / pending / unapproved / left → empty hospital id");
  ok(dutyTeamIdFrom({ status: "active", membershipVerified: true, teamId: T, hospitalId: "other" }) === "", "19. conflicting team fields → empty (never guessed)");
  // 20. existing sessions keep working (duty board stays tolerant in Batch 2)
  const now = Date.now();
  const board = computeDutyBoard({
    teamId: T, now,
    members: [{ uid: "old", name: "Old", email: "old@x", designation: "" }, { uid: "new", name: "New", email: "new@x", designation: "" }, { uid: "away", name: "Away", email: "away@x", designation: "" }],
    duties: [],
    sessions: {
      old: { status: "active", start: new Date(now - 3600_000).toISOString(), end: new Date(now + 3600_000).toISOString(), hospitalId: "" } as any,
      new: { status: "active", start: new Date(now - 3600_000).toISOString(), end: new Date(now + 3600_000).toISOString(), hospitalId: T } as any,
      away: { status: "active", start: new Date(now - 3600_000).toISOString(), end: new Date(now + 3600_000).toISOString(), hospitalId: "team_other" } as any,
    },
  });
  const st = (u: string) => board.rows.find((x: any) => x.uid === u)?.status;
  // Batch 3 (15 Dec 2026, A11 step 2): a session without a team id is no longer counted, but it is NOT ended
  // or hidden — the board flags it "not linked" so the doctor can check in again or an admin can mark present.
  const oldRow = board.rows.find((x: any) => x.uid === "old") as any;
  ok(st("new") === "unscheduled_checked_in" && oldRow && oldRow.unlinkedCheckIn === true && st("old") !== "checked_in",
    "20. an existing session without a team id is kept and flagged (not ended, not counted)", `${st("old")}/${st("new")}`);
  ok(st("away") !== "unscheduled_checked_in" && st("away") !== "checked_in", "20. a session for another team is still excluded");

  console.log(`\n${passed} passed, ${failed} failed  (executed behavioural tests)`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });