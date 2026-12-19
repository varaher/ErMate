/**
 * verify_clinical_ai_phase3c5.ts
 *
 * Offline preflight verification suite for Phase 3C.5 (Authorized Targeted Live Re-Benchmark).
 * ZERO paid inference calls. ZERO Firestore/credit mutations.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PHASE3C4_TARGETED_REBENCHMARK_PAIRS,
  computeConnectivityProbeReservation,
  runIsolatedClinicalAiBenchmark,
} from "./clinical_ai_benchmark_runner.ts";
import {
  DEFAULT_LIVE_REPORT_PATH,
  DEFAULT_LIVE_RUN_STATE_PATH,
  LiveBenchmarkAlreadyExecutedError,
  LiveBenchmarkInterruptedError,
  PHASE3C5_AUTHORIZED_LIVE_CAP_INR,
  PHASE3C5_CONFIRM_TOKEN,
  buildLiveWorkerArgs,
  readPhase3c5LiveStatus,
  startAuthorizedPhase3c5LiveBenchmarkBackground,
  writeLiveRunStateAtomic,
} from "./server/aiEngine/isolatedBenchmarkLauncher.ts";
import {
  createPhase3c5LiveBenchmarkStartHandler,
  createPhase3c5StatusHandler,
} from "./server/routes/phase3cDiagnostic.routes.ts";
import {
  isCaseSheetEngineEnabled,
  isDischargeEngineEnabled,
  isHandoverEngineEnabled,
  isMateEngineEnabled,
} from "./server/aiEngine/featureGates.ts";
import {
  MODEL_CATALOG,
  getDefaultPolicyMode,
  isAstraBenchmarkApproved,
  isGeminiNeonQuotaConfirmed,
} from "./server/aiEngine/policies.ts";
import { callGoogleAdapter } from "./server/aiEngine/adapters.ts";
import { clinicalFactsProblem } from "./server/caseSummaryHpi.ts";
import { createHpiFromCaseHandler } from "./server/routes/hpi.routes.ts";

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err: any) {
    failed += 1;
    console.error(`  ✗ ${name}: ${err?.message || err}`);
  }
}

function makeMockRes() {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: null as any,
    setHeader(k: string, v: string) {
      this.headers[k.toLowerCase()] = v;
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
  return res;
}

const adminUser = {
  uid: "admin-uid-1",
  email: "varahgrp@gmail.com",
  email_verified: true,
};

async function main() {
  console.log("=== Phase 3C.5 Preflight Verification (100% Offline, 0 Paid Calls) ===");

  // 3C5-01: Gemini probe reservations match enforced 256-token floor + thinking reserve
  await test("3C5-01: Gemini probe reservations match actual enforceable limits (256 floor + thinking)", () => {
    for (const id of ["gemini-4-hydrogen", "gemini-4-helium", "gemini-4-neon"]) {
      const r = computeConnectivityProbeReservation(id, "google", MODEL_CATALOG[id]);
      assert.equal(r.inputTokens, 32);
      assert.equal(r.outputTokens, 256, `${id} must reserve 256 output tokens`);
      assert.equal(r.thoughtTokens, 256, `${id} must reserve 256 thought tokens`);
    }
    const g31 = computeConnectivityProbeReservation(
      "gemini-3.1-pro-preview",
      "google",
      MODEL_CATALOG["gemini-3.1-pro-preview"]
    );
    assert.equal(g31.outputTokens, 16);
    assert.equal(g31.thoughtTokens, 256);

    const oai = computeConnectivityProbeReservation("gpt-6-luna", "openai", MODEL_CATALOG["gpt-6-luna"]);
    assert.equal(oai.outputTokens, 16);
    assert.equal(oai.thoughtTokens, 0);

    const ant = computeConnectivityProbeReservation("claude-sonnet-5-5", "anthropic", MODEL_CATALOG["claude-sonnet-5-5"]);
    assert.equal(ant.outputTokens, 16);
    assert.equal(ant.thoughtTokens, 0);
  });

  // 3C5-02: Recalculated targeted 39-pair dry-run budget + corrected probes <= ₹280
  await test("3C5-02: Recalculated 39-pair targeted budget (1 retry + corrected probes) <= ₹280 cap", async () => {
    const rep = await runIsolatedClinicalAiBenchmark({
      dryRun: true,
      mode: "single_model",
      maxBudgetInr: PHASE3C5_AUTHORIZED_LIVE_CAP_INR,
      maxRetriesPerCall: 1,
      pairFilter: PHASE3C4_TARGETED_REBENCHMARK_PAIRS,
      runId: "phase3c5-dryrun-preflight",
      writeReports: false,
      providerKeyAvailable: () => true,
    });
    assert.equal(rep.config.dryRun, true);
    assert.equal(rep.config.runId, "phase3c5-dryrun-preflight");
    assert.equal(rep.totals.totalPlannedCalls, 39);
    assert.equal(rep.totals.totalExecutedCalls, 0);
    assert.equal(rep.totals.actualExpenditureInr, 0);

    const secMap = Object.fromEntries(rep.sectionSummary.map((s) => [s.section, s.plannedCalls]));
    assert.equal(secMap.case_sheet, 20);
    assert.equal(secMap.discharge_summary, 4);
    assert.equal(secMap.handover, 5);
    assert.equal(secMap.mate, 10);

    // Corrected probes must be strictly greater than old ₹0.2430 (now includes Gemini 256+256)
    assert.ok(
      rep.budgetLedger.reservedConnectivityProbesInr > 1.5,
      `Expected corrected probes > ₹1.50, got ₹${rep.budgetLedger.reservedConnectivityProbesInr}`
    );
    // Total retry-inclusive + corrected probes must stay strictly <= ₹280
    assert.ok(
      rep.budgetScenarios.singleRunWithRetriesAndProbesInr <= PHASE3C5_AUTHORIZED_LIVE_CAP_INR,
      `Budget ₹${rep.budgetScenarios.singleRunWithRetriesAndProbesInr} exceeds ₹${PHASE3C5_AUTHORIZED_LIVE_CAP_INR} cap`
    );
    console.log(
      `    [budget] probes=₹${rep.budgetLedger.reservedConnectivityProbesInr.toFixed(4)} | noRetry=₹${rep.budgetScenarios.singleRunNoRetriesInr.toFixed(2)} | w/1Retry+Probes=₹${rep.budgetScenarios.singleRunWithRetriesAndProbesInr.toFixed(2)} | headroomVs280=₹${(280 - rep.budgetScenarios.singleRunWithRetriesAndProbesInr).toFixed(2)}`
    );
  });

  // 3C5-03: Phase 3C.5 launcher guards Phase 3C.3 paths, token/budget, and duplicate/interrupted states
  await test("3C5-03: Phase 3C.5 launcher refuses Phase 3C.3 paths, bad caps/tokens, and duplicate/interrupted runs", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "ermate-p3c5-test-"));
    try {
      const reportPath = join(tmpDir, "phase3c5-live-report.json");
      const statePath = join(tmpDir, "phase3c5-run-state.json");
      const lockPath = join(tmpDir, "phase3c5.lock");

      // Refuses Phase 3C.3 paths
      assert.throws(
        () =>
          startAuthorizedPhase3c5LiveBenchmarkBackground({
            authorizationToken: PHASE3C5_CONFIRM_TOKEN,
            authorizedBudgetInr: 280,
            liveReportPath: DEFAULT_LIVE_REPORT_PATH,
            runStatePath: statePath,
            lockPath,
          }),
        /REFUSED: Phase 3C\.5 must use distinct/
      );
      assert.throws(
        () =>
          startAuthorizedPhase3c5LiveBenchmarkBackground({
            authorizationToken: PHASE3C5_CONFIRM_TOKEN,
            authorizedBudgetInr: 280,
            liveReportPath: reportPath,
            runStatePath: DEFAULT_LIVE_RUN_STATE_PATH,
            lockPath,
          }),
        /REFUSED: Phase 3C\.5 must use distinct/
      );

      // Refuses wrong budget (>280 or 325) and wrong token
      assert.throws(
        () =>
          startAuthorizedPhase3c5LiveBenchmarkBackground({
            authorizationToken: PHASE3C5_CONFIRM_TOKEN,
            authorizedBudgetInr: 325,
            liveReportPath: reportPath,
            runStatePath: statePath,
            lockPath,
          }),
        /must equal exactly ₹280/
      );
      assert.throws(
        () =>
          startAuthorizedPhase3c5LiveBenchmarkBackground({
            authorizationToken: "DR_NEERAJ_AUTHORIZED",
            authorizedBudgetInr: 280,
            liveReportPath: reportPath,
            runStatePath: statePath,
            lockPath,
          }),
        /Invalid Phase 3C\.5/
      );

      // CLI args include --targeted-phase3c4-rebenchmark, --run-id, --authorize-budget-inr=280, zero secrets
      const args = buildLiveWorkerArgs({
        authorizationToken: PHASE3C5_CONFIRM_TOKEN,
        authorizedBudgetInr: 280,
        maxAllowedCapInr: 280,
        maxRetriesPerCall: 1,
        reportPrefix: "phase3c5-live-report",
        runStatePath: statePath,
        runId: "phase3c5-targeted-live-test",
        targetedPhase3c4Rebenchmark: true,
      });
      assert.ok(args.includes("--targeted-phase3c4-rebenchmark"));
      assert.ok(args.includes("--authorize-budget-inr=280"));
      assert.ok(args.includes("--report-prefix=phase3c5-live-report"));
      assert.ok(args.includes("--run-id=phase3c5-targeted-live-test"));

      // Blocks interrupted prior state
      writeLiveRunStateAtomic(statePath, {
        runId: "phase3c5-prev",
        status: "interrupted",
        startedAt: new Date().toISOString(),
        lastUpdatedAt: new Date().toISOString(),
        pid: 99999,
        authorizedBudgetInr: 280,
        liveReportPath: reportPath,
        probesCompleted: 4,
        callsCompleted: 2,
        actualSpentInr: 1.5,
        remainingHeadroomInr: 278.5,
        lastEvent: "worker_timed_out",
      });
      assert.throws(
        () =>
          startAuthorizedPhase3c5LiveBenchmarkBackground({
            authorizationToken: PHASE3C5_CONFIRM_TOKEN,
            authorizedBudgetInr: 280,
            liveReportPath: reportPath,
            runStatePath: statePath,
            lockPath,
          }),
        LiveBenchmarkInterruptedError
      );

      // Blocks existing report
      writeFileSync(reportPath, JSON.stringify({ config: { runId: "done" } }), "utf8");
      assert.throws(
        () =>
          startAuthorizedPhase3c5LiveBenchmarkBackground({
            authorizationToken: PHASE3C5_CONFIRM_TOKEN,
            authorizedBudgetInr: 280,
            liveReportPath: reportPath,
            runStatePath: statePath,
            lockPath,
          }),
        LiveBenchmarkAlreadyExecutedError
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // 3C5-04: HTTP handlers enforce gates, platform admin, exact ₹280 payload, and HTTP 202 async return
  await test("3C5-04: Phase 3C.5 HTTP handlers enforce 404 disabled/prod, 403 non-admin, and 202 async launch", async () => {
    const prodHandler = createPhase3c5LiveBenchmarkStartHandler({
      env: { NODE_ENV: "production", ENABLE_PHASE3C_DIAGNOSTIC: "true" },
    });
    const rProd = makeMockRes();
    await prodHandler({ user: adminUser, body: {} } as any, rProd);
    assert.equal(rProd.statusCode, 404);

    const nonAdminHandler = createPhase3c5LiveBenchmarkStartHandler({
      env: { NODE_ENV: "development", ENABLE_PHASE3C_DIAGNOSTIC: "true", K_SERVICE: "ais-dev-test" },
    });
    const rUser = makeMockRes();
    await nonAdminHandler({ user: { uid: "u2", email: "doc@hospital.org", email_verified: true }, body: {} } as any, rUser);
    assert.equal(rUser.statusCode, 403);

    let receivedOpts: any = null;
    const okHandler = createPhase3c5LiveBenchmarkStartHandler({
      env: { NODE_ENV: "development", ENABLE_PHASE3C_DIAGNOSTIC: "true", K_SERVICE: "ais-dev-test" },
      startLiveFn: (opts) => {
        receivedOpts = opts;
        return {
          started: true,
          runId: "phase3c5-targeted-live-mock",
          authorizedBudgetInr: 280,
          plannedCalls: 39,
          liveReportPath: "benchmark-results/phase3c5-live-report.json",
          runStatePath: "benchmark-results/phase3c5-run-state.json",
          childPid: 12345,
          isolatedProcess: true,
          parentEnvMutated: false,
          secretsPassedInCliArgs: false,
        };
      },
    });
    const r202 = makeMockRes();
    await okHandler(
      {
        user: adminUser,
        body: {
          confirmLive: PHASE3C5_CONFIRM_TOKEN,
          authorizedBudgetInr: 280,
          maxRetriesPerCall: 1,
        },
      } as any,
      r202
    );
    assert.equal(r202.statusCode, 202);
    assert.equal(r202.body.accepted, true);
    assert.equal(r202.body.plannedCalls, 39);
    assert.equal(r202.body.authorizedCapInr, 280);
    assert.equal(r202.headers["cache-control"], "no-store");
    assert.equal(receivedOpts.authorizedBudgetInr, 280);
  });

  // 3C5-05: Active production workflows untouched while all 4 feature flags remain disabled
  await test("3C5-05: All 4 clinical AI flags disabled, prod baseline & Astra/Neon gates intact, HPI route bypasses engine", async () => {
    assert.equal(isCaseSheetEngineEnabled(), false);
    assert.equal(isDischargeEngineEnabled(), false);
    assert.equal(isHandoverEngineEnabled(), false);
    assert.equal(isMateEngineEnabled(), false);
    assert.equal(getDefaultPolicyMode(), "production_baseline");
    assert.equal(isAstraBenchmarkApproved(), false);
    assert.equal(isGeminiNeonQuotaConfirmed(), false);

    // Calling HPI handler with disabled flag must NEVER invoke engine adapters
    let engineAdapterCalled = false;
    const hpiHandler = createHpiFromCaseHandler({
      engineOptions: {
        adapters: {
          openai: async () => {
            engineAdapterCalled = true;
            throw new Error("should not be called");
          },
          anthropic: async () => {
            engineAdapterCalled = true;
            throw new Error("should not be called");
          },
          google: async () => {
            engineAdapterCalled = true;
            throw new Error("should not be called");
          },
        },
      },
    });
    const res = makeMockRes();
    await hpiHandler({ user: adminUser, body: {} } as any, res);
    assert.equal(engineAdapterCalled, false);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.source, "none");
  });

  // 3C5-06: Production HPI negation guardrails preserved while false positives remain fixed
  await test("3C5-06: HPI clinicalFactsProblem catches true negation flip and allows valid negations", () => {
    const src = "42F epigastric pain 6h. No fever. Vomiting x2.";
    assert.equal(
      clinicalFactsProblem("42-year-old female with epigastric pain for 6 hours and vomiting. Fever: absent.", src),
      null
    );
    const flipped = clinicalFactsProblem(
      "42-year-old female with epigastric pain for 6 hours, vomiting, and fever.",
      src
    );
    assert.ok(flipped && /fever/i.test(flipped), `Expected flipped fever to be flagged, got: ${flipped}`);
  });

  // 3C5-07: Google generateContent attaches usageMetadata on MAX_TOKENS TRUNCATED_OUTPUT
  await test("3C5-07: Google generateContent attaches usage metadata on MAX_TOKENS truncation", async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    const prevFetch = globalThis.fetch;
    process.env.GEMINI_API_KEY = "test-key-offline-only";
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: "O" }] } }],
          usageMetadata: {
            promptTokenCount: 28,
            candidatesTokenCount: 16,
            thoughtsTokenCount: 144,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )) as typeof fetch;
    try {
      let caught: any = null;
      try {
        await callGoogleAdapter({
          model: MODEL_CATALOG["gemini-3.1-pro-preview"],
          userPrompt: "Reply OK",
          temperature: 0,
          maxOutputTokens: 16,
          timeoutMs: 5_000,
        });
      } catch (e) {
        caught = e;
      }
      assert.ok(caught, "Expected TRUNCATED_OUTPUT error");
      assert.equal(caught.code, "TRUNCATED_OUTPUT");
      assert.equal(caught.httpStatus, 200);
      assert.equal(caught.usage?.inputTokens, 28);
      assert.equal(caught.usage?.outputTokens, 16);
      assert.equal(caught.usage?.thoughtTokens, 144);
    } finally {
      globalThis.fetch = prevFetch;
      if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevKey;
    }
  });

  // 3C5-08: Status reader & status handler return clean empty state prior to run
  await test("3C5-08: Phase 3C.5 status reader & handler safely report not-started state", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "ermate-p3c5-stat-"));
    try {
      const st = readPhase3c5LiveStatus({
        liveReportPath: join(tmpDir, "missing.json"),
        runStatePath: join(tmpDir, "missing-state.json"),
        lockPath: join(tmpDir, "missing.lock"),
      });
      assert.equal(st.runState, null);
      assert.equal(st.reportExists, false);
      assert.equal(st.lockActive, false);
      assert.equal(st.sanitizedReportSummary, null);

      const handler = createPhase3c5StatusHandler({
        env: { NODE_ENV: "development", ENABLE_PHASE3C_DIAGNOSTIC: "true", K_SERVICE: "ais-dev-test" },
        liveReportPath: join(tmpDir, "missing.json"),
        runStatePath: join(tmpDir, "missing-state.json"),
        lockPath: join(tmpDir, "missing.lock"),
      });
      const res = makeMockRes();
      await handler({ user: adminUser } as any, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.readOnly, true);
      assert.equal(res.body.reportExists, false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  console.log(`\nPhase 3C.5 preflight verification summary: ${passed}/${passed + failed} passed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
