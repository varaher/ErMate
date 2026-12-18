/**
 * server/aiEngine/policies.ts
 *
 * Explicit model catalog and task-specific routing / safety policies for ErMate.
 *
 * Part D Candidate Model Matrix (opt-in ONLY via `AI_POLICY_MODE=candidate_modernized` or explicit request mode):
 * - Fast extraction & MATE (`case_sheet_extract`, `case_sheet_hpi`, `mate_interpret`, `mate_clinical_extract`):
 *     GPT-6 Luna -> Claude Haiku 5.5 -> Gemini Hydrogen
 * - Complex extraction, Discharge Summary & Handover (`case_sheet_extract_complex`, `discharge_summary`,
 *   `handover_parse`, `handover_refine`):
 *     GPT-6.2 Sol -> Claude Sonnet 5.5 -> Gemini Neon (quota-gated)
 * - Advanced documentation (`advanced_documentation`):
 *     GPT-6.3 Astra (benchmark-gated) -> Claude Sonnet 5.5 -> Gemini Neon (quota-gated)
 * - Clinical Q&A & ABG reasoning (`clinical_qa`, `case_sheet_clinical_abg`, `handover_compile`):
 *     Strict Claude Sonnet-only (`claude-sonnet-5-5` -> `claude-sonnet-4-6`; OpenAI & Google strictly forbidden)
 * - Non-AI deterministic workflows (`NO_AI_WORKFLOWS`): NEVER routed to LLMs.
 *
 * Production Boundary:
 *   Default mode remains `production_baseline`. Candidate policies are NEVER active by default.
 */

import type {
  ClinicalAiContext,
  ClinicalAiProvider,
  ClinicalAiTaskId,
  ModelSpec,
  PolicyMode,
  TaskPolicy,
} from "./types.ts";

/**
 * Workflows that MUST remain deterministic and NEVER invoke external AI models.
 */
export const NO_AI_WORKFLOWS = [
  "deterministic_mate_commands",
  "registry_handover_compilation",
  "handover_exports",
  "handover_logging",
] as const;

export type NoAiWorkflowId = (typeof NO_AI_WORKFLOWS)[number];

