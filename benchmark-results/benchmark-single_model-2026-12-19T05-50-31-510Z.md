# ErMate Phase 3C.1 — Isolated Clinical AI Benchmark Report

- **Generated:** 2026-12-19T05:50:31.510Z
- **Dry Run:** YES (zero paid API calls)
- **Evaluation Mode:** `single_model`
- **Policy Mode:** `candidate_modernized`
- **Live Authorization:** `dry_run_default`
- **Include Baseline Comparison:** YES
- **Max Budget Cap:** ₹280.00 (USD/INR: 88)
- **Worst-Case Retry Allowance:** 1 retry per call (multiplier: 2x)
- **Isolation:** `AI_BENCHMARK_ISOLATED=true`, Firestore writes=0, credits charged=0, prod aiUsage rows=0, real patient data=false

## Totals

| Metric | Value |
|---|---|
| Planned Calls | 39 |
| Executed Calls | 0 |
| Clinically Scored | 0 |
| Blocked / Unavailable / Quota-Limited | 0 |
| Aborted (Budget Exceeded) | 0 |
| Max Estimated Expenditure (Total, no retries) | ₹134.12 ($1.5241) |
| Max Est. (Production Baseline, no retries) | ₹53.90 |
| Max Est. (Candidate Modernized, no retries) | ₹80.22 |
| Actual Expenditure | ₹0.0000 ($0.0000) |
| Local Telemetry Events Captured | 0 |

## Maximum Benchmark Budget Scenarios (incl. Retries, Reasoning Tokens, Probes & Enforced Output Limits)

- **Proposed Cumulative Cap (NOT authorized yet):** ₹325.00 — `isSpendingAuthorized: false`
- **Runner Runtime Provider Key Access:** OpenAI=`false`, Anthropic=`false`, Gemini=`true`
- **Retry Policy:** SDK automatic retries **disabled** (`maxRetries: 0` / `retryOptions.attempts: 1`); permanent auth, permission (401/403), 402, billing, and zero-quota (`limit: 0`) errors are **never retried**.

| Scenario | Max INR | Max USD |
|---|---|---|
| Single Run (no retries) | ₹134.12 | $1.5241 |
| Single Run (with 1 worst-case retry/call) | ₹268.25 | $3.0482 |
| Connectivity Inference Probes (1 tiny probe/model, actual enforceable limits incl. Gemini 4 256-token floor + thought reserve) | ₹1.7637 | $0.0200 |
| **Single Run + 1 Retry/Call + Probes** | **₹270.01** | **$3.0683** |
| Remaining Headroom vs Proposed ₹325.00 Cap | ₹54.99 | $0.6249 |
| 3-Run Repeatability (no retries) | ₹402.37 | $4.5724 |
| 3-Run Repeatability (with 1 worst-case retry/call) | ₹804.74 | $9.1447 |

> **Reasoning & limit accounting:** OpenAI `output_tokens` already includes reasoning tokens within `enforcedMaxOutputTokens` (never double-counted). Google Gemini bills `thoughtTokens` separately, so an additional +50% thinking headroom (`reservedThoughtTokens`) is reserved on top of `enforcedMaxOutputTokens`. Input estimates include system prompt, synthetic source, and serialized provider-projected JSON schema.

## Unified Cumulative Budget Ledger & Spend Reconciliation

- **Authorized Cap:** ₹280.00 (retry multiplier: 2x)
- **Connectivity Probe Reserve (Upfront):** ₹1.7637
- **Clinical Call Reservations (Retry-Inclusive):** ₹0.0000
- **Total Projected Committed:** ₹1.7637
- **Remaining Headroom:** ₹278.2363
- **Estimated Spend (`server/services/aiPrices.ts`):** ₹0.0000
- **Reconciled Provider Charges:** `null (pending provider invoice export)`
- **Note:** Estimated from server/services/aiPrices.ts price table; actual vendor invoice charges remain unreconciled until billing export.

## Enforceable Provider Output & Reasoning Limits

