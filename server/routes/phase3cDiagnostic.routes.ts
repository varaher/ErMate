/**
 * server/routes/phase3cDiagnostic.routes.ts
 *
 * TEMPORARY Phase 3C.1 server-side, platform-admin-only diagnostic route.
 *
 * Why this exists:
 *   The AI Studio preview server process receives Secrets panel environment variables
 *   (OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY, SARVAM_API_KEY), whereas the
 *   standalone CLI shell does not. No IPC mechanism exists to run the benchmark runner
 *   privately inside the already-running Express process without an HTTP entry point.
 *
 * Hard safety gates:
 *   1. DISABLED BY DEFAULT: returns 404 unless ENABLE_PHASE3C_DIAGNOSTIC === "true".
 *   2. UNAVAILABLE IN PRODUCTION: returns 404 whenever NODE_ENV === "production" or
 *      when running on a non-dev Cloud Run service (K_SERVICE not starting with "ais-dev-").
 *   3. PLATFORM-ADMIN ONLY: requires verified Firebase Auth (`requireAuth`) AND
 *      `isVerifiedPlatformAdmin(req.user)` (owner email + email_verified + ADMIN_UIDS).
 *   4. READ-ONLY MODEL-LIST ONLY: issues GET requests to provider model-list APIs only.
 *      Zero paid inference calls, zero Firestore writes, zero credit/aiUsage mutations.
 *   5. ZERO SECRET EXPOSURE: never returns, logs, copies, prefixes, or hashes secret values.
 */

import { Router, type Response } from "express";
import { type AuthRequest } from "../../src/middleware/auth.ts";
import { isVerifiedPlatformAdmin } from "../services/platformAdmin.ts";
import {
  getDefaultPolicyMode,
  isAstraBenchmarkApproved,
  isGeminiNeonQuotaConfirmed,
} from "../aiEngine/policies.ts";
import {
  AUTHORIZED_CONFIRM_TOKEN,
  AUTHORIZED_LIVE_CAP_INR,
  PHASE3C5_AUTHORIZED_LIVE_CAP_INR,
  PHASE3C5_CONFIRM_TOKEN,
  BenchmarkAlreadyRunningError,
  LiveBenchmarkAlreadyExecutedError,
  LiveBenchmarkInterruptedError,
  launchAuthorizedLiveBenchmarkWorker,
  launchIsolatedBenchmarkWorker,
  readPhase3c5LiveStatus,
  startAuthorizedPhase3c5LiveBenchmarkBackground,
  type LiveWorkerLaunchOptions,
  type Phase3c5BackgroundStartOptions,
  type Phase3c5BackgroundStartResult,
  type WorkerLaunchOptions,
  type WorkerLaunchResult,
} from "../aiEngine/isolatedBenchmarkLauncher.ts";

const router = Router();
const PROVIDER_TIMEOUT_MS = 8_000;

export interface ProviderModelStatus {
  modelId: string;
  exactCatalogId: string | null;
  displayLabel: string;
  credentialAvailable: boolean;
  authenticationStatus:
    | "ok"
    | "missing_credential"
    | "auth_failed"
    | "forbidden"
    | "rate_limited"
    | "network_error";
  modelListed: boolean | null;
  accountPermissions:
    | "model_list_allowed"
    | "list_forbidden_403"
    | "unauthorized_401"
    | "unknown";
  knownQuotaRestriction: string | null;
  inferenceAccess: "unverified_read_only_check";
  supportedMethods?: string[];
  inputTokenLimit?: number | null;
  outputTokenLimit?: number | null;
}

export interface ProviderDiagnosticResult {
  provider: "openai" | "anthropic" | "google";
  envVarName: "OPENAI_API_KEY" | "ANTHROPIC_API_KEY" | "GEMINI_API_KEY";
  credentialAvailable: boolean;
  authenticationStatus:
    | "ok"
    | "missing_credential"
    | "auth_failed"
    | "forbidden"
    | "rate_limited"
    | "network_error";
  accountPermissions:
    | "model_list_allowed"
    | "list_forbidden_403"
    | "unauthorized_401"
    | "unknown";
  httpStatus: number | null;
  totalModelsListed: number | null;
  discoveredMatchingIds: string[];
  errorSummary: string | null;
  models: ProviderModelStatus[];
}

export interface Phase3cDiagnosticDeps {
  fetchFn?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

export function isPhase3cDiagnosticEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (String(env.NODE_ENV || "").trim().toLowerCase() === "production") {
    return false;
  }
  const kService = String(env.K_SERVICE || "").trim().toLowerCase();
  if (kService && !kService.startsWith("ais-dev-")) {
    return false;
  }
  return env.ENABLE_PHASE3C_DIAGNOSTIC === "true";
}

