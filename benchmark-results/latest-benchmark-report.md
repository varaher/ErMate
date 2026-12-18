# ErMate Phase 3C.1 — Isolated Clinical AI Benchmark Report

- **Generated:** 2026-12-18T19:55:48.328Z
- **Dry Run:** YES (zero paid API calls)
- **Evaluation Mode:** `single_model`
- **Policy Mode:** `candidate_modernized`
- **Live Authorization:** `dry_run_default`
- **Include Baseline Comparison:** YES
- **Max Budget Cap:** ₹325.00 (USD/INR: 88)
- **Worst-Case Retry Allowance:** 1 retry per call (multiplier: 2x)
- **Isolation:** `AI_BENCHMARK_ISOLATED=true`, Firestore writes=0, credits charged=0, prod aiUsage rows=0, real patient data=false

## Totals

| Metric | Value |
|---|---|
| Planned Calls | 47 |
| Executed Calls | 0 |
| Clinically Scored | 0 |
| Blocked / Unavailable / Quota-Limited | 0 |
| Aborted (Budget Exceeded) | 0 |
| Max Estimated Expenditure (Total, no retries) | ₹162.15 ($1.8426) |
| Max Est. (Production Baseline, no retries) | ₹52.49 |
| Max Est. (Candidate Modernized, no retries) | ₹109.66 |
| Actual Expenditure | ₹0.0000 ($0.0000) |
| Local Telemetry Events Captured | 0 |

## Maximum Benchmark Budget Scenarios (incl. Retries, Reasoning Tokens, Probes & Enforced Output Limits)

- **Proposed Cumulative Cap (NOT authorized yet):** ₹325.00 — `isSpendingAuthorized: false`
- **Runner Runtime Provider Key Access:** OpenAI=`false`, Anthropic=`false`, Gemini=`true`
- **Retry Policy:** SDK automatic retries **disabled** (`maxRetries: 0` / `retryOptions.attempts: 1`); permanent auth, permission (401/403), 402, billing, and zero-quota (`limit: 0`) errors are **never retried**.

| Scenario | Max INR | Max USD |
|---|---|---|
| Single Run (no retries) | ₹162.15 | $1.8426 |
| Single Run (with 1 worst-case retry/call) | ₹324.30 | $3.6852 |
| Connectivity Inference Probes (1 tiny probe/model, 32 in / 16 out + Gemini thought reserve) | ₹0.3228 | $0.0037 |
| **Single Run + 1 Retry/Call + Probes** | **₹324.62** | **$3.6889** |
| Remaining Headroom vs Proposed ₹325.00 Cap | ₹0.38 | $0.0043 |
| 3-Run Repeatability (no retries) | ₹486.45 | $5.5279 |
| 3-Run Repeatability (with 1 worst-case retry/call) | ₹972.90 | $11.0557 |

> **Reasoning & limit accounting:** OpenAI `output_tokens` already includes reasoning tokens within `enforcedMaxOutputTokens` (never double-counted). Google Gemini bills `thoughtTokens` separately, so an additional +50% thinking headroom (`reservedThoughtTokens`) is reserved on top of `enforcedMaxOutputTokens`. Input estimates include system prompt, synthetic source, and serialized provider-projected JSON schema.

## Unified Cumulative Budget Ledger & Spend Reconciliation

- **Authorized Cap:** ₹325.00 (retry multiplier: 2x)
- **Connectivity Probe Reserve (Upfront):** ₹0.3228
- **Clinical Call Reservations (Retry-Inclusive):** ₹0.0000
- **Total Projected Committed:** ₹0.3228
- **Remaining Headroom:** ₹324.6772
- **Estimated Spend (`server/services/aiPrices.ts`):** ₹0.0000
- **Reconciled Provider Charges:** `null (pending provider invoice export)`
- **Note:** Estimated from server/services/aiPrices.ts price table; actual vendor invoice charges remain unreconciled until billing export.

## Enforceable Provider Output & Reasoning Limits

- `openai_responses`: max_output_tokens + reasoning: { effort } (maxRetries: 0)
- `openai_chat_completions`: max_completion_tokens (maxRetries: 0)
- `anthropic_messages`: max_tokens + output_config.effort (maxRetries: 0)
- `google_interactions`: generation_config.max_output_tokens + generation_config.thinking_level (retryOptions.attempts: 1)
- `google_generate_content`: maxOutputTokens + 50% reserved thoughtTokens headroom (retryOptions.attempts: 1)

## Evaluation Summary by Clinical Section

