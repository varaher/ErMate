/**
 * verify_admin_activity.ts — EXECUTED tests for the admin portal Activity feed (4 Dec 2026).
 *   npx tsx verify_admin_activity.ts
 */
import { readFileSync } from "fs";
import { buildActivity, unreadCount } from "./server/services/adminActivity";

let passed = 0, failed = 0;
const t = (name: string, ok: boolean, extra = "") => { if (ok) passed++; else { failed++; console.log(`FAIL ${name}${extra ? " — " + extra : ""}`); } };

const since = "2026-11-27T00:00:00.000Z";
const names = new Map([["U1", { name: "Dr Anu", email: "anu@x.in" }], ["U2", { name: "Dr Bala", email: "bala@x.in" }]]);
const items = buildActivity({
  sinceIso: since,
  signups: [
    { uid: "U1", name: "Dr Anu", email: "anu@x.in", createdAt: "2026-12-04T05:00:00.000Z", hospital: "City Hospital", place: "Thrissur" },
    { uid: "U0", name: "Old", email: "old@x.in", createdAt: "2026-10-01T00:00:00.000Z" },
  ],
  teamEvents: [
    { id: "e1", eventType: "TEAM_CREATED", actorEmail: "bala@x.in", teamName: "City ER", createdAt: "2026-12-03T10:00:00.000Z" },
    { id: "e2", eventType: "TEAM_JOIN_REQUESTED", actorEmail: "anu@x.in", hospitalName: "City ER", targetRole: "resident", createdAt: "2026-12-04T06:50:00.000Z" },
    { id: "e3", eventType: "TEAM_MEMBER_APPROVED", actorEmail: "bala@x.in", targetEmail: "anu@x.in", hospitalName: "City ER", createdAt: "2026-12-04T07:00:00.000Z" },
    { id: "e4", eventType: "ROTA_PUBLISHED", actorEmail: "bala@x.in", teamId: "t1", saved: 12, cancelled: 1, createdAt: "2026-12-04T07:10:00.000Z" },
    { id: "e5", eventType: "TEAM_INVITE_CREATED", actorEmail: "bala@x.in", hospitalName: "City ER", timestamp: "2026-12-03T09:00:00.000Z" },
    { id: "e2", eventType: "TEAM_JOIN_REQUESTED", actorEmail: "anu@x.in", hospitalName: "City ER", createdAt: "2026-12-04T06:50:00.000Z" }, // duplicate read
    { id: "e6", eventType: "TEAM_CREATED", createdAt: "2026-10-01T00:00:00.000Z" }, // too old
  ],
  hodClaims: [{ id: "h1", status: "pending", claimedByName: "Dr Bala", hospital: "City Hospital", createdAt: "2026-12-02T00:00:00.000Z" }],
  payments: [{ id: "p1", paymentId: "pay_1", uid: "U2", amountPaise: 60000, kind: "plan", createdAt: "2026-12-04T08:00:00.000Z" }],
  names,
});
const by = (title: string) => items.filter(i => i.title === title);
t("new sign-up shown with hospital and place", by("New sign-up").length === 1 && /Dr Anu — City Hospital, Thrissur/.test(by("New sign-up")[0].detail));
t("old sign-ups / events outside the period left out", !items.some(i => i.detail.includes("Old")) && by("Team created").length === 1);
t("team created shown", by("Team created")[0]?.detail === "City ER");
t("join request shows who → which team (role)", /anu@x\.in → City ER \(resident\)/.test(by("Join request")[0]?.detail || ""));
t("same event read twice → shown once", by("Join request").length === 1);
t("approval shows the doctor", /anu@x\.in · City ER/.test(by("Member approved")[0]?.detail || ""));
t("events stamped 'timestamp' (older style) included", by("Invite link created").length === 1);
t("HOD request waiting shown as important", by("HOD request (waiting)")[0]?.important === true);
t("payment shown in rupees with type and payer", by("Payment ₹600")[0]?.detail === "Plan activation — Dr Bala");
t("rota send shown (not important)", by("Rota sent")[0]?.important === false && /12 saved, 1 cancelled/.test(by("Rota sent")[0].detail));
t("newest first", items.every((x, i) => i === 0 || items[i - 1].at >= x.at));
t("unread = important items since last visit", unreadCount(items, "2026-12-04T06:00:00.000Z") === 3 && unreadCount(items, "") === items.filter(i => i.important).length);

const routes = readFileSync("server/routes/admin.routes.ts", "utf8");
t("activity routes behind platform-admin check", /router\.use\(requireAuth, requirePlatformAdminVerified\)/.test(routes) && /router\.get\("\/activity"/.test(routes) && /router\.post\("\/activity\/seen"/.test(routes));
t("last visit stored per admin", /collection\("admin_prefs"\)\.doc\(req\.user!\.uid\)/.test(routes));
t("Audit Log now includes team events stamped createdAt (was hidden)", /teamAuditLog"\)\.orderBy\("createdAt", "desc"\)/.test(routes));
const app = readFileSync("src/admin/AdminApp.tsx", "utf8");
t("menu has Activity with a badge, checked every 2 min", /path: "activity", label: "Activity"/.test(app) && /api\("\/activity\/unread"\)/.test(app) && /2 \* 60 \* 1000/.test(app));
t("banner names the newest item and links to Activity", /See activity/.test(app) && /go\("activity"\)/.test(app));
t("tab title shows the count", /\$\{activityNew\?\.unread \? `\(\$\{activityNew\.unread\}\) ` : ""\}/.test(app));
const sec = readFileSync("src/admin/sections.tsx", "utf8");
t("opening Activity marks it seen and clears the badge", /api\("\/activity\/seen"/.test(sec) && /admin:activity-seen/.test(sec));

console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);