// FILE: src/opd/opdTypes.ts   (REPLACE WHOLE FILE — copy everything)
/**
 * ErMate — OPD Mode (Other Modes), Phase 1 data types.
 *
 * Storage (Phase 1, personal workspace, owner-only rules — same as ICU Phase 1):
 *   users/{uid}/opdClinics/{clinicId}
 *   users/{uid}/opdPatients/{followUpCode}      ← doc id IS the follow-up code (unique, O(1) lookup)
 *   users/{uid}/opdVisits/{visitId}
 *
 * Identity (locked, 26 + 30 Nov 2026): NO patient name, NO UHID, NO phone anywhere.
 *   - OPD token  = per clinic, per day working handle ("Med OPD · Token 23").
 *   - Follow-up code = random 6 characters ("K7Q-3MX"), printed on the Rx slip, links later visits.
 *   - No code at review → new, unlinked patient. Never guess a link.
 *
 * Rule 8 everywhere: not dictated / not entered = null → "Not documented". No clinical defaults,
 * including drug dose, frequency, duration, route and food timing.
 */

import type { MergeConflictRecord } from "../utils/docMerge";

export type OpdSpecialty =
  | "GEN_MED" | "PAEDS" | "OBG"
  | "GEN_SURG" | "ORTHO" | "UROLOGY" | "NEUROSURGERY" | "CTVS_VASCULAR" | "PLASTICS" | "SURG_ONC"
  | "MED_ONC" | "RAD_ONC" | "NEPHRO" | "NEURO" | "CARDIO" | "PSYCH" | "DERM" | "ENT" | "OPHTHAL" | "OTHER";

export const OPD_SPECIALTIES: { id: OpdSpecialty; label: string }[] = [
  { id: "GEN_MED", label: "General Medicine" },
  { id: "PAEDS", label: "Paediatrics" },
  { id: "OBG", label: "Obstetrics & Gynaecology" },
  { id: "GEN_SURG", label: "General / GI Surgery" },
  { id: "ORTHO", label: "Orthopaedics" },
  { id: "UROLOGY", label: "Urology" },
  { id: "NEUROSURGERY", label: "Neurosurgery" },
  { id: "CTVS_VASCULAR", label: "CTVS / Vascular" },
  { id: "PLASTICS", label: "Plastic Surgery / Burns" },
  { id: "SURG_ONC", label: "Surgical Oncology" },
  { id: "MED_ONC", label: "Medical Oncology" },
  { id: "RAD_ONC", label: "Radiation Oncology" },
  { id: "NEPHRO", label: "Nephrology" },
  { id: "NEURO", label: "Neurology" },
  { id: "CARDIO", label: "Cardiology" },
  { id: "PSYCH", label: "Psychiatry" },
  { id: "DERM", label: "Dermatology" },
  { id: "ENT", label: "ENT" },
  { id: "OPHTHAL", label: "Ophthalmology" },
  { id: "OTHER", label: "Other" },
];

export interface OpdClinic {
  id: string;
  name: string; // hospital's own name, e.g. "Medicine OPD 2"
  specialty: OpdSpecialty;
  /** 2–4 letter short code printed in patient codes, e.g. "MED" → MED-011226-K7Q. Optional (older clinics). */
  code?: string;
  createdAt: string;
}

export interface OpdPatient {
  id: string; // = patient code, stored without dashes: "MED011226K7Q" (older: "K7Q3MX")
  followUpCode: string; // display form "MED-011226-K7Q"
  ageYears: number | null;
  sex: "M" | "F" | "Other" | null;
  createdAt: string;
  lastVisitAt: string;
  visitCount: number;
}

export type OpdVisitType = "NEW" | "FOLLOW_UP" | "REPORT_REVIEW";
export const OPD_VISIT_TYPES: { id: OpdVisitType; label: string }[] = [
  { id: "NEW", label: "New" },
  { id: "FOLLOW_UP", label: "Follow-up" },
  { id: "REPORT_REVIEW", label: "Report review" },
];

// ── Note sections ─────────────────────────────────────────────

export type OpdExamSystem =
  | "general" | "cardiovascular" | "respiratory" | "abdomen" | "neurological" | "musculoskeletal" | "skin" | "other";

export type ExamStatus = "not_documented" | "documented" | "not_assessed" | "unable";

export interface OpdExamEntry {
  status: ExamStatus;
  text: string | null;
  source: "dictated" | "attested-normal" | "manual" | null;
  reason: string | null;
  confirmedAt: string | null;
}

export interface OpdObservation {
  id: string;
  name: string;
  value: string;
  unit: string | null;
  /** as dictated ("today", "12 Nov", "last week"); null = not stated. Never invented. */
  time: string | null;
}

export type DxTrend = "improving" | "static" | "worse";

export interface OpdDiagnosis {
  id: string;
  text: string;
  icd10: string | null; // only if dictated or typed by the doctor — never AI-assigned
  trend: DxTrend | null;
  suspected: boolean;
  status: "active" | "resolved";
  carried: boolean;
}

export interface OpdMed {
  id: string;
  text: string; // exactly as dictated ("amlodipine 5")
  carried: boolean;
}

export type AllergyStatus = "not_documented" | "nkda" | "documented";

export interface OpdAllergies {
  status: AllergyStatus;
  items: string[];
  /** true when copied from the last visit and not yet confirmed today */
  carried: boolean;
}

