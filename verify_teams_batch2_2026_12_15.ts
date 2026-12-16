/**
 * verify_teams_batch2_2026_12_15.ts — Teams Batch 2 (15 Dec 2026).
 * TEAM-A03 invite transactions · A04 personal revoke leaves team link · A05 no partial invite write
 * A06 request-join never fakes "sent" · A08 one verified last-admin count · A11 step 1 check-in team
 * A12 duty override + audit atomic. STATIC source checks only; no live Firestore.
 * The EXECUTED behavioural tests are in verify_teams_batch2_behaviour.ts.
 */
import fs from "fs";

let passed = 0, failed = 0;
const ok = (c: boolean, n: string) => { console.log(`${c ? "PASS" : "FAIL"}  ${n}`); c ? passed++ : failed++; };
const routes = fs.readFileSync("server/routes/team.routes.ts", "utf8");
const app = fs.readFileSync("src/App.tsx", "utf8");
const section = (src: string, start: string, end: string) => {
  const a = src.indexOf(start); const b = src.indexOf(end, a + 1);
  return a >= 0 && b > a ? src.slice(a, b) : "";
};

// A03 / A05 create-invite
const ci = section(routes, 'router.post("/create-invite"', "// ── POST /revoke-invite");
ok(/await db\.runTransaction\(async \(tx\) =>/.test(ci), "A03: create-invite runs in one transaction");
ok(/tx\.get\(linkRef\)/.test(ci) && /inviteIsUsable\(exSnap\.data\(\)\)/.test(ci), "A03: current link read inside the transaction");
ok(!/db\.batch\(\)/.test(ci) && !/Batch commit fallback/.test(ci), "A05: no batch + partial-write fallback");
ok(/tx\.set\(auditRef/.test(ci), "A05: audit entry written with the invite");
ok(!/currentTeamLinkToken/.test(routes), "A03: old non-transactional link lookup removed");

// A04 / A03 revoke
const rv = section(routes, 'router.post("/revoke-invite"', "// ── POST /regenerate-invite");
ok(/db\.runTransaction/.test(rv), "A03: revoke runs in one transaction");
ok(/const isCurrentTeamLink =/.test(rv) && /if \(teamRef && isCurrentTeamLink\)/.test(rv), "A04: team link record cleared only when this is the team link");
ok(!/\.catch\(\(\) => \{\}\)/.test(rv), "A04: no silently ignored writes in revoke");

// A03 regenerate
const rg = section(routes, 'router.post("/regenerate-invite"', "// ── POST /accept-invite");
ok(/db\.runTransaction/.test(rg) && /tx\.get\(teamRef\)/.test(rg) && /tx\.get\(linkRef\)/.test(rg), "A03: regenerate reads team + link inside the transaction");
ok(/tx\.update\(oldRefs\[i\]/.test(rg) && !/db\.batch\(\)/.test(rg), "A03: old links revoked in the same transaction");

// A06 request-join
const rj = section(routes, 'router.post("/request-join"', "// ── POST /cancel-request");
ok(/alreadyPendingHere = true;/.test(rj) && /memberTeamId\(current\) === requestedHospitalId/.test(rj), "A06: waiting for the same team → no new write");
ok(/code: "PENDING_OTHER", otherTeam/.test(rj), "A06: waiting for another team → PENDING_OTHER");
ok(/if \(alreadyPendingHere\) \{\s*return res\.json/.test(rj), "A06: no admin notification when nothing was sent");
ok(/res\.status\(code \? 409 : 400\)/.test(rj), "A06: conflict answered with 409");

// A08 last-admin
ok(/async function countOtherVerifiedInTx/.test(routes), "A08: one shared verified-admin count");
const helper = section(routes, "async function countOtherVerifiedInTx", "async function assertAnotherAdminInTx");
ok(/m\?\.membershipVerified !== true/.test(helper) && /where\("teamId", "==", teamId\)/.test(helper) && /where\("hospitalId", "==", teamId\)/.test(helper), "A08: counts only approved members, by hospitalId and teamId");
const rm = section(routes, 'router.post("/remove-member"', 'router.post("/leave"');
ok(/countOtherVerifiedInTx\(tx, memberTeamId\(target\), targetUid\)/.test(rm), "A08: remove-member uses the shared count");
const lv = section(routes, 'router.post("/leave"', "router.post(\"/approve-hod-claim\"");
ok(/countOtherVerifiedInTx\(tx, memberTeamId\(me\), uid\)/.test(lv) && /otherActive > 0 && otherAdmins === 0/.test(lv), "A08: leave uses the shared count; a sole member can still leave");

// A11 step 1
const sd = section(app, "const handleStartDutySession", "const handleEndDutySession");
ok(/const dutyTeamId = dutyTeamIdFrom\(selfMembership\);/.test(sd) && /hospitalId: dutyTeamId/.test(sd), "A11: check-in tagged with the approved team id (dutyTeamIdFrom)");
ok(!/hospitalId: \(profile as any\)\?\.hospitalId/.test(sd), "A11: profile copy no longer used for check-in");

// A12 duty override
const ov = section(routes, 'router.post("/duty-board/override"', "Part 2B — saved notifications");
ok((ov.match(/db\.runTransaction/g) || []).length === 2, "A12: set and clear each run in one transaction");
ok(/tx\.set\(auditRef, \{ eventType: "DUTY_OVERRIDE_SET"/.test(ov) && /tx\.set\(auditRef, \{ eventType: "DUTY_OVERRIDE_CLEARED"/.test(ov), "A12: audit entry written in the same transaction");
ok((ov.match(/canOverrideDuty\(me\)/g) || []).length === 2 && !/dutyBoardCaller\(uid\)/.test(ov), "A12: permission re-checked inside the transaction");

// Gap fixes (brief of 15 Dec 2026)
ok(["create invites", "revoke invites", "make a new invite link"].every((a) => routes.includes(`await assertTeamAdminOfInTx(tx, uid, `) && new RegExp(`assertTeamAdminOfInTx\\(tx, uid, [a-zA-Z]+, isAdmin, "${a}"\\)`).test(routes)), "A03: admin permission re-checked inside create, regenerate and revoke transactions");
ok(/function teamLinkIsCurrent\(/.test(routes) && (routes.match(/teamLinkIsCurrent\(/g) || []).length >= 4, "A03: preview, accept and reuse all require the CURRENT team link");
ok(/noCreateAfterRevoke === true && team\?\.inviteLinkRevokedAt/.test(ci), "A03: no automatic new link after an explicit revoke");
ok(/inviteLinkRevokedAt: null/.test(rg), "A03: New link clears the revoke marker");
ok(/\(hid && tid && hid !== tid\) \|\| memberTeamId\(m\) !== teamId/.test(helper), "A08: conflicting team ids fail closed");
ok(/outcome: "already_pending", status: "pending_approval", teamId: requestedHospitalId/.test(rj), "A06: idempotent reply carries team id + status");
const board = fs.readFileSync("src/components/TeamRosterBoard.tsx", "utf8");
ok(/handleGenerateInvite\(\{ noCreateAfterRevoke: true \}\)/.test(board), "A03 app: opening the Team screen never re-creates a revoked link");
ok(fs.existsSync("src/lib/dutyTeamId.ts"), "A11: dutyTeamIdFrom helper exists");

console.log(`\n${passed} passed, ${failed} failed  (static source checks)`);
process.exit(failed ? 1 : 0);