export const MODEL_CATALOG: Record<string, ModelSpec> = {
  // ── OpenAI GPT-6 (Candidate Modernized) ─────────────────────────
  "gpt-6-luna": {
    id: "gpt-6-luna",
    displayName: "GPT-6 Luna",
    provider: "openai",
    tier: "fast_extract",
    apiStatus: "documented_key_unset",
    supportsTemperature: true,
    preferResponsesApi: true,
    defaultEffort: "low",
    supportsStructuredSchema: true,
    maxOutputTokensCap: 8192,
  },
  "gpt-6.2-sol": {
    id: "gpt-6.2-sol",
    displayName: "GPT-6.2 Sol",
    provider: "openai",
    tier: "balanced",
    apiStatus: "documented_key_unset",
    supportsTemperature: true,
    preferResponsesApi: true,
    defaultEffort: "medium",
    supportsStructuredSchema: true,
    maxOutputTokensCap: 16384,
  },
  "gpt-6.3-astra": {
    id: "gpt-6.3-astra",
    displayName: "GPT-6.3 Astra",
    provider: "openai",
    tier: "flagship_reasoning",
    apiStatus: "documented_key_unset",
    supportsTemperature: true,
    preferResponsesApi: true,
    defaultEffort: "medium",
    supportsStructuredSchema: true,
    maxOutputTokensCap: 32768,
    requiresBenchmarkGate: true,
  },

  // ── Anthropic Claude 5.5 (Candidate Modernized) ─────────────────
  // CRITICAL: Claude 5.5 rejects temperature/top_p/top_k with HTTP 400.
  "claude-haiku-5-5": {
    id: "claude-haiku-5-5",
    displayName: "Claude Haiku 5.5",
    provider: "anthropic",
    tier: "fast_extract",
    apiStatus: "documented_key_unset",
    supportsTemperature: false,
    supportsOutputConfig: true,
    defaultEffort: "low",
    supportsStructuredSchema: true,
    maxOutputTokensCap: 8192,
  },
  "claude-sonnet-5-5": {
    id: "claude-sonnet-5-5",
    displayName: "Claude Sonnet 5.5",
    provider: "anthropic",
    tier: "balanced",
    apiStatus: "documented_key_unset",
    supportsTemperature: false,
    supportsOutputConfig: true,
    defaultEffort: "medium",
    supportsStructuredSchema: true,
    maxOutputTokensCap: 16384,
  },

  // ── Google Gemini 4 (Candidate Modernized) ──────────────────────
  // Gemini 4 uses ai.interactions.create with store:false & thinking_level (never "minimal").
  "gemini-4-hydrogen": {
    id: "gemini-4-hydrogen",
    displayName: "Gemini Hydrogen",
    provider: "google",
    tier: "fast_extract",
    apiStatus: "catalog_listed_inference_unverified",
    supportsTemperature: false,
    useInteractionsApi: true,
    defaultEffort: "low",
    supportsStructuredSchema: true,
    maxOutputTokensCap: 8192,
  },
  "gemini-4-helium": {
    id: "gemini-4-helium",
    displayName: "Gemini Helium",
    provider: "google",
    tier: "fast_extract",
    apiStatus: "catalog_listed_inference_unverified",
    supportsTemperature: false,
    useInteractionsApi: true,
    defaultEffort: "low",
    supportsStructuredSchema: true,
    maxOutputTokensCap: 8192,
  },
  "gemini-4-neon": {
    id: "gemini-4-neon",
    displayName: "Gemini Neon",
    provider: "google",
    tier: "pro_fallback",
    apiStatus: "catalog_listed_paid_tier_only",
    supportsTemperature: false,
    useInteractionsApi: true,
    defaultEffort: "medium",
    supportsStructuredSchema: true,
    maxOutputTokensCap: 16384,
    requiresQuotaConfirmation: true,
  },

  // ── Production Baseline Models (Active Locked Defaults) ─────────
  "gpt-4o-mini": {
    id: "gpt-4o-mini",
    displayName: "GPT-4o mini",
    provider: "openai",
    tier: "fast_extract",
    apiStatus: "documented_key_unset",
    supportsTemperature: true,
    preferResponsesApi: false,
    supportsStructuredSchema: true,
    maxOutputTokensCap: 4096,
  },
  "gpt-4o": {
    id: "gpt-4o",
    displayName: "GPT-4o",
    provider: "openai",
    tier: "balanced",
    apiStatus: "documented_key_unset",
    supportsTemperature: true,
    preferResponsesApi: false,
    supportsStructuredSchema: true,
    maxOutputTokensCap: 8192,
  },
  "claude-haiku-4-5-20251001": {
    id: "claude-haiku-4-5-20251001",
    displayName: "Claude Haiku 4.5",
    provider: "anthropic",
    tier: "fast_extract",
    apiStatus: "documented_key_unset",
    supportsTemperature: true,
    supportsOutputConfig: false,
    supportsStructuredSchema: false,
    maxOutputTokensCap: 4096,
  },
  "claude-sonnet-4-6": {
    id: "claude-sonnet-4-6",
    displayName: "Claude Sonnet 4.6",
    provider: "anthropic",
    tier: "balanced",
    apiStatus: "documented_key_unset",
    supportsTemperature: true,
    supportsOutputConfig: false,
    supportsStructuredSchema: false,
    maxOutputTokensCap: 8192,
  },
  "claude-sonnet-4-5-20250929": {
    id: "claude-sonnet-4-5-20250929",
    displayName: "Claude Sonnet 4.5",
    provider: "anthropic",
    tier: "balanced",
    apiStatus: "documented_key_unset",
    supportsTemperature: true,
    supportsOutputConfig: false,
    supportsStructuredSchema: false,
    maxOutputTokensCap: 8192,
  },
  "gemini-3.1-pro-preview": {
    id: "gemini-3.1-pro-preview",
    displayName: "Gemini 3.1 Pro Preview",
    provider: "google",
    tier: "pro_fallback",
    apiStatus: "catalog_listed_inference_unverified",
    supportsTemperature: true,
    useInteractionsApi: false,
    supportsStructuredSchema: true,
    maxOutputTokensCap: 8192,
  },
};

