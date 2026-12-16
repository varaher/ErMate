// ============================================================
// ErMate — Authoritative Versioned Handover Snapshot Engine (Phase B1, 16 Dec 2026)
// ============================================================
// Pure, deterministic, zero-DOM, zero-React state machine for the reviewed
// Handover snapshot. Replaces fragile ad-hoc row merging across exports,
// eliminates cross-source contamination, respects intentional empty sheets
// and tombstones (`removedIds`), prevents departed patients from leaking onto
// active final outputs, detects source clinical updates (`staleRowIds` / `staleDiffs`),
// and enforces optimistic concurrency versioning across tabs/devices and AI suggestions.

import { sortRowsByBedNumber, type HandoverTableRow } from "./handoverCanonical";

export type HandoverSourceType = "registry" | "quickpaste";

export interface HandoverShiftMeta {
  date: string;
  from: string;
  to: string;
  time: string;
  /** True when clinician explicitly chose a non-today / historical shift date. */
  isHistoricalDate?: boolean;
}

export interface StaleFieldDiff {
  field: string;
  label: string;
  reviewedValue: string;
  freshValue: string;
}

export interface StaleRowDiff {
  rowId: string;
  bed: string;
  previousRevision: string;
  currentRevision: string;
  changedFields: StaleFieldDiff[];
}

export interface HandoverSnapshotState {
  snapshotId: string;
  version: number;
  /** True once a sheet has been opened/reviewed for this source; distinguishes intentionally empty from never initialized. */
  initialized: boolean;
  sourceType: HandoverSourceType;
  ownerUid: string;
  workspaceScope: string;
  shiftMeta: HandoverShiftMeta;
  rows: HandoverTableRow[];
  rowOrder: string[];
  /** Explicit clinician removals (tombstones) — never resurrected automatically. */
  removedIds: string[];
  /** Source revision per rowId at the time it was loaded/accepted into this reviewed snapshot. */
  sourceCaseRevisions: Record<string, string>;
  /** Reviewed rows whose underlying source case changed clinically since review. */
  staleRowIds: string[];
  staleDiffs: StaleRowDiff[];
  /** Reviewed rows whose underlying source patient has physically departed / left eligibility. */
  departedRowIds: string[];
  /** Newly eligible source patients not yet added to the reviewed snapshot. */
  newAvailableIds: string[];
  lastReviewedAt: string;
  updatedAt: string;
}

const TRACKED_DIFF_FIELDS: Array<{ field: keyof HandoverTableRow; label: string }> = [
  { field: "vitals", label: "Latest vitals" },
  { field: "o2Delivery", label: "Oxygen delivery" },
  { field: "diagnosis", label: "Diagnosis" },
  { field: "results", label: "Investigation results" },
  { field: "investigationsSent", label: "Investigations listed/ordered" },
  { field: "planDone", label: "Treatment given / done" },
  { field: "planToBeDone", label: "Pending tasks / orders" },
  { field: "abcde", label: "Initial assessment (ABCDE)" },
  { field: "disposition", label: "Disposition" },
  { field: "bystander", label: "Bystander update" },
  { field: "alerts", label: "Alerts" },
  { field: "checks", label: "Checks before acting" },
];

const clean = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

function dedupIds(ids: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    const k = clean(id);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
  }
  return out;
}

export function createEmptyHandoverSnapshot(opts: {
  sourceType: HandoverSourceType;
  ownerUid?: string;
  workspaceScope?: string;
  shiftMeta?: HandoverShiftMeta;
  removedIds?: string[];
  nowIso?: string;
}): HandoverSnapshotState {
  const now = opts.nowIso || new Date().toISOString();
  return {
    snapshotId: `snap-${opts.sourceType}-${Date.now()}`,
    version: 0,
    initialized: false,
    sourceType: opts.sourceType,
    ownerUid: opts.ownerUid || "",
    workspaceScope: opts.workspaceScope || "individual",
    shiftMeta: opts.shiftMeta || {
      date: new Date().toLocaleDateString("en-GB"),
      from: "Night Shift",
      to: "Morning Shift",
      time: "07:15 AM",
    },
    rows: [],
    rowOrder: [],
    removedIds: dedupIds(opts.removedIds || []),
    sourceCaseRevisions: {},
    staleRowIds: [],
    staleDiffs: [],
    departedRowIds: [],
    newAvailableIds: [],
    lastReviewedAt: "",
    updatedAt: now,
  };
}

