/**
 * server/aiEngine/circuitBreaker.ts
 *
 * Per-(provider, model) circuit breaker with consecutive-failure tripping,
 * immediate auth/quota cooldown, cooldown expiry, and half-open recovery.
 */

import type { AdapterErrorCode, ClinicalAiProvider } from "./types.ts";

export interface BreakerConfig {
  consecutiveFailureThreshold: number;
  cooldownMs: number;
  authCooldownMs: number;
}

export interface BreakerState {
  key: string;
  provider: ClinicalAiProvider;
  model: string;
  consecutiveFailures: number;
  openUntil: number;
  lastErrorCode?: AdapterErrorCode;
  halfOpenPending: boolean;
}

const DEFAULT_CONFIG: BreakerConfig = {
  consecutiveFailureThreshold: 3,
  cooldownMs: 60_000, // 1 minute for transient 5xx/timeouts
  authCooldownMs: 5 * 60_000, // 5 minutes for 401/402/model_not_found
};

export class ModelCircuitBreaker {
  private readonly states = new Map<string, BreakerState>();
  private readonly config: BreakerConfig;

  constructor(config: Partial<BreakerConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  private keyOf(provider: ClinicalAiProvider, model: string): string {
    return `${provider}:${model}`;
  }

  private ensure(provider: ClinicalAiProvider, model: string): BreakerState {
    const key = this.keyOf(provider, model);
    let st = this.states.get(key);
    if (!st) {
      st = {
        key,
        provider,
        model,
        consecutiveFailures: 0,
        openUntil: 0,
        halfOpenPending: false,
      };
      this.states.set(key, st);
    }
    return st;
  }

  canCall(provider: ClinicalAiProvider, model: string, now: number = Date.now()): boolean {
    const st = this.ensure(provider, model);
    if (st.openUntil === 0) return true;
    if (now >= st.openUntil) {
      // Transition to half-open: allow single probe
      if (!st.halfOpenPending) {
        st.halfOpenPending = true;
        return true;
      }
      return false;
    }
    return false;
  }

  recordSuccess(provider: ClinicalAiProvider, model: string): void {
    const st = this.ensure(provider, model);
    st.consecutiveFailures = 0;
    st.openUntil = 0;
    st.halfOpenPending = false;
    delete st.lastErrorCode;
  }

  recordFailure(
    provider: ClinicalAiProvider,
    model: string,
    code: AdapterErrorCode,
    now: number = Date.now()
  ): void {
    const st = this.ensure(provider, model);
    st.consecutiveFailures += 1;
    st.lastErrorCode = code;
    st.halfOpenPending = false;

    const immediateTrip =
      code === "AUTH_FAILED" || code === "MODEL_UNAVAILABLE" || code === "KEY_UNSET";

    if (immediateTrip) {
      st.openUntil = now + this.config.authCooldownMs;
      return;
    }

    if (code === "QUOTA_OR_RATE_LIMIT" || st.consecutiveFailures >= this.config.consecutiveFailureThreshold) {
      st.openUntil = now + this.config.cooldownMs;
    }
  }

  getState(provider: ClinicalAiProvider, model: string): BreakerState {
    return { ...this.ensure(provider, model) };
  }

  reset(provider?: ClinicalAiProvider, model?: string): void {
    if (!provider) {
      this.states.clear();
      return;
    }
    if (model) {
      this.states.delete(this.keyOf(provider, model));
      return;
    }
    for (const [k, v] of this.states.entries()) {
      if (v.provider === provider) this.states.delete(k);
    }
  }
}