- `openai_responses`: max_output_tokens + reasoning: { effort } (maxRetries: 0)
- `openai_chat_completions`: max_completion_tokens + json_schema response_format (maxRetries: 0)
- `anthropic_messages`: max_tokens + output_config.effort + strict additionalProperties:false schema (maxRetries: 0)
- `google_interactions`: generation_config.max_output_tokens (>=256 thinking floor on probes) + generation_config.thinking_level (retries: { strategy: 'none' })
- `google_generate_content`: maxOutputTokens + 50% reserved thoughtTokens headroom (retryOptions omitted -> 0 SDK retries, real HTTP status preserved)

## Evaluation Summary by Clinical Section

| Section | Fixtures | Tasks | Planned Calls | Baseline Max (INR) | Candidate Max (INR) | Total Max No Retries (INR) | Total Max w/ Retries (INR) | Total Max w/ Retries (USD) |
|---|---|---|---|---|---|---|---|---|
| **Case Sheet** | 5 | `case_sheet_extract`, `case_sheet_extract_complex`, `case_sheet_hpi`, `clinical_qa`, `advanced_documentation` | 20 | ₹24.74 | ₹45.08 | ₹69.83 | ₹139.65 | $1.5870 |
| **Discharge Summary** | 1 | `discharge_summary` | 4 | ₹10.99 | ₹13.77 | ₹24.76 | ₹49.51 | $0.5627 |
| **Handover** | 1 | `handover_parse` | 5 | ₹14.93 | ₹12.69 | ₹27.62 | ₹55.24 | $0.6277 |
| **MATE** | 2 | `mate_interpret`, `mate_clinical_extract` | 10 | ₹3.24 | ₹8.68 | ₹11.92 | ₹23.84 | $0.2709 |

## Planned Live Call Matrix — By Clinical Section

### 1. Case Sheet

| Task | Group | Model | Provider | Enforced Max Out | Thought Reserve | Est In Tokens (incl Schema) | Calls | Key | Max Est (INR) | Max Est (USD) | Gate / Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `case_sheet_extract` | `candidate_modernized` | `claude-haiku-5-5` | anthropic | 3500 | 0 | 2994 | 1 | no | ₹0.18 | $0.0020 | documented_key_unset |
| `case_sheet_extract` | `candidate_modernized` | `gemini-4-hydrogen` | google | 3500 | 1750 | 2425 | 1 | yes | ₹3.79 | $0.0430 | catalog_listed_inference_unverified |
| `case_sheet_extract` | `candidate_modernized` | `gemini-4-helium` | google | 3500 | 1750 | 2425 | 1 | yes | ₹3.79 | $0.0430 | catalog_listed_inference_unverified |
| `case_sheet_extract` | `production_baseline` | `gpt-4o-mini` | openai | 3500 | 0 | 2870 | 1 | no | ₹0.22 | $0.0025 | documented_key_unset |
| `case_sheet_extract` | `production_baseline` | `claude-haiku-4-5-20251001` | anthropic | 3500 | 0 | 2994 | 1 | no | ₹1.80 | $0.0205 | documented_key_unset |
| `case_sheet_extract_complex` | `candidate_modernized` | `gpt-6.2-sol` | openai | 4500 | 0 | 2936 | 1 | no | ₹4.48 | $0.0509 | documented_key_unset |
| `case_sheet_extract_complex` | `candidate_modernized` | `claude-sonnet-5-5` | anthropic | 4500 | 0 | 3059 | 1 | no | ₹4.50 | $0.0511 | documented_key_unset |
| `case_sheet_extract_complex` | `candidate_modernized` | `gemini-4-neon` | google | 4500 | 2250 | 2491 | 1 | yes | ₹9.57 | $0.1087 | prod_quota_gate_active (uses isolatedBenchmarkEvaluation; live may 429 if free tier) |
| `case_sheet_extract_complex` | `production_baseline` | `gpt-4o` | openai | 4500 | 0 | 2936 | 1 | no | ₹4.61 | $0.0523 | documented_key_unset |
| `case_sheet_extract_complex` | `production_baseline` | `claude-sonnet-4-6` | anthropic | 4500 | 0 | 3059 | 1 | no | ₹6.75 | $0.0767 | documented_key_unset |
| `case_sheet_hpi` | `candidate_modernized` | `claude-haiku-5-5` | anthropic | 600 | 0 | 835 | 1 | no | ₹0.03 | $0.0004 | documented_key_unset |
| `case_sheet_hpi` | `candidate_modernized` | `gemini-4-hydrogen` | google | 600 | 300 | 835 | 1 | yes | ₹0.70 | $0.0080 | catalog_listed_inference_unverified |
| `case_sheet_hpi` | `candidate_modernized` | `gemini-4-helium` | google | 600 | 300 | 835 | 1 | yes | ₹0.70 | $0.0080 | catalog_listed_inference_unverified |
| `case_sheet_hpi` | `production_baseline` | `gpt-4o-mini` | openai | 600 | 0 | 835 | 1 | no | ₹0.04 | $0.0005 | documented_key_unset |
| `case_sheet_hpi` | `production_baseline` | `claude-haiku-4-5-20251001` | anthropic | 600 | 0 | 835 | 1 | no | ₹0.34 | $0.0038 | documented_key_unset |
| `clinical_qa` | `candidate_modernized` | `claude-sonnet-5-5` | anthropic | 4000 | 0 | 361 | 1 | no | ₹3.58 | $0.0407 | documented_key_unset |
| `advanced_documentation` | `candidate_modernized` | `claude-sonnet-5-5` | anthropic | 4500 | 0 | 2227 | 1 | no | ₹4.35 | $0.0495 | documented_key_unset |
| `advanced_documentation` | `candidate_modernized` | `gemini-4-neon` | google | 4500 | 2250 | 1907 | 1 | yes | ₹9.41 | $0.1070 | prod_quota_gate_active (uses isolatedBenchmarkEvaluation; live may 429 if free tier) |
| `advanced_documentation` | `production_baseline` | `claude-sonnet-4-6` | anthropic | 4500 | 0 | 2227 | 1 | no | ₹6.53 | $0.0742 | documented_key_unset |
| `advanced_documentation` | `production_baseline` | `gpt-4o` | openai | 4500 | 0 | 2251 | 1 | no | ₹4.46 | $0.0506 | documented_key_unset |