function isUsableSecret(value: string | undefined): boolean {
  const trimmed = String(value || "").trim();
  if (!trimmed) return false;
  if (/^MY_.*_KEY$/i.test(trimmed)) return false;
  if (trimmed === "undefined" || trimmed === "null") return false;
  return true;
}

function classifyHttpAuth(status: number): {
  authenticationStatus: ProviderDiagnosticResult["authenticationStatus"];
  accountPermissions: ProviderDiagnosticResult["accountPermissions"];
} {
  if (status >= 200 && status < 300) {
    return {
      authenticationStatus: "ok",
      accountPermissions: "model_list_allowed",
    };
  }
  if (status === 401) {
    return {
      authenticationStatus: "auth_failed",
      accountPermissions: "unauthorized_401",
    };
  }
  if (status === 403) {
    return {
      authenticationStatus: "forbidden",
      accountPermissions: "list_forbidden_403",
    };
  }
  if (status === 429) {
    return {
      authenticationStatus: "rate_limited",
      accountPermissions: "unknown",
    };
  }
  return {
    authenticationStatus: "network_error",
    accountPermissions: "unknown",
  };
}

/** Never echo raw provider error bodies — they may include key fragments, org IDs, or account info. */
function safeHttpErrorSummary(status: number): string {
  if (status === 401) return "HTTP 401: Authentication failed.";
  if (status === 403) return "HTTP 403: Permission denied for model-list request.";
  if (status === 404) return "HTTP 404: Provider model-list endpoint unavailable.";
  if (status === 429) return "HTTP 429: Rate limit or quota exceeded.";
  if (status >= 500 && status < 600) return `HTTP ${status}: Provider service error.`;
  return `HTTP ${status}: Provider rejected read-only model-list request.`;
}

