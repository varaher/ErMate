// FILE: src/opd/opdStore.ts   (REPLACE WHOLE FILE — copy everything)
/**
 * ErMate — OPD Mode Firestore access (Phase 1, personal workspace — same scope as ICU Phase 1).
 * Paths: users/{uid}/opdClinics, users/{uid}/opdPatients/{CODE}, users/{uid}/opdVisits
 *
 * No patient name, UHID or phone is ever written (rules reject those keys too).
 */

import {
  collection, doc, getDoc, getDocs, onSnapshot, orderBy, query, runTransaction, setDoc, updateDoc, where,
} from "firebase/firestore";
import { auth, db } from "../firebase";
import { sanitizeForFirestore } from "../utils/firestoreSanitizer";
import { planMergedWrite } from "../utils/mergedWrite";
import type { OpdClinic, OpdPatient, OpdSpecialty, OpdVisit, OpdVisitType } from "./opdTypes";
import {
  carryForwardVisit, clinicCodeFor, formatFollowUpCode, generateFollowUpCode, localDateKey, newId, newVisit,
  normalizeClinicCode,
  normalizeFollowUpCode, refreshBadges, signBlockers,
} from "./opdLogic";

function uidOrThrow(): string {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error("Please sign in again.");
  return uid;
}

const clinicsCol = (uid: string) => collection(db, "users", uid, "opdClinics");
const patientsCol = (uid: string) => collection(db, "users", uid, "opdPatients");
const visitsCol = (uid: string) => collection(db, "users", uid, "opdVisits");

const cleanAge = (a: number | null | undefined) =>
  typeof a === "number" && Number.isFinite(a) && a >= 0 && a < 130 ? Math.floor(a) : null;

// ── Clinics ───────────────────────────────────────────────────
export function subscribeClinics(onData: (c: OpdClinic[]) => void, onError: (e: Error) => void): () => void {
  const uid = uidOrThrow();
  return onSnapshot(
    query(clinicsCol(uid), orderBy("createdAt", "asc")),
    (snap) => onData(snap.docs.map((d) => d.data() as OpdClinic)),
    (err) => onError(err),
  );
}

export async function createClinic(args: { name: string; specialty: OpdSpecialty; code?: string | null }): Promise<OpdClinic> {
  const uid = uidOrThrow();
  const name = args.name.trim().slice(0, 40);
  if (!name) throw new Error("Enter a clinic name, e.g. Medicine OPD 2.");
  const code = normalizeClinicCode(args.code) || clinicCodeFor({ specialty: args.specialty });
  const clinic: OpdClinic = { id: newId("clinic"), name, specialty: args.specialty, code, createdAt: new Date().toISOString() };
  await setDoc(doc(clinicsCol(uid), clinic.id), sanitizeForFirestore(clinic));
  return clinic;
}

// ── Visits ────────────────────────────────────────────────────
/** Today's visits across all clinics (filter by clinic on the client — no composite index needed). */
export function subscribeVisitsForDate(dateKey: string, onData: (v: OpdVisit[]) => void, onError: (e: Error) => void): () => void {
  const uid = uidOrThrow();
  return onSnapshot(
    query(visitsCol(uid), where("visitDate", "==", dateKey)),
    (snap) => onData(snap.docs.map((d) => d.data() as OpdVisit).sort((a, b) => a.token - b.token)),
    (err) => onError(err),
  );
}

/** Every visit of one patient (by follow-up code), newest first. */
export function subscribePatientVisits(patientId: string, onData: (v: OpdVisit[]) => void, onError: (e: Error) => void): () => void {
  const uid = uidOrThrow();
  return onSnapshot(
    query(visitsCol(uid), where("patientId", "==", patientId)),
    (snap) => onData(snap.docs.map((d) => d.data() as OpdVisit).sort((a, b) => b.createdAt.localeCompare(a.createdAt))),
    (err) => onError(err),
  );
}

export function nextToken(clinicId: string, todaysVisits: OpdVisit[]): number {
  const max = todaysVisits.filter((v) => v.clinicId === clinicId).reduce((m, v) => Math.max(m, v.token || 0), 0);
  return max + 1;
}

function checkToken(token: number, clinicId: string, todaysVisits: OpdVisit[]): number {
  const t = Math.round(token);
  if (!Number.isInteger(t) || t < 1 || t > 9999) throw new Error("Token must be a whole number from 1 to 9999.");
  if (todaysVisits.some((v) => v.clinicId === clinicId && v.token === t)) throw new Error(`Token ${t} is already used in this clinic today.`);
  return t;
}

/** New patient: patient code CLINIC-DDMMYY-XXX (collision-checked in a transaction) + first visit. */
export async function startNewPatientVisit(args: {
  clinic: OpdClinic; token: number; ageYears: number | null; sex: "M" | "F" | "Other" | null;
  todaysVisits: OpdVisit[]; authorName: string | null;
}): Promise<OpdVisit> {
  const uid = uidOrThrow();
  const token = checkToken(args.token, args.clinic.id, args.todaysVisits);
  const now = new Date().toISOString();
  const age = cleanAge(args.ageYears);
  for (let attempt = 0; attempt < 6; attempt++) {
    const code = generateFollowUpCode(clinicCodeFor(args.clinic), new Date());
    const visit = refreshBadges(newVisit({
      clinic: args.clinic, patientId: code, token, visitType: "NEW", ageYears: age, sex: args.sex || null,
      authorUid: uid, authorName: args.authorName,
    }));
    const patient: OpdPatient = {
      id: code, followUpCode: formatFollowUpCode(code), ageYears: age, sex: args.sex || null,
      createdAt: now, lastVisitAt: now, visitCount: 1,
    };
    const created = await runTransaction(db, async (tx) => {
      const pRef = doc(patientsCol(uid), code);
      const existing = await tx.get(pRef);
      if (existing.exists()) return false; // collision — try another code
      tx.set(pRef, sanitizeForFirestore(patient));
      tx.set(doc(visitsCol(uid), visit.id), sanitizeForFirestore(visit));
      return true;
    });
    if (created) return visit;
  }
  throw new Error("Could not create a follow-up code. Please try again.");
}

