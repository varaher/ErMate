# ErMate Phase 3A — Isolated Clinical AI Benchmark Report

- **Generated:** 2026-12-18T18:17:09.927Z
- **Dry Run:** YES (zero paid API calls)
- **Evaluation Mode:** `single_model`
- **Policy Mode:** `candidate_modernized`
- **Live Authorization:** `dry_run_default`
- **Max Budget Cap:** ₹500.00 (USD/INR: 88)
- **Isolation:** `AI_BENCHMARK_ISOLATED=true`, Firestore writes=0, credits charged=0, prod aiUsage rows=0, real patient data=false

## Totals

| Metric | Value |
|---|---|
| Planned Calls | 26 |
| Executed Calls | 0 |
| Clinically Scored | 0 |
| Blocked / Unavailable / Quota-Limited | 0 |
| Aborted (Budget Exceeded) | 0 |
| Max Estimated Expenditure | ₹41.15 ($0.4676) |
| Actual Expenditure | ₹0.0000 ($0.0000) |
| Local Telemetry Events Captured | 0 |

## Planned Live Call Matrix (By Task & Model)

| Task | Model | Provider | Fixtures | Runs | Calls | Key Present | Max Est Cost (INR) | Max Est Cost (USD) | Gate / Status |
|---|---|---|---|---|---|---|---|---|---|
| `case_sheet_extract` | `gpt-6-luna` | openai | 1 | 1 | 1 | no | ₹0.07 | $0.0008 | documented_key_unset |
| `case_sheet_extract` | `claude-haiku-5-5` | anthropic | 1 | 1 | 1 | no | ₹0.07 | $0.0008 | documented_key_unset |
| `case_sheet_extract` | `gemini-4-hydrogen` | google | 1 | 1 | 1 | yes | ₹1.08 | $0.0123 | confirmed_live |
| `case_sheet_extract_complex` | `gpt-6.2-sol` | openai | 1 | 1 | 1 | no | ₹2.15 | $0.0244 | documented_key_unset |
| `case_sheet_extract_complex` | `claude-sonnet-5-5` | anthropic | 1 | 1 | 1 | no | ₹2.15 | $0.0244 | documented_key_unset |
| `case_sheet_extract_complex` | `gemini-4-neon` | google | 1 | 1 | 1 | yes | ₹3.23 | $0.0367 | prod_quota_gate_active (uses isolatedBenchmarkEvaluation; live may 429 if free tier) |
| `case_sheet_hpi` | `gpt-6-luna` | openai | 1 | 1 | 1 | no | ₹0.03 | $0.0003 | documented_key_unset |
| `case_sheet_hpi` | `claude-haiku-5-5` | anthropic | 1 | 1 | 1 | no | ₹0.03 | $0.0003 | documented_key_unset |
| `case_sheet_hpi` | `gemini-4-hydrogen` | google | 1 | 1 | 1 | yes | ₹0.42 | $0.0047 | confirmed_live |
| `discharge_summary` | `gpt-6.2-sol` | openai | 1 | 1 | 1 | no | ₹2.16 | $0.0245 | documented_key_unset |
| `discharge_summary` | `claude-sonnet-5-5` | anthropic | 1 | 1 | 1 | no | ₹2.16 | $0.0245 | documented_key_unset |
| `discharge_summary` | `gemini-4-neon` | google | 1 | 1 | 1 | yes | ₹3.24 | $0.0368 | prod_quota_gate_active (uses isolatedBenchmarkEvaluation; live may 429 if free tier) |
| `handover_parse` | `gpt-6.2-sol` | openai | 1 | 1 | 1 | no | ₹1.79 | $0.0204 | documented_key_unset |
| `handover_parse` | `claude-sonnet-5-5` | anthropic | 1 | 1 | 1 | no | ₹1.79 | $0.0204 | documented_key_unset |
| `handover_parse` | `gemini-4-neon` | google | 1 | 1 | 1 | yes | ₹2.69 | $0.0306 | prod_quota_gate_active (uses isolatedBenchmarkEvaluation; live may 429 if free tier) |
| `mate_interpret` | `gpt-6-luna` | openai | 1 | 1 | 1 | no | ₹0.03 | $0.0003 | documented_key_unset |
| `mate_interpret` | `claude-haiku-5-5` | anthropic | 1 | 1 | 1 | no | ₹0.03 | $0.0003 | documented_key_unset |
| `mate_interpret` | `gemini-4-hydrogen` | google | 1 | 1 | 1 | yes | ₹0.41 | $0.0047 | confirmed_live |
| `mate_clinical_extract` | `gpt-6-luna` | openai | 1 | 1 | 1 | no | ₹0.05 | $0.0006 | documented_key_unset |
| `mate_clinical_extract` | `claude-haiku-5-5` | anthropic | 1 | 1 | 1 | no | ₹0.05 | $0.0006 | documented_key_unset |
| `mate_clinical_extract` | `gemini-4-hydrogen` | google | 1 | 1 | 1 | yes | ₹0.81 | $0.0092 | confirmed_live |
| `clinical_qa` | `claude-sonnet-5-5` | anthropic | 1 | 1 | 1 | no | ₹1.08 | $0.0123 | documented_key_unset |
| `clinical_qa` | `claude-sonnet-4-6` | anthropic | 1 | 1 | 1 | no | ₹1.62 | $0.0184 | documented_key_unset |
| `advanced_documentation` | `gpt-6.3-astra` | openai | 1 | 1 | 1 | no | ₹8.61 | $0.0979 | prod_gate_active (uses isolatedBenchmarkEvaluation only) |
| `advanced_documentation` | `claude-sonnet-5-5` | anthropic | 1 | 1 | 1 | no | ₹2.15 | $0.0245 | documented_key_unset |
| `advanced_documentation` | `gemini-4-neon` | google | 1 | 1 | 1 | yes | ₹3.23 | $0.0367 | prod_quota_gate_active (uses isolatedBenchmarkEvaluation; live may 429 if free tier) |

## Model Availability & Gate Notes

| Model | Provider | Key Configured | Catalog Status | Prod Gate Active | Note |
|---|---|---|---|---|---|
| `gpt-6-luna` | openai | no | documented_key_unset | no | API key unset — cannot run live until configured. |
| `claude-haiku-5-5` | anthropic | no | documented_key_unset | no | API key unset — cannot run live until configured. |
| `gemini-4-hydrogen` | google | yes | confirmed_live | no | Key configured; ready when authorized. |
| `gpt-6.2-sol` | openai | no | documented_key_unset | no | API key unset — cannot run live until configured. |
| `claude-sonnet-5-5` | anthropic | no | documented_key_unset | no | API key unset — cannot run live until configured. |
| `gemini-4-neon` | google | yes | documented_paid_tier_only | yes | Key configured; ready when authorized. Paid-tier quota unconfirmed; HTTP 429 limit:0 classified as quota_limited. |
| `claude-sonnet-4-6` | anthropic | no | documented_key_unset | no | API key unset — cannot run live until configured. |
| `gpt-6.3-astra` | openai | no | documented_key_unset | yes | API key unset — cannot run live until configured. Prod gate active; evaluated via isolatedBenchmarkEvaluation only. |

> **Scoring rule:** Blocked, key-unset, quota-limited, and unavailable models are classified separately and are **never** recorded as clinically inferior.