async function fetchJsonWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  headers: Record<string, string>
): Promise<{ status: number; json: any | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  try {
    const res = await fetchFn(url, {
      method: "GET",
      headers,
      signal: controller.signal,
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, json };
  } finally {
    clearTimeout(timer);
  }
}

function missingCredentialModels(
  targets: Array<{ modelId: string; displayLabel: string; knownQuotaRestriction?: string | null }>
): ProviderModelStatus[] {
  return targets.map((t) => ({
    modelId: t.modelId,
    exactCatalogId: null,
    displayLabel: t.displayLabel,
    credentialAvailable: false,
    authenticationStatus: "missing_credential",
    modelListed: null,
    accountPermissions: "unknown",
    knownQuotaRestriction: t.knownQuotaRestriction ?? null,
    inferenceAccess: "unverified_read_only_check",
  }));
}

async function checkOpenAi(
  fetchFn: typeof fetch,
  env: NodeJS.ProcessEnv
): Promise<ProviderDiagnosticResult> {
  const targets = [
    { modelId: "gpt-6-luna", displayLabel: "GPT-6 Luna" },
    { modelId: "gpt-6.2-sol", displayLabel: "GPT-6.2 Sol" },
    {
      modelId: "gpt-6.3-astra",
      displayLabel: "GPT-6.3 Astra",
      knownQuotaRestriction: "Production benchmark gate active (AI_ASTRA_BENCHMARK_APPROVED=false).",
    },
    { modelId: "gpt-4o-mini", displayLabel: "GPT-4o mini (baseline)" },
    { modelId: "gpt-4o", displayLabel: "GPT-4o (baseline)" },
  ];

  const key = (env.OPENAI_API_KEY || "").trim();
  if (!isUsableSecret(key)) {
    return {
      provider: "openai",
      envVarName: "OPENAI_API_KEY",
      credentialAvailable: false,
      authenticationStatus: "missing_credential",
      accountPermissions: "unknown",
      httpStatus: null,
      totalModelsListed: null,
      discoveredMatchingIds: [],
      errorSummary: "OPENAI_API_KEY is not configured in this runtime.",
      models: missingCredentialModels(targets),
    };
  }

  try {
    const { status, json } = await fetchJsonWithTimeout(fetchFn, "https://api.openai.com/v1/models", {
      Authorization: `Bearer ${key}`,
    });
    const auth = classifyHttpAuth(status);
    const ids: string[] = Array.isArray(json?.data)
      ? json.data.map((m: any) => String(m?.id || "")).filter(Boolean).sort()
      : [];
    const matching = ids.filter((id) => /luna|sol|astra|gpt-6|gpt-4o/i.test(id));
    const ok = status >= 200 && status < 300;
    return {
      provider: "openai",
      envVarName: "OPENAI_API_KEY",
      credentialAvailable: true,
      authenticationStatus: auth.authenticationStatus,
      accountPermissions: auth.accountPermissions,
      httpStatus: status,
      totalModelsListed: ok ? ids.length : null,
      discoveredMatchingIds: matching,
      errorSummary: ok ? null : safeHttpErrorSummary(status),
      models: targets.map((t) => {
        const listed = ok ? ids.includes(t.modelId) : null;
        return {
          modelId: t.modelId,
          exactCatalogId: listed ? t.modelId : null,
          displayLabel: t.displayLabel,
          credentialAvailable: true,
          authenticationStatus: auth.authenticationStatus,
          modelListed: listed,
          accountPermissions: auth.accountPermissions,
          knownQuotaRestriction: t.knownQuotaRestriction ?? null,
          inferenceAccess: "unverified_read_only_check",
        };
      }),
    };
  } catch {
    return {
      provider: "openai",
      envVarName: "OPENAI_API_KEY",
      credentialAvailable: true,
      authenticationStatus: "network_error",
      accountPermissions: "unknown",
      httpStatus: null,
      totalModelsListed: null,
      discoveredMatchingIds: [],
      errorSummary: "Read-only model-list request failed or timed out.",
      models: targets.map((t) => ({
        modelId: t.modelId,
        exactCatalogId: null,
        displayLabel: t.displayLabel,
        credentialAvailable: true,
        authenticationStatus: "network_error",
        modelListed: null,
        accountPermissions: "unknown",
        knownQuotaRestriction: t.knownQuotaRestriction ?? null,
        inferenceAccess: "unverified_read_only_check",
      })),
    };
  }
}

async function checkAnthropic(
  fetchFn: typeof fetch,
  env: NodeJS.ProcessEnv
): Promise<ProviderDiagnosticResult> {
  const targets = [
    { modelId: "claude-haiku-5-5", displayLabel: "Claude Haiku 5.5 (latest candidate)" },
    { modelId: "claude-sonnet-5-5", displayLabel: "Claude Sonnet 5.5 (latest candidate)" },
    { modelId: "claude-haiku-4-5-20251001", displayLabel: "Claude Haiku 4.5 (baseline)" },
    { modelId: "claude-sonnet-4-6", displayLabel: "Claude Sonnet 4.6 (baseline)" },
    { modelId: "claude-sonnet-4-5-20250929", displayLabel: "Claude Sonnet 4.5 (baseline fallback)" },
  ];

  const key = (env.ANTHROPIC_API_KEY || "").trim();
  if (!isUsableSecret(key)) {
    return {
      provider: "anthropic",
      envVarName: "ANTHROPIC_API_KEY",
      credentialAvailable: false,
      authenticationStatus: "missing_credential",
      accountPermissions: "unknown",
      httpStatus: null,
      totalModelsListed: null,
      discoveredMatchingIds: [],
      errorSummary: "ANTHROPIC_API_KEY is not configured in this runtime.",
      models: missingCredentialModels(targets),
    };
  }

  try {
    const ids: string[] = [];
    let afterId: string | null = null;
    let lastStatus = 200;
    let lastErr: string | null = null;

    for (let page = 0; page < 5; page++) {
      const url = new URL("https://api.anthropic.com/v1/models");
      url.searchParams.set("limit", "100");
      if (afterId) url.searchParams.set("after_id", afterId);

      const { status, json } = await fetchJsonWithTimeout(fetchFn, url.toString(), {
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
      });
      lastStatus = status;
      if (status < 200 || status >= 300) {
        lastErr = safeHttpErrorSummary(status);
        break;
      }
      if (Array.isArray(json?.data)) {
        for (const m of json.data) {
          if (m?.id) ids.push(String(m.id));
        }
      }
      if (json?.has_more && json?.last_id) {
        afterId = String(json.last_id);
      } else {
        break;
      }
    }

    ids.sort();
    const auth = classifyHttpAuth(lastStatus);
    const ok = lastStatus >= 200 && lastStatus < 300;
    const matching = ids.filter((id) => /haiku|sonnet/i.test(id));
    return {
      provider: "anthropic",
      envVarName: "ANTHROPIC_API_KEY",
      credentialAvailable: true,
      authenticationStatus: auth.authenticationStatus,
      accountPermissions: auth.accountPermissions,
      httpStatus: lastStatus,
      totalModelsListed: ok ? ids.length : null,
      discoveredMatchingIds: matching,
      errorSummary: lastErr,
      models: targets.map((t) => {
        const listed = ok ? ids.includes(t.modelId) : null;
        return {
          modelId: t.modelId,
          exactCatalogId: listed ? t.modelId : null,
          displayLabel: t.displayLabel,
          credentialAvailable: true,
          authenticationStatus: auth.authenticationStatus,
          modelListed: listed,
          accountPermissions: auth.accountPermissions,
          knownQuotaRestriction: null,
          inferenceAccess: "unverified_read_only_check",
        };
      }),
    };
  } catch {
    return {
      provider: "anthropic",
      envVarName: "ANTHROPIC_API_KEY",
      credentialAvailable: true,
      authenticationStatus: "network_error",
      accountPermissions: "unknown",
      httpStatus: null,
      totalModelsListed: null,
      discoveredMatchingIds: [],
      errorSummary: "Read-only model-list request failed or timed out.",
      models: targets.map((t) => ({
        modelId: t.modelId,
        exactCatalogId: null,
        displayLabel: t.displayLabel,
        credentialAvailable: true,
        authenticationStatus: "network_error",
        modelListed: null,
        accountPermissions: "unknown",
        knownQuotaRestriction: null,
        inferenceAccess: "unverified_read_only_check",
      })),
    };
  }
}

async function checkGoogle(
  fetchFn: typeof fetch,
  env: NodeJS.ProcessEnv
): Promise<ProviderDiagnosticResult> {
  const targets = [
    { modelId: "gemini-4-hydrogen", displayLabel: "Gemini 4 Hydrogen" },
    {
      modelId: "gemini-4-neon",
      displayLabel: "Gemini 4 Neon",
      knownQuotaRestriction:
        "Prior Phase 1 check noted HTTP 429 (free-tier limit: 0). Paid-tier quota gate active (GEMINI_NEON_QUOTA_CONFIRMED=false).",
    },
    { modelId: "gemini-4-helium", displayLabel: "Gemini 4 Helium" },
    { modelId: "gemini-3.1-pro-preview", displayLabel: "Gemini 3.1 Pro Preview (baseline)" },
  ];

  const key = (env.GEMINI_API_KEY || "").trim();
  if (!isUsableSecret(key)) {
    return {
      provider: "google",
      envVarName: "GEMINI_API_KEY",
      credentialAvailable: false,
      authenticationStatus: "missing_credential",
      accountPermissions: "unknown",
      httpStatus: null,
      totalModelsListed: null,
      discoveredMatchingIds: [],
      errorSummary: "GEMINI_API_KEY is not configured in this runtime.",
      models: missingCredentialModels(targets),
    };
  }

  try {
    const modelsMap = new Map<string, any>();
    let pageToken: string | null = null;
    let lastStatus = 200;
    let lastErr: string | null = null;

    for (let page = 0; page < 10; page++) {
      const url = new URL("https://generativelanguage.googleapis.com/v1beta/models");
      url.searchParams.set("pageSize", "100");
      if (pageToken) url.searchParams.set("pageToken", pageToken);

      // Key passed strictly in header, NEVER in URL query string
      const { status, json } = await fetchJsonWithTimeout(fetchFn, url.toString(), {
        "x-goog-api-key": key,
      });
      lastStatus = status;
      if (status < 200 || status >= 300) {
        lastErr = safeHttpErrorSummary(status);
        break;
      }
      if (Array.isArray(json?.models)) {
        for (const m of json.models) {
          if (m?.name) modelsMap.set(String(m.name), m);
        }
      }
      if (json?.nextPageToken) {
        pageToken = String(json.nextPageToken);
      } else {
        break;
      }
    }

    const auth = classifyHttpAuth(lastStatus);
    const ok = lastStatus >= 200 && lastStatus < 300;
    const allNames = Array.from(modelsMap.keys()).sort();
    const matching = allNames.filter((n) => /hydrogen|neon|helium|gemini-3\.1-pro|gemini-4/i.test(n));

    return {
      provider: "google",
      envVarName: "GEMINI_API_KEY",
      credentialAvailable: true,
      authenticationStatus: auth.authenticationStatus,
      accountPermissions: auth.accountPermissions,
      httpStatus: lastStatus,
      totalModelsListed: ok ? allNames.length : null,
      discoveredMatchingIds: matching,
      errorSummary: lastErr,
      models: targets.map((t) => {
        const fullName = `models/${t.modelId}`;
        const meta = ok ? modelsMap.get(fullName) : null;
        return {
          modelId: t.modelId,
          exactCatalogId: meta ? fullName : null,
          displayLabel: t.displayLabel,
          credentialAvailable: true,
          authenticationStatus: auth.authenticationStatus,
          modelListed: ok ? Boolean(meta) : null,
          accountPermissions: auth.accountPermissions,
          knownQuotaRestriction: t.knownQuotaRestriction ?? null,
          inferenceAccess: "unverified_read_only_check",
          ...(meta
            ? {
                supportedMethods: Array.isArray(meta.supportedGenerationMethods)
                  ? meta.supportedGenerationMethods
                  : [],
                inputTokenLimit: typeof meta.inputTokenLimit === "number" ? meta.inputTokenLimit : null,
                outputTokenLimit: typeof meta.outputTokenLimit === "number" ? meta.outputTokenLimit : null,
              }
            : {}),
        };
      }),
    };
  } catch {
    return {
      provider: "google",
      envVarName: "GEMINI_API_KEY",
      credentialAvailable: true,
      authenticationStatus: "network_error",
      accountPermissions: "unknown",
      httpStatus: null,
      totalModelsListed: null,
      discoveredMatchingIds: [],
      errorSummary: "Read-only model-list request failed or timed out.",
      models: targets.map((t) => ({
        modelId: t.modelId,
        exactCatalogId: null,
        displayLabel: t.displayLabel,
        credentialAvailable: true,
        authenticationStatus: "network_error",
        modelListed: null,
        accountPermissions: "unknown",
        knownQuotaRestriction: t.knownQuotaRestriction ?? null,
        inferenceAccess: "unverified_read_only_check",
      })),
    };
  }
}

export function createPhase3cDiagnosticHandler(deps: Phase3cDiagnosticDeps = {}) {
  const fetchFn = deps.fetchFn || globalThis.fetch;
  const env = deps.env || process.env;

  return async (req: AuthRequest, res: Response) => {
    // 1. Hard gate: disabled by default and never available in production
    if (!isPhase3cDiagnosticEnabled(env)) {
      return res.status(404).json({ error: "Not found" });
    }

    // 2. Platform-admin-only verification
    if (!req.user || !isVerifiedPlatformAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        error: "Verified platform admin access required.",
      });
    }

    res.setHeader("Cache-Control", "no-store");

    const [openai, anthropic, google] = await Promise.all([
      checkOpenAi(fetchFn, env),
      checkAnthropic(fetchFn, env),
      checkGoogle(fetchFn, env),
    ]);

    return res.json({
      success: true,
      checkedAt: new Date().toISOString(),
      readOnly: true,
      paidInferenceCallsMade: 0,
      firestoreWritesMade: 0,
      creditsCharged: 0,
      credentialPresence: {
        openaiConfigured: openai.credentialAvailable,
        anthropicConfigured: anthropic.credentialAvailable,
        geminiConfigured: google.credentialAvailable,
        sarvamConfigured: isUsableSecret(env.SARVAM_API_KEY || env.SARVAM_AI_API_KEY),
      },
      gates: {
        defaultPolicyMode: getDefaultPolicyMode(),
        astraBenchmarkApproved: isAstraBenchmarkApproved(),
        geminiNeonQuotaConfirmed: isGeminiNeonQuotaConfirmed(),
        aiEngineCaseSheetEnabled: env.AI_ENGINE_CASE_SHEET_ENABLED === "true",
        aiEngineDischargeEnabled: env.AI_ENGINE_DISCHARGE_ENABLED === "true",
        aiEngineHandoverEnabled: env.AI_ENGINE_HANDOVER_ENABLED === "true",
        aiEngineMateEnabled: env.AI_ENGINE_MATE_ENABLED === "true",
      },
      providers: {
        openai,
        anthropic,
        google,
      },
      note:
        "Model-list availability confirms catalog visibility only. Actual inference access, billing tier, and rate limits remain unverified until explicitly approved Phase 3C calls execute.",
    });
  };
}

