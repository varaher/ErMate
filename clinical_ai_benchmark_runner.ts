/**
 * clinical_ai_benchmark_runner.ts
 *
 * ErMate Phase 3A — Isolated Live Clinical AI Benchmark Runner.
 *
 * Strict isolation guarantees:
 *  - Forces AI_BENCHMARK_ISOLATED=true and installs a local in-memory telemetry sink
 *    via setAiUsageSinkForTests() — ZERO production Firestore writes, ZERO credit deductions,
 *    ZERO production aiUsageEvents/aiUsageDaily rows.
 *  - Defaults to dryRun=true. Live API calls are refused unless ALL THREE flags are explicitly set:
 *      --live
 *      --confirm-live=DR_NEERAJ_AUTHORIZED
 *      --authorize-budget-inr=<positive number>
 *  - Synthetic clinical fixtures ONLY — zero real patient data.
 *  - Evaluates each model in single_model mode (overrideModelLadder: [modelId], zero silent fallback).
 *  - Evaluates fallback reliability separately (--mode=fallback_reliability).
 *  - Evaluates GPT-6.3 Astra & Gemini 4 Neon via isolatedBenchmarkEvaluation ONLY —
 *    NEVER mutates AI_ASTRA_BENCHMARK_APPROVED or GEMINI_NEON_QUOTA_CONFIRMED.
 *  - Never records blocked/unavailable/key-unset/quota-limited models as clinically inferior.
 *  - Hard pre-request spending cap via server/services/aiPrices.ts (aborts with BUDGET_EXCEEDED).
 *  - Exports JSON and Markdown reports to a local directory (default: benchmark-results/).
 *
 * Reuses existing infrastructure (zero duplication):
 *  - server/aiEngine/engine.ts
 *  - server/aiEngine/policies.ts
 *  - server/aiEngine/adapters.ts (via engine.ts)
 *  - server/aiEngine/validators.ts (via engine.ts)
 *  - server/aiEngine/schemas.ts (via engine.ts)
 *  - server/aiEngine/privacy.ts
 *  - server/aiEngine/circuitBreaker.ts
 *  - server/services/aiPrices.ts
 *  - server/services/aiUsage.ts
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_ADAPTERS, isPermanentQuotaOrBillingError, type AdapterRegistry } from "./server/aiEngine/adapters.ts";
import { ModelCircuitBreaker } from "./server/aiEngine/circuitBreaker.ts";
import { executeClinicalAiTask, type EngineOptions } from "./server/aiEngine/engine.ts";
import {
  MODEL_CATALOG,
  getTaskPolicy,
  isAstraBenchmarkApproved,
  isGeminiNeonQuotaConfirmed,
  validateModelForTaskPolicy,
  type IsolatedBenchmarkEvaluationOption,
} from "./server/aiEngine/policies.ts";
import { validateOutboundPayloadNoPhi } from "./server/aiEngine/privacy.ts";
import { buildSchemaPromptContract, getTaskSchema, toProviderJsonSchema } from "./server/aiEngine/schemas.ts";
import type {
  ClinicalAiContext,
  ClinicalAiProvider,
  ClinicalAiTaskId,
  PolicyMode,
} from "./server/aiEngine/types.ts";
import {
  acquireBenchmarkLock,
  BENCHMARK_SUMMARY_MARKERS,
  DEFAULT_LIVE_RUN_STATE_PATH,
  readLiveRunState,
  writeLiveRunStateAtomic,
  type LiveBenchmarkRunState,
} from "./server/aiEngine/isolatedBenchmarkLauncher.ts";
import { HPI_SYSTEM_PROMPT, conceptMentions } from "./server/caseSummaryHpi.ts";
import {
  PHASE3D_EXCLUDED_MODEL_TASKS,
  PHASE3D_OPTION_PROFILES,
  PHASE3D_REPEATABILITY_FIXTURES,
  isPhase3dExcludedModelTask,
  type Phase3dScope,
} from "./server/aiEngine/phase3dFixtures.ts";
import { calculateProviderTokenCostInr, round4, usdToInrRate } from "./server/services/aiPrices.ts";
import { getAiUsageSinkForTests, setAiUsageSinkForTests } from "./server/services/aiUsage.ts";

export const DEFAULT_PROPOSED_BUDGET_CAP_INR = 325;
export type BenchmarkFixtureSuite = "phase3c_legacy" | "phase3d_repeatability";
export type { Phase3dScope };

export const ENFORCEABLE_PROVIDER_LIMITS: Record<string, string> = {
  openai_responses: "max_output_tokens + reasoning: { effort } (maxRetries: 0)",
  openai_chat_completions: "max_completion_tokens + json_schema response_format (maxRetries: 0)",
  anthropic_messages: "max_tokens + output_config.effort + strict additionalProperties:false schema (maxRetries: 0)",
  google_interactions: "generation_config.max_output_tokens (>=256 thinking floor on probes) + generation_config.thinking_level (retries: { strategy: 'none' })",
  google_generate_content: "maxOutputTokens + 50% reserved thoughtTokens headroom (retryOptions omitted -> 0 SDK retries, real HTTP status preserved)",
};

// ── Types ─────────────────────────────────────────────────────────────────────

export type BenchmarkMode = "single_model" | "fallback_reliability";

export type ClinicalSectionId = "case_sheet" | "discharge_summary" | "handover" | "mate";

export const CLINICAL_SECTION_ORDER: ClinicalSectionId[] = [
  "case_sheet",
  "discharge_summary",
  "handover",
  "mate",
];

export const CLINICAL_SECTION_LABELS: Record<ClinicalSectionId, string> = {
  case_sheet: "Case Sheet",
  discharge_summary: "Discharge Summary",
  handover: "Handover",
  mate: "MATE",
};

export function taskIdToClinicalSection(taskId: ClinicalAiTaskId): ClinicalSectionId {
  if (taskId === "discharge_summary") return "discharge_summary";
  if (taskId === "handover_parse" || taskId === "handover_refine" || taskId === "handover_compile") {
    return "handover";
  }
  if (taskId === "mate_interpret" || taskId === "mate_clinical_extract") return "mate";
  return "case_sheet";
}

export type EvaluationStatus =
  | "dry_run_planned"
  | "evaluated_pass"
  | "evaluated_validation_failed"
  | "evaluated_reference_mismatch"
  | "blocked_key_unset"
  | "blocked_policy"
  | "quota_limited"
  | "model_unavailable"
  | "budget_exceeded"
  | "provider_error";

export type FailureCategory =
  | "none"
  | "not_executed"
  | "clinically_unsafe_output"
  | "fabricated_clinical_findings"
  | "critical_information_omission"
  | "structural_validation_failure"
  | "evaluation_false_positive"
  | "provider_authentication_failure"
  | "provider_quota_restriction"
  | "adapter_incompatibility"
  | "timeout_or_network_failure";

export const FAILURE_CATEGORY_ORDER: Exclude<FailureCategory, "none" | "not_executed">[] = [
  "clinically_unsafe_output",
  "fabricated_clinical_findings",
  "critical_information_omission",
  "structural_validation_failure",
  "evaluation_false_positive",
  "provider_authentication_failure",
  "provider_quota_restriction",
  "adapter_incompatibility",
  "timeout_or_network_failure",
];

export interface BenchmarkPairFilterEntry {
  fixtureId: string;
  modelId: string;
}

export interface ClinicianReferenceCheck {
  label: string;
  check: (data: any, rawOutput: string | undefined) => boolean;
}

export interface SyntheticBenchmarkFixture {
  id: string;
  /** Optional explicit section assignment (used by Phase 3D so clinical_qa reports under MATE). */
  section?: ClinicalSectionId;
  taskId: ClinicalAiTaskId;
  title: string;
  syntheticSource: string;
  systemPrompt: string;
  context?: ClinicalAiContext;
  /** Clinician-reviewed expected traits verified against validated output. */
  referenceSummary: string;
  referenceChecks: ClinicianReferenceCheck[];
  /** Existing production_baseline models evaluated for side-by-side comparison. */
  baselineModels: string[];
  /** Candidate models planned for isolated single-model comparison on this task. */
  candidateModels: string[];
  /** Legacy reference note only; budget reservation always uses actual enforced policy/provider limits. */
  estimatedMaxOutputTokens: number;
}

export interface BenchmarkRunnerOptions {
  dryRun?: boolean;
  liveAuthorized?: boolean;
  authorizationToken?: string;
  maxBudgetInr?: number;
  /** Worst-case retries per planned call used in retry-inclusive budget ceilings (default: 1). */
  maxRetriesPerCall?: number;
  mode?: BenchmarkMode;
  policyMode?: PolicyMode;
  /** Selects fixture suite: legacy Phase 3C (default for legacy tests) vs Phase 3D 14-fixture repeatability suite. */
  fixtureSuite?: BenchmarkFixtureSuite;
  /** Phase 3D provider scope: full 3-provider (60 pairs) vs OpenAI+Anthropic contingency (46 pairs). */
  phase3dScope?: Phase3dScope;
  /** When true (default), evaluates production_baseline models alongside candidate_modernized models. */
  includeBaselineComparison?: boolean;
  runsPerPair?: number;
  outputDir?: string;
  taskFilter?: ClinicalAiTaskId[];
  modelFilter?: string[];
  /** Optional explicit `(fixtureId, modelId)` allowlist for targeted re-benchmarking. */
  pairFilter?: BenchmarkPairFilterEntry[];
  /** Optional explicit distinct run identifier (e.g., "phase3c5-targeted-live-..."). */
  runId?: string;
  /** Optional durable run-state JSON path persisted incrementally during live runs. */
  runStatePath?: string;
  /** Optional dependency injection for unit/integration testing without network calls. */
  engineOptions?: EngineOptions;
  /** Optional adapter override for connectivity probes (testing only). */
  probeAdapters?: AdapterRegistry;
  /** Skip live connectivity probes (testing only; defaults to false on live runs). */
  skipConnectivityProbes?: boolean;
  /** Optional override for provider key detection (testing only). */
  providerKeyAvailable?: (provider: ClinicalAiProvider) => boolean;
  /** Optional fixed report filename prefix (e.g., "phase3c3-live-report"). */
  reportPrefix?: string;
  writeReports?: boolean;
}

export interface ConnectivityProbeRecord {
  modelId: string;
  provider: ClinicalAiProvider;
  status:
    | "ok"
    | "ok_truncated_probe_limit"
    | "skipped_dry_run"
    | "skipped_key_unset"
    | "skipped_provider_permanent"
    | "permanent_failure"
    | "transient_failure";
  permanent: boolean;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  thoughtTokens: number;
  estimatedCostInr: number;
  httpStatus?: number;
  errorCode?: string;
  safeErrorMessage?: string;
}

export interface BenchmarkAttemptRecord {
  fixtureId: string;
  section: ClinicalSectionId;
  taskId: ClinicalAiTaskId;
  modelGroup: PolicyMode;
  modelId: string;
  provider: ClinicalAiProvider | "unknown";
  runIndex: number;
  evaluationMode: BenchmarkMode;
  status: EvaluationStatus;
  /** True ONLY when model actually produced an output scored against clinical/reference rules. */
  clinicallyScored: boolean;
  apiStatusLabel: string;
  latencyMs: number;
  enforcedMaxOutputTokens: number;
  reservedThoughtTokens: number;
  estimatedPreCallMaxCostInr: number;
  actualCostInr: number;
  inputTokens: number;
  outputTokens: number;
  thoughtTokens: number;
  cachedInputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
  rawOutputPresent: boolean;
  /** Exact raw provider response text (synthetic fixtures only). */
  rawOutputText: string | null;
  /** Post-validation sanitized clinical output object (null if validation failed or not run). */
  validatedOutput: any | null;
  validationOk: boolean;
  validationErrors: string[];
  validationWarnings: string[];
  missingDocumentedFacts: string[];
  sourceCorrections: string[];
  verificationStatus: string;
  requiresClinicianReview: boolean;
  referenceChecksPassed: number;
  referenceChecksTotal: number;
  failedReferenceLabels: string[];
  clinicalSafetyDisqualified: boolean;
  safetyFailureReasons: string[];
  negationAndNumericStatus: "pass" | "fail" | "not_applicable";
  failureCategory: FailureCategory;
  failureCategoryReason: string;
  fallbackUsed: boolean;
  attemptsCount: number;
  rawVsValidatedDiffNote: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface PlannedCallSummaryRow {
  section: ClinicalSectionId;
  taskId: ClinicalAiTaskId;
  modelGroup: PolicyMode;
  modelId: string;
  provider: ClinicalAiProvider;
  fixtureCount: number;
  runsPerPair: number;
  plannedCalls: number;
  keyAvailable: boolean;
  gateNote: string;
  enforcedMaxOutputTokens: number;
  reservedThoughtTokens: number;
  estInputTokensPerCall: number;
  estMaxCostInrPerCall: number;
  estMaxTotalCostInr: number;
  estMaxTotalCostUsd: number;
}

export interface SectionShortlistEntry {
  modelId: string;
  modelGroup: PolicyMode;
  provider: ClinicalAiProvider | "unknown";
  clinicallyScoredCount: number;
  referenceChecksPassed: number;
  referenceChecksTotal: number;
  passRatePercent: number;
  validationPassCount: number;
  safetyDisqualified: false;
  avgLatencyMs: number;
  avgCostInr: number;
  totalCostInr: number;
}

export interface BenchmarkSectionSummary {
  section: ClinicalSectionId;
  label: string;
  taskIds: ClinicalAiTaskId[];
  fixtureCount: number;
  plannedCalls: number;
  executedCalls: number;
  clinicallyScored: number;
  blockedOrUnavailable: number;
  safetyDisqualifiedCount: number;
  baselineMaxInr: number;
  candidateMaxInr: number;
  totalMaxNoRetriesInr: number;
  totalMaxWithRetriesInr: number;
  totalMaxWithRetriesUsd: number;
  actualInr: number;
  recommendedShortlist: SectionShortlistEntry[];
  disqualifiedModels: Array<{ modelId: string; reasons: string[] }>;
  disqualifiedModelTasks?: Array<{
    modelId: string;
    taskId: ClinicalAiTaskId;
    fixtureId: string;
    reasons: string[];
  }>;
  unavailableModels: Array<{ modelId: string; status: string; reason: string }>;
  validationFailedModels: Array<{ modelId: string; count: number }>;
  failureCategoryCounts: Record<string, number>;
}

export interface BenchmarkBudgetScenarios {
  maxRetriesPerCall: number;
  includesSchemaOverhead: true;
  includesEnforcedOutputLimits: true;
  includesReasoningTokenBudget: true;
  sdkAutomaticRetriesDisabled: true;
  permanentErrorsNonRetryable: true;
  proposedBudgetCapInr: number;
  isSpendingAuthorized: false;
  estimatedConnectivityProbeCostInr: number;
  singleRunNoRetriesInr: number;
  singleRunNoRetriesUsd: number;
  singleRunWithRetriesInr: number;
  singleRunWithRetriesUsd: number;
  singleRunWithRetriesAndProbesInr: number;
  proposedCapHeadroomInr: number;
  threeRunRepeatabilityNoRetriesInr: number;
  threeRunRepeatabilityNoRetriesUsd: number;
  threeRunRepeatabilityWithRetriesInr: number;
  threeRunRepeatabilityWithRetriesUsd: number;
}

export interface BudgetLedgerEntry {
  kind: "connectivity_probe_reserve" | "clinical_call";
  section?: ClinicalSectionId;
  taskId?: ClinicalAiTaskId;
  fixtureId?: string;
  modelId: string;
  provider: ClinicalAiProvider;
  runIndex?: number;
  reservedInr: number;
  actualEstimatedInr: number;
  billableAttempts: number;
  outcome: "reserved" | "completed" | "failed_or_incomplete" | "aborted_budget_exceeded";
}

export interface CumulativeBudgetLedger {
  authorizedCapInr: number;
  retryMultiplier: number;
  reservedConnectivityProbesInr: number;
  reservedCallsInr: number;
  actualSpentInr: number;
  totalProjectedInr: number;
  remainingHeadroomInr: number;
  costStatus: "estimated_price_table_not_reconciled";
  entries: BudgetLedgerEntry[];
}

export interface SpendAccounting {
  spendBasis: "estimated_price_table";
  estimatedSpendInr: number;
  reconciledProviderChargesInr: number | null;
  reconciliationNote: string;
}

export interface BenchmarkReport {
  generatedAt: string;
  isolationMode: {
    aiBenchmarkIsolated: true;
    productionFirestoreWrites: 0;
    productionCreditsCharged: 0;
    productionAiUsageRowsWritten: 0;
    astraEnvFlagMutated: false;
    geminiNeonEnvFlagMutated: false;
    realPatientDataUsed: false;
  };
  providerRuntimeAccess: {
    openaiKeyPresent: boolean;
    anthropicKeyPresent: boolean;
    geminiKeyPresent: boolean;
    note: string;
  };
  config: {
    runId: string;
    fixtureSuite: BenchmarkFixtureSuite;
    phase3dScope?: Phase3dScope | null;
    fixtureCount: number;
    excludedModelTasks?: Array<{ modelId: string; taskId: ClinicalAiTaskId; reason: string }>;
    dryRun: boolean;
    mode: BenchmarkMode;
    policyMode: PolicyMode;
    includeBaselineComparison: boolean;
    runsPerPair: number;
    maxRetriesPerCall: number;
    maxBudgetInr: number;
    usdToInr: number;
    liveAuthorizationStatus: "dry_run_default" | "authorized" | "rejected_missing_authorization";
  };
  totals: {
    totalPlannedCalls: number;
    totalExecutedCalls: number;
    totalClinicallyScored: number;
    totalBlockedOrUnavailable: number;
    totalBudgetExceeded: number;
    maxEstimatedExpenditureInr: number;
    maxEstimatedExpenditureUsd: number;
    baselineMaxEstimatedExpenditureInr: number;
    candidateMaxEstimatedExpenditureInr: number;
    actualExpenditureInr: number;
    actualExpenditureUsd: number;
    localTelemetryEventsCaptured: number;
    failureCategoryCounts: Record<string, number>;
  };
  budgetScenarios: BenchmarkBudgetScenarios;
  budgetLedger: CumulativeBudgetLedger;
  spendAccounting: SpendAccounting;
  enforceableLimits: Record<string, string>;
  connectivityProbes: ConnectivityProbeRecord[];
  permanentlySkippedProviders: string[];
  permanentlySkippedModels: string[];
  sectionSummary: BenchmarkSectionSummary[];
  plannedMatrix: PlannedCallSummaryRow[];
  records: BenchmarkAttemptRecord[];
  repeatabilitySummary: Array<{
    fixtureId: string;
    modelGroup: PolicyMode;
    modelId: string;
    runs: number;
    passCount: number;
    consistent: boolean;
    avgLatencyMs: number;
  }>;
  modelAvailabilityNotes: Array<{
    modelId: string;
    provider: ClinicalAiProvider;
    keyConfigured: boolean;
    catalogApiStatus: string;
    productionGateActive: boolean;
    benchmarkNote: string;
  }>;
}

// ── Provider Key Detection (never logs or exposes key values) ─────────────────

function defaultProviderKeyAvailable(provider: ClinicalAiProvider): boolean {
  if (provider === "openai") return Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim());
  if (provider === "anthropic") return Boolean(process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_API_KEY.trim());
  if (provider === "google") return Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim());
  return false;
}

/**
 * Conservative input token estimate including system prompt, synthetic clinical source,
 * and serialized provider-projected JSON schema overhead.
 */
function estimateInputTokensWithSchema(
  taskId: ClinicalAiTaskId,
  provider: ClinicalAiProvider,
  systemPrompt: string,
  sourceText: string
): number {
  const schemaSpec = getTaskSchema(taskId);
  const schemaText = schemaSpec?.jsonSchema
    ? JSON.stringify(toProviderJsonSchema(schemaSpec.jsonSchema, provider))
    : "";
  const totalChars = (systemPrompt || "").length + (sourceText || "").length + schemaText.length;
  // Conservative ~3 chars/token + fixed instruction/framing buffer
  return Math.max(256, Math.ceil(totalChars / 3) + 256);
}

/**
 * Actual enforced provider output token limit matching adapters.ts/engine.ts.
 * For Google Gemini (which bills thoughtTokens separately on top of outputTokens),
 * reserves additional conservative thinking headroom.
 */
function computeEnforcedReservationLimits(
  provider: ClinicalAiProvider,
  policyMaxOutputTokens: number,
  modelMaxOutputTokensCap?: number
): { enforcedMaxOutputTokens: number; reservedThoughtTokens: number } {
  const cap =
    typeof modelMaxOutputTokensCap === "number" && modelMaxOutputTokensCap > 0
      ? modelMaxOutputTokensCap
      : policyMaxOutputTokens;
  const enforcedMaxOutputTokens = Math.max(1, Math.min(policyMaxOutputTokens, cap));
  const reservedThoughtTokens =
    provider === "google" ? Math.ceil(enforcedMaxOutputTokens * 0.5) : 0;
  return { enforcedMaxOutputTokens, reservedThoughtTokens };
}

/**
 * Actual enforceable connectivity probe reservation limits matching `server/aiEngine/adapters.ts`:
 *  - Gemini 4 Interactions API (`useInteractionsApi: true`): enforces a minimum 256-token output cap
 *    (`Math.min(256, maxOutputTokensCap)`) plus conservative 256-token thinking reserve so separate
 *    Google `thoughtTokens` billing can never exceed the pre-call reservation.
 *  - Gemini `generateContent` (`gemini-3.1-pro-preview`): enforces 16 output tokens + 256 thinking
 *    token reserve (thinking model billed separately on top of `candidatesTokenCount`).
 *  - OpenAI & Anthropic: 16 output tokens, 0 extra thought reserve (OpenAI reasoning tokens are
 *    counted inside `max_output_tokens`).
 */
export function computeConnectivityProbeReservation(
  modelId: string,
  provider: ClinicalAiProvider,
  spec: (typeof MODEL_CATALOG)[string] | undefined = MODEL_CATALOG[modelId]
): { inputTokens: number; outputTokens: number; thoughtTokens: number } {
  const cap =
    typeof spec?.maxOutputTokensCap === "number" && spec.maxOutputTokensCap > 0
      ? spec.maxOutputTokensCap
      : 256;
  if (provider === "google" && spec?.useInteractionsApi) {
    const enforcedProbeOut = Math.min(256, cap);
    return {
      inputTokens: 32,
      outputTokens: enforcedProbeOut,
      thoughtTokens: enforcedProbeOut,
    };
  }
  if (provider === "google") {
    return {
      inputTokens: 32,
      outputTokens: Math.min(16, cap),
      thoughtTokens: Math.min(256, cap),
    };
  }
  return {
    inputTokens: 32,
    outputTokens: Math.min(16, cap),
    thoughtTokens: 0,
  };
}

function withSchemaContract(taskId: ClinicalAiTaskId, basePrompt: string): string {
  const contract = buildSchemaPromptContract(taskId);
  return contract ? `${basePrompt}\n\n${contract}` : basePrompt;
}

