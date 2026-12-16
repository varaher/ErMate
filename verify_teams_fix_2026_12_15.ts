/**
 * verify_teams_fix_2026_12_15.ts — Teams correction batch (15 Dec 2026).
 * P0-5 rules teamName · P0-6 Team Settings save · P0-7 bed capacity permission · P0-8 Rota Manager
 * P1-5 unset shift · P1-6 settings form · P1-7 admin-only controls · P1-8 stable invite link (D3)
 * P1-9 join sheet + pasted links · P1-10 leave / hospital finder · P2-1 rota counts.
 * Source checks plus one runtime check (pasted-link cleaning). No live Firestore.
 */
import fs from "fs";
import { cleanInviteToken } from "./src/services/teamInviteService.ts";

let passed = 0, failed = 0;
const ok = (c: boolean, n: string) => { console.log(`${c ? "PASS" : "FAIL"}  ${n}`); c ? passed++ : failed++; };
const read = (p: string) => fs.readFileSync(p, "utf8");

const rules = read("firestore.rules");
const routes = read("server/routes/team.routes.ts");
const board = read("src/components/TeamRosterBoard.tsx");
const app = read("src/App.tsx");
const psv = read("src/components/ProfileSettingsView.tsx");
const svc = read("src/services/teamInviteService.ts");
const join = read("src/components/JoinTeamSheet.tsx");
const finder = read("src/components/HospitalTeamFinder.tsx");

const section = (src: string, start: string, end: string) => {
  const a = src.indexOf(start); const b = src.indexOf(end, a + 1);
  return a >= 0 && b > a ? src.slice(a, b) : "";
};

// ── P0-5 firestore.rules ──
const shiftsRule = section(rules, "match /hospital_shifts/{hospitalId}", "allow delete: if false;");
ok(/'teamName',/.test(shiftsRule), "P0-5 rules: teamName allowed in hospital_shifts");
// TEAM-A20 (15 Dec 2026): stricter form — also blocks deleting the field.
ok(/incoming\(\)\.get\('teamName', null\) == \(resource == null \? null : resource\.data\.get\('teamName', null\)\)/.test(shiftsRule), "P0-5 rules: app can keep but never change or delete teamName");
ok(!/team_invite_links/.test(rules), "D3 rules: team_invite_links has no client rule (server-only)");

// ── P1-5 unset shift ──
ok(!/shift: "Active"/.test(routes), "P1-5 server: no member is created with shift \"Active\"");
ok((routes.match(/shift: ""/g) || []).length >= 2, "P1-5 server: create-team and HOD approval start with shift \"\"");
ok(/const isWorkingShift = \(shiftId: unknown\): boolean/.test(board), "P1-5 app: on duty only for a real working shift");
ok(!/member\.shift && member\.shift !== "off"/.test(board), "P1-5 app: old 'any non-off value = on duty' check removed");

