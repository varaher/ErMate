/**
 * The decision part of a concurrency-safe save, shared by OPD visits and ICU notes (residual corrections
 * R6/R7, 1 Dec 2026). Pure — the stores call it inside a Firestore transaction with the document they just
 * read, so it is unit-tested without Firebase.
 *
 *  - Signed remote document → refuse (never overwrite a signed record).
 *  - Another device saved since `base` (rev differs) → three-way merge.
 *  - Conflicts:
 *      abortOnConflict = true  → throw MergeConflictError, NOTHING is written (used by the OPD preview Apply,
 *                                 so a reviewed draft is never half-saved).
 *      otherwise               → the merged document holds the saved value AND a `mergeConflicts` record with
 *                                 both values; the doctor resolves it later. Signing is refused while any remain.
 */
import {
  MergeConflictError, addConflictRecords, openConflictCount, threeWayMerge, toConflictRecords, type MergeConflictRecord,
} from "./docMerge";

export interface MergedWritePlan<T> { next: T; conflicts: string[] }

type Doc = { status?: string; updatedAt?: string; mergeConflicts?: MergeConflictRecord[] };

export function planMergedWrite<T extends Doc>(args: {
  base: T | null;
  local: T;
  remote: T | null;
  ignore: Set<string>;
  signedMessage: string;
  abortOnConflict?: boolean;
  /** Recompute derived fields (badges) after merging. */
  post?: (d: T) => T;
  /** Sign etc. Runs on the MERGED document; may throw to refuse. */
  finalize?: (d: T) => T;
  now?: Date;
}): MergedWritePlan<T> {
  const { base, local, remote } = args;
  const now = args.now || new Date();
  const post = args.post || ((d: T) => d);
  if (remote && remote.status === "signed") throw new Error(args.signedMessage);

  let merged: T = local;
  let conflicts: string[] = [];
  if (remote && base && ((remote as any).rev || 0) !== ((base as any).rev || 0)) {
    const m = threeWayMerge<T>(base, local, remote, args.ignore);
    merged = m.merged;
    conflicts = m.conflicts;
    if (m.details.length) {
      if (args.abortOnConflict) throw new MergeConflictError<T>(m.details, remote, post(m.merged));
      merged = { ...merged, mergeConflicts: addConflictRecords(merged.mergeConflicts, toConflictRecords(m.details, now)) };
    }
  }
  let next = post({ ...merged, updatedAt: now.toISOString() });
  if (args.finalize) {
    if (openConflictCount(next) > 0) {
      throw new Error("Some edits conflict with a version saved on another device. Choose which to keep before signing.");
    }
    next = post(args.finalize(next));
  }
  (next as any).rev = (((remote as any)?.rev) || 0) + 1;
  return { next, conflicts };
}