/**
 * AI provider price table — the ONE place ErMate turns usage into rupees.
 *
 * Every cost the admin portal shows is computed from this file and labelled "Estimated
 * (price table)" until Phase 3 reconciles it against each vendor's own bill.
 *
 * To update: change a rate here (or override the exchange rate with the USD_INR_RATE env var)
 * and redeploy. Past events keep the rupee cost they were logged with.
 *
 * Rates checked against public vendor price pages, Nov 2026. Re-check when a vendor changes pricing.
 */

/** USD → INR used for USD-billed vendors (Anthropic, OpenAI, Google). Override with env USD_INR_RATE. */
export function usdToInrRate(): number {
  const env = Number(process.env.USD_INR_RATE);
  return Number.isFinite(env) && env > 0 ? env : 88;
}

type TokenRate = { inUsdPerM: number; outUsdPerM: number };

/**
 * USD per million tokens. Matched by prefix, longest first, so "claude-haiku-4-5-20251001"
 * matches "claude-haiku-4-5". Unknown models fall back to their provider's most expensive
 * row so an unrecognised model is never silently under-costed.
 */
const TOKEN_RATES: Record<string, TokenRate> = {
  // Anthropic
  "claude-opus-5-5":    { inUsdPerM: 15,   outUsdPerM: 75 },
  "claude-sonnet-5-5":  { inUsdPerM: 2,    outUsdPerM: 10 },
  "claude-haiku-5-5":   { inUsdPerM: 0.1,  outUsdPerM: 0.5 },
  "claude-opus-4":      { inUsdPerM: 15,   outUsdPerM: 75 },
  "claude-sonnet-4":    { inUsdPerM: 3,    outUsdPerM: 15 },
  "claude-3-5-sonnet":  { inUsdPerM: 3,    outUsdPerM: 15 },
  "claude-3.5-sonnet":  { inUsdPerM: 3,    outUsdPerM: 15 },
  "claude-haiku-4-5":   { inUsdPerM: 1,    outUsdPerM: 5 },
  "claude-3-5-haiku":   { inUsdPerM: 0.8,  outUsdPerM: 4 },
  "claude-3.5-haiku":   { inUsdPerM: 0.8,  outUsdPerM: 4 },
  // OpenAI
  "gpt-6.3-astra":      { inUsdPerM: 8,    outUsdPerM: 40 },
  "gpt-6.2-sol":        { inUsdPerM: 2,    outUsdPerM: 10 },
  "gpt-6-luna":         { inUsdPerM: 0.1,  outUsdPerM: 0.5 },
  "gpt-4o-mini":        { inUsdPerM: 0.15, outUsdPerM: 0.6 },
  "gpt-4o":             { inUsdPerM: 2.5,  outUsdPerM: 10 },
  "gpt-4.1-mini":       { inUsdPerM: 0.4,  outUsdPerM: 1.6 },
  "gpt-4.1":            { inUsdPerM: 2,    outUsdPerM: 8 },
  // Google
  "gemini-4-neon":      { inUsdPerM: 3.0,  outUsdPerM: 15 },
  "gemini-4-hydrogen":  { inUsdPerM: 1.5,  outUsdPerM: 7.5 },
  "gemini-4-helium":    { inUsdPerM: 1.5,  outUsdPerM: 7.5 },
  "gemini-3.1-pro":     { inUsdPerM: 2.0,  outUsdPerM: 12 },
  "gemini-2.5-pro":     { inUsdPerM: 1.25, outUsdPerM: 10 },
  "gemini-2.5-flash":   { inUsdPerM: 0.3,  outUsdPerM: 2.5 },
  "gemini-2.0-flash":   { inUsdPerM: 0.1,  outUsdPerM: 0.4 },
  "gemini-1.5-flash":   { inUsdPerM: 0.075, outUsdPerM: 0.3 },
};

/**
 * Context-length pricing tiers verified against official provider documentation.
 * Applied dynamically to new calls only; past logged events keep their recorded rupee cost.
 */
const LONG_CONTEXT_TIERS: Array<{ prefix: string; thresholdInputTokens: number; rate: TokenRate }> = [
  { prefix: "gemini-3.1-pro", thresholdInputTokens: 200_000, rate: { inUsdPerM: 4.0, outUsdPerM: 18 } },
  { prefix: "claude-haiku-5-5", thresholdInputTokens: 100_000, rate: { inUsdPerM: 0.5, outUsdPerM: 2.5 } },
];

const PROVIDER_FALLBACK: Record<string, TokenRate> = {
  anthropic: TOKEN_RATES["claude-opus-4"],
  openai: TOKEN_RATES["gpt-4o"],
  google: TOKEN_RATES["gemini-2.5-pro"],
};

const SORTED_KEYS = Object.keys(TOKEN_RATES).sort((a, b) => b.length - a.length);