export function getDefaultPolicyMode(): PolicyMode {
  return process.env.AI_POLICY_MODE === "candidate_modernized"
    ? "candidate_modernized"
    : "production_baseline";
}

const BASELINE_POLICIES: Record<ClinicalAiTaskId, TaskPolicy> = {
  case_sheet_extract: {
    taskId: "case_sheet_extract",
    category: "extraction",
    mode: "production_baseline",
    description: "Case Sheet voice/text extraction (GPT-4o-mini -> Claude Haiku 4.5; Gemini forbidden)",
    allowedProviders: ["openai", "anthropic"],
    forbiddenProviders: ["google"],
    allowImageInput: false,
    requireDeidentification: true,
    temperature: 0.0,
    perAttemptTimeoutMs: 25_000,
    totalBudgetMs: 55_000,
    maxOutputTokens: 3500,
    modelLadder: ["gpt-4o-mini", "claude-haiku-4-5-20251001"],
  },
  case_sheet_extract_complex: {
    taskId: "case_sheet_extract_complex",
    category: "extraction",
    mode: "production_baseline",
    description: "Complex multi-section Case Sheet extraction (GPT-4o -> Claude Sonnet 4.6; Gemini forbidden)",
    allowedProviders: ["openai", "anthropic"],
    forbiddenProviders: ["google"],
    allowImageInput: false,
    requireDeidentification: true,
    temperature: 0.0,
    perAttemptTimeoutMs: 35_000,
    totalBudgetMs: 75_000,
    maxOutputTokens: 4500,
    modelLadder: ["gpt-4o", "claude-sonnet-4-6"],
  },
  case_sheet_hpi: {
    taskId: "case_sheet_hpi",
    category: "synthesis",
    mode: "production_baseline",
    description: "Case Sheet HPI synthesis from recorded case (GPT-4o-mini -> Claude Haiku 4.5)",
    allowedProviders: ["openai", "anthropic"],
    forbiddenProviders: ["google"],
    allowImageInput: false,
    requireDeidentification: true,
    temperature: 0.0,
    perAttemptTimeoutMs: 20_000,
    totalBudgetMs: 40_000,
    maxOutputTokens: 600,
    modelLadder: ["gpt-4o-mini", "claude-haiku-4-5-20251001"],
  },
  case_sheet_clinical_abg: {
    taskId: "case_sheet_clinical_abg",
    category: "reasoning",
    mode: "production_baseline",
    description: "Case Sheet ABG clinical reasoning (Sonnet only; deterministic engine primary)",
    allowedProviders: ["anthropic"],
    forbiddenProviders: ["openai", "google"],
    sonnetOnly: true,
    allowImageInput: false,
    requireDeidentification: true,
    temperature: 0.0,
    perAttemptTimeoutMs: 25_000,
    totalBudgetMs: 40_000,
    maxOutputTokens: 2000,
    modelLadder: ["claude-sonnet-4-6", "claude-sonnet-4-5-20250929"],
  },
  discharge_summary: {
    taskId: "discharge_summary",
    category: "synthesis",
    mode: "production_baseline",
    description: "Discharge Summary synthesis (Claude Sonnet -> GPT-4o; Gemini strictly forbidden)",
    allowedProviders: ["anthropic", "openai"],
    forbiddenProviders: ["google"],
    allowImageInput: false,
    requireDeidentification: true,
    temperature: 0.0,
    perAttemptTimeoutMs: 45_000,
    totalBudgetMs: 90_000,
    maxOutputTokens: 4500,
    modelLadder: ["claude-sonnet-4-6", "gpt-4o", "claude-sonnet-4-5-20250929"],
  },
  advanced_documentation: {
    taskId: "advanced_documentation",
    category: "synthesis",
    mode: "production_baseline",
    description: "Advanced clinical documentation synthesis (Claude Sonnet -> GPT-4o; Gemini forbidden in baseline)",
    allowedProviders: ["anthropic", "openai"],
    forbiddenProviders: ["google"],
    allowImageInput: false,
    requireDeidentification: true,
    temperature: 0.0,
    perAttemptTimeoutMs: 45_000,
    totalBudgetMs: 90_000,
    maxOutputTokens: 4500,
    modelLadder: ["claude-sonnet-4-6", "gpt-4o"],
  },
  handover_parse: {
    taskId: "handover_parse",
    category: "extraction",
    mode: "production_baseline",
    description: "Handover text parse (Claude Haiku/Sonnet -> Gemini Pro fallback; no Flash for text)",
    allowedProviders: ["anthropic", "google"],
    forbiddenProviders: ["openai"],
    allowImageInput: false,
    requireDeidentification: true,
    temperature: 0.0,
    perAttemptTimeoutMs: 45_000,
    totalBudgetMs: 95_000,
    maxOutputTokens: 4096,
    modelLadder: ["claude-haiku-4-5-20251001", "claude-sonnet-4-6", "gemini-3.1-pro-preview"],
    longInputThresholdChars: 8000,
    longInputModelId: "claude-sonnet-4-6",
  },
  handover_compile: {
    taskId: "handover_compile",
    category: "synthesis",
    mode: "production_baseline",
    description: "Handover shift sheet compilation (Claude Sonnet only)",
    allowedProviders: ["anthropic"],
    forbiddenProviders: ["openai", "google"],
    sonnetOnly: true,
    allowImageInput: false,
    requireDeidentification: true,
    temperature: 0.0,
    perAttemptTimeoutMs: 40_000,
    totalBudgetMs: 65_000,
    maxOutputTokens: 4096,
    modelLadder: ["claude-sonnet-4-6", "claude-sonnet-4-5-20250929"],
  },
  handover_refine: {
    taskId: "handover_refine",
    category: "synthesis",
    mode: "production_baseline",
    description: "Handover AI refinement (Claude Sonnet -> Gemini Pro fallback; mandatory de-id across all attempts)",
    allowedProviders: ["anthropic", "google"],
    forbiddenProviders: ["openai"],
    allowImageInput: false,
    requireDeidentification: true,
    temperature: 0.0,
    perAttemptTimeoutMs: 35_000,
    totalBudgetMs: 70_000,
    maxOutputTokens: 4096,
    modelLadder: ["claude-sonnet-4-6", "gemini-3.1-pro-preview"],
  },
  mate_interpret: {
    taskId: "mate_interpret",
    category: "command_routing",
    mode: "production_baseline",
    description: "MATE voice-command interpretation (GPT-4o-mini -> Claude Sonnet; no Gemini/images)",
    allowedProviders: ["openai", "anthropic"],
    forbiddenProviders: ["google"],
    allowImageInput: false,
    requireDeidentification: true,
    temperature: 0.0,
    perAttemptTimeoutMs: 12_000,
    totalBudgetMs: 25_000,
    maxOutputTokens: 800,
    modelLadder: ["gpt-4o-mini", "claude-sonnet-4-6"],
  },
  mate_clinical_extract: {
    taskId: "mate_clinical_extract",
    category: "extraction",
    mode: "production_baseline",
    description: "MATE clinical update extraction (separated from command routing and reasoning)",
    allowedProviders: ["openai", "anthropic"],
    forbiddenProviders: ["google"],
    allowImageInput: false,
    requireDeidentification: true,
    temperature: 0.0,
    perAttemptTimeoutMs: 25_000,
    totalBudgetMs: 50_000,
    maxOutputTokens: 3000,
    modelLadder: ["gpt-4o-mini", "claude-haiku-4-5-20251001"],
  },
  clinical_qa: {
    taskId: "clinical_qa",
    category: "reasoning",
    mode: "production_baseline",
    description: "Preserved Clinical Q&A / Case Discussion / Rounds Debrief (Sonnet-only policy)",
    allowedProviders: ["anthropic"],
    forbiddenProviders: ["openai", "google"],
    sonnetOnly: true,
    allowImageInput: false,
    requireDeidentification: true,
    temperature: 0.0,
    perAttemptTimeoutMs: 40_000,
    totalBudgetMs: 60_000,
    maxOutputTokens: 4000,
    modelLadder: ["claude-sonnet-4-6", "claude-sonnet-4-5-20250929"],
  },
};

