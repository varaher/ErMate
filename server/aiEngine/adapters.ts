/**
 * server/aiEngine/adapters.ts
 *
 * Provider-specific execution adapters (OpenAI, Anthropic, Google) with:
 *  - Official 2026 SDK request shapes:
 *      * OpenAI Responses API (`text.format.json_schema`) & Chat Completions fallback
 *      * Anthropic Messages API (Claude 5.5 omits `temperature`/`top_p`/`top_k`, uses `output_config`)
 *      * Google Gemini 4 Interactions API (`store: false`, `User-Agent: "aistudio-build"`,
 *        `response_format: { type: "text", mime_type: "application/json", schema }`,
 *        `thinking_level` never `"minimal"`) + Gemini 3.1 Pro fallback
 *  - Strict terminal status, refusal, truncation, and cancellation handling
 *  - Hard overall deadline racing (`raceWithDeadline`) independent of SDK retries (`maxRetries: 0`)
 *  - Safe error sanitization (never exposing keys, raw PHI, or provider internals)
 */

import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { GoogleGenAI } from "@google/genai";
import { toProviderJsonSchema } from "./schemas.ts";
import type {
  AdapterCallParams,
  AdapterCallResult,
  AdapterErrorCode,
  ClinicalAiProvider,
  ProviderAdapterFn,
} from "./types.ts";

export class ProviderAdapterError extends Error {
  readonly code: AdapterErrorCode;
  readonly provider: ClinicalAiProvider;
  readonly model: string;
  readonly httpStatus?: number;
  readonly retryable: boolean;
  readonly usage?: {
    inputTokens: number;
    outputTokens: number;
    thoughtTokens?: number;
    cachedInputTokens?: number;
    cacheCreationInputTokens?: number;
    cacheReadInputTokens?: number;
  };

  constructor(opts: {
    code: AdapterErrorCode;
    provider: ClinicalAiProvider;
    model: string;
    message: string;
    httpStatus?: number;
    retryable?: boolean;
    usage?: {
      inputTokens: number;
      outputTokens: number;
      thoughtTokens?: number;
      cachedInputTokens?: number;
      cacheCreationInputTokens?: number;
      cacheReadInputTokens?: number;
    };
  }) {
    super(opts.message);
    this.name = "ProviderAdapterError";
    this.code = opts.code;
    this.provider = opts.provider;
    this.model = opts.model;
    this.httpStatus = opts.httpStatus;
    this.retryable = opts.retryable ?? true;
    this.usage = opts.usage;
  }
}

export function isPermanentQuotaOrBillingError(httpStatus?: number, message?: string): boolean {
  if (httpStatus === 402) return true;
  const msg = String(message || "");
  return /limit\s*:\s*0|quota.*zero|zero[- ]quota|free[- ]tier.*limit|billing.*disabled|insufficient[_\s]*(?:quota|credits?|balance)|credit\s*balance|exceeded\s+your\s+current\s+quota/i.test(
    msg
  );
}

const SAFE_ADAPTER_HINT_PATTERNS: Array<{ re: RegExp; tag: string }> = [
  { re: /additionalProperties/i, tag: "additionalProperties" },
  { re: /output_config/i, tag: "output_config" },
  { re: /response_format/i, tag: "response_format" },
  { re: /json_schema|schema/i, tag: "json_schema" },
  { re: /grammar|too\s+large|too\s+many\s+states/i, tag: "schema_grammar_complexity" },
  { re: /thinking_level|thinking_budget|thinking/i, tag: "thinking_config" },
  { re: /max_output_tokens|max_tokens/i, tag: "max_output_tokens" },
  { re: /temperature|top_p|top_k/i, tag: "sampling_param" },
  { re: /anyOf|oneOf|allOf/i, tag: "schema_union" },
  { re: /system_instruction/i, tag: "system_instruction" },
  { re: /INVALID_ARGUMENT/i, tag: "INVALID_ARGUMENT" },
  { re: /invalid_request_error/i, tag: "invalid_request_error" },
  { re: /invalid_argument/i, tag: "invalid_argument" },
  { re: /response_format/i, tag: "response_format" },
  { re: /response_mime_type/i, tag: "response_mime_type" },
  { re: /thinking_level/i, tag: "thinking_level" },
  { re: /max_output_tokens|maxOutputTokens/i, tag: "max_output_tokens" },
  { re: /unknown\s+name|unknown\s+field|unrecognized\s+field/i, tag: "unknown_field" },
  { re: /store\b/i, tag: "store_flag" },
  { re: /unsupported/i, tag: "unsupported_param" },
];

