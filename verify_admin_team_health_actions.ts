/**
 * verify_admin_team_health_actions.ts — the admin portal's Team health page can FIX HOD and no-admin rows (8 Dec 2026).
 *   npx tsx verify_admin_team_health_actions.ts
 */
import { readFileSync } from "fs";
let passed = 0, failed = 0;
const t = (name: string, ok: boolean) => { if (ok) { passed++; console.log("PASS " + name); } else { failed++; console.log("FAIL " + name); } };
const admin = readFileSync("server/routes/admin.routes.ts", "utf8");
const team = readFileSync("server/routes/team.routes.ts", "utf8");
const ui = readFileSync("src/admin/sections.tsx", "utf8");

t("admin API forwards update-role and set-team-admin to the same team handlers", /TEAM_ACTIONS = new Set\([^)]*"update-role"[^)]*"set-team-admin"[^)]*\)/.test(admin));
t("every admin route is behind platform-admin verification", /router\.use\(requireAuth, requirePlatformAdminVerified\)/.test(admin));
t("handlers already accept the platform admin and keep their guards", /router\.post\("\/update-role"[\s\S]{0,400}isPlatformAdminReq\(req\)/.test(team) && /router\.post\("\/set-team-admin"[\s\S]{0,400}isPlatformAdminReq\(req\)/.test(team) && team.includes("You cannot change your own role.") && team.includes("assertAnotherAdminInTx"));
t("team-health returns the active members of a team with no admin", /teamsWithoutAdmin\.push\(\{[\s\S]{0,500}candidates: list\.map/.test(admin));
t("UI: HOD rows have a confirmed 'Set as HOD' action that warns HOD means Team Admin", ui.includes('api("/team/update-role", { body: { memberId: r.uid, role: "hod" } })') && /window\.confirm\(`Set \$\{r\.name[\s\S]{0,200}HOD also makes them a Team Admin/.test(ui));
t("UI: own row is not actionable", ui.includes("Your own role: have another admin change it") && ui.includes("r.uid === myUid"));
t("UI: no-admin rows have a member picker with a confirmed 'Make Team Admin' action", ui.includes('api("/team/set-team-admin", { body: { memberId: uid, isTeamAdmin: true } })') && ui.includes("function AppointAdmin"));
t("UI: failures are shown, success reloads the list", ui.includes("done(e?.message ||") && /const done = \(text: string, ok: boolean\) => \{ setMsg\(\{ text, ok \}\); if \(ok\) reload\(\); \}/.test(ui));
t("Payment and duplicate-team rows stay read-only (decisions, not buttons)", !/Same hospital, more than one team[\s\S]{0,400}"Fix"/.test(ui) && !/Refunded team plan payments[\s\S]{0,700}api\(/.test(ui));
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);