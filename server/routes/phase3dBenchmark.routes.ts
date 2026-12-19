/**
 * server/routes/phase3dBenchmark.routes.ts
 *
 * Preview-only, platform-owner-restricted Phase 3D repeatability benchmark status & execution routes.
 *
 * Hard safety gates:
 *   1. PREVIEW-ONLY: returns HTTP 404 whenever NODE_ENV === "production" or when running on a
 *      non-dev Cloud Run service (`K_SERVICE` present and not starting with "ais-dev-").
 *      Checked BEFORE authentication to keep production surface completely hidden.
 *   2. OWNER-ONLY: requires verified Firebase Auth (`requireAuth`) AND `isVerifiedPlatformAdmin(req.user)`.
 *   3. PHASE 3D.1 AUTHORIZED ONE-SHOT GATE:
 *      - Option C (60 evaluations, 14 fixtures, 13 models, 3 providers, exact cap ₹450) is
 *        authorized for EXACTLY ONE preview-only, verified-owner execution via explicit click.
 *      - Automatically closes to HTTP 410 (`PHASE3D1_LIVE_EXECUTION_CLOSED`) once completed.
 *      - Option A (₹1,275) and Option B (₹850) remain strictly locked (HTTP 403) unless
 *        `ENABLE_PHASE3D_LIVE_BENCHMARK === "true"`.
 *   4. PRE-FLIGHT CREDENTIAL VERIFICATION: refuses live launch with HTTP 412 unless OpenAI,
 *      Anthropic, and Gemini credentials are all present in the isolated worker env.
 *   5. ISOLATED CHILD PROCESS ONLY: never mutates parent server env, never writes to Firestore,
 *      never charges credits, and never exposes API keys or secrets.
 *   6. PHASE 3C ISOLATION: all `/api/internal/phase3c/*` endpoints remain permanently HTTP 410.
 */

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Router, type NextFunction, type Response } from "express";
import { requireAuth, type AuthRequest } from "../../src/middleware/auth.ts";
import { isVerifiedPlatformAdmin } from "../services/platformAdmin.ts";
import {
  getDefaultPolicyMode,
  isAstraBenchmarkApproved,
  isGeminiNeonQuotaConfirmed,
} from "../aiEngine/policies.ts";
import {
  PHASE3D_OPTION_PROFILES,
  type Phase3dOptionId,
} from "../aiEngine/phase3dFixtures.ts";
import {
  BenchmarkAlreadyRunningError,
  LiveBenchmarkAlreadyExecutedError,
  LiveBenchmarkInterruptedError,
  PHASE3D1_AUTHORIZED_CAP_INR,
  PHASE3D1_AUTHORIZED_OPTION,
  PHASE3D_CONFIRM_TOKEN,
  PHASE3D_LIVE_REPORT_PATH,
  PHASE3D_LIVE_RUN_STATE_PATH,
  buildIsolatedWorkerEnv,
  launchPhase3dDryRunWorker,
  readLiveRunState,
  readPhase3dStatus,
  startAuthorizedPhase3dLiveBenchmarkBackground,
  type Phase3dDryRunWorkerOptions,
  type Phase3dLiveBackgroundStartOptions,
  type Phase3dLiveBackgroundStartResult,
  type WorkerLaunchResult,
} from "../aiEngine/isolatedBenchmarkLauncher.ts";

const router = Router();

export function isPhase3dPreviewEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  if (String(env.NODE_ENV || "").trim().toLowerCase() === "production") {
    return false;
  }
  const kService = String(env.K_SERVICE || "").trim().toLowerCase();
  if (kService && !kService.startsWith("ais-dev-")) {
    return false;
  }
  return true;
}

export function isPhase3dLiveExecutionEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (!isPhase3dPreviewEnvironment(env)) return false;
  return env.ENABLE_PHASE3D_LIVE_BENCHMARK === "true";
}

/**
 * Phase 3D.1 explicit owner authorization:
 * Permits EXACTLY ONE Option C (₹450) run in preview unless explicitly disabled via env or completed.
 * Option A and Option B remain locked unless ENABLE_PHASE3D_LIVE_BENCHMARK === "true".
 */