/** Creates an initialized reviewed snapshot from fresh rows for a single source. */
export function createHandoverSnapshotFromRows(opts: {
  sourceType: HandoverSourceType;
  rows: HandoverTableRow[];
  ownerUid?: string;
  workspaceScope?: string;
  shiftMeta: HandoverShiftMeta;
  removedIds?: string[];
  previousVersion?: number;
  nowIso?: string;
}): HandoverSnapshotState {
  const now = opts.nowIso || new Date().toISOString();
  const removed = dedupIds(opts.removedIds || []);
  const removedSet = new Set(removed);
  const filtered = sortRowsByBedNumber(
    opts.rows
      .filter((r) => !removedSet.has(r.id))
      .map((r) => ({
        ...r,
        sourceType: r.sourceType || opts.sourceType,
        lastReviewedAt: r.lastReviewedAt || now,
      }))
  );
  const sourceCaseRevisions: Record<string, string> = {};
  filtered.forEach((r) => {
    if (r.sourceRevision) sourceCaseRevisions[r.id] = r.sourceRevision;
  });
  return {
    snapshotId: `snap-${opts.sourceType}-${Date.now()}`,
    version: (opts.previousVersion ?? 0) + 1,
    initialized: true,
    sourceType: opts.sourceType,
    ownerUid: opts.ownerUid || "",
    workspaceScope: opts.workspaceScope || "individual",
    shiftMeta: { ...opts.shiftMeta },
    rows: filtered,
    rowOrder: filtered.map((r) => r.id),
    removedIds: removed,
    sourceCaseRevisions,
    staleRowIds: [],
    staleDiffs: [],
    departedRowIds: [],
    newAvailableIds: [],
    lastReviewedAt: now,
    updatedAt: now,
  };
}

function computeRowDiffs(reviewed: HandoverTableRow, fresh: HandoverTableRow): StaleFieldDiff[] {
  const diffs: StaleFieldDiff[] = [];
  for (const { field, label } of TRACKED_DIFF_FIELDS) {
    const rv = clean(reviewed[field]);
    const fv = clean(fresh[field]);
    if (rv !== fv) {
      diffs.push({ field: String(field), label, reviewedValue: rv, freshValue: fv });
    }
  }
  return diffs;
}

/**
 * Reconciles an existing reviewed snapshot against the latest fresh rows & eligible IDs for the SAME source.
 * Guarantees:
 *  1. Intentionally empty reviewed snapshot (`initialized && rows.length === 0`) NEVER regenerates fresh rows.
 *  2. Removed patient tombstones (`removedIds`) are NEVER resurrected.
 *  3. Physically departed patients (no longer in `eligibleIds`, non-manual) are flagged in `departedRowIds`
 *     so they are blocked from active final output while remaining visible for clinician confirmation.
 *  4. Source changes (`fresh.sourceRevision !== snapshot.sourceCaseRevisions[id]`) are flagged in `staleRowIds`
 *     + `staleDiffs` WITHOUT silently overwriting clinician edits and WITHOUT silently ignoring the update.
 *  5. Strict source isolation: never mixes Registry and Quick Paste rows.
 */
