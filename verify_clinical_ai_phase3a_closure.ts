/**
 * verify_clinical_ai_phase3a_closure.ts
 *
 * Phase 3A Final Pre-Benchmark Closure regression suite reproducing all 7 residual findings:
 *   3AC-01: Provider-specific token accounting (no double-counted OpenAI reasoning tokens; separate cache read/write rates)
 *   3AC-02: Benchmark budget enforcement (actual enforced provider maxOutputTokens, schema + system overhead,
 *           full fallback ladder reservation, failed/incomplete billable responses counted)
 *   3AC-03: Approved Handover image atomic idempotent billing before returning paid output
 *   3AC-04: Scribe Chat idempotency bound to complete clinical payload digest (revision, context, conversation; zero raw PHI stored)
 *   3AC-05: Completed-result recovery after worker change / restart (honest recovery metadata & zero silent recharge)
 *   3AC-06: Complete MATE revision protection (discharge preparation, missing revision metadata, deleted/changed cases, local draft preserved)
 *   3AC-07: Benchmark output distinguishes raw vs validated output & compares production baseline models alongside candidates
 *
 * Zero paid API calls, zero production Firebase writes.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";

import { CREDIT_COSTS } from "./src/lib/pricing.ts";
import { executeClinicalAiTask } from "./server/aiEngine/engine.ts";
import { buildBillingIdempotencyKey } from "./server/aiEngine/billing.ts";
import { withExecutionIdempotency } from "./server/aiEngine/routeBilling.ts";
import { createScribeChatHandler, createScribeExtractHandler } from "./server/routes/phase2Handlers.ts";
import { createHandoverParseStructuredHandler } from "./server/routes/extraction.routes.ts";
import { createMateInterpretHandler } from "./server/routes/mate.routes.ts";
import { checkCaseRevisionFreshness } from "./src/mate/mateWriteTargetGate.ts";
import * as aiPrices from "./server/services/aiPrices.ts";
import { setAiUsageSinkForTests } from "./server/services/aiUsage.ts";
import type { ProviderAdapterFn } from "./server/aiEngine/types.ts";
import { runIsolatedClinicalAiBenchmark, SYNTHETIC_BENCHMARK_FIXTURES } from "./clinical_ai_benchmark_runner.ts";

function createMockDb(opts?: {
  users?: Record<string, any>;
  cases?: Record<string, any>;
  failCreditTx?: boolean;
}) {
  const state = {
    users: structuredClone(
      opts?.users || {
        "doc-1": { uid: "doc-1", email: "doc1@hospital.in", role: "ER Doctor", aiCredits: 100, hospitalId: "hosp-a" },
      }
    ),
    teamMembers: {
      "doc-1": { uid: "doc-1", hospitalId: "hosp-a", status: "active", membershipVerified: true },
    } as Record<string, any>,
    cases: structuredClone(opts?.cases || {}),
    receipts: {} as Record<string, any>,
    creditUsage: [] as any[],
  };

  let txQueue = Promise.resolve();
  const makeRef = (col: string, id: string) => ({
    id,
    path: `${col}/${id}`,
    async get() {
      const store: Record<string, any> =
        col === "users"
          ? state.users
          : col === "team_members"
          ? state.teamMembers
          : col === "cases"
          ? state.cases
          : col === "creditChargeIdempotency"
          ? state.receipts
          : {};
      const d = store[id];
      return { exists: d !== undefined, id, data: () => (d !== undefined ? structuredClone(d) : undefined) };
    },
  });

  const db = {
    _state: state,
    collection(col: string) {
      return {
        doc(id: string) {
          return makeRef(col, id);
        },
        async add(data: any) {
          if (col === "creditUsage") state.creditUsage.push(structuredClone(data));
          return { id: `auto-${Date.now()}` };
        },
      };
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const run = async () => {
        const pendingSets: Array<{ col: string; id: string; data: any; merge?: boolean }> = [];
        const tx = {
          async get(ref: any) {
            const [col, id] = String(ref.path).split("/");
            if (opts?.failCreditTx && col === "users") {
              throw new Error("Simulated Firestore transaction failure");
            }
            return makeRef(col, id).get();
          },
          set(ref: any, data: any, setOpts?: { merge?: boolean }) {
            const [col, id] = String(ref.path).split("/");
            if (opts?.failCreditTx && col === "users") {
              throw new Error("Simulated Firestore transaction failure");
            }
            pendingSets.push({ col, id, data: structuredClone(data), merge: setOpts?.merge });
          },
          update(ref: any, data: any) {
            const [col, id] = String(ref.path).split("/");
            if (opts?.failCreditTx && col === "users") {
              throw new Error("Simulated Firestore transaction failure");
            }
            pendingSets.push({ col, id, data: structuredClone(data), merge: true });
          },
        };
        const out = await fn(tx);
        for (const op of pendingSets) {
          const store: Record<string, any> =
            op.col === "users"
              ? state.users
              : op.col === "cases"
              ? state.cases
              : op.col === "creditChargeIdempotency"
              ? state.receipts
              : state.teamMembers;
          if (op.merge && store[op.id]) {
            store[op.id] = { ...store[op.id], ...op.data };
          } else {
            store[op.id] = op.data;
          }
        }
        return out;
      };
      const p = txQueue.then(run, run);
      txQueue = p.then(() => undefined, () => undefined);
      return p;
    },
  };
  return db;
}

function makeReqRes(opts: {
  uid?: string;
  body?: any;
  headers?: Record<string, string>;
  locals?: Record<string, any>;
}) {
  const req: any = {
    user: { uid: opts.uid || "doc-1", email: "doc1@hospital.in", email_verified: false },
    body: opts.body || {},
    headers: opts.headers || {},
    originalUrl: "/api/test",
    method: "POST",
    header(k: string) {
      return this.headers[k.toLowerCase()];
    },
  };
  const res: any = new EventEmitter();
  res.statusCode = 200;
  res.bodyJson = null;
  res.locals = opts.locals || {};
  res.status = (c: number) => {
    res.statusCode = c;
    return res;
  };
  res.json = (p: any) => {
    res.bodyJson = p;
    return res;
  };
  return { req, res };
}

function makeApprovedImagePayload(imageBytes: string, extra: Record<string, any> = {}) {
  const sha = createHash("sha256").update(imageBytes, "utf8").digest("hex");
  return {
    image: imageBytes,
    mimeType: "image/jpeg",
    imageApprovedForTransmission: true,
    imageDeidentificationReview: {
      reviewedByClinician: true,
      phiRemovedConfirmed: true,
      redactionMethod: "cropped_redacted",
      imageSha256: sha,
      reviewedAt: new Date().toISOString(),
    },
    ...extra,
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
    console.error(`  FAIL  ${name}\n        ${err?.message || err}`);
  }
}

async function run() {
  console.log("=== Phase 3A Final Pre-Benchmark Closure Verification ===");
  const origEnv = { ...process.env };
  const usageRows: any[] = [];
  setAiUsageSinkForTests(async (row) => {
    usageRows.push(row);
  });

  try {
    // ── 3AC-01: Provider-specific token accounting ──────────────────────────
    await test("3AC-01. OpenAI outputTokens NOT double-counted with reasoning tokens & cache read/write rates priced separately", async () => {
      process.env.AI_BENCHMARK_ISOLATED = "true";
      // OpenAI: output_tokens (1000) ALREADY includes reasoning_tokens (600)
      const calcFn = (aiPrices as any).calculateProviderTokenCostInr;
      assert.equal(typeof calcFn, "function", "aiPrices.ts must export calculateProviderTokenCostInr");

      const openaiCost = calcFn({
        provider: "openai",
        model: "gpt-6.2-sol",
        inputTokens: 2000,
        outputTokens: 1000,
        thoughtTokens: 600,
        cachedInputTokens: 1000,
      });
      // Compare against uncached full output=1000 (no double-counting 600 reasoning tokens!)
      const openaiNoCacheNoDouble = aiPrices.tokenCostInr("openai", "gpt-6.2-sol", 2000, 1000);
      assert.ok(
        openaiCost.costInr < openaiNoCacheNoDouble.costInr,
        `Cached OpenAI input must cost less than uncached (got ${openaiCost.costInr} vs ${openaiNoCacheNoDouble.costInr})`
      );
      assert.equal(openaiCost.billableOutputTokens, 1000, "OpenAI billableOutputTokens must NOT add thoughtTokens twice");

      // Engine must NOT double-count OpenAI reasoning tokens in usage logs or cost
      usageRows.length = 0;
      const resOpenAi = await executeClinicalAiTask(
        {
          taskId: "case_sheet_extract",
          mode: "candidate_modernized",
          overrideModelLadder: ["gpt-6-luna"],
          sourceText: "45M fever HR 102",
        },
        {
          adapters: {
            openai: async () => ({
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
              inputTokens: 1000,
              outputTokens: 500,
              thoughtTokens: 300,
              cachedInputTokens: 500,
              latencyMs: 10,
            }),
          },
        }
      );
      assert.equal(resOpenAi.ok, true);
      const lastUsage = usageRows[usageRows.length - 1];
      assert.equal(lastUsage?.outputTokens, 500, "Engine must log OpenAI outputTokens=500, NOT 800");

      // Anthropic: separate cache_creation (write) vs cache_read rates
      const anthropicWrite = calcFn({
        provider: "anthropic",
        model: "claude-sonnet-5-5",
        inputTokens: 2000, // total prompt (1000 uncached + 1000 cache write)
        outputTokens: 500,
        cacheCreationInputTokens: 1000,
        cacheReadInputTokens: 0,
      });
      const anthropicRead = calcFn({
        provider: "anthropic",
        model: "claude-sonnet-5-5",
        inputTokens: 2000, // total prompt (1000 uncached + 1000 cache read)
        outputTokens: 500,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 1000,
      });
      assert.ok(
        anthropicWrite.costInr > anthropicRead.costInr,
        `Anthropic cache write (${anthropicWrite.costInr}) must cost more than cache read (${anthropicRead.costInr})`
      );

      // Google: total_thought_tokens IS billed separately on top of total_output_tokens
      const googleCost = calcFn({
        provider: "google",
        model: "gemini-4-hydrogen",
        inputTokens: 1000,
        outputTokens: 400,
        thoughtTokens: 300,
        cachedInputTokens: 400,
      });
      assert.equal(googleCost.billableOutputTokens, 700, "Google Gemini must sum outputTokens + thoughtTokens");
    });

    // ── 3AC-02: Benchmark budget enforcement ────────────────────────────────
    await test("3AC-02. Benchmark reserves full enforced provider limits, schema overhead, entire fallback ladder, and counts failed billable calls", async () => {
      // Fallback reliability mode must reserve budget for ALL ladder models, not just ladder[0]
      const fallbackDry = await runIsolatedClinicalAiBenchmark({
        dryRun: true,
        mode: "fallback_reliability",
        policyMode: "candidate_modernized",
        taskFilter: ["discharge_summary"],
        writeReports: false,
      });
      assert.ok(
        fallbackDry.plannedMatrix.length >= 2,
        `fallback_reliability must plan/reserve ALL fallback ladder models (got ${fallbackDry.plannedMatrix.length})`
      );
      const modelIds = fallbackDry.plannedMatrix.map((r) => r.modelId);
      assert.ok(modelIds.includes("gpt-6.2-sol"), "Must include primary gpt-6.2-sol");
      assert.ok(modelIds.includes("claude-sonnet-5-5"), "Must include fallback claude-sonnet-5-5");

      // Single-model reservation must use policy.maxOutputTokens (4500 for discharge_summary), NOT smaller custom cap
      const solDry = await runIsolatedClinicalAiBenchmark({
        dryRun: true,
        mode: "single_model",
        policyMode: "candidate_modernized",
        taskFilter: ["discharge_summary"],
        modelFilter: ["gpt-6.2-sol"],
        writeReports: false,
      });
      assert.equal(
        solDry.records[0]?.outputTokens,
        4500,
        "Pre-call reservation must use actual enforced policy maxOutputTokens (4500), not smaller custom estimate"
      );

      // Failed validation response that returned tokens MUST be counted in actualExpenditureInr
      const failReport = await runIsolatedClinicalAiBenchmark({
        dryRun: false,
        liveAuthorized: true,
        authorizationToken: "DR_NEERAJ_AUTHORIZED",
        maxBudgetInr: 100,
        mode: "single_model",
        taskFilter: ["case_sheet_extract"],
        modelFilter: ["gpt-6-luna"],
        providerKeyAvailable: () => true,
        engineOptions: {
          adapters: {
            openai: async () => ({
              rawText: JSON.stringify({ invalid: true }), // fails clinical validation but still billed!
              inputTokens: 1000,
              outputTokens: 500,
              latencyMs: 10,
            }),
          },
        },
        writeReports: false,
      });
      assert.equal(failReport.records[0]?.status, "evaluated_validation_failed");
      assert.ok(
        failReport.totals.actualExpenditureInr > 0,
        "Validation-failed billable provider responses must count toward actualExpenditureInr"
      );
    });

    // ── 3AC-03: Approved Handover image atomic idempotent billing ───────────
    await test("3AC-03. Approved Handover image enforces atomic idempotent billing & blocks paid output on insufficient credits / tx failure", async () => {
      const dbOk = createMockDb();
      let visionCalls = 0;
      const expectedCost = CREDIT_COSTS.handover_parse;
      assert.ok(expectedCost > 0, "CREDIT_COSTS.handover_parse must be > 0 for this test");

      const handlerOk = createHandoverParseStructuredHandler({
        db: dbOk,
        runImageVision: async () => {
          visionCalls += 1;
          return {
            name: "Bed 2",
            ageGender: "48M",
            triage: "P2 (Urgent)",
            vitals: "HR 92",
            presentingComplaint: "Chest discomfort",
            rawNotes: "Bed 2 chest discomfort",
            structuredSBAR: { situation: "Bed 2", background: "", assessment: "HR 92", recommendation: "ECG" },
          };
        },
      });

      const body = makeApprovedImagePayload("synthetic_billed_image_bytes_101");
      const req1 = makeReqRes({ headers: { "x-idempotency-key": "img-bill-1" }, body });
      const req2 = makeReqRes({ headers: { "x-idempotency-key": "img-bill-1" }, body });
      await Promise.all([handlerOk(req1.req, req1.res), handlerOk(req2.req, req2.res)]);
      assert.equal(visionCalls, 1, "Concurrent approved image calls must run vision exactly once");
      assert.equal(req1.res.statusCode, 200);
      assert.equal(req2.res.statusCode, 200);
      assert.equal(
        dbOk._state.users["doc-1"].aiCredits,
        100 - expectedCost,
        `Approved image must atomically deduct ${expectedCost} credit(s) exactly once`
      );
      assert.equal(req1.res.locals.aiEngineBillingHandled, true, "Must suppress double-charging in meterCredits middleware");

      // Insufficient credits -> 402, NO paid output returned!
      const dbPoor = createMockDb({
        users: { "doc-1": { uid: "doc-1", email: "doc1@hospital.in", role: "ER Doctor", aiCredits: 0, hospitalId: "hosp-a" } },
      });
      const handlerPoor = createHandoverParseStructuredHandler({
        db: dbPoor,
        runImageVision: async () => ({ name: "Bed 2", rawNotes: "Should not be returned unpaid" }),
      });
      const poorCall = makeReqRes({
        headers: { "x-idempotency-key": "img-bill-poor" },
        body: makeApprovedImagePayload("synthetic_billed_image_bytes_102"),
      });
      await handlerPoor(poorCall.req, poorCall.res);
      assert.equal(poorCall.res.statusCode, 402, "Insufficient credits must return 402 before returning paid output");
      assert.equal(poorCall.res.bodyJson?.success, false);
      assert.equal(poorCall.res.bodyJson?.data, undefined, "Must NEVER return paid image data when billing fails");

      // Billing transaction failure -> 503 BILLING_TRANSACTION_FAILED, lock released (0 charge)
      const dbTxFail = createMockDb({ failCreditTx: true });
      const handlerTxFail = createHandoverParseStructuredHandler({
        db: dbTxFail,
        runImageVision: async () => ({ name: "Bed 2", rawNotes: "Should not be returned" }),
      });
      const failCall = makeReqRes({
        headers: { "x-idempotency-key": "img-bill-txfail" },
        body: makeApprovedImagePayload("synthetic_billed_image_bytes_103"),
      });
      await handlerTxFail(failCall.req, failCall.res);
      assert.equal(failCall.res.statusCode, 503, "Transaction failure must return 503 BILLING_TRANSACTION_FAILED");
      assert.equal(failCall.res.bodyJson?.code, "BILLING_TRANSACTION_FAILED");
      assert.equal(failCall.res.bodyJson?.data, undefined);
    });

    // ── 3AC-04: Scribe Chat full clinical payload digest binding ────────────
    await test("3AC-04. Scribe Chat idempotency binds to full case revision, clinical context, and conversation content without storing raw PHI", async () => {
      process.env.AI_ENGINE_CASE_SHEET_ENABLED = "true";
      const db = createMockDb();
      const adapter: ProviderAdapterFn = async () => ({
        rawText: JSON.stringify({
          demographics: { age: 50, ageUnit: "years", sex: "Male" },
          chiefComplaint: "Fever",
          symptoms: ["Fever"],
          vitals: { hr: 100 },
          events: [],
          drugs: [],
          labs: [],
          plan: [],
        }),
        inputTokens: 20,
        outputTokens: 30,
        latencyMs: 5,
      });
      const handler = createScribeChatHandler({ db, engineOptions: { adapters: { openai: adapter } } });

      const baseBody = {
        userInput: "Update HR 100",
        caseId: "case-50",
        expectedCaseRevision: 1,
        caseContext: { allergies: "None", presentingComplaint: "Fever" },
        messages: [
          { role: "user", content: "Patient Name: Rahul Sharma unique PHI token" },
          { role: "assistant", content: "Noted" },
        ],
      };

      const call1 = makeReqRes({ headers: { "x-idempotency-key": "sc-full-1" }, body: baseBody });
      await handler(call1.req, call1.res);
      assert.equal(call1.res.statusCode, 200);

      // Verify zero raw PHI stored in Firestore idempotency receipt!
      const storedReceipts = JSON.stringify(db._state.receipts);
      assert.ok(!storedReceipts.includes("Rahul Sharma"), "Idempotency store must NEVER persist raw clinical text or patient names");
      assert.ok(!storedReceipts.includes("Update HR 100"), "Idempotency store must store SHA-256 digest only, not raw utterance");

      // Changed caseRevision with same key -> 409 IDEMPOTENCY_CONFLICT
      const revConflict = makeReqRes({
        headers: { "x-idempotency-key": "sc-full-1" },
        body: { ...baseBody, expectedCaseRevision: 2 },
      });
      await handler(revConflict.req, revConflict.res);
      assert.equal(revConflict.res.statusCode, 409, "Changing expectedCaseRevision must trigger IDEMPOTENCY_CONFLICT");

      // Changed earlier conversation message (not just last!) -> 409 IDEMPOTENCY_CONFLICT
      const msgConflict = makeReqRes({
        headers: { "x-idempotency-key": "sc-full-1" },
        body: {
          ...baseBody,
          messages: [
            { role: "user", content: "Different earlier message" },
            { role: "assistant", content: "Noted" },
          ],
        },
      });
      await handler(msgConflict.req, msgConflict.res);
      assert.equal(msgConflict.res.statusCode, 409, "Changing earlier conversation message must trigger IDEMPOTENCY_CONFLICT");

      // Changed caseContext -> 409 IDEMPOTENCY_CONFLICT
      const ctxConflict = makeReqRes({
        headers: { "x-idempotency-key": "sc-full-1" },
        body: { ...baseBody, caseContext: { allergies: "Penicillin", presentingComplaint: "Fever" } },
      });
      await handler(ctxConflict.req, ctxConflict.res);
      assert.equal(ctxConflict.res.statusCode, 409, "Changing caseContext must trigger IDEMPOTENCY_CONFLICT");
    });

    // ── 3AC-05: Completed-result recovery after worker change / restart ─────
    await test("3AC-05. Completed-result recovery returns honest recovery state after restart & recovers when result store has entry (0 recharge)", async () => {
      process.env.AI_ENGINE_CASE_SHEET_ENABLED = "true";
      const db = createMockDb();
      let calls = 0;
      const adapter: ProviderAdapterFn = async () => {
        calls += 1;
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
          inputTokens: 15,
          outputTokens: 25,
          latencyMs: 5,
        };
      };

      const h1 = createScribeExtractHandler({ db, engineOptions: { adapters: { openai: adapter } } });
      const first = makeReqRes({
        headers: { "x-idempotency-key": "rec-op-1" },
        body: { dictation: "40M headache BP 120/80" },
      });
      await h1(first.req, first.res);
      assert.equal(first.res.statusCode, 200);
      const balAfterFirst = db._state.users["doc-1"].aiCredits;

      // Simulate cold worker / restart with fresh db wrapper (no in-process LRU hit)
      const h2 = createScribeExtractHandler({ db: { ...db }, engineOptions: { adapters: { openai: adapter } } });
      const replay = makeReqRes({
        headers: { "x-idempotency-key": "rec-op-1" },
        body: { dictation: "40M headache BP 120/80" },
      });
      await h2(replay.req, replay.res);
      assert.equal(replay.res.statusCode, 409);
      assert.equal(replay.res.bodyJson?.code, "ALREADY_COMPLETED");
      assert.equal(replay.res.bodyJson?.resultRecovered, false, "Must honestly state resultRecovered: false when not in recovery store");
      assert.equal(replay.res.bodyJson?.chargeProtection, "no_additional_credit_charged");
      assert.equal(db._state.users["doc-1"].aiCredits, balAfterFirst, "Must NEVER charge a second time after restart");
      assert.equal(calls, 1, "Must NEVER re-invoke AI provider for already-completed key");

      // Also verify withExecutionIdempotency with a shared cross-worker recovery store returns actual recovered payload!
      const sharedRecovery = new Map<string, { payloadHash: string; value: any; cachedAt: number }>();
      const outA = await withExecutionIdempotency({
        db: { ...db },
        uid: "doc-1",
        workspaceId: "hosp-a",
        taskId: "case_sheet_extract",
        requestId: "rec-shared-1",
        payloadHash: "hash-abc",
        recoveryStore: sharedRecovery,
        execute: async () => ({ shouldComplete: true, finalizeCost: 1, value: { summary: "Recovered payload" } }),
      } as any);
      assert.equal(outA.status, "executed");

      const outB = await withExecutionIdempotency({
        db: { ...db }, // simulates different worker instance!
        uid: "doc-1",
        workspaceId: "hosp-a",
        taskId: "case_sheet_extract",
        requestId: "rec-shared-1",
        payloadHash: "hash-abc",
        recoveryStore: sharedRecovery,
        execute: async () => {
          throw new Error("Should not re-execute!");
        },
      } as any);
      assert.equal(outB.status, "replayed");
      assert.equal((outB.value as any)?.summary, "Recovered payload", "Cross-worker recovery store must return the real completed result");
    });

    // ── 3AC-06: Complete MATE revision protection ───────────────────────────
    await test("3AC-06. MATE rejects missing revision metadata, deleted cases mid-flight, and protects discharge preparation while preserving local drafts", async () => {
      process.env.AI_ENGINE_MATE_ENABLED = "true";

      // Pure gate: missing metadata on persistent case fails closed
      const missingMeta = checkCaseRevisionFreshness(
        { expectedRevision: 1 },
        { id: "c-1" },
        { requireMetadataOnPersistent: true } as any
      );
      assert.equal(missingMeta.fresh, false, "Missing revision metadata on persistent case must fail closed");
      assert.equal(missingMeta.reason, "missing_revision_metadata");

      // Server MATE: case deleted DURING async model interpretation must return 409 CASE_DELETED (authorized=false)
      const dbDel = createMockDb({
        cases: {
          "case-del-1": {
            id: "case-del-1",
            hospitalId: "hosp-a",
            workspaceType: "hospital",
            revision: 3,
            updatedAt: "2026-12-18T10:00:00.000Z",
          },
        },
      });
      const mateDelHandler = createMateInterpretHandler({
        db: dbDel,
        engineOptions: {
          adapters: {
            openai: async () => {
              // Simulate another clinician deleting the case while model is thinking!
              delete dbDel._state.cases["case-del-1"];
              return {
                rawText: JSON.stringify({
                  conversationalReply: "Updated vitals",
                  tasks: [{ type: "UPDATE_VITALS", vitals: { hr: 98 } }],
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
      const delCall = makeReqRes({
        body: {
          utterance: "Set HR 98",
          focusCaseId: "case-del-1",
          inUseCaseId: "case-del-1",
          expectedCaseRevision: 3,
          expectedUpdatedAt: "2026-12-18T10:00:00.000Z",
        },
      });
      await mateDelHandler(delCall.req, delCall.res);
      assert.equal(delCall.res.statusCode, 409, "Deleted case mid-flight must return 409, never authorize write");
      assert.equal(delCall.res.bodyJson?.code, "CASE_DELETED");
      assert.equal(delCall.res.bodyJson?.mateContract?.writeAuthorization?.authorized, false);

      // Server MATE: persistent case missing revision metadata with explicit expectation fails closed
      const dbNoRev = createMockDb({
        cases: {
          "case-norev": {
            id: "case-norev",
            hospitalId: "hosp-a",
            workspaceType: "hospital",
          },
        },
      });
      const mateNoRev = createMateInterpretHandler({ db: dbNoRev, engineOptions: { adapters: {} } });
      const noRevCall = makeReqRes({
        body: {
          utterance: "Set HR 98",
          focusCaseId: "case-norev",
          inUseCaseId: "case-norev",
          expectedCaseRevision: 1,
        },
      });
      await mateNoRev(noRevCall.req, noRevCall.res);
      assert.equal(noRevCall.res.statusCode, 409, "Persistent case missing revision metadata must fail closed with 409");

      // Local draft preserved cleanly (draft- case ID not blocked)
      const draftCall = makeReqRes({
        body: {
          utterance: "Fever 3 days",
          focusCaseId: "draft-local-1",
          inUseCaseId: "draft-local-1",
          isNewDraft: true,
        },
      });
      await mateNoRev(draftCall.req, draftCall.res);
      assert.equal(draftCall.res.statusCode, 200, "Local draft behavior must remain preserved");

      // Static wiring check: App.tsx onPrepareDischarge forwards revision expectations & handleSaveExtractedVoiceCase checks deletion
      const appSrc = fs.readFileSync("src/App.tsx", "utf8");
      assert.match(appSrc, /onPrepareDischarge=\{\s*async[\s\S]{0,700}expectedCaseRevision/, "App.tsx onPrepareDischarge must forward expectedCaseRevision");
      assert.match(appSrc, /!liveSnap\.exists\(\)/, "App.tsx handleSaveExtractedVoiceCase must reject deleted persistent cases");
      const scribeSrc = fs.readFileSync("src/components/VoiceScribeChatView.tsx", "utf8");
      assert.match(scribeSrc, /handleApplyDischarge[\s\S]{0,600}expectedCaseRevision/, "VoiceScribeChatView.tsx handleApplyDischarge must forward revision metadata");
    });

    // ── 3AC-07: Benchmark raw vs validated output & production baseline models ──
    await test("3AC-07. Benchmark records distinct raw vs validated output and compares production_baseline models alongside candidates", async () => {
      // Every fixture must include baseline models alongside candidate models
      for (const f of SYNTHETIC_BENCHMARK_FIXTURES) {
        assert.ok(
          Array.isArray((f as any).baselineModels) && (f as any).baselineModels.length >= 1,
          `Fixture ${f.id} must define baselineModels for production baseline comparison`
        );
      }

      const dryReport = await runIsolatedClinicalAiBenchmark({
        dryRun: true,
        includeBaselineComparison: true,
        writeReports: false,
      } as any);
      const groups = new Set(dryReport.plannedMatrix.map((r: any) => r.modelGroup));
      assert.ok(groups.has("production_baseline"), "Planned matrix must include production_baseline models");
      assert.ok(groups.has("candidate_modernized"), "Planned matrix must include candidate_modernized models");

      // Live (mocked) execution captures distinct rawOutputText vs validatedOutput
      const mockRaw = JSON.stringify({
        demographics: { age: 54, ageUnit: "years", sex: "Male" },
        chiefComplaint: "Fever and rigors",
        symptoms: ["Fever", "rigors"],
        allergies: "Penicillin (rash)",
        vitals: { hr: 118, bp: "92/60", rr: 24, spo2: 94, temp: "102.4 F" },
        drugs: [{ name: "Ceftriaxone", dose: "2g", route: "IV", status: "given", time: "10:15" }],
        labs: [{ name: "blood culture", status: "pending" }],
        events: [],
        plan: ["Pending blood culture"],
      });
      const liveMock = await runIsolatedClinicalAiBenchmark({
        dryRun: false,
        liveAuthorized: true,
        authorizationToken: "DR_NEERAJ_AUTHORIZED",
        maxBudgetInr: 100,
        taskFilter: ["case_sheet_extract"],
        modelFilter: ["gpt-6-luna"],
        providerKeyAvailable: () => true,
        engineOptions: {
          adapters: {
            openai: async () => ({
              rawText: mockRaw,
              inputTokens: 200,
              outputTokens: 150,
              latencyMs: 10,
            }),
          },
        },
        writeReports: false,
      });
      const rec: any = liveMock.records[0];
      assert.equal(rec.rawOutputText, mockRaw, "Benchmark record must retain distinct rawOutputText");
      assert.ok(rec.validatedOutput && typeof rec.validatedOutput === "object", "Benchmark record must retain distinct validatedOutput object");
    });
  } finally {
    setAiUsageSinkForTests(null);
    for (const k of Object.keys(process.env)) {
      if (!(k in origEnv)) delete process.env[k];
    }
    Object.assign(process.env, origEnv);
  }

  console.log(`Phase 3A Closure Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
