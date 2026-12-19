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
 *   3. LIVE EXECUTION LOCKED BY DEFAULT: `POST /execute-live` returns HTTP 403 unless
 *      `ENABLE_PHASE3D_LIVE_BENCHMARK === "true"` in a preview runtime AND explicit option,
 *      confirmation token, and exact authorized budget cap are supplied.
 *   4. ISOLATED CHILD PROCESS ONLY: never mutates parent server env, never writes to Firestore,
 *      never charges credits, and never exposes API keys or secrets.
 *   5. PHASE 3C ISOLATION: all `/api/internal/phase3c/*` endpoints remain permanently HTTP 410.
 */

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
  PHASE3D_CONFIRM_TOKEN,
  launchPhase3dDryRunWorker,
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

function parseValidPhase3dOption(raw: unknown): Phase3dOptionId | null {
  if (raw === "A" || raw === "B" || raw === "C") return raw;
  return null;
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

    // Disabled by default until owner explicitly authorizes live expenditure
    if (!deps.allowInTest && !isPhase3dLiveExecutionEnabled(env)) {
      return res.status(403).json({
        success: false,
        code: "PHASE3D_LIVE_AUTHORIZATION_REQUIRED",
        error:
          "Phase 3D live execution is locked by default until explicit owner budget authorization (ENABLE_PHASE3D_LIVE_BENCHMARK=true) is enabled.",
      });
    }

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
        note: `Started ONE authorized Phase 3D Option ${started.option} live benchmark inside an isolated child process. Poll GET /api/internal/phase3d/status for progress.`,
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
            "A Phase 3D live run is already in progress or was interrupted before completion. Duplicate execution is blocked.",
        });
      }
      if (
        err instanceof LiveBenchmarkAlreadyExecutedError ||
        err?.code === "LIVE_BENCHMARK_ALREADY_EXECUTED"
      ) {
        return res.status(409).json({
          success: false,
          code: "LIVE_BENCHMARK_ALREADY_EXECUTED",
          error: "A Phase 3D live benchmark report already exists. Duplicate paid runs are blocked.",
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
        error: "Failed to launch authorized Phase 3D live benchmark worker.",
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