export interface IsolatedWorkerCheckDeps {
  env?: NodeJS.ProcessEnv;
  launchFn?: (opts: WorkerLaunchOptions) => Promise<WorkerLaunchResult>;
  lockPath?: string;
}

export function createIsolatedWorkerCheckHandler(deps: IsolatedWorkerCheckDeps = {}) {
  const env = deps.env || process.env;
  const launchFn = deps.launchFn || launchIsolatedBenchmarkWorker;

  return async (req: AuthRequest, res: Response) => {
    // 1. Hard gate: disabled by default and never available in production
    if (!isPhase3cDiagnosticEnabled(env)) {
      return res.status(404).json({ error: "Not found" });
    }

    // 2. Platform-admin-only verification
    if (!req.user || !isVerifiedPlatformAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        error: "Verified platform admin access required.",
      });
    }

    res.setHeader("Cache-Control", "no-store");

    // ALWAYS dry_run — ignores any client request body fields to prevent unauthorized live calls
    try {
      const result = await launchFn({
        mode: "dry_run",
        parentEnv: env,
        ...(deps.lockPath ? { lockPath: deps.lockPath } : {}),
      });
      return res.status(result.ok ? 200 : 500).json({
        success: result.ok,
        checkedAt: new Date().toISOString(),
        readOnly: true,
        paidInferenceCallsMade: 0,
        firestoreWritesMade: 0,
        creditsCharged: 0,
        worker: result,
        note:
          "Executed clinical_ai_benchmark_runner.ts inside a separate isolated child process in dry_run mode only. Parent Express environment and global telemetry sink were untouched.",
      });
    } catch (err: any) {
      if (err instanceof BenchmarkAlreadyRunningError || err?.code === "BENCHMARK_ALREADY_RUNNING") {
        return res.status(409).json({
          success: false,
          code: "BENCHMARK_ALREADY_RUNNING",
          error: "Another benchmark execution is already running.",
        });
      }
      return res.status(500).json({
        success: false,
        error: "Failed to launch isolated benchmark worker.",
      });
    }
  };
}

