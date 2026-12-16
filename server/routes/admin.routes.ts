/**
 * Admin portal API — /api/admin/*  (platform admin only)
 *
 * Every figure comes from a real record. Nothing here estimates from case counts or fills a default:
 *  - users / hospitals / locations : Firebase Auth + users + team_members + hospital_directory + hospital_subscriptions
 *  - AI usage and cost             : aiUsageDaily (written by server/services/aiUsage.ts for every vendor call)
 *  - revenue                       : creditLedger, creditRefunds, autopaySubscriptions, autopayMismatches, paymentIntents
 *  - provider balances             : providerBalances (entered by the admin until vendor billing sync exists)
 *
 * Writes (each one audit-logged to adminAuditLog): HOD reject, credit adjust, provider balance entry.
 * HOD approval stays on the existing POST /api/team/approve-hod-claim.
 * No patient content is ever returned: cases are only counted.
 */
import { Router, type Response, type NextFunction } from "express";
import { adminAuth, db } from "../../src/lib/firebase-admin.ts";
import { requireAuth, type AuthRequest } from "../../src/middleware/auth.ts";
import { computeAccess, OWNER_EMAIL } from "../../src/lib/access.ts";
import { RUPEES_PER_CREDIT, TARGET_COST_PER_CREDIT_RUPEES } from "../../src/lib/pricing.ts";
import { hospitalSlug } from "../services/creditMeter.ts";
import { hodApprovalWarnings, resolveHodHospital } from "../services/hodClaimChecks.ts";
import { istDay, usageKey } from "../services/aiUsage.ts";
import teamRouter from "./team.routes.ts";
import { hospitalKey, hospitalLockDocIds } from "../services/hospitalTeamMatch.ts";
import { platformAdminCheck } from "../services/platformAdmin.ts";
import { buildActivity, unreadCount } from "../services/adminActivity.ts";
import { usdToInrRate } from "../services/aiPrices.ts";

const router = Router();
const DAY_MS = 24 * 60 * 60 * 1000;

// ───────────────────────── access ─────────────────────────

/**
 * Platform admin only: the owner email, VERIFIED by Firebase (Google sign-in always is),
 * and — when ADMIN_UIDS is set — one of those exact Firebase UIDs.
 */
export function requirePlatformAdminVerified(req: AuthRequest, res: Response, next: NextFunction) {
  // TEAM-A01: the same check as the Team APIs (server/services/platformAdmin.ts).
  const check = platformAdminCheck(req.user as any);
  if (check === "email_not_verified") {
    return res.status(403).json({ code: "EMAIL_NOT_VERIFIED", error: "Sign in with Google, or verify this email address first." });
  }
  if (check !== "ok") return res.status(403).json({ error: "Not available." });
  return next();
}

router.use(requireAuth, requirePlatformAdminVerified);
router.use((_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });

// ───────────────────────── helpers ─────────────────────────

function rangeDays(q: any): number {
  const n = Math.round(Number(q?.days));
  return Number.isFinite(n) && n >= 1 && n <= 365 ? n : 30;
}
/** First IST day of a range ending today. days=1 → today only. */
function sinceDay(days: number): string {
  return istDay(new Date(Date.now() - (days - 1) * DAY_MS));
}
function istDayStartIso(day: string): string {
  return new Date(`${day}T00:00:00+05:30`).toISOString();
}
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const numOr0 = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const norm = (s: unknown) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const isActiveMember = (m: any) => ["active", "active (joined)"].includes(String(m?.status || "").trim().toLowerCase());
const isHodRole = (r: unknown) => String(r || "").trim().toLowerCase().startsWith("hod");
const money = (n: number) => Math.round(n * 100) / 100;
/** Short technical reason shown to the admin when a section fails (no patient data is ever in these errors). */
const errDetail = (e: any) => String(e?.code || "") + (e?.code && e?.message ? ": " : "") + String(e?.message || e || "").slice(0, 300);

async function allDocs(collection: string): Promise<any[]> {
  const snap = await db.collection(collection).get();
  return snap.docs.map((d: any) => ({ id: d.id, ...(d.data() || {}) }));
}

async function listAuthUsers(): Promise<Map<string, any>> {
  const out = new Map<string, any>();
  let token: string | undefined = undefined;
  do {
    const page: any = await adminAuth.listUsers(1000, token);
    for (const u of page.users) out.set(u.uid, u);
    token = page.pageToken;
  } while (token);
  return out;
}

async function adminAudit(req: AuthRequest, action: string, details: Record<string, any>) {
  await db.collection("adminAuditLog").add({
    at: new Date().toISOString(),
    action,
    actorUid: req.user?.uid || null,
    actorEmail: req.user?.email || null,
    ...details,
  });
}

/** Sum aiUsageDaily docs from `fromDay` (inclusive) to today. */
async function loadUsage(fromDay: string) {
  const snap = await db.collection("aiUsageDaily").where("day", ">=", fromDay).get();
  const days: any[] = snap.docs.map((d: any) => d.data() || {});
  const totals = { calls: 0, costInr: 0, failed: 0 };
  const byProvider: Record<string, { calls: number; costInr: number; failed: number }> = {};
  const byFeatureModel: Record<string, any> = {};
  const byUser: Record<string, { calls: number; costInr: number }> = {};
  const byDayProvider: Record<string, Record<string, number>> = {};
  const labels: Record<string, any> = {};

  for (const d of days) {
    totals.calls += numOr0(d.totals?.calls);
    totals.costInr += numOr0(d.totals?.costInr);
    totals.failed += numOr0(d.totals?.failed);
    for (const [p, v] of Object.entries<any>(d.byProvider || {})) {
      const t = (byProvider[p] ||= { calls: 0, costInr: 0, failed: 0 });
      t.calls += numOr0(v.calls); t.costInr += numOr0(v.costInr); t.failed += numOr0(v.failed);
      ((byDayProvider[d.day] ||= {})[p] = (byDayProvider[d.day]?.[p] || 0) + numOr0(v.costInr));
    }
    for (const [k, v] of Object.entries<any>(d.byFeatureModel || {})) {
      const t = (byFeatureModel[k] ||= { calls: 0, costInr: 0, failed: 0, inputTokens: 0, outputTokens: 0, audioSeconds: 0 });
      for (const f of ["calls", "costInr", "failed", "inputTokens", "outputTokens", "audioSeconds"]) t[f] += numOr0(v[f]);
    }
    for (const [u, v] of Object.entries<any>(d.byUser || {})) {
      const t = (byUser[u] ||= { calls: 0, costInr: 0 });
      t.calls += numOr0(v.calls); t.costInr += numOr0(v.costInr);
    }
    Object.assign(labels, d.labels || {});
  }
  return { totals, byProvider, byFeatureModel, byUser, byDayProvider, labels, daysWithData: days.length };
}

function planFor(user: any, authUser: any, member: any, subs: Map<string, any>) {
  const covered = !!member && isActiveMember(member) && member.membershipVerified === true &&
    [member.hospitalId, member.teamId, hospitalSlug(member.hospital)].map(x => str(x)).filter(Boolean).some(id => subs.get(id)?.active === true);
  const access = computeAccess({
    accountCreatedAt: authUser?.metadata?.creationTime ? new Date(authUser.metadata.creationTime).toISOString() : (str(user?.createdAt) || null),
    email: authUser?.email || user?.email,
    subscriptionTier: user?.subscriptionTier,
    tierExpiresAt: user?.tierExpiresAt,
    coveredByTeam: covered,
  });
  const label = covered ? "Hospital plan"
    : access.state === "exempt" ? "Owner"
    : access.state === "paid" ? "Paid"
    : access.state === "grace" ? "Grace"
    : access.state === "trial" ? "Trial"
    : "Expired";
  return { state: access.state, label, daysLeft: access.daysLeft, endsAt: access.endsAt, covered };
}

// ───────────────────────── users ─────────────────────────

async function buildUsers() {
  // Sign-in records (join date, last active, email verified) need the Firebase Auth "list users" permission.
  // If the server's account lacks it, still show every doctor from their profiles and say what is missing.
  let authWarning = "";
  const authUsersPromise = listAuthUsers().catch((e: any) => {
    authWarning = `Sign-in records unavailable (${e?.code || e?.message || "unknown error"}). Join dates and last-active come from profiles only.`;
    console.error("[admin/users] listUsers failed:", e?.code || "", e?.message || e);
    return new Map<string, any>();
  });
  const [authUsers, profiles, members, subsList, autopay, usage] = await Promise.all([
    authUsersPromise, allDocs("users"), allDocs("team_members"), allDocs("hospital_subscriptions"),
    allDocs("autopaySubscriptions"), loadUsage(sinceDay(30)),
  ]);
  const profileByUid = new Map(profiles.map(p => [p.id, p]));
  const memberByUid = new Map(members.map(m => [m.id, m]));
  const subs = new Map(subsList.map(s => [s.id, s]));
  const autopayByUid = new Map(autopay.map(a => [a.id, a]));
  const uids = new Set<string>([...authUsers.keys(), ...profileByUid.keys()]);

  const rows = [...uids].map(uid => {
    const a = authUsers.get(uid), p = profileByUid.get(uid) || {}, m = memberByUid.get(uid);
    const plan = planFor(p, a, m, subs);
    const u = usage.byUser[usageKey(uid)];
    const lastActive = a?.metadata?.lastRefreshTime || a?.metadata?.lastSignInTime || null;
    const memberActive = !!m && isActiveMember(m);
    return {
      uid,
      name: str(p.name) || str(a?.displayName) || "",
      email: str(a?.email) || str(p.email),
      emailVerified: a?.emailVerified === true,
      disabled: a?.disabled === true,
      inAuth: !!a,
      hasProfile: profileByUid.has(uid),
      createdAt: a?.metadata?.creationTime ? new Date(a.metadata.creationTime).toISOString() : str(p.createdAt) || null,
      lastActiveAt: lastActive ? new Date(lastActive).toISOString() : null,
      role: memberActive ? str(m.role) : str(p.role),
      workspace: memberActive ? "Hospital team" : "Independent",
      hospital: memberActive ? (str(m.hospitalName) || str(m.hospital)) : (str(p.workplaceName) || str(p.hospitalLabel) || str(p.hospital)),
      hospitalId: memberActive ? str(m.hospitalId) : "",
      place: str(p.place), district: str(p.district), state: str(p.state),
      plan: plan.label, planState: plan.state, planDaysLeft: plan.daysLeft, planEndsAt: plan.endsAt,
      credits: typeof p.aiCredits === "number" ? p.aiCredits : null,
      hasPurchased: p.hasPurchased === true,
      autopayStatus: autopayByUid.get(uid)?.status || null,
      aiCalls30d: u?.calls || 0,
      aiCost30d: money(u?.costInr || 0),
    };
  });
  rows.sort((x, y) => String(y.createdAt || "").localeCompare(String(x.createdAt || "")));
  return { rows, usageDays: usage.daysWithData, authWarning };
}