### 2. Discharge Summary

| Task | Group | Model | Provider | Enforced Max Out | Thought Reserve | Est In Tokens (incl Schema) | Calls | Key | Max Est (INR) | Max Est (USD) | Gate / Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `discharge_summary` | `candidate_modernized` | `claude-sonnet-5-5` | anthropic | 4500 | 0 | 2237 | 1 | no | ₹4.35 | $0.0495 | documented_key_unset |
| `discharge_summary` | `candidate_modernized` | `gemini-4-neon` | google | 4500 | 2250 | 1916 | 1 | yes | ₹9.42 | $0.1070 | prod_quota_gate_active (uses isolatedBenchmarkEvaluation; live may 429 if free tier) |
| `discharge_summary` | `production_baseline` | `claude-sonnet-4-6` | anthropic | 4500 | 0 | 2237 | 1 | no | ₹6.53 | $0.0742 | documented_key_unset |
| `discharge_summary` | `production_baseline` | `gpt-4o` | openai | 4500 | 0 | 2260 | 1 | no | ₹4.46 | $0.0507 | documented_key_unset |

### 3. Handover

| Task | Group | Model | Provider | Enforced Max Out | Thought Reserve | Est In Tokens (incl Schema) | Calls | Key | Max Est (INR) | Max Est (USD) | Gate / Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `handover_parse` | `candidate_modernized` | `claude-sonnet-5-5` | anthropic | 4096 | 0 | 2514 | 1 | no | ₹4.05 | $0.0460 | documented_key_unset |
| `handover_parse` | `candidate_modernized` | `gemini-4-neon` | google | 4096 | 2048 | 2003 | 1 | yes | ₹8.64 | $0.0982 | prod_quota_gate_active (uses isolatedBenchmarkEvaluation; live may 429 if free tier) |
| `handover_parse` | `production_baseline` | `claude-haiku-4-5-20251001` | anthropic | 4096 | 0 | 2514 | 1 | no | ₹2.02 | $0.0230 | documented_key_unset |
| `handover_parse` | `production_baseline` | `claude-sonnet-4-6` | anthropic | 4096 | 0 | 2514 | 1 | no | ₹6.07 | $0.0690 | documented_key_unset |
| `handover_parse` | `production_baseline` | `gemini-3.1-pro-preview` | google | 4096 | 2048 | 2003 | 1 | yes | ₹6.84 | $0.0777 | catalog_listed_inference_unverified |