export interface AuthorizedLiveBenchmarkDeps {
  env?: NodeJS.ProcessEnv;
  launchLiveFn?: (opts: LiveWorkerLaunchOptions) => Promise<WorkerLaunchResult>;
  lockPath?: string;
  liveReportPath?: string;
  runStatePath?: string;
  /** Test-only override to exercise handler logic; HTTP router always disables live execution post-Phase 3C.3. */
  allowInTest?: boolean;
}

export function isPhase3cLiveExecutionEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (!isPhase3cDiagnosticEnabled(env)) return false;
  return env.ENABLE_PHASE3C_LIVE_BENCHMARK === "true";
}

export function createAuthorizedLiveBenchmarkHandler(deps: AuthorizedLiveBenchmarkDeps = {}) {
  const env = deps.env || process.env;
  const launchLiveFn = deps.launchLiveFn || launchAuthorizedLiveBenchmarkWorker;

  return async (req: AuthRequest, res: Response) => {
    // 1. Hard gate: disabled by default and never available in production
    if (!isPhase3cDiagnosticEnabled(env)) {
      return res.status(404).json({ error: "Not found" });
    }

    // 1b. Post-Phase 3C.3 lock-down: temporary live execution endpoint is permanently disabled
    if (!deps.allowInTest && !isPhase3cLiveExecutionEnabled(env)) {
      res.setHeader("Cache-Control", "no-store");
      return res.status(410).json({
        success: false,
        code: "LIVE_BENCHMARK_ENDPOINT_DISABLED",
        error:
          "Temporary Phase 3C.3 live benchmark execution access has been disabled following completion of the authorized run.",
      });
    }

    // 2. Platform-admin-only verification
    if (!req.user || !isVerifiedPlatformAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        error: "Verified platform admin access required.",
      });
    }

    res.setHeader("Cache-Control", "no-store");

    // 3. Strict explicit authorization payload validation
    const body = req.body && typeof req.body === "object" ? req.body : {};
    if (body.confirmLive !== AUTHORIZED_CONFIRM_TOKEN) {
      return res.status(400).json({
        success: false,
        code: "INVALID_AUTHORIZATION_TOKEN",
        error: "Explicit live benchmark confirmation token is required.",
      });
    }
    if (body.authorizedBudgetInr !== AUTHORIZED_LIVE_CAP_INR) {
      return res.status(400).json({
        success: false,
        code: "INVALID_AUTHORIZED_BUDGET",
        error: `Authorized budget must equal exactly ₹${AUTHORIZED_LIVE_CAP_INR}.`,
      });
    }
    const maxRetriesPerCall =
      body.maxRetriesPerCall === undefined ? 1 : Number(body.maxRetriesPerCall);
    if (!Number.isInteger(maxRetriesPerCall) || (maxRetriesPerCall !== 0 && maxRetriesPerCall !== 1)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_RETRY_LIMIT",
        error: "maxRetriesPerCall must be 0 or 1.",
      });
    }

    try {
      const result = await launchLiveFn({
        authorizationToken: AUTHORIZED_CONFIRM_TOKEN,
        authorizedBudgetInr: AUTHORIZED_LIVE_CAP_INR,
        maxRetriesPerCall,
        parentEnv: env,
        ...(deps.lockPath ? { lockPath: deps.lockPath } : {}),
        ...(deps.liveReportPath ? { liveReportPath: deps.liveReportPath } : {}),
        ...(deps.runStatePath ? { runStatePath: deps.runStatePath } : {}),
      });
      return res.status(result.ok ? 200 : 500).json({
        success: result.ok,
        executedAt: new Date().toISOString(),
        readOnly: false,
        isolatedProcess: true,
        authorizedCapInr: AUTHORIZED_LIVE_CAP_INR,
        firestoreWritesMade: 0,
        creditsCharged: 0,
        worker: result,
        note:
          "Executed ONE authorized Phase 3C.3 live benchmark inside an isolated child process with synthetic fixtures only. Report saved to benchmark-results/phase3c3-live-report.{json,md}.",
      });
    } catch (err: any) {
      if (
        err instanceof LiveBenchmarkInterruptedError ||
        err?.code === "LIVE_BENCHMARK_INTERRUPTED"
      ) {
        return res.status(409).json({
          success: false,
          code: "LIVE_BENCHMARK_INTERRUPTED",
          error:
            "A prior paid benchmark run was interrupted before final report completion. Automatic re-execution is blocked pending explicit review.",
        });
      }
      if (
        err instanceof LiveBenchmarkAlreadyExecutedError ||
        err?.code === "LIVE_BENCHMARK_ALREADY_EXECUTED"
      ) {
        return res.status(409).json({
          success: false,
          code: "LIVE_BENCHMARK_ALREADY_EXECUTED",
          error: "The authorized one-shot Phase 3C.3 live benchmark has already been executed.",
        });
      }
      if (err instanceof BenchmarkAlreadyRunningError || err?.code === "BENCHMARK_ALREADY_RUNNING") {
        return res.status(409).json({
          success: false,
          code: "BENCHMARK_ALREADY_RUNNING",
          error: "Another benchmark execution is already running.",
        });
      }
      return res.status(500).json({
        success: false,
        error: "Failed to launch authorized live benchmark worker.",
      });
    }
  };
}

