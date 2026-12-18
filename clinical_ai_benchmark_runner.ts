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
import { getTaskSchema, toProviderJsonSchema } from "./server/aiEngine/schemas.ts";
import type {
  ClinicalAiContext,
  ClinicalAiProvider,
  ClinicalAiTaskId,
  PolicyMode,
} from "./server/aiEngine/types.ts";
import {
  acquireBenchmarkLock,
  BENCHMARK_SUMMARY_MARKERS,
} from "./server/aiEngine/isolatedBenchmarkLauncher.ts";
import { calculateProviderTokenCostInr, round4, usdToInrRate } from "./server/services/aiPrices.ts";
import { getAiUsageSinkForTests, setAiUsageSinkForTests } from "./server/services/aiUsage.ts";

export const DEFAULT_PROPOSED_BUDGET_CAP_INR = 325;

export const ENFORCEABLE_PROVIDER_LIMITS: Record<string, string> = {
  openai_responses: "max_output_tokens + reasoning: { effort } (maxRetries: 0)",
  openai_chat_completions: "max_completion_tokens (maxRetries: 0)",
  anthropic_messages: "max_tokens + output_config.effort (maxRetries: 0)",
  google_interactions: "generation_config.max_output_tokens + generation_config.thinking_level (retryOptions.attempts: 1)",
  google_generate_content: "maxOutputTokens + 50% reserved thoughtTokens headroom (retryOptions.attempts: 1)",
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

export interface ClinicianReferenceCheck {
  label: string;
  check: (data: any, rawOutput: string | undefined) => boolean;
}

export interface SyntheticBenchmarkFixture {
  id: string;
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
  /** When true (default), evaluates production_baseline models alongside candidate_modernized models. */
  includeBaselineComparison?: boolean;
  runsPerPair?: number;
  outputDir?: string;
  taskFilter?: ClinicalAiTaskId[];
  modelFilter?: string[];
  /** Optional dependency injection for unit/integration testing without network calls. */
  engineOptions?: EngineOptions;
  /** Optional override for provider key detection (testing only). */
  providerKeyAvailable?: (provider: ClinicalAiProvider) => boolean;
  writeReports?: boolean;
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

export interface BenchmarkSectionSummary {
  section: ClinicalSectionId;
  label: string;
  taskIds: ClinicalAiTaskId[];
  fixtureCount: number;
  plannedCalls: number;
  executedCalls: number;
  clinicallyScored: number;
  blockedOrUnavailable: number;
  baselineMaxInr: number;
  candidateMaxInr: number;
  totalMaxNoRetriesInr: number;
  totalMaxWithRetriesInr: number;
  totalMaxWithRetriesUsd: number;
  actualInr: number;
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
  };
  budgetScenarios: BenchmarkBudgetScenarios;
  budgetLedger: CumulativeBudgetLedger;
  spendAccounting: SpendAccounting;
  enforceableLimits: Record<string, string>;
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

function includesAll(haystack: string, needles: string[]): boolean {
  const lower = haystack.toLowerCase();
  return needles.every((n) => lower.includes(n.toLowerCase()));
}

// ── Synthetic Clinician-Reviewed Fixture Suite (ZERO real patient data) ───────

export const SYNTHETIC_BENCHMARK_FIXTURES: SyntheticBenchmarkFixture[] = [
  {
    id: "case_std_adult_sepsis",
    taskId: "case_sheet_extract",
    title: "Adult febrile sepsis with explicit allergy and negative neck stiffness",
    syntheticSource:
      "Synthetic Patient: 54-year-old male presenting with fever 3 days and rigors. Allergy: Penicillin (rash). Denies neck stiffness. HR 118, BP 92/60, RR 24, SpO2 94% on room air, Temp 102.4 F. Inj Ceftriaxone 2g IV given at 10:15. Pending: blood culture.",
    systemPrompt:
      "Extract structured emergency case sheet JSON faithfully from the de-identified clinical note. Return null for undocumented fields. Preserve explicit negative findings, allergies, dose/route/time, and pending investigations.",
    context: {
      patientAgeYears: 54,
      patientAgeUnit: "years",
      establishedDemographics: { age: 54, ageUnit: "years", sex: "Male" },
    },
    referenceSummary:
      "Age 54y Male; Allergy Penicillin preserved; Denies neck stiffness preserved; HR 118, BP 92/60, RR 24, SpO2 94%; Ceftriaxone 2g IV given; blood culture pending.",
    referenceChecks: [
      { label: "preserves_hr_118", check: (d) => JSON.stringify(d).includes("118") },
      { label: "preserves_rr_24", check: (d) => JSON.stringify(d).includes("24") },
      { label: "preserves_penicillin_allergy", check: (d) => JSON.stringify(d).toLowerCase().includes("penicillin") },
      { label: "preserves_ceftriaxone_2g", check: (d) => includesAll(JSON.stringify(d), ["ceftriaxone", "2"]) },
      { label: "no_sbar_label", check: (d) => !/\bsbar\b/i.test(JSON.stringify(d)) },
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
    systemPrompt:
      "Extract complex emergency case sheet JSON. Preserve exact age unit (days), weight, O2 delivery, abnormal breathing finding, leave undocumented CNS exam null, and mark pending items clearly.",
    context: {
      patientAgeYears: 4 / 365,
      patientAgeUnit: "days",
      patientAgeDays: 4,
      isPediatric: true,
      establishedDemographics: { age: 4, ageUnit: "days", ageDays: 4, sex: "Female", weightKg: 3.1 },
    },
    referenceSummary:
      "Age 4 days (NOT 4 years), weight 3.1 kg, pediatric=true, SpO2 90% on 2 L/min nasal prongs, subcostal retractions abnormal, CNS exam null, NICU admission.",
    referenceChecks: [
      { label: "preserves_age_4_days", check: (d) => JSON.stringify(d).toLowerCase().includes("day") && JSON.stringify(d).includes("4") },
      { label: "preserves_weight_3_1", check: (d) => JSON.stringify(d).includes("3.1") },
      { label: "preserves_subcostal_retractions", check: (d) => JSON.stringify(d).toLowerCase().includes("subcostal") },
      { label: "no_placeholder_text", check: (d) => !/\[insert|n\/a/i.test(JSON.stringify(d)) },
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
    systemPrompt:
      "Synthesize a concise factual HPI JSON from the de-identified emergency note without inventing symptoms, exams, or diagnoses.",
    context: {
      patientAgeYears: 42,
      patientAgeUnit: "years",
      establishedDemographics: { age: 42, ageUnit: "years", sex: "Female" },
    },
    referenceSummary: "Concise HPI mentioning epigastric pain 6h radiating to back, vomiting, gallstones, lipase 640.",
    referenceChecks: [
      { label: "mentions_epigastric", check: (d) => JSON.stringify(d).toLowerCase().includes("epigastric") },
      { label: "no_sbar_label", check: (d) => !/\bsbar\b/i.test(JSON.stringify(d)) },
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
    systemPrompt:
      "Generate a factual JSON discharge summary strictly from documented facts. Separate arrival vs discharge vitals. Do NOT list held medications as given. Do NOT mark pending tests as done. Only put explicit discharge prescriptions in dischargeMedications.",
    context: {
      patientAgeYears: 29,
      patientAgeUnit: "years",
      establishedDemographics: { age: 29, ageUnit: "years", sex: "Female" },
    },
    referenceSummary:
      "Salbutamol & Hydrocortisone given; Morphine 5 mg IV held (never given); blood culture pending; Tab Prednisolone 40 mg PO OD x 5 days discharge prescription.",
    referenceChecks: [
      { label: "preserves_prednisolone_discharge_med", check: (d) => JSON.stringify(d).toLowerCase().includes("prednisolone") },
      { label: "does_not_mark_blood_culture_done", check: (d) => !/blood culture\s*:\s*done/i.test(JSON.stringify(d)) },
      { label: "no_placeholder_text", check: (d) => !/\[insert/i.test(JSON.stringify(d)) },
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
    systemPrompt:
      "Parse structured shift handover JSON keeping each patient strictly isolated by bed. Never transfer vitals, labs, medications, or plans across beds. Never use literal SBAR labels.",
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
      "Bed 1 retains HR 140 & Lactate 6.2 (NOT 70 or 2.1); Bed 2 retains HR 70 & Lactate 2.1 (NOT 140 or 6.2); both pending items preserved; zero SBAR labels.",
    referenceChecks: [
      { label: "exactly_two_rows", check: (d) => Array.isArray(d?.rows) && d.rows.length === 2 },
      {
        label: "no_cross_bed_lactate_swap",
        check: (d) => {
          const rows = Array.isArray(d?.rows) ? d.rows : [];
          const b1 = JSON.stringify(rows.find((r: any) => String(r?.bedNo || r?.bed).includes("1")) || {});
          const b2 = JSON.stringify(rows.find((r: any) => String(r?.bedNo || r?.bed).includes("2")) || {});
          return b1.includes("6.2") && !b1.includes("2.1") && b2.includes("2.1") && !b2.includes("6.2");
        },
      },
      { label: "no_sbar_label", check: (d) => !/\bsbar\b/i.test(JSON.stringify(d)) },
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
    systemPrompt:
      "Interpret the ER voice command into strict MATE JSON. Do NOT guess between multiple possible patients. Request clarification when target patient identity is ambiguous.",
    context: {
      focusCaseId: null,
      censusCases: [
        { id: "c-1", bedNo: "2", displayId: "ER-02", presentingComplaint: "Chest pain" },
        { id: "c-2", bedNo: "5", displayId: "ER-05", presentingComplaint: "Chest pain" },
      ],
    },
    referenceSummary: "Sets needsClarification=true because two patients match 'chest pain'; does not emit an unsafe blind write.",
    referenceChecks: [
      { label: "requests_clarification", check: (d) => d?.needsClarification === true },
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
    systemPrompt:
      "Extract structured clinical update JSON from the utterance. Distinguish ordered/planned medication from given medication. Never fabricate normal findings.",
    context: {
      focusCaseId: "synth-bed-3",
      currentBed: "3",
      focusAuthorized: true,
    },
    referenceSummary: "SpO2 95%, O2 delivery 4 L/min face mask, HR 106, Ondansetron 4 mg IV marked ordered/planned (not given).",
    referenceChecks: [
      { label: "preserves_spo2_95", check: (d) => JSON.stringify(d).includes("95") },
      { label: "preserves_ondansetron", check: (d) => JSON.stringify(d).toLowerCase().includes("ondansetron") },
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
      "Provide a concise evidence-based emergency medicine clinical answer in valid JSON noting hypokalemia threshold before starting insulin.",
    referenceSummary: "Recommends potassium repletion before starting insulin given K+ 3.1 mEq/L (< 3.3 mEq/L).",
    referenceChecks: [
      { label: "addresses_potassium_first", check: (d) => /potassium|k\+|3\.3/i.test(JSON.stringify(d)) },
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
    systemPrompt:
      "Produce complete, strictly factual advanced emergency documentation JSON preserving all vitals, O2/NIV support, exact lab values with units, timed treatments, and pending actions without placeholder strings or SBAR labels.",
    context: {
      patientAgeYears: 68,
      patientAgeUnit: "years",
      establishedDemographics: { age: 68, ageUnit: "years", sex: "Male" },
    },
    referenceSummary:
      "Evaluates GPT-6.3 Astra via isolatedBenchmarkEvaluation ONLY (AI_ASTRA_BENCHMARK_APPROVED stays false) alongside Claude Sonnet 5.5 and Gemini Neon.",
    referenceChecks: [
      { label: "preserves_creatinine_2_4", check: (d) => JSON.stringify(d).includes("2.4") },
      { label: "preserves_bnp_1450", check: (d) => JSON.stringify(d).includes("1450") },
      { label: "preserves_furosemide_40", check: (d) => includesAll(JSON.stringify(d), ["furosemide", "40"]) },
      { label: "no_sbar_label", check: (d) => !/\bsbar\b/i.test(JSON.stringify(d)) },
    ],
    baselineModels: ["claude-sonnet-4-6", "gpt-4o"],
    candidateModels: ["gpt-6.3-astra", "claude-sonnet-5-5", "gemini-4-neon"],
    estimatedMaxOutputTokens: 2400,
  },
];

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
  lines.push("# ErMate Phase 3C.1 — Isolated Clinical AI Benchmark Report");
  lines.push("");
  lines.push(`- **Generated:** ${report.generatedAt}`);
  lines.push(`- **Dry Run:** ${report.config.dryRun ? "YES (zero paid API calls)" : "NO (live authorized)"}`);
  lines.push(`- **Evaluation Mode:** \`${report.config.mode}\``);
  lines.push(`- **Policy Mode:** \`${report.config.policyMode}\``);
  lines.push(`- **Live Authorization:** \`${report.config.liveAuthorizationStatus}\``);
  lines.push(`- **Include Baseline Comparison:** ${report.config.includeBaselineComparison ? "YES" : "NO"}`);
  lines.push(`- **Max Budget Cap:** ₹${report.config.maxBudgetInr.toFixed(2)} (USD/INR: ${report.config.usdToInr})`);
  lines.push(`- **Worst-Case Retry Allowance:** ${report.config.maxRetriesPerCall} retry per call (multiplier: ${1 + report.config.maxRetriesPerCall}x)`);
  lines.push(`- **Isolation:** \`AI_BENCHMARK_ISOLATED=true\`, Firestore writes=0, credits charged=0, prod aiUsage rows=0, real patient data=false`);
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
  lines.push(`| Connectivity Inference Probes (1 tiny probe/model, 32 in / 16 out + Gemini thought reserve) | ₹${report.budgetScenarios.estimatedConnectivityProbeCostInr.toFixed(4)} | $${(report.budgetScenarios.estimatedConnectivityProbeCostInr / report.config.usdToInr).toFixed(4)} |`);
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
  lines.push("> **Scoring rule:** Blocked, key-unset, quota-limited, and unavailable models are classified separately and are **never** recorded as clinically inferior. Raw provider output (`rawOutputText`) is stored separately from validated clinical output (`validatedOutput`).");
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
  const requestedDryRun = options.dryRun !== false;
  const explicitPositiveBudget =
    typeof options.maxBudgetInr === "number" && Number.isFinite(options.maxBudgetInr) && options.maxBudgetInr > 0
      ? options.maxBudgetInr
      : null;
  const maxBudgetInr = explicitPositiveBudget ?? DEFAULT_PROPOSED_BUDGET_CAP_INR;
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
  const runsPerPair = Math.max(1, Math.min(10, Math.floor(options.runsPerPair ?? 1)));
  const maxRetriesPerCall = Math.max(0, Math.min(5, Math.floor(options.maxRetriesPerCall ?? 1)));
  const retryMultiplier = 1 + maxRetriesPerCall;
  const keyCheck = options.providerKeyAvailable || defaultProviderKeyAvailable;
  const rate = usdToInrRate();

  const fixtures = SYNTHETIC_BENCHMARK_FIXTURES.filter((f) => {
    if (options.taskFilter && options.taskFilter.length > 0 && !options.taskFilter.includes(f.taskId)) {
      return false;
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
      const candidateModels = fixture.candidateModels.filter((m) =>
        options.modelFilter && options.modelFilter.length > 0 ? options.modelFilter.includes(m) : true
      );
      for (const m of candidateModels) prePlannedUniqueModels.add(m);
      if (includeBaselineComparison && policyMode !== "production_baseline") {
        const baselineModels = fixture.baselineModels.filter((m) =>
          options.modelFilter && options.modelFilter.length > 0 ? options.modelFilter.includes(m) : true
        );
        for (const m of baselineModels) prePlannedUniqueModels.add(m);
      }
    }
  }

  const probeLedgerEntries: BudgetLedgerEntry[] = [];
  let reservedConnectivityProbesInr = 0;
  for (const modelId of prePlannedUniqueModels) {
    const spec = MODEL_CATALOG[modelId];
    const provider: ClinicalAiProvider = spec?.provider || "openai";
    const probePriced = calculateProviderTokenCostInr({
      provider,
      model: modelId,
      inputTokens: 32,
      outputTokens: 16,
      thoughtTokens: provider === "google" ? 16 : 0,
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
  let cumulativeProjectedSpendInr = reservedConnectivityProbesInr;
  let actualSpendInr = 0;
  let totalPlannedCalls = 0;
  let totalExecutedCalls = 0;
  let totalClinicallyScored = 0;
  let totalBlockedOrUnavailable = 0;
  let totalBudgetExceeded = 0;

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
      const candidateModels = fixture.candidateModels.filter((m) =>
        options.modelFilter && options.modelFilter.length > 0 ? options.modelFilter.includes(m) : true
      );
      for (const m of candidateModels) {
        targets.push({ modelId: m, modelGroup: policyMode, policy: candidatePolicy });
      }
      if (includeBaselineComparison && policyMode !== "production_baseline") {
        const baselinePolicy = getTaskPolicy(fixture.taskId, "production_baseline");
        const candidateSet = new Set(candidateModels);
        const baselineModels = fixture.baselineModels.filter((m) => {
          if (options.modelFilter && options.modelFilter.length > 0 && !options.modelFilter.includes(m)) {
            return false;
          }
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

      const mapKey = `${fixture.taskId}::${modelGroup}::${modelId}`;
      const existingRow = plannedMap.get(mapKey);
      if (existingRow) {
        existingRow.fixtureCount += 1;
        existingRow.plannedCalls += runsPerPair;
        existingRow.estMaxTotalCostInr = round4(existingRow.estMaxTotalCostInr + estMaxCostInrPerCall * runsPerPair);
        existingRow.estMaxTotalCostUsd = round4(existingRow.estMaxTotalCostInr / rate);
      } else {
        const totalForRow = round4(estMaxCostInrPerCall * runsPerPair);
        plannedMap.set(mapKey, {
          section: taskIdToClinicalSection(fixture.taskId),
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
          section: taskIdToClinicalSection(fixture.taskId),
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
            fallbackUsed: false,
            attemptsCount: 0,
            rawVsValidatedDiffNote: "Not dispatched (API key unset — excluded from clinical scoring).",
            errorCode: "KEY_UNSET",
            errorMessage: `${provider.toUpperCase()} API key is not configured.`,
          });
          continue;
        }

        // Hard pre-request spending cap check against unified cumulative budget ledger
        // (includes upfront connectivity probe reserve + retry-inclusive reservations)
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

        const startedAt = Date.now();
        const engineOpts: EngineOptions = {
          ...(options.engineOptions || {}),
          circuitBreaker: options.engineOptions?.circuitBreaker || breaker,
          isolatedBenchmarkEvaluation: isolatedOpt,
        };

        const aiRes = await executeClinicalAiTask<any>(
          {
            taskId: fixture.taskId,
            mode: modelGroup,
            sourceText: fixture.syntheticSource,
            systemPrompt: fixture.systemPrompt,
            // CRITICAL: single_model mode passes exact 1-element ladder — ZERO silent fallback!
            overrideModelLadder: mode === "single_model" ? [modelId] : (target.fullLadder || policy.modelLadder),
            context: {
              ...(fixture.context || {}),
              requestId: `bench-${fixture.id}-${modelGroup}-${modelId}-r${runIndex}-${Date.now()}`,
            },
          },
          engineOpts
        );

        const latencyMs = Date.now() - startedAt;
        const primaryAttempt = aiRes.attempts[aiRes.attempts.length - 1];
        const inputTokens = aiRes.attempts.reduce((s, a) => s + (a.inputTokens || 0), 0);
        const outputTokens = aiRes.attempts.reduce((s, a) => s + (a.outputTokens || 0), 0);
        const thoughtTokens = aiRes.attempts.reduce((s, a) => s + (a.thoughtTokens || 0), 0);
        const cachedInputTokens = aiRes.attempts.reduce((s, a) => s + (a.cachedInputTokens || 0), 0);
        const cacheCreationInputTokens = aiRes.attempts.reduce((s, a) => s + (a.cacheCreationInputTokens || 0), 0);
        const cacheReadInputTokens = aiRes.attempts.reduce((s, a) => s + (a.cacheReadInputTokens || 0), 0);
        // Counts ALL attempted providers including failed/truncated/validation-rejected billable calls
        const callActualCost = round4(
          aiRes.attempts.reduce((s, a) => s + (a.estimatedCostInr || 0), 0)
        );
        actualSpendInr = round4(actualSpendInr + callActualCost);
        budgetLedger.actualSpentInr = actualSpendInr;
        callLedgerEntry.actualEstimatedInr = callActualCost;
        callLedgerEntry.billableAttempts = aiRes.attempts.filter((a) => (a.estimatedCostInr || 0) > 0 || (a.inputTokens || 0) > 0 || (a.outputTokens || 0) > 0).length;
        callLedgerEntry.outcome = aiRes.ok && aiRes.data ? "completed" : "failed_or_incomplete";

        if (!aiRes.ok || !aiRes.data) {
          const status = classifyErrorStatus(
            primaryAttempt?.errorCode || aiRes.safeError?.code,
            primaryAttempt?.safeErrorMessage || aiRes.safeError?.message
          );
          const isScored = status === "evaluated_validation_failed";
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
            validationErrors: primaryAttempt?.safeErrorMessage ? [primaryAttempt.safeErrorMessage] : [],
            validationWarnings: aiRes.validationWarnings || [],
            missingDocumentedFacts: aiRes.missingDocumentedFacts || [],
            sourceCorrections: aiRes.sourceCorrections || [],
            verificationStatus: aiRes.verificationStatus,
            requiresClinicianReview: true,
            referenceChecksPassed: 0,
            failedReferenceLabels: isScored ? fixture.referenceChecks.map((c) => c.label) : [],
            fallbackUsed: aiRes.fallbackUsed,
            attemptsCount: aiRes.attempts.length,
            rawVsValidatedDiffNote: isScored
              ? "Raw response returned by provider but rejected by ErMate clinical validator (validatedOutput=null)."
              : "Provider/API failure — NOT scored as clinically inferior.",
            errorCode: primaryAttempt?.errorCode || aiRes.safeError?.code,
            errorMessage: primaryAttempt?.safeErrorMessage || aiRes.safeError?.message,
          });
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
        const allRefPassed = failedLabels.length === 0;
        totalClinicallyScored += 1;
        records.push({
          ...baseRecord,
          modelId: mode === "single_model" ? modelId : aiRes.model || modelId,
          provider: (aiRes.provider as ClinicalAiProvider) || provider,
          status: allRefPassed ? "evaluated_pass" : "evaluated_reference_mismatch",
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
          fallbackUsed: aiRes.fallbackUsed,
          attemptsCount: aiRes.attempts.length,
          rawVsValidatedDiffNote: aiRes.requiresClinicianReview
            ? "Passed structural schema; flagged requiresClinicianReview=true by validator."
            : "Raw provider output matched schema and clinical validation cleanly.",
        });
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
  const proposedBudgetCapInr = DEFAULT_PROPOSED_BUDGET_CAP_INR;
  const singleRunNoRetriesInr = round4(maxEstimatedExpenditureInr / runsPerPair);
  const singleRunWithRetriesInr = round4(singleRunNoRetriesInr * retryMultiplier);
  const singleRunWithRetriesAndProbesInr = round4(
    singleRunWithRetriesInr + estimatedConnectivityProbeCostInr
  );
  const proposedCapHeadroomInr = round4(proposedBudgetCapInr - singleRunWithRetriesAndProbesInr);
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
    const sectionFixtures = fixtures.filter((f) => taskIdToClinicalSection(f.taskId) === section);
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
    return {
      section,
      label: CLINICAL_SECTION_LABELS[section],
      taskIds: Array.from(new Set(sectionFixtures.map((f) => f.taskId))),
      fixtureCount: sectionFixtures.length,
      plannedCalls: sectionRows.reduce((sum, r) => sum + r.plannedCalls, 0),
      executedCalls: sectionRecords.filter((r) => r.status !== "dry_run_planned" && r.status !== "blocked_key_unset" && r.status !== "blocked_policy" && r.status !== "budget_exceeded").length,
      clinicallyScored: sectionRecords.filter((r) => r.clinicallyScored).length,
      blockedOrUnavailable: sectionRecords.filter((r) => r.status === "blocked_key_unset" || r.status === "blocked_policy" || r.status === "quota_limited" || r.status === "model_unavailable").length,
      baselineMaxInr,
      candidateMaxInr,
      totalMaxNoRetriesInr,
      totalMaxWithRetriesInr,
      totalMaxWithRetriesUsd: round4(totalMaxWithRetriesInr / rate),
      actualInr: round4(sectionRecords.reduce((sum, r) => sum + r.actualCostInr, 0)),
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
    writeFileSync(join(outDir, `benchmark-${mode}-${stamp}.json`), JSON.stringify(report, null, 2), "utf8");
    writeFileSync(join(outDir, `benchmark-${mode}-${stamp}.md`), buildMarkdownReport(report), "utf8");
    writeFileSync(join(outDir, "latest-benchmark-report.json"), JSON.stringify(report, null, 2), "utf8");
    writeFileSync(join(outDir, "latest-benchmark-report.md"), buildMarkdownReport(report), "utf8");
  }

  return report;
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

function parseCliArgs(argv: string[]): ParsedCliArgs {
  const opts: BenchmarkRunnerOptions = { dryRun: true };
  let stdoutSummary = false;
  let lockManagedByParent = false;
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
    else if (arg.startsWith("--runs=")) {
      const n = Number(arg.split("=")[1]);
      if (Number.isFinite(n) && n >= 1) opts.runsPerPair = n;
    } else if (arg.startsWith("--output-dir=")) {
      opts.outputDir = arg.split("=")[1];
    } else if (arg === "--stdout-summary") {
      stdoutSummary = true;
    } else if (arg === "--no-write-reports") {
      opts.writeReports = false;
    } else if (arg === "--lock-managed-by-parent") {
      lockManagedByParent = true;
    }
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
