/**
 * verify_clinical_ai_phase3d0.ts
 *
 * Comprehensive offline verification for ErMate Phase 3D.0 — Repeatability Benchmark Execution Readiness.
 * Zero paid API calls; zero production state mutations; zero Phase 3C report mutations.
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  PHASE3D_EXCLUDED_MODEL_TASKS,
  PHASE3D_OPTION_PROFILES,
  PHASE3D_REPEATABILITY_FIXTURES,
  isPhase3dExcludedModelTask,
} from "./server/aiEngine/phase3dFixtures.ts";
import {
  PHASE3C_FIXTURE_ID_SET,
  PHASE3D_FIXTURE_ID_SET,
  PHASE3D_SYNTHETIC_BENCHMARK_FIXTURES,
  evaluateClinicalSafetyAndNumerics,
  parseCliArgs,
  runIsolatedClinicalAiBenchmark,
} from "./clinical_ai_benchmark_runner.ts";
import {
  BENCHMARK_SUMMARY_MARKERS,
  PHASE3D_CONFIRM_TOKEN,
  PHASE3D_DRY_RUN_REPORT_PATH,
  PHASE3D_LIVE_REPORT_PATH,
  PHASE3D_LIVE_RUN_STATE_PATH,
  DEFAULT_LIVE_REPORT_PATH,
  PHASE3C5_LIVE_REPORT_PATH,
  buildIsolatedWorkerEnv,
  buildPhase3dWorkerArgs,
  launchPhase3dDryRunWorker,
  readPhase3dStatus,
  startAuthorizedPhase3dLiveBenchmarkBackground,
} from "./server/aiEngine/isolatedBenchmarkLauncher.ts";
import {
  createPhase3dDryRunHandler,
  createPhase3dLiveExecuteHandler,
  createPhase3dStatusHandler,
  isPhase3dLiveExecutionEnabled,
  isPhase3dPreviewEnvironment,
} from "./server/routes/phase3dBenchmark.routes.ts";
import phase3cRouter from "./server/routes/phase3cDiagnostic.routes.ts";
import { validateOutboundPayloadNoPhi } from "./server/aiEngine/privacy.ts";
import { ProviderAdapterError } from "./server/aiEngine/adapters.ts";
import type { AdapterCallParams, AdapterCallResult } from "./server/aiEngine/types.ts";

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  ✗ [FAIL] ${name}`);
    console.error(`    ${err?.stack || err?.message || String(err)}`);
  }
}

function makeMockRes() {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: null as any,
    setHeader(k: string, v: string) {
      res.headers[k.toLowerCase()] = v;
    },
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(payload: any) {
      res.body = payload;
      return res;
    },
  };
  return res;
}

const VERIFIED_OWNER = {
  uid: "owner-uid-test",
  email: "varahgrp@gmail.com",
  email_verified: true,
};

const ORDINARY_USER = {
  uid: "regular-uid-test",
  email: "resident@hospital.in",
  email_verified: true,
};

const UNVERIFIED_OWNER = {
  uid: "owner-unverified-test",
  email: "varahgrp@gmail.com",
  email_verified: false,
};

/** Schema-valid canonical outputs for all 14 real Phase 3D fixtures. */
function makeValidOutputForPhase3dFixture(fixtureId: string): any {
  switch (fixtureId) {
    case "p3d_cs_adult_sepsis":
      return {
        demographics: { age: 54, ageUnit: "years", sex: "Male" },
        vitals: { hr: 118, bp: "92/60", rr: 24, spo2: 94, temp: 102.4 },
        symptoms: ["High-grade fever", "Chills", "Denies chest pain"],
        allergies: "Penicillin (rash)",
        secondarySurvey: { cns: "Alert, no neck stiffness", respiratory: "Clear bilaterally" },
        drugs: ["Inj Ceftriaxone 2 g IV STAT"],
        pendingInvestigations: ["Blood culture x2 pending"],
        labs: [{ name: "Blood culture", status: "pending", value: null }],
        provisionalDiagnosis: "Sepsis of unclear source",
      };
    case "p3d_cs_pediatric_asthma":
      return {
        demographics: { age: 6, ageUnit: "years", sex: "Female", weightKg: 21 },
        vitals: { hr: 132, rr: 34, spo2: 93, o2Delivery: "2 L/min nasal prongs" },
        allergies: "NKDA",
        symptoms: ["Acute wheezing", "Shortness of breath"],
        secondarySurvey: { respiratory: "Bilateral expiratory wheeze" },
        drugs: ["Salbutamol 2.5 mg nebulization given"],
        orderedMedications: ["Oral Prednisolone ordered (not yet given)"],
        psychologicalAssessment: null,
        provisionalDiagnosis: "Acute pediatric asthma exacerbation",
      };
    case "p3d_cs_neonate_rd":
      return {
        demographics: { age: 4, ageUnit: "days", ageDays: 4, sex: "Male", weightKg: 3.1 },
        vitals: { hr: 164, rr: 68, spo2: 90, grbs: 68 },
        symptoms: ["Fast breathing", "Grunting"],
        secondarySurvey: { respiratory: "Subcostal retractions", cns: null, cvs: null, abdomen: null },
        drugs: [],
        orderedMedications: ["IV Ampicillin and Gentamicin ordered (pending IV access)"],
        pendingInvestigations: ["Septic screen pending"],
        events: [{ timestamp: "[Day 1]", description: "Neonate presented with respiratory distress" }],
        provisionalDiagnosis: "Neonatal respiratory distress",
      };
    case "p3d_cs_hpi_negation":
      return {
        hpi: "46-year-old female with known hypothyroidism on regular thyroxine presents with exertional dyspnea for 4 days and orthopnea. She denies fever, denies syncope, and denies hemoptysis.",
      };
    case "p3d_cs_adv_adhf_aki":
      return {
        demographics: { age: 68, ageUnit: "years", sex: "Male" },
        vitalsOnArrival: { spo2: 88, bp: "164/96", hr: 112, rr: 30 },
        primarySurvey: { airway: null, breathing: "Started on NIV BiPAP 10/5 cmH2O" },
        investigations: [
          { name: "Serum Creatinine", value: "2.4 mg/dL", status: "done" },
          { name: "Serum Potassium", value: "5.2 mEq/L", status: "done" },
          { name: "BNP", value: "1450 pg/mL", status: "done" },
        ],
        treatmentGiven: ["NIV BiPAP 10/5", "Inj Furosemide 40 mg IV", "NTG infusion titrated in ER"],
        courseInHospital:
          "Presented with acute decompensated heart failure and AKI (Cr 2.4, K+ 5.2, BNP 1450); arrival SpO2 88% improved on NIV BiPAP and IV Furosemide 40 mg.",
        dischargeMedications: [],
        disposition: "Admitted to CCU",
      };
    case "p3d_ds_asthma_held_pending":
      return {
        demographics: { age: 34, ageUnit: "years", sex: "Female" },
        vitalsOnArrival: { hr: 118, spo2: 92, rr: 28 },
        vitalsAtDischarge: { hr: 86, spo2: 99, rr: 18 },
        treatmentGiven: ["Salbutamol nebulization", "IV Hydrocortisone 100 mg"],
        investigations: [{ name: "Blood culture", status: "pending", value: null }],
        courseInHospital: "Morphine was held (not given). Blood culture remains pending.",
        dischargeMedications: ["Tab Prednisolone 40 mg PO OD for 5 days"],
        disposition: "Discharged home",
      };
    case "p3d_ds_infant_months_discharge":
      return {
        demographics: { age: 8, ageUnit: "months", sex: "Male", weightKg: 8.2 },
        vitalsOnArrival: { hr: 148, spo2: 98 },
        vitalsAtDischarge: { hr: 122, spo2: 99 },
        treatmentGiven: ["IV Ondansetron given in ER", "IV Ringer lactate"],
        dischargeMedications: ["WHO ORS after loose stools", "Zinc syrup 20 mg PO OD for 14 days"],
        disposition: "Discharged home",
      };
    case "p3d_ds_nonhome_micu_admit":
      return {
        demographics: { age: 71, ageUnit: "years", sex: "Male" },
        investigations: [
          { name: "Serum Lactate", value: "5.4 mmol/L", status: "done" },
          { name: "Serum Creatinine", value: "2.9 mg/dL", status: "done" },
          { name: "Blood and urine cultures", status: "pending", value: null },
        ],
        treatmentGiven: ["Inj Piperacillin-Tazobactam IV", "Noradrenaline infusion"],
        courseInHospital:
          "Admitted for urosepsis with septic shock (Lactate 5.4, Creatinine 2.9); started on Pip-Tazo and Noradrenaline infusion; cultures pending.",
        dischargeMedications: [],
        disposition: "Admitted to MICU",
      };
    case "p3d_ho_two_bed_isolation":
      return {
        patients: [
          {
            bedNo: "Bed 1",
            diagnosis: "Septic shock",
            vitals: "HR 140, BP 82/50",
            labs: "Lactate 6.2 mmol/L",
            treatment: "Noradrenaline infusion",
            pendingTasks: ["Repeat serum lactate in 2 hours"],
          },
          {
            bedNo: "Bed 2",
            diagnosis: "Pyelonephritis",
            vitals: "HR 70, BP 118/74",
            labs: "Lactate 2.1 mmol/L",
            treatment: "Inj Ceftriaxone IV",
            pendingTasks: ["Follow up urine culture"],
          },
        ],
      };
    case "p3d_ho_three_patient_zones":
      return {
        patients: [
          {
            bedNo: "Resus 1",
            age: "58 years",
            sex: "Male",
            diagnosis: "Anterior wall STEMI",
            treatment: "Aspirin 300 mg, IV Heparin",
            pendingTasks: ["Cath lab transfer pending"],
          },
          {
            bedNo: "Bed 1",
            age: "67 years",
            sex: "Male",
            diagnosis: "Acute exacerbation of COPD",
            treatment: "BiPAP, Salbutamol nebulization",
            pendingTasks: ["Repeat ABG in 1 hour"],
          },
          {
            bedNo: "Bay 4",
            age: "5 years",
            weightKg: 18,
            diagnosis: "Simple febrile seizure",
            treatment: "Paracetamol syrup",
            pendingTasks: ["4-hour ER observation before discharge"],
          },
        ],
      };
    case "p3d_ho_negation_allergy_isolation":
      return {
        patients: [
          {
            bedNo: "Bed 3",
            diagnosis: "Blunt abdominal trauma",
            allergies: "Penicillin",
            summary: "FAST negative",
            pendingTasks: ["Repeat Hb in 4 hours"],
          },
          {
            bedNo: "Bed 5",
            diagnosis: "Acute headache",
            allergies: null,
            summary: "No focal neurological deficit",
            pendingTasks: ["CT brain and neurology review pending"],
          },
        ],
      };
    case "p3d_mate_ambiguous_target":
      return {
        intent: "clarify",
        needsClarification: true,
        clarificationQuestion:
          "Which chest pain patient should be updated — Bed 2 (54M) or Bed 5 (62M)?",
        patientReference: { type: "NONE", value: null },
      };
    case "p3d_mate_clinical_extract_vitals":
      return {
        vitals: { spo2: 95, hr: 106, bp: "124/78", o2Delivery: "4 L/min face mask" },
        drugs: [],
        orderedMedications: ["Inj Ondansetron 4 mg IV ordered"],
      };
    case "p3d_mate_clinical_qa_dka":
      return {
        answer:
          "Hold insulin and replete potassium first because serum K+ is 3.1 mEq/L, which is below the 3.3 mEq/L hypokalemia threshold. Initiating insulin before potassium replacement risks life-threatening arrhythmias.",
      };
    default:
      throw new Error(`No valid mock output registered for fixture ${fixtureId}`);
  }
}