// ───────────────────────── one doctor ─────────────────────────

/**
 * Everything one doctor used: AI calls by provider / model / feature, credits spent by feature,
 * payments, and how many cases they documented (count only, never case content).
 * AI usage exists only from the day usage logging was deployed.
 */
router.get("/users/:uid/detail", async (req, res) => {
  try {
    const uid = String(req.params.uid || "").trim();
    if (!uid || uid.length > 128) return res.status(400).json({ error: "Choose a doctor." });
    const days = rangeDays(req.query);
    const from = sinceDay(days);
    const fromIso = istDayStartIso(from);

    const [authUser, profileSnap, memberSnap, eventSnap, creditSnap, ledgerSnap, casesAll] = await Promise.all([
      adminAuth.getUser(uid).catch(() => null),
      db.collection("users").doc(uid).get(),
      db.collection("team_members").doc(uid).get(),
      db.collection("aiUsageEvents").where("uid", "==", uid).get(),
      db.collection("creditUsage").where("uid", "==", uid).get(),
      db.collection("creditLedger").where("uid", "==", uid).get(),
      db.collection("cases").where("createdByUid", "==", uid).count().get().then((c: any) => c.data().count as number).catch(() => null),
    ]);
    if (!authUser && !profileSnap.exists) return res.status(404).json({ error: "Doctor not found." });
    const p = profileSnap.exists ? profileSnap.data() || {} : {};
    const m = memberSnap.exists ? memberSnap.data() || {} : null;
    const memberActive = !!m && isActiveMember(m);

    // AI usage in range
    const events = eventSnap.docs.map((d: any) => d.data() || {}).filter((e: any) => String(e.day || "") >= from);
    const totals = { calls: 0, failed: 0, costInr: 0, inputTokens: 0, outputTokens: 0, audioSeconds: 0 };
    const byProvider: Record<string, { calls: number; failed: number; costInr: number }> = {};
    const byFeature: Record<string, { calls: number; failed: number; costInr: number }> = {};
    const byFeatureModel: Record<string, any> = {};
    const byDay: Record<string, number> = {};
    let lastAiAt = "";
    for (const e of events) {
      const ok = e.ok !== false, cost = numOr0(e.costInr);
      totals.calls++; if (!ok) totals.failed++; totals.costInr += cost;
      totals.inputTokens += numOr0(e.inputTokens); totals.outputTokens += numOr0(e.outputTokens); totals.audioSeconds += numOr0(e.audioSeconds);
      const pv = (byProvider[e.provider] ||= { calls: 0, failed: 0, costInr: 0 }); pv.calls++; if (!ok) pv.failed++; pv.costInr += cost;
      const fv = (byFeature[e.feature] ||= { calls: 0, failed: 0, costInr: 0 }); fv.calls++; if (!ok) fv.failed++; fv.costInr += cost;
      const k = `${e.feature}|${e.provider}|${e.model}`;
      const t = (byFeatureModel[k] ||= { feature: e.feature, provider: e.provider, model: e.model, calls: 0, failed: 0, costInr: 0, inputTokens: 0, outputTokens: 0, audioSeconds: 0 });
      t.calls++; if (!ok) t.failed++; t.costInr += cost;
      t.inputTokens += numOr0(e.inputTokens); t.outputTokens += numOr0(e.outputTokens); t.audioSeconds += numOr0(e.audioSeconds);
      byDay[e.day] = (byDay[e.day] || 0) + cost;
      if (String(e.at || "") > lastAiAt) lastAiAt = String(e.at);
    }
    const sortCalls = (a: any, b: any) => b.calls - a.calls || b.costInr - a.costInr;
    const providers = Object.entries(byProvider).map(([provider, v]) => ({ provider, ...v, costInr: money(v.costInr) })).sort(sortCalls);
    const features = Object.entries(byFeature).map(([feature, v]) => ({ feature, ...v, costInr: money(v.costInr) })).sort(sortCalls);

    // Credits spent in range, by feature
    const creditRows = creditSnap.docs.map((d: any) => d.data() || {}).filter((c: any) => String(c.at || "") >= fromIso);
    const creditsByAction: Record<string, { times: number; credits: number }> = {};
    for (const c of creditRows) {
      const a = String(c.action || "other");
      const t = (creditsByAction[a] ||= { times: 0, credits: 0 });
      t.times++; t.credits += numOr0(c.cost);
    }

    // Payments (all time, newest first)
    const payments = ledgerSnap.docs.map((d: any) => ({ id: d.id, ...(d.data() || {}) }))
      .sort((a: any, b: any) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
      .slice(0, 30)
      .map((l: any) => ({
        paymentId: l.paymentId || l.id,
        type: l.source === "autopay" ? "Renewal ₹350" : l.kind === "plan" ? "Activation ₹600" : "Credit recharge",
        amountInr: numOr0(l.amountPaise) / 100, credits: numOr0(l.creditsGranted), refundedInr: numOr0(l.refundedPaise) / 100, at: l.createdAt || null,
      }));

    res.json({
      days, from,
      doctor: {
        uid,
        name: str(p.name) || str(authUser?.displayName),
        email: str(authUser?.email) || str(p.email),
        emailVerified: authUser?.emailVerified === true,
        createdAt: authUser?.metadata?.creationTime ? new Date(authUser.metadata.creationTime).toISOString() : str(p.createdAt) || null,
        lastActiveAt: authUser?.metadata?.lastRefreshTime ? new Date(authUser.metadata.lastRefreshTime).toISOString()
          : authUser?.metadata?.lastSignInTime ? new Date(authUser.metadata.lastSignInTime).toISOString() : null,
        hospital: memberActive ? (str(m.hospitalName) || str(m.hospital)) : (str(p.workplaceName) || str(p.hospitalLabel) || str(p.hospital)),
        role: memberActive ? str(m.role) : (str(p.displayRole) || str(p.role)),
        workspace: memberActive ? "Hospital team" : "Independent",
        place: str(p.place), district: str(p.district), state: str(p.state),
        credits: typeof p.aiCredits === "number" ? p.aiCredits : null,
        casesAllTime: casesAll,
      },
      ai: {
        totals: { ...totals, costInr: money(totals.costInr), audioSeconds: Math.round(totals.audioSeconds) },
        lastAiAt: lastAiAt || null,
        mostUsedProvider: providers[0]?.provider || null,
        mostUsedFeature: features[0]?.feature || null,
        providers, features,
        rows: Object.values(byFeatureModel).map((r: any) => ({ ...r, costInr: money(r.costInr), audioSeconds: Math.round(r.audioSeconds) })).sort(sortCalls),
        daily: Object.entries(byDay).map(([day, costInr]) => ({ day, costInr: money(costInr) })).sort((a, b) => a.day.localeCompare(b.day)),
      },
      credits: {
        used: creditRows.reduce((s: number, c: any) => s + numOr0(c.cost), 0),
        byAction: Object.entries(creditsByAction).map(([action, v]) => ({ action, ...v })).sort((a, b) => b.credits - a.credits),
      },
      payments,
    });
  } catch (e: any) {
    console.error("[admin/user-detail]", e?.message || e);
    res.status(500).json({ error: "Could not load this doctor.", detail: errDetail(e) });
  }
});

router.get("/users", async (_req, res) => {
  try {
    const { rows, usageDays, authWarning } = await buildUsers();
    res.json({ asOf: new Date().toISOString(), users: rows, usageDaysLogged: usageDays, warning: authWarning || null });
  } catch (e: any) {
    console.error("[admin/users]", e?.message || e);
    res.status(500).json({ error: "Could not load users.", detail: errDetail(e) });
  }
});

// ───────────────────────── hospitals ─────────────────────────

router.get("/hospitals", async (_req, res) => {
  try {
    const [members, directory, subsList, profiles] = await Promise.all([
      allDocs("team_members"), allDocs("hospital_directory"), allDocs("hospital_subscriptions"), allDocs("users"),
    ]);
    const subs = new Map(subsList.map(s => [s.id, s]));
    const dirByName = new Map(directory.map(d => [norm(d.name), d]));
    const teams = new Map<string, any>();
    for (const m of members) {
      if (!isActiveMember(m)) continue;
      const id = str(m.hospitalId) || hospitalSlug(m.hospital);
      if (!id) continue;
      const t = teams.get(id) || { hospitalId: id, name: str(m.hospitalName) || str(m.hospital) || id, members: 0, verifiedMembers: 0, hods: [] as string[] };
      t.members += 1;
      if (m.membershipVerified === true) t.verifiedMembers += 1;
      if (isHodRole(m.role)) t.hods.push(str(m.name) || str(m.email) || m.id);
      teams.set(id, t);
    }
    const profileCountByName = new Map<string, number>();
    for (const p of profiles) {
      const k = norm(p.workplaceName || p.hospitalLabel || p.hospital);
      if (k) profileCountByName.set(k, (profileCountByName.get(k) || 0) + 1);
    }

    const teamRows = [...teams.values()];
    const caseCounts = await Promise.all(teamRows.slice(0, 60).map(async t => {
      try { return (await db.collection("cases").where("hospitalId", "==", t.hospitalId).count().get()).data().count as number; }
      catch { return null; }
    }));

    const usedDir = new Set<string>();
    const rows: any[] = teamRows.map((t, i) => {
      const dir = dirByName.get(norm(t.name));
      if (dir) usedDir.add(dir.id);
      const sub = subs.get(t.hospitalId) || subs.get(hospitalSlug(t.name));
      return {
        hospitalId: t.hospitalId, name: t.name,
        place: str(dir?.place), district: str(dir?.district), state: str(dir?.state),
        directoryStatus: dir ? (str(dir.status) || "unverified") : "not in directory",
        hasTeam: true, members: t.members, verifiedMembers: t.verifiedMembers, hods: t.hods,
        doctorsListingIt: profileCountByName.get(norm(t.name)) || 0,
        subscriptionActive: sub?.active === true,
        cases: i < 60 ? caseCounts[i] : null,
      };
    });
    for (const d of directory) {
      if (usedDir.has(d.id)) continue;
      rows.push({
        hospitalId: d.id, name: str(d.name), place: str(d.place), district: str(d.district), state: str(d.state),
        directoryStatus: str(d.status) || "unverified", hasTeam: false, members: 0, verifiedMembers: 0, hods: [],
        doctorsListingIt: profileCountByName.get(norm(d.name)) || 0, subscriptionActive: false, cases: null,
      });
    }
    rows.sort((a, b) => Number(b.hasTeam) - Number(a.hasTeam) || b.members - a.members || b.doctorsListingIt - a.doctorsListingIt || a.name.localeCompare(b.name));
    res.json({ asOf: new Date().toISOString(), hospitals: rows });
  } catch (e: any) {
    console.error("[admin/hospitals]", e?.message || e);
    res.status(500).json({ error: "Could not load hospitals.", detail: errDetail(e) });
  }
});

// ───────────────────────── Approvals (all in one place) ─────────────────────────
// Everything that waits for a decision: HOD requests, team badges, hospital names in the
// directory, join requests (decided by the team lead) and members waiting to be switched on.
// Read-only except POST /directory/:id/status. Team badge = existing POST /api/team/verify-team.

router.get("/approvals", async (_req, res) => {
  try {
    const [teams, members, directory, hodSnap] = await Promise.all([
      allDocs("teams"),
      allDocs("team_members"),
      allDocs("hospital_directory"),
      db.collection("hodClaimRequests").where("status", "==", "pending").get(),
    ]);

    const byTeam = new Map<string, any[]>();
    for (const m of members) {
      const k = str(m.hospitalId) || str(m.hospital);
      if (!k) continue;
      if (!byTeam.has(k)) byTeam.set(k, []);
      byTeam.get(k)!.push(m);
    }
    const isPending = (m: any) => str(m.status).toLowerCase() === "pending_approval";

    const teamRows = teams.map((t: any) => {
      const ms = byTeam.get(t.id) || [];
      const lead = ms.find((m: any) => isActiveMember(m) && (m.isTeamAdmin === true || m.teamRole === "admin"));
      return {
        teamId: t.id,
        teamName: str(t.teamName),
        hospitalName: str(t.hospitalName),
        department: str(t.department),
        createdAt: t.createdAt || null,
        createdByEmail: str(t.createdByEmail),
        lead: lead ? (str(lead.name) || str(lead.email)) : null,
        leadEmail: lead ? str(lead.email) : null,
        members: ms.filter(isActiveMember).length,
        pendingRequests: ms.filter(isPending).length,
        verificationStatus: str(t.verificationStatus) || "unverified",
        verifiedAt: t.verifiedAt || null,
      };
    }).sort((a: any, b: any) =>
      (a.verificationStatus === "verified" ? 1 : 0) - (b.verificationStatus === "verified" ? 1 : 0)
      || String(b.createdAt || "").localeCompare(String(a.createdAt || "")));

    const hospitals = directory
      .map((d: any) => ({
        id: d.id, name: str(d.name), place: str(d.place), district: str(d.district), state: str(d.state),
        status: str(d.status) || "unverified", createdAt: d.createdAt || null,
      }))
      .sort((a: any, b: any) =>
        (a.status === "verified" ? 1 : 0) - (b.status === "verified" ? 1 : 0)
        || String(b.createdAt || "").localeCompare(String(a.createdAt || "")));

    const teamNameById = new Map(teams.map((t: any) => [t.id, str(t.hospitalName) || str(t.teamName)]));
    const joinRequests = members.filter(isPending).map((m: any) => {
      const teamId = str(m.teamId) || str(m.hospitalId);
      return {
        uid: str(m.uid) || m.id,
        name: str(m.name),
        email: str(m.email),
        role: str(m.role),
        teamId,
        hospital: str(m.hospitalName) || str(m.hospital) || teamNameById.get(teamId) || "",
        teamExists: !!teamId && teamNameById.has(teamId),
        requestedAt: m.requestedAt || m.createdAt || null,
      };
    }).sort((a: any, b: any) => String(b.requestedAt || "").localeCompare(String(a.requestedAt || "")));

    // Locked = joined (any spelling) but the rules would refuse them: flag not on, or a status spelling the rules don't accept.
    const waitingMembers = members.filter((m: any) => isActiveMember(m) && (m.membershipVerified !== true || !["active", "Active (Joined)"].includes(String(m.status)))).length;

    res.json({
      counts: {
        hod: hodSnap.size,
        teams: teamRows.filter((t: any) => t.verificationStatus !== "verified").length,
        hospitals: hospitals.filter((h: any) => h.status !== "verified").length,
        joinRequests: joinRequests.length,
        waitingMembers,
      },
      teams: teamRows,
      hospitals,
      joinRequests,
      waitingMembers,
    });
  } catch (e: any) {
    console.error("[admin/approvals]", e?.message || e);
    res.status(500).json({ error: "Could not load approvals.", detail: errDetail(e) });
  }
});

router.post("/directory/:id/status", async (req: AuthRequest, res) => {
  try {
    const status = str(req.body?.status);
    if (!["verified", "unverified"].includes(status)) return res.status(400).json({ error: "Status must be verified or unverified." });
    const ref = db.collection("hospital_directory").doc(String(req.params.id));
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Hospital not found in the directory." });
    const before = str(snap.data()?.status) || "unverified";
    const now = new Date().toISOString();
    await ref.update({ status, reviewedAt: now, reviewedBy: req.user!.uid });
    await adminAudit(req, "hospital_directory_status", { hospitalDirectoryId: snap.id, hospital: str(snap.data()?.name), from: before, to: status });
    res.json({ success: true, status });
  } catch (e: any) {
    console.error("[admin/directory-status]", e?.message || e);
    res.status(500).json({ error: "Could not update the hospital.", detail: errDetail(e) });
  }
});

// ───────────────────────── HOD requests ─────────────────────────

router.get("/hod-claims", async (req, res) => {
  try {
    const status = ["pending", "approved", "rejected"].includes(String(req.query.status)) ? String(req.query.status) : "pending";
    const snap = await db.collection("hodClaimRequests").where("status", "==", status).get();
    let claims: any[] = snap.docs.map((d: any) => ({ id: d.id, ...(d.data() || {}) }));
    claims.sort((a, b) => String(b.reviewedAt || b.createdAt || "").localeCompare(String(a.reviewedAt || a.createdAt || "")));
    if (status !== "pending") claims = claims.slice(0, 100);

    const directory = status === "pending" ? await allDocs("hospital_directory") : [];
    const dirByName = new Map(directory.map(d => [norm(d.name), d]));

    const out = await Promise.all(claims.map(async c => {
      const base = {
        id: c.id, status: c.status, hospital: str(c.hospital), place: str(c.place), state: str(c.state), pincode: str(c.pincode),
        claimedByUid: str(c.claimedByUid), claimedByName: str(c.claimedByName), claimedByEmail: str(c.claimedByEmail),
        reason: str(c.reason), createdAt: c.createdAt || null, reviewedAt: c.reviewedAt || null,
        rejectionNote: c.rejectionNote || null, resolvedHospitalName: c.resolvedHospitalName || null,
      };
      if (status !== "pending") return base;
      // Teams audit C3: an HOD is approved into the team they are actually in (approve-hod-claim).
      const memberSnap = base.claimedByUid ? await db.collection("team_members").doc(base.claimedByUid).get().catch(() => null) : null;
      const member = memberSnap && memberSnap.exists ? memberSnap.data() : null;
      const memberActive = !!member && ["active", "active (joined)"].includes(String(member.status || "").trim().toLowerCase());
      const teamId = memberActive ? String(member.teamId || member.hospitalId || "") : "";
      const hospitalId = teamId || resolveHodHospital(c).hospitalId;
      const hospitalName = memberActive ? str(member.hospitalName || member.hospital || c.hospital) : resolveHodHospital(c).hospitalName;
      const [warnings, authUser, profile] = await Promise.all([
        (teamId
          ? hodApprovalWarnings(db, base.claimedByUid, hospitalId, hospitalName)
          : Promise.resolve(["Not in a team yet. Ask them to create their hospital's team (they become its lead) or join it. Approval is refused until then."])
        ).catch(() => ["Could not check existing HODs and memberships."]),
        base.claimedByUid ? adminAuth.getUser(base.claimedByUid).catch(() => null) : Promise.resolve(null),
        base.claimedByUid ? db.collection("users").doc(base.claimedByUid).get().then((s: any) => (s.exists ? s.data() : null)).catch(() => null) : Promise.resolve(null),
      ]);
      if (authUser && authUser.emailVerified !== true) warnings.push("The doctor's email address is not verified.");
      if (!authUser) warnings.push("No sign-in account found for this doctor.");
      const dir = dirByName.get(norm(hospitalName));
      return {
        ...base,
        hospitalId,
        district: str(profile?.district),
        beds: typeof profile?.erPhysicalBedCapacity === "number" ? profile.erPhysicalBedCapacity : null,
        emailVerified: authUser?.emailVerified === true,
        directoryStatus: dir ? (str(dir.status) || "unverified") : "not in directory",
        warnings,
      };
    }));
    res.json({ status, claims: out });
  } catch (e: any) {
    console.error("[admin/hod-claims]", e?.message || e);
    res.status(500).json({ error: "Could not load HOD requests.", detail: errDetail(e) });
  }
});

router.post("/hod-claims/:id/reject", async (req: AuthRequest, res) => {
  try {
    const reason = str(req.body?.reason);
    if (reason.length < 3 || reason.length > 500) return res.status(400).json({ error: "Give a reason (3 to 500 characters). The doctor will see it." });
    const claimRef = db.collection("hodClaimRequests").doc(String(req.params.id));
    const snap = await claimRef.get();
    if (!snap.exists) return res.status(404).json({ error: "HOD request not found." });
    const claim = snap.data() || {};
    if (claim.status !== "pending") return res.status(400).json({ error: "This request has already been decided." });

    const now = new Date().toISOString();
    const batch = db.batch();
    batch.update(claimRef, {
      status: "rejected", reviewedAt: now, reviewedBy: req.user!.uid, reviewedByEmail: req.user!.email || null, rejectionNote: reason,
    });
    batch.set(db.collection("teamAuditLog").doc(), {
      action: "reject_hod_claim", actorUid: req.user!.uid, actorEmail: req.user!.email || null, actorRole: "platform_admin",
      targetUid: claim.claimedByUid || null, targetEmail: claim.claimedByEmail || null, claimId: snap.id,
      hospitalName: claim.hospital || null, reason, timestamp: now,
    });
    batch.set(db.collection("adminAuditLog").doc(), {
      at: now, action: "hod_claim_rejected", actorUid: req.user!.uid, actorEmail: req.user!.email || null,
      targetUid: claim.claimedByUid || null, claimId: snap.id, hospital: claim.hospital || null, reason,
    });
    await batch.commit();
    res.json({ success: true });
  } catch (e: any) {
    console.error("[admin/hod-reject]", e?.message || e);
    res.status(500).json({ error: "Could not reject the request.", detail: errDetail(e) });
  }
});

// ───────────────────────── credits ─────────────────────────

router.post("/credits/adjust", async (req: AuthRequest, res) => {
  try {
    const uid = str(req.body?.uid);
    const delta = Number(req.body?.delta);
    const reason = str(req.body?.reason);
    if (!uid) return res.status(400).json({ error: "Choose a doctor." });
    if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 10000) return res.status(400).json({ error: "Change must be a whole number between -10000 and 10000, not 0." });
    if (reason.length < 3 || reason.length > 300) return res.status(400).json({ error: "Give a reason (3 to 300 characters)." });

    const userRef = db.collection("users").doc(uid);
    const result = await db.runTransaction(async (tx: any) => {
      const snap = await tx.get(userRef);
      if (!snap.exists) return null;
      const before = numOr0(snap.data()?.aiCredits);
      const after = Math.max(0, before + delta);
      const now = new Date().toISOString();
      tx.update(userRef, { aiCredits: after });
      tx.set(db.collection("adminAuditLog").doc(), {
        at: now, action: "credits_adjusted", actorUid: req.user!.uid, actorEmail: req.user!.email || null,
        targetUid: uid, delta, applied: after - before, before, after, reason,
      });
      return { before, after };
    });
    if (!result) return res.status(404).json({ error: "That doctor has no profile yet." });
    res.json({ success: true, ...result });
  } catch (e: any) {
    console.error("[admin/credits]", e?.message || e);
    res.status(500).json({ error: "Could not change credits.", detail: errDetail(e) });
  }
});

