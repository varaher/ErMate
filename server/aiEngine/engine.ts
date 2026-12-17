/**
 * server/aiEngine/engine.ts
 *
 * Shared Clinical AI Engine orchestrator.
 * Guarantees:
 *  1. Single DPDP Act 2023 `deidentifyText()` pass before any external model call,
 *     producing an immutable `deidentifiedSource` + `promptDigestSha256` verified across all retries.
 *  2. Task-specific provider permissions & Sonnet-only Q&A / no-unapproved-image gates.
 *  3. Sequential execution with total budget, per-attempt timeout, and per-model circuit breaker.
 *  4. ZERO fan-out on primary success (fallback providers are NEVER called when primary passes).
 *  5. Structural + clinical validation gate before accepting any response.
 *  6. Provider-level token/INR accounting and single-charge billing receipt (zero charge on total failure).
 */

import { createHash, randomUUID } from "node:crypto";
import { deidentifyText } from "../deidentify.ts";
import { tokenCostInr } from "../services/aiPrices.ts";
import { logAiUsage } from "../services/aiUsage.ts";
import { DEFAULT_ADAPTERS, ProviderAdapterError, type AdapterRegistry } from "./adapters.ts";
import { ModelCircuitBreaker } from "./circuitBreaker.ts";
import { getDefaultPolicyMode, getTaskPolicy, validateModelForTaskPolicy } from "./policies.ts";
import { getTaskSchema } from "./schemas.ts";
import type {
  AdapterErrorCode,
  AttemptRecord,
  BillingReceipt,
  ClinicalAiRequest,
  ClinicalAiResponse,
  TaskPolicy,
} from "./types.ts";
import { validateClinicalTaskOutput } from "./validators.ts";

export interface EngineOptions {
  adapters?: Partial<AdapterRegistry>;
  circuitBreaker?: ModelCircuitBreaker;
  now?: () => number;
}

const DEFAULT_BREAKER = new ModelCircuitBreaker();

