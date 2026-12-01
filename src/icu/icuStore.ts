// FILE: src/icu/icuStore.ts   (REPLACE WHOLE FILE — copy everything)
/**
 * ErMate — ICU Mode Firestore access (Phase 1, personal workspace).
 * Paths: users/{uid}/icuUnits, users/{uid}/icuAdmissions, users/{uid}/icuAdmissions/{id}/notes
 */

import {
  collection, doc, onSnapshot, orderBy, query, setDoc, updateDoc, where, getDocs, limit, runTransaction,
} from "firebase/firestore";
import { threeWayMerge } from "../utils/docMerge";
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
export const bedKey = (unitId: string, bed: string) => `${unitId}__${bed}`;

/** Lock is held only if it points to an admission that is still active in that same bed. */
async function bedHeldByOther(tx: any, uid: string, unitId: string, bed: string, selfAdmId: string | null): Promise<boolean> {
  const lockSnap = await tx.get(doc(bedsCol(uid), bedKey(unitId, bed)));
  if (!lockSnap.exists()) return false;
  const holder = (lockSnap.data() as any)?.admissionId as string | undefined;
  if (!holder || holder === selfAdmId) return false;
  const holderSnap = await tx.get(doc(admCol(uid), holder));
  if (!holderSnap.exists()) return false;
  const h = holderSnap.data() as IcuAdmission;
  return h.status === "active" && h.unitId === unitId && h.bed === bed;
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
  const stays = adm.stays.map((s) => (s.outAt ? s : { ...s, outAt: now }));
  stays.push({ unitId: unit.id, unitName: unit.name, bed, inAt: now, outAt: null });
  await runTransaction(db, async (tx) => {
    if (await bedHeldByOther(tx, uid, unit.id, bed, adm.id)) {
      throw new Error(`${unit.name} Bed ${bed} was just taken on another device. Pick another bed.`);
    }
    const oldLockRef = doc(bedsCol(uid), bedKey(adm.unitId, adm.bed));
    const oldLock = await tx.get(oldLockRef);
    tx.set(doc(bedsCol(uid), bedKey(unit.id, bed)), { admissionId: adm.id, unitId: unit.id, bed, since: now });
    if (oldLock.exists() && (oldLock.data() as any)?.admissionId === adm.id) tx.delete(oldLockRef);
    tx.update(doc(admCol(uid), adm.id), sanitizeForFirestore({
      unitId: unit.id, unitName: unit.name, unitType: unit.type, bed, stays, updatedAt: now,
    }));
  });
}

export async function closeAdmission(adm: IcuAdmission, outcome: IcuOutcome): Promise<void> {
  const uid = uidOrThrow();
  const now = new Date().toISOString();
  const stays = adm.stays.map((s) => (s.outAt ? s : { ...s, outAt: now }));
  await runTransaction(db, async (tx) => {
    const lockRef = doc(bedsCol(uid), bedKey(adm.unitId, adm.bed));
    const lock = await tx.get(lockRef);
    tx.update(doc(admCol(uid), adm.id), { status: "closed", outcome, outcomeAt: now, stays, updatedAt: now });
    if (lock.exists() && (lock.data() as any)?.admissionId === adm.id) tx.delete(lockRef); // bed released
  });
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
async function writeNoteMerged(base: IcuNote | null, local: IcuNote, finalize?: (n: IcuNote) => IcuNote): Promise<SaveResult<IcuNote>> {
  const uid = uidOrThrow();
  const ref = doc(notesCol(uid, local.admissionId), local.id);
  const result = await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const remote = snap.exists() ? (snap.data() as IcuNote) : null;
    if (remote && remote.status === "signed") throw new Error("This note was signed on another device and can no longer be edited.");
    let merged: IcuNote = local;
    let conflicts: string[] = [];
    if (remote && base && ((remote as any).rev || 0) !== ((base as any).rev || 0)) {
      const m = threeWayMerge<IcuNote>(base, local, remote);
      merged = m.merged;
      conflicts = m.conflicts;
    }
    const now = new Date().toISOString();
    let next: IcuNote = { ...merged, updatedAt: now };
    if (finalize) next = finalize(next);
    (next as any).rev = (((remote as any)?.rev) || 0) + 1;
    tx.set(ref, sanitizeForFirestore(next));
    return { saved: next, conflicts };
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