export interface Phase3c5LiveBenchmarkDeps {
  env?: NodeJS.ProcessEnv;
  startLiveFn?: (opts: Phase3c5BackgroundStartOptions) => Phase3c5BackgroundStartResult;
  readStatusFn?: typeof readPhase3c5LiveStatus;
  lockPath?: string;
  liveReportPath?: string;
  runStatePath?: string;
}

export function createPhase3c5LiveBenchmarkStartHandler(deps: Phase3c5LiveBenchmarkDeps = {}) {
  const env = deps.env || process.env;
  const startLiveFn = deps.startLiveFn || startAuthorizedPhase3c5LiveBenchmarkBackground;

  return async (req: AuthRequest, res: Response) => {
    if (!isPhase3cDiagnosticEnabled(env)) {
      return res.status(404).json({ error: "Not found" });
    }
    if (!req.user || !isVerifiedPlatformAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        error: "Verified platform admin access required.",
      });
    }

    res.setHeader("Cache-Control", "no-store");

    const body = req.body && typeof req.body === "object" ? req.body : {};
    if (body.confirmLive !== PHASE3C5_CONFIRM_TOKEN) {
      return res.status(400).json({
        success: false,
        code: "INVALID_AUTHORIZATION_TOKEN",
        error: "Explicit Phase 3C.5 live benchmark confirmation token is required.",
      });
    }
    if (body.authorizedBudgetInr !== PHASE3C5_AUTHORIZED_LIVE_CAP_INR) {
      return res.status(400).json({
        success: false,
        code: "INVALID_AUTHORIZED_BUDGET",
        error: `Authorized Phase 3C.5 budget must equal exactly ₹${PHASE3C5_AUTHORIZED_LIVE_CAP_INR}.`,
      });
    }
    const maxRetriesPerCall =
      body.maxRetriesPerCall === undefined ? 1 : Number(body.maxRetriesPerCall);
    if (!Number.isInteger(maxRetriesPerCall) || (maxRetriesPerCall !== 0 && maxRetriesPerCall !== 1)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_RETRY_LIMIT",
        error: "maxRetriesPerCall must be 0 or 1.",
      });
    }

    try {
      const started = startLiveFn({
        authorizationToken: PHASE3C5_CONFIRM_TOKEN,
        authorizedBudgetInr: PHASE3C5_AUTHORIZED_LIVE_CAP_INR,
        maxRetriesPerCall,
        parentEnv: env,
        ...(deps.lockPath ? { lockPath: deps.lockPath } : {}),
        ...(deps.liveReportPath ? { liveReportPath: deps.liveReportPath } : {}),
        ...(deps.runStatePath ? { runStatePath: deps.runStatePath } : {}),
      });
      return res.status(202).json({
        success: true,
        accepted: true,
        startedAt: new Date().toISOString(),
        runId: started.runId,
        authorizedCapInr: PHASE3C5_AUTHORIZED_LIVE_CAP_INR,
        plannedCalls: started.plannedCalls,
        isolatedProcess: true,
        firestoreWritesMade: 0,
        creditsCharged: 0,
        note:
          "Started ONE authorized Phase 3C.5 targeted live benchmark (39 evaluations, ₹280 cap) in an isolated child process. Poll GET /api/internal/phase3c/phase3c5-status for live progress; do NOT re-click.",
      });
    } catch (err: any) {
      if (
        err instanceof LiveBenchmarkInterruptedError ||
        err?.code === "LIVE_BENCHMARK_INTERRUPTED"
      ) {
        return res.status(409).json({
          success: false,
          code: "LIVE_BENCHMARK_INTERRUPTED",
          error:
            "A Phase 3C.5 live run is already in progress or was interrupted before completion. Duplicate execution is blocked.",
        });
      }
      if (
        err instanceof LiveBenchmarkAlreadyExecutedError ||
        err?.code === "LIVE_BENCHMARK_ALREADY_EXECUTED"
      ) {
        return res.status(409).json({
          success: false,
          code: "LIVE_BENCHMARK_ALREADY_EXECUTED",
          error: "The authorized one-shot Phase 3C.5 live benchmark has already been executed.",
        });
      }
      if (err instanceof BenchmarkAlreadyRunningError || err?.code === "BENCHMARK_ALREADY_RUNNING") {
        return res.status(409).json({
          success: false,
          code: "BENCHMARK_ALREADY_RUNNING",
          error: "Another benchmark execution is already running.",
        });
      }
      return res.status(500).json({
        success: false,
        error: "Failed to launch authorized Phase 3C.5 live benchmark worker.",
      });
    }
  };
}

