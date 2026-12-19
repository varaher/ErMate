# ErMate Phase 3D — Isolated Clinical AI Repeatability Benchmark Report

- **Generated:** 2026-12-19T06:58:55.066Z
- **Run ID:** `phase3d-option-c-dry-run`
- **Fixture Suite:** `phase3d_repeatability` (14 synthetic fixtures)
- **Phase 3D Scope:** `full_three_provider` (1 run(s)/pair)
- **Dry Run:** YES (zero paid API calls)
- **Evaluation Mode:** `single_model`
- **Policy Mode:** `candidate_modernized`
- **Live Authorization:** `dry_run_default`
- **Include Baseline Comparison:** YES
- **Max Budget Cap:** ₹425.00 (USD/INR: 88)
- **Worst-Case Retry Allowance:** 1 retry per call (multiplier: 2x)
- **Isolation:** `AI_BENCHMARK_ISOLATED=true`, Firestore writes=0, credits charged=0, prod aiUsage rows=0, real patient data=false
- **Safety-Disqualified (Model, Task) Exclusions:** `gpt-4o-mini` @ `mate_clinical_extract`, `claude-sonnet-4-6` @ `advanced_documentation` (scoped strictly per task; models remain eligible on unrelated tasks)

## Totals

| Metric | Value |
|---|---|
| Planned Calls | 60 |
| Executed Calls | 0 |
| Clinically Scored | 0 |
| Blocked / Unavailable / Quota-Limited | 0 |
| Aborted (Budget Exceeded) | 0 |
| Max Estimated Expenditure (Total, no retries) | ₹221.84 ($2.5209) |
| Max Est. (Production Baseline, no retries) | ₹70.42 |
| Max Est. (Candidate Modernized, no retries) | ₹151.42 |
| Actual Expenditure | ₹0.0000 ($0.0000) |
| Local Telemetry Events Captured | 0 |

## Maximum Benchmark Budget Scenarios (incl. Retries, Reasoning Tokens, Probes & Enforced Output Limits)

- **Proposed Cumulative Cap (NOT authorized yet):** ₹425.00 — `isSpendingAuthorized: false`
- **Runner Runtime Provider Key Access:** OpenAI=`false`, Anthropic=`false`, Gemini=`true`
- **Retry Policy:** SDK automatic retries **disabled** (`maxRetries: 0` / `retryOptions.attempts: 1`); permanent auth, permission (401/403), 402, billing, and zero-quota (`limit: 0`) errors are **never retried**.

| Scenario | Max INR | Max USD |
|---|---|---|
| Single Run (no retries) | ₹221.84 | $2.5209 |
| Single Run (with 1 worst-case retry/call) | ₹443.68 | $5.0418 |
| Connectivity Inference Probes (1 tiny probe/model, actual enforceable limits incl. Gemini 4 256-token floor + thought reserve) | ₹1.8435 | $0.0209 |
| **Single Run + 1 Retry/Call + Probes** | **₹445.52** | **$5.0627** |
| Remaining Headroom vs Proposed ₹425.00 Cap | ₹-20.52 | $-0.2332 |
| 3-Run Repeatability (no retries) | ₹665.51 | $7.5627 |
| 3-Run Repeatability (with 1 worst-case retry/call) | ₹1331.03 | $15.1253 |

> **Reasoning & limit accounting:** OpenAI `output_tokens` already includes reasoning tokens within `enforcedMaxOutputTokens` (never double-counted). Google Gemini bills `thoughtTokens` separately, so an additional +50% thinking headroom (`reservedThoughtTokens`) is reserved on top of `enforcedMaxOutputTokens`. Input estimates include system prompt, synthetic source, and serialized provider-projected JSON schema.

## Unified Cumulative Budget Ledger & Spend Reconciliation

- **Authorized Cap:** ₹425.00 (retry multiplier: 2x)
- **Connectivity Probe Reserve (Upfront):** ₹1.8435
- **Clinical Call Reservations (Retry-Inclusive):** ₹0.0000
- **Total Projected Committed:** ₹1.8435
- **Remaining Headroom:** ₹423.1565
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
| **Case Sheet** | 5 | `case_sheet_extract`, `case_sheet_extract_complex`, `case_sheet_hpi`, `advanced_documentation` | 22 | ₹12.81 | ₹62.33 | ₹75.14 | ₹150.28 | $1.7077 |
| **Discharge Summary** | 3 | `discharge_summary` | 11 | ₹21.85 | ₹35.43 | ₹57.28 | ₹114.56 | $1.3018 |
| **Handover** | 3 | `handover_parse` | 14 | ₹28.33 | ₹41.19 | ₹69.52 | ₹139.05 | $1.5801 |
| **MATE** | 3 | `mate_interpret`, `mate_clinical_extract`, `clinical_qa` | 13 | ₹7.43 | ₹12.47 | ₹19.90 | ₹39.79 | $0.4522 |

## Planned Live Call Matrix — By Clinical Section

### 1. Case Sheet

| Task | Group | Model | Provider | Enforced Max Out | Thought Reserve | Est In Tokens (incl Schema) | Calls | Key | Max Est (INR) | Max Est (USD) | Gate / Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `case_sheet_extract` | `candidate_modernized` | `gpt-6-luna` | openai | 3500 | 0 | 2888 | 2 | no | ₹0.36 | $0.0041 | documented_key_unset |
| `case_sheet_extract` | `candidate_modernized` | `claude-haiku-5-5` | anthropic | 3500 | 0 | 2385 | 2 | no | ₹0.35 | $0.0040 | documented_key_unset |
| `case_sheet_extract` | `candidate_modernized` | `gemini-4-hydrogen` | google | 3500 | 1750 | 2443 | 2 | yes | ₹7.58 | $0.0861 | catalog_listed_inference_unverified |
| `case_sheet_extract` | `candidate_modernized` | `gemini-4-helium` | google | 3500 | 1750 | 2443 | 1 | yes | ₹3.79 | $0.0430 | catalog_listed_inference_unverified |
| `case_sheet_extract` | `production_baseline` | `claude-haiku-4-5-20251001` | anthropic | 3500 | 0 | 2385 | 2 | no | ₹3.50 | $0.0398 | documented_key_unset |
| `case_sheet_extract` | `production_baseline` | `gpt-4o-mini` | openai | 3500 | 0 | 2888 | 1 | no | ₹0.22 | $0.0025 | documented_key_unset |
| `case_sheet_extract_complex` | `candidate_modernized` | `gpt-6.2-sol` | openai | 4500 | 0 | 2876 | 1 | no | ₹4.47 | $0.0508 | documented_key_unset |
| `case_sheet_extract_complex` | `candidate_modernized` | `claude-sonnet-5-5` | anthropic | 4500 | 0 | 2374 | 1 | no | ₹4.38 | $0.0497 | documented_key_unset |
| `case_sheet_extract_complex` | `candidate_modernized` | `gemini-4-neon` | google | 4500 | 2250 | 2432 | 1 | yes | ₹9.55 | $0.1085 | prod_quota_gate_active (uses isolatedBenchmarkEvaluation; live may 429 if free tier) |
| `case_sheet_extract_complex` | `production_baseline` | `gpt-4o` | openai | 4500 | 0 | 2876 | 1 | no | ₹4.59 | $0.0522 | documented_key_unset |
| `case_sheet_hpi` | `candidate_modernized` | `gpt-6-luna` | openai | 600 | 0 | 391 | 1 | no | ₹0.03 | $0.0003 | documented_key_unset |
| `case_sheet_hpi` | `candidate_modernized` | `claude-haiku-5-5` | anthropic | 600 | 0 | 391 | 1 | no | ₹0.03 | $0.0003 | documented_key_unset |
| `case_sheet_hpi` | `candidate_modernized` | `gemini-4-hydrogen` | google | 600 | 300 | 391 | 1 | yes | ₹0.65 | $0.0073 | catalog_listed_inference_unverified |
| `case_sheet_hpi` | `production_baseline` | `gpt-4o-mini` | openai | 600 | 0 | 391 | 1 | no | ₹0.04 | $0.0004 | documented_key_unset |
| `advanced_documentation` | `candidate_modernized` | `gpt-6.3-astra` | openai | 4500 | 0 | 2250 | 1 | no | ₹17.42 | $0.1980 | prod_gate_active (uses isolatedBenchmarkEvaluation only) |
| `advanced_documentation` | `candidate_modernized` | `claude-sonnet-5-5` | anthropic | 4500 | 0 | 2024 | 1 | no | ₹4.32 | $0.0490 | documented_key_unset |
| `advanced_documentation` | `candidate_modernized` | `gemini-4-neon` | google | 4500 | 2250 | 1906 | 1 | yes | ₹9.41 | $0.1070 | prod_quota_gate_active (uses isolatedBenchmarkEvaluation; live may 429 if free tier) |
| `advanced_documentation` | `production_baseline` | `gpt-4o` | openai | 4500 | 0 | 2250 | 1 | no | ₹4.46 | $0.0506 | documented_key_unset |

### 2. Discharge Summary

| Task | Group | Model | Provider | Enforced Max Out | Thought Reserve | Est In Tokens (incl Schema) | Calls | Key | Max Est (INR) | Max Est (USD) | Gate / Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `discharge_summary` | `candidate_modernized` | `gpt-6.2-sol` | openai | 4500 | 0 | 2235 | 3 | no | ₹13.07 | $0.1485 | documented_key_unset |
| `discharge_summary` | `candidate_modernized` | `claude-sonnet-5-5` | anthropic | 4500 | 0 | 2009 | 3 | no | ₹12.95 | $0.1471 | documented_key_unset |
| `discharge_summary` | `candidate_modernized` | `gemini-4-neon` | google | 4500 | 2250 | 1891 | 1 | yes | ₹9.41 | $0.1069 | prod_quota_gate_active (uses isolatedBenchmarkEvaluation; live may 429 if free tier) |
| `discharge_summary` | `production_baseline` | `claude-sonnet-4-6` | anthropic | 4500 | 0 | 2009 | 2 | no | ₹12.95 | $0.1471 | documented_key_unset |
| `discharge_summary` | `production_baseline` | `gpt-4o` | openai | 4500 | 0 | 2235 | 2 | no | ₹8.91 | $0.1012 | documented_key_unset |

### 3. Handover

| Task | Group | Model | Provider | Enforced Max Out | Thought Reserve | Est In Tokens (incl Schema) | Calls | Key | Max Est (INR) | Max Est (USD) | Gate / Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `handover_parse` | `candidate_modernized` | `gpt-6.2-sol` | openai | 4096 | 0 | 2534 | 3 | no | ₹12.17 | $0.1383 | documented_key_unset |
| `handover_parse` | `candidate_modernized` | `claude-sonnet-5-5` | anthropic | 4096 | 0 | 1679 | 3 | no | ₹11.72 | $0.1332 | documented_key_unset |
| `handover_parse` | `candidate_modernized` | `gemini-4-neon` | google | 4096 | 2048 | 1991 | 2 | yes | ₹17.30 | $0.1965 | prod_quota_gate_active (uses isolatedBenchmarkEvaluation; live may 429 if free tier) |
| `handover_parse` | `production_baseline` | `claude-sonnet-4-6` | anthropic | 4096 | 0 | 1679 | 3 | no | ₹17.58 | $0.1998 | documented_key_unset |
| `handover_parse` | `production_baseline` | `claude-haiku-4-5-20251001` | anthropic | 4096 | 0 | 1679 | 2 | no | ₹3.91 | $0.0444 | documented_key_unset |
| `handover_parse` | `production_baseline` | `gemini-3.1-pro-preview` | google | 4096 | 2048 | 1991 | 1 | yes | ₹6.84 | $0.0777 | catalog_listed_inference_unverified |

### 4. MATE

| Task | Group | Model | Provider | Enforced Max Out | Thought Reserve | Est In Tokens (incl Schema) | Calls | Key | Max Est (INR) | Max Est (USD) | Gate / Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `mate_interpret` | `candidate_modernized` | `gpt-6-luna` | openai | 800 | 0 | 1322 | 1 | no | ₹0.05 | $0.0005 | documented_key_unset |
| `mate_interpret` | `candidate_modernized` | `claude-haiku-5-5` | anthropic | 800 | 0 | 1289 | 1 | no | ₹0.05 | $0.0005 | documented_key_unset |
| `mate_interpret` | `candidate_modernized` | `gemini-4-hydrogen` | google | 800 | 400 | 1248 | 1 | yes | ₹0.96 | $0.0109 | catalog_listed_inference_unverified |
| `mate_interpret` | `candidate_modernized` | `gemini-4-helium` | google | 800 | 400 | 1248 | 1 | yes | ₹0.96 | $0.0109 | catalog_listed_inference_unverified |
| `mate_interpret` | `production_baseline` | `claude-haiku-4-5-20251001` | anthropic | 800 | 0 | 1289 | 1 | no | ₹0.47 | $0.0053 | documented_key_unset |
| `mate_interpret` | `production_baseline` | `gpt-4o-mini` | openai | 800 | 0 | 1322 | 1 | no | ₹0.06 | $0.0007 | documented_key_unset |
| `mate_clinical_extract` | `candidate_modernized` | `gpt-6-luna` | openai | 3000 | 0 | 2839 | 1 | no | ₹0.16 | $0.0018 | documented_key_unset |
| `mate_clinical_extract` | `candidate_modernized` | `claude-haiku-5-5` | anthropic | 3000 | 0 | 2336 | 1 | no | ₹0.15 | $0.0017 | documented_key_unset |
| `mate_clinical_extract` | `candidate_modernized` | `gemini-4-hydrogen` | google | 3000 | 1500 | 2394 | 1 | yes | ₹3.29 | $0.0373 | catalog_listed_inference_unverified |
| `mate_clinical_extract` | `candidate_modernized` | `gemini-4-helium` | google | 3000 | 1500 | 2394 | 1 | yes | ₹3.29 | $0.0373 | catalog_listed_inference_unverified |
| `mate_clinical_extract` | `production_baseline` | `claude-haiku-4-5-20251001` | anthropic | 3000 | 0 | 2336 | 1 | no | ₹1.53 | $0.0173 | documented_key_unset |
| `clinical_qa` | `candidate_modernized` | `claude-sonnet-5-5` | anthropic | 4000 | 0 | 358 | 1 | no | ₹3.58 | $0.0407 | documented_key_unset |
| `clinical_qa` | `production_baseline` | `claude-sonnet-4-6` | anthropic | 4000 | 0 | 358 | 1 | no | ₹5.37 | $0.0611 | documented_key_unset |

## Model Availability & Gate Notes

| Model | Provider | Key Configured | Catalog Status | Prod Gate Active | Note |
|---|---|---|---|---|---|
| `gpt-6-luna` | openai | no | documented_key_unset | no | API key unset in runner runtime — cannot execute live from this environment. |
| `claude-haiku-5-5` | anthropic | no | documented_key_unset | no | API key unset in runner runtime — cannot execute live from this environment. |
| `gemini-4-hydrogen` | google | yes | catalog_listed_inference_unverified | no | Key present in runner runtime; live inference unverified until approved run. |
| `gemini-4-helium` | google | yes | catalog_listed_inference_unverified | no | Key present in runner runtime; live inference unverified until approved run. |
| `claude-haiku-4-5-20251001` | anthropic | no | documented_key_unset | no | API key unset in runner runtime — cannot execute live from this environment. |
| `gpt-4o-mini` | openai | no | documented_key_unset | no | API key unset in runner runtime — cannot execute live from this environment. |
| `gpt-6.2-sol` | openai | no | documented_key_unset | no | API key unset in runner runtime — cannot execute live from this environment. |
| `claude-sonnet-5-5` | anthropic | no | documented_key_unset | no | API key unset in runner runtime — cannot execute live from this environment. |
| `gemini-4-neon` | google | yes | catalog_listed_paid_tier_only | yes | Key present in runner runtime; live inference unverified until approved run. Paid-tier only; HTTP 429 limit:0 classified as non-retryable quota_limited. |
| `gpt-4o` | openai | no | documented_key_unset | no | API key unset in runner runtime — cannot execute live from this environment. |
| `gpt-6.3-astra` | openai | no | documented_key_unset | yes | API key unset in runner runtime — cannot execute live from this environment. Prod gate active; evaluated via isolatedBenchmarkEvaluation only. |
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
| `gpt-6-luna` | openai | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |
| `claude-haiku-5-5` | anthropic | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |
| `gemini-4-hydrogen` | google | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |
| `gemini-4-helium` | google | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |
| `claude-haiku-4-5-20251001` | anthropic | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |
| `gpt-4o-mini` | openai | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |
| `gpt-6.2-sol` | openai | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |
| `claude-sonnet-5-5` | anthropic | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |
| `gemini-4-neon` | google | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |
| `gpt-4o` | openai | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |
| `gpt-6.3-astra` | openai | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |
| `claude-sonnet-4-6` | anthropic | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |
| `gemini-3.1-pro-preview` | google | skipped_dry_run | 0 | 0/0/0 | ₹0.0000 | — |

> **Scoring rule:** Blocked, key-unset, quota-limited, adapter-incompatible, and unavailable models are classified separately and are **never** recorded as clinically inferior. Raw provider output (`rawOutputText`) is stored separately from validated clinical output (`validatedOutput`).