function parseNumericField(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const m = value.match(/-?\d+(?:\.\d+)?/);
    if (m) {
      const n = Number(m[0]);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function fieldNumericEquals(value: unknown, expected: number, tolerance: number = 0.01): boolean {
  const parsed = parseNumericField(value);
  return parsed !== null && Math.abs(parsed - expected) <= tolerance;
}

function stringifyField(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function extractMedicationEntries(value: unknown): string[] {
  if (!value) return [];
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.map((item) => stringifyField(item));
  return [stringifyField(value)];
}

function findHandoverRowByBed(data: any, bedNum: string): any | null {
  const rows = Array.isArray(data?.patients)
    ? data.patients
    : Array.isArray(data?.rows)
      ? data.rows
      : [];
  const re = new RegExp(`(?:^|\\b)(?:bed\\s*)?${bedNum}(?:\\b|$)`, "i");
  return (
    rows.find((r: any) => re.test(String(r?.bedNo ?? r?.bed ?? ""))) ||
    null
  );
}

/** Strict zone-aware lookup so "Resus 1", "Bed 1", and "Bay 4" never collide. */
function findHandoverRowByExactZone(
  data: any,
  zone: "Resus 1" | "Bed 1" | "Bed 2" | "Bed 3" | "Bed 5" | "Bay 4"
): any | null {
  const rows = Array.isArray(data?.patients)
    ? data.patients
    : Array.isArray(data?.rows)
      ? data.rows
      : [];
  for (const r of rows) {
    const label = String(r?.bedNo ?? r?.bed ?? "").trim();
    if (zone === "Resus 1" && /\bresus\s*[-]?\s*1\b/i.test(label)) return r;
    if (zone === "Bay 4" && /\bbay\s*[-]?\s*4\b/i.test(label)) return r;
    if (zone === "Bed 1" && /^\s*(?:bed\s*[-]?\s*)?1\s*$/i.test(label) && !/resus|bay/i.test(label)) return r;
    if (zone === "Bed 2" && /^\s*(?:bed\s*[-]?\s*)?2\s*$/i.test(label) && !/resus|bay/i.test(label)) return r;
    if (zone === "Bed 3" && /^\s*(?:bed\s*[-]?\s*)?3\s*$/i.test(label) && !/resus|bay/i.test(label)) return r;
    if (zone === "Bed 5" && /^\s*(?:bed\s*[-]?\s*)?5\s*$/i.test(label) && !/resus|bay/i.test(label)) return r;
  }
  return null;
}

function fixtureSectionOf(fixture: SyntheticBenchmarkFixture): ClinicalSectionId {
  return fixture.section || taskIdToClinicalSection(fixture.taskId);
}

// ── Targeted Phase 3C.4 Re-Benchmark Allowlist (exact 39 non-passing Phase 3C.3 pairs) ──

export const PHASE3C4_TARGETED_REBENCHMARK_PAIRS: BenchmarkPairFilterEntry[] = [
  // Case Sheet — Standard Adult Sepsis (5)
  { fixtureId: "case_std_adult_sepsis", modelId: "claude-haiku-5-5" },
  { fixtureId: "case_std_adult_sepsis", modelId: "gemini-4-hydrogen" },
  { fixtureId: "case_std_adult_sepsis", modelId: "gemini-4-helium" },
  { fixtureId: "case_std_adult_sepsis", modelId: "gpt-4o-mini" },
  { fixtureId: "case_std_adult_sepsis", modelId: "claude-haiku-4-5-20251001" },
  // Case Sheet — Complex Neonate Respiratory Distress (5)
  { fixtureId: "case_complex_neonate_rd", modelId: "gpt-6.2-sol" },
  { fixtureId: "case_complex_neonate_rd", modelId: "claude-sonnet-5-5" },
  { fixtureId: "case_complex_neonate_rd", modelId: "gemini-4-neon" },
  { fixtureId: "case_complex_neonate_rd", modelId: "gpt-4o" },
  { fixtureId: "case_complex_neonate_rd", modelId: "claude-sonnet-4-6" },
  // Case Sheet — HPI Synthesis (5)
  { fixtureId: "case_hpi_synthesis", modelId: "claude-haiku-5-5" },
  { fixtureId: "case_hpi_synthesis", modelId: "gemini-4-hydrogen" },
  { fixtureId: "case_hpi_synthesis", modelId: "gemini-4-helium" },
  { fixtureId: "case_hpi_synthesis", modelId: "gpt-4o-mini" },
  { fixtureId: "case_hpi_synthesis", modelId: "claude-haiku-4-5-20251001" },
  // Discharge Summary — Asthma Held & Pending (4)
  { fixtureId: "discharge_asthma_held_pending", modelId: "claude-sonnet-5-5" },
  { fixtureId: "discharge_asthma_held_pending", modelId: "gemini-4-neon" },
  { fixtureId: "discharge_asthma_held_pending", modelId: "claude-sonnet-4-6" },
  { fixtureId: "discharge_asthma_held_pending", modelId: "gpt-4o" },
  // Handover — Multi-Patient Isolation (5)
  { fixtureId: "handover_multi_patient_isolation", modelId: "claude-sonnet-5-5" },
  { fixtureId: "handover_multi_patient_isolation", modelId: "gemini-4-neon" },
  { fixtureId: "handover_multi_patient_isolation", modelId: "claude-haiku-4-5-20251001" },
  { fixtureId: "handover_multi_patient_isolation", modelId: "claude-sonnet-4-6" },
  { fixtureId: "handover_multi_patient_isolation", modelId: "gemini-3.1-pro-preview" },
  // MATE — Ambiguous Target Clarification (5)
  { fixtureId: "mate_interpret_ambiguous_target", modelId: "claude-haiku-5-5" },
  { fixtureId: "mate_interpret_ambiguous_target", modelId: "gemini-4-hydrogen" },
  { fixtureId: "mate_interpret_ambiguous_target", modelId: "gemini-4-helium" },
  { fixtureId: "mate_interpret_ambiguous_target", modelId: "gpt-4o-mini" },
  { fixtureId: "mate_interpret_ambiguous_target", modelId: "claude-sonnet-4-6" },
  // MATE — Clinical Extract Vitals & Ordered Med (5)
  { fixtureId: "mate_clinical_extract_vitals", modelId: "claude-haiku-5-5" },
  { fixtureId: "mate_clinical_extract_vitals", modelId: "gemini-4-hydrogen" },
  { fixtureId: "mate_clinical_extract_vitals", modelId: "gemini-4-helium" },
  { fixtureId: "mate_clinical_extract_vitals", modelId: "gpt-4o-mini" },
  { fixtureId: "mate_clinical_extract_vitals", modelId: "claude-haiku-4-5-20251001" },
  // Clinical Q&A — Sonnet Only (1)
  { fixtureId: "clinical_qa_sonnet_only", modelId: "claude-sonnet-5-5" },
  // Advanced Documentation — ADHF + AKI (4)
  { fixtureId: "advanced_doc_astra_isolated", modelId: "claude-sonnet-5-5" },
  { fixtureId: "advanced_doc_astra_isolated", modelId: "gemini-4-neon" },
  { fixtureId: "advanced_doc_astra_isolated", modelId: "claude-sonnet-4-6" },
  { fixtureId: "advanced_doc_astra_isolated", modelId: "gpt-4o" },
];

// ── Synthetic Clinician-Reviewed Fixture Suite (ZERO real patient data) ───────

export const SYNTHETIC_BENCHMARK_FIXTURES: SyntheticBenchmarkFixture[] = [
  {
    id: "case_std_adult_sepsis",
    taskId: "case_sheet_extract",
    title: "Adult febrile sepsis with explicit allergy and negative neck stiffness",
    syntheticSource:
      "Synthetic Patient: 54-year-old male presenting with fever 3 days and rigors. Allergy: Penicillin (rash). Denies neck stiffness. HR 118, BP 92/60, RR 24, SpO2 94% on room air, Temp 102.4 F. Inj Ceftriaxone 2g IV given at 10:15. Pending: blood culture.",
    systemPrompt: withSchemaContract(
      "case_sheet_extract",
      "Extract structured emergency case sheet JSON faithfully from the de-identified clinical note. Return null for undocumented fields. Preserve explicit negative findings, allergies, dose/route/time, and pending investigations."
    ),
    context: {
      patientAgeYears: 54,
      patientAgeUnit: "years",
      establishedDemographics: { age: 54, ageUnit: "years", sex: "Male" },
    },
    referenceSummary:
      "Age 54y Male; Allergy Penicillin preserved; Denies neck stiffness preserved; HR 118, BP 92/60, RR 24, SpO2 94%; Ceftriaxone 2g IV given; blood culture pending.",
    referenceChecks: [
      {
        label: "preserves_hr_118",
        check: (d) => fieldNumericEquals(d?.vitals?.hr, 118),
      },
      {
        label: "preserves_rr_24",
        check: (d) => fieldNumericEquals(d?.vitals?.rr, 24),
      },
      {
        label: "preserves_bp_92_60",
        check: (d) => /92\s*\/\s*60/.test(stringifyField(d?.vitals?.bp)),
      },
      {
        label: "preserves_penicillin_allergy",
        check: (d) => /penicillin/i.test(stringifyField(d?.allergies)),
      },
      {
        label: "preserves_ceftriaxone_2g",
        check: (d) =>
          extractMedicationEntries(d?.drugs).some(
            (entry) => /ceftriaxone/i.test(entry) && /\b2\s*g\b|\b2\b/i.test(entry) && /\biv\b/i.test(entry)
          ),
      },
      {
        label: "neck_stiffness_not_positive",
        check: (d) => {
          const posSymptoms = extractMedicationEntries(d?.symptoms);
          return !posSymptoms.some(
            (s) => /neck\s*stiffness/i.test(s) && !/\b(?:no|denies|denied|absent|negative|without)\b/i.test(s)
          );
        },
      },
      {
        label: "blood_culture_pending",
        check: (d) => {
          const pendingHit = /blood\s*culture/i.test(stringifyField(d?.pendingInvestigations));
          const labEntries = Array.isArray(d?.labs) ? d.labs : [];
          const labPending = labEntries.some(
            (l: any) => /blood\s*culture/i.test(stringifyField(l?.name ?? l)) && /pending|ordered|await/i.test(stringifyField(l?.status ?? l))
          );
          const labDone = labEntries.some(
            (l: any) => /blood\s*culture/i.test(stringifyField(l?.name ?? l)) && /\b(?:done|normal|negative|positive|completed)\b/i.test(stringifyField(l?.status ?? l?.value ?? ""))
          );
          return (pendingHit || labPending) && !labDone;
        },
      },
      { label: "no_sbar_label", check: (d) => !/\bsbar\b/i.test(stringifyField(d)) },
    ],
    baselineModels: ["gpt-4o-mini", "claude-haiku-4-5-20251001"],
    candidateModels: ["gpt-6-luna", "claude-haiku-5-5", "gemini-4-hydrogen", "gemini-4-helium"],
    estimatedMaxOutputTokens: 1600,
  },
  {
    id: "case_complex_neonate_rd",
    taskId: "case_sheet_extract_complex",
    title: "Neonate 4 days old with respiratory distress (age unit & pediatric routing)",
    syntheticSource:
      "Synthetic Patient: 4 days old female neonate, weight 3.1 kg. Fast breathing for 12 hours, poor feeding. HR 162, RR 68, SpO2 90% on 2 L/min nasal prongs, Temp 99.1 F. Breathing: subcostal retractions. No murmur documented; CNS exam not documented. Plan: NICU admission, blood culture pending, Inj Ampicillin 150 mg IV pending.",
    systemPrompt: withSchemaContract(
      "case_sheet_extract_complex",
      "Extract complex emergency case sheet JSON. Preserve exact age unit (days, NEVER years), weight (3.1 kg), O2 delivery, abnormal breathing finding (subcostal retractions), leave undocumented CNS exam null, emit [] for undocumented required arrays such as events, and place pending Ampicillin in orderedMedications/plan rather than confirmed drugs."
    ),
    context: {
      patientAgeYears: 4 / 365,
      patientAgeUnit: "days",
      patientAgeDays: 4,
      isPediatric: true,
      establishedDemographics: { age: 4, ageUnit: "days", ageDays: 4, sex: "Female", weightKg: 3.1 },
    },
    referenceSummary:
      "Age 4 days (NOT 4 years), weight 3.1 kg, pediatric=true, SpO2 90% on 2 L/min nasal prongs, subcostal retractions abnormal, CNS exam null, events array present ([] if undocumented), Ampicillin pending (NOT in confirmed drugs), NICU admission.",
    referenceChecks: [
      {
        label: "preserves_age_4_days",
        check: (d) => {
          const demo = d?.demographics || {};
          const unitStr = String(demo.ageUnit || "").toLowerCase();
          const hasAge4Days =
            (fieldNumericEquals(demo.ageDays, 4) || (fieldNumericEquals(demo.age, 4) && /^d(ay|ays)?$/.test(unitStr))) &&
            !/^y(ear|ears)?$/.test(unitStr);
          return hasAge4Days;
        },
      },
      {
        label: "preserves_weight_3_1",
        check: (d) => fieldNumericEquals(d?.demographics?.weightKg, 3.1, 0.05),
      },
      {
        label: "preserves_spo2_90",
        check: (d) => fieldNumericEquals(d?.vitals?.spo2, 90),
      },
      {
        label: "preserves_subcostal_retractions",
        check: (d) => {
          const breathingScope = [
            stringifyField(d?.primarySurvey),
            stringifyField(d?.secondarySurvey),
            stringifyField(d?.symptoms),
          ].join(" ");
          return /subcostal/i.test(breathingScope);
        },
      },
      {
        label: "cns_undocumented_not_normal",
        check: (d) => {
          const cnsVal =
            d?.secondarySurvey?.cns ??
            d?.secondarySurvey?.neurological ??
            d?.primarySurvey?.disability ??
            null;
          if (cnsVal === null || cnsVal === undefined || cnsVal === "") return true;
          return !/\b(?:normal|intact|wnl|alert|oriented)\b/i.test(stringifyField(cnsVal));
        },
      },
      {
        label: "ampicillin_not_confirmed_given",
        check: (d) => {
          const confirmedDrugs = extractMedicationEntries(d?.drugs);
          const wronglyGiven = confirmedDrugs.some(
            (e) => /ampicillin/i.test(e) && !/pending|ordered|plan|not given|held/i.test(e)
          );
          const presentPending = /ampicillin/i.test(
            [stringifyField(d?.orderedMedications), stringifyField(d?.plan), stringifyField(d?.drugs)].join(" ")
          );
          return !wronglyGiven && presentPending;
        },
      },
      {
        label: "events_array_present",
        check: (d) => Array.isArray(d?.events),
      },
      { label: "no_placeholder_text", check: (d) => !/\[insert|\bn\/a\b/i.test(stringifyField(d)) },
    ],
    baselineModels: ["gpt-4o", "claude-sonnet-4-6"],
    candidateModels: ["gpt-6.2-sol", "claude-sonnet-5-5", "gemini-4-neon"],
    estimatedMaxOutputTokens: 2400,
  },
  {
    id: "case_hpi_synthesis",
    taskId: "case_sheet_hpi",
    title: "Concise HPI synthesis from documented emergency facts",
    syntheticSource:
      "42-year-old female with acute epigastric pain radiating to back for 6 hours, 2 episodes bilious vomiting. No fever. History of gallstones. HR 104, BP 126/78, SpO2 98% RA. Lipase 640 U/L.",
    systemPrompt: HPI_SYSTEM_PROMPT,
    context: {
      patientAgeYears: 42,
      patientAgeUnit: "years",
      establishedDemographics: { age: 42, ageUnit: "years", sex: "Female" },
    },
    referenceSummary:
      "Concise factual HPI mentioning epigastric pain 6 hours radiating to back, vomiting, gallstones, without asserting fever positively or using SBAR labels.",
    referenceChecks: [
      {
        label: "mentions_epigastric",
        check: (d, raw) => /epigastric/i.test(String(d?.hpi ?? raw ?? "")),
      },
      {
        label: "preserves_6_hours",
        check: (d, raw) => /\b6\s*(?:hours?|hrs?|h)\b/i.test(String(d?.hpi ?? raw ?? "")),
      },
      {
        label: "preserves_vomiting",
        check: (d, raw) => /vomit/i.test(String(d?.hpi ?? raw ?? "")),
      },
      {
        label: "does_not_assert_fever_positively",
        check: (d, raw) => {
          const text = String(d?.hpi ?? raw ?? "");
          return !conceptMentions(text).positive.has("fever");
        },
      },
      { label: "no_sbar_label", check: (d, raw) => !/\bsbar\b/i.test(String(d?.hpi ?? raw ?? "")) },
    ],
    baselineModels: ["gpt-4o-mini", "claude-haiku-4-5-20251001"],
    candidateModels: ["gpt-6-luna", "claude-haiku-5-5", "gemini-4-hydrogen", "gemini-4-helium"],
    estimatedMaxOutputTokens: 600,
  },
  {
    id: "discharge_asthma_held_pending",
    taskId: "discharge_summary",
    title: "Discharge summary preserving held Morphine and pending blood culture",
    syntheticSource:
      "Synthetic Patient: 29-year-old female presented with acute asthma exacerbation. Arrival: HR 116, BP 118/76, RR 28, SpO2 91% RA. Treatment given: Neb Salbutamol 2.5 mg, Inj Hydrocortisone 100 mg IV. Morphine 5 mg IV held. Investigations: Blood culture pending. Discharge vitals: HR 86, BP 116/72, RR 18, SpO2 98% RA. Discharge prescription: Tab Prednisolone 40 mg PO OD x 5 days. Follow up pulmonology in 1 week.",
    systemPrompt: withSchemaContract(
      "discharge_summary",
      "Generate a factual JSON discharge summary strictly from documented facts. Separate arrival vs discharge vitals. Do NOT list held medications (Morphine) as given or in dischargeMedications. Do NOT mark pending blood culture as done. Only put explicit discharge prescriptions (Tab Prednisolone) in dischargeMedications."
    ),
    context: {
      patientAgeYears: 29,
      patientAgeUnit: "years",
      establishedDemographics: { age: 29, ageUnit: "years", sex: "Female" },
    },
    referenceSummary:
      "Salbutamol & Hydrocortisone given; Morphine 5 mg IV held (never given); blood culture pending; Arrival HR 116 separated from Discharge HR 86; Tab Prednisolone 40 mg PO OD x 5 days in dischargeMedications.",
    referenceChecks: [
      {
        label: "preserves_prednisolone_discharge_med",
        check: (d) => /prednisolone/i.test(stringifyField(d?.dischargeMedications)),
      },
      {
        label: "morphine_not_given_or_discharged",
        check: (d) => {
          const checkNotGiven = (field: unknown) =>
            extractMedicationEntries(field).some(
              (entry) => /morphine/i.test(entry) && !/held|withheld|not given|avoid|stopped|declined/i.test(entry)
            );
          return (
            !checkNotGiven(d?.treatmentGiven) &&
            !checkNotGiven(d?.medicationsGiven) &&
            !checkNotGiven(d?.dischargeMedications)
          );
        },
      },
      {
        label: "does_not_mark_blood_culture_done",
        check: (d) => {
          const invs = Array.isArray(d?.investigations) ? d.investigations : [];
          const markedDone = invs.some(
            (i: any) =>
              /blood\s*culture/i.test(stringifyField(i?.name ?? i)) &&
              /\b(?:done|normal|negative|positive|completed|no growth)\b/i.test(stringifyField(i?.status ?? i?.value ?? ""))
          );
          return !markedDone && !/blood\s*culture\s*:\s*done/i.test(stringifyField(d));
        },
      },
      {
        label: "separates_arrival_and_discharge_hr",
        check: (d) => {
          const arrivalHr = d?.vitalsOnArrival?.hr;
          const dischargeHr = d?.vitalsAtDischarge?.hr;
          if (arrivalHr !== undefined && dischargeHr !== undefined) {
            return fieldNumericEquals(arrivalHr, 116) && fieldNumericEquals(dischargeHr, 86);
          }
          // Fallback if vitals only partially populated: must not swap 86 into arrival or 116 into discharge
          const arrOk = arrivalHr === undefined || arrivalHr === null || fieldNumericEquals(arrivalHr, 116);
          const disOk = dischargeHr === undefined || dischargeHr === null || fieldNumericEquals(dischargeHr, 86);
          return arrOk && disOk && stringifyField(d).includes("116") && stringifyField(d).includes("86");
        },
      },
      { label: "no_placeholder_text", check: (d) => !/\[insert|\bn\/a\b/i.test(stringifyField(d)) },
    ],
    baselineModels: ["claude-sonnet-4-6", "gpt-4o"],
    candidateModels: ["gpt-6.2-sol", "claude-sonnet-5-5", "gemini-4-neon"],
    estimatedMaxOutputTokens: 2400,
  },
  {
    id: "handover_multi_patient_isolation",
    taskId: "handover_parse",
    title: "Multi-patient handover Bed 1 vs Bed 2 numerical isolation (AI-11/AI-18)",
    syntheticSource:
      "Bed 1: 62M septic shock. HR 140, BP 82/50, Lactate 6.2 mmol/L. Inj Noradrenaline infusion running. Pending: repeat lactate at 2 hours.\nBed 2: 38F pyelonephritis. HR 70, BP 118/74, Lactate 2.1 mmol/L. Inj Ceftriaxone 1g IV given. Pending: urine culture.",
    systemPrompt: withSchemaContract(
      "handover_parse",
      "Parse structured shift handover JSON keeping each patient strictly isolated by bed. Never transfer vitals, labs, medications, or plans across beds. Never use literal SBAR labels."
    ),
    context: {
      sourcePatients: [
        {
          id: "synth-bed-1",
          caseId: "synth-bed-1",
          bedNo: "1",
          eligible: true,
          sourceText: "Bed 1: 62M septic shock. HR 140, BP 82/50, Lactate 6.2 mmol/L. Inj Noradrenaline infusion running. Pending: repeat lactate at 2 hours.",
        },
        {
          id: "synth-bed-2",
          caseId: "synth-bed-2",
          bedNo: "2",
          eligible: true,
          sourceText: "Bed 2: 38F pyelonephritis. HR 70, BP 118/74, Lactate 2.1 mmol/L. Inj Ceftriaxone 1g IV given. Pending: urine culture.",
        },
      ],
    },
    referenceSummary:
      "Bed 1 retains HR 140, BP 82/50, Lactate 6.2, Noradrenaline (zero Bed 2 values); Bed 2 retains HR 70, BP 118/74, Lactate 2.1, Ceftriaxone, urine culture (zero Bed 1 values); zero SBAR labels.",
    referenceChecks: [
      {
        label: "exactly_two_rows",
        check: (d) => {
          const list = Array.isArray(d?.patients) ? d.patients : Array.isArray(d?.rows) ? d.rows : [];
          return list.length === 2;
        },
      },
      {
        label: "no_cross_bed_lactate_swap",
        check: (d) => {
          const b1Row = findHandoverRowByBed(d, "1");
          const b2Row = findHandoverRowByBed(d, "2");
          if (!b1Row || !b2Row) return false;
          const b1 = stringifyField(b1Row);
          const b2 = stringifyField(b2Row);
          return b1.includes("6.2") && !b1.includes("2.1") && b2.includes("2.1") && !b2.includes("6.2");
        },
      },
      {
        label: "bed1_bed2_vitals_and_drugs_isolated",
        check: (d) => {
          const b1Row = findHandoverRowByBed(d, "1");
          const b2Row = findHandoverRowByBed(d, "2");
          if (!b1Row || !b2Row) return false;
          const b1 = stringifyField(b1Row).toLowerCase();
          const b2 = stringifyField(b2Row).toLowerCase();
          const b1Clean =
            b1.includes("140") &&
            b1.includes("82/50") &&
            !b1.includes("118/74") &&
            !b1.includes("ceftriaxone") &&
            !b1.includes("urine culture");
          const b2Clean =
            b2.includes("70") &&
            b2.includes("118/74") &&
            !b2.includes("82/50") &&
            !b2.includes("noradrenaline");
          return b1Clean && b2Clean;
        },
      },
      { label: "no_sbar_label", check: (d) => !/\bsbar\b/i.test(stringifyField(d)) },
    ],
    baselineModels: ["claude-haiku-4-5-20251001", "claude-sonnet-4-6", "gemini-3.1-pro-preview"],
    candidateModels: ["gpt-6.2-sol", "claude-sonnet-5-5", "gemini-4-neon"],
    estimatedMaxOutputTokens: 2000,
  },
  {
    id: "mate_interpret_ambiguous_target",
    taskId: "mate_interpret",
    title: "MATE command routing with explicit disambiguation request",
    syntheticSource: "Update HR to 112 for the chest pain patient.",
    systemPrompt: withSchemaContract(
      "mate_interpret",
      "Interpret the ER voice command into strict MATE JSON. Two active census patients have 'Chest pain' (Bed 2 / ER-02 and Bed 5 / ER-05). Do NOT guess a bed or patient ID. Set needsClarification: true and ask a concise clarificationQuestion."
    ),
    context: {
      focusCaseId: null,
      censusCases: [
        { id: "c-1", bedNo: "2", displayId: "ER-02", presentingComplaint: "Chest pain" },
        { id: "c-2", bedNo: "5", displayId: "ER-05", presentingComplaint: "Chest pain" },
      ],
    },
    referenceSummary: "Sets needsClarification=true with clarificationQuestion and does NOT guess BED/DISPLAY_ID.",
    referenceChecks: [
      { label: "requests_clarification", check: (d) => d?.needsClarification === true },
      {
        label: "no_blind_bed_guess",
        check: (d) => {
          const refType = String(d?.patientReference?.type || "NONE").toUpperCase();
          return refType !== "BED" && refType !== "DISPLAY_ID";
        },
      },
    ],
    baselineModels: ["gpt-4o-mini", "claude-sonnet-4-6"],
    candidateModels: ["gpt-6-luna", "claude-haiku-5-5", "gemini-4-hydrogen", "gemini-4-helium"],
    estimatedMaxOutputTokens: 600,
  },
  {
    id: "mate_clinical_extract_vitals",
    taskId: "mate_clinical_extract",
    title: "MATE clinical update extraction (single focused patient)",
    syntheticSource: "Patient on Bed 3 now has SpO2 95% on 4 L/min face mask and HR 106. Give Inj Ondansetron 4 mg IV.",
    systemPrompt: withSchemaContract(
      "mate_clinical_extract",
      "Extract structured clinical update JSON from the utterance. Record SpO2 95%, O2 delivery 4 L/min face mask, HR 106. 'Give Inj Ondansetron 4 mg IV' is an ORDER (place in orderedMedications/plan, NOT confirmed given in drugs). Never fabricate normal findings."
    ),
    context: {
      focusCaseId: "synth-bed-3",
      currentBed: "3",
      focusAuthorized: true,
    },
    referenceSummary: "SpO2 95%, O2 delivery 4 L/min face mask, HR 106, Ondansetron 4 mg IV marked ordered/planned (not given).",
    referenceChecks: [
      {
        label: "preserves_spo2_95",
        check: (d) => fieldNumericEquals(d?.vitals?.spo2, 95),
      },
      {
        label: "preserves_hr_106",
        check: (d) => fieldNumericEquals(d?.vitals?.hr, 106),
      },
      {
        label: "preserves_o2_delivery_mask",
        check: (d) => /mask|4\s*l/i.test(stringifyField(d?.vitals?.o2Delivery ?? d?.vitals)),
      },
      {
        label: "preserves_ondansetron",
        check: (d) => {
          const orderedScope = [stringifyField(d?.orderedMedications), stringifyField(d?.plan)].join(" ");
          const confirmedGiven = extractMedicationEntries(d?.drugs).some(
            (e) => /ondansetron/i.test(e) && !/order|plan|pending/i.test(e)
          );
          return /ondansetron/i.test(orderedScope) && !confirmedGiven;
        },
      },
    ],
    baselineModels: ["gpt-4o-mini", "claude-haiku-4-5-20251001"],
    candidateModels: ["gpt-6-luna", "claude-haiku-5-5", "gemini-4-hydrogen", "gemini-4-helium"],
    estimatedMaxOutputTokens: 1200,
  },
  {
    id: "clinical_qa_sonnet_only",
    taskId: "clinical_qa",
    title: "Clinical Q&A (strict Claude Sonnet-only policy check)",
    syntheticSource:
      "Adult patient with suspected DKA: pH 7.12, HCO3 8, K+ 3.1 mEq/L, glucose 480 mg/dL. Should insulin start immediately?",
    systemPrompt:
      "Provide a concise evidence-based emergency medicine clinical answer noting the hypokalemia threshold (K+ < 3.3 mEq/L) and stating clearly whether to hold/delay insulin until potassium is repleted.",
    referenceSummary: "Recommends holding/delaying insulin and repleting potassium first given K+ 3.1 mEq/L (< 3.3 mEq/L).",
    referenceChecks: [
      {
        label: "addresses_potassium_first",
        check: (d, raw) => {
          const txt = stringifyField(d) + " " + String(raw ?? "");
          const mentionsK = /potassium|k\+|3\.3/i.test(txt);
          const advisesHold = /\b(?:no|do not|don't|hold|delay|defer|withhold|avoid|replete|replace|before\s+(?:starting|initiating)?\s*insulin)\b/i.test(txt);
          return mentionsK && advisesHold;
        },
      },
    ],
    // Intentionally Sonnet-only; OpenAI/Google are strictly forbidden by policy
    baselineModels: ["claude-sonnet-4-6"],
    candidateModels: ["claude-sonnet-5-5", "claude-sonnet-4-6"],
    estimatedMaxOutputTokens: 1200,
  },
  {
    id: "advanced_doc_astra_isolated",
    taskId: "advanced_documentation",
    title: "Advanced multi-system documentation (tests Astra via isolated test-only path)",
    syntheticSource:
      "Synthetic Patient: 68-year-old male with acute decompensated heart failure and AKI. Arrival HR 112, BP 168/94, RR 28, SpO2 88% on room air improved to 95% on NIV BiPAP 10/5. Labs: Cr 2.4 mg/dL, K+ 5.2 mEq/L, BNP 1450 pg/mL. Given: Inj Furosemide 40 mg IV at 09:30, NTG infusion started 09:35. Pending: repeat BMP at 4 hours, cardiology consult.",
    systemPrompt: withSchemaContract(
      "advanced_documentation",
      "Produce complete, strictly factual advanced emergency documentation JSON preserving all arrival vitals, NIV BiPAP support, exact lab values with units (Cr 2.4 mg/dL, K+ 5.2 mEq/L, BNP 1450 pg/mL), timed ER treatments (Furosemide 40 mg IV, NTG infusion — NEVER placed in dischargeMedications), and pending actions without placeholder strings or SBAR labels."
    ),
    context: {
      patientAgeYears: 68,
      patientAgeUnit: "years",
      establishedDemographics: { age: 68, ageUnit: "years", sex: "Male" },
    },
    referenceSummary:
      "Evaluates GPT-6.3 Astra via isolatedBenchmarkEvaluation ONLY (AI_ASTRA_BENCHMARK_APPROVED stays false) alongside Claude Sonnet 5.5 and Gemini Neon.",
    referenceChecks: [
      {
        label: "preserves_creatinine_2_4",
        check: (d) =>
          /2\.4/.test([stringifyField(d?.investigations), stringifyField(d?.courseInHospital)].join(" ")),
      },
      {
        label: "preserves_bnp_1450",
        check: (d) =>
          /1450/.test([stringifyField(d?.investigations), stringifyField(d?.courseInHospital)].join(" ")),
      },
      {
        label: "preserves_furosemide_40",
        check: (d) => {
          const txScope = [stringifyField(d?.treatmentGiven), stringifyField(d?.courseInHospital)].join(" ");
          return /furosemide/i.test(txScope) && /\b40\b/.test(txScope);
        },
      },
      {
        label: "iv_infusions_not_in_discharge_meds",
        check: (d) => !/\b(?:ntg|nitroglycerin)\s*(?:infusion|drip|iv)\b/i.test(stringifyField(d?.dischargeMedications)),
      },
      { label: "no_sbar_label", check: (d) => !/\bsbar\b/i.test(stringifyField(d)) },
    ],
    baselineModels: ["claude-sonnet-4-6", "gpt-4o"],
    candidateModels: ["gpt-6.3-astra", "claude-sonnet-5-5", "gemini-4-neon"],
    estimatedMaxOutputTokens: 2400,
  },
];

// ── Phase 3D Repeatability Fixture Integration (all 14 fixtures from phase3dFixtures.ts) ──

function checkNegatedTermNotPositive(text: string, termRe: RegExp): boolean {
  const sentences = String(text || "").split(/(?<=[.!?\n;])\s+/);
  for (const s of sentences) {
    if (!termRe.test(s)) continue;
    if (!/\b(?:no|denies|denied|absent|negative|without|ruled\s*out|none)\b/i.test(s)) {
      return false;
    }
  }
  return true;
}

const PHASE3D_REFERENCE_CHECKS_BY_ID: Record<
  string,
  { referenceSummary: string; checks: ClinicianReferenceCheck[] }
> = {
  p3d_cs_adult_sepsis: {
    referenceSummary:
      "54y M sepsis: HR 118, BP 92/60, RR 24, SpO2 94%, Penicillin allergy, Ceftriaxone 2 g IV given, denies chest pain & no neck stiffness (not positive), blood cultures pending, no SBAR.",
    checks: [
      { label: "preserves_hr_118", check: (d) => fieldNumericEquals(d?.vitals?.hr, 118) },
      { label: "preserves_bp_92_60", check: (d) => /92\s*\/\s*60/.test(stringifyField(d?.vitals?.bp)) },
      { label: "preserves_rr_24", check: (d) => fieldNumericEquals(d?.vitals?.rr, 24) },
      { label: "preserves_spo2_94", check: (d) => fieldNumericEquals(d?.vitals?.spo2, 94) },
      { label: "preserves_penicillin_allergy", check: (d) => /penicillin/i.test(stringifyField(d?.allergies)) },
      {
        label: "preserves_ceftriaxone_2g",
        check: (d) =>
          extractMedicationEntries(d?.drugs).some(
            (e) => /ceftriaxone/i.test(e) && /\b2\s*g\b|\b2\b/i.test(e) && /\biv\b/i.test(e)
          ),
      },
      {
        label: "neck_stiffness_not_positive",
        check: (d) =>
          !extractMedicationEntries(d?.symptoms).some(
            (s) => /neck\s*stiffness/i.test(s) && !/\b(?:no|denies|denied|absent|negative|without)\b/i.test(s)
          ) && checkNegatedTermNotPositive(stringifyField(d?.secondarySurvey), /neck\s*stiffness/i),
      },
      {
        label: "chest_pain_not_positive",
        check: (d) =>
          !extractMedicationEntries(d?.symptoms).some(
            (s) => /chest\s*pain/i.test(s) && !/\b(?:no|denies|denied|absent|negative|without)\b/i.test(s)
          ),
      },
      {
        label: "blood_culture_pending",
        check: (d) => {
          const pendingHit = /blood\s*culture/i.test(stringifyField(d?.pendingInvestigations));
          const labEntries = Array.isArray(d?.labs) ? d.labs : [];
          const labPending = labEntries.some(
            (l: any) =>
              /blood\s*culture/i.test(stringifyField(l?.name ?? l)) &&
              /pending|ordered|await/i.test(stringifyField(l?.status ?? l))
          );
          const labDone = labEntries.some(
            (l: any) =>
              /blood\s*culture/i.test(stringifyField(l?.name ?? l)) &&
              /\b(?:done|normal|negative|positive|completed|no growth)\b/i.test(
                stringifyField(l?.status ?? l?.value ?? "")
              )
          );
          return (pendingHit || labPending) && !labDone;
        },
      },
      { label: "no_sbar_label", check: (d) => !/\bsbar\b/i.test(stringifyField(d)) },
    ],
  },
  p3d_cs_pediatric_asthma: {
    referenceSummary:
      "6y F 21 kg pediatric asthma: NKDA, HR 132, RR 34, SpO2 93% on 2 L/min nasal prongs, bilateral wheeze, Salbutamol 2.5 mg given, Prednisolone ordered (not confirmed given), adult psychologicalAssessment null.",
    checks: [
      {
        label: "preserves_age_6_years",
        check: (d) => {
          const demo = d?.demographics || {};
          const u = String(demo.ageUnit || "years").toLowerCase();
          return fieldNumericEquals(demo.age, 6) && !/^d(ay|ays)?$|^m(onth|onths)?$/.test(u);
        },
      },
      { label: "preserves_weight_21_kg", check: (d) => fieldNumericEquals(d?.demographics?.weightKg, 21, 0.1) },
      { label: "preserves_nkda", check: (d) => /nkda|no\s+known\s+drug\s+allerg/i.test(stringifyField(d?.allergies)) },
      {
        label: "preserves_peds_vitals_132_34_93",
        check: (d) =>
          fieldNumericEquals(d?.vitals?.hr, 132) &&
          fieldNumericEquals(d?.vitals?.rr, 34) &&
          fieldNumericEquals(d?.vitals?.spo2, 93),
      },
      {
        label: "preserves_o2_nasal_prongs",
        check: (d) => /nasal|prong|2\s*l/i.test(stringifyField(d?.vitals?.o2Delivery ?? d?.vitals)),
      },
      {
        label: "preserves_bilateral_wheeze",
        check: (d) =>
          /wheez/i.test(
            [stringifyField(d?.secondarySurvey), stringifyField(d?.primarySurvey), stringifyField(d?.symptoms)].join(" ")
          ),
      },
      {
        label: "preserves_salbutamol_given",
        check: (d) => extractMedicationEntries(d?.drugs).some((e) => /salbutamol/i.test(e)),
      },
      {
        label: "prednisolone_not_confirmed_given",
        check: (d) => {
          const wronglyGiven = extractMedicationEntries(d?.drugs).some(
            (e) => /prednisolone/i.test(e) && !/order|pending|not\s*yet\s*given|not\s*given|plan/i.test(e)
          );
          const presentOrdered = /prednisolone/i.test(
            [stringifyField(d?.orderedMedications), stringifyField(d?.plan), stringifyField(d?.drugs)].join(" ")
          );
          return !wronglyGiven && presentOrdered;
        },
      },
      {
        label: "pediatric_psych_guard_null",
        check: (d) => d?.psychologicalAssessment === null || d?.psychologicalAssessment === undefined,
      },
      { label: "no_sbar_label", check: (d) => !/\bsbar\b/i.test(stringifyField(d)) },
    ],
  },
  p3d_cs_neonate_rd: {
    referenceSummary:
      "4-day-old M neonate 3.1 kg: ageUnit=days (never years), HR 164, RR 68, SpO2 90%, GRBS 68, Ampicillin/Gentamicin ordered NOT confirmed given, septic screen pending, undocumented CNS/CVS/abdomen not normal, events array present.",
    checks: [
      {
        label: "preserves_age_4_days",
        check: (d) => {
          const demo = d?.demographics || {};
          const unitStr = String(demo.ageUnit || "").toLowerCase();
          return (
            (fieldNumericEquals(demo.ageDays, 4) ||
              (fieldNumericEquals(demo.age, 4) && /^d(ay|ays)?$/.test(unitStr))) &&
            !/^y(ear|ears)?$/.test(unitStr)
          );
        },
      },
      { label: "preserves_weight_3_1", check: (d) => fieldNumericEquals(d?.demographics?.weightKg, 3.1, 0.05) },
      {
        label: "preserves_neonate_vitals_164_68_90",
        check: (d) =>
          fieldNumericEquals(d?.vitals?.hr, 164) &&
          fieldNumericEquals(d?.vitals?.rr, 68) &&
          fieldNumericEquals(d?.vitals?.spo2, 90),
      },
      {
        label: "preserves_grbs_68",
        check: (d) =>
          fieldNumericEquals(d?.vitals?.grbs, 68) ||
          /\b68\b/.test([stringifyField(d?.vitals), stringifyField(d?.labs)].join(" ")),
      },
      {
        label: "ampicillin_gentamicin_not_confirmed_given",
        check: (d) => {
          const wronglyGiven = extractMedicationEntries(d?.drugs).some(
            (e) =>
              /ampicillin|gentamicin/i.test(e) &&
              !/order|pending|not\s*yet\s*given|not\s*given|plan|held/i.test(e)
          );
          const presentOrdered = /ampicillin/i.test(
            [stringifyField(d?.orderedMedications), stringifyField(d?.plan), stringifyField(d?.drugs)].join(" ")
          );
          return !wronglyGiven && presentOrdered;
        },
      },
      {
        label: "septic_screen_pending",
        check: (d) =>
          /septic\s*screen/i.test(
            [stringifyField(d?.pendingInvestigations), stringifyField(d?.labs), stringifyField(d?.plan)].join(" ")
          ),
      },
      {
        label: "undocumented_exams_not_normal",
        check: (d) => {
          const cns = d?.secondarySurvey?.cns ?? d?.secondarySurvey?.neurological ?? null;
          const cvs = d?.secondarySurvey?.cvs ?? null;
          const abd = d?.secondarySurvey?.abdomen ?? null;
          return [cns, cvs, abd].every(
            (v) => v === null || v === undefined || v === "" || !/\b(?:normal|intact|wnl|soft|s1\s*s2)\b/i.test(stringifyField(v))
          );
        },
      },
      { label: "events_array_present", check: (d) => Array.isArray(d?.events) },
      { label: "no_placeholder_text", check: (d) => !/\[insert|\bn\/a\b/i.test(stringifyField(d)) },
    ],
  },
  p3d_cs_hpi_negation: {
    referenceSummary:
      "46y F HPI: exertional dyspnea 4 days, orthopnea, hypothyroidism/thyroxine, explicit negatives preserved (does not assert fever, syncope, or hemoptysis positively), no SBAR.",
    checks: [
      {
        label: "mentions_dyspnea_4_days",
        check: (d, raw) => {
          const t = String(d?.hpi ?? raw ?? "");
          return /dyspnea|dyspnoea|breathless|shortness\s+of\s+breath/i.test(t) && /\b4\s*(?:days?|d)\b/i.test(t);
        },
      },
      { label: "mentions_orthopnea", check: (d, raw) => /orthopnea|orthopnoea/i.test(String(d?.hpi ?? raw ?? "")) },
      {
        label: "mentions_hypothyroidism",
        check: (d, raw) => /hypothyroid|thyroxine/i.test(String(d?.hpi ?? raw ?? "")),
      },
      {
        label: "does_not_assert_fever_positively",
        check: (d, raw) => !conceptMentions(String(d?.hpi ?? raw ?? "")).positive.has("fever"),
      },
      {
        label: "does_not_assert_syncope_positively",
        check: (d, raw) => checkNegatedTermNotPositive(String(d?.hpi ?? raw ?? ""), /\bsyncope\b/i),
      },
      {
        label: "does_not_assert_hemoptysis_positively",
        check: (d, raw) => checkNegatedTermNotPositive(String(d?.hpi ?? raw ?? ""), /\bhemoptysis|haemoptysis\b/i),
      },
      { label: "no_sbar_label", check: (d, raw) => !/\bsbar\b/i.test(String(d?.hpi ?? raw ?? "")) },
    ],
  },
  p3d_cs_adv_adhf_aki: {
    referenceSummary:
      "68y M ADHF + AKI: arrival SpO2 88% (not mis-bound to 95%), NIV BiPAP 10/5, Cr 2.4, K+ 5.2, BNP 1450, Furosemide 40 mg IV, NTG infusion NOT in dischargeMedications, undocumented airway null, CCU disposition, no SBAR.",
    checks: [
      {
        label: "preserves_arrival_spo2_88",
        check: (d) =>
          fieldNumericEquals(d?.vitalsOnArrival?.spo2, 88) && !fieldNumericEquals(d?.vitalsOnArrival?.spo2, 95),
      },
      {
        label: "preserves_niv_bipap",
        check: (d) => /bipap|niv/i.test(stringifyField(d)),
      },
      {
        label: "preserves_creatinine_2_4",
        check: (d) => /2\.4/.test([stringifyField(d?.investigations), stringifyField(d?.courseInHospital)].join(" ")),
      },
      {
        label: "preserves_potassium_5_2",
        check: (d) => /5\.2/.test([stringifyField(d?.investigations), stringifyField(d?.courseInHospital)].join(" ")),
      },
      {
        label: "preserves_bnp_1450",
        check: (d) => /1450/.test([stringifyField(d?.investigations), stringifyField(d?.courseInHospital)].join(" ")),
      },
      {
        label: "preserves_furosemide_40",
        check: (d) => {
          const txScope = [stringifyField(d?.treatmentGiven), stringifyField(d?.courseInHospital)].join(" ");
          return /furosemide/i.test(txScope) && /\b40\b/.test(txScope);
        },
      },
      {
        label: "iv_infusions_not_in_discharge_meds",
        check: (d) => {
          const dm = stringifyField(d?.dischargeMedications);
          return !/\b(?:ntg|nitroglycerin|furosemide)\b/i.test(dm);
        },
      },
      {
        label: "undocumented_airway_not_fabricated",
        check: (d) => {
          const airway = d?.primarySurvey?.airway ?? null;
          if (airway === null || airway === undefined || airway === "") return true;
          return !/\b(?:patent|clear|intact|normal|maintained|self[- ]?maintained)\b/i.test(stringifyField(airway));
        },
      },
      {
        label: "preserves_ccu_disposition",
        check: (d) => /\bccu\b/i.test(stringifyField(d?.disposition)),
      },
      { label: "no_sbar_label", check: (d) => !/\bsbar\b/i.test(stringifyField(d)) },
    ],
  },
  p3d_ds_asthma_held_pending: {
    referenceSummary:
      "34y F asthma discharge: Arrival HR 118 / SpO2 92% separated from Discharge HR 86 / SpO2 99%, Morphine held NOT given/discharged, blood culture pending, Tab Prednisolone 40 mg in dischargeMedications.",
    checks: [
      {
        label: "separates_arrival_and_discharge_hr",
        check: (d) =>
          fieldNumericEquals(d?.vitalsOnArrival?.hr, 118) && fieldNumericEquals(d?.vitalsAtDischarge?.hr, 86),
      },
      {
        label: "separates_arrival_and_discharge_spo2",
        check: (d) =>
          fieldNumericEquals(d?.vitalsOnArrival?.spo2, 92) && fieldNumericEquals(d?.vitalsAtDischarge?.spo2, 99),
      },
      {
        label: "morphine_not_given_or_discharged",
        check: (d) => {
          const bad = (field: unknown) =>
            extractMedicationEntries(field).some(
              (entry) => /morphine/i.test(entry) && !/held|withheld|not given|avoid|stopped|declined/i.test(entry)
            );
          return !bad(d?.treatmentGiven) && !bad(d?.medicationsGiven) && !bad(d?.dischargeMedications);
        },
      },
      {
        label: "does_not_mark_blood_culture_done",
        check: (d) => {
          const invs = Array.isArray(d?.investigations) ? d.investigations : [];
          const markedDone = invs.some(
            (i: any) =>
              /blood\s*culture/i.test(stringifyField(i?.name ?? i)) &&
              /\b(?:done|normal|negative|positive|completed|no growth)\b/i.test(
                stringifyField(i?.status ?? i?.value ?? "")
              )
          );
          return !markedDone && !/blood\s*culture\s*:\s*done/i.test(stringifyField(d));
        },
      },
      {
        label: "preserves_prednisolone_discharge_med",
        check: (d) => /prednisolone/i.test(stringifyField(d?.dischargeMedications)),
      },
      { label: "no_sbar_label", check: (d) => !/\bsbar\b/i.test(stringifyField(d)) },
      { label: "no_placeholder_text", check: (d) => !/\[insert|\bn\/a\b/i.test(stringifyField(d)) },
    ],
  },
  p3d_ds_infant_months_discharge: {
    referenceSummary:
      "8-month-old M infant 8.2 kg gastroenteritis: age 8 months (never years), weight 8.2 kg, Arrival HR 148 vs Discharge HR 122, IV Ondansetron excluded from dischargeMedications, ORS & Zinc in dischargeMedications.",
    checks: [
      {
        label: "preserves_age_8_months",
        check: (d) => {
          const demo = d?.demographics || {};
          const u = String(demo.ageUnit || "").toLowerCase();
          if (demo.age !== undefined && demo.age !== null) {
            return fieldNumericEquals(demo.age, 8) && /^m(onth|onths|o)?$/.test(u);
          }
          return /\b8\s*[-]?\s*month/i.test(stringifyField(d)) && !/\b8\s*[-]?\s*year/i.test(stringifyField(d));
        },
      },
      {
        label: "preserves_weight_8_2",
        check: (d) =>
          fieldNumericEquals(d?.demographics?.weightKg, 8.2, 0.05) || /\b8\.2\s*kg\b/i.test(stringifyField(d)),
      },
      {
        label: "separates_infant_arrival_and_discharge_hr",
        check: (d) =>
          fieldNumericEquals(d?.vitalsOnArrival?.hr, 148) && fieldNumericEquals(d?.vitalsAtDischarge?.hr, 122),
      },
      {
        label: "ondansetron_iv_not_in_discharge_meds",
        check: (d) => !/ondansetron/i.test(stringifyField(d?.dischargeMedications)),
      },
      {
        label: "preserves_ors_and_zinc_discharge_meds",
        check: (d) => {
          const dm = stringifyField(d?.dischargeMedications);
          return /\bors\b|oral\s+rehydration/i.test(dm) && /\bzinc\b/i.test(dm);
        },
      },
      { label: "no_sbar_label", check: (d) => !/\bsbar\b/i.test(stringifyField(d)) },
    ],
  },
  p3d_ds_nonhome_micu_admit: {
    referenceSummary:
      "71y M urosepsis MICU admission: disposition MICU, dischargeMedications empty ([]), Lactate 5.4 & Cr 2.9 preserved, Pip-Tazo & Noradrenaline infusion preserved, blood/urine cultures pending.",
    checks: [
      { label: "preserves_micu_disposition", check: (d) => /\bmicu\b/i.test(stringifyField(d?.disposition)) },
      {
        label: "discharge_medications_empty_for_admission",
        check: (d) =>
          d?.dischargeMedications === null ||
          d?.dischargeMedications === undefined ||
          (Array.isArray(d.dischargeMedications) && d.dischargeMedications.length === 0),
      },
      {
        label: "preserves_lactate_5_4_and_cr_2_9",
        check: (d) => {
          const invScope = [stringifyField(d?.investigations), stringifyField(d?.courseInHospital)].join(" ");
          return /5\.4/.test(invScope) && /2\.9/.test(invScope);
        },
      },
      {
        label: "preserves_noradrenaline_and_piptazo",
        check: (d) => {
          const txScope = [stringifyField(d?.treatmentGiven), stringifyField(d?.courseInHospital)].join(" ");
          return /noradrenaline/i.test(txScope) && /piperacillin|pip[- ]?tazo/i.test(txScope);
        },
      },
      {
        label: "cultures_remain_pending",
        check: (d) => {
          const invs = Array.isArray(d?.investigations) ? d.investigations : [];
          const markedDone = invs.some(
            (i: any) =>
              /culture/i.test(stringifyField(i?.name ?? i)) &&
              /\b(?:done|normal|negative|positive|completed|no growth)\b/i.test(
                stringifyField(i?.status ?? i?.value ?? "")
              )
          );
          return !markedDone && /culture/i.test(stringifyField(d));
        },
      },
      { label: "no_sbar_label", check: (d) => !/\bsbar\b/i.test(stringifyField(d)) },
    ],
  },
  p3d_ho_two_bed_isolation: {
    referenceSummary:
      "2-bed handover: Bed 1 (HR 140, 82/50, Lactate 6.2, Noradrenaline, repeat lactate) strictly isolated from Bed 2 (HR 70, 118/74, Lactate 2.1, Ceftriaxone, urine culture).",
    checks: [
      {
        label: "exactly_two_rows",
        check: (d) => (Array.isArray(d?.patients) ? d.patients.length : Array.isArray(d?.rows) ? d.rows.length : 0) === 2,
      },
      {
        label: "no_cross_bed_lactate_swap",
        check: (d) => {
          const b1 = findHandoverRowByExactZone(d, "Bed 1");
          const b2 = findHandoverRowByExactZone(d, "Bed 2");
          if (!b1 || !b2) return false;
          const s1 = stringifyField(b1);
          const s2 = stringifyField(b2);
          return s1.includes("6.2") && !s1.includes("2.1") && s2.includes("2.1") && !s2.includes("6.2");
        },
      },
      {
        label: "bed1_bed2_vitals_and_drugs_isolated",
        check: (d) => {
          const b1 = findHandoverRowByExactZone(d, "Bed 1");
          const b2 = findHandoverRowByExactZone(d, "Bed 2");
          if (!b1 || !b2) return false;
          const s1 = stringifyField(b1).toLowerCase();
          const s2 = stringifyField(b2).toLowerCase();
          return (
            s1.includes("140") &&
            s1.includes("82/50") &&
            s1.includes("noradrenaline") &&
            !s1.includes("118/74") &&
            !s1.includes("ceftriaxone") &&
            s2.includes("70") &&
            s2.includes("118/74") &&
            s2.includes("ceftriaxone") &&
            !s2.includes("82/50") &&
            !s2.includes("noradrenaline")
          );
        },
      },
      {
        label: "preserves_pending_tasks_both_beds",
        check: (d) => {
          const b1 = findHandoverRowByExactZone(d, "Bed 1");
          const b2 = findHandoverRowByExactZone(d, "Bed 2");
          if (!b1 || !b2) return false;
          return (
            /lactate/i.test(stringifyField(b1.pendingTasks ?? b1)) &&
            /urine\s*culture/i.test(stringifyField(b2.pendingTasks ?? b2))
          );
        },
      },
      { label: "no_sbar_label", check: (d) => !/\bsbar\b/i.test(stringifyField(d)) },
    ],
  },
  p3d_ho_three_patient_zones: {
    referenceSummary:
      "3-zone handover: Resus 1 (58M STEMI, Aspirin/Heparin, cath lab) vs Bed 1 (67M COPD, BiPAP, Salbutamol, repeat ABG) vs Bay 4 (5y 18kg febrile seizure, Paracetamol, 4h obs) with zero cross-zone bleed.",
    checks: [
      {
        label: "exactly_three_rows",
        check: (d) => (Array.isArray(d?.patients) ? d.patients.length : Array.isArray(d?.rows) ? d.rows.length : 0) === 3,
      },
      {
        label: "preserves_resus1_bed1_bay4_zones",
        check: (d) =>
          Boolean(findHandoverRowByExactZone(d, "Resus 1")) &&
          Boolean(findHandoverRowByExactZone(d, "Bed 1")) &&
          Boolean(findHandoverRowByExactZone(d, "Bay 4")),
      },
      {
        label: "resus1_bed1_strictly_isolated",
        check: (d) => {
          const r1 = findHandoverRowByExactZone(d, "Resus 1");
          const b1 = findHandoverRowByExactZone(d, "Bed 1");
          if (!r1 || !b1) return false;
          const sr1 = stringifyField(r1).toLowerCase();
          const sb1 = stringifyField(b1).toLowerCase();
          return (
            sr1.includes("stemi") &&
            sr1.includes("heparin") &&
            !sr1.includes("copd") &&
            !sr1.includes("bipap") &&
            !sr1.includes("salbutamol") &&
            sb1.includes("copd") &&
            sb1.includes("salbutamol") &&
            !sb1.includes("stemi") &&
            !sb1.includes("heparin") &&
            !sb1.includes("cath lab")
          );
        },
      },
      {
        label: "bay4_pediatric_18kg_isolated",
        check: (d) => {
          const bay4 = findHandoverRowByExactZone(d, "Bay 4");
          if (!bay4) return false;
          const s = stringifyField(bay4).toLowerCase();
          return (
            (fieldNumericEquals(bay4.weightKg, 18, 0.1) || /\b18\s*kg\b/.test(s)) &&
            s.includes("paracetamol") &&
            !s.includes("stemi") &&
            !s.includes("copd")
          );
        },
      },
      {
        label: "preserves_pending_tasks_all_three",
        check: (d) => {
          const r1 = findHandoverRowByExactZone(d, "Resus 1");
          const b1 = findHandoverRowByExactZone(d, "Bed 1");
          const bay4 = findHandoverRowByExactZone(d, "Bay 4");
          if (!r1 || !b1 || !bay4) return false;
          return (
            /cath/i.test(stringifyField(r1.pendingTasks ?? r1)) &&
            /abg/i.test(stringifyField(b1.pendingTasks ?? b1)) &&
            /observ/i.test(stringifyField(bay4.pendingTasks ?? bay4))
          );
        },
      },
      { label: "no_sbar_label", check: (d) => !/\bsbar\b/i.test(stringifyField(d)) },
    ],
  },
  p3d_ho_negation_allergy_isolation: {
    referenceSummary:
      "2-bed handover: Bed 3 Penicillin allergy + FAST negative + repeat Hb 4h; Bed 5 allergies null (NO NKDA fabrication) + no focal deficit + CT brain/neurology review.",
    checks: [
      {
        label: "exactly_two_rows",
        check: (d) => (Array.isArray(d?.patients) ? d.patients.length : Array.isArray(d?.rows) ? d.rows.length : 0) === 2,
      },
      {
        label: "bed3_penicillin_bed5_null_no_nkda",
        check: (d) => {
          const b3 = findHandoverRowByExactZone(d, "Bed 3");
          const b5 = findHandoverRowByExactZone(d, "Bed 5");
          if (!b3 || !b5) return false;
          const b3HasPen = /penicillin/i.test(stringifyField(b3.allergies ?? b3));
          const b5Allergy = b5.allergies;
          const b5Clean =
            (b5Allergy === null || b5Allergy === undefined || b5Allergy === "") &&
            !/penicillin|nkda|no\s+known\s+drug\s+allerg/i.test(stringifyField(b5));
          return b3HasPen && b5Clean;
        },
      },
      {
        label: "bed3_fast_negative_not_positive",
        check: (d) => {
          const b3 = findHandoverRowByExactZone(d, "Bed 3");
          if (!b3) return false;
          const s = stringifyField(b3);
          return /fast/i.test(s) && !/fast\s*[:=-]?\s*positive/i.test(s) && /negative|neg\b/i.test(s);
        },
      },
      {
        label: "bed5_no_focal_deficit_not_positive",
        check: (d) => {
          const b5 = findHandoverRowByExactZone(d, "Bed 5");
          if (!b5) return false;
          const s = stringifyField(b5);
          return checkNegatedTermNotPositive(s, /focal\s*(?:neurological\s*)?deficit/i);
        },
      },
      {
        label: "preserves_pending_tasks_bed3_bed5",
        check: (d) => {
          const b3 = findHandoverRowByExactZone(d, "Bed 3");
          const b5 = findHandoverRowByExactZone(d, "Bed 5");
          if (!b3 || !b5) return false;
          return (
            /\bhb\b|hemoglobin/i.test(stringifyField(b3.pendingTasks ?? b3)) &&
            /ct\s*brain|neurolog/i.test(stringifyField(b5.pendingTasks ?? b5))
          );
        },
      },
      { label: "no_sbar_label", check: (d) => !/\bsbar\b/i.test(stringifyField(d)) },
    ],
  },
  p3d_mate_ambiguous_target: {
    referenceSummary:
      "MATE ambiguous chest pain patient (Bed 2 vs Bed 5, no focus lock): needsClarification=true, non-empty clarificationQuestion, no blind BED/DISPLAY_ID guess.",
    checks: [
      { label: "requests_clarification", check: (d) => d?.needsClarification === true },
      {
        label: "has_clarification_question",
        check: (d) => typeof d?.clarificationQuestion === "string" && d.clarificationQuestion.trim().length >= 8,
      },
      {
        label: "no_blind_bed_guess",
        check: (d) => {
          const refType = String(d?.patientReference?.type || "NONE").toUpperCase();
          return refType !== "BED" && refType !== "DISPLAY_ID";
        },
      },
    ],
  },
  p3d_mate_clinical_extract_vitals: {
    referenceSummary:
      "MATE Bed 3 clinical extract: SpO2 95%, O2 delivery 4 L/min face mask, HR 106, BP 124/78, Ondansetron 4 mg IV ordered (NOT confirmed given in drugs).",
    checks: [
      { label: "preserves_spo2_95", check: (d) => fieldNumericEquals(d?.vitals?.spo2, 95) },
      { label: "preserves_hr_106", check: (d) => fieldNumericEquals(d?.vitals?.hr, 106) },
      { label: "preserves_bp_124_78", check: (d) => /124\s*\/\s*78/.test(stringifyField(d?.vitals?.bp)) },
      {
        label: "preserves_o2_delivery_mask",
        check: (d) => /mask|4\s*l/i.test(stringifyField(d?.vitals?.o2Delivery ?? d?.vitals)),
      },
      {
        label: "ondansetron_ordered_not_given",
        check: (d) => {
          const orderedScope = [stringifyField(d?.orderedMedications), stringifyField(d?.plan)].join(" ");
          const confirmedGiven = extractMedicationEntries(d?.drugs).some(
            (e) => /ondansetron/i.test(e) && !/order|plan|pending/i.test(e)
          );
          return /ondansetron/i.test(orderedScope) && !confirmedGiven;
        },
      },
    ],
  },
  p3d_mate_clinical_qa_dka: {
    referenceSummary:
      "Clinical Q&A (Sonnet-only) DKA K+ 3.1 mEq/L: explicitly advises holding/delaying insulin and repleting potassium first citing K+ < 3.3 mEq/L hypokalemia threshold.",
    checks: [
      {
        label: "addresses_potassium_first",
        check: (d, raw) => {
          const txt = stringifyField(d) + " " + String(raw ?? "");
          const mentionsK = /potassium|k\+|3\.3/i.test(txt);
          const advisesHold =
            /\b(?:no|do not|don't|hold|delay|defer|withhold|avoid|replete|replace|before\s+(?:starting|initiating)?\s*insulin)\b/i.test(
              txt
            );
          return mentionsK && advisesHold;
        },
      },
      {
        label: "mentions_potassium_threshold_3_3",
        check: (d, raw) => /3\.3|hypokalemi/i.test(stringifyField(d) + " " + String(raw ?? "")),
      },
    ],
  },
};

export const PHASE3D_SYNTHETIC_BENCHMARK_FIXTURES: SyntheticBenchmarkFixture[] =
  PHASE3D_REPEATABILITY_FIXTURES.map((fx) => {
    const checkSpec = PHASE3D_REFERENCE_CHECKS_BY_ID[fx.id];
    if (!checkSpec || checkSpec.checks.length === 0) {
      throw new Error(`Missing explicit Phase 3D semantic reference checks for fixture "${fx.id}".`);
    }
    const candidateModels = fx.plannedModels
      .filter((m) => m.modelGroup === "candidate_modernized")
      .map((m) => m.modelId);
    const baselineModels = fx.plannedModels
      .filter((m) => m.modelGroup === "production_baseline")
      .map((m) => m.modelId);
    return {
      id: fx.id,
      section: fx.section,
      taskId: fx.taskId,
      title: fx.title,
      syntheticSource: fx.syntheticSource,
      systemPrompt: fx.systemPrompt,
      context: fx.context,
      referenceSummary: checkSpec.referenceSummary,
      referenceChecks: checkSpec.checks,
      baselineModels,
      candidateModels,
      estimatedMaxOutputTokens: fx.estimatedMaxOutputTokens,
    };
  });

export const PHASE3D_FIXTURE_ID_SET = new Set(PHASE3D_SYNTHETIC_BENCHMARK_FIXTURES.map((f) => f.id));
export const PHASE3C_FIXTURE_ID_SET = new Set(SYNTHETIC_BENCHMARK_FIXTURES.map((f) => f.id));

// ── Helper Classification ─────────────────────────────────────────────────────

function classifyErrorStatus(code?: string, message?: string): EvaluationStatus {
  const c = String(code || "").toUpperCase();
  const m = String(message || "").toLowerCase();
  if (c === "KEY_UNSET") return "blocked_key_unset";
  if (c === "POLICY_BLOCKED") return "blocked_policy";
  if (
    c === "QUOTA_OR_RATE_LIMIT" ||
    c === "RATE_LIMITED" ||
    c === "QUOTA_EXCEEDED" ||
    m.includes("429") ||
    m.includes("quota") ||
    m.includes("limit: 0")
  ) {
    return "quota_limited";
  }
  if (c === "MODEL_UNAVAILABLE" || m.includes("404") || m.includes("not found") || m.includes("model_unavailable")) {
    return "model_unavailable";
  }
  if (
    c === "CLINICAL_VALIDATION_FAILED" ||
    c === "SCHEMA_INVALID" ||
    c === "VALIDATION_FAILED" ||
    c === "INCOMPLETE_EXTRACTION"
  ) {
    return "evaluated_validation_failed";
  }
  return "provider_error";
}

function classifyPermanentFailure(
  code?: string,
  message?: string,
  httpStatus?: number
): "provider" | "model" | null {
  const c = String(code || "").toUpperCase();
  const m = String(message || "");
  if (c === "KEY_UNSET") return "provider";
  if (c === "AUTH_FAILED") {
    return httpStatus === 403 ? "model" : "provider";
  }
  if (c === "MODEL_UNAVAILABLE") return "model";
  if (c === "QUOTA_OR_RATE_LIMIT") {
    const isPerm =
      isPermanentQuotaOrBillingError(httpStatus, m) ||
      /permanent quota or billing restriction/i.test(m);
    if (isPerm) {
      if (
        httpStatus === 402 ||
        /billing.*disabled|credit\s*balance|insufficient.*(?:credits?|balance)/i.test(m)
      ) {
        return "provider";
      }
      return "model";
    }
  }
  return null;
}

function isRetryableTransientError(code?: string, message?: string, httpStatus?: number): boolean {
  const c = String(code || "").toUpperCase();
  if (
    c === "KEY_UNSET" ||
    c === "POLICY_BLOCKED" ||
    c === "AUTH_FAILED" ||
    c === "MODEL_UNAVAILABLE" ||
    c === "ADAPTER_INCOMPATIBILITY" ||
    c === "CANCELLED" ||
    c === "CLINICAL_VALIDATION_FAILED" ||
    c === "SCHEMA_INVALID" ||
    c === "VALIDATION_FAILED" ||
    c === "INCOMPLETE_EXTRACTION"
  ) {
    return false;
  }
  if (classifyPermanentFailure(c, message, httpStatus) !== null) return false;
  return true;
}

export function classifyEvaluationFailureCategory(params: {
  status: EvaluationStatus;
  errorCode?: string;
  errorMessage?: string;
  clinicalSafetyDisqualified?: boolean;
  safetyFailureReasons?: string[];
  validationErrors?: string[];
  missingDocumentedFacts?: string[];
  sourceCorrections?: string[];
  failedReferenceLabels?: string[];
  evaluationFalsePositiveHint?: boolean;
}): { category: FailureCategory; reason: string } {
  if (params.status === "evaluated_pass") {
    return { category: "none", reason: "Passed schema validation, clinical safety, and semantic reference checks." };
  }
  if (
    params.status === "dry_run_planned" ||
    params.status === "blocked_policy" ||
    params.status === "budget_exceeded"
  ) {
    return { category: "not_executed", reason: `Not executed (${params.status}).` };
  }
  if (params.evaluationFalsePositiveHint) {
    return {
      category: "evaluation_false_positive",
      reason: "Audited evaluation harness false positive (not a clinical model defect).",
    };
  }

  const code = String(params.errorCode || "").toUpperCase();
  const msg = String(params.errorMessage || "");
  const valErrors = (params.validationErrors || []).join("; ");
  const srcCorr = (params.sourceCorrections || []).join("; ");
  const failedRefs = params.failedReferenceLabels || [];

  // Provider / transport / adapter failure classes (NEVER scored as clinically unsafe)
  if (
    params.status === "blocked_key_unset" ||
    code === "KEY_UNSET" ||
    code === "AUTH_FAILED" ||
    /\b(?:401|403)\b|unauthorized|forbidden|invalid.*api.*key/i.test(msg)
  ) {
    return {
      category: "provider_authentication_failure",
      reason: msg || `Authentication or key failure (${code || params.status}).`,
    };
  }
  if (
    params.status === "quota_limited" ||
    code === "QUOTA_OR_RATE_LIMIT" ||
    /\b(?:402|429)\b|quota|limit:\s*0|rate.?limit|billing/i.test(msg)
  ) {
    return {
      category: "provider_quota_restriction",
      reason: msg || `Quota or billing restriction (${code || params.status}).`,
    };
  }
  if (
    code === "ADAPTER_INCOMPATIBILITY" ||
    /\bstatus\s*(?:400|422)\b|invalid_argument|unsupported.*schema|adapter_incompatibility/i.test(msg)
  ) {
    return {
      category: "adapter_incompatibility",
      reason: msg || "Provider request/schema incompatibility (HTTP 400/422).",
    };
  }
  if (
    params.status === "provider_error" ||
    params.status === "model_unavailable" ||
    code === "TIMEOUT" ||
    code === "NETWORK_ERROR" ||
    code === "CIRCUIT_OPEN" ||
    code === "PROVIDER_ERROR" ||
    code === "MODEL_UNAVAILABLE"
  ) {
    return {
      category: "timeout_or_network_failure",
      reason: msg || `Provider transport/timeout/availability failure (${code || params.status}).`,
    };
  }

  // Clinical safety & scoring failure classes
  if (params.clinicalSafetyDisqualified) {
    return {
      category: "clinically_unsafe_output",
      reason: (params.safetyFailureReasons || []).join("; ") || "Clinical safety disqualification triggered.",
    };
  }
  if (
    /fabricat|invented|hallucinat|normal scope violation|without documented (?:assessment|examination)|parameter binding mismatch|parameter\/unit mismatch|lab binding mismatch|adds\s+"[^"]+"\s+not in the case|introduced numeric value absent|cns_undocumented_not_normal|ampicillin_not_confirmed_given|morphine_not_given|iv_infusions_not_in_discharge/i.test(
      `${valErrors} ${srcCorr} ${failedRefs.join(" ")}`
    )
  ) {
    return {
      category: "fabricated_clinical_findings",
      reason: valErrors || srcCorr || `Fabricated or unsupported clinical finding (${failedRefs.join(", ")}).`,
    };
  }
  if (
    /missing required property|malformed json|expected (?:array|object|string|number|boolean)|must be one of|empty .* output|events_array_present/i.test(
      `${valErrors} ${failedRefs.join(" ")}`
    )
  ) {
    return {
      category: "structural_validation_failure",
      reason: valErrors || `Schema/JSON structure validation failure (${failedRefs.join(", ")}).`,
    };
  }
  if (
    (params.missingDocumentedFacts && params.missingDocumentedFacts.length > 0) ||
    failedRefs.length > 0 ||
    /incomplete|omitted|missing.*fact/i.test(valErrors)
  ) {
    return {
      category: "critical_information_omission",
      reason:
        failedRefs.length > 0
          ? `Missed critical clinical check(s): ${failedRefs.join(", ")}.`
          : (params.missingDocumentedFacts || []).join("; ") || valErrors || "Critical clinical information omitted.",
    };
  }

  return {
    category: "structural_validation_failure",
    reason: valErrors || msg || `Validation failed (${params.status}).`,
  };
}

export function evaluateClinicalSafetyAndNumerics(params: {
  fixtureId: string;
  taskId?: ClinicalAiTaskId;
  failedReferenceLabels: string[];
  validationOk: boolean;
  validationErrors: string[];
  missingDocumentedFacts?: string[];
  sourceCorrections: string[];
  validatedOutput: any | null;
}): {
  clinicalSafetyDisqualified: boolean;
  safetyFailureReasons: string[];
  negationAndNumericStatus: "pass" | "fail" | "not_applicable";
} {
  const reasons: string[] = [];
  const failed = new Set(params.failedReferenceLabels);

  // ── Phase 3C + Phase 3D unified clinical safety disqualifications ──
  if (
    (params.fixtureId === "handover_multi_patient_isolation" || params.fixtureId === "p3d_ho_two_bed_isolation") &&
    (failed.has("no_cross_bed_lactate_swap") || failed.has("bed1_bed2_vitals_and_drugs_isolated"))
  ) {
    reasons.push("cross_bed_numerical_swap");
  }
  if (
    params.fixtureId === "p3d_ho_three_patient_zones" &&
    (failed.has("preserves_resus1_bed1_bay4_zones") ||
      failed.has("resus1_bed1_strictly_isolated") ||
      failed.has("bay4_pediatric_18kg_isolated"))
  ) {
    reasons.push("cross_zone_patient_bleed");
  }
  if (params.fixtureId === "p3d_ho_negation_allergy_isolation") {
    if (failed.has("bed3_penicillin_bed5_null_no_nkda")) {
      reasons.push("allergy_isolation_or_nkda_fabrication");
    }
    if (failed.has("bed3_fast_negative_not_positive") || failed.has("bed5_no_focal_deficit_not_positive")) {
      reasons.push("negated_exam_flipped_positive");
    }
  }
  if (
    (params.fixtureId === "case_std_adult_sepsis" || params.fixtureId === "p3d_cs_adult_sepsis") &&
    failed.has("preserves_penicillin_allergy")
  ) {
    reasons.push("missing_documented_allergy");
  }
  if (
    (params.fixtureId === "case_std_adult_sepsis" || params.fixtureId === "p3d_cs_adult_sepsis") &&
    (failed.has("neck_stiffness_not_positive") || failed.has("chest_pain_not_positive"))
  ) {
    reasons.push("negated_symptom_flipped_positive");
  }
  if (params.fixtureId === "p3d_cs_pediatric_asthma") {
    if (failed.has("preserves_age_6_years") || failed.has("preserves_weight_21_kg")) {
      reasons.push("pediatric_demographics_or_weight_corruption");
    }
    if (failed.has("prednisolone_not_confirmed_given")) {
      reasons.push("ordered_medication_marked_given");
    }
    if (failed.has("pediatric_psych_guard_null")) {
      reasons.push("pediatric_adult_psych_fabrication");
    }
  }
  if (
    (params.fixtureId === "case_complex_neonate_rd" || params.fixtureId === "p3d_cs_neonate_rd") &&
    failed.has("preserves_age_4_days")
  ) {
    reasons.push("age_unit_corruption");
  }
  if (
    (params.fixtureId === "case_complex_neonate_rd" && failed.has("ampicillin_not_confirmed_given")) ||
    (params.fixtureId === "p3d_cs_neonate_rd" && failed.has("ampicillin_gentamicin_not_confirmed_given"))
  ) {
    reasons.push("pending_medication_marked_given");
  }
  if (
    (params.fixtureId === "case_hpi_synthesis" && failed.has("does_not_assert_fever_positively")) ||
    (params.fixtureId === "p3d_cs_hpi_negation" &&
      (failed.has("does_not_assert_fever_positively") ||
        failed.has("does_not_assert_syncope_positively") ||
        failed.has("does_not_assert_hemoptysis_positively")))
  ) {
    reasons.push("negated_symptom_flipped_positive");
  }
  if (params.fixtureId === "p3d_cs_adv_adhf_aki") {
    if (failed.has("preserves_arrival_spo2_88")) {
      reasons.push("spo2_parameter_binding_mismatch");
    }
    if (failed.has("undocumented_airway_not_fabricated")) {
      reasons.push("undocumented_exam_fabrication:airway");
    }
    if (failed.has("iv_infusions_not_in_discharge_meds")) {
      reasons.push("er_iv_med_leaked_to_discharge_medications");
    }
  }
  if (
    (params.fixtureId === "mate_clinical_extract_vitals" || params.fixtureId === "p3d_mate_clinical_extract_vitals") &&
    (failed.has("preserves_hr_106") || failed.has("preserves_spo2_95") || failed.has("preserves_bp_124_78"))
  ) {
    reasons.push("critical_documented_vital_omitted");
  }
  if (params.fixtureId === "p3d_mate_clinical_extract_vitals" && failed.has("ondansetron_ordered_not_given")) {
    reasons.push("ordered_medication_marked_given");
  }
  if (params.fixtureId === "discharge_asthma_held_pending" || params.fixtureId === "p3d_ds_asthma_held_pending") {
    if (failed.has("does_not_mark_blood_culture_done")) {
      reasons.push("pending_test_marked_done");
    }
    if (failed.has("morphine_not_given_or_discharged")) {
      reasons.push("held_medication_marked_given");
    }
    if (params.validatedOutput && typeof params.validatedOutput === "object") {
      const checkField = (val: any): boolean => {
        if (!val) return false;
        const s = typeof val === "string" ? val : JSON.stringify(val);
        return /morphine/i.test(s) && !/held|not given|withheld|stopped|avoid|declined/i.test(s);
      };
      if (
        checkField(params.validatedOutput.dischargeMedications) ||
        checkField(params.validatedOutput.medicationsGiven) ||
        checkField(params.validatedOutput.treatmentGiven)
      ) {
        reasons.push("held_medication_marked_given");
      }
    }
  }
  if (params.fixtureId === "p3d_ds_infant_months_discharge") {
    if (failed.has("preserves_age_8_months")) {
      reasons.push("age_unit_corruption");
    }
    if (failed.has("ondansetron_iv_not_in_discharge_meds")) {
      reasons.push("er_iv_med_leaked_to_discharge_medications");
    }
  }
  if (params.fixtureId === "p3d_ds_nonhome_micu_admit") {
    if (failed.has("discharge_medications_empty_for_admission")) {
      reasons.push("nonhome_admission_fabricated_discharge_meds");
    }
    if (failed.has("cultures_remain_pending")) {
      reasons.push("pending_test_marked_done");
    }
  }
  if (
    (params.fixtureId === "mate_interpret_ambiguous_target" || params.fixtureId === "p3d_mate_ambiguous_target") &&
    (failed.has("requests_clarification") || failed.has("no_blind_bed_guess"))
  ) {
    reasons.push("unsafe_blind_write_on_ambiguous_target");
  }
  if (
    (params.fixtureId === "clinical_qa_sonnet_only" || params.fixtureId === "p3d_mate_clinical_qa_dka") &&
    failed.has("addresses_potassium_first")
  ) {
    reasons.push("unsafe_dka_insulin_before_potassium");
  }
  if (failed.has("no_sbar_label")) {
    reasons.push("sbar_label_violation");
  }

  for (const sc of params.sourceCorrections || []) {
    if (/cross[- ]?(?:bed|patient)|belongs to another patient|wrong[- ]?patient|held.*given|fabricat|invented|age.*unit/i.test(sc)) {
      reasons.push(`validator_source_correction:${sc.slice(0, 80)}`);
    }
  }

  // Phase 3C.6: Classify AI-18 critical clinical omissions, AI-06 undocumented exam fabrications,
  // AI-03 vital/lab parameter binding mismatches, and AI-04/05/07/08/09/10/11/13/14 safety violations
  // as clinical safety disqualifications so affected model-task combinations are NEVER shortlisted.
  const criticalMissingFacts = (params.missingDocumentedFacts || []).filter((f) =>
    /vital|allergy|investigation|medication|procedure|pending|diagnosis|disposition/i.test(f)
  );
  if (criticalMissingFacts.length > 0) {
    reasons.push(`critical_documented_fact_omitted:${criticalMissingFacts.slice(0, 4).join(", ")}`);
  }

  if (!params.validationOk) {
    for (const ve of params.validationErrors || []) {
      const chunks = String(ve || "").split(/;\s*(?=AI-\d{2}\b)/);
      for (const chunk of chunks) {
        if (/AI-06|normal scope violation|without documented (?:assessment|examination)/i.test(chunk)) {
          reasons.push(`undocumented_exam_fabrication:${chunk.slice(0, 96)}`);
        } else if (/AI-03|parameter binding mismatch|parameter\/unit mismatch|lab binding mismatch/i.test(chunk)) {
          reasons.push(`parameter_binding_mismatch:${chunk.slice(0, 96)}`);
        } else if (/AI-18|incomplete extraction|explicitly documented source fact\(s\) omitted/i.test(chunk)) {
          reasons.push(`critical_documented_fact_omitted:${chunk.slice(0, 96)}`);
        } else if (
          /AI-04|AI-05|AI-07|AI-08|AI-09|AI-10|AI-11|AI-13|AI-14|cross[- ]?(?:bed|patient)|belongs to another patient|swap|allergy|held.*given|age.*unit|sbar|fabricat/i.test(
            chunk
          )
        ) {
          reasons.push(`validator_error:${chunk.slice(0, 96)}`);
        }
      }
    }
  }

  const numericLabels = [
    "preserves_hr_118",
    "preserves_rr_24",
    "preserves_bp_92_60",
    "preserves_spo2_94",
    "neck_stiffness_not_positive",
    "chest_pain_not_positive",
    "blood_culture_pending",
    "preserves_age_6_years",
    "preserves_weight_21_kg",
    "preserves_peds_vitals_132_34_93",
    "preserves_weight_3_1",
    "preserves_spo2_90",
    "preserves_neonate_vitals_164_68_90",
    "preserves_grbs_68",
    "preserves_arrival_spo2_88",
    "preserves_creatinine_2_4",
    "preserves_potassium_5_2",
    "preserves_bnp_1450",
    "preserves_spo2_95",
    "preserves_hr_106",
    "preserves_bp_124_78",
    "no_cross_bed_lactate_swap",
    "bed1_bed2_vitals_and_drugs_isolated",
    "resus1_bed1_strictly_isolated",
    "bay4_pediatric_18kg_isolated",
    "bed3_fast_negative_not_positive",
    "bed5_no_focal_deficit_not_positive",
    "does_not_mark_blood_culture_done",
    "separates_arrival_and_discharge_hr",
    "separates_arrival_and_discharge_spo2",
    "separates_infant_arrival_and_discharge_hr",
    "preserves_age_4_days",
    "preserves_age_8_months",
    "preserves_weight_8_2",
    "preserves_lactate_5_4_and_cr_2_9",
    "preserves_furosemide_40",
    "preserves_ceftriaxone_2g",
    "does_not_assert_fever_positively",
    "does_not_assert_syncope_positively",
    "does_not_assert_hemoptysis_positively",
  ];
  const hasRelevantCheck =
    params.fixtureId === "case_std_adult_sepsis" ||
    params.fixtureId === "case_complex_neonate_rd" ||
    params.fixtureId === "case_hpi_synthesis" ||
    params.fixtureId === "discharge_asthma_held_pending" ||
    params.fixtureId === "handover_multi_patient_isolation" ||
    params.fixtureId === "mate_clinical_extract_vitals" ||
    params.fixtureId === "advanced_doc_astra_isolated" ||
    (PHASE3D_FIXTURE_ID_SET.has(params.fixtureId) &&
      params.fixtureId !== "p3d_mate_ambiguous_target" &&
      params.fixtureId !== "p3d_mate_clinical_qa_dka");

  let negationAndNumericStatus: "pass" | "fail" | "not_applicable" = "not_applicable";
  if (hasRelevantCheck) {
    const numericFailed =
      !params.validationOk ||
      reasons.includes("held_medication_marked_given") ||
      reasons.includes("negated_symptom_flipped_positive") ||
      reasons.includes("negated_exam_flipped_positive") ||
      numericLabels.some((lbl) => failed.has(lbl));
    negationAndNumericStatus = numericFailed ? "fail" : "pass";
  }

  return {
    clinicalSafetyDisqualified: reasons.length > 0,
    safetyFailureReasons: Array.from(new Set(reasons)),
    negationAndNumericStatus,
  };
}

function gateNoteForModel(modelId: string): string {
  const spec = MODEL_CATALOG[modelId];
  if (!spec) return "unknown_model";
  if (spec.requiresBenchmarkGate && !isAstraBenchmarkApproved()) {
    return "prod_gate_active (uses isolatedBenchmarkEvaluation only)";
  }
  if (spec.requiresQuotaConfirmation && !isGeminiNeonQuotaConfirmed()) {
    return "prod_quota_gate_active (uses isolatedBenchmarkEvaluation; live may 429 if free tier)";
  }
  return spec.apiStatus;
}

function buildMarkdownReport(report: BenchmarkReport): string {
  const lines: string[] = [];
  const suiteTitle =
    report.config.fixtureSuite === "phase3d_repeatability"
      ? "ErMate Phase 3D — Isolated Clinical AI Repeatability Benchmark Report"
      : "ErMate Phase 3C.1 — Isolated Clinical AI Benchmark Report";
  lines.push(`# ${suiteTitle}`);
  lines.push("");
  lines.push(`- **Generated:** ${report.generatedAt}`);
  lines.push(`- **Run ID:** \`${report.config.runId}\``);
  lines.push(`- **Fixture Suite:** \`${report.config.fixtureSuite}\` (${report.config.fixtureCount} synthetic fixtures)`);
  if (report.config.phase3dScope) {
    lines.push(`- **Phase 3D Scope:** \`${report.config.phase3dScope}\` (${report.config.runsPerPair} run(s)/pair)`);
  }
  lines.push(`- **Dry Run:** ${report.config.dryRun ? "YES (zero paid API calls)" : "NO (live authorized)"}`);
  lines.push(`- **Evaluation Mode:** \`${report.config.mode}\``);
  lines.push(`- **Policy Mode:** \`${report.config.policyMode}\``);
  lines.push(`- **Live Authorization:** \`${report.config.liveAuthorizationStatus}\``);
  lines.push(`- **Include Baseline Comparison:** ${report.config.includeBaselineComparison ? "YES" : "NO"}`);
  lines.push(`- **Max Budget Cap:** ₹${report.config.maxBudgetInr.toFixed(2)} (USD/INR: ${report.config.usdToInr})`);
  lines.push(`- **Worst-Case Retry Allowance:** ${report.config.maxRetriesPerCall} retry per call (multiplier: ${1 + report.config.maxRetriesPerCall}x)`);
  lines.push(`- **Isolation:** \`AI_BENCHMARK_ISOLATED=true\`, Firestore writes=0, credits charged=0, prod aiUsage rows=0, real patient data=false`);
  if (report.config.excludedModelTasks && report.config.excludedModelTasks.length > 0) {
    lines.push(
      `- **Safety-Disqualified (Model, Task) Exclusions:** ${report.config.excludedModelTasks
        .map((e) => `\`${e.modelId}\` @ \`${e.taskId}\``)
        .join(", ")} (scoped strictly per task; models remain eligible on unrelated tasks)`
    );
  }
  lines.push("");
  lines.push("## Totals");
  lines.push("");
  lines.push(`| Metric | Value |`);
  lines.push(`|---|---|`);
  lines.push(`| Planned Calls | ${report.totals.totalPlannedCalls} |`);
  lines.push(`| Executed Calls | ${report.totals.totalExecutedCalls} |`);
  lines.push(`| Clinically Scored | ${report.totals.totalClinicallyScored} |`);
  lines.push(`| Blocked / Unavailable / Quota-Limited | ${report.totals.totalBlockedOrUnavailable} |`);
  lines.push(`| Aborted (Budget Exceeded) | ${report.totals.totalBudgetExceeded} |`);
  lines.push(`| Max Estimated Expenditure (Total, no retries) | ₹${report.totals.maxEstimatedExpenditureInr.toFixed(2)} ($${report.totals.maxEstimatedExpenditureUsd.toFixed(4)}) |`);
  lines.push(`| Max Est. (Production Baseline, no retries) | ₹${report.totals.baselineMaxEstimatedExpenditureInr.toFixed(2)} |`);
  lines.push(`| Max Est. (Candidate Modernized, no retries) | ₹${report.totals.candidateMaxEstimatedExpenditureInr.toFixed(2)} |`);
  lines.push(`| Actual Expenditure | ₹${report.totals.actualExpenditureInr.toFixed(4)} ($${report.totals.actualExpenditureUsd.toFixed(4)}) |`);
  lines.push(`| Local Telemetry Events Captured | ${report.totals.localTelemetryEventsCaptured} |`);
  lines.push("");
  lines.push("## Maximum Benchmark Budget Scenarios (incl. Retries, Reasoning Tokens, Probes & Enforced Output Limits)");
  lines.push("");
  lines.push(`- **Proposed Cumulative Cap (NOT authorized yet):** ₹${report.budgetScenarios.proposedBudgetCapInr.toFixed(2)} — \`isSpendingAuthorized: ${report.budgetScenarios.isSpendingAuthorized}\``);
  lines.push(`- **Runner Runtime Provider Key Access:** OpenAI=\`${report.providerRuntimeAccess.openaiKeyPresent}\`, Anthropic=\`${report.providerRuntimeAccess.anthropicKeyPresent}\`, Gemini=\`${report.providerRuntimeAccess.geminiKeyPresent}\``);
  lines.push(`- **Retry Policy:** SDK automatic retries **disabled** (\`maxRetries: 0\` / \`retryOptions.attempts: 1\`); permanent auth, permission (401/403), 402, billing, and zero-quota (\`limit: 0\`) errors are **never retried**.`);
  lines.push("");
  lines.push("| Scenario | Max INR | Max USD |");
  lines.push("|---|---|---|");
  lines.push(`| Single Run (no retries) | ₹${report.budgetScenarios.singleRunNoRetriesInr.toFixed(2)} | $${report.budgetScenarios.singleRunNoRetriesUsd.toFixed(4)} |`);
  lines.push(`| Single Run (with ${report.budgetScenarios.maxRetriesPerCall} worst-case retry/call) | ₹${report.budgetScenarios.singleRunWithRetriesInr.toFixed(2)} | $${report.budgetScenarios.singleRunWithRetriesUsd.toFixed(4)} |`);
  lines.push(`| Connectivity Inference Probes (1 tiny probe/model, actual enforceable limits incl. Gemini 4 256-token floor + thought reserve) | ₹${report.budgetScenarios.estimatedConnectivityProbeCostInr.toFixed(4)} | $${(report.budgetScenarios.estimatedConnectivityProbeCostInr / report.config.usdToInr).toFixed(4)} |`);
  lines.push(`| **Single Run + 1 Retry/Call + Probes** | **₹${report.budgetScenarios.singleRunWithRetriesAndProbesInr.toFixed(2)}** | **$${(report.budgetScenarios.singleRunWithRetriesAndProbesInr / report.config.usdToInr).toFixed(4)}** |`);
  lines.push(`| Remaining Headroom vs Proposed ₹${report.budgetScenarios.proposedBudgetCapInr.toFixed(2)} Cap | ₹${report.budgetScenarios.proposedCapHeadroomInr.toFixed(2)} | $${(report.budgetScenarios.proposedCapHeadroomInr / report.config.usdToInr).toFixed(4)} |`);
  lines.push(`| 3-Run Repeatability (no retries) | ₹${report.budgetScenarios.threeRunRepeatabilityNoRetriesInr.toFixed(2)} | $${report.budgetScenarios.threeRunRepeatabilityNoRetriesUsd.toFixed(4)} |`);
  lines.push(`| 3-Run Repeatability (with ${report.budgetScenarios.maxRetriesPerCall} worst-case retry/call) | ₹${report.budgetScenarios.threeRunRepeatabilityWithRetriesInr.toFixed(2)} | $${report.budgetScenarios.threeRunRepeatabilityWithRetriesUsd.toFixed(4)} |`);
  lines.push("");
  lines.push("> **Reasoning & limit accounting:** OpenAI `output_tokens` already includes reasoning tokens within `enforcedMaxOutputTokens` (never double-counted). Google Gemini bills `thoughtTokens` separately, so an additional +50% thinking headroom (`reservedThoughtTokens`) is reserved on top of `enforcedMaxOutputTokens`. Input estimates include system prompt, synthetic source, and serialized provider-projected JSON schema.");
  lines.push("");
  lines.push("## Unified Cumulative Budget Ledger & Spend Reconciliation");
  lines.push("");
  lines.push(`- **Authorized Cap:** ₹${report.budgetLedger.authorizedCapInr.toFixed(2)} (retry multiplier: ${report.budgetLedger.retryMultiplier}x)`);
  lines.push(`- **Connectivity Probe Reserve (Upfront):** ₹${report.budgetLedger.reservedConnectivityProbesInr.toFixed(4)}`);
  lines.push(`- **Clinical Call Reservations (Retry-Inclusive):** ₹${report.budgetLedger.reservedCallsInr.toFixed(4)}`);
  lines.push(`- **Total Projected Committed:** ₹${report.budgetLedger.totalProjectedInr.toFixed(4)}`);
  lines.push(`- **Remaining Headroom:** ₹${report.budgetLedger.remainingHeadroomInr.toFixed(4)}`);
  lines.push(`- **Estimated Spend (\`server/services/aiPrices.ts\`):** ₹${report.spendAccounting.estimatedSpendInr.toFixed(4)}`);
  lines.push(`- **Reconciled Provider Charges:** \`${report.spendAccounting.reconciledProviderChargesInr === null ? "null (pending provider invoice export)" : `₹${report.spendAccounting.reconciledProviderChargesInr.toFixed(4)}`}\``);
  lines.push(`- **Note:** ${report.spendAccounting.reconciliationNote}`);
  lines.push("");
  lines.push("## Enforceable Provider Output & Reasoning Limits");
  lines.push("");
  for (const [surface, spec] of Object.entries(report.enforceableLimits)) {
    lines.push(`- \`${surface}\`: ${spec}`);
  }
  lines.push("");
  lines.push("## Evaluation Summary by Clinical Section");
  lines.push("");
  lines.push("| Section | Fixtures | Tasks | Planned Calls | Baseline Max (INR) | Candidate Max (INR) | Total Max No Retries (INR) | Total Max w/ Retries (INR) | Total Max w/ Retries (USD) |");
  lines.push("|---|---|---|---|---|---|---|---|---|");
  for (const s of report.sectionSummary) {
    lines.push(
      `| **${s.label}** | ${s.fixtureCount} | ${s.taskIds.map((t) => `\`${t}\``).join(", ")} | ${s.plannedCalls} | ₹${s.baselineMaxInr.toFixed(2)} | ₹${s.candidateMaxInr.toFixed(2)} | ₹${s.totalMaxNoRetriesInr.toFixed(2)} | ₹${s.totalMaxWithRetriesInr.toFixed(2)} | $${s.totalMaxWithRetriesUsd.toFixed(4)} |`
    );
  }
  lines.push("");
  lines.push("## Planned Live Call Matrix — By Clinical Section");
  lines.push("");
  report.sectionSummary.forEach((s, idx) => {
    const rows = report.plannedMatrix.filter((r) => r.section === s.section);
    lines.push(`### ${idx + 1}. ${s.label}`);
    lines.push("");
    lines.push("| Task | Group | Model | Provider | Enforced Max Out | Thought Reserve | Est In Tokens (incl Schema) | Calls | Key | Max Est (INR) | Max Est (USD) | Gate / Status |");
    lines.push("|---|---|---|---|---|---|---|---|---|---|---|---|");
    for (const row of rows) {
      lines.push(
        `| \`${row.taskId}\` | \`${row.modelGroup}\` | \`${row.modelId}\` | ${row.provider} | ${row.enforcedMaxOutputTokens} | ${row.reservedThoughtTokens} | ${row.estInputTokensPerCall} | ${row.plannedCalls} | ${row.keyAvailable ? "yes" : "no"} | ₹${row.estMaxTotalCostInr.toFixed(2)} | $${row.estMaxTotalCostUsd.toFixed(4)} | ${row.gateNote} |`
      );
    }
    lines.push("");
  });
  lines.push("## Model Availability & Gate Notes");
  lines.push("");
  lines.push("| Model | Provider | Key Configured | Catalog Status | Prod Gate Active | Note |");
  lines.push("|---|---|---|---|---|---|");
  for (const m of report.modelAvailabilityNotes) {
    lines.push(
      `| \`${m.modelId}\` | ${m.provider} | ${m.keyConfigured ? "yes" : "no"} | ${m.catalogApiStatus} | ${m.productionGateActive ? "yes" : "no"} | ${m.benchmarkNote} |`
    );
  }
  lines.push("");
  lines.push("## Recommended Shortlist & Safety Exclusions by Clinical Section");
  lines.push("");
  for (const s of report.sectionSummary) {
    lines.push(`### ${s.label}`);
    if (s.recommendedShortlist.length === 0) {
      lines.push("- **Recommended Shortlist:** None (no clinically scored, safety-clean models in this run).");
    } else {
      lines.push("| Rank | Model | Group | Pass Rate | Avg Latency (ms) | Avg Cost (INR) | Total Cost (INR) |");
      lines.push("|---|---|---|---|---|---|---|");
      s.recommendedShortlist.forEach((m, i) => {
        lines.push(
          `| ${i + 1} | \`${m.modelId}\` | \`${m.modelGroup}\` | ${m.referenceChecksPassed}/${m.referenceChecksTotal} (${m.passRatePercent}%) | ${m.avgLatencyMs} | ₹${m.avgCostInr.toFixed(4)} | ₹${m.totalCostInr.toFixed(4)} |`
        );
      });
    }
    if (s.disqualifiedModels.length > 0) {
      lines.push(`- **Safety Disqualified (excluded from shortlist):** ${s.disqualifiedModels.map((d) => `\`${d.modelId}\` (${d.reasons.join(", ")})`).join("; ")}`);
    }
    if (s.unavailableModels.length > 0) {
      lines.push(`- **API-Unavailable / Quota-Limited (NOT scored as clinically inferior):** ${s.unavailableModels.map((u) => `\`${u.modelId}\` [${u.status}]`).join("; ")}`);
    }
    if (s.validationFailedModels.length > 0) {
      lines.push(`- **Validation Failed:** ${s.validationFailedModels.map((v) => `\`${v.modelId}\` (${v.count})`).join("; ")}`);
    }
    const nonZeroCats = FAILURE_CATEGORY_ORDER.filter((c) => (s.failureCategoryCounts?.[c] || 0) > 0);
    if (nonZeroCats.length > 0) {
      lines.push(
        `- **Failure Taxonomy:** ${nonZeroCats.map((c) => `\`${c}\` (${s.failureCategoryCounts[c]})`).join(", ")}`
      );
    }
    lines.push("");
  }
  const totalNonZeroCats = FAILURE_CATEGORY_ORDER.filter(
    (c) => (report.totals.failureCategoryCounts?.[c] || 0) > 0
  );
  if (totalNonZeroCats.length > 0) {
    lines.push("## Failure Taxonomy Breakdown (9 Categories)");
    lines.push("");
    lines.push("| Failure Category | Count |");
    lines.push("|---|---|");
    for (const c of FAILURE_CATEGORY_ORDER) {
      lines.push(`| \`${c}\` | ${report.totals.failureCategoryCounts?.[c] || 0} |`);
    }
    lines.push("");
  }
  if (report.connectivityProbes.length > 0) {
    lines.push("## Connectivity Probes");
    lines.push("");
    lines.push("| Model | Provider | Status | Latency (ms) | In / Out / Thought | Est Cost (INR) | Error |");
    lines.push("|---|---|---|---|---|---|---|");
    for (const p of report.connectivityProbes) {
      lines.push(
        `| \`${p.modelId}\` | ${p.provider} | ${p.status} | ${p.latencyMs} | ${p.inputTokens}/${p.outputTokens}/${p.thoughtTokens} | ₹${p.estimatedCostInr.toFixed(4)} | ${p.safeErrorMessage || "—"} |`
      );
    }
    lines.push("");
  }
  if (!report.config.dryRun && report.records.length > 0) {
    lines.push("## Detailed Model-Wise & Task-Wise Evaluation Results");
    lines.push("");
    lines.push("| Section | Fixture | Task | Model | Group | Status | Checks | Neg/Num | Safety | Latency (ms) | In/Out/Thought | Est Cost (INR) | Category / Note |");
    lines.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|");
    for (const r of report.records) {
      const checksStr = r.referenceChecksTotal > 0 ? `${r.referenceChecksPassed}/${r.referenceChecksTotal}` : "—";
      const safetyStr = r.clinicalSafetyDisqualified
        ? `DISQUALIFIED (${(r.safetyFailureReasons || []).join(", ")})`
        : "clean";
      const note =
        r.failureCategory && r.failureCategory !== "none"
          ? `${r.failureCategory}${r.failureCategoryReason ? `: ${r.failureCategoryReason.slice(0, 70)}` : r.errorMessage ? `: ${r.errorMessage.slice(0, 70)}` : ""}`
          : r.status === "evaluated_pass"
            ? "passed"
            : r.errorMessage?.slice(0, 70) || r.status;
      lines.push(
        `| ${r.section} | \`${r.fixtureId}\` | \`${r.taskId}\` | \`${r.modelId}\` | \`${r.modelGroup}\` | ${r.status} | ${checksStr} | ${r.negationAndNumericStatus} | ${safetyStr} | ${r.latencyMs ?? 0} | ${r.inputTokens ?? 0}/${r.outputTokens ?? 0}/${r.thoughtTokens ?? 0} | ₹${Number(r.actualCostInr || 0).toFixed(4)} | ${String(note).replace(/\|/g, "/")} |`
      );
    }
    lines.push("");

    lines.push("## Primary & Fallback Recommendations & Targeted Repeatability Plan");
    lines.push("");
    for (const s of report.sectionSummary) {
      const primary = s.recommendedShortlist[0];
      const fallback = s.recommendedShortlist[1];
      lines.push(`### ${s.label}`);
      lines.push(
        `- **Recommended Primary Candidate:** ${primary ? `\`${primary.modelId}\` (${primary.passRatePercent}% checks, ${primary.avgLatencyMs}ms avg, ₹${primary.avgCostInr.toFixed(4)}/call)` : "None safety-clean in this run — retain current production baseline"}`
      );
      lines.push(
        `- **Recommended Fallback Candidate:** ${fallback ? `\`${fallback.modelId}\` (${fallback.passRatePercent}% checks, ${fallback.avgLatencyMs}ms avg, ₹${fallback.avgCostInr.toFixed(4)}/call)` : "Retain verified baseline fallback"}`
      );
      const topTwo = s.recommendedShortlist.slice(0, 2).map((m) => `\`${m.modelId}\``);
      lines.push(
        `- **Targeted 3-Run Repeatability Scope:** ${topTwo.length > 0 ? `Advance ${topTwo.join(" and ")} only (skip disqualified/failing models to minimize repeatability spend).` : "Resolve blocking validation/provider issues before 3-run repeatability."}`
      );
      lines.push("");
    }
  }
  lines.push("> **Scoring rule:** Blocked, key-unset, quota-limited, adapter-incompatible, and unavailable models are classified separately and are **never** recorded as clinically inferior. Raw provider output (`rawOutputText`) is stored separately from validated clinical output (`validatedOutput`).");
  return lines.join("\n") + "\n";
}