export function reconcileHandoverSnapshot(
  snapshot: HandoverSnapshotState,
  freshRows: HandoverTableRow[],
  eligibleIds: string[],
  opts?: { externalRemovedIds?: string[] }
): HandoverSnapshotState {
  const mergedRemoved = dedupIds([...snapshot.removedIds, ...(opts?.externalRemovedIds || [])]);
  const removedSet = new Set(mergedRemoved);
  const eligibleSet = new Set(eligibleIds);
  const freshById = new Map<string, HandoverTableRow>();
  for (const r of freshRows) {
    if (r.sourceType && r.sourceType !== snapshot.sourceType && r.sourceType !== "manual") continue;
    freshById.set(r.id, r);
  }

  // Never-initialized snapshot simply tracks removedIds and available IDs (does not overwrite initialized=false)
  if (!snapshot.initialized) {
    return {
      ...snapshot,
      removedIds: mergedRemoved,
      staleRowIds: [],
      staleDiffs: [],
      departedRowIds: [],
      newAvailableIds: freshRows.filter((r) => !removedSet.has(r.id) && eligibleSet.has(r.id)).map((r) => r.id),
    };
  }

  // Drop any row whose ID is in removedIds tombstone
  const survivingRows = snapshot.rows.filter((r) => !removedSet.has(r.id));
  const survivingIds = new Set(survivingRows.map((r) => r.id));

  const staleRowIds: string[] = [];
  const staleDiffs: StaleRowDiff[] = [];
  const departedRowIds: string[] = [];

  for (const row of survivingRows) {
    const isManual = row.sourceType === "manual" || row.id.startsWith("custom-");
    if (isManual) continue;

    // Patient physically departed / no longer eligible for handover
    if (!eligibleSet.has(row.id)) {
      departedRowIds.push(row.id);
      continue;
    }

    // Check if underlying source changed clinically since this row was loaded/accepted
    const fresh = freshById.get(row.id);
    const prevRev = snapshot.sourceCaseRevisions[row.id] || row.sourceRevision || "";
    const curRev = fresh?.sourceRevision || "";
    if (fresh && curRev && prevRev && curRev !== prevRev) {
      const changedFields = computeRowDiffs(row, fresh);
      if (changedFields.length > 0) {
        staleRowIds.push(row.id);
        staleDiffs.push({
          rowId: row.id,
          bed: row.bed || fresh.bed || "Bed not set",
          previousRevision: prevRev,
          currentRevision: curRev,
          changedFields,
        });
      }
    }
  }

  const newAvailableIds = freshRows
    .filter((r) => eligibleSet.has(r.id) && !removedSet.has(r.id) && !survivingIds.has(r.id))
    .map((r) => r.id);

  return {
    ...snapshot,
    rows: survivingRows,
    rowOrder: survivingRows.map((r) => r.id),
    removedIds: mergedRemoved,
    staleRowIds,
    staleDiffs,
    departedRowIds,
    newAvailableIds,
  };
}

/**
 * Resolves the authoritative rows for active final outputs (Word, PDF, Print, Booklet, Plain Text, Clipboard, WhatsApp).
 *  - If snapshot is initialized: strictly uses `snapshot.rows`, EXCLUDING `removedIds` AND `departedRowIds`.
 *    Intentionally empty (`rows: []`) returns `[]` — never resurrects fresh rows!
 *  - If snapshot is NOT yet initialized: uses `freshRows` filtered to `eligibleIds` and excluding `removedIds`.
 *  - Strict source isolation: never leaks another source's rows.
 */
export function getActiveExportRows(
  snapshot: HandoverSnapshotState,
  freshRows: HandoverTableRow[],
  eligibleIds: string[]
): HandoverTableRow[] {
  const reconciled = reconcileHandoverSnapshot(snapshot, freshRows, eligibleIds);
  const removedSet = new Set(reconciled.removedIds);
  const departedSet = new Set(reconciled.departedRowIds);
  const eligibleSet = new Set(eligibleIds);

  if (!reconciled.initialized) {
    const cleanFresh = freshRows.filter(
      (r) =>
        (!r.sourceType || r.sourceType === reconciled.sourceType) &&
        eligibleSet.has(r.id) &&
        !removedSet.has(r.id)
    );
    return sortRowsByBedNumber(cleanFresh);
  }

  const active = reconciled.rows.filter(
    (r) =>
      (!r.sourceType || r.sourceType === reconciled.sourceType || r.sourceType === "manual") &&
      !removedSet.has(r.id) &&
      !departedSet.has(r.id)
  );
  return sortRowsByBedNumber(active);
}