| Section | Fixtures | Tasks | Planned Calls | Baseline Max (INR) | Candidate Max (INR) | Total Max No Retries (INR) | Total Max w/ Retries (INR) | Total Max w/ Retries (USD) |
|---|---|---|---|---|---|---|---|---|
| **Case Sheet** | 5 | `case_sheet_extract`, `case_sheet_extract_complex`, `case_sheet_hpi`, `clinical_qa`, `advanced_documentation` | 24 | ₹23.99 | ₹66.72 | ₹90.71 | ₹181.42 | $2.0616 |
| **Discharge Summary** | 1 | `discharge_summary` | 5 | ₹10.70 | ₹17.78 | ₹28.48 | ₹56.96 | $0.6473 |
| **Handover** | 1 | `handover_parse` | 6 | ₹14.78 | ₹16.56 | ₹31.33 | ₹62.67 | $0.7121 |
| **MATE** | 2 | `mate_interpret`, `mate_clinical_extract` | 12 | ₹3.03 | ₹8.60 | ₹11.63 | ₹23.26 | $0.2643 |

## Planned Live Call Matrix — By Clinical Section

### 1. Case Sheet

| Task | Group | Model | Provider | Enforced Max Out | Thought Reserve | Est In Tokens (incl Schema) | Calls | Key | Max Est (INR) | Max Est (USD) | Gate / Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `case_sheet_extract` | `candidate_modernized` | `gpt-6-luna` | openai | 3500 | 0 | 2319 | 1 | no | ₹0.17 | $0.0020 | documented_key_unset |
| `case_sheet_extract` | `candidate_modernized` | `claude-haiku-5-5` | anthropic | 3500 | 0 | 2254 | 1 | no | ₹0.17 | $0.0020 | documented_key_unset |
| `case_sheet_extract` | `candidate_modernized` | `gemini-4-hydrogen` | google | 3500 | 1750 | 1897 | 1 | yes | ₹3.72 | $0.0422 | catalog_listed_inference_unverified |
| `case_sheet_extract` | `candidate_modernized` | `gemini-4-helium` | google | 3500 | 1750 | 1897 | 1 | yes | ₹3.72 | $0.0422 | catalog_listed_inference_unverified |
| `case_sheet_extract` | `production_baseline` | `gpt-4o-mini` | openai | 3500 | 0 | 2319 | 1 | no | ₹0.22 | $0.0024 | documented_key_unset |
| `case_sheet_extract` | `production_baseline` | `claude-haiku-4-5-20251001` | anthropic | 3500 | 0 | 2254 | 1 | no | ₹1.74 | $0.0198 | documented_key_unset |
| `case_sheet_extract_complex` | `candidate_modernized` | `gpt-6.2-sol` | openai | 4500 | 0 | 2333 | 1 | no | ₹4.37 | $0.0497 | documented_key_unset |
| `case_sheet_extract_complex` | `candidate_modernized` | `claude-sonnet-5-5` | anthropic | 4500 | 0 | 2267 | 1 | no | ₹4.36 | $0.0495 | documented_key_unset |
| `case_sheet_extract_complex` | `candidate_modernized` | `gemini-4-neon` | google | 4500 | 2250 | 1911 | 1 | yes | ₹9.41 | $0.1070 | prod_quota_gate_active (uses isolatedBenchmarkEvaluation; live may 429 if free tier) |
| `case_sheet_extract_complex` | `production_baseline` | `gpt-4o` | openai | 4500 | 0 | 2333 | 1 | no | ₹4.47 | $0.0508 | documented_key_unset |
| `case_sheet_extract_complex` | `production_baseline` | `claude-sonnet-4-6` | anthropic | 4500 | 0 | 2267 | 1 | no | ₹6.54 | $0.0743 | documented_key_unset |
| `case_sheet_hpi` | `candidate_modernized` | `gpt-6-luna` | openai | 600 | 0 | 360 | 1 | no | ₹0.03 | $0.0003 | documented_key_unset |
| `case_sheet_hpi` | `candidate_modernized` | `claude-haiku-5-5` | anthropic | 600 | 0 | 360 | 1 | no | ₹0.03 | $0.0003 | documented_key_unset |
| `case_sheet_hpi` | `candidate_modernized` | `gemini-4-hydrogen` | google | 600 | 300 | 360 | 1 | yes | ₹0.64 | $0.0073 | catalog_listed_inference_unverified |
| `case_sheet_hpi` | `candidate_modernized` | `gemini-4-helium` | google | 600 | 300 | 360 | 1 | yes | ₹0.64 | $0.0073 | catalog_listed_inference_unverified |
| `case_sheet_hpi` | `production_baseline` | `gpt-4o-mini` | openai | 600 | 0 | 360 | 1 | no | ₹0.04 | $0.0004 | documented_key_unset |
| `case_sheet_hpi` | `production_baseline` | `claude-haiku-4-5-20251001` | anthropic | 600 | 0 | 360 | 1 | no | ₹0.30 | $0.0034 | documented_key_unset |
| `clinical_qa` | `candidate_modernized` | `claude-sonnet-5-5` | anthropic | 4000 | 0 | 340 | 1 | no | ₹3.58 | $0.0407 | documented_key_unset |
| `clinical_qa` | `candidate_modernized` | `claude-sonnet-4-6` | anthropic | 4000 | 0 | 340 | 1 | no | ₹5.37 | $0.0610 | documented_key_unset |
| `advanced_documentation` | `candidate_modernized` | `gpt-6.3-astra` | openai | 4500 | 0 | 1652 | 1 | no | ₹17.00 | $0.1932 | prod_gate_active (uses isolatedBenchmarkEvaluation only) |
| `advanced_documentation` | `candidate_modernized` | `claude-sonnet-5-5` | anthropic | 4500 | 0 | 1606 | 1 | no | ₹4.24 | $0.0482 | documented_key_unset |
| `advanced_documentation` | `candidate_modernized` | `gemini-4-neon` | google | 4500 | 2250 | 1338 | 1 | yes | ₹9.26 | $0.1053 | prod_quota_gate_active (uses isolatedBenchmarkEvaluation; live may 429 if free tier) |
| `advanced_documentation` | `production_baseline` | `claude-sonnet-4-6` | anthropic | 4500 | 0 | 1606 | 1 | no | ₹6.36 | $0.0723 | documented_key_unset |
| `advanced_documentation` | `production_baseline` | `gpt-4o` | openai | 4500 | 0 | 1652 | 1 | no | ₹4.32 | $0.0491 | documented_key_unset |

