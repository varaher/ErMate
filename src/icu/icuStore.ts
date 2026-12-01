// FILE: src/icu/icuStore.ts   (REPLACE WHOLE FILE — copy everything)
/**
 * ErMate — ICU Mode Firestore access (Phase 1, personal workspace).
 * Paths: users/{uid}/icuUnits, users/{uid}/icuAdmissions, users/{uid}/icuAdmissions/{id}/notes
 */

import {
  collection, doc, onSnapshot, orderBy, query, setDoc, updateDoc, where, getDocs, limit, runTransaction,
} from "firebase/firestore";
import { planMergedWrite } from "../utils/mergedWrite";
import {
  assertAdmissionUnchanged, bedIsHeld, closeOpenStays, desiredLock, lockAfterLeaving, planBedLockMigration, sameLock, type BedLock,
} from "./icuBedLocks";
import { auth, db } from "../firebase";
import { sanitizeForFirestore } from "../utils/firestoreSanitizer";
import type { IcuAdmission, IcuAdmissionSource, IcuNote, IcuOutcome, IcuUnit, IcuUnitType } from "./icuTypes";
import {
  IcuProblemsPreview, carryForwardNote, fastHugsGapCount, newId, newNote, supportChips,
} from "./icuLogic";

function uidOrThrow(): string {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error("Please sign in again.");
  return uid;
}

const unitsCol = (uid: string) => collection(db, "users", uid, "icuUnits");
const admCol = (uid: string) => collection(db, "users", uid, "icuAdmissions");
const notesCol = (uid: string, admId: string) => collection(db, "users", uid, "icuAdmissions", admId, "notes");
/**
 * Bed occupancy lock (Audit P0-02, 1 Dec 2026): users/{uid}/icuBeds/{unitId__bed} = { admissionId, ... }.
 * Admit / move / close update the lock and the admission in ONE transaction, so two devices can never
 * put two patients in the same bed. The client-side occupied check stays as a first, friendly check.
 */
const bedsCol = (uid: string) => collection(db, "users", uid, "icuBeds");
export { bedKey } from "./icuBedLocks";
import { bedKey } from "./icuBedLocks";

/** Lock is held if it points to another admission still active in that bed, or records duplicate occupancy. */
async function bedHeldByOther(tx: any, uid: string, unitId: string, bed: string, selfAdmId: string | null): Promise<boolean> {
  const lockSnap = await tx.get(doc(bedsCol(uid), bedKey(unitId, bed)));
  if (!lockSnap.exists()) return false;
  const lock = lockSnap.data() as BedLock;
  let holder: IcuAdmission | null = null;
  if (lock.admissionId && lock.admissionId !== selfAdmId && !(lock.duplicateIds && lock.duplicateIds.length > 1)) {
    const holderSnap = await tx.get(doc(admCol(uid), lock.admissionId));
    holder = holderSnap.exists() ? (holderSnap.data() as IcuAdmission) : null;
  }
  return bedIsHeld(lock, holder, unitId, bed, selfAdmId);
}

/** Write what should happen to a bed's lock when `admId` leaves it (reads already done). */
function releaseLock(tx: any, uid: string, lockRef: any, lock: BedLock | null, admId: string) {
  const r = lockAfterLeaving(lock, admId);
  if (r.action === "delete") tx.delete(lockRef);
  else if (r.action === "set") tx.set(lockRef, sanitizeForFirestore(r.lock));
}

// ── Units ─────────────────────────────────────────────────────
export function subscribeUnits(onData: (u: IcuUnit[]) => void, onError: (e: Error) => void): () => void {
  const uid = uidOrThrow();
  return onSnapshot(
    query(unitsCol(uid), orderBy("createdAt", "asc")),
    (snap) => onData(snap.docs.map((d) => d.data() as IcuUnit)),
    (err) => onError(err),
  );
}

export async function createUnit(args: { name: string; type: IcuUnitType; bedCount: number }): Promise<IcuUnit> {
  const uid = uidOrThrow();
  const name = args.name.trim().slice(0, 40);
  if (!name) throw new Error("Enter a unit name, e.g. MICU 1.");
  const count = Math.round(args.bedCount);
  if (!Number.isInteger(count) || count < 1 || count > 60) throw new Error("Beds must be a whole number from 1 to 60.");
  const unit: IcuUnit = {
    id: newId("unit"), name, type: args.type,
    beds: Array.from({ length: count }, (_, i) => String(i + 1)),
    createdAt: new Date().toISOString(),
  };
  await setDoc(doc(unitsCol(uid), unit.id), sanitizeForFirestore(unit));
  return unit;
}