const CANDIDATE_POLICIES: Record<ClinicalAiTaskId, TaskPolicy> = {
  case_sheet_extract: {
    ...BASELINE_POLICIES.case_sheet_extract,
    mode: "candidate_modernized",
    description: "Candidate: Standard Case Sheet extraction (GPT-6 Luna -> Claude Haiku 5.5 -> Gemini Hydrogen)",
    allowedProviders: ["openai", "anthropic", "google"],
    forbiddenProviders: [],
    allowedModels: ["gpt-6-luna", "claude-haiku-5-5", "gemini-4-hydrogen", "gemini-4-helium"],
    modelLadder: ["gpt-6-luna", "claude-haiku-5-5", "gemini-4-hydrogen"],
  },
  case_sheet_extract_complex: {
    ...BASELINE_POLICIES.case_sheet_extract_complex,
    mode: "candidate_modernized",
    description: "Candidate: Complex Case Sheet extraction (GPT-6.2 Sol [or benchmark-gated GPT-6.3 Astra] -> Claude Sonnet 5.5 -> Gemini Neon [quota-gated])",
    allowedProviders: ["openai", "anthropic", "google"],
    forbiddenProviders: [],
    allowedModels: ["gpt-6.2-sol", "gpt-6.3-astra", "claude-sonnet-5-5", "gemini-4-neon"],
    modelLadder: ["gpt-6.2-sol", "claude-sonnet-5-5", "gemini-4-neon"],
  },
  case_sheet_hpi: {
    ...BASELINE_POLICIES.case_sheet_hpi,
    mode: "candidate_modernized",
    description: "Candidate: Case Sheet HPI synthesis (GPT-6 Luna -> Claude Haiku 5.5 -> Gemini Hydrogen)",
    allowedProviders: ["openai", "anthropic", "google"],
    forbiddenProviders: [],
    allowedModels: ["gpt-6-luna", "claude-haiku-5-5", "gemini-4-hydrogen", "gemini-4-helium"],
    modelLadder: ["gpt-6-luna", "claude-haiku-5-5", "gemini-4-hydrogen"],
  },
  case_sheet_clinical_abg: {
    ...BASELINE_POLICIES.case_sheet_clinical_abg,
    mode: "candidate_modernized",
    description: "Candidate: Case Sheet ABG reasoning (Claude Sonnet 5.5 -> Sonnet 4.6; strict Sonnet-only)",
    allowedProviders: ["anthropic"],
    forbiddenProviders: ["openai", "google"],
    allowedModels: ["claude-sonnet-5-5", "claude-sonnet-4-6"],
    modelLadder: ["claude-sonnet-5-5", "claude-sonnet-4-6"],
  },
  discharge_summary: {
    ...BASELINE_POLICIES.discharge_summary,
    mode: "candidate_modernized",
    description: "Candidate: Discharge Summary (GPT-6.2 Sol [or benchmark-gated GPT-6.3 Astra] -> Claude Sonnet 5.5 -> Gemini Neon [quota-gated]; Hydrogen forbidden)",
    allowedProviders: ["openai", "anthropic", "google"],
    forbiddenProviders: [],
    allowedModels: ["gpt-6.2-sol", "gpt-6.3-astra", "claude-sonnet-5-5", "gemini-4-neon"],
    modelLadder: ["gpt-6.2-sol", "claude-sonnet-5-5", "gemini-4-neon"],
  },
  advanced_documentation: {
    ...BASELINE_POLICIES.advanced_documentation,
    mode: "candidate_modernized",
    description: "Candidate: Advanced documentation (GPT-6.3 Astra [benchmark-gated] -> Claude Sonnet 5.5 -> Gemini Neon [quota-gated])",
    allowedProviders: ["openai", "anthropic", "google"],
    forbiddenProviders: [],
    allowedModels: ["gpt-6.3-astra", "claude-sonnet-5-5", "gemini-4-neon"],
    modelLadder: ["gpt-6.3-astra", "claude-sonnet-5-5", "gemini-4-neon"],
  },
  handover_parse: {
    ...BASELINE_POLICIES.handover_parse,
    mode: "candidate_modernized",
    description: "Candidate: Handover structured parse (GPT-6.2 Sol [or benchmark-gated GPT-6.3 Astra] -> Claude Sonnet 5.5 -> Gemini Neon [quota-gated]; Hydrogen forbidden)",
    allowedProviders: ["openai", "anthropic", "google"],
    forbiddenProviders: [],
    allowedModels: ["gpt-6.2-sol", "gpt-6.3-astra", "claude-sonnet-5-5", "gemini-4-neon"],
    modelLadder: ["gpt-6.2-sol", "claude-sonnet-5-5", "gemini-4-neon"],
    longInputThresholdChars: 8000,
    longInputModelId: "gpt-6.2-sol",
  },
  handover_compile: {
    ...BASELINE_POLICIES.handover_compile,
    mode: "candidate_modernized",
    description: "Candidate: Handover compilation (Claude Sonnet 5.5 -> Sonnet 4.6; strict Sonnet-only)",
    allowedProviders: ["anthropic"],
    forbiddenProviders: ["openai", "google"],
    allowedModels: ["claude-sonnet-5-5", "claude-sonnet-4-6"],
    modelLadder: ["claude-sonnet-5-5", "claude-sonnet-4-6"],
  },
  handover_refine: {
    ...BASELINE_POLICIES.handover_refine,
    mode: "candidate_modernized",
    description: "Candidate: Handover refinement (GPT-6.2 Sol [or benchmark-gated GPT-6.3 Astra] -> Claude Sonnet 5.5 -> Gemini Neon [quota-gated]; Hydrogen forbidden)",
    allowedProviders: ["openai", "anthropic", "google"],
    forbiddenProviders: [],
    allowedModels: ["gpt-6.2-sol", "gpt-6.3-astra", "claude-sonnet-5-5", "gemini-4-neon"],
    modelLadder: ["gpt-6.2-sol", "claude-sonnet-5-5", "gemini-4-neon"],
  },
  mate_interpret: {
    ...BASELINE_POLICIES.mate_interpret,
    mode: "candidate_modernized",
    description: "Candidate: MATE command interpretation (GPT-6 Luna -> Claude Haiku 5.5 -> Gemini Hydrogen)",
    allowedProviders: ["openai", "anthropic", "google"],
    forbiddenProviders: [],
    allowedModels: ["gpt-6-luna", "claude-haiku-5-5", "gemini-4-hydrogen", "gemini-4-helium"],
    modelLadder: ["gpt-6-luna", "claude-haiku-5-5", "gemini-4-hydrogen"],
  },
  mate_clinical_extract: {
    ...BASELINE_POLICIES.mate_clinical_extract,
    mode: "candidate_modernized",
    description: "Candidate: MATE clinical extraction (GPT-6 Luna -> Claude Haiku 5.5 -> Gemini Hydrogen)",
    allowedProviders: ["openai", "anthropic", "google"],
    forbiddenProviders: [],
    allowedModels: ["gpt-6-luna", "claude-haiku-5-5", "gemini-4-hydrogen", "gemini-4-helium"],
    modelLadder: ["gpt-6-luna", "claude-haiku-5-5", "gemini-4-hydrogen"],
  },
  clinical_qa: {
    ...BASELINE_POLICIES.clinical_qa,
    mode: "candidate_modernized",
    description: "Candidate: Preserved Sonnet-only Clinical Q&A (Claude Sonnet 5.5 -> Claude Sonnet 4.6; OpenAI/Google strictly forbidden)",
    allowedProviders: ["anthropic"],
    forbiddenProviders: ["openai", "google"],
    allowedModels: ["claude-sonnet-5-5", "claude-sonnet-4-6"],
    modelLadder: ["claude-sonnet-5-5", "claude-sonnet-4-6"],
  },
};