// ───────────────────────── AI usage ─────────────────────────

router.get("/usage", async (req, res) => {
  try {
    const days = rangeDays(req.query);
    const from = sinceDay(days);
    const [usage, profiles] = await Promise.all([loadUsage(from), allDocs("users")]);
    const nameByKey = new Map(profiles.map(p => [usageKey(p.id), { uid: p.id, name: str(p.name), email: str(p.email) }]));
    const rows = Object.entries<any>(usage.byFeatureModel).map(([k, v]) => ({
      feature: usage.labels[k]?.feature || k, provider: usage.labels[k]?.provider || "", model: usage.labels[k]?.model || "",
      calls: v.calls, failed: v.failed, inputTokens: v.inputTokens, outputTokens: v.outputTokens,
      audioSeconds: Math.round(v.audioSeconds), costInr: money(v.costInr),
    })).sort((a, b) => b.costInr - a.costInr || b.calls - a.calls);
    const byUser = Object.entries(usage.byUser).map(([k, v]) => ({
      ...(nameByKey.get(k) || { uid: k === "_anonymous" ? "" : k, name: k === "_anonymous" ? "Not signed in / background" : "", email: "" }),
      calls: v.calls, costInr: money(v.costInr),
    })).sort((a, b) => b.costInr - a.costInr).slice(0, 100);
    const daily = Object.entries(usage.byDayProvider).map(([day, p]) => ({ day, ...Object.fromEntries(Object.entries(p).map(([k, v]) => [k, money(v)])) }))
      .sort((a, b) => a.day.localeCompare(b.day));
    res.json({
      days, from, usdInrRate: usdToInrRate(),
      totals: { ...usage.totals, costInr: money(usage.totals.costInr) },
      byProvider: Object.entries(usage.byProvider).map(([provider, v]) => ({ provider, ...v, costInr: money(v.costInr) })).sort((a, b) => b.costInr - a.costInr),
      rows, byUser, daily, daysWithData: usage.daysWithData,
    });
  } catch (e: any) {
    console.error("[admin/usage]", e?.message || e);
    res.status(500).json({ error: "Could not load AI usage.", detail: errDetail(e) });
  }
});

