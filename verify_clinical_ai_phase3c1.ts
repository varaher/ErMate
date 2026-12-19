/**
 * verify_clinical_ai_phase3c1.ts
 *
 * Regression & security verification suite for ErMate Phase 3C.1:
 *  - Temporary admin-only diagnostic route disabled by default & blocked in production
 *  - Platform-admin authorization enforcement (404 disabled/prod, 403 non-admin/unverified)
 *  - Zero secret exposure & header-only Gemini API key forwarding
 *  - Read-only 6-dimension provider/model status classification
 *  - Gemini 4 Helium policy eligibility (fast_extract only) & strict blocking on Pro/Sonnet-only tasks
 *  - Unchanged default routing ladders & production gates
 *  - Per-section benchmark summaries (Case Sheet, Discharge Summary, Handover, MATE)
 *  - Retry-inclusive budget scenario math (zero paid calls)
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createPhase3cDiagnosticHandler,
  isPhase3cDiagnosticEnabled,
} from "./server/routes/phase3cDiagnostic.routes.ts";
import { isPermanentQuotaOrBillingError } from "./server/aiEngine/adapters.ts";
import {
  MODEL_CATALOG,
  getTaskPolicy,
  isAstraBenchmarkApproved,
  isGeminiNeonQuotaConfirmed,
  validateModelForTaskPolicy,
} from "./server/aiEngine/policies.ts";
import { calculateProviderTokenCostInr, tokenRateFor } from "./server/services/aiPrices.ts";
import { runIsolatedClinicalAiBenchmark } from "./clinical_ai_benchmark_runner.ts";
import type { ClinicalAiTaskId } from "./server/aiEngine/types.ts";

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (err: any) {
    failed += 1;
    console.error(`FAIL: ${name}\n  ${err?.stack || err?.message || err}`);
  }
}

function makeMockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: any = undefined;
  return {
    res: {
      setHeader(k: string, v: string) {
        headers[k.toLowerCase()] = v;
      },
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(payload: any) {
        body = payload;
        return this;
      },
    } as any,
    getStatus: () => statusCode,
    getBody: () => body,
    getHeaders: () => headers,
  };
}

function makeMockFetch(
  handler: (url: string, init?: RequestInit) => { status: number; body: any }
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const { status, body } = handler(url, init);
    return {
      status,
      ok: status >= 200 && status < 300,
      async text() {
        return JSON.stringify(body);
      },
    } as Response;
  }) as typeof fetch;
}

async function main() {
  // ── 1. Safety gates ──────────────────────────────────────────────────────────
  await test("isPhase3cDiagnosticEnabled defaults to false and blocks production/non-dev", () => {
    assert.equal(isPhase3cDiagnosticEnabled({}), false);
    assert.equal(isPhase3cDiagnosticEnabled({ NODE_ENV: "development" }), false);
    assert.equal(
      isPhase3cDiagnosticEnabled({ NODE_ENV: "production", ENABLE_PHASE3C_DIAGNOSTIC: "true" }),
      false
    );
    assert.equal(
      isPhase3cDiagnosticEnabled({
        NODE_ENV: "development",
        K_SERVICE: "ermate-prod-service",
        ENABLE_PHASE3C_DIAGNOSTIC: "true",
      }),
      false
    );
    assert.equal(
      isPhase3cDiagnosticEnabled({
        NODE_ENV: "development",
        K_SERVICE: "ais-dev-preview123",
        ENABLE_PHASE3C_DIAGNOSTIC: "true",
      }),
      true
    );
  });

  // ── 2. Authorization enforcement ─────────────────────────────────────────────
  await test("Handler returns 404 when disabled or in production", async () => {
    const hDisabled = createPhase3cDiagnosticHandler({ env: { NODE_ENV: "development" } });
    const m1 = makeMockRes();
    await hDisabled({ user: { uid: "u1", email: "varahgrp@gmail.com", email_verified: true } } as any, m1.res);
    assert.equal(m1.getStatus(), 404);

    const hProd = createPhase3cDiagnosticHandler({
      env: { NODE_ENV: "production", ENABLE_PHASE3C_DIAGNOSTIC: "true" },
    });
    const m2 = makeMockRes();
    await hProd({ user: { uid: "u1", email: "varahgrp@gmail.com", email_verified: true } } as any, m2.res);
    assert.equal(m2.getStatus(), 404);
  });

  await test("Handler returns 403 for missing user, non-admin, or unverified owner email", async () => {
    const handler = createPhase3cDiagnosticHandler({
      env: { NODE_ENV: "development", ENABLE_PHASE3C_DIAGNOSTIC: "true" },
      fetchFn: makeMockFetch(() => ({ status: 200, body: {} })),
    });

    const mNoUser = makeMockRes();
    await handler({} as any, mNoUser.res);
    assert.equal(mNoUser.getStatus(), 403);

    const mNonAdmin = makeMockRes();
    await handler(
      { user: { uid: "u2", email: "clinician@example.org", email_verified: true } } as any,
      mNonAdmin.res
    );
    assert.equal(mNonAdmin.getStatus(), 403);

    const mUnverified = makeMockRes();
    await handler(
      { user: { uid: "u3", email: "varahgrp@gmail.com", email_verified: false } } as any,
      mUnverified.res
    );
    assert.equal(mUnverified.getStatus(), 403);
  });

  // ── 3. Zero secret exposure + 6 distinct fields + header-only Gemini key ─────
  await test("Verified platform admin gets read-only 6-field report with zero secret leakage", async () => {
    const secretOpenAi = "sk-test-SECRET-OPENAI-999";
    const secretAnthropic = "sk-ant-SECRET-ANTHROPIC-888";
    const secretGemini = "AIza-SECRET-GEMINI-777";
    const secretSarvam = "sarvam-SECRET-666";

    const seenUrls: string[] = [];
    const seenMethods: string[] = [];
    let geminiHeaderKey: string | undefined;

    const handler = createPhase3cDiagnosticHandler({
      env: {
        NODE_ENV: "development",
        K_SERVICE: "ais-dev-abc",
        ENABLE_PHASE3C_DIAGNOSTIC: "true",
        OPENAI_API_KEY: secretOpenAi,
        ANTHROPIC_API_KEY: secretAnthropic,
        GEMINI_API_KEY: secretGemini,
        SARVAM_API_KEY: secretSarvam,
      },
      fetchFn: makeMockFetch((url, init) => {
        seenUrls.push(url);
        seenMethods.push(init?.method || "GET");
        if (url.includes("api.openai.com")) {
          return {
            status: 200,
            body: { data: [{ id: "gpt-6-luna" }, { id: "gpt-4o-mini" }, { id: "gpt-4o" }] },
          };
        }
        if (url.includes("api.anthropic.com")) {
          return { status: 401, body: { error: { message: "invalid x-api-key" } } };
        }
        if (url.includes("generativelanguage.googleapis.com")) {
          const hdrs = (init?.headers || {}) as Record<string, string>;
          geminiHeaderKey = hdrs["x-goog-api-key"];
          return {
            status: 200,
            body: {
              models: [
                { name: "models/gemini-4-hydrogen", supportedGenerationMethods: ["generateContent"], inputTokenLimit: 1048576, outputTokenLimit: 65536 },
                { name: "models/gemini-4-neon", supportedGenerationMethods: ["generateContent"], inputTokenLimit: 1048576, outputTokenLimit: 65536 },
                { name: "models/gemini-4-helium", supportedGenerationMethods: ["generateContent"], inputTokenLimit: 1048576, outputTokenLimit: 65536 },
                { name: "models/gemini-3.1-pro-preview", supportedGenerationMethods: ["generateContent", "createCachedContent"], inputTokenLimit: 1048576, outputTokenLimit: 65536 },
              ],
            },
          };
        }
        return { status: 404, body: {} };
      }),
    });

    const mock = makeMockRes();
    await handler(
      { user: { uid: "admin1", email: "varahgrp@gmail.com", email_verified: true } } as any,
      mock.res
    );

    assert.equal(mock.getStatus(), 200);
    assert.equal(mock.getHeaders()["cache-control"], "no-store");
    const payload = mock.getBody();
    const serialized = JSON.stringify(payload);

    // Zero secret leakage anywhere
    for (const s of [secretOpenAi, secretAnthropic, secretGemini, secretSarvam]) {
      assert.equal(serialized.includes(s), false, "Secret value must never appear in response body");
      assert.equal(seenUrls.some((u) => u.includes(s)), false, "Secret value must never appear in URL");
    }
    assert.equal(geminiHeaderKey, secretGemini, "Gemini API key must be sent in x-goog-api-key header");
    assert.ok(seenMethods.every((m) => m === "GET"), "All diagnostic requests must be read-only GET");

    assert.equal(payload.readOnly, true);
    assert.equal(payload.paidInferenceCallsMade, 0);
    assert.equal(payload.firestoreWritesMade, 0);
    assert.equal(payload.creditsCharged, 0);

    // OpenAI: 200 OK, Luna listed, Astra not listed
    const luna = payload.providers.openai.models.find((m: any) => m.modelId === "gpt-6-luna");
    const astra = payload.providers.openai.models.find((m: any) => m.modelId === "gpt-6.3-astra");
    assert.equal(luna.credentialAvailable, true);
    assert.equal(luna.authenticationStatus, "ok");
    assert.equal(luna.modelListed, true);
    assert.equal(luna.accountPermissions, "model_list_allowed");
    assert.equal(luna.inferenceAccess, "unverified_read_only_check");
    assert.equal(astra.modelListed, false);
    assert.ok(astra.knownQuotaRestriction);

    // Anthropic: 401 distinguishes auth failure from missing credential
    assert.equal(payload.providers.anthropic.credentialAvailable, true);
    assert.equal(payload.providers.anthropic.authenticationStatus, "auth_failed");
    assert.equal(payload.providers.anthropic.accountPermissions, "unauthorized_401");
    assert.equal(payload.providers.anthropic.models[0].modelListed, null);
    assert.equal(payload.providers.anthropic.models[0].inferenceAccess, "unverified_read_only_check");

    // Gemini: all 4 models listed, Neon preserves known quota restriction
    const neon = payload.providers.google.models.find((m: any) => m.modelId === "gemini-4-neon");
    const helium = payload.providers.google.models.find((m: any) => m.modelId === "gemini-4-helium");
    assert.equal(neon.modelListed, true);
    assert.ok(neon.knownQuotaRestriction && neon.knownQuotaRestriction.includes("429"));
    assert.equal(neon.inferenceAccess, "unverified_read_only_check");
    assert.equal(helium.exactCatalogId, "models/gemini-4-helium");
  });

  await test("Missing credential and HTTP 403 are cleanly distinguished", async () => {
    const handler = createPhase3cDiagnosticHandler({
      env: {
        NODE_ENV: "development",
        ENABLE_PHASE3C_DIAGNOSTIC: "true",
        OPENAI_API_KEY: "dummy-for-test",
      },
      fetchFn: makeMockFetch(() => ({ status: 403, body: { error: { message: "forbidden" } } })),
    });
    const mock = makeMockRes();
    await handler(
      { user: { uid: "admin1", email: "varahgrp@gmail.com", email_verified: true } } as any,
      mock.res
    );
    const body = mock.getBody();
    assert.equal(body.providers.openai.authenticationStatus, "forbidden");
    assert.equal(body.providers.openai.accountPermissions, "list_forbidden_403");
    assert.equal(body.providers.anthropic.credentialAvailable, false);
    assert.equal(body.providers.anthropic.authenticationStatus, "missing_credential");
    assert.equal(body.providers.anthropic.accountPermissions, "unknown");
    assert.equal(body.providers.anthropic.models[0].modelListed, null);
  });

  // ── 4. Gemini 4 Helium policy eligibility & pricing ──────────────────────────
  await test("Gemini 4 Helium is allowed ONLY on fast_extract candidate tasks and never in default ladders", () => {
    assert.ok(MODEL_CATALOG["gemini-4-helium"]);
    assert.equal(MODEL_CATALOG["gemini-4-helium"].tier, "fast_extract");
    assert.deepEqual(tokenRateFor("google", "gemini-4-helium"), {
      rate: { inUsdPerM: 1.5, outUsdPerM: 7.5 },
      known: true,
    });

    const eligibleTasks: ClinicalAiTaskId[] = [
      "case_sheet_extract",
      "case_sheet_hpi",
      "mate_interpret",
      "mate_clinical_extract",
    ];
    for (const taskId of eligibleTasks) {
      const cand = getTaskPolicy(taskId, "candidate_modernized");
      const base = getTaskPolicy(taskId, "production_baseline");
      assert.equal(validateModelForTaskPolicy(cand, "gemini-4-helium").allowed, true, `Helium must be allowed on ${taskId}`);
      assert.equal(validateModelForTaskPolicy(base, "gemini-4-helium").allowed, false, `Helium must be blocked on baseline ${taskId}`);
      assert.equal(cand.modelLadder.includes("gemini-4-helium"), false, `Helium must NOT change default ladder for ${taskId}`);
      assert.equal(base.modelLadder.includes("gemini-4-helium"), false, `Helium must NOT be in baseline ladder for ${taskId}`);
    }

    const blockedTasks: ClinicalAiTaskId[] = [
      "case_sheet_extract_complex",
      "discharge_summary",
      "handover_parse",
      "handover_refine",
      "advanced_documentation",
      "clinical_qa",
      "case_sheet_clinical_abg",
      "handover_compile",
    ];
    for (const taskId of blockedTasks) {
      const cand = getTaskPolicy(taskId, "candidate_modernized");
      assert.equal(
        validateModelForTaskPolicy(cand, "gemini-4-helium").allowed,
        false,
        `Helium MUST be blocked on ${taskId}`
      );
      assert.equal(cand.modelLadder.includes("gemini-4-helium"), false);
    }

    // Production gates remain untouched
    assert.equal(isAstraBenchmarkApproved(), false);
    assert.equal(isGeminiNeonQuotaConfirmed(), false);
  });

  // ── 5. Benchmark dry-run report: 4 sections, Helium scope & retry budget ─────
  await test("Dry-run benchmark report produces 4 separate clinical sections, Helium only on fast_extract, and exact retry budget math", async () => {
    const report = await runIsolatedClinicalAiBenchmark({
      dryRun: true,
      writeReports: false,
      maxRetriesPerCall: 1,
    });

    assert.equal(report.config.dryRun, true);
    assert.equal(report.totals.totalExecutedCalls, 0);
    assert.equal(report.totals.actualExpenditureInr, 0);

    // 4 separate sections
    assert.deepEqual(
      report.sectionSummary.map((s) => s.label),
      ["Case Sheet", "Discharge Summary", "Handover", "MATE"]
    );
    const sumPlanned = report.sectionSummary.reduce((acc, s) => acc + s.plannedCalls, 0);
    assert.equal(sumPlanned, report.totals.totalPlannedCalls);

    const sumNoRetries = report.sectionSummary.reduce((acc, s) => acc + s.totalMaxNoRetriesInr, 0);
    assert.ok(Math.abs(sumNoRetries - report.totals.maxEstimatedExpenditureInr) < 0.01);

    // Helium appears ONLY on the 4 fast_extract tasks
    const heliumTasks = report.plannedMatrix
      .filter((r) => r.modelId === "gemini-4-helium")
      .map((r) => r.taskId)
      .sort();
    assert.deepEqual(heliumTasks, [
      "case_sheet_extract",
      "case_sheet_hpi",
      "mate_clinical_extract",
      "mate_interpret",
    ]);

    // Retry-inclusive budget scenarios
    const b = report.budgetScenarios;
    assert.equal(b.maxRetriesPerCall, 1);
    assert.equal(b.sdkAutomaticRetriesDisabled, true);
    assert.equal(b.permanentErrorsNonRetryable, true);
    assert.equal(b.proposedBudgetCapInr, 325);
    assert.equal(b.isSpendingAuthorized, false);
    assert.ok(Math.abs(b.singleRunNoRetriesInr - report.totals.maxEstimatedExpenditureInr) < 0.01);
    assert.ok(Math.abs(b.singleRunWithRetriesInr - b.singleRunNoRetriesInr * 2) < 0.01);
    assert.ok(Math.abs(b.threeRunRepeatabilityNoRetriesInr - b.singleRunNoRetriesInr * 3) < 0.01);
    assert.ok(Math.abs(b.threeRunRepeatabilityWithRetriesInr - b.singleRunNoRetriesInr * 6) < 0.01);
    assert.ok(
      Math.abs(b.singleRunWithRetriesAndProbesInr - (b.singleRunWithRetriesInr + b.estimatedConnectivityProbeCostInr)) <
        0.01
    );
    assert.ok(
      Math.abs(b.proposedCapHeadroomInr - (b.proposedBudgetCapInr - b.singleRunWithRetriesAndProbesInr)) < 0.01
    );
  });

  // ── 6. Final Preflight Checks (pricing tiers, error redaction, retries, honest labels) ──
  await test("Gemini 3.1 Pro and Haiku 5.5 context-length pricing tiers match official docs", () => {
    assert.deepEqual(tokenRateFor("google", "gemini-3.1-pro-preview", 50_000), {
      rate: { inUsdPerM: 2.0, outUsdPerM: 12 },
      known: true,
    });
    assert.deepEqual(tokenRateFor("google", "gemini-3.1-pro-preview", 200_000), {
      rate: { inUsdPerM: 2.0, outUsdPerM: 12 },
      known: true,
    });
    assert.deepEqual(tokenRateFor("google", "gemini-3.1-pro-preview", 200_001), {
      rate: { inUsdPerM: 4.0, outUsdPerM: 18 },
      known: true,
    });
    assert.deepEqual(tokenRateFor("anthropic", "claude-haiku-5-5", 100_000), {
      rate: { inUsdPerM: 0.1, outUsdPerM: 0.5 },
      known: true,
    });
    assert.deepEqual(tokenRateFor("anthropic", "claude-haiku-5-5", 100_001), {
      rate: { inUsdPerM: 0.5, outUsdPerM: 2.5 },
      known: true,
    });
    // Verify calculateProviderTokenCostInr applies long-context tier
    const shortRes = calculateProviderTokenCostInr({
      provider: "google",
      model: "gemini-3.1-pro-preview",
      inputTokens: 1000,
      outputTokens: 0,
    });
    const longRes = calculateProviderTokenCostInr({
      provider: "google",
      model: "gemini-3.1-pro-preview",
      inputTokens: 250_000,
      outputTokens: 0,
    });
    assert.ok(longRes.costInr > shortRes.costInr * 250, "Long-context tier must increase per-token input rate");
    // Exact check: 250K * $4/M + 10K * $18/M = $1.18 -> ₹103.84 at USD_INR_RATE=88
    const longWithOut = calculateProviderTokenCostInr({
      provider: "google",
      model: "gemini-3.1-pro-preview",
      inputTokens: 250_000,
      outputTokens: 10_000,
    });
    assert.equal(longWithOut.costInr, 103.84);
  });

  await test("Diagnostic endpoint never leaks raw provider error messages", async () => {
    const leakyFragment = "SENSITIVE_ORG_ID_9876_KEY_FRAG_ABCD";
    const handler = createPhase3cDiagnosticHandler({
      env: {
        NODE_ENV: "development",
        ENABLE_PHASE3C_DIAGNOSTIC: "true",
        OPENAI_API_KEY: "dummy-oai",
        ANTHROPIC_API_KEY: "dummy-ant",
        GEMINI_API_KEY: "dummy-gem",
      },
      fetchFn: makeMockFetch(() => ({
        status: 401,
        body: { error: { message: `Invalid key ${leakyFragment} for account admin@example.org` } },
      })),
    });
    const mock = makeMockRes();
    await handler(
      { user: { uid: "admin1", email: "varahgrp@gmail.com", email_verified: true } } as any,
      mock.res
    );
    const raw = JSON.stringify(mock.getBody());
    assert.equal(raw.includes(leakyFragment), false);
    assert.equal(raw.includes("admin@example.org"), false);
    assert.equal(mock.getBody().providers.openai.errorSummary, "HTTP 401: Authentication failed.");
    assert.equal(mock.getBody().providers.anthropic.errorSummary, "HTTP 401: Authentication failed.");
    assert.equal(mock.getBody().providers.google.errorSummary, "HTTP 401: Authentication failed.");
  });

  await test("Permanent quota/billing/zero-quota errors are non-retryable, Google SDK retries disabled, and no model claims confirmed_live from catalog", () => {
    assert.equal(isPermanentQuotaOrBillingError(402, "Payment required"), true);
    assert.equal(isPermanentQuotaOrBillingError(429, "Quota exceeded for metric, limit: 0"), true);
    assert.equal(isPermanentQuotaOrBillingError(429, "Free tier limit reached"), true);
    assert.equal(isPermanentQuotaOrBillingError(429, "Your credit balance is too low"), true);
    assert.equal(isPermanentQuotaOrBillingError(429, "Billing disabled on project"), true);
    // Transient rate limit stays retryable
    assert.equal(isPermanentQuotaOrBillingError(429, "Rate limit reached: requests per minute"), false);

    // No model in MODEL_CATALOG claims confirmed_live purely from catalog listing
    for (const [id, spec] of Object.entries(MODEL_CATALOG)) {
      assert.notEqual(
        spec.apiStatus,
        "confirmed_live",
        `Model ${id} must not claim confirmed_live without verified live inference`
      );
    }

    // Verify all 3 provider adapters disable automatic SDK retries (Google omits retryOptions to avoid pRetry status masking and uses retries: { strategy: "none" } on Interactions)
    const adapterSrc = readFileSync("./server/aiEngine/adapters.ts", "utf8");
    assert.ok(adapterSrc.includes("new OpenAI({ apiKey, maxRetries: 0 })"));
    assert.ok(adapterSrc.includes("new Anthropic({ apiKey, maxRetries: 0 })"));
    assert.equal(adapterSrc.includes("retryOptions: { attempts: 1 }"), false);
    assert.ok(adapterSrc.includes('retries: { strategy: "none" }'));
  });

  console.log(`\nPhase 3C.1 Verification Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