export function getTaskPolicy(taskId: ClinicalAiTaskId, mode: PolicyMode = getDefaultPolicyMode()): TaskPolicy {
  const table = mode === "candidate_modernized" ? CANDIDATE_POLICIES : BASELINE_POLICIES;
  return table[taskId];
}

export function getModelSpec(modelId: string): ModelSpec | undefined {
  return MODEL_CATALOG[modelId];
}

/**
 * Model capability gates MUST remain strictly under server control.
 * Request/client context flags can NEVER unlock Gemini Neon or GPT-6.3 Astra.
 */
export function isGeminiNeonQuotaConfirmed(_ctx?: ClinicalAiContext): boolean {
  return process.env.GEMINI_NEON_QUOTA_CONFIRMED === "true";
}

export function isAstraBenchmarkApproved(_ctx?: ClinicalAiContext): boolean {
  return process.env.AI_ASTRA_BENCHMARK_APPROVED === "true";
}

export interface IsolatedBenchmarkEvaluationOption {
  authorizedBy: "isolated_benchmark_runner";
  allowedModelIds: string[];
}

export function validateModelForTaskPolicy(
  policy: TaskPolicy,
  modelId: string,
  ctx?: ClinicalAiContext,
  isolatedBenchmarkEvaluation?: IsolatedBenchmarkEvaluationOption
): { allowed: boolean; reason?: string; spec?: ModelSpec } {
  const spec = MODEL_CATALOG[modelId];
  if (!spec) {
    return { allowed: false, reason: `Unknown model "${modelId}" is not registered in clinical policy catalog.` };
  }
  if (policy.forbiddenProviders.includes(spec.provider)) {
    return {
      allowed: false,
      reason: `Provider "${spec.provider}" is forbidden for task "${policy.taskId}".`,
    };
  }
  if (!policy.allowedProviders.includes(spec.provider)) {
    return {
      allowed: false,
      reason: `Provider "${spec.provider}" is not in allowedProviders for task "${policy.taskId}".`,
    };
  }
  if (policy.allowedModels && policy.allowedModels.length > 0 && !policy.allowedModels.includes(spec.id)) {
    return {
      allowed: false,
      reason: `Model "${modelId}" is not in allowedModels for task "${policy.taskId}".`,
    };
  }
  if (policy.sonnetOnly) {
    if (spec.provider !== "anthropic" || !/sonnet/i.test(spec.id)) {
      return {
        allowed: false,
        reason: `Task "${policy.taskId}" enforces strict Claude Sonnet-only policy; "${modelId}" is not permitted.`,
      };
    }
  }
  // Never allow Gemini on reasoning or Sonnet-only compilation tasks
  if (spec.provider === "google" && (policy.category === "reasoning" || policy.taskId === "handover_compile")) {
    return {
      allowed: false,
      reason: `Google Gemini is strictly restricted from ${policy.taskId}.`,
    };
  }
  // Pro-tier Gemini restriction on complex clinical synthesis/handover tasks (Hydrogen forbidden)
  if (
    spec.provider === "google" &&
    (policy.taskId === "handover_parse" ||
      policy.taskId === "handover_refine" ||
      policy.taskId === "discharge_summary" ||
      policy.taskId === "case_sheet_extract_complex" ||
      policy.taskId === "advanced_documentation")
  ) {
    if (spec.tier !== "pro_fallback") {
      return {
        allowed: false,
        reason: `Task "${policy.taskId}" only permits Pro-tier Gemini fallback (Gemini Neon), not "${modelId}".`,
      };
    }
  }

  const benchmarkBypassAllowed =
    isolatedBenchmarkEvaluation?.authorizedBy === "isolated_benchmark_runner" &&
    Array.isArray(isolatedBenchmarkEvaluation.allowedModelIds) &&
    isolatedBenchmarkEvaluation.allowedModelIds.includes(spec.id);

  // Gemini Neon requires confirmed paid-tier quota before production fallback use
  if (spec.requiresQuotaConfirmation && !isGeminiNeonQuotaConfirmed(ctx) && !benchmarkBypassAllowed) {
    return {
      allowed: false,
      reason: `Model "${modelId}" requires confirmed paid-tier quota (GEMINI_NEON_QUOTA_CONFIRMED=true) before routing.`,
    };
  }
  // GPT-6.3 Astra requires benchmark approval before production activation
  if (spec.requiresBenchmarkGate && !isAstraBenchmarkApproved(ctx) && !benchmarkBypassAllowed) {
    return {
      allowed: false,
      reason: `Model "${modelId}" is gated behind benchmark approval (AI_ASTRA_BENCHMARK_APPROVED=true).`,
    };
  }
  return { allowed: true, spec };
}

export function isProviderPermittedForTask(
  taskId: ClinicalAiTaskId,
  provider: ClinicalAiProvider,
  mode: PolicyMode = getDefaultPolicyMode()
): boolean {
  const policy = getTaskPolicy(taskId, mode);
  return policy.allowedProviders.includes(provider) && !policy.forbiddenProviders.includes(provider);
}