export function isPhase3d1OneShotOptionCAuthorized(
  env: NodeJS.ProcessEnv = process.env,
  option?: Phase3dOptionId
): boolean {
  if (!isPhase3dPreviewEnvironment(env)) return false;
  if (env.DISABLE_PHASE3D1_LIVE_BENCHMARK === "true") return false;
  if (option && option !== PHASE3D1_AUTHORIZED_OPTION) return false;
  return true;
}

function parseValidPhase3dOption(raw: unknown): Phase3dOptionId | null {
  if (raw === "A" || raw === "B" || raw === "C") return raw;
  return null;
}

function hasUsableKey(val: string | undefined): boolean {
  const s = String(val || "").trim();
  if (!s) return false;
  if (/^MY_.*_KEY$/i.test(s)) return false;
  if (s === "undefined" || s === "null") return false;
  return true;
}

export interface Phase3dRouteDeps {
  env?: NodeJS.ProcessEnv;
  readStatusFn?: typeof readPhase3dStatus;
  launchDryRunFn?: (opts: Phase3dDryRunWorkerOptions) => Promise<WorkerLaunchResult>;
  startLiveFn?: (opts: Phase3dLiveBackgroundStartOptions) => Phase3dLiveBackgroundStartResult;
  lockPath?: string;
  dryRunReportPath?: string;
  liveReportPath?: string;
  runStatePath?: string;
  /** Test-only override to exercise execute-live validation/conflict paths without mutating process.env. */
  allowInTest?: boolean;
  /** Test-only override to skip all-3-keys check when testing handler gates with mocked startLiveFn. */
  allowMissingKeysInTest?: boolean;
}

export function createPhase3dStatusHandler(deps: Phase3dRouteDeps = {}) {
  const env = deps.env || process.env;
  const readStatusFn = deps.readStatusFn || readPhase3dStatus;

  return async (req: AuthRequest, res: Response) => {
    if (!isPhase3dPreviewEnvironment(env)) {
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
      env,
      ...(deps.lockPath ? { lockPath: deps.lockPath } : {}),
      ...(deps.dryRunReportPath ? { dryRunReportPath: deps.dryRunReportPath } : {}),
      ...(deps.liveReportPath ? { liveReportPath: deps.liveReportPath } : {}),
      ...(deps.runStatePath ? { runStatePath: deps.runStatePath } : {}),
    });

    const oneShotAuthorized =
      isPhase3d1OneShotOptionCAuthorized(env, PHASE3D1_AUTHORIZED_OPTION) &&
      status.phase3d1AuthorizedLiveAvailable;

    return res.json({
      success: true,
      checkedAt: new Date().toISOString(),
      previewOnly: true,
      readOnly: true,
      paidInferenceCallsMade: 0,
      firestoreWritesMade: 0,
      creditsCharged: 0,
      phase3cEndpointsDisabled: true,
      productionGates: {
        defaultPolicyMode: getDefaultPolicyMode(),
        astraBenchmarkApproved: isAstraBenchmarkApproved(),
        geminiNeonQuotaConfirmed: isGeminiNeonQuotaConfirmed(),
        aiEngineCaseSheetEnabled: env.AI_ENGINE_CASE_SHEET_ENABLED === "true",
        aiEngineDischargeEnabled: env.AI_ENGINE_DISCHARGE_ENABLED === "true",
        aiEngineHandoverEnabled: env.AI_ENGINE_HANDOVER_ENABLED === "true",
        aiEngineMateEnabled: env.AI_ENGINE_MATE_ENABLED === "true",
      },
      ...status,
      phase3d1AuthorizedLiveAvailable: oneShotAuthorized,
    });
  };
}

