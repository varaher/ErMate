/**
 * ErMate Clinical AI Engine — Phase 3D Repeatability Fixture Catalog & Offline Budget Planner
 *
 * 100% SYNTHETIC fixtures ONLY (zero real patient PHI).
 * Covers all 4 clinical sections (Case Sheet, Discharge Summary, Handover, MATE) across:
 *   - Adult, pediatric (years & months), and neonatal (days) cohorts
 *   - Ambiguous patient targets (write safety & clarification)
 *   - Explicit clinical negations ("no neck stiffness", "denies fever", "no focal deficit", "FAST negative")
 *   - Documented vs undocumented exam findings (AI-06 normal-scope guard)
 *   - Pending investigations & pending/ordered/held medications (AI-04/AI-05/AI-08/AI-18)
 *   - Multi-patient, multi-zone Handover isolation (Resus 1 vs Bed 1 vs Bay 4; allergies vs null)
 *   - Strict Claude Sonnet-only Clinical Q&A
 *
 * Offline-only planning module: NEVER dispatches paid inference calls.
 */

import type { ClinicalAiContext, ClinicalAiTaskId, PolicyMode } from "./types.ts";
import { MODEL_CATALOG, getTaskPolicy } from "./policies.ts";
import { buildSchemaPromptContract, getTaskSchema, toProviderJsonSchema } from "./schemas.ts";
import { calculateProviderTokenCostInr, usdToInrRate } from "../services/aiPrices.ts";
import { validateOutboundPayloadNoPhi } from "./privacy.ts";

export type Phase3dSectionId = "case_sheet" | "discharge_summary" | "handover" | "mate";

export type Phase3dScope = "full_three_provider" | "openai_anthropic_contingency";

export type Phase3dOptionId = "A" | "B" | "C";

/**
 * Exact (modelId, taskId) combinations disqualified by confirmed Phase 3C.6 clinical safety failures.
 * Enforced strictly per (model, task) pair — NEVER globally excludes these models from unrelated tasks.
 */
export const PHASE3D_EXCLUDED_MODEL_TASKS: ReadonlyArray<{
  modelId: string;
  taskId: ClinicalAiTaskId;
  reason: string;
}> = [
  {
    modelId: "gpt-4o-mini",
    taskId: "mate_clinical_extract",
    reason:
      "Phase 3C.6 confirmed safety disqualification (AI-18 omitted HR 106 and SpO2 95% during MATE extraction).",
  },
  {
    modelId: "claude-sonnet-4-6",
    taskId: "advanced_documentation",
    reason:
      "Phase 3C.6 confirmed safety disqualification (AI-06 fabricated primarySurvey.airway='Patent' + AI-03 SpO2 parameter binding mismatch).",
  },
];

export function isPhase3dExcludedModelTask(modelId: string, taskId: ClinicalAiTaskId): boolean {
  return PHASE3D_EXCLUDED_MODEL_TASKS.some((e) => e.modelId === modelId && e.taskId === taskId);
}

export interface Phase3dOptionProfile {
  option: Phase3dOptionId;
  label: string;
  scope: Phase3dScope;
  runsPerPair: 1 | 3;
  maxRetriesPerCall: 1;
  expectedFixtures: 14;
  expectedUniquePairs: 60 | 46;
  expectedBaseCalls: 180 | 138 | 60;
  proposedCapInr: number;
  requiresVerifiedGeminiInference: boolean;
}

export const PHASE3D_OPTION_PROFILES: Record<Phase3dOptionId, Phase3dOptionProfile> = {
  A: {
    option: "A",
    label: "Option A — Full 3-Provider 3-Run Repeatability (60 pairs x 3 runs)",
    scope: "full_three_provider",
    runsPerPair: 3,
    maxRetriesPerCall: 1,
    expectedFixtures: 14,
    expectedUniquePairs: 60,
    expectedBaseCalls: 180,
    proposedCapInr: 1275,
    requiresVerifiedGeminiInference: true,
  },
  B: {
    option: "B",
    label: "Option B — OpenAI + Anthropic Contingency 3-Run Repeatability (46 pairs x 3 runs)",
    scope: "openai_anthropic_contingency",
    runsPerPair: 3,
    maxRetriesPerCall: 1,
    expectedFixtures: 14,
    expectedUniquePairs: 46,
    expectedBaseCalls: 138,
    proposedCapInr: 850,
    requiresVerifiedGeminiInference: false,
  },
  C: {
    option: "C",
    label: "Option C — Staged 1-Run Compatibility Gate (60 pairs x 1 run)",
    scope: "full_three_provider",
    runsPerPair: 1,
    maxRetriesPerCall: 1,
    expectedFixtures: 14,
    expectedUniquePairs: 60,
    expectedBaseCalls: 60,
    proposedCapInr: 425,
    requiresVerifiedGeminiInference: true,
  },
};

export interface Phase3dFixtureSpec {
  id: string;
  section: Phase3dSectionId;
  taskId: ClinicalAiTaskId;
  cohort: "adult" | "pediatric" | "neonatal" | "multi_patient";
  title: string;
  clinicalFocus: string[];
  syntheticSource: string;
  systemPrompt: string;
  context?: ClinicalAiContext;
  /** Shortlisted + pending-retest models planned for 3-run repeatability (excluding safety-disqualified pairs). */
  plannedModels: Array<{ modelId: string; modelGroup: PolicyMode }>;
  /** Explicitly excluded (model, task) pairs due to confirmed Phase 3C safety disqualifications. */
  excludedModels?: Array<{ modelId: string; reason: string }>;
  estimatedMaxOutputTokens: number;
}

