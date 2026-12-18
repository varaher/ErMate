/**
 * verify_clinical_ai_phase1c.ts
 *
 * Phase 1C Corrective Audit Regression Suite (AI-10/11, AI-18, AI-19, AI-20, AI-21,
 * Billing Scope & Server-Controlled Model Gates).
 *
 * Designed to FAIL on commit 79f0016 (baseline) and PASS 100% after Phase 1C fixes.
 *
 * Run: npx tsx verify_clinical_ai_phase1c.ts
 */

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  executeClinicalAiTask,
  ModelCircuitBreaker,
  partitionHandoverSourceByPatient,
  validateClinicalTaskOutput,
  chargeCreditsIdempotently,
  buildBillingIdempotencyKey,
  mapCaseSheetOutputToExtractionContract,
  mapDischargeOutputToContract,
  mapHandoverOutputToContract,
  mapMateOutputToContract,
  getTaskPolicy,
  validateModelForTaskPolicy,
} from "./server/aiEngine/index.ts";
import { formatHandoverPlainText } from "./src/utils/handoverModel.ts";

let passed = 0;
let failed = 0;
const failures: string[] = [];

function check(cond: boolean, label: string, detail?: string) {
  if (cond) {
    passed++;
    console.log(`  PASS  ${label}`);
  } else {
    failed++;
    const msg = detail ? `${label} — ${detail}` : label;
    failures.push(msg);
    console.error(`  FAIL  ${msg}`);
  }
}

function noObjectObject(val: unknown): boolean {
  return !JSON.stringify(val ?? "").includes("[object Object]");
}