// ── Admissions ────────────────────────────────────────────────
export function subscribeActiveAdmissions(onData: (a: IcuAdmission[]) => void, onError: (e: Error) => void): () => void {
  const uid = uidOrThrow();
  return onSnapshot(
    query(admCol(uid), where("status", "==", "active")),
    (snap) => onData(snap.docs.map((d) => d.data() as IcuAdmission)),
    (err) => onError(err),
  );
}

/** Every ICU admission (in ICU and shifted out), newest first. For the ICU Cases tab. */
export function subscribeAllAdmissions(onData: (a: IcuAdmission[]) => void, onError: (e: Error) => void, max = 300): () => void {
  const uid = uidOrThrow();
  return onSnapshot(
    query(admCol(uid), orderBy("admittedAt", "desc"), limit(max)),
    (snap) => onData(snap.docs.map((d) => d.data() as IcuAdmission)),
    (err) => onError(err),
  );
}

export async function admitPatient(args: {
  unit: IcuUnit; bed: string; patientLabel: string; uhid?: string; ageYears?: number | null;
  sex?: "M" | "F" | "Other" | null; source: IcuAdmissionSource; occupiedBeds: Set<string>;
}): Promise<IcuAdmission> {
  const uid = uidOrThrow();
  const label = args.patientLabel.trim().slice(0, 100);
  if (!label) throw new Error("Enter the patient's name or label.");
  if (!args.unit.beds.includes(args.bed)) throw new Error("Pick a bed in this unit.");
  if (args.occupiedBeds.has(`${args.unit.id}|${args.bed}`)) throw new Error(`${args.unit.name} Bed ${args.bed} is occupied.`);
  const now = new Date().toISOString();
  const age = typeof args.ageYears === "number" && Number.isFinite(args.ageYears) && args.ageYears >= 0 && args.ageYears < 130
    ? Math.floor(args.ageYears) : null;
  const adm: IcuAdmission = {
    id: newId("adm"), patientLabel: label, uhid: args.uhid?.trim().slice(0, 40) || null,
    ageYears: age, sex: args.sex || null, source: args.source, admittedAt: now,
    status: "active", outcome: null, outcomeAt: null,
    unitId: args.unit.id, unitName: args.unit.name, unitType: args.unit.type, bed: args.bed,
    stays: [{ unitId: args.unit.id, unitName: args.unit.name, bed: args.bed, inAt: now, outAt: null }],
    problemsPreview: null, supportChips: [], fastHugsGapCount: 11, openFlagCount: 0, latestNoteId: null, updatedAt: now,
  };
  await runTransaction(db, async (tx) => {
    if (await bedHeldByOther(tx, uid, args.unit.id, args.bed, null)) {
      throw new Error(`${args.unit.name} Bed ${args.bed} was just taken on another device. Pick another bed.`);
    }
    tx.set(doc(bedsCol(uid), bedKey(args.unit.id, args.bed)), { admissionId: adm.id, unitId: args.unit.id, bed: args.bed, since: now });
    tx.set(doc(admCol(uid), adm.id), sanitizeForFirestore(adm));
  });
  return adm;
}