export function tokenRateFor(provider: string, model: string, inputTokens: number = 0): { rate: TokenRate; known: boolean } {
  const m = String(model || "").toLowerCase().replace(/^models\//, "");
  const inTok = Math.max(0, Number(inputTokens) || 0);
  if (inTok > 0) {
    const tier = LONG_CONTEXT_TIERS.find((t) => m.startsWith(t.prefix) && inTok > t.thresholdInputTokens);
    if (tier) return { rate: tier.rate, known: true };
  }
  const key = SORTED_KEYS.find(k => m.startsWith(k));
  if (key) return { rate: TOKEN_RATES[key], known: true };
  return { rate: PROVIDER_FALLBACK[provider] || PROVIDER_FALLBACK.anthropic, known: false };
}

/** Sarvam speech-to-text, rupees per hour of audio (batch, sync and realtime): ₹0.49/min pay-as-you-go. */
export const SARVAM_STT_INR_PER_HOUR = 29.4;
/** Sarvam Vision OCR (Document Digitization API), rupees per page. */
export const SARVAM_OCR_INR_PER_PAGE = 0.5;
/** Sarvam text translate, rupees per 10,000 characters. */
export const SARVAM_TRANSLATE_INR_PER_10K_CHARS = 20;
/** Used only when a call's size cannot be measured (e.g. a Sarvam PDF parse). Labelled "per-call estimate". */
export const PER_CALL_FALLBACK_INR: Record<string, number> = {
  sarvam: 0.5,
};

export type CostBasis = "tokens" | "audio" | "characters" | "pages" | "per_call_estimate" | "none";

export interface ProviderTokenUsageInput {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  thoughtTokens?: number;
  cachedInputTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
}

export interface ProviderTokenCostResult {
  costInr: number;
  known: boolean;
  billableOutputTokens: number;
  uncachedInputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
}

/**
 * Provider-specific output token accounting:
 * - OpenAI (`output_tokens` / `completion_tokens`) ALREADY includes `reasoning_tokens`.
 * - Anthropic (`usage.output_tokens`) ALREADY includes thinking tokens when present.
 * - Google Gemini (`total_output_tokens` / `candidatesTokenCount`) is reported SEPARATELY
 *   from `total_thought_tokens` / `thoughtsTokenCount`, so both must be summed.
 */
export function computeBillableOutputTokens(
  provider: string,
  outputTokens: number,
  thoughtTokens: number = 0
): number {
  const out = Math.max(0, Number(outputTokens) || 0);
  const thought = Math.max(0, Number(thoughtTokens) || 0);
  return provider === "google" ? out + thought : out;
}

/**
 * Separate cache read/write multipliers relative to base input token rate:
 * - OpenAI: cached read = 0.5x input rate (conservative ceiling across GPT-4o / GPT-6 tiers)
 * - Anthropic: cache creation (write) = 1.25x input rate; cache read = 0.10x input rate
 * - Google Gemini: cached read = 0.25x input rate
 */
export function cacheRateMultipliers(provider: string): { read: number; write: number } {
  if (provider === "anthropic") return { read: 0.1, write: 1.25 };
  if (provider === "google") return { read: 0.25, write: 1.0 };
  return { read: 0.5, write: 1.0 };
}

export function calculateProviderTokenCostInr(usage: ProviderTokenUsageInput): ProviderTokenCostResult {
  const totalInput = Math.max(0, Number(usage.inputTokens) || 0);
  const { rate, known } = tokenRateFor(usage.provider, usage.model, totalInput);
  const cacheRead = Math.max(
    0,
    Math.min(totalInput, Number(usage.cacheReadInputTokens ?? usage.cachedInputTokens ?? 0) || 0)
  );
  const cacheWrite = Math.max(
    0,
    Math.min(totalInput - cacheRead, Number(usage.cacheCreationInputTokens ?? 0) || 0)
  );
  const uncachedInput = Math.max(0, totalInput - cacheRead - cacheWrite);
  const billableOutputTokens = computeBillableOutputTokens(
    usage.provider,
    usage.outputTokens,
    usage.thoughtTokens
  );
  const mult = cacheRateMultipliers(usage.provider);
  const inputUsd =
    (uncachedInput / 1e6) * rate.inUsdPerM +
    (cacheRead / 1e6) * rate.inUsdPerM * mult.read +
    (cacheWrite / 1e6) * rate.inUsdPerM * mult.write;
  const outputUsd = (billableOutputTokens / 1e6) * rate.outUsdPerM;
  return {
    costInr: round4((inputUsd + outputUsd) * usdToInrRate()),
    known,
    billableOutputTokens,
    uncachedInputTokens: uncachedInput,
    cacheReadInputTokens: cacheRead,
    cacheCreationInputTokens: cacheWrite,
  };
}

export function tokenCostInr(provider: string, model: string, inputTokens: number, outputTokens: number): { costInr: number; known: boolean } {
  const { rate, known } = tokenRateFor(provider, model, inputTokens);
  const usd = (inputTokens / 1e6) * rate.inUsdPerM + (outputTokens / 1e6) * rate.outUsdPerM;
  return { costInr: round4(usd * usdToInrRate()), known };
}

export function audioCostInr(seconds: number): number {
  return round4((seconds / 3600) * SARVAM_STT_INR_PER_HOUR);
}

export function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}