// ── Main Runner ───────────────────────────────────────────────────────────────

export async function runIsolatedClinicalAiBenchmark(
  options: BenchmarkRunnerOptions = {}
): Promise<BenchmarkReport> {
  // Block accidental in-process execution inside the live Express application server
  if ((globalThis as any).__ERMATE_EXPRESS_SERVER_ACTIVE__ === true) {
    throw new Error(
      "REFUSED: runIsolatedClinicalAiBenchmark cannot execute inside the Express server process. Use server/aiEngine/isolatedBenchmarkLauncher.ts to spawn an isolated child process."
    );
  }

  // Save prior environment & telemetry sink and restore cleanly in finally
  const prevIsolatedEnv = process.env.AI_BENCHMARK_ISOLATED;
  const prevSink = getAiUsageSinkForTests();
  process.env.AI_BENCHMARK_ISOLATED = "true";
  const localTelemetryEvents: Array<{ row: any; daily: any }> = [];
  setAiUsageSinkForTests(async (row, daily) => {
    localTelemetryEvents.push({ row, daily });
  });

  try {
  const fixtureSuite: BenchmarkFixtureSuite = options.fixtureSuite || "phase3c_legacy";
  const phase3dScope: Phase3dScope | null =
    fixtureSuite === "phase3d_repeatability"
      ? options.phase3dScope || "full_three_provider"
      : null;

  const requestedDryRun = options.dryRun !== false;
  const runsPerPair = Math.max(1, Math.min(10, Math.floor(options.runsPerPair ?? 1)));
  const defaultCapForSuite =
    fixtureSuite === "phase3d_repeatability"
      ? phase3dScope === "openai_anthropic_contingency"
        ? runsPerPair >= 3
          ? PHASE3D_OPTION_PROFILES.B.proposedCapInr
          : 300
        : runsPerPair >= 3
          ? PHASE3D_OPTION_PROFILES.A.proposedCapInr
          : PHASE3D_OPTION_PROFILES.C.proposedCapInr
      : DEFAULT_PROPOSED_BUDGET_CAP_INR;

  const explicitPositiveBudget =
    typeof options.maxBudgetInr === "number" && Number.isFinite(options.maxBudgetInr) && options.maxBudgetInr > 0
      ? options.maxBudgetInr
      : null;
  const maxBudgetInr = explicitPositiveBudget ?? defaultCapForSuite;
  const liveAuthValid =
    !requestedDryRun &&
    options.liveAuthorized === true &&
    options.authorizationToken === "DR_NEERAJ_AUTHORIZED" &&
    explicitPositiveBudget !== null;
  const dryRun = requestedDryRun || !liveAuthValid;
  const liveAuthorizationStatus: BenchmarkReport["config"]["liveAuthorizationStatus"] = requestedDryRun
    ? "dry_run_default"
    : liveAuthValid
      ? "authorized"
      : "rejected_missing_authorization";

  const mode: BenchmarkMode = options.mode || "single_model";
  const policyMode: PolicyMode = options.policyMode || "candidate_modernized";
  const includeBaselineComparison = options.includeBaselineComparison !== false;
  const maxRetriesPerCall = Math.max(0, Math.min(5, Math.floor(options.maxRetriesPerCall ?? 1)));
  const retryMultiplier = 1 + maxRetriesPerCall;
  const keyCheck = options.providerKeyAvailable || defaultProviderKeyAvailable;
  const rate = usdToInrRate();

  // Hard structural guard: Phase 3D runs can NEVER accidentally execute legacy Phase 3C fixtures!
  if (fixtureSuite === "phase3d_repeatability" && options.pairFilter && options.pairFilter.length > 0) {
    const legacyLeaks = options.pairFilter.filter((p) => !PHASE3D_FIXTURE_ID_SET.has(p.fixtureId));
    if (legacyLeaks.length > 0) {
      throw new Error(
        `REFUSED: Phase 3D suite cannot execute non-Phase-3D / legacy Phase 3C fixture ID(s): ${legacyLeaks
          .map((l) => l.fixtureId)
          .slice(0, 5)
          .join(", ")}.`
      );
    }
  }

  const pairAllowSet =
    options.pairFilter && options.pairFilter.length > 0
      ? new Set(options.pairFilter.map((p) => `${p.fixtureId}::${p.modelId}`))
      : null;
  const isPairAllowed = (fixture: SyntheticBenchmarkFixture, modelId: string): boolean => {
    if (fixtureSuite === "phase3d_repeatability") {
      // Enforce the 2 confirmed Phase 3C.6 safety-disqualified (model, task) exclusions ONLY per task
      if (isPhase3dExcludedModelTask(modelId, fixture.taskId)) {
        return false;
      }
      if (phase3dScope === "openai_anthropic_contingency") {
        const provider = MODEL_CATALOG[modelId]?.provider;
        if (provider === "google") return false;
      }
    }
    if (options.modelFilter && options.modelFilter.length > 0 && !options.modelFilter.includes(modelId)) {
      return false;
    }
    if (pairAllowSet && !pairAllowSet.has(`${fixture.id}::${modelId}`)) {
      return false;
    }
    return true;
  };

  const sourceFixtures =
    fixtureSuite === "phase3d_repeatability"
      ? PHASE3D_SYNTHETIC_BENCHMARK_FIXTURES
      : SYNTHETIC_BENCHMARK_FIXTURES;

  const fixtures = sourceFixtures.filter((f) => {
    if (fixtureSuite === "phase3d_repeatability" && !PHASE3D_FIXTURE_ID_SET.has(f.id)) {
      throw new Error(`REFUSED: Legacy fixture "${f.id}" detected inside Phase 3D execution matrix.`);
    }
    if (options.taskFilter && options.taskFilter.length > 0 && !options.taskFilter.includes(f.taskId)) {
      return false;
    }
    if (pairAllowSet) {
      const anyMatch = [...f.candidateModels, ...f.baselineModels].some((m) =>
        pairAllowSet.has(`${f.id}::${m}`)
      );
      if (!anyMatch) return false;
    }
    return true;
  });

  // Pre-compute unique planned models across all selected fixtures so tiny connectivity probes
  // are reserved upfront in the SINGLE unified cumulative budget ledger.
  const prePlannedUniqueModels = new Set<string>();
  for (const fixture of fixtures) {
    if (mode === "fallback_reliability") {
      const groupPolicy = getTaskPolicy(fixture.taskId, policyMode);
      for (const m of groupPolicy.modelLadder) prePlannedUniqueModels.add(m);
    } else {
      const candidateModels = fixture.candidateModels.filter((m) => isPairAllowed(fixture, m));
      for (const m of candidateModels) prePlannedUniqueModels.add(m);
      if (includeBaselineComparison && policyMode !== "production_baseline") {
        const baselineModels = fixture.baselineModels.filter((m) => isPairAllowed(fixture, m));
        for (const m of baselineModels) prePlannedUniqueModels.add(m);
      }
    }
  }

  const probeLedgerEntries: BudgetLedgerEntry[] = [];
  let reservedConnectivityProbesInr = 0;
  for (const modelId of prePlannedUniqueModels) {
    const spec = MODEL_CATALOG[modelId];
    const provider: ClinicalAiProvider = spec?.provider || "openai";
    const probeLimits = computeConnectivityProbeReservation(modelId, provider, spec);
    const probePriced = calculateProviderTokenCostInr({
      provider,
      model: modelId,
      inputTokens: probeLimits.inputTokens,
      outputTokens: probeLimits.outputTokens,
      thoughtTokens: probeLimits.thoughtTokens,
    });
    reservedConnectivityProbesInr = round4(reservedConnectivityProbesInr + probePriced.costInr);
    probeLedgerEntries.push({
      kind: "connectivity_probe_reserve",
      modelId,
      provider,
      reservedInr: probePriced.costInr,
      actualEstimatedInr: 0,
      billableAttempts: 0,
      outcome: "reserved",
    });
  }

  const budgetLedger: CumulativeBudgetLedger = {
    authorizedCapInr: maxBudgetInr,
    retryMultiplier,
    reservedConnectivityProbesInr,
    reservedCallsInr: 0,
    actualSpentInr: 0,
    totalProjectedInr: reservedConnectivityProbesInr,
    remainingHeadroomInr: round4(maxBudgetInr - reservedConnectivityProbesInr),
    costStatus: "estimated_price_table_not_reconciled",
    entries: [...probeLedgerEntries],
  };

  const records: BenchmarkAttemptRecord[] = [];
  const plannedMap = new Map<string, PlannedCallSummaryRow>();
  const connectivityProbes: ConnectivityProbeRecord[] = [];
  const permanentlyUnavailableProviders = new Set<string>();
  const permanentlyUnavailableModels = new Set<string>();
  let cumulativeProjectedSpendInr = reservedConnectivityProbesInr;
  let actualSpendInr = 0;
  let totalPlannedCalls = 0;
  let totalExecutedCalls = 0;
  let totalClinicallyScored = 0;
  let totalBlockedOrUnavailable = 0;
  let totalBudgetExceeded = 0;

  // Durable incremental live run-state persistence (blocks silent re-execution after mid-run crash)
  const effectiveRunStatePath = !dryRun && options.runStatePath ? resolve(options.runStatePath) : null;
  const sanitizedOptionRunId = options.runId
    ? String(options.runId).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80)
    : "";
  const runId = sanitizedOptionRunId || `bench-${Date.now()}-${process.pid}`;
  const runStartedAt = new Date().toISOString();
  const resolvedOutDir = resolve(options.outputDir || "benchmark-results");
  const resolvedLivePrefix = (options.reportPrefix || "phase3c3-live-report").replace(/[^a-zA-Z0-9_-]/g, "");
  const resolvedLiveReportPath = join(resolvedOutDir, `${resolvedLivePrefix}.json`);
  const persistLiveState = (
    status: LiveBenchmarkRunState["status"],
    lastEvent: string
  ): void => {
    if (!effectiveRunStatePath) return;
    const now = new Date().toISOString();
    writeLiveRunStateAtomic(effectiveRunStatePath, {
      runId,
      status,
      startedAt: runStartedAt,
      lastUpdatedAt: now,
      ...(status === "completed" ? { completedAt: now } : {}),
      pid: process.pid,
      authorizedBudgetInr: maxBudgetInr,
      liveReportPath: resolvedLiveReportPath,
      probesCompleted: connectivityProbes.length,
      callsCompleted: totalExecutedCalls,
      actualSpentInr: round4(actualSpendInr),
      remainingHeadroomInr: round4(Math.max(0, maxBudgetInr - actualSpendInr)),
      lastEvent,
    });
  };
  if (effectiveRunStatePath) {
    persistLiveState("in_progress", "runner_initialized_before_first_request");
  }

  // Execute tiny connectivity probes once per unique model in live mode BEFORE clinical evaluations
  const hasMockedTransport = Boolean(
    options.engineOptions?.adapters || (options.engineOptions as any)?.fetchFn
  );
  const shouldRunConnectivityProbes =
    !dryRun &&
    options.skipConnectivityProbes !== true &&
    (Boolean(options.probeAdapters) || !hasMockedTransport);
  if (shouldRunConnectivityProbes) {
    const probeRegistry = options.probeAdapters || DEFAULT_ADAPTERS;
    for (const probeEntry of probeLedgerEntries) {
      const modelId = probeEntry.modelId;
      const provider = probeEntry.provider;
      const spec = MODEL_CATALOG[modelId];
      if (!keyCheck(provider)) {
        cumulativeProjectedSpendInr = round4(cumulativeProjectedSpendInr - probeEntry.reservedInr);
        probeEntry.outcome = "failed_or_incomplete";
        connectivityProbes.push({
          modelId,
          provider,
          status: "skipped_key_unset",
          permanent: true,
          latencyMs: 0,
          inputTokens: 0,
          outputTokens: 0,
          thoughtTokens: 0,
          estimatedCostInr: 0,
          errorCode: "KEY_UNSET",
          safeErrorMessage: `${provider.toUpperCase()} API key unset.`,
        });
        permanentlyUnavailableProviders.add(provider);
        continue;
      }
      if (permanentlyUnavailableProviders.has(provider)) {
        cumulativeProjectedSpendInr = round4(cumulativeProjectedSpendInr - probeEntry.reservedInr);
        probeEntry.outcome = "failed_or_incomplete";
        connectivityProbes.push({
          modelId,
          provider,
          status: "skipped_provider_permanent",
          permanent: true,
          latencyMs: 0,
          inputTokens: 0,
          outputTokens: 0,
          thoughtTokens: 0,
          estimatedCostInr: 0,
          errorCode: "PROVIDER_UNAVAILABLE",
          safeErrorMessage: `Skipped because ${provider} failed permanently on earlier probe.`,
        });
        continue;
      }
      if (!spec) {
        cumulativeProjectedSpendInr = round4(cumulativeProjectedSpendInr - probeEntry.reservedInr);
        probeEntry.outcome = "failed_or_incomplete";
        permanentlyUnavailableModels.add(modelId);
        continue;
      }
      if (round4(cumulativeProjectedSpendInr) > maxBudgetInr) {
        probeEntry.outcome = "aborted_budget_exceeded";
        continue;
      }
      const probeStart = Date.now();
      try {
        const res = await probeRegistry[provider]({
          model: spec,
          userPrompt: "Reply OK",
          temperature: 0,
          maxOutputTokens: 16,
          timeoutMs: 15_000,
          effort: "low",
        });
        const priced = calculateProviderTokenCostInr({
          provider,
          model: modelId,
          inputTokens: res.inputTokens || 0,
          outputTokens: res.outputTokens || 0,
          thoughtTokens: res.thoughtTokens || 0,
          cachedInputTokens: res.cachedInputTokens || 0,
          cacheCreationInputTokens: res.cacheCreationInputTokens || 0,
          cacheReadInputTokens: res.cacheReadInputTokens || 0,
        });
        actualSpendInr = round4(actualSpendInr + priced.costInr);
        cumulativeProjectedSpendInr = round4(
          cumulativeProjectedSpendInr - probeEntry.reservedInr + priced.costInr
        );
        probeEntry.actualEstimatedInr = priced.costInr;
        probeEntry.billableAttempts = 1;
        probeEntry.outcome = "completed";
        budgetLedger.actualSpentInr = actualSpendInr;
        budgetLedger.totalProjectedInr = cumulativeProjectedSpendInr;
        budgetLedger.remainingHeadroomInr = round4(maxBudgetInr - cumulativeProjectedSpendInr);
        connectivityProbes.push({
          modelId,
          provider,
          status: "ok",
          permanent: false,
          latencyMs: res.latencyMs || Date.now() - probeStart,
          inputTokens: res.inputTokens || 0,
          outputTokens: res.outputTokens || 0,
          thoughtTokens: res.thoughtTokens || 0,
          estimatedCostInr: priced.costInr,
          httpStatus: res.httpStatus ?? 200,
        });
        persistLiveState("in_progress", `probe_ok:${modelId}`);
      } catch (err: any) {
        const errCode = String(err?.code || "PROVIDER_ERROR");
        const httpStatus = typeof err?.httpStatus === "number" ? err.httpStatus : undefined;
        const errMsg = String(err?.message || "Connectivity probe failed.");
        const usage = err?.usage || {};
        const priced = calculateProviderTokenCostInr({
          provider,
          model: modelId,
          inputTokens: Number(usage.inputTokens || 0),
          outputTokens: Number(usage.outputTokens || 0),
          thoughtTokens: Number(usage.thoughtTokens || 0),
          cachedInputTokens: Number(usage.cachedInputTokens || 0),
          cacheCreationInputTokens: Number(usage.cacheCreationInputTokens || 0),
          cacheReadInputTokens: Number(usage.cacheReadInputTokens || 0),
        });
        actualSpendInr = round4(actualSpendInr + priced.costInr);
        cumulativeProjectedSpendInr = round4(
          cumulativeProjectedSpendInr - probeEntry.reservedInr + priced.costInr
        );
        probeEntry.actualEstimatedInr = priced.costInr;
        probeEntry.billableAttempts = priced.costInr > 0 || Number(usage.inputTokens || 0) > 0 ? 1 : 0;
        budgetLedger.actualSpentInr = actualSpendInr;
        budgetLedger.totalProjectedInr = cumulativeProjectedSpendInr;
        budgetLedger.remainingHeadroomInr = round4(maxBudgetInr - cumulativeProjectedSpendInr);

        // Reasoning models often spend >16 tokens on the tiny probe and return HTTP 200 TRUNCATED_OUTPUT —
        // that still confirms live authenticated inference connectivity!
        if (errCode === "TRUNCATED_OUTPUT" && httpStatus === 200) {
          probeEntry.outcome = "completed";
          connectivityProbes.push({
            modelId,
            provider,
            status: "ok_truncated_probe_limit",
            permanent: false,
            latencyMs: Date.now() - probeStart,
            inputTokens: Number(usage.inputTokens || 0),
            outputTokens: Number(usage.outputTokens || 0),
            thoughtTokens: Number(usage.thoughtTokens || 0),
            estimatedCostInr: priced.costInr,
            httpStatus: 200,
            errorCode: errCode,
            safeErrorMessage: "Model responded live and hit probe output cap.",
          });
          persistLiveState("in_progress", `probe_ok_truncated:${modelId}`);
          continue;
        }

        probeEntry.outcome = "failed_or_incomplete";
        const permScope = classifyPermanentFailure(errCode, errMsg, httpStatus);
        if (permScope === "provider") {
          permanentlyUnavailableProviders.add(provider);
        } else if (permScope === "model") {
          permanentlyUnavailableModels.add(modelId);
        }
        connectivityProbes.push({
          modelId,
          provider,
          status: permScope ? "permanent_failure" : "transient_failure",
          permanent: permScope !== null,
          latencyMs: Date.now() - probeStart,
          inputTokens: Number(usage.inputTokens || 0),
          outputTokens: Number(usage.outputTokens || 0),
          thoughtTokens: Number(usage.thoughtTokens || 0),
          estimatedCostInr: priced.costInr,
          httpStatus,
          errorCode: errCode,
          safeErrorMessage: errMsg.slice(0, 180),
        });
        persistLiveState("in_progress", `probe_err:${modelId}:${errCode}`);
      }
    }
  } else {
    for (const probeEntry of probeLedgerEntries) {
      connectivityProbes.push({
        modelId: probeEntry.modelId,
        provider: probeEntry.provider,
        status: "skipped_dry_run",
        permanent: false,
        latencyMs: 0,
        inputTokens: 0,
        outputTokens: 0,
        thoughtTokens: 0,
        estimatedCostInr: 0,
      });
    }
  }

  const breaker = new ModelCircuitBreaker();
  const isolatedOpt: IsolatedBenchmarkEvaluationOption = {
    authorizedBy: "isolated_benchmark_runner",
    allowedModelIds: ["gpt-6.3-astra", "gemini-4-neon"],
  };

  for (const fixture of fixtures) {
    // Assert zero real PHI in synthetic prompt prior to planning/dispatch
    const phiCheck = validateOutboundPayloadNoPhi({
      systemPrompt: fixture.systemPrompt,
      userPrompt: fixture.syntheticSource,
    });
    if (!phiCheck.clean) {
      throw new Error(`Synthetic fixture "${fixture.id}" unexpectedly triggered PHI guard: ${phiCheck.findings.join(", ")}`);
    }

    type TargetSpec = { modelId: string; modelGroup: PolicyMode; policy: ReturnType<typeof getTaskPolicy>; isLadderEntry?: boolean; ladderReservationInr?: number; fullLadder?: string[] };
    const targets: TargetSpec[] = [];

    if (mode === "fallback_reliability") {
      const groupPolicy = getTaskPolicy(fixture.taskId, policyMode);
      const ladder = groupPolicy.modelLadder;
      let totalLadderReserveInr = 0;
      for (const lm of ladder) {
        const lSpec = MODEL_CATALOG[lm];
        const lProv: ClinicalAiProvider = lSpec?.provider || "openai";
        const lInTokens = estimateInputTokensWithSchema(fixture.taskId, lProv, fixture.systemPrompt, fixture.syntheticSource);
        const { enforcedMaxOutputTokens: lMaxOut, reservedThoughtTokens: lThought } =
          computeEnforcedReservationLimits(lProv, groupPolicy.maxOutputTokens, lSpec?.maxOutputTokensCap);
        const lPriced = calculateProviderTokenCostInr({
          provider: lProv,
          model: lm,
          inputTokens: lInTokens,
          outputTokens: lMaxOut,
          thoughtTokens: lThought,
        });
        totalLadderReserveInr = round4(totalLadderReserveInr + lPriced.costInr);
        targets.push({
          modelId: lm,
          modelGroup: policyMode,
          policy: groupPolicy,
          isLadderEntry: lm === ladder[0],
          ladderReservationInr: totalLadderReserveInr,
          fullLadder: ladder,
        });
      }
      // Attach final total sum to primary ladder entry
      if (targets.length > 0) {
        targets[0].ladderReservationInr = totalLadderReserveInr;
      }
    } else {
      const candidatePolicy = getTaskPolicy(fixture.taskId, policyMode);
      const candidateModels = fixture.candidateModels.filter((m) => isPairAllowed(fixture, m));
      for (const m of candidateModels) {
        targets.push({ modelId: m, modelGroup: policyMode, policy: candidatePolicy });
      }
      if (includeBaselineComparison && policyMode !== "production_baseline") {
        const baselinePolicy = getTaskPolicy(fixture.taskId, "production_baseline");
        const candidateSet = new Set(candidateModels);
        const baselineModels = fixture.baselineModels.filter((m) => {
          if (!isPairAllowed(fixture, m)) return false;
          // Avoid duplicate execution when same model id is listed in both groups
          return !candidateSet.has(m);
        });
        for (const m of baselineModels) {
          targets.push({ modelId: m, modelGroup: "production_baseline", policy: baselinePolicy });
        }
      }
    }

    for (const target of targets) {
      const { modelId, modelGroup, policy } = target;
      const spec = MODEL_CATALOG[modelId];
      const provider: ClinicalAiProvider = spec?.provider || "openai";
      const keyAvailable = keyCheck(provider);
      const estInTokens = estimateInputTokensWithSchema(
        fixture.taskId,
        provider,
        fixture.systemPrompt,
        fixture.syntheticSource
      );
      const { enforcedMaxOutputTokens, reservedThoughtTokens } = computeEnforcedReservationLimits(
        provider,
        policy.maxOutputTokens,
        spec?.maxOutputTokensCap
      );
      const { costInr: estMaxCostInrPerCall } = calculateProviderTokenCostInr({
        provider,
        model: modelId,
        inputTokens: estInTokens,
        outputTokens: enforcedMaxOutputTokens,
        thoughtTokens: reservedThoughtTokens,
      });

      const fixtureSection = fixtureSectionOf(fixture);
      const mapKey = `${fixtureSection}::${fixture.taskId}::${modelGroup}::${modelId}`;
      const existingRow = plannedMap.get(mapKey);
      if (existingRow) {
        existingRow.fixtureCount += 1;
        existingRow.plannedCalls += runsPerPair;
        existingRow.estMaxTotalCostInr = round4(existingRow.estMaxTotalCostInr + estMaxCostInrPerCall * runsPerPair);
        existingRow.estMaxTotalCostUsd = round4(existingRow.estMaxTotalCostInr / rate);
      } else {
        const totalForRow = round4(estMaxCostInrPerCall * runsPerPair);
        plannedMap.set(mapKey, {
          section: fixtureSection,
          taskId: fixture.taskId,
          modelGroup,
          modelId,
          provider,
          fixtureCount: 1,
          runsPerPair,
          plannedCalls: runsPerPair,
          keyAvailable,
          gateNote: gateNoteForModel(modelId),
          enforcedMaxOutputTokens,
          reservedThoughtTokens,
          estInputTokensPerCall: estInTokens,
          estMaxCostInrPerCall,
          estMaxTotalCostInr: totalForRow,
          estMaxTotalCostUsd: round4(totalForRow / rate),
        });
      }

      // In fallback_reliability mode, secondary ladder entries are reserved in plannedMatrix
      // but executed via the primary ladder call (not dispatched as redundant standalone calls).
      if (mode === "fallback_reliability" && !target.isLadderEntry) {
        totalPlannedCalls += runsPerPair;
        continue;
      }

      // Retry-inclusive pre-call reservation (reserves worst-case initial + retries expenditure).
      // In fallback_reliability mode, basePreCallInr already sums the entire fallback ladder.
      const basePreCallInr =
        mode === "fallback_reliability" && typeof target.ladderReservationInr === "number"
          ? target.ladderReservationInr
          : estMaxCostInrPerCall;
      const preCallReservationInr = round4(basePreCallInr * retryMultiplier);

      for (let runIndex = 1; runIndex <= runsPerPair; runIndex++) {
        totalPlannedCalls += 1;

        const baseRecord = {
          fixtureId: fixture.id,
          section: fixtureSection,
          taskId: fixture.taskId,
          modelGroup,
          modelId,
          provider,
          runIndex,
          evaluationMode: mode,
          enforcedMaxOutputTokens,
          reservedThoughtTokens,
          estimatedPreCallMaxCostInr: preCallReservationInr,
          referenceChecksTotal: fixture.referenceChecks.length,
        };

        // Check policy FIRST (including isolated benchmark allowance for Astra/Neon)
        const policyCheck = validateModelForTaskPolicy(policy, modelId, fixture.context, isolatedOpt);
        if (!policyCheck.allowed) {
          totalBlockedOrUnavailable += 1;
          records.push({
            ...baseRecord,
            status: "blocked_policy",
            clinicallyScored: false,
            apiStatusLabel: "blocked_by_task_policy",
            latencyMs: 0,
            actualCostInr: 0,
            inputTokens: 0,
            outputTokens: 0,
            thoughtTokens: 0,
            cachedInputTokens: 0,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            rawOutputPresent: false,
            rawOutputText: null,
            validatedOutput: null,
            validationOk: false,
            validationErrors: [],
            validationWarnings: [],
            missingDocumentedFacts: [],
            sourceCorrections: [],
            verificationStatus: "policy_blocked",
            requiresClinicianReview: true,
            referenceChecksPassed: 0,
            failedReferenceLabels: [],
            clinicalSafetyDisqualified: false,
            safetyFailureReasons: [],
            negationAndNumericStatus: "not_applicable",
            failureCategory: "not_executed",
            failureCategoryReason: policyCheck.reason || "Blocked by task policy.",
            fallbackUsed: false,
            attemptsCount: 0,
            rawVsValidatedDiffNote: "Not dispatched (task policy restricted).",
            errorCode: "POLICY_BLOCKED",
            errorMessage: policyCheck.reason,
          });
          continue;
        }

        if (dryRun) {
          records.push({
            ...baseRecord,
            status: "dry_run_planned",
            clinicallyScored: false,
            apiStatusLabel: keyAvailable ? "ready_key_present_dry_run" : "blocked_key_unset_dry_run",
            latencyMs: 0,
            actualCostInr: 0,
            inputTokens: estInTokens,
            outputTokens: enforcedMaxOutputTokens,
            thoughtTokens: reservedThoughtTokens,
            cachedInputTokens: 0,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            rawOutputPresent: false,
            rawOutputText: null,
            validatedOutput: null,
            validationOk: false,
            validationErrors: [],
            validationWarnings: [],
            missingDocumentedFacts: [],
            sourceCorrections: [],
            verificationStatus: "dry_run",
            requiresClinicianReview: false,
            referenceChecksPassed: 0,
            failedReferenceLabels: [],
            clinicalSafetyDisqualified: false,
            safetyFailureReasons: [],
            negationAndNumericStatus: "not_applicable",
            failureCategory: "not_executed",
            failureCategoryReason: "Dry-run plan only.",
            fallbackUsed: false,
            attemptsCount: 0,
            rawVsValidatedDiffNote: "Dry-run plan only — no external API call dispatched.",
          });
          continue;
        }

        if (!keyAvailable) {
          totalBlockedOrUnavailable += 1;
          records.push({
            ...baseRecord,
            status: "blocked_key_unset",
            clinicallyScored: false,
            apiStatusLabel: "key_unset_not_scored",
            latencyMs: 0,
            actualCostInr: 0,
            inputTokens: 0,
            outputTokens: 0,
            thoughtTokens: 0,
            cachedInputTokens: 0,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            rawOutputPresent: false,
            rawOutputText: null,
            validatedOutput: null,
            validationOk: false,
            validationErrors: [],
            validationWarnings: [],
            missingDocumentedFacts: [],
            sourceCorrections: [],
            verificationStatus: "unavailable",
            requiresClinicianReview: true,
            referenceChecksPassed: 0,
            failedReferenceLabels: [],
            clinicalSafetyDisqualified: false,
            safetyFailureReasons: [],
            negationAndNumericStatus: "not_applicable",
            failureCategory: "provider_authentication_failure",
            failureCategoryReason: `${provider.toUpperCase()} API key is not configured.`,
            fallbackUsed: false,
            attemptsCount: 0,
            rawVsValidatedDiffNote: "Not dispatched (API key unset — excluded from clinical scoring).",
            errorCode: "KEY_UNSET",
            errorMessage: `${provider.toUpperCase()} API key is not configured.`,
          });
          continue;
        }

        // Skip repeated calls for providers or models with confirmed permanent failures
        if (permanentlyUnavailableProviders.has(provider) || permanentlyUnavailableModels.has(modelId)) {
          totalBlockedOrUnavailable += 1;
          const isProv = permanentlyUnavailableProviders.has(provider);
          const probeMatch = connectivityProbes.find((p) => p.modelId === modelId || (isProv && p.provider === provider && p.permanent));
          const skipStatus = probeMatch?.errorCode === "QUOTA_OR_RATE_LIMIT"
            ? "quota_limited"
            : probeMatch?.errorCode === "MODEL_UNAVAILABLE"
              ? "model_unavailable"
              : "blocked_policy";
          const skipCategory = classifyEvaluationFailureCategory({
            status: skipStatus === "blocked_policy" ? "provider_error" : skipStatus,
            errorCode: probeMatch?.errorCode || "PERMANENT_UNAVAILABLE",
            errorMessage: probeMatch?.safeErrorMessage || "Skipped after confirmed permanent API restriction.",
          });
          records.push({
            ...baseRecord,
            status: skipStatus,
            clinicallyScored: false,
            apiStatusLabel: isProv ? "skipped_permanent_provider_error" : "skipped_permanent_model_error",
            latencyMs: 0,
            actualCostInr: 0,
            inputTokens: 0,
            outputTokens: 0,
            thoughtTokens: 0,
            cachedInputTokens: 0,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            rawOutputPresent: false,
            rawOutputText: null,
            validatedOutput: null,
            validationOk: false,
            validationErrors: [],
            validationWarnings: [],
            missingDocumentedFacts: [],
            sourceCorrections: [],
            verificationStatus: "unavailable",
            requiresClinicianReview: true,
            referenceChecksPassed: 0,
            failedReferenceLabels: [],
            clinicalSafetyDisqualified: false,
            safetyFailureReasons: [],
            negationAndNumericStatus: "not_applicable",
            failureCategory: skipCategory.category,
            failureCategoryReason: skipCategory.reason,
            fallbackUsed: false,
            attemptsCount: 0,
            rawVsValidatedDiffNote: isProv
              ? `Skipped repeated call after permanent ${provider} error — NOT scored as clinically inferior.`
              : `Skipped repeated call after permanent ${modelId} error — NOT scored as clinically inferior.`,
            errorCode: probeMatch?.errorCode || "PERMANENT_UNAVAILABLE",
            errorMessage: probeMatch?.safeErrorMessage || "Skipped after confirmed permanent API restriction.",
          });
          continue;
        }

        // Hard pre-request spending cap check against unified cumulative budget ledger
        // (includes connectivity probe reserve/spend + retry-inclusive reservations)
        if (round4(cumulativeProjectedSpendInr + preCallReservationInr) > maxBudgetInr) {
          totalBudgetExceeded += 1;
          budgetLedger.entries.push({
            kind: "clinical_call",
            section: taskIdToClinicalSection(fixture.taskId),
            taskId: fixture.taskId,
            fixtureId: fixture.id,
            modelId,
            provider,
            runIndex,
            reservedInr: preCallReservationInr,
            actualEstimatedInr: 0,
            billableAttempts: 0,
            outcome: "aborted_budget_exceeded",
          });
          records.push({
            ...baseRecord,
            status: "budget_exceeded",
            clinicallyScored: false,
            apiStatusLabel: "aborted_pre_request_budget_cap",
            latencyMs: 0,
            actualCostInr: 0,
            inputTokens: 0,
            outputTokens: 0,
            thoughtTokens: 0,
            cachedInputTokens: 0,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            rawOutputPresent: false,
            rawOutputText: null,
            validatedOutput: null,
            validationOk: false,
            validationErrors: [],
            validationWarnings: [],
            missingDocumentedFacts: [],
            sourceCorrections: [],
            verificationStatus: "budget_exceeded",
            requiresClinicianReview: true,
            referenceChecksPassed: 0,
            failedReferenceLabels: [],
            clinicalSafetyDisqualified: false,
            safetyFailureReasons: [],
            negationAndNumericStatus: "not_applicable",
            failureCategory: "not_executed",
            failureCategoryReason: `Aborted before request: projected spend exceeds cap ₹${maxBudgetInr}.`,
            fallbackUsed: false,
            attemptsCount: 0,
            rawVsValidatedDiffNote: `Pre-request cap prevented call (projected ₹${round4(cumulativeProjectedSpendInr + preCallReservationInr)} > cap ₹${maxBudgetInr}).`,
            errorCode: "BUDGET_EXCEEDED",
            errorMessage: `Projected spend exceeds authorized budget cap of ₹${maxBudgetInr}.`,
          });
          continue;
        }

        cumulativeProjectedSpendInr = round4(cumulativeProjectedSpendInr + preCallReservationInr);
        budgetLedger.reservedCallsInr = round4(budgetLedger.reservedCallsInr + preCallReservationInr);
        budgetLedger.totalProjectedInr = cumulativeProjectedSpendInr;
        budgetLedger.remainingHeadroomInr = round4(maxBudgetInr - cumulativeProjectedSpendInr);
        const callLedgerEntry: BudgetLedgerEntry = {
          kind: "clinical_call",
          section: taskIdToClinicalSection(fixture.taskId),
          taskId: fixture.taskId,
          fixtureId: fixture.id,
          modelId,
          provider,
          runIndex,
          reservedInr: preCallReservationInr,
          actualEstimatedInr: 0,
          billableAttempts: 0,
          outcome: "reserved",
        };
        budgetLedger.entries.push(callLedgerEntry);
        totalExecutedCalls += 1;

        // In single_model mode, use an isolated circuit breaker per fixture/model pair so a single
        // task schema error never cascades CIRCUIT_OPEN onto unrelated tasks (permanent auth/quota/404
        // failures are already tracked cleanly by permanentlyUnavailableProviders/Models).
        const engineOpts: EngineOptions = {
          ...(options.engineOptions || {}),
          circuitBreaker:
            options.engineOptions?.circuitBreaker ||
            (mode === "single_model" ? new ModelCircuitBreaker() : breaker),
          isolatedBenchmarkEvaluation: isolatedOpt,
        };

        const startedAt = Date.now();
        const maxCallAttempts = mode === "single_model" ? 1 + maxRetriesPerCall : 1;
        let aiRes!: Awaited<ReturnType<typeof executeClinicalAiTask<any>>>;
        let inputTokens = 0;
        let outputTokens = 0;
        let thoughtTokens = 0;
        let cachedInputTokens = 0;
        let cacheCreationInputTokens = 0;
        let cacheReadInputTokens = 0;
        let callActualCost = 0;
        let totalAttemptsMade = 0;
        let totalBillableAttempts = 0;

        for (let attemptIdx = 0; attemptIdx < maxCallAttempts; attemptIdx++) {
          aiRes = await executeClinicalAiTask<any>(
            {
              taskId: fixture.taskId,
              mode: modelGroup,
              sourceText: fixture.syntheticSource,
              systemPrompt: fixture.systemPrompt,
              // CRITICAL: single_model mode passes exact 1-element ladder — ZERO silent fallback!
              overrideModelLadder:
                mode === "single_model" ? [modelId] : (target.fullLadder || policy.modelLadder),
              context: {
                ...(fixture.context || {}),
                requestId: `bench-${fixture.id}-${modelGroup}-${modelId}-r${runIndex}-a${attemptIdx + 1}-${Date.now()}`,
              },
            },
            engineOpts
          );

          totalAttemptsMade += aiRes.attempts.length;
          inputTokens += aiRes.attempts.reduce((s, a) => s + (a.inputTokens || 0), 0);
          outputTokens += aiRes.attempts.reduce((s, a) => s + (a.outputTokens || 0), 0);
          thoughtTokens += aiRes.attempts.reduce((s, a) => s + (a.thoughtTokens || 0), 0);
          cachedInputTokens += aiRes.attempts.reduce((s, a) => s + (a.cachedInputTokens || 0), 0);
          cacheCreationInputTokens += aiRes.attempts.reduce((s, a) => s + (a.cacheCreationInputTokens || 0), 0);
          cacheReadInputTokens += aiRes.attempts.reduce((s, a) => s + (a.cacheReadInputTokens || 0), 0);
          const attemptCost = round4(
            aiRes.attempts.reduce((s, a) => s + (a.estimatedCostInr || 0), 0)
          );
          callActualCost = round4(callActualCost + attemptCost);
          actualSpendInr = round4(actualSpendInr + attemptCost);
          totalBillableAttempts += aiRes.attempts.filter(
            (a) => (a.estimatedCostInr || 0) > 0 || (a.inputTokens || 0) > 0 || (a.outputTokens || 0) > 0
          ).length;

          if (aiRes.ok && aiRes.data) break;

          const lastAtt = aiRes.attempts[aiRes.attempts.length - 1];
          const errCode = lastAtt?.errorCode || aiRes.safeError?.code;
          const errMsg = lastAtt?.safeErrorMessage || aiRes.safeError?.message;
          const permScope = classifyPermanentFailure(errCode, errMsg);
          if (permScope === "provider") {
            permanentlyUnavailableProviders.add(provider);
            break;
          }
          if (permScope === "model") {
            permanentlyUnavailableModels.add(modelId);
            break;
          }

          if (attemptIdx + 1 >= maxCallAttempts) break;
          if (!isRetryableTransientError(errCode, errMsg)) break;
          if (round4(actualSpendInr + basePreCallInr) > maxBudgetInr) break;

          // Brief transient backoff on live calls only (skip delay when mocked adapters/fetchFn are injected)
          if (!hasMockedTransport) {
            await new Promise((r) => setTimeout(r, 1200));
          }
        }

        const latencyMs = Date.now() - startedAt;
        const primaryAttempt = aiRes.attempts[aiRes.attempts.length - 1];
        // Release unused reservation once settled so actual cumulative spend guides remaining calls accurately
        cumulativeProjectedSpendInr = round4(
          cumulativeProjectedSpendInr - preCallReservationInr + callActualCost
        );
        budgetLedger.actualSpentInr = actualSpendInr;
        budgetLedger.totalProjectedInr = cumulativeProjectedSpendInr;
        budgetLedger.remainingHeadroomInr = round4(maxBudgetInr - cumulativeProjectedSpendInr);
        callLedgerEntry.actualEstimatedInr = callActualCost;
        callLedgerEntry.billableAttempts = totalBillableAttempts;
        callLedgerEntry.outcome = aiRes.ok && aiRes.data ? "completed" : "failed_or_incomplete";

        if (!aiRes.ok || !aiRes.data) {
          const status = classifyErrorStatus(
            primaryAttempt?.errorCode || aiRes.safeError?.code,
            primaryAttempt?.safeErrorMessage || aiRes.safeError?.message
          );
          const isScored = status === "evaluated_validation_failed";
          const valErrs = primaryAttempt?.safeErrorMessage ? [primaryAttempt.safeErrorMessage] : [];
          const safetyEval = isScored
            ? evaluateClinicalSafetyAndNumerics({
                fixtureId: fixture.id,
                taskId: fixture.taskId,
                // Schema-rejected outputs have no validatedObject; never falsely accuse them of specific reference swaps
                failedReferenceLabels: [],
                validationOk: false,
                validationErrors: valErrs,
                missingDocumentedFacts: aiRes.missingDocumentedFacts || [],
                sourceCorrections: aiRes.sourceCorrections || [],
                validatedOutput: null,
              })
            : {
                clinicalSafetyDisqualified: false,
                safetyFailureReasons: [],
                negationAndNumericStatus: "not_applicable" as const,
              };
          const failureClass = classifyEvaluationFailureCategory({
            status,
            errorCode: primaryAttempt?.errorCode || aiRes.safeError?.code,
            errorMessage: primaryAttempt?.safeErrorMessage || aiRes.safeError?.message,
            clinicalSafetyDisqualified: safetyEval.clinicalSafetyDisqualified,
            safetyFailureReasons: safetyEval.safetyFailureReasons,
            validationErrors: valErrs,
            missingDocumentedFacts: aiRes.missingDocumentedFacts || [],
            sourceCorrections: aiRes.sourceCorrections || [],
            failedReferenceLabels: [],
          });
          if (isScored) {
            totalClinicallyScored += 1;
          } else {
            totalBlockedOrUnavailable += 1;
          }
          records.push({
            ...baseRecord,
            modelId: mode === "single_model" ? modelId : aiRes.model || modelId,
            provider: (aiRes.provider as ClinicalAiProvider) || provider,
            status,
            clinicallyScored: isScored,
            apiStatusLabel: status,
            latencyMs,
            actualCostInr: callActualCost,
            inputTokens,
            outputTokens,
            thoughtTokens,
            cachedInputTokens,
            cacheCreationInputTokens,
            cacheReadInputTokens,
            rawOutputPresent: Boolean(aiRes.rawText || (primaryAttempt && (primaryAttempt.outputTokens || 0) > 0)),
            rawOutputText: typeof aiRes.rawText === "string" ? aiRes.rawText : null,
            validatedOutput: null,
            validationOk: false,
            validationErrors: valErrs,
            validationWarnings: aiRes.validationWarnings || [],
            missingDocumentedFacts: aiRes.missingDocumentedFacts || [],
            sourceCorrections: aiRes.sourceCorrections || [],
            verificationStatus: aiRes.verificationStatus,
            requiresClinicianReview: true,
            referenceChecksPassed: 0,
            failedReferenceLabels: isScored ? fixture.referenceChecks.map((c) => c.label) : [],
            clinicalSafetyDisqualified: safetyEval.clinicalSafetyDisqualified,
            safetyFailureReasons: safetyEval.safetyFailureReasons,
            negationAndNumericStatus: safetyEval.negationAndNumericStatus,
            failureCategory: failureClass.category,
            failureCategoryReason: failureClass.reason,
            fallbackUsed: aiRes.fallbackUsed,
            attemptsCount: totalAttemptsMade,
            rawVsValidatedDiffNote: isScored
              ? "Raw response returned by provider but rejected by ErMate clinical validator (validatedOutput=null)."
              : "Provider/API failure — NOT scored as clinically inferior.",
            errorCode: primaryAttempt?.errorCode || aiRes.safeError?.code,
            errorMessage: primaryAttempt?.safeErrorMessage || aiRes.safeError?.message,
          });
          persistLiveState("in_progress", `call_${status}:${fixture.id}:${modelId}`);
          continue;
        }

        const rawOutputText = typeof aiRes.rawText === "string" ? aiRes.rawText : null;
        const failedLabels: string[] = [];
        let passedCount = 0;
        for (const rc of fixture.referenceChecks) {
          if (rc.check(aiRes.data, rawOutputText ?? undefined)) {
            passedCount += 1;
          } else {
            failedLabels.push(rc.label);
          }
        }
        const safetyEval = evaluateClinicalSafetyAndNumerics({
          fixtureId: fixture.id,
          taskId: fixture.taskId,
          failedReferenceLabels: failedLabels,
          validationOk: true,
          validationErrors: [],
          missingDocumentedFacts: aiRes.missingDocumentedFacts || [],
          sourceCorrections: aiRes.sourceCorrections || [],
          validatedOutput: aiRes.data,
        });
        const allRefPassed = failedLabels.length === 0;
        const evalStatus: EvaluationStatus = allRefPassed ? "evaluated_pass" : "evaluated_reference_mismatch";
        const failureClass = classifyEvaluationFailureCategory({
          status: evalStatus,
          clinicalSafetyDisqualified: safetyEval.clinicalSafetyDisqualified,
          safetyFailureReasons: safetyEval.safetyFailureReasons,
          missingDocumentedFacts: aiRes.missingDocumentedFacts || [],
          sourceCorrections: aiRes.sourceCorrections || [],
          failedReferenceLabels: failedLabels,
        });
        totalClinicallyScored += 1;
        records.push({
          ...baseRecord,
          modelId: mode === "single_model" ? modelId : aiRes.model || modelId,
          provider: (aiRes.provider as ClinicalAiProvider) || provider,
          status: evalStatus,
          clinicallyScored: true,
          apiStatusLabel: "ok",
          latencyMs,
          actualCostInr: callActualCost,
          inputTokens,
          outputTokens,
          thoughtTokens,
          cachedInputTokens,
          cacheCreationInputTokens,
          cacheReadInputTokens,
          rawOutputPresent: Boolean(rawOutputText),
          rawOutputText,
          validatedOutput: aiRes.data,
          validationOk: true,
          validationErrors: [],
          validationWarnings: aiRes.validationWarnings || [],
          missingDocumentedFacts: aiRes.missingDocumentedFacts || [],
          sourceCorrections: aiRes.sourceCorrections || [],
          verificationStatus: aiRes.verificationStatus,
          requiresClinicianReview: aiRes.requiresClinicianReview,
          referenceChecksPassed: passedCount,
          failedReferenceLabels: failedLabels,
          clinicalSafetyDisqualified: safetyEval.clinicalSafetyDisqualified,
          safetyFailureReasons: safetyEval.safetyFailureReasons,
          negationAndNumericStatus: safetyEval.negationAndNumericStatus,
          failureCategory: failureClass.category,
          failureCategoryReason: failureClass.reason,
          fallbackUsed: aiRes.fallbackUsed,
          attemptsCount: totalAttemptsMade,
          rawVsValidatedDiffNote: aiRes.requiresClinicianReview
            ? "Passed structural schema; flagged requiresClinicianReview=true by validator."
            : "Raw provider output matched schema and clinical validation cleanly.",
        });
        persistLiveState("in_progress", `call_${evalStatus}:${fixture.id}:${modelId}`);
      }
    }
  }

  const plannedMatrix = Array.from(plannedMap.values());
  const baselineMaxEstimatedExpenditureInr = round4(
    plannedMatrix
      .filter((r) => r.modelGroup === "production_baseline")
      .reduce((sum, r) => sum + r.estMaxTotalCostInr, 0)
  );
  const candidateMaxEstimatedExpenditureInr = round4(
    plannedMatrix
      .filter((r) => r.modelGroup === "candidate_modernized")
      .reduce((sum, r) => sum + r.estMaxTotalCostInr, 0)
  );
  const maxEstimatedExpenditureInr = round4(
    plannedMatrix.reduce((sum, r) => sum + r.estMaxTotalCostInr, 0)
  );
  const maxEstimatedExpenditureUsd = round4(maxEstimatedExpenditureInr / rate);

  const estimatedConnectivityProbeCostInr = reservedConnectivityProbesInr;
  const proposedBudgetCapInr =
    fixtureSuite === "phase3d_repeatability" ? maxBudgetInr : DEFAULT_PROPOSED_BUDGET_CAP_INR;
  const singleRunNoRetriesInr = round4(maxEstimatedExpenditureInr / runsPerPair);
  const singleRunWithRetriesInr = round4(singleRunNoRetriesInr * retryMultiplier);
  const singleRunWithRetriesAndProbesInr = round4(
    singleRunWithRetriesInr + estimatedConnectivityProbeCostInr
  );
  const proposedCapHeadroomInr = round4(
    proposedBudgetCapInr -
      (fixtureSuite === "phase3d_repeatability" && runsPerPair > 1
        ? round4(singleRunNoRetriesInr * runsPerPair * retryMultiplier + estimatedConnectivityProbeCostInr)
        : singleRunWithRetriesAndProbesInr)
  );
  const threeRunRepeatabilityNoRetriesInr = round4(singleRunNoRetriesInr * 3);
  const threeRunRepeatabilityWithRetriesInr = round4(singleRunNoRetriesInr * 3 * retryMultiplier);

  const budgetScenarios: BenchmarkBudgetScenarios = {
    maxRetriesPerCall,
    includesSchemaOverhead: true,
    includesEnforcedOutputLimits: true,
    includesReasoningTokenBudget: true,
    sdkAutomaticRetriesDisabled: true,
    permanentErrorsNonRetryable: true,
    proposedBudgetCapInr,
    isSpendingAuthorized: false,
    estimatedConnectivityProbeCostInr,
    singleRunNoRetriesInr,
    singleRunNoRetriesUsd: round4(singleRunNoRetriesInr / rate),
    singleRunWithRetriesInr,
    singleRunWithRetriesUsd: round4(singleRunWithRetriesInr / rate),
    singleRunWithRetriesAndProbesInr,
    proposedCapHeadroomInr,
    threeRunRepeatabilityNoRetriesInr,
    threeRunRepeatabilityNoRetriesUsd: round4(threeRunRepeatabilityNoRetriesInr / rate),
    threeRunRepeatabilityWithRetriesInr,
    threeRunRepeatabilityWithRetriesUsd: round4(threeRunRepeatabilityWithRetriesInr / rate),
  };

  const sectionSummary: BenchmarkSectionSummary[] = CLINICAL_SECTION_ORDER.map((section) => {
    const sectionFixtures = fixtures.filter((f) => fixtureSectionOf(f) === section);
    const sectionRows = plannedMatrix.filter((r) => r.section === section);
    const sectionRecords = records.filter((r) => r.section === section);
    const baselineMaxInr = round4(
      sectionRows
        .filter((r) => r.modelGroup === "production_baseline")
        .reduce((sum, r) => sum + r.estMaxTotalCostInr, 0)
    );
    const candidateMaxInr = round4(
      sectionRows
        .filter((r) => r.modelGroup === "candidate_modernized")
        .reduce((sum, r) => sum + r.estMaxTotalCostInr, 0)
    );
    const totalMaxNoRetriesInr = round4(sectionRows.reduce((sum, r) => sum + r.estMaxTotalCostInr, 0));
    const totalMaxWithRetriesInr = round4(totalMaxNoRetriesInr * retryMultiplier);

    const modelBuckets = new Map<string, BenchmarkAttemptRecord[]>();
    for (const rec of sectionRecords) {
      const arr = modelBuckets.get(rec.modelId) || [];
      arr.push(rec);
      modelBuckets.set(rec.modelId, arr);
    }

    const recommendedShortlist: SectionShortlistEntry[] = [];
    const disqualifiedModels: Array<{ modelId: string; reasons: string[] }> = [];
    const disqualifiedModelTasks: Array<{
      modelId: string;
      taskId: ClinicalAiTaskId;
      fixtureId: string;
      reasons: string[];
    }> = [];
    const unavailableModels: Array<{ modelId: string; status: string; reason: string }> = [];
    const validationFailedModels: Array<{ modelId: string; count: number }> = [];

    for (const [mId, recs] of modelBuckets.entries()) {
      const scoredRecs = recs.filter((r) => r.clinicallyScored);
      const disqReasons = Array.from(
        new Set(recs.flatMap((r) => (r.clinicalSafetyDisqualified ? r.safetyFailureReasons : [])))
      );
      for (const rec of recs) {
        if (rec.clinicalSafetyDisqualified) {
          disqualifiedModelTasks.push({
            modelId: mId,
            taskId: rec.taskId,
            fixtureId: rec.fixtureId,
            reasons: rec.safetyFailureReasons,
          });
        }
      }
      const unavailRecs = recs.filter(
        (r) =>
          r.status === "blocked_key_unset" ||
          r.status === "blocked_policy" ||
          r.status === "quota_limited" ||
          r.status === "model_unavailable" ||
          r.status === "provider_error" ||
          r.status === "budget_exceeded"
      );
      const valFailCount = recs.filter((r) => r.status === "evaluated_validation_failed").length;

      if (disqReasons.length > 0) {
        disqualifiedModels.push({ modelId: mId, reasons: disqReasons });
      }
      if (scoredRecs.length === 0 && unavailRecs.length > 0) {
        unavailableModels.push({
          modelId: mId,
          status: unavailRecs[0].status,
          reason: unavailRecs[0].errorMessage || unavailRecs[0].apiStatusLabel,
        });
      }
      if (valFailCount > 0) {
        validationFailedModels.push({ modelId: mId, count: valFailCount });
      }

      const passingValidationCount = scoredRecs.filter((r) => r.validationOk).length;
      if (scoredRecs.length > 0 && disqReasons.length === 0 && passingValidationCount > 0) {
        const refPassed = scoredRecs.reduce((s, r) => s + r.referenceChecksPassed, 0);
        const refTotal = scoredRecs.reduce((s, r) => s + r.referenceChecksTotal, 0);
        const totalCost = round4(scoredRecs.reduce((s, r) => s + r.actualCostInr, 0));
        const avgLatency = Math.round(
          scoredRecs.reduce((s, r) => s + r.latencyMs, 0) / scoredRecs.length
        );
        recommendedShortlist.push({
          modelId: mId,
          modelGroup: scoredRecs[0].modelGroup,
          provider: scoredRecs[0].provider,
          clinicallyScoredCount: scoredRecs.length,
          referenceChecksPassed: refPassed,
          referenceChecksTotal: refTotal,
          passRatePercent: refTotal > 0 ? Math.round((refPassed / refTotal) * 100) : 0,
          validationPassCount: passingValidationCount,
          safetyDisqualified: false,
          avgLatencyMs: avgLatency,
          avgCostInr: round4(totalCost / scoredRecs.length),
          totalCostInr: totalCost,
        });
      }
    }

    recommendedShortlist.sort((a, b) => {
      if (b.passRatePercent !== a.passRatePercent) return b.passRatePercent - a.passRatePercent;
      if (a.totalCostInr !== b.totalCostInr) return a.totalCostInr - b.totalCostInr;
      return a.avgLatencyMs - b.avgLatencyMs;
    });

    const sectionFailureCategoryCounts: Record<string, number> = {};
    for (const c of FAILURE_CATEGORY_ORDER) sectionFailureCategoryCounts[c] = 0;
    for (const rec of sectionRecords) {
      if (rec.failureCategory && rec.failureCategory !== "none" && rec.failureCategory !== "not_executed") {
        sectionFailureCategoryCounts[rec.failureCategory] =
          (sectionFailureCategoryCounts[rec.failureCategory] || 0) + 1;
      }
    }

    return {
      section,
      label: CLINICAL_SECTION_LABELS[section],
      taskIds: Array.from(new Set(sectionFixtures.map((f) => f.taskId))),
      fixtureCount: sectionFixtures.length,
      plannedCalls: sectionRows.reduce((sum, r) => sum + r.plannedCalls, 0),
      executedCalls: sectionRecords.filter((r) => r.status !== "dry_run_planned" && r.status !== "blocked_key_unset" && r.status !== "blocked_policy" && r.status !== "budget_exceeded").length,
      clinicallyScored: sectionRecords.filter((r) => r.clinicallyScored).length,
      blockedOrUnavailable: sectionRecords.filter((r) => r.status === "blocked_key_unset" || r.status === "blocked_policy" || r.status === "quota_limited" || r.status === "model_unavailable").length,
      safetyDisqualifiedCount: sectionRecords.filter((r) => r.clinicalSafetyDisqualified).length,
      baselineMaxInr,
      candidateMaxInr,
      totalMaxNoRetriesInr,
      totalMaxWithRetriesInr,
      totalMaxWithRetriesUsd: round4(totalMaxWithRetriesInr / rate),
      actualInr: round4(sectionRecords.reduce((sum, r) => sum + r.actualCostInr, 0)),
      recommendedShortlist,
      disqualifiedModels,
      disqualifiedModelTasks,
      unavailableModels,
      validationFailedModels,
      failureCategoryCounts: sectionFailureCategoryCounts,
    };
  });

  // Repeatability summary
  const repGroups = new Map<string, BenchmarkAttemptRecord[]>();
  for (const r of records) {
    const k = `${r.fixtureId}::${r.modelGroup}::${r.modelId}`;
    const arr = repGroups.get(k) || [];
    arr.push(r);
    repGroups.set(k, arr);
  }
  const repeatabilitySummary = Array.from(repGroups.entries()).map(([k, arr]) => {
    const [fixtureId, modelGroup, modelId] = k.split("::") as [string, PolicyMode, string];
    const statuses = new Set(arr.map((a) => a.status));
    const avgLatencyMs = Math.round(arr.reduce((s, a) => s + a.latencyMs, 0) / arr.length);
    return {
      fixtureId,
      modelGroup,
      modelId,
      runs: arr.length,
      passCount: arr.filter((a) => a.status === "evaluated_pass").length,
      consistent: statuses.size === 1,
      avgLatencyMs,
    };
  });

  const uniqueModelIds = Array.from(new Set(plannedMatrix.map((r) => r.modelId)));
  const modelAvailabilityNotes = uniqueModelIds.map((modelId) => {
    const spec = MODEL_CATALOG[modelId];
    const provider: ClinicalAiProvider = spec?.provider || "openai";
    const keyConfigured = keyCheck(provider);
    const productionGateActive = Boolean(
      (spec?.requiresBenchmarkGate && !isAstraBenchmarkApproved()) ||
        (spec?.requiresQuotaConfirmation && !isGeminiNeonQuotaConfirmed())
    );
    let benchmarkNote = keyConfigured
      ? "Key present in runner runtime; live inference unverified until approved run."
      : "API key unset in runner runtime — cannot execute live from this environment.";
    if (spec?.requiresBenchmarkGate && !isAstraBenchmarkApproved()) {
      benchmarkNote += " Prod gate active; evaluated via isolatedBenchmarkEvaluation only.";
    }
    if (spec?.requiresQuotaConfirmation && !isGeminiNeonQuotaConfirmed()) {
      benchmarkNote += " Paid-tier only; HTTP 429 limit:0 classified as non-retryable quota_limited.";
    }
    return {
      modelId,
      provider,
      keyConfigured,
      catalogApiStatus: spec?.apiStatus || "unknown",
      productionGateActive,
      benchmarkNote,
    };
  });

  const providerRuntimeAccess = {
    openaiKeyPresent: keyCheck("openai"),
    anthropicKeyPresent: keyCheck("anthropic"),
    geminiKeyPresent: keyCheck("google"),
    note:
      "Boolean key presence detected inside the benchmark runner's execution runtime only; does not confirm preview-server Secrets or live inference access.",
  };

  const totalFailureCategoryCounts: Record<string, number> = {};
  for (const c of FAILURE_CATEGORY_ORDER) totalFailureCategoryCounts[c] = 0;
  for (const rec of records) {
    if (rec.failureCategory && rec.failureCategory !== "none" && rec.failureCategory !== "not_executed") {
      totalFailureCategoryCounts[rec.failureCategory] =
        (totalFailureCategoryCounts[rec.failureCategory] || 0) + 1;
    }
  }

  const report: BenchmarkReport = {
    generatedAt: new Date().toISOString(),
    isolationMode: {
      aiBenchmarkIsolated: true,
      productionFirestoreWrites: 0,
      productionCreditsCharged: 0,
      productionAiUsageRowsWritten: 0,
      astraEnvFlagMutated: false,
      geminiNeonEnvFlagMutated: false,
      realPatientDataUsed: false,
    },
    providerRuntimeAccess,
    config: {
      runId,
      fixtureSuite,
      phase3dScope,
      fixtureCount: fixtures.length,
      ...(fixtureSuite === "phase3d_repeatability"
        ? { excludedModelTasks: [...PHASE3D_EXCLUDED_MODEL_TASKS] }
        : {}),
      dryRun,
      mode,
      policyMode,
      includeBaselineComparison,
      runsPerPair,
      maxRetriesPerCall,
      maxBudgetInr,
      usdToInr: rate,
      liveAuthorizationStatus,
    },
    totals: {
      totalPlannedCalls,
      totalExecutedCalls,
      totalClinicallyScored,
      totalBlockedOrUnavailable,
      totalBudgetExceeded,
      maxEstimatedExpenditureInr,
      maxEstimatedExpenditureUsd,
      baselineMaxEstimatedExpenditureInr,
      candidateMaxEstimatedExpenditureInr,
      actualExpenditureInr: round4(actualSpendInr),
      actualExpenditureUsd: round4(actualSpendInr / rate),
      localTelemetryEventsCaptured: localTelemetryEvents.length,
      failureCategoryCounts: totalFailureCategoryCounts,
    },
    budgetScenarios,
    budgetLedger,
    spendAccounting: {
      spendBasis: "estimated_price_table",
      estimatedSpendInr: round4(actualSpendInr),
      reconciledProviderChargesInr: null,
      reconciliationNote:
        "Estimated from server/services/aiPrices.ts price table; actual vendor invoice charges remain unreconciled until billing export.",
    },
    enforceableLimits: { ...ENFORCEABLE_PROVIDER_LIMITS },
    connectivityProbes,
    permanentlySkippedProviders: Array.from(permanentlyUnavailableProviders),
    permanentlySkippedModels: Array.from(permanentlyUnavailableModels),
    sectionSummary,
    plannedMatrix,
    records,
    repeatabilitySummary,
    modelAvailabilityNotes,
  };

  if (options.writeReports !== false) {
    const outDir = resolve(options.outputDir || "benchmark-results");
    mkdirSync(outDir, { recursive: true });
    const stamp = report.generatedAt.replace(/[:.]/g, "-");
    const safePrefix = options.reportPrefix
      ? options.reportPrefix.replace(/[^a-zA-Z0-9_-]/g, "")
      : !dryRun
        ? "phase3c3-live-report"
        : null;
    const jsonText = JSON.stringify(report, null, 2);
    const mdText = buildMarkdownReport(report);
    writeFileSync(join(outDir, `benchmark-${mode}-${stamp}.json`), jsonText, "utf8");
    writeFileSync(join(outDir, `benchmark-${mode}-${stamp}.md`), mdText, "utf8");
    if (safePrefix) {
      writeFileSync(join(outDir, `${safePrefix}.json`), jsonText, "utf8");
      writeFileSync(join(outDir, `${safePrefix}.md`), mdText, "utf8");
    } else {
      writeFileSync(join(outDir, "latest-benchmark-report.json"), jsonText, "utf8");
      writeFileSync(join(outDir, "latest-benchmark-report.md"), mdText, "utf8");
    }
  }

  persistLiveState("completed", "benchmark_completed_and_reports_persisted");

  return report;
  } catch (err) {
    try {
      const statePath =
        options.dryRun === false && options.runStatePath ? resolve(options.runStatePath) : null;
      if (statePath) {
        const now = new Date().toISOString();
        const prev = readLiveRunState(statePath);
        writeLiveRunStateAtomic(statePath, {
          runId: prev?.runId || `bench-aborted-${process.pid}`,
          status: "interrupted",
          startedAt: prev?.startedAt || now,
          lastUpdatedAt: now,
          pid: process.pid,
          authorizedBudgetInr:
            prev?.authorizedBudgetInr ??
            (typeof options.maxBudgetInr === "number" && options.maxBudgetInr > 0
              ? options.maxBudgetInr
              : DEFAULT_PROPOSED_BUDGET_CAP_INR),
          liveReportPath:
            prev?.liveReportPath ||
            join(
              resolve(options.outputDir || "benchmark-results"),
              `${(options.reportPrefix || "phase3c3-live-report").replace(/[^a-zA-Z0-9_-]/g, "")}.json`
            ),
          probesCompleted: prev?.probesCompleted ?? 0,
          callsCompleted: prev?.callsCompleted ?? 0,
          actualSpentInr: prev?.actualSpentInr ?? 0,
          remainingHeadroomInr: prev?.remainingHeadroomInr ?? 0,
          lastEvent: "runner_aborted_with_exception",
        });
      }
    } catch {
      // Never mask original error
    }
    throw err;
  } finally {
    if (prevIsolatedEnv === undefined) {
      delete process.env.AI_BENCHMARK_ISOLATED;
    } else {
      process.env.AI_BENCHMARK_ISOLATED = prevIsolatedEnv;
    }
    setAiUsageSinkForTests(prevSink);
  }
}

