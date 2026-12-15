/**
 * verify_team_join.ts — EXECUTED tests for joining a team by invite link (4 Dec 2026).
 *   npx tsx verify_team_join.ts
 * Root causes fixed: (1) the invite banner compared hospital NAMES and stayed hidden when the doctor's profile
 * already named that hospital; (2) the link lived only in one browser tab; (3) a pending request for another
 * team made a new request "succeed" without saving anything.
 */
import { readFileSync } from "fs";

let passed = 0, failed = 0;
const t = (name: string, ok: boolean, extra = "") => { if (ok) passed++; else { failed++; console.log(`FAIL ${name}${extra ? " — " + extra : ""}`); } };

// in-memory browser storage (two "tabs" share localStorage, not sessionStorage)
const mk = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };
const localShared = mk();
(globalThis as any).localStorage = localShared;
(globalThis as any).sessionStorage = mk();

(async () => {
  const pi = await import("./src/lib/pendingInvite");
  const now = Date.now();
  pi.savePendingInvite("tok123", "City Hospital", now);
  (globalThis as any).sessionStorage = mk(); // a NEW tab / the installed app: sessionStorage is empty
  t("invite link survives a new tab / app switch (email verification, WhatsApp → app)", pi.loadPendingInvite(now + 60_000)?.token === "tok123");
  t("kept for 7 days, then forgotten", pi.loadPendingInvite(now + 6 * 86400000)?.token === "tok123" && pi.loadPendingInvite(now + 8 * 86400000) === null);
  pi.savePendingInvite("tok123", "City Hospital", now);
  pi.clearPendingInvite();
  t("cleared on purpose → gone", pi.loadPendingInvite(now) === null);

  // invite card: invalid vs network
  const svc = await import("./src/services/teamInviteService");
  const fakeFetch = (status: number, body: any, throws = false) => (globalThis as any).fetch = async () => { if (throws) throw new Error("offline"); return { ok: status < 400, status, json: async () => body }; };
  fakeFetch(404, { error: "Invite not found or expired." });
  const a = await svc.previewInvite("x");
  t("expired / revoked link → 'invalid' (safe to forget)", a.ok === false && (a as any).kind === "invalid");
  fakeFetch(500, {});
  const b = await svc.previewInvite("x");
  t("server error → 'network' (link kept)", b.ok === false && (b as any).kind === "network");
  fakeFetch(0, {}, true);
  const c = await svc.previewInvite("x");
  t("offline → 'network' (link kept, never cleared by a network failure)", c.ok === false && (c as any).kind === "network");
  fakeFetch(200, { valid: true, teamId: "T1", teamName: "City ER", hospitalName: "City Hospital", memberCount: 12, adminName: "Dr Admin", expiresAt: "2026-12-11T00:00:00.000Z", usesLeft: 18 });
  const d = await svc.previewInvite("x");
  t("card shows team, member count, admin, expiry, joins left", d.ok === true && d.card.memberCount === 12 && d.card.adminName === "Dr Admin" && d.card.usesLeft === 18 && d.card.teamId === "T1");

  // wiring
  const routes = readFileSync("server/routes/team.routes.ts", "utf8");
  const accept = routes.slice(routes.indexOf("async function handleAcceptInvite"), routes.indexOf('router.post("/request-join"'));
  t("ROOT CAUSE 3 fixed: pending request for ANOTHER team no longer 'succeeds' silently", !/if \(existingMember\.status === "pending_approval"\) \{\s*return;\s*\}/.test(accept) && /code: "PENDING_OTHER"/.test(accept));
  t("same team already pending → shown as pending (no duplicate)", /existingTeam === thisTeam\) \{ outcome = "already_pending"; return; \}/.test(accept));
  t("already a member of this team → 'already_member', not an error", /outcome = "already_member"/.test(accept));
  t("member of another team → clear message, no automatic leaving", /code: "MEMBER_OTHER"/.test(accept));
  t("designation chosen by the doctor is kept", /const askedRole = String\(req\.body\?\.role/.test(accept));
  t("success returns the SAVED membership record (team + status)", /const saved = await db\.collection\("team_members"\)\.doc\(uid\)\.get\(\)/.test(accept) && /teamId: String\(sm\.teamId \|\| sm\.hospitalId/.test(accept));
  t("no automatic approval: request saved as pending_approval, not verified", /status: "pending_approval"/.test(accept) && /membershipVerified: false/.test(accept));
  const js = routes.slice(routes.indexOf('router.get("/join-status/:token"'), routes.indexOf('router.get("/join-status/:token"') + 1500);
  t("join status compares TEAM IDs, never hospital names", /myTeam === inviteTeam/.test(js) && !/hospitalName/.test(js.replace(/myTeamName[^\n]*/g, "")));
  t("admins are told even before anyone opens Team (alert after save)", /if \(ji\) await notifyAdminsOfJoinRequest/.test(accept));
  const svcSrc = readFileSync("src/services/teamInviteService.ts", "utf8");
  t("client shows 'sent' only when the server confirms THIS team's pending record", /(d\.teamId !== teamId|String\(d\?\.teamId \|\| ""\)\.trim\(\) !== expectedTeamId)/.test(svcSrc) && /(d\?\.)?status !== "pending_approval"/.test(svcSrc));
  const app = readFileSync("src/App.tsx", "utf8");
  t("ROOT CAUSE 1 fixed: no hospital-NAME check decides whether the doctor can request", /\{isLoggedIn && activeInviteToken && \(\s*<JoinTeamSheet/.test(app) && /\{false && initialHospital && \(/.test(app));
  t("ROOT CAUSE 2 fixed: invite kept across tabs (localStorage), not cleared on network errors", /savePendingInvite\(token/.test(app) && /loadPendingInvite\(\)/.test(app) && /result\.ok === false && result\.kind === "invalid"/.test(app));
  const sheet = readFileSync("src/components/JoinTeamSheet.tsx", "utf8");
  t("one screen: designation + one button; button off until a designation is chosen", /Request to join/.test(sheet) && /disabled=\{busy \|\| !role\}/.test(sheet));
  t("pending for another team: shown with a safe Cancel", /You already asked to join/.test(sheet) && /cancelJoinRequest\(\)/.test(sheet));
  t("bottom padding keeps buttons clear of the floating MATE button", /pb-24/.test(sheet));
  const beta = readFileSync("src/components/TeamsBeta.tsx", "utf8");
  t("Teams Beta note + Report an issue (to admin Activity)", /Teams is currently in beta/.test(beta) && /\/api\/team\/report-issue/.test(beta) && /TEAM_ISSUE_REPORTED/.test(readFileSync("server/services/adminActivity.ts", "utf8")));
  t("Beta mark only on Teams (More menu + Team page), not the whole app", /item\.id === "team" && <BetaBadge/.test(readFileSync("src/components/MoreView.tsx", "utf8")));

  console.log(`${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
})();