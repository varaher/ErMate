// FILE: src/opd/opdSpecialty.ts   (copy everything below this line — new file or replace whole file)
/**
 * ErMate — OPD specialty-block registry.
 *
 * Phase 1 builds ONE block: General Medicine (gen_med_v1). Every other specialty is recorded here as a
 * config (fields only) so later phases add a renderer + extraction hints without changing the visit model.
 * A clinic whose specialty has no built block uses the common OPD core only ("core_only").
 */
import type { ChronicKey, MedicineBlockData, OpdSpecialty, OpdSpecialtyData } from "./opdTypes";

export interface SpecialtyBlockConfig {
  blockId: string;
  version: number;
  specialties: OpdSpecialty[];
  label: string;
  built: boolean; // false = config only, not rendered yet
  fields: string[]; // planned fields (documentation for later phases)
  trendSeries: string[]; // observation names whose trends this specialty cares about
}

export const MEDICINE_BLOCK_ID = "gen_med_v1";
export const CORE_ONLY_BLOCK_ID = "core_only";

export const CHRONIC_ITEMS: { key: ChronicKey; label: string }[] = [
  { key: "DM", label: "Diabetes mellitus" },
  { key: "HTN", label: "Hypertension" },
  { key: "THYROID", label: "Thyroid disorder" },
  { key: "CKD", label: "Chronic kidney disease" },
  { key: "COPD_ASTHMA", label: "COPD / asthma" },
  { key: "IHD", label: "Ischaemic heart disease" },
];

export const SCREEN_ITEMS: { key: "foot" | "fundus" | "urineAcr"; label: string }[] = [
  { key: "foot", label: "Diabetic foot exam" },
  { key: "fundus", label: "Fundus examination" },
  { key: "urineAcr", label: "Urine ACR" },
];

export const SPECIALTY_BLOCKS: SpecialtyBlockConfig[] = [
  {
    blockId: MEDICINE_BLOCK_ID, version: 1, specialties: ["GEN_MED"], label: "General Medicine", built: true,
    fields: ["Chronic disease panel (DM, HTN, thyroid, CKD, COPD/asthma, IHD)", "Targets vs achieved (BP, HbA1c, LDL)", "Foot / fundus / urine ACR"],
    trendSeries: ["BP", "Weight", "RBS", "FBS", "PPBS", "HbA1c", "Creatinine", "TSH"],
  },
  // ── Config only (later phases) ──
  { blockId: "paeds_v1", version: 1, specialties: ["PAEDS"], label: "Paediatrics", built: false,
    fields: ["Weight-based dosing (weight required)", "Growth percentile", "Milestones", "Immunisation due"], trendSeries: ["Weight", "Height"] },
  { blockId: "obg_v1", version: 1, specialties: ["OBG"], label: "Obstetrics & Gynaecology", built: false,
    fields: ["LMP", "EDD", "G-P-L-A", "Gestational age (from dictated LMP/scan only)", "ANC checklist", "Fundal height", "FHR"], trendSeries: ["BP", "Weight", "Hb"] },
  { blockId: "surg_shared_v1", version: 1, specialties: ["GEN_SURG", "ORTHO", "UROLOGY", "NEUROSURGERY", "CTVS_VASCULAR", "PLASTICS", "SURG_ONC"], label: "Surgery (shared)", built: false,
    fields: ["Post-op day", "Wound / suture / drain status", "Histopathology", "Activity advice",
      "GI: abdomen, hernia/lump, stoma", "Urology: IPSS, PVR, stent removal date, uroflow", "Neurosurgery: wound, neuro status, shunt",
      "CTVS/Vascular: sternal wound, INR, pulses, ABI", "Plastics/Burns: %TBSA, graft take, scar", "Ortho: site/side, ROM, neurovascular, X-ray, splint/POP"],
    trendSeries: ["INR"] },
  { blockId: "onc_v1", version: 1, specialties: ["MED_ONC", "RAD_ONC", "SURG_ONC"], label: "Oncology", built: false,
    fields: ["Primary site", "Histology", "TNM stage", "Receptors / biomarkers", "Intent (curative/palliative)", "Regimen + cycle (C3D1)", "Next cycle date",
      "ECOG", "Pre-chemo fit/not-fit (CBC, LFT, RFT)", "CTCAE toxicity", "RECIST response", "RT dose / fractions", "Pain / palliative needs"],
    trendSeries: ["Hb", "WBC", "ANC", "Platelets", "Creatinine", "Weight"] },
  { blockId: "nephro_v1", version: 1, specialties: ["NEPHRO"], label: "Nephrology", built: false,
    fields: ["CKD stage", "Aetiology", "Dialysis (HD/PD, access, sessions/week, dry weight)", "Fluid status", "Renal-dose flag per Rx line",
      "Transplant: immunosuppressant levels, rejection signs"],
    trendSeries: ["Creatinine", "eGFR", "Potassium", "Hb", "Calcium", "Phosphate", "PTH", "Urine ACR", "BP", "Weight"] },
  { blockId: "neuro_v1", version: 1, specialties: ["NEURO"], label: "Neurology", built: false,
    fields: ["Power / tone / reflexes / CN / gait", "GCS (E/V/M separate)", "mRS", "NIHSS", "Seizure log", "AED levels", "Headache diary", "PD on/off"],
    trendSeries: ["BP"] },
  { blockId: "cardio_v1", version: 1, specialties: ["CARDIO"], label: "Cardiology", built: false,
    fields: ["NYHA class", "ECG / echo summary", "EF", "Anticoagulation + INR"], trendSeries: ["BP", "HR", "Weight", "INR", "EF"] },
  { blockId: "psych_v1", version: 1, specialties: ["PSYCH"], label: "Psychiatry", built: false,
    fields: ["MSE", "Risk assessment", "Adherence"], trendSeries: [] },
  { blockId: "derm_v1", version: 1, specialties: ["DERM"], label: "Dermatology", built: false,
    fields: ["Lesion morphology", "Distribution", "Photo slot"], trendSeries: [] },
  { blockId: "ent_ophthal_v1", version: 1, specialties: ["ENT", "OPHTHAL"], label: "ENT / Ophthalmology", built: false,
    fields: ["ENT: otoscopy, tuning fork", "Eye: VA, IOP, fundus"], trendSeries: ["IOP"] },
];