### 2. Discharge Summary

| Task | Group | Model | Provider | Enforced Max Out | Thought Reserve | Est In Tokens (incl Schema) | Calls | Key | Max Est (INR) | Max Est (USD) | Gate / Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `discharge_summary` | `candidate_modernized` | `gpt-6.2-sol` | openai | 4500 | 0 | 1685 | 1 | no | ₹4.26 | $0.0484 | documented_key_unset |
| `discharge_summary` | `candidate_modernized` | `claude-sonnet-5-5` | anthropic | 4500 | 0 | 1638 | 1 | no | ₹4.25 | $0.0483 | documented_key_unset |
| `discharge_summary` | `candidate_modernized` | `gemini-4-neon` | google | 4500 | 2250 | 1370 | 1 | yes | ₹9.27 | $0.1054 | prod_quota_gate_active (uses isolatedBenchmarkEvaluation; live may 429 if free tier) |
| `discharge_summary` | `production_baseline` | `claude-sonnet-4-6` | anthropic | 4500 | 0 | 1638 | 1 | no | ₹6.37 | $0.0724 | documented_key_unset |
| `discharge_summary` | `production_baseline` | `gpt-4o` | openai | 4500 | 0 | 1685 | 1 | no | ₹4.33 | $0.0492 | documented_key_unset |

### 3. Handover

| Task | Group | Model | Provider | Enforced Max Out | Thought Reserve | Est In Tokens (incl Schema) | Calls | Key | Max Est (INR) | Max Est (USD) | Gate / Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `handover_parse` | `candidate_modernized` | `gpt-6.2-sol` | openai | 4096 | 0 | 2198 | 1 | no | ₹3.99 | $0.0454 | documented_key_unset |
| `handover_parse` | `candidate_modernized` | `claude-sonnet-5-5` | anthropic | 4096 | 0 | 2175 | 1 | no | ₹3.99 | $0.0453 | documented_key_unset |
| `handover_parse` | `candidate_modernized` | `gemini-4-neon` | google | 4096 | 2048 | 1779 | 1 | yes | ₹8.58 | $0.0975 | prod_quota_gate_active (uses isolatedBenchmarkEvaluation; live may 429 if free tier) |
| `handover_parse` | `production_baseline` | `claude-haiku-4-5-20251001` | anthropic | 4096 | 0 | 2175 | 1 | no | ₹1.99 | $0.0227 | documented_key_unset |
| `handover_parse` | `production_baseline` | `claude-sonnet-4-6` | anthropic | 4096 | 0 | 2175 | 1 | no | ₹5.98 | $0.0680 | documented_key_unset |
| `handover_parse` | `production_baseline` | `gemini-3.1-pro-preview` | google | 4096 | 2048 | 1779 | 1 | yes | ₹6.80 | $0.0773 | catalog_listed_inference_unverified |

### 4. MATE

