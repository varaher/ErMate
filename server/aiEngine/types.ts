/**
 * server/aiEngine/types.ts
 *
 * Shared types for ErMate's Phase 1 Clinical AI Engine Foundation.
 * Scoped to Case Sheet, Discharge Summary, Handover, MATE, Advanced
 * Documentation, and preserved Sonnet-only Clinical Q&A safeguards.
 */

export type ClinicalAiProvider = "openai" | "anthropic" | "google";

export type ClinicalAiTaskId =
  | "case_sheet_extract"
  | "case_sheet_extract_complex"
  | "case_sheet_hpi"
  | "case_sheet_clinical_abg"
  | "discharge_summary"
  | "handover_parse"
  | "handover_compile"
  | "handover_refine"
  | "mate_interpret"
  | "mate_clinical_extract"
  | "advanced_documentation"
  | "clinical_qa";

export type PolicyMode = "production_baseline" | "candidate_modernized";

export type ApiCapabilityStatus =
  | "confirmed_live"
  | "catalog_listed_inference_unverified"
  | "catalog_listed_paid_tier_only"
  | "documented_key_unset"
  | "documented_paid_tier_only";

export type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high";

export type VerificationStatus =
  | "verified_ai_success"
  | "source_corrected_review_required"
  | "incomplete_clinician_review"
  | "policy_blocked"
  | "provider_failed";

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
  /** Requires explicit paid-tier quota confirmation before runtime dispatch. */
  requiresQuotaConfirmation?: boolean;
  /** Requires explicit benchmark approval gate before runtime dispatch. */
  requiresBenchmarkGate?: boolean;
  maxOutputTokensCap: number;
}

export interface TaskPolicy {
  taskId: ClinicalAiTaskId;
  category: "extraction" | "synthesis" | "reasoning" | "command_routing";
  mode: PolicyMode;
  description: string;
  allowedProviders: ClinicalAiProvider[];
  forbiddenProviders: ClinicalAiProvider[];
  /** Optional explicit model ID allowlist for task-specific candidate permissions. */
  allowedModels?: string[];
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

export interface HandoverSourcePatient {
  id?: string;
  caseId?: string;
  bedNo?: string;
  eligible?: boolean;
  sourceText: string;
}

export interface EstablishedPatientDemographics {
  age?: number | null;
  ageUnit?: "years" | "months" | "days" | "weeks" | null;
  ageMonths?: number | null;
  ageDays?: number | null;
  sex?: string | null;
  weightKg?: number | null;
}

export interface ClinicalAiContext {
  requestId?: string;
  uid?: string | null;
  workspaceId?: string | null;
  caseWorkspaceId?: string | null;
  patientAgeYears?: number | null;
  patientAgeUnit?: "years" | "months" | "days" | "weeks" | null;
  patientAgeMonths?: number | null;
  patientAgeDays?: number | null;
  /** Established patient demographics from existing patient record (never silently overridden by AI). */
  establishedDemographics?: EstablishedPatientDemographics;
  isPediatric?: boolean;
  currentBed?: string | null;
  currentDisplayId?: string | null;
  focusCaseId?: string | null;
  inUseCaseId?: string | null;
  focusAuthorized?: boolean;
  hasExplicitConfirmation?: boolean;
  allowVisionImage?: boolean;
  imageApprovedForTransmission?: boolean;
  /** Local-only scrubbing hints: NEVER serialized into external AI prompts. */
  patientName?: string | null;
  clinicianName?: string | null;
  /** Deprecated/untrusted client context fields — NEVER used to override server env gates. */
  geminiNeonQuotaConfirmed?: boolean;
  benchmarkGateApproved?: boolean;
  /** Per-patient source records for Handover AI-10 / AI-11 isolation. */
  sourcePatients?: HandoverSourcePatient[];
  /** Optional census cases for MATE disambiguation validation. */
  censusCases?: any[];
  /** Bounded documented source metadata for clinical fact cross-checking (allowlisted). */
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
  | "CANCELLED"
  | "NETWORK_ERROR"
  | "TRUNCATED_OUTPUT"
  | "PROVIDER_REFUSAL"
  | "MALFORMED_OUTPUT"
  | "INVALID_JSON"
  | "SCHEMA_INVALID"
  | "CLINICAL_VALIDATION_FAILED"
  | "POLICY_BLOCKED"
  | "IDEMPOTENCY_CONFLICT"
  | "REQUEST_IN_PROGRESS"
  | "ALREADY_COMPLETED"
  | "INSUFFICIENT_CREDITS"
  | "BILLING_TRANSACTION_FAILED"
  | "CIRCUIT_OPEN"
  | "ADAPTER_INCOMPATIBILITY"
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
  cachedInputTokens?: number;
  cacheCreationInputTokens?: number;
  cacheReadInputTokens?: number;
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
  cachedInputTokens?: number;
  cacheCreationInputTokens?: number;
  cacheReadInputTokens?: number;
  estimatedCostInr: number;
  costKnown: boolean;
  promptDigestSha256: string;
}

export interface ClinicalValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  sanitizedData?: any;
  /** True when omitted material source facts were safely corrected from source and require clinician review. */
  sourceCorrected?: boolean;
  sourceCorrections?: string[];
  /** Explicit clinician review flag when output is incomplete, ambiguous, or source-corrected. */
  requiresClinicianReview?: boolean;
  /** True when patient boundaries/identities cannot be safely resolved and require clinician clarification. */
  clarificationRequired?: boolean;
  /** Explicitly documented source facts omitted from AI output (AI-18). */
  missingDocumentedFacts?: string[];
}

export interface BillingReceipt {
  chargeable: boolean;
  reason:
    | "verified_ai_success"
    | "policy_blocked"
    | "all_providers_failed"
    | "validation_failed"
    | "incomplete_clinician_review"
    | "fallback_draft_free";
  commitToken: string;
  idempotencyKey?: string;
  uid?: string | null;
  workspaceId?: string | null;
  taskId?: ClinicalAiTaskId;
  requestId?: string | null;
  committed: boolean;
}

export interface ClinicalAiResponse<T = any> {
  ok: boolean;
  verificationStatus: VerificationStatus;
  requiresClinicianReview: boolean;
  clarificationRequired?: boolean;
  missingDocumentedFacts?: string[];
  sourceCorrections: string[];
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
