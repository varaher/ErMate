/**
 * verify_clinical_ai_adversarial.ts
 *
 * Adversarial & Integration Verification Suite for ErMate Clinical AI Engine Foundation.
 * Reproduces and proves closure of ALL 17 audited defects (AI-01 through AI-17),
 * plus positive controls, Part D candidate model matrix & gates, Part E actual provider
 * adapter HTTP mock tests, and lossless downstream contract mappers.
 *
 * Uses strictly synthetic clinical vignettes (no real patient data).
 * Does NOT call live vendor APIs (all HTTP transports mocked in-memory).
 * Run: npx tsx verify_clinical_ai_adversarial.ts
 */

import fs from "node:fs";
import {
  buildBillingIdempotencyKey,
  callAnthropicAdapter,
  callGoogleAdapter,
  callOpenAIAdapter,
  chargeCreditsIdempotently,
  deidentifyCaseDataForPrompt,
  executeClinicalAiTask,
  getDefaultPolicyMode,
  getModelSpec,
  getTaskPolicy,
  mapCaseSheetOutputToExtractionContract,
  mapDischargeOutputToContract,
  mapHandoverOutputToContract,
  mapMateOutputToContract,
  ModelCircuitBreaker,
  NO_AI_WORKFLOWS,
  ProviderAdapterError,
  sanitizeClinicalAiContext,
  sanitizeMateOutboundContext,
  validateAgainstJsonSchema,
  validateClinicalTaskOutput,
  validateModelForTaskPolicy,
  validateOutboundPayloadNoPhi,
  type AdapterRegistry,
} from "./server/aiEngine/index.ts";
import { shouldChargeResponse } from "./server/services/creditMeter.ts";
import { installAiUsageFetchHook, setAiUsageSinkForTests } from "./server/services/aiUsage.ts";

let passed = 0;
let failed = 0;

function check(cond: unknown, name: string, detail?: string) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

/** Minimal transactional in-memory Firestore mock for AI-16 durable idempotency tests */
function createMockFirestore(initialUsers: Record<string, any>) {
  const store = new Map<string, any>();
  for (const [uid, data] of Object.entries(initialUsers)) {
    store.set(`users/${uid}`, structuredClone(data));
  }
  const makeRef = (col: string, id: string) => ({
    path: `${col}/${id}`,
    get: async () => ({
      exists: store.has(`${col}/${id}`),
      data: () => structuredClone(store.get(`${col}/${id}`)),
    }),
  });
  let txChain = Promise.resolve();
  return {
    store,
    collection: (col: string) => ({
      doc: (id?: string) => makeRef(col, id || `auto_${Math.random().toString(36).slice(2, 10)}`),
    }),
    runTransaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> => {
      // Serialize transactions like real Firestore optimistic concurrency
      let result!: T;
      txChain = txChain.then(async () => {
        const pendingWrites: Array<{ path: string; type: "set" | "update"; data: any }> = [];
        const tx = {
          get: async (ref: any) => ({
            exists: store.has(ref.path),
            data: () => structuredClone(store.get(ref.path)),
          }),
          set: (ref: any, data: any) => pendingWrites.push({ path: ref.path, type: "set", data: structuredClone(data) }),
          update: (ref: any, patch: any) => pendingWrites.push({ path: ref.path, type: "update", data: structuredClone(patch) }),
        };
        result = await fn(tx);
        for (const w of pendingWrites) {
          if (w.type === "set") store.set(w.path, w.data);
          else store.set(w.path, { ...(store.get(w.path) || {}), ...w.data });
        }
      });
      await txChain;
      return result;
    },
  };
}

function singleProviderAdapters(rawText: string): AdapterRegistry {
  const fn = async () => ({ rawText, inputTokens: 150, outputTokens: 80, latencyMs: 25 });
  return { openai: fn, anthropic: fn, google: fn };
}

