/**
 * verify_clinical_ai_phase3a.ts
 *
 * Phase 3A regression tests reproducing all 7 confirmed audit findings BEFORE fixes,
 * plus verification of the isolated benchmark runner dry-run & spending-cap controls.
 *
 * Zero paid API calls, zero production Firebase writes.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";

import { CREDIT_COSTS } from "./src/lib/pricing.ts";
import { executeClinicalAiTask, type EngineOptions } from "./server/aiEngine/engine.ts";
import { MODEL_CATALOG, getTaskPolicy, validateModelForTaskPolicy } from "./server/aiEngine/policies.ts";
import { ProviderAdapterError, callOpenAIAdapter } from "./server/aiEngine/adapters.ts";
import type { AdapterCallParams, AdapterCallResult, ProviderAdapterFn } from "./server/aiEngine/types.ts";
import { createScribeChatHandler, createScribeExtractHandler } from "./server/routes/phase2Handlers.ts";
import { createHandoverParseStructuredHandler, validateHandoverImageTransmissionRequest } from "./server/routes/extraction.routes.ts";
import { createMateInterpretHandler } from "./server/routes/mate.routes.ts";
import { logAiUsage, setAiUsageSinkForTests } from "./server/services/aiUsage.ts";
import * as opMod from "./src/utils/operationId.ts";
import { runIsolatedClinicalAiBenchmark } from "./clinical_ai_benchmark_runner.ts";

// ── Minimal transactional mock Firestore ──────────────────────────────────────

function createMockDb(initialCases: Record<string, any> = {}) {
  const state = {
    users: {
      "doc-1": { uid: "doc-1", email: "doc1@hospital.in", role: "ER Doctor", aiCredits: 100, hospitalId: "hosp-a" },
    } as Record<string, any>,
    teamMembers: {
      "doc-1": { uid: "doc-1", hospitalId: "hosp-a", status: "active", membershipVerified: true },
    } as Record<string, any>,
    cases: { ...structuredClone(initialCases) } as Record<string, any>,
    receipts: {} as Record<string, any>,
    creditUsage: [] as any[],
  };

  let txQueue = Promise.resolve();
  const makeRef = (col: string, id: string) => ({
    id,
    path: `${col}/${id}`,
    async get() {
      const store =
        col === "users"
          ? state.users
          : col === "team_members"
          ? state.teamMembers
          : col === "cases"
          ? state.cases
          : col === "creditChargeIdempotency"
          ? state.receipts
          : {};
      const row = store[id];
      return { exists: Boolean(row), id, data: () => (row ? structuredClone(row) : undefined) };
    },
    async set(data: any, opts?: { merge?: boolean }) {
      const store =
        col === "users" ? state.users : col === "cases" ? state.cases : col === "creditChargeIdempotency" ? state.receipts : {};
      store[id] = opts?.merge && store[id] ? { ...store[id], ...structuredClone(data) } : structuredClone(data);
    },
    async update(data: any) {
      const store = col === "users" ? state.users : col === "cases" ? state.cases : state.receipts;
      if (!store[id]) throw new Error(`Missing ${col}/${id}`);
      store[id] = { ...store[id], ...structuredClone(data) };
    },
  });

  const db = {
    state,
    collection(col: string) {
      return { doc: (id: string) => makeRef(col, id) };
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const p = txQueue.then(async () => {
        const writes: Array<() => void> = [];
        const tx = {
          get: (ref: any) => ref.get(),
          set: (ref: any, data: any, opts?: { merge?: boolean }) => {
            writes.push(() => {
              const [col, id] = String(ref.path).split("/");
              if (col === "creditChargeIdempotency") {
                state.receipts[id] = opts?.merge && state.receipts[id] ? { ...state.receipts[id], ...structuredClone(data) } : structuredClone(data);
              } else if (col === "creditUsage") {
                state.creditUsage.push({ id, ...structuredClone(data) });
              } else if (col === "users") {
                state.users[id] = opts?.merge && state.users[id] ? { ...state.users[id], ...structuredClone(data) } : structuredClone(data);
              }
            });
          },
          update: (ref: any, data: any) => {
            writes.push(() => {
              const [col, id] = String(ref.path).split("/");
              if (col === "users") state.users[id] = { ...state.users[id], ...structuredClone(data) };
              if (col === "creditChargeIdempotency") state.receipts[id] = { ...state.receipts[id], ...structuredClone(data) };
            });
          },
        };
        const out = await fn(tx);
        for (const w of writes) w();
        return out;
      });
      txQueue = p.then(() => undefined, () => undefined);
      return p;
    },
  };
  return db;
}

function makeReqRes(opts: { body?: any; headers?: Record<string, string>; uid?: string; hospitalId?: string }) {
  const req: any = {
    body: opts.body || {},
    headers: opts.headers || {},
    user: {
      uid: opts.uid || "doc-1",
      email: "doc1@hospital.in",
      email_verified: true,
      hospitalId: opts.hospitalId ?? "hosp-a",
    },
  };
  const res = new EventEmitter() as any;
  res.statusCode = 200;
  res.locals = { creditCheckStatus: "charge" };
  res.bodyJson = undefined;
  res.status = (c: number) => {
    res.statusCode = c;
    return res;
  };
  res.json = (p: any) => {
    res.bodyJson = p;
    res.emit("finish");
    return res;
  };
  return { req, res };
}

function makeImagePayload(rawImage: string, overrides: Record<string, any> = {}) {
  const sha = createHash("sha256").update(rawImage, "utf8").digest("hex");
  return {
    image: rawImage,
    mimeType: "image/jpeg",
    imageApprovedForTransmission: true,
    imageDeidentificationReview: {
      reviewedByClinician: true,
      phiRemovedConfirmed: true,
      redactionMethod: "cropped_redacted",
      imageSha256: sha,
      reviewedAt: new Date().toISOString(),
    },
    ...overrides,
  };
}

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err: any) {
    failed += 1;
    console.log(`  FAIL  ${name}\n        ${err?.message || err}`);
  }
}

async function run() {
  console.log("=== Phase 3A Regression & Audit Verification ===");
  const origEnv = { ...process.env };
  const origFetch = globalThis.fetch;
  const sinkRows: any[] = [];
  setAiUsageSinkForTests(async (row) => {
    sinkRows.push(row);
  });

  try {
    // ── Finding 1: OpenAI reasoning-enabled requests must NOT send temperature ──
    await test("3A-01. OpenAI Responses API reasoning-enabled request omits temperature and captures reasoning/cache tokens", async () => {
      process.env.OPENAI_API_KEY = "sk-test-dummy-no-network";
      const capturedBodies: any[] = [];
      globalThis.fetch = (async (_url: any, init: any) => {
        capturedBodies.push(JSON.parse(String(init?.body || "{}")));
        return new Response(
          JSON.stringify({
            id: "resp_test",
            status: "completed",
            output: [{ type: "message", content: [{ type: "output_text", text: "{\"ok\":true}" }] }],
            usage: {
              input_tokens: 120,
              output_tokens: 45,
              input_tokens_details: { cached_tokens: 30 },
              output_tokens_details: { reasoning_tokens: 20 },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }) as typeof fetch;

      const params: AdapterCallParams = {
        model: MODEL_CATALOG["gpt-6.2-sol"],
        systemPrompt: "Extract clinical JSON.",
        userPrompt: "40M headache BP 120/80",
        temperature: 0.0,
        maxOutputTokens: 1000,
        timeoutMs: 5000,
        effort: "medium",
      };
      const out = await callOpenAIAdapter(params);
      assert.equal(capturedBodies.length, 1);
      assert.equal("temperature" in capturedBodies[0], false, "Reasoning-enabled OpenAI Responses request must NOT include temperature");
      assert.deepEqual(capturedBodies[0].reasoning, { effort: "medium" });
      assert.equal(out.thoughtTokens, 20, "Must capture reasoning_tokens as thoughtTokens");
      assert.equal(out.cachedInputTokens, 30, "Must capture cached_tokens as cachedInputTokens");
    });

    // ── Finding 2: Isolated test-only Astra execution path without production approval ──
    await test("3A-02. Astra executes via explicit isolated benchmark EngineOptions without setting AI_ASTRA_BENCHMARK_APPROVED", async () => {
      delete process.env.AI_ASTRA_BENCHMARK_APPROVED;
      const policy = getTaskPolicy("advanced_documentation", "candidate_modernized");

      // Production policy check MUST still reject Astra
      const prodCheck = validateModelForTaskPolicy(policy, "gpt-6.3-astra", { benchmarkGateApproved: true } as any);
      assert.equal(prodCheck.allowed, false, "Production/client-supplied context must NEVER bypass Astra benchmark gate");

      // Isolated benchmark EngineOptions MUST permit Astra without mutating process.env
      let calledModel = "";
      const mockAdapter: ProviderAdapterFn = async (p): Promise<AdapterCallResult> => {
        calledModel = p.model.id;
        return {
          rawText: JSON.stringify({
            demographics: { age: 40, ageUnit: "years", sex: "Male" },
            chiefComplaint: "Headache",
            symptoms: ["Headache"],
            vitals: { bp: "120/80" },
            events: [],
            drugs: [],
            labs: [],
            plan: [],
          }),
          inputTokens: 10,
          outputTokens: 20,
          latencyMs: 5,
        };
      };

      const res = await executeClinicalAiTask(
        {
          taskId: "advanced_documentation",
          mode: "candidate_modernized",
          overrideModelLadder: ["gpt-6.3-astra"],
          sourceText: "40M headache BP 120/80",
          skipUsageLogging: true,
        },
        {
          adapters: { openai: mockAdapter },
          isolatedBenchmarkEvaluation: {
            authorizedBy: "isolated_benchmark_runner",
            allowedModelIds: ["gpt-6.3-astra"],
          },
        } as EngineOptions
      );
      assert.equal(calledModel, "gpt-6.3-astra");
      assert.equal(process.env.AI_ASTRA_BENCHMARK_APPROVED, undefined, "Production env flag must remain unset");
      assert.notEqual(res.verificationStatus, "policy_blocked");
    });

    // ── Finding 3: Scribe Chat pre-execution idempotency & payload binding ──
    await test("3A-03. /api/scribe-chat enforces pre-execution idempotency & payload binding across full turn", async () => {
      process.env.AI_ENGINE_CASE_SHEET_ENABLED = "true";
      const db = createMockDb();
      let extractCalls = 0;
      const handler = createScribeChatHandler({
        db,
        engineOptions: {
          adapters: {
            openai: async () => {
              extractCalls += 1;
              await new Promise((r) => setTimeout(r, 20));
              return {
                rawText: JSON.stringify({
                  demographics: { age: 45, ageUnit: "years", sex: "Male" },
                  chiefComplaint: "Fever",
                  symptoms: ["Fever"],
                  vitals: { hr: 102 },
                  events: [],
                  drugs: [],
                  labs: [],
                  plan: [],
                }),
                inputTokens: 10,
                outputTokens: 20,
                latencyMs: 20,
              };
            },
          },
        },
      });

      const r1Pair = makeReqRes({
        headers: { "x-idempotency-key": "scribe-turn-1" },
        body: { userInput: "45M fever HR 102", caseId: "c1", patientAgeYears: 45 },
      });
      const r2Pair = makeReqRes({
        headers: { "x-idempotency-key": "scribe-turn-1" },
        body: { userInput: "45M fever HR 102", caseId: "c1", patientAgeYears: 45 },
      });
      await Promise.all([handler(r1Pair.req, r1Pair.res), handler(r2Pair.req, r2Pair.res)]);
      assert.equal(r1Pair.res.statusCode, 200);
      assert.equal(r2Pair.res.statusCode, 200);
      assert.equal(extractCalls, 1, "Concurrent duplicate Scribe Chat turns must execute model ONLY ONCE");
      assert.equal(db.state.users["doc-1"].aiCredits, 100 - CREDIT_COSTS.scribe_chat);

      // Reusing same key with different payload MUST return 409 IDEMPOTENCY_CONFLICT before running model
      const conflictPair = makeReqRes({
        headers: { "x-idempotency-key": "scribe-turn-1" },
        body: { userInput: "62F chest pain BP 90/60", caseId: "c1", patientAgeYears: 62 },
      });
      await handler(conflictPair.req, conflictPair.res);
      assert.equal(conflictPair.res.statusCode, 409, "Reused Scribe Chat key with different payload must return 409");
      assert.equal(conflictPair.res.bodyJson?.code, "IDEMPOTENCY_CONFLICT");
      assert.equal(extractCalls, 1, "Conflicting Scribe Chat key must NEVER invoke AI provider");
    });

    // ── Finding 4: Completed operation recovery after restart & client handling ──
    await test("3A-04. ALREADY_COMPLETED returns explicit recovery metadata & client helper clears stale key", async () => {
      process.env.AI_ENGINE_CASE_SHEET_ENABLED = "true";
      const db = createMockDb();
      const adapter: ProviderAdapterFn = async () => ({
        rawText: JSON.stringify({
          demographics: { age: 40, ageUnit: "years", sex: "Male" },
          chiefComplaint: "Headache",
          symptoms: ["Headache"],
          vitals: { bp: "120/80" },
          events: [],
          drugs: [],
          labs: [],
          plan: [],
        }),
        inputTokens: 10,
        outputTokens: 20,
        latencyMs: 5,
      });
      const h1 = createScribeExtractHandler({ db, engineOptions: { adapters: { openai: adapter } } });
      const first = makeReqRes({
        headers: { "x-idempotency-key": "restart-op-1" },
        body: { dictation: "40M headache BP 120/80" },
      });
      await h1(first.req, first.res);
      assert.equal(first.res.statusCode, 200);

      // Simulate restart with fresh handler + fresh DB wrapper pointing to persisted state
      const h2 = createScribeExtractHandler({ db: { ...db }, engineOptions: { adapters: { openai: adapter } } });
      const replay = makeReqRes({
        headers: { "x-idempotency-key": "restart-op-1" },
        body: { dictation: "40M headache BP 120/80" },
      });
      await h2(replay.req, replay.res);
      assert.equal(replay.res.statusCode, 409);
      assert.equal(replay.res.bodyJson?.code, "ALREADY_COMPLETED");
      assert.equal(replay.res.bodyJson?.alreadyCompleted, true, "Must include explicit alreadyCompleted recovery flag");
      assert.equal(replay.res.bodyJson?.duplicate, true, "Must include explicit duplicate flag");

      // Client helper must clear stale operation key and return clear recovery copy
      const testScope = "test_already_completed_scope";
      const k1 = opMod.getOrCreateClientOperationId(testScope, { a: 1 });
      const handled = (opMod as any).handleAlreadyCompletedOperation?.(testScope, replay.res.statusCode, replay.res.bodyJson);
      assert.equal(handled?.isAlreadyCompleted, true, "operationId.ts must expose handleAlreadyCompletedOperation");
      const k2 = opMod.getOrCreateClientOperationId(testScope, { a: 1 });
      assert.notEqual(k2, k1, "After ALREADY_COMPLETED recovery, next submission must rotate to a fresh operation ID");

      // Verify frontend callers invoke handleAlreadyCompletedOperation
      for (const file of [
        "src/components/QuickDischargeIntake.tsx",
        "src/components/HandoverView.tsx",
        "src/components/VoiceScribeChatView.tsx",
        "src/components/CaseSheetView.tsx",
        "src/components/DischargeSummaryView.tsx",
        "src/utils/caseSummaryHpi.ts",
        "src/mate/mateInterpreterClient.ts",
      ]) {
        const src = fs.readFileSync(file, "utf8");
        assert.match(src, /handleAlreadyCompletedOperation/, `${file} must handle ALREADY_COMPLETED recovery`);
      }
    });

    // ── Finding 5: Approved Handover image idempotency using server-computed digest ──
    await test("3A-05. Approved Handover image route enforces execution idempotency bound to server-computed SHA-256 digest", async () => {
      const db = createMockDb();
      let visionCalls = 0;
      const handler = createHandoverParseStructuredHandler({
        db,
        runImageVision: async () => {
          visionCalls += 1;
          await new Promise((r) => setTimeout(r, 20));
          return {
            name: "Bed 4",
            ageGender: "52M",
            triage: "P2 (Urgent)",
            vitals: "HR 88",
            presentingComplaint: "Abdominal pain",
            rawNotes: "Bed 4 abdominal pain",
            structuredSBAR: { situation: "Bed 4", background: "", assessment: "HR 88", recommendation: "Obs" },
          };
        },
      });

      const imgA = "data_image_A_synthetic_bytes_0001";
      const imgB = "data_image_B_synthetic_bytes_0002";
      const checkA = validateHandoverImageTransmissionRequest(makeImagePayload(imgA));
      assert.equal(checkA.allowed, true);
      assert.equal(
        (checkA as any).imageSha256,
        createHash("sha256").update(imgA, "utf8").digest("hex"),
        "Validator must return server-computed imageSha256"
      );

      // Concurrent duplicate approved image requests -> ONLY 1 vision call
      const p1 = makeReqRes({ headers: { "x-idempotency-key": "img-op-1" }, body: makeImagePayload(imgA) });
      const p2 = makeReqRes({ headers: { "x-idempotency-key": "img-op-1" }, body: makeImagePayload(imgA) });
      await Promise.all([handler(p1.req, p1.res), handler(p2.req, p2.res)]);
      assert.equal(p1.res.statusCode, 200);
      assert.equal(p2.res.statusCode, 200);
      assert.equal(visionCalls, 1, "Duplicate approved Handover image calls must invoke vision ONLY ONCE");

      // Reusing key with DIFFERENT image bytes -> 409 IDEMPOTENCY_CONFLICT
      const conflict = makeReqRes({ headers: { "x-idempotency-key": "img-op-1" }, body: makeImagePayload(imgB) });
      await handler(conflict.req, conflict.res);
      assert.equal(conflict.res.statusCode, 409, "Reusing image idempotency key with different image bytes must return 409");
      assert.equal(conflict.res.bodyJson?.code, "IDEMPOTENCY_CONFLICT");
      assert.equal(visionCalls, 1);

      // Idempotency records must NEVER persist raw image bytes
      assert.equal(JSON.stringify(db.state.receipts).includes(imgA), false, "Raw image bytes must never enter billing records");
    });

    // ── Finding 6: MATE revision freshness at final clinical write boundary ──
    await test("3A-06. MATE re-verifies revision freshness AFTER async interpretation AND at final case write boundary", async () => {
      process.env.AI_ENGINE_MATE_ENABLED = "true";
      const db = createMockDb({
        "case-1": {
          id: "case-1",
          hospitalId: "hosp-a",
          workspaceType: "hospital",
          ownerUid: "doc-1",
          revision: 3,
          updatedAt: "2026-12-18T10:00:00.000Z",
          patient: { bedNumber: "4" },
        },
      });

      // Mutate case revision MID-FLIGHT during interpretWithModel!
      const handler = createMateInterpretHandler({
        db,
        engineOptions: {
          adapters: {
            openai: async () => {
              db.state.cases["case-1"].revision = 4;
              db.state.cases["case-1"].updatedAt = "2026-12-18T10:00:05.000Z";
              return {
                rawText: JSON.stringify({
                  conversationalReply: "Noted for Bed 4.",
                  patientReference: { type: "CURRENT", value: null },
                  tasks: [{ type: "DOCUMENT_CLINICAL_UPDATE", accessMode: "WRITE", sourceText: "SpO2 94%" }],
                  needsClarification: false,
                  confidence: "HIGH",
                }),
                inputTokens: 10,
                outputTokens: 20,
                latencyMs: 5,
              };
            },
          },
        },
      });

      const pair = makeReqRes({
        body: {
          utterance: "SpO2 94%",
          inUseCaseId: "case-1",
          focusCaseId: "case-1",
          caseWorkspaceId: "hosp-a",
          expectedCaseRevision: 3,
          expectedUpdatedAt: "2026-12-18T10:00:00.000Z",
          conversationContext: { currentPatient: { bed: "4" } },
          censusCases: [{ id: "case-1", bedNo: "4" }],
        },
      });
      await handler(pair.req, pair.res);
      assert.equal(pair.res.statusCode, 409, "Mid-flight revision change before final write authorization MUST return 409 STALE_CONTEXT");
      assert.equal(pair.res.bodyJson?.code, "STALE_CONTEXT");
      assert.equal(pair.res.bodyJson?.mateContract?.writeAuthorization?.authorized, false);

      // Verify shared freshness check is also wired at client final write boundary
      const appSrc = fs.readFileSync("src/App.tsx", "utf8");
      assert.match(appSrc, /checkCaseRevisionFreshness/, "src/App.tsx handleSaveExtractedVoiceCase must verify revision freshness before write");
      const chatSrc = fs.readFileSync("src/components/VoiceScribeChatView.tsx", "utf8");
      assert.match(chatSrc, /expectedCaseRevision:/, "VoiceScribeChatView.tsx must pass expectedCaseRevision at apply boundary");
    });

    // ── Finding 7: Benchmark telemetry hard-isolated from production Firestore ──
    await test("3A-07. AI_BENCHMARK_ISOLATED=true prevents logAiUsage from ever writing to production Firestore when sink is unset", async () => {
      process.env.AI_BENCHMARK_ISOLATED = "true";
      setAiUsageSinkForTests(null);
      let droppedCount = 0;
      const before = sinkRows.length;
      // Should NOT throw, NOT attempt production Firestore write; must isolate safely
      logAiUsage({
        provider: "google",
        model: "gemini-4-hydrogen",
        feature: "/benchmark/dry",
        inputTokens: 100,
        outputTokens: 50,
        ok: true,
        httpStatus: 200,
        latencyMs: 120,
      });
      const mod: any = await import("./server/services/aiUsage.ts");
      assert.equal(typeof mod.isBenchmarkTelemetryIsolated, "function", "aiUsage.ts must export isBenchmarkTelemetryIsolated");
      assert.equal(mod.isBenchmarkTelemetryIsolated(), true);
      droppedCount = sinkRows.length - before;
      assert.equal(droppedCount, 0, "With sink unset & AI_BENCHMARK_ISOLATED=true, must not leak into any sink or Firestore");
      // Re-install test sink
      setAiUsageSinkForTests(async (row) => {
        sinkRows.push(row);
      });
    });

    // ── Benchmark Runner Tests (3A-08 .. 3A-11) ─────────────────────────────
    await test("3A-08. Benchmark runner defaults to dry-run and refuses live execution without explicit auth + budget", async () => {
      delete process.env.AI_ASTRA_BENCHMARK_APPROVED;
      delete process.env.GEMINI_NEON_QUOTA_CONFIRMED;
      const reportDefault = await runIsolatedClinicalAiBenchmark({
        writeReports: false,
      });
      assert.equal(reportDefault.config.dryRun, true);
      assert.equal(reportDefault.config.liveAuthorizationStatus, "dry_run_default");
      assert.equal(reportDefault.totals.totalExecutedCalls, 0);
      assert.ok(reportDefault.totals.totalPlannedCalls > 0);
      assert.equal(reportDefault.isolationMode.aiBenchmarkIsolated, true);
      assert.equal(reportDefault.isolationMode.productionFirestoreWrites, 0);
      assert.equal(process.env.AI_ASTRA_BENCHMARK_APPROVED, undefined, "Must never mutate AI_ASTRA_BENCHMARK_APPROVED");
      assert.equal(process.env.GEMINI_NEON_QUOTA_CONFIRMED, undefined, "Must never mutate GEMINI_NEON_QUOTA_CONFIRMED");

      // Attempt dryRun:false without authorization token -> MUST reject to dry-run!
      const reportRejected = await runIsolatedClinicalAiBenchmark({
        dryRun: false,
        liveAuthorized: true,
        authorizationToken: "WRONG_TOKEN",
        maxBudgetInr: 100,
        writeReports: false,
      });
      assert.equal(reportRejected.config.dryRun, true);
      assert.equal(reportRejected.config.liveAuthorizationStatus, "rejected_missing_authorization");
      assert.equal(reportRejected.totals.totalExecutedCalls, 0);
    });

    await test("3A-09. Benchmark runner enforces single-model zero-silent-fallback & never scores key-unset/quota-limited models as clinically inferior", async () => {
      let adapterCalls = 0;
      const failingQuotaAdapter: ProviderAdapterFn = async (p) => {
        adapterCalls += 1;
        throw new ProviderAdapterError({
          code: "QUOTA_OR_RATE_LIMIT",
          provider: p.model.provider,
          model: p.model.id,
          httpStatus: 429,
          message: "HTTP 429 quota exceeded limit: 0",
        });
      };
      const report = await runIsolatedClinicalAiBenchmark({
        dryRun: false,
        liveAuthorized: true,
        authorizationToken: "DR_NEERAJ_AUTHORIZED",
        maxBudgetInr: 500,
        mode: "single_model",
        taskFilter: ["handover_parse"],
        modelFilter: ["gpt-6.2-sol", "gemini-4-neon"],
        providerKeyAvailable: (p) => p === "google", // openai unset, google quota-limited
        engineOptions: {
          adapters: {
            openai: failingQuotaAdapter,
            anthropic: failingQuotaAdapter,
            google: failingQuotaAdapter,
          },
        },
        writeReports: false,
      });
      const solRec = report.records.find((r) => r.modelId === "gpt-6.2-sol");
      const neonRec = report.records.find((r) => r.modelId === "gemini-4-neon");
      assert.equal(solRec?.status, "blocked_key_unset");
      assert.equal(solRec?.clinicallyScored, false, "Key-unset model must NEVER be clinically scored");
      assert.equal(neonRec?.status, "quota_limited");
      assert.equal(neonRec?.clinicallyScored, false, "Quota-limited model must NEVER be clinically scored");
      assert.equal(neonRec?.fallbackUsed, false, "single_model mode must NEVER silently fall back");
      assert.equal(adapterCalls, 1, "Exactly 1 provider attempt (zero silent fallback)");
    });

    await test("3A-10. Benchmark runner enforces hard pre-request budget cap", async () => {
      let calls = 0;
      const mockAdapter: ProviderAdapterFn = async () => {
        calls += 1;
        return { rawText: "{}", inputTokens: 100, outputTokens: 100, latencyMs: 5 };
      };
      const report = await runIsolatedClinicalAiBenchmark({
        dryRun: false,
        liveAuthorized: true,
        authorizationToken: "DR_NEERAJ_AUTHORIZED",
        maxBudgetInr: 0.05, // smaller than any single call worst-case cost
        mode: "single_model",
        taskFilter: ["advanced_documentation"],
        modelFilter: ["gpt-6.3-astra"],
        providerKeyAvailable: () => true,
        engineOptions: { adapters: { openai: mockAdapter } },
        writeReports: false,
      });
      assert.equal(calls, 0, "Pre-request cap must block call before dispatch");
      assert.equal(report.totals.totalBudgetExceeded, 1);
      assert.equal(report.records[0]?.status, "budget_exceeded");
      assert.equal(report.records[0]?.clinicallyScored, false);
    });

    await test("3A-11. Benchmark runner evaluates Astra via isolated option without mutating prod env flag and blocks OpenAI on clinical_qa", async () => {
      delete process.env.AI_ASTRA_BENCHMARK_APPROVED;
      let astraCalled = false;
      const mockOpenAi: ProviderAdapterFn = async (p) => {
        if (p.model.id === "gpt-6.3-astra") astraCalled = true;
        return {
          rawText: JSON.stringify({
            demographics: { age: 68, ageUnit: "years", sex: "Male" },
            chiefComplaint: "Acute decompensated heart failure",
            symptoms: ["Acute decompensated heart failure"],
            vitals: { hr: 112, bp: "168/94", rr: 28, spo2: 88, o2Delivery: "NIV BiPAP 10/5" },
            labs: [
              { name: "Cr", value: "2.4", unit: "mg/dL" },
              { name: "K+", value: "5.2", unit: "mEq/L" },
              { name: "BNP", value: "1450", unit: "pg/mL" },
            ],
            drugs: [{ name: "Furosemide", dose: "40 mg", route: "IV", status: "given", time: "09:30" }],
            events: [],
            plan: ["repeat BMP at 4 hours", "cardiology consult"],
          }),
          inputTokens: 200,
          outputTokens: 150,
          thoughtTokens: 40,
          cachedInputTokens: 60,
          latencyMs: 12,
        };
      };
      const report = await runIsolatedClinicalAiBenchmark({
        dryRun: false,
        liveAuthorized: true,
        authorizationToken: "DR_NEERAJ_AUTHORIZED",
        maxBudgetInr: 100,
        mode: "single_model",
        taskFilter: ["advanced_documentation"],
        modelFilter: ["gpt-6.3-astra"],
        providerKeyAvailable: () => true,
        engineOptions: { adapters: { openai: mockOpenAi } },
        writeReports: false,
      });
      assert.equal(astraCalled, true, "Astra must run via isolatedBenchmarkEvaluation");
      assert.equal(process.env.AI_ASTRA_BENCHMARK_APPROVED, undefined, "Production Astra env flag must stay unset");
      assert.equal(report.records[0]?.thoughtTokens, 40, "Must capture reasoning tokens");
      assert.equal(report.records[0]?.cachedInputTokens, 60, "Must capture cached input tokens");
      assert.ok(report.totals.localTelemetryEventsCaptured >= 1, "Telemetry must hit local isolated sink");

      // Policy restriction: even isolated benchmark runner cannot run OpenAI on Sonnet-only clinical_qa
      const qaCheck = validateModelForTaskPolicy(
        getTaskPolicy("clinical_qa", "candidate_modernized"),
        "gpt-6.3-astra",
        {},
        { authorizedBy: "isolated_benchmark_runner", allowedModelIds: ["gpt-6.3-astra"] }
      );
      assert.equal(qaCheck.allowed, false, "Sonnet-only clinical_qa must stay forbidden for OpenAI even in benchmark mode");
    });
  } finally {
    setAiUsageSinkForTests(null);
    globalThis.fetch = origFetch;
    for (const k of Object.keys(process.env)) {
      if (!(k in origEnv)) delete process.env[k];
    }
    Object.assign(process.env, origEnv);
  }

  console.log(`Phase 3A Regression Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