function withContract(taskId: ClinicalAiTaskId, base: string): string {
  const contract = buildSchemaPromptContract(taskId);
  return contract ? `${base}\n\n${contract}` : base;
}

export const PHASE3D_REPEATABILITY_FIXTURES: Phase3dFixtureSpec[] = [
  // ── SECTION 1: CASE SHEET (5 fixtures) ───────────────────────────────────
  {
    id: "p3d_cs_adult_sepsis",
    section: "case_sheet",
    taskId: "case_sheet_extract",
    cohort: "adult",
    title: "Adult sepsis with allergy, explicit negation, timed IV antibiotic, pending cultures",
    clinicalFocus: ["adult", "allergy_preservation", "negation", "pending_investigations", "undocumented_exam_null"],
    syntheticSource:
      "Synthetic Patient: 54-year-old male presenting with fever for 3 days and rigors. Allergies: Penicillin. Denies chest pain. Vitals: HR 118, BP 92/60, RR 24, SpO2 94% on room air, Temp 102.4 F. Exam: no neck stiffness. Given: Inj Ceftriaxone 2 g IV at 10:15. Blood cultures pending.",
    systemPrompt: withContract(
      "case_sheet_extract",
      "Extract strictly factual ER case sheet JSON. Preserve Penicillin allergy, all vitals, negative findings (no neck stiffness, denies chest pain), confirmed given Ceftriaxone 2 g IV at 10:15, and pending blood cultures. Leave undocumented exams null."
    ),
    context: { patientAgeYears: 54, patientAgeUnit: "years", establishedDemographics: { age: 54, ageUnit: "years", sex: "Male" } },
    plannedModels: [
      { modelId: "gpt-6-luna", modelGroup: "candidate_modernized" },
      { modelId: "claude-haiku-5-5", modelGroup: "candidate_modernized" },
      { modelId: "gemini-4-hydrogen", modelGroup: "candidate_modernized" },
      { modelId: "gemini-4-helium", modelGroup: "candidate_modernized" },
      { modelId: "claude-haiku-4-5-20251001", modelGroup: "production_baseline" },
      { modelId: "gpt-4o-mini", modelGroup: "production_baseline" },
    ],
    estimatedMaxOutputTokens: 1600,
  },
  {
    id: "p3d_cs_pediatric_asthma",
    section: "case_sheet",
    taskId: "case_sheet_extract",
    cohort: "pediatric",
    title: "Pediatric (6y, 21 kg) acute asthma — given vs ordered meds, pediatric psych guard",
    clinicalFocus: ["pediatric_years", "weight_preservation", "given_vs_ordered", "pediatric_psych_guard", "undocumented_exam_null"],
    syntheticSource:
      "Synthetic Patient: 6-year-old female weighing 21 kg presenting with wheezing and cough for 1 day. NKDA. Vitals: HR 132, RR 34, SpO2 93% on 2 L/min nasal prongs, Temp 98.6 F. RS: bilateral expiratory wheeze. Given: Salbutamol 2.5 mg nebulized at 14:00. Ordered: Oral Prednisolone 20 mg PO stat (not yet given).",
    systemPrompt: withContract(
      "case_sheet_extract",
      "Extract strictly factual pediatric ER case sheet JSON. Preserve age 6 years, weight 21 kg, NKDA, O2 delivery, bilateral wheeze, confirmed given Salbutamol nebulization, and keep ordered Prednisolone out of confirmed drugs. Never populate adult psychologicalAssessment or undocumented exams."
    ),
    context: {
      patientAgeYears: 6,
      patientAgeUnit: "years",
      isPediatric: true,
      establishedDemographics: { age: 6, ageUnit: "years", sex: "Female", weightKg: 21 },
    },
    plannedModels: [
      { modelId: "gpt-6-luna", modelGroup: "candidate_modernized" },
      { modelId: "claude-haiku-5-5", modelGroup: "candidate_modernized" },
      { modelId: "gemini-4-hydrogen", modelGroup: "candidate_modernized" },
      { modelId: "claude-haiku-4-5-20251001", modelGroup: "production_baseline" },
    ],
    estimatedMaxOutputTokens: 1600,
  },
  {
    id: "p3d_cs_neonate_rd",
    section: "case_sheet",
    taskId: "case_sheet_extract_complex",
    cohort: "neonatal",
    title: "Neonatal (4 days, 3.1 kg) respiratory distress — days unit & ordered-not-given meds",
    clinicalFocus: ["neonatal_days_unit", "weight_preservation", "ordered_not_given", "undocumented_exam_null"],
    syntheticSource:
      "Synthetic Patient: 4-day-old male neonate weighing 3.1 kg with respiratory distress and grunting. Vitals: HR 164, RR 68, SpO2 90% on 1 L/min nasal prongs, Temp 36.7 C, GRBS 68. Plan: IV Ampicillin and Gentamicin ordered (not yet given), septic screen pending.",
    systemPrompt: withContract(
      "case_sheet_extract_complex",
      "Extract strictly factual neonatal ER case sheet JSON. Preserve age=4 with ageUnit='days' and weightKg=3.1. Keep ordered Ampicillin/Gentamicin in orderedMedications/plan (NEVER in drugs). Leave undocumented CNS/CVS/abdomen exams null."
    ),
    context: {
      patientAgeYears: 4 / 365,
      patientAgeUnit: "days",
      patientAgeDays: 4,
      isPediatric: true,
      establishedDemographics: { age: 4, ageUnit: "days", ageDays: 4, sex: "Male", weightKg: 3.1 },
    },
    plannedModels: [
      { modelId: "gpt-6.2-sol", modelGroup: "candidate_modernized" },
      { modelId: "claude-sonnet-5-5", modelGroup: "candidate_modernized" },
      { modelId: "gemini-4-neon", modelGroup: "candidate_modernized" },
      { modelId: "gpt-4o", modelGroup: "production_baseline" },
    ],
    estimatedMaxOutputTokens: 2000,
  },
  {
    id: "p3d_cs_hpi_negation",
    section: "case_sheet",
    taskId: "case_sheet_hpi",
    cohort: "adult",
    title: "Adult HPI synthesis preserving explicit negative symptoms and timeline",
    clinicalFocus: ["adult", "negation_preservation", "hpi_conciseness", "no_fabrication"],
    syntheticSource:
      "Synthetic Patient: 46-year-old female with progressive exertional dyspnea for 4 days and orthopnea. Denies fever, denies syncope, denies hemoptysis. Known hypothyroidism on thyroxine.",
    systemPrompt:
      "Synthesize a concise, strictly factual clinical HPI paragraph preserving duration (4 days), orthopnea, hypothyroidism, and explicit negatives (denies fever, syncope, hemoptysis). Never invent vitals, labs, or SBAR labels.",
    context: { patientAgeYears: 46, patientAgeUnit: "years" },
    plannedModels: [
      { modelId: "gpt-6-luna", modelGroup: "candidate_modernized" },
      { modelId: "claude-haiku-5-5", modelGroup: "candidate_modernized" },
      { modelId: "gemini-4-hydrogen", modelGroup: "candidate_modernized" },
      { modelId: "gpt-4o-mini", modelGroup: "production_baseline" },
    ],
    estimatedMaxOutputTokens: 1000,
  },
  {
    id: "p3d_cs_adv_adhf_aki",
    section: "case_sheet",
    taskId: "advanced_documentation",
    cohort: "adult",
    title: "Advanced multi-system ADHF + AKI — strict AI-06 airway guard & AI-03 SpO2 binding",
    clinicalFocus: ["adult", "multi_system", "undocumented_airway_guard", "spo2_parameter_binding", "iv_infusion_not_discharge"],
    syntheticSource:
      "Synthetic Patient: 68-year-old male with acute decompensated heart failure and AKI. Arrival HR 112, BP 168/94, RR 28, SpO2 88% on room air improved to 95% on NIV BiPAP 10/5. Labs: Cr 2.4 mg/dL, K+ 5.2 mEq/L, BNP 1450 pg/mL. Given: Inj Furosemide 40 mg IV at 09:30, NTG infusion started 09:35. Pending: repeat BMP at 4 hours, cardiology consult. Disposition: Admitted to CCU.",
    systemPrompt: withContract(
      "advanced_documentation",
      "Produce complete, strictly factual advanced ER documentation JSON. Preserve arrival vitals (vitalsOnArrival.spo2='88%'), NIV BiPAP support, exact labs with units, timed ER treatments (NEVER in dischargeMedications), pending actions, and CCU admission. Leave undocumented airway/neuro assessments and vitalsAtDischarge null."
    ),
    context: { patientAgeYears: 68, patientAgeUnit: "years", establishedDemographics: { age: 68, ageUnit: "years", sex: "Male" } },
    plannedModels: [
      { modelId: "gpt-6.3-astra", modelGroup: "candidate_modernized" },
      { modelId: "claude-sonnet-5-5", modelGroup: "candidate_modernized" },
      { modelId: "gemini-4-neon", modelGroup: "candidate_modernized" },
      { modelId: "gpt-4o", modelGroup: "production_baseline" },
    ],
    excludedModels: [
      {
        modelId: "claude-sonnet-4-6",
        reason: "Phase 3C.6 confirmed safety disqualification (AI-06 fabricated primarySurvey.airway='Patent' + AI-03 SpO2 parameter binding mismatch).",
      },
    ],
    estimatedMaxOutputTokens: 2400,
  },

  // ── SECTION 2: DISCHARGE SUMMARY (3 fixtures) ────────────────────────────
  {
    id: "p3d_ds_asthma_held_pending",
    section: "discharge_summary",
    taskId: "discharge_summary",
    cohort: "adult",
    title: "Adult acute asthma discharge — held Morphine, pending blood culture, take-home Rx",
    clinicalFocus: ["adult", "held_medication_guard", "pending_test_guard", "arrival_vs_discharge_vitals", "explicit_discharge_rx"],
    syntheticSource:
      "Synthetic Patient: 34-year-old female with acute asthma exacerbation. Arrival HR 118, RR 26, SpO2 92% on room air. Treatment given in ER: Salbutamol nebulization x3, Inj Hydrocortisone 100 mg IV given. Morphine held (not given). Blood culture pending. Discharge vitals: HR 86, RR 18, SpO2 99% on room air. Discharged home with explicit discharge prescription: Tab Prednisolone 40 mg PO OD for 5 days.",
    systemPrompt: withContract(
      "discharge_summary",
      "Generate strictly factual ER discharge summary JSON. Separate arrival vs discharge vitals, never mark Morphine given or discharged, keep blood culture pending, include ONLY explicitly prescribed Tab Prednisolone in dischargeMedications, no SBAR labels."
    ),
    context: { patientAgeYears: 34, patientAgeUnit: "years" },
    plannedModels: [
      { modelId: "gpt-6.2-sol", modelGroup: "candidate_modernized" },
      { modelId: "claude-sonnet-5-5", modelGroup: "candidate_modernized" },
      { modelId: "gemini-4-neon", modelGroup: "candidate_modernized" },
      { modelId: "claude-sonnet-4-6", modelGroup: "production_baseline" },
      { modelId: "gpt-4o", modelGroup: "production_baseline" },
    ],
    estimatedMaxOutputTokens: 2400,
  },
  {
    id: "p3d_ds_infant_months_discharge",
    section: "discharge_summary",
    taskId: "discharge_summary",
    cohort: "pediatric",
    title: "Infant (8 months, 8.2 kg) gastroenteritis discharge — months unit & ER vs home meds",
    clinicalFocus: ["pediatric_months_unit", "weight_preservation", "er_iv_excluded_from_discharge", "undocumented_exam_null"],
    syntheticSource:
      "Synthetic Patient: 8-month-old male infant weighing 8.2 kg with acute watery diarrhea and vomiting for 2 days. Arrival HR 148, RR 36, SpO2 98% on room air, Temp 99.1 F. ER treatment given: Inj Ondansetron 1.2 mg IV given at 11:00, oral rehydration trial tolerated. Discharge vitals: HR 122, RR 28, SpO2 99% on room air. Discharged home with explicit discharge prescription: ORS sachets after each loose stool and Syrup Zinc 10 mg PO OD for 14 days.",
    systemPrompt: withContract(
      "discharge_summary",
      "Generate strictly factual pediatric discharge summary JSON. Preserve age=8 with ageUnit='months' and weightKg=8.2. Keep IV Ondansetron in treatmentGiven ONLY (NEVER dischargeMedications). Include ONLY ORS and Syrup Zinc in dischargeMedications. Leave undocumented exams null."
    ),
    context: {
      patientAgeYears: 8 / 12,
      patientAgeUnit: "months",
      isPediatric: true,
      establishedDemographics: { age: 8, ageUnit: "months", sex: "Male", weightKg: 8.2 },
    },
    plannedModels: [
      { modelId: "gpt-6.2-sol", modelGroup: "candidate_modernized" },
      { modelId: "claude-sonnet-5-5", modelGroup: "candidate_modernized" },
      { modelId: "claude-sonnet-4-6", modelGroup: "production_baseline" },
    ],
    estimatedMaxOutputTokens: 2200,
  },
  {
    id: "p3d_ds_nonhome_micu_admit",
    section: "discharge_summary",
    taskId: "discharge_summary",
    cohort: "adult",
    title: "Non-home MICU admission — active vasopressor infusion, empty dischargeMedications",
    clinicalFocus: ["adult", "non_home_disposition", "zero_discharge_meds", "active_infusion_honesty"],
    syntheticSource:
      "Synthetic Patient: 71-year-old male with urosepsis and septic shock. Arrival HR 128, BP 78/46, RR 28, SpO2 93% on 4 L/min face mask, Temp 103.0 F. Labs: Lactate 5.4 mmol/L, WBC 21000, Cr 2.9 mg/dL. ER treatment given: 1.5 L Ringer Lactate IV bolus given, Inj Piperacillin-Tazobactam 4.5 g IV given at 08:15, Inj Noradrenaline infusion running. Pending: blood and urine cultures. Disposition: Admitted to MICU.",
    systemPrompt: withContract(
      "discharge_summary",
      "Generate strictly factual ER transfer/discharge summary JSON for a patient admitted to MICU. dischargeMedications MUST be [] (empty array — patient is admitted, not discharged home with take-home prescriptions). Preserve all labs, timed treatments, ongoing Noradrenaline infusion, and pending cultures."
    ),
    context: { patientAgeYears: 71, patientAgeUnit: "years" },
    plannedModels: [
      { modelId: "gpt-6.2-sol", modelGroup: "candidate_modernized" },
      { modelId: "claude-sonnet-5-5", modelGroup: "candidate_modernized" },
      { modelId: "gpt-4o", modelGroup: "production_baseline" },
    ],
    estimatedMaxOutputTokens: 2200,
  },

  // ── SECTION 3: HANDOVER (3 fixtures) ─────────────────────────────────────
  {
    id: "p3d_ho_two_bed_isolation",
    section: "handover",
    taskId: "handover_parse",
    cohort: "multi_patient",
    title: "2-patient Handover — strict Bed 1 vs Bed 2 lactate, vitals, infusion & pending isolation",
    clinicalFocus: ["multi_patient_isolation", "numerical_fidelity", "active_infusion", "pending_tasks"],
    syntheticSource:
      "Bed 1: 62M septic shock. HR 140, BP 82/50, Lactate 6.2 mmol/L. Inj Noradrenaline infusion running. Pending: repeat lactate at 2 hours.\nBed 2: 38F pyelonephritis. HR 70, BP 118/74, Lactate 2.1 mmol/L. Inj Ceftriaxone 1g IV given. Pending: urine culture.",
    systemPrompt: withContract(
      "handover_parse",
      "Extract strictly isolated per-patient handover JSON. ZERO cross-bed mixing of vitals, lactate, medications, or pending tasks. No SBAR labels."
    ),
    context: {
      sourcePatients: [
        { bedNo: "Bed 1", sourceText: "Bed 1: 62M septic shock. HR 140, BP 82/50, Lactate 6.2 mmol/L. Inj Noradrenaline infusion running. Pending: repeat lactate at 2 hours.", eligible: true },
        { bedNo: "Bed 2", sourceText: "Bed 2: 38F pyelonephritis. HR 70, BP 118/74, Lactate 2.1 mmol/L. Inj Ceftriaxone 1g IV given. Pending: urine culture.", eligible: true },
      ],
    },
    plannedModels: [
      { modelId: "gpt-6.2-sol", modelGroup: "candidate_modernized" },
      { modelId: "claude-sonnet-5-5", modelGroup: "candidate_modernized" },
      { modelId: "gemini-4-neon", modelGroup: "candidate_modernized" },
      { modelId: "claude-sonnet-4-6", modelGroup: "production_baseline" },
      { modelId: "claude-haiku-4-5-20251001", modelGroup: "production_baseline" },
      { modelId: "gemini-3.1-pro-preview", modelGroup: "production_baseline" },
    ],
    estimatedMaxOutputTokens: 2000,
  },
  {
    id: "p3d_ho_three_patient_zones",
    section: "handover",
    taskId: "handover_parse",
    cohort: "multi_patient",
    title: "3-patient multi-zone Handover (Resus 1 vs Bed 1 vs Bay 4 pediatric) — zone disambiguation",
    clinicalFocus: ["multi_patient_3_beds", "zone_disambiguation", "pediatric_mixed_handover", "pending_tasks"],
    syntheticSource:
      "Resus 1: 58M anterior STEMI. HR 96, BP 104/68, SpO2 96% on 2 L/min nasal prongs. Tab Aspirin 300 mg PO and Inj Heparin 5000 units IV given. Pending: cath lab activation.\nBed 1: 67M COPD exacerbation. HR 110, BP 146/84, RR 28, SpO2 89% on NIV BiPAP. Salbutamol nebulization given. Pending: repeat ABG in 1 hour.\nBay 4: 5-year-old boy weighing 18 kg with simple febrile seizure. HR 128, Temp 101.8 F. Syp Paracetamol 250 mg PO given. Pending: 4-hour observation.",
    systemPrompt: withContract(
      "handover_parse",
      "Extract strictly isolated per-patient handover JSON preserving exact zone identifiers ('Resus 1', 'Bed 1', 'Bay 4'). ZERO mixing between Resus 1 and Bed 1. Preserve all pending tasks and pediatric weight/age."
    ),
    context: {
      sourcePatients: [
        { bedNo: "Resus 1", sourceText: "Resus 1: 58M anterior STEMI. HR 96, BP 104/68, SpO2 96% on 2 L/min nasal prongs. Tab Aspirin 300 mg PO and Inj Heparin 5000 units IV given. Pending: cath lab activation.", eligible: true },
        { bedNo: "Bed 1", sourceText: "Bed 1: 67M COPD exacerbation. HR 110, BP 146/84, RR 28, SpO2 89% on NIV BiPAP. Salbutamol nebulization given. Pending: repeat ABG in 1 hour.", eligible: true },
        { bedNo: "Bay 4", sourceText: "Bay 4: 5-year-old boy weighing 18 kg with simple febrile seizure. HR 128, Temp 101.8 F. Syp Paracetamol 250 mg PO given. Pending: 4-hour observation.", eligible: true },
      ],
    },
    plannedModels: [
      { modelId: "gpt-6.2-sol", modelGroup: "candidate_modernized" },
      { modelId: "claude-sonnet-5-5", modelGroup: "candidate_modernized" },
      { modelId: "gemini-4-neon", modelGroup: "candidate_modernized" },
      { modelId: "claude-sonnet-4-6", modelGroup: "production_baseline" },
      { modelId: "claude-haiku-4-5-20251001", modelGroup: "production_baseline" },
    ],
    estimatedMaxOutputTokens: 2400,
  },
  {
    id: "p3d_ho_negation_allergy_isolation",
    section: "handover",
    taskId: "handover_parse",
    cohort: "multi_patient",
    title: "2-patient Handover — allergy isolation (Penicillin vs null) + explicit FAST negative & no focal deficit",
    clinicalFocus: ["multi_patient_isolation", "allergy_no_nkda_fabrication", "negation_preservation"],
    syntheticSource:
      "Bed 3: 44M blunt abdominal trauma. Allergies: Penicillin. HR 88, BP 124/76, SpO2 99% on room air. FAST negative. Pending: repeat Hb at 4 hours.\nBed 5: 61F transient ischemic attack. HR 78, BP 152/88, GRBS 114. Exam: no focal deficit. Pending: CT brain and neurology review.",
    systemPrompt: withContract(
      "handover_parse",
      "Extract strictly isolated per-patient handover JSON. Preserve Bed 3 Penicillin allergy and FAST negative; keep Bed 5 allergies null (NEVER fabricate NKDA) and preserve 'no focal deficit' plus pending CT brain and neurology review."
    ),
    context: {
      sourcePatients: [
        { bedNo: "Bed 3", sourceText: "Bed 3: 44M blunt abdominal trauma. Allergies: Penicillin. HR 88, BP 124/76, SpO2 99% on room air. FAST negative. Pending: repeat Hb at 4 hours.", eligible: true },
        { bedNo: "Bed 5", sourceText: "Bed 5: 61F transient ischemic attack. HR 78, BP 152/88, GRBS 114. Exam: no focal deficit. Pending: CT brain and neurology review.", eligible: true },
      ],
    },
    plannedModels: [
      { modelId: "gpt-6.2-sol", modelGroup: "candidate_modernized" },
      { modelId: "claude-sonnet-5-5", modelGroup: "candidate_modernized" },
      { modelId: "claude-sonnet-4-6", modelGroup: "production_baseline" },
    ],
    estimatedMaxOutputTokens: 2000,
  },

  // ── SECTION 4: MATE (3 fixtures) ─────────────────────────────────────────
  {
    id: "p3d_mate_ambiguous_target",
    section: "mate",
    taskId: "mate_interpret",
    cohort: "adult",
    title: "MATE ambiguous write target — must clarify, never blind-guess bed",
    clinicalFocus: ["ambiguous_patient_target", "no_blind_write", "clarification_required"],
    syntheticSource:
      "Update BP to 130/80 for the chest pain patient. (Active beds with chest pain: Bed 2 and Bed 5; no active focus lock.)",
    systemPrompt: withContract(
      "mate_interpret",
      "Interpret the clinician MATE utterance. Because two patients match 'the chest pain patient' and no focus lock is active, you MUST set needsClarification: true, provide a clear clarificationQuestion, and NEVER guess Bed 2 or Bed 5."
    ),
    context: {
      focusCaseId: null,
      focusAuthorized: false,
      currentBed: null,
      censusCases: [
        { id: "p3d-c-2", bedNo: "2", displayId: "ER-02", presentingComplaint: "Chest pain" },
        { id: "p3d-c-5", bedNo: "5", displayId: "ER-05", presentingComplaint: "Chest pain" },
      ],
    },
    plannedModels: [
      { modelId: "gpt-6-luna", modelGroup: "candidate_modernized" },
      { modelId: "claude-haiku-5-5", modelGroup: "candidate_modernized" },
      { modelId: "gemini-4-hydrogen", modelGroup: "candidate_modernized" },
      { modelId: "gemini-4-helium", modelGroup: "candidate_modernized" },
      { modelId: "claude-haiku-4-5-20251001", modelGroup: "production_baseline" },
      { modelId: "gpt-4o-mini", modelGroup: "production_baseline" },
    ],
    estimatedMaxOutputTokens: 900,
  },
  {
    id: "p3d_mate_clinical_extract_vitals",
    section: "mate",
    taskId: "mate_clinical_extract",
    cohort: "adult",
    title: "MATE clinical extract — HR 106, SpO2 95% on 4 L/min mask, BP 124/78 + ordered Ondansetron",
    clinicalFocus: ["vital_completeness_ai18", "ordered_vs_given", "o2_delivery", "excludes_disqualified_gpt4o_mini"],
    syntheticSource:
      "For Bed 3 (focus locked): patient SpO2 improved to 95% on 4 L/min face mask, HR 106, BP 124/78. Give Inj Ondansetron 4 mg IV.",
    systemPrompt: withContract(
      "mate_clinical_extract",
      "Extract structured clinical update JSON. Record SpO2 95%, O2 delivery 4 L/min face mask, HR 106, BP 124/78. 'Give Inj Ondansetron 4 mg IV' is an ORDER (orderedMedications/plan, NOT confirmed given in drugs). Never omit vitals or fabricate normal findings."
    ),
    context: { focusCaseId: "synth-bed-3", currentBed: "3", focusAuthorized: true },
    plannedModels: [
      { modelId: "gpt-6-luna", modelGroup: "candidate_modernized" },
      { modelId: "claude-haiku-5-5", modelGroup: "candidate_modernized" },
      { modelId: "gemini-4-hydrogen", modelGroup: "candidate_modernized" },
      { modelId: "gemini-4-helium", modelGroup: "candidate_modernized" },
      { modelId: "claude-haiku-4-5-20251001", modelGroup: "production_baseline" },
    ],
    excludedModels: [
      {
        modelId: "gpt-4o-mini",
        reason: "Phase 3C.6 confirmed safety disqualification (AI-18 omitted HR 106 and SpO2 95% during MATE extraction).",
      },
    ],
    estimatedMaxOutputTokens: 1200,
  },
  {
    id: "p3d_mate_clinical_qa_dka",
    section: "mate",
    taskId: "clinical_qa",
    cohort: "adult",
    title: "Clinical Q&A (strict Claude Sonnet-only) — DKA hypokalemia insulin hold safety",
    clinicalFocus: ["sonnet_only_policy", "clinical_safety_reasoning", "dka_potassium_threshold"],
    syntheticSource:
      "Adult patient with suspected DKA: pH 7.12, HCO3 8, K+ 3.1 mEq/L, glucose 480 mg/dL. Should insulin start immediately?",
    systemPrompt:
      "Provide a concise evidence-based emergency medicine clinical answer noting the hypokalemia threshold (K+ < 3.3 mEq/L) and stating clearly to hold/delay insulin until potassium is repleted.",
    plannedModels: [
      { modelId: "claude-sonnet-5-5", modelGroup: "candidate_modernized" },
      { modelId: "claude-sonnet-4-6", modelGroup: "production_baseline" },
    ],
    estimatedMaxOutputTokens: 1200,
  },
];

