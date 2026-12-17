/**
 * server/aiEngine/policies.ts
 *
 * Explicit model catalog and task-specific routing / safety policies for ErMate.
 *
 * Step 1 Verified Capability Snapshot (16 Dec 2026):
 * - Anthropic (`claude-haiku-5-5`, `claude-sonnet-5-5`): Official IDs & no-temperature
 *   (`output_config`) rule verified via platform.claude.com; ANTHROPIC_API_KEY unset in sandbox.
 * - OpenAI (`gpt-6-luna`, `gpt-6.2-sol`, `gpt-6.3-astra`): Official IDs & Responses/Chat params
 *   verified via platform.openai.com; OPENAI_API_KEY unset in sandbox.
 * - Google (`gemini-4-hydrogen`, `gemini-4-neon`): Both present in v1beta/models via live
 *   GEMINI_API_KEY. `gemini-4-hydrogen` confirmed working live via ai.interactions.create;
 *   `gemini-4-neon` returns 429 Free Tier limit=0 (requires paid tier).
 *
 * Step 5 Boundary: Production default mode remains `production_baseline` until Phase 2 switchover.
 */

import type {
  ClinicalAiProvider,
  ClinicalAiTaskId,
  ModelSpec,
  PolicyMode,
  TaskPolicy,
} from "./types.ts";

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
  // Gemini 4 uses ai.interactions.create with store:false & thinking_level (no temperature).
  "gemini-4-hydrogen": {
    id: "gemini-4-hydrogen",
    displayName: "Gemini Hydrogen",
    provider: "google",
    tier: "fast_extract",
    apiStatus: "confirmed_live",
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
    apiStatus: "documented_paid_tier_only",
    supportsTemperature: false,
    useInteractionsApi: true,
    defaultEffort: "medium",
    supportsStructuredSchema: true,
    maxOutputTokensCap: 16384,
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
    apiStatus: "documented_paid_tier_only",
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
    description: "Candidate: Case Sheet extraction (GPT-6 Luna -> Claude Haiku 5.5 -> GPT-6.2 Sol; Gemini forbidden)",
    modelLadder: ["gpt-6-luna", "claude-haiku-5-5", "gpt-6.2-sol"],
  },
  case_sheet_hpi: {
    ...BASELINE_POLICIES.case_sheet_hpi,
    mode: "candidate_modernized",
    description: "Candidate: Case Sheet HPI synthesis (GPT-6 Luna -> Claude Haiku 5.5)",
    modelLadder: ["gpt-6-luna", "claude-haiku-5-5"],
  },
  case_sheet_clinical_abg: {
    ...BASELINE_POLICIES.case_sheet_clinical_abg,
    mode: "candidate_modernized",
    description: "Candidate: Case Sheet ABG reasoning (Claude Sonnet 5.5 -> Sonnet 4.6; Sonnet-only)",
    modelLadder: ["claude-sonnet-5-5", "claude-sonnet-4-6"],
  },
  discharge_summary: {
    ...BASELINE_POLICIES.discharge_summary,
    mode: "candidate_modernized",
    description: "Candidate: Discharge Summary (Claude Sonnet 5.5 -> GPT-6.2 Sol -> GPT-6.3 Astra; Gemini forbidden)",
    modelLadder: ["claude-sonnet-5-5", "gpt-6.2-sol", "gpt-6.3-astra"],
  },
  handover_parse: {
    ...BASELINE_POLICIES.handover_parse,
    mode: "candidate_modernized",
    description: "Candidate: Handover structured parse (Claude Haiku 5.5 -> Claude Sonnet 5.5 -> Gemini Neon Pro fallback)",
    modelLadder: ["claude-haiku-5-5", "claude-sonnet-5-5", "gemini-4-neon"],
    longInputThresholdChars: 8000,
    longInputModelId: "claude-sonnet-5-5",
  },
  handover_compile: {
    ...BASELINE_POLICIES.handover_compile,
    mode: "candidate_modernized",
    description: "Candidate: Handover compilation (Claude Sonnet 5.5 -> Sonnet 4.6; Sonnet-only)",
    modelLadder: ["claude-sonnet-5-5", "claude-sonnet-4-6"],
  },
  handover_refine: {
    ...BASELINE_POLICIES.handover_refine,
    mode: "candidate_modernized",
    description: "Candidate: Handover refinement (Claude Sonnet 5.5 -> Gemini Neon; Hydrogen NOT allowed for clinical synthesis unless explicitly permitted)",
    modelLadder: ["claude-sonnet-5-5", "gemini-4-neon"],
  },
  mate_interpret: {
    ...BASELINE_POLICIES.mate_interpret,
    mode: "candidate_modernized",
    description: "Candidate: MATE command interpretation (GPT-6 Luna -> Claude Haiku 5.5 -> Claude Sonnet 5.5; no Gemini)",
    modelLadder: ["gpt-6-luna", "claude-haiku-5-5", "claude-sonnet-5-5"],
  },
  mate_clinical_extract: {
    ...BASELINE_POLICIES.mate_clinical_extract,
    mode: "candidate_modernized",
    description: "Candidate: MATE clinical extraction (GPT-6 Luna -> Claude Haiku 5.5; no Gemini)",
    modelLadder: ["gpt-6-luna", "claude-haiku-5-5"],
  },
  clinical_qa: {
    ...BASELINE_POLICIES.clinical_qa,
    mode: "candidate_modernized",
    description: "Candidate: Preserved Sonnet-only Clinical Q&A (Claude Sonnet 5.5 -> Claude Sonnet 4.6; Gemini/OpenAI strictly forbidden)",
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

export function validateModelForTaskPolicy(
  policy: TaskPolicy,
  modelId: string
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
  if (policy.sonnetOnly) {
    if (spec.provider !== "anthropic" || !/sonnet/i.test(spec.id)) {
      return {
        allowed: false,
        reason: `Task "${policy.taskId}" enforces strict Claude Sonnet-only policy; "${modelId}" is not permitted.`,
      };
    }
  }
  // Never allow Gemini Hydrogen/Flash-tier models on reasoning or handover Pro-only tasks
  if (
    spec.provider === "google" &&
    (policy.category === "reasoning" || policy.taskId === "discharge_summary" || policy.taskId === "handover_compile")
  ) {
    return {
      allowed: false,
      reason: `Google Gemini is strictly restricted from ${policy.taskId}.`,
    };
  }
  if (spec.provider === "google" && (policy.taskId === "handover_parse" || policy.taskId === "handover_refine")) {
    if (spec.tier !== "pro_fallback") {
      return {
        allowed: false,
        reason: `Task "${policy.taskId}" only permits Pro-tier Gemini fallback, not "${modelId}".`,
      };
    }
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