export async function moveBed(adm: IcuAdmission, unit: IcuUnit, bed: string, occupiedBeds: Set<string>): Promise<void> {
  const uid = uidOrThrow();
  if (!unit.beds.includes(bed)) throw new Error("Pick a bed in this unit.");
  if (adm.unitId === unit.id && adm.bed === bed) return;
  if (occupiedBeds.has(`${unit.id}|${bed}`)) throw new Error(`${unit.name} Bed ${bed} is occupied.`);
  const now = new Date().toISOString();
  await runTransaction(db, async (tx) => {
    // Residual R4: act only on the admission as it is saved NOW (not the copy on screen).
    const admRef = doc(admCol(uid), adm.id);
    const curSnap = await tx.get(admRef);
    const cur = assertAdmissionUnchanged(curSnap.exists() ? (curSnap.data() as IcuAdmission) : null, adm);
    if (await bedHeldByOther(tx, uid, unit.id, bed, adm.id)) {
      throw new Error(`${unit.name} Bed ${bed} was just taken on another device. Pick another bed.`);
    }
    const oldLockRef = doc(bedsCol(uid), bedKey(cur.unitId, cur.bed));
    const oldLockSnap = await tx.get(oldLockRef);
    const stays = closeOpenStays(cur, now);
    stays.push({ unitId: unit.id, unitName: unit.name, bed, inAt: now, outAt: null });
    tx.set(doc(bedsCol(uid), bedKey(unit.id, bed)), { admissionId: adm.id, unitId: unit.id, bed, since: now });
    releaseLock(tx, uid, oldLockRef, oldLockSnap.exists() ? (oldLockSnap.data() as BedLock) : null, adm.id);
    tx.update(admRef, sanitizeForFirestore({ unitId: unit.id, unitName: unit.name, unitType: unit.type, bed, stays, updatedAt: now }));
  });
}

export async function closeAdmission(adm: IcuAdmission, outcome: IcuOutcome): Promise<void> {
  const uid = uidOrThrow();
  const now = new Date().toISOString();
  await runTransaction(db, async (tx) => {
    // Residual R4: re-read and validate the admission inside the transaction.
    const admRef = doc(admCol(uid), adm.id);
    const curSnap = await tx.get(admRef);
    const cur = assertAdmissionUnchanged(curSnap.exists() ? (curSnap.data() as IcuAdmission) : null, adm);
    const lockRef = doc(bedsCol(uid), bedKey(cur.unitId, cur.bed));
    const lockSnap = await tx.get(lockRef);
    tx.update(admRef, { status: "closed", outcome, outcomeAt: now, stays: closeOpenStays(cur, now), updatedAt: now });
    releaseLock(tx, uid, lockRef, lockSnap.exists() ? (lockSnap.data() as BedLock) : null, adm.id); // bed released
  });
}

/**
 * Residual R3: create bed locks for admissions made before locks existed. Safe to run any number of times:
 * each bed is re-checked inside its own transaction against what is saved now, and nothing is written when the
 * lock is already right. Beds with more than one active patient get a lock listing all of them (nobody is moved);
 * the ICU home shows them for the doctor to sort out.
 */
export async function migrateBedLocks(): Promise<{ written: number; duplicateBeds: number }> {
  const uid = uidOrThrow();
  const [admSnap, lockSnap] = await Promise.all([
    getDocs(query(admCol(uid), where("status", "==", "active"))),
    getDocs(bedsCol(uid)),
  ]);
  const active = admSnap.docs.map((d) => d.data() as IcuAdmission);
  const locks = lockSnap.docs.map((d) => d.data() as BedLock);
  const plan = planBedLockMigration(active, locks, new Date().toISOString());
  let written = 0;
  let duplicateBeds = 0;
  for (const item of plan) {
    const did = await runTransaction(db, async (tx) => {
      const lockRef = doc(bedsCol(uid), bedKey(item.unitId, item.bed));
      const ls = await tx.get(lockRef);
      const existing = ls.exists() ? (ls.data() as BedLock) : null;
      const ids = new Set([...item.admissionIds, ...(existing ? [existing.admissionId, ...(existing.duplicateIds || [])] : [])]);
      const fresh: IcuAdmission[] = [];
      for (const id of ids) {
        const s = await tx.get(doc(admCol(uid), id));
        if (s.exists()) fresh.push(s.data() as IcuAdmission);
      }
      const want = desiredLock(item.unitId, item.bed, fresh, existing, new Date().toISOString());
      if (sameLock(want, existing)) return { wrote: false, dup: !!want?.duplicateIds };
      if (want) tx.set(lockRef, sanitizeForFirestore(want)); else tx.delete(lockRef);
      return { wrote: true, dup: !!want?.duplicateIds };
    });
    if (did.wrote) written++;
    if (did.dup) duplicateBeds++;
  }
  return { written, duplicateBeds };
}

// ── Notes ─────────────────────────────────────────────────────
export function subscribeNotes(admId: string, onData: (n: IcuNote[]) => void, onError: (e: Error) => void): () => void {
  const uid = uidOrThrow();
  return onSnapshot(
    query(notesCol(uid, admId), orderBy("createdAt", "desc")),
    (snap) => onData(snap.docs.map((d) => d.data() as IcuNote)),
    (err) => onError(err),
  );
}

