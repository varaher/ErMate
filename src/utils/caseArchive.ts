/**
 * Automatic 24 h soft-archive, revalidated transactionally (Residual R2, 1 Dec 2026).
 *
 * The archive engine decides from the copy of the case in memory, which can be stale: another clinician may
 * have just documented on it, recorded a disposition, or archived it. So the write happens inside a
 * transaction that RE-READS the case and re-applies isCaseEligibleFor24hArchive() to what is saved now.
 * If the case is no longer eligible, nothing is written. Only `archivedAt/By/Reason` are ever written —
 * never clinical fields, never a delete.
 */
import type { ClinicalCase } from "../types";
import { isCaseEligibleFor24hArchive } from "./caseLifecycle";

/** Minimal transaction surface (Firestore's Transaction satisfies it; tests use a fake). */
export interface ArchiveTx {
  get(ref: any): Promise<{ exists(): boolean; data(): any; id?: string }>;
  update(ref: any, data: Record<string, unknown>): unknown;
}

export type ArchiveOutcome =
  | { archived: true; fields: { archivedAt: string; archivedBy: "system"; archiveReason: "incomplete_case_24h" } }
  | { archived: false; reason: "missing" | "not_eligible" };

export async function archiveIfStillEligible(
  runTx: <R>(fn: (tx: ArchiveTx) => Promise<R>) => Promise<R>,
  ref: any,
  caseId: string,
  now = new Date(),
): Promise<ArchiveOutcome> {
  return runTx(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return { archived: false, reason: "missing" } as const;
    const fresh = { ...(snap.data() as ClinicalCase), id: caseId };
    if (!isCaseEligibleFor24hArchive(fresh, now)) return { archived: false, reason: "not_eligible" } as const;
    const fields = { archivedAt: now.toISOString(), archivedBy: "system" as const, archiveReason: "incomplete_case_24h" as const };
    tx.update(ref, fields);
    return { archived: true, fields } as const;
  });
}