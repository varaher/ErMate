/**
 * ErMate — account-wide case retrieval (3 Dec 2026, cross-device sync package).
 *
 * ONE plan of authorised case queries, used by the live listener AND manual refresh, so both always return
 * the same registry:
 *   - team      : hospital-workspace cases of the account's active, verified team (hospitalId)
 *   - teamName  : older team cases keyed only by hospital name (when membership has no hospitalId)
 *   - personal  : the account's own individual-workspace cases (ownerUid == uid) — ALSO for team members,
 *                 so cases saved before joining a team never disappear
 * Each query keeps its own last good result: one failing query never empties the list.
 * Records are de-duplicated by Firestore document id only. Ownership fields are never changed here.
 * Pure (no Firebase) — App.tsx turns the plan into Firestore queries.
 */
import type { ClinicalCase } from "../types";

export interface CaseAccessContext {
  uid: string | null;
  email: string;                     // lower-case
  hasActiveHospitalTeam: boolean;
  teamHospitalId: string;            // "" if none
  teamHospitalName: string;          // membership hospital label ("" if none)
  isPlatformAdmin: boolean;
}

export type CaseQueryKey = "team" | "teamName" | "personal";
export interface CaseQuerySpec { key: CaseQueryKey; where: Array<[string, "==", string]> }

export function caseQueryPlan(ctx: CaseAccessContext): CaseQuerySpec[] {
  const plan: CaseQuerySpec[] = [];
  if (ctx.hasActiveHospitalTeam && ctx.teamHospitalId) {
    plan.push({ key: "team", where: [["workspaceType", "==", "hospital"], ["hospitalId", "==", ctx.teamHospitalId]] });
  } else if (ctx.hasActiveHospitalTeam && ctx.teamHospitalName) {
    plan.push({ key: "teamName", where: [["hospital", "==", ctx.teamHospitalName]] });
  }
  if (ctx.uid) plan.push({ key: "personal", where: [["workspaceType", "==", "individual"], ["ownerUid", "==", ctx.uid]] });
  return plan;
}

/** The same client-side authorisation filter the app always applied, per query result. */
export function filterAuthorizedCases(loaded: ClinicalCase[], key: CaseQueryKey, ctx: CaseAccessContext): ClinicalCase[] {
  return loaded.filter((c) => {
    if (!c || !c.id) return false;
    if (key === "personal") {
      return Boolean(ctx.uid && ((c as any).ownerUid === ctx.uid || (c as any).createdByUid === ctx.uid || c.lastEditedBy === ctx.uid))
        || Boolean(ctx.email && c.doctorEmail && c.doctorEmail.trim().toLowerCase() === ctx.email);
    }
    if (ctx.teamHospitalId && (c as any).hospitalId === ctx.teamHospitalId) return true;
    const mine = Boolean(ctx.uid && (c.lastEditedBy === ctx.uid || (c as any).createdByUid === ctx.uid))
      || Boolean(ctx.email && c.doctorEmail && c.doctorEmail.trim().toLowerCase() === ctx.email);
    if (mine) return true;
    const name = ctx.teamHospitalName.trim().toLowerCase();
    return name ? (c.hospital || "").trim().toLowerCase() === name : ctx.isPlatformAdmin;
  });
}

/** Union of every query's last good result, one entry per Firestore id (team copy wins). */
export function mergeCaseParts(parts: Partial<Record<CaseQueryKey, ClinicalCase[]>>): ClinicalCase[] {
  const out = new Map<string, ClinicalCase>();
  for (const key of ["team", "teamName", "personal"] as CaseQueryKey[]) {
    for (const c of parts[key] || []) if (c && c.id && !out.has(c.id)) out.set(c.id, c);
  }
  return Array.from(out.values());
}

// ── Sync status shown to the doctor ───────────────────────────
export interface CaseSyncStatus {
  /** Per query: true when the last snapshot came from the device cache, not the server. */
  fromCache: Partial<Record<CaseQueryKey, boolean>>;
  /** Local writes not yet acknowledged by the server. */
  pendingWrites: boolean;
  /** Last time every query was confirmed by the server (ISO). */
  lastServerConfirmedAt: string | null;
  errors: Partial<Record<CaseQueryKey, string>>;
}
export const EMPTY_SYNC_STATUS: CaseSyncStatus = { fromCache: {}, pendingWrites: false, lastServerConfirmedAt: null, errors: {} };

export type SyncLevel = "verified" | "pending" | "cached" | "failed" | "loading";
export function syncLevel(s: CaseSyncStatus, planKeys: CaseQueryKey[]): SyncLevel {
  if (planKeys.some((k) => s.errors[k])) return "failed";
  if (s.pendingWrites) return "pending";
  if (planKeys.some((k) => s.fromCache[k] === undefined)) return "loading";
  if (planKeys.some((k) => s.fromCache[k])) return "cached";
  return "verified";
}
export const SYNC_TEXT: Record<SyncLevel, string> = {
  verified: "Saved and synchronized — server-confirmed, available on your other devices",
  pending: "Saved on this device — synchronization pending",
  cached: "Showing previously synchronized cases — latest server records not yet confirmed",
  failed: "Synchronization problem — some cases could not be loaded. Retry when connected",
  loading: "Loading cases…",
};

// ── Case synchronization health (read-only, account-scoped) ───
export interface CaseSyncHealth {
  total: number;
  team: number;
  personal: number;
  legacy: number;            // no workspaceType (pre-ownership records)
  archived: number;
  missingOwnership: number;  // neither ownerUid nor hospitalId
  duplicateDisplayIds: string[];
}
export function caseSyncHealth(cases: ClinicalCase[]): CaseSyncHealth {
  const seen = new Map<string, number>();
  for (const c of cases) {
    const d = String((c as any).displayId || "").trim();
    if (d) seen.set(d, (seen.get(d) || 0) + 1);
  }
  return {
    total: cases.length,
    team: cases.filter((c) => (c as any).workspaceType === "hospital").length,
    personal: cases.filter((c) => (c as any).workspaceType === "individual").length,
    legacy: cases.filter((c) => !(c as any).workspaceType).length,
    archived: cases.filter((c) => Boolean(c.archivedAt) || Boolean((c as any).isArchived) || (c.status as string) === "Archived").length,
    missingOwnership: cases.filter((c) => !(c as any).ownerUid && !(c as any).hospitalId).length,
    duplicateDisplayIds: [...seen.entries()].filter(([, n]) => n > 1).map(([d]) => d),
  };
}