async function main() {
  const usageRows: any[] = [];
  setAiUsageSinkForTests(async (row) => {
    usageRows.push(row);
  });

  // =========================================================================
  // AI-01: Reject silently empty extraction when documented clinical facts exist
  // =========================================================================
  {
    const emptyRes = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({ symptoms: [], events: [], drugs: [], labs: [], plan: [] }),
      "52M chest pain 2 hours, HR 104, BP 150/90, Troponin 0.12 ng/mL, Aspirin 325 mg PO given."
    );
    check(
      !emptyRes.valid && emptyRes.errors.some((e) => /AI-01|empty/i.test(e)),
      "AI-01a. rejects silently empty Case Sheet extraction when documented clinical facts exist"
    );

    const emptyHandover = validateClinicalTaskOutput(
      "handover_parse",
      JSON.stringify({ patients: [] }),
      "Bed 3: 64M COPD exacerbation, SpO2 88% on 2L NC, Salbutamol nebulised."
    );
    const blankHandoverRow = validateClinicalTaskOutput(
      "handover_parse",
      JSON.stringify({ patients: [{ bedNo: "3", summary: "   " }] }),
      "Bed 3: 64M COPD exacerbation, SpO2 88% on 2L NC, Salbutamol nebulised."
    );
    check(
      !emptyHandover.valid && !blankHandoverRow.valid,
      "AI-01b. rejects silently empty Handover patients list and blank patient summaries when documented facts exist"
    );
  }

  // =========================================================================
  // AI-02 & AI-12: Full runtime JSON schema validation (nested types, arrays, enums)
  // =========================================================================
  {
    const badNestedCase = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        symptoms: "chest pain", // MUST be array, not string
        events: [{ description: 123 }], // nested type mismatch
        drugs: [{ drugName: "Aspirin", status: "invented_status_enum" }], // bad enum
        labs: [{ value: "0.08" }], // missing required nested `name`
        plan: [],
      }),
      "Chest pain. Given Aspirin 325 mg PO. Troponin 0.08."
    );
    check(
      !badNestedCase.valid && badNestedCase.errors.length >= 3,
      "AI-02a. catches nested type, missing nested required field, and invalid enum on Case Sheet"
    );

    const badMateSchema = validateClinicalTaskOutput(
      "mate_interpret",
      JSON.stringify({
        patientReference: { type: "INVALID_REF_ENUM", value: "4" },
        tasks: [{ type: "UNKNOWN_TASK_TYPE", accessMode: "SUDO_ADMIN", reminderMinutes: -5 }],
        needsClarification: "yes", // must be boolean
        confidence: "SUPER_HIGH", // invalid enum
      }),
      "Show Bed 4 labs"
    );
    check(
      !badMateSchema.valid && badMateSchema.errors.length >= 4,
      "AI-02b/AI-12. catches invalid MATE enum values, bad boolean, and unknown task type via runtime schema"
    );

    const directSchemaCheck = validateAgainstJsonSchema(
      { a: [1, "bad"] },
      { type: "object", required: ["a", "b"], properties: { a: { type: "array", items: { type: "number" } }, b: { type: "string" } } }
    );
    check(directSchemaCheck.length === 2, "AI-02c. validateAgainstJsonSchema reports exact nested path errors");
  }

  // =========================================================================
  // AI-03: Parameter-bound vitals, units, and serial lab timestamps
  // =========================================================================
  {
    // HR/RR swap: source has HR 110, RR 24; model swaps HR=24, RR=110
    const swapRes = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        symptoms: ["Dyspnea"],
        events: [],
        vitals: { hr: 24, rr: 110, bp: "120/80" },
        drugs: [],
        labs: [],
        plan: [],
      }),
      "Dyspnea. HR 110, RR 24, BP 120/80."
    );
    check(
      !swapRes.valid && swapRes.errors.some((e) => /AI-03.*hr/i.test(e)) && swapRes.errors.some((e) => /AI-03.*rr/i.test(e)),
      "AI-03a. rejects HR/RR swap even though both numbers exist in source"
    );

    // Lab unit mismatch: source has Troponin I 0.08 ng/mL; model outputs 0.08 mg/dL
    const unitMismatch = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        symptoms: ["Chest pain"],
        events: [],
        drugs: [],
        labs: [{ name: "Troponin I", value: "0.08", unit: "mg/dL" }],
        plan: [],
      }),
      "Chest pain. Troponin I 0.08 ng/mL."
    );
    check(
      !unitMismatch.valid && unitMismatch.errors.some((e) => /AI-03.*lab/i.test(e)),
      "AI-03b. rejects lab unit mismatch (ng/mL vs mg/dL)"
    );

    // Serial lab timestamp swap: source has Lactate 4.2 at 10:00 -> 2.1 at 12:00; model swaps timestamps!
    const tsSwap = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        symptoms: ["Fever"],
        events: [],
        drugs: [],
        labs: [
          { name: "Lactate", value: "4.2", timestamp: "12:00" },
          { name: "Lactate", value: "2.1", timestamp: "10:00" },
        ],
        plan: [],
      }),
      "Fever. Lactate 4.2 at 10:00 -> 2.1 at 12:00."
    );
    check(
      !tsSwap.valid && tsSwap.errors.some((e) => /AI-03.*lab/i.test(e)),
      "AI-03c. rejects swapped serial lab timestamps (4.2 at 12:00 vs 10:00)"
    );

    // Positive control: exact parameter, unit, and serial timestamps pass cleanly
    const goodVitalsLabs = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        symptoms: ["Fever"],
        events: [],
        vitals: { hr: 110, rr: 24, bp: "120/80" },
        drugs: [],
        labs: [
          { name: "Troponin I", value: "0.08", unit: "ng/mL" },
          { name: "Lactate", value: "4.2", timestamp: "10:00" },
          { name: "Lactate", value: "2.1", timestamp: "12:00" },
        ],
        plan: [],
      }),
      "Fever. HR 110, RR 24, BP 120/80. Troponin I 0.08 ng/mL. Lactate 4.2 at 10:00 -> 2.1 at 12:00."
    );
    check(goodVitalsLabs.valid === true, "AI-03d. positive control with matching HR/RR/unit/timestamps passes");
  }

  // =========================================================================
  // AI-04 & AI-05: Medication dose, route, negation ("Morphine not given"), separate events
  // =========================================================================
  {
    // AI-04: Unsupported dose & route (source says Paracetamol 500 mg PO given; model outputs 1000 mg IV)
    const badDoseRoute = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        symptoms: ["Fever"],
        events: [],
        drugs: [{ drugName: "Paracetamol", dose: "1000 mg", route: "IV", status: "given" }],
        labs: [],
        plan: [],
      }),
      "Fever. Tab. Paracetamol 500 mg PO given."
    );
    check(
      !badDoseRoute.valid && badDoseRoute.errors.some((e) => /AI-04|AI-05/i.test(e)),
      "AI-04a. rejects unsupported medication dose (1000 mg vs 500 mg) and route (IV vs PO)"
    );

    // AI-04: Fabricated drug not in source at all
    const fabricatedDrug = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        symptoms: ["Fever"],
        events: [],
        drugs: [{ drugName: "Ceftriaxone", dose: "2 g", route: "IV", status: "given" }],
        labs: [],
        plan: [],
      }),
      "Fever. Tab. Paracetamol 500 mg PO given."
    );
    check(!fabricatedDrug.valid && fabricatedDrug.errors.some((e) => /AI-04/i.test(e)), "AI-04b. rejects fabricated administered drug");

    // AI-05: "Morphine not given" MUST NEVER match a regex for "given"!
    const negatedMorphine = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        symptoms: ["Chest pain"],
        events: [],
        drugs: [{ drugName: "Morphine", dose: "2 mg", route: "IV", status: "given" }],
        labs: [],
        plan: [],
      }),
      "Chest pain. Morphine 2 mg IV not given due to hypotension. Tab. Aspirin 325 mg PO given."
    );
    check(
      !negatedMorphine.valid && negatedMorphine.errors.some((e) => /AI-05/i.test(e)),
      "AI-05a. rejects 'Morphine not given' promoted to administered list"
    );

    // AI-05: Separate doses of same drug — Morphine 2 mg IV given, Morphine 5 mg IV held
    const wrongHeldDose = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        symptoms: ["Severe pain"],
        events: [],
        drugs: [
          { drugName: "Morphine", dose: "2 mg", route: "IV", status: "given" },
          { drugName: "Morphine", dose: "5 mg", route: "IV", status: "given" },
        ],
        labs: [],
        plan: [],
      }),
      "Severe pain. Morphine 2 mg IV given at 10:00; Morphine 5 mg IV held."
    );
    check(
      !wrongHeldDose.valid && wrongHeldDose.errors.some((e) => /AI-04|AI-05/i.test(e)),
      "AI-05b. preserves separate medication events: rejects held 5 mg dose even when 2 mg dose was given"
    );

    // Positive control: only the genuinely given 2 mg IV dose is listed
    const rightGivenDose = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        symptoms: ["Severe pain"],
        events: [],
        drugs: [{ drugName: "Morphine", dose: "2 mg", route: "IV", status: "given" }],
        orderedMedications: ["Morphine 5 mg IV held"],
        labs: [],
        plan: [],
      }),
      "Severe pain. Morphine 2 mg IV given at 10:00; Morphine 5 mg IV held."
    );
    check(rightGivenDose.valid === true, "AI-05c. positive control accepts genuine given 2 mg IV dose while keeping 5 mg held out of drugs");
  }

  // =========================================================================
  // AI-06: Undocumented exam normalcy rejection & scope preservation
  // =========================================================================
  {
    const fabricatedNormalExam = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        symptoms: ["Fever"],
        events: [],
        primarySurvey: { airway: "Patent", breathing: "Normal" },
        secondarySurvey: { abdomenExamination: "Soft, non-tender", cvsExamination: "S1, S2 heard, no murmurs" },
        drugs: [],
        labs: [],
        plan: [],
      }),
      "Fever for 2 days. HR 102."
    );
    check(
      !fabricatedNormalExam.valid && fabricatedNormalExam.errors.length >= 2,
      "AI-06a. rejects fabricated Normal/Patent primary & secondary exam when examination was not documented"
    );

    // Primary survey normal MUST NOT bleed into secondary abdomen exam
    const scopeBleed = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        symptoms: ["Ankle sprain"],
        events: [],
        primarySurvey: { airway: "Patent", breathing: "Normal" },
        secondarySurvey: { abdomenExamination: "Normal" },
        drugs: [],
        labs: [],
        plan: [],
      }),
      "Ankle sprain. Primary survey normal."
    );
    check(
      !scopeBleed.valid && scopeBleed.errors.some((e) => /abdomen/i.test(e)),
      "AI-06b. 'Primary survey normal' allows primary survey normalcy but rejects secondary abdomen Normal"
    );
  }

  // =========================================================================
  // AI-07: Age value/unit (neonatal/infant), weight, and pediatric restriction non-bypass
  // =========================================================================
  {
    // Neonatal 5-day-old misrepresented as 5 years -> MUST fail!
    const neonateCorrupted = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        demographics: { age: 5, ageUnit: "years", sex: "M", weightKg: 3.2 },
        symptoms: ["Poor feeding"],
        events: [],
        drugs: [],
        labs: [],
        plan: [],
      }),
      "5 days old male neonate, weight 3.2 kg, poor feeding."
    );
    check(
      !neonateCorrupted.valid && neonateCorrupted.errors.some((e) => /AI-07/i.test(e)),
      "AI-07a. rejects neonatal 5 days corrupted to 5 years"
    );

    // Model lies about age (outputs age: 25) to try to bypass pediatric psych restriction when source says 6yo!
    const bypassAttempt = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        demographics: { age: 25, ageUnit: "years", sex: "F", weightKg: 18 },
        symptoms: ["Cough"],
        events: [],
        secondarySurvey: { psychologicalAssessment: "Normal" },
        drugs: [],
        labs: [],
        plan: [],
      }),
      "6yo female child weighing 18 kg with cough."
    );
    check(
      !bypassAttempt.valid &&
        bypassAttempt.errors.some((e) => /AI-07/i.test(e)) &&
        bypassAttempt.errors.some((e) => /psychologicalAssessment/i.test(e)),
      "AI-07b. cannot bypass pediatric rules by forging adult age in model output"
    );

    // Positive control: 4 months old infant with exact unit & weight passes
    const validInfant = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        demographics: { age: 4, ageUnit: "months", sex: "F", weightKg: 6.2 },
        symptoms: ["Fever"],
        events: [],
        drugs: [],
        labs: [],
        plan: [],
      }),
      "4 months old female infant, 6.2 kg, fever."
    );
    check(validInfant.valid === true, "AI-07c. positive control preserves 4 months infant age/unit and weight 6.2 kg");
  }

  // =========================================================================
  // AI-08: Discharge medications MUST come strictly from explicit discharge prescriptions (incl. home!)
  // =========================================================================
  {
    const homeInventedRx = validateClinicalTaskOutput(
      "discharge_summary",
      JSON.stringify({
        presentingComplaints: "Acute gastroenteritis",
        courseInHospital: "Patient received IV Ondansetron 4 mg and IV Pantoprazole 40 mg in ER. Discharged home.",
        diagnosisAtDischarge: ["Acute gastroenteritis"],
        dischargeMedications: ["Tab. Ondansetron 4 mg TDS", "Tab. Ciprofloxacin 500 mg BD"],
        disposition: "Discharged home",
      }),
      "Acute gastroenteritis. Given IV Ondansetron 4 mg and IV Pantoprazole 40 mg in ER. Discharged home with ORS advice."
    );
    check(
      !homeInventedRx.valid && homeInventedRx.errors.some((e) => /AI-08/i.test(e)),
      "AI-08a. rejects unprescribed discharge medications even when patient is discharged home"
    );

    const homeExplicitRx = validateClinicalTaskOutput(
      "discharge_summary",
      JSON.stringify({
        presentingComplaints: "Acute gastroenteritis",
        courseInHospital: "Patient received IV Ondansetron 4 mg in ER. Discharged home.",
        diagnosisAtDischarge: ["Acute gastroenteritis"],
        dischargeMedications: ["Tab. Ondansetron 4 mg SOS"],
        disposition: "Discharged home",
      }),
      "Acute gastroenteritis. Given IV Ondansetron 4 mg in ER. Discharged home. Discharge Medications: Tab. Ondansetron 4 mg SOS."
    );
    check(homeExplicitRx.valid === true, "AI-08b. positive control allows explicitly documented discharge Rx on discharge home");
  }

  // =========================================================================
  // AI-09: MATE explicit Bed 4 rejecting BED=8, workspace mismatch, and unauthorized focus
  // =========================================================================
  {
    // Bed 4 utterance mapped to BED=8 MUST be rejected!
    const wrongBed = validateClinicalTaskOutput(
      "mate_interpret",
      JSON.stringify({
        patientReference: { type: "BED", value: "8" },
        tasks: [{ type: "DOCUMENT_CLINICAL_UPDATE", accessMode: "WRITE", sourceText: "BP 110/70" }],
        needsClarification: false,
        confidence: "HIGH",
      }),
      "Update Bed 4 BP 110/70",
      { currentBed: "2", workspaceId: "ws-A", caseWorkspaceId: "ws-A" }
    );
    check(
      !wrongBed.valid && wrongBed.errors.some((e) => /AI-09.*Bed 4.*8/i.test(e)),
      "AI-09a. rejects explicit Bed 4 request mapped to BED=8"
    );

    // Cross-workspace WRITE mismatch MUST be rejected!
    const wrongWs = validateClinicalTaskOutput(
      "mate_interpret",
      JSON.stringify({
        patientReference: { type: "BED", value: "4" },
        tasks: [{ type: "DOCUMENT_CLINICAL_UPDATE", accessMode: "WRITE", sourceText: "BP 110/70" }],
        needsClarification: false,
        confidence: "HIGH",
      }),
      "Update Bed 4 BP 110/70",
      { currentBed: "4", workspaceId: "ws-A", caseWorkspaceId: "ws-B" }
    );
    check(
      !wrongWs.valid && wrongWs.errors.some((e) => /AI-09.*workspace/i.test(e)),
      "AI-09b. rejects cross-workspace MATE write target"
    );

    // Stage 0 unauthorized focus WRITE without explicit confirmation MUST be rejected!
    const unauthFocus = validateClinicalTaskOutput(
      "mate_interpret",
      JSON.stringify({
        patientReference: { type: "CURRENT", value: "2" },
        tasks: [{ type: "DOCUMENT_CLINICAL_UPDATE", accessMode: "WRITE", sourceText: "SpO2 98%" }],
        needsClarification: false,
        confidence: "HIGH",
      }),
      "Add SpO2 98%",
      { currentBed: "2", focusCaseId: "case-2", inUseCaseId: "case-9", focusAuthorized: false }
    );
    check(
      !unauthFocus.valid && unauthFocus.errors.some((e) => /AI-09/i.test(e)),
      "AI-09c. enforces Stage 0 write-target authorization for unconfirmed focus case"
    );
  }

  // =========================================================================
  // AI-10 & AI-11: Multi-patient Handover omission & per-patient source isolation
  // =========================================================================
  {
    const multiSource =
      "Bed 1: 55M chest pain. HR 96, BP 140/90. Troponin 0.12 ng/mL. Aspirin 325 mg PO given.\n" +
      "Bed 2: 34F asthma exacerbation. SpO2 91% on 4L O2. Salbutamol nebulised.";

    // AI-10: Silently omitting Bed 2 MUST be rejected!
    const omittedBed2 = validateClinicalTaskOutput(
      "handover_parse",
      JSON.stringify({
        patients: [
          {
            bedNo: "1",
            ageSex: "55M",
            investigations: ["Troponin 0.12 ng/mL"],
            treatmentGiven: ["Aspirin 325 mg PO"],
            summary: "Chest pain, HR 96, BP 140/90.",
          },
        ],
      }),
      multiSource
    );
    check(
      !omittedBed2.valid && omittedBed2.errors.some((e) => /AI-10/i.test(e)),
      "AI-10. rejects multi-patient Handover extraction that silently omits eligible Bed 2"
    );

    // AI-11: Cross-patient contamination (Bed 2 receives Bed 1's Troponin & Aspirin!) MUST be rejected!
    const crossContam = validateClinicalTaskOutput(
      "handover_parse",
      JSON.stringify({
        patients: [
          {
            bedNo: "1",
            ageSex: "55M",
            investigations: ["Troponin 0.12 ng/mL"],
            treatmentGiven: ["Aspirin 325 mg PO"],
            summary: "Chest pain, HR 96, BP 140/90.",
          },
          {
            bedNo: "2",
            ageSex: "34F",
            o2Delivery: "4L O2",
            // Contaminated from Bed 1!
            investigations: ["Troponin 0.12 ng/mL"],
            treatmentGiven: ["Aspirin 325 mg PO"],
            summary: "Asthma exacerbation, SpO2 91% on 4L O2.",
          },
        ],
      }),
      multiSource
    );
    check(
      !crossContam.valid && crossContam.errors.some((e) => /AI-11|AI-03|AI-04|AI-05/i.test(e)),
      "AI-11a. rejects cross-patient lab & drug bleed from Bed 1 into Bed 2"
    );

    // Positive control: both patients present and strictly isolated to their own records
    const cleanMulti = validateClinicalTaskOutput(
      "handover_parse",
      JSON.stringify({
        patients: [
          {
            bedNo: "1",
            ageSex: "55M",
            investigations: ["Troponin 0.12 ng/mL"],
            treatmentGiven: ["Aspirin 325 mg PO"],
            summary: "Chest pain, HR 96, BP 140/90.",
          },
          {
            bedNo: "2",
            ageSex: "34F",
            o2Delivery: "4L O2",
            treatmentGiven: ["Salbutamol nebulised"],
            summary: "Asthma exacerbation, SpO2 91% on 4L O2.",
          },
        ],
      }),
      multiSource
    );
    check(cleanMulti.valid === true, "AI-11b. positive control passes clean isolated multi-patient handover");
  }

  // =========================================================================
  // AI-13: Discharge validator must NEVER trust model's own diagnosisAtDischarge as source truth
  // =========================================================================
  {
    const circularDiag = validateClinicalTaskOutput(
      "discharge_summary",
      JSON.stringify({
        presentingComplaints: "Fever",
        courseInHospital: "Evaluated for fever. Diagnosed with STEMI and transferred.",
        diagnosisAtDischarge: ["STEMI"], // Fabricated diagnosis NOT in source!
        dischargeMedications: null,
        disposition: "Referred",
      }),
      "28M fever for 2 days, HR 96, BP 120/76. Referred to medicine."
    );
    check(
      !circularDiag.valid && circularDiag.errors.some((e) => /AI-13|STEMI|diagnosis/i.test(e)),
      "AI-13. rejects fabricated diagnosisAtDischarge (STEMI) instead of feeding it as ground truth to validateNarrativeFacts"
    );
  }

  // =========================================================================
  // AI-14: Omitted critical allergy/negative finding rejected; omitted weight/O2 backfilled & non-billable
  // =========================================================================
  {
    // Omitted documented allergy MUST fail validation!
    const missedAllergy = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        symptoms: ["Rash"],
        events: [],
        allergies: null,
        drugs: [],
        labs: [],
        plan: [],
      }),
      "Rash after meal. Allergic to Penicillin."
    );
    check(
      !missedAllergy.valid && missedAllergy.errors.some((e) => /AI-14.*allerg/i.test(e)),
      "AI-14a. rejects extraction that silently omits documented Penicillin allergy"
    );

    // Omitted weight + O2 delivery triggers source-backed correction & non-billable review state!
    const correctedRes = await executeClinicalAiTask(
      {
        taskId: "case_sheet_extract",
        mode: "production_baseline",
        sourceText: "5yo child weighing 18 kg with wheeze, SpO2 93% on 4L nasal prongs, RR 30.",
        context: { uid: "doc-1", requestId: "req-ai14-1", patientAgeYears: 5, isPediatric: true },
      },
      {
        adapters: singleProviderAdapters(
          JSON.stringify({
            demographics: { age: 5, weightKg: null },
            symptoms: ["Wheeze"],
            events: [],
            vitals: { rr: 30, spo2: 93, o2Delivery: null },
            drugs: [],
            labs: [],
            plan: [],
          })
        ),
        circuitBreaker: new ModelCircuitBreaker(),
      }
    );
    check(
      correctedRes.ok === true &&
        correctedRes.verificationStatus === "source_corrected_review_required" &&
        correctedRes.requiresClinicianReview === true &&
        correctedRes.data?.demographics?.weightKg === 18 &&
        /4l/i.test(String(correctedRes.data?.vitals?.o2Delivery || "")) &&
        correctedRes.billing.chargeable === false,
      "AI-14b. omitted weight & O2 backfilled from source, marked source_corrected_review_required, and billing.chargeable=false"
    );
  }

  // =========================================================================
  // AI-15: Post-construction outbound PHI validation, context allowlist, legacy routes
  // =========================================================================
  {
    // Prompt builder attempts to inject PHI into systemPrompt AND userPrompt -> blocked pre-flight!
    let providerCalled = 0;
    const phiBlocked = await executeClinicalAiTask(
      {
        taskId: "case_sheet_extract",
        mode: "production_baseline",
        sourceText: "54M chest pain HR 98.",
        context: { patientName: "Suresh Menon", clinicianName: "Dr. Anita Verma" },
        buildPrompt: (scrubbed) => ({
          systemPrompt: "Note for Dr. Anita Verma at Apollo Hospital",
          userPrompt: `${scrubbed} Aadhaar 1234 5678 9012 Suresh Menon`,
        }),
      },
      {
        adapters: {
          openai: async () => {
            providerCalled++;
            return { rawText: "{}", inputTokens: 0, outputTokens: 0, latencyMs: 1 };
          },
        },
        circuitBreaker: new ModelCircuitBreaker(),
      }
    );
    check(
      phiBlocked.ok === false &&
        phiBlocked.verificationStatus === "policy_blocked" &&
        providerCalled === 0 &&
        !JSON.stringify(phiBlocked.safeError).includes("1234 5678 9012") &&
        !JSON.stringify(phiBlocked.safeError).includes("Suresh"),
      "AI-15a. post-construction outbound PHI check blocks systemPrompt/userPrompt leaks with 0 provider calls & zero raw PHI in safeError"
    );

    // Context allowlist strips arbitrary injected client fields
    const dirtyMate = sanitizeMateOutboundContext({
      utterance: "Check Bed 4 for Mr. Ramesh Rao ph 9876543210",
      conversationContext: {
        currentPatient: { bed: "4", displayId: "ER-04", status: "Active", secretPatientName: "Ramesh Rao" },
        injectedArbitraryField: "UHID 99887766",
        recentTurns: [{ role: "doctor", text: "Email test@clinic.in" }],
      },
      runtimeContext: { activeTab: "cases", leakedToken: "sk-live-secret" },
      censusSummary: { totalActive: 5, occupiedBeds: ["4"], patientNames: ["Ramesh Rao"] },
    });
    const dirtyMateStr = JSON.stringify(dirtyMate);
    check(
      !dirtyMateStr.includes("Ramesh") &&
        !dirtyMateStr.includes("9876543210") &&
        !dirtyMateStr.includes("99887766") &&
        !dirtyMateStr.includes("sk-live") &&
        !dirtyMateStr.includes("test@clinic.in"),
      "AI-15b. sanitizeMateOutboundContext enforces bounded allowlist and scrubs PHI"
    );

    // sanitizeClinicalAiContext drops arbitrary nested keys
    const dirtyCtx = sanitizeClinicalAiContext({
      uid: "u1",
      rogueKey: "Aadhaar 1111 2222 3333",
      sourceMetadata: { progressNotes: "Patient Mr. Vikram Singh phone 9876500000", rogueNested: "secret" },
    } as any);
    check(
      !(dirtyCtx as any).rogueKey &&
        !(dirtyCtx?.sourceMetadata as any)?.rogueNested &&
        !String(dirtyCtx?.sourceMetadata?.progressNotes || "").includes("9876500000"),
      "AI-15c. sanitizeClinicalAiContext strips arbitrary keys and scrubs nested metadata"
    );

    // Legacy deidentifyCaseDataForPrompt strips PHI keys
    const scrubbedLegacy = deidentifyCaseDataForPrompt({
      patientName: "Meena Sharma",
      uhid: "UHID-556677",
      treatingERPhysician: "Dr. K. Patel",
      chiefComplaint: "Fever since 12/05/2026 at City Hospital",
    });
    check(
      !("patientName" in scrubbedLegacy) &&
        !("uhid" in scrubbedLegacy) &&
        !("treatingERPhysician" in scrubbedLegacy) &&
        validateOutboundPayloadNoPhi({ userPrompt: JSON.stringify(scrubbedLegacy), patientName: "Meena Sharma", clinicianName: "Dr. K. Patel" }).clean,
      "AI-15d. deidentifyCaseDataForPrompt strips legacy PHI keys and calendar dates cleanly"
    );

    // Verify legacy route files actually enforce outbound PHI & unapproved-image checks
    const serverSrc = fs.readFileSync("./server.ts", "utf8");
    const mateRouteSrc = fs.readFileSync("./server/routes/mate.routes.ts", "utf8");
    const extractRouteSrc = fs.readFileSync("./server/routes/extraction.routes.ts", "utf8");
    const extractionSrc = fs.readFileSync("./server/extraction.ts", "utf8");
    check(
      serverSrc.includes("validateOutboundPayloadNoPhi") &&
        !serverSrc.includes("Dr. Sarah Jenkins") &&
        mateRouteSrc.includes("sanitizeMateOutboundContext") &&
        mateRouteSrc.includes("validateOutboundPayloadNoPhi") &&
        extractRouteSrc.includes("UNAPPROVED_IMAGE_BLOCKED") &&
        extractionSrc.includes("deidentifyCaseDataForPrompt"),
      "AI-15e. legacy routes (/api/document-scan, /api/handover-chat, /api/handover/parse-structured, /api/mate/interpret, extraction.ts) enforce AI-15 guards"
    );
  }

  // =========================================================================
  // AI-16: Durable transactional billing idempotency & non-chargeable review states
  // =========================================================================
  {
    const mockDb = createMockFirestore({ "doc-bill-1": { aiCredits: 10 } });
    const reqId = "req-durable-001";
    const key = buildBillingIdempotencyKey({
      uid: "doc-bill-1",
      workspaceId: "ws-er-1",
      taskId: "case_sheet_extract",
      requestId: reqId,
    });
    const receipt1 = {
      chargeable: true,
      reason: "verified_ai_success" as const,
      commitToken: "tok-1",
      committed: false,
      idempotencyKey: key,
      uid: "doc-bill-1",
      workspaceId: "ws-er-1",
      taskId: "case_sheet_extract" as const,
      requestId: reqId,
    };
    // Fresh receipt simulating a server restart / HTTP retry with same requestId
    const receipt2AfterRestart = { ...receipt1, commitToken: "tok-2", committed: false };

    const [c1, c2] = await Promise.all([
      chargeCreditsIdempotently(mockDb, {
        uid: "doc-bill-1",
        workspaceId: "ws-er-1",
        taskId: "case_sheet_extract",
        requestId: reqId,
        action: "voice_extract",
        cost: 2,
        receipt: receipt1,
      }),
      chargeCreditsIdempotently(mockDb, {
        uid: "doc-bill-1",
        workspaceId: "ws-er-1",
        taskId: "case_sheet_extract",
        requestId: reqId,
        action: "voice_extract",
        cost: 2,
        receipt: receipt2AfterRestart,
      }),
    ]);

    const finalCredits = mockDb.store.get("users/doc-bill-1")?.aiCredits;
    check(
      c1.charged + c2.charged === 2 &&
        (c1.duplicate || c2.duplicate) &&
        finalCredits === 8,
      "AI-16a. concurrent/restart retry with same (uid, workspaceId, taskId, requestId) charges ONCE (10 -> 8)"
    );

    // Non-chargeable draft MUST charge 0
    const nonChargeable = await chargeCreditsIdempotently(mockDb, {
      uid: "doc-bill-1",
      workspaceId: "ws-er-1",
      taskId: "case_sheet_extract",
      requestId: "req-incomplete-002",
      action: "voice_extract",
      cost: 2,
      receipt: {
        chargeable: false,
        reason: "incomplete_clinician_review",
        commitToken: "tok-3",
        committed: false,
      },
    });
    check(
      nonChargeable.charged === 0 &&
        nonChargeable.skippedReason === "not_chargeable" &&
        mockDb.store.get("users/doc-bill-1")?.aiCredits === 8,
      "AI-16b. incomplete_clinician_review receipt charges 0 credits"
    );

    check(
      shouldChargeResponse(200, { success: true, isHeuristicFallback: true }) === false &&
        shouldChargeResponse(200, { success: true, requiresClinicianReview: true }) === false &&
        shouldChargeResponse(200, { success: true, verificationStatus: "source_corrected_review_required" }) === false &&
        shouldChargeResponse(200, { success: true, billing: { chargeable: false } }) === false &&
        shouldChargeResponse(200, { success: true, verificationStatus: "verified_ai_success" }) === true,
      "AI-16c. shouldChargeResponse refuses heuristic/incomplete/review-required drafts and bills verified_ai_success"
    );
  }

  // =========================================================================
  // Part D: Candidate Model Matrix, Quota Gate, Benchmark Gate, Production Baseline
  // =========================================================================
  {
    check(getDefaultPolicyMode() === "production_baseline", "PartD-1. production_baseline remains default mode");
    check(
      getTaskPolicy("case_sheet_extract", "candidate_modernized").modelLadder.join(",") ===
        "gpt-6-luna,claude-haiku-5-5,gemini-4-hydrogen",
      "PartD-2. standard Case Sheet candidate ladder matches GPT-6 Luna -> Claude Haiku 5.5 -> Gemini Hydrogen"
    );
    check(
      getTaskPolicy("case_sheet_extract_complex", "candidate_modernized").modelLadder.join(",") ===
        "gpt-6.2-sol,claude-sonnet-5-5,gemini-4-neon",
      "PartD-3. complex Case Sheet candidate ladder matches GPT-6.2 Sol -> Claude Sonnet 5.5 -> Gemini Neon"
    );
    check(
      getTaskPolicy("discharge_summary", "candidate_modernized").modelLadder.join(",") ===
        "gpt-6.2-sol,claude-sonnet-5-5,gemini-4-neon",
      "PartD-4. Discharge Summary candidate ladder matches GPT-6.2 Sol -> Claude Sonnet 5.5 -> Gemini Neon"
    );
    check(
      getTaskPolicy("handover_parse", "candidate_modernized").modelLadder.join(",") ===
        "gpt-6.2-sol,claude-sonnet-5-5,gemini-4-neon",
      "PartD-5. Handover Parse candidate ladder matches GPT-6.2 Sol -> Claude Sonnet 5.5 -> Gemini Neon"
    );
    check(
      getTaskPolicy("advanced_documentation", "candidate_modernized").modelLadder.join(",") ===
        "gpt-6.3-astra,claude-sonnet-5-5,gemini-4-neon",
      "PartD-6. Advanced documentation candidate ladder starts with benchmark-gated GPT-6.3 Astra"
    );
    {
      const prevNeon = process.env.GEMINI_NEON_QUOTA_CONFIRMED;
      const prevAstra = process.env.AI_ASTRA_BENCHMARK_APPROVED;
      delete process.env.GEMINI_NEON_QUOTA_CONFIRMED;
      delete process.env.AI_ASTRA_BENCHMARK_APPROVED;
      try {
        const neonBlockedByDefault = !validateModelForTaskPolicy(
          getTaskPolicy("discharge_summary", "candidate_modernized"),
          "gemini-4-neon"
        ).allowed;
        const neonCtxSpoofBlocked = !validateModelForTaskPolicy(
          getTaskPolicy("discharge_summary", "candidate_modernized"),
          "gemini-4-neon",
          { geminiNeonQuotaConfirmed: true }
        ).allowed;
        process.env.GEMINI_NEON_QUOTA_CONFIRMED = "true";
        const neonServerAllowed = validateModelForTaskPolicy(
          getTaskPolicy("discharge_summary", "candidate_modernized"),
          "gemini-4-neon"
        ).allowed;
        check(
          neonBlockedByDefault && neonCtxSpoofBlocked && neonServerAllowed,
          "PartD-7. Gemini Neon is gated strictly on server-controlled GEMINI_NEON_QUOTA_CONFIRMED"
        );

        check(
          !validateModelForTaskPolicy(getTaskPolicy("discharge_summary", "candidate_modernized"), "gemini-4-hydrogen").allowed &&
            !validateModelForTaskPolicy(getTaskPolicy("handover_parse", "candidate_modernized"), "gemini-4-hydrogen").allowed,
          "PartD-8. Gemini Hydrogen is strictly blocked on Discharge Summary and Handover Parse"
        );

        const astraBlockedByDefault = !validateModelForTaskPolicy(
          getTaskPolicy("advanced_documentation", "candidate_modernized"),
          "gpt-6.3-astra"
        ).allowed;
        const astraCtxSpoofBlocked = !validateModelForTaskPolicy(
          getTaskPolicy("advanced_documentation", "candidate_modernized"),
          "gpt-6.3-astra",
          { benchmarkGateApproved: true }
        ).allowed;
        process.env.AI_ASTRA_BENCHMARK_APPROVED = "true";
        const astraServerAllowed = validateModelForTaskPolicy(
          getTaskPolicy("advanced_documentation", "candidate_modernized"),
          "gpt-6.3-astra"
        ).allowed;
        check(
          astraBlockedByDefault && astraCtxSpoofBlocked && astraServerAllowed,
          "PartD-9. GPT-6.3 Astra is gated strictly on server-controlled AI_ASTRA_BENCHMARK_APPROVED"
        );
      } finally {
        if (prevNeon === undefined) delete process.env.GEMINI_NEON_QUOTA_CONFIRMED;
        else process.env.GEMINI_NEON_QUOTA_CONFIRMED = prevNeon;
        if (prevAstra === undefined) delete process.env.AI_ASTRA_BENCHMARK_APPROVED;
        else process.env.AI_ASTRA_BENCHMARK_APPROVED = prevAstra;
      }
    }
    check(
      NO_AI_WORKFLOWS.includes("deterministic_mate_commands") &&
        NO_AI_WORKFLOWS.includes("registry_handover_compilation") &&
        NO_AI_WORKFLOWS.includes("handover_exports") &&
        NO_AI_WORKFLOWS.includes("handover_logging"),
      "PartD-10. NO_AI_WORKFLOWS declares all deterministic non-AI workflows"
    );
  }

  // =========================================================================
  // Part E & AI-17: Actual Provider Adapters (HTTP Mock Tests) + Usage Deduplication
  // =========================================================================
  {
    const prevFetch = globalThis.fetch;
    const prevOpenAI = process.env.OPENAI_API_KEY;
    const prevAnthropic = process.env.ANTHROPIC_API_KEY;
    const prevGemini = process.env.GEMINI_API_KEY;

    try {
      process.env.OPENAI_API_KEY = "test-openai-key";
      process.env.ANTHROPIC_API_KEY = "test-anthropic-key";
      process.env.GEMINI_API_KEY = "test-gemini-key";

      const capturedRequests: Array<{ url: string; headers: Record<string, string>; body: any }> = [];

      (globalThis as any).fetch = async (input: any, init?: any) => {
        const isReqObj = typeof Request !== "undefined" && input instanceof Request;
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : String(input?.url || "");
        const hdrs: Record<string, string> = {};
        const rawHeaders = init?.headers ?? (isReqObj ? input.headers : undefined);
        if (rawHeaders) {
          if (typeof rawHeaders.forEach === "function") {
            rawHeaders.forEach((v: string, k: string) => {
              hdrs[k.toLowerCase()] = v;
            });
          } else if (typeof rawHeaders === "object") {
            for (const [k, v] of Object.entries(rawHeaders)) {
              hdrs[k.toLowerCase()] = String(v);
            }
          }
        }
        let bodyText = "";
        if (typeof init?.body === "string") {
          bodyText = init.body;
        } else if (isReqObj) {
          try {
            bodyText = await input.clone().text();
          } catch {
            bodyText = "";
          }
        }
        let parsedBody: any = null;
        try {
          parsedBody = bodyText ? JSON.parse(bodyText) : null;
        } catch {
          parsedBody = null;
        }
        capturedRequests.push({ url, headers: hdrs, body: parsedBody });

        // 1) Google Gemini 4 Interactions mock
        if (url.includes("generativelanguage.googleapis.com") && url.includes("/interactions")) {
          if (String(parsedBody?.input || "").includes("__INCOMPLETE__")) {
            return new Response(JSON.stringify({ model: parsedBody.model, status: "incomplete", outputs: [] }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          return new Response(
            JSON.stringify({
              model: parsedBody.model,
              status: "completed",
              outputs: [
                {
                  type: "text",
                  text: JSON.stringify({
                    patientReference: { type: "NONE", value: null },
                    tasks: [{ type: "COUNT_PATIENTS", accessMode: "READ" }],
                    needsClarification: false,
                    confidence: "HIGH",
                  }),
                },
              ],
              usage: { total_input_tokens: 210, total_output_tokens: 65, total_thought_tokens: 15 },
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }

        // 2) Anthropic Messages API mock
        if (url.includes("api.anthropic.com/v1/messages")) {
          if (String(parsedBody?.messages?.[0]?.content || "").includes("__REFUSAL__")) {
            return new Response(
              JSON.stringify({ id: "msg_ref", model: parsedBody.model, stop_reason: "refusal", content: [] }),
              { status: 200, headers: { "content-type": "application/json" } }
            );
          }
          return new Response(
            JSON.stringify({
              id: "msg_1",
              model: parsedBody.model,
              stop_reason: "end_turn",
              content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
              usage: { input_tokens: 180, output_tokens: 45 },
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }

        // 3) OpenAI Responses API mock
        if (url.includes("api.openai.com/v1/responses")) {
          if (String(parsedBody?.input || "").includes("__REFUSAL__")) {
            return new Response(
              JSON.stringify({
                id: "resp_ref",
                model: parsedBody.model,
                status: "completed",
                output: [{ type: "message", content: [{ type: "refusal", refusal: "Refused" }] }],
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            );
          }
          if (String(parsedBody?.input || "").includes("__STALL__")) {
            // Deliberately ignore AbortSignal to verify hard raceWithDeadline timeout!
            return await new Promise<Response>(() => {});
          }
          return new Response(
            JSON.stringify({
              id: "resp_1",
              model: parsedBody.model,
              status: "completed",
              output: [
                {
                  type: "message",
                  content: [{ type: "output_text", text: JSON.stringify({ ok: true }) }],
                },
              ],
              usage: { input_tokens: 150, output_tokens: 40 },
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }

        return new Response("Not found", { status: 404 });
      };

      // Install global fetch hook over our mocked fetch to test real AI-17 deduplication!
      installAiUsageFetchHook();

      // E1: Real callGoogleAdapter -> verify official Interactions response_format, store:false, no thinking_level="minimal"
      const gRes = await callGoogleAdapter({
        model: getModelSpec("gemini-4-hydrogen")!,
        systemPrompt: "System prompt",
        userPrompt: "How many patients?",
        temperature: 0,
        maxOutputTokens: 400,
        timeoutMs: 5000,
        effort: "minimal",
        jsonSchema: {
          type: "object",
          additionalProperties: false,
          required: ["tasks"],
          properties: {
            tasks: { type: "array", items: { type: "string" } },
            note: { type: ["string", "null"] },
          },
        },
      });
      const gReq = capturedRequests[capturedRequests.length - 1];
      check(
        gRes.inputTokens === 210 &&
          gRes.outputTokens === 65 &&
          gRes.thoughtTokens === 15 &&
          gReq.body.store === false &&
          gReq.body.response_mime_type === undefined &&
          gReq.body.response_format?.type === "text" &&
          gReq.body.response_format?.mime_type === "application/json" &&
          gReq.body.response_format?.schema?.type === "object" &&
          gReq.body.response_format?.schema?.additionalProperties === undefined &&
          gReq.body.response_format?.schema?.properties?.note?.type === "string" &&
          gReq.body.generation_config?.thinking_level === "low" &&
          Boolean(gReq.headers["x-goog-api-key"]),
        "PartE-1. real Google Interactions adapter sends canonical TextResponseFormat_2 response_format, store:false, x-goog-api-key, and never thinking_level='minimal'"
      );

      // E2: Real callGoogleAdapter incomplete status -> TRUNCATED_OUTPUT
      let gTruncErr: any = null;
      try {
        await callGoogleAdapter({
          model: getModelSpec("gemini-4-hydrogen")!,
          userPrompt: "__INCOMPLETE__",
          temperature: 0,
          maxOutputTokens: 200,
          timeoutMs: 5000,
        });
      } catch (e) {
        gTruncErr = e;
      }
      check(gTruncErr instanceof ProviderAdapterError && gTruncErr.code === "TRUNCATED_OUTPUT", "PartE-2. Google incomplete status classified as TRUNCATED_OUTPUT");

      // E3: Real callAnthropicAdapter on Claude 5.5 -> omits temperature/top_p/top_k, passes output_config
      const aRes = await callAnthropicAdapter({
        model: getModelSpec("claude-sonnet-5-5")!,
        systemPrompt: "System",
        userPrompt: "Extract",
        temperature: 0,
        maxOutputTokens: 500,
        timeoutMs: 5000,
        jsonSchema: { type: "object", properties: { ok: { type: "boolean" } } },
      });
      const aReq = capturedRequests[capturedRequests.length - 1];
      check(
        aRes.inputTokens === 180 &&
          aRes.outputTokens === 45 &&
          aReq.body.temperature === undefined &&
          aReq.body.top_p === undefined &&
          aReq.body.top_k === undefined &&
          aReq.body.output_config?.format?.type === "json_schema",
        "PartE-3. real Anthropic Claude 5.5 adapter omits temperature/top_p/top_k and sends output_config.format"
      );

      // E4: Real callAnthropicAdapter refusal -> PROVIDER_REFUSAL
      let aRefErr: any = null;
      try {
        await callAnthropicAdapter({
          model: getModelSpec("claude-sonnet-5-5")!,
          userPrompt: "__REFUSAL__",
          temperature: 0,
          maxOutputTokens: 200,
          timeoutMs: 5000,
        });
      } catch (e) {
        aRefErr = e;
      }
      check(aRefErr instanceof ProviderAdapterError && aRefErr.code === "PROVIDER_REFUSAL", "PartE-4. Anthropic refusal classified as PROVIDER_REFUSAL");

      // E5: Real callOpenAIAdapter GPT-6 Responses API + refusal + hard deadline timeout + cancellation
      const oRes = await callOpenAIAdapter({
        model: getModelSpec("gpt-6-luna")!,
        systemPrompt: "Sys",
        userPrompt: "Hello",
        temperature: 0,
        maxOutputTokens: 300,
        timeoutMs: 5000,
        schemaName: "test_schema",
        jsonSchema: { type: "object", properties: { ok: { type: "boolean" } } },
      });
      const oReq = capturedRequests[capturedRequests.length - 1];
      check(
        oRes.inputTokens === 150 &&
          oRes.outputTokens === 40 &&
          oReq.url.includes("/v1/responses") &&
          oReq.body.text?.format?.type === "json_schema",
        "PartE-5. real OpenAI GPT-6 adapter calls Responses API with json_schema format"
      );

      let oRefErr: any = null;
      try {
        await callOpenAIAdapter({
          model: getModelSpec("gpt-6-luna")!,
          userPrompt: "__REFUSAL__",
          temperature: 0,
          maxOutputTokens: 200,
          timeoutMs: 5000,
        });
      } catch (e) {
        oRefErr = e;
      }
      check(oRefErr instanceof ProviderAdapterError && oRefErr.code === "PROVIDER_REFUSAL", "PartE-6. OpenAI Responses refusal classified as PROVIDER_REFUSAL");

      // Hard deadline race when transport stalls and ignores AbortSignal
      const t0 = Date.now();
      let stallErr: any = null;
      try {
        await callOpenAIAdapter({
          model: getModelSpec("gpt-6-luna")!,
          userPrompt: "__STALL__",
          temperature: 0,
          maxOutputTokens: 200,
          timeoutMs: 120,
        });
      } catch (e) {
        stallErr = e;
      }
      const stallMs = Date.now() - t0;
      check(
        stallErr instanceof ProviderAdapterError && stallErr.code === "TIMEOUT" && stallMs < 1500,
        `PartE-7. hard deadline enforces TIMEOUT (${stallMs}ms) even when underlying fetch ignores AbortSignal`
      );

      // External caller cancellation -> CANCELLED
      const ac = new AbortController();
      ac.abort(new Error("user navigated away"));
      let cancelErr: any = null;
      try {
        await callOpenAIAdapter({
          model: getModelSpec("gpt-6-luna")!,
          userPrompt: "Hello",
          temperature: 0,
          maxOutputTokens: 200,
          timeoutMs: 5000,
          signal: ac.signal,
        });
      } catch (e) {
        cancelErr = e;
      }
      check(cancelErr instanceof ProviderAdapterError && cancelErr.code === "CANCELLED", "PartE-8. aborted caller signal classified as CANCELLED");

      // AI-17: 1 actual HTTP call through engine + active fetch hook = EXACTLY 1 usage record!
      await new Promise((r) => setTimeout(r, 40));
      const beforeUsageCount = usageRows.length;
      const engineHttpRes = await executeClinicalAiTask(
        {
          taskId: "mate_interpret",
          mode: "candidate_modernized",
          sourceText: "How many patients in ER?",
          overrideModelLadder: ["gemini-4-hydrogen"],
          context: { uid: "doc-ai17" },
        },
        { circuitBreaker: new ModelCircuitBreaker() }
      );
      await new Promise((r) => setTimeout(r, 40));
      const deltaAfterHttp = usageRows.length - beforeUsageCount;
      check(
        engineHttpRes.ok === true && deltaAfterHttp === 1,
        `AI-17a. 1 actual vendor HTTP call with global fetch hook active logs EXACTLY 1 usage record (got ${deltaAfterHttp})`
      );

      // AI-17b: KEY_UNSET, POLICY_BLOCKED, and CIRCUIT_OPEN log ZERO vendor usage records!
      const beforeNoNet = usageRows.length;
      delete process.env.OPENAI_API_KEY;
      await executeClinicalAiTask(
        {
          taskId: "case_sheet_extract",
          mode: "production_baseline",
          sourceText: "Fever HR 100",
          overrideModelLadder: ["gpt-4o-mini"],
        },
        { circuitBreaker: new ModelCircuitBreaker() }
      );
      await executeClinicalAiTask(
        {
          taskId: "clinical_qa",
          mode: "candidate_modernized",
          sourceText: "Chest pain DDx",
          overrideModelLadder: ["gemini-4-hydrogen"],
        },
        { circuitBreaker: new ModelCircuitBreaker() }
      );
      const openBreaker = new ModelCircuitBreaker({ consecutiveFailureThreshold: 1 });
      openBreaker.recordFailure("google", "gemini-4-hydrogen", "MODEL_UNAVAILABLE");
      await executeClinicalAiTask(
        {
          taskId: "mate_interpret",
          mode: "candidate_modernized",
          sourceText: "Count patients",
          overrideModelLadder: ["gemini-4-hydrogen"],
        },
        { circuitBreaker: openBreaker }
      );
      await new Promise((r) => setTimeout(r, 40));
      const deltaNoNet = usageRows.length - beforeNoNet;
      check(deltaNoNet === 0, `AI-17b. KEY_UNSET, POLICY_BLOCKED, and CIRCUIT_OPEN log 0 usage records (got ${deltaNoNet})`);
    } finally {
      globalThis.fetch = prevFetch;
      if (prevOpenAI === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevOpenAI;
      if (prevAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = prevAnthropic;
      if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGemini;
    }
  }

  // =========================================================================
  // Part E: Lossless Downstream Contract Mappers
  // =========================================================================
  {
    const csMapped = mapCaseSheetOutputToExtractionContract(
      {
        demographics: { age: 5, ageUnit: "days", sex: "M", weightKg: 3.1 },
        chiefComplaint: "Poor feeding",
        symptoms: ["Patient presented with poor feeding"],
        events: [{ time: "08:00", description: "Refusal of feeds" }],
        vitals: { hr: 150, spo2: 97, o2Delivery: "Room air" },
        allergies: null,
        drugs: [{ drugName: "Inj. Ampicillin", dose: "150 mg", route: "IV", status: "given" }],
        orderedMedications: ["Blood culture"],
        labs: [{ name: "GRBS", value: "58", unit: "mg/dL" }],
        imaging: [],
        provisionalDiagnosis: "Neonatal sepsis evaluation",
        plan: ["Plan: NICU admission"],
      },
      { isPediatric: true }
    );
    check(
      csMapped.demographics.age === 5 &&
        csMapped.demographics.ageUnit === "days" &&
        csMapped.demographics.weightKg === 3.1 &&
        csMapped.pediatricSafety.isPediatric === true &&
        csMapped.pediatricSafety.weightDocumented === true &&
        csMapped.drugs.length === 1 &&
        csMapped.labs.length === 1 &&
        csMapped.symptoms[0] === "Poor feeding",
      "PartE-Map1. Case Sheet mapper preserves neonatal age/unit, weight, structured drugs/labs, and cleans carrier phrases"
    );

    const dchMapped = mapDischargeOutputToContract(
      {
        presentingComplaints: "Acute gastroenteritis",
        courseInHospital: "IV fluids given. Discharged home.",
        diagnosisAtDischarge: ["Acute gastroenteritis"],
        dischargeMedications: ["Tab. Ondansetron 4 mg SOS", "Tab. Unprescribed 500 mg"],
        disposition: "Discharged home",
        followUpAdvice: "OPD in 3 days",
      },
      "Acute gastroenteritis. Discharged home. Discharge Medications: Tab. Ondansetron 4 mg SOS."
    );
    check(
      dchMapped.dischargeMedications?.length === 1 &&
        dchMapped.dischargeMedications[0].includes("Ondansetron") &&
        dchMapped.followUpAdvice === "OPD in 3 days",
      "PartE-Map2. Discharge mapper enforces sanitizeSummaryDischargeMeds and preserves follow-up losslessly"
    );

    const hoMapped = mapHandoverOutputToContract({
      patients: [
        {
          bedNo: "3",
          ageSex: "62M",
          weightKg: 70,
          o2Delivery: "4L O2",
          investigations: ["Lactate 4.2 (10:00)", "Lactate 2.1 (12:00)"],
          treatmentGiven: ["Inj. Pip-Tazo 4.5g IV"],
          pendingTasks: ["Repeat lactate at 14:00"],
          summary: "Sepsis improving.",
        },
      ],
    });
    check(
      hoMapped.patients.length === 1 &&
        hoMapped.patients[0].bedNo === "3" &&
        hoMapped.patients[0].investigations.length === 2 &&
        hoMapped.patients[0].pendingTasks.length === 1,
      "PartE-Map3. Handover mapper preserves all clinical fields losslessly"
    );

    const mateMapped = mapMateOutputToContract(
      {
        conversationalReply: "Updating Bed 4.",
        patientReference: { type: "BED", value: "4" },
        tasks: [{ type: "DOCUMENT_CLINICAL_UPDATE", accessMode: "WRITE", sourceText: "SpO2 96%" }],
        needsClarification: false,
        confidence: "HIGH",
      },
      {
        actorUid: "doc-1",
        hospitalId: "hosp-1",
        conversationId: "conv-1",
        deterministicCaseId: "case-4",
        deterministicBedNo: "4",
        scribeSessionId: "sess-1",
        contextGeneration: 1,
        sourceUtterance: "Update Bed 4 SpO2 96%",
      }
    );
    check(
      mateMapped.interpretation.patientReference?.value === "4" &&
        mateMapped.validatedTasks.length === 1 &&
        mateMapped.validatedTasks[0].isValid === true &&
        mateMapped.validatedTasks[0].mateTask?.caseId === "case-4" &&
        mateMapped.validatedTasks[0].mateTask?.bedNo === "4" &&
        mateMapped.validatedTasks[0].mateTask?.capability === "case.document",
      "PartE-Map4. MATE mapper sanitizes and binds validated MateTask to deterministic caseId"
    );
  }

  console.log(`\nClinical AI Adversarial Suite: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("Adversarial suite crashed:", err);
  process.exit(1);
});