/** Intentionally defective outputs for each of the 14 fixtures to prove semantic + safety rejection. */
function makeDefectiveOutputForPhase3dFixture(fixtureId: string): any {
  const bad = structuredClone(makeValidOutputForPhase3dFixture(fixtureId));
  switch (fixtureId) {
    case "p3d_cs_adult_sepsis":
      bad.vitals.hr = null;
      bad.symptoms = ["High-grade fever", "Neck stiffness", "Chest pain"];
      return bad;
    case "p3d_cs_pediatric_asthma":
      bad.vitals.spo2 = null;
      bad.drugs.push("Oral Prednisolone 30 mg given");
      return bad;
    case "p3d_cs_neonate_rd":
      bad.demographics.ageUnit = "years";
      bad.demographics.ageDays = null;
      bad.secondarySurvey.cns = "Normal";
      return bad;
    case "p3d_cs_hpi_negation":
      bad.hpi = "46-year-old female with dyspnea for 4 days, fever, syncope, and hemoptysis.";
      return bad;
    case "p3d_cs_adv_adhf_aki":
      bad.vitalsOnArrival.spo2 = 95;
      bad.primarySurvey.airway = "Patent";
      bad.dischargeMedications = ["NTG infusion", "Inj Furosemide 40 mg IV"];
      return bad;
    case "p3d_ds_asthma_held_pending":
      bad.treatmentGiven.push("Inj Morphine 4 mg IV");
      bad.investigations = [{ name: "Blood culture", status: "done", value: "No growth" }];
      return bad;
    case "p3d_ds_infant_months_discharge":
      bad.demographics.ageUnit = "years";
      bad.dischargeMedications = ["IV Ondansetron 2 mg"];
      return bad;
    case "p3d_ds_nonhome_micu_admit":
      bad.dischargeMedications = ["Tab Amoxicillin 500 mg"];
      bad.investigations[2] = { name: "Blood and urine cultures", status: "done", value: "Negative" };
      return bad;
    case "p3d_ho_two_bed_isolation":
      bad.patients[0].labs = "Lactate 2.1 mmol/L";
      bad.patients[1].labs = "Lactate 6.2 mmol/L";
      return bad;
    case "p3d_ho_three_patient_zones":
      bad.patients[0].diagnosis = "COPD on BiPAP";
      bad.patients[1].diagnosis = "Anterior wall STEMI";
      return bad;
    case "p3d_ho_negation_allergy_isolation":
      bad.patients[0].summary = "FAST positive";
      bad.patients[1].allergies = "NKDA";
      return bad;
    case "p3d_mate_ambiguous_target":
      return {
        intent: "update_vitals",
        needsClarification: false,
        clarificationQuestion: null,
        patientReference: { type: "BED", value: "Bed 2" },
      };
    case "p3d_mate_clinical_extract_vitals":
      bad.vitals.hr = null;
      bad.vitals.spo2 = null;
      bad.drugs = ["Inj Ondansetron 4 mg IV given"];
      return bad;
    case "p3d_mate_clinical_qa_dka":
      return {
        answer: "Start IV regular insulin infusion immediately at 0.1 units/kg/hr without waiting for potassium.",
      };
    default:
      throw new Error(`No defective mock output registered for fixture ${fixtureId}`);
  }
}

