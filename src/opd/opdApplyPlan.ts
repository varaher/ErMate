/**
 * OPD editable preview — the Apply decision (pure; Residual R7, 1 Dec 2026).
 *
 * Save boundary: the reviewed draft is written ALL or NOTHING.
 *  - Conflicts still open in the preview, or a signed visit → nothing is written.
 *  - Another device saved while the preview was open: merge (item-by-item for lists). If the same field changed
 *    on both, nothing is written; the doctor chooses per field, then applies again.
 *  - The store save itself uses abortOnConflict, so a race that appears only inside the transaction also
 *    writes nothing (no partial persistence).
 */
import { MergeConflictError, setAtPath, threeWayMerge, type MergeConflictDetail } from "../utils/docMerge";
import { refreshBadges } from "./opdLogic";
import type { OpdVisit } from "./opdTypes";

export const APPLY_MERGE_IGNORE = new Set(["updatedAt", "rev", "ccPreview", "openFlagCount", "unconfirmedRxCount"]);

export interface ConcurrentState { remote: OpdVisit; merged: OpdVisit; details: MergeConflictDetail[] }

export type ApplyPlan =
  | { kind: "blocked"; error: string }
  | { kind: "concurrent"; concurrent: ConcurrentState }
  | { kind: "save"; base: OpdVisit; draft: OpdVisit };

export function planPreviewApply(args: {
  base: OpdVisit;            // saved visit the draft started from
  draft: OpdVisit;           // the reviewed draft
  latest: OpdVisit | null;   // newest saved version this screen knows
  openPreviewConflicts: number;
  openConcurrent: boolean;
}): ApplyPlan {
  const { base, draft, latest } = args;
  if (args.openPreviewConflicts > 0) return { kind: "blocked", error: "Decide the highlighted conflicts first." };
  if (args.openConcurrent) return { kind: "blocked", error: "This visit changed on another device — choose which version to keep first." };
  if (draft.status === "signed" || latest?.status === "signed") {
    return { kind: "blocked", error: "This visit is signed and can no longer be changed. Your preview was not saved." };
  }
  // Only a NEWER saved version counts as a concurrent change (an older copy on screen must never be merged "back").
  if (latest && latest !== base && ((latest as any).rev || 0) > ((base as any).rev || 0)) {
    const m = threeWayMerge<OpdVisit>(base, draft, latest, APPLY_MERGE_IGNORE);
    if (m.details.length) return { kind: "concurrent", concurrent: { remote: latest, merged: refreshBadges(m.merged), details: m.details } };
    return { kind: "save", base: latest, draft: refreshBadges(m.merged) };
  }
  return { kind: "save", base: latest && ((latest as any).rev || 0) > ((base as any).rev || 0) ? latest : base, draft };
}

/** The doctor's choice for every conflicting field: this preview's value ("mine") or the saved one ("theirs"). */
export function resolveConcurrentDraft(c: ConcurrentState, use: "mine" | "theirs"): OpdVisit {
  let out = c.merged;
  for (const d of c.details) out = setAtPath(out, d.path, use === "mine" ? d.mine : d.theirs);
  return refreshBadges(out);
}

/** A MergeConflictError from the store save → the same concurrent state (nothing was written). */
export function concurrentFromError(e: unknown): ConcurrentState | null {
  if (!(e instanceof MergeConflictError)) return null;
  return { remote: e.remote as OpdVisit, merged: e.merged as OpdVisit, details: e.details };
}