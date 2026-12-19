/**
 * server/aiEngine/isolatedBenchmarkLauncher.ts
 *
 * Launches `clinical_ai_benchmark_runner.ts` inside a separate isolated child process
 * so the Express application server process NEVER mutates `process.env.AI_BENCHMARK_ISOLATED`
 * or the global `aiUsage` telemetry sink.
 *
 * Security & isolation guarantees:
 *  - Minimal environment allowlist: inherits ONLY safe OS basics + the 3 provider credentials
 *    (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`) when present in parent env.
 *    Drops Firebase, Stripe, Razorpay, Sarvam, session secrets, and admin configs.
 *  - Forces `AI_BENCHMARK_ISOLATED=true` ONLY in the child process environment.
 *  - NEVER passes API keys, tokens, or secrets as CLI arguments.
 *  - Enforces single-flight concurrency via an atomic lockfile (`openSync(..., "wx")`).
 *  - Uses `spawn(..., { shell: false })` with fixed runner path & strict allowlisted flags.
 *  - Never echoes raw secrets or unbounded stdout; returns sanitized summary JSON only.
 */

import { spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  PHASE3D_EXCLUDED_MODEL_TASKS,
  PHASE3D_OPTION_PROFILES,
  type Phase3dOptionId,
  type Phase3dOptionProfile,
  type Phase3dScope,
} from "./phase3dFixtures.ts";

export const DEFAULT_BENCHMARK_LOCK_PATH = join(tmpdir(), "ermate-phase3c-benchmark.lock");
export const AUTHORIZED_LIVE_CAP_INR = 325;
export const DEFAULT_LIVE_REPORT_PATH = resolve("benchmark-results/phase3c3-live-report.json");
export const DEFAULT_LIVE_RUN_STATE_PATH = resolve("benchmark-results/phase3c-run-state.json");
export const AUTHORIZED_CONFIRM_TOKEN = "DR_NEERAJ_AUTHORIZED";

export const PHASE3C5_AUTHORIZED_LIVE_CAP_INR = 280;
export const PHASE3C5_LIVE_REPORT_PATH = resolve("benchmark-results/phase3c5-live-report.json");
export const PHASE3C5_LIVE_RUN_STATE_PATH = resolve("benchmark-results/phase3c5-run-state.json");
export const PHASE3C5_CONFIRM_TOKEN = "DR_NEERAJ_AUTHORIZED_PHASE3C5";
export const PHASE3C5_REPORT_PREFIX = "phase3c5-live-report";

export const PHASE3D_CONFIRM_TOKEN = "DR_NEERAJ_AUTHORIZED_PHASE3D";
export const PHASE3D_LOCK_PATH = join(tmpdir(), "ermate-phase3d-benchmark.lock");
export const PHASE3D_DRY_RUN_REPORT_PATH = resolve("benchmark-results/phase3d-option-c-dry-run.json");
export const PHASE3D_LIVE_REPORT_PATH = resolve("benchmark-results/phase3d1-option-c-live-report.json");
export const PHASE3D_LIVE_RUN_STATE_PATH = resolve("benchmark-results/phase3d1-option-c-run-state.json");
export const PHASE3D_LIVE_REPORT_PREFIX = "phase3d1-option-c-live-report";
export const PHASE3D_DRY_RUN_REPORT_PREFIX = "phase3d-option-c-dry-run";
export const PHASE3D1_AUTHORIZED_OPTION: Phase3dOptionId = "C";
export const PHASE3D1_AUTHORIZED_CAP_INR = 450;

const ALLOWED_BASE_ENV_KEYS = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
  "NODE_ENV",
  "TZ",
  "USD_INR_RATE",
  // Non-secret container networking & TLS proxy configuration required for AI Studio's
  // proxy-authenticated GEMINI_API_KEY to match production Express server behavior.
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "NODE_USE_ENV_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "GOOGLE_GEMINI_BASE_URL",
] as const;

const ALLOWED_PROVIDER_CREDENTIAL_KEYS = [
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
] as const;

export interface BenchmarkLockHandle {
  lockPath: string;
  acquiredAt: string;
  pid: number;
  release: () => void;
}

export class BenchmarkAlreadyRunningError extends Error {
  readonly code = "BENCHMARK_ALREADY_RUNNING";
  readonly lockInfo: { pid?: number; startedAt?: string; mode?: string } | null;

  constructor(lockInfo: { pid?: number; startedAt?: string; mode?: string } | null) {
    super("Another benchmark execution is already in progress. Concurrent or duplicate runs are blocked.");
    this.name = "BenchmarkAlreadyRunningError";
    this.lockInfo = lockInfo;
  }
}

export interface LiveBenchmarkRunState {
  runId: string;
  status: "in_progress" | "interrupted" | "completed";
  startedAt: string;
  lastUpdatedAt: string;
  completedAt?: string;
  pid: number;
  authorizedBudgetInr: number;
  liveReportPath: string;
  probesCompleted: number;
  callsCompleted: number;
  actualSpentInr: number;
  remainingHeadroomInr: number;
  lastEvent?: string;
}

export class LiveBenchmarkAlreadyExecutedError extends Error {
  readonly code = "LIVE_BENCHMARK_ALREADY_EXECUTED";
  readonly reportPath: string;

  constructor(reportPath: string) {
    super("The authorized one-shot Phase 3C.3 live benchmark report already exists. Duplicate paid runs are blocked.");
    this.name = "LiveBenchmarkAlreadyExecutedError";
    this.reportPath = reportPath;
  }
}

export class LiveBenchmarkInterruptedError extends Error {
  readonly code = "LIVE_BENCHMARK_INTERRUPTED";
  readonly runStatePath: string;
  readonly runState: LiveBenchmarkRunState;

  constructor(runStatePath: string, runState: LiveBenchmarkRunState) {
    super(
      `A previous paid benchmark run (${runState.runId}) is marked "${runState.status}" with ₹${runState.actualSpentInr.toFixed(4)} estimated spend recorded across ${runState.probesCompleted} probe(s) and ${runState.callsCompleted} call(s). Automatic re-execution is blocked until explicitly reviewed.`
    );
    this.name = "LiveBenchmarkInterruptedError";
    this.runStatePath = runStatePath;
    this.runState = runState;
  }
}

export function readLiveRunState(runStatePath: string = DEFAULT_LIVE_RUN_STATE_PATH): LiveBenchmarkRunState | null {
  try {
    if (!existsSync(runStatePath)) return null;
    const raw = JSON.parse(readFileSync(runStatePath, "utf8"));
    if (!raw || typeof raw !== "object" || typeof raw.status !== "string") return null;
    return raw as LiveBenchmarkRunState;
  } catch {
    return null;
  }
}