export function createPhase3c5StatusHandler(deps: Phase3c5LiveBenchmarkDeps = {}) {
  const env = deps.env || process.env;
  const readStatusFn = deps.readStatusFn || readPhase3c5LiveStatus;

  return async (req: AuthRequest, res: Response) => {
    if (!isPhase3cDiagnosticEnabled(env)) {
      return res.status(404).json({ error: "Not found" });
    }
    if (!req.user || !isVerifiedPlatformAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        error: "Verified platform admin access required.",
      });
    }

    res.setHeader("Cache-Control", "no-store");
    const status = readStatusFn({
      ...(deps.lockPath ? { lockPath: deps.lockPath } : {}),
      ...(deps.liveReportPath ? { liveReportPath: deps.liveReportPath } : {}),
      ...(deps.runStatePath ? { runStatePath: deps.runStatePath } : {}),
    });
    return res.json({
      success: true,
      checkedAt: new Date().toISOString(),
      readOnly: true,
      ...status,
    });
  };
}

// Permanently disabled post-Phase 3C.5: all temporary diagnostic and live execution HTTP routes
// return HTTP 410 regardless of ENABLE_PHASE3C_DIAGNOSTIC environment configuration.
// Exported handler factory functions above remain intact solely for offline security unit tests.
const disablePhase3cEndpoint =
  (code: string, message: string) => (_req: unknown, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    return res.status(410).json({
      success: false,
      code,
      error: message,
    });
  };