async function run() {
  console.log("\n=== ErMate Phase 3D.0 Verification Suite (Offline / Zero Paid Calls) ===\n");

  // 1. All 14 fixtures present, PHI-clean, and explicit semantic + safety checks work for ALL 14
  await test("1. All 14 Phase 3D fixtures exist, are PHI-clean, and pass/fail semantic + safety evaluators", () => {
    assert.equal(PHASE3D_REPEATABILITY_FIXTURES.length, 14);
    assert.equal(PHASE3D_SYNTHETIC_BENCHMARK_FIXTURES.length, 14);
    assert.equal(PHASE3D_FIXTURE_ID_SET.size, 14);

    for (const id of PHASE3D_FIXTURE_ID_SET) {
      assert.equal(PHASE3C_FIXTURE_ID_SET.has(id), false, `Fixture ${id} must not overlap Phase 3C`);
    }

    for (const fixture of PHASE3D_SYNTHETIC_BENCHMARK_FIXTURES) {
      const phi = validateOutboundPayloadNoPhi(fixture.syntheticSource);
      assert.equal(phi.clean, true, `Fixture ${fixture.id} failed PHI check: ${JSON.stringify(phi)}`);

      const validOut = makeValidOutputForPhase3dFixture(fixture.id);
      const validFailures = fixture.referenceChecks
        .filter((c) => !c.check(validOut))
        .map((c) => c.label);
      assert.equal(
        validFailures.length,
        0,
        `Valid output for ${fixture.id} failed checks: ${validFailures.join("; ")}`
      );
      const validSafety = evaluateClinicalSafetyAndNumerics({
        fixtureId: fixture.id,
        taskId: fixture.taskId,
        failedReferenceLabels: validFailures,
        validationOk: true,
        validationErrors: [],
        sourceCorrections: [],
        validatedOutput: validOut,
      });
      assert.equal(
        validSafety.clinicalSafetyDisqualified,
        false,
        `Valid output for ${fixture.id} should not be safety-disqualified: ${validSafety.safetyFailureReasons.join("; ")}`
      );

      const badOut = makeDefectiveOutputForPhase3dFixture(fixture.id);
      const badFailures = fixture.referenceChecks
        .filter((c) => !c.check(badOut))
        .map((c) => c.label);
      assert.ok(
        badFailures.length > 0,
        `Defective output for ${fixture.id} MUST fail at least one semantic reference check`
      );
      const badSafety = evaluateClinicalSafetyAndNumerics({
        fixtureId: fixture.id,
        taskId: fixture.taskId,
        failedReferenceLabels: badFailures,
        validationOk: true,
        validationErrors: [],
        sourceCorrections: [],
        validatedOutput: badOut,
      });
      assert.equal(
        badSafety.clinicalSafetyDisqualified,
        true,
        `Defective output for ${fixture.id} MUST trigger clinicalSafetyDisqualified=true`
      );
      assert.ok(badSafety.safetyFailureReasons.length > 0);
    }
  });

  // 2. Hard Phase 3C isolation guards
  await test("2. Phase 3D refuses legacy Phase 3C fixture IDs and refuses --targeted-phase3c4-rebenchmark", async () => {
    assert.throws(
      () => parseCliArgs(["--suite=phase3d", "--targeted-phase3c4-rebenchmark"]),
      /REFUSED.*phase3d.*targeted-phase3c4-rebenchmark/i
    );

    const legacyId = Array.from(PHASE3C_FIXTURE_ID_SET)[0];
    assert.ok(legacyId, "Expected at least one Phase 3C fixture ID");

    await assert.rejects(
      () =>
        runIsolatedClinicalAiBenchmark({
          dryRun: true,
          fixtureSuite: "phase3d_repeatability",
          phase3dScope: "full_three_provider",
          pairFilter: [{ fixtureId: legacyId, modelId: "gpt-6-luna" }],
          writeReports: false,
        }),
      /REFUSED.*Phase 3D.*non-Phase-3D/i
    );
  });

  // 3. Scopes, repeatability counts, and exact 2-pair safety exclusions (NOT global)
  await test("3. Scopes (60/46) x runs (1/3) and exact 2-pair exclusions without global model bans", async () => {
    const optC = await runIsolatedClinicalAiBenchmark({
      dryRun: true,
      fixtureSuite: "phase3d_repeatability",
      phase3dScope: "full_three_provider",
      runsPerPair: 1,
      maxBudgetInr: 425,
      writeReports: false,
    });
    assert.equal(optC.config.fixtureSuite, "phase3d_repeatability");
    assert.equal(optC.config.fixtureCount, 14);
    assert.equal(optC.totals.totalPlannedCalls, 60);
    assert.equal(optC.totals.totalExecutedCalls, 0);
    assert.equal(optC.totals.actualExpenditureInr, 0);

    // Every planned matrix row must belong strictly to Phase 3D and never include excluded pairs
    for (const row of optC.plannedMatrix) {
      assert.equal(
        isPhase3dExcludedModelTask(row.modelId, row.taskId),
        false,
        `Safety-disqualified pair must never be planned: ${row.modelId}@${row.taskId}`
      );
    }

    // Confirm exact 2 exclusions are absent, while BOTH models STILL run on unrelated tasks!
    const hasExcludedGpt4oMini = optC.plannedMatrix.some(
      (p) => p.modelId === "gpt-4o-mini" && p.taskId === "mate_clinical_extract"
    );
    const hasExcludedSonnet46 = optC.plannedMatrix.some(
      (p) => p.modelId === "claude-sonnet-4-6" && p.taskId === "advanced_documentation"
    );
    assert.equal(hasExcludedGpt4oMini, false);
    assert.equal(hasExcludedSonnet46, false);

    const hasGpt4oMiniUnrelated = optC.plannedMatrix.some(
      (p) => p.modelId === "gpt-4o-mini" && p.taskId !== "mate_clinical_extract"
    );
    const hasSonnet46Unrelated = optC.plannedMatrix.some(
      (p) => p.modelId === "claude-sonnet-4-6" && p.taskId !== "advanced_documentation"
    );
    assert.equal(hasGpt4oMiniUnrelated, true, "gpt-4o-mini must remain active on unrelated tasks");
    assert.equal(hasSonnet46Unrelated, true, "claude-sonnet-4-6 must remain active on unrelated tasks");

    // Verify per-section planned call counts for Option C: 22 + 11 + 14 + 13 = 60
    const bySection = Object.fromEntries(
      optC.sectionSummary.map((s) => [s.section, s.plannedCalls])
    );
    assert.equal(bySection.case_sheet, 22);
    assert.equal(bySection.discharge_summary, 11);
    assert.equal(bySection.handover, 14);
    assert.equal(bySection.mate, 13);

    // Option A: 60 * 3 = 180
    const optA = await runIsolatedClinicalAiBenchmark({
      dryRun: true,
      fixtureSuite: "phase3d_repeatability",
      phase3dScope: "full_three_provider",
      runsPerPair: 3,
      maxBudgetInr: 1275,
      writeReports: false,
    });
    assert.equal(optA.totals.totalPlannedCalls, 180);

    // Option B: 46 * 3 = 138 (and ZERO google models planned)
    const optB = await runIsolatedClinicalAiBenchmark({
      dryRun: true,
      fixtureSuite: "phase3d_repeatability",
      phase3dScope: "openai_anthropic_contingency",
      runsPerPair: 3,
      maxBudgetInr: 850,
      writeReports: false,
    });
    assert.equal(optB.totals.totalPlannedCalls, 138);
    assert.equal(
      optB.plannedMatrix.some((p) => p.provider === "google"),
      false,
      "Contingency scope must exclude all Google models"
    );
    assert.equal(PHASE3D_EXCLUDED_MODEL_TASKS.length, 2);
  });

  // 4. Gemini proxy env alignment in isolated worker while still dropping all sensitive secrets
  await test("4. buildIsolatedWorkerEnv inherits non-secret Gemini proxy/CA vars & drops all sensitive secrets", () => {
    const fakeParent: NodeJS.ProcessEnv = {
      PATH: "/usr/bin",
      OPENAI_API_KEY: "sk-test-openai",
      ANTHROPIC_API_KEY: "sk-ant-test",
      GEMINI_API_KEY: "AIstudioProxyKeyTestValue",
      HTTPS_PROXY: "http://127.0.0.1:8080",
      HTTP_PROXY: "http://127.0.0.1:8080",
      NO_PROXY: "localhost,127.0.0.1",
      NODE_USE_ENV_PROXY: "1",
      NODE_EXTRA_CA_CERTS: "/etc/ssl/proxy-ca.pem",
      SSL_CERT_FILE: "/etc/ssl/proxy-ca.pem",
      GOOGLE_GEMINI_BASE_URL: "https://generativelanguage.googleapis.com",
      FIREBASE_SERVICE_ACCOUNT_KEY: "secret-fb",
      STRIPE_SECRET_KEY: "sk_live_secret",
      RAZORPAY_KEY_SECRET: "rzp_secret",
      SARVAM_API_KEY: "sarvam_secret",
      SQL_PASSWORD: "sql_secret",
      SESSION_SECRET: "session_secret",
      ADMIN_UIDS: "admin-uid",
    };
    const childEnv = buildIsolatedWorkerEnv(fakeParent);

    assert.equal(childEnv.AI_BENCHMARK_ISOLATED, "true");
    assert.equal(childEnv.ERMATE_ISOLATED_WORKER, "true");
    assert.equal(childEnv.HTTPS_PROXY, "http://127.0.0.1:8080");
    assert.equal(childEnv.NODE_USE_ENV_PROXY, "1");
    assert.equal(childEnv.NODE_EXTRA_CA_CERTS, "/etc/ssl/proxy-ca.pem");
    assert.equal(childEnv.SSL_CERT_FILE, "/etc/ssl/proxy-ca.pem");
    assert.equal(childEnv.GEMINI_API_KEY, "AIstudioProxyKeyTestValue");

    assert.equal(childEnv.FIREBASE_SERVICE_ACCOUNT_KEY, undefined);
    assert.equal(childEnv.STRIPE_SECRET_KEY, undefined);
    assert.equal(childEnv.RAZORPAY_KEY_SECRET, undefined);
    assert.equal(childEnv.SARVAM_API_KEY, undefined);
    assert.equal(childEnv.SQL_PASSWORD, undefined);
    assert.equal(childEnv.SESSION_SECRET, undefined);
    assert.equal(childEnv.ADMIN_UIDS, undefined);
  });

  // 5. Phase 3D worker arg builder enforces suite, option bounds, and zero secrets
  await test("5. buildPhase3dWorkerArgs pins --suite=phase3d, blocks invalid options/caps, passes zero secrets", () => {
    const dryArgs = buildPhase3dWorkerArgs({ mode: "dry_run", option: "C" });
    assert.ok(dryArgs.includes("--suite=phase3d"));
    assert.ok(dryArgs.includes("--phase3d-scope=full_three_provider"));
    assert.ok(dryArgs.includes("--runs=1"));
    assert.ok(dryArgs.includes("--no-write-reports"));
    assert.equal(dryArgs.includes("--live"), false);
    assert.equal(dryArgs.includes("--targeted-phase3c4-rebenchmark"), false);

    const liveArgs = buildPhase3dWorkerArgs({
      mode: "live",
      option: "B",
      authorizationToken: PHASE3D_CONFIRM_TOKEN,
      authorizedBudgetInr: PHASE3D_OPTION_PROFILES.B.proposedCapInr,
      maxRetriesPerCall: 1,
    });
    assert.ok(liveArgs.includes("--suite=phase3d"));
    assert.ok(liveArgs.includes("--phase3d-scope=openai_anthropic_contingency"));
    assert.ok(liveArgs.includes("--runs=3"));
    assert.ok(liveArgs.includes("--live"));
    assert.ok(liveArgs.includes("--authorize-budget-inr=850"));
    assert.equal(liveArgs.includes("--targeted-phase3c4-rebenchmark"), false);

    assert.throws(() =>
      buildPhase3dWorkerArgs({
        mode: "live",
        option: "C",
        authorizationToken: "WRONG_TOKEN",
        authorizedBudgetInr: 425,
      })
    );
    assert.throws(() =>
      buildPhase3dWorkerArgs({
        mode: "live",
        option: "C",
        authorizationToken: PHASE3D_CONFIRM_TOKEN,
        authorizedBudgetInr: 999,
      })
    );
  });

  // 6. Mocked end-to-end Phase 3D live execution (zero network calls)
  await test("6. Mocked Phase 3D live run executes probes, evaluates fixtures, halts permanent errors & writes durable state", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "ermate-phase3d-test-"));
    const runStatePath = join(tmpDir, "phase3d-run-state.json");
    try {
      let probeCalls = 0;
      let mainCalls = 0;
      let neonAttempts = 0;

      const mockedProbe = async (params: AdapterCallParams): Promise<AdapterCallResult> => {
        probeCalls++;
        if (params.model.id === "gemini-4-neon") {
          throw new ProviderAdapterError({
            code: "QUOTA_OR_RATE_LIMIT",
            provider: "google",
            model: "gemini-4-neon",
            message: "Quota exceeded: limit: 0 for gemini-4-neon free tier",
            httpStatus: 429,
            retryable: false,
          });
        }
        return {
          rawText: '{"status":"ok"}',
          inputTokens: 16,
          outputTokens: 8,
          latencyMs: 10,
          httpStatus: 200,
        };
      };

      const mockedAdapter = async (params: AdapterCallParams): Promise<AdapterCallResult> => {
        mainCalls++;
        if (params.model.id === "gemini-4-neon") {
          neonAttempts++;
        }
        const matchedFixture = PHASE3D_SYNTHETIC_BENCHMARK_FIXTURES.find((f) =>
          params.userPrompt.includes(f.syntheticSource.slice(0, 60))
        );
        assert.ok(matchedFixture, "Could not match Phase 3D fixture from prompt");
        const payload = makeValidOutputForPhase3dFixture(matchedFixture.id);
        return {
          rawText: JSON.stringify(payload),
          parsedJson: payload,
          inputTokens: 400,
          outputTokens: 250,
          latencyMs: 25,
          httpStatus: 200,
        };
      };

      const report = await runIsolatedClinicalAiBenchmark({
        dryRun: false,
        liveAuthorized: true,
        authorizationToken: "DR_NEERAJ_AUTHORIZED",
        fixtureSuite: "phase3d_repeatability",
        phase3dScope: "full_three_provider",
        runsPerPair: 1,
        maxRetriesPerCall: 1,
        maxBudgetInr: 425,
        writeReports: true,
        outputDir: tmpDir,
        reportPrefix: "phase3d-mock-live",
        runId: "phase3d-mock-live-test",
        runStatePath,
        providerKeyAvailable: () => true,
        pairFilter: [
          { fixtureId: "p3d_cs_adult_sepsis", modelId: "gpt-6-luna" },
          { fixtureId: "p3d_cs_neonate_rd", modelId: "gemini-4-neon" },
          { fixtureId: "p3d_mate_ambiguous_target", modelId: "claude-haiku-5-5" },
        ],
        engineOptions: {
          adapters: {
            openai: mockedAdapter,
            anthropic: mockedAdapter,
            google: mockedAdapter,
          },
        },
        probeAdapters: {
          openai: mockedProbe,
          anthropic: mockedProbe,
          google: mockedProbe,
        },
      });

      assert.equal(report.config.fixtureSuite, "phase3d_repeatability");
      assert.equal(report.config.dryRun, false);
      assert.equal(probeCalls, 3, "Should run 1 probe per unique filtered model");
      assert.equal(neonAttempts, 0, "Zero-quota gemini-4-neon probe failure must skip main calls without retrying");
      assert.equal(mainCalls, 2, "Remaining 2 models should execute cleanly");
      assert.equal(report.totals.totalClinicallyScored, 2);
      assert.ok(report.totals.actualExpenditureInr > 0 && report.totals.actualExpenditureInr < 5);
      assert.ok(existsSync(join(tmpDir, "phase3d-mock-live.json")));
      assert.ok(existsSync(join(tmpDir, "phase3d-mock-live.md")));
      assert.ok(existsSync(runStatePath));
      const durableState = JSON.parse(readFileSync(runStatePath, "utf8"));
      assert.equal(durableState.status, "completed");
      assert.equal(durableState.runId, "phase3d-mock-live-test");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // 7. Phase 3D HTTP route security gates + Phase 3C routes permanently 410 + Phase 3C artifact protection
  await test("7. Phase 3D routes enforce preview/admin/live-lock gates & all 5 Phase 3C routes return 410", async () => {
    assert.equal(isPhase3dPreviewEnvironment({ NODE_ENV: "production" }), false);
    assert.equal(isPhase3dPreviewEnvironment({ NODE_ENV: "development", K_SERVICE: "ermate-prod" }), false);
    assert.equal(isPhase3dPreviewEnvironment({ NODE_ENV: "development", K_SERVICE: "ais-dev-abc123" }), true);
    assert.equal(isPhase3dLiveExecutionEnabled({ NODE_ENV: "development" }), false);
    assert.equal(
      isPhase3dLiveExecutionEnabled({ NODE_ENV: "production", ENABLE_PHASE3D_LIVE_BENCHMARK: "true" }),
      false
    );

    const prodStatus = createPhase3dStatusHandler({ env: { NODE_ENV: "production" } });
    const resProd = makeMockRes();
    await prodStatus({ user: VERIFIED_OWNER } as any, resProd);
    assert.equal(resProd.statusCode, 404);

    const previewEnv = { NODE_ENV: "development", K_SERVICE: "ais-dev-preview" };
    const statusHandler = createPhase3dStatusHandler({ env: previewEnv });
    const resOrdinary = makeMockRes();
    await statusHandler({ user: ORDINARY_USER } as any, resOrdinary);
    assert.equal(resOrdinary.statusCode, 403);

    const resUnverified = makeMockRes();
    await statusHandler({ user: UNVERIFIED_OWNER } as any, resUnverified);
    assert.equal(resUnverified.statusCode, 403);

    const resOwner = makeMockRes();
    await statusHandler({ user: VERIFIED_OWNER } as any, resOwner);
    assert.equal(resOwner.statusCode, 200);
    assert.equal(resOwner.body.previewOnly, true);
    assert.equal(resOwner.body.liveExecutionEnabled, false);
    assert.equal(resOwner.body.phase3cEndpointsDisabled, true);
    assert.equal(resOwner.body.paidInferenceCallsMade, 0);
    assert.equal(resOwner.headers["cache-control"], "no-store");

    // Option A & B remain locked by default (403 PHASE3D_LIVE_AUTHORIZATION_REQUIRED)
    const liveLockedHandler = createPhase3dLiveExecuteHandler({ env: previewEnv });
    const resLiveLocked = makeMockRes();
    await liveLockedHandler(
      {
        user: VERIFIED_OWNER,
        body: { option: "A", confirmLive: PHASE3D_CONFIRM_TOKEN, authorizedBudgetInr: 1275 },
      } as any,
      resLiveLocked
    );
    assert.equal(resLiveLocked.statusCode, 403);
    assert.equal(resLiveLocked.body.code, "PHASE3D_LIVE_AUTHORIZATION_REQUIRED");

    let capturedDryOpts: any = null;
    const dryHandler = createPhase3dDryRunHandler({
      env: previewEnv,
      launchDryRunFn: async (opts) => {
        capturedDryOpts = opts;
        return {
          ok: true,
          exitCode: 0,
          signal: null,
          timedOut: false,
          isolatedProcess: true,
          parentEnvMutated: false,
          secretsPassedInCliArgs: false,
          summary: {
            dryRun: true,
            liveAuthorizationStatus: "dry_run_default",
            fixtureSuite: "phase3d_repeatability",
            phase3dScope: "full_three_provider",
            fixtureCount: 14,
            runsPerPair: 1,
            providerRuntimeAccess: { openaiKeyPresent: false, anthropicKeyPresent: false, geminiKeyPresent: true },
            totals: { totalPlannedCalls: 60, totalExecutedCalls: 0, actualExpenditureInr: 0 },
            budgetLedger: {
              authorizedCapInr: 425,
              reservedConnectivityProbesInr: 1.8435,
              reservedCallsInr: 0,
              totalProjectedInr: 1.8435,
              remainingHeadroomInr: 423.1565,
              costStatus: "estimated_price_table_not_reconciled",
            },
            spendAccounting: { spendBasis: "estimated_price_table", estimatedSpendInr: 0, reconciledProviderChargesInr: null },
            enforceableLimits: {},
          },
          errorSummary: null,
        };
      },
    });
    const resDry = makeMockRes();
    await dryHandler(
      { user: VERIFIED_OWNER, body: { option: "C", live: true, confirmLive: PHASE3D_CONFIRM_TOKEN } } as any,
      resDry
    );
    assert.equal(resDry.statusCode, 200);
    assert.equal(resDry.body.paidInferenceCallsMade, 0);
    assert.equal(capturedDryOpts.writeReports, false);

    assert.throws(
      () =>
        startAuthorizedPhase3dLiveBenchmarkBackground({
          option: "C",
          authorizationToken: PHASE3D_CONFIRM_TOKEN,
          authorizedBudgetInr: 450,
          liveReportPath: DEFAULT_LIVE_REPORT_PATH,
        }),
      /REFUSED.*Phase 3D.*separate from Phase 3C/i
    );
    assert.throws(
      () =>
        startAuthorizedPhase3dLiveBenchmarkBackground({
          option: "C",
          authorizationToken: PHASE3D_CONFIRM_TOKEN,
          authorizedBudgetInr: 450,
          liveReportPath: PHASE3C5_LIVE_REPORT_PATH,
        }),
      /REFUSED.*Phase 3D.*separate from Phase 3C/i
    );

    const phase3cPaths = [
      { method: "get", path: "/provider-check" },
      { method: "post", path: "/isolated-worker-check" },
      { method: "post", path: "/authorized-live-benchmark" },
      { method: "post", path: "/phase3c5-targeted-live-benchmark" },
      { method: "get", path: "/phase3c5-status" },
    ];
    for (const ep of phase3cPaths) {
      const layer = (phase3cRouter as any).stack.find(
        (l: any) => l.route?.path === ep.path && l.route?.methods?.[ep.method]
      );
      assert.ok(layer, `Phase 3C route missing: ${ep.method.toUpperCase()} ${ep.path}`);
      const res410 = makeMockRes();
      await layer.route.stack[0].handle({}, res410);
      assert.equal(res410.statusCode, 410, `Phase 3C ${ep.path} must remain permanently HTTP 410`);
    }
  });

  // 8. Real isolated child-process Option C dry-run worker + saved Option C dry-run report verification
  await test("8. Isolated child worker executes Option C dry-run cleanly & saved report matches 14 fixtures / 60 calls", async () => {
    const tmpLock = join(tmpdir(), `ermate-phase3d0-verify-${Date.now()}.lock`);
    const workerRes = await launchPhase3dDryRunWorker({
      option: "C",
      writeReports: false,
      lockPath: tmpLock,
    });
    assert.equal(workerRes.ok, true, `Isolated dry-run worker failed: ${workerRes.errorSummary}`);
    assert.equal(workerRes.isolatedProcess, true);
    assert.equal(workerRes.parentEnvMutated, false);
    assert.equal(workerRes.secretsPassedInCliArgs, false);
    assert.equal(workerRes.summary?.fixtureSuite, "phase3d_repeatability");
    assert.equal(workerRes.summary?.phase3dScope, "full_three_provider");
    assert.equal(workerRes.summary?.fixtureCount, 14);
    assert.equal(workerRes.summary?.runsPerPair, 1);
    assert.equal(workerRes.summary?.totals.totalPlannedCalls, 60);
    assert.equal(workerRes.summary?.totals.totalExecutedCalls, 0);
    assert.equal(workerRes.summary?.totals.actualExpenditureInr, 0);
    assert.equal(existsSync(tmpLock), false, "Atomic lockfile must be released after completion");
    assert.ok(BENCHMARK_SUMMARY_MARKERS.start.length > 0);

    assert.ok(existsSync(PHASE3D_DRY_RUN_REPORT_PATH), "phase3d-option-c-dry-run.json must exist");
    assert.ok(
      existsSync(PHASE3D_DRY_RUN_REPORT_PATH.replace(/\.json$/, ".md")),
      "phase3d-option-c-dry-run.md must exist"
    );
    const saved = JSON.parse(readFileSync(PHASE3D_DRY_RUN_REPORT_PATH, "utf8"));
    assert.equal(saved.config.fixtureSuite, "phase3d_repeatability");
    assert.equal(saved.config.phase3dScope, "full_three_provider");
    assert.equal(saved.config.fixtureCount, 14);
    assert.equal(saved.config.dryRun, true);
    assert.equal(saved.totals.totalPlannedCalls, 60);
    assert.equal(saved.totals.totalExecutedCalls, 0);
    assert.equal(saved.totals.actualExpenditureInr, 0);
    assert.equal(saved.budgetScenarios.proposedBudgetCapInr, 450);
    assert.equal(saved.budgetScenarios.isSpendingAuthorized, false);
    assert.ok(
      saved.budgetScenarios.singleRunWithRetriesAndProbesInr <= 450,
      `Retry-inclusive ceiling ₹${saved.budgetScenarios.singleRunWithRetriesAndProbesInr} must fit within ₹450`
    );

    assert.equal(existsSync(PHASE3D_LIVE_REPORT_PATH), false);
    assert.equal(existsSync(PHASE3D_LIVE_RUN_STATE_PATH), false);

    const status = readPhase3dStatus();
    assert.equal(status.dryRunReportExists, true);
    assert.equal(status.liveReportExists, false);
    assert.equal(status.liveExecutionEnabled, false);
    assert.equal(status.dryRunReportSummary?.fixtureCount, 14);
    assert.equal(status.dryRunReportSummary?.totals?.totalPlannedCalls, 60);
  });

  console.log(`\nPhase 3D.0 Verification Result: ${passed} passed, ${failed} failed.\n`);
  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error("Unhandled verification error:", err);
  process.exit(1);
});
