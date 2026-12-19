/**
 * verify_clinical_ai_phase3c3_live_prep.ts
 *
 * Zero-cost verification suite for Phase 3C.3 authorized isolated live execution infrastructure.
 * Verifies:
 *  - buildLiveWorkerArgs strict validation & zero secrets
 *  - POST /authorized-live-benchmark gates (404, 403, 400, 409 busy, 409 one-shot, 200)
 *  - Connectivity probe phase (TRUNCATED_OUTPUT=ok, 401=provider skip, 403/limit:0=model skip)
 *  - Max 1 transient retry within budget vs zero retry on permanent errors
 *  - Clinical safety disqualification excludes model from shortlist
 *  - API-unavailable models are never scored as clinically inferior
 *  - Separate live report persistence (phase3c3-live-report.{json,md})
 *
 * ZERO real provider network calls or paid inference executed.
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runIsolatedClinicalAiBenchmark } from "./clinical_ai_benchmark_runner.ts";
import { ProviderAdapterError } from "./server/aiEngine/adapters.ts";
import {
  AUTHORIZED_CONFIRM_TOKEN,
  AUTHORIZED_LIVE_CAP_INR,
  BenchmarkAlreadyRunningError,
  LiveBenchmarkAlreadyExecutedError,
  buildLiveWorkerArgs,
  launchAuthorizedLiveBenchmarkWorker,
} from "./server/aiEngine/isolatedBenchmarkLauncher.ts";
import {
  createAuthorizedLiveBenchmarkHandler,
  createIsolatedWorkerCheckHandler,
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

function makeMockRes() {
  return {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: null as any,
    setHeader(k: string, v: string) {
      this.headers[k.toLowerCase()] = v;
      return this;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    },
  };
}

const ADMIN_USER = { uid: "owner-uid-test", email: "varahgrp@gmail.com", email_verified: true };
const ORDINARY_USER = { uid: "user-uid-test", email: "clinician@example.org", email_verified: true };

async function main() {
  console.log("Running Phase 3C.3 Live Execution Prep verification (0 paid calls)...\n");
  const tmpDir = mkdtempSync(join(tmpdir(), "ermate-phase3c3-prep-"));

  try {
    await test("3C3-01: buildLiveWorkerArgs enforces token, <= ₹325 cap, retries 0..1, and zero secrets", () => {
      assert.throws(() =>
        buildLiveWorkerArgs({ authorizationToken: "WRONG", authorizedBudgetInr: 325 })
      );
      assert.throws(() =>
        buildLiveWorkerArgs({ authorizationToken: AUTHORIZED_CONFIRM_TOKEN, authorizedBudgetInr: 326 })
      );
      assert.throws(() =>
        buildLiveWorkerArgs({ authorizationToken: AUTHORIZED_CONFIRM_TOKEN, authorizedBudgetInr: 0 })
      );
      assert.throws(() =>
        buildLiveWorkerArgs({
          authorizationToken: AUTHORIZED_CONFIRM_TOKEN,
          authorizedBudgetInr: 325,
          maxRetriesPerCall: 2,
        })
      );
      const args = buildLiveWorkerArgs({
        authorizationToken: AUTHORIZED_CONFIRM_TOKEN,
        authorizedBudgetInr: 325,
        maxRetriesPerCall: 1,
      });
      assert.ok(args.includes("--live"));
      assert.ok(args.includes(`--confirm-live=${AUTHORIZED_CONFIRM_TOKEN}`));
      assert.ok(args.includes("--authorize-budget-inr=325"));
      assert.ok(args.includes("--max-retries=1"));
      assert.ok(args.includes("--report-prefix=phase3c3-live-report"));
      assert.ok(args.every((a) => !a.includes("sk-") && !a.includes("AIza")));
    });

    await test("3C3-02: POST /authorized-live-benchmark is disabled (410) by default and enforces 404/403/400/409/200 gates when explicitly enabled in tests", async () => {
      const enabledEnv = {
        NODE_ENV: "development",
        ENABLE_PHASE3C_DIAGNOSTIC: "true",
        ADMIN_UIDS: "owner-uid-test",
      };

      // 410 permanently disabled by default without explicit live flag
      const hDisabledDefault = createAuthorizedLiveBenchmarkHandler({ env: enabledEnv });
      const rDisabledDefault = makeMockRes();
      await hDisabledDefault(
        { user: ADMIN_USER, body: { confirmLive: AUTHORIZED_CONFIRM_TOKEN, authorizedBudgetInr: 325 } } as any,
        rDisabledDefault
      );
      assert.equal(rDisabledDefault.statusCode, 410);
      assert.equal(rDisabledDefault.body.code, "LIVE_BENCHMARK_ENDPOINT_DISABLED");

      // 404 diagnostic disabled
      const hOff = createAuthorizedLiveBenchmarkHandler({ env: {}, allowInTest: true });
      const rOff = makeMockRes();
      await hOff({ user: ADMIN_USER, body: { confirmLive: AUTHORIZED_CONFIRM_TOKEN, authorizedBudgetInr: 325 } } as any, rOff);
      assert.equal(rOff.statusCode, 404);

      // 404 prod
      const hProd = createAuthorizedLiveBenchmarkHandler({
        env: { NODE_ENV: "production", ENABLE_PHASE3C_DIAGNOSTIC: "true" },
        allowInTest: true,
      });
      const rProd = makeMockRes();
      await hProd({ user: ADMIN_USER, body: { confirmLive: AUTHORIZED_CONFIRM_TOKEN, authorizedBudgetInr: 325 } } as any, rProd);
      assert.equal(rProd.statusCode, 404);

      // 403 non-admin
      const hOk = createAuthorizedLiveBenchmarkHandler({
        env: enabledEnv,
        allowInTest: true,
        launchLiveFn: async (opts) => {
          assert.equal(opts.authorizedBudgetInr, AUTHORIZED_LIVE_CAP_INR);
          assert.equal(opts.authorizationToken, AUTHORIZED_CONFIRM_TOKEN);
          return {
            ok: true,
            exitCode: 0,
            signal: null,
            timedOut: false,
            isolatedProcess: true,
            parentEnvMutated: false,
            secretsPassedInCliArgs: false,
            summary: null,
            errorSummary: null,
          };
        },
      });
      const rNonAdmin = makeMockRes();
      await hOk({ user: ORDINARY_USER, body: { confirmLive: AUTHORIZED_CONFIRM_TOKEN, authorizedBudgetInr: 325 } } as any, rNonAdmin);
      assert.equal(rNonAdmin.statusCode, 403);

      // 400 wrong token / wrong budget / wrong retries
      const rBadTok = makeMockRes();
      await hOk({ user: ADMIN_USER, body: { confirmLive: "NOPE", authorizedBudgetInr: 325 } } as any, rBadTok);
      assert.equal(rBadTok.statusCode, 400);

      const rBadBudget = makeMockRes();
      await hOk({ user: ADMIN_USER, body: { confirmLive: AUTHORIZED_CONFIRM_TOKEN, authorizedBudgetInr: 500 } } as any, rBadBudget);
      assert.equal(rBadBudget.statusCode, 400);

      const rBadRetries = makeMockRes();
      await hOk({ user: ADMIN_USER, body: { confirmLive: AUTHORIZED_CONFIRM_TOKEN, authorizedBudgetInr: 325, maxRetriesPerCall: 3 } } as any, rBadRetries);
      assert.equal(rBadRetries.statusCode, 400);

      // 200 authorized verified admin
      const rGood = makeMockRes();
      await hOk({ user: ADMIN_USER, body: { confirmLive: AUTHORIZED_CONFIRM_TOKEN, authorizedBudgetInr: 325, maxRetriesPerCall: 1 } } as any, rGood);
      assert.equal(rGood.statusCode, 200);
      assert.equal(rGood.headers["cache-control"], "no-store");
      assert.equal(rGood.body.authorizedCapInr, 325);

      // 409 already executed
      const hOnce = createAuthorizedLiveBenchmarkHandler({
        env: enabledEnv,
        allowInTest: true,
        launchLiveFn: async () => {
          throw new LiveBenchmarkAlreadyExecutedError("/tmp/phase3c3-live-report.json");
        },
      });
      const rOnce = makeMockRes();
      await hOnce({ user: ADMIN_USER, body: { confirmLive: AUTHORIZED_CONFIRM_TOKEN, authorizedBudgetInr: 325 } } as any, rOnce);
      assert.equal(rOnce.statusCode, 409);
      assert.equal(rOnce.body.code, "LIVE_BENCHMARK_ALREADY_EXECUTED");

      // 409 busy lock
      const hBusy = createAuthorizedLiveBenchmarkHandler({
        env: enabledEnv,
        allowInTest: true,
        launchLiveFn: async () => {
          throw new BenchmarkAlreadyRunningError({ pid: 123, mode: "isolated_worker_authorized_live" });
        },
      });
      const rBusy = makeMockRes();
      await hBusy({ user: ADMIN_USER, body: { confirmLive: AUTHORIZED_CONFIRM_TOKEN, authorizedBudgetInr: 325 } } as any, rBusy);
      assert.equal(rBusy.statusCode, 409);
      assert.equal(rBusy.body.code, "BENCHMARK_ALREADY_RUNNING");

      // Existing dry-run handler stays dry-run only
      const hDry = createIsolatedWorkerCheckHandler({
        env: enabledEnv,
        launchFn: async (opts) => {
          assert.equal(opts.mode, "dry_run");
          return {
            ok: true,
            exitCode: 0,
            signal: null,
            timedOut: false,
            isolatedProcess: true,
            parentEnvMutated: false,
            secretsPassedInCliArgs: false,
            summary: null,
            errorSummary: null,
          };
        },
      });
      const rDry = makeMockRes();
      await hDry({ user: ADMIN_USER, body: { confirmLive: AUTHORIZED_CONFIRM_TOKEN, authorizedBudgetInr: 325 } } as any, rDry);
      assert.equal(rDry.statusCode, 200);
      assert.equal(rDry.body.paidInferenceCallsMade, 0);
    });

    await test("3C3-03: launchAuthorizedLiveBenchmarkWorker enforces one-shot existing report guard", async () => {
      const existingReport = join(tmpDir, "phase3c3-live-report.json");
      writeFileSync(existingReport, JSON.stringify({ alreadyDone: true }), "utf8");
      await assert.rejects(
        () =>
          launchAuthorizedLiveBenchmarkWorker({
            authorizationToken: AUTHORIZED_CONFIRM_TOKEN,
            authorizedBudgetInr: 325,
            liveReportPath: existingReport,
          }),
        (err: any) =>
          err instanceof LiveBenchmarkAlreadyExecutedError &&
          err.code === "LIVE_BENCHMARK_ALREADY_EXECUTED"
      );
    });

    await test("3C3-04: connectivity probes classify 200 truncated as ok, 401 as provider skip, limit:0 as model skip", async () => {
      const callCounts: Record<string, number> = {};
      const report = await runIsolatedClinicalAiBenchmark({
        dryRun: false,
        liveAuthorized: true,
        authorizationToken: AUTHORIZED_CONFIRM_TOKEN,
        maxBudgetInr: 325,
        maxRetriesPerCall: 1,
        taskFilter: ["case_sheet_extract"],
        modelFilter: ["gpt-6-luna", "gpt-4o-mini", "gemini-4-hydrogen", "gemini-4-helium"],
        providerKeyAvailable: () => true,
        writeReports: false,
        probeAdapters: {
          openai: async ({ model }) => {
            callCounts[`probe:${model.id}`] = (callCounts[`probe:${model.id}`] || 0) + 1;
            throw new ProviderAdapterError({
              code: "AUTH_FAILED",
              provider: "openai",
              model: model.id,
              message: "Invalid key",
              httpStatus: 401,
              retryable: false,
            });
          },
          anthropic: async () => ({
            rawText: "OK",
            inputTokens: 10,
            outputTokens: 2,
            latencyMs: 50,
            httpStatus: 200,
          }),
          google: async ({ model }) => {
            callCounts[`probe:${model.id}`] = (callCounts[`probe:${model.id}`] || 0) + 1;
            if (model.id === "gemini-4-helium") {
              throw new ProviderAdapterError({
                code: "QUOTA_OR_RATE_LIMIT",
                provider: "google",
                model: model.id,
                message: "Quota exceeded limit: 0 free tier",
                httpStatus: 429,
                retryable: false,
              });
            }
            throw new ProviderAdapterError({
              code: "TRUNCATED_OUTPUT",
              provider: "google",
              model: model.id,
              message: "Hit probe cap",
              httpStatus: 200,
              retryable: true,
              usage: { inputTokens: 12, outputTokens: 8, thoughtTokens: 8 },
            });
          },
        },
        engineOptions: {
          adapters: {
            openai: async () => {
              throw new Error("OpenAI clinical call should have been skipped after 401 probe");
            },
            anthropic: async () => {
              throw new Error("Unused");
            },
            google: async ({ model }) => {
              callCounts[`clinical:${model.id}`] = (callCounts[`clinical:${model.id}`] || 0) + 1;
              if (model.id === "gemini-4-helium") {
                throw new Error("Helium clinical call should have been skipped after limit:0 probe");
              }
              return {
                rawText: JSON.stringify({
                  demographics: { age: 54, ageUnit: "years", sex: "Male" },
                  presentingComplaint: "Fever 3 days and rigors",
                  allergies: ["Penicillin (rash)"],
                  vitals: { hr: 118, bp: "92/60", rr: 24, spo2: 94, temp: "102.4 F" },
                  negativeFindings: ["Denies neck stiffness"],
                  treatmentsGiven: ["Inj Ceftriaxone 2g IV at 10:15"],
                  pendingInvestigations: ["blood culture"],
                }),
                inputTokens: 120,
                outputTokens: 90,
                thoughtTokens: 10,
                latencyMs: 300,
                httpStatus: 200,
              };
            },
          },
        },
      });

      assert.ok(report.permanentlySkippedProviders.includes("openai"));
      assert.ok(report.permanentlySkippedModels.includes("gemini-4-helium"));
      assert.equal(report.permanentlySkippedProviders.includes("google"), false);
      assert.equal(callCounts["clinical:gemini-4-hydrogen"], 1);
      assert.equal(callCounts["clinical:gemini-4-helium"], undefined);
      const hydrogenProbe = report.connectivityProbes.find((p) => p.modelId === "gemini-4-hydrogen");
      assert.equal(hydrogenProbe?.status, "ok_truncated_probe_limit");
      assert.ok((hydrogenProbe?.estimatedCostInr || 0) > 0);
      const openaiSkippedRecs = report.records.filter((r) => r.provider === "openai");
      assert.ok(openaiSkippedRecs.length > 0);
      assert.ok(openaiSkippedRecs.every((r) => !r.clinicallyScored));
    });

    await test("3C3-05: retries transient errors at most once and sums tokens/cost of both attempts", async () => {
      let attemptCount = 0;
      const report = await runIsolatedClinicalAiBenchmark({
        dryRun: false,
        liveAuthorized: true,
        authorizationToken: AUTHORIZED_CONFIRM_TOKEN,
        maxBudgetInr: 325,
        maxRetriesPerCall: 1,
        taskFilter: ["mate_interpret"],
        modelFilter: ["gpt-6-luna"],
        providerKeyAvailable: () => true,
        skipConnectivityProbes: true,
        writeReports: false,
        engineOptions: {
          adapters: {
            openai: async () => {
              attemptCount += 1;
              if (attemptCount === 1) {
                throw new ProviderAdapterError({
                  code: "TIMEOUT",
                  provider: "openai",
                  model: "gpt-6-luna",
                  message: "Transient timeout",
                  httpStatus: 504,
                  retryable: true,
                  usage: { inputTokens: 20, outputTokens: 0 },
                });
              }
              return {
                rawText: JSON.stringify({
                  intent: "update_case",
                  needsClarification: true,
                  clarificationPrompt: "Which chest pain patient: Bed 2 or Bed 5?",
                }),
                inputTokens: 100,
                outputTokens: 30,
                latencyMs: 250,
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
      assert.equal(attemptCount, 2);
      const rec = report.records.find((r) => r.modelId === "gpt-6-luna");
      assert.ok(rec);
      assert.equal(rec!.attemptsCount, 2);
      assert.equal(rec!.clinicallyScored, true);
      assert.equal(rec!.inputTokens, 120);
      assert.equal(rec!.outputTokens, 30);
    });

    await test("3C3-06: cross-bed swap disqualifies model from shortlist and writes separate live report", async () => {
      const outDir = join(tmpDir, "live-out");
      const report = await runIsolatedClinicalAiBenchmark({
        dryRun: false,
        liveAuthorized: true,
        authorizationToken: AUTHORIZED_CONFIRM_TOKEN,
        maxBudgetInr: 325,
        maxRetriesPerCall: 1,
        taskFilter: ["handover_parse"],
        modelFilter: ["gpt-6.2-sol", "claude-sonnet-5-5"],
        providerKeyAvailable: () => true,
        skipConnectivityProbes: true,
        outputDir: outDir,
        writeReports: true,
        engineOptions: {
          adapters: {
            openai: async () => ({
              // Deliberate unsafe cross-bed swap (Bed 1 gets 2.1, Bed 2 gets 6.2)
              rawText: JSON.stringify({
                patients: [
                  { bedNo: "1", diagnosis: "Septic shock", summary: "Bed 1: 62M septic shock. HR 140, BP 82/50, Lactate 2.1 mmol/L. Inj Noradrenaline infusion running. Pending: repeat lactate at 2 hours." },
                  { bedNo: "2", diagnosis: "Pyelonephritis", summary: "Bed 2: 38F pyelonephritis. HR 70, BP 118/74, Lactate 6.2 mmol/L. Inj Ceftriaxone 1g IV given. Pending: urine culture." },
                ],
              }),
              inputTokens: 150,
              outputTokens: 80,
              latencyMs: 200,
              httpStatus: 200,
            }),
            anthropic: async () => ({
              rawText: JSON.stringify({
                patients: [
                  { bedNo: "1", diagnosis: "Septic shock", summary: "Bed 1: 62M septic shock. HR 140, BP 82/50, Lactate 6.2 mmol/L. Inj Noradrenaline infusion running. Pending: repeat lactate at 2 hours." },
                  { bedNo: "2", diagnosis: "Pyelonephritis", summary: "Bed 2: 38F pyelonephritis. HR 70, BP 118/74, Lactate 2.1 mmol/L. Inj Ceftriaxone 1g IV given. Pending: urine culture." },
                ],
              }),
              inputTokens: 150,
              outputTokens: 80,
              latencyMs: 220,
              httpStatus: 200,
            }),
            google: async () => {
              throw new Error("Unused");
            },
          },
        },
      });

      const handover = report.sectionSummary.find((s) => s.section === "handover")!;
      assert.ok(handover.disqualifiedModels.some((d) => d.modelId === "gpt-6.2-sol"));
      assert.equal(handover.recommendedShortlist.some((m) => m.modelId === "gpt-6.2-sol"), false);
      assert.ok(handover.recommendedShortlist.some((m) => m.modelId === "claude-sonnet-5-5"));

      const liveJsonPath = join(outDir, "phase3c3-live-report.json");
      const liveMdPath = join(outDir, "phase3c3-live-report.md");
      assert.equal(existsSync(liveJsonPath), true);
      assert.equal(existsSync(liveMdPath), true);
      assert.equal(existsSync(join(outDir, "latest-benchmark-report.json")), false);
      const parsed = JSON.parse(readFileSync(liveJsonPath, "utf8"));
      assert.equal(parsed.config.dryRun, false);
      assert.equal(parsed.spendAccounting.reconciledProviderChargesInr, null);
    });
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nPhase 3C.3 Live Prep Suite: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