async function run() {
  console.log("=== ErMate Clinical AI Engine Phase 1C Corrective Audit Suite ===\n");

  // =========================================================================
  // 1. AI-10 & AI-11 — Handover Patient Isolation & Completeness
  // =========================================================================
  console.log("--- 1. AI-10 & AI-11: Handover Patient Isolation & Completeness ---");
  {
    // Failure 1: Continuous voice transcript without newlines or colons
    const continuousTranscript = "Bed 1 fever. Bed 2 chest pain. Bed 3 dyspnea.";
    const p1 = partitionHandoverSourceByPatient(continuousTranscript);
    check(
      p1.isMultiPatient === true && p1.patients.length === 3,
      "AI-10/11-1a. Continuous voice transcript 'Bed 1 fever. Bed 2 chest pain. Bed 3 dyspnea.' partitions into 3 patients",
      `got ${p1.patients.length} patients (isMultiPatient=${p1.isMultiPatient})`
    );

    const omittedBed2 = validateClinicalTaskOutput(
      "handover_parse",
      JSON.stringify({
        patients: [
          { bedNo: "Bed 1", summary: "Fever." },
          { bedNo: "Bed 3", summary: "Dyspnea." },
        ],
      }),
      continuousTranscript
    );
    check(
      omittedBed2.valid === false && omittedBed2.errors.some((e) => /AI-10|omitted/i.test(e)),
      "AI-10/11-1b. Omitting Bed 2 in continuous voice transcript is rejected",
      `valid=${omittedBed2.valid}, errors=${JSON.stringify(omittedBed2.errors)}`
    );

    // Failure 2: Newline-separated, Bed No. 1, Bed #1, alphanumeric Bed 3A, Resus 1, Bay 2, Cubicle 4
    const multiFormatNote =
      "Bed No. 1 fever 101F\nBed #2 chest pain, Troponin 0.45\nBed 3A fracture radius\nResus 1 cardiac arrest ROSC\nBay 2 asthma wheeze\nCubicle 4 ankle sprain";
    const p2 = partitionHandoverSourceByPatient(multiFormatNote);
    check(
      p2.isMultiPatient === true && p2.patients.length === 6,
      "AI-10/11-2a. Newline-separated Bed No. 1, Bed #2, Bed 3A, Resus 1, Bay 2, Cubicle 4 partitions into 6 distinct patients",
      `got ${p2.patients.length} patients`
    );

    // Bed 1 and Resus 1 must NOT collide into the same normalized key!
    const bed1AndResus1 = "Bed 1: fever.\nResus 1: STEMI, Troponin 0.8.";
    const pCollision = partitionHandoverSourceByPatient(bed1AndResus1);
    const keys = new Set(pCollision.patients.map((x) => x.key));
    check(
      pCollision.patients.length === 2 && keys.size === 2,
      "AI-10/11-2b. 'Bed 1' and 'Resus 1' remain distinct keys (no zone-stripping collision)",
      `keys=${JSON.stringify(pCollision.patients.map((x) => x.key))}`
    );

    // Failure 3: Duplicate patient identities rejected (every eligible patient represented EXACTLY ONCE)
    const dupRes = validateClinicalTaskOutput(
      "handover_parse",
      JSON.stringify({
        patients: [
          { bedNo: "Bed 1", summary: "Fever." },
          { bedNo: "Bed 1", summary: "Fever duplicate." },
          { bedNo: "Bed 2", summary: "Chest pain." },
        ],
      }),
      "Bed 1: fever.\nBed 2: chest pain."
    );
    check(
      dupRes.valid === false && dupRes.errors.some((e) => /duplicate|AI-10|AI-11/i.test(e)),
      "AI-10/11-3. Duplicate patient identity (Bed 1 emitted twice) is rejected",
      `valid=${dupRes.valid}, errors=${JSON.stringify(dupRes.errors)}`
    );

    // Failure 4a: Conflicting case ID and bed identity (id=case-1 belongs to Bed 1, bedNo=Bed 2 belongs to case-2)
    const conflictIdBed = validateClinicalTaskOutput(
      "handover_parse",
      JSON.stringify({
        patients: [
          { id: "case-1", bedNo: "Bed 2", summary: "Fever." },
          { id: "case-2", bedNo: "Bed 1", summary: "Chest pain." },
        ],
      }),
      "Bed 1: fever.\nBed 2: chest pain.",
      {
        sourcePatients: [
          { id: "case-1", bedNo: "Bed 1", eligible: true, sourceText: "Bed 1: fever." },
          { id: "case-2", bedNo: "Bed 2", eligible: true, sourceText: "Bed 2: chest pain." },
        ],
      }
    );
    check(
      conflictIdBed.valid === false && conflictIdBed.errors.some((e) => /conflict|mismatch|AI-11/i.test(e)),
      "AI-10/11-4a. Conflicting case ID + bedNo (case-1 paired with Bed 2) is rejected",
      `valid=${conflictIdBed.valid}, errors=${JSON.stringify(conflictIdBed.errors)}`
    );

    // Failure 4b: Single-patient identity validated as strictly as multi-patient identity
    const singleWrongBed = validateClinicalTaskOutput(
      "handover_parse",
      JSON.stringify({
        patients: [{ bedNo: "Bed 9", summary: "Fever." }],
      }),
      "Bed 1: fever."
    );
    check(
      singleWrongBed.valid === false && singleWrongBed.errors.some((e) => /AI-11|mismatch|unmatched|unknown/i.test(e)),
      "AI-10/11-4b. Single-patient identity mismatch (source Bed 1 -> output Bed 9) is rejected",
      `valid=${singleWrongBed.valid}, errors=${JSON.stringify(singleWrongBed.errors)}`
    );

    // Failure 5: Free-text narrative leaking another patient's diagnosis/symptoms/facts
    const narrativeLeak = validateClinicalTaskOutput(
      "handover_parse",
      JSON.stringify({
        patients: [
          {
            bedNo: "Bed 1",
            diagnosis: "Anterior STEMI",
            summary: "Fever with anterior STEMI and elevated troponin; waiting cardiology.",
          },
          {
            bedNo: "Bed 2",
            diagnosis: "Anterior STEMI",
            summary: "Chest pain, anterior STEMI, Troponin 0.45.",
          },
        ],
      }),
      "Bed 1: viral fever, paracetamol 1g IV given.\nBed 2: chest pain, anterior STEMI, Troponin 0.45, cardiology consult."
    );
    check(
      narrativeLeak.valid === false && narrativeLeak.errors.some((e) => /AI-11|leak|cross-patient|unsupported/i.test(e)),
      "AI-10/11-5. Free-text narrative / diagnosis leaking Bed 2's STEMI into Bed 1 is rejected",
      `valid=${narrativeLeak.valid}, errors=${JSON.stringify(narrativeLeak.errors)}`
    );

    // Unresolvable / conflicting boundaries -> request clinician clarification
    const ambiguousBoundaries = validateClinicalTaskOutput(
      "handover_parse",
      JSON.stringify({
        patients: [
          { bedNo: "Bed 1", summary: "Fever." },
          { bedNo: "Bed 2", summary: "Chest pain." },
        ],
      }),
      "Two patients in handover: first patient has fever, second patient has chest pain.",
      {
        sourcePatients: [
          { id: "case-1", bedNo: "Bed 1", eligible: true, sourceText: "Bed 1: fever." },
          { id: "case-2", bedNo: "Bed 1", eligible: true, sourceText: "Bed 1 duplicate: chest pain." },
        ],
      }
    );
    check(
      ambiguousBoundaries.valid === false &&
        ambiguousBoundaries.requiresClinicianReview === true &&
        ambiguousBoundaries.errors.some((e) => /clarification|ambiguous|conflicting|duplicate/i.test(e)),
      "AI-10/11-6. Conflicting/ambiguous patient boundaries fail closed and request clinician clarification",
      `valid=${ambiguousBoundaries.valid}, review=${ambiguousBoundaries.requiresClinicianReview}, errors=${JSON.stringify(ambiguousBoundaries.errors)}`
    );

    // Positive control: valid 3-patient continuous transcript passes
    const validContinuous = validateClinicalTaskOutput(
      "handover_parse",
      JSON.stringify({
        patients: [
          { bedNo: "Bed 1", summary: "Fever." },
          { bedNo: "Bed 2", summary: "Chest pain." },
          { bedNo: "Bed 3", summary: "Dyspnea." },
        ],
      }),
      continuousTranscript
    );
    check(
      validContinuous.valid === true,
      "AI-10/11-pos1. Valid 3-patient continuous transcript passes cleanly",
      `errors=${JSON.stringify(validContinuous.errors)}`
    );

    // Positive control: valid Bed 1 + Resus 1 note passes
    const validBedAndResus = validateClinicalTaskOutput(
      "handover_parse",
      JSON.stringify({
        patients: [
          { bedNo: "Bed 1", summary: "Fever." },
          { bedNo: "Resus 1", summary: "STEMI, Troponin 0.8." },
        ],
      }),
      bed1AndResus1
    );
    check(
      validBedAndResus.valid === true,
      "AI-10/11-pos2. Valid Bed 1 + Resus 1 multi-patient handover passes cleanly",
      `errors=${JSON.stringify(validBedAndResus.errors)}`
    );
  }

  // =========================================================================
  // 2. AI-18 — Clinical Extraction Completeness
  // =========================================================================
  console.log("\n--- 2. AI-18: Clinical Extraction Completeness ---");
  {
    // Exact mandated reproduction case:
    const src18 = "Fever. HR 110. BP 90/60. RR 24.";
    const partialOut = {
      symptoms: ["Fever"],
      events: [],
      drugs: [],
      labs: [],
      plan: [],
    };
    const v18 = validateClinicalTaskOutput("case_sheet_extract", JSON.stringify(partialOut), src18);
    check(
      v18.valid === false &&
        v18.requiresClinicianReview === true &&
        v18.errors.some((e) => /AI-18|omitted|incomplete|vital/i.test(e)),
      "AI-18-1a. Exact reproduction: 'Fever. HR 110. BP 90/60. RR 24.' omitting all vitals is REJECTED as incomplete",
      `valid=${v18.valid}, review=${v18.requiresClinicianReview}, errors=${JSON.stringify(v18.errors)}`
    );

    // Engine execution: incomplete extraction must NOT be verified_ai_success and must NOT be billable
    const eng18 = await executeClinicalAiTask(
      {
        taskId: "case_sheet_extract",
        mode: "production_baseline",
        sourceText: src18,
        skipUsageLogging: true,
      },
      {
        adapters: {
          openai: async () => ({ rawText: JSON.stringify(partialOut), inputTokens: 80, outputTokens: 30, latencyMs: 25 }),
          anthropic: async () => ({ rawText: JSON.stringify(partialOut), inputTokens: 80, outputTokens: 30, latencyMs: 25 }),
        },
        circuitBreaker: new ModelCircuitBreaker(),
      }
    );
    check(
      eng18.ok === false &&
        eng18.verificationStatus === "incomplete_clinician_review" &&
        eng18.requiresClinicianReview === true &&
        eng18.billing.chargeable === false,
      "AI-18-1b. Engine classifies incomplete extraction as incomplete_clinician_review with billing.chargeable=false",
      `ok=${eng18.ok}, status=${eng18.verificationStatus}, chargeable=${eng18.billing.chargeable}`
    );

    // Legitimate sparse positive control: only Fever + HR 110 + BP 90/60 + RR 24 captured, undocumented fields empty -> PASS
    const completeSparse = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        symptoms: ["Fever"],
        vitals: { hr: 110, bp: "90/60", rr: 24 },
        allergies: null,
        events: [],
        drugs: [],
        labs: [],
        plan: [],
      }),
      src18
    );
    check(
      completeSparse.valid === true && !completeSparse.requiresClinicianReview,
      "AI-18-pos1. Legitimate sparse extraction capturing all documented facts while leaving undocumented fields null PASSES",
      `errors=${JSON.stringify(completeSparse.errors)}`
    );

    // Symptom duration omitted
    const vDur = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        symptoms: ["Fever"],
        events: [],
        drugs: [],
        labs: [],
        plan: [],
      }),
      "Fever for 3 days."
    );
    check(
      vDur.valid === false && vDur.errors.some((e) => /AI-18|duration/i.test(e)),
      "AI-18-2. Omitted symptom duration ('3 days') is caught",
      `valid=${vDur.valid}, errors=${JSON.stringify(vDur.errors)}`
    );

    // Positive exam finding omitted
    const vExam = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        symptoms: ["Dyspnea"],
        events: [],
        drugs: [],
        labs: [],
        plan: [],
      }),
      "Dyspnea. Chest exam shows bilateral wheeze."
    );
    check(
      vExam.valid === false && vExam.errors.some((e) => /AI-18|wheeze|finding/i.test(e)),
      "AI-18-3. Omitted explicit positive exam finding ('wheeze') is caught",
      `valid=${vExam.valid}, errors=${JSON.stringify(vExam.errors)}`
    );

    // Vitals observation time omitted
    const vTime = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        symptoms: ["Dizziness"],
        vitals: { bp: "90/60", hr: 110 },
        events: [],
        drugs: [],
        labs: [],
        plan: [],
      }),
      "Dizziness. At 10:15 BP 90/60, HR 110."
    );
    check(
      vTime.valid === false && vTime.errors.some((e) => /AI-18|time|10:15/i.test(e)),
      "AI-18-4. Omitted vitals observation time ('10:15') is caught",
      `valid=${vTime.valid}, errors=${JSON.stringify(vTime.errors)}`
    );

    // Investigation result & pending investigation omitted
    const vLab = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        symptoms: ["Chest pain"],
        events: [],
        drugs: [],
        labs: [],
        plan: [],
      }),
      "Chest pain. Troponin 0.45 ng/mL. Blood culture pending."
    );
    check(
      vLab.valid === false && vLab.errors.some((e) => /AI-18|troponin|investigation|pending/i.test(e)),
      "AI-18-5. Omitted lab result ('Troponin 0.45') and pending investigation ('blood culture pending') are caught",
      `valid=${vLab.valid}, errors=${JSON.stringify(vLab.errors)}`
    );

    // Medication dose/route/time omitted
    const vMed = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        symptoms: ["Fever"],
        events: [],
        drugs: [{ drugName: "Ceftriaxone", status: "given" }],
        labs: [],
        plan: [],
      }),
      "Fever. Given Inj. Ceftriaxone 2g IV at 10:30."
    );
    check(
      vMed.valid === false && vMed.errors.some((e) => /AI-18|dose|route|time|ceftriaxone/i.test(e)),
      "AI-18-6. Omitted medication dose/route/time ('2g', 'IV', '10:30') is caught",
      `valid=${vMed.valid}, errors=${JSON.stringify(vMed.errors)}`
    );

    // Procedure & complication omitted
    const vProc = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        symptoms: ["Respiratory failure"],
        events: [],
        drugs: [],
        labs: [],
        plan: [],
      }),
      "Respiratory failure. Intubation performed, complicated by transient desaturation."
    );
    check(
      vProc.valid === false && vProc.errors.some((e) => /AI-18|procedure|intubation|complication/i.test(e)),
      "AI-18-7. Omitted documented procedure ('intubation') and complication ('desaturation') are caught",
      `valid=${vProc.valid}, errors=${JSON.stringify(vProc.errors)}`
    );

    // Diagnosis, differential diagnosis & uncertainty omitted
    const vDx = validateClinicalTaskOutput(
      "case_sheet_extract",
      JSON.stringify({
        symptoms: ["Chest pain"],
        events: [],
        drugs: [],
        labs: [],
        plan: [],
      }),
      "Chest pain. Imp: suspected PE, D/D ACS. Plan: admit to ICU."
    );
    check(
      vDx.valid === false && vDx.errors.some((e) => /AI-18|diagnosis|plan|disposition/i.test(e)),
      "AI-18-8. Omitted diagnosis/differential/uncertainty ('suspected PE', 'ACS') and plan/disposition ('admit to ICU') are caught",
      `valid=${vDx.valid}, errors=${JSON.stringify(vDx.errors)}`
    );
  }

  // =========================================================================
  // 3. AI-19 — Restore Locked Pediatric Routing (0–16 pediatric, 17+ adult, unknown stays unknown)
  // =========================================================================
  console.log("\n--- 3. AI-19: Locked Pediatric Routing ---");
  {
    const neonate = mapCaseSheetOutputToExtractionContract({
      demographics: { age: 5, ageUnit: "days", sex: "M", weightKg: 3.1 },
      symptoms: ["Poor feeding"],
      events: [],
      drugs: [],
      labs: [],
      plan: [],
    });
    check(
      neonate.pediatricSafety.isPediatric === true && (neonate.pediatricSafety as any).routing === "pediatric",
      "AI-19-1. Neonate (5 days) routes to pediatric",
      JSON.stringify(neonate.pediatricSafety)
    );

    const infant = mapCaseSheetOutputToExtractionContract({
      demographics: { age: 6, ageUnit: "months", sex: "F", weightKg: 7.2 },
      symptoms: ["Fever"],
      events: [],
      drugs: [],
      labs: [],
      plan: [],
    });
    check(
      infant.pediatricSafety.isPediatric === true && (infant.pediatricSafety as any).routing === "pediatric",
      "AI-19-2. Infant (6 months) routes to pediatric",
      JSON.stringify(infant.pediatricSafety)
    );

    const age16 = mapCaseSheetOutputToExtractionContract({
      demographics: { age: 16, ageUnit: "years", sex: "M", weightKg: 55 },
      symptoms: ["Ankle injury"],
      events: [],
      drugs: [],
      labs: [],
      plan: [],
    });
    check(
      age16.pediatricSafety.isPediatric === true && (age16.pediatricSafety as any).routing === "pediatric",
      "AI-19-3. Age 16 years routes to pediatric (0-16 inclusive)",
      JSON.stringify(age16.pediatricSafety)
    );

    const age17 = mapCaseSheetOutputToExtractionContract({
      demographics: { age: 17, ageUnit: "years", sex: "M", weightKg: 62 },
      symptoms: ["Fever"],
      events: [],
      drugs: [],
      labs: [],
      plan: [],
    });
    check(
      age17.pediatricSafety.isPediatric === false && (age17.pediatricSafety as any).routing === "adult",
      "AI-19-4. Age 17 years routes to ADULT (17+ adult, NOT <18)",
      JSON.stringify(age17.pediatricSafety)
    );

    const age18 = mapCaseSheetOutputToExtractionContract({
      demographics: { age: 18, ageUnit: "years", sex: "F", weightKg: 58 },
      symptoms: ["Headache"],
      events: [],
      drugs: [],
      labs: [],
      plan: [],
    });
    check(
      age18.pediatricSafety.isPediatric === false && (age18.pediatricSafety as any).routing === "adult",
      "AI-19-5. Age 18 years routes to adult",
      JSON.stringify(age18.pediatricSafety)
    );

    const months216 = mapCaseSheetOutputToExtractionContract({
      demographics: { age: 216, ageUnit: "months", sex: "M", weightKg: 68 },
      symptoms: ["Chest pain"],
      events: [],
      drugs: [],
      labs: [],
      plan: [],
    });
    check(
      months216.pediatricSafety.isPediatric === false && (months216.pediatricSafety as any).routing === "adult",
      "AI-19-6. 216 months (= 18 years) normalizes to ADULT, never pediatric",
      JSON.stringify(months216.pediatricSafety)
    );

    const unknownAge = mapCaseSheetOutputToExtractionContract({
      demographics: { age: null, ageUnit: null, sex: "M", weightKg: null },
      symptoms: ["Syncope"],
      events: [],
      drugs: [],
      labs: [],
      plan: [],
    });
    check(
      (unknownAge.pediatricSafety as any).routing === "unknown" &&
        (unknownAge.pediatricSafety as any).requiresAgeConfirmation === true &&
        unknownAge.pediatricSafety.isPediatric === null,
      "AI-19-7. Unknown age remains unknown with age-confirmation workflow",
      JSON.stringify(unknownAge.pediatricSafety)
    );

    // Conflicting age context: established adult 17y must NOT be overridden by AI age 12 or context.isPediatric=true
    const conflictAdult = mapCaseSheetOutputToExtractionContract(
      {
        demographics: { age: 12, ageUnit: "years", sex: "M", weightKg: 62 },
        symptoms: ["Fever"],
        events: [],
        drugs: [],
        labs: [],
        plan: [],
      },
      { patientAgeYears: 17, isPediatric: true }
    );
    check(
      conflictAdult.pediatricSafety.isPediatric === false &&
        (conflictAdult.pediatricSafety as any).demographicConflict === true &&
        (conflictAdult.pediatricSafety as any).requiresAgeConfirmation === true,
      "AI-19-8. Conflicting AI age (12) and context.isPediatric=true cannot silently override established 17y adult",
      JSON.stringify(conflictAdult.pediatricSafety)
    );

    // Conflicting age context: established pediatric 10y must NOT be overridden by AI age 28 or context.isPediatric=false
    const conflictPed = mapCaseSheetOutputToExtractionContract(
      {
        demographics: { age: 28, ageUnit: "years", sex: "F", weightKg: 30 },
        symptoms: ["Fever"],
        events: [],
        drugs: [],
        labs: [],
        plan: [],
      },
      { patientAgeYears: 10, isPediatric: false }
    );
    check(
      conflictPed.pediatricSafety.isPediatric === true &&
        (conflictPed.pediatricSafety as any).demographicConflict === true &&
        (conflictPed.pediatricSafety as any).requiresAgeConfirmation === true,
      "AI-19-9. Conflicting AI age (28) and context.isPediatric=false cannot silently override established 10y pediatric patient",
      JSON.stringify(conflictPed.pediatricSafety)
    );
  }

  // =========================================================================
  // 4. AI-20 — Lossless Downstream Clinical Contracts (End-to-End Retention)
  // =========================================================================
  console.log("\n--- 4. AI-20: Lossless Downstream Clinical Contracts ---");
  {
    // 4a. Case Sheet full realistic fixture (including structured imaging object, HPI, differentials, procedures, disposition)
    const csInput = {
      demographics: { age: 58, ageUnit: "years", sex: "M", weightKg: 74 },
      chiefComplaint: "Central chest pain x 2 hours",
      hpi: "58M with DM2/HTN presented with retrosternal chest pain radiating to left arm for 2 hours.",
      symptoms: ["Chest pain x 2 hours", "Diaphoresis"],
      events: [{ time: "09:15", description: "ECG showed anterior ST elevation" }],
      vitals: { hr: 108, bp: "150/90", rr: 22, spo2: 95, o2Delivery: "2L nasal prongs", temp: 98.4, grbs: 186, gcs: "E4V5M6", timestamp: "09:10" },
      primarySurvey: { airway: { status: "patent" }, breathing: { rr: "22", spo2: "95", o2Delivery: "2L nasal prongs" }, circulation: { hr: "108", bp: "150/90" }, disability: { gcs: "15/15" }, exposure: { temp: "98.4F" } },
      secondarySurvey: { cvs: "S1 S2 normal, no murmur", respiratory: "Bilateral air entry equal" },
      allergies: "Penicillin rash",
      pastHistory: "DM2 x 8y, HTN x 5y",
      diagnosis: "Anterior wall STEMI",
      provisionalDiagnosis: "Anterior wall STEMI",
      differentials: ["Unstable angina", "Aortic dissection"],
      labs: [{ name: "Troponin I", value: "0.82", unit: "ng/mL", flag: "HIGH", timestamp: "09:30" }],
      pendingInvestigations: ["Lipid profile pending", "Repeat Troponin in 3h"],
      imaging: [{ name: "CXR", value: "No pulmonary edema", timestamp: "09:25" }],
      procedures: [{ name: "IV cannulation 18G", time: "09:12", complication: "None" }],
      drugs: [{ drugName: "Tab. Aspirin", dose: "325 mg", route: "PO", status: "given", timeGiven: "09:16" }],
      orderedMedications: [{ drugName: "Inj. Heparin", dose: "5000 U", route: "IV", status: "ordered" }],
      plan: ["Cath lab activation", "Cardiology consult"],
      disposition: "Admitted to CCU",
    };
    const csOut: any = mapCaseSheetOutputToExtractionContract(csInput);
    check(
      noObjectObject(csOut) &&
        csOut.hpi === csInput.hpi &&
        Array.isArray(csOut.differentials) && csOut.differentials.length === 2 &&
        Array.isArray(csOut.procedures) && csOut.procedures.length === 1 &&
        csOut.disposition === "Admitted to CCU" &&
        Array.isArray(csOut.imaging) && csOut.imaging.length === 1 &&
        typeof csOut.imaging[0] === "object" && csOut.imaging[0].name === "CXR" &&
        Array.isArray(csOut.pendingInvestigations) && csOut.pendingInvestigations.length === 2,
      "AI-20-1. Case Sheet mapper retains HPI, differentials, structured imaging (no [object Object]), procedures, pending investigations & disposition",
      `hpi=${Boolean(csOut.hpi)}, diffs=${JSON.stringify(csOut.differentials)}, img=${JSON.stringify(csOut.imaging)}, proc=${JSON.stringify(csOut.procedures)}, disp=${csOut.disposition}`
    );

    // 4b. Discharge Summary full realistic fixture
    const dchInput = {
      age: 45,
      ageUnit: "years",
      gender: "Female",
      hpi: "45F presented with acute watery diarrhea and vomiting for 1 day.",
      presentingComplaints: ["Loose stools x 1 day", "Vomiting"],
      allergies: "Sulfa drugs",
      pastHistory: "Hypothyroidism on Levothyroxine 50 mcg",
      generalAndSystemicExam: "Alert, mild dehydration, abdomen soft non-tender.",
      primarySurvey: { airway: { status: "Patent" }, breathing: { rr: 18, spo2: 99 } },
      vitalsOnArrival: { hr: 104, bp: "100/64", rr: 18, spo2: 99, temp: 99.1 },
      vitalsAtDischarge: { hr: 82, bp: "118/76", rr: 16, spo2: 99, temp: 98.4 },
      investigations: { cbc: ["Hb: 12.4 (ref 12-15 g/dL)"], electrolytes: ["K+: 3.4 ↓ (ref 3.5-5.1 mEq/L)"] },
      investigationsSummary: "Hb 12.4, K+ 3.4",
      treatmentSummary: "IV Ringer Lactate 1L, Inj. Ondansetron 4 mg IV",
      courseInHospital: "The patient presented to the Emergency Department with acute gastroenteritis and received IV fluids.",
      diagnosisAtDischarge: ["Acute gastroenteritis with mild dehydration"],
      conditionAtDischarge: "STABLE",
      disposition: "Normal Discharge",
      dischargeMedications: ["Tab. Ondansetron 4 mg PO SOS"],
      followUpAdvice: "Review in Medicine OPD in 3 days.",
      returnPrecautions: "Return immediately for persistent vomiting, dizziness, or decreased urine output.",
    };
    const dchOut: any = mapDischargeOutputToContract(
      dchInput,
      "45F acute gastroenteritis. Allergies: Sulfa drugs. Discharge Medications: Tab. Ondansetron 4 mg PO SOS."
    );
    check(
      noObjectObject(dchOut) &&
        dchOut.age === 45 &&
        dchOut.gender === "Female" &&
        dchOut.hpi === dchInput.hpi &&
        dchOut.allergies === "Sulfa drugs" &&
        dchOut.pastHistory === dchInput.pastHistory &&
        dchOut.generalAndSystemicExam === dchInput.generalAndSystemicExam &&
        dchOut.primarySurvey?.airway?.status === "Patent" &&
        dchOut.vitalsOnArrival?.hr === 104 &&
        dchOut.vitalsAtDischarge?.hr === 82 &&
        Array.isArray(dchOut.investigations?.cbc) &&
        dchOut.returnPrecautions === dchInput.returnPrecautions,
      "AI-20-2. Discharge mapper retains age, gender, HPI, allergies, pastHistory, exam, primarySurvey, arrival/discharge vitals, structured investigations & return precautions",
      `age=${dchOut.age}, hpi=${Boolean(dchOut.hpi)}, arrivalVitals=${Boolean(dchOut.vitalsOnArrival)}, dchVitals=${Boolean(dchOut.vitalsAtDischarge)}, inv=${Boolean(dchOut.investigations)}`
    );

    // 4c. Handover realistic fixture with string-form vitals/investigations/treatment/pending + canonical display export
    const hoInput = {
      patients: [
        {
          id: "case-ho-3",
          sourceCaseId: "case-ho-3",
          sourceRevision: "rev-abc123",
          bedNo: "Bed 3A",
          ageSex: "62M",
          weightKg: 70,
          triageCategory: "P1 (Immediate)",
          allergies: "Penicillin",
          presentingComplaint: "Fever and hypotension",
          diagnosis: "Urosepsis",
          abcde: { airway: "Patent", breathing: "RR 26, SpO2 92% on 4L O2", circulation: "BP 88/54, HR 118" },
          vitals: "HR 118, BP 88/54, RR 26, SpO2 92% (10:00)",
          vitalsHistory: [
            { timestamp: "10:00", hr: 118, bp: "88/54", rr: 26, spo2: 92 },
            { timestamp: "12:00", hr: 102, bp: "104/66", rr: 22, spo2: 96 },
          ],
          o2Delivery: "4L nasal prongs",
          investigations: "Lactate 4.2 (10:00) -> 2.1 (12:00); WBC 18,400",
          treatmentGiven: "Inj. Pip-Tazo 4.5g IV given at 10:15; NS 1L bolus",
          procedures: ["Foley catheter inserted 10:20"],
          pendingTasks: "Repeat lactate at 14:00; await blood cultures",
          progressNotes: "MAP improved after fluid bolus.",
          disposition: "Admitted to MICU",
          summary: "Urosepsis responding to resuscitation.",
        },
      ],
    };
    const hoOut: any = mapHandoverOutputToContract(hoInput);
    const hp = hoOut.patients?.[0] || {};
    check(
      noObjectObject(hoOut) &&
        hp.id === "case-ho-3" &&
        hp.sourceCaseId === "case-ho-3" &&
        hp.sourceRevision === "rev-abc123" &&
        hp.triage === "P1 (Immediate)" &&
        hp.abcde &&
        Boolean(hp.vitals) &&
        Array.isArray(hp.vitalsHistory) && hp.vitalsHistory.length === 2 &&
        hp.investigations.length >= 1 &&
        hp.treatmentGiven.length >= 1 &&
        hp.pendingTasks.length >= 1 &&
        Array.isArray(hp.procedures) && hp.procedures.length === 1 &&
        hp.progressNotes === "MAP improved after fluid bolus.",
      "AI-20-3a. Handover mapper retains stable case identity, triageCategory, ABCDE, string-form vitals/investigations/treatment/pending, serial vitals, procedures & progressNotes",
      `id=${hp.id}, triage=${hp.triage}, vitals=${JSON.stringify(hp.vitals)}, inv=${JSON.stringify(hp.investigations)}, tx=${JSON.stringify(hp.treatmentGiven)}, pending=${JSON.stringify(hp.pendingTasks)}`
    );

    // End-to-end Handover export check (canonical row -> plain text export)
    const canonicalRows = Array.isArray(hoOut.canonicalRows) ? hoOut.canonicalRows : [];
    const plainExport = canonicalRows.length > 0 ? formatHandoverPlainText(canonicalRows) : "";
    check(
      canonicalRows.length === 1 &&
        !plainExport.includes("[object Object]") &&
        plainExport.includes("Bed 3A") &&
        plainExport.includes("Urosepsis") &&
        plainExport.includes("Repeat lactate"),
      "AI-20-3b. Handover mapper produces canonical HandoverTableRow usable end-to-end in formatHandoverPlainText without [object Object]",
      `canonicalRows=${canonicalRows.length}, exportPreview=${plainExport.slice(0, 140)}`
    );

    // 4d. MATE end-to-end contract preserves disambiguation, write authorization, held updates & confirmation gates
    const mateOut: any = mapMateOutputToContract(
      {
        conversationalReply: "Updating vitals.",
        patientReference: { type: "NONE", value: null },
        tasks: [{ type: "DOCUMENT_CLINICAL_UPDATE", accessMode: "WRITE", sourceText: "SpO2 94%" }],
        needsClarification: false,
        confidence: "HIGH",
      },
      {
        actorUid: "doc-1",
        hospitalId: "hosp-1",
        conversationId: "conv-1",
        deterministicCaseId: null,
        deterministicBedNo: null,
        scribeSessionId: "sess-1",
        contextGeneration: 3,
        sourceUtterance: "SpO2 94%",
        censusCases: [{ id: "case-4", bedNo: "4", status: "Active" }] as any,
        activeCase: { id: "case-4", bedNo: "4", status: "Active" } as any,
        focusCaseId: null,
        inUseCaseId: "case-4",
      } as any
    );
    check(
      mateOut.writeAuthorization?.requiresClarification === true &&
        Boolean(mateOut.heldUpdate?.text) &&
        mateOut.heldUpdate?.generation === 3 &&
        mateOut.requiresConfirmation === true,
      "AI-20-4. MATE mapper preserves patient disambiguation, Stage 0 write authorization, held updates & confirmation gates",
      JSON.stringify({ auth: mateOut.writeAuthorization, held: mateOut.heldUpdate, conf: mateOut.requiresConfirmation })
    );
  }

  // =========================================================================
  // 5. AI-21 — Handover Image Approval Workflow
  // =========================================================================
  console.log("\n--- 5. AI-21: Handover Image Approval Workflow ---");
  {
    const extRouteSrc = fs.readFileSync(path.join(process.cwd(), "server/routes/extraction.routes.ts"), "utf8");
    const handoverUiSrc = fs.readFileSync(path.join(process.cwd(), "src/components/HandoverView.tsx"), "utf8");

    // 5a. Server must NOT silently fall through and discard attached image when text is also present
    let validateImgFn: any = null;
    try {
      const mod: any = await import("./server/routes/extraction.routes.ts");
      validateImgFn = mod.validateHandoverImageTransmissionRequest;
    } catch {
      validateImgFn = null;
    }

    check(
      typeof validateImgFn === "function",
      "AI-21-1. Server exports validateHandoverImageTransmissionRequest for strict server-side image approval validation"
    );

    if (typeof validateImgFn === "function") {
      const sampleImg = Buffer.from("fake-redacted-handover-image-bytes").toString("base64");
      const sampleSha = createHash("sha256").update(sampleImg, "utf8").digest("hex");

      // Image-only without approval -> blocked
      const imgOnlyUnapproved = validateImgFn({
        image: sampleImg,
        mimeType: "image/jpeg",
        rawText: "",
        imageApprovedForTransmission: false,
      });
      check(
        imgOnlyUnapproved.allowed === false && imgOnlyUnapproved.code === "UNAPPROVED_IMAGE_BLOCKED",
        "AI-21-2. Image-only without approval is blocked (403 UNAPPROVED_IMAGE_BLOCKED)"
      );

      // Combined image + text without approval -> blocked, NEVER silently discards image
      const combinedUnapproved = validateImgFn({
        image: sampleImg,
        mimeType: "image/jpeg",
        rawText: "Bed 1: fever 101F",
        imageApprovedForTransmission: false,
      });
      check(
        combinedUnapproved.allowed === false &&
          combinedUnapproved.code === "UNAPPROVED_IMAGE_BLOCKED" &&
          combinedUnapproved.imagePreserved === true,
        "AI-21-3. Combined image + text without approval is blocked (never silently drops attached image)"
      );

      // Client-supplied boolean ALONE without attestation + SHA-256 -> REJECTED!
      const booleanOnly = validateImgFn({
        image: sampleImg,
        mimeType: "image/jpeg",
        rawText: "",
        imageApprovedForTransmission: true,
      });
      check(
        booleanOnly.allowed === false && /ATTESTATION|UNAPPROVED/i.test(booleanOnly.code || ""),
        "AI-21-4. Client-supplied imageApprovedForTransmission=true boolean ALONE is rejected (not proof of de-identification)"
      );

      // Mismatched SHA-256 (replayed approval for a different image) -> REJECTED!
      const wrongSha = validateImgFn({
        image: sampleImg,
        mimeType: "image/jpeg",
        rawText: "",
        imageApprovedForTransmission: true,
        imageDeidentificationReview: {
          reviewedByClinician: true,
          phiRemovedConfirmed: true,
          redactionMethod: "cropped_redacted",
          imageSha256: "0".repeat(64),
          reviewedAt: new Date().toISOString(),
        },
      });
      check(
        wrongSha.allowed === false,
        "AI-21-5. Approval attestation bound to a different image SHA-256 is rejected"
      );

      // Valid explicit clinician review + matching SHA-256 + recent timestamp -> ALLOWED
      const validApproval = validateImgFn({
        image: sampleImg,
        mimeType: "image/jpeg",
        rawText: "Bed 1: fever",
        imageApprovedForTransmission: true,
        imageDeidentificationReview: {
          reviewedByClinician: true,
          phiRemovedConfirmed: true,
          redactionMethod: "cropped_redacted",
          imageSha256: sampleSha,
          reviewedAt: new Date().toISOString(),
        },
      });
      check(
        validApproval.allowed === true,
        "AI-21-6. Explicitly reviewed redacted image with matching SHA-256 and fresh timestamp is allowed"
      );

      // Text-only -> allowed without image approval
      const textOnly = validateImgFn({
        image: null,
        rawText: "Bed 1: fever 101F",
      });
      check(
        textOnly.allowed === true && textOnly.mode === "text_only",
        "AI-21-7. Text-only input proceeds cleanly without image approval modal"
      );
    }

    // 5b. UI workflow contract check in HandoverView.tsx & handoverImageApproval.ts
    check(
      handoverUiSrc.includes("handover-image-approval-modal") &&
        handoverUiSrc.includes("imageDeidentificationReview") &&
        handoverUiSrc.includes("handover-image-rejection-banner") &&
        !extRouteSrc.includes("Fall through to the de-identified text pipeline without transmitting the image"),
      "AI-21-8. Quick Paste UI implements explicit image de-identification review modal, retains input on rejection, and server never silently drops attached image"
    );

    // 5c. End-to-end Quick Paste client workflow transitions (image-only, text-only, combined, cancel, rejection, retry)
    const imgFlow = await import("./src/utils/handoverImageApproval.ts");
    const sampleImgB64 = Buffer.from("redacted-handover-sheet-img-01").toString("base64");

    // Text-only workflow
    const textState = imgFlow.createInitialQuickPasteComposerState({ rawText: "Bed 1: fever 101F" });
    const textReq = imgFlow.requestQuickPasteSubmission(textState);
    check(
      textReq.action === "submit_text_only" &&
        textReq.payload?.image === null &&
        textReq.payload?.imageApprovedForTransmission === false,
      "AI-21-9. Quick Paste text-only workflow submits directly without image approval modal"
    );

    // Image-only workflow -> opens modal with checkboxes unchecked -> cancel retains image
    const imgOnlyState = imgFlow.createInitialQuickPasteComposerState({
      imageBase64: sampleImgB64,
      imageName: "sheet.jpg",
    });
    const imgOnlyReq = imgFlow.requestQuickPasteSubmission(imgOnlyState);
    const cancelledImgState = imgFlow.cancelImageApprovalModal(imgOnlyReq.state);
    check(
      imgOnlyReq.action === "open_approval_modal" &&
        imgOnlyReq.state.reviewedByClinician === false &&
        imgOnlyReq.state.phiRemovedConfirmed === false &&
        cancelledImgState.approvalModalOpen === false &&
        cancelledImgState.imageBase64 === sampleImgB64,
      "AI-21-10. Image-only submission opens modal (never auto-approved) and cancellation retains attached image"
    );

    // Combined image + text -> server rejection retains BOTH text & image -> retry with explicit review succeeds
    const combinedState = imgFlow.createInitialQuickPasteComposerState({
      rawText: "Bed 2: chest pain, ECG done",
      imageBase64: sampleImgB64,
      imageName: "ecg_redacted.jpg",
    });
    const rejectedState = imgFlow.handleQuickPasteRejection(
      combinedState,
      "Image blocked until reviewed",
      "UNAPPROVED_IMAGE_BLOCKED"
    );
    check(
      rejectedState.rawText === "Bed 2: chest pain, ECG done" &&
        rejectedState.imageBase64 === sampleImgB64 &&
        Boolean(rejectedState.rejectionBanner),
      "AI-21-11. Server rejection retains BOTH combined text and attached image for correction/retry"
    );

    // Retry after explicit clinician checkmarks -> produces SHA-256 attestation accepted by server validator
    const reviewedState = {
      ...rejectedState,
      approvalModalOpen: true,
      reviewedByClinician: true,
      phiRemovedConfirmed: true,
      redactionMethod: "cropped_redacted" as const,
    };
    const approved = await imgFlow.approveAndBuildImagePayload(reviewedState);
    const serverCheck = typeof validateImgFn === "function" && approved.payload ? validateImgFn(approved.payload) : null;
    check(
      approved.ok === true && serverCheck?.allowed === true && serverCheck?.mode === "combined_approved_image",
      "AI-21-12. Retry after explicit clinician review produces SHA-256 attestation accepted by server validator"
    );

    // Safe text-entry alternative removes image while preserving user text
    const textFallback = imgFlow.switchPendingSubmissionToTextOnly(rejectedState);
    check(
      textFallback.canSubmitImmediately === true &&
        textFallback.state.imageBase64 === null &&
        textFallback.payload?.rawText === "Bed 2: chest pain, ECG done",
      "AI-21-13. Safe text-entry alternative removes attached image while preserving clinical text"
    );
  }

  // =========================================================================
  // 6. Billing Scope, Transaction Retries & Server-Controlled Model Gates
  // =========================================================================
  console.log("\n--- 6. Billing Scope, Transaction Retries & Server Model Gates ---");
  {
    // 6a. Model gates MUST be strictly under server control (ctx flags cannot unlock Neon or Astra!)
    const prevNeon = process.env.GEMINI_NEON_QUOTA_CONFIRMED;
    const prevAstra = process.env.AI_ASTRA_BENCHMARK_APPROVED;
    delete process.env.GEMINI_NEON_QUOTA_CONFIRMED;
    delete process.env.AI_ASTRA_BENCHMARK_APPROVED;

    try {
      const hoPolicy = getTaskPolicy("handover_parse", "candidate_modernized");
      const neonSpoof = validateModelForTaskPolicy(hoPolicy, "gemini-4-neon", {
        geminiNeonQuotaConfirmed: true,
      });
      check(
        neonSpoof.allowed === false,
        "Sec6-1a. Client/context geminiNeonQuotaConfirmed=true CANNOT bypass server GEMINI_NEON_QUOTA_CONFIRMED gate",
        `allowed=${neonSpoof.allowed}`
      );

      const advPolicy = getTaskPolicy("advanced_documentation", "candidate_modernized");
      const astraSpoof = validateModelForTaskPolicy(advPolicy, "gpt-6.3-astra", {
        benchmarkGateApproved: true,
      });
      check(
        astraSpoof.allowed === false,
        "Sec6-1b. Client/context benchmarkGateApproved=true CANNOT bypass server AI_ASTRA_BENCHMARK_APPROVED gate",
        `allowed=${astraSpoof.allowed}`
      );

      // Server env var DOES unlock when explicitly enabled on server
      process.env.GEMINI_NEON_QUOTA_CONFIRMED = "true";
      process.env.AI_ASTRA_BENCHMARK_APPROVED = "true";
      check(
        validateModelForTaskPolicy(hoPolicy, "gemini-4-neon").allowed === true &&
          validateModelForTaskPolicy(advPolicy, "gpt-6.3-astra").allowed === true,
        "Sec6-1c. Server env vars GEMINI_NEON_QUOTA_CONFIRMED & AI_ASTRA_BENCHMARK_APPROVED control model gates"
      );
    } finally {
      if (prevNeon === undefined) delete process.env.GEMINI_NEON_QUOTA_CONFIRMED;
      else process.env.GEMINI_NEON_QUOTA_CONFIRMED = prevNeon;
      if (prevAstra === undefined) delete process.env.AI_ASTRA_BENCHMARK_APPROVED;
      else process.env.AI_ASTRA_BENCHMARK_APPROVED = prevAstra;
    }

    // 6b. Billing receipt scope validation against authenticated request (Mocked Firestore Transaction)
    const store = new Map<string, any>();
    store.set("users/doc-auth-1", { aiCredits: 100 });
    let txAttempts = 0;

    const mockDb = {
      collection(col: string) {
        return {
          doc(id: string) {
            return { _path: `${col}/${id}` };
          },
        };
      },
      async runTransaction(fn: (tx: any) => Promise<any>) {
        // Simulate 1 optimistic-concurrency retry before commit (Firestore transaction retry semantics)
        let lastRes: any;
        for (let attempt = 0; attempt < 2; attempt++) {
          txAttempts++;
          const stagedWrites: Array<{ path: string; op: "set" | "update"; data: any }> = [];
          const tx = {
            async get(ref: { _path: string }) {
              const val = store.get(ref._path);
              return { exists: val !== undefined, data: () => (val ? { ...val } : undefined) };
            },
            set(ref: { _path: string }, data: any) {
              stagedWrites.push({ path: ref._path, op: "set", data: { ...data } });
            },
            update(ref: { _path: string }, data: any) {
              stagedWrites.push({ path: ref._path, op: "update", data: { ...data } });
            },
          };
          lastRes = await fn(tx);
          // On attempt 0, simulate Firestore ABORTED retry (do not commit stagedWrites)
          if (attempt === 0) continue;
          // On attempt 1, commit atomically
          for (const w of stagedWrites) {
            if (w.op === "set") store.set(w.path, w.data);
            else store.set(w.path, { ...(store.get(w.path) || {}), ...w.data });
          }
        }
        return lastRes;
      },
    };

    const validKey = buildBillingIdempotencyKey({
      uid: "doc-auth-1",
      workspaceId: "hosp-A",
      taskId: "case_sheet_extract",
      requestId: "req-101",
    });

    // Scope mismatch: receipt belongs to doc-other-2, request authenticated as doc-auth-1 -> MUST REJECT
    const wrongUserCharge = await chargeCreditsIdempotently(mockDb, {
      uid: "doc-auth-1",
      workspaceId: "hosp-A",
      taskId: "case_sheet_extract",
      requestId: "req-101",
      action: "case_sheet_extract",
      cost: 2,
      receipt: {
        chargeable: true,
        reason: "verified_ai_success",
        commitToken: "tok-1",
        idempotencyKey: buildBillingIdempotencyKey({
          uid: "doc-other-2",
          workspaceId: "hosp-A",
          taskId: "case_sheet_extract",
          requestId: "req-101",
        }),
        uid: "doc-other-2",
        workspaceId: "hosp-A",
        taskId: "case_sheet_extract",
        requestId: "req-101",
        committed: false,
      },
    });
    check(
      wrongUserCharge.charged === 0 && wrongUserCharge.skippedReason === "scope_mismatch" && store.get("users/doc-auth-1").aiCredits === 100,
      "Sec6-2a. Billing rejects receipt with mismatched uid / tampered idempotencyKey (scope_mismatch)",
      JSON.stringify(wrongUserCharge)
    );

    // Scope mismatch: mismatched workspaceId -> MUST REJECT
    const wrongWsCharge = await chargeCreditsIdempotently(mockDb, {
      uid: "doc-auth-1",
      workspaceId: "hosp-A",
      taskId: "case_sheet_extract",
      requestId: "req-101",
      action: "case_sheet_extract",
      cost: 2,
      receipt: {
        chargeable: true,
        reason: "verified_ai_success",
        commitToken: "tok-2",
        idempotencyKey: validKey,
        uid: "doc-auth-1",
        workspaceId: "hosp-B",
        taskId: "case_sheet_extract",
        requestId: "req-101",
        committed: false,
      },
    });
    check(
      wrongWsCharge.charged === 0 && wrongWsCharge.skippedReason === "scope_mismatch",
      "Sec6-2b. Billing rejects receipt with mismatched workspaceId (scope_mismatch)",
      JSON.stringify(wrongWsCharge)
    );

    // Valid scoped charge under mocked Firestore transaction retry -> charges strictly once (100 -> 98)
    const firstCharge = await chargeCreditsIdempotently(mockDb, {
      uid: "doc-auth-1",
      workspaceId: "hosp-A",
      taskId: "case_sheet_extract",
      requestId: "req-101",
      action: "case_sheet_extract",
      cost: 2,
      receipt: {
        chargeable: true,
        reason: "verified_ai_success",
        commitToken: "tok-3",
        idempotencyKey: validKey,
        uid: "doc-auth-1",
        workspaceId: "hosp-A",
        taskId: "case_sheet_extract",
        requestId: "req-101",
        committed: false,
      },
    });
    check(
      firstCharge.charged === 2 &&
        firstCharge.duplicate === false &&
        firstCharge.balanceAfter === 98 &&
        store.get("users/doc-auth-1").aiCredits === 98 &&
        txAttempts === 2,
      "Sec6-2c. Mocked Firestore transaction retry commits atomic single debit (100 -> 98)",
      JSON.stringify({ firstCharge, balance: store.get("users/doc-auth-1").aiCredits, txAttempts })
    );

    // Repeated successful request with same (uid, workspaceId, taskId, requestId) -> duplicate, 0 debit
    const repeatCharge = await chargeCreditsIdempotently(mockDb, {
      uid: "doc-auth-1",
      workspaceId: "hosp-A",
      taskId: "case_sheet_extract",
      requestId: "req-101",
      action: "case_sheet_extract",
      cost: 2,
      receipt: {
        chargeable: true,
        reason: "verified_ai_success",
        commitToken: "tok-3-retry",
        idempotencyKey: validKey,
        uid: "doc-auth-1",
        workspaceId: "hosp-A",
        taskId: "case_sheet_extract",
        requestId: "req-101",
        committed: false,
      },
    });
    check(
      repeatCharge.charged === 0 &&
        repeatCharge.duplicate === true &&
        repeatCharge.balanceAfter === 98 &&
        store.get("users/doc-auth-1").aiCredits === 98,
      "Sec6-2d. Repeated request with same scoped identity returns duplicate=true with 0 additional debit",
      JSON.stringify(repeatCharge)
    );
  }

  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) {
    console.error("Failed checks:\n - " + failures.join("\n - "));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
