/**
 * server/aiEngine/adapters.ts
 *
 * Provider-specific execution adapters (OpenAI, Anthropic, Google) with
 * model-accurate parameter handling, timeout protection, truncation detection,
 * safe error sanitization (never exposing secrets), and mock transport injection
 * for deterministic benchmarking.
 */

import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { GoogleGenAI } from "@google/genai";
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

  constructor(opts: {
    code: AdapterErrorCode;
    provider: ClinicalAiProvider;
    model: string;
    message: string;
    httpStatus?: number;
    retryable?: boolean;
  }) {
    super(opts.message);
    this.name = "ProviderAdapterError";
    this.code = opts.code;
    this.provider = opts.provider;
    this.model = opts.model;
    this.httpStatus = opts.httpStatus;
    this.retryable = opts.retryable ?? true;
  }
}

function classifyProviderException(
  err: any,
  provider: ClinicalAiProvider,
  model: string
): ProviderAdapterError {
  if (err instanceof ProviderAdapterError) return err;
  const status = typeof err?.status === "number" ? err.status : undefined;
  const msg = String(err?.message || err || "Unknown error");

  if (err?.name === "AbortError" || /abort|timed?\s*out/i.test(msg)) {
    return new ProviderAdapterError({
      code: "TIMEOUT",
      provider,
      model,
      message: "Request timed out before provider completed response.",
      httpStatus: 504,
      retryable: true,
    });
  }
  if (status === 401 || status === 403 || /invalid\s*api\s*key|authentication/i.test(msg)) {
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
    return new ProviderAdapterError({
      code: "QUOTA_OR_RATE_LIMIT",
      provider,
      model,
      message: `Rate limit or quota reached for ${provider}:${model}.`,
      httpStatus: status,
      retryable: true,
    });
  }
  return new ProviderAdapterError({
    code: "PROVIDER_ERROR",
    provider,
    model,
    message: `Provider ${provider} failed with status ${status ?? "network"}.`,
    httpStatus: status,
    retryable: true,
  });
}

function withTimeoutSignal(timeoutMs: number, externalSignal?: AbortSignal): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Request timeout")), timeoutMs);
  const onExternal = () => controller.abort(new Error("Aborted by parent budget"));
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort(new Error("Parent budget already exhausted"));
    else externalSignal.addEventListener("abort", onExternal, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternal);
    },
  };
}

function thinkingBudgetForEffort(effort?: string): "minimal" | "low" | "medium" | "high" {
  if (effort === "minimal" || effort === "none") return "minimal";
  if (effort === "low") return "low";
  if (effort === "high") return "high";
  return "medium";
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
      retryable: true,
    });
  }

  const started = Date.now();
  const { signal, cleanup } = withTimeoutSignal(params.timeoutMs, params.signal);

  try {
    const client = new OpenAI({ apiKey, maxRetries: 0 });
    const maxOut = Math.min(params.maxOutputTokens, params.model.maxOutputTokensCap);

    if (params.model.preferResponsesApi) {
      const req: any = {
        model: params.model.id,
        input: params.userPrompt,
        max_output_tokens: maxOut,
        ...(params.systemPrompt ? { instructions: params.systemPrompt } : {}),
        ...(params.model.supportsTemperature ? { temperature: params.temperature } : {}),
        ...(params.effort || params.model.defaultEffort
          ? { reasoning: { effort: params.effort || params.model.defaultEffort } }
          : {}),
      };
      if (params.jsonSchema && params.model.supportsStructuredSchema) {
        req.text = {
          format: {
            type: "json_schema",
            name: params.schemaName || "ermate_output",
            schema: params.jsonSchema,
            strict: false,
          },
        };
      }
      const res: any = await client.responses.create(req, { signal });
      const latencyMs = Date.now() - started;
      if (res?.status === "incomplete") {
        throw new ProviderAdapterError({
          code: "TRUNCATED_OUTPUT",
          provider: "openai",
          model: params.model.id,
          message: `OpenAI response truncated (${res?.incomplete_details?.reason || "max_output_tokens"}).`,
          retryable: true,
        });
      }
      const rawText = String(res?.output_text || "");
      return {
        rawText,
        finishReason: res?.status || "completed",
        inputTokens: Number(res?.usage?.input_tokens || 0),
        outputTokens: Number(res?.usage?.output_tokens || 0),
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
      ...(params.jsonSchema ? { response_format: { type: "json_object" } } : {}),
    };
    const completion: any = await client.chat.completions.create(req, { signal });
    const latencyMs = Date.now() - started;
    const choice = completion?.choices?.[0];
    if (choice?.message?.refusal) {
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
      });
    }
    return {
      rawText: String(choice?.message?.content || ""),
      finishReason: choice?.finish_reason || "stop",
      inputTokens: Number(completion?.usage?.prompt_tokens || 0),
      outputTokens: Number(completion?.usage?.completion_tokens || 0),
      httpStatus: 200,
      latencyMs,
    };
  } catch (err: any) {
    throw classifyProviderException(err, "openai", params.model.id);
  } finally {
    cleanup();
  }
}

