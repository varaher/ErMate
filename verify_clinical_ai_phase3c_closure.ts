/**
 * verify_clinical_ai_phase3c_closure.ts
 *
 * Phase 3C Isolated Execution Closure verification suite.
 * Verifies all 10 GitHub audit closure requirements with ZERO paid inference calls
 * and ZERO exposure of real API keys.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_PROPOSED_BUDGET_CAP_INR,
  ENFORCEABLE_PROVIDER_LIMITS,
  runIsolatedClinicalAiBenchmark,
} from "./clinical_ai_benchmark_runner.ts";
import {
  BenchmarkAlreadyRunningError,
  acquireBenchmarkLock,
  buildIsolatedWorkerEnv,
  buildWorkerArgs,
  launchIsolatedBenchmarkWorker,
} from "./server/aiEngine/isolatedBenchmarkLauncher.ts";
import { createIsolatedWorkerCheckHandler } from "./server/routes/phase3cDiagnostic.routes.ts";
import {
  getDefaultPolicyMode,
  isAstraBenchmarkApproved,
  isGeminiNeonQuotaConfirmed,
  getTaskPolicy,
} from "./server/aiEngine/policies.ts";
import { getAiUsageSinkForTests, setAiUsageSinkForTests } from "./server/services/aiUsage.ts";
import { round4 } from "./server/services/aiPrices.ts";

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
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: null,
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
  return res;
}

const ADMIN_USER = {
  uid: "owner-uid-test",
  email: "varahgrp@gmail.com",
  email_verified: true,
};

const ORDINARY_USER = {
  uid: "user-uid-test",
  email: "clinician@example.org",
  email_verified: true,
};

async function main() {
  console.log("Running Phase 3C Isolated Execution Closure verification...\n");

  const tmpDir = mkdtempSync(join(tmpdir(), "ermate-phase3c-closure-"));

  try {
    // 1. Express in-process execution guard
    await test("3CC-01: refuses direct execution inside active Express server process", async () => {
      const prev = (globalThis as any).__ERMATE_EXPRESS_SERVER_ACTIVE__;
      (globalThis as any).__ERMATE_EXPRESS_SERVER_ACTIVE__ = true;
      try {
        await assert.rejects(
          () => runIsolatedClinicalAiBenchmark({ dryRun: true, writeReports: false }),
          /cannot execute inside the Express server process/i
        );
      } finally {
        if (prev === undefined) delete (globalThis as any).__ERMATE_EXPRESS_SERVER_ACTIVE__;
        else (globalThis as any).__ERMATE_EXPRESS_SERVER_ACTIVE__ = prev;
      }
    });

    // 2. Parent process env and global aiUsage sink restored cleanly
    await test("3CC-02: restores parent AI_BENCHMARK_ISOLATED env and aiUsage test sink in finally", async () => {
      const prevEnv = process.env.AI_BENCHMARK_ISOLATED;
      const sentinelSink = async () => {};
      setAiUsageSinkForTests(sentinelSink);
      delete process.env.AI_BENCHMARK_ISOLATED;
      try {
        await runIsolatedClinicalAiBenchmark({ dryRun: true, writeReports: false });
        assert.equal(process.env.AI_BENCHMARK_ISOLATED, undefined);
        assert.equal(getAiUsageSinkForTests(), sentinelSink);

        process.env.AI_BENCHMARK_ISOLATED = "custom_prev";
        await runIsolatedClinicalAiBenchmark({ dryRun: true, writeReports: false });
        assert.equal(process.env.AI_BENCHMARK_ISOLATED, "custom_prev");
        assert.equal(getAiUsageSinkForTests(), sentinelSink);
      } finally {
        if (prevEnv === undefined) delete process.env.AI_BENCHMARK_ISOLATED;
        else process.env.AI_BENCHMARK_ISOLATED = prevEnv;
        setAiUsageSinkForTests(null);
      }
    });

    // 3. Minimal env allowlist & zero secret leakage in CLI args
    await test("3CC-03: buildIsolatedWorkerEnv drops non-provider secrets and allows only the 3 provider keys", () => {
      const fakeEnv: NodeJS.ProcessEnv = {
        PATH: "/usr/bin",
        HOME: "/root",
        TZ: "Asia/Kolkata",
        USD_INR_RATE: "88",
        OPENAI_API_KEY: "sk-test-openai-sentinel",
        ANTHROPIC_API_KEY: "sk-ant-test-sentinel",
        GEMINI_API_KEY: "AIza-test-sentinel",
        FIREBASE_SERVICE_ACCOUNT: "must-be-dropped",
        GOOGLE_APPLICATION_CREDENTIALS: "/secret/sa.json",
        SARVAM_API_KEY: "must-be-dropped",
        STRIPE_SECRET_KEY: "must-be-dropped",
        RAZORPAY_KEY_SECRET: "must-be-dropped",
        SESSION_SECRET: "must-be-dropped",
        ADMIN_UIDS: "must-be-dropped",
      };
      const childEnv = buildIsolatedWorkerEnv(fakeEnv);
      assert.equal(childEnv.AI_BENCHMARK_ISOLATED, "true");
      assert.equal(childEnv.ERMATE_ISOLATED_WORKER, "true");
      assert.equal(childEnv.OPENAI_API_KEY, "sk-test-openai-sentinel");
      assert.equal(childEnv.ANTHROPIC_API_KEY, "sk-ant-test-sentinel");
      assert.equal(childEnv.GEMINI_API_KEY, "AIza-test-sentinel");
      assert.equal(childEnv.TZ, "Asia/Kolkata");
      assert.equal(childEnv.USD_INR_RATE, "88");
      for (const dropped of [
        "FIREBASE_SERVICE_ACCOUNT",
        "GOOGLE_APPLICATION_CREDENTIALS",
        "SARVAM_API_KEY",
        "STRIPE_SECRET_KEY",
        "RAZORPAY_KEY_SECRET",
        "SESSION_SECRET",
        "ADMIN_UIDS",
      ]) {
        assert.equal(childEnv[dropped], undefined, `Expected ${dropped} to be dropped from worker env`);
      }

      const args = buildWorkerArgs("dry_run");
      const joined = args.join(" ");
      assert.equal(joined.includes("sk-test-openai-sentinel"), false);
      assert.equal(joined.includes("sk-ant-test-sentinel"), false);
      assert.equal(joined.includes("AIza-test-sentinel"), false);
      assert.equal(joined.includes("--live"), false);
      assert.ok(args.includes("--stdout-summary"));
      assert.ok(args.includes("--no-write-reports"));
      assert.ok(args.includes("--lock-managed-by-parent"));
    });

    // 4. Default budget reconciled to ₹325 (never ₹500) & explicit live cap honoured verbatim
    await test("3CC-04: default budget reconciled to ₹325 and live authorization requires explicit positive cap", async () => {
      assert.equal(DEFAULT_PROPOSED_BUDGET_CAP_INR, 325);
      const dryReport = await runIsolatedClinicalAiBenchmark({ dryRun: true, writeReports: false });
      assert.equal(dryReport.config.maxBudgetInr, 325);
      assert.equal(dryReport.budgetScenarios.proposedBudgetCapInr, 325);
      assert.equal(dryReport.budgetLedger.authorizedCapInr, 325);
      assert.equal(dryReport.budgetScenarios.isSpendingAuthorized, false);

      // Missing explicit cap rejects live execution
      const rejectedReport = await runIsolatedClinicalAiBenchmark({
        dryRun: false,
        liveAuthorized: true,
        authorizationToken: "DR_NEERAJ_AUTHORIZED",
        writeReports: false,
      });
      assert.equal(rejectedReport.config.dryRun, true);
      assert.equal(rejectedReport.config.liveAuthorizationStatus, "rejected_missing_authorization");
      assert.equal(rejectedReport.config.maxBudgetInr, 325);
      assert.equal(rejectedReport.totals.totalExecutedCalls, 0);

      // Explicit positive cap is honored verbatim
      const customDry = await runIsolatedClinicalAiBenchmark({
        dryRun: true,
        maxBudgetInr: 180,
        writeReports: false,
      });
      assert.equal(customDry.config.maxBudgetInr, 180);
      assert.equal(customDry.budgetLedger.authorizedCapInr, 180);
    });

    // 5. Retry-inclusive preCallReservationInr + unified cumulative budget ledger incl. probes
    await test("3CC-05: preCallReservationInr is retry-inclusive and shares unified ledger with probes", async () => {
      const r0 = await runIsolatedClinicalAiBenchmark({
        dryRun: true,
        maxRetriesPerCall: 0,
        writeReports: false,
      });
      const r1 = await runIsolatedClinicalAiBenchmark({
        dryRun: true,
        maxRetriesPerCall: 1,
        writeReports: false,
      });
      const r2 = await runIsolatedClinicalAiBenchmark({
        dryRun: true,
        maxRetriesPerCall: 2,
        writeReports: false,
      });

      assert.ok(r0.budgetLedger.reservedConnectivityProbesInr > 0);
      assert.equal(
        r0.budgetLedger.totalProjectedInr,
        r0.budgetLedger.reservedConnectivityProbesInr
      );
      assert.equal(
        r0.budgetLedger.reservedConnectivityProbesInr,
        r0.budgetScenarios.estimatedConnectivityProbeCostInr
      );
      assert.equal(
        r0.budgetLedger.entries.filter((e) => e.kind === "connectivity_probe_reserve").length,
        r0.modelAvailabilityNotes.length
      );

      // Verify exact retry multiplier scaling on preCallReservationInr
      const rec0 = r0.records[0];
      const rec1 = r1.records[0];
      const rec2 = r2.records[0];
      assert.equal(rec1.estimatedPreCallMaxCostInr, round4(rec0.estimatedPreCallMaxCostInr * 2));
      assert.equal(rec2.estimatedPreCallMaxCostInr, round4(rec0.estimatedPreCallMaxCostInr * 3));
      assert.equal(r1.budgetLedger.retryMultiplier, 2);
      assert.equal(r2.budgetLedger.retryMultiplier, 3);

      // Verify retry-inclusive boundary: gpt-6.2-sol discharge_summary is ~₹4.26 (1x <= ₹5.00),
      // so retry-inclusive 2x reservation (~₹8.52 > ₹5.00) MUST abort BEFORE dispatch!
      let dispatched = 0;
      const tinyCapReport = await runIsolatedClinicalAiBenchmark({
        dryRun: false,
        liveAuthorized: true,
        authorizationToken: "DR_NEERAJ_AUTHORIZED",
        maxBudgetInr: 5.0,
        maxRetriesPerCall: 1,
        taskFilter: ["discharge_summary"],
        modelFilter: ["gpt-6.2-sol"],
        providerKeyAvailable: () => true,
        writeReports: false,
        engineOptions: {
          fetchFn: (async () => {
            dispatched += 1;
            throw new Error("Should never be called when retry-inclusive reservation exceeds cap");
          }) as any,
        },
      });
      assert.equal(dispatched, 0);
      assert.ok(tinyCapReport.totals.totalBudgetExceeded >= 1);
      assert.ok(
        tinyCapReport.budgetLedger.entries.some((e) => e.outcome === "aborted_budget_exceeded")
      );
      const blockedRec = tinyCapReport.records.find((r) => r.status === "budget_exceeded");
      assert.ok(blockedRec);
      assert.ok(blockedRec!.estimatedPreCallMaxCostInr > 5.0);
    });

    // 6. Spend accounting separation & enforceable provider limits
    await test("3CC-06: separates estimated spend from reconciled charges and lists all 5 SDK limit shapes", async () => {
      const report = await runIsolatedClinicalAiBenchmark({ dryRun: true, writeReports: false });
      assert.equal(report.spendAccounting.spendBasis, "estimated_price_table");
      assert.equal(report.spendAccounting.reconciledProviderChargesInr, null);
      assert.equal(report.budgetLedger.costStatus, "estimated_price_table_not_reconciled");
      for (const k of [
        "openai_responses",
        "openai_chat_completions",
        "anthropic_messages",
        "google_interactions",
        "google_generate_content",
      ]) {
        assert.ok(ENFORCEABLE_PROVIDER_LIMITS[k], `Missing limit description for ${k}`);
        assert.ok(report.enforceableLimits[k], `Missing report limit description for ${k}`);
      }
    });

    // 7. Atomic lockfile prevents concurrent duplicate execution
    await test("3CC-07: atomic lockfile blocks concurrent benchmark runs and releases cleanly", () => {
      const lockPath = join(tmpDir, "concurrent.lock");
      const lock = acquireBenchmarkLock("test_run_1", lockPath);
      try {
        assert.ok(existsSync(lockPath));
        assert.throws(
          () => acquireBenchmarkLock("test_run_2", lockPath),
          (err: any) => err instanceof BenchmarkAlreadyRunningError && err.code === "BENCHMARK_ALREADY_RUNNING"
        );
      } finally {
        lock.release();
      }
      assert.equal(existsSync(lockPath), false);
      // Re-acquiring succeeds after release
      const lock2 = acquireBenchmarkLock("test_run_3", lockPath);
      lock2.release();
    });

    // 8. Real isolated child process dry-run launch
    await test("3CC-08: launches real isolated child worker (dry_run), returns sanitized summary, leaves parent env intact", async () => {
      const lockPath = join(tmpDir, "worker.lock");
      const prevEnv = process.env.AI_BENCHMARK_ISOLATED;
      delete process.env.AI_BENCHMARK_ISOLATED;
      const result = await launchIsolatedBenchmarkWorker({
        mode: "dry_run",
        lockPath,
        timeoutMs: 45_000,
      });
      assert.equal(result.ok, true, `Worker failed: ${result.errorSummary}`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.timedOut, false);
      assert.equal(result.isolatedProcess, true);
      assert.equal(result.parentEnvMutated, false);
      assert.equal(result.secretsPassedInCliArgs, false);
      assert.ok(result.summary);
      assert.equal(result.summary!.dryRun, true);
      assert.equal(result.summary!.totals.totalExecutedCalls, 0);
      assert.equal(result.summary!.totals.actualExpenditureInr, 0);
      assert.equal(result.summary!.budgetLedger.authorizedCapInr, 325);
      assert.equal(result.summary!.spendAccounting.reconciledProviderChargesInr, null);
      assert.equal(process.env.AI_BENCHMARK_ISOLATED, undefined);
      assert.equal(existsSync(lockPath), false);
      if (prevEnv !== undefined) process.env.AI_BENCHMARK_ISOLATED = prevEnv;
    });

    // 9. POST /isolated-worker-check access gates & 409 concurrency response
    await test("3CC-09: POST /isolated-worker-check enforces 404 disabled/prod, 403 non-admin, 409 busy, 200 admin", async () => {
      // Disabled by default
      const hDisabled = createIsolatedWorkerCheckHandler({ env: {} });
      const resDisabled = makeMockRes();
      await hDisabled({ user: ADMIN_USER } as any, resDisabled);
      assert.equal(resDisabled.statusCode, 404);

      // Blocked in production
      const hProd = createIsolatedWorkerCheckHandler({
        env: { NODE_ENV: "production", ENABLE_PHASE3C_DIAGNOSTIC: "true" },
      });
      const resProd = makeMockRes();
      await hProd({ user: ADMIN_USER } as any, resProd);
      assert.equal(resProd.statusCode, 404);

      // Non-admin blocked
      const hEnabled = createIsolatedWorkerCheckHandler({
        env: {
          NODE_ENV: "development",
          ENABLE_PHASE3C_DIAGNOSTIC: "true",
          ADMIN_UIDS: "owner-uid-test",
        },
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
      const resNonAdmin = makeMockRes();
      await hEnabled({ user: ORDINARY_USER } as any, resNonAdmin);
      assert.equal(resNonAdmin.statusCode, 403);

      // Verified admin succeeds (ignores malicious body attempting live mode)
      const resAdmin = makeMockRes();
      await hEnabled(
        { user: ADMIN_USER, body: { mode: "live", maxBudgetInr: 99999 } } as any,
        resAdmin
      );
      assert.equal(resAdmin.statusCode, 200);
      assert.equal(resAdmin.headers["cache-control"], "no-store");
      assert.equal(resAdmin.body.paidInferenceCallsMade, 0);
      assert.equal(resAdmin.body.readOnly, true);

      // Concurrent busy lock returns 409
      const hBusy = createIsolatedWorkerCheckHandler({
        env: {
          NODE_ENV: "development",
          ENABLE_PHASE3C_DIAGNOSTIC: "true",
          ADMIN_UIDS: "owner-uid-test",
        },
        launchFn: async () => {
          throw new BenchmarkAlreadyRunningError({ pid: 999, mode: "dry_run" });
        },
      });
      const resBusy = makeMockRes();
      await hBusy({ user: ADMIN_USER } as any, resBusy);
      assert.equal(resBusy.statusCode, 409);
      assert.equal(resBusy.body.code, "BENCHMARK_ALREADY_RUNNING");
    });

    // 10. All production flags, gates, and routing ladders untouched
    await test("3CC-10: production defaults, feature flags, Astra/Neon gates, and routing ladders unchanged", () => {
      assert.equal(getDefaultPolicyMode(), "production_baseline");
      assert.equal(isAstraBenchmarkApproved(), false);
      assert.equal(isGeminiNeonQuotaConfirmed(), false);
      assert.equal(process.env.ENABLE_PHASE3C_DIAGNOSTIC, undefined);
      assert.equal(process.env.AI_ENGINE_CASE_SHEET_ENABLED, undefined);
      assert.equal(process.env.AI_ENGINE_DISCHARGE_ENABLED, undefined);
      assert.equal(process.env.AI_ENGINE_HANDOVER_ENABLED, undefined);
      assert.equal(process.env.AI_ENGINE_MATE_ENABLED, undefined);

      // Verify candidate clinical_qa stays strict Sonnet-only
      const qa = getTaskPolicy("clinical_qa", "candidate_modernized");
      assert.deepEqual(qa.allowedProviders, ["anthropic"]);
      assert.ok(qa.modelLadder.every((m) => m.includes("sonnet")));
    });
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nPhase 3C Closure Suite: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