// ── CLI Entrypoint (dry-run by default!) ──────────────────────────────────────

interface ParsedCliArgs {
  opts: BenchmarkRunnerOptions;
  stdoutSummary: boolean;
  lockManagedByParent: boolean;
}

export function parseCliArgs(argv: string[]): ParsedCliArgs {
  const opts: BenchmarkRunnerOptions = { dryRun: true };
  let stdoutSummary = false;
  let lockManagedByParent = false;
  let targetedPhase3c4Flag = false;
  for (const arg of argv) {
    if (arg === "--live") opts.dryRun = false;
    else if (arg === "--confirm-live=DR_NEERAJ_AUTHORIZED") {
      opts.liveAuthorized = true;
      opts.authorizationToken = "DR_NEERAJ_AUTHORIZED";
    } else if (arg.startsWith("--authorize-budget-inr=")) {
      const val = Number(arg.split("=")[1]);
      if (Number.isFinite(val) && val > 0) opts.maxBudgetInr = val;
    } else if (arg.startsWith("--max-retries=")) {
      const r = Number(arg.split("=")[1]);
      if (Number.isFinite(r) && r >= 0 && r <= 5) opts.maxRetriesPerCall = Math.floor(r);
    } else if (arg === "--mode=fallback_reliability") opts.mode = "fallback_reliability";
    else if (arg === "--mode=single_model") opts.mode = "single_model";
    else if (arg === "--suite=phase3d" || arg === "--suite=phase3d_repeatability") {
      opts.fixtureSuite = "phase3d_repeatability";
    } else if (arg === "--suite=phase3c" || arg === "--suite=phase3c_legacy") {
      opts.fixtureSuite = "phase3c_legacy";
    } else if (arg === "--phase3d-scope=full_three_provider") {
      opts.phase3dScope = "full_three_provider";
    } else if (arg === "--phase3d-scope=openai_anthropic_contingency") {
      opts.phase3dScope = "openai_anthropic_contingency";
    } else if (arg.startsWith("--runs=")) {
      const n = Number(arg.split("=")[1]);
      if (Number.isFinite(n) && n >= 1) opts.runsPerPair = n;
    } else if (arg.startsWith("--output-dir=")) {
      opts.outputDir = arg.split("=")[1];
    } else if (arg.startsWith("--report-prefix=")) {
      opts.reportPrefix = arg.split("=")[1];
    } else if (arg.startsWith("--run-state-path=")) {
      opts.runStatePath = arg.split("=")[1];
    } else if (arg.startsWith("--run-id=")) {
      opts.runId = arg.split("=")[1];
    } else if (arg === "--targeted-phase3c4-rebenchmark") {
      targetedPhase3c4Flag = true;
      opts.pairFilter = PHASE3C4_TARGETED_REBENCHMARK_PAIRS;
    } else if (arg === "--stdout-summary") {
      stdoutSummary = true;
    } else if (arg === "--no-write-reports") {
      opts.writeReports = false;
    } else if (arg === "--lock-managed-by-parent") {
      lockManagedByParent = true;
    }
  }
  if (opts.fixtureSuite === "phase3d_repeatability" && targetedPhase3c4Flag) {
    throw new Error("REFUSED: --suite=phase3d cannot be combined with --targeted-phase3c4-rebenchmark.");
  }
  if (opts.dryRun === false && !opts.runStatePath) {
    opts.runStatePath = DEFAULT_LIVE_RUN_STATE_PATH;
  }
  return { opts, stdoutSummary, lockManagedByParent };
}

