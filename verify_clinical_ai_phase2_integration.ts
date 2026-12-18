/**
 * verify_clinical_ai_phase2_integration.ts
 *
 * Comprehensive Phase 2 End-to-End Integration Verification Suite:
 * Exercises actual Express middleware (`meterCredits`) and route handlers across
 * Case Sheet, Discharge Summary, Handover, and MATE with mocked AI adapters and
 * an in-memory transactional Firestore mock.
 *
 * Live vendor APIs, Firebase Emulator, and live browser tests are NOT run here.
 */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";

import { CREDIT_COSTS } from "./src/lib/pricing.ts";
import { meterCredits } from "./server/services/creditMeter.ts";
import { setAiUsageSinkForTests } from "./server/services/aiUsage.ts";
import {
  isCaseSheetEngineEnabled,
  isDischargeEngineEnabled,
  isHandoverEngineEnabled,
  isMateEngineEnabled,
  resolveSectionExecutionConfig,
  stripClientGateOverrides,
} from "./server/aiEngine/featureGates.ts";
import { NO_AI_WORKFLOWS, getDefaultPolicyMode } from "./server/aiEngine/policies.ts";
import { ProviderAdapterError } from "./server/aiEngine/adapters.ts";
import type { EngineOptions } from "./server/aiEngine/engine.ts";
import type { AdapterCallResult, ProviderAdapterFn } from "./server/aiEngine/types.ts";
import {
  createAiDischargeHandler,
  createHandoverChatHandler,
  createHandoverCompileSheetHandler,
  createScribeChatHandler,
  createScribeExtractHandler,
  createVoiceDictationHandler,
} from "./server/routes/phase2Handlers.ts";
import {
  createDischargeSummaryGenerateHandler,
  createDischargeSummaryHandler,
  createHandoverParseStructuredHandler,
  createVoiceExtractClinicalHandler,
} from "./server/routes/extraction.routes.ts";
import { createHpiFromCaseHandler } from "./server/routes/hpi.routes.ts";
import { createMateInterpretHandler } from "./server/routes/mate.routes.ts";

// ── Test harness helpers ─────────────────────────────────────────────────────

interface MockFirestoreState {
  users: Record<string, Record<string, any>>;
  teamMembers: Record<string, Record<string, any>>;
  hospitalSubscriptions: Record<string, Record<string, any>>;
  billingReceipts: Record<string, Record<string, any>>;
  creditUsageLogs: any[];
}

function createTransactionalMockDb(initial?: Partial<MockFirestoreState>) {
  const state: MockFirestoreState = {
    users: {
      "doc-1": { uid: "doc-1", email: "doc1@hospital.in", role: "ER Doctor", aiCredits: 100, hospitalId: "hosp-a" },
      "doc-team": { uid: "doc-team", email: "team@hospital.in", role: "ER Doctor", aiCredits: 25, hospitalId: "hosp-free" },
    },
    teamMembers: {
      "doc-1": { uid: "doc-1", hospitalId: "hosp-a", status: "active", membershipVerified: true },
      "doc-team": { uid: "doc-team", hospitalId: "hosp-free", status: "active", membershipVerified: true },
    },
    hospitalSubscriptions: {
      "hosp-free": { active: true, status: "active", plan: "enterprise", currentPeriodEnd: "2099-01-01T00:00:00.000Z" },
    },
    billingReceipts: {},
    creditUsageLogs: [],
    ...initial,
  };

  const docRefFor = (col: string, id: string) => ({
    id,
    path: `${col}/${id}`,
    async get() {
      const store =
        col === "users"
          ? state.users
          : col === "team_members"
          ? state.teamMembers
          : col === "hospital_subscriptions"
          ? state.hospitalSubscriptions
          : col === "creditChargeIdempotency" || col === "ai_billing_receipts"
          ? state.billingReceipts
          : {};
      const row = store[id];
      return {
        exists: Boolean(row),
        id,
        data: () => (row ? structuredClone(row) : undefined),
      };
    },
    async set(data: Record<string, any>, opts?: { merge?: boolean }) {
      const store =
        col === "users"
          ? state.users
          : col === "creditChargeIdempotency" || col === "ai_billing_receipts"
          ? state.billingReceipts
          : {};
      if (opts?.merge && store[id]) {
        store[id] = { ...store[id], ...data };
      } else {
        store[id] = { ...data };
      }
    },
    async update(data: Record<string, any>) {
      const store = col === "users" ? state.users : {};
      if (!store[id]) throw new Error(`Doc not found: ${col}/${id}`);
      store[id] = { ...store[id], ...data };
    },
  });

  // Serialize transactions cleanly via an async mutex to verify concurrent idempotency
  let txQueue = Promise.resolve();

  const db = {
    state,
    collection(col: string) {
      return {
        doc(id: string) {
          return docRefFor(col, id);
        },
        where(field: string, _op: string, val: any) {
          return {
            limit(_n: number) {
              return {
                async get() {
                  const source =
                    col === "team_members" ? Object.values(state.teamMembers) : [];
                  const hits = source.filter((r) => r[field] === val);
                  return {
                    empty: hits.length === 0,
                    docs: hits.map((h) => ({ data: () => structuredClone(h) })),
                  };
                },
              };
            },
          };
        },
        async add(data: any) {
          if (col === "credit_usage_logs") state.creditUsageLogs.push(structuredClone(data));
          return { id: `log-${state.creditUsageLogs.length}` };
        },
      };
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const run = txQueue.then(async () => {
        const stagedWrites: Array<() => void> = [];
        const tx = {
          async get(ref: any) {
            return ref.get();
          },
          set(ref: any, data: Record<string, any>) {
            stagedWrites.push(() => {
              const [col, id] = String(ref.path).split("/");
              if (col === "creditChargeIdempotency" || col === "ai_billing_receipts") state.billingReceipts[id] = { ...data };
              else if (col === "creditUsage") state.creditUsageLogs.push({ id, ...data });
              else if (col === "users") state.users[id] = { ...data };
            });
          },
          update(ref: any, data: Record<string, any>) {
            stagedWrites.push(() => {
              const [col, id] = String(ref.path).split("/");
              if (col === "users") {
                if (!state.users[id]) throw new Error("User missing in tx");
                state.users[id] = { ...state.users[id], ...data };
              }
            });
          },
        };
        const out = await fn(tx);
        for (const w of stagedWrites) w();
        return out;
      });
      txQueue = run.then(
        () => undefined,
        () => undefined
      );
      return run;
    },
  };
  return db;
}

