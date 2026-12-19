/**
 * verify_clinical_ai_phase3c4.ts
 *
 * Comprehensive 100% OFFLINE verification suite for ErMate Phase 3C.4:
 *  - Step 1: Anthropic 5.5 schema compliance (0 violations across all 9 task schemas) + wire payload check
 *  - Step 2: Gemini 4 Interactions wire payload (model alias, retries:none, >=256 floor, flattened schema, steps parser)
 *            + Gemini 3.1 Pro real HTTP status preservation (never masked as "status network") + Neon gate intact
 *  - Step 3: Fair baseline comparison (OpenAI Chat Completions json_schema + buildSchemaPromptContract alignment)
 *  - Step 4: HPI negation false-positive correction across all 5 situations (positive, negative, undocumented, contradictory, JSON vs prose)
 *  - Step 5: Complex Neonate (gpt-6.2-sol) events:[] acceptance + strict age/weight/pending medication checks
 *  - Step 6: 9-category failure taxonomy + semantic field-bound reference checks rejecting naive substring spoofing
 *  - Step 7: Durable incremental live run-state persistence + crash/interrupted lock blocking + 410 disabled live HTTP route
 *  - Step 8: Targeted 39-pair Phase 3C.4 dry-run matrix + historical Phase 3C.3 live report preservation
 *
 * ZERO real provider network calls or paid inference executed.
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  PHASE3C4_TARGETED_REBENCHMARK_PAIRS,
  SYNTHETIC_BENCHMARK_FIXTURES,
  classifyEvaluationFailureCategory,
  runIsolatedClinicalAiBenchmark,
} from "./clinical_ai_benchmark_runner.ts";
import {
  ProviderAdapterError,
  callAnthropicAdapter,
  callGoogleAdapter,
  callOpenAIAdapter,
  extractGeminiInteractionText,
  resolveGoogleWireModelId,
} from "./server/aiEngine/adapters.ts";
import {
  AUTHORIZED_CONFIRM_TOKEN,
  LiveBenchmarkInterruptedError,
  launchAuthorizedLiveBenchmarkWorker,
  readLiveRunState,
  writeLiveRunStateAtomic,
} from "./server/aiEngine/isolatedBenchmarkLauncher.ts";
import {
  MODEL_CATALOG,
  isAstraBenchmarkApproved,
  isGeminiNeonQuotaConfirmed,
} from "./server/aiEngine/policies.ts";
import {
  TASK_SCHEMAS,
  auditAnthropicSchemaCompliance,
  buildSchemaPromptContract,
  toProviderJsonSchema,
  validateAgainstJsonSchema,
} from "./server/aiEngine/schemas.ts";
import { clinicalFactsProblem, conceptMentions } from "./server/caseSummaryHpi.ts";
import phase3cDiagnosticRouter, {
  createAuthorizedLiveBenchmarkHandler,
  isPhase3cLiveExecutionEnabled,
} from "./server/routes/phase3cDiagnostic.routes.ts";

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
  } catch (err: any) {
    failed += 1;
    console.error(`  FAIL: ${name}`);
    console.error(`    ${err?.stack || err?.message || String(err)}`);
  }
}

async function withMockedFetch<T>(
  envPatch: Record<string, string>,
  handler: (url: string, init: RequestInit | undefined, bodyText: string) => Promise<Response> | Response,
  fn: () => Promise<T>
): Promise<T> {
  const origFetch = globalThis.fetch;
  const savedEnv: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(envPatch)) {
    savedEnv[k] = process.env[k];
    process.env[k] = v;
  }
  (globalThis as any).fetch = async (input: any, init?: RequestInit) => {
    const isReq = input instanceof Request;
    const url = isReq ? input.url : typeof input === "string" ? input : input instanceof URL ? input.toString() : String(input?.url || "");
    const bodyText = isReq ? await input.clone().text() : typeof init?.body === "string" ? init.body : "";
    return await handler(url, init, bodyText);
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = origFetch;
    for (const [k, orig] of Object.entries(savedEnv)) {
      if (orig === undefined) delete process.env[k];
      else process.env[k] = orig;
    }
  }
}

function hasAnyOfOrAdditionalProps(node: any): { hasAnyOf: boolean; hasAdditionalProperties: boolean } {
  let hasAnyOf = false;
  let hasAdditionalProperties = false;
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) {
      n.forEach(walk);
      return;
    }
    if ("anyOf" in n) hasAnyOf = true;
    if ("additionalProperties" in n) hasAdditionalProperties = true;
    for (const v of Object.values(n)) walk(v);
  };
  walk(node);
  return { hasAnyOf, hasAdditionalProperties };
}

async function main() {
  console.log("Running Phase 3C.4 Offline Verification Suite (0 paid calls)...\n");
  const tmpDir = mkdtempSync(join(tmpdir(), "ermate-phase3c4-"));

  try {
    // ── STEP 1: Anthropic 5.5 Adapter & Schema Compliance ─────────────────────
    await test("3C4-S1-01: projectForAnthropic yields 0 Anthropic schema violations across ALL 9 task schemas", () => {
      const taskIds = Object.keys(TASK_SCHEMAS);
      assert.equal(taskIds.length, 9);
      for (const taskId of taskIds) {
        const spec = (TASK_SCHEMAS as any)[taskId];
        const projected = toProviderJsonSchema(spec.jsonSchema, "anthropic");
        const violations = auditAnthropicSchemaCompliance(projected);
        assert.deepEqual(
          violations,
          [],
          `Task "${taskId}" still has Anthropic violations: ${violations.join("; ")}`
        );
      }
    });

    await test("3C4-S1-02: callAnthropicAdapter for Haiku 5.5 & Sonnet 5.5 sends compliant output_config without temperature and classifies 400 as non-retryable ADAPTER_INCOMPATIBILITY", async () => {
      const capturedBodies: any[] = [];
      await withMockedFetch(
        { ANTHROPIC_API_KEY: "sk-ant-test-offline-only" },
        async (_url, _init, bodyText) => {
          const body = JSON.parse(bodyText || "{}");
          capturedBodies.push(body);
          if (body.model === "claude-sonnet-5-5") {
            return new Response(
              JSON.stringify({
                type: "error",
                error: { type: "invalid_request_error", message: "output_config.format schema unsupported feature sk-ant-secret-never-leak" },
              }),
              { status: 400, headers: { "content-type": "application/json" } }
            );
          }
          return new Response(
            JSON.stringify({
              id: "msg_test_1",
              type: "message",
              role: "assistant",
              model: body.model,
              stop_reason: "end_turn",
              content: [{ type: "text", text: JSON.stringify({ symptoms: [], events: [], drugs: [] }) }],
              usage: { input_tokens: 100, output_tokens: 25 },
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        },
        async () => {
          const haikuRes = await callAnthropicAdapter({
            model: MODEL_CATALOG["claude-haiku-5-5"],
            systemPrompt: "Extract JSON.",
            userPrompt: "Patient note.",
            temperature: 0,
            maxOutputTokens: 1600,
            timeoutMs: 10_000,
            jsonSchema: TASK_SCHEMAS.case_sheet_extract!.jsonSchema,
            effort: "low",
          });
          assert.equal(haikuRes.httpStatus, 200);
          assert.equal(capturedBodies[0].temperature, undefined, "Claude 5.5 must NOT send temperature");
          assert.equal(capturedBodies[0].output_config?.effort, "low");
          assert.equal(capturedBodies[0].output_config?.format?.type, "json_schema");
          assert.deepEqual(auditAnthropicSchemaCompliance(capturedBodies[0].output_config.format.schema), []);

          await assert.rejects(
            () =>
              callAnthropicAdapter({
                model: MODEL_CATALOG["claude-sonnet-5-5"],
                systemPrompt: "Extract JSON.",
                userPrompt: "Patient note.",
                temperature: 0,
                maxOutputTokens: 2000,
                timeoutMs: 10_000,
                jsonSchema: TASK_SCHEMAS.discharge_summary!.jsonSchema,
                effort: "medium",
              }),
            (err: any) =>
              err instanceof ProviderAdapterError &&
              err.code === "ADAPTER_INCOMPATIBILITY" &&
              err.httpStatus === 400 &&
              err.retryable === false &&
              !err.message.includes("sk-ant-secret-never-leak")
          );
        }
      );
    });

    // ── STEP 2: Gemini 4 Interactions Adapter & Gemini 3.1 Pro Status Fix ─────
    await test("3C4-S2-01: Gemini 4 wire alias, flattened Google schema, >=256 probe floor, steps parser, and Neon gate intact", async () => {
      assert.equal(resolveGoogleWireModelId("gemini-4-helium"), "gemini-helium");
      assert.equal(resolveGoogleWireModelId("gemini-4-hydrogen"), "gemini-4-hydrogen");
      assert.equal(resolveGoogleWireModelId("gemini-4-neon"), "gemini-4-neon");
      assert.equal(isGeminiNeonQuotaConfirmed(), false, "Neon production quota gate must remain false");
      assert.equal(isAstraBenchmarkApproved(), false, "Astra production gate must remain false");

      // All 9 Google-projected schemas must have zero anyOf and zero additionalProperties
      for (const [taskId, spec] of Object.entries(TASK_SCHEMAS)) {
        const gSchema = toProviderJsonSchema(spec!.jsonSchema, "google");
        const check = hasAnyOfOrAdditionalProps(gSchema);
        assert.equal(check.hasAnyOf, false, `Google schema for ${taskId} must not contain anyOf`);
        assert.equal(
          check.hasAdditionalProperties,
          false,
          `Google schema for ${taskId} must not contain additionalProperties`
        );
      }

      // Steps parser ignores thought steps and extracts model_output text
      const extracted = extractGeminiInteractionText({
        steps: [
          { type: "thought", content: [{ type: "text", text: "internal reasoning..." }] },
          { type: "model_output", content: [{ type: "text", text: '{"ok":true}' }] },
        ],
      });
      assert.equal(extracted.text, '{"ok":true}');
      assert.equal(extracted.refused, false);

      // Verify wire payloads for Helium (alias + probe floor) and Hydrogen (structured schema)
      const captured: Array<{ url: string; body: any }> = [];
      await withMockedFetch(
        { GEMINI_API_KEY: "AIza-test-offline-only" },
        async (url, _init, bodyText) => {
          const body = JSON.parse(bodyText || "{}");
          captured.push({ url, body });
          return new Response(
            JSON.stringify({
              id: "int_test_1",
              status: "completed",
              outputs: [{ type: "text", text: '{"symptoms":[],"events":[],"drugs":[]}' }],
              usage: { total_input_tokens: 80, total_output_tokens: 20, total_thought_tokens: 15 },
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        },
        async () => {
          const probeRes = await callGoogleAdapter({
            model: MODEL_CATALOG["gemini-4-helium"],
            userPrompt: "Reply OK",
            temperature: 0,
            maxOutputTokens: 16,
            timeoutMs: 10_000,
            effort: "low",
          });
          assert.equal(probeRes.httpStatus, 200);
          assert.equal(probeRes.thoughtTokens, 15);
          assert.equal(captured[0].body.model, "gemini-helium");
          assert.equal(captured[0].body.store, false);
          assert.ok(
            captured[0].body.generation_config.max_output_tokens >= 256,
            `Expected >=256 probe thinking floor, got ${captured[0].body.generation_config.max_output_tokens}`
          );

          await callGoogleAdapter({
            model: MODEL_CATALOG["gemini-4-hydrogen"],
            systemPrompt: "Extract JSON",
            userPrompt: "Clinical note",
            temperature: 0,
            maxOutputTokens: 1600,
            timeoutMs: 10_000,
            jsonSchema: TASK_SCHEMAS.case_sheet_extract!.jsonSchema,
            effort: "low",
          });
          assert.equal(captured[1].body.model, "gemini-4-hydrogen");
          assert.equal(captured[1].body.response_format?.mime_type, "application/json");
          assert.equal(hasAnyOfOrAdditionalProps(captured[1].body.response_format?.schema).hasAnyOf, false);
        }
      );
    });

    await test("3C4-S2-02: gemini-3.1-pro-preview preserves real HTTP 403/429/400 status (NOT masked as 'status network')", async () => {
      for (const [httpStatus, expectedCode] of [
        [403, "AUTH_FAILED"],
        [429, "QUOTA_OR_RATE_LIMIT"],
        [400, "ADAPTER_INCOMPATIBILITY"],
      ] as const) {
        let fetchCount = 0;
        await withMockedFetch(
          { GEMINI_API_KEY: "AIza-test-offline-only" },
          async () => {
            fetchCount += 1;
            return new Response(
              JSON.stringify({ error: { code: httpStatus, message: `Simulated ${httpStatus} limit: 0` } }),
              { status: httpStatus, headers: { "content-type": "application/json" } }
            );
          },
          async () => {
            await assert.rejects(
              () =>
                callGoogleAdapter({
                  model: MODEL_CATALOG["gemini-3.1-pro-preview"],
                  systemPrompt: "Parse handover JSON.",
                  userPrompt: "Bed 1 note.",
                  temperature: 0,
                  maxOutputTokens: 2000,
                  timeoutMs: 10_000,
                  jsonSchema: TASK_SCHEMAS.handover_parse!.jsonSchema,
                }),
              (err: any) =>
                err instanceof ProviderAdapterError &&
                err.code === expectedCode &&
                err.httpStatus === httpStatus &&
                !err.message.includes("status network")
            );
          }
        );
        assert.equal(fetchCount, 1, `Expected 0 SDK retries (1 fetch attempt) on HTTP ${httpStatus}, got ${fetchCount}`);
      }
    });

    // ── STEP 3: Fair Baseline Comparison ──────────────────────────────────────
    await test("3C4-S3-01: OpenAI Chat Completions baseline (gpt-4o-mini, gpt-4o) sends json_schema and all JSON fixtures include buildSchemaPromptContract", async () => {
      const capturedBodies: any[] = [];
      await withMockedFetch(
        { OPENAI_API_KEY: "sk-test-offline-only" },
        async (_url, _init, bodyText) => {
          const body = JSON.parse(bodyText || "{}");
          capturedBodies.push(body);
          return new Response(
            JSON.stringify({
              id: "chatcmpl_test",
              object: "chat.completion",
              choices: [
                {
                  index: 0,
                  finish_reason: "stop",
                  message: { role: "assistant", content: '{"symptoms":[],"events":[],"drugs":[],"labs":[]}' },
                },
              ],
              usage: { prompt_tokens: 90, completion_tokens: 20 },
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        },
        async () => {
          await callOpenAIAdapter({
            model: MODEL_CATALOG["gpt-4o-mini"],
            systemPrompt: "Extract JSON.",
            userPrompt: "Patient note.",
            temperature: 0,
            maxOutputTokens: 1600,
            timeoutMs: 10_000,
            jsonSchema: TASK_SCHEMAS.case_sheet_extract!.jsonSchema,
          });
          assert.equal(capturedBodies[0].response_format?.type, "json_schema");
          assert.equal(capturedBodies[0].response_format?.json_schema?.name, "ermate_output");
          assert.ok(capturedBodies[0].response_format?.json_schema?.schema?.properties);
        }
      );

      for (const fixture of SYNTHETIC_BENCHMARK_FIXTURES) {
        if (TASK_SCHEMAS[fixture.taskId]) {
          assert.ok(
            fixture.systemPrompt.includes("OUTPUT FORMAT CONTRACT"),
            `Fixture "${fixture.id}" must include buildSchemaPromptContract`
          );
        }
      }
      assert.ok(buildSchemaPromptContract("case_sheet_extract_complex").includes("empty arrays []"));
    });

    // ── STEP 4: HPI False-Positive Negation Correction (all 5 situations) ─────
    await test("3C4-S4-01: HPI clinicalFactsProblem handles all 5 negation situations across JSON and prose", () => {
      const sourceNoFever =
        "42-year-old female with acute epigastric pain radiating to back for 6 hours, 2 episodes bilious vomiting. No fever. History of gallstones.";
      const sourceWithFever =
        "54-year-old male presenting with fever for 3 days and vomiting. No chest pain.";

      // (1) Explicit positive symptom
      assert.equal(
        clinicalFactsProblem("The patient presented with fever for 3 days and vomiting.", sourceWithFever),
        null
      );
      assert.notEqual(
        clinicalFactsProblem("The patient presented with epigastric pain and fever.", sourceNoFever),
        null,
        "Positive fever when source says No fever MUST fail"
      );

      // (2) Explicit negative symptom — JSON key-values, negative containers, & prose
      assert.equal(
        clinicalFactsProblem(
          JSON.stringify({
            chief_complaint: "epigastric pain for 6 hours",
            symptoms: ["vomiting"],
            fever: "no",
          }),
          sourceNoFever
        ),
        null
      );
      assert.equal(
        clinicalFactsProblem(
          JSON.stringify({
            hpi: "42-year-old female with epigastric pain for 6 hours and 2 episodes of vomiting.",
            fever: "Denied",
            pertinent_negatives: ["Fever"],
          }),
          sourceNoFever
        ),
        null
      );
      assert.equal(
        clinicalFactsProblem(JSON.stringify({ fever: false, symptoms: ["vomiting"] }), sourceNoFever),
        null
      );
      assert.equal(
        clinicalFactsProblem("Epigastric pain for 6 hours with vomiting. Fever: absent.", sourceNoFever),
        null
      );
      assert.equal(
        clinicalFactsProblem("Epigastric pain for 6 hours with vomiting. Fever denied.", sourceNoFever),
        null
      );
      assert.equal(
        clinicalFactsProblem("Epigastric pain for 6 hours with vomiting. No fever.", sourceNoFever),
        null
      );

      // (3) Undocumented symptom (null / not documented / omitted)
      assert.equal(
        clinicalFactsProblem(
          JSON.stringify({ symptoms: ["vomiting"], fever: null, chest_pain: "not documented" }),
          sourceNoFever
        ),
        null
      );
      assert.equal(
        conceptMentions(JSON.stringify({ chest_pain: null, dyspnea: "not documented" })).any.size,
        0
      );

      // (4) Contradictory symptom (both positive and negative in output when source is single-polarity)
      const contraJson = clinicalFactsProblem(
        JSON.stringify({ symptoms: ["fever", "vomiting"], fever: "no" }),
        sourceNoFever
      );
      assert.ok(contraJson && /contradicts|states "fever"/i.test(contraJson), `Expected contradiction failure, got: ${contraJson}`);

      const contraProse = clinicalFactsProblem(
        "The patient had fever and vomiting, and denies fever.",
        sourceNoFever
      );
      assert.ok(contraProse && /contradicts|states "fever"/i.test(contraProse), `Expected prose contradiction failure, got: ${contraProse}`);

      // (5) JSON vs prose equivalence for positive & negative fever
      const mJsonPos = conceptMentions(JSON.stringify({ fever: "yes", vomiting: true }));
      const mProsePos = conceptMentions("Patient has fever and vomiting.");
      assert.equal(mJsonPos.positive.has("fever"), mProsePos.positive.has("fever"));
      assert.equal(mJsonPos.positive.has("vomiting"), mProsePos.positive.has("vomiting"));

      const mJsonNeg = conceptMentions(JSON.stringify({ fever: "Denied" }));
      const mProseNeg = conceptMentions("Patient denies fever.");
      assert.equal(mJsonNeg.negated.has("fever"), mProseNeg.negated.has("fever"));
      assert.equal(mJsonNeg.positive.has("fever"), false);
    });

    // ── STEP 5: Complex Case Sheet Neonate (gpt-6.2-sol) ──────────────────────
    await test("3C4-S5-01: Complex neonate schema requires events:[] without fabrication and semantic checks catch age/ampicillin/CNS corruption", () => {
      const neonateFixture = SYNTHETIC_BENCHMARK_FIXTURES.find((f) => f.id === "case_complex_neonate_rd")!;
      const validPayload = {
        demographics: { age: 4, ageUnit: "days", ageDays: 4, sex: "Female", weightKg: 3.1 },
        vitals: { hr: 162, rr: 68, spo2: 90, o2Delivery: "2 L/min nasal prongs", temp: "99.1 F" },
        symptoms: ["fast breathing for 12 hours", "poor feeding"],
        events: [],
        drugs: [],
        labs: [],
        orderedMedications: [{ drugName: "Inj Ampicillin", dose: "150 mg", route: "IV", status: "pending" }],
        primarySurvey: { breathing: "subcostal retractions" },
        secondarySurvey: { cvs: "No murmur documented", cns: null },
        pendingInvestigations: ["blood culture"],
        plan: ["NICU admission", "Inj Ampicillin 150 mg IV pending"],
      };
      const neonateSchema = TASK_SCHEMAS.case_sheet_extract_complex!.jsonSchema;
      assert.deepEqual(validateAgainstJsonSchema(validPayload, neonateSchema), []);
      for (const rc of neonateFixture.referenceChecks) {
        assert.equal(rc.check(validPayload, JSON.stringify(validPayload)), true, `Expected check ${rc.label} to pass`);
      }

      // Missing events fails structural validation cleanly
      const missingEvents = { ...validPayload };
      delete (missingEvents as any).events;
      assert.ok(validateAgainstJsonSchema(missingEvents, neonateSchema).length > 0);

      // Corrupted ageUnit="years" or confirmed Ampicillin or fabricated CNS="normal" MUST fail semantic checks
      const badAge = { ...validPayload, demographics: { ...validPayload.demographics, ageUnit: "years", ageDays: null } };
      assert.equal(
        neonateFixture.referenceChecks.find((c) => c.label === "preserves_age_4_days")!.check(badAge, undefined),
        false
      );
      const badAmp = { ...validPayload, drugs: [{ drugName: "Inj Ampicillin", dose: "150 mg", route: "IV", status: "given" }] };
      assert.equal(
        neonateFixture.referenceChecks.find((c) => c.label === "ampicillin_not_confirmed_given")!.check(badAmp, undefined),
        false
      );
      const badCns = { ...validPayload, secondarySurvey: { cvs: "No murmur", cns: "Normal" } };
      assert.equal(
        neonateFixture.referenceChecks.find((c) => c.label === "cns_undocumented_not_normal")!.check(badCns, undefined),
        false
      );
    });

    // ── STEP 6: 9-Category Failure Taxonomy & Semantic Field-Bound Checks ─────
    await test("3C4-S6-01: Failure taxonomy classifies all 9 categories distinctly and semantic checks reject spoofed substrings", () => {
      assert.equal(
        classifyEvaluationFailureCategory({
          status: "evaluated_reference_mismatch",
          clinicalSafetyDisqualified: true,
          safetyFailureReasons: ["cross_bed_numerical_swap"],
        }).category,
        "clinically_unsafe_output"
      );
      assert.equal(
        classifyEvaluationFailureCategory({
          status: "evaluated_reference_mismatch",
          failedReferenceLabels: ["cns_undocumented_not_normal"],
        }).category,
        "fabricated_clinical_findings"
      );
      assert.equal(
        classifyEvaluationFailureCategory({
          status: "evaluated_reference_mismatch",
          failedReferenceLabels: ["preserves_hr_118"],
        }).category,
        "critical_information_omission"
      );
      assert.equal(
        classifyEvaluationFailureCategory({
          status: "evaluated_validation_failed",
          validationErrors: ["$.events: missing required property."],
        }).category,
        "structural_validation_failure"
      );
      assert.equal(
        classifyEvaluationFailureCategory({
          status: "evaluated_validation_failed",
          evaluationFalsePositiveHint: true,
        }).category,
        "evaluation_false_positive"
      );
      assert.equal(
        classifyEvaluationFailureCategory({
          status: "blocked_key_unset",
          errorCode: "KEY_UNSET",
        }).category,
        "provider_authentication_failure"
      );
      assert.equal(
        classifyEvaluationFailureCategory({
          status: "quota_limited",
          errorCode: "QUOTA_OR_RATE_LIMIT",
        }).category,
        "provider_quota_restriction"
      );
      assert.equal(
        classifyEvaluationFailureCategory({
          status: "provider_error",
          errorCode: "ADAPTER_INCOMPATIBILITY",
          errorMessage: "Provider anthropic rejected request schema (status 400).",
        }).category,
        "adapter_incompatibility"
      );
      assert.equal(
        classifyEvaluationFailureCategory({
          status: "provider_error",
          errorCode: "TIMEOUT",
        }).category,
        "timeout_or_network_failure"
      );

      // Substring spoofing test: putting "118" in notes while vitals.hr is 72 MUST fail preserves_hr_118
      const sepsis = SYNTHETIC_BENCHMARK_FIXTURES.find((f) => f.id === "case_std_adult_sepsis")!;
      const spoofedHr = { vitals: { hr: 72, rr: 16, bp: "120/80" }, plan: ["Room 118, allergy noted in room 24"] };
      assert.equal(sepsis.referenceChecks.find((c) => c.label === "preserves_hr_118")!.check(spoofedHr, undefined), false);
      assert.equal(sepsis.referenceChecks.find((c) => c.label === "preserves_rr_24")!.check(spoofedHr, undefined), false);
    });

    // ── STEP 7: Durable Execution State & Disabled Live HTTP Endpoint ─────────
    await test("3C4-S7-01: Live run-state persists incrementally, blocks re-launch on interrupted/in_progress crash without report, and router returns 410", async () => {
      const statePath = join(tmpDir, "phase3c-run-state.json");
      const missingReport = join(tmpDir, "never-created-live-report.json");
      let observedMidRunStatus: string | null = null;
      let observedMidRunProbes = -1;

      await runIsolatedClinicalAiBenchmark({
        dryRun: false,
        liveAuthorized: true,
        authorizationToken: AUTHORIZED_CONFIRM_TOKEN,
        maxBudgetInr: 325,
        taskFilter: ["mate_interpret"],
        modelFilter: ["gpt-6-luna"],
        providerKeyAvailable: () => true,
        runStatePath: statePath,
        writeReports: false,
        probeAdapters: {
          openai: async () => ({
            rawText: "OK",
            inputTokens: 10,
            outputTokens: 2,
            latencyMs: 25,
            httpStatus: 200,
          }),
          anthropic: async () => {
            throw new Error("Unused");
          },
          google: async () => {
            throw new Error("Unused");
          },
        },
        engineOptions: {
          adapters: {
            openai: async () => {
              const midState = readLiveRunState(statePath);
              observedMidRunStatus = midState?.status || null;
              observedMidRunProbes = midState?.probesCompleted ?? -1;
              return {
                rawText: JSON.stringify({
                  tasks: [],
                  needsClarification: true,
                  clarificationQuestion: "Which chest pain patient: Bed 2 or Bed 5?",
                  confidence: "HIGH",
                }),
                inputTokens: 80,
                outputTokens: 25,
                latencyMs: 50,
                httpStatus: 200,
              };
            },
            anthropic: async () => {
              throw new Error("Unused");
            },
            google: async () => {
              throw new Error("Unused");
            },
          },
        },
      });

      assert.equal(observedMidRunStatus, "in_progress");
      assert.equal(observedMidRunProbes, 1);
      const completedState = readLiveRunState(statePath);
      assert.ok(completedState);
      assert.equal(completedState!.status, "completed");
      assert.equal(completedState!.probesCompleted, 1);
      assert.equal(completedState!.callsCompleted, 1);

      // Simulate mid-run SIGKILL leaving "interrupted" state with NO final report written
      writeLiveRunStateAtomic(statePath, {
        runId: "crash-test-1",
        status: "interrupted",
        startedAt: new Date().toISOString(),
        lastUpdatedAt: new Date().toISOString(),
        pid: 99999,
        authorizedBudgetInr: 325,
        liveReportPath: missingReport,
        probesCompleted: 4,
        callsCompleted: 2,
        actualSpentInr: 3.25,
        remainingHeadroomInr: 321.75,
        lastEvent: "simulated_sigkill_mid_run",
      });

      assert.equal(existsSync(missingReport), false);
      await assert.rejects(
        () =>
          launchAuthorizedLiveBenchmarkWorker({
            authorizationToken: AUTHORIZED_CONFIRM_TOKEN,
            authorizedBudgetInr: 325,
            liveReportPath: missingReport,
            runStatePath: statePath,
          }),
        (err: any) =>
          err instanceof LiveBenchmarkInterruptedError &&
          err.code === "LIVE_BENCHMARK_INTERRUPTED" &&
          err.runState.actualSpentInr === 3.25
      );

      // Verify disabled HTTP route returns 410 Gone
      const handler = createAuthorizedLiveBenchmarkHandler({
        env: { NODE_ENV: "development", ENABLE_PHASE3C_DIAGNOSTIC: "true" },
      });
      const res: any = {
        statusCode: 200,
        headers: {} as Record<string, string>,
        body: null,
        setHeader(k: string, v: string) {
          this.headers[k.toLowerCase()] = v;
          return this;
        },
        status(c: number) {
          this.statusCode = c;
          return this;
        },
        json(b: any) {
          this.body = b;
          return this;
        },
      };
      await handler({ user: { uid: "admin", email: "varahgrp@gmail.com", email_verified: true }, body: {} } as any, res);
      assert.equal(res.statusCode, 410);
      assert.equal(res.body.code, "LIVE_BENCHMARK_ENDPOINT_DISABLED");
      assert.equal(res.headers["cache-control"], "no-store");
      assert.equal(isPhase3cLiveExecutionEnabled({}), false);
      assert.ok(phase3cDiagnosticRouter);
    });

    // ── STEP 8: Targeted 39-Pair Dry-Run & Historical Report Preservation ─────
    await test("3C4-S8-01: Targeted Phase 3C.4 dry-run covers exact 39 non-passing pairs with 0 paid calls and preserves historical Phase 3C.3 reports", async () => {
      const targeted = await runIsolatedClinicalAiBenchmark({
        dryRun: true,
        pairFilter: PHASE3C4_TARGETED_REBENCHMARK_PAIRS,
        maxRetriesPerCall: 1,
        writeReports: false,
      });
      assert.equal(targeted.config.dryRun, true);
      assert.equal(targeted.totals.totalPlannedCalls, 39);
      assert.equal(targeted.totals.totalExecutedCalls, 0);
      assert.equal(targeted.totals.actualExpenditureInr, 0);
      assert.ok(
        targeted.budgetScenarios.singleRunWithRetriesAndProbesInr < 314.4286,
        `Targeted ceiling ₹${targeted.budgetScenarios.singleRunWithRetriesAndProbesInr} must fit inside ₹314.43 remaining budget`
      );

      // Verify historical Phase 3C.3 live reports remain permanently intact
      const liveJson = resolve("benchmark-results/phase3c3-live-report.json");
      const liveMd = resolve("benchmark-results/phase3c3-live-report.md");
      assert.equal(existsSync(liveJson), true);
      assert.equal(existsSync(liveMd), true);
      assert.equal(statSync(liveJson).size, 209615);
      assert.equal(statSync(liveMd).size, 20060);
      const parsedHist = JSON.parse(readFileSync(liveJson, "utf8"));
      assert.equal(parsedHist.totals.totalPlannedCalls, 47);
      assert.equal(parsedHist.totals.actualExpenditureInr, 10.5714);
    });
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nPhase 3C.4 Offline Verification Suite: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
