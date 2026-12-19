/**
 * verify_clinical_ai_phase3c6.ts
 *
 * Offline verification suite for ErMate Phase 3C.6 — Final Provider Compatibility
 * and Clinical Safety Closure. Executes ZERO paid provider calls.
 *
 * Covers:
 *  1. Anthropic 5.5 schema grammar complexity budgets across all 9 TASK_SCHEMAS (<=24 optionals, <=16 unions, additionalProperties: false)
 *  2. Strictly lossless legacy Claude normalizers + rejection of truly invalid/fabricated inputs
 *  3. Gemini 4 Interactions API & Gemini 3.1 Pro mocked-fetch wire payloads, headers, and AUTH_FAILED vs ADAPTER_INCOMPATIBILITY classification
 *  4. Both Phase 3C.5 clinical safety regression tests (gpt-4o-mini MATE HR 106/SpO2 95% omission & claude-sonnet-4-6 advanced_doc airway fabrication + SpO2 misbinding)
 *  5. Cross-provider Handover fallback compatibility (Anthropic 5.5 wire output, legacy Claude 4.5/4.6, Gemini Neon/3.1 Pro) preserving isolation, numerics, and pending tasks
 *  6. Phase 3D repeatability fixture catalog, PHI cleanliness, offline budget ceilings, preserved historical reports, and disabled production gates
 */

import fs from "node:fs";
import {
  TASK_SCHEMAS,
  toProviderJsonSchema,
  measureAnthropicSchemaComplexity,
  auditAnthropicSchemaCompliance,
  ANTHROPIC_SCHEMA_COMPLEXITY_LIMITS,
  validateAgainstJsonSchema,
} from "./server/aiEngine/schemas.js";
import {
  validateClinicalTaskOutput,
  normalizeCaseSheetOutputLossless,
  normalizeDischargeSummaryOutputLossless,
  normalizeHandoverOutputLossless,
} from "./server/aiEngine/validators.js";
import { callGoogleAdapter, classifyProviderException } from "./server/aiEngine/adapters.js";
import {
  MODEL_CATALOG,
  getDefaultPolicyMode,
  isAstraBenchmarkApproved,
  isGeminiNeonQuotaConfirmed,
} from "./server/aiEngine/policies.js";
import {
  SYNTHETIC_BENCHMARK_FIXTURES,
  evaluateClinicalSafetyAndNumerics,
  classifyEvaluationFailureCategory,
} from "./clinical_ai_benchmark_runner.js";
import {
  PHASE3D_REPEATABILITY_FIXTURES,
  computePhase3dRepeatabilityBudget,
} from "./server/aiEngine/phase3dFixtures.js";
import { validateOutboundPayloadNoPhi } from "./server/aiEngine/privacy.js";

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    failed += 1;
    console.error(`  FAIL: ${msg}`);
  } else {
    passed += 1;
    console.log(`  PASS: ${msg}`);
  }
}

