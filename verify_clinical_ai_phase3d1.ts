/**
 * verify_clinical_ai_phase3d1.ts
 *
 * Offline verification for ErMate Phase 3D.1 — Option C Live Compatibility Benchmark preflight,
 * reconciled ₹450 budget ceiling, preview-only verified-owner one-shot live gate, auto-410
 * post-completion lockdown, and complete live report section verification.
 *
 * ZERO paid API calls; zero production state mutations.
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PHASE3D_OPTION_PROFILES } from "./server/aiEngine/phase3dFixtures.ts";
import {
  PHASE3D1_AUTHORIZED_CAP_INR,
  PHASE3D1_AUTHORIZED_OPTION,
  PHASE3D_CONFIRM_TOKEN,
  PHASE3D_DRY_RUN_REPORT_PATH,
  PHASE3D_LIVE_REPORT_PATH,
  PHASE3D_LIVE_RUN_STATE_PATH,
  writeLiveRunStateAtomic,
} from "./server/aiEngine/isolatedBenchmarkLauncher.ts";
import {
  createPhase3dLiveExecuteHandler,
  createPhase3dStatusHandler,
} from "./server/routes/phase3dBenchmark.routes.ts";
import {
  getDefaultPolicyMode,
  isAstraBenchmarkApproved,
  isGeminiNeonQuotaConfirmed,
} from "./server/aiEngine/policies.ts";
import { runIsolatedClinicalAiBenchmark } from "./clinical_ai_benchmark_runner.ts";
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

const VERIFIED_OWNER = { uid: "owner-uid", email: "varahgrp@gmail.com", email_verified: true };
const NON_ADMIN = { uid: "doc-uid", email: "doctor@hospital.in", email_verified: true };

async function run() {
  console.log("\n=== ErMate Phase 3D.1 Preflight & Gate Verification Suite (Offline / ₹0) ===\n");

  await test("1. Option C reconciled to ₹450 and regenerated dry-run fits strictly within ₹450", () => {
    assert.equal(PHASE3D1_AUTHORIZED_OPTION, "C");
    assert.equal(PHASE3D1_AUTHORIZED_CAP_INR, 450);
    assert.equal(PHASE3D_OPTION_PROFILES.C.proposedCapInr, 450);
    assert.ok(existsSync(PHASE3D_DRY_RUN_REPORT_PATH));

    const rep = JSON.parse(readFileSync(PHASE3D_DRY_RUN_REPORT_PATH, "utf8"));
    assert.equal(rep.config.fixtureSuite, "phase3d_repeatability");
    assert.equal(rep.config.fixtureCount, 14);
    assert.equal(rep.totals.totalPlannedCalls, 60);
    assert.equal(rep.totals.totalExecutedCalls, 0);
    assert.equal(rep.totals.actualExpenditureInr, 0);
    assert.equal(rep.budgetScenarios.proposedBudgetCapInr, 450);
    assert.ok(
      rep.budgetScenarios.singleRunWithRetriesAndProbesInr <= 450,
      `Expected <= ₹450, got ₹${rep.budgetScenarios.singleRunWithRetriesAndProbesInr}`
    );
    assert.ok(
      rep.budgetScenarios.proposedCapHeadroomInr >= 0,
      `Expected non-negative headroom, got ₹${rep.budgetScenarios.proposedCapHeadroomInr}`
    );

    const uniqueModels = new Set(rep.plannedMatrix.map((r: any) => r.modelId));
    const uniqueProviders = new Set(rep.plannedMatrix.map((r: any) => r.provider));
    assert.equal(uniqueModels.size, 13, "Option C must span all 13 models");
    assert.equal(uniqueProviders.size, 3, "Option C must span all 3 providers");
  });

  await test("2. One-shot Option C live handler blocks prod (404), non-admin (403), Option A/B (403), old ₹425 cap (400), and missing keys (412)", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "ermate-p3d1-gates-"));
    try {
      const liveReportPath = join(tmpDir, "phase3d1-live.json");
      const runStatePath = join(tmpDir, "phase3d1-state.json");
      const previewEnvFullKeys = {
        NODE_ENV: "development",
        K_SERVICE: "ais-dev-preview",
        OPENAI_API_KEY: "sk-test-openai",
        ANTHROPIC_API_KEY: "sk-ant-test",
        GEMINI_API_KEY: "gemini-test-key",
      };

      // Prod 404
      const prodHandler = createPhase3dLiveExecuteHandler({
        env: { ...previewEnvFullKeys, NODE_ENV: "production" },
        liveReportPath,
        runStatePath,
      });
      const rProd = makeMockRes();
      await prodHandler(
        { user: VERIFIED_OWNER, body: { option: "C", confirmLive: PHASE3D_CONFIRM_TOKEN, authorizedBudgetInr: 450 } } as any,
        rProd
      );
      assert.equal(rProd.statusCode, 404);

      // Non-admin 403
      const previewHandler = createPhase3dLiveExecuteHandler({
        env: previewEnvFullKeys,
        liveReportPath,
        runStatePath,
      });
      const rNonAdmin = makeMockRes();
      await previewHandler(
        { user: NON_ADMIN, body: { option: "C", confirmLive: PHASE3D_CONFIRM_TOKEN, authorizedBudgetInr: 450 } } as any,
        rNonAdmin
      );
      assert.equal(rNonAdmin.statusCode, 403);

      // Option A & B remain locked (403)
      for (const [opt, cap] of [["A", 1275], ["B", 850]] as const) {
        const rLocked = makeMockRes();
        await previewHandler(
          { user: VERIFIED_OWNER, body: { option: opt, confirmLive: PHASE3D_CONFIRM_TOKEN, authorizedBudgetInr: cap } } as any,
          rLocked
        );
        assert.equal(rLocked.statusCode, 403, `Option ${opt} must stay locked`);
        assert.equal(rLocked.body.code, "PHASE3D_LIVE_AUTHORIZATION_REQUIRED");
      }

      // Old ₹425 cap rejected (400)
      const rOldCap = makeMockRes();
      await previewHandler(
        { user: VERIFIED_OWNER, body: { option: "C", confirmLive: PHASE3D_CONFIRM_TOKEN, authorizedBudgetInr: 425 } } as any,
        rOldCap
      );
      assert.equal(rOldCap.statusCode, 400);
      assert.equal(rOldCap.body.code, "INVALID_AUTHORIZED_BUDGET");

      // Missing provider credentials rejected BEFORE launching paid run (412)
      const missingKeyHandler = createPhase3dLiveExecuteHandler({
        env: { NODE_ENV: "development", K_SERVICE: "ais-dev-preview", GEMINI_API_KEY: "gemini-only" },
        liveReportPath,
        runStatePath,
      });
      const rMissing = makeMockRes();
      await missingKeyHandler(
        { user: VERIFIED_OWNER, body: { option: "C", confirmLive: PHASE3D_CONFIRM_TOKEN, authorizedBudgetInr: 450 } } as any,
        rMissing
      );
      assert.equal(rMissing.statusCode, 412);
      assert.equal(rMissing.body.code, "PROVIDER_CREDENTIALS_INCOMPLETE");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test("3. Verified owner Option C (₹450) launches once (202) and auto-closes to HTTP 410 once completed", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "ermate-p3d1-oneshot-"));
    try {
      const liveReportPath = join(tmpDir, "phase3d1-option-c-live-report.json");
      const runStatePath = join(tmpDir, "phase3d1-option-c-run-state.json");
      const env = {
        NODE_ENV: "development",
        K_SERVICE: "ais-dev-preview",
        OPENAI_API_KEY: "sk-test-openai",
        ANTHROPIC_API_KEY: "sk-ant-test",
        GEMINI_API_KEY: "gemini-test-key",
      };

      let starts = 0;
      const handler = createPhase3dLiveExecuteHandler({
        env,
        liveReportPath,
        runStatePath,
        startLiveFn: (opts) => {
          starts++;
          assert.equal(opts.option, "C");
          assert.equal(opts.authorizedBudgetInr, 450);
          return {
            started: true,
            option: "C",
            scope: "full_three_provider",
            runsPerPair: 1,
            runId: "phase3d1-test-run",
            authorizedBudgetInr: 450,
            plannedCalls: 60,
            liveReportPath,
            runStatePath,
            childPid: 12345,
            isolatedProcess: true,
            parentEnvMutated: false,
            secretsPassedInCliArgs: false,
          };
        },
      });

      const r1 = makeMockRes();
      await handler(
        { user: VERIFIED_OWNER, body: { option: "C", confirmLive: PHASE3D_CONFIRM_TOKEN, authorizedBudgetInr: 450 } } as any,
        r1
      );
      assert.equal(r1.statusCode, 202);
      assert.equal(r1.body.authorizedCapInr, 450);
      assert.equal(r1.body.plannedCalls, 60);
      assert.equal(starts, 1);

      // Simulate completion of the authorized single run
      writeFileSync(liveReportPath, JSON.stringify({ config: { runId: "phase3d1-test-run" } }), "utf8");
      writeLiveRunStateAtomic(runStatePath, {
        runId: "phase3d1-test-run",
        status: "completed",
        startedAt: new Date().toISOString(),
        lastUpdatedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        pid: 12345,
        authorizedBudgetInr: 450,
        liveReportPath,
        probesCompleted: 13,
        callsCompleted: 60,
        actualSpentInr: 18.5,
        remainingHeadroomInr: 431.5,
        lastEvent: "completed",
      });

      // Second click MUST return HTTP 410 PHASE3D1_LIVE_EXECUTION_CLOSED
      const r2 = makeMockRes();
      await handler(
        { user: VERIFIED_OWNER, body: { option: "C", confirmLive: PHASE3D_CONFIRM_TOKEN, authorizedBudgetInr: 450 } } as any,
        r2
      );
      assert.equal(r2.statusCode, 410);
      assert.equal(r2.body.code, "PHASE3D1_LIVE_EXECUTION_CLOSED");
      assert.equal(starts, 1);

      // Status endpoint confirms completed & live launch disabled
      const statusHandler = createPhase3dStatusHandler({ env, liveReportPath, runStatePath });
      const rStat = makeMockRes();
      await statusHandler({ user: VERIFIED_OWNER } as any, rStat);
      assert.equal(rStat.statusCode, 200);
      assert.equal(rStat.body.phase3d1Completed, true);
      assert.equal(rStat.body.phase3d1AuthorizedLiveAvailable, false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test("4. Live markdown report generates model/task table, primary/fallback, safety, and repeatability recommendations", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "ermate-p3d1-md-"));
    try {
      const mockOk = async (_p: AdapterCallParams): Promise<AdapterCallResult> => ({
        rawText: JSON.stringify({
          intent: "clarify",
          needsClarification: true,
          clarificationQuestion: "Which chest pain patient should be updated — Bed 2 or Bed 5?",
          patientReference: { type: "NONE", value: null },
        }),
        inputTokens: 120,
        outputTokens: 60,
        latencyMs: 30,
        httpStatus: 200,
      });
      await runIsolatedClinicalAiBenchmark({
        dryRun: false,
        liveAuthorized: true,
        authorizationToken: "DR_NEERAJ_AUTHORIZED",
        fixtureSuite: "phase3d_repeatability",
        phase3dScope: "full_three_provider",
        runsPerPair: 1,
        maxRetriesPerCall: 1,
        maxBudgetInr: 450,
        writeReports: true,
        outputDir: tmpDir,
        reportPrefix: "phase3d1-md-test",
        providerKeyAvailable: () => true,
        pairFilter: [{ fixtureId: "p3d_mate_ambiguous_target", modelId: "gpt-6-luna" }],
        engineOptions: { adapters: { openai: mockOk, anthropic: mockOk, google: mockOk } },
        probeAdapters: { openai: mockOk, anthropic: mockOk, google: mockOk },
      });
      const md = readFileSync(join(tmpDir, "phase3d1-md-test.md"), "utf8");
      assert.ok(md.includes("## Detailed Model-Wise & Task-Wise Evaluation Results"));
      assert.ok(md.includes("## Primary & Fallback Recommendations & Targeted Repeatability Plan"));
      assert.ok(md.includes("Reconciled Provider Charges:"));
      assert.ok(md.includes("Recommended Primary Candidate:"));
      assert.ok(md.includes("Targeted 3-Run Repeatability Scope:"));
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test("5. Production gates remain untouched and zero unauthorized live Phase 3D.1 run has executed yet", () => {
    assert.equal(getDefaultPolicyMode(), "production_baseline");
    assert.equal(isAstraBenchmarkApproved(), false);
    assert.equal(isGeminiNeonQuotaConfirmed(), false);
    assert.equal(existsSync(PHASE3D_LIVE_REPORT_PATH), false);
    assert.equal(existsSync(PHASE3D_LIVE_RUN_STATE_PATH), false);
  });

  console.log(`\nPhase 3D.1 Verification Result: ${passed} passed, ${failed} failed.\n`);
  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error("Unhandled verification error:", err);
  process.exit(1);
});
