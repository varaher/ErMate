/**
 * verify_clinical_ai_phase2_residuals.ts
 *
 * Independent verification harness for Phase 2 Residual Defects P2-01 through P2-06.
 * Exercises actual Express handlers, services, shared MATE client/server guards,
 * pure Handover intake helpers, client operation-id helpers, and ESM import safety.
 *
 * Live vendor APIs, Firebase Emulator, and live browser tests are NOT run here.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";

import { CREDIT_COSTS } from "./src/lib/pricing.ts";
import { meterCredits } from "./server/services/creditMeter.ts";
import { setAiUsageSinkForTests } from "./server/services/aiUsage.ts";
import { ProviderAdapterError } from "./server/aiEngine/adapters.ts";
import type { EngineOptions } from "./server/aiEngine/engine.ts";
import type { AdapterCallResult, ProviderAdapterFn } from "./server/aiEngine/types.ts";
import { resolveLockedPediatricRouting } from "./server/aiEngine/mappers.ts";
import {
  createAiDischargeHandler,
  createScribeExtractHandler,
  createVoiceDictationHandler,
  formatDischargeContractToEmrShape,
  serializeCaseDataForDischarge,
} from "./server/routes/phase2Handlers.ts";
import { createHandoverParseStructuredHandler } from "./server/routes/extraction.routes.ts";
import { createMateInterpretHandler } from "./server/routes/mate.routes.ts";
import { interpretWithServer } from "./src/mate/mateInterpreterClient.ts";

// ── Test harness helpers ─────────────────────────────────────────────────────

interface MockFirestoreState {
  users: Record<string, Record<string, any>>;
  teamMembers: Record<string, Record<string, any>>;
  hospitalSubscriptions: Record<string, Record<string, any>>;
  cases: Record<string, Record<string, any>>;
  billingReceipts: Record<string, Record<string, any>>;
  creditUsageLogs: any[];
}

function createTransactionalMockDb(initial?: Partial<MockFirestoreState>) {
  const state: MockFirestoreState = {
    users: {
      "doc-1": { uid: "doc-1", email: "doc1@hospital.in", role: "ER Doctor", aiCredits: 100, hospitalId: "hosp-a" },
      "doc-2": { uid: "doc-2", email: "doc2@hospital.in", role: "ER Doctor", aiCredits: 100, hospitalId: "hosp-b" },
    },
    teamMembers: {
      "doc-1": { uid: "doc-1", hospitalId: "hosp-a", status: "active", membershipVerified: true },
      "doc-2": { uid: "doc-2", hospitalId: "hosp-b", status: "active", membershipVerified: true },
    },
    hospitalSubscriptions: {},
    cases: {},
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
          : col === "cases"
          ? state.cases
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
          : col === "cases"
          ? state.cases
          : col === "creditChargeIdempotency" || col === "ai_billing_receipts"
          ? state.billingReceipts
          : {};
      if (opts?.merge && store[id]) {
        store[id] = { ...store[id], ...structuredClone(data) };
      } else {
        store[id] = structuredClone(data);
      }
    },
    async update(data: Record<string, any>) {
      const store =
        col === "users"
          ? state.users
          : col === "creditChargeIdempotency"
          ? state.billingReceipts
          : {};
      if (!store[id]) throw new Error(`Doc not found: ${col}/${id}`);
      store[id] = { ...store[id], ...structuredClone(data) };
    },
  });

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
                  const source = col === "team_members" ? Object.values(state.teamMembers) : [];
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
      };
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const run = txQueue.then(async () => {
        const stagedWrites: Array<() => void> = [];
        const tx = {
          async get(ref: any) {
            return ref.get();
          },
          set(ref: any, data: Record<string, any>, opts?: { merge?: boolean }) {
            stagedWrites.push(() => {
              const [col, id] = String(ref.path).split("/");
              if (col === "creditChargeIdempotency" || col === "ai_billing_receipts") {
                state.billingReceipts[id] =
                  opts?.merge && state.billingReceipts[id]
                    ? { ...state.billingReceipts[id], ...structuredClone(data) }
                    : structuredClone(data);
              } else if (col === "creditUsage") {
                state.creditUsageLogs.push({ id, ...structuredClone(data) });
              } else if (col === "users") {
                state.users[id] =
                  opts?.merge && state.users[id]
                    ? { ...state.users[id], ...structuredClone(data) }
                    : structuredClone(data);
              }
            });
          },
          update(ref: any, data: Record<string, any>) {
            stagedWrites.push(() => {
              const [col, id] = String(ref.path).split("/");
              if (col === "users") {
                if (!state.users[id]) throw new Error("User missing in tx");
                state.users[id] = { ...state.users[id], ...structuredClone(data) };
              } else if (col === "creditChargeIdempotency") {
                if (!state.billingReceipts[id]) throw new Error("Idemp missing in tx");
                state.billingReceipts[id] = { ...state.billingReceipts[id], ...structuredClone(data) };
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
      res.once("finish", () => resolve());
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
  await new Promise((r) => setTimeout(r, 10));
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

let passed = 0;
let failed = 0;
const capturedUsage: any[] = [];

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
  setAiUsageSinkForTests(async (row) => {
    capturedUsage.push(row);
  });

  try {
    console.log("=== Phase 2 Residual Verification (P2-01..P2-06) ===\n");

    // ── P2-01: ABCDE Examination Status ──────────────────────────────────────

    await test("P2-01a. /api/scribe-extract: abnormal findings across ALL 5 ABCDE domains never labeled Normal", async () => {
      process.env.AI_ENGINE_CASE_SHEET_ENABLED = "true";
      const db = createTransactionalMockDb();
      const { engineOptions } = makeAdapterEngineOptions(async () => ({
        ok: true,
        rawText: JSON.stringify({
          demographics: { age: 34, ageUnit: "years", sex: "Male" },
          chiefComplaint: "Breathlessness and rash",
          symptoms: ["Breathlessness", "Wheeze", "Rash"],
          primarySurvey: {
            airway: "Stridor with pooled secretions",
            breathing: "Bilateral wheeze",
            circulation: "Delayed CRT 4 seconds, cool peripheries",
            disability: "GCS 11/15, left pupil dilated",
            exposure: "Generalized urticarial rash, Temp 102.4 F",
          },
          vitals: { hr: 124, rr: 30, spo2: 88, temp: "102.4 F", gcs: "11/15" },
          events: [],
          drugs: [],
          labs: [],
          plan: ["Nebulisation", "IV Hydrocortisone ordered"],
        }),
      }));

      const handler = createScribeExtractHandler({ db, engineOptions });
      const res = await invokeMeteredRoute({
        action: "scribe_extract",
        db,
        handler,
        reqOpts: {
          body: {
            dictation:
              "34M breathlessness and rash. Airway stridor with pooled secretions. Breathing bilateral wheeze. Circulation delayed CRT 4 seconds cool peripheries. Disability GCS 11/15, left pupil dilated. Exposure generalized urticarial rash, Temp 102.4 F. HR 124, RR 30, SpO2 88%. Plan nebulisation and IV hydrocortisone ordered.",
          },
        },
      });

      assert.equal(res.status, 200);
      const pa = res.json.data.primaryAssessment;
      assert.equal(pa.airway, "Stridor with pooled secretions");
      assert.equal(pa.airwayStatus, "Abnormal");
      assert.equal(pa.breathing, "Bilateral wheeze");
      assert.equal(pa.breathingStatus, "Abnormal");
      assert.equal(pa.circulation, "Delayed CRT 4 seconds, cool peripheries");
      assert.equal(pa.circulationStatus, "Abnormal");
      assert.equal(pa.disability, "GCS 11/15, left pupil dilated");
      assert.equal(pa.disabilityStatus, "Abnormal");
      assert.equal(pa.exposureStatus, "Abnormal");
    });

    await test("P2-01b. /api/scribe-extract: explicit normal/negative ABCDE -> Normal; mixed -> Abnormal; undocumented -> empty", async () => {
      process.env.AI_ENGINE_CASE_SHEET_ENABLED = "true";
      const db = createTransactionalMockDb();

      // Explicit normal & undocumented mixed test
      const { engineOptions: mixedEngine } = makeAdapterEngineOptions(async () => ({
        ok: true,
        rawText: JSON.stringify({
          demographics: { age: 29, ageUnit: "years", sex: "Female" },
          chiefComplaint: "Wheeze",
          symptoms: ["Wheeze"],
          primarySurvey: {
            airway: "Airway patent. No stridor or obstruction.",
            breathing: "Equal air entry bilaterally with mild bibasal wheeze",
            circulation: "Warm peripheries. CRT < 2 seconds. Pulses palpable.",
            disability: null,
            exposure: "Normothermic, 4 cm forearm laceration",
          },
          vitals: { hr: 88, rr: 22 },
          events: [],
          drugs: [],
          labs: [],
          plan: [],
        }),
      }));

      const handler = createScribeExtractHandler({ db, engineOptions: mixedEngine });
      const res = await invokeMeteredRoute({
        action: "scribe_extract",
        db,
        handler,
        reqOpts: {
          body: {
            dictation:
              "29F wheeze. Airway patent, no stridor. Breathing equal air entry bilaterally with mild bibasal wheeze. Circulation warm peripheries, CRT < 2 seconds, pulses palpable. Exposure normothermic, 4 cm forearm laceration. HR 88, RR 22.",
          },
        },
      });
      assert.equal(res.status, 200);
      const pa = res.json.data.primaryAssessment;
      assert.equal(pa.airwayStatus, "Normal");
      assert.equal(pa.breathingStatus, "Abnormal", "Mixed positive+normal breathing must be Abnormal");
      assert.equal(pa.circulationStatus, "Normal");
      assert.equal(pa.disability, null);
      assert.equal(pa.disabilityStatus, "", "Undocumented disability must have empty status");
      assert.equal(pa.exposureStatus, "Abnormal", "Mixed normothermic + laceration must be Abnormal");
    });

    await test("P2-01c. /api/voice-dictation exposes non-normal primaryAssessment status accurately too", async () => {
      process.env.AI_ENGINE_CASE_SHEET_ENABLED = "true";
      const db = createTransactionalMockDb();
      const { engineOptions } = makeAdapterEngineOptions(async () => ({
        ok: true,
        rawText: JSON.stringify({
          demographics: { age: 50, ageUnit: "years", sex: "Male" },
          chiefComplaint: "Wheeze",
          symptoms: ["Wheeze"],
          primarySurvey: {
            airway: "Airway clear",
            breathing: "Bilateral wheeze",
          },
          vitals: { hr: 98, rr: 24 },
          events: [],
          drugs: [],
          labs: [],
          plan: [],
        }),
      }));
      const handler = createVoiceDictationHandler({ db, engineOptions });
      const res = await invokeMeteredRoute({
        action: "voice_dictation",
        db,
        handler,
        reqOpts: {
          body: {
            speechText: "50M wheeze. Airway clear. Breathing bilateral wheeze. HR 98, RR 24.",
          },
        },
      });
      assert.equal(res.status, 200);
      assert.equal(res.json.data.primaryAssessment?.airwayStatus, "Normal");
      assert.equal(res.json.data.primaryAssessment?.breathingStatus, "Abnormal");
    });

    // ── P2-02: Discharge Source Serialization ────────────────────────────────

    await test("P2-02a. serializeCaseDataForDischarge preserves 4 days ageUnit, pending Blood culture, and held Morphine separation", () => {
      const ser = serializeCaseDataForDischarge({
        patient: {
          age: 4,
          ageUnit: "days",
          gender: "Female",
          presentingComplaint: "Poor feeding and fever",
        },
        pediatricDetails: { weight: 3.1 },
        vitals: { bp: "72/44", hr: 158, rr: 48, spo2: 96, o2Delivery: "Room air", temp: "100.6 F" },
        dispositionDetails: {
          dispositionType: "Admitted to NICU",
          dischargeVitals: { hr: 142, rr: 42, spo2: 98 },
        },
        investigations: [
          { testName: "Blood culture", status: "Pending", orderTime: "08:15" },
          {
            testName: "CRP",
            result: "18",
            unit: "mg/L",
            flag: "HIGH",
            referenceRange: "<5",
            resultTime: "09:10",
          },
        ],
        treatments: [
          { drugName: "Morphine", dose: "5 mg", route: "IV", status: "held", timeGiven: "08:30" },
          { drugName: "Cefotaxime", dose: "150 mg", route: "IV", status: "given", timeGiven: "08:45" },
        ],
        otherProcedures: [
          {
            procedure: "IV cannulation",
            status: "Completed",
            time: "08:20",
            complications: "None",
          },
        ],
        dischargeInfo: {
          primaryDiagnosis: "Late-onset neonatal sepsis suspect",
        },
      });

      assert.equal(ser.sourceText.includes("4 years"), false, "4 days must NEVER become 4 years");
      assert.match(ser.sourceText, /4\s*days/i);
      assert.equal(ser.sourceText.includes("Blood culture: Done"), false, "Pending blood culture must NEVER become Done");
      assert.match(ser.sourceText, /Blood culture/i);
      assert.match(ser.sourceText, /pending/i);
      assert.match(ser.sourceText, /CRP.*18\s*mg\/L/i);
      assert.match(ser.sourceText, /HIGH/i);

      // Extract the "ER Treatments Given:" section block and verify Morphine held is NOT inside it
      const givenBlockMatch = ser.sourceText.match(/ER Treatments Given:\n([\s\S]*?)(?:\n[A-Z][^\n]*:|$)/);
      const givenBlock = givenBlockMatch ? givenBlockMatch[1] : "";
      assert.ok(givenBlock.includes("Cefotaxime"), "Given Cefotaxime must appear under ER Treatments Given");
      assert.equal(
        givenBlock.includes("Morphine"),
        false,
        "Morphine 5 mg IV (held) must NEVER appear under ER Treatments Given"
      );
      assert.match(ser.sourceText, /Morphine\s+5\s*mg\s+IV/i);
      assert.match(ser.sourceText, /held/i);
      assert.match(ser.sourceText, /IV cannulation/i);

      const ped = resolveLockedPediatricRouting({ age: 4, ageUnit: "days", weightKg: 3.1 }, ser.context as any);
      assert.equal(ped.routing, "pediatric");
      assert.equal(ped.isPediatric, true);
      assert.equal(ped.ageBand, "Neonate (0-1 month)");

      const emrShape = formatDischargeContractToEmrShape({
        age: 4,
        ageUnit: "days",
        gender: "Female",
        presentingComplaints: ["Poor feeding"],
        hpi: null,
        allergies: null,
        pastHistory: null,
        familyGynaeHistory: null,
        lmp: null,
        generalAndSystemicExam: null,
        primarySurvey: null,
        vitalsOnArrival: null,
        vitalsAtDischarge: null,
        investigations: null,
        investigationsSummary: null,
        treatmentSummary: null,
        treatmentGiven: [],
        courseInHospital: "Observed",
        conditionAtDischarge: null,
        diagnosisAtDischarge: ["Neonatal sepsis suspect"],
        dischargeMedications: null,
        disposition: "Admitted to NICU",
        followUpAdvice: null,
        returnPrecautions: null,
      });
      assert.equal(emrShape.age, "4 days");
    });

    await test("P2-02b. createAiDischargeHandler sends accurate serialized age/pending/held context to AI", async () => {
      process.env.AI_ENGINE_DISCHARGE_ENABLED = "true";
      const db = createTransactionalMockDb();
      const { engineOptions, calls } = makeAdapterEngineOptions(async () => ({
        ok: true,
        rawText: JSON.stringify({
          age: 4,
          ageUnit: "days",
          gender: "Female",
          presentingComplaints: ["Fever"],
          vitalsOnArrival: { hr: 158, rr: 48, spo2: 96 },
          courseInHospital: "Evaluated for neonatal fever; Cefotaxime IV given; Blood culture pending.",
          diagnosisAtDischarge: ["Neonatal fever"],
          dischargeMedications: [],
          disposition: "Admitted to NICU",
          conditionAtDischarge: null,
          followUpAdvice: null,
        }),
      }));

      const handler = createAiDischargeHandler({ db, engineOptions });
      const res = await invokeMeteredRoute({
        action: "ai_discharge",
        db,
        handler,
        reqOpts: {
          body: {
            caseData: {
              patient: { age: 4, ageUnit: "days", gender: "Female", presentingComplaint: "Fever" },
              pediatricDetails: { weight: 3.1 },
              vitals: { hr: 158, rr: 48, spo2: 96 },
              investigations: [{ testName: "Blood culture", status: "Pending" }],
              treatments: [
                { drugName: "Morphine", dose: "5 mg", route: "IV", status: "held" },
                { drugName: "Cefotaxime", dose: "150 mg", route: "IV", status: "given", timeGiven: "08:45" },
              ],
              dischargeInfo: { primaryDiagnosis: "Neonatal fever" },
              dispositionDetails: { dispositionType: "Admitted to NICU" },
            },
          },
        },
      });
      assert.equal(res.status, 200);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].userPrompt.includes("4 years"), false);
      assert.equal(calls[0].userPrompt.includes("Blood culture: Done"), false);
    });

    // ── P2-03: Multi-patient Handover Frontend Integration ───────────────────

    await test("P2-03. Multi-patient Handover intake helper & HandoverView wiring handle 3 patients & preserve input on failure", async () => {
      const intakeMod = await import("./src/utils/handoverMultiPatientIntake.ts");
      assert.equal(typeof intakeMod.buildMultiPatientHandoverStateUpdates, "function");

      const hvSrc = fs.readFileSync("src/components/HandoverView.tsx", "utf8");
      assert.ok(
        hvSrc.includes("buildMultiPatientHandoverStateUpdates"),
        "HandoverView.tsx must wire buildMultiPatientHandoverStateUpdates"
      );

      // 3-patient candidate response -> 3 QuickPastePatients + 3 HandoverTableRows + caseCount: 3
      const multiOut = intakeMod.buildMultiPatientHandoverStateUpdates({
        resData: {
          success: true,
          patients: [
            {
              id: "bed-1",
              bedNo: "Bed 1",
              ageSex: "52M",
              triage: "P2 (Urgent)",
              presentingComplaint: "Fever",
              vitals: { hr: 110, temp: "102 F" },
              investigations: [{ name: "Lactate", result: "2.1 mmol/L" }],
              summary: "52M in Bed 1 with fever, Lactate 2.1.",
            },
            {
              id: "bed-2",
              bedNo: "Bed 2",
              ageSex: "64F",
              triage: "P1 (Immediate)",
              presentingComplaint: "Chest pain",
              vitals: { hr: 84, bp: "94/60" },
              investigations: [{ name: "Troponin I", result: "0.18 ng/mL" }],
              summary: "64F in Bed 2 with chest pain, Troponin I 0.18.",
            },
            {
              id: "resus-1",
              bedNo: "Resus 1",
              ageSex: "40M",
              triage: "P1 (Immediate)",
              presentingComplaint: "Dyspnea",
              vitals: { hr: 128, rr: 32, spo2: 88 },
              investigations: [{ name: "Lactate", result: "5.4 mmol/L" }],
              summary: "40M in Resus 1 with dyspnea, SpO2 88%, Lactate 5.4.",
            },
          ],
          canonicalRows: [
            {
              id: "bed-1",
              bed: "Bed 1",
              name: "Bed 1",
              ageGender: "52M",
              triage: "P2 (Urgent)",
              complaints: "Fever",
              history: "",
              allergies: "",
              vitals: "HR 110, Temp 102 F",
              assessment: "INVESTIGATION FINDINGS:\nLactate: 2.1 mmol/L",
              planDone: "",
              planToBeDone: "",
            },
            {
              id: "bed-2",
              bed: "Bed 2",
              name: "Bed 2",
              ageGender: "64F",
              triage: "P1 (Immediate)",
              complaints: "Chest pain",
              history: "",
              allergies: "",
              vitals: "HR 84, BP 94/60",
              assessment: "INVESTIGATION FINDINGS:\nTroponin I: 0.18 ng/mL",
              planDone: "",
              planToBeDone: "",
            },
            {
              id: "resus-1",
              bed: "Resus 1",
              name: "Resus 1",
              ageGender: "40M",
              triage: "P1 (Immediate)",
              complaints: "Dyspnea",
              history: "",
              allergies: "",
              vitals: "HR 128, RR 32, SpO2 88%",
              assessment: "INVESTIGATION FINDINGS:\nLactate: 5.4 mmol/L",
              planDone: "",
              planToBeDone: "",
            },
          ],
          isHeuristicFallback: false,
        },
        userText: "Bed 1 fever Lactate 2.1. Bed 2 chest pain Trop 0.18. Resus 1 dyspnea SpO2 88 Lactate 5.4.",
        senderName: "Dr. Menon",
        senderEmail: "menon@hospital.in",
        hospital: "City ER",
        extractedMeta: { name: "Bed Patient", ageGender: "Unknown", time: "10:00", bed: null },
      });

      assert.equal(multiOut.ok, true);
      assert.equal(multiOut.patients.length, 3);
      assert.equal(multiOut.tableRows.length, 3);
      assert.equal(new Set(multiOut.patients.map((p: any) => p.id)).size, 3);
      assert.equal(multiOut.patients[0].bed, "Bed 1");
      assert.equal(multiOut.patients[1].bed, "Bed 2");
      assert.equal(multiOut.patients[2].bed, "Resus 1");
      assert.equal(multiOut.handoverRecord.caseCount, 3);
      assert.equal(multiOut.tableRows[0].assessment.includes("Troponin"), false, "Bed 1 row must not leak Bed 2 Troponin");
      assert.equal(multiOut.tableRows[2].assessment.includes("2.1"), false, "Resus 1 row must not leak Bed 1 Lactate 2.1");

      // Failure path: must NOT fabricate fallback card & must preserve input
      const failOut = intakeMod.buildMultiPatientHandoverStateUpdates({
        responseOk: false,
        resData: {
          success: false,
          code: "INCOMPLETE_CLINICIAN_REVIEW",
          error: "Missing vitals for Bed 2.",
          requiresClinicianReview: true,
          isHeuristicFallback: false,
        },
        userText: "Bed 1 fever. Bed 2 chest pain.",
        senderName: "Dr. Menon",
        senderEmail: "menon@hospital.in",
        hospital: "City ER",
        extractedMeta: { name: "Bed Patient", ageGender: "Unknown", time: "10:00", bed: null },
      });
      assert.equal(failOut.ok, false);
      assert.equal(failOut.patients.length, 0);
      assert.equal(failOut.preserveInput, true);
    });

    // ── P2-04: Request Idempotency & Credit Accounting ───────────────────────

    await test("P2-04a. Same x-idempotency-key + same payload replays safely with 1 AI run & 1 debit; different payload returns 409; failure releases lock", async () => {
      process.env.AI_ENGINE_CASE_SHEET_ENABLED = "true";
      const db = createTransactionalMockDb();
      let shouldFail = false;
      const { engineOptions, calls } = makeAdapterEngineOptions(async () => {
        if (shouldFail) {
          return { ok: false, errorCode: "PROVIDER_ERROR", errorMessage: "transient outage" };
        }
        return {
          ok: true,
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
        };
      });

      const handler = createScribeExtractHandler({ db, engineOptions });

      // 1. Concurrent identical requests with same key & same payload -> 1 provider call & 1 credit charge
      const [c1, c2] = await Promise.all([
        invokeMeteredRoute({
          action: "scribe_extract",
          db,
          handler,
          reqOpts: { headers: { "x-idempotency-key": "idem-key-1" }, body: { dictation: "40M headache BP 120/80" } },
        }),
        invokeMeteredRoute({
          action: "scribe_extract",
          db,
          handler,
          reqOpts: { headers: { "x-idempotency-key": "idem-key-1" }, body: { dictation: "40M headache BP 120/80" } },
        }),
      ]);
      assert.equal(c1.status, 200);
      assert.equal(c2.status, 200);
      assert.equal(calls.length, 1, "Duplicate concurrent submission must invoke AI provider only ONCE");
      assert.equal(db.state.users["doc-1"].aiCredits, 100 - CREDIT_COSTS.scribe_extract);

      // 2. Subsequent retry with same key & same payload -> safe replay, 0 new AI calls, 0 new debit
      const rReplay = await invokeMeteredRoute({
        action: "scribe_extract",
        db,
        handler,
        reqOpts: { headers: { "x-idempotency-key": "idem-key-1" }, body: { dictation: "40M headache BP 120/80" } },
      });
      assert.equal(rReplay.status, 200);
      assert.equal(calls.length, 1, "Retry with completed idempotency key must NOT re-run AI provider");
      assert.equal(db.state.users["doc-1"].aiCredits, 100 - CREDIT_COSTS.scribe_extract);

      // 3. Reusing same key with DIFFERENT payload -> 409 IDEMPOTENCY_CONFLICT, 0 AI calls, 0 debit
      const conflict = await invokeMeteredRoute({
        action: "scribe_extract",
        db,
        handler,
        reqOpts: { headers: { "x-idempotency-key": "idem-key-1" }, body: { dictation: "65F chest pain BP 90/60" } },
      });
      assert.equal(conflict.status, 409);
      assert.equal(conflict.json.code, "IDEMPOTENCY_CONFLICT");
      assert.equal(calls.length, 1);
      assert.equal(db.state.users["doc-1"].aiCredits, 100 - CREDIT_COSTS.scribe_extract);

      // 4. Verify billing records contain zero raw clinical text / patient identifiers
      const billingDump = JSON.stringify(db.state.billingReceipts) + JSON.stringify(db.state.creditUsageLogs);
      assert.equal(billingDump.includes("headache"), false, "Raw dictation must never be stored in billing docs");
      assert.equal(billingDump.includes("chest pain"), false);

      // 5. Failed downstream execution charges 0 and releases lock so retry can succeed
      shouldFail = true;
      const failRes = await invokeMeteredRoute({
        action: "scribe_extract",
        db,
        handler,
        reqOpts: { headers: { "x-idempotency-key": "idem-key-fail-then-ok" }, body: { dictation: "40M headache BP 120/80" } },
      });
      assert.equal(failRes.status, 503);
      assert.equal(db.state.users["doc-1"].aiCredits, 100 - CREDIT_COSTS.scribe_extract);

      shouldFail = false;
      const recovered = await invokeMeteredRoute({
        action: "scribe_extract",
        db,
        handler,
        reqOpts: { headers: { "x-idempotency-key": "idem-key-fail-then-ok" }, body: { dictation: "40M headache BP 120/80" } },
      });
      assert.equal(recovered.status, 200);
      assert.equal(db.state.users["doc-1"].aiCredits, 100 - CREDIT_COSTS.scribe_extract * 2);

      // 6. Server restart (new DB wrapper + fresh handler referencing same persisted state -> cold in-memory cache)
      const callsBeforeRestart = calls.length;
      const restartedDb = { ...db };
      const restartedHandler = createScribeExtractHandler({ db: restartedDb, engineOptions });
      const afterRestart = await invokeMeteredRoute({
        action: "scribe_extract",
        db: restartedDb,
        handler: restartedHandler,
        reqOpts: { headers: { "x-idempotency-key": "idem-key-1" }, body: { dictation: "40M headache BP 120/80" } },
      });
      assert.equal(afterRestart.status, 409);
      assert.equal(afterRestart.json.code, "ALREADY_COMPLETED");
      assert.equal(calls.length, callsBeforeRestart, "Restarted server must NOT re-run AI provider for completed key");
      assert.equal(db.state.users["doc-1"].aiCredits, 100 - CREDIT_COSTS.scribe_extract * 2);

      // 7. Exhausted balance -> 402 INSUFFICIENT_CREDITS (must NOT return verified paid success)
      db.state.users["doc-1"].aiCredits = 0;
      const exhausted = await invokeMeteredRoute({
        action: "scribe_extract",
        db,
        handler,
        reqOpts: { headers: { "x-idempotency-key": "idem-key-exhausted" }, body: { dictation: "40M headache BP 120/80" } },
      });
      assert.equal(exhausted.status, 402);
      assert.equal(exhausted.json.code, "INSUFFICIENT_CREDITS");
      assert.equal(db.state.users["doc-1"].aiCredits, 0);

      // 7b. Bypass pre-flight check (simulate concurrent drain between meterCredits and atomic debit)
      //     routeBilling must still fail closed with 402 INSUFFICIENT_CREDITS (never 200 verified paid success)
      const raceRes = await invokeMeteredRoute({
        action: null,
        db,
        handler,
        reqOpts: { headers: { "x-idempotency-key": "idem-key-race-drain" }, body: { dictation: "40M headache BP 120/80" } },
      });
      assert.equal(raceRes.status, 402);
      assert.equal(raceRes.json.code, "INSUFFICIENT_CREDITS");
      assert.equal(db.state.users["doc-1"].aiCredits, 0);

      // 7c. Billing transaction failure must fail closed with 503 BILLING_TRANSACTION_FAILED (never 200)
      db.state.users["doc-1"].aiCredits = 50;
      let txCallCount = 0;
      const secondCallFailsDb = {
        ...db,
        async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
          txCallCount += 1;
          if (txCallCount === 2) throw new Error("simulated debit transaction outage");
          return db.runTransaction(fn);
        },
      };
      const debitFailHandler = createScribeExtractHandler({ db: secondCallFailsDb, engineOptions });
      const txFailRes = await invokeMeteredRoute({
        action: null,
        db: secondCallFailsDb,
        handler: debitFailHandler,
        reqOpts: { headers: { "x-idempotency-key": "idem-key-tx-fail" }, body: { dictation: "40M headache BP 120/80" } },
      });
      assert.equal(txFailRes.status, 503);
      assert.equal(txFailRes.json.code, "BILLING_TRANSACTION_FAILED");
      assert.equal(db.state.users["doc-1"].aiCredits, 50);

      // 8. Valid team/hospital subscription exemption succeeds even when personal balance is 0 (charges 0)
      db.state.users["doc-1"].aiCredits = 0;
      db.state.hospitalSubscriptions["hosp-a"] = {
        active: true,
        status: "active",
        plan: "enterprise",
        expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      };
      const exemptRes = await invokeMeteredRoute({
        action: "scribe_extract",
        db,
        handler,
        reqOpts: { headers: { "x-idempotency-key": "idem-key-exempt" }, body: { dictation: "40M headache BP 120/80" } },
      });
      assert.equal(exemptRes.status, 200);
      assert.equal(db.state.users["doc-1"].aiCredits, 0);
    });

    await test("P2-04b. Client operation ID helper & clinical frontend callers wire X-Idempotency-Key + requestId", async () => {
      const opMod = await import("./src/utils/operationId.ts");
      const k1 = opMod.getOrCreateClientOperationId("scribe_extract", { dictation: "Patient A fever" });
      const k1Retry = opMod.getOrCreateClientOperationId("scribe_extract", { dictation: "Patient A fever" });
      assert.equal(k1, k1Retry, "Same logical operation retry must reuse exact operation ID");

      const k2 = opMod.getOrCreateClientOperationId("scribe_extract", { dictation: "Patient B cough" });
      assert.notEqual(k2, k1, "Different payload must rotate to a new operation ID");

      opMod.clearClientOperationId("scribe_extract");
      const k3 = opMod.getOrCreateClientOperationId("scribe_extract", { dictation: "Patient B cough" });
      assert.notEqual(k3, k2, "After explicit clear, new submission must receive a fresh operation ID");

      const callers = [
        "src/components/QuickDischargeIntake.tsx",
        "src/components/DischargeSummaryView.tsx",
        "src/components/CaseSheetView.tsx",
        "src/components/HandoverView.tsx",
        "src/components/VoiceScribeChatView.tsx",
        "src/utils/caseSummaryHpi.ts",
        "src/mate/mateInterpreterClient.ts",
      ];
      for (const rel of callers) {
        const src = fs.readFileSync(path.join(process.cwd(), rel), "utf8");
        assert.ok(
          src.includes("x-idempotency-key") || src.includes("X-Idempotency-Key") || src.includes("createIdempotentHeaders"),
          `${rel} must send X-Idempotency-Key on clinical requests`
        );
      }
    });

    // ── P2-05: Authoritative MATE Patient & Workspace Binding ────────────────

    await test("P2-05a. /api/mate/interpret verifies authoritative DB workspace, focus, ownership, and revision", async () => {
      process.env.AI_ENGINE_MATE_ENABLED = "true";
      const db = createTransactionalMockDb({
        cases: {
          "case-hosp-b": {
            id: "case-hosp-b",
            hospitalId: "hosp-b",
            workspaceType: "hospital",
            ownerUid: "doc-2",
            updatedAt: "2026-12-18T00:10:00.000Z",
            revision: 3,
            patient: { bedNumber: "1" },
          },
          "case-indiv-other": {
            id: "case-indiv-other",
            hospitalId: null,
            workspaceType: "individual",
            ownerUid: "doc-2",
            updatedAt: "2026-12-18T00:10:00.000Z",
            revision: 1,
            patient: { bedNumber: "2" },
          },
          "case-hosp-a": {
            id: "case-hosp-a",
            hospitalId: "hosp-a",
            workspaceType: "hospital",
            ownerUid: "doc-1",
            updatedAt: "2026-12-18T00:20:00.000Z",
            revision: 5,
            patient: { bedNumber: "1" },
          },
        },
      });

      const { engineOptions } = makeAdapterEngineOptions(async () => ({
        ok: true,
        rawText: JSON.stringify({
          conversationalReply: "Noted Temp 102 F for Bed 1.",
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

      const handler = createMateInterpretHandler({ db, engineOptions });

      // 1. Client spoofs caseWorkspaceId: "hosp-a" for a case that actually belongs to "hosp-b" in DB -> 403 POLICY_BLOCKED
      const spoofWsRes = await invokeMeteredRoute({
        action: null,
        db,
        handler,
        reqOpts: {
          uid: "doc-1",
          hospitalId: "hosp-a",
          body: {
            utterance: "Temp 102 F",
            caseWorkspaceId: "hosp-a",
            inUseCaseId: "case-hosp-b",
            focusCaseId: "case-hosp-b",
            focusAuthorized: true,
          },
        },
      });
      assert.equal(spoofWsRes.status, 403);
      assert.equal(spoofWsRes.json.code, "POLICY_BLOCKED");

      // 2. Actor doc-1 tries to access doc-2's individual case -> 403 POLICY_BLOCKED
      const indivRes = await invokeMeteredRoute({
        action: null,
        db,
        handler,
        reqOpts: {
          uid: "doc-1",
          hospitalId: "hosp-a",
          body: {
            utterance: "Temp 102 F",
            inUseCaseId: "case-indiv-other",
            focusCaseId: "case-indiv-other",
            focusAuthorized: true,
          },
        },
      });
      assert.equal(indivRes.status, 403);
      assert.equal(indivRes.json.code, "POLICY_BLOCKED");

      // 3. Stale revision on authoritative existing case -> 409 STALE_CONTEXT, zero tasks
      const staleRes = await invokeMeteredRoute({
        action: null,
        db,
        handler,
        reqOpts: {
          uid: "doc-1",
          hospitalId: "hosp-a",
          body: {
            utterance: "Temp 102 F",
            inUseCaseId: "case-hosp-a",
            focusCaseId: "case-hosp-a",
            expectedCaseRevision: 4,
            censusCases: [{ id: "case-hosp-a", bedNo: "1", patient: { bedNumber: "1" } }],
          },
        },
      });
      assert.equal(staleRes.status, 409);
      assert.equal(staleRes.json.code, "STALE_CONTEXT");
      assert.equal(staleRes.json.data.tasks.length, 0);

      // 4. Client spoofs focusAuthorized: true while focusCaseId !== inUseCaseId -> server denies write & holds update
      const spoofFocusRes = await invokeMeteredRoute({
        action: null,
        db,
        handler,
        reqOpts: {
          uid: "doc-1",
          hospitalId: "hosp-a",
          body: {
            utterance: "Temp 102 F",
            inUseCaseId: "case-hosp-a",
            focusCaseId: null,
            focusAuthorized: true,
            expectedCaseRevision: 5,
            censusCases: [{ id: "case-hosp-a", bedNo: "1", patient: { bedNumber: "1" } }],
          },
        },
      });
      assert.equal(spoofFocusRes.status, 200);
      assert.equal(spoofFocusRes.json.mateContract.writeAuthorization.authorized, false);
      assert.equal(spoofFocusRes.json.data.tasks.length, 0);
      assert.ok(spoofFocusRes.json.mateContract.heldUpdate?.text);

      // 5. Authorized same-workspace member with valid focus & matching revision succeeds
      const okRes = await invokeMeteredRoute({
        action: null,
        db,
        handler,
        reqOpts: {
          uid: "doc-1",
          hospitalId: "hosp-a",
          body: {
            utterance: "Temp 102 F",
            inUseCaseId: "case-hosp-a",
            focusCaseId: "case-hosp-a",
            expectedCaseRevision: 5,
            censusCases: [{ id: "case-hosp-a", bedNo: "1", patient: { bedNumber: "1" } }],
          },
        },
      });
      assert.equal(okRes.status, 200);
      assert.equal(okRes.json.mateContract.writeAuthorization.authorized, true);
      assert.equal(okRes.json.data.tasks.length, 1);

      // 6. Explicit new local draft intake is NOT falsely blocked when case isn't persisted yet
      const draftRes = await invokeMeteredRoute({
        action: null,
        db,
        handler,
        reqOpts: {
          uid: "doc-1",
          hospitalId: "hosp-a",
          body: {
            utterance: "New patient 35M fever",
            isNewDraft: true,
            inUseCaseId: "draft-123",
            focusCaseId: "draft-123",
          },
        },
      });
      assert.equal(draftRes.status, 200);
    });

    await test("P2-05b. mateInterpreterClient preserves mateContract & VoiceScribeChatView consumes server writeAuthorization", async () => {
      const origFetch = globalThis.fetch;
      try {
        (globalThis as any).fetch = async () =>
          new Response(
            JSON.stringify({
              success: true,
              data: {
                conversationalReply: "Which patient?",
                tasks: [],
                needsClarification: true,
                clarificationQuestion: "Which patient is this update for, doctor?",
                confidence: "MEDIUM",
              },
              mateContract: {
                writeAuthorization: {
                  authorized: false,
                  requiresClarification: true,
                  clarificationQuestion: "Which patient is this update for, doctor?",
                  reason: "Target unconfirmed",
                },
                heldUpdate: { text: "Temp 102 F", generation: 1, createdAt: Date.now() },
                requiresConfirmation: true,
                disambiguation: { status: "AMBIGUOUS", caseId: null, bedNo: null },
                validatedTasks: [],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );

        const out = await interpretWithServer(
          { utterance: "Temp 102 F" },
          { getToken: async () => "test-token" }
        );
        assert.equal(out.success, true);
        assert.ok((out as any).mateContract, "mateInterpreterClient MUST preserve mateContract");
        assert.equal((out as any).mateContract.writeAuthorization.authorized, false);
        assert.equal((out as any).mateContract.heldUpdate.text, "Temp 102 F");
      } finally {
        (globalThis as any).fetch = origFetch;
      }

      const vscSrc = fs.readFileSync("src/components/VoiceScribeChatView.tsx", "utf8");
      assert.ok(vscSrc.includes("mateContract"), "VoiceScribeChatView must inspect serverInterp.mateContract");
      assert.ok(vscSrc.includes("isPolicyBlocked"), "VoiceScribeChatView must handle server policy blocks explicitly");
    });

    // ── P2-06: Server Runtime Import Safety & Usage Isolation ────────────────

    await test("P2-06. verify_server_import_safety.ts passes across all server/routes modules & test sink isolates aiUsage", () => {
      const proc = spawnSync("npx", ["tsx", "verify_server_import_safety.ts"], {
        cwd: process.cwd(),
        encoding: "utf8",
      });
      assert.equal(
        proc.status,
        0,
        `verify_server_import_safety.ts failed (exit ${proc.status}):\n${proc.stdout}\n${proc.stderr}`
      );
      const integSrc = fs.readFileSync("verify_clinical_ai_phase2_integration.ts", "utf8");
      assert.ok(
        integSrc.includes("setAiUsageSinkForTests"),
        "verify_clinical_ai_phase2_integration.ts must isolate aiUsage via setAiUsageSinkForTests"
      );
    });

    console.log(`\nPhase 2 Residual Summary: ${passed} passed, ${failed} failed`);
    process.exit(failed > 0 ? 1 : 0);
  } finally {
    setAiUsageSinkForTests(null);
  }
}

run().catch((err) => {
  console.error("Fatal residual test runner error:", err);
  process.exit(1);
});