// ───────────────────────── provider dues ─────────────────────────

const PROVIDERS = [
  { id: "anthropic", name: "Anthropic (Claude)", usageKey: "anthropic", kind: "prepaid" },
  { id: "openai", name: "OpenAI", usageKey: "openai", kind: "prepaid" },
  { id: "sarvam", name: "Sarvam (speech)", usageKey: "sarvam", kind: "prepaid" },
  { id: "google_ai", name: "Google Gemini (AI)", usageKey: "google", kind: "postpaid" },
  { id: "google_cloud", name: "Google Cloud (Cloud Run, Firestore)", usageKey: null, kind: "postpaid" },
  { id: "razorpay", name: "Razorpay fees", usageKey: null, kind: "deducted" },
  { id: "hostinger", name: "Hostinger & other fixed costs", usageKey: null, kind: "fixed" },
] as const;

router.get("/providers", async (_req, res) => {
  try {
    const entries = new Map((await allDocs("providerBalances")).map(e => [e.id, e]));
    const today = istDay();
    const monthStart = `${today.slice(0, 7)}-01`;
    const entryDays = [...entries.values()].map(e => str(e.enteredDay)).filter(Boolean);
    const earliest = [monthStart, sinceDay(7), ...entryDays].sort()[0];
    const floor = sinceDay(120);
    const snap = await db.collection("aiUsageDaily").where("day", ">=", earliest < floor ? floor : earliest).get();
    const days = snap.docs.map((d: any) => d.data() || {});
    const spend = (p: string, from: string) => days.filter(d => d.day >= from).reduce((s, d) => s + numOr0(d.byProvider?.[p]?.costInr), 0);

    const rows = PROVIDERS.map(p => {
      const e = entries.get(p.id);
      const month = p.usageKey ? money(spend(p.usageKey, monthStart)) : null;
      const last7 = p.usageKey ? spend(p.usageKey, sinceDay(7)) : 0;
      const sinceEntry = p.usageKey && e?.enteredDay ? money(spend(p.usageKey, e.enteredDay)) : null;
      const entered = typeof e?.amountInr === "number" ? e.amountInr : null;
      const left = p.kind === "prepaid" && entered !== null && sinceEntry !== null ? money(entered - sinceEntry) : null;
      const perDay = last7 / 7;
      return {
        id: p.id, name: p.name, kind: p.kind,
        spentThisMonth: month, spentLast7Days: p.usageKey ? money(last7) : null,
        entered: e ? { amountInr: entered, note: str(e.note), enteredAt: e.enteredAt || null, enteredDay: e.enteredDay || null } : null,
        spentSinceEntry: sinceEntry,
        estimatedBalanceLeft: left,
        daysLeftAtCurrentUse: left !== null && perDay > 0 ? Math.max(0, Math.floor(left / perDay)) : null,
      };
    });
    res.json({ asOf: new Date().toISOString(), month: today.slice(0, 7), providers: rows });
  } catch (e: any) {
    console.error("[admin/providers]", e?.message || e);
    res.status(500).json({ error: "Could not load provider dues.", detail: errDetail(e) });
  }
});

router.post("/providers/:id", async (req: AuthRequest, res) => {
  try {
    const p = PROVIDERS.find(x => x.id === req.params.id);
    if (!p) return res.status(404).json({ error: "Unknown provider." });
    const amountInr = Number(req.body?.amountInr);
    const note = str(req.body?.note).slice(0, 200);
    if (!Number.isFinite(amountInr) || amountInr < 0 || amountInr > 10_000_000) return res.status(400).json({ error: "Enter an amount in rupees." });
    const now = new Date();
    const entry = { amountInr: money(amountInr), note, kind: p.kind, enteredAt: now.toISOString(), enteredDay: istDay(now), enteredBy: req.user!.email || null };
    await db.collection("providerBalances").doc(p.id).set(entry);
    await adminAudit(req, "provider_balance_entered", { provider: p.id, amountInr: entry.amountInr, note });
    res.json({ success: true });
  } catch (e: any) {
    console.error("[admin/providers:set]", e?.message || e);
    res.status(500).json({ error: "Could not save.", detail: errDetail(e) });
  }
});

// ───────────────────────── revenue ─────────────────────────