export function createPhase3dDryRunHandler(deps: Phase3dRouteDeps = {}) {
  const env = deps.env || process.env;
  const launchDryRunFn = deps.launchDryRunFn || launchPhase3dDryRunWorker;

  return async (req: AuthRequest, res: Response) => {
    if (!isPhase3dPreviewEnvironment(env)) {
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
    const optionRaw = body.option === undefined ? "C" : body.option;
    const option = parseValidPhase3dOption(optionRaw);
    if (!option) {
      return res.status(400).json({
        success: false,
        code: "INVALID_PHASE3D_OPTION",
        error: 'Phase 3D option must be "A", "B", or "C".',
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

    // ALWAYS dry-run — ignores any live authorization fields from request body
    try {
      const profile = PHASE3D_OPTION_PROFILES[option];
      const worker = await launchDryRunFn({
        option,
        scope: profile.scope,
        runsPerPair: profile.runsPerPair,
        maxRetriesPerCall: maxRetriesPerCall as 0 | 1,
        authorizedBudgetInr: profile.proposedCapInr,
        writeReports: false,
        parentEnv: env,
        ...(deps.lockPath ? { lockPath: deps.lockPath } : {}),
      });
      return res.status(worker.ok ? 200 : 500).json({
        success: worker.ok,
        checkedAt: new Date().toISOString(),
        option,
        scope: profile.scope,
        runsPerPair: profile.runsPerPair,
        readOnly: true,
        paidInferenceCallsMade: 0,
        firestoreWritesMade: 0,
        creditsCharged: 0,
        worker,
        note:
          "Executed Phase 3D repeatability dry-run inside an isolated child process. Zero paid inference calls made and zero production state modified.",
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
        error: "Failed to launch isolated Phase 3D dry-run worker.",
      });
    }
  };
}

export function createPhase3dLiveExecuteHandler(deps: Phase3dRouteDeps = {}) {
  const env = deps.env || process.env;
  const startLiveFn = deps.startLiveFn || startAuthorizedPhase3dLiveBenchmarkBackground;

  return async (req: AuthRequest, res: Response) => {
    if (!isPhase3dPreviewEnvironment(env)) {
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
    const option = parseValidPhase3dOption(body.option);
    if (!option) {
      return res.status(400).json({
        success: false,
        code: "INVALID_PHASE3D_OPTION",
        error: 'Explicit Phase 3D option ("A", "B", or "C") is required.',
      });
    }
    const profile = PHASE3D_OPTION_PROFILES[option];

    const liveReportPath = resolve(deps.liveReportPath || PHASE3D_LIVE_REPORT_PATH);
    const runStatePath = resolve(deps.runStatePath || PHASE3D_LIVE_RUN_STATE_PATH);

    // Auto-close to HTTP 410 once the single authorized Phase 3D.1 Option C run completes
    if (option === PHASE3D1_AUTHORIZED_OPTION) {
      const priorState = readLiveRunState(runStatePath);
      if (existsSync(liveReportPath) || priorState?.status === "completed") {
        return res.status(410).json({
          success: false,
          code: "PHASE3D1_LIVE_EXECUTION_CLOSED",
          error:
            "The single authorized Phase 3D.1 Option C live benchmark has already completed and this temporary execution gate is now closed.",
        });
      }
    }

    // Option A & B stay locked unless ENABLE_PHASE3D_LIVE_BENCHMARK=true;
    // Option C is permitted for exactly one preview-only verified-owner run under Dr. Neeraj's ₹450 authorization.
    const authorizedByOneShot = isPhase3d1OneShotOptionCAuthorized(env, option);
    if (!deps.allowInTest && !isPhase3dLiveExecutionEnabled(env) && !authorizedByOneShot) {
      return res.status(403).json({
        success: false,
        code: "PHASE3D_LIVE_AUTHORIZATION_REQUIRED",
        error: `Phase 3D Option ${option} live execution is locked until explicit owner budget authorization is enabled.`,
      });
    }

    if (body.confirmLive !== PHASE3D_CONFIRM_TOKEN) {
      return res.status(400).json({
        success: false,
        code: "INVALID_AUTHORIZATION_TOKEN",
        error: "Explicit Phase 3D live benchmark confirmation token is required.",
      });
    }
    if (body.authorizedBudgetInr !== profile.proposedCapInr) {
      return res.status(400).json({
        success: false,
        code: "INVALID_AUTHORIZED_BUDGET",
        error: `Authorized Phase 3D Option ${option} budget must equal exactly ₹${profile.proposedCapInr}.`,
      });
    }
    if (option === PHASE3D1_AUTHORIZED_OPTION && body.authorizedBudgetInr !== PHASE3D1_AUTHORIZED_CAP_INR) {
      return res.status(400).json({
        success: false,
        code: "INVALID_AUTHORIZED_BUDGET",
        error: `Authorized Phase 3D.1 Option C budget must equal exactly ₹${PHASE3D1_AUTHORIZED_CAP_INR}.`,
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

    // Confirm all 3 provider credentials are present in the isolated worker env before dispatching Option C
    if (!deps.allowMissingKeysInTest && profile.scope === "full_three_provider") {
      const workerEnv = buildIsolatedWorkerEnv(env);
      const missing: string[] = [];
      if (!hasUsableKey(workerEnv.OPENAI_API_KEY)) missing.push("OpenAI");
      if (!hasUsableKey(workerEnv.ANTHROPIC_API_KEY)) missing.push("Anthropic");
      if (!hasUsableKey(workerEnv.GEMINI_API_KEY)) missing.push("Gemini");
      if (missing.length > 0) {
        return res.status(412).json({
          success: false,
          code: "PROVIDER_CREDENTIALS_INCOMPLETE",
          error: `Cannot launch full 3-provider Option ${option} benchmark: missing runtime credential(s) in isolated worker environment (${missing.join(", ")}). Zero paid calls were made.`,
        });
      }
    }

    try {
      const started = startLiveFn({
        option,
        authorizationToken: PHASE3D_CONFIRM_TOKEN,
        authorizedBudgetInr: profile.proposedCapInr,
        maxRetriesPerCall: maxRetriesPerCall as 0 | 1,
        parentEnv: env,
        ...(deps.lockPath ? { lockPath: deps.lockPath } : {}),
        ...(deps.liveReportPath ? { liveReportPath: deps.liveReportPath } : {}),
        ...(deps.runStatePath ? { runStatePath: deps.runStatePath } : {}),
      });
      return res.status(202).json({
        success: true,
        accepted: true,
        startedAt: new Date().toISOString(),
        option: started.option,
        scope: started.scope,
        runsPerPair: started.runsPerPair,
        runId: started.runId,
        authorizedCapInr: started.authorizedBudgetInr,
        plannedCalls: started.plannedCalls,
        isolatedProcess: true,
        firestoreWritesMade: 0,
        creditsCharged: 0,
        note: `Started ONE authorized Phase 3D.1 Option ${started.option} live benchmark (60 evaluations, max ₹${started.authorizedBudgetInr}) inside an isolated child process. Poll GET /api/internal/phase3d/status for live progress; do NOT re-click.`,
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
            "A Phase 3D.1 live run is already in progress or was interrupted before completion. Duplicate execution is blocked.",
        });
      }
      if (
        err instanceof LiveBenchmarkAlreadyExecutedError ||
        err?.code === "LIVE_BENCHMARK_ALREADY_EXECUTED"
      ) {
        return res.status(410).json({
          success: false,
          code: "PHASE3D1_LIVE_EXECUTION_CLOSED",
          error:
            "The authorized Phase 3D.1 Option C live benchmark report already exists. Duplicate paid runs are blocked.",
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
        error: "Failed to launch authorized Phase 3D.1 live benchmark worker.",
      });
    }
  };
}

// Hide route existence completely in production BEFORE auth middleware runs
router.use((_req: AuthRequest, res: Response, next: NextFunction) => {
  if (!isPhase3dPreviewEnvironment(process.env)) {
    return res.status(404).json({ error: "Not found" });
  }
  return next();
});

router.use(requireAuth);

router.get("/status", createPhase3dStatusHandler());
router.post("/dry-run", createPhase3dDryRunHandler());
router.post("/execute-live", createPhase3dLiveExecuteHandler());

export default router;