/**
 * Follow-up / report review: the code MUST exist. Carries the stable record from the latest earlier visit.
 * Unknown code → error; the doctor may start a new, unlinked patient instead. Never guesses a link.
 */
export async function startFollowUpVisit(args: {
  clinic: OpdClinic; token: number; code: string; visitType: Exclude<OpdVisitType, "NEW">;
  todaysVisits: OpdVisit[]; authorName: string | null;
}): Promise<OpdVisit> {
  const uid = uidOrThrow();
  const raw = normalizeFollowUpCode(args.code);
  if (!raw) throw new Error("That is not a valid patient code. It looks like MED-011226-K7Q (clinic · date · 3 letters).");
  const token = checkToken(args.token, args.clinic.id, args.todaysVisits);
  const pRef = doc(patientsCol(uid), raw);
  const pSnap = await getDoc(pRef);
  if (!pSnap.exists()) throw new Error(`No patient found with code ${formatFollowUpCode(raw)}. Check the slip, or start as a new patient.`);
  const patient = pSnap.data() as OpdPatient;

  const prevSnap = await getDocs(query(visitsCol(uid), where("patientId", "==", raw)));
  const prev = prevSnap.docs.map((d) => d.data() as OpdVisit).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] || null;
  const base = {
    clinic: args.clinic, patientId: raw, token, visitType: args.visitType as OpdVisitType,
    ageYears: patient.ageYears, sex: patient.sex, authorUid: uid, authorName: args.authorName,
  };
  const visit = refreshBadges(prev ? carryForwardVisit(prev, base) : newVisit(base));
  const now = new Date().toISOString();
  await setDoc(doc(visitsCol(uid), visit.id), sanitizeForFirestore(visit));
  try {
    await updateDoc(pRef, { lastVisitAt: now, visitCount: (patient.visitCount || 0) + 1 });
  } catch (e) {
    console.warn("[OPD] patient visit count not updated", e); // convenience only
  }
  return visit;
}

export interface SaveResult<T> { saved: T; conflicts: string[] }

/**
 * Concurrency-safe visit save (Audit P0-03; residual R5–R7, 1 Dec 2026). In one transaction: read what is saved
 * now; if another device saved since `base`, merge (item-by-item for lists). A field both devices changed:
 *   - normal saves keep the saved value AND a `mergeConflicts` record with both versions (doctor decides later;
 *     signing is refused until then);
 *   - `abortOnConflict` (OPD preview Apply) writes NOTHING and throws MergeConflictError instead.
 */
export const VISIT_MERGE_IGNORE = new Set(["updatedAt", "rev", "ccPreview", "openFlagCount", "unconfirmedRxCount"]);

async function writeVisitMerged(
  base: OpdVisit | null, local: OpdVisit, opts: { finalize?: (v: OpdVisit) => OpdVisit; abortOnConflict?: boolean } = {},
): Promise<SaveResult<OpdVisit>> {
  const uid = uidOrThrow();
  const ref = doc(visitsCol(uid), local.id);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const remote = snap.exists() ? (snap.data() as OpdVisit) : null;
    const plan = planMergedWrite<OpdVisit>({
      base, local, remote, ignore: VISIT_MERGE_IGNORE,
      signedMessage: "This visit was signed on another device and can no longer be edited.",
      abortOnConflict: opts.abortOnConflict, post: refreshBadges, finalize: opts.finalize,
    });
    tx.set(ref, sanitizeForFirestore(plan.next));
    return { saved: plan.next, conflicts: plan.conflicts };
  });
}

export async function saveVisit(base: OpdVisit | null, v: OpdVisit, opts: { abortOnConflict?: boolean } = {}): Promise<SaveResult<OpdVisit>> {
  if (v.status === "signed") throw new Error("This visit is signed and can no longer be edited.");
  return writeVisitMerged(base, v, { abortOnConflict: opts.abortOnConflict });
}

/** Signs only if the prescription safety checks pass on the MERGED version (Audit P0-04). */
export async function signVisit(base: OpdVisit | null, v: OpdVisit): Promise<SaveResult<OpdVisit>> {
  return writeVisitMerged(base, v, {
    finalize: (n) => {
      const blocked = signBlockers(n);
      if (blocked.length) throw new Error(`Resolve before signing: ${blocked.join(" ")}`);
      const now = new Date().toISOString();
      return { ...n, status: "signed" as const, signedAt: now, updatedAt: now };
    },
  });
}

/** Only printedAt/updatedAt may change on a signed visit (enforced by rules). */
export async function markPrinted(v: OpdVisit): Promise<void> {
  const uid = uidOrThrow();
  const now = new Date().toISOString();
  await updateDoc(doc(visitsCol(uid), v.id), { printedAt: now, updatedAt: now });
}

export const todayKey = () => localDateKey(new Date());