### 4. MATE

| Task | Group | Model | Provider | Enforced Max Out | Thought Reserve | Est In Tokens (incl Schema) | Calls | Key | Max Est (INR) | Max Est (USD) | Gate / Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `mate_interpret` | `candidate_modernized` | `claude-haiku-5-5` | anthropic | 800 | 0 | 1307 | 1 | no | ₹0.05 | $0.0005 | documented_key_unset |
| `mate_interpret` | `candidate_modernized` | `gemini-4-hydrogen` | google | 800 | 400 | 1226 | 1 | yes | ₹0.95 | $0.0108 | catalog_listed_inference_unverified |
| `mate_interpret` | `candidate_modernized` | `gemini-4-helium` | google | 800 | 400 | 1226 | 1 | yes | ₹0.95 | $0.0108 | catalog_listed_inference_unverified |
| `mate_interpret` | `production_baseline` | `gpt-4o-mini` | openai | 800 | 0 | 1300 | 1 | no | ₹0.06 | $0.0007 | documented_key_unset |
| `mate_interpret` | `production_baseline` | `claude-sonnet-4-6` | anthropic | 800 | 0 | 1307 | 1 | no | ₹1.40 | $0.0159 | documented_key_unset |
| `mate_clinical_extract` | `candidate_modernized` | `claude-haiku-5-5` | anthropic | 3000 | 0 | 2954 | 1 | no | ₹0.16 | $0.0018 | documented_key_unset |
| `mate_clinical_extract` | `candidate_modernized` | `gemini-4-hydrogen` | google | 3000 | 1500 | 2385 | 1 | yes | ₹3.28 | $0.0373 | catalog_listed_inference_unverified |
| `mate_clinical_extract` | `candidate_modernized` | `gemini-4-helium` | google | 3000 | 1500 | 2385 | 1 | yes | ₹3.28 | $0.0373 | catalog_listed_inference_unverified |
| `mate_clinical_extract` | `production_baseline` | `gpt-4o-mini` | openai | 3000 | 0 | 2830 | 1 | no | ₹0.20 | $0.0022 | documented_key_unset |
| `mate_clinical_extract` | `production_baseline` | `claude-haiku-4-5-20251001` | anthropic | 3000 | 0 | 2954 | 1 | no | ₹1.58 | $0.0180 | documented_key_unset |

## Model Availability & Gate Notes

| Model | Provider | Key Configured | Catalog Status | Prod Gate Active | Note |
|---|---|---|---|---|---|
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

## Recommended Shortlist & Safety Exclusions by Clinical Section

### Case Sheet
- **Recommended Shortlist:** None (no clinically scored, safety-clean models in this run).

### Discharge Summary
- **Recommended Shortlist:** None (no clinically scored, safety-clean models in this run).

### Handover
- **Recommended Shortlist:** None (no clinically scored, safety-clean models in this run).

### MATE
- **Recommended Shortlist:** None (no clinically scored, safety-clean models in this run).

## Connectivity Probes

| Model | Provider | Status | Latency (ms) | In / Out / Thought | Est Cost (INR) | Error |
|---|---|---|---|---|---|---|
| `claude-haiku-5-5` | anthropic | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |
| `gemini-4-hydrogen` | google | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |
| `gemini-4-helium` | google | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |
| `gpt-4o-mini` | openai | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |
| `claude-haiku-4-5-20251001` | anthropic | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |
| `gpt-6.2-sol` | openai | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |
| `claude-sonnet-5-5` | anthropic | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |
| `gemini-4-neon` | google | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |
| `gpt-4o` | openai | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |
| `claude-sonnet-4-6` | anthropic | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |
| `gemini-3.1-pro-preview` | google | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |

> **Scoring rule:** Blocked, key-unset, quota-limited, adapter-incompatible, and unavailable models are classified separately and are **never** recorded as clinically inferior. Raw provider output (`rawOutputText`) is stored separately from validated clinical output (`validatedOutput`).
