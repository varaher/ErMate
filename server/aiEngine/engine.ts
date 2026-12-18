/**
 * server/aiEngine/engine.ts
 *
 * Shared Clinical AI Engine orchestrator.
 * Guarantees:
 *  1. Bounded allowlist sanitization of `req.context` (`sanitizeClinicalAiContext`) + single
 *     DPDP Act 2023 `deidentifyText()` pass + POST-CONSTRUCTION outbound PHI validation on
 *     BOTH `systemPrompt` and `userPrompt` (AI-15).
 *  2. Immutable `deidentifiedSource` + `promptDigestSha256` verified identically across all retries.
 *  3. Task-specific provider/model permissions, Sonnet-only Q&A, quota/benchmark gates, and
 *     unapproved clinical image blocking.
 *  4. Sequential execution with hard overall deadline AbortController, per-attempt timeout,
 *     and per-model circuit breaker. ZERO fan-out on primary success.
 *  5. Complete structural + clinical validation gate (AI-01–AI-14) before accepting any response.
 *  6. Single-record provider usage accounting via `runWithAiUsageTracking` (AI-17 — 1 HTTP call = 1 record;
 *     0 records for KEY_UNSET / POLICY_BLOCKED / CIRCUIT_OPEN) and durable idempotent billing receipt
 *     (AI-16 — zero charge on incomplete/source-corrected/failed/policy-blocked outputs).
 */

import { createHash, randomUUID } from "node:crypto";
import { deidentifyText } from "../deidentify.ts";
import { calculateProviderTokenCostInr, round4 } from "../services/aiPrices.ts";
import { logAiUsage, runWithAiUsageTracking } from "../services/aiUsage.ts";
import { DEFAULT_ADAPTERS, ProviderAdapterError, type AdapterRegistry } from "./adapters.ts";
import { buildBillingIdempotencyKey } from "./billing.ts";
import { ModelCircuitBreaker } from "./circuitBreaker.ts";
import {
  getDefaultPolicyMode,
  getTaskPolicy,
  validateModelForTaskPolicy,
  type IsolatedBenchmarkEvaluationOption,
} from "./policies.ts";
import {
  sanitizeClinicalAiContext,
  sanitizeDiagnosticMessage,
  validateOutboundPayloadNoPhi,
} from "./privacy.ts";
import { getTaskSchema } from "./schemas.ts";
import type {
  AdapterCallResult,
  AdapterErrorCode,
  AttemptRecord,
  BillingReceipt,
  ClinicalAiContext,
  ClinicalAiRequest,
  ClinicalAiResponse,
  TaskPolicy,
  VerificationStatus,
} from "./types.ts";
import { validateClinicalTaskOutput } from "./validators.ts";

export interface EngineOptions {
  adapters?: Partial<AdapterRegistry>;
  circuitBreaker?: ModelCircuitBreaker;
  now?: () => number;
  /** Test/benchmark-runner-only option; NEVER populated from HTTP requests or client context. */
  isolatedBenchmarkEvaluation?: IsolatedBenchmarkEvaluationOption;
}

const DEFAULT_BREAKER = new ModelCircuitBreaker();