async function buildRevenue(days: number) {
  const fromIso = istDayStartIso(sinceDay(days));
  const [ledgerSnap, refundSnap, autopay, mismatches, intentMismatch] = await Promise.all([
    db.collection("creditLedger").where("createdAt", ">=", fromIso).get(),
    db.collection("creditRefunds").where("at", ">=", fromIso).get(),
    allDocs("autopaySubscriptions"),
    db.collection("autopayMismatches").get(),
    db.collection("paymentIntents").where("status", "==", "mismatch").get(),
  ]);
  const ledger = ledgerSnap.docs.map((d: any) => ({ id: d.id, ...(d.data() || {}) }));
  const refunds = refundSnap.docs.map((d: any) => d.data() || {});
  const type = (l: any) => (l.source === "autopay" ? "Renewal ₹350" : l.kind === "plan" ? "Activation ₹600" : "Credit recharge");
  const totals = { grossInr: 0, refundsInr: 0, netInr: 0, payments: ledger.length, activations: 0, renewals: 0, recharges: 0, creditsSold: 0 };
  for (const l of ledger) {
    totals.grossInr += numOr0(l.amountPaise) / 100;
    totals.creditsSold += numOr0(l.creditsGranted);
    const t = type(l);
    if (t.startsWith("Renewal")) totals.renewals++; else if (t.startsWith("Activation")) totals.activations++; else totals.recharges++;
  }
  totals.refundsInr = refunds.reduce((s, r) => s + numOr0(r.amountPaise) / 100, 0);
  totals.netInr = money(totals.grossInr - totals.refundsInr);
  totals.grossInr = money(totals.grossInr); totals.refundsInr = money(totals.refundsInr);

  const statusCounts: Record<string, number> = {};
  for (const a of autopay) statusCounts[String(a.status || "unknown")] = (statusCounts[String(a.status || "unknown")] || 0) + 1;
  const autopayIssues = autopay.filter(a => ["pending", "halted"].includes(String(a.status)) || (a.lastFailureAt && a.lastFailureAt >= fromIso))
    .map(a => ({ uid: a.id, status: a.status, lastFailureAt: a.lastFailureAt || null, nextChargeAt: a.nextChargeAt || null }));
  const problems = [
    ...mismatches.docs.map((d: any) => ({ source: "AutoPay", id: d.id, ...(d.data() || {}) })),
    ...intentMismatch.docs.map((d: any) => ({ source: "Checkout", id: d.id, uid: d.data()?.uid, reason: d.data()?.mismatchReason, at: d.data()?.updatedAt })),
  ].map(p => ({ source: p.source, id: p.id, uid: p.uid || null, reason: p.reason || "", at: p.at || null }));

  const payments = ledger.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 300).map(l => ({
    paymentId: l.paymentId || l.id, uid: l.uid || null, type: type(l), amountInr: numOr0(l.amountPaise) / 100,
    credits: numOr0(l.creditsGranted), refundedInr: numOr0(l.refundedPaise) / 100, at: l.createdAt || null,
  }));
  return { totals, payments, autopay: { statusCounts, issues: autopayIssues }, problems };
}

router.get("/revenue", async (req, res) => {
  try {
    const days = rangeDays(req.query);
    const r = await buildRevenue(days);
    const profiles = await allDocs("users");
    const who = new Map(profiles.map(p => [p.id, { name: str(p.name), email: str(p.email) }]));
    const named = (x: any) => ({ ...x, name: who.get(x.uid)?.name || "", email: who.get(x.uid)?.email || "" });
    res.json({ days, ...r, payments: r.payments.map(named), autopay: { ...r.autopay, issues: r.autopay.issues.map(named) }, problems: r.problems.map(named) });
  } catch (e: any) {
    console.error("[admin/revenue]", e?.message || e);
    res.status(500).json({ error: "Could not load revenue.", detail: errDetail(e) });
  }
});

// ───────────────────────── overview ─────────────────────────

router.get("/overview", async (req, res) => {
  try {
    const days = rangeDays(req.query);
    const from = sinceDay(days);
    const fromIso = istDayStartIso(from);
    const [{ rows: users, authWarning }, usage, revenue, pendingHod, casesTotal, casesInRange, creditUseSnap, directory] = await Promise.all([
      buildUsers(), loadUsage(from), buildRevenue(days),
      db.collection("hodClaimRequests").where("status", "==", "pending").count().get(),
      db.collection("cases").count().get(),
      db.collection("cases").where("createdAt", ">=", fromIso).count().get(),
      // Credits are compared with AI cost only from the first day AI cost was logged, so days before logging can't skew it.
      db.collection("aiUsageDaily").orderBy("day").limit(1).get().then((first: any) => {
        const firstDay = first.empty ? null : String(first.docs[0].data()?.day || first.docs[0].id);
        const startIso = firstDay ? istDayStartIso(firstDay > from ? firstDay : from) : fromIso;
        return db.collection("creditUsage").where("at", ">=", startIso).get();
      }),
      allDocs("hospital_directory"),
    ]);

    const teamHospitals = new Set(users.filter(u => u.workspace === "Hospital team" && u.hospitalId).map(u => u.hospitalId));
    const creditsByUid: Record<string, number> = {};
    for (const d of creditUseSnap.docs) {
      const c = d.data() || {};
      creditsByUid[c.uid] = (creditsByUid[c.uid] || 0) + numOr0(c.cost);
    }
    const creditsUsed = Object.values(creditsByUid).reduce((s, n) => s + n, 0);
    const costOfChargedUse = Object.keys(creditsByUid).reduce((s, uid) => s + numOr0(usage.byUser[usageKey(uid)]?.costInr), 0);

    const plans: Record<string, number> = {};
    for (const u of users) plans[u.plan] = (plans[u.plan] || 0) + 1;

    res.json({
      asOf: new Date().toISOString(), days, from, warning: authWarning || null,
      users: {
        total: users.length,
        newInRange: users.filter(u => u.createdAt && u.createdAt >= fromIso).length,
        activeInRange: users.filter(u => u.lastActiveAt && u.lastActiveAt >= fromIso).length,
        plans,
        locationMissing: users.filter(u => !u.state).length,
      },
      hospitals: {
        withTeams: teamHospitals.size,
        inDirectory: directory.length,
        verifiedInDirectory: directory.filter(d => d.status === "verified").length,
      },
      cases: { total: casesTotal.data().count, inRange: casesInRange.data().count },
      revenue: revenue.totals,
      ai: {
        costInr: money(usage.totals.costInr), calls: usage.totals.calls, failed: usage.totals.failed, daysWithData: usage.daysWithData,
        byProvider: Object.entries(usage.byProvider).map(([provider, v]) => ({ provider, costInr: money(v.costInr), calls: v.calls })).sort((a, b) => b.costInr - a.costInr),
      },
      profitAfterAi: money(revenue.totals.netInr - usage.totals.costInr),
      costPerCredit: {
        creditsUsed, costInr: money(costOfChargedUse),
        perCredit: creditsUsed >= 20 && costOfChargedUse > 0 ? money(costOfChargedUse / creditsUsed) : null,
        priceInr: RUPEES_PER_CREDIT, targetInr: TARGET_COST_PER_CREDIT_RUPEES,
      },
      alerts: {
        hodPending: pendingHod.data().count,
        autopayIssues: revenue.autopay.issues.length,
        paymentProblems: revenue.problems.length,
      },
      recentSignups: users.slice(0, 6).map(u => ({ uid: u.uid, name: u.name, email: u.email, hospital: u.hospital, place: u.place, district: u.district, state: u.state, plan: u.plan, createdAt: u.createdAt })),
    });
  } catch (e: any) {
    console.error("[admin/overview]", e?.message || e);
    res.status(500).json({ error: "Could not load the overview.", detail: errDetail(e) });
  }
});

// ───────────────────────── audit ─────────────────────────

router.get("/audit", async (_req, res) => {
  try {
    // 4 Dec 2026: most team events are stamped "createdAt" (only a few "timestamp"); ordering by
    // "timestamp" alone hid them (join requests, approvals, team created…). Read both and merge.
    const [admin, teamTs, teamCa, roles] = await Promise.all([
      db.collection("adminAuditLog").orderBy("at", "desc").limit(150).get(),
      db.collection("teamAuditLog").orderBy("timestamp", "desc").limit(150).get(),
      db.collection("teamAuditLog").orderBy("createdAt", "desc").limit(200).get(),
      db.collection("roleChangeLog").limit(300).get(),
    ]);
    const teamSeen = new Set<string>();
    const team = { docs: [...teamTs.docs, ...teamCa.docs].filter((d: any) => (teamSeen.has(d.id) ? false : (teamSeen.add(d.id), true))) };
    const pick = (x: any, ...keys: string[]) => keys.map(k => x?.[k]).find(v => typeof v === "string" && v) || "";
    const SKIP = new Set(["at", "timestamp", "createdAt", "changedAt", "action", "actorUid", "actorEmail", "actorRole"]);
    const detail = (x: any) => Object.entries(x).filter(([k, v]) => !SKIP.has(k) && v !== null && v !== "" && typeof v !== "object")
      .slice(0, 8).map(([k, v]) => `${k}: ${v}`).join(" · ");
    const rows = [
      ...admin.docs.map((d: any) => ({ source: "Admin", ...(d.data() || {}) })),
      ...team.docs.map((d: any) => ({ source: "Team", ...(d.data() || {}) })),
      ...roles.docs.map((d: any) => ({ source: "Role change", ...(d.data() || {}) })),
    ].map((x: any) => ({
      source: x.source,
      at: pick(x, "at", "timestamp", "changedAt", "createdAt") || null,
      action: pick(x, "action", "type", "event") || (x.source === "Role change" ? "role_change" : ""),
      actor: pick(x, "actorEmail", "changedByEmail", "changedBy", "actorUid"),
      detail: detail(x),
    })).sort((a, b) => String(b.at || "").localeCompare(String(a.at || ""))).slice(0, 300);
    res.json({ rows });
  } catch (e: any) {
    console.error("[admin/audit]", e?.message || e);
    res.status(500).json({ error: "Could not load the audit log.", detail: errDetail(e) });
  }
});

// ───────────────────────── team actions via /api/admin ─────────────────────────
// The portal sends its team actions (badge, switch on, join requests, HOD approval) through /api/admin,
// so they work on any address that reaches the admin API (admin.ermate.in forwards /api/admin only).
// Each one runs the SAME existing /api/team handler, with its own checks; nothing is duplicated.
// update-role and set-team-admin are the same handlers a Team Admin uses; they already accept a platform admin (Team health fixes, 8 Dec 2026).
const TEAM_ACTIONS = new Set(["verify-team", "activate-waiting-teams", "approve-member", "decline-member", "approve-hod-claim", "update-role", "set-team-admin"]);
router.post("/team/:action", (req: any, res, next) => {
  const action = String(req.params.action || "");
  if (!TEAM_ACTIONS.has(action)) return res.status(404).json({ error: "Unknown team action." });
  req.url = `/${action}`;
  return (teamRouter as any)(req, res, next);
});