const RAW_PHI_LEAK_PATTERNS: RegExp[] = [
  /\b\d{4}\s+\d{4}\s+\d{4}\b/, // Unmasked Aadhaar 12-digit
  /\bMRN\s*[:#]?\s*\d{5,}\b/i,
  /\bUHID\s*[:#]?\s*\d{5,}\b/i,
];

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function scrubInputClinicalText(raw: string, patientName?: string | null): {
  scrubbed: string;
  phiCount: number;
} {
  let text = String(raw || "");
  let extraStripped = 0;
  if (patientName && patientName.trim().length >= 3) {
    const tokens = patientName
      .trim()
      .split(/\s+/)
      .filter((t) => t.length >= 3);
    for (const tok of tokens) {
      const re = new RegExp(`\\b${tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi");
      if (re.test(text)) {
        text = text.replace(re, "[PATIENT]");
        extraStripped += 1;
      }
    }
  }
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

function buildBlockedResponse<T>(
  req: ClinicalAiRequest,
  policy: TaskPolicy,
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
    deidentifiedSource,
    promptDigestSha256,
    phiStrippedCount,
    attempts: [],
    fallbackUsed: false,
    totalLatencyMs: Date.now() - started,
    totalCostInr: 0,
    validationWarnings: [],
    billing: {
      chargeable: false,
      reason: "policy_blocked",
      commitToken: randomUUID(),
      committed: false,
    },
    safeError: { code, message },
  };
}

/**
 * Single-charge helper: prevents duplicate billing even if called repeatedly
 * on the same response receipt (idempotent latch).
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

  // 1. Pre-flight image transmission guard
  if (req.hasImageInput) {
    if (!policy.allowImageInput || !req.context?.allowVisionImage || !req.context?.imageApprovedForTransmission) {
      return buildBlockedResponse(
        req,
        policy,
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
    ? scrubInputClinicalText(req.sourceText, req.context?.patientName)
    : { scrubbed: String(req.sourceText || ""), phiCount: 0 };

  if (policy.requireDeidentification) {
    for (const pat of RAW_PHI_LEAK_PATTERNS) {
      if (pat.test(scrubbed)) {
        return buildBlockedResponse(
          req,
          policy,
          "",
          sha256(""),
          phiCount,
          "POLICY_BLOCKED",
          "Protected health identifier detected after de-identification; blocked external transmission.",
          started
        );
      }
    }
  }

  const built = req.buildPrompt
    ? req.buildPrompt(scrubbed)
    : { systemPrompt: req.systemPrompt, userPrompt: scrubbed };

  const systemPrompt = built.systemPrompt ?? req.systemPrompt;
  const userPrompt = built.userPrompt;
  const canonicalPayload = `${systemPrompt || ""}\n---\n${userPrompt}`;
  const promptDigestSha256 = sha256(canonicalPayload);

  // 3. Validate candidate ladder against task-specific provider restrictions
  const candidateLadder = resolveModelLadder(policy, scrubbed.length, req.overrideModelLadder);
  const schemaSpec = getTaskSchema(req.taskId);

  const attempts: AttemptRecord[] = [];
  let totalCostInr = 0;
  let lastErrorCode: AdapterErrorCode = "PROVIDER_ERROR";
  let lastSafeError = "Clinical AI is temporarily unavailable. Manual clinical documentation remains active.";

  const permittedSpecs = [];
  for (const modelId of candidateLadder) {
    const check = validateModelForTaskPolicy(policy, modelId);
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
      scrubbed,
      promptDigestSha256,
      phiCount,
      "POLICY_BLOCKED",
      lastSafeError,
      started
    );
  }

  // 4. Sequential execution (no fan-out; stops immediately after first validated success)
  for (let idx = 0; idx < permittedSpecs.length; idx++) {
    const spec = permittedSpecs[idx];
    const elapsed = Date.now() - started;
    const remainingBudget = policy.totalBudgetMs - elapsed;
    if (remainingBudget <= 200) {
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

    try {
      const res = await adapter({
        model: spec,
        systemPrompt,
        userPrompt,
        temperature: policy.temperature,
        maxOutputTokens: policy.maxOutputTokens,
        timeoutMs: attemptTimeout,
        schemaName: schemaSpec?.schemaName,
        jsonSchema: schemaSpec?.jsonSchema,
        effort: spec.defaultEffort,
      });

      const billableOutTokens = res.outputTokens + (res.thoughtTokens || 0);
      const { costInr, known } = tokenCostInr(spec.provider, spec.id, res.inputTokens, billableOutTokens);
      totalCostInr = Math.round((totalCostInr + costInr) * 10000) / 10000;

      if (!req.skipUsageLogging) {
        logAiUsage({
          provider: spec.provider,
          model: spec.id,
          feature: `/ai-engine/${req.taskId}`,
          uid: req.context?.uid ?? null,
          inputTokens: res.inputTokens,
          outputTokens: billableOutTokens,
          ok: true,
          httpStatus: res.httpStatus ?? 200,
          latencyMs: res.latencyMs,
        });
      }

      // 5. Structural + Clinical Validation Gate
      const validation = validateClinicalTaskOutput(req.taskId, res.rawText, scrubbed, req.context);
      if (!validation.valid) {
        const reason = validation.errors.join("; ");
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
          estimatedCostInr: costInr,
          costKnown: known,
          promptDigestSha256,
        });
        lastErrorCode = "CLINICAL_VALIDATION_FAILED";
        lastSafeError = `AI output failed clinical safety validation: ${validation.errors[0]}`;
        continue;
      }

      // Validated clinical success — record circuit success & short-circuit immediately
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
        estimatedCostInr: costInr,
        costKnown: known,
        promptDigestSha256,
      });

      return {
        ok: true,
        taskId: req.taskId,
        mode,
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
        billing: {
          chargeable: true,
          reason: "verified_ai_success",
          commitToken: randomUUID(),
          committed: false,
        },
      };
    } catch (err: any) {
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

      if (!req.skipUsageLogging) {
        logAiUsage({
          provider: spec.provider,
          model: spec.id,
          feature: `/ai-engine/${req.taskId}`,
          uid: req.context?.uid ?? null,
          ok: false,
          httpStatus: adapterErr.httpStatus,
          latencyMs: 0,
        });
      }

      attempts.push({
        attemptNumber: attempts.length + 1,
        provider: spec.provider,
        model: spec.id,
        status: "failed",
        errorCode: adapterErr.code,
        safeErrorMessage: adapterErr.message,
        latencyMs: 0,
        inputTokens: 0,
        outputTokens: 0,
        thoughtTokens: 0,
        estimatedCostInr: 0,
        costKnown: true,
        promptDigestSha256,
      });
      lastErrorCode = adapterErr.code;
      lastSafeError = adapterErr.message;
    }
  }

  return {
    ok: false,
    taskId: req.taskId,
    mode,
    deidentifiedSource: scrubbed,
    promptDigestSha256,
    phiStrippedCount: phiCount,
    attempts,
    fallbackUsed: false,
    totalLatencyMs: Date.now() - started,
    totalCostInr,
    validationWarnings: [],
    billing: {
      chargeable: false,
      reason:
        lastErrorCode === "CLINICAL_VALIDATION_FAILED"
          ? "validation_failed"
          : "all_providers_failed",
      commitToken: randomUUID(),
      committed: false,
    },
    safeError: {
      code: lastErrorCode,
      message:
        lastErrorCode === "AUTH_FAILED" || lastErrorCode === "KEY_UNSET"
          ? "Clinical AI service configuration is unavailable. Manual workflow continues unaffected."
          : lastSafeError,
    },
  };
}