/** Removes a patient card from the reviewed snapshot and records a tombstone in `removedIds`. */
export function removeRowFromSnapshot(
  snapshot: HandoverSnapshotState,
  rowId: string,
  nowIso?: string
): HandoverSnapshotState {
  const now = nowIso || new Date().toISOString();
  const nextRows = snapshot.rows.filter((r) => r.id !== rowId);
  const nextRemoved = dedupIds([...snapshot.removedIds, rowId]);
  return {
    ...snapshot,
    initialized: true,
    version: snapshot.version + 1,
    rows: nextRows,
    rowOrder: nextRows.map((r) => r.id),
    removedIds: nextRemoved,
    staleRowIds: snapshot.staleRowIds.filter((id) => id !== rowId),
    staleDiffs: snapshot.staleDiffs.filter((d) => d.rowId !== rowId),
    departedRowIds: snapshot.departedRowIds.filter((id) => id !== rowId),
    updatedAt: now,
  };
}

/** Updates a single cell on a reviewed row and tracks clinician edit provenance. */
export function updateRowFieldInSnapshot(
  snapshot: HandoverSnapshotState,
  rowId: string,
  field: keyof HandoverTableRow,
  value: string,
  nowIso?: string
): HandoverSnapshotState {
  const now = nowIso || new Date().toISOString();
  const nextRows = snapshot.rows.map((r) => {
    if (r.id !== rowId) return r;
    const edited = Array.from(new Set([...(r.clinicianEditedFields || []), String(field)]));
    return { ...r, [field]: value, clinicianEditedFields: edited, lastReviewedAt: now };
  });
  return {
    ...snapshot,
    initialized: true,
    version: snapshot.version + 1,
    rows: nextRows,
    lastReviewedAt: now,
    updatedAt: now,
  };
}

/** Appends a clinician-created manual row to this source's snapshot. */
export function addManualRowToSnapshot(
  snapshot: HandoverSnapshotState,
  row: HandoverTableRow,
  nowIso?: string
): HandoverSnapshotState {
  const now = nowIso || new Date().toISOString();
  const manualRow: HandoverTableRow = {
    ...row,
    sourceType: "manual",
    lastReviewedAt: now,
  };
  const nextRows = [...snapshot.rows, manualRow];
  return {
    ...snapshot,
    initialized: true,
    version: snapshot.version + 1,
    rows: nextRows,
    rowOrder: nextRows.map((r) => r.id),
    removedIds: snapshot.removedIds.filter((id) => id !== manualRow.id),
    lastReviewedAt: now,
    updatedAt: now,
  };
}

/** Replaces a stale row with the latest canonical source row and clears its stale status. */
export function acceptSourceUpdateForRow(
  snapshot: HandoverSnapshotState,
  rowId: string,
  freshRow: HandoverTableRow,
  nowIso?: string
): HandoverSnapshotState {
  const now = nowIso || new Date().toISOString();
  const nextRows = snapshot.rows.map((r) =>
    r.id === rowId
      ? { ...freshRow, sourceType: freshRow.sourceType || snapshot.sourceType, lastReviewedAt: now }
      : r
  );
  const nextRevs = { ...snapshot.sourceCaseRevisions };
  if (freshRow.sourceRevision) nextRevs[rowId] = freshRow.sourceRevision;
  return {
    ...snapshot,
    version: snapshot.version + 1,
    rows: nextRows,
    sourceCaseRevisions: nextRevs,
    staleRowIds: snapshot.staleRowIds.filter((id) => id !== rowId),
    staleDiffs: snapshot.staleDiffs.filter((d) => d.rowId !== rowId),
    lastReviewedAt: now,
    updatedAt: now,
  };
}

/** Keeps the clinician's edited row and acknowledges the latest source revision so stale warning clears. */
export function keepReviewedRowWithCurrentRevision(
  snapshot: HandoverSnapshotState,
  rowId: string,
  currentRevision: string,
  nowIso?: string
): HandoverSnapshotState {
  const now = nowIso || new Date().toISOString();
  const nextRows = snapshot.rows.map((r) =>
    r.id === rowId ? { ...r, sourceRevision: currentRevision, lastReviewedAt: now } : r
  );
  return {
    ...snapshot,
    version: snapshot.version + 1,
    rows: nextRows,
    sourceCaseRevisions: { ...snapshot.sourceCaseRevisions, [rowId]: currentRevision },
    staleRowIds: snapshot.staleRowIds.filter((id) => id !== rowId),
    staleDiffs: snapshot.staleDiffs.filter((d) => d.rowId !== rowId),
    lastReviewedAt: now,
    updatedAt: now,
  };
}