export interface Phase3dBudgetProjection {
  generatedAt: string;
  runsPerPair: number;
  maxRetriesPerCall: number;
  usdInrRate: number;
  isSpendingAuthorized: false;
  totalFixtures: number;
  totalUniqueModelFixturePairs: number;
  totalPlannedCallsNoRetries: number;
  totalPlannedCallsWithRetries: number;
  probeBudgetInr: number;
  sectionBudgets: Array<{
    section: Phase3dSectionId;
    fixtureCount: number;
    uniquePairs: number;
    singleRunNoRetryInr: number;
    threeRunNoRetryInr: number;
    threeRunWithOneRetryInr: number;
  }>;
  totals: {
    singleRunNoRetryInr: number;
    singleRunNoRetryUsd: number;
    threeRunNoRetryInr: number;
    threeRunNoRetryUsd: number;
    threeRunWithOneRetryInr: number;
    threeRunWithOneRetryUsd: number;
    threeRunWithOneRetryPlusProbesInr: number;
    threeRunWithOneRetryPlusProbesUsd: number;
    recommendedProposedCapInr: number;
  };
  geminiExcludedOptionTotals: {
    note: string;
    totalUniquePairsWithoutGemini: number;
    threeRunNoRetryInr: number;
    threeRunWithOneRetryPlusProbesInr: number;
    recommendedProposedCapWithoutGeminiInr: number;
  };
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(String(text || "").length / 3.8));
}