// ── P0-6 update-team ──
const upd = section(routes, 'router.post("/update-team"', "// ── POST /set-team-admin");
// Batch 3 (15 Dec 2026): the caller check moved INSIDE the transaction (assertTeamAdminOfInTx: active,
// approved Team Admin of exactly this team).
ok(/await assertTeamAdminOfInTx\(tx, uid, teamId, isAdmin, "change team settings"\)/.test(upd), "P0-6 server: only verified Team Admins");
ok(/memberTeamId\(m\) !== teamId/.test(routes.slice(routes.indexOf("async function assertTeamAdminOfInTx"), routes.indexOf("async function readActiveTeamCasesInTx"))), "P0-6 server: own team only");
ok(/can't be changed from Team Settings/.test(upd), "P0-6 server: hospital name not changed by Team Admins");
ok(/wantCap < 1 \|\| wantCap > 1000/.test(upd), "P0-6 server: bed capacity 1–1000");
ok(/collection\("team_members"\)\.where\("hospitalId", "==", teamId\)/.test(upd) && /collection\("team_members"\)\.where\("teamId", "==", teamId\)/.test(upd), "P0-6 server: finds members by hospitalId and teamId");
ok(/collection\("users"\)\.doc\((d\.id|memberUid)\)/.test(upd), "P0-6 server: active members' users records updated"); // A22: per-member transaction
ok(/tx\.set\(shiftRef, shiftUpdates, \{ merge: true \}\)/.test(upd) && !/\.catch\(\(\) => \{\}\)/.test(upd.slice(0, upd.indexOf("Copies on each member"))), "P0-6 server: shift settings write is not silently ignored (inside the transaction)");
ok(/updateTeamWorkspace\(teamId, \{ teamName: name, department: dept, erPhysicalBedCapacity: cap \}\)/.test(board), "P0-6 app: Team Settings save calls update-team");
ok(/erPhysicalBedCapacity=\{erPhysicalBedCapacity\}/.test(section(psv, "<TeamRosterBoard", "/>")), "P0-6 app: Team page receives real bed capacity");

// ── P1-6 settings form ──
ok(/if \(settingsDirty\) return;/.test(board), "P1-6 app: settings fill from team record until the admin types");
ok(/max=\{1000\}/.test(board) && !/max=\{200\}/.test(board), "P1-6 app: bed capacity cap 1000");
ok((board.match(/disabled=\{!isUserTeamAdmin\}/g) || []).length >= 4, "P1-6 app: non-admins cannot edit settings");
ok(/Only Team Admins can change these settings\./.test(board), "P1-6 app: non-admins told why");

// ── P0-7 bed capacity permission ──
// Batch 3 (15 Dec 2026): the permission check moved to the server (/api/team/bed-capacity, canOverrideDuty =
// Team Admin / HOD / Rota Manager); the app only calls it.
const bed = section(app, "const handleUpdateErPhysicalBedCapacity", "const handleSaveProfile");
const bedRoute = section(routes, 'router.post("/bed-capacity"', "// ── POST /set-team-admin");
ok(/authenticatedFetch\("\/api\/team\/bed-capacity"/.test(bed) && /!isAdmin && !canOverrideDuty\(me\)/.test(bedRoute) && /isRotaManager === true/.test(routes.slice(routes.indexOf("const canOverrideDuty"), routes.indexOf("const canOverrideDuty") + 200)), "P0-7: Team Admin / HOD / Rota Manager can change bed capacity (server-checked)");
ok(!/!isActive \|\| !isVerified \|\| !isHospitalHod/.test(bed), "P0-7 app: exact-HOD-only check removed");

// ── P0-8 Rota Manager ──
const rm = section(routes, 'router.post("/set-rota-manager"', "// ── POST /verify-team");
ok(/db\.runTransaction/.test(rm), "P0-8 server: one transaction");
ok(/target\.membershipVerified !== true/.test(rm), "P0-8 server: only approved members");
ok(/data-testid="toggle-rota-manager"/.test(board) && /setTeamRotaManagerRole\(member\.id, !isRm\)/.test(board), "P0-8 app: Make / Remove Rota Manager on member cards");
ok(/Rota Manager\n\s*<\/span>/.test(board), "P0-8 app: Rota Manager badge");

// ── P1-7 admin-only controls ──
ok(/Primary Actions — Team Admins only/.test(board), "P1-7 app: overview Add / Invite admins only");
ok(/showAddMemberForm && isUserTeamAdmin && \(/.test(board), "P1-7 app: add-clinician form admins only");
ok(/Canonical Team Invitation Card — Team Admins only/.test(board), "P1-7 app: invite card admins only");
ok(/\{canEditShifts && \(\n\s*<button[\s\S]{0,200}setShowShiftManagerModal\(true\)/.test(board), "P1-7 app: Add / Edit Shifts editors only");
ok(/\{canEditShifts \|\| isSelf \? \(\n\s*<select/.test(board), "P1-7 app: colleagues' shift dropdown editors only");

// ── D3 / P1-8 invite link ──
const ci = section(routes, 'router.post("/create-invite"', "// ── POST /revoke-invite");
ok(/tx\.get\(linkRef\)/.test(ci) && /reused: true/.test(ci), "D3 server: team link reused, not re-made");
ok(/isTeamLink \? null/.test(ci), "D3 server: team link has no time limit");
ok(/PERSONAL_INVITE_HOURS = 168/.test(routes), "D3 server: personal invites 7 days");
const rg = section(routes, 'router.post("/regenerate-invite"', "// ── POST /accept-invite");
ok(/const expiresAt: string \| null = null;/.test(rg) && /TEAM_LINK_COLLECTION/.test(rg), "D3 server: new link stored, no time limit");
const rv = section(routes, 'router.post("/revoke-invite"', "// ── POST /regenerate-invite");
ok(/tx\.delete\(linkRef\)/.test(rv), "D3 server: revoked link is never handed out again");
ok(!/expiresHours = 6/.test(svc) && !/: 10,\n\s*role: params\.role/.test(svc), "D3 app: no 6-hour / 10-use team link request");

// ── P1-9 join ──
ok(/const \[statusError, setStatusError\]/.test(join) && /status === null && !statusError/.test(join), "P1-9 app: no error banner + endless spinner");
const cases: [string, string][] = [
  ["inv_abc123", "inv_abc123"],
  ["https://ermate.in/join/inv_abc123", "inv_abc123"],
  ["https://ermate.in/join/inv_abc123/", "inv_abc123"],
  ["https://ermate.in/join/inv_abc123?utm_source=whatsapp", "inv_abc123"],
  ["  \"https://ermate.in/invite/inv_abc123#top\"  ", "inv_abc123"],
];
for (const [i, o] of cases) ok(cleanInviteToken(i) === o, `P1-9 pasted link cleaned: ${JSON.stringify(i)} → ${o}`);

// ── P1-10 leave / finder ──
ok(!/onLeaveTeam && !isUserHOD/.test(board) && /Yes, leave team/.test(board), "P1-10 app: Team Admins can leave from Settings (inline confirm)");
ok(!/confirm\("Are you sure you want to leave this clinical team\?"\)/.test(board), "P1-10 app: no browser confirm for leaving");
ok(/\}, \[hospitalKey\]\);/.test(finder), "P1-10 app: hospital team finder re-checks when hospital changes");
ok(!/alert\(\s*err\?\.message \|\| "Failed to leave team\."/.test(app), "P1-10 app: leave failure shown in-app, not alert()");

// ── P2-1 counts ──
ok(/All Shifts \(\{joinedMembers\.length\}\)/.test(board), "P2-1 app: rota counts exclude pending requests");

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);