router.get(
  "/provider-check",
  disablePhase3cEndpoint(
    "PHASE3C_DIAGNOSTIC_DISABLED",
    "Temporary Phase 3C provider connectivity diagnostic endpoint has been permanently disabled after Phase 3C.5 completion."
  )
);

router.post(
  "/isolated-worker-check",
  disablePhase3cEndpoint(
    "PHASE3C_DIAGNOSTIC_DISABLED",
    "Temporary Phase 3C isolated worker diagnostic endpoint has been permanently disabled after Phase 3C.5 completion."
  )
);

router.post(
  "/authorized-live-benchmark",
  disablePhase3cEndpoint(
    "LIVE_BENCHMARK_ENDPOINT_DISABLED",
    "Temporary Phase 3C.3 live benchmark execution endpoint has been permanently disabled following completion of the authorized run."
  )
);

router.post(
  "/phase3c5-targeted-live-benchmark",
  disablePhase3cEndpoint(
    "LIVE_BENCHMARK_ENDPOINT_DISABLED",
    "Temporary Phase 3C.5 targeted live benchmark execution endpoint has been permanently disabled following completion of the authorized run."
  )
);

router.get(
  "/phase3c5-status",
  disablePhase3cEndpoint(
    "PHASE3C_DIAGNOSTIC_DISABLED",
    "Temporary Phase 3C.5 status polling endpoint has been permanently disabled following completion of the authorized run."
  )
);

export default router;