const NON_NETWORK_ERROR_CODES = new Set<AdapterErrorCode>([
  "KEY_UNSET",
  "POLICY_BLOCKED",
  "CIRCUIT_OPEN",
]);

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function scrubInputClinicalText(
  raw: string,
  patientName?: string | null,
  clinicianName?: string | null
): {
  scrubbed: string;
  phiCount: number;
} {
  let text = String(raw || "");
  let extraStripped = 0;

  const stripName = (name: string | null | undefined, replacement: string) => {
    if (!name || name.trim().length < 3) return;
    const tokens = name
      .trim()
      .replace(/^(?:dr\.?|mr\.?|mrs\.?|ms\.?)\s+/i, "")
      .split(/\s+/)
      .filter((t) => t.length >= 3);
    for (const tok of tokens) {
      const re = new RegExp(`\\b${tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi");
      if (re.test(text)) {
        text = text.replace(re, replacement);
        extraStripped += 1;
      }
    }
  };

  stripName(patientName, "[PATIENT]");
  stripName(clinicianName, "[DOCTOR]");

  const phi = deidentifyText(text);
  return { scrubbed: phi.deidentified, phiCount: phi.phiCount + extraStripped };
}

function resolveModelLadder(policy: TaskPolicy, sourceLength: number, override?: string[]): string[] {
  if (override && override.length > 0) return override;
  const ladder = [...policy.modelLadder];
  if (
    policy.longInputThresholdChars &&
    policy.longInputModelId &&
    sourceLength > policy.longInputThresholdChars
  ) {
    const idx = ladder.indexOf(policy.longInputModelId);
    if (idx > 0) {
      ladder.splice(idx, 1);
      ladder.unshift(policy.longInputModelId);
    } else if (idx === -1) {
      ladder.unshift(policy.longInputModelId);
    }
  }
  return ladder;
}

function makeBillingReceipt(params: {
  chargeable: boolean;
  reason: BillingReceipt["reason"];
  taskId: ClinicalAiRequest["taskId"];
  requestId: string;
  ctx?: ClinicalAiContext;
}): BillingReceipt {
  return {
    chargeable: params.chargeable,
    reason: params.reason,
    commitToken: randomUUID(),
    committed: false,
    idempotencyKey: buildBillingIdempotencyKey({
      uid: params.ctx?.uid ?? null,
      workspaceId: params.ctx?.workspaceId ?? null,
      taskId: params.taskId,
      requestId: params.requestId,
    }),
    uid: params.ctx?.uid ?? null,
    workspaceId: params.ctx?.workspaceId ?? null,
    taskId: params.taskId,
    requestId: params.requestId,
  };
}

function buildBlockedResponse<T>(
  req: ClinicalAiRequest,
  policy: TaskPolicy,
  requestId: string,
  safeCtx: ClinicalAiContext | undefined,
  deidentifiedSource: string,
  promptDigestSha256: string,
  phiStrippedCount: number,
  code: AdapterErrorCode,
  message: string,
  started: number
): ClinicalAiResponse<T> {
  return {
    ok: false,
    taskId: req.taskId,
    mode: policy.mode,
    verificationStatus: "policy_blocked",
    requiresClinicianReview: true,
    sourceCorrections: [],
    deidentifiedSource,
    promptDigestSha256,
    phiStrippedCount,
    attempts: [],
    fallbackUsed: false,
    totalLatencyMs: Date.now() - started,
    totalCostInr: 0,
    validationWarnings: [],
    billing: makeBillingReceipt({
      chargeable: false,
      reason: "policy_blocked",
      taskId: req.taskId,
      requestId,
      ctx: safeCtx,
    }),
    safeError: { code, message: sanitizeDiagnosticMessage(message) },
  };
}

/**
 * Single-charge in-memory latch helper (complements durable transactional
 * `chargeCreditsIdempotently` in `server/aiEngine/billing.ts`).
 */
export function claimSingleCharge(receipt: BillingReceipt): boolean {
  if (!receipt.chargeable || receipt.committed) return false;
  receipt.committed = true;
  return true;
}

export async function executeClinicalAiTask<T = any>(
  req: ClinicalAiRequest,
  opts: EngineOptions = {}
): Promise<ClinicalAiResponse<T>> {
  const started = Date.now();
  const mode = req.mode || getDefaultPolicyMode();
  const policy = getTaskPolicy(req.taskId, mode);
  const breaker = opts.circuitBreaker || DEFAULT_BREAKER;
  const adapters: AdapterRegistry = { ...DEFAULT_ADAPTERS, ...(opts.adapters || {}) };

  // 0. Sanitize context using bounded allowlist (AI-15: never trust arbitrary client keys)
  const safeCtx = sanitizeClinicalAiContext(req.context);
  const requestId = safeCtx?.requestId || randomUUID();

  // 1. Pre-flight image transmission guard
  if (req.hasImageInput) {
    if (!policy.allowImageInput || !safeCtx?.allowVisionImage || !safeCtx?.imageApprovedForTransmission) {
      return buildBlockedResponse(
        req,
        policy,
        requestId,
        safeCtx,
        "",
        sha256(""),
        0,
        "POLICY_BLOCKED",
        `Image transmission rejected for task "${req.taskId}" — clinical images are blocked unless explicitly approved for vision OCR.`,
        started
      );
    }
  }

  // 2. DPDP Act 2023 Single De-identification Pass (shared identically across all fallback attempts)
  const { scrubbed, phiCount } = policy.requireDeidentification
    ? scrubInputClinicalText(req.sourceText, safeCtx?.patientName, safeCtx?.clinicianName)
    : { scrubbed: String(req.sourceText || ""), phiCount: 0 };

  const built = req.buildPrompt
    ? req.buildPrompt(scrubbed)
    : { systemPrompt: req.systemPrompt, userPrompt: scrubbed };

  const systemPrompt = built.systemPrompt ?? req.systemPrompt;
  const userPrompt = built.userPrompt;

  // AI-15: Post-construction outbound PHI validation on BOTH systemPrompt and userPrompt
  // Guarantees prompt builders or metadata can NEVER reintroduce PHI.
  if (policy.requireDeidentification) {
    const outboundCheck = validateOutboundPayloadNoPhi({
      systemPrompt,
      userPrompt,
      patientName: safeCtx?.patientName,
      clinicianName: safeCtx?.clinicianName,
    });
    if (!outboundCheck.clean) {
      return buildBlockedResponse(
        req,
        policy,
        requestId,
        safeCtx,
        "",
        sha256(""),
        phiCount,
        "POLICY_BLOCKED",
        `Protected health identifier detected in outbound payload (${outboundCheck.findings.join(", ")}); blocked external transmission.`,
        started
      );
    }
  }

  const canonicalPayload = `${systemPrompt || ""}\n---\n${userPrompt}`;
  const promptDigestSha256 = sha256(canonicalPayload);

  // 3. Validate candidate ladder against task-specific provider/model/quota/benchmark gates
  const candidateLadder = resolveModelLadder(policy, scrubbed.length, req.overrideModelLadder);
  const schemaSpec = getTaskSchema(req.taskId);

  const attempts: AttemptRecord[] = [];
  let totalCostInr = 0;
  let lastErrorCode: AdapterErrorCode = "PROVIDER_ERROR";
  let lastSafeError = "Clinical AI is temporarily unavailable. Manual clinical documentation remains active.";
  let lastMissingFacts: string[] = [];
  let lastClarificationRequired = false;
  let lastRawText: string | undefined;

  const permittedSpecs = [];
  for (const modelId of candidateLadder) {
    const check = validateModelForTaskPolicy(policy, modelId, safeCtx, opts.isolatedBenchmarkEvaluation);
    if (!check.allowed || !check.spec) {
      lastErrorCode = "POLICY_BLOCKED";
      lastSafeError = check.reason || `Model ${modelId} blocked by clinical policy.`;
      continue;
    }
    permittedSpecs.push(check.spec);
  }

  if (permittedSpecs.length === 0) {
    return buildBlockedResponse(
      req,
      policy,
      requestId,
      safeCtx,
      scrubbed,
      promptDigestSha256,
      phiCount,
      "POLICY_BLOCKED",
      lastSafeError,
      started
    );
  }

  // Overall request deadline AbortController bounded by policy.totalBudgetMs
  const totalBudgetMs = Math.max(200, policy.totalBudgetMs);
  const overallController = new AbortController();
  const overallTimer = setTimeout(
    () => overallController.abort(new Error("Overall request budget timeout")),
    totalBudgetMs
  );

  try {
    // 4. Sequential execution (no fan-out; stops immediately after first validated success)
    for (let idx = 0; idx < permittedSpecs.length; idx++) {
      const spec = permittedSpecs[idx];
      const elapsed = Date.now() - started;
      const remainingBudget = totalBudgetMs - elapsed;
      if (remainingBudget <= 100 || overallController.signal.aborted) {
        lastErrorCode = "TIMEOUT";
        lastSafeError = "Clinical AI time budget exceeded. Please retry or continue manual entry.";
        break;
      }

      if (!breaker.canCall(spec.provider, spec.id)) {
        attempts.push({
          attemptNumber: attempts.length + 1,
          provider: spec.provider,
          model: spec.id,
          status: "skipped_circuit",
          errorCode: "CIRCUIT_OPEN",
          safeErrorMessage: `Circuit breaker temporarily open for ${spec.displayName}.`,
          latencyMs: 0,
          inputTokens: 0,
          outputTokens: 0,
          thoughtTokens: 0,
          estimatedCostInr: 0,
          costKnown: true,
          promptDigestSha256,
        });
        lastErrorCode = "CIRCUIT_OPEN";
        continue;
      }

      const attemptTimeout = Math.min(policy.perAttemptTimeoutMs, remainingBudget);
      const adapter = adapters[spec.provider];
      const featureName = `/ai-engine/${req.taskId}`;

      // AI-17: Track whether the global fetch hook already logged this vendor HTTP call.
      const tracked = await runWithAiUsageTracking<AdapterCallResult>(
        { uid: safeCtx?.uid ?? null, feature: featureName },
        () =>
          adapter({
            model: spec,
            systemPrompt,
            userPrompt,
            temperature: policy.temperature,
            maxOutputTokens: policy.maxOutputTokens,
            timeoutMs: attemptTimeout,
            schemaName: schemaSpec?.schemaName,
            jsonSchema: schemaSpec?.jsonSchema,
            effort: spec.defaultEffort,
            signal: overallController.signal,
          })
      );

      if (tracked.ok) {
        const res = tracked.value;
        const priced = calculateProviderTokenCostInr({
          provider: spec.provider,
          model: spec.id,
          inputTokens: res.inputTokens,
          outputTokens: res.outputTokens,
          thoughtTokens: res.thoughtTokens || 0,
          cachedInputTokens: res.cachedInputTokens,
          cacheCreationInputTokens: res.cacheCreationInputTokens,
          cacheReadInputTokens: res.cacheReadInputTokens,
        });
        const costInr = priced.costInr;
        const known = priced.known;
        totalCostInr = round4(totalCostInr + costInr);

        // Log usage ONLY if the global fetch hook did not already record the HTTP call (prevents 2x inflation)
        if (!req.skipUsageLogging && tracked.fetchLoggedCount === 0) {
          logAiUsage({
            provider: spec.provider,
            model: spec.id,
            feature: featureName,
            uid: safeCtx?.uid ?? null,
            inputTokens: res.inputTokens,
            outputTokens: priced.billableOutputTokens,
            thoughtTokens: res.thoughtTokens || 0,
            cachedInputTokens: res.cachedInputTokens,
            cacheCreationInputTokens: res.cacheCreationInputTokens,
            cacheReadInputTokens: res.cacheReadInputTokens,
            ok: true,
            httpStatus: res.httpStatus ?? 200,
            latencyMs: res.latencyMs,
          });
        }

        // 5. Structural + Clinical Validation Gate (AI-01–AI-14)
        const validation = validateClinicalTaskOutput(req.taskId, res.rawText, scrubbed, safeCtx);
        if (!validation.valid) {
          const reason = sanitizeDiagnosticMessage(validation.errors.join("; "));
          attempts.push({
            attemptNumber: attempts.length + 1,
            provider: spec.provider,
            model: spec.id,
            status: "rejected_validation",
            errorCode: "CLINICAL_VALIDATION_FAILED",
            safeErrorMessage: reason,
            latencyMs: res.latencyMs,
            inputTokens: res.inputTokens,
            outputTokens: res.outputTokens,
            thoughtTokens: res.thoughtTokens || 0,
            cachedInputTokens: res.cachedInputTokens,
            cacheCreationInputTokens: res.cacheCreationInputTokens,
            cacheReadInputTokens: res.cacheReadInputTokens,
            estimatedCostInr: costInr,
            costKnown: known,
            promptDigestSha256,
          });
          lastErrorCode = "CLINICAL_VALIDATION_FAILED";
          lastMissingFacts = validation.missingDocumentedFacts || [];
          lastClarificationRequired = Boolean(validation.clarificationRequired);
          lastRawText = res.rawText;
          lastSafeError = sanitizeDiagnosticMessage(
            `AI output failed clinical safety validation: ${validation.errors[0]}`
          );
          continue;
        }

        // Validated clinical output — record circuit success & short-circuit immediately (zero fan-out)
        breaker.recordSuccess(spec.provider, spec.id);
        attempts.push({
          attemptNumber: attempts.length + 1,
          provider: spec.provider,
          model: spec.id,
          status: "succeeded",
          latencyMs: res.latencyMs,
          inputTokens: res.inputTokens,
          outputTokens: res.outputTokens,
          thoughtTokens: res.thoughtTokens || 0,
          cachedInputTokens: res.cachedInputTokens,
          cacheCreationInputTokens: res.cacheCreationInputTokens,
          cacheReadInputTokens: res.cacheReadInputTokens,
          estimatedCostInr: costInr,
          costKnown: known,
          promptDigestSha256,
        });

        const requiresReview = Boolean(validation.sourceCorrected || validation.requiresClinicianReview);
        const verificationStatus: VerificationStatus = validation.sourceCorrected
          ? "source_corrected_review_required"
          : "verified_ai_success";

        return {
          ok: true,
          taskId: req.taskId,
          mode,
          verificationStatus,
          requiresClinicianReview: requiresReview,
          clarificationRequired: Boolean(validation.clarificationRequired),
          missingDocumentedFacts: validation.missingDocumentedFacts || [],
          sourceCorrections: validation.sourceCorrections || [],
          data: validation.sanitizedData as T,
          rawText: res.rawText,
          provider: spec.provider,
          model: spec.id,
          deidentifiedSource: scrubbed,
          promptDigestSha256,
          phiStrippedCount: phiCount,
          attempts,
          fallbackUsed: idx > 0 || attempts.length > 1,
          totalLatencyMs: Date.now() - started,
          totalCostInr,
          validationWarnings: validation.warnings,
          billing: makeBillingReceipt({
            // AI-16: Never bill source-corrected or clinician-review-required drafts
            chargeable: !requiresReview,
            reason: requiresReview ? "incomplete_clinician_review" : "verified_ai_success",
            taskId: req.taskId,
            requestId,
            ctx: safeCtx,
          }),
        };
      } else {
        // Adapter threw an error
        const err: any = "error" in tracked ? tracked.error : undefined;
        const adapterErr =
          err instanceof ProviderAdapterError
            ? err
            : new ProviderAdapterError({
                code: "PROVIDER_ERROR",
                provider: spec.provider,
                model: spec.id,
                message: "Provider call failed safely.",
              });

        breaker.recordFailure(spec.provider, spec.id, adapterErr.code);

        const errUsage = adapterErr.usage;
        const errPriced =
          errUsage && (errUsage.inputTokens > 0 || errUsage.outputTokens > 0)
            ? calculateProviderTokenCostInr({
                provider: spec.provider,
                model: spec.id,
                inputTokens: errUsage.inputTokens,
                outputTokens: errUsage.outputTokens,
                thoughtTokens: errUsage.thoughtTokens || 0,
                cachedInputTokens: errUsage.cachedInputTokens,
                cacheCreationInputTokens: errUsage.cacheCreationInputTokens,
                cacheReadInputTokens: errUsage.cacheReadInputTokens,
              })
            : null;
        if (errPriced) {
          totalCostInr = round4(totalCostInr + errPriced.costInr);
        }

        // AI-17: Never log usage for KEY_UNSET / POLICY_BLOCKED / CIRCUIT_OPEN or if fetch hook already logged it
        if (
          !req.skipUsageLogging &&
          tracked.fetchLoggedCount === 0 &&
          !NON_NETWORK_ERROR_CODES.has(adapterErr.code)
        ) {
          logAiUsage({
            provider: spec.provider,
            model: spec.id,
            feature: featureName,
            uid: safeCtx?.uid ?? null,
            inputTokens: errUsage?.inputTokens,
            outputTokens: errPriced?.billableOutputTokens,
            thoughtTokens: errUsage?.thoughtTokens,
            cachedInputTokens: errUsage?.cachedInputTokens,
            cacheCreationInputTokens: errUsage?.cacheCreationInputTokens,
            cacheReadInputTokens: errUsage?.cacheReadInputTokens,
            ok: false,
            httpStatus: adapterErr.httpStatus,
            latencyMs: 0,
          });
        }

        const safeMsg = sanitizeDiagnosticMessage(adapterErr.message);
        attempts.push({
          attemptNumber: attempts.length + 1,
          provider: spec.provider,
          model: spec.id,
          status: "failed",
          errorCode: adapterErr.code,
          safeErrorMessage: safeMsg,
          latencyMs: 0,
          inputTokens: errUsage?.inputTokens || 0,
          outputTokens: errUsage?.outputTokens || 0,
          thoughtTokens: errUsage?.thoughtTokens || 0,
          cachedInputTokens: errUsage?.cachedInputTokens,
          cacheCreationInputTokens: errUsage?.cacheCreationInputTokens,
          cacheReadInputTokens: errUsage?.cacheReadInputTokens,
          estimatedCostInr: errPriced?.costInr ?? 0,
          costKnown: errPriced?.known ?? true,
          promptDigestSha256,
        });
        lastErrorCode = adapterErr.code;
        lastSafeError = safeMsg;
      }
    }
  } finally {
    clearTimeout(overallTimer);
  }

  const verificationStatus: VerificationStatus =
    lastErrorCode === "CLINICAL_VALIDATION_FAILED" ? "incomplete_clinician_review" : "provider_failed";

  return {
    ok: false,
    taskId: req.taskId,
    mode,
    verificationStatus,
    requiresClinicianReview: true,
    clarificationRequired: lastClarificationRequired,
    missingDocumentedFacts: lastMissingFacts,
    sourceCorrections: [],
    ...(process.env.AI_BENCHMARK_ISOLATED === "true" && lastRawText !== undefined
      ? { rawText: lastRawText }
      : {}),
    deidentifiedSource: scrubbed,
    promptDigestSha256,
    phiStrippedCount: phiCount,
    attempts,
    fallbackUsed: false,
    totalLatencyMs: Date.now() - started,
    totalCostInr,
    validationWarnings: [],
    billing: makeBillingReceipt({
      chargeable: false,
      reason:
        lastErrorCode === "CLINICAL_VALIDATION_FAILED"
          ? "validation_failed"
          : "all_providers_failed",
      taskId: req.taskId,
      requestId,
      ctx: safeCtx,
    }),
    safeError: {
      code: lastErrorCode,
      message:
        lastErrorCode === "AUTH_FAILED" || lastErrorCode === "KEY_UNSET"
          ? "Clinical AI service configuration is unavailable. Manual workflow continues unaffected."
          : sanitizeDiagnosticMessage(lastSafeError),
    },
  };
}