/** First note = admission note; afterwards a daily note carrying forward the stable record. */
export async function startNote(adm: IcuAdmission, authorName: string | null): Promise<IcuNote> {
  const uid = uidOrThrow();
  const prevSnap = await getDocs(query(notesCol(uid, adm.id), orderBy("createdAt", "desc"), limit(1)));
  const prev = prevSnap.empty ? null : (prevSnap.docs[0].data() as IcuNote);
  const note = prev
    ? carryForwardNote(prev, { authorUid: uid, authorName })
    : newNote({ admissionId: adm.id, kind: "admission", authorUid: uid, authorName });
  await setDoc(doc(notesCol(uid, adm.id), note.id), sanitizeForFirestore(note));
  await refreshCensus(adm.id, note);
  return note;
}

/** The most recent note of an admission, or null. Used by ICU handover and Cases. */
export async function getLatestNote(admId: string): Promise<IcuNote | null> {
  const uid = uidOrThrow();
  const snap = await getDocs(query(notesCol(uid, admId), orderBy("createdAt", "desc"), limit(1)));
  return snap.empty ? null : (snap.docs[0].data() as IcuNote);
}

export interface SaveResult<T> { saved: T; conflicts: string[] }

/**
 * Concurrency-safe note save (Audit P0-03): a transaction compares with what is in Firestore now.
 * If another device saved meanwhile, both sets of changes are merged field by field (threeWayMerge);
 * a field both devices changed keeps the already-saved value and is returned in `conflicts`.
 * `base` = the version this device last loaded/saved (null for a note this device just created).
 */
export const NOTE_MERGE_IGNORE = new Set(["updatedAt", "rev"]);

async function writeNoteMerged(base: IcuNote | null, local: IcuNote, finalize?: (n: IcuNote) => IcuNote): Promise<SaveResult<IcuNote>> {
  const uid = uidOrThrow();
  const ref = doc(notesCol(uid, local.admissionId), local.id);
  const result = await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const remote = snap.exists() ? (snap.data() as IcuNote) : null;
    // Residual R5/R6: lists merge item by item; a real conflict keeps BOTH versions on the note
    // (mergeConflicts) until the doctor chooses, and a note with open conflicts cannot be signed.
    const plan = planMergedWrite<IcuNote>({
      base, local, remote, ignore: NOTE_MERGE_IGNORE,
      signedMessage: "This note was signed on another device and can no longer be edited.",
      finalize,
    });
    tx.set(ref, sanitizeForFirestore(plan.next));
    return { saved: plan.next, conflicts: plan.conflicts };
  });
  await refreshCensus(local.admissionId, result.saved);
  return result;
}

export async function saveNote(base: IcuNote | null, note: IcuNote): Promise<SaveResult<IcuNote>> {
  if (note.status === "signed") throw new Error("This note is signed and can no longer be edited.");
  return writeNoteMerged(base, note);
}

export async function signNote(base: IcuNote | null, note: IcuNote): Promise<SaveResult<IcuNote>> {
  return writeNoteMerged(base, note, (n) => {
    const now = new Date().toISOString();
    return { ...n, status: "signed" as const, signedAt: now, updatedAt: now };
  });
}

/** Task ticks are allowed on signed notes (rules permit only tasks/updatedAt to change). */
export async function saveTasks(note: IcuNote): Promise<void> {
  const uid = uidOrThrow();
  await updateDoc(doc(notesCol(uid, note.admissionId), note.id), sanitizeForFirestore({
    tasks: note.tasks, updatedAt: new Date().toISOString(),
  }));
}

async function refreshCensus(admId: string, note: IcuNote): Promise<void> {
  const uid = uidOrThrow();
  try {
    await updateDoc(doc(admCol(uid), admId), sanitizeForFirestore({
      problemsPreview: IcuProblemsPreview(note.sections.problems),
      supportChips: supportChips(note),
      fastHugsGapCount: fastHugsGapCount(note.fastHugs),
      openFlagCount: note.flags.filter((f) => !f.resolved).length,
      latestNoteId: note.id,
      updatedAt: new Date().toISOString(),
    }));
  } catch (e) {
    // The note itself is already saved; the dashboard badges will refresh on the next save.
    console.warn("[ICU] census refresh failed", e);
  }
}