/**
 * Default Anthropic Adapter.
 * CRITICAL: Claude 5.5 models omit `temperature`/`top_p` (which 400 on Anthropic 2026 API)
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
      retryable: true,
    });
  }

  const started = Date.now();
  const { signal, cleanup } = withTimeoutSignal(params.timeoutMs, params.signal);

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
        oc.format = { type: "json_schema", schema: params.jsonSchema };
      }
      if (Object.keys(oc).length > 0) payload.output_config = oc;
    }

    const msg: any = await client.messages.create(payload, { signal });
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
      throw new ProviderAdapterError({
        code: "TRUNCATED_OUTPUT",
        provider: "anthropic",
        model: params.model.id,
        message: "Anthropic output truncated at max_tokens.",
        httpStatus: 200,
        retryable: true,
      });
    }

    const textBlock = Array.isArray(msg?.content)
      ? msg.content.find((c: any) => c?.type === "text")
      : undefined;
    const rawText = String(textBlock?.text || "");
    const u = msg?.usage || {};
    const inputTokens =
      Number(u.input_tokens || 0) +
      Number(u.cache_creation_input_tokens || 0) +
      Number(u.cache_read_input_tokens || 0);

    return {
      rawText,
      finishReason: msg?.stop_reason || "end_turn",
      inputTokens,
      outputTokens: Number(u.output_tokens || 0),
      httpStatus: 200,
      latencyMs,
    };
  } catch (err: any) {
    throw classifyProviderException(err, "anthropic", params.model.id);
  } finally {
    cleanup();
  }
}

/**
 * Default Google Adapter (@google/genai).
 * Uses `ai.interactions.create` (`store: false`, `generation_config.thinking_level`,
 * `response_format`) for Gemini 4 models (`gemini-4-hydrogen`, `gemini-4-neon`),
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
      retryable: true,
    });
  }

  const started = Date.now();
  const { signal, cleanup } = withTimeoutSignal(params.timeoutMs, params.signal);

  try {
    const ai = new GoogleGenAI({ apiKey });

    if (params.model.useInteractionsApi) {
      const req: any = {
        model: params.model.id,
        input: params.userPrompt,
        store: false,
        ...(params.systemPrompt ? { system_instruction: params.systemPrompt } : {}),
        ...(params.jsonSchema ? { response_format: params.jsonSchema } : {}),
        generation_config: {
          max_output_tokens: Math.min(params.maxOutputTokens, params.model.maxOutputTokensCap),
          thinking_level: thinkingBudgetForEffort(params.effort || params.model.defaultEffort),
        },
      };

      const interactionPromise = ai.interactions.create(req, { signal });
      const res: any = await interactionPromise;
      const latencyMs = Date.now() - started;

      if (res?.status === "incomplete") {
        throw new ProviderAdapterError({
          code: "TRUNCATED_OUTPUT",
          provider: "google",
          model: params.model.id,
          message: "Gemini interaction returned incomplete (truncated) status.",
          httpStatus: 200,
          retryable: true,
        });
      }
      if (res?.status && res.status !== "completed") {
        throw new ProviderAdapterError({
          code: "PROVIDER_ERROR",
          provider: "google",
          model: params.model.id,
          message: `Gemini interaction ended with status "${res.status}".`,
          httpStatus: 500,
          retryable: true,
        });
      }

      const rawText = String(res?.output_text || "");
      const u = res?.usage || {};
      return {
        rawText,
        finishReason: res?.status || "completed",
        inputTokens: Number(u.total_input_tokens || 0),
        outputTokens: Number(u.total_output_tokens || 0),
        thoughtTokens: Number(u.total_thought_tokens || 0),
        httpStatus: 200,
        latencyMs,
      };
    }

    // Legacy models.generateContent path for Gemini 3.1 Pro fallback
    const config: any = {
      maxOutputTokens: Math.min(params.maxOutputTokens, params.model.maxOutputTokensCap),
      ...(params.systemPrompt ? { systemInstruction: params.systemPrompt } : {}),
      ...(params.model.supportsTemperature ? { temperature: params.temperature } : {}),
      ...(params.jsonSchema ? { responseMimeType: "application/json" } : {}),
      abortSignal: signal,
    };
    const res: any = await ai.models.generateContent({
      model: params.model.id,
      contents: params.userPrompt,
      config,
    });
    const latencyMs = Date.now() - started;
    const candidate = res?.candidates?.[0];
    if (candidate?.finishReason === "MAX_TOKENS") {
      throw new ProviderAdapterError({
        code: "TRUNCATED_OUTPUT",
        provider: "google",
        model: params.model.id,
        message: "Gemini output truncated at MAX_TOKENS.",
        httpStatus: 200,
        retryable: true,
      });
    }
    const rawText = String(res?.text || "");
    const u = res?.usageMetadata || {};
    return {
      rawText,
      finishReason: candidate?.finishReason || "STOP",
      inputTokens: Number(u.promptTokenCount || 0),
      outputTokens: Number(u.candidatesTokenCount || 0),
      thoughtTokens: Number(u.thoughtsTokenCount || 0),
      httpStatus: 200,
      latencyMs,
    };
  } catch (err: any) {
    throw classifyProviderException(err, "google", params.model.id);
  } finally {
    cleanup();
  }
}

export type AdapterRegistry = Record<ClinicalAiProvider, ProviderAdapterFn>;

export const DEFAULT_ADAPTERS: AdapterRegistry = {
  openai: callOpenAIAdapter,
  anthropic: callAnthropicAdapter,
  google: callGoogleAdapter,
};