/** Adds a newly arrived eligible source patient into an already-open reviewed snapshot. */
export function includeNewRowInSnapshot(
  snapshot: HandoverSnapshotState,
  freshRow: HandoverTableRow,
  nowIso?: string
): HandoverSnapshotState {
  const now = nowIso || new Date().toISOString();
  if (snapshot.rows.some((r) => r.id === freshRow.id)) return snapshot;
  const nextRows = sortRowsByBedNumber([
    ...snapshot.rows,
    { ...freshRow, sourceType: freshRow.sourceType || snapshot.sourceType, lastReviewedAt: now },
  ]);
  const nextRevs = { ...snapshot.sourceCaseRevisions };
  if (freshRow.sourceRevision) nextRevs[freshRow.id] = freshRow.sourceRevision;
  return {
    ...snapshot,
    initialized: true,
    version: snapshot.version + 1,
    rows: nextRows,
    rowOrder: nextRows.map((r) => r.id),
    removedIds: snapshot.removedIds.filter((id) => id !== freshRow.id),
    sourceCaseRevisions: nextRevs,
    newAvailableIds: snapshot.newAvailableIds.filter((id) => id !== freshRow.id),
    lastReviewedAt: now,
    updatedAt: now,
  };
}

/**
 * Optimistic concurrency merge for two tabs / devices reading & writing `handover_sheets/{uid}`.
 * Higher `version` wins (tie-break by `updatedAt` ISO timestamp). Never lets an older snapshot
 * overwrite a newer local edit, and preserves explicit historical shift dates when flagged.
 */
export function mergeRemoteSnapshot(
  local: HandoverSnapshotState,
  remote: HandoverSnapshotState
): { winner: "local" | "remote"; snapshot: HandoverSnapshotState; conflict: boolean } {
  if (remote.sourceType !== local.sourceType || remote.ownerUid !== local.ownerUid || remote.workspaceScope !== local.workspaceScope) {
    return { winner: "local", snapshot: local, conflict: false };
  }
  const remoteNewer =
    remote.version > local.version ||
    (remote.version === local.version && clean(remote.updatedAt) > clean(local.updatedAt));

  if (!remoteNewer) {
    return {
      winner: "local",
      snapshot: local,
      conflict: remote.version === local.version && remote.snapshotId !== local.snapshotId && remote.version > 0,
    };
  }

  return {
    winner: "remote",
    snapshot: {
      ...remote,
      staleRowIds: local.staleRowIds,
      staleDiffs: local.staleDiffs,
      departedRowIds: local.departedRowIds,
      newAvailableIds: local.newAvailableIds,
    },
    conflict: local.version > 0 && local.snapshotId !== remote.snapshotId && local.updatedAt > remote.updatedAt,
  };
}

/**
 * Checks whether an AI suggestion produced for an earlier snapshot version or row revision
 * is still safe to apply to the current snapshot (B2 stale-response guard).
 */
export function canApplyAiSuggestionToSnapshot(
  snapshot: HandoverSnapshotState,
  suggestionMeta: {
    snapshotId?: string;
    snapshotVersion?: number;
    rowId: string;
    expectedSourceRevision?: string;
  }
): { allowed: boolean; reason?: string } {
  if (suggestionMeta.snapshotId && suggestionMeta.snapshotId !== snapshot.snapshotId) {
    return { allowed: false, reason: "Snapshot changed since AI suggestion was generated." };
  }
  const row = snapshot.rows.find((r) => String(r.id).trim() === String(suggestionMeta.rowId).trim());
  if (!row) {
    return { allowed: false, reason: "Patient row is no longer on this handover sheet." };
  }
  if (snapshot.departedRowIds.includes(row.id)) {
    return { allowed: false, reason: "Patient has departed the ER." };
  }
  if (
    suggestionMeta.expectedSourceRevision &&
    row.sourceRevision &&
    row.sourceRevision !== suggestionMeta.expectedSourceRevision
  ) {
    return { allowed: false, reason: "Patient record was updated after this suggestion was generated." };
  }
  return { allowed: true };
}