function createMockReqRes(opts: {
  uid?: string;
  hospitalId?: string;
  body?: Record<string, any>;
  headers?: Record<string, string>;
  userOverrides?: Record<string, any>;
}) {
  const req: any = {
    body: opts.body || {},
    headers: opts.headers || {},
    ip: "127.0.0.1",
    user: {
      uid: opts.uid || "doc-1",
      email: "doc1@hospital.in",
      email_verified: true,
      hospitalId: opts.hospitalId ?? "hosp-a",
      ...(opts.userOverrides || {}),
    },
  };

  const emitter = new EventEmitter() as any;
  emitter.statusCode = 200;
  emitter.locals = {};
  emitter.bodyJson = undefined;
  emitter.headersSent = false;
  emitter.status = (code: number) => {
    emitter.statusCode = code;
    return emitter;
  };
  emitter.json = (payload: any) => {
    emitter.bodyJson = payload;
    emitter.headersSent = true;
    emitter.emit("finish");
    return emitter;
  };
  return { req, res: emitter };
}

async function invokeMeteredRoute(opts: {
  action: string | null;
  db: any;
  handler: (req: any, res: any) => Promise<any>;
  reqOpts: Parameters<typeof createMockReqRes>[0];
}) {
  const { req, res } = createMockReqRes(opts.reqOpts);
  let middlewareContinued = true;
  if (opts.action) {
    middlewareContinued = false;
    const mw = meterCredits(opts.action as any, () => opts.db);
    await new Promise<void>((resolve, reject) => {
      emitterFinishHook();
      function emitterFinishHook() {
        res.once("finish", () => resolve());
      }
      Promise.resolve(
        mw(req, res, () => {
          middlewareContinued = true;
          resolve();
        })
      ).catch(reject);
    });
  }
  if (middlewareContinued && !res.headersSent) {
    await opts.handler(req, res);
  }
  // Allow async finish listeners (baseline meterCredits deductCredits) to settle
  await new Promise((r) => setTimeout(r, 15));
  return { status: res.statusCode, json: res.bodyJson, locals: res.locals };
}

type MockAdapterOutcome =
  | { ok: true; rawText: string; inputTokens?: number; outputTokens?: number; latencyMs?: number }
  | { ok: false; errorCode?: "TIMEOUT" | "PROVIDER_ERROR" | "QUOTA_OR_RATE_LIMIT"; errorMessage?: string };

function makeAdapterEngineOptions(
  responder: (args: {
    provider: "openai" | "anthropic" | "google";
    model: string;
    systemPrompt?: string;
    userPrompt: string;
  }) => Promise<MockAdapterOutcome> | MockAdapterOutcome
): {
  engineOptions: EngineOptions;
  calls: Array<{ provider: string; model: string; systemPrompt?: string; userPrompt: string }>;
} {
  const calls: Array<{ provider: string; model: string; systemPrompt?: string; userPrompt: string }> = [];
  const makeAdapter = (provider: "openai" | "anthropic" | "google"): ProviderAdapterFn => {
    return async (params) => {
      calls.push({
        provider,
        model: params.model.id,
        systemPrompt: params.systemPrompt,
        userPrompt: params.userPrompt,
      });
      const out = await responder({
        provider,
        model: params.model.id,
        systemPrompt: params.systemPrompt,
        userPrompt: params.userPrompt,
      });
      if (!out.ok) {
        throw new ProviderAdapterError({
          code: out.errorCode || "PROVIDER_ERROR",
          provider,
          model: params.model.id,
          message: out.errorMessage || "Mock adapter error",
          retryable: true,
        });
      }
      const res: AdapterCallResult = {
        rawText: out.rawText,
        inputTokens: out.inputTokens ?? 120,
        outputTokens: out.outputTokens ?? 60,
        httpStatus: 200,
        latencyMs: out.latencyMs ?? 10,
      };
      return res;
    };
  };
  return {
    calls,
    engineOptions: {
      adapters: {
        openai: makeAdapter("openai"),
        anthropic: makeAdapter("anthropic"),
        google: makeAdapter("google"),
      },
    },
  };
}

function resetFlags() {
  delete process.env.AI_ENGINE_CASE_SHEET_ENABLED;
  delete process.env.AI_ENGINE_DISCHARGE_ENABLED;
  delete process.env.AI_ENGINE_HANDOVER_ENABLED;
  delete process.env.AI_ENGINE_MATE_ENABLED;
  delete process.env.AI_ASTRA_BENCHMARK_APPROVED;
  delete process.env.AI_ASTRA_PRIMARY_TASKS;
  delete process.env.GEMINI_NEON_QUOTA_CONFIRMED;
}