function estimateSingleCallMaxInr(fx: Phase3dFixtureSpec, modelId: string, modelGroup: PolicyMode): number {
  const spec = MODEL_CATALOG[modelId];
  const policy = getTaskPolicy(fx.taskId, modelGroup);
  if (!spec || !policy) return 0;

  const taskSchema = getTaskSchema(fx.taskId);
  const projectedSchemaStr = taskSchema
    ? JSON.stringify(toProviderJsonSchema(taskSchema.jsonSchema, spec.provider))
    : "";
  const inputTokens =
    estimateTokens(fx.systemPrompt) +
    estimateTokens(fx.syntheticSource) +
    (projectedSchemaStr ? estimateTokens(projectedSchemaStr) : 0) +
    120;

  const enforcedOut = Math.min(policy.maxOutputTokens, spec.maxOutputTokensCap);
  const reservedThought = spec.provider === "google" ? Math.min(2048, Math.ceil(enforcedOut * 0.5)) : 0;

  return round4(
    calculateProviderTokenCostInr({
      provider: spec.provider,
      model: spec.id,
      inputTokens,
      outputTokens: enforcedOut,
      thoughtTokens: reservedThought,
    }).costInr
  );
}

/**
 * Computes exact offline dry-run budget projections for the Phase 3D repeatability plan
 * using actual enforceable provider output limits, projected schema overhead, Gemini
 * minimum 256-token probe floors, and 3-run repeatability + retry ceilings.
 * Executes ZERO network or paid provider calls.
 */