| Task | Group | Model | Provider | Enforced Max Out | Thought Reserve | Est In Tokens (incl Schema) | Calls | Key | Max Est (INR) | Max Est (USD) | Gate / Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `mate_interpret` | `candidate_modernized` | `gpt-6-luna` | openai | 800 | 0 | 846 | 1 | no | ₹0.04 | $0.0005 | documented_key_unset |
| `mate_interpret` | `candidate_modernized` | `claude-haiku-5-5` | anthropic | 800 | 0 | 838 | 1 | no | ₹0.04 | $0.0005 | documented_key_unset |
| `mate_interpret` | `candidate_modernized` | `gemini-4-hydrogen` | google | 800 | 400 | 773 | 1 | yes | ₹0.89 | $0.0102 | catalog_listed_inference_unverified |
| `mate_interpret` | `candidate_modernized` | `gemini-4-helium` | google | 800 | 400 | 773 | 1 | yes | ₹0.89 | $0.0102 | catalog_listed_inference_unverified |
| `mate_interpret` | `production_baseline` | `gpt-4o-mini` | openai | 800 | 0 | 846 | 1 | no | ₹0.05 | $0.0006 | documented_key_unset |
| `mate_interpret` | `production_baseline` | `claude-sonnet-4-6` | anthropic | 800 | 0 | 838 | 1 | no | ₹1.28 | $0.0145 | documented_key_unset |
| `mate_clinical_extract` | `candidate_modernized` | `gpt-6-luna` | openai | 3000 | 0 | 2245 | 1 | no | ₹0.15 | $0.0017 | documented_key_unset |
| `mate_clinical_extract` | `candidate_modernized` | `claude-haiku-5-5` | anthropic | 3000 | 0 | 2179 | 1 | no | ₹0.15 | $0.0017 | documented_key_unset |
| `mate_clinical_extract` | `candidate_modernized` | `gemini-4-hydrogen` | google | 3000 | 1500 | 1823 | 1 | yes | ₹3.21 | $0.0365 | catalog_listed_inference_unverified |
| `mate_clinical_extract` | `candidate_modernized` | `gemini-4-helium` | google | 3000 | 1500 | 1823 | 1 | yes | ₹3.21 | $0.0365 | catalog_listed_inference_unverified |
| `mate_clinical_extract` | `production_baseline` | `gpt-4o-mini` | openai | 3000 | 0 | 2245 | 1 | no | ₹0.19 | $0.0021 | documented_key_unset |
| `mate_clinical_extract` | `production_baseline` | `claude-haiku-4-5-20251001` | anthropic | 3000 | 0 | 2179 | 1 | no | ₹1.51 | $0.0172 | documented_key_unset |

## Model Availability & Gate Notes

| Model | Provider | Key Configured | Catalog Status | Prod Gate Active | Note |
|---|---|---|---|---|---|
| `gpt-6-luna` | openai | no | documented_key_unset | no | API key unset in runner runtime — cannot execute live from this environment. |
| `claude-haiku-5-5` | anthropic | no | documented_key_unset | no | API key unset in runner runtime — cannot execute live from this environment. |
| `gemini-4-hydrogen` | google | yes | catalog_listed_inference_unverified | no | Key present in runner runtime; live inference unverified until approved run. |
| `gemini-4-helium` | google | yes | catalog_listed_inference_unverified | no | Key present in runner runtime; live inference unverified until approved run. |
| `gpt-4o-mini` | openai | no | documented_key_unset | no | API key unset in runner runtime — cannot execute live from this environment. |
| `claude-haiku-4-5-20251001` | anthropic | no | documented_key_unset | no | API key unset in runner runtime — cannot execute live from this environment. |
| `gpt-6.2-sol` | openai | no | documented_key_unset | no | API key unset in runner runtime — cannot execute live from this environment. |
| `claude-sonnet-5-5` | anthropic | no | documented_key_unset | no | API key unset in runner runtime — cannot execute live from this environment. |
| `gemini-4-neon` | google | yes | catalog_listed_paid_tier_only | yes | Key present in runner runtime; live inference unverified until approved run. Paid-tier only; HTTP 429 limit:0 classified as non-retryable quota_limited. |
| `gpt-4o` | openai | no | documented_key_unset | no | API key unset in runner runtime — cannot execute live from this environment. |
| `claude-sonnet-4-6` | anthropic | no | documented_key_unset | no | API key unset in runner runtime — cannot execute live from this environment. |
| `gemini-3.1-pro-preview` | google | yes | catalog_listed_inference_unverified | no | Key present in runner runtime; live inference unverified until approved run. |
| `gpt-6.3-astra` | openai | no | documented_key_unset | yes | API key unset in runner runtime — cannot execute live from this environment. Prod gate active; evaluated via isolatedBenchmarkEvaluation only. |

> **Scoring rule:** Blocked, key-unset, quota-limited, and unavailable models are classified separately and are **never** recorded as clinically inferior. Raw provider output (`rawOutputText`) is stored separately from validated clinical output (`validatedOutput`).