export function extractSafeAdapterHint(rawMessage: string): string {
  const msg = String(rawMessage || "");
  const matched: string[] = [];
  for (const { re, tag } of SAFE_ADAPTER_HINT_PATTERNS) {
    if (re.test(msg) && !matched.includes(tag)) {
      matched.push(tag);
    }
  }
  return matched.length > 0 ? matched.slice(0, 4).join(",") : "request_payload";
}

function extractNumericHttpStatus(err: any): number | undefined {
  for (const candidate of [
    err?.status,
    err?.statusCode,
    err?.rawResponse?.status,
    err?.response?.status,
    err?.cause?.status,
    err?.cause?.statusCode,
  ]) {
    if (typeof candidate === "number" && Number.isFinite(candidate) && candidate >= 100 && candidate <= 599) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * Safely collects diagnostic text from provider SDK error objects (including Speakeasy
 * BadRequestError `err.body` / `err.error` and `@google/genai` `ApiError.message`) for
 * internal error classification ONLY. Never returned verbatim to callers or logs.
 */
function collectProviderErrorText(err: any): string {
  const parts: string[] = [];
  if (typeof err?.message === "string" && err.message) parts.push(err.message);
  if (typeof err?.body === "string" && err.body) {
    parts.push(err.body);
  } else if (err?.body && typeof err.body === "object") {
    try {
      parts.push(JSON.stringify(err.body));
    } catch {
      // ignore non-serializable body
    }
  }
  if (typeof err?.error === "string" && err.error) {
    parts.push(err.error);
  } else if (err?.error && typeof err.error === "object") {
    try {
      parts.push(JSON.stringify(err.error));
    } catch {
      // ignore non-serializable error
    }
  }
  if (typeof err?.cause?.message === "string" && err.cause.message) parts.push(err.cause.message);
  if (parts.length === 0) parts.push(String(err || "Unknown error"));
  return parts.join(" | ");
}

const CONFIRMED_AUTH_ERROR_RE =
  /api_key_invalid|api\s*key\s*not\s*valid|invalid\s*api\s*key|invalid\s*x-api-key|unauthenticated|permission_denied|authentication(?:_error|\s+failed|\s+rejected)?|unauthorized/i;

export function classifyProviderException(
  err: any,
  provider: ClinicalAiProvider,
  model: string,
  externalSignal?: AbortSignal
): ProviderAdapterError {
  if (err instanceof ProviderAdapterError) return err;
  const status = extractNumericHttpStatus(err);
  const msg = collectProviderErrorText(err);

  if (externalSignal?.aborted && !/timeout|budget/i.test(String((externalSignal as any).reason || ""))) {
    return new ProviderAdapterError({
      code: "CANCELLED",
      provider,
      model,
      message: "Request cancelled before provider completed response.",
      httpStatus: 499,
      retryable: false,
    });
  }

  if (err?.name === "AbortError" || /abort|timed?\s*out|deadline/i.test(msg)) {
    return new ProviderAdapterError({
      code: "TIMEOUT",
      provider,
      model,
      message: "Request timed out before provider completed response.",
      httpStatus: 504,
      retryable: true,
    });
  }
  if (status === 401 || status === 403 || CONFIRMED_AUTH_ERROR_RE.test(msg)) {
    return new ProviderAdapterError({
      code: "AUTH_FAILED",
      provider,
      model,
      message: "Provider authentication rejected.",
      httpStatus: status,
      retryable: false,
    });
  }
  if (status === 404 || /model.*not\s*found|unknown\s*model|does\s*not\s*exist/i.test(msg)) {
    return new ProviderAdapterError({
      code: "MODEL_UNAVAILABLE",
      provider,
      model,
      message: `Model ${model} unavailable on ${provider}.`,
      httpStatus: status,
      retryable: false,
    });
  }
  if (status === 429 || status === 402 || /rate\s*limit|quota|credit\s*balance|exhausted/i.test(msg)) {
    const permanent = isPermanentQuotaOrBillingError(status, msg);
    return new ProviderAdapterError({
      code: "QUOTA_OR_RATE_LIMIT",
      provider,
      model,
      message: permanent
        ? `Permanent quota or billing restriction for ${provider}:${model}.`
        : `Rate limit or quota reached for ${provider}:${model}.`,
      httpStatus: status,
      retryable: !permanent,
    });
  }
  if (status === 400 || status === 422) {
    const hint = extractSafeAdapterHint(msg);
    return new ProviderAdapterError({
      code: "ADAPTER_INCOMPATIBILITY",
      provider,
      model,
      message: `Provider ${provider} rejected request payload with status ${status} (${hint}).`,
      httpStatus: status,
      retryable: false,
    });
  }
  if (status === undefined) {
    return new ProviderAdapterError({
      code: "NETWORK_ERROR",
      provider,
      model,
      message: `Provider ${provider} failed with status network.`,
      httpStatus: undefined,
      retryable: true,
    });
  }
  return new ProviderAdapterError({
    code: "PROVIDER_ERROR",
    provider,
    model,
    message: `Provider ${provider} failed with status ${status}.`,
    httpStatus: status,
    retryable: status >= 500,
  });
}

function createDeadlineContext(
  timeoutMs: number,
  externalSignal: AbortSignal | undefined,
  provider: ClinicalAiProvider,
  model: string
): {
  signal: AbortSignal;
  race: <T>(promise: Promise<T>) => Promise<T>;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const safeTimeoutMs = Math.max(50, Math.trunc(timeoutMs));
  let timer: ReturnType<typeof setTimeout> | null = null;
  let onExternal: (() => void) | null = null;
  let rejectDeadline: ((err: ProviderAdapterError) => void) | null = null;

  const deadlinePromise = new Promise<never>((_resolve, reject) => {
    rejectDeadline = reject;
  });
  // Prevent unhandledRejection if the main promise settles first
  deadlinePromise.catch(() => {});

  const failWith = (code: "TIMEOUT" | "CANCELLED", message: string, httpStatus: number) => {
    if (!controller.signal.aborted) {
      controller.abort(new Error(message));
    }
    rejectDeadline?.(
      new ProviderAdapterError({
        code,
        provider,
        model,
        message,
        httpStatus,
        retryable: code === "TIMEOUT",
      })
    );
  };

  if (externalSignal?.aborted) {
    const isBudgetTimeout = /timeout|budget/i.test(String((externalSignal as any).reason || ""));
    failWith(
      isBudgetTimeout ? "TIMEOUT" : "CANCELLED",
      isBudgetTimeout ? "Overall AI request deadline reached." : "Request cancelled before provider call.",
      isBudgetTimeout ? 504 : 499
    );
  } else {
    timer = setTimeout(() => {
      failWith("TIMEOUT", "Request timed out before provider completed response.", 504);
    }, safeTimeoutMs);

    if (externalSignal) {
      onExternal = () => {
        const isBudgetTimeout = /timeout|budget/i.test(String((externalSignal as any).reason || ""));
        failWith(
          isBudgetTimeout ? "TIMEOUT" : "CANCELLED",
          isBudgetTimeout ? "Overall AI request deadline reached." : "Request cancelled by caller.",
          isBudgetTimeout ? 504 : 499
        );
      };
      externalSignal.addEventListener("abort", onExternal, { once: true });
    }
  }

  return {
    signal: controller.signal,
    race: <T>(promise: Promise<T>) => Promise.race([promise, deadlinePromise]),
    cleanup: () => {
      if (timer) clearTimeout(timer);
      if (externalSignal && onExternal) externalSignal.removeEventListener("abort", onExternal);
    },
  };
}

/**
 * Gemini 4 Interactions API rejects `thinking_level: "minimal"` with HTTP 400.
 * Always map minimal/none/low -> "low", medium -> "medium", high -> "high".
 */
export function thinkingLevelForGemini4(effort?: string): "low" | "medium" | "high" {
  if (effort === "high") return "high";
  if (effort === "medium") return "medium";
  return "low";
}

function extractOpenAIResponsesText(res: any): { text: string; refused: boolean } {
  let refused = false;
  if (Array.isArray(res?.output)) {
    const parts: string[] = [];
    for (const item of res.output) {
      if (item?.type === "refusal") refused = true;
      if (Array.isArray(item?.content)) {
        for (const c of item.content) {
          if (c?.type === "refusal") refused = true;
          if ((c?.type === "output_text" || c?.type === "text") && typeof c?.text === "string") {
            parts.push(c.text);
          }
        }
      }
    }
    if (parts.length > 0) return { text: parts.join(""), refused };
  }
  return { text: typeof res?.output_text === "string" ? res.output_text : "", refused };
}

/**
 * Resolves catalog model IDs to their canonical Google Interactions API wire alias.
 * Keeps catalog ID `gemini-4-helium` stable in policies/reports while dispatching
 * the documented Interactions API alias `gemini-helium`.
 */
export function resolveGoogleWireModelId(modelId: string): string {
  if (modelId === "gemini-4-helium") return "gemini-helium";
  return modelId;
}

export function extractGeminiInteractionText(res: any): { text: string; refused: boolean } {
  let refused = false;
  if (typeof res?.output_text === "string" && res.output_text.length > 0) {
    return { text: res.output_text, refused: false };
  }
  // Modern @google/genai Interactions API returns chronological `steps` (with `model_output` content blocks)
  if (Array.isArray(res?.steps) && res.steps.length > 0) {
    const parts: string[] = [];
    for (const step of res.steps) {
      if (step?.type === "refusal" || step?.finish_reason === "SAFETY") refused = true;
      if (step?.type !== "model_output") continue;
      if (typeof step?.text === "string") {
        parts.push(step.text);
      } else if (Array.isArray(step?.content)) {
        for (const block of step.content) {
          if (block?.type === "refusal" || block?.finish_reason === "SAFETY") refused = true;
          if (block?.type === "text" && typeof block?.text === "string") {
            parts.push(block.text);
          }
        }
      }
    }
    if (parts.length > 0 || refused) {
      return { text: parts.join(""), refused };
    }
  }
  if (Array.isArray(res?.outputs)) {
    const parts: string[] = [];
    for (const out of res.outputs) {
      if (out?.type === "refusal" || out?.finish_reason === "SAFETY") refused = true;
      if (out?.type === "text" && typeof out?.text === "string") {
        parts.push(out.text);
      }
    }
    return { text: parts.join(""), refused };
  }
  return { text: "", refused };
}

/**
 * Default OpenAI Adapter (supports GPT-6 Responses API & GPT-4o Chat Completions).
 */
export async function callOpenAIAdapter(params: AdapterCallParams): Promise<AdapterCallResult> {
  const apiKey = (process.env.OPENAI_API_KEY || "").trim();
  if (!apiKey || apiKey === "MY_OPENAI_API_KEY") {
    throw new ProviderAdapterError({
      code: "KEY_UNSET",
      provider: "openai",
      model: params.model.id,
      message: "OpenAI API key is not configured.",
      retryable: false,
    });
  }

  const started = Date.now();
  const deadline = createDeadlineContext(params.timeoutMs, params.signal, "openai", params.model.id);

  try {
    const client = new OpenAI({ apiKey, maxRetries: 0 });
    const maxOut = Math.min(params.maxOutputTokens, params.model.maxOutputTokensCap);

    if (params.model.preferResponsesApi) {
      const effectiveEffort = params.effort || params.model.defaultEffort;
      const reasoningEnabled = Boolean(effectiveEffort && effectiveEffort !== "none");
      const req: any = {
        model: params.model.id,
        input: params.userPrompt,
        max_output_tokens: maxOut,
        ...(params.systemPrompt ? { instructions: params.systemPrompt } : {}),
        ...(params.model.supportsTemperature && !reasoningEnabled ? { temperature: params.temperature } : {}),
        ...(effectiveEffort ? { reasoning: { effort: effectiveEffort } } : {}),
      };
      if (params.jsonSchema && params.model.supportsStructuredSchema) {
        req.text = {
          format: {
            type: "json_schema",
            name: params.schemaName || "ermate_output",
            schema: toProviderJsonSchema(params.jsonSchema, "openai"),
            strict: false,
          },
        };
      }
      const res: any = await deadline.race(client.responses.create(req, { signal: deadline.signal }));
      const latencyMs = Date.now() - started;

      if (res?.status === "incomplete") {
        throw new ProviderAdapterError({
          code: "TRUNCATED_OUTPUT",
          provider: "openai",
          model: params.model.id,
          message: `OpenAI response truncated (${res?.incomplete_details?.reason || "max_output_tokens"}).`,
          httpStatus: 200,
          retryable: true,
          usage: {
            inputTokens: Number(res?.usage?.input_tokens || 0),
            outputTokens: Number(res?.usage?.output_tokens || 0),
            thoughtTokens: Number(res?.usage?.output_tokens_details?.reasoning_tokens || 0),
            cachedInputTokens: Number(res?.usage?.input_tokens_details?.cached_tokens || 0),
          },
        });
      }
      if (res?.status === "cancelled") {
        throw new ProviderAdapterError({
          code: "CANCELLED",
          provider: "openai",
          model: params.model.id,
          message: "OpenAI response was cancelled.",
          httpStatus: 499,
          retryable: false,
        });
      }
      if (res?.status && res.status !== "completed") {
        throw new ProviderAdapterError({
          code: "PROVIDER_ERROR",
          provider: "openai",
          model: params.model.id,
          message: `OpenAI response ended with non-completed status "${res.status}".`,
          httpStatus: 502,
          retryable: true,
        });
      }

      const { text: rawText, refused } = extractOpenAIResponsesText(res);
      if (refused) {
        throw new ProviderAdapterError({
          code: "PROVIDER_REFUSAL",
          provider: "openai",
          model: params.model.id,
          message: "OpenAI refused the clinical request.",
          httpStatus: 200,
          retryable: true,
        });
      }
      if (!rawText.trim()) {
        throw new ProviderAdapterError({
          code: "MALFORMED_OUTPUT",
          provider: "openai",
          model: params.model.id,
          message: "OpenAI returned an empty response.",
          httpStatus: 200,
          retryable: true,
        });
      }
      return {
        rawText,
        finishReason: res?.status || "completed",
        inputTokens: Number(res?.usage?.input_tokens || 0),
        outputTokens: Number(res?.usage?.output_tokens || 0),
        thoughtTokens: Number(res?.usage?.output_tokens_details?.reasoning_tokens || 0),
        cachedInputTokens: Number(res?.usage?.input_tokens_details?.cached_tokens || 0),
        httpStatus: 200,
        latencyMs,
      };
    }

    // Legacy Chat Completions path (GPT-4o / GPT-4o-mini)
    const messages: any[] = [];
    if (params.systemPrompt) messages.push({ role: "system", content: params.systemPrompt });
    messages.push({ role: "user", content: params.userPrompt });

    const req: any = {
      model: params.model.id,
      messages,
      max_completion_tokens: maxOut,
      ...(params.model.supportsTemperature ? { temperature: params.temperature } : {}),
      ...(params.jsonSchema
        ? params.model.supportsStructuredSchema
          ? {
              response_format: {
                type: "json_schema",
                json_schema: {
                  name: params.schemaName || "ermate_output",
                  schema: toProviderJsonSchema(params.jsonSchema, "openai"),
                  strict: false,
                },
              },
            }
          : { response_format: { type: "json_object" } }
        : {}),
    };
    const completion: any = await deadline.race(client.chat.completions.create(req, { signal: deadline.signal }));
    const latencyMs = Date.now() - started;
    const choice = completion?.choices?.[0];
    if (choice?.message?.refusal || choice?.finish_reason === "content_filter") {
      throw new ProviderAdapterError({
        code: "PROVIDER_REFUSAL",
        provider: "openai",
        model: params.model.id,
        message: "OpenAI refused the clinical request.",
        httpStatus: 200,
        retryable: true,
      });
    }
    if (choice?.finish_reason === "length") {
      throw new ProviderAdapterError({
        code: "TRUNCATED_OUTPUT",
        provider: "openai",
        model: params.model.id,
        message: "OpenAI completion truncated at token limit.",
        httpStatus: 200,
        retryable: true,
        usage: {
          inputTokens: Number(completion?.usage?.prompt_tokens || 0),
          outputTokens: Number(completion?.usage?.completion_tokens || 0),
          thoughtTokens: Number(completion?.usage?.completion_tokens_details?.reasoning_tokens || 0),
          cachedInputTokens: Number(completion?.usage?.prompt_tokens_details?.cached_tokens || 0),
        },
      });
    }
    const rawText = String(choice?.message?.content || "");
    if (!rawText.trim()) {
      throw new ProviderAdapterError({
        code: "MALFORMED_OUTPUT",
        provider: "openai",
        model: params.model.id,
        message: "OpenAI returned an empty completion.",
        httpStatus: 200,
        retryable: true,
      });
    }
    return {
      rawText,
      finishReason: choice?.finish_reason || "stop",
      inputTokens: Number(completion?.usage?.prompt_tokens || 0),
      outputTokens: Number(completion?.usage?.completion_tokens || 0),
      thoughtTokens: Number(completion?.usage?.completion_tokens_details?.reasoning_tokens || 0),
      cachedInputTokens: Number(completion?.usage?.prompt_tokens_details?.cached_tokens || 0),
      httpStatus: 200,
      latencyMs,
    };
  } catch (err: any) {
    throw classifyProviderException(err, "openai", params.model.id, params.signal);
  } finally {
    deadline.cleanup();
  }
}

/**
 * Default Anthropic Adapter.
 * CRITICAL: Claude 5.5 models omit `temperature`/`top_p`/`top_k` (which 400 on Anthropic 2026 API)
 * and pass `output_config: { effort, format }` when structured schema is provided.
 */
export async function callAnthropicAdapter(params: AdapterCallParams): Promise<AdapterCallResult> {
  const apiKey = (process.env.ANTHROPIC_API_KEY || "").trim();
  if (!apiKey || apiKey === "MY_ANTHROPIC_API_KEY") {
    throw new ProviderAdapterError({
      code: "KEY_UNSET",
      provider: "anthropic",
      model: params.model.id,
      message: "Anthropic API key is not configured.",
      retryable: false,
    });
  }

  const started = Date.now();
  const deadline = createDeadlineContext(params.timeoutMs, params.signal, "anthropic", params.model.id);

  try {
    const client = new Anthropic({ apiKey, maxRetries: 0 });
    const maxTokens = Math.min(params.maxOutputTokens, params.model.maxOutputTokensCap);

    const payload: any = {
      model: params.model.id,
      max_tokens: maxTokens,
      messages: [{ role: "user", content: params.userPrompt }],
      ...(params.systemPrompt ? { system: params.systemPrompt } : {}),
    };

    if (params.model.supportsTemperature) {
      payload.temperature = params.temperature;
    }
    if (params.model.supportsOutputConfig) {
      const oc: any = {};
      const eff = params.effort || params.model.defaultEffort;
      if (eff && eff !== "none" && eff !== "minimal") oc.effort = eff;
      else if (eff === "minimal" || eff === "none") oc.effort = "low";

      if (params.jsonSchema && params.model.supportsStructuredSchema) {
        oc.format = {
          type: "json_schema",
          schema: toProviderJsonSchema(params.jsonSchema, "anthropic"),
        };
      }
      if (Object.keys(oc).length > 0) payload.output_config = oc;
    }

    const msg: any = await deadline.race(client.messages.create(payload, { signal: deadline.signal }));
    const latencyMs = Date.now() - started;

    if (msg?.stop_reason === "refusal") {
      throw new ProviderAdapterError({
        code: "PROVIDER_REFUSAL",
        provider: "anthropic",
        model: params.model.id,
        message: "Anthropic refused the clinical request.",
        httpStatus: 200,
        retryable: true,
      });
    }
    if (msg?.stop_reason === "max_tokens") {
      const cu = msg?.usage || {};
      const cWrite = Number(cu.cache_creation_input_tokens || 0);
      const cRead = Number(cu.cache_read_input_tokens || 0);
      throw new ProviderAdapterError({
        code: "TRUNCATED_OUTPUT",
        provider: "anthropic",
        model: params.model.id,
        message: "Anthropic output truncated at max_tokens.",
        httpStatus: 200,
        retryable: true,
        usage: {
          inputTokens: Number(cu.input_tokens || 0) + cWrite + cRead,
          outputTokens: Number(cu.output_tokens || 0),
          cachedInputTokens: cRead,
          cacheCreationInputTokens: cWrite,
          cacheReadInputTokens: cRead,
        },
      });
    }
    if (msg?.stop_reason && !["end_turn", "stop_sequence"].includes(msg.stop_reason)) {
      throw new ProviderAdapterError({
        code: "PROVIDER_ERROR",
        provider: "anthropic",
        model: params.model.id,
        message: `Anthropic ended with unexpected stop_reason "${msg.stop_reason}".`,
        httpStatus: 502,
        retryable: true,
      });
    }

    const textBlocks = Array.isArray(msg?.content)
      ? msg.content.filter((c: any) => c?.type === "text" && typeof c?.text === "string").map((c: any) => c.text)
      : [];
    const rawText = textBlocks.join("");
    if (!rawText.trim()) {
      throw new ProviderAdapterError({
        code: "MALFORMED_OUTPUT",
        provider: "anthropic",
        model: params.model.id,
        message: "Anthropic returned an empty response.",
        httpStatus: 200,
        retryable: true,
      });
    }

    const u = msg?.usage || {};
    const cacheCreationInputTokens = Number(u.cache_creation_input_tokens || 0);
    const cacheReadInputTokens = Number(u.cache_read_input_tokens || 0);
    const inputTokens =
      Number(u.input_tokens || 0) +
      cacheCreationInputTokens +
      cacheReadInputTokens;

    return {
      rawText,
      finishReason: msg?.stop_reason || "end_turn",
      inputTokens,
      outputTokens: Number(u.output_tokens || 0),
      cachedInputTokens: cacheReadInputTokens,
      cacheCreationInputTokens,
      cacheReadInputTokens,
      httpStatus: 200,
      latencyMs,
    };
  } catch (err: any) {
    throw classifyProviderException(err, "anthropic", params.model.id, params.signal);
  } finally {
    deadline.cleanup();
  }
}

/**
 * Default Google Adapter (@google/genai).
 * Uses `ai.interactions.create` (`store: false`, `User-Agent: "aistudio-build"`,
 * `response_format: { type: "text", mime_type: "application/json", schema }`,
 * `generation_config.thinking_level` in ["low","medium","high"]) for Gemini 4 models,
 * and `ai.models.generateContent` for Gemini 3.1 Pro fallback.
 */
export async function callGoogleAdapter(params: AdapterCallParams): Promise<AdapterCallResult> {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    throw new ProviderAdapterError({
      code: "KEY_UNSET",
      provider: "google",
      model: params.model.id,
      message: "Gemini API key is not configured.",
      retryable: false,
    });
  }

  const started = Date.now();
  const deadline = createDeadlineContext(params.timeoutMs, params.signal, "google", params.model.id);

  try {
    // Omit `httpOptions.retryOptions` on GoogleGenAI: in @google/genai, ApiClient.apiCall() executes
    // fetch() directly with 0 SDK retries when retryOptions is undefined AND preserves real ApiError.status
    // (whereas passing retryOptions:{attempts:1} wraps errors in pRetry.AbortError and destroys HTTP status).
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: { "User-Agent": "aistudio-build" },
      },
    });

    if (params.model.useInteractionsApi) {
      const requestedMaxOut = Math.min(params.maxOutputTokens, params.model.maxOutputTokensCap);
      // Gemini 4 counts thinking tokens inside max_output_tokens; tiny probe caps (<256) can trigger HTTP 400
      // before reasoning finishes, so enforce a safe minimum floor while preserving clinical policy caps.
      const effectiveMaxOut = requestedMaxOut < 256 ? Math.min(256, params.model.maxOutputTokensCap) : requestedMaxOut;
      const wireModelId = resolveGoogleWireModelId(params.model.id);

      const req: any = {
        model: wireModelId,
        input: params.userPrompt,
        store: false,
        ...(params.systemPrompt ? { system_instruction: params.systemPrompt } : {}),
        ...(params.jsonSchema
          ? {
              response_format: {
                type: "text",
                mime_type: "application/json",
                schema: toProviderJsonSchema(params.jsonSchema, "google"),
              },
            }
          : {}),
        generation_config: {
          max_output_tokens: effectiveMaxOut,
          thinking_level: thinkingLevelForGemini4(params.effort || params.model.defaultEffort),
        },
      };

      const res: any = await deadline.race(
        ai.interactions.create(req, {
          timeout: params.timeoutMs,
          retries: { strategy: "none" },
          fetchOptions: {
            signal: deadline.signal,
          },
        } as any)
      );
      const latencyMs = Date.now() - started;

      if (res?.status === "incomplete") {
        const gu = res?.usage || {};
        throw new ProviderAdapterError({
          code: "TRUNCATED_OUTPUT",
          provider: "google",
          model: params.model.id,
          message: "Gemini interaction returned incomplete (truncated) status.",
          httpStatus: 200,
          retryable: true,
          usage: {
            inputTokens: Number(gu.total_input_tokens ?? gu.input_tokens ?? 0),
            outputTokens: Number(gu.total_output_tokens ?? gu.output_tokens ?? 0),
            thoughtTokens: Number(gu.total_thought_tokens ?? gu.thought_tokens ?? 0),
            cachedInputTokens: Number(gu.total_cached_tokens ?? gu.cached_tokens ?? 0),
          },
        });
      }
      if (res?.status === "cancelled") {
        throw new ProviderAdapterError({
          code: "CANCELLED",
          provider: "google",
          model: params.model.id,
          message: "Gemini interaction was cancelled.",
          httpStatus: 499,
          retryable: false,
        });
      }
      if (res?.status && res.status !== "completed") {
        throw new ProviderAdapterError({
          code: "PROVIDER_ERROR",
          provider: "google",
          model: params.model.id,
          message: `Gemini interaction ended with status "${res.status}".`,
          httpStatus: 502,
          retryable: true,
        });
      }

      const { text: rawText, refused } = extractGeminiInteractionText(res);
      if (refused) {
        throw new ProviderAdapterError({
          code: "PROVIDER_REFUSAL",
          provider: "google",
          model: params.model.id,
          message: "Gemini refused the clinical request.",
          httpStatus: 200,
          retryable: true,
        });
      }
      if (!rawText.trim()) {
        throw new ProviderAdapterError({
          code: "MALFORMED_OUTPUT",
          provider: "google",
          model: params.model.id,
          message: "Gemini interaction returned empty output.",
          httpStatus: 200,
          retryable: true,
        });
      }

      const u = res?.usage || {};
      return {
        rawText,
        finishReason: res?.status || "completed",
        inputTokens: Number(u.total_input_tokens ?? u.input_tokens ?? 0),
        outputTokens: Number(u.total_output_tokens ?? u.output_tokens ?? 0),
        thoughtTokens: Number(u.total_thought_tokens ?? u.thought_tokens ?? 0),
        cachedInputTokens: Number(u.total_cached_tokens ?? u.cached_tokens ?? 0),
        httpStatus: 200,
        latencyMs,
      };
    }

    // Legacy models.generateContent path for Gemini 3.1 Pro fallback
    const config: any = {
      maxOutputTokens: Math.min(params.maxOutputTokens, params.model.maxOutputTokensCap),
      ...(params.systemPrompt ? { systemInstruction: params.systemPrompt } : {}),
      ...(params.model.supportsTemperature ? { temperature: params.temperature } : {}),
      ...(params.jsonSchema
        ? {
            responseMimeType: "application/json",
            responseJsonSchema: toProviderJsonSchema(params.jsonSchema, "google"),
          }
        : {}),
      abortSignal: deadline.signal,
    };
    const res: any = await deadline.race(
      ai.models.generateContent({
        model: params.model.id,
        contents: params.userPrompt,
        config,
      })
    );
    const latencyMs = Date.now() - started;
    const candidate = res?.candidates?.[0];
    if (candidate?.finishReason === "SAFETY" || candidate?.finishReason === "RECITATION" || candidate?.finishReason === "PROHIBITED_CONTENT") {
      throw new ProviderAdapterError({
        code: "PROVIDER_REFUSAL",
        provider: "google",
        model: params.model.id,
        message: `Gemini refused output (${candidate.finishReason}).`,
        httpStatus: 200,
        retryable: true,
      });
    }
    if (candidate?.finishReason === "MAX_TOKENS") {
      const gu = res?.usageMetadata || {};
      throw new ProviderAdapterError({
        code: "TRUNCATED_OUTPUT",
        provider: "google",
        model: params.model.id,
        message: "Gemini output truncated at MAX_TOKENS.",
        httpStatus: 200,
        retryable: true,
        usage: {
          inputTokens: Number(gu.promptTokenCount || 0),
          outputTokens: Number(gu.candidatesTokenCount || 0),
          thoughtTokens: Number(gu.thoughtsTokenCount || 0),
          cachedInputTokens: Number(gu.cachedContentTokenCount || 0),
        },
      });
    }
    const rawText = String(res?.text || "");
    if (!rawText.trim()) {
      throw new ProviderAdapterError({
        code: "MALFORMED_OUTPUT",
        provider: "google",
        model: params.model.id,
        message: "Gemini returned empty output.",
        httpStatus: 200,
        retryable: true,
      });
    }
    const u = res?.usageMetadata || {};
    return {
      rawText,
      finishReason: candidate?.finishReason || "STOP",
      inputTokens: Number(u.promptTokenCount || 0),
      outputTokens: Number(u.candidatesTokenCount || 0),
      thoughtTokens: Number(u.thoughtsTokenCount || 0),
      cachedInputTokens: Number(u.cachedContentTokenCount || 0),
      httpStatus: 200,
      latencyMs,
    };
  } catch (err: any) {
    throw classifyProviderException(err, "google", params.model.id, params.signal);
  } finally {
    deadline.cleanup();
  }
}

export type AdapterRegistry = Record<ClinicalAiProvider, ProviderAdapterFn>;

export const DEFAULT_ADAPTERS: AdapterRegistry = {
  openai: callOpenAIAdapter,
  anthropic: callAnthropicAdapter,
  google: callGoogleAdapter,
};
