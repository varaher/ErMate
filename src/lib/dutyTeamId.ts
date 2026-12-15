/**
 * TEAM-A11 step 1 (15 Dec 2026): which team a duty check-in belongs to.
 *
 * Source of truth is the doctor's own team_members record (the "self membership" the app listens to),
 * never the users/{uid} profile copy. A check-in counts for a hospital team only when that membership
 * is active AND approved; otherwise (individual mode, pending request, left, unknown) the answer is ""
 * — never a hospital name, a profile mirror or a previous team id.
 */
const ACTIVE_STATUSES = new Set(["active", "active (joined)"]);

export function dutyTeamIdFrom(selfMembership: any): string {
  if (!selfMembership || typeof selfMembership !== "object") return "";
  const status = String(selfMembership.status || "").trim().toLowerCase();
  if (!ACTIVE_STATUSES.has(status)) return "";
  if (selfMembership.membershipVerified !== true) return "";
  const teamId = String(selfMembership.teamId || "").trim();
  const hospitalId = String(selfMembership.hospitalId || "").trim();
  // Fail closed when the two team fields disagree.
  if (teamId && hospitalId && teamId !== hospitalId) return "";
  return teamId || hospitalId;
}