/**
 * Backward-compatible hydration from a Firestore `handover_sheets/{uid}` document.
 * Reads either the new per-source `snapshots[sourceType]` map or the legacy root `{ rows, rowOrder, meta, removedHandoverIds }` shape.
 */
export function hydrateSnapshotFromFirestoreDoc(
  data: Record<string, any> | null | undefined,
  sourceType: HandoverSourceType,
  ownerUid: string,
  workspaceScope: string,
  todayStr: string
): HandoverSnapshotState | null {
  if (!data || typeof data !== "object") return null;

  const globalRemoved: string[] = Array.isArray(data.removedHandoverIds)
    ? data.removedHandoverIds.filter((x: unknown) => typeof x === "string")
    : [];

  // Preferred v2 per-source snapshot format
  const perSource = data.snapshots?.[sourceType];
  if (perSource && typeof perSource === "object") {
    // A versioned snapshot is never re-owned when switching identity or workspace.
    if (perSource.ownerUid !== ownerUid || perSource.workspaceScope !== workspaceScope ||
        (perSource.sourceType && perSource.sourceType !== sourceType)) return null;
    const rawRows: HandoverTableRow[] = Array.isArray(perSource.rows)
      ? perSource.rows
      : perSource.rows && Array.isArray(perSource.rowOrder)
        ? perSource.rowOrder.map((id: string) => perSource.rows[id]).filter(Boolean)
        : [];
    const meta = perSource.shiftMeta || data.meta || {};
    // B.4: A restored sheet ALWAYS keeps its saved date — never reset to today.
    const shiftMeta: HandoverShiftMeta = {
      date: clean(meta.date) || todayStr,
      from: clean(meta.from) || "Night Shift",
      to: clean(meta.to) || "Morning Shift",
      time: clean(meta.time) || "07:15 AM",
      isHistoricalDate: Boolean(meta.isHistoricalDate),
    };
    return {
      snapshotId: clean(perSource.snapshotId) || `snap-${sourceType}-remote`,
      version: typeof perSource.version === "number" ? perSource.version : 1,
      initialized: Boolean(perSource.initialized),
      sourceType,
      ownerUid: clean(perSource.ownerUid) || ownerUid,
      workspaceScope: clean(perSource.workspaceScope) || workspaceScope,
      shiftMeta,
      rows: rawRows,
      rowOrder: Array.isArray(perSource.rowOrder) ? perSource.rowOrder : rawRows.map((r) => r.id),
      removedIds: dedupIds([...globalRemoved, ...(Array.isArray(perSource.removedIds) ? perSource.removedIds : [])]),
      sourceCaseRevisions: (perSource.sourceCaseRevisions && typeof perSource.sourceCaseRevisions === "object")
        ? perSource.sourceCaseRevisions
        : {},
      staleRowIds: [],
      staleDiffs: [],
      departedRowIds: [],
      newAvailableIds: [],
      lastReviewedAt: clean(perSource.lastReviewedAt),
      updatedAt: clean(perSource.updatedAt) || clean(data.updatedAt),
    };
  }

  // Legacy root format fallback: only attach legacy rows whose sourceType matches (or default to registry if untagged)
  let legacyRows: HandoverTableRow[] = [];
  if (Array.isArray(data.rows)) {
    legacyRows = data.rows;
  } else if (data.rows && Array.isArray(data.rowOrder)) {
    legacyRows = data.rowOrder.map((id: string) => data.rows[id]).filter(Boolean);
  }
  const matchingLegacy = legacyRows.filter((r) => {
    if (!r) return false;
    if (r.sourceType === "manual") return sourceType === (data.activeSheetSource || "registry");
    if (r.sourceType) return r.sourceType === sourceType;
    // Legacy rows without sourceType belonged to whichever source wrote them (qp ids start with qp-)
    const looksQp = /^qp[-_]/i.test(String(r.id || ""));
    return sourceType === "quickpaste" ? looksQp : !looksQp;
  });

  if (matchingLegacy.length === 0 && globalRemoved.length === 0) return null;

  const meta = data.meta || {};
  const sourceCaseRevisions: Record<string, string> = {};
  matchingLegacy.forEach((r) => {
    if (r.sourceRevision) sourceCaseRevisions[r.id] = r.sourceRevision;
  });

  return {
    snapshotId: `snap-${sourceType}-legacy`,
    version: typeof data.version === "number" ? data.version : 1,
    initialized: matchingLegacy.length > 0,
    sourceType,
    ownerUid,
    workspaceScope,
    shiftMeta: {
      // B.4: Legacy restored sheet keeps its saved date — never reset to today.
      date: clean(meta.date) || todayStr,
      from: clean(meta.from) || "Night Shift",
      to: clean(meta.to) || "Morning Shift",
      time: clean(meta.time) || "07:15 AM",
      isHistoricalDate: Boolean(meta.isHistoricalDate),
    },
    rows: matchingLegacy,
    rowOrder: matchingLegacy.map((r) => r.id),
    removedIds: globalRemoved,
    sourceCaseRevisions,
    staleRowIds: [],
    staleDiffs: [],
    departedRowIds: [],
    newAvailableIds: [],
    lastReviewedAt: clean(data.updatedAt),
    updatedAt: clean(data.updatedAt),
  };
}