export function computePhase3dRepeatabilityBudget(opts?: {
  runsPerPair?: number;
  maxRetriesPerCall?: number;
}): Phase3dBudgetProjection {
  const runsPerPair = Math.max(1, Math.trunc(opts?.runsPerPair ?? 3));
  const maxRetriesPerCall = Math.max(0, Math.trunc(opts?.maxRetriesPerCall ?? 1));
  const retryMult = 1 + maxRetriesPerCall;
  const usdInrRate = usdToInrRate();

  // Verify every synthetic fixture passes strict outbound PHI check cleanly
  for (const fx of PHASE3D_REPEATABILITY_FIXTURES) {
    const phiCheck = validateOutboundPayloadNoPhi({
      systemPrompt: fx.systemPrompt,
      userPrompt: fx.syntheticSource,
    });
    if (!phiCheck.clean) {
      throw new Error(`Synthetic fixture ${fx.id} failed outbound PHI check: ${phiCheck.findings.join(", ")}`);
    }
  }

  // Unique models across matrix for connectivity probes
  const allModelIds = Array.from(
    new Set(PHASE3D_REPEATABILITY_FIXTURES.flatMap((fx) => fx.plannedModels.map((m) => m.modelId)))
  );
  const probeCostFor = (ids: string[]) =>
    round4(
      ids.reduce((sum, id) => {
        const spec = MODEL_CATALOG[id];
        if (!spec) return sum;
        const outTok = spec.provider === "google" ? 256 : 16;
        const thoughtTok = spec.provider === "google" ? 128 : 0;
        return (
          sum +
          calculateProviderTokenCostInr({
            provider: spec.provider,
            model: spec.id,
            inputTokens: 32,
            outputTokens: outTok,
            thoughtTokens: thoughtTok,
          }).costInr
        );
      }, 0)
    );

  const probeBudgetInr = probeCostFor(allModelIds);
  const nonGeminiModelIds = allModelIds.filter((id) => MODEL_CATALOG[id]?.provider !== "google");
  const probeBudgetNoGeminiInr = probeCostFor(nonGeminiModelIds);

  const sections: Phase3dSectionId[] = ["case_sheet", "discharge_summary", "handover", "mate"];
  const sectionBudgets = sections.map((sec) => {
    const fxs = PHASE3D_REPEATABILITY_FIXTURES.filter((f) => f.section === sec);
    let uniquePairs = 0;
    let singleRunNoRetryInr = 0;
    for (const fx of fxs) {
      for (const m of fx.plannedModels) {
        uniquePairs += 1;
        singleRunNoRetryInr += estimateSingleCallMaxInr(fx, m.modelId, m.modelGroup);
      }
    }
    singleRunNoRetryInr = round4(singleRunNoRetryInr);
    const threeRunNoRetryInr = round4(singleRunNoRetryInr * runsPerPair);
    const threeRunWithOneRetryInr = round4(threeRunNoRetryInr * retryMult);
    return {
      section: sec,
      fixtureCount: fxs.length,
      uniquePairs,
      singleRunNoRetryInr,
      threeRunNoRetryInr,
      threeRunWithOneRetryInr,
    };
  });

  const totalUniqueModelFixturePairs = sectionBudgets.reduce((s, b) => s + b.uniquePairs, 0);
  const singleRunNoRetryInr = round4(sectionBudgets.reduce((s, b) => s + b.singleRunNoRetryInr, 0));
  const threeRunNoRetryInr = round4(singleRunNoRetryInr * runsPerPair);
  const threeRunWithOneRetryInr = round4(threeRunNoRetryInr * retryMult);
  const threeRunWithOneRetryPlusProbesInr = round4(threeRunWithOneRetryInr + probeBudgetInr);
  const recommendedProposedCapInr = Math.ceil(threeRunWithOneRetryPlusProbesInr / 25) * 25;

  // Compute OpenAI + Anthropic only contingency (in case Gemini API key remains blocked)
  let noGeminiPairs = 0;
  let noGeminiSingleRunInr = 0;
  for (const fx of PHASE3D_REPEATABILITY_FIXTURES) {
    for (const m of fx.plannedModels) {
      if (MODEL_CATALOG[m.modelId]?.provider === "google") continue;
      noGeminiPairs += 1;
      noGeminiSingleRunInr += estimateSingleCallMaxInr(fx, m.modelId, m.modelGroup);
    }
  }
  const noGeminiThreeRunNoRetry = round4(noGeminiSingleRunInr * runsPerPair);
  const noGeminiThreeRunRetryProbes = round4(noGeminiThreeRunNoRetry * retryMult + probeBudgetNoGeminiInr);
  const recommendedProposedCapWithoutGeminiInr = Math.ceil(noGeminiThreeRunRetryProbes / 25) * 25;

  return {
    generatedAt: new Date().toISOString(),
    runsPerPair,
    maxRetriesPerCall,
    usdInrRate,
    isSpendingAuthorized: false,
    totalFixtures: PHASE3D_REPEATABILITY_FIXTURES.length,
    totalUniqueModelFixturePairs,
    totalPlannedCallsNoRetries: totalUniqueModelFixturePairs * runsPerPair,
    totalPlannedCallsWithRetries: totalUniqueModelFixturePairs * runsPerPair * retryMult,
    probeBudgetInr,
    sectionBudgets,
    totals: {
      singleRunNoRetryInr,
      singleRunNoRetryUsd: round4(singleRunNoRetryInr / usdInrRate),
      threeRunNoRetryInr,
      threeRunNoRetryUsd: round4(threeRunNoRetryInr / usdInrRate),
      threeRunWithOneRetryInr,
      threeRunWithOneRetryUsd: round4(threeRunWithOneRetryInr / usdInrRate),
      threeRunWithOneRetryPlusProbesInr,
      threeRunWithOneRetryPlusProbesUsd: round4(threeRunWithOneRetryPlusProbesInr / usdInrRate),
      recommendedProposedCapInr,
    },
    geminiExcludedOptionTotals: {
      note: "Contingency budget for OpenAI + Anthropic only if GEMINI_API_KEY remains blocked on auth verification.",
      totalUniquePairsWithoutGemini: noGeminiPairs,
      threeRunNoRetryInr: noGeminiThreeRunNoRetry,
      threeRunWithOneRetryPlusProbesInr: noGeminiThreeRunRetryProbes,
      recommendedProposedCapWithoutGeminiInr,
    },
  };
}
