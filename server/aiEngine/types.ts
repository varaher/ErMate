/**
 * server/aiEngine/types.ts
 *
 * Shared types for ErMate's Phase 1 Clinical AI Engine Foundation.
 * Scoped to Case Sheet, Discharge Summary, Handover, MATE, and
 * preserved Sonnet-only Clinical Q&A safeguards.
 */

export type ClinicalAiProvider = "openai" | "anthropic" | "google";

export type ClinicalAiTaskId =
  | "case_sheet_extract"
  | "case_sheet_hpi"
  | "case_sheet_clinical_abg"
  | "discharge_summary"
  | "handover_parse"
  | "handover_compile"
  | "handover_refine"
  | "mate_interpret"
  | "mate_clinical_extract"
  | "clinical_qa";

export type PolicyMode = "production_baseline" | "candidate_modernized";

export type ApiCapabilityStatus =
  | "confirmed_live"
  | "documented_key_unset"
  | "documented_paid_tier_only";

export type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high";

export interface ModelSpec {
  id: string;
  displayName: string;
  provider: ClinicalAiProvider;
  tier: "fast_extract" | "balanced" | "flagship_reasoning" | "pro_fallback";
  apiStatus: ApiCapabilityStatus;
  /** True for legacy GPT-4o / Claude 4.x models; false for Claude 5.5 and Gemini 4. */
  supportsTemperature: boolean;
  /** Anthropic Claude 5.5 output_config.effort / format support. */
  supportsOutputConfig?: boolean;
  /** OpenAI Responses API (/v1/responses) recommended for GPT-6 family. */
  preferResponsesApi?: boolean;
  /** Google @google/genai ai.interactions.create for Gemini 4 family. */
  useInteractionsApi?: boolean;
  /** Default reasoning/thinking effort when supported. */
  defaultEffort?: ReasoningEffort;
  /** Supports strict JSON schema structured output. */
  supportsStructuredSchema: boolean;
  maxOutputTokensCap: number;
}

export interface TaskPolicy {
  taskId: ClinicalAiTaskId;
  category: "extraction" | "synthesis" | "reasoning" | "command_routing";
  mode: PolicyMode;
  description: string;
  allowedProviders: ClinicalAiProvider[];
  forbiddenProviders: ClinicalAiProvider[];
  /** Enforces Anthropic Sonnet-only policy (no Haiku/OpenAI/Gemini fallback). */
  sonnetOnly?: boolean;
  /** Permits multimodal image inputs ONLY when explicitly authorized for OCR/vision. */
  allowImageInput: boolean;
  /** Requires DPDP deidentifyText() execution before external provider dispatch. */
  requireDeidentification: boolean;
  /** Default deterministic temperature when model supports temperature. */
  temperature: number;
  perAttemptTimeoutMs: number;
  totalBudgetMs: number;
  maxOutputTokens: number;
  /** Ordered model IDs (primary first, fallback(s) sequential). */
  modelLadder: string[];
  /** Optional model override when input exceeds character threshold (e.g. Handover > 8k). */
  longInputThresholdChars?: number;
  longInputModelId?: string;
}

export interface ClinicalAiContext {
  requestId?: string;
  uid?: string | null;
  patientAgeYears?: number | null;
  isPediatric?: boolean;
  currentBed?: string | null;
  currentDisplayId?: string | null;
  hasExplicitConfirmation?: boolean;
  allowVisionImage?: boolean;
  imageApprovedForTransmission?: boolean;
  patientName?: string | null;
  clinicianName?: string | null;
  /** Optional documented source metadata for clinical fact cross-checking. */
  sourceMetadata?: Record<string, any>;
}

export interface ClinicalAiRequest {
  taskId: ClinicalAiTaskId;
  /** Raw clinical text or utterance (will be scrubbed once via deidentifyText). */
  sourceText: string;
  /** Optional pre-rendered prompt builder given scrubbed text; if omitted, uses sourceText. */
  buildPrompt?: (scrubbedText: string) => { systemPrompt?: string; userPrompt: string };
  systemPrompt?: string;
  mode?: PolicyMode;
  /** Optional explicit override ladder (must still pass task policy allowlist/safety). */
  overrideModelLadder?: string[];
  hasImageInput?: boolean;
  context?: ClinicalAiContext;
  /** Skip provider-level cost ledger side effect in isolated tests if desired. */
  skipUsageLogging?: boolean;
}

export type AdapterErrorCode =
  | "KEY_UNSET"
  | "AUTH_FAILED"
  | "QUOTA_OR_RATE_LIMIT"
  | "MODEL_UNAVAILABLE"
  | "TIMEOUT"
  | "NETWORK_ERROR"
  | "TRUNCATED_OUTPUT"
  | "PROVIDER_REFUSAL"
  | "INVALID_JSON"
  | "SCHEMA_INVALID"
  | "CLINICAL_VALIDATION_FAILED"
  | "POLICY_BLOCKED"
  | "CIRCUIT_OPEN"
  | "PROVIDER_ERROR";

export interface AdapterCallParams {
  model: ModelSpec;
  systemPrompt?: string;
  userPrompt: string;
  temperature: number;
  maxOutputTokens: number;
  timeoutMs: number;
  schemaName?: string;
  jsonSchema?: Record<string, any>;
  effort?: ReasoningEffort;
  signal?: AbortSignal;
}

export interface AdapterCallResult {
  rawText: string;
  parsedJson?: any;
  finishReason?: string;
  inputTokens: number;
  outputTokens: number;
  thoughtTokens?: number;
  httpStatus?: number;
  latencyMs: number;
}

export interface AttemptRecord {
  attemptNumber: number;
  provider: ClinicalAiProvider;
  model: string;
  status: "succeeded" | "failed" | "skipped_circuit" | "rejected_validation";
  errorCode?: AdapterErrorCode;
  safeErrorMessage?: string;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  thoughtTokens: number;
  estimatedCostInr: number;
  costKnown: boolean;
  promptDigestSha256: string;
}

export interface ClinicalValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  sanitizedData?: any;
}

export interface BillingReceipt {
  chargeable: boolean;
  reason:
    | "verified_ai_success"
    | "policy_blocked"
    | "all_providers_failed"
    | "validation_failed"
    | "fallback_draft_free";
  commitToken: string;
  committed: boolean;
}

export interface ClinicalAiResponse<T = any> {
  ok: boolean;
  taskId: ClinicalAiTaskId;
  mode: PolicyMode;
  data?: T;
  rawText?: string;
  provider?: ClinicalAiProvider;
  model?: string;
  deidentifiedSource: string;
  promptDigestSha256: string;
  phiStrippedCount: number;
  attempts: AttemptRecord[];
  fallbackUsed: boolean;
  totalLatencyMs: number;
  totalCostInr: number;
  validationWarnings: string[];
  billing: BillingReceipt;
  safeError?: {
    code: AdapterErrorCode;
    message: string;
  };
}

export type ProviderAdapterFn = (params: AdapterCallParams) => Promise<AdapterCallResult>;