// ============================================================
// B.3 — Fail-Closed User + Workspace Scoped Handover localStorage Helpers
// ============================================================

export const HANDOVER_SCOPED_KEY_PREFIXES = [
  "ermate_handover_snapshot_v3_",
  "ermate_refined_handover_rows_v2",
  "ermate_refined_handover_meta_v2",
  "ermate_quick_paste_list",
  "ermate_direct_discharge_list",
  "ermate_scribe_chat_messages",
] as const;

const sanitizeScopeToken = (raw: string | null | undefined): string => {
  const s = clean(raw);
  if (!s) return "";
  return encodeURIComponent(s);
};

/**
 * Builds a deterministic user + workspace scoped localStorage key.
 * Returns null (fail-closed) when either ownerUid or workspaceScope is missing.
 */
export function buildScopedHandoverStorageKey(
  baseKey: string,
  ownerUid: string | null | undefined,
  workspaceScope: string | null | undefined
): string | null {
  const k = clean(baseKey);
  const uid = sanitizeScopeToken(ownerUid);
  const ws = sanitizeScopeToken(workspaceScope);
  if (!k || !uid || !ws) return null;
  return `${k}::u=${uid}::w=${ws}`;
}

interface ScopedCacheEnvelope<T> {
  v: 2;
  ownerUid: string;
  workspaceScope: string;
  savedAt: number;
  payload: T;
}

/**
 * Fail-closed scoped write. Returns false if scope is missing or storage throws.
 * Never writes to unscoped keys.
 */
export function writeScopedHandoverCache<T>(
  storage: Storage | null | undefined,
  baseKey: string,
  ownerUid: string | null | undefined,
  workspaceScope: string | null | undefined,
  payload: T
): boolean {
  if (!storage) return false;
  const scopedKey = buildScopedHandoverStorageKey(baseKey, ownerUid, workspaceScope);
  if (!scopedKey) return false;
  const uid = clean(ownerUid);
  const ws = clean(workspaceScope);
  try {
    const env: ScopedCacheEnvelope<T> = {
      v: 2,
      ownerUid: uid,
      workspaceScope: ws,
      savedAt: Date.now(),
      payload,
    };
    storage.setItem(scopedKey, JSON.stringify(env));
    return true;
  } catch {
    return false;
  }
}

/**
 * Fail-closed scoped read. Never reads unscoped legacy keys, never returns another
 * user's or another workspace's data, and returns null on corrupt JSON or storage error.
 */