export interface OpdReview {
  text: string | null; // as dictated: "after 4 weeks", "with reports"
  date: string | null; // YYYY-MM-DD, only when calculable from the dictation
}

export interface OpdCoreSections {
  chiefComplaint: string | null;
  hpi: string | null;
  pastHistory: string | null;
  sinceLastVisit: string | null;
  currentMeds: OpdMed[];
  stoppedMeds: string[];
  allergies: OpdAllergies;
  vitals: OpdObservation[];
  exam: Record<OpdExamSystem, OpdExamEntry>;
  reports: OpdObservation[];
  diagnoses: OpdDiagnosis[];
  differentials: string[];
  investigationsOrdered: string[];
  advice: string[];
  redFlags: string[];
  referral: string | null;
  review: OpdReview;
}

// ── Prescription ──────────────────────────────────────────────

export interface OpdRxLine {
  id: string;
  drug: string; // verbatim, brand or generic as said: "Tab Metformin", "Inj Ceftriaxone"
  dose: string | null; // "500 mg", "1 tab"
  route: string | null; // "oral", "IV", "IM", "SC"
  frequency: string | null; // "BD", "1-0-1", "SOS"
  duration: string | null; // "5 days", "1 month", "till review"
  foodTiming: string | null; // "after food"
  instructions: string | null;
  /** The line exactly as dictated, kept for audit. */
  asDictated: string | null;
  confirmed: boolean;
  confirmedAt: string | null;
  /** Reason the doctor gave to prescribe despite an allergy match. Required to print such a line. */
  allergyOverride: string | null;
}

// ── Specialty block (Phase 1: General Medicine) ───────────────

export type ChronicKey = "DM" | "HTN" | "THYROID" | "CKD" | "COPD_ASTHMA" | "IHD";
export type ChronicStatus = "not_documented" | "known" | "new" | "absent";

export interface ChronicEntry {
  status: ChronicStatus;
  control: string | null; // as dictated today: "well controlled", "HbA1c 8.2, poorly controlled"
  /** true when the status was copied from the last visit and not yet confirmed today */
  carried: boolean;
}

export type ScreenStatus = "not_documented" | "done" | "not_done" | "due";
export interface ScreenEntry {
  status: ScreenStatus;
  detail: string | null;
}

export interface MedicineBlockData {
  chronic: Record<ChronicKey, ChronicEntry>;
  targets: { bp: string | null; hba1c: string | null; ldl: string | null };
  screening: { foot: ScreenEntry; fundus: ScreenEntry; urineAcr: ScreenEntry };
}

export interface OpdSpecialtyData {
  blockId: string; // "gen_med_v1", or "core_only" when no block is built yet
  blockVersion: number;
  medicine?: MedicineBlockData;
}

// ── Flags ─────────────────────────────────────────────────────

export interface OpdFlag {
  id: string;
  order: string; // exactly as dictated
  issue: string;
  resolved: boolean;
}

// ── Visit ─────────────────────────────────────────────────────

export interface OpdVisit {
  id: string;
  clinicId: string;
  clinicName: string;
  specialty: OpdSpecialty;
  /** Follow-up code without dash ("K7Q3MX"). Links visits of the same patient. */
  patientId: string;
  token: number;
  visitDate: string; // YYYY-MM-DD local
  visitType: OpdVisitType;
  ageYears: number | null;
  sex: "M" | "F" | "Other" | null;
  status: "draft" | "signed";
  createdAt: string;
  updatedAt: string;
  signedAt: string | null;
  authorUid: string;
  authorName: string | null;
  core: OpdCoreSections;
  specialtyData: OpdSpecialtyData;
  rx: OpdRxLine[];
  flags: OpdFlag[];
  /** Section wording the doctor edited in the Preview tab (key = EMR section key). */
  emrEdits?: Record<string, string>;
  /** Edits that conflicted with a version saved on another device; both values kept until the doctor decides. Blocks signing. */
  mergeConflicts?: MergeConflictRecord[];
  printedAt: string | null;
  // list badges
  ccPreview: string | null;
  openFlagCount: number;
  unconfirmedRxCount: number;
}

/** Shape returned by /api/opd/extract after client-side sanitising. */
export interface OpdExtraction {
  chiefComplaint: string | null;
  hpi: string | null;
  pastHistory: string | null;
  sinceLastVisit: string | null;
  currentMeds: string[];
  stoppedMeds: string[];
  allergies: { nkda: boolean; items: string[] };
  vitals: { name: string; value: string; unit: string | null; time: string | null }[];
  exam: Partial<Record<OpdExamSystem, string>>;
  attestedNormal: boolean;
  reports: { name: string; value: string; unit: string | null; time: string | null }[];
  diagnoses: { text: string; suspected: boolean; trend: DxTrend | null; icd10: string | null }[];
  differentials: string[];
  rx: {
    drug: string; dose: string | null; route: string | null; frequency: string | null;
    duration: string | null; foodTiming: string | null; instructions: string | null; asDictated: string | null;
  }[];
  investigationsOrdered: string[];
  advice: string[];
  redFlags: string[];
  referral: string | null;
  review: string | null;
  medicine: {
    chronic: Partial<Record<ChronicKey, { status: "known" | "new" | "absent"; control: string | null }>>;
    targets: { bp: string | null; hba1c: string | null; ldl: string | null };
    screening: Partial<Record<"foot" | "fundus" | "urineAcr", { status: "done" | "not_done" | "due"; detail: string | null }>>;
  };
  flags: { order: string; issue: string }[];
}