export function writeLiveRunStateAtomic(
  runStatePath: string,
  state: LiveBenchmarkRunState
): void {
  const absPath = resolve(runStatePath);
  mkdirSync(dirname(absPath), { recursive: true });
  const tmpPath = `${absPath}.${process.pid}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(state, null, 2), { encoding: "utf8", mode: 0o600 });
  renameSync(tmpPath, absPath);
}

export function acquireBenchmarkLock(
  mode: string,
  lockPath: string = DEFAULT_BENCHMARK_LOCK_PATH
): BenchmarkLockHandle {
  const startedAt = new Date().toISOString();
  let fd: number;
  try {
    fd = openSync(lockPath, "wx", 0o600);
  } catch (err: any) {
    if (err?.code === "EEXIST") {
      let existing: { pid?: number; startedAt?: string; mode?: string } | null = null;
      try {
        existing = JSON.parse(readFileSync(lockPath, "utf8"));
      } catch {
        existing = null;
      }
      throw new BenchmarkAlreadyRunningError(existing);
    }
    throw err;
  }

  try {
    writeSync(fd, JSON.stringify({ pid: process.pid, startedAt, mode }), undefined, "utf8");
  } finally {
    closeSync(fd);
  }

  let released = false;
  return {
    lockPath,
    acquiredAt: startedAt,
    pid: process.pid,
    release: () => {
      if (released) return;
      released = true;
      try {
        unlinkSync(lockPath);
      } catch {
        // Ignore if already removed
      }
    },
  };
}

/**
 * Builds a minimal, strictly allowlisted environment for the isolated child worker.
 * Never copies Firebase, payment, Sarvam, session, or admin secrets.
 */
export function buildIsolatedWorkerEnv(
  parentEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = {
    AI_BENCHMARK_ISOLATED: "true",
    ERMATE_ISOLATED_WORKER: "true",
  };

  for (const key of ALLOWED_BASE_ENV_KEYS) {
    const val = parentEnv[key];
    if (typeof val === "string" && val.length > 0) {
      childEnv[key] = val;
    }
  }

  for (const key of ALLOWED_PROVIDER_CREDENTIAL_KEYS) {
    const val = parentEnv[key];
    if (typeof val === "string" && val.trim().length > 0) {
      childEnv[key] = val;
    }
  }

  return childEnv;
}

export interface WorkerLaunchOptions {
  /** HTTP diagnostic routes must ONLY ever pass "dry_run". */
  mode: "dry_run";
  timeoutMs?: number;
  lockPath?: string;
  runnerPath?: string;
  parentEnv?: NodeJS.ProcessEnv;
}

export interface WorkerLaunchResult {
  ok: boolean;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  isolatedProcess: true;
  parentEnvMutated: false;
  secretsPassedInCliArgs: false;
  summary: {
    dryRun: boolean;
    liveAuthorizationStatus: string;
    fixtureSuite?: string;
    phase3dScope?: string | null;
    fixtureCount?: number;
    runsPerPair?: number;
    providerRuntimeAccess: {
      openaiKeyPresent: boolean;
      anthropicKeyPresent: boolean;
      geminiKeyPresent: boolean;
    };
    totals: {
      totalPlannedCalls: number;
      totalExecutedCalls: number;
      totalClinicallyScored?: number;
      totalBlockedOrUnavailable?: number;
      totalBudgetExceeded?: number;
      actualExpenditureInr: number;
    };
    budgetLedger: {
      authorizedCapInr: number;
      reservedConnectivityProbesInr: number;
      reservedCallsInr: number;
      totalProjectedInr: number;
      remainingHeadroomInr: number;
      costStatus: string;
    };
    spendAccounting: {
      spendBasis: string;
      estimatedSpendInr: number;
      reconciledProviderChargesInr: number | null;
    };
    permanentlySkippedProviders?: string[];
    permanentlySkippedModels?: string[];
    liveReportPath?: string | null;
    sectionShortlists?: Array<{
      section: string;
      label: string;
      executedCalls: number;
      clinicallyScored: number;
      blockedOrUnavailable: number;
      safetyDisqualifiedCount: number;
      actualInr: number;
      topShortlist: Array<{
        modelId: string;
        passRatePercent: number;
        avgLatencyMs: number;
        totalCostInr: number;
      }>;
    }>;
    enforceableLimits: Record<string, string>;
  } | null;
  errorSummary: string | null;
}

export interface LiveWorkerLaunchOptions {
  authorizationToken: string;
  authorizedBudgetInr: number;
  maxRetriesPerCall?: number;
  timeoutMs?: number;
  lockPath?: string;
  liveReportPath?: string;
  runStatePath?: string;
  outputDir?: string;
  reportPrefix?: string;
  runId?: string;
  targetedPhase3c4Rebenchmark?: boolean;
  runnerPath?: string;
  parentEnv?: NodeJS.ProcessEnv;
}

/**
 * Builds strict non-secret CLI arguments for the isolated benchmark worker.
 * Never includes API keys, tokens, or arbitrary caller-supplied strings.
 */
export function buildWorkerArgs(mode: "dry_run"): string[] {
  const args = ["--stdout-summary", "--no-write-reports", "--lock-managed-by-parent"];
  if (mode === "dry_run") {
    args.push("--mode=single_model");
  }
  return args;
}

/**
 * Builds strict non-secret CLI arguments for the one-shot authorized live benchmark worker.
 * Never includes API keys, user tokens, or unvalidated strings.
 */
export function buildLiveWorkerArgs(options: {
  authorizationToken: string;
  authorizedBudgetInr: number;
  maxAllowedCapInr?: number;
  maxRetriesPerCall?: number;
  outputDir?: string;
  reportPrefix?: string;
  runStatePath?: string;
  runId?: string;
  targetedPhase3c4Rebenchmark?: boolean;
}): string[] {
  const isValidToken =
    options.authorizationToken === AUTHORIZED_CONFIRM_TOKEN ||
    options.authorizationToken === PHASE3C5_CONFIRM_TOKEN;
  if (!isValidToken) {
    throw new Error("Invalid live benchmark authorization token.");
  }
  const effectiveCap = options.maxAllowedCapInr ?? AUTHORIZED_LIVE_CAP_INR;
  if (
    typeof options.authorizedBudgetInr !== "number" ||
    !Number.isFinite(options.authorizedBudgetInr) ||
    options.authorizedBudgetInr <= 0 ||
    options.authorizedBudgetInr > effectiveCap
  ) {
    throw new Error(
      `Authorized live benchmark budget must be a positive number <= ₹${effectiveCap}.`
    );
  }
  const retries = options.maxRetriesPerCall ?? 1;
  if (!Number.isInteger(retries) || retries < 0 || retries > 1) {
    throw new Error("Authorized live benchmark maxRetriesPerCall must be 0 or 1.");
  }
  const safePrefix = (options.reportPrefix || "phase3c3-live-report").replace(/[^a-zA-Z0-9_-]/g, "");
  const args = [
    "--live",
    `--confirm-live=${AUTHORIZED_CONFIRM_TOKEN}`,
    `--authorize-budget-inr=${options.authorizedBudgetInr}`,
    `--max-retries=${retries}`,
    "--mode=single_model",
    "--runs=1",
    `--report-prefix=${safePrefix}`,
    "--stdout-summary",
    "--lock-managed-by-parent",
  ];
  if (options.targetedPhase3c4Rebenchmark) {
    args.push("--targeted-phase3c4-rebenchmark");
  }
  if (options.runId) {
    const safeRunId = options.runId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
    if (safeRunId) {
      args.push(`--run-id=${safeRunId}`);
    }
  }
  if (options.outputDir) {
    args.push(`--output-dir=${options.outputDir}`);
  }
  if (options.runStatePath) {
    args.push(`--run-state-path=${options.runStatePath}`);
  }
  return args;
}

const SUMMARY_START = "<<<ERMATE_BENCHMARK_SUMMARY_JSON>>>";
const SUMMARY_END = "<<<END_ERMATE_BENCHMARK_SUMMARY_JSON>>>";

function parseSanitizedSummary(stdout: string): WorkerLaunchResult["summary"] {
  const startIdx = stdout.indexOf(SUMMARY_START);
  const endIdx = stdout.indexOf(SUMMARY_END);
  if (startIdx === -1 || endIdx <= startIdx) return null;
  const jsonStr = stdout.slice(startIdx + SUMMARY_START.length, endIdx).trim();
  try {
    const raw = JSON.parse(jsonStr);
    return {
      dryRun: Boolean(raw.dryRun),
      liveAuthorizationStatus: String(raw.liveAuthorizationStatus || "unknown"),
      ...(raw.fixtureSuite ? { fixtureSuite: String(raw.fixtureSuite) } : {}),
      ...(raw.phase3dScope !== undefined
        ? { phase3dScope: raw.phase3dScope ? String(raw.phase3dScope) : null }
        : {}),
      ...(raw.fixtureCount !== undefined ? { fixtureCount: Number(raw.fixtureCount || 0) } : {}),
      ...(raw.runsPerPair !== undefined ? { runsPerPair: Number(raw.runsPerPair || 1) } : {}),
      providerRuntimeAccess: {
        openaiKeyPresent: Boolean(raw.providerRuntimeAccess?.openaiKeyPresent),
        anthropicKeyPresent: Boolean(raw.providerRuntimeAccess?.anthropicKeyPresent),
        geminiKeyPresent: Boolean(raw.providerRuntimeAccess?.geminiKeyPresent),
      },
      totals: {
        totalPlannedCalls: Number(raw.totals?.totalPlannedCalls || 0),
        totalExecutedCalls: Number(raw.totals?.totalExecutedCalls || 0),
        ...(raw.totals?.totalClinicallyScored !== undefined
          ? { totalClinicallyScored: Number(raw.totals.totalClinicallyScored || 0) }
          : {}),
        ...(raw.totals?.totalBlockedOrUnavailable !== undefined
          ? { totalBlockedOrUnavailable: Number(raw.totals.totalBlockedOrUnavailable || 0) }
          : {}),
        ...(raw.totals?.totalBudgetExceeded !== undefined
          ? { totalBudgetExceeded: Number(raw.totals.totalBudgetExceeded || 0) }
          : {}),
        actualExpenditureInr: Number(raw.totals?.actualExpenditureInr || 0),
      },
      budgetLedger: {
        authorizedCapInr: Number(raw.budgetLedger?.authorizedCapInr || 0),
        reservedConnectivityProbesInr: Number(raw.budgetLedger?.reservedConnectivityProbesInr || 0),
        reservedCallsInr: Number(raw.budgetLedger?.reservedCallsInr || 0),
        totalProjectedInr: Number(raw.budgetLedger?.totalProjectedInr || 0),
        remainingHeadroomInr: Number(raw.budgetLedger?.remainingHeadroomInr || 0),
        costStatus: String(raw.budgetLedger?.costStatus || "estimated_price_table_not_reconciled"),
      },
      spendAccounting: {
        spendBasis: String(raw.spendAccounting?.spendBasis || "estimated_price_table"),
        estimatedSpendInr: Number(raw.spendAccounting?.estimatedSpendInr || 0),
        reconciledProviderChargesInr:
          raw.spendAccounting?.reconciledProviderChargesInr === null
            ? null
            : Number(raw.spendAccounting?.reconciledProviderChargesInr || 0),
      },
      ...(Array.isArray(raw.permanentlySkippedProviders)
        ? { permanentlySkippedProviders: raw.permanentlySkippedProviders.map(String) }
        : {}),
      ...(Array.isArray(raw.permanentlySkippedModels)
        ? { permanentlySkippedModels: raw.permanentlySkippedModels.map(String) }
        : {}),
      ...(raw.liveReportPath !== undefined
        ? { liveReportPath: raw.liveReportPath ? String(raw.liveReportPath) : null }
        : {}),
      ...(Array.isArray(raw.sectionShortlists) ? { sectionShortlists: raw.sectionShortlists } : {}),
      enforceableLimits:
        raw.enforceableLimits && typeof raw.enforceableLimits === "object"
          ? raw.enforceableLimits
          : {},
    };
  } catch {
    return null;
  }
}

async function runSpawnedWorker(params: {
  workerArgs: string[];
  childEnv: NodeJS.ProcessEnv;
  timeoutMs: number;
  maxCaptureBytes: number;
}): Promise<WorkerLaunchResult> {
  return new Promise<WorkerLaunchResult>((resolvePromise) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const child = spawn(process.execPath, params.workerArgs, {
      env: params.childEnv,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, params.timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < params.maxCaptureBytes) {
        stdout += chunk.toString("utf8");
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < params.maxCaptureBytes) {
        stderr += chunk.toString("utf8");
      }
    });

    child.on("error", () => {
      clearTimeout(timer);
      resolvePromise({
        ok: false,
        exitCode: null,
        signal: null,
        timedOut: false,
        isolatedProcess: true,
        parentEnvMutated: false,
        secretsPassedInCliArgs: false,
        summary: null,
        errorSummary: "Failed to spawn isolated benchmark worker process.",
      });
    });

    child.on("close", (exitCode, signal) => {
      clearTimeout(timer);
      const parsedSummary = parseSanitizedSummary(stdout);
      const ok = exitCode === 0 && !timedOut && parsedSummary !== null;
      resolvePromise({
        ok,
        exitCode,
        signal,
        timedOut,
        isolatedProcess: true,
        parentEnvMutated: false,
        secretsPassedInCliArgs: false,
        summary: parsedSummary,
        errorSummary: ok
          ? null
          : timedOut
            ? "Isolated benchmark worker timed out."
            : `Isolated benchmark worker exited with code ${exitCode ?? "null"}.`,
      });
    });
  });
}

export async function launchIsolatedBenchmarkWorker(
  options: WorkerLaunchOptions
): Promise<WorkerLaunchResult> {
  if (options.mode !== "dry_run") {
    throw new Error("Only dry_run mode is permitted via the isolated HTTP worker launcher.");
  }

  const lock = acquireBenchmarkLock("isolated_worker_dry_run", options.lockPath);
  const timeoutMs = Math.max(5_000, Math.min(120_000, options.timeoutMs ?? 45_000));
  const runnerPath = resolve(options.runnerPath || "clinical_ai_benchmark_runner.ts");
  const tsxCliPath = resolve("node_modules/tsx/dist/cli.mjs");
  const childEnv = buildIsolatedWorkerEnv(options.parentEnv || process.env);
  const workerArgs = [tsxCliPath, runnerPath, ...buildWorkerArgs(options.mode)];

  try {
    return await runSpawnedWorker({
      workerArgs,
      childEnv,
      timeoutMs,
      maxCaptureBytes: 128 * 1024,
    });
  } finally {
    lock.release();
  }
}

/**
 * Launches ONE explicitly authorized live benchmark run inside an isolated child process.
 * Enforces single-flight atomic locking, one-shot report existence guard, AND durable
 * pre-call run-state persistence so interrupted/crashed paid runs block automatic re-execution
 * even when no final report was written.
 */
export async function launchAuthorizedLiveBenchmarkWorker(
  options: LiveWorkerLaunchOptions
): Promise<WorkerLaunchResult> {
  const liveReportPath = resolve(options.liveReportPath || DEFAULT_LIVE_REPORT_PATH);
  const runStatePath = resolve(options.runStatePath || DEFAULT_LIVE_RUN_STATE_PATH);

  const cliArgs = buildLiveWorkerArgs({
    authorizationToken: options.authorizationToken,
    authorizedBudgetInr: options.authorizedBudgetInr,
    maxRetriesPerCall: options.maxRetriesPerCall,
    outputDir: options.outputDir,
    reportPrefix: options.reportPrefix,
    runStatePath,
  });

  if (existsSync(liveReportPath)) {
    throw new LiveBenchmarkAlreadyExecutedError(liveReportPath);
  }
  const priorState = readLiveRunState(runStatePath);
  if (priorState) {
    if (priorState.status === "completed") {
      throw new LiveBenchmarkAlreadyExecutedError(priorState.liveReportPath || liveReportPath);
    }
    throw new LiveBenchmarkInterruptedError(runStatePath, priorState);
  }

  const lock = acquireBenchmarkLock("isolated_worker_authorized_live", options.lockPath);
  try {
    if (existsSync(liveReportPath)) {
      throw new LiveBenchmarkAlreadyExecutedError(liveReportPath);
    }
    const recheckedState = readLiveRunState(runStatePath);
    if (recheckedState) {
      if (recheckedState.status === "completed") {
        throw new LiveBenchmarkAlreadyExecutedError(recheckedState.liveReportPath || liveReportPath);
      }
      throw new LiveBenchmarkInterruptedError(runStatePath, recheckedState);
    }

    const nowIso = new Date().toISOString();
    const initialRunState: LiveBenchmarkRunState = {
      runId: `live-${nowIso.replace(/[:.]/g, "-")}`,
      status: "in_progress",
      startedAt: nowIso,
      lastUpdatedAt: nowIso,
      pid: process.pid,
      authorizedBudgetInr: options.authorizedBudgetInr,
      liveReportPath,
      probesCompleted: 0,
      callsCompleted: 0,
      actualSpentInr: 0,
      remainingHeadroomInr: options.authorizedBudgetInr,
      lastEvent: "launcher_pre_spawn",
    };
    // Persist durable in_progress state BEFORE spawning worker so any mid-run crash blocks auto re-run
    writeLiveRunStateAtomic(runStatePath, initialRunState);

    const timeoutMs = Math.max(10_000, Math.min(900_000, options.timeoutMs ?? 600_000));
    const runnerPath = resolve(options.runnerPath || "clinical_ai_benchmark_runner.ts");
    const tsxCliPath = resolve("node_modules/tsx/dist/cli.mjs");
    const childEnv = buildIsolatedWorkerEnv(options.parentEnv || process.env);
    const workerArgs = [tsxCliPath, runnerPath, ...cliArgs];

    const result = await runSpawnedWorker({
      workerArgs,
      childEnv,
      timeoutMs,
      maxCaptureBytes: 256 * 1024,
    });

    const latestState = readLiveRunState(runStatePath) || initialRunState;
    if (!result.ok && latestState.status !== "completed") {
      writeLiveRunStateAtomic(runStatePath, {
        ...latestState,
        status: "interrupted",
        lastUpdatedAt: new Date().toISOString(),
        lastEvent: result.timedOut ? "worker_timed_out" : `worker_exited_${result.exitCode ?? "null"}`,
      });
    } else if (result.ok && latestState.status !== "completed") {
      writeLiveRunStateAtomic(runStatePath, {
        ...latestState,
        status: "completed",
        lastUpdatedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        actualSpentInr: result.summary?.spendAccounting?.estimatedSpendInr ?? latestState.actualSpentInr,
        lastEvent: "worker_completed",
      });
    }

    return result;
  } finally {
    lock.release();
  }
}

export interface Phase3c5BackgroundStartOptions {
  authorizationToken: string;
  authorizedBudgetInr: number;
  maxRetriesPerCall?: number;
  timeoutMs?: number;
  lockPath?: string;
  liveReportPath?: string;
  runStatePath?: string;
  outputDir?: string;
  runnerPath?: string;
  parentEnv?: NodeJS.ProcessEnv;
}

export interface Phase3c5BackgroundStartResult {
  started: true;
  runId: string;
  authorizedBudgetInr: number;
  plannedCalls: 39;
  liveReportPath: string;
  runStatePath: string;
  childPid: number | null;
  isolatedProcess: true;
  parentEnvMutated: false;
  secretsPassedInCliArgs: false;
}

/**
 * Starts ONE explicitly authorized Phase 3C.5 targeted live benchmark (39 evaluations, ₹280 cap)
 * in an isolated child process and returns immediately (HTTP 202 friendly) so browser disconnects
 * or proxy timeouts NEVER trigger retries or duplicate execution.
 *
 * Uses distinct Phase 3C.5 runId, report path, and durable run-state path — NEVER resets or
 * bypasses Phase 3C.3 execution protection (`phase3c3-live-report.json` / `phase3c-run-state.json`).
 */
export function startAuthorizedPhase3c5LiveBenchmarkBackground(
  options: Phase3c5BackgroundStartOptions
): Phase3c5BackgroundStartResult {
  if (options.authorizationToken !== PHASE3C5_CONFIRM_TOKEN) {
    throw new Error("Invalid Phase 3C.5 live benchmark authorization token.");
  }
  if (options.authorizedBudgetInr !== PHASE3C5_AUTHORIZED_LIVE_CAP_INR) {
    throw new Error(
      `Phase 3C.5 authorized budget must equal exactly ₹${PHASE3C5_AUTHORIZED_LIVE_CAP_INR}.`
    );
  }

  const liveReportPath = resolve(options.liveReportPath || PHASE3C5_LIVE_REPORT_PATH);
  const runStatePath = resolve(options.runStatePath || PHASE3C5_LIVE_RUN_STATE_PATH);

  // Guard: never allow Phase 3C.5 to touch or overwrite Phase 3C.3 historical artifacts
  if (
    liveReportPath === DEFAULT_LIVE_REPORT_PATH ||
    runStatePath === DEFAULT_LIVE_RUN_STATE_PATH
  ) {
    throw new Error("REFUSED: Phase 3C.5 must use distinct report and run-state paths separate from Phase 3C.3.");
  }

  if (existsSync(liveReportPath)) {
    throw new LiveBenchmarkAlreadyExecutedError(liveReportPath);
  }
  const priorState = readLiveRunState(runStatePath);
  if (priorState) {
    if (priorState.status === "completed") {
      throw new LiveBenchmarkAlreadyExecutedError(priorState.liveReportPath || liveReportPath);
    }
    throw new LiveBenchmarkInterruptedError(runStatePath, priorState);
  }

  const nowIso = new Date().toISOString();
  const runId = `phase3c5-targeted-live-${nowIso.replace(/[:.]/g, "-")}`;
  const cliArgs = buildLiveWorkerArgs({
    authorizationToken: options.authorizationToken,
    authorizedBudgetInr: options.authorizedBudgetInr,
    maxAllowedCapInr: PHASE3C5_AUTHORIZED_LIVE_CAP_INR,
    maxRetriesPerCall: options.maxRetriesPerCall ?? 1,
    outputDir: options.outputDir || dirname(liveReportPath),
    reportPrefix: PHASE3C5_REPORT_PREFIX,
    runStatePath,
    runId,
    targetedPhase3c4Rebenchmark: true,
  });

  const lock = acquireBenchmarkLock("isolated_worker_phase3c5_live", options.lockPath);
  let handedOffToChild = false;
  try {
    if (existsSync(liveReportPath)) {
      throw new LiveBenchmarkAlreadyExecutedError(liveReportPath);
    }
    const recheckedState = readLiveRunState(runStatePath);
    if (recheckedState) {
      if (recheckedState.status === "completed") {
        throw new LiveBenchmarkAlreadyExecutedError(recheckedState.liveReportPath || liveReportPath);
      }
      throw new LiveBenchmarkInterruptedError(runStatePath, recheckedState);
    }

    const initialRunState: LiveBenchmarkRunState = {
      runId,
      status: "in_progress",
      startedAt: nowIso,
      lastUpdatedAt: nowIso,
      pid: process.pid,
      authorizedBudgetInr: options.authorizedBudgetInr,
      liveReportPath,
      probesCompleted: 0,
      callsCompleted: 0,
      actualSpentInr: 0,
      remainingHeadroomInr: options.authorizedBudgetInr,
      lastEvent: "phase3c5_launcher_pre_spawn",
    };
    writeLiveRunStateAtomic(runStatePath, initialRunState);

    const timeoutMs = Math.max(15_000, Math.min(1_200_000, options.timeoutMs ?? 900_000));
    const runnerPath = resolve(options.runnerPath || "clinical_ai_benchmark_runner.ts");
    const tsxCliPath = resolve("node_modules/tsx/dist/cli.mjs");
    const childEnv = buildIsolatedWorkerEnv(options.parentEnv || process.env);
    const workerArgs = [tsxCliPath, runnerPath, ...cliArgs];

    const child = spawn(process.execPath, workerArgs, {
      env: childEnv,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    handedOffToChild = true;

    let stdout = "";
    const maxCaptureBytes = 256 * 1024;
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore kill error
      }
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < maxCaptureBytes) {
        stdout += chunk.toString("utf8");
      }
    });
    // Drain stderr so child never blocks on a full pipe buffer (never logged raw)
    child.stderr.on("data", () => {});

    const finalize = (exitCode: number | null, errEvent?: string) => {
      clearTimeout(timer);
      try {
        const parsedSummary = parseSanitizedSummary(stdout);
        const ok = !errEvent && exitCode === 0 && !timedOut && parsedSummary !== null;
        const latest = readLiveRunState(runStatePath) || initialRunState;
        if (!ok && latest.status !== "completed") {
          writeLiveRunStateAtomic(runStatePath, {
            ...latest,
            status: "interrupted",
            lastUpdatedAt: new Date().toISOString(),
            lastEvent:
              errEvent ||
              (timedOut ? "phase3c5_worker_timed_out" : `phase3c5_worker_exited_${exitCode ?? "null"}`),
          });
        } else if (ok && latest.status !== "completed") {
          writeLiveRunStateAtomic(runStatePath, {
            ...latest,
            status: "completed",
            lastUpdatedAt: new Date().toISOString(),
            completedAt: new Date().toISOString(),
            actualSpentInr: parsedSummary?.spendAccounting?.estimatedSpendInr ?? latest.actualSpentInr,
            lastEvent: "phase3c5_worker_completed",
          });
        }
      } finally {
        lock.release();
      }
    };

    child.on("error", () => finalize(null, "phase3c5_worker_spawn_error"));
    child.on("close", (code) => finalize(code));

    return {
      started: true,
      runId,
      authorizedBudgetInr: options.authorizedBudgetInr,
      plannedCalls: 39,
      liveReportPath,
      runStatePath,
      childPid: typeof child.pid === "number" ? child.pid : null,
      isolatedProcess: true,
      parentEnvMutated: false,
      secretsPassedInCliArgs: false,
    };
  } finally {
    if (!handedOffToChild) {
      lock.release();
    }
  }
}

export function readPhase3c5LiveStatus(options: {
  liveReportPath?: string;
  runStatePath?: string;
  lockPath?: string;
} = {}): {
  runState: LiveBenchmarkRunState | null;
  reportExists: boolean;
  lockActive: boolean;
  sanitizedReportSummary: {
    runId?: string;
    generatedAt?: string;
    totals?: any;
    spendAccounting?: any;
    budgetLedgerSummary?: any;
    connectivityProbesCount?: number;
    sectionSummary?: any[];
  } | null;
} {
  const liveReportPath = resolve(options.liveReportPath || PHASE3C5_LIVE_REPORT_PATH);
  const runStatePath = resolve(options.runStatePath || PHASE3C5_LIVE_RUN_STATE_PATH);
  const lockPath = options.lockPath || DEFAULT_BENCHMARK_LOCK_PATH;
  const runState = readLiveRunState(runStatePath);
  const reportExists = existsSync(liveReportPath);
  const lockActive = existsSync(lockPath);
  let sanitizedReportSummary: any = null;
  if (reportExists) {
    try {
      const rep = JSON.parse(readFileSync(liveReportPath, "utf8"));
      sanitizedReportSummary = {
        runId: rep?.config?.runId,
        generatedAt: rep?.generatedAt,
        totals: rep?.totals,
        spendAccounting: rep?.spendAccounting,
        budgetLedgerSummary: {
          authorizedCapInr: rep?.budgetLedger?.authorizedCapInr,
          reservedConnectivityProbesInr: rep?.budgetLedger?.reservedConnectivityProbesInr,
          actualSpentInr: rep?.budgetLedger?.actualSpentInr,
          remainingHeadroomInr: rep?.budgetLedger?.remainingHeadroomInr,
        },
        connectivityProbesCount: Array.isArray(rep?.connectivityProbes) ? rep.connectivityProbes.length : 0,
        sectionSummary: Array.isArray(rep?.sectionSummary)
          ? rep.sectionSummary.map((s: any) => ({
              section: s.section,
              label: s.label,
              plannedCalls: s.plannedCalls,
              executedCalls: s.executedCalls,
              clinicallyScored: s.clinicallyScored,
              blockedOrUnavailable: s.blockedOrUnavailable,
              safetyDisqualifiedCount: s.safetyDisqualifiedCount,
              actualInr: s.actualInr,
              failureCategoryCounts: s.failureCategoryCounts,
            }))
          : [],
      };
    } catch {
      sanitizedReportSummary = null;
    }
  }
  return { runState, reportExists, lockActive, sanitizedReportSummary };
}

export interface Phase3dWorkerArgsOptions {
  mode: "dry_run" | "live";
  option?: Phase3dOptionId;
  scope?: Phase3dScope;
  runsPerPair?: 1 | 3;
  maxRetriesPerCall?: 0 | 1;
  authorizedBudgetInr?: number;
  authorizationToken?: string;
  writeReports?: boolean;
  outputDir?: string;
  reportPrefix?: string;
  runStatePath?: string;
  runId?: string;
}

/**
 * Builds strict non-secret CLI arguments for Phase 3D isolated worker execution.
 * Always pins `--suite=phase3d` and NEVER permits legacy Phase 3C targeted flags or secrets.
 */
export function buildPhase3dWorkerArgs(options: Phase3dWorkerArgsOptions): string[] {
  const profile: Phase3dOptionProfile | null = options.option
    ? PHASE3D_OPTION_PROFILES[options.option] || null
    : null;
  if (options.option && !profile) {
    throw new Error(`Invalid Phase 3D option "${options.option}". Expected A, B, or C.`);
  }

  const scope: Phase3dScope = options.scope || profile?.scope || "full_three_provider";
  if (scope !== "full_three_provider" && scope !== "openai_anthropic_contingency") {
    throw new Error(`Invalid Phase 3D scope "${scope}".`);
  }

  const runsPerPair = options.runsPerPair ?? profile?.runsPerPair ?? 1;
  if (runsPerPair !== 1 && runsPerPair !== 3) {
    throw new Error("Phase 3D runsPerPair must be 1 or 3.");
  }

  const maxRetries = options.maxRetriesPerCall ?? 1;
  if (!Number.isInteger(maxRetries) || (maxRetries !== 0 && maxRetries !== 1)) {
    throw new Error("Phase 3D maxRetriesPerCall must be 0 or 1.");
  }

  const args = [
    "--suite=phase3d",
    `--phase3d-scope=${scope}`,
    `--runs=${runsPerPair}`,
    `--max-retries=${maxRetries}`,
    "--mode=single_model",
    "--stdout-summary",
    "--lock-managed-by-parent",
  ];

  if (options.mode === "dry_run") {
    const budgetCap = options.authorizedBudgetInr ?? profile?.proposedCapInr ?? 450;
    if (typeof budgetCap !== "number" || !Number.isFinite(budgetCap) || budgetCap <= 0) {
      throw new Error("Phase 3D dry-run budget cap must be a positive number.");
    }
    args.push(`--authorize-budget-inr=${budgetCap}`);
    if (!options.writeReports) {
      args.push("--no-write-reports");
    } else if (options.reportPrefix) {
      const safePrefix = options.reportPrefix.replace(/[^a-zA-Z0-9_-]/g, "");
      if (safePrefix) args.push(`--report-prefix=${safePrefix}`);
    }
    if (options.outputDir) {
      args.push(`--output-dir=${options.outputDir}`);
    }
    if (options.runId) {
      const safeRunId = options.runId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
      if (safeRunId) args.push(`--run-id=${safeRunId}`);
    }
    return args;
  }

  // Live mode strict validation
  if (!profile) {
    throw new Error("Phase 3D live execution requires an explicit option profile (A, B, or C).");
  }
  if (options.authorizationToken !== PHASE3D_CONFIRM_TOKEN) {
    throw new Error("Invalid Phase 3D live benchmark authorization token.");
  }
  if (scope !== profile.scope || runsPerPair !== profile.runsPerPair) {
    throw new Error("Phase 3D live execution scope/runs must match the authorized option profile.");
  }
  if (options.authorizedBudgetInr !== profile.proposedCapInr) {
    throw new Error(
      `Phase 3D Option ${profile.option} authorized budget must equal exactly ₹${profile.proposedCapInr}.`
    );
  }

  const safePrefix = (options.reportPrefix || PHASE3D_LIVE_REPORT_PREFIX).replace(
    /[^a-zA-Z0-9_-]/g,
    ""
  );
  args.push(
    "--live",
    `--confirm-live=${AUTHORIZED_CONFIRM_TOKEN}`,
    `--authorize-budget-inr=${profile.proposedCapInr}`,
    `--report-prefix=${safePrefix || PHASE3D_LIVE_REPORT_PREFIX}`
  );
  if (options.runId) {
    const safeRunId = options.runId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
    if (safeRunId) args.push(`--run-id=${safeRunId}`);
  }
  if (options.outputDir) {
    args.push(`--output-dir=${options.outputDir}`);
  }
  if (options.runStatePath) {
    args.push(`--run-state-path=${options.runStatePath}`);
  }
  return args;
}

export interface Phase3dDryRunWorkerOptions {
  option?: Phase3dOptionId;
  scope?: Phase3dScope;
  runsPerPair?: 1 | 3;
  maxRetriesPerCall?: 0 | 1;
  authorizedBudgetInr?: number;
  writeReports?: boolean;
  outputDir?: string;
  reportPrefix?: string;
  runId?: string;
  timeoutMs?: number;
  lockPath?: string;
  runnerPath?: string;
  parentEnv?: NodeJS.ProcessEnv;
}

/**
 * Launches `clinical_ai_benchmark_runner.ts` in Phase 3D dry-run mode inside an isolated child process.
 * Zero paid calls; never mutates parent env or global telemetry sink.
 */
export async function launchPhase3dDryRunWorker(
  options: Phase3dDryRunWorkerOptions = {}
): Promise<WorkerLaunchResult> {
  const lockPath = options.lockPath || PHASE3D_LOCK_PATH;
  if (lockPath !== DEFAULT_BENCHMARK_LOCK_PATH && existsSync(DEFAULT_BENCHMARK_LOCK_PATH)) {
    throw new BenchmarkAlreadyRunningError({ mode: "phase3c_lock_active" });
  }

  const lock = acquireBenchmarkLock("isolated_worker_phase3d_dry_run", lockPath);
  const timeoutMs = Math.max(5_000, Math.min(120_000, options.timeoutMs ?? 60_000));
  const runnerPath = resolve(options.runnerPath || "clinical_ai_benchmark_runner.ts");
  const tsxCliPath = resolve("node_modules/tsx/dist/cli.mjs");
  const childEnv = buildIsolatedWorkerEnv(options.parentEnv || process.env);
  const cliArgs = buildPhase3dWorkerArgs({
    mode: "dry_run",
    option: options.option ?? "C",
    scope: options.scope,
    runsPerPair: options.runsPerPair,
    maxRetriesPerCall: options.maxRetriesPerCall ?? 1,
    authorizedBudgetInr: options.authorizedBudgetInr,
    writeReports: options.writeReports ?? false,
    outputDir: options.outputDir,
    reportPrefix: options.reportPrefix,
    runId: options.runId,
  });
  const workerArgs = [tsxCliPath, runnerPath, ...cliArgs];

  try {
    return await runSpawnedWorker({
      workerArgs,
      childEnv,
      timeoutMs,
      maxCaptureBytes: 256 * 1024,
    });
  } finally {
    lock.release();
  }
}

export interface Phase3dLiveBackgroundStartOptions {
  option: Phase3dOptionId;
  authorizationToken: string;
  authorizedBudgetInr: number;
  maxRetriesPerCall?: 0 | 1;
  timeoutMs?: number;
  lockPath?: string;
  liveReportPath?: string;
  runStatePath?: string;
  outputDir?: string;
  runnerPath?: string;
  parentEnv?: NodeJS.ProcessEnv;
}

export interface Phase3dLiveBackgroundStartResult {
  started: true;
  option: Phase3dOptionId;
  scope: Phase3dScope;
  runsPerPair: 1 | 3;
  runId: string;
  authorizedBudgetInr: number;
  plannedCalls: number;
  liveReportPath: string;
  runStatePath: string;
  childPid: number | null;
  isolatedProcess: true;
  parentEnvMutated: false;
  secretsPassedInCliArgs: false;
}

/**
 * Starts ONE explicitly authorized Phase 3D live repeatability benchmark in an isolated child process.
 * Uses distinct Phase 3D lockfile, runId, report path, and durable run-state file so Phase 3C.3
 * and Phase 3C.5 historical artifacts and protections are NEVER modified or bypassed.
 */
export function startAuthorizedPhase3dLiveBenchmarkBackground(
  options: Phase3dLiveBackgroundStartOptions
): Phase3dLiveBackgroundStartResult {
  const profile = PHASE3D_OPTION_PROFILES[options.option];
  if (!profile) {
    throw new Error(`Invalid Phase 3D option "${options.option}". Expected A, B, or C.`);
  }
  if (options.authorizationToken !== PHASE3D_CONFIRM_TOKEN) {
    throw new Error("Invalid Phase 3D live benchmark authorization token.");
  }
  if (options.authorizedBudgetInr !== profile.proposedCapInr) {
    throw new Error(
      `Phase 3D Option ${profile.option} authorized budget must equal exactly ₹${profile.proposedCapInr}.`
    );
  }

  const liveReportPath = resolve(options.liveReportPath || PHASE3D_LIVE_REPORT_PATH);
  const runStatePath = resolve(options.runStatePath || PHASE3D_LIVE_RUN_STATE_PATH);
  const lockPath = options.lockPath || PHASE3D_LOCK_PATH;

  // Hard guard: never touch or overwrite Phase 3C.3 or Phase 3C.5 historical artifacts
  const protectedPaths = new Set([
    DEFAULT_LIVE_REPORT_PATH,
    DEFAULT_LIVE_RUN_STATE_PATH,
    PHASE3C5_LIVE_REPORT_PATH,
    PHASE3C5_LIVE_RUN_STATE_PATH,
  ]);
  if (protectedPaths.has(liveReportPath) || protectedPaths.has(runStatePath)) {
    throw new Error(
      "REFUSED: Phase 3D must use distinct report and run-state paths separate from Phase 3C.3 and Phase 3C.5."
    );
  }

  if (lockPath !== DEFAULT_BENCHMARK_LOCK_PATH && existsSync(DEFAULT_BENCHMARK_LOCK_PATH)) {
    throw new BenchmarkAlreadyRunningError({ mode: "phase3c_lock_active" });
  }
  if (existsSync(liveReportPath)) {
    throw new LiveBenchmarkAlreadyExecutedError(liveReportPath);
  }
  const priorState = readLiveRunState(runStatePath);
  if (priorState) {
    if (priorState.status === "completed") {
      throw new LiveBenchmarkAlreadyExecutedError(priorState.liveReportPath || liveReportPath);
    }
    throw new LiveBenchmarkInterruptedError(runStatePath, priorState);
  }

  const nowIso = new Date().toISOString();
  const runId = `phase3d1-option-${profile.option.toLowerCase()}-live-${nowIso.replace(/[:.]/g, "-")}`;
  const cliArgs = buildPhase3dWorkerArgs({
    mode: "live",
    option: profile.option,
    scope: profile.scope,
    runsPerPair: profile.runsPerPair,
    maxRetriesPerCall: options.maxRetriesPerCall ?? 1,
    authorizationToken: options.authorizationToken,
    authorizedBudgetInr: options.authorizedBudgetInr,
    outputDir: options.outputDir || dirname(liveReportPath),
    reportPrefix: PHASE3D_LIVE_REPORT_PREFIX,
    runStatePath,
    runId,
  });

  const lock = acquireBenchmarkLock(`isolated_worker_phase3d_option_${profile.option}_live`, lockPath);
  let handedOffToChild = false;
  try {
    if (existsSync(liveReportPath)) {
      throw new LiveBenchmarkAlreadyExecutedError(liveReportPath);
    }
    const recheckedState = readLiveRunState(runStatePath);
    if (recheckedState) {
      if (recheckedState.status === "completed") {
        throw new LiveBenchmarkAlreadyExecutedError(recheckedState.liveReportPath || liveReportPath);
      }
      throw new LiveBenchmarkInterruptedError(runStatePath, recheckedState);
    }

    const initialRunState: LiveBenchmarkRunState = {
      runId,
      status: "in_progress",
      startedAt: nowIso,
      lastUpdatedAt: nowIso,
      pid: process.pid,
      authorizedBudgetInr: options.authorizedBudgetInr,
      liveReportPath,
      probesCompleted: 0,
      callsCompleted: 0,
      actualSpentInr: 0,
      remainingHeadroomInr: options.authorizedBudgetInr,
      lastEvent: `phase3d_option_${profile.option}_launcher_pre_spawn`,
    };
    writeLiveRunStateAtomic(runStatePath, initialRunState);

    const timeoutMs = Math.max(15_000, Math.min(2_400_000, options.timeoutMs ?? 1_800_000));
    const runnerPath = resolve(options.runnerPath || "clinical_ai_benchmark_runner.ts");
    const tsxCliPath = resolve("node_modules/tsx/dist/cli.mjs");
    const childEnv = buildIsolatedWorkerEnv(options.parentEnv || process.env);
    const workerArgs = [tsxCliPath, runnerPath, ...cliArgs];

    const child = spawn(process.execPath, workerArgs, {
      env: childEnv,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    handedOffToChild = true;

    let stdout = "";
    const maxCaptureBytes = 256 * 1024;
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore kill error
      }
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < maxCaptureBytes) {
        stdout += chunk.toString("utf8");
      }
    });
    child.stderr.on("data", () => {});

    const finalize = (exitCode: number | null, errEvent?: string) => {
      clearTimeout(timer);
      try {
        const parsedSummary = parseSanitizedSummary(stdout);
        const ok = !errEvent && exitCode === 0 && !timedOut && parsedSummary !== null;
        const latest = readLiveRunState(runStatePath) || initialRunState;
        if (!ok && latest.status !== "completed") {
          writeLiveRunStateAtomic(runStatePath, {
            ...latest,
            status: "interrupted",
            lastUpdatedAt: new Date().toISOString(),
            lastEvent:
              errEvent ||
              (timedOut ? "phase3d_worker_timed_out" : `phase3d_worker_exited_${exitCode ?? "null"}`),
          });
        } else if (ok && latest.status !== "completed") {
          writeLiveRunStateAtomic(runStatePath, {
            ...latest,
            status: "completed",
            lastUpdatedAt: new Date().toISOString(),
            completedAt: new Date().toISOString(),
            actualSpentInr: parsedSummary?.spendAccounting?.estimatedSpendInr ?? latest.actualSpentInr,
            lastEvent: "phase3d_worker_completed",
          });
        }
      } finally {
        lock.release();
      }
    };

    child.on("error", () => finalize(null, "phase3d_worker_spawn_error"));
    child.on("close", (code) => finalize(code));

    return {
      started: true,
      option: profile.option,
      scope: profile.scope,
      runsPerPair: profile.runsPerPair,
      runId,
      authorizedBudgetInr: options.authorizedBudgetInr,
      plannedCalls: profile.expectedBaseCalls,
      liveReportPath,
      runStatePath,
      childPid: typeof child.pid === "number" ? child.pid : null,
      isolatedProcess: true,
      parentEnvMutated: false,
      secretsPassedInCliArgs: false,
    };
  } finally {
    if (!handedOffToChild) {
      lock.release();
    }
  }
}

function summarizeSanitizedPhase3dReport(reportPath: string): {
  runId?: string;
  generatedAt?: string;
  dryRun?: boolean;
  fixtureSuite?: string;
  phase3dScope?: string | null;
  fixtureCount?: number;
  runsPerPair?: number;
  totals?: any;
  spendAccounting?: any;
  budgetLedgerSummary?: any;
  budgetScenarios?: any;
  connectivityProbesCount?: number;
  sectionSummary?: any[];
} | null {
  if (!existsSync(reportPath)) return null;
  try {
    const rep = JSON.parse(readFileSync(reportPath, "utf8"));
    return {
      runId: rep?.config?.runId,
      generatedAt: rep?.generatedAt,
      dryRun: Boolean(rep?.config?.dryRun),
      fixtureSuite: rep?.config?.fixtureSuite,
      phase3dScope: rep?.config?.phase3dScope ?? null,
      fixtureCount: rep?.config?.fixtureCount,
      runsPerPair: rep?.config?.runsPerPair,
      totals: rep?.totals,
      spendAccounting: rep?.spendAccounting,
      budgetLedgerSummary: {
        authorizedCapInr: rep?.budgetLedger?.authorizedCapInr,
        reservedConnectivityProbesInr: rep?.budgetLedger?.reservedConnectivityProbesInr,
        reservedCallsInr: rep?.budgetLedger?.reservedCallsInr,
        totalProjectedInr: rep?.budgetLedger?.totalProjectedInr,
        actualSpentInr: rep?.budgetLedger?.actualSpentInr,
        remainingHeadroomInr: rep?.budgetLedger?.remainingHeadroomInr,
      },
      budgetScenarios: rep?.budgetScenarios,
      connectivityProbesCount: Array.isArray(rep?.connectivityProbes)
        ? rep.connectivityProbes.length
        : 0,
      sectionSummary: Array.isArray(rep?.sectionSummary)
        ? rep.sectionSummary.map((s: any) => ({
            section: s.section,
            label: s.label,
            plannedCalls: s.plannedCalls,
            executedCalls: s.executedCalls,
            clinicallyScored: s.clinicallyScored,
            blockedOrUnavailable: s.blockedOrUnavailable,
            safetyDisqualifiedCount: s.safetyDisqualifiedCount,
            actualInr: s.actualInr,
            maxProjectedInr: s.maxProjectedInr,
            failureCategoryCounts: s.failureCategoryCounts,
          }))
        : [],
    };
  } catch {
    return null;
  }
}

function isUsableRuntimeKey(value: string | undefined): boolean {
  const trimmed = String(value || "").trim();
  if (!trimmed) return false;
  if (/^MY_.*_KEY$/i.test(trimmed)) return false;
  if (trimmed === "undefined" || trimmed === "null") return false;
  return true;
}

export function readPhase3dStatus(options: {
  dryRunReportPath?: string;
  liveReportPath?: string;
  runStatePath?: string;
  lockPath?: string;
  env?: NodeJS.ProcessEnv;
} = {}) {
  const env = options.env || process.env;
  const dryRunReportPath = resolve(options.dryRunReportPath || PHASE3D_DRY_RUN_REPORT_PATH);
  const liveReportPath = resolve(options.liveReportPath || PHASE3D_LIVE_REPORT_PATH);
  const runStatePath = resolve(options.runStatePath || PHASE3D_LIVE_RUN_STATE_PATH);
  const lockPath = options.lockPath || PHASE3D_LOCK_PATH;

  const runState = readLiveRunState(runStatePath);
  const dryRunReportExists = existsSync(dryRunReportPath);
  const liveReportExists = existsSync(liveReportPath);
  const lockActive = existsSync(lockPath) || existsSync(DEFAULT_BENCHMARK_LOCK_PATH);

  const workerEnvPreview = buildIsolatedWorkerEnv(env);
  const geminiProxyVarsPresent = Boolean(
    workerEnvPreview.HTTPS_PROXY ||
      workerEnvPreview.https_proxy ||
      workerEnvPreview.HTTP_PROXY ||
      workerEnvPreview.http_proxy ||
      workerEnvPreview.NODE_USE_ENV_PROXY ||
      workerEnvPreview.GOOGLE_GEMINI_BASE_URL
  );

  const phase3d1Completed = liveReportExists || runState?.status === "completed";
  const phase3d1AuthorizedLiveAvailable =
    !phase3d1Completed &&
    runState?.status !== "in_progress" &&
    runState?.status !== "interrupted" &&
    !lockActive;

  return {
    liveExecutionEnabled: env.ENABLE_PHASE3D_LIVE_BENCHMARK === "true",
    phase3d1AuthorizedOption: PHASE3D1_AUTHORIZED_OPTION,
    phase3d1AuthorizedCapInr: PHASE3D1_AUTHORIZED_CAP_INR,
    phase3d1Completed,
    phase3d1AuthorizedLiveAvailable,
    optionProfiles: PHASE3D_OPTION_PROFILES,
    excludedModelTasks: PHASE3D_EXCLUDED_MODEL_TASKS,
    runtimeReadiness: {
      openaiKeyPresent: isUsableRuntimeKey(workerEnvPreview.OPENAI_API_KEY),
      anthropicKeyPresent: isUsableRuntimeKey(workerEnvPreview.ANTHROPIC_API_KEY),
      geminiKeyPresent: isUsableRuntimeKey(workerEnvPreview.GEMINI_API_KEY),
      geminiProxyVarsPresent,
      geminiProxyAlignedWithProduction: true,
    },
    lockActive,
    runState,
    dryRunReportExists,
    dryRunReportSummary: summarizeSanitizedPhase3dReport(dryRunReportPath),
    liveReportExists,
    liveReportSummary: summarizeSanitizedPhase3dReport(liveReportPath),
  };
}

export const BENCHMARK_SUMMARY_MARKERS = {
  start: SUMMARY_START,
  end: SUMMARY_END,
} as const;