// ── Tests ────────────────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  try {
    resetFlags();
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  FAIL  ${name}\n        ${err?.stack || err?.message || err}`);
  } finally {
    resetFlags();
  }
}

async function run() {
  const capturedUsageEvents: any[] = [];
  setAiUsageSinkForTests(async (row) => {
    capturedUsageEvents.push(row);
  });
  try {
    console.log("=== Phase 2 Clinical AI Engine Integration Verification ===\n");

  await test("P2-01. All feature flags default to false and production_baseline stays active", () => {
    assert.equal(getDefaultPolicyMode(), "production_baseline");
    assert.equal(isCaseSheetEngineEnabled(), false);
    assert.equal(isDischargeEngineEnabled(), false);
    assert.equal(isHandoverEngineEnabled(), false);
    assert.equal(isMateEngineEnabled(), false);
    const cfg = resolveSectionExecutionConfig("case_sheet", "case_sheet_extract");
    assert.equal(cfg.engineEnabled, false);
    assert.equal(cfg.mode, "production_baseline");
  });

  await test("P2-02. Client overrides cannot enable candidate mode, Astra, or Neon gates", () => {
    const stripped = stripClientGateOverrides({
      dictation: "Fever 102 F",
      mode: "candidate_modernized",
      policyMode: "candidate_modernized",
      model: "gpt-6.3-astra",
      benchmarkGateApproved: true,
      geminiNeonQuotaConfirmed: true,
      useCandidateEngine: true,
      overrideModelLadder: ["gpt-6.3-astra"],
      aiCredits: 999999,
    });
    assert.equal(stripped.dictation, "Fever 102 F");
    for (const k of [
      "mode",
      "policyMode",
      "model",
      "benchmarkGateApproved",
      "geminiNeonQuotaConfirmed",
      "useCandidateEngine",
      "overrideModelLadder",
      "aiCredits",
    ]) {
      assert.equal(k in stripped, false, `${k} must be stripped`);
    }
    // Even if client tried, server config stays disabled:
    assert.equal(resolveSectionExecutionConfig("discharge_summary", "discharge_summary").mode, "production_baseline");
  });

  await test("P2-03. Case Sheet (/api/scribe-extract): flag off invokes baseline, zero candidate calls", async () => {
    const db = createTransactionalMockDb();
    let baselineCalls = 0;
    const { engineOptions, calls } = makeAdapterEngineOptions(async () => ({
      ok: true,
      provider: "openai",
      model: "gpt-6-luna",
      rawText: "{}",
      latencyMs: 5,
    }));

    const handler = createScribeExtractHandler({
      db,
      engineOptions,
      baselineHandler: async (_req, res) => {
        baselineCalls++;
        return res.json({ success: true, baseline: true });
      },
    });

    const r = await invokeMeteredRoute({
      action: "scribe_extract",
      db,
      handler,
      reqOpts: {
        body: { dictation: "55M chest pain 2h", mode: "candidate_modernized" },
      },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.baseline, true);
    assert.equal(baselineCalls, 1);
    assert.equal(calls.length, 0);
    assert.equal(db.state.users["doc-1"].aiCredits, 100 - CREDIT_COSTS.scribe_extract);
  });

  await test("P2-04. Case Sheet (/api/scribe-extract): candidate primary succeeds -> 0 fallback calls, single charge, neonatal days/kg preserved", async () => {
    process.env.AI_ENGINE_CASE_SHEET_ENABLED = "true";
    const db = createTransactionalMockDb();
    const { engineOptions, calls } = makeAdapterEngineOptions(async ({ model }) => ({
      ok: true,
      provider: "openai",
      model,
      latencyMs: 12,
      rawText: JSON.stringify({
        demographics: {
          age: 4,
          ageUnit: "days",
          weightKg: 3.1,
          sex: "Female",
        },
        chiefComplaint: "Poor feeding since morning",
        symptoms: ["Poor feeding"],
        allergies: "NKDA",
        vitals: { hr: 156, rr: 48, temp: "99.1°F" },
        events: [{ time: "Morning", description: "Poor feeding since morning" }],
        drugs: [],
        labs: [],
        plan: ["Pediatric evaluation", "GRBS check"],
      }),
    }));

    const handler = createScribeExtractHandler({ db, engineOptions });
    const r = await invokeMeteredRoute({
      action: "scribe_extract",
      db,
      handler,
      reqOpts: {
        headers: { "x-idempotency-key": "req-cs-1" },
        body: {
          dictation: "4 days old female baby, weight 3.1 kg, poor feeding since morning. NKDA. HR 156, RR 48, Temp 99.1 F. Plan pediatric evaluation and GRBS check.",
        },
      },
    });

    assert.equal(r.status, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].model, "gpt-6-luna");
    assert.equal(r.json.extracted.demographics.age, 4);
    assert.equal(r.json.extracted.demographics.ageUnit, "days");
    assert.equal(r.json.extracted.demographics.weightKg, 3.1);
    assert.equal(r.json.pediatricSafety.isPediatric, true);
    assert.equal(r.json.pediatricSafety.ageBand, "Neonate (0-1 month)");
    // Single charge only (no double-deduction from meterCredits finish hook):
    assert.equal(r.json.billing.committed, true);
    assert.equal(db.state.users["doc-1"].aiCredits, 100 - CREDIT_COSTS.scribe_extract);

    // Retry with exact same idempotency key does NOT double-charge:
    const retry = await invokeMeteredRoute({
      action: "scribe_extract",
      db,
      handler,
      reqOpts: {
        headers: { "x-idempotency-key": "req-cs-1" },
        body: {
          dictation: "4 days old female baby, weight 3.1 kg, poor feeding since morning. NKDA. HR 156, RR 48, Temp 99.1 F. Plan pediatric evaluation and GRBS check.",
        },
      },
    });
    assert.equal(retry.status, 200);
    assert.equal(db.state.users["doc-1"].aiCredits, 100 - CREDIT_COSTS.scribe_extract);
  });

  await test("P2-05. Case Sheet (/api/voice/extract-clinical & /api/voice-dictation): clinical validation rejection returns 422 and charges 0 credits", async () => {
    process.env.AI_ENGINE_CASE_SHEET_ENABLED = "true";
    const db = createTransactionalMockDb();
    // Simulate primary swapping HR and RR -> must fail clinical validation across retries and charge 0 credits!
    const { engineOptions } = makeAdapterEngineOptions(async ({ model, provider }) => ({
      ok: true,
      provider,
      model,
      latencyMs: 10,
      rawText: JSON.stringify({
        age: 42,
        ageUnit: "years",
        sex: "Male",
        chiefComplaint: "Fever",
        symptoms: ["Fever"],
        vitals: { hr: 22, rr: 118 },
        events: [],
        drugs: [],
        labs: [],
        plan: [],
      }),
    }));

    const voiceHandler = createVoiceExtractClinicalHandler({ db, engineOptions });
    const r1 = await invokeMeteredRoute({
      action: "voice_extract",
      db,
      handler: voiceHandler,
      reqOpts: {
        body: { transcript: "42yo male fever, HR 118, RR 22." },
      },
    });
    assert.equal(r1.status, 422);
    assert.equal(r1.json.success, false);
    assert.equal(r1.json.billing.chargeable, false);
    assert.equal(db.state.users["doc-1"].aiCredits, 100);

    const dictHandler = createVoiceDictationHandler({ db, engineOptions });
    const r2 = await invokeMeteredRoute({
      action: "voice_dictation",
      db,
      handler: dictHandler,
      reqOpts: {
        body: { speechText: "42yo male fever, HR 118, RR 22." },
      },
    });
    assert.equal(r2.status, 422);
    assert.equal(r2.json.billing.chargeable, false);
    assert.equal(db.state.users["doc-1"].aiCredits, 100);
  });

  await test("P2-06. Case Sheet (/api/case-sheet/hpi-from-case): primary fail falls back to claude-haiku-5-5", async () => {
    process.env.AI_ENGINE_CASE_SHEET_ENABLED = "true";
    const { engineOptions, calls } = makeAdapterEngineOptions(async ({ model, provider }) => {
      if (model === "gpt-6-luna") {
        return { ok: false, provider, model, latencyMs: 10, errorCode: "PROVIDER_ERROR", errorMessage: "down" };
      }
      return {
        ok: true,
        provider,
        model,
        latencyMs: 15,
        rawText: JSON.stringify({
          hpi: "He presented with fever and cough for 2 days.",
        }),
      };
    });

    const handler = createHpiFromCaseHandler({ engineOptions });
    const r = await invokeMeteredRoute({
      action: null,
      db: null,
      handler,
      reqOpts: {
        body: {
          sex: "Male",
          presentingComplaint: "Fever and cough for 2 days",
          symptoms: "Fever, cough",
        },
      },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.model, "claude-haiku-5-5");
    assert.equal(calls.length, 2);
    assert.match(r.json.hpi, /fever/i);
  });

  await test("P2-07. Case Sheet (/api/scribe-chat): clinical_qa stays strictly Sonnet-only and single scribe_chat deduction", async () => {
    process.env.AI_ENGINE_CASE_SHEET_ENABLED = "true";
    const db = createTransactionalMockDb();
    const { engineOptions, calls } = makeAdapterEngineOptions(async ({ model, provider, systemPrompt }) => {
      if ((systemPrompt || "").includes("Claude Sonnet ONLY")) {
        assert.equal(provider, "anthropic", "clinical_qa must run on Anthropic only");
        assert.equal(model, "claude-sonnet-5-5", "clinical_qa must use Claude Sonnet 5.5 only");
        return {
          ok: true,
          rawText: JSON.stringify({
            summary: "Consider sepsis workup and early lactate trending.",
            differentials: ["Urosepsis"],
            watchFor: ["Hypotension"],
            references: ["Surviving Sepsis Campaign"],
          }),
        };
      }
      return {
        ok: true,
        rawText: JSON.stringify({
          chiefComplaint: "Fever 102 F",
          symptoms: ["Fever 102 F"],
          vitals: { temp: "102 F" },
          events: [],
          drugs: [],
          labs: [],
          plan: [],
        }),
      };
    });

    const handler = createScribeChatHandler({ db, engineOptions });
    const r = await invokeMeteredRoute({
      action: "scribe_chat",
      db,
      handler,
      reqOpts: {
        headers: { "x-idempotency-key": "req-chat-1" },
        body: {
          userInput: "Patient has fever 102 F, what differentials should I consider?",
          includeReasoning: true,
          caseId: "C-101",
          patientAgeYears: 38,
        },
      },
    });
    assert.equal(r.status, 200);
    assert.ok(calls.some((c) => c.provider === "anthropic" && c.model === "claude-sonnet-5-5"));
    assert.equal(db.state.users["doc-1"].aiCredits, 100 - CREDIT_COSTS.scribe_chat);
  });

  await test("P2-08. Discharge Summary (/api/ai-discharge, /api/discharge-summary, /api/discharge-summary/generate): arrival vs discharge vitals + reject invented ER infusion in discharge meds", async () => {
    process.env.AI_ENGINE_DISCHARGE_ENABLED = "true";
    const db = createTransactionalMockDb();

    // Case A: valid summary preserving arrival & discharge vitals separately
    const validEngine = makeAdapterEngineOptions(async ({ model, provider }) => ({
      ok: true,
      provider,
      model,
      latencyMs: 18,
      rawText: JSON.stringify({
        presentingComplaints: ["Chest pain"],
        vitalsOnArrival: { bp: "90/60", hr: 118, spo2: 94 },
        vitalsAtDischarge: { bp: "122/78", hr: 82, spo2: 98 },
        investigationsSummary: "ECG: NSR",
        courseInHospital: "Hydrated and stabilized in ER; pain resolved.",
        diagnosisAtDischarge: ["Gastritis"],
        dischargeMedications: ["Tab Pantoprazole 40 mg OD"],
        disposition: "Discharged home",
        conditionAtDischarge: "Stable",
        followUpAdvice: "OPD review in 3 days",
      }),
    }));

    const aiDisHandler = createAiDischargeHandler({ db, engineOptions: validEngine.engineOptions });
    const okRes = await invokeMeteredRoute({
      action: "ai_discharge",
      db,
      handler: aiDisHandler,
      reqOpts: {
        body: {
          caseData: {
            patient: { age: 44, gender: "Male", presentingComplaint: "Chest pain" },
            vitals: { bp: "90/60", hr: 118, spo2: 94 },
            dispositionDetails: { dischargeVitals: { bp: "122/78", hr: 82, spo2: 98 }, dispositionType: "Discharged home" },
            treatments: [{ drugName: "Noradrenaline", dose: "5 mcg/min", route: "IV" }],
            dischargeInfo: {
              primaryDiagnosis: "Gastritis",
              conditionAtDischarge: "Stable",
              dischargeMedications: "Tab Pantoprazole 40 mg OD",
            },
          },
        },
      },
    });
    assert.equal(okRes.status, 200);
    assert.equal(validEngine.calls[0].model, "gpt-6.2-sol");
    assert.deepEqual(okRes.json.data.vitalsOnArrival.bp, "90/60");
    assert.deepEqual(okRes.json.data.vitalsAtDischarge.bp, "122/78");
    assert.equal(db.state.users["doc-1"].aiCredits, 100 - CREDIT_COSTS.ai_discharge);

    // Case B: AI tries to leak ER Noradrenaline into outpatient dischargeMedications -> must fail 422 & charge 0
    const badEngine = makeAdapterEngineOptions(async ({ model, provider }) => ({
      ok: true,
      provider,
      model,
      latencyMs: 14,
      rawText: JSON.stringify({
        presentingComplaints: ["Chest pain"],
        vitalsOnArrival: { bp: "90/60", hr: 118 },
        courseInHospital: "Treated with IV Noradrenaline.",
        diagnosisAtDischarge: ["Gastritis"],
        dischargeMedications: ["Inj Noradrenaline 5 mcg/min IV"],
        disposition: "Discharged home",
        conditionAtDischarge: "Stable",
        followUpAdvice: "Follow up",
      }),
    }));

    const disGenHandler = createDischargeSummaryGenerateHandler({ db, engineOptions: badEngine.engineOptions });
    const badRes = await invokeMeteredRoute({
      action: "discharge_summary",
      db,
      handler: disGenHandler,
      reqOpts: {
        body: {
          rawText: "44M chest pain. Arrival BP 90/60 HR 118. Given IV Noradrenaline infusion in ER. Diagnosis Gastritis. Discharge medications: none prescribed.",
        },
      },
    });
    assert.equal(badRes.status, 422);
    assert.equal(badRes.json.billing.chargeable, false);
    assert.equal(db.state.users["doc-1"].aiCredits, 100 - CREDIT_COSTS.ai_discharge);

    // Case C: /api/discharge-summary uses candidate fallback claude-sonnet-5-5 when gpt-6.2-sol fails
    let disCalls = 0;
    const fbEngine = makeAdapterEngineOptions(async ({ model, provider }) => {
      disCalls++;
      if (model === "gpt-6.2-sol") {
        return { ok: false, provider, model, latencyMs: 5, errorCode: "TIMEOUT", errorMessage: "timeout" };
      }
      return {
        ok: true,
        provider,
        model,
        latencyMs: 12,
        rawText: JSON.stringify({
          presentingComplaints: ["Chest pain"],
          vitalsOnArrival: { bp: "120/80", hr: 84 },
          courseInHospital: "Observed in ER.",
          diagnosisAtDischarge: ["Musculoskeletal chest pain"],
          dischargeMedications: [],
          disposition: "Discharged home",
          conditionAtDischarge: "Stable",
          followUpAdvice: "Review if pain worsens",
        }),
      };
    });
    const disRegHandler = createDischargeSummaryHandler({ db, engineOptions: fbEngine.engineOptions });
    const fbRes = await invokeMeteredRoute({
      action: "discharge_summary",
      db,
      handler: disRegHandler,
      reqOpts: {
        body: {
          caseData: {
            patient: { age: 30, gender: "Female", presentingComplaint: "Chest pain" },
            vitals: { bp: "120/80", hr: 84 },
            dischargeInfo: { primaryDiagnosis: "Musculoskeletal chest pain", conditionAtDischarge: "Stable" },
          },
        },
      },
    });
    assert.equal(fbRes.status, 200);
    assert.equal(fbRes.json.model, "claude-sonnet-5-5");
    assert.equal(disCalls, 2);
  });

  await test("P2-09. Handover (/api/handover/parse-structured): multi-patient isolation, canonicalRows, local doctor re-injection, swapped lab rejection, AI-21 image safety", async () => {
    process.env.AI_ENGINE_HANDOVER_ENABLED = "true";
    const db = createTransactionalMockDb();

    // Valid multi-patient parse
    const validEngine = makeAdapterEngineOptions(async ({ model, provider }) => ({
      ok: true,
      provider,
      model,
      latencyMs: 16,
      rawText: JSON.stringify({
        patients: [
          {
            id: "bed-1",
            bedNo: "Bed 1",
            ageSex: "52M",
            presentingComplaint: "Fever",
            vitals: { hr: 110 },
            investigations: [{ name: "Lactate", result: "2.1 mmol/L" }],
            summary: "52M in Bed 1 with fever, HR 110, Lactate 2.1.",
          },
          {
            id: "bed-2",
            bedNo: "Bed 2",
            ageSex: "64F",
            presentingComplaint: "Chest pain",
            vitals: { hr: 84 },
            investigations: [{ name: "Lactate", result: "6.2 mmol/L" }],
            summary: "64F in Bed 2 with chest pain, HR 84, Lactate 6.2.",
          },
        ],
      }),
    }));

    const handler = createHandoverParseStructuredHandler({ db, engineOptions: validEngine.engineOptions });
    const ok = await invokeMeteredRoute({
      action: "handover_parse",
      db,
      handler,
      reqOpts: {
        body: {
          rawText: "Bed 1: 52M fever, HR 110, Lactate 2.1 mmol/L.\nBed 2: 64F chest pain, HR 84, Lactate 6.2 mmol/L.",
          doctorName: "Dr. Menon",
        },
      },
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.patients.length, 2);
    assert.equal(ok.json.canonicalRows.length, 2);
    assert.equal(ok.json.canonicalRows[0].treatingPhysician, "Dr. Menon");
    assert.equal(JSON.stringify(ok.json.canonicalRows).includes("[object Object]"), false);
    assert.equal(db.state.users["doc-1"].aiCredits, 100 - CREDIT_COSTS.handover_parse);

    // Swapped lactate across patients -> rejected 422, 0 credits charged
    const swappedEngine = makeAdapterEngineOptions(async ({ model, provider }) => ({
      ok: true,
      provider,
      model,
      latencyMs: 12,
      rawText: JSON.stringify({
        patients: [
          {
            id: "bed-1",
            bedNo: "Bed 1",
            summary: "Bed 1 Lactate 6.2.",
          },
          {
            id: "bed-2",
            bedNo: "Bed 2",
            summary: "Bed 2 Lactate 2.1.",
          },
        ],
      }),
    }));
    const swapHandler = createHandoverParseStructuredHandler({ db, engineOptions: swappedEngine.engineOptions });
    const swapRes = await invokeMeteredRoute({
      action: "handover_parse",
      db,
      handler: swapHandler,
      reqOpts: {
        body: {
          rawText: "Bed 1: Lactate 2.1.\nBed 2: Lactate 6.2.",
        },
      },
    });
    assert.equal(swapRes.status, 422);
    assert.equal(swapRes.json.billing.chargeable, false);
    assert.equal(db.state.users["doc-1"].aiCredits, 100 - CREDIT_COSTS.handover_parse);

    // AI-21 unapproved image blocked even with Phase 2 enabled -> 403, 0 credits
    const unapprovedImgRes = await invokeMeteredRoute({
      action: "handover_parse",
      db,
      handler,
      reqOpts: {
        body: {
          image: "data_base64_mock_clinical_image_payload",
          rawText: "Bed 1: Fever",
        },
      },
    });
    assert.equal(unapprovedImgRes.status, 403);
    assert.equal(unapprovedImgRes.json.code, "UNAPPROVED_IMAGE_BLOCKED");
    assert.equal(db.state.users["doc-1"].aiCredits, 100 - CREDIT_COSTS.handover_parse);
  });

  await test("P2-10. Handover (/api/handover/compile-sheet & /api/handover-chat): compile-sheet stays Sonnet-only and preserves local real patient name", async () => {
    process.env.AI_ENGINE_HANDOVER_ENABLED = "true";
    const db = createTransactionalMockDb();
    const { engineOptions, calls } = makeAdapterEngineOptions(async ({ systemPrompt, model, provider }) => {
      if ((systemPrompt || "").includes("Claude Sonnet ONLY")) {
        assert.equal(provider, "anthropic");
        assert.equal(model, "claude-sonnet-5-5");
        return {
          ok: true,
          rawText: JSON.stringify({
            rows: [
              {
                id: "case-77",
                bedNo: "Bed 3",
                clinicalSummary: "Acute appendicitis with RLQ tenderness",
                done: "IV analgesia given; surgery consulted",
                pendingTasks: ["USG abdomen review"],
              },
            ],
          }),
        };
      }
      return {
        ok: true,
        rawText: JSON.stringify({
          replyText: "Updated Bed 3 handover.",
          isReady: true,
          rows: [
            {
              id: "ho-chat-1",
              bedNo: "Bed 3",
              clinicalSummary: "Fever with stable vitals",
              done: "Blood cultures sent",
              pendingTasks: ["Follow up cultures"],
            },
          ],
        }),
      };
    });

    const compileHandler = createHandoverCompileSheetHandler({ db, engineOptions });
    const cRes = await invokeMeteredRoute({
      action: "handover_compile",
      db,
      handler: compileHandler,
      reqOpts: {
        body: {
          patients: [
            {
              id: "case-77",
              bed: "Bed 3",
              name: "Ramesh Nair",
              complaints: "RLQ pain",
              rawNotes: "RLQ tenderness, IV analgesia given, surgery consulted, USG abdomen pending",
            },
          ],
        },
      },
    });
    assert.equal(cRes.status, 200);
    assert.equal(cRes.json.modelUsed, "claude-sonnet-5-5");
    // Ensure patient real name was NOT sent in outbound prompt, yet re-injected locally:
    assert.equal(calls[0].userPrompt.includes("Ramesh Nair"), false);
    assert.equal(cRes.json.rows[0].name, "Ramesh Nair");

    const chatHandler = createHandoverChatHandler({ db, engineOptions });
    const hRes = await invokeMeteredRoute({
      action: "handover_chat",
      db,
      handler: chatHandler,
      reqOpts: {
        body: {
          messages: [{ role: "user", content: "Bed 3 blood cultures sent, follow up pending." }],
          currentPatients: [{ id: "ho-chat-1", bed: "Bed 3", complaint: "Fever" }],
        },
      },
    });
    assert.equal(hRes.status, 200);
    assert.equal(hRes.json.data.extractedPatients[0].bed, "Bed 3");
  });

  await test("P2-11. MATE (/api/mate/interpret): Stage 0 ambiguity gate holds update & asks clarification; cross-workspace blocked 403", async () => {
    process.env.AI_ENGINE_MATE_ENABLED = "true";
    const noneEngine = makeAdapterEngineOptions(async () => ({
      ok: true,
      rawText: JSON.stringify({
        conversationalReply: "Documenting fever.",
        patientReference: { type: "NONE", value: null },
        tasks: [
          {
            type: "DOCUMENT_CLINICAL_UPDATE",
            accessMode: "WRITE",
            sourceText: "Temp 102 F",
          },
        ],
        needsClarification: false,
        clarificationQuestion: null,
        confidence: "HIGH",
      }),
    }));

    const noneHandler = createMateInterpretHandler({ engineOptions: noneEngine.engineOptions });
    // Unreferenced write -> AI-09 validator rejects & asks clarification with zero tasks
    const noneRes = await invokeMeteredRoute({
      action: null,
      db: null,
      handler: noneHandler,
      reqOpts: {
        body: {
          utterance: "Temp is 102 F, add it",
          censusCases: [
            { id: "c1", displayId: "261001", patient: { bedNumber: "1", name: "Pt A" } },
            { id: "c2", displayId: "261002", patient: { bedNumber: "2", name: "Pt B" } },
          ],
        },
      },
    });
    assert.equal(noneRes.status, 200);
    assert.equal(noneRes.json.data.needsClarification, true);
    assert.equal(noneRes.json.data.tasks.length, 0);

    // Stage 0 write-target gate: CURRENT reference without Patient Focus authorization -> heldUpdate + clarification
    const currentEngine = makeAdapterEngineOptions(async () => ({
      ok: true,
      rawText: JSON.stringify({
        conversationalReply: "Adding Temp 102 F.",
        patientReference: { type: "CURRENT", value: null },
        tasks: [
          {
            type: "DOCUMENT_CLINICAL_UPDATE",
            accessMode: "WRITE",
            sourceText: "Temp 102 F",
          },
        ],
        needsClarification: false,
        clarificationQuestion: null,
        confidence: "HIGH",
      }),
    }));
    const currentHandler = createMateInterpretHandler({ engineOptions: currentEngine.engineOptions });
    const stage0Res = await invokeMeteredRoute({
      action: null,
      db: null,
      handler: currentHandler,
      reqOpts: {
        body: {
          utterance: "Temp 102 F",
          conversationContext: {
            currentPatient: { id: "c1", bed: "1", displayId: "261001" },
          },
          inUseCaseId: "c1",
          focusCaseId: null,
          censusCases: [
            { id: "c1", displayId: "261001", bedNo: "1", patient: { bedNumber: "1", name: "Pt A" } },
            { id: "c2", displayId: "261002", bedNo: "2", patient: { bedNumber: "2", name: "Pt B" } },
          ],
        },
      },
    });
    assert.equal(stage0Res.status, 200);
    assert.equal(stage0Res.json.mateContract.writeAuthorization.authorized, false);
    assert.equal(stage0Res.json.mateContract.writeAuthorization.requiresClarification, true);
    assert.equal(stage0Res.json.data.needsClarification, true);
    assert.equal(stage0Res.json.data.tasks.length, 0);
    assert.ok(stage0Res.json.mateContract.heldUpdate?.text);

    // Cross-workspace write attempt -> 403 POLICY_BLOCKED
    const cwRes = await invokeMeteredRoute({
      action: null,
      db: null,
      handler: currentHandler,
      reqOpts: {
        hospitalId: "hosp-a",
        body: {
          utterance: "Bed 1 temp 102 F",
          caseWorkspaceId: "hosp-b",
        },
      },
    });
    assert.equal(cwRes.status, 403);
    assert.equal(cwRes.json.code, "POLICY_BLOCKED");
  });

  await test("P2-12. Astra benchmark gate: blocked unless AI_ASTRA_BENCHMARK_APPROVED=true & task explicitly listed, NEVER on Sonnet-only tasks", async () => {
    process.env.AI_ENGINE_DISCHARGE_ENABLED = "true";
    process.env.AI_ENGINE_HANDOVER_ENABLED = "true";
    const db = createTransactionalMockDb();

    // Without server approval, discharge uses gpt-6.2-sol
    const noApproval = resolveSectionExecutionConfig("discharge_summary", "discharge_summary");
    assert.equal(noApproval.overrideModelLadder, undefined);

    // Server approves Astra ONLY for discharge_summary
    process.env.AI_ASTRA_BENCHMARK_APPROVED = "true";
    process.env.AI_ASTRA_PRIMARY_TASKS = "discharge_summary,handover_compile,clinical_qa";
    const disCfg = resolveSectionExecutionConfig("discharge_summary", "discharge_summary");
    assert.equal(disCfg.overrideModelLadder?.[0], "gpt-6.3-astra");
    // Sonnet-only tasks NEVER receive Astra override even if erroneously listed in env:
    assert.equal(resolveSectionExecutionConfig("handover", "handover_compile").overrideModelLadder, undefined);
    assert.equal(resolveSectionExecutionConfig("case_sheet", "clinical_qa").overrideModelLadder, undefined);

    const astraEngine = makeAdapterEngineOptions(async ({ model, provider }) => ({
      ok: true,
      provider,
      model,
      latencyMs: 11,
      rawText: JSON.stringify({
        presentingComplaints: ["Abdominal pain"],
        vitalsOnArrival: { bp: "120/76", hr: 88 },
        courseInHospital: "Pain resolved after analgesia.",
        diagnosisAtDischarge: ["Renal colic"],
        dischargeMedications: [],
        disposition: "Discharged home",
        conditionAtDischarge: "Stable",
        followUpAdvice: "Hydration",
      }),
    }));

    const handler = createDischargeSummaryGenerateHandler({ db, engineOptions: astraEngine.engineOptions });
    const r = await invokeMeteredRoute({
      action: "discharge_summary",
      db,
      handler,
      reqOpts: {
        body: {
          rawText: "35M abdominal pain. Arrival BP 120/76 HR 88. Diagnosis Renal colic. Pain resolved. Discharged home.",
        },
      },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.model, "gpt-6.3-astra");
  });

  await test("P2-13. Concurrent idempotency & team exemption: 3 parallel calls charge at most once; team exempt charges 0", async () => {
    process.env.AI_ENGINE_CASE_SHEET_ENABLED = "true";
    const db = createTransactionalMockDb();
    const { engineOptions } = makeAdapterEngineOptions(async ({ model, provider }) => ({
      ok: true,
      provider,
      model,
      latencyMs: 5,
      rawText: JSON.stringify({
        age: 30,
        ageUnit: "years",
        sex: "Male",
        chiefComplaint: "Headache",
        symptoms: ["Headache"],
        vitals: { bp: "120/80" },
        events: [],
        drugs: [],
        labs: [],
        plan: [],
      }),
    }));

    const handler = createScribeExtractHandler({ db, engineOptions });
    const responses = await Promise.all([
      invokeMeteredRoute({
        action: "scribe_extract",
        db,
        handler,
        reqOpts: { headers: { "x-idempotency-key": "concurrent-1" }, body: { dictation: "30M headache BP 120/80" } },
      }),
      invokeMeteredRoute({
        action: "scribe_extract",
        db,
        handler,
        reqOpts: { headers: { "x-idempotency-key": "concurrent-1" }, body: { dictation: "30M headache BP 120/80" } },
      }),
      invokeMeteredRoute({
        action: "scribe_extract",
        db,
        handler,
        reqOpts: { headers: { "x-idempotency-key": "concurrent-1" }, body: { dictation: "30M headache BP 120/80" } },
      }),
    ]);
    assert.ok(responses.every((x) => x.status === 200));
    assert.equal(db.state.users["doc-1"].aiCredits, 100 - CREDIT_COSTS.scribe_extract);

    // Team hospital subscription exempt user charges 0 credits
    const teamRes = await invokeMeteredRoute({
      action: "scribe_extract",
      db,
      handler,
      reqOpts: {
        uid: "doc-team",
        hospitalId: "hosp-free",
        userOverrides: { email: "team@hospital.in" },
        body: { dictation: "30M headache BP 120/80" },
      },
    });
    assert.equal(teamRes.status, 200);
    assert.equal(db.state.users["doc-team"].aiCredits, 25);
  });

  await test("P2-14. Cross-workspace conflict & rollback & NO_AI_WORKFLOWS verification", async () => {
    process.env.AI_ENGINE_CASE_SHEET_ENABLED = "true";
    const db = createTransactionalMockDb();
    const { engineOptions, calls } = makeAdapterEngineOptions(async ({ model, provider }) => ({
      ok: true,
      provider,
      model,
      latencyMs: 5,
      rawText: "{}",
    }));
    const handler = createScribeExtractHandler({
      db,
      engineOptions,
      baselineHandler: async (_req, res) => res.json({ success: true, rolledBack: true }),
    });

    const cw = await invokeMeteredRoute({
      action: "scribe_extract",
      db,
      handler,
      reqOpts: {
        body: { dictation: "30M headache", caseWorkspaceId: "hosp-other" },
      },
    });
    assert.equal(cw.status, 403);
    assert.equal(calls.length, 0);
    assert.equal(db.state.users["doc-1"].aiCredits, 100);

    // Immediate rollback when flag toggled back to false:
    process.env.AI_ENGINE_CASE_SHEET_ENABLED = "false";
    const rb = await invokeMeteredRoute({
      action: "scribe_extract",
      db,
      handler,
      reqOpts: { body: { dictation: "30M headache" } },
    });
    assert.equal(rb.status, 200);
    assert.equal(rb.json.rolledBack, true);

    // Confirm NO_AI_WORKFLOWS and shadowed duplicate parse-structured route in server.ts:
    assert.ok(NO_AI_WORKFLOWS.includes("handover_exports"));
    assert.ok(NO_AI_WORKFLOWS.includes("deterministic_mate_commands"));
    assert.ok(NO_AI_WORKFLOWS.includes("registry_handover_compilation"));
    assert.ok(NO_AI_WORKFLOWS.includes("handover_logging"));
    const srvSrc = fs.readFileSync("server.ts", "utf8");
    assert.ok(srvSrc.includes("DUPLICATE_ROUTE_SHADOWED"), "Shadowed duplicate parse-structured must be explicitly guarded");
  });

    console.log(`\nPhase 2 Integration Summary: ${passed} passed, ${failed} failed (aiUsageEvents intercepted: ${capturedUsageEvents.length})`);
    process.exit(failed > 0 ? 1 : 0);
  } finally {
    setAiUsageSinkForTests(null);
  }
}

run().catch((err) => {
  setAiUsageSinkForTests(null);
  console.error("Fatal verification runner error:", err);
  process.exit(1);
});
