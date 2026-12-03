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
/**
 * Restoring an archived case (3 Dec 2026). Never deletes, never creates a new case, never touches clinical data.
 *
 *  - A CLOSED case (discharged / transferred / completed / any recorded disposition) comes back as a record:
 *    status and disposition stay exactly as they were, so it never re-enters the ER census.
 *  - An OPEN case (no disposition) comes back to the active ER. Its bed is re-validated against the patients in the
 *    ER now (same rules as bed allocation, 11A/11B included). If someone else is in that bed, nothing is written and
 *    the doctor may restore it WITHOUT a bed (the previous bed is kept in the history) — nobody is ever evicted.
 *  - Every archive/restore appends an entry to `archiveHistory`: who, when, previous state, new state, reason.
 *  - `restoredFromArchiveAt` stops the 24 h empty-shell auto-archive from archiving it again.
 */
export interface ArchiveHistoryEntry {
  action: "archive" | "restore";
  at: string;
  by: string | null;
  fromState: string;
  toState: string;
  reason: string;
  previousBed?: string | null;
}

const CLOSED_DISPOSITIONS = ["Discharge", "Admit", "Refer", "LAMA", "Absconded", "Death"];
export function isClosedCase(c: ClinicalCase): boolean {
  const st = String(c.status || "");
  if (["Discharged", "Transferred", "Completed"].includes(st)) return true;
  const disp = c.dispositionDetails?.dispositionType;
  return Boolean(disp && CLOSED_DISPOSITIONS.includes(disp));
}

export type RestorePlan =
  | { kind: "ok"; patch: Record<string, unknown>; history: ArchiveHistoryEntry; returnsToEr: boolean }
  | { kind: "bedOccupied"; bed: string; occupantId: string; message: string };

export function planRestore(args: {
  c: ClinicalCase;
  activeCases: ClinicalCase[];            // patients in the ER now (operationally active)
  bedCheck: (bed: string, active: ClinicalCase[], selfId: string) => { ok: boolean; canonical?: string; occupantId?: string };
  uid: string | null;
  now: Date;
  remove: unknown;                        // Firestore deleteField() in the app
  withoutBed?: boolean;
}): RestorePlan {
  const { c, uid, now, remove } = args;
  const closed = isClosedCase(c);
  const bed = String((c as any).bedNo || "").trim();
  const patch: Record<string, unknown> = {
    archivedAt: remove,
    archivedBy: remove,
    archiveReason: remove,
    restoredFromArchiveAt: now.toISOString(),
    restoredFromArchiveBy: uid,
  };
  if ((c as any).isArchived) patch.isArchived = remove;
  let toState = closed ? String(c.status || "Discharged") : "Active";
  if ((c.status as string) === "Archived") patch.status = closed ? "Completed" : "Active";
  let previousBed: string | null = null;
  if (!closed && bed) {
    const r = args.bedCheck(bed, args.activeCases.filter((x) => x.id !== c.id), c.id);
    if (!r.ok || (r.canonical && r.canonical.toUpperCase() !== bed.toUpperCase())) {
      if (!args.withoutBed) {
        return { kind: "bedOccupied", bed, occupantId: r.occupantId || "", message: `Bed ${bed} now has another patient. Restore without a bed and assign one afterwards?` };
      }
      patch.bedNo = remove;
      previousBed = bed;
      toState = "Active (no bed)";
    }
  }
  const history: ArchiveHistoryEntry = {
    action: "restore", at: now.toISOString(), by: uid,
    fromState: `Archived (${String((c as any).archiveReason || "unspecified")})`,
    toState: closed ? `${toState} — record` : toState,
    reason: closed ? "Restored to records" : "Returned to active ER",
    ...(previousBed ? { previousBed } : {}),
  };
  return { kind: "ok", patch, history, returnsToEr: !closed };
}

/** Kept for callers that only need the basic field patch (see planRestore for the full rules). */
export function buildRestorePatch(c: ClinicalCase, uid: string | null, now: Date, remove: unknown): Record<string, unknown> {
  const p = planRestore({ c, activeCases: [], bedCheck: () => ({ ok: true }), uid, now, remove });
  return p.kind === "ok" ? p.patch : {};
}

export function archiveHistoryEntry(c: ClinicalCase, uid: string | null, now: Date, reason: string): ArchiveHistoryEntry {
  return { action: "archive", at: now.toISOString(), by: uid, fromState: String(c.status || "Active"), toState: "Archived", reason };
}