// ───────────────────────── activity feed (4 Dec 2026) ─────────────────────────
// Everything that happens across ErMate, newest first, with an unread badge for important items
// (sign-ups, teams created, join requests, approvals, leaving, HOD requests, payments).
async function loadActivity(days: number) {
  const sinceIso = new Date(Date.now() - days * 86400000).toISOString();
  const [authUsers, profiles, teamCa, teamTs, hod, ledger] = await Promise.all([
    listAuthUsers().catch(() => new Map<string, any>()),
    allDocs("users"),
    db.collection("teamAuditLog").where("createdAt", ">=", sinceIso).get(),
    db.collection("teamAuditLog").where("timestamp", ">=", sinceIso).get(),
    db.collection("hodClaimRequests").where("createdAt", ">=", sinceIso).get(),
    db.collection("creditLedger").where("createdAt", ">=", sinceIso).get(),
  ]);
  const prof = new Map(profiles.map((p: any) => [p.id, p]));
  const names = new Map<string, { name: string; email: string }>();
  for (const p of profiles) names.set(p.id, { name: str(p.name), email: str(p.email) });
  const signups: any[] = [];
  for (const [uid, a] of authUsers as Map<string, any>) {
    const created = a?.metadata?.creationTime ? new Date(a.metadata.creationTime).toISOString() : null;
    if (!created || created < sinceIso) continue;
    const p: any = prof.get(uid) || {};
    signups.push({ uid, name: str(p.name) || str(a.displayName), email: str(a.email) || str(p.email), createdAt: created, hospital: str(p.workplaceName) || str(p.hospitalLabel) || str(p.hospital), place: str(p.place) });
    if (!names.has(uid)) names.set(uid, { name: str(a.displayName), email: str(a.email) });
  }
  const ev = new Map<string, any>();
  for (const d of [...teamCa.docs, ...teamTs.docs]) ev.set(d.id, { id: d.id, ...(d.data() || {}) });
  return buildActivity({
    sinceIso, signups, teamEvents: [...ev.values()],
    hodClaims: hod.docs.map((d: any) => ({ id: d.id, ...(d.data() || {}) })),
    payments: ledger.docs.map((d: any) => ({ id: d.id, ...(d.data() || {}) })),
    names,
  });
}

router.get("/activity", async (req: AuthRequest, res) => {
  try {
    const days = Math.min(60, Math.max(1, Number(req.query.days) || 14));
    const items = await loadActivity(days);
    const seenSnap = await db.collection("admin_prefs").doc(req.user!.uid).get();
    const seenAt = str(seenSnap.exists ? (seenSnap.data() as any)?.activitySeenAt : "");
    res.json({ days, items: items.slice(0, 500), seenAt, unread: unreadCount(items, seenAt) });
  } catch (e: any) {
    console.error("[admin/activity]", e?.message || e);
    res.status(500).json({ error: "Could not load activity.", detail: errDetail(e) });
  }
});

// Light check for the menu badge (last 7 days).
router.get("/activity/unread", async (req: AuthRequest, res) => {
  try {
    const items = await loadActivity(7);
    const seenSnap = await db.collection("admin_prefs").doc(req.user!.uid).get();
    const seenAt = str(seenSnap.exists ? (seenSnap.data() as any)?.activitySeenAt : "");
    const fresh = items.filter((i) => i.important && i.at > seenAt);
    res.json({ unread: fresh.length, latest: fresh.slice(0, 3).map((i) => ({ title: i.title, detail: i.detail, at: i.at })) });
  } catch (e: any) {
    res.status(500).json({ error: "Could not check activity.", detail: errDetail(e) });
  }
});

router.post("/activity/seen", async (req: AuthRequest, res) => {
  try {
    const at = new Date().toISOString();
    await db.collection("admin_prefs").doc(req.user!.uid).set({ activitySeenAt: at }, { merge: true });
    res.json({ success: true, seenAt: at });
  } catch (e: any) {
    res.status(500).json({ error: "Could not save.", detail: errDetail(e) });
  }
});

router.get("/me", (req: AuthRequest, res) => {
  res.json({ ok: true, email: req.user?.email || null });
});

// ───────────────────────── Team health (read-only) ─────────────────────────
/**
 * Step 6 Team fix (2 Dec 2026): READ-ONLY reconciliation report. Changes nothing.
 * A mismatch is never a reason to raise anyone's authority automatically: each row is for the
 * platform admin to review and fix by hand (Team page → change designation / admin).
 */
const teamActive = (s: unknown) => ["active", "active (joined)"].includes(String(s || "").trim().toLowerCase());
const TEAM_HEALTH_HOD_ROLES = new Set(["hod", "hod / department lead", "hod / shift lead"]);
// Re-audit: also catch custom wording like "HOD & Consultant Emergency Medicine" or "Head of Department".
// Rows are candidates for review only — never proof, never an automatic change.
const isHodDesignation = (r: unknown) => {
  const t = String(r || "").trim().toLowerCase();
  return TEAM_HEALTH_HOD_ROLES.has(t) || /\bhod\b/.test(t) || /head of (the )?(emergency )?department/.test(t) || /department (head|lead)/.test(t);
};
const roleKey = (r: unknown) => String(r || "").trim().toLowerCase().replace(/_/g, " ");
// TEAM-14 (re-audit): effective admin = EXACTLY the backend rule (isTeamAdmin() in team.routes.ts):
// explicit flags, or a verified member whose role is one of the exact HOD labels. The broad HOD
// matching above is for spotting designation differences only, never for deciding who is admin.
const effectiveAdmin = (m: any) =>
  teamActive(m?.status) && (m.isTeamAdmin === true || m.teamRole === "admin" || m.isAdmin === true ||
    (m.membershipVerified === true && TEAM_HEALTH_HOD_ROLES.has(String(m.role || "").trim().toLowerCase())));
