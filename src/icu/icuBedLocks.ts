/**
 * ErMate — ICU bed occupancy lock rules (pure; residual corrections R3/R4, 1 Dec 2026).
 *
 * Lock doc: users/{uid}/icuBeds/{unitId}__{bed} = { admissionId, unitId, bed, since, duplicateIds? }.
 *
 * - Admissions created before locks existed have no lock. migrateBedLocks() (icuStore) uses these rules to
 *   create the missing locks, safely and idempotently: running it again writes nothing.
 * - If a bed ALREADY has two or more active admissions (legacy duplicate occupancy), nobody is moved anywhere.
 *   The lock lists every patient in `duplicateIds`, the bed counts as occupied for new admissions/moves, and the
 *   ICU home shows a warning until the doctor moves or closes one of them.
 * - Move / close re-read the admission inside the transaction and refuse if it changed on another device.
 */
import type { IcuAdmission } from "./icuTypes";

export interface BedLock {
  admissionId: string;
  unitId: string;
  bed: string;
  since: string;
  /** Present only when more than one active admission is recorded in this bed (legacy duplicates). */
  duplicateIds?: string[];
}

export const bedKey = (unitId: string, bed: string) => `${unitId}__${bed}`;
const inBed = (a: IcuAdmission | null | undefined, unitId: string, bed: string) =>
  !!a && a.status === "active" && a.unitId === unitId && a.bed === bed;

/** Active admissions grouped by bed; only beds with more than one patient. */
export function findDuplicateOccupancy(active: IcuAdmission[]): { key: string; unitId: string; unitName: string; bed: string; admissions: IcuAdmission[] }[] {
  const by = new Map<string, IcuAdmission[]>();
  for (const a of active) {
    if (a.status !== "active") continue;
    const k = bedKey(a.unitId, a.bed);
    by.set(k, [...(by.get(k) || []), a]);
  }
  return [...by.entries()].filter(([, l]) => l.length > 1).map(([key, l]) => ({
    key, unitId: l[0].unitId, unitName: l[0].unitName, bed: l[0].bed,
    admissions: [...l].sort((x, y) => x.admittedAt.localeCompare(y.admittedAt)),
  }));
}

/**
 * The lock a bed SHOULD have, given the admissions actually active in it. null = no lock (bed free).
 * The earliest admission is recorded as `admissionId` (a field the rules require) — this assigns nobody anywhere.
 */
export function desiredLock(unitId: string, bed: string, activeInBed: IcuAdmission[], existing: BedLock | null, now: string): BedLock | null {
  const list = activeInBed.filter((a) => inBed(a, unitId, bed)).sort((x, y) => x.admittedAt.localeCompare(y.admittedAt) || x.id.localeCompare(y.id));
  if (!list.length) return null;
  const since = existing?.since || list[0].admittedAt || now;
  if (list.length === 1) return { admissionId: list[0].id, unitId, bed, since };
  return { admissionId: list[0].id, unitId, bed, since, duplicateIds: list.map((a) => a.id) };
}

export function sameLock(a: BedLock | null, b: BedLock | null): boolean {
  if (!a || !b) return a === b;
  return a.admissionId === b.admissionId && a.unitId === b.unitId && a.bed === b.bed
    && JSON.stringify(a.duplicateIds || []) === JSON.stringify(b.duplicateIds || []);
}

/** Beds whose lock is missing, stale or wrong. The store re-checks each one inside its own transaction. */
export function planBedLockMigration(active: IcuAdmission[], locks: BedLock[], now: string): { key: string; unitId: string; bed: string; admissionIds: string[]; lock: BedLock | null }[] {
  const byBed = new Map<string, IcuAdmission[]>();
  for (const a of active) if (a.status === "active") byBed.set(bedKey(a.unitId, a.bed), [...(byBed.get(bedKey(a.unitId, a.bed)) || []), a]);
  const lockBy = new Map(locks.map((l) => [bedKey(l.unitId, l.bed), l]));
  const keys = new Set([...byBed.keys(), ...lockBy.keys()]);
  const out: { key: string; unitId: string; bed: string; admissionIds: string[]; lock: BedLock | null }[] = [];
  for (const key of keys) {
    const list = byBed.get(key) || [];
    const existing = lockBy.get(key) || null;
    const unitId = list[0]?.unitId ?? existing!.unitId;
    const bed = list[0]?.bed ?? existing!.bed;
    const want = desiredLock(unitId, bed, list, existing, now);
    if (!sameLock(want, existing)) out.push({ key, unitId, bed, admissionIds: list.map((a) => a.id), lock: want });
  }
  return out;
}

/** Is the bed taken for a NEW occupant `selfId` (null = new admission)? */
export function bedIsHeld(lock: BedLock | null, holder: IcuAdmission | null, unitId: string, bed: string, selfId: string | null): boolean {
  if (!lock) return false;
  const others = (lock.duplicateIds && lock.duplicateIds.length ? lock.duplicateIds : [lock.admissionId]).filter((id) => id !== selfId);
  if (!others.length) return false;
  if (lock.duplicateIds && lock.duplicateIds.length > 1) return true; // a documented duplicate: occupied until resolved
  return inBed(holder, unitId, bed);
}

/** What happens to a bed's lock when `admId` leaves it (move or close). */
export function lockAfterLeaving(lock: BedLock | null, admId: string): { action: "keep" } | { action: "delete" } | { action: "set"; lock: BedLock } {
  if (!lock) return { action: "keep" };
  const ids = lock.duplicateIds && lock.duplicateIds.length ? lock.duplicateIds : [lock.admissionId];
  if (!ids.includes(admId)) return { action: "keep" };
  const rest = ids.filter((id) => id !== admId);
  if (!rest.length) return { action: "delete" };
  if (rest.length === 1) return { action: "set", lock: { admissionId: rest[0], unitId: lock.unitId, bed: lock.bed, since: lock.since } };
  return { action: "set", lock: { ...lock, admissionId: rest[0], duplicateIds: rest } };
}

/**
 * The admission as saved NOW must still be the one the doctor is acting on: same patient, still active, still in
 * the bed shown on screen. Otherwise a move/close would act on stale data (moved or closed on another device).
 */
export function assertAdmissionUnchanged(current: IcuAdmission | null, expected: Pick<IcuAdmission, "id" | "unitId" | "bed">): IcuAdmission {
  if (!current) throw new Error("This ICU admission was not found. Refresh and try again.");
  if (current.id !== expected.id) throw new Error("Wrong admission. Refresh and try again.");
  if (current.status !== "active") throw new Error("This patient was already shifted out on another device. Nothing was changed.");
  if (current.unitId !== expected.unitId || current.bed !== expected.bed) {
    throw new Error(`This patient was moved to ${current.unitName} Bed ${current.bed} on another device. Nothing was changed — check and try again.`);
  }
  return current;
}

/** Close every open stay at `now` (based on the admission as saved now). */
export const closeOpenStays = (adm: IcuAdmission, now: string) => adm.stays.map((s) => (s.outAt ? s : { ...s, outAt: now }));