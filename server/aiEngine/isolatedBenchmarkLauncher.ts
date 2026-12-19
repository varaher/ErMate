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
import { closeSync, existsSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const DEFAULT_BENCHMARK_LOCK_PATH = join(tmpdir(), "ermate-phase3c-benchmark.lock");
export const AUTHORIZED_LIVE_CAP_INR = 325;
export const DEFAULT_LIVE_REPORT_PATH = resolve("benchmark-results/phase3c3-live-report.json");
export const AUTHORIZED_CONFIRM_TOKEN = "DR_NEERAJ_AUTHORIZED";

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

export class LiveBenchmarkAlreadyExecutedError extends Error {
  readonly code = "LIVE_BENCHMARK_ALREADY_EXECUTED";
  readonly reportPath: string;

  constructor(reportPath: string) {
    super("The authorized one-shot Phase 3C.3 live benchmark report already exists. Duplicate paid runs are blocked.");
    this.name = "LiveBenchmarkAlreadyExecutedError";
    this.reportPath = reportPath;
  }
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
  outputDir?: string;
  reportPrefix?: string;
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
  maxRetriesPerCall?: number;
  outputDir?: string;
  reportPrefix?: string;
}): string[] {
  if (options.authorizationToken !== AUTHORIZED_CONFIRM_TOKEN) {
    throw new Error("Invalid live benchmark authorization token.");
  }
  if (
    typeof options.authorizedBudgetInr !== "number" ||
    !Number.isFinite(options.authorizedBudgetInr) ||
    options.authorizedBudgetInr <= 0 ||
    options.authorizedBudgetInr > AUTHORIZED_LIVE_CAP_INR
  ) {
    throw new Error(
      `Authorized live benchmark budget must be a positive number <= ₹${AUTHORIZED_LIVE_CAP_INR}.`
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
  if (options.outputDir) {
    args.push(`--output-dir=${options.outputDir}`);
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
 * Enforces single-flight atomic locking AND one-shot report existence guard.
 */
export async function launchAuthorizedLiveBenchmarkWorker(
  options: LiveWorkerLaunchOptions
): Promise<WorkerLaunchResult> {
  const cliArgs = buildLiveWorkerArgs({
    authorizationToken: options.authorizationToken,
    authorizedBudgetInr: options.authorizedBudgetInr,
    maxRetriesPerCall: options.maxRetriesPerCall,
    outputDir: options.outputDir,
    reportPrefix: options.reportPrefix,
  });

  const liveReportPath = resolve(options.liveReportPath || DEFAULT_LIVE_REPORT_PATH);
  if (existsSync(liveReportPath)) {
    throw new LiveBenchmarkAlreadyExecutedError(liveReportPath);
  }

  const lock = acquireBenchmarkLock("isolated_worker_authorized_live", options.lockPath);
  try {
    if (existsSync(liveReportPath)) {
      throw new LiveBenchmarkAlreadyExecutedError(liveReportPath);
    }
    const timeoutMs = Math.max(10_000, Math.min(900_000, options.timeoutMs ?? 600_000));
    const runnerPath = resolve(options.runnerPath || "clinical_ai_benchmark_runner.ts");
    const tsxCliPath = resolve("node_modules/tsx/dist/cli.mjs");
    const childEnv = buildIsolatedWorkerEnv(options.parentEnv || process.env);
    const workerArgs = [tsxCliPath, runnerPath, ...cliArgs];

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

export const BENCHMARK_SUMMARY_MARKERS = {
  start: SUMMARY_START,
  end: SUMMARY_END,
} as const;