const nameKeyOf = (t: string) => String(t || "").toLowerCase().replace(/[.'’`]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
// Batch 4 (15 Dec 2026): the ONLY two status spellings firestore.rules accept as an active member.
const RULES_ACTIVE = new Set(["active", "Active (Joined)"]);
// Collections where old records are shared by hospital NAME (firestore.rules canAccessLegacyHospital /
// sameHospital), not by team id. Counts only — no patient content leaves the database.
const LEGACY_NAME_COLLECTIONS = ["cases", "handovers", "handoverPatients", "handover_patients", "quick_paste_patients"];

router.get("/team-health", async (_req, res) => {
  try {
    // TEAM-A24 (15 Dec 2026): every scan reports whether it was complete, truncated (hit its limit) or
    // failed — a failed or partial scan is never shown as "none found".
    const MEMBER_LIMIT = 10000, TEAM_LIMIT = 5000, LEGACY_LIMIT = 20000;
    const [membersSnap, teamsSnap] = await Promise.all([
      db.collection("team_members").limit(MEMBER_LIMIT).get(),
      db.collection("teams").limit(TEAM_LIMIT).get(),
    ]);
    const scanStatus: Record<string, { status: "complete" | "truncated" | "failed"; read: number; limit: number; error?: string }> = {
      team_members: { status: membersSnap.docs.length >= MEMBER_LIMIT ? "truncated" : "complete", read: membersSnap.docs.length, limit: MEMBER_LIMIT },
      teams: { status: teamsSnap.docs.length >= TEAM_LIMIT ? "truncated" : "complete", read: teamsSnap.docs.length, limit: TEAM_LIMIT },
    };
    const members = membersSnap.docs.map((d: any) => ({ id: d.id, ...d.data() }));
    const teams = new Map<string, any>(teamsSnap.docs.map((d: any) => [d.id, { id: d.id, ...d.data() }]));

    const userRefs = members.map((m: any) => db.collection("users").doc(m.id));
    const users = new Map<string, any>();
    for (let i = 0; i < userRefs.length; i += 300) {
      const chunk = userRefs.slice(i, i + 300);
      if (!chunk.length) continue;
      const snaps = await db.getAll(...chunk);
      snaps.forEach((s: any) => { if (s.exists) users.set(s.id, s.data()); });
    }

    const who = (m: any) => ({
      uid: m.id, name: m.name || users.get(m.id)?.name || "", email: m.email || "",
      teamId: m.teamId || m.hospitalId || "", teamName: m.teamName || m.hospitalName || "",
      status: m.status || "", teamRole: m.role || "", profileRole: users.get(m.id)?.displayRole || "",
    });

    const hodDowngraded: any[] = [];
    const designationMismatch: any[] = [];
    const adminFlagConflicts: any[] = [];
    const badInstitutionMirror: any[] = [];
    const stalePending: any[] = [];
    const byTeam = new Map<string, any[]>();
    const now = Date.now();

    for (const m of members) {
      const u = users.get(m.id) || {};
      const teamId = String(m.teamId || m.hospitalId || "");
      if (teamActive(m.status) && teamId) {
        if (!byTeam.has(teamId)) byTeam.set(teamId, []);
        byTeam.get(teamId)!.push(m);
      }
      const profileRole = String(u.displayRole || "");
      if (teamActive(m.status) && profileRole) {
        if (isHodDesignation(profileRole) && !isHodDesignation(m.role)) hodDowngraded.push(who(m));
        else if (!isHodDesignation(profileRole) && roleKey(profileRole) !== roleKey(m.role)) designationMismatch.push(who(m));
      }
      const flags = [m.isTeamAdmin === true, m.teamRole === "admin", m.isAdmin === true];
      if (flags.some(Boolean) && !flags.every(Boolean) && !(m.isAdmin === undefined && flags[0] === flags[1])) {
        adminFlagConflicts.push({ ...who(m), isTeamAdmin: m.isTeamAdmin ?? null, teamRoleFlag: m.teamRole ?? null, legacyIsAdmin: m.isAdmin ?? null });
      }
      if (m.isInstitutionallyVerified === true && teams.get(teamId)?.isInstitutionallyVerified !== true) badInstitutionMirror.push(who(m));
      if (String(m.status || "") === "pending_approval") {
        const at = Date.parse(m.requestedAt || m.createdAt || "");
        if (Number.isFinite(at) && now - at > 30 * 24 * 60 * 60 * 1000) stalePending.push({ ...who(m), requestedAt: m.requestedAt || m.createdAt });
      }
    }

    // ── Batch 4 read-only checks (TEAM-A01 / A07 / A13) ─────────────────────────────────────────────
    // A01: what would change if "admin" required an approved membership everywhere.
    const unverifiedAdmins: any[] = [];          // active + admin flag, but membershipVerified is not true
    const statusSpellingMismatch: any[] = [];    // server treats as active, rules do not
    const conflictingTeamIds: any[] = [];        // hospitalId and teamId disagree
    for (const m of members) {
      const active = teamActive(m.status);
      const adminFlag = m.isTeamAdmin === true || m.teamRole === "admin" || m.isAdmin === true;
      if (active && adminFlag && m.membershipVerified !== true) unverifiedAdmins.push(who(m));
      if (active && !RULES_ACTIVE.has(String(m.status || ""))) statusSpellingMismatch.push({ ...who(m), rawStatus: String(m.status || "") });
      const hid = String(m.hospitalId || "").trim();
      const tid = String(m.teamId || "").trim();
      if (hid && tid && hid !== tid) conflictingTeamIds.push({ ...who(m), hospitalId: hid, teamIdField: tid });
    }

    // A13: teams that are matched to each other by hospital NAME only (one side has no district and no
    // directory id). Today the second doctor is told "your hospital already has a team".
    const nameOnlyHospitalMatches: any[] = [];
    {
      const byName = new Map<string, any[]>();
      for (const [teamId, list] of byTeam) {
        // Only real team records take part in "your hospital already has a team" (server reads teams/*).
        if (!teams.has(teamId)) continue;
        const t = teams.get(teamId) || {};
        const nk = t.hospitalNameKey || nameKeyOf(t.hospitalName || list[0]?.hospitalName || "");
        if (!nk) continue;
        if (!byName.has(nk)) byName.set(nk, []);
        // A13 (option A, 16 Dec 2026): suggest the creator's profile district when it is for this hospital.
        const creator = users.get(String(t.createdByUid || "")) || {};
        const creatorHosp = nameKeyOf(creator.workplaceName || creator.hospitalLabel || creator.hospitalName || creator.hospital || "");
        const suggestedDistrict = !t.district && creatorHosp && creatorHosp === nk ? String(creator.district || "") : "";
        byName.get(nk)!.push({ teamId, teamName: t.teamName || "", hospitalName: t.hospitalName || "", district: t.district || "", directoryId: t.hospitalDirectoryId || "", suggestedDistrict, activeMembers: list.length });
      }
      // A team with neither a directory id nor a district is matched by name alone, so it blocks EVERY
      // hospital of that name (in any district) from creating its own team.
      for (const [nameKey, list] of byName) {
        const weak = list.filter((x) => !x.directoryId && !x.district);
        if (weak.length > 0) nameOnlyHospitalMatches.push({ nameKey, teams: list, missingLocation: weak.length });
      }
    }

    // A07: old records shared by hospital NAME. For each name: how many records, and how many DIFFERENT
    // teams have an active, approved member whose hospitalId / hospitalName / hospital / legacyHospitalNames
    // equals that name exactly (the same test the rules use). 0 = orphan, 1 = safe to move to that team's
    // id, 2+ = ambiguous (another hospital's doctors could read them) → quarantine for review.
    const nameToTeams = new Map<string, Set<string>>();
    for (const m of members) {
      if (!teamActive(m.status) || m.membershipVerified !== true) continue;
      const teamId = String(m.teamId || m.hospitalId || "");
      if (!teamId) continue;
      const names = [m.hospitalId, m.hospitalName, m.hospital, ...(Array.isArray(m.legacyHospitalNames) ? m.legacyHospitalNames : [])]
        .map((x: any) => String(x || "")).filter(Boolean);
      for (const n of new Set(names)) {
        if (!nameToTeams.has(n)) nameToTeams.set(n, new Set());
        nameToTeams.get(n)!.add(teamId);
      }
    }
    const legacyByName = new Map<string, Record<string, number>>();
    const legacyScanned: Record<string, number> = {};
    for (const col of LEGACY_NAME_COLLECTIONS) {
      let q: any = db.collection(col);
      if (typeof q.select === "function") q = q.select("hospital", "workspaceType", "hospitalId");
      let snap: any;
      try {
        snap = await q.limit(LEGACY_LIMIT).get();
        scanStatus[col] = { status: snap.docs.length >= LEGACY_LIMIT ? "truncated" : "complete", read: snap.docs.length, limit: LEGACY_LIMIT };
      } catch (scanErr: any) {
        scanStatus[col] = { status: "failed", read: 0, limit: LEGACY_LIMIT, error: String(scanErr?.message || scanErr).slice(0, 200) };
        legacyScanned[col] = 0;
        continue;
      }
      legacyScanned[col] = snap.docs.length;
      for (const d of snap.docs) {
        const x = d.data() || {};
        if (col === "cases" && x.workspaceType) continue; // modern case: shared by team id, not by name
        const name = String(x.hospital || "");
        if (!name) continue;
        if (!legacyByName.has(name)) legacyByName.set(name, {});
        const counts = legacyByName.get(name)!;
        counts[col] = (counts[col] || 0) + 1;
      }
    }
    const legacyHospitalRecords = [...legacyByName.entries()].map(([name, counts]) => {
      const teamIds = [...(nameToTeams.get(name) || new Set<string>())];
      const records = Object.values(counts).reduce((a, b) => a + b, 0);
      return {
        hospitalName: name, records, counts,
        teams: teamIds.map((id) => ({ teamId: id, teamName: teams.get(id)?.teamName || "" })),
        verdict: teamIds.length === 0 ? "orphan" : teamIds.length === 1 ? "one_team" : "ambiguous",
      };
    }).sort((a, b) => (a.verdict === "ambiguous" ? -1 : 0) - (b.verdict === "ambiguous" ? -1 : 0) || b.records - a.records);
    const legacySummary = {
      names: legacyHospitalRecords.length,
      ambiguous: legacyHospitalRecords.filter((r) => r.verdict === "ambiguous").length,
      oneTeam: legacyHospitalRecords.filter((r) => r.verdict === "one_team").length,
      orphan: legacyHospitalRecords.filter((r) => r.verdict === "orphan").length,
      records: legacyHospitalRecords.reduce((a, r) => a + r.records, 0),
      scanned: legacyScanned,
      // false when any collection failed or hit its limit: the numbers are then NOT the whole picture.
      complete: LEGACY_NAME_COLLECTIONS.every((c) => scanStatus[c]?.status === "complete"),
    };

    const teamsWithoutAdmin: any[] = [];
    for (const [teamId, list] of byTeam) {
      // TEAM-A24: a team counts as having an admin only if that admin is APPROVED (an unapproved legacy
      // flag is listed under "Admins not approved", not treated as a usable admin).
      if (!list.some((m: any) => effectiveAdmin(m) && m.membershipVerified === true)) {
        const t = teams.get(teamId) || {};
        teamsWithoutAdmin.push({ teamId, teamName: t.teamName || list[0]?.teamName || "", hospitalName: t.hospitalName || list[0]?.hospitalName || "", activeMembers: list.length,
          // Who could be appointed: active members only (the server re-checks).
          candidates: list.map((m: any) => ({ uid: m.id, name: m.name || users.get(m.id)?.name || "", email: m.email || "", role: m.role || "" })).slice(0, 60) });
      }
    }

    const groups = new Map<string, any[]>();
    for (const [teamId, list] of byTeam) {
      const t = teams.get(teamId) || {};
      const key = t.hospitalDirectoryId ? `dir:${t.hospitalDirectoryId}` : `name:${t.hospitalNameKey || nameKeyOf(t.hospitalName || list[0]?.hospitalName || "")}|${nameKeyOf(t.district || "")}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push({ teamId, teamName: t.teamName || "", hospitalName: t.hospitalName || "", district: t.district || "", activeMembers: list.length, createdAt: t.createdAt || "" });
    }
    const duplicateHospitalTeams = [...groups.values()].filter(g => g.length > 1);

    // ₹300 Team plan reconciliation (re-audit PAY-TEAM-03 / refunds): payments where charged seats and
    // covered doctors differ, and refunded team payments. Read-only; refunds stay a manual decision.
    // TEAM-A24 (16 Dec 2026): the payment checks report complete / truncated / failed like every other scan;
    // a failed query no longer stops the whole page, and it is never shown as "none found".
    const scanQuery = async (name: string, q: any, limit: number): Promise<any[]> => {
      try {
        const snap = await q.limit(limit).get();
        scanStatus[name] = { status: snap.docs.length >= limit ? "truncated" : "complete", read: snap.docs.length, limit };
        return snap.docs;
      } catch (scanErr: any) {
        scanStatus[name] = { status: "failed", read: 0, limit, error: String(scanErr?.message || scanErr).slice(0, 200) };
        return [];
      }
    };
    const [reviewDocs, teamLedgerDocs, switchedDocs, directoryDocs] = await Promise.all([
      scanQuery("paymentIntents (needs review)", db.collection("paymentIntents").where("needsReview", "==", true), 300),
      scanQuery("creditLedger (team seats)", db.collection("creditLedger").where("kind", "==", "team_seat"), 2000),
      scanQuery("autopaySubscriptions (switched to team)", db.collection("autopaySubscriptions").where("cancelReason", "==", "switch_to_team_plan"), 2000),
      scanQuery("hospital_directory", db.collection("hospital_directory"), 5000),
    ]);
    const reviewSnap = { docs: reviewDocs }, teamLedgerSnap = { docs: teamLedgerDocs }, switchedSnap = { docs: switchedDocs };
    // TEAM-A26: districts the hospital directory lists for each name-only hospital (one spelling to pick from).
    const dirDistrictsByName = new Map<string, Set<string>>();
    for (const d of directoryDocs) {
      const x = d.data() || {};
      const nk = nameKeyOf(x.name || ""), dist = str(x.district).trim();
      if (!nk || !dist) continue;
      if (!dirDistrictsByName.has(nk)) dirDistrictsByName.set(nk, new Set());
      dirDistrictsByName.get(nk)!.add(dist);
    }
    for (const row of nameOnlyHospitalMatches) row.directoryDistricts = [...(dirDistrictsByName.get(row.nameKey) || [])].sort();
    // PAY-TEAM-14: a ₹350 renewal that was already in progress when the doctor switched still went
    // through. The money and the extra paid days are kept (existing AutoPay code); listed for review.
    const chargedAfterSwitch = switchedSnap.docs
      .map((d: any) => ({ uid: d.id, ...(d.data() || {}) }))
      .filter((x: any) => x.lastChargedAt && x.cancelledAt && Date.parse(x.lastChargedAt) > Date.parse(x.cancelledAt))
      .map((x: any) => ({ uid: x.uid, cancelledAt: x.cancelledAt, lastChargedAt: x.lastChargedAt, lastPaymentId: x.lastPaymentId || "" }));
    const teamPaymentsToReview = reviewSnap.docs.map((d: any) => {
      const x = d.data() || {};
      const r = x.reconciliation || {};
      return {
        orderId: d.id, paymentId: x.razorpayPaymentId || "", planKey: x.planKey || "", teamId: x.teamId || "",
        teamName: teams.get(String(x.teamId || ""))?.teamName || "", payerUid: x.uid || "", status: x.status || "",
        amountPaise: x.amountPaise || 0, chargedSeats: r.chargedSeats ?? x.seats ?? null, coveredCount: r.coveredCount ?? null,
        overpaidSeats: r.overpaidSeats ?? null, mismatchReason: x.mismatchReason || "",
        leftBeforePayment: (r.leftBeforePayment || []).length, selfPayingCharged: (r.selfPayingCharged || []).length,
        samePeriodPaid: (r.samePeriodPaidOrders || []).length, paidAfterAbandoned: r.paidAfterAbandoned === true,
        paidWhileTeamCovered: r.paidWhileTeamCovered === true, at: x.fulfilledAt || x.updatedAt || x.createdAt || "",
      };
    });
    const refundedTeamPayments = teamLedgerSnap.docs
      .map((d: any) => ({ id: d.id, ...(d.data() || {}) }))
      .filter((x: any) => Number(x.refundedPaise || 0) > 0)
      .map((x: any) => ({
        paymentId: x.id, teamId: x.teamId || "", teamName: teams.get(String(x.teamId || ""))?.teamName || "",
        source: x.source || "", amountPaise: x.amountPaise || 0, refundedPaise: x.refundedPaise || 0,
        paidUntil: x.paidUntil || "", at: x.lastRefundAt || x.createdAt || "",
      }));

    res.json({
      generatedAt: new Date().toISOString(),
      counts: {
        members: members.length, teams: teams.size,
        hodDowngraded: hodDowngraded.length, designationMismatch: designationMismatch.length,
        adminFlagConflicts: adminFlagConflicts.length, teamsWithoutAdmin: teamsWithoutAdmin.length,
        duplicateHospitalTeams: duplicateHospitalTeams.length, badInstitutionMirror: badInstitutionMirror.length,
        stalePending: stalePending.length,
        teamPaymentsToReview: teamPaymentsToReview.length, refundedTeamPayments: refundedTeamPayments.length,
        chargedAfterSwitch: chargedAfterSwitch.length,
        unverifiedAdmins: unverifiedAdmins.length, statusSpellingMismatch: statusSpellingMismatch.length,
        conflictingTeamIds: conflictingTeamIds.length, nameOnlyHospitalMatches: nameOnlyHospitalMatches.length,
        legacyHospitalNames: legacySummary.names, legacyAmbiguous: legacySummary.ambiguous,
      },
      hodDowngraded, designationMismatch, adminFlagConflicts, teamsWithoutAdmin,
      duplicateHospitalTeams, badInstitutionMirror, stalePending,
      teamPaymentsToReview, refundedTeamPayments, chargedAfterSwitch,
      unverifiedAdmins, statusSpellingMismatch, conflictingTeamIds, nameOnlyHospitalMatches,
      legacyHospitalRecords: legacyHospitalRecords.slice(0, 300), legacySummary,
      scanStatus, scanComplete: Object.values(scanStatus).every((x) => x.status === "complete"),
    });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "Could not build the team health report." });
  }
});

// TEAM-A13 option A (Neeraj, 16 Dec 2026): keep "one team per hospital", but let the platform admin give
// a team its district. A team with no district matches its hospital NAME in every district, so other
// hospitals of that name are wrongly told they "already have a team". This sets teams/{id}.district and
// the team's entry in its hospital_team_locks reservation doc, in one transaction, and writes an audit row.
// Nothing else changes: no members, no cases, no payments.
router.post("/team-location", async (req: AuthRequest, res) => {
  try {
    const teamId = str(req.body?.teamId).trim();
    const typed = str(req.body?.district).replace(/\s+/g, " ").trim();
    const allowNewDistrict = req.body?.allowNewDistrict === true;
    if (!teamId) return res.status(400).json({ error: "Team is required." });
    if (!typed || typed.length > 80 || !/[a-z]/i.test(typed)) return res.status(400).json({ error: "Enter the district (letters, up to 80 characters)." });
    const teamRef = db.collection("teams").doc(teamId);

    // TEAM-A26 (16 Dec 2026): one spelling per district. Use the hospital directory's spelling when the typed
    // district matches one (case, spaces and punctuation ignored). If the directory lists THIS hospital only in
    // other districts, ask the admin to confirm before saving a new one.
    const pre = await teamRef.get();
    if (!pre.exists) return res.status(404).json({ error: "Team not found." });
    const preTeam: any = pre.data() || {};
    const preNameKey = String(preTeam.hospitalNameKey || "") || hospitalKey(preTeam.hospitalName);
    const dirDocs = (await db.collection("hospital_directory").limit(5000).get()).docs.map((d: any) => d.data() || {});
    const typedKey = hospitalKey(typed);
    const known = new Map<string, string>(); // districtKey → directory spelling
    const forThisHospital = new Set<string>();
    for (const d of dirDocs) {
      const dist = str(d.district).trim();
      if (!dist) continue;
      const k = hospitalKey(dist);
      if (!known.has(k)) known.set(k, dist);
      if (preNameKey && hospitalKey(d.name) === preNameKey) forThisHospital.add(dist);
    }
    // Re-saving the district the team already has (e.g. to repair its reservation) keeps that spelling, no question.
    const sameAsNow = !!preTeam.district && hospitalKey(preTeam.district) === typedKey;
    const district = sameAsNow ? String(preTeam.district) : (known.get(typedKey) || typed);
    if (!sameAsNow && forThisHospital.size > 0 && ![...forThisHospital].some((x) => hospitalKey(x) === typedKey) && !allowNewDistrict) {
      return res.status(409).json({ code: "DISTRICT_NOT_IN_DIRECTORY", directoryDistricts: [...forThisHospital].sort(), error: `The hospital directory lists ${str(preTeam.hospitalName) || "this hospital"} in: ${[...forThisHospital].sort().join(", ")}. Check the district, or confirm to save "${district}" anyway.` });
    }

    const result = await db.runTransaction(async (tx: any) => {
      const snap = await tx.get(teamRef);
      if (!snap.exists) { const e: any = new Error("Team not found."); e.status = 404; throw e; }
      const t = snap.data() || {};
      const nameKey = String(t.hospitalNameKey || "") || hospitalKey(t.hospitalName);
      if (!nameKey) { const e: any = new Error("This team has no hospital name."); e.status = 409; throw e; }
      const directoryId = t.hospitalDirectoryId ? String(t.hospitalDirectoryId) : "";
      const lockRefs = hospitalLockDocIds({ nameKey, directoryId: directoryId || undefined }).map((k) => db.collection("hospital_team_locks").doc(k));
      const lockSnaps: any[] = [];
      for (const r of lockRefs) lockSnaps.push(await tx.get(r)); // all reads before writes

      // TEAM-A26: refuse if another LIVE team of this hospital name is already in this district — that would
      // be two teams for one hospital. (Another team with NO district is left alone: it is already flagged on
      // Team Health and gets its own district next; refusing here would deadlock two name-only teams.)
      const sameNameTeams = await tx.get(db.collection("teams").where("hospitalNameKey", "==", nameKey));
      const others = new Map<string, { district: string; teamName: string }>();
      for (const d of sameNameTeams.docs) if (d.id !== teamId) others.set(d.id, { district: str(d.data()?.district), teamName: str(d.data()?.teamName) });
      for (const ls of lockSnaps) {
        const entries = ls.exists && ls.data()?.teams && typeof ls.data().teams === "object" ? ls.data().teams : {};
        for (const [otherId, e] of Object.entries<any>(entries)) if (otherId !== teamId && !others.has(otherId)) others.set(otherId, { district: str(e?.district), teamName: "" });
      }
      for (const [otherId, o] of others) {
        if (!o.district || hospitalKey(o.district) !== hospitalKey(district)) continue;
        const holders = await tx.get(db.collection("team_members").where("hospitalId", "==", otherId));
        if (!holders.docs.some((h: any) => ["active", "Active (Joined)", "Active"].includes(str(h.data()?.status)))) continue;
        const e: any = new Error(`${o.teamName || otherId} is already the ${str(t.hospitalName)} team in ${o.district}. Two teams for one hospital — resolve it under "Same hospital, more than one team" first.`);
        e.status = 409; e.code = "DISTRICT_CONFLICT"; e.otherTeamId = otherId; throw e;
      }

      const previous = t.district ? String(t.district) : "";
      const lockOk = lockSnaps.every((ls) => {
        const e = ls.exists ? ls.data()?.teams?.[teamId] : null;
        return !!e && str(e.district) === district && str(e.nameKey) === nameKey;
      });
      const now = new Date().toISOString();
      const writeLocks = () => {
        for (const r of lockRefs) {
          tx.set(r, { teams: { [teamId]: { teamId, nameKey, district, directoryId, hospitalName: str(t.hospitalName) } }, updatedAt: now }, { merge: true });
        }
      };
      if (previous === district) {
        // TEAM-A26: same district again — repair a missing or stale reservation entry, nothing else.
        if (!lockOk) writeLocks();
        return { unchanged: true, repaired: !lockOk, previous };
      }
      tx.update(teamRef, { district, hospitalNameKey: nameKey, updatedAt: now });
      writeLocks();
      tx.set(db.collection("teamAuditLog").doc(), {
        action: "set_team_district", actorUid: req.user!.uid, actorEmail: req.user!.email || null, actorRole: "platform_admin",
        teamId, hospitalName: t.hospitalName || null, from: previous || null, to: district, timestamp: now,
      });
      tx.set(db.collection("adminAuditLog").doc(), {
        at: now, action: "team_district_set", actorUid: req.user!.uid, actorEmail: req.user!.email || null, teamId, from: previous || null, to: district,
      });
      return { unchanged: false, repaired: false, previous };
    });
    res.json({ ok: true, teamId, district, ...result });
  } catch (e: any) {
    res.status(e?.status || 500).json({ error: e?.status ? e.message : "Could not save the district.", code: e?.code, otherTeamId: e?.otherTeamId, detail: errDetail(e) });
  }
});

export default router;