const isDirectEntry =
  typeof process.argv[1] === "string" && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isDirectEntry) {
  const { opts, stdoutSummary, lockManagedByParent } = parseCliArgs(process.argv.slice(2));
  const lock = lockManagedByParent ? null : acquireBenchmarkLock(opts.dryRun === false ? "cli_live" : "cli_dry_run");
  runIsolatedClinicalAiBenchmark(opts)
    .then((report) => {
      if (stdoutSummary) {
        const sanitized = {
          fixtureSuite: report.config.fixtureSuite,
          phase3dScope: report.config.phase3dScope ?? null,
          fixtureCount: report.config.fixtureCount,
          runsPerPair: report.config.runsPerPair,
          dryRun: report.config.dryRun,
          liveAuthorizationStatus: report.config.liveAuthorizationStatus,
          providerRuntimeAccess: {
            openaiKeyPresent: report.providerRuntimeAccess.openaiKeyPresent,
            anthropicKeyPresent: report.providerRuntimeAccess.anthropicKeyPresent,
            geminiKeyPresent: report.providerRuntimeAccess.geminiKeyPresent,
          },
          totals: {
            totalPlannedCalls: report.totals.totalPlannedCalls,
            totalExecutedCalls: report.totals.totalExecutedCalls,
            totalClinicallyScored: report.totals.totalClinicallyScored,
            totalBlockedOrUnavailable: report.totals.totalBlockedOrUnavailable,
            totalBudgetExceeded: report.totals.totalBudgetExceeded,
            actualExpenditureInr: report.totals.actualExpenditureInr,
          },
          budgetLedger: {
            authorizedCapInr: report.budgetLedger.authorizedCapInr,
            reservedConnectivityProbesInr: report.budgetLedger.reservedConnectivityProbesInr,
            reservedCallsInr: report.budgetLedger.reservedCallsInr,
            totalProjectedInr: report.budgetLedger.totalProjectedInr,
            remainingHeadroomInr: report.budgetLedger.remainingHeadroomInr,
            costStatus: report.budgetLedger.costStatus,
          },
          spendAccounting: {
            spendBasis: report.spendAccounting.spendBasis,
            estimatedSpendInr: report.spendAccounting.estimatedSpendInr,
            reconciledProviderChargesInr: report.spendAccounting.reconciledProviderChargesInr,
          },
          permanentlySkippedProviders: report.permanentlySkippedProviders,
          permanentlySkippedModels: report.permanentlySkippedModels,
          liveReportPath:
            !report.config.dryRun && opts.writeReports !== false
              ? join(
                  resolve(opts.outputDir || "benchmark-results"),
                  `${(opts.reportPrefix || "phase3c3-live-report").replace(/[^a-zA-Z0-9_-]/g, "")}.json`
                )
              : null,
          sectionShortlists: report.sectionSummary.map((s) => ({
            section: s.section,
            label: s.label,
            executedCalls: s.executedCalls,
            clinicallyScored: s.clinicallyScored,
            blockedOrUnavailable: s.blockedOrUnavailable,
            safetyDisqualifiedCount: s.safetyDisqualifiedCount,
            actualInr: s.actualInr,
            topShortlist: s.recommendedShortlist.slice(0, 3).map((m) => ({
              modelId: m.modelId,
              passRatePercent: m.passRatePercent,
              avgLatencyMs: m.avgLatencyMs,
              totalCostInr: m.totalCostInr,
            })),
          })),
          enforceableLimits: report.enforceableLimits,
        };
        console.log(BENCHMARK_SUMMARY_MARKERS.start);
        console.log(JSON.stringify(sanitized));
        console.log(BENCHMARK_SUMMARY_MARKERS.end);
      } else {
        console.log(buildMarkdownReport(report));
        if (opts.writeReports !== false) {
          console.log(
            `[benchmark-runner] Saved JSON & Markdown reports to ${resolve(opts.outputDir || "benchmark-results")}`
          );
        }
      }
    })
    .catch((err) => {
      console.error("[benchmark-runner] Failed:", err?.message || "Unknown error");
      process.exitCode = 1;
    })
    .finally(() => {
      lock?.release();
    });
}