export function readScopedHandoverCache<T>(
  storage: Storage | null | undefined,
  baseKey: string,
  ownerUid: string | null | undefined,
  workspaceScope: string | null | undefined
): T | null {
  if (!storage) return null;
  const scopedKey = buildScopedHandoverStorageKey(baseKey, ownerUid, workspaceScope);
  if (!scopedKey) return null;
  const uid = clean(ownerUid);
  const ws = clean(workspaceScope);
  try {
    const raw = storage.getItem(scopedKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ScopedCacheEnvelope<T>> | null;
    if (!parsed || typeof parsed !== "object" || parsed.v !== 2) return null;
    if (clean(parsed.ownerUid) !== uid) return null;
    if (clean(parsed.workspaceScope) !== ws) return null;
    if (!("payload" in parsed)) return null;
    if (baseKey.startsWith("ermate_handover_snapshot_v3_") && parsed.payload && typeof parsed.payload === "object") {
      const snapshot = parsed.payload as Partial<HandoverSnapshotState>;
      if (snapshot.ownerUid !== undefined && snapshot.ownerUid !== uid) return null;
      if (snapshot.workspaceScope !== undefined && snapshot.workspaceScope !== ws) return null;
    }
    return parsed.payload as T;
  } catch {
    return null;
  }
}

/** Scrub unsafe legacy keys on every mount, without deleting any scoped draft. */
export function clearLegacyUnscopedHandoverCache(storage: Storage | null | undefined): void {
  if (!storage) return;
  try {
    const unscoped: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key && HANDOVER_SCOPED_KEY_PREFIXES.some(p => key === p || key.startsWith(p)) && !key.includes("::u=")) unscoped.push(key);
    }
    // Historical versions also used these generic key names.
    for (const key of ["ermate_refined_handover_rows", "ermate_refined_handover_meta", "ermate_uncleared_shift_warning"]) unscoped.push(key);
    unscoped.forEach(k => { try { storage.removeItem(k); } catch { /* storage unavailable */ } });
  } catch { /* storage unavailable */ }
}

/**
 * Clears handover localStorage entries. When ownerUid & workspaceScope are provided,
 * clears keys matching that scope (plus any legacy unscoped handover keys).
 * When omitted (e.g. on sign-out), clears ALL handover keys across all scopes.
 */
export function clearScopedHandoverCache(
  storage: Storage | null | undefined,
  ownerUid?: string | null,
  workspaceScope?: string | null
): void {
  if (!storage) return;
  try {
    const uidTok = ownerUid ? `::u=${sanitizeScopeToken(ownerUid)}` : "";
    const wsTok = workspaceScope ? `::w=${sanitizeScopeToken(workspaceScope)}` : "";
    const toRemove: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (!k) continue;
      const isHandoverKey = HANDOVER_SCOPED_KEY_PREFIXES.some((p) => k === p || k.startsWith(p));
      if (!isHandoverKey) continue;
      if (!uidTok && !wsTok) {
        toRemove.push(k);
      } else if (!k.includes("::u=")) {
        // Also remove any lingering legacy unscoped handover key so it can never leak
        toRemove.push(k);
      } else if ((!uidTok || k.split("::w=")[0].endsWith(uidTok)) && (!wsTok || k.endsWith(wsTok))) {
        toRemove.push(k);
      }
    }
    toRemove.forEach((k) => {
      try { storage.removeItem(k); } catch { /* ignore */ }
    });
  } catch {
    // Fail closed — never throw during cleanup
  }
}

// ============================================================
// B.2 — Partial Quick Paste Cleanup Helper (Exported IDs Only)
// ============================================================

/**
 * Removes ONLY the patients whose IDs were actually exported, keeping all other
 * Quick Paste patients untouched.
 */
export function clearExportedQuickPastePatients<T extends { id: string }>(
  list: T[],
  exportedIds: string[]
): T[] {
  const exportedSet = new Set(exportedIds.map((id) => String(id || "").trim()).filter(Boolean));
  if (exportedSet.size === 0) return list;
  return list.filter((p) => !exportedSet.has(String(p?.id || "").trim()));
}

