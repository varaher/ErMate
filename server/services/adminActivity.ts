/**
 * Admin portal — Activity feed (4 Dec 2026). NEW FILE.
 * One newest-first list of what happens across ErMate, for the platform admin: new sign-ups, teams created,
 * join requests / approvals / leaving, HOD requests, payments, rota sends. Built from records ErMate already
 * keeps (sign-in records, teamAuditLog, hodClaimRequests, creditLedger) — nothing new is stored except
 * when each admin last opened the feed (for the unread badge). Pure and tested directly.
 */
export type ActivityCategory = "users" | "teams" | "payments" | "rota";
export interface ActivityItem { id: string; at: string; category: ActivityCategory; title: string; detail: string; who: string; important: boolean }

const s = (v: any) => (typeof v === "string" ? v : v == null ? "" : String(v));
const title = (t: string) => t.replace(/_/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
const at = (x: any) => s(x.createdAt || x.timestamp || x.at || x.updatedAt);

const TEAM_EVENTS: Record<string, { t: string; cat: ActivityCategory; important: boolean }> = {
  TEAM_CREATED: { t: "Team created", cat: "teams", important: true },
  TEAM_JOIN_REQUESTED: { t: "Join request", cat: "teams", important: true },
  TEAM_JOIN_REQUEST_CANCELLED: { t: "Join request cancelled", cat: "teams", important: false },
  TEAM_MEMBER_APPROVED: { t: "Member approved", cat: "teams", important: true },
  TEAM_MEMBER_DECLINED: { t: "Join request declined", cat: "teams", important: false },
  TEAM_MEMBER_LEFT: { t: "Member left team", cat: "teams", important: true },
  TEAM_MEMBER_REMOVED: { t: "Member removed", cat: "teams", important: true },
  TEAM_MEMBER_ROLE_CHANGED: { t: "Designation changed", cat: "teams", important: false },
  TEAM_INVITE_CREATED: { t: "Invite link created", cat: "teams", important: false },
  TEAM_INVITE_REGENERATED: { t: "Invite link renewed", cat: "teams", important: false },
  TEAM_INVITE_REVOKED: { t: "Invite link revoked", cat: "teams", important: false },
  TEAM_UPDATED: { t: "Team updated", cat: "teams", important: false },
  SWITCH_TO_TEAM_PLAN: { t: "Switched to Team plan", cat: "payments", important: true },
  TEAM_ISSUE_REPORTED: { t: "Teams issue reported", cat: "teams", important: true },
  ROTA_PUBLISHED: { t: "Rota sent", cat: "rota", important: false },
  DUTY_OVERRIDE_SET: { t: "Duty board marked", cat: "rota", important: false },
  DUTY_OVERRIDE_CLEARED: { t: "Duty board mark removed", cat: "rota", important: false },
};

export function buildActivity(input: {
  sinceIso: string;
  signups: { uid: string; name: string; email: string; createdAt: string | null; hospital?: string; place?: string }[];
  teamEvents: any[];
  hodClaims: any[];
  payments: any[];
  names: Map<string, { name: string; email: string }>;
}): ActivityItem[] {
  const out: ActivityItem[] = [];
  const nameOf = (uid: string, email = "") => { const p = input.names.get(uid); return p?.name || p?.email || email || uid || ""; };

  for (const u of input.signups) {
    if (!u.createdAt || u.createdAt < input.sinceIso) continue;
    const where = [u.hospital, u.place].filter(Boolean).join(", ");
    out.push({ id: `signup:${u.uid}`, at: u.createdAt, category: "users", title: "New sign-up", detail: `${u.name || u.email || "New doctor"}${where ? ` — ${where}` : ""}`, who: u.email, important: true });
  }
  for (const e of input.teamEvents) {
    const type = s(e.eventType || e.action || e.type);
    const when = at(e);
    if (!type || !when || when < input.sinceIso) continue;
    const meta = TEAM_EVENTS[type] || { t: title(type), cat: "teams" as ActivityCategory, important: false };
    const team = s(e.teamName || e.hospitalName || e.hospital || e.teamId || e.hospitalId);
    const target = s(e.targetEmail) && s(e.targetEmail) !== s(e.actorEmail) ? s(e.targetEmail) : "";
    const role = s(e.targetRole || e.newRole || e.role);
    let detail = team;
    if (type === "TEAM_JOIN_REQUESTED") detail = `${s(e.actorEmail) || nameOf(s(e.actorUid))} → ${team}${role ? ` (${role})` : ""}`;
    else if (target) detail = `${target}${team ? ` · ${team}` : ""}${role ? ` (${role})` : ""}`;
    else if (type === "TEAM_ISSUE_REPORTED") detail = `${team ? `${team}: ` : ""}${s(e.text)}`;
    else if (type === "ROTA_PUBLISHED") detail = `${team || s(e.teamId)} · ${Number(e.saved) || 0} saved, ${Number(e.cancelled) || 0} cancelled`;
    out.push({ id: `team:${s(e.id) || `${type}:${when}:${s(e.actorUid)}`}`, at: when, category: meta.cat, title: meta.t, detail, who: s(e.actorEmail) || nameOf(s(e.actorUid)), important: meta.important });
  }
  for (const c of input.hodClaims) {
    const when = s(c.createdAt);
    if (!when || when < input.sinceIso) continue;
    out.push({ id: `hod:${s(c.id)}`, at: when, category: "teams", title: c.status === "pending" ? "HOD request (waiting)" : `HOD request ${s(c.status)}`, detail: `${s(c.claimedByName) || s(c.claimedByEmail)} — ${s(c.hospital)}`, who: s(c.claimedByEmail), important: c.status === "pending" });
  }
  for (const p of input.payments) {
    const when = s(p.createdAt);
    if (!when || when < input.sinceIso) continue;
    const kind = p.source === "autopay" ? "Renewal" : p.kind === "plan" ? "Plan activation" : /team/i.test(s(p.kind) + s(p.source)) ? "Team plan" : "Credit recharge";
    const inr = Math.round((Number(p.amountPaise) || 0) / 100);
    out.push({ id: `pay:${s(p.paymentId || p.id)}`, at: when, category: "payments", title: `Payment ₹${inr.toLocaleString("en-IN")}`, detail: `${kind} — ${nameOf(s(p.uid))}`, who: nameOf(s(p.uid)), important: true });
  }
  const seen = new Set<string>();
  return out.filter((x) => (seen.has(x.id) ? false : (seen.add(x.id), true))).sort((a, b) => b.at.localeCompare(a.at));
}

/** Unread = important items newer than the admin's last visit. */
export const unreadCount = (items: ActivityItem[], seenAt: string) => items.filter((i) => i.important && i.at > (seenAt || "")).length;