/** The block a clinic of this specialty uses right now (only built blocks count). */
export function activeBlockFor(specialty: OpdSpecialty): SpecialtyBlockConfig | null {
  return SPECIALTY_BLOCKS.find((b) => b.built && b.specialties.includes(specialty)) || null;
}

/** Planned (not yet built) block for this specialty, for the "coming next" notice. */
export function plannedBlockFor(specialty: OpdSpecialty): SpecialtyBlockConfig | null {
  return SPECIALTY_BLOCKS.find((b) => !b.built && b.specialties.includes(specialty)) || null;
}

export function emptyMedicineBlock(): MedicineBlockData {
  const chronic = {} as MedicineBlockData["chronic"];
  for (const c of CHRONIC_ITEMS) chronic[c.key] = { status: "not_documented", control: null, carried: false };
  return {
    chronic,
    targets: { bp: null, hba1c: null, ldl: null },
    screening: {
      foot: { status: "not_documented", detail: null },
      fundus: { status: "not_documented", detail: null },
      urineAcr: { status: "not_documented", detail: null },
    },
  };
}

export function emptySpecialtyData(specialty: OpdSpecialty): OpdSpecialtyData {
  const block = activeBlockFor(specialty);
  if (block?.blockId === MEDICINE_BLOCK_ID) {
    return { blockId: MEDICINE_BLOCK_ID, blockVersion: block.version, medicine: emptyMedicineBlock() };
  }
  return { blockId: CORE_ONLY_BLOCK_ID, blockVersion: 1 };
}

export function trendSeriesFor(specialty: OpdSpecialty): string[] {
  const b = activeBlockFor(specialty) || plannedBlockFor(specialty);
  const base = ["BP", "Weight", "RBS"];
  const list = b?.trendSeries?.length ? b.trendSeries : base;
  return Array.from(new Set(list));
}