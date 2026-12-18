# ErMate Phase 3A — Isolated Clinical AI Benchmark Report

- **Generated:** 2026-12-18T18:43:20.388Z
- **Dry Run:** YES (zero paid API calls)
- **Evaluation Mode:** `single_model`
- **Policy Mode:** `candidate_modernized`
- **Live Authorization:** `dry_run_default`
- **Include Baseline Comparison:** YES
- **Max Budget Cap:** ₹500.00 (USD/INR: 88)
- **Isolation:** `AI_BENCHMARK_ISOLATED=true`, Firestore writes=0, credits charged=0, prod aiUsage rows=0, real patient data=false

## Totals

| Metric | Value |
|---|---|
| Planned Calls | 43 |
| Executed Calls | 0 |
| Clinically Scored | 0 |
| Blocked / Unavailable / Quota-Limited | 0 |
| Aborted (Budget Exceeded) | 0 |
| Max Estimated Expenditure (Total) | ₹152.49 ($1.7328) |
| Max Est. (Production Baseline) | ₹51.30 |
| Max Est. (Candidate Modernized) | ₹101.19 |
| Actual Expenditure | ₹0.0000 ($0.0000) |
| Local Telemetry Events Captured | 0 |

## Planned Live Call Matrix (By Task, Policy Group & Model)

| Task | Group | Model | Provider | Enforced Max Out | Est In Tokens (incl Schema) | Calls | Key | Max Est (INR) | Max Est (USD) | Gate / Status |
|---|---|---|---|---|---|---|---|---|---|---|
| `case_sheet_extract` | `candidate_modernized` | `gpt-6-luna` | openai | 3500 | 2319 | 1 | no | ₹0.17 | $0.0020 | documented_key_unset |
| `case_sheet_extract` | `candidate_modernized` | `claude-haiku-5-5` | anthropic | 3500 | 2254 | 1 | no | ₹0.17 | $0.0020 | documented_key_unset |
| `case_sheet_extract` | `candidate_modernized` | `gemini-4-hydrogen` | google | 3500 | 1897 | 1 | yes | ₹3.72 | $0.0422 | confirmed_live |
| `case_sheet_extract` | `production_baseline` | `gpt-4o-mini` | openai | 3500 | 2319 | 1 | no | ₹0.22 | $0.0024 | documented_key_unset |
| `case_sheet_extract` | `production_baseline` | `claude-haiku-4-5-20251001` | anthropic | 3500 | 2254 | 1 | no | ₹1.74 | $0.0198 | documented_key_unset |
| `case_sheet_extract_complex` | `candidate_modernized` | `gpt-6.2-sol` | openai | 4500 | 2333 | 1 | no | ₹4.37 | $0.0497 | documented_key_unset |
| `case_sheet_extract_complex` | `candidate_modernized` | `claude-sonnet-5-5` | anthropic | 4500 | 2267 | 1 | no | ₹4.36 | $0.0495 | documented_key_unset |
| `case_sheet_extract_complex` | `candidate_modernized` | `gemini-4-neon` | google | 4500 | 1911 | 1 | yes | ₹9.41 | $0.1070 | prod_quota_gate_active (uses isolatedBenchmarkEvaluation; live may 429 if free tier) |
| `case_sheet_extract_complex` | `production_baseline` | `gpt-4o` | openai | 4500 | 2333 | 1 | no | ₹4.47 | $0.0508 | documented_key_unset |
| `case_sheet_extract_complex` | `production_baseline` | `claude-sonnet-4-6` | anthropic | 4500 | 2267 | 1 | no | ₹6.54 | $0.0743 | documented_key_unset |
| `case_sheet_hpi` | `candidate_modernized` | `gpt-6-luna` | openai | 600 | 360 | 1 | no | ₹0.03 | $0.0003 | documented_key_unset |
| `case_sheet_hpi` | `candidate_modernized` | `claude-haiku-5-5` | anthropic | 600 | 360 | 1 | no | ₹0.03 | $0.0003 | documented_key_unset |
| `case_sheet_hpi` | `candidate_modernized` | `gemini-4-hydrogen` | google | 600 | 360 | 1 | yes | ₹0.64 | $0.0073 | confirmed_live |
| `case_sheet_hpi` | `production_baseline` | `gpt-4o-mini` | openai | 600 | 360 | 1 | no | ₹0.04 | $0.0004 | documented_key_unset |
| `case_sheet_hpi` | `production_baseline` | `claude-haiku-4-5-20251001` | anthropic | 600 | 360 | 1 | no | ₹0.30 | $0.0034 | documented_key_unset |
| `discharge_summary` | `candidate_modernized` | `gpt-6.2-sol` | openai | 4500 | 1685 | 1 | no | ₹4.26 | $0.0484 | documented_key_unset |
| `discharge_summary` | `candidate_modernized` | `claude-sonnet-5-5` | anthropic | 4500 | 1638 | 1 | no | ₹4.25 | $0.0483 | documented_key_unset |
| `discharge_summary` | `candidate_modernized` | `gemini-4-neon` | google | 4500 | 1370 | 1 | yes | ₹9.27 | $0.1054 | prod_quota_gate_active (uses isolatedBenchmarkEvaluation; live may 429 if free tier) |
| `discharge_summary` | `production_baseline` | `claude-sonnet-4-6` | anthropic | 4500 | 1638 | 1 | no | ₹6.37 | $0.0724 | documented_key_unset |
| `discharge_summary` | `production_baseline` | `gpt-4o` | openai | 4500 | 1685 | 1 | no | ₹4.33 | $0.0492 | documented_key_unset |
| `handover_parse` | `candidate_modernized` | `gpt-6.2-sol` | openai | 4096 | 2198 | 1 | no | ₹3.99 | $0.0454 | documented_key_unset |
| `handover_parse` | `candidate_modernized` | `claude-sonnet-5-5` | anthropic | 4096 | 2175 | 1 | no | ₹3.99 | $0.0453 | documented_key_unset |
| `handover_parse` | `candidate_modernized` | `gemini-4-neon` | google | 4096 | 1779 | 1 | yes | ₹8.58 | $0.0975 | prod_quota_gate_active (uses isolatedBenchmarkEvaluation; live may 429 if free tier) |
| `handover_parse` | `production_baseline` | `claude-haiku-4-5-20251001` | anthropic | 4096 | 2175 | 1 | no | ₹1.99 | $0.0227 | documented_key_unset |
| `handover_parse` | `production_baseline` | `claude-sonnet-4-6` | anthropic | 4096 | 2175 | 1 | no | ₹5.98 | $0.0680 | documented_key_unset |
| `handover_parse` | `production_baseline` | `gemini-3.1-pro-preview` | google | 4096 | 1779 | 1 | yes | ₹5.60 | $0.0637 | documented_paid_tier_only |
| `mate_interpret` | `candidate_modernized` | `gpt-6-luna` | openai | 800 | 846 | 1 | no | ₹0.04 | $0.0005 | documented_key_unset |
| `mate_interpret` | `candidate_modernized` | `claude-haiku-5-5` | anthropic | 800 | 838 | 1 | no | ₹0.04 | $0.0005 | documented_key_unset |
| `mate_interpret` | `candidate_modernized` | `gemini-4-hydrogen` | google | 800 | 773 | 1 | yes | ₹0.89 | $0.0102 | confirmed_live |
| `mate_interpret` | `production_baseline` | `gpt-4o-mini` | openai | 800 | 846 | 1 | no | ₹0.05 | $0.0006 | documented_key_unset |
| `mate_interpret` | `production_baseline` | `claude-sonnet-4-6` | anthropic | 800 | 838 | 1 | no | ₹1.28 | $0.0145 | documented_key_unset |
| `mate_clinical_extract` | `candidate_modernized` | `gpt-6-luna` | openai | 3000 | 2245 | 1 | no | ₹0.15 | $0.0017 | documented_key_unset |
| `mate_clinical_extract` | `candidate_modernized` | `claude-haiku-5-5` | anthropic | 3000 | 2179 | 1 | no | ₹0.15 | $0.0017 | documented_key_unset |
| `mate_clinical_extract` | `candidate_modernized` | `gemini-4-hydrogen` | google | 3000 | 1823 | 1 | yes | ₹3.21 | $0.0365 | confirmed_live |
| `mate_clinical_extract` | `production_baseline` | `gpt-4o-mini` | openai | 3000 | 2245 | 1 | no | ₹0.19 | $0.0021 | documented_key_unset |
| `mate_clinical_extract` | `production_baseline` | `claude-haiku-4-5-20251001` | anthropic | 3000 | 2179 | 1 | no | ₹1.51 | $0.0172 | documented_key_unset |
| `clinical_qa` | `candidate_modernized` | `claude-sonnet-5-5` | anthropic | 4000 | 340 | 1 | no | ₹3.58 | $0.0407 | documented_key_unset |
| `clinical_qa` | `candidate_modernized` | `claude-sonnet-4-6` | anthropic | 4000 | 340 | 1 | no | ₹5.37 | $0.0610 | documented_key_unset |
| `advanced_documentation` | `candidate_modernized` | `gpt-6.3-astra` | openai | 4500 | 1652 | 1 | no | ₹17.00 | $0.1932 | prod_gate_active (uses isolatedBenchmarkEvaluation only) |
| `advanced_documentation` | `candidate_modernized` | `claude-sonnet-5-5` | anthropic | 4500 | 1606 | 1 | no | ₹4.24 | $0.0482 | documented_key_unset |
| `advanced_documentation` | `candidate_modernized` | `gemini-4-neon` | google | 4500 | 1338 | 1 | yes | ₹9.26 | $0.1053 | prod_quota_gate_active (uses isolatedBenchmarkEvaluation; live may 429 if free tier) |
| `advanced_documentation` | `production_baseline` | `claude-sonnet-4-6` | anthropic | 4500 | 1606 | 1 | no | ₹6.36 | $0.0723 | documented_key_unset |
| `advanced_documentation` | `production_baseline` | `gpt-4o` | openai | 4500 | 1652 | 1 | no | ₹4.32 | $0.0491 | documented_key_unset |

## Model Availability & Gate Notes

| Model | Provider | Key Configured | Catalog Status | Prod Gate Active | Note |
|---|---|---|---|---|---|
| `gpt-6-luna` | openai | no | documented_key_unset | no | API key unset — cannot run live until configured. |
| `claude-haiku-5-5` | anthropic | no | documented_key_unset | no | API key unset — cannot run live until configured. |
| `gemini-4-hydrogen` | google | yes | confirmed_live | no | Key configured; ready when authorized. |
| `gpt-4o-mini` | openai | no | documented_key_unset | no | API key unset — cannot run live until configured. |
| `claude-haiku-4-5-20251001` | anthropic | no | documented_key_unset | no | API key unset — cannot run live until configured. |
| `gpt-6.2-sol` | openai | no | documented_key_unset | no | API key unset — cannot run live until configured. |
| `claude-sonnet-5-5` | anthropic | no | documented_key_unset | no | API key unset — cannot run live until configured. |
| `gemini-4-neon` | google | yes | documented_paid_tier_only | yes | Key configured; ready when authorized. Paid-tier quota unconfirmed; HTTP 429 limit:0 classified as quota_limited. |
| `gpt-4o` | openai | no | documented_key_unset | no | API key unset — cannot run live until configured. |
| `claude-sonnet-4-6` | anthropic | no | documented_key_unset | no | API key unset — cannot run live until configured. |
| `gemini-3.1-pro-preview` | google | yes | documented_paid_tier_only | no | Key configured; ready when authorized. |
| `gpt-6.3-astra` | openai | no | documented_key_unset | yes | API key unset — cannot run live until configured. Prod gate active; evaluated via isolatedBenchmarkEvaluation only. |

> **Scoring rule:** Blocked, key-unset, quota-limited, and unavailable models are classified separately and are **never** recorded as clinically inferior. Raw provider output (`rawOutputText`) is stored separately from validated clinical output (`validatedOutput`).