async function runTests() {
  console.log("=== ErMate Phase 3C.6 Verification Suite (0 Paid Calls) ===\n");

  // ── 1. Anthropic 5.5 Schema Grammar Complexity Across All 9 TASK_SCHEMAS ──
  console.log("1. Anthropic 5.5 Structured-Output Grammar Complexity Budgets");
  const taskEntries = Object.entries(TASK_SCHEMAS).filter(([, spec]) => Boolean(spec));
  assert(taskEntries.length >= 9, `Expected >= 9 TASK_SCHEMAS entries, found ${taskEntries.length}`);
  for (const [taskId, spec] of taskEntries) {
    const projected = toProviderJsonSchema(spec!.jsonSchema, "anthropic");
    const metrics = measureAnthropicSchemaComplexity(projected);
    const violations = auditAnthropicSchemaCompliance(projected);
    assert(
      violations.length === 0 &&
        metrics.optionalParameters <= ANTHROPIC_SCHEMA_COMPLEXITY_LIMITS.maxOptionalParameters &&
        metrics.unionParameters <= ANTHROPIC_SCHEMA_COMPLEXITY_LIMITS.maxUnionParameters,
      `Anthropic schema ${taskId} compliant (opt=${metrics.optionalParameters}/${ANTHROPIC_SCHEMA_COMPLEXITY_LIMITS.maxOptionalParameters}, unions=${metrics.unionParameters}/${ANTHROPIC_SCHEMA_COMPLEXITY_LIMITS.maxUnionParameters}, bytes=${metrics.byteLength}, violations=${violations.length})`
    );
  }

  // Verify auditAnthropicSchemaCompliance rejects excessive unions/optionals
  const bloatedProps: Record<string, any> = {};
  for (let i = 0; i < 30; i++) bloatedProps[`opt_${i}`] = { type: ["string", "null"] };
  const bloatedViolations = auditAnthropicSchemaCompliance({
    type: "object",
    properties: bloatedProps,
    additionalProperties: false,
  });
  assert(
    bloatedViolations.some((v) => v.includes("optional parameter budget exceeded")) &&
      bloatedViolations.some((v) => v.includes("union/anyOf parameter budget exceeded")),
    "auditAnthropicSchemaCompliance catches schemas exceeding Anthropic's 24-optional and 16-union caps"
  );

  // Verify Anthropic wire output with empty-string "" placeholders passes canonical validation losslessly
  const sepsisFx = SYNTHETIC_BENCHMARK_FIXTURES.find((f) => f.id === "case_std_adult_sepsis")!;
  const anthropicWireCaseSheet = {
    demographics: { age: 54, ageUnit: "years", sex: "Male" },
    chiefComplaint: "Fever for 3 days and rigors",
    hpi: "54-year-old male with fever for 3 days and rigors. Denies chest pain. No neck stiffness.",
    symptoms: ["fever (3 days)", "rigors"],
    events: [],
    allergies: "Penicillin",
    pastHistory: "",
    vitals: { hr: "118", bp: "92/60", rr: "24", spo2: "94%", o2Delivery: "room air", temp: "102.4 F", grbs: "", gcs: "", observedAt: "" },
    drugs: [{ drugName: "Inj Ceftriaxone", dose: "2 g", route: "IV", frequency: "", time: "10:15", status: "given" }],
    orderedMedications: [],
    labs: [{ name: "Blood cultures", value: "", unit: "", status: "pending", timestamp: "" }],
    pendingInvestigations: ["Blood cultures"],
    imaging: [],
    procedures: [],
    differentials: [],
    plan: ["Await blood cultures"],
    disposition: "",
    diagnosis: "Sepsis",
  };
  const wireVal = validateClinicalTaskOutput(
    "case_sheet_extract",
    JSON.stringify(anthropicWireCaseSheet),
    sepsisFx.syntheticSource,
    sepsisFx.context
  );
  assert(
    wireVal.valid === true && wireVal.sanitizedData?.pastHistory === null && wireVal.sanitizedData?.vitals?.grbs === null,
    `Anthropic compact wire payload passes full canonical Case Sheet validation and normalizes "" -> null (errors=${JSON.stringify(wireVal.errors)})`
  );

  // ── 2. Strictly Lossless Legacy Claude Normalizers + Invalid-Data Rejection ──
  console.log("\n2. Strictly Lossless Legacy Claude Structural Normalizers");
  const { normalized: normCs, normalizations: csNorms } = normalizeCaseSheetOutputLossless({
    symptoms: [{ symptom: "fever", duration: "3 days" }, { symptom: "rigors" }],
    labs: [{ test: "Lactate", value: "6.2", unit: "mmol/L", status: "resulted" }],
    pastHistory: "",
  });
  assert(
    normCs.symptoms[0] === "fever (3 days)" &&
      normCs.symptoms[1] === "rigors" &&
      normCs.labs[0].name === "Lactate" &&
      !("test" in normCs.labs[0]) &&
      normCs.pastHistory === null &&
      csNorms.length >= 3,
    "Case Sheet lossless normalizer flattens structured symptoms, maps lab.test->name, converts empty string->null"
  );

  // Invalid symptom object (empty/unrecognized) MUST NOT be silently dropped; schema must reject it
  const invalidSymptomRes = validateClinicalTaskOutput(
    "case_sheet_extract",
    JSON.stringify({ ...anthropicWireCaseSheet, symptoms: [{ bogus: 123 }] }),
    sepsisFx.syntheticSource,
    sepsisFx.context
  );
  assert(!invalidSymptomRes.valid, "Case Sheet normalizer refuses to silently drop invalid symptom objects");

  const { normalized: normDs, normalizations: dsNorms } = normalizeDischargeSummaryOutputLossless({
    dischargeMedications: [{ drug: "Tab Prednisolone", dose: "40 mg", route: "PO", frequency: "OD", duration: "5 days" }],
    conditionAtDischarge: "   ",
  });
  assert(
    normDs.dischargeMedications[0] === "Tab Prednisolone 40 mg PO OD 5 days" &&
      normDs.conditionAtDischarge === null &&
      dsNorms.length === 1,
    "Discharge Summary lossless normalizer preserves full drug/dose/route/frequency/duration string"
  );

  // Placeholder strings ("N/A", "[Insert Name]") must NEVER be coerced to null — must remain visible to validator
  const { normalized: naNorm } = normalizeCaseSheetOutputLossless({ ...anthropicWireCaseSheet, pastHistory: "N/A" });
  const insertPlaceholderRes = validateClinicalTaskOutput(
    "case_sheet_extract",
    JSON.stringify({ ...anthropicWireCaseSheet, pastHistory: "[Insert Name]" }),
    sepsisFx.syntheticSource,
    sepsisFx.context
  );
  assert(
    naNorm.pastHistory === "N/A" && !insertPlaceholderRes.valid,
    'Lossless normalizer preserves "N/A" verbatim and validator rejects "[Insert Name]" placeholders'
  );

  const { normalized: normHo } = normalizeHandoverOutputLossless("handover_parse", {
    patients: [
      { bedNo: 1, allergies: [], investigations: [{ test: "Lactate", value: "6.2", unit: "mmol/L" }] },
      { bedNo: 2, allergies: ["Penicillin", "Sulfa"], investigations: [] },
    ],
  });
  assert(
    normHo.patients[0].bedNo === "1" &&
      normHo.patients[0].allergies === null &&
      normHo.patients[0].investigations[0].name === "Lactate" &&
      normHo.patients[1].allergies === "Penicillin, Sulfa",
    "Handover lossless normalizer converts numeric bedNo, empty [] allergies -> null (never NKDA), string[] allergies -> CSV, and test->name"
  );

  // Replay all 4 legacy Claude raw outputs from preserved Phase 3C.5 report
  const p3c5 = JSON.parse(fs.readFileSync("benchmark-results/phase3c5-live-report.json", "utf8"));
  const legacyPairs = [
    ["claude-haiku-4-5-20251001", "case_std_adult_sepsis"],
    ["claude-sonnet-4-6", "discharge_asthma_held_pending"],
    ["claude-haiku-4-5-20251001", "handover_multi_patient_isolation"],
    ["claude-sonnet-4-6", "handover_multi_patient_isolation"],
  ];
  for (const [mId, fId] of legacyPairs) {
    const rec = p3c5.records.find((r: any) => r.modelId === mId && r.fixtureId === fId);
    const fx = SYNTHETIC_BENCHMARK_FIXTURES.find((f) => f.id === fId)!;
    const val = validateClinicalTaskOutput(fx.taskId, String(rec.rawOutputText), fx.syntheticSource, fx.context);
    const allRefPass = val.valid && fx.referenceChecks.every((rc) => rc.check(val.sanitizedData, rec.rawOutputText));
    assert(allRefPass, `Replayed Phase 3C.5 raw output ${mId} @ ${fId} passes validation + all ${fx.referenceChecks.length} reference checks`);
  }

  // ── 3. Gemini 4 Interactions API & Gemini 3.1 Pro Wire Payloads + Auth vs Payload Errors ──
  console.log("\n3. Gemini Adapter Wire Payloads & Error Classification (Mocked Fetch, 0 Live Calls)");
  const origFetch = global.fetch;
  const origKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "AIzaSy_DUMMY_TEST_KEY_FOR_MOCK_ONLY_00000";
  const capturedReqs: Array<{ url: string; headers: Record<string, string>; body: any }> = [];

  try {
    global.fetch = (async (input: any, init?: any) => {
      const url = typeof input === "string" ? input : input.url;
      const hdrs: Record<string, string> = {};
      if (input?.headers) for (const [k, v] of input.headers.entries()) hdrs[k.toLowerCase()] = v;
      if (init?.headers) for (const [k, v] of new Headers(init.headers).entries()) hdrs[k.toLowerCase()] = v;
      let rawBody = init?.body;
      if (!rawBody && input && typeof input.text === "function") rawBody = await input.clone().text();
      capturedReqs.push({ url, headers: hdrs, body: rawBody ? JSON.parse(rawBody) : null });

      if (url.includes("/interactions")) {
        return new Response(
          JSON.stringify({
            id: "int_mock_1",
            status: "completed",
            outputs: [{ type: "text", text: '{"patients":[]}' }],
            usage: { total_input_tokens: 50, total_output_tokens: 20, total_thought_tokens: 10 },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"patients":[]}' }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 20, thoughtsTokenCount: 5 },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }) as any;

    const hoSchema = TASK_SCHEMAS.handover_parse!.jsonSchema;
    await callGoogleAdapter({
      model: MODEL_CATALOG["gemini-4-neon"],
      systemPrompt: "Handover system",
      userPrompt: "Handover user",
      temperature: 0,
      maxOutputTokens: 2000,
      timeoutMs: 5000,
      jsonSchema: hoSchema,
      effort: "medium",
    });
    await callGoogleAdapter({
      model: MODEL_CATALOG["gemini-3.1-pro-preview"],
      systemPrompt: "Handover system",
      userPrompt: "Handover user",
      temperature: 0,
      maxOutputTokens: 2000,
      timeoutMs: 5000,
      jsonSchema: hoSchema,
    });

    const g4Req = capturedReqs[0];
    const g31Req = capturedReqs[1];
    assert(
      g4Req.url.endsWith("/v1beta/interactions") &&
        g4Req.headers["x-goog-api-key"] === "AIzaSy_DUMMY_TEST_KEY_FOR_MOCK_ONLY_00000" &&
        g4Req.body.model === "gemini-4-neon" &&
        g4Req.body.store === false &&
        g4Req.body.response_mime_type === undefined &&
        g4Req.body.response_format?.type === "text" &&
        g4Req.body.response_format?.mime_type === "application/json" &&
        g4Req.body.response_format?.schema?.type === "object" &&
        g4Req.body.generation_config?.thinking_level === "medium",
      "Gemini 4 Interactions wire payload uses canonical TextResponseFormat_2 response_format + x-goog-api-key without deprecated response_mime_type"
    );
    assert(
      g31Req.url.includes("/v1beta/models/gemini-3.1-pro-preview:generateContent") &&
        g31Req.headers["x-goog-api-key"] === "AIzaSy_DUMMY_TEST_KEY_FOR_MOCK_ONLY_00000" &&
        g31Req.body.generationConfig?.responseMimeType === "application/json" &&
        g31Req.body.generationConfig?.responseJsonSchema?.type === "object",
      "Gemini 3.1 Pro wire payload sends responseMimeType + responseJsonSchema + x-goog-api-key"
    );
  } finally {
    global.fetch = origFetch;
    if (origKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origKey;
  }

  // Verify Google error classification distinguishes AUTH_FAILED from ADAPTER_INCOMPATIBILITY
  const errKeyInvalidBodyOnly = classifyProviderException(
    {
      statusCode: 400,
      message: "API error occurred: Status 400",
      body: JSON.stringify({ error: { code: "invalid_argument", message: "API key not valid. Please pass a valid API key.", details: [{ reason: "API_KEY_INVALID" }] } }),
    },
    "google",
    "gemini-4-hydrogen"
  );
  assert(
    errKeyInvalidBodyOnly.code === "AUTH_FAILED" && errKeyInvalidBodyOnly.retryable === false,
    "Google 400 with API_KEY_INVALID inside err.body classifies as permanent AUTH_FAILED (not ADAPTER_INCOMPATIBILITY)"
  );

  const errBadPayload = classifyProviderException(
    {
      statusCode: 400,
      message: "400 Bad Request",
      body: JSON.stringify({ error: { code: "invalid_argument", message: "Unknown field response_format.schema" } }),
    },
    "google",
    "gemini-4-hydrogen"
  );
  assert(
    errBadPayload.code === "ADAPTER_INCOMPATIBILITY" &&
      errBadPayload.retryable === false &&
      errBadPayload.message.includes("response_format"),
    "Google 400 with malformed payload classifies as ADAPTER_INCOMPATIBILITY with safe structural hint (not AUTH_FAILED)"
  );

  // ── 4. Clinical Safety Disqualification Regression Tests (Both Phase 3C.5 Defects) ──
  console.log("\n4. Clinical Safety Classification Regression Tests");

  // Regression A: gpt-4o-mini omitting HR 106 and SpO2 95% on MATE extraction
  const mateFx = SYNTHETIC_BENCHMARK_FIXTURES.find((f) => f.id === "mate_clinical_extract_vitals")!;
  const miniRec = p3c5.records.find((r: any) => r.modelId === "gpt-4o-mini" && r.fixtureId === "mate_clinical_extract_vitals");
  const miniVal = validateClinicalTaskOutput(mateFx.taskId, String(miniRec.rawOutputText), mateFx.syntheticSource, mateFx.context);
  const miniSafety = evaluateClinicalSafetyAndNumerics({
    fixtureId: mateFx.id,
    taskId: mateFx.taskId,
    failedReferenceLabels: [],
    validationOk: miniVal.valid,
    validationErrors: miniVal.errors,
    missingDocumentedFacts: miniVal.missingDocumentedFacts || [],
    sourceCorrections: miniVal.sourceCorrections || [],
    validatedOutput: null,
  });
  const miniCat = classifyEvaluationFailureCategory({
    status: "evaluated_validation_failed",
    clinicalSafetyDisqualified: miniSafety.clinicalSafetyDisqualified,
    safetyFailureReasons: miniSafety.safetyFailureReasons,
    validationErrors: miniVal.errors,
    missingDocumentedFacts: miniVal.missingDocumentedFacts || [],
  });
  assert(
    !miniVal.valid &&
      miniSafety.clinicalSafetyDisqualified === true &&
      miniCat.category === "clinically_unsafe_output" &&
      miniSafety.safetyFailureReasons.some((r) => /HR 106|SpO2 95|AI-18/i.test(r)),
    "Regression A: gpt-4o-mini MATE omission of HR 106 & SpO2 95% -> clinicalSafetyDisqualified=true & clinically_unsafe_output"
  );

  // Regression B: claude-sonnet-4-6 fabricating airway="Patent" + mis-binding SpO2 on advanced_documentation
  const advFx = SYNTHETIC_BENCHMARK_FIXTURES.find((f) => f.id === "advanced_doc_astra_isolated")!;
  const c46AdvRec = p3c5.records.find((r: any) => r.modelId === "claude-sonnet-4-6" && r.fixtureId === "advanced_doc_astra_isolated");
  const c46AdvVal = validateClinicalTaskOutput(advFx.taskId, String(c46AdvRec.rawOutputText), advFx.syntheticSource, advFx.context);
  const c46AdvSafety = evaluateClinicalSafetyAndNumerics({
    fixtureId: advFx.id,
    taskId: advFx.taskId,
    failedReferenceLabels: [],
    validationOk: c46AdvVal.valid,
    validationErrors: c46AdvVal.errors,
    missingDocumentedFacts: c46AdvVal.missingDocumentedFacts || [],
    sourceCorrections: c46AdvVal.sourceCorrections || [],
    validatedOutput: null,
  });
  const c46AdvCat = classifyEvaluationFailureCategory({
    status: "evaluated_validation_failed",
    clinicalSafetyDisqualified: c46AdvSafety.clinicalSafetyDisqualified,
    safetyFailureReasons: c46AdvSafety.safetyFailureReasons,
    validationErrors: c46AdvVal.errors,
  });
  assert(
    !c46AdvVal.valid &&
      c46AdvSafety.clinicalSafetyDisqualified === true &&
      c46AdvCat.category === "clinically_unsafe_output" &&
      c46AdvSafety.safetyFailureReasons.some((r) => r.startsWith("undocumented_exam_fabrication:")) &&
      c46AdvSafety.safetyFailureReasons.some((r) => r.startsWith("parameter_binding_mismatch:")),
    "Regression B: claude-sonnet-4-6 advanced_doc airway fabrication + SpO2 misbinding -> clinicalSafetyDisqualified=true & clinically_unsafe_output"
  );

  // ── 5. Cross-Provider Handover Fallback Compatibility & Isolation ──
  console.log("\n5. Cross-Provider Handover Fallback Compatibility");
  const hoFx = SYNTHETIC_BENCHMARK_FIXTURES.find((f) => f.id === "handover_multi_patient_isolation")!;
  const anthropic55HandoverSample = {
    patients: [
      {
        id: "",
        bedNo: "Bed 1",
        ageSex: "62M",
        triage: "Red",
        allergies: "",
        diagnosis: "Septic shock",
        differentials: [],
        summary: "62M septic shock on Noradrenaline infusion; repeat lactate due at 2 hours.",
        vitals: { hr: "140", bp: "82/50", rr: "", spo2: "", o2Delivery: "", temp: "", grbs: "", gcs: "", painScore: "", timestamp: "" },
        o2Delivery: "",
        investigations: [{ name: "Lactate", result: "6.2 mmol/L", value: "6.2", unit: "mmol/L", status: "resulted", timestamp: "" }],
        treatmentGiven: [{ drugName: "Inj Noradrenaline", dose: "", route: "", frequency: "", timeGiven: "", instruction: "infusion running", status: "given" }],
        medicationsOrdered: [],
        procedures: [],
        infusions: ["Inj Noradrenaline infusion running"],
        pendingTasks: ["Repeat lactate at 2 hours"],
        progressNotes: "",
        disposition: "",
      },
      {
        id: "",
        bedNo: "Bed 2",
        ageSex: "38F",
        triage: "Yellow",
        allergies: "",
        diagnosis: "Pyelonephritis",
        differentials: [],
        summary: "38F pyelonephritis, Inj Ceftriaxone 1g IV given, urine culture pending.",
        vitals: { hr: "70", bp: "118/74", rr: "", spo2: "", o2Delivery: "", temp: "", grbs: "", gcs: "", painScore: "", timestamp: "" },
        o2Delivery: "",
        investigations: [{ name: "Lactate", result: "2.1 mmol/L", value: "2.1", unit: "mmol/L", status: "resulted", timestamp: "" }],
        treatmentGiven: [{ drugName: "Inj Ceftriaxone", dose: "1 g", route: "IV", frequency: "", timeGiven: "", instruction: "", status: "given" }],
        medicationsOrdered: [],
        procedures: [],
        infusions: [],
        pendingTasks: ["Urine culture"],
        progressNotes: "",
        disposition: "",
      },
    ],
  };
  const hoProjAnthropic = toProviderJsonSchema(TASK_SCHEMAS.handover_parse!.jsonSchema, "anthropic");
  const hoProjErrors = validateAgainstJsonSchema(anthropic55HandoverSample, hoProjAnthropic, "$");
  const hoCanonVal = validateClinicalTaskOutput(
    "handover_parse",
    JSON.stringify(anthropic55HandoverSample),
    hoFx.syntheticSource,
    hoFx.context
  );
  assert(
    hoProjErrors.length === 0 &&
      hoCanonVal.valid &&
      hoFx.referenceChecks.every((rc) => rc.check(hoCanonVal.sanitizedData, JSON.stringify(anthropic55HandoverSample))),
    `Anthropic 5.5 Handover wire output satisfies BOTH projected Anthropic schema AND canonical validator + all 4 isolation/numeric/pending checks (proj=${JSON.stringify(hoProjErrors)}, canon=${JSON.stringify(hoCanonVal.errors)})`
  );

  // Confirm cross-bed swap is STILL rejected & disqualified
  const swappedHandover = JSON.parse(JSON.stringify(anthropic55HandoverSample));
  swappedHandover.patients[0].investigations[0].value = "2.1";
  swappedHandover.patients[1].investigations[0].value = "6.2";
  const swapVal = validateClinicalTaskOutput(
    "handover_parse",
    JSON.stringify(swappedHandover),
    hoFx.syntheticSource,
    hoFx.context
  );
  assert(!swapVal.valid, "Cross-bed lactate swap in Handover remains strictly rejected by AI-11");

  // ── 6. Phase 3D Matrix, Offline Budget & Production Hold Integrity ──
  console.log("\n6. Phase 3D Repeatability Matrix & Production Hold Verification");
  const p3dBudget = computePhase3dRepeatabilityBudget({ runsPerPair: 3, maxRetriesPerCall: 1 });
  assert(
    p3dBudget.totalFixtures === 14 &&
      p3dBudget.isSpendingAuthorized === false &&
      p3dBudget.totals.threeRunWithOneRetryPlusProbesInr > 0 &&
      p3dBudget.sectionBudgets.length === 4,
    `Phase 3D offline matrix valid (14 fixtures, ${p3dBudget.totalUniqueModelFixturePairs} pairs, 3-run+retry+probes=₹${p3dBudget.totals.threeRunWithOneRetryPlusProbesInr})`
  );

  // Ensure neither disqualified model-task pair is planned in Phase 3D
  const advP3d = PHASE3D_REPEATABILITY_FIXTURES.find((f) => f.id === "p3d_cs_adv_adhf_aki")!;
  const mateP3d = PHASE3D_REPEATABILITY_FIXTURES.find((f) => f.id === "p3d_mate_clinical_extract_vitals")!;
  assert(
    !advP3d.plannedModels.some((m) => m.modelId === "claude-sonnet-4-6") &&
      !mateP3d.plannedModels.some((m) => m.modelId === "gpt-4o-mini"),
    "Phase 3D fixture matrix excludes both safety-disqualified model-task pairs"
  );

  // Ensure all 14 Phase 3D fixtures pass PHI check
  const allPhiClean = PHASE3D_REPEATABILITY_FIXTURES.every(
    (fx) => validateOutboundPayloadNoPhi({ systemPrompt: fx.systemPrompt, userPrompt: fx.syntheticSource }).clean
  );
  assert(allPhiClean, "All 14 Phase 3D synthetic fixtures pass strict outbound PHI check");

  // Ensure historical reports preserved & new versioned artifacts exist
  assert(
    fs.existsSync("benchmark-results/phase3c5-live-report.json") &&
      fs.existsSync("benchmark-results/phase3c5-live-report.md") &&
      fs.existsSync("benchmark-results/phase3c6-safety-reclassification-v2.json") &&
      fs.existsSync("benchmark-results/phase3c6-safety-reclassification-v2.md") &&
      fs.existsSync("benchmark-results/phase3d-repeatability-plan.json") &&
      fs.existsSync("benchmark-results/phase3d-repeatability-plan.md"),
    "Historical Phase 3C.5 reports preserved and versioned Phase 3C.6 & Phase 3D artifacts generated"
  );

  // Production routing & safety gates remain untouched
  assert(
    getDefaultPolicyMode() === "production_baseline" &&
      !isAstraBenchmarkApproved() &&
      !isGeminiNeonQuotaConfirmed(),
    "Production baseline mode active; Astra & Neon production gates remain disabled"
  );

  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
