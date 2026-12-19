# ErMate — Combined Clinical AI Benchmark Comparison (Phase 3C.3 + Phase 3C.5)

**Generated:** 2026-12-19  
**Release Status:** **HOLD — Awaiting Clinical Review** (Zero production model/routing changes, all 4 `AI_ENGINE_*_ENABLED` flags remain `false`, Astra & Neon production gates remain `false`, zero Firebase/credit changes, no deployment.)

---

## 1. Executive Summary & Cumulative Expenditure Ledger

| Benchmark Run | Run ID / Source | Scope | Executed | Clinically Scored | Passed | Safety Disq. | Non-Clinical API/Adapter/Auth Errors | Authorized Cap | Estimated Spend (INR / USD) |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|
| **Phase 3C.3** (Historical) | `phase3c3-live-report` (archived on GitHub) | 47 planned (full matrix) | 47 | 25 | 8 *(8/8 offline-rescored PASS under 3C.4 checks)* | 0 | 22 | ₹325.00 | **₹10.5714** ($0.1201) |
| **Phase 3C.5** (Targeted) | `phase3c5-targeted-live-2026-12-19T06-01-09-043Z` | 39 planned (non-passing pairs) | 26 *(13 skipped)* | 20 | 14 | 0 | 19 *(6 executed 400 + 13 skipped)* | ₹280.00 | **₹9.6898** ($0.1101) |
| **Combined Project Testing Total** | Phase 3C.3 + Phase 3C.5 | **86 planned** (47 unique pairs) | **73** | **45** | **22 unique pairs passing** | **0** | **41** | ₹605.00 combined | **₹20.2612 ($0.2302)** |

- **Spend Basis:** Estimated via `server/services/aiPrices.ts` (`USD_INR_RATE=88`). `reconciledProviderChargesInr: null` (pending provider invoice reconciliation).
- **Phase 3C.5 Remaining Headroom:** **₹270.3102** (96.5% of ₹280.00 cap unspent).
- **Isolation Verified:** `AI_BENCHMARK_ISOLATED=true`, `productionFirestoreWrites=0`, `productionCreditsCharged=0`, `productionAiUsageRowsWritten=0`, synthetic clinical fixtures only.

---

## 2. Methodology, Version Differences & Comparability Disclosures

1. **Prompt & Schema Version Differences (Phase 3C.3 vs. Phase 3C.5):**
   - **Phase 3C.3 (v1):** Used pre-Phase 3C.4 fixture prompts, OpenAI Chat Completions `json_object` (without explicit `json_schema`), pre-fix Anthropic schema projection, pre-fix HPI negation regex, and substring-based reference checks.
   - **Phase 3C.5 (v2):** Used Phase 3C.4 canonical camelCase `buildSchemaPromptContract(taskId)` prompts (including explicit `[]` empty-array guidance for undocumented required arrays), production `HPI_SYSTEM_PROMPT`, OpenAI Chat Completions `json_schema` (`strict: false`), strict Anthropic `additionalProperties: false` schema projection, fixed structured+prose HPI negation logic, and field-bound semantic reference checks.
   - **Cross-Phase Comparability:** All 8 passing evaluations from Phase 3C.3 (`gpt-6-luna` ×4, `gpt-6.2-sol` ×2, `claude-sonnet-4-6` ×1, `gpt-6.3-astra` ×1) were **offline-rescored** against the strengthened Phase 3C.4 semantic reference checks prior to Phase 3C.5; **all 8/8 passed 100%**. However, because Phase 3C.3 used v1 prompts and the local container recycle at 05:38 UTC cleared runtime-written `phase3c3-live-report.json` (preserved in GitHub), Phase 3C.3 per-call latency/token/cost metrics are marked `Phase 3C.3 archive (v1)` rather than extrapolated.
2. **Single-Fixture Statistical Limitation:**
   - Each clinical task was tested against **one synthetic fixture per run** (`runsPerPair=1`). Passing a single fixture verifies schema compliance, safety guardrails, and factual fidelity on that specific case only; **clinical superiority is NOT claimed** from single-fixture passes. Multi-fixture repeatability runs are required before changing production routing.
3. **Strict Separation of Non-Clinical Errors:**
   - Models failing due to provider authentication (`AUTH_FAILED`), schema grammar complexity (`ADAPTER_INCOMPATIBILITY` HTTP 400), or provider circuit skipping (`blocked_policy`) are marked **Not Comparable / Provider-Blocked** and are **never** classified as clinically unsafe or clinically inferior.

---

## 3. Forensic Explanation: Why 13 Planned Evaluations Were Not Executed

Phase 3C.5 planned **39 evaluations**, executed **26**, and skipped **13** (saving budget with zero wasted spend):

1. **Upfront Connectivity Probes (11 unique models):**
   - **OpenAI (3/3 OK):** `gpt-4o-mini` (1964ms, ₹0.0002), `gpt-6.2-sol` (2719ms, ₹0.0058), `gpt-4o` (3744ms, ₹0.0029).
   - **Anthropic (4/4 OK):** `claude-haiku-5-5` (987ms, ₹0.0003), `claude-haiku-4-5-20251001` (720ms, ₹0.0026), `claude-sonnet-5-5` (1033ms, ₹0.0058), `claude-sonnet-4-6` (1062ms, ₹0.0077).
   - **Google (0/4 OK):**
     - `gemini-4-hydrogen` (47ms), `gemini-4-helium` (29ms), `gemini-4-neon` (22ms): all 3 returned **HTTP 400 `ADAPTER_INCOMPATIBILITY (request_payload)`** on `ai.interactions.create`.
     - `gemini-3.1-pro-preview` (23ms): returned **HTTP 400 `AUTH_FAILED` ("Provider authentication rejected")** on `ai.models.generateContent`.
2. **Permanent Provider Circuit Triggered (`permanentlySkippedProviders: ["google"]`):**
   - Because `gemini-3.1-pro-preview` returned a non-403 `AUTH_FAILED` (`permanent: true`, provider-scoped), the runner's zero-waste safeguard added `"google"` to `permanentlySkippedProviders`.
   - All **13 planned Google evaluations** were immediately skipped (`attempts: 0`, `cost: ₹0.00`, `status: blocked_policy`):
     - **Case Sheet (6):** `gemini-4-hydrogen` (×2: sepsis, HPI), `gemini-4-helium` (×2: sepsis, HPI), `gemini-4-neon` (×2: complex neonate, advanced doc).
     - **Discharge Summary (1):** `gemini-4-neon` (asthma held/pending).
     - **Handover (2):** `gemini-4-neon`, `gemini-3.1-pro-preview` (multi-patient isolation).
     - **MATE (4):** `gemini-4-hydrogen` (×2: interpret, extract), `gemini-4-helium` (×2: interpret, extract).
   - **Root Cause Diagnosis:** The 23ms HTTP 400 `AUTH_FAILED` on `gemini-3.1-pro-preview` indicates the `GEMINI_API_KEY` bound to the preview runtime was rejected by Google's Generative Language API (e.g., invalid/expired key or API restriction), which also explains the 22–47ms HTTP 400s on Gemini 4 Interactions probes. Google models cannot be clinically evaluated until a valid paid-tier `GEMINI_API_KEY` is verified in the preview Secrets panel.

---

## 4. Model-Specific Verification Findings (Phase 3C.5 Step 3)

| Verification Target | Outcome | Evidence & Distinction (Clinical vs. API/Adapter/Structural) |
|---|---|---|
| **Claude Haiku 5.5 & Sonnet 5.5** | **PARTIAL LIVE PASS / ADAPTER LIMIT IDENTIFIED** | **Passed 3/3** when not constrained by large nested schemas: `claude-haiku-5-5` passed `case_hpi_synthesis` (**5/5**, 1065ms, ₹0.0095) and **`mate_interpret_ambiguous_target` WITH `output_config.format` JSON schema** (**2/2**, 2646ms, ₹0.0223); `claude-sonnet-5-5` passed `clinical_qa_sonnet_only` (**1/1**, 8691ms, ₹0.8057). On the 6 large schemas (`case_sheet_extract`, `case_sheet_extract_complex`, `discharge_summary`, `handover_parse`, `mate_clinical_extract`, `advanced_documentation`), Anthropic returned HTTP 400 **`(json_schema, schema_grammar_complexity, invalid_request_error)`** — **adapter/schema complexity limit, NOT a clinical failure**. |
| **Gemini 4 (`hydrogen`, `helium`, `neon`)** | **BLOCKED (PROVIDER/ADAPTER)** | All 3 failed connectivity probes in 22–47ms (`HTTP 400 request_payload`) and were skipped after `google` hit `AUTH_FAILED` on `gemini-3.1-pro-preview`. Not clinically scored. |
| **Gemini 3.1 Pro Preview** | **BLOCKED (AUTH_FAILED)** | Real HTTP 400 `AUTH_FAILED` preserved (no longer masked as `"status network"`). Skipped 1 handover call. Not clinically scored. |
| **GPT-4o & GPT-4o-mini (`json_schema`)** | **GPT-4o 3/3 PASS; GPT-4o-mini 3/4 PASS (1 CLINICAL OMISSION)** | `gpt-4o` passed **100% (3/3)** complex tasks (neonate 8/8, discharge 5/5, advanced doc 5/5). `gpt-4o-mini` passed sepsis (8/8), HPI (5/5), and MATE interpret (2/2), but **failed `mate_clinical_extract_vitals`** with a genuine **`critical_information_omission`** (omitted `HR 106` and `SpO2 95%`, caught by `AI-18`). |
| **Claude Legacy Baselines (`haiku-4-5`, `sonnet-4-6`)** | **MIXED (4/9 PASS, 4 STRUCTURAL, 1 CLINICAL FABRICATION)** | Passed HPI (`haiku-4-5` 5/5), MATE extract (`haiku-4-5` 4/4), Complex Neonate (`sonnet-4-6` 8/8), MATE interpret (`sonnet-4-6` 2/2), plus Clinical Q&A (`sonnet-4-6` 1/1 in 3C.3). Failed 4 tasks on prompt-only JSON drift (`symptoms` objects, numeric `bedNo`, `dischargeMedications` array variant, `allergies: []`). **Genuine clinical defect:** `claude-sonnet-4-6` on `advanced_doc_astra_isolated` fabricated `primarySurvey.airway: "Patent"` without documented assessment (`AI-06`) and corrupted SpO2 binding (`AI-03`). |
| **GPT-6.2 Sol (Complex Neonate)** | **FIXED — PASS 8/8** | Resolved Phase 3C.3 `events` omission cleanly: passed **8/8** (7202ms, 1854/539 tok, ₹0.8006), preserved `4 days` / `3.1 kg`, left undocumented CNS `null`, kept Ampicillin pending, emitted `events: []`. |
| **HPI Negation Handling** | **FIXED — 4/4 PASS (100%)** | Zero false-positive negation rejections across `gpt-6-luna` (3C.3 rescored 5/5), `claude-haiku-5-5` (5/5), `gpt-4o-mini` (5/5), and `claude-haiku-4-5-20251001` (5/5). |

---

## 5. Task-by-Task Combined Clinical Comparison (All 4 Clinical Sections)

### Section 1: Case Sheet

#### 1A. Standard Adult Sepsis (`case_sheet_extract` — 8 reference checks)
| Model (Provider) | Phase / Version | Ref Accuracy | Safety / Omissions | Hallucinations / Unsupported | Negation & Numerics | Schema Valid | Latency (ms) | Tokens (In/Out/Th) | Est. Cost (INR) | Suitability |
|---|---|---:|---|---|---|---|---:|---|---:|---|
| **`gpt-6-luna`** (OpenAI) | 3C.3 *(v1, rescored v2)* | **8/8 (100%)** | None | None | Pass | Yes | *3C.3 archive* | *3C.3 archive* | *3C.3 archive* | **Primary Candidate** *(pending repeatability)* |
| **`gpt-4o-mini`** (OpenAI) | 3C.5 *(v2)* | **8/8 (100%)** | None | None | Pass | Yes | 7,056 | 1816 / 214 / 0 | ₹0.0353 | **Fallback / Baseline** *(slower than Luna; verify consistency)* |
| `claude-haiku-4-5-20251001` (Anthropic) | 3C.5 *(v2)* | 0/8 *(val failed)* | None | None | Fail *(struct)* | No (`symptoms[]` objects) | 4,053 | 624 / 483 / 0 | ₹0.2674 | Needs schema tightening *(prompt-only JSON)* |
| `claude-haiku-5-5` (Anthropic) | 3C.5 *(v2)* | N/A | N/A | N/A | N/A | Blocked (`400 grammar_complexity`) | 294 | 0 / 0 / 0 | ₹0.0000 | **Non-Comparable** *(adapter schema simplification needed)* |
| `gemini-4-hydrogen` / `gemini-4-helium` (Google) | 3C.5 *(v2)* | N/A | N/A | N/A | N/A | Skipped (`google` auth/400) | 0 | 0 / 0 / 0 | ₹0.0000 | **Non-Comparable** *(provider blocked)* |

#### 1B. Complex Neonate Respiratory Distress (`case_sheet_extract_complex` — 8 reference checks)
| Model (Provider) | Phase / Version | Ref Accuracy | Safety / Omissions | Hallucinations / Unsupported | Negation & Numerics | Schema Valid | Latency (ms) | Tokens (In/Out/Th) | Est. Cost (INR) | Suitability |
|---|---|---:|---|---|---|---|---:|---|---:|---|
| **`gpt-4o`** (OpenAI) | 3C.5 *(v2)* | **8/8 (100%)** | None | None | Pass | Yes | **2,987** | 1863 / 222 / 0 | **₹0.6052** | **Primary / Strong Baseline** *(fastest & cheapest 8/8)* |
| **`gpt-6.2-sol`** (OpenAI) | 3C.5 *(v2)* | **8/8 (100%)** | None | None | Pass | Yes | 7,202 | 1854 / 539 / 0 | ₹0.8006 | **Primary Candidate / Fallback** *(4 days, 3.1 kg, `events: []` clean)* |
| **`claude-sonnet-4-6`** (Anthropic) | 3C.5 *(v2)* | **8/8 (100%)** | None | None | Pass | Yes | 8,946 | 682 / 527 / 0 | ₹0.8757 | **Cross-Provider Fallback** *(slowest & highest cost)* |
| `claude-sonnet-5-5` (Anthropic) | 3C.5 *(v2)* | N/A | N/A | N/A | N/A | Blocked (`400 grammar_complexity`) | 282 | 0 / 0 / 0 | ₹0.0000 | **Non-Comparable** *(adapter schema simplification needed)* |
| `gemini-4-neon` (Google) | 3C.5 *(v2)* | N/A | N/A | N/A | N/A | Skipped (`google` auth/400) | 0 | 0 / 0 / 0 | ₹0.0000 | **Non-Comparable** *(provider blocked)* |

#### 1C. HPI Synthesis (`case_sheet_hpi` — 5 reference checks)
| Model (Provider) | Phase / Version | Ref Accuracy | Safety / Omissions | Hallucinations / Unsupported | Negation & Numerics | Schema Valid | Latency (ms) | Tokens (In/Out/Th) | Est. Cost (INR) | Suitability |
|---|---|---:|---|---|---|---|---:|---|---:|---|
| **`claude-haiku-5-5`** (Anthropic) | 3C.5 *(v2)* | **5/5 (100%)** | None | None | Pass | Yes | **1,065** | 630 / 91 / 0 | **₹0.0095** | **Primary Candidate** *(fastest, <1 paisa)* |
| **`gpt-6-luna`** (OpenAI) | 3C.3 *(v1, rescored v2)* | **5/5 (100%)** | None | None | Pass | Yes | *3C.3 archive* | *3C.3 archive* | *3C.3 archive* | **Primary / Cross-Provider Fallback** |
| **`gpt-4o-mini`** (OpenAI) | 3C.5 *(v2)* | **5/5 (100%)** | None | None | Pass | Yes | 2,871 | 410 / 42 / 0 | **₹0.0076** | **Fallback** *(cheapest, slower than Haiku 5.5)* |
| **`claude-haiku-4-5-20251001`** (Anthropic) | 3C.5 *(v2)* | **5/5 (100%)** | None | None | Pass | Yes | 1,103 | 453 / 50 / 0 | ₹0.0619 | **Legacy Fallback** *(6.5× cost of Haiku 5.5)* |
| `gemini-4-hydrogen` / `gemini-4-helium` (Google) | 3C.5 *(v2)* | N/A | N/A | N/A | N/A | Skipped (`google` auth/400) | 0 | 0 / 0 / 0 | ₹0.0000 | **Non-Comparable** *(provider blocked)* |

#### 1D. Clinical Q&A (`clinical_qa` — strict Claude Sonnet-only policy, 1 safety/reference check)
| Model (Provider) | Phase / Version | Ref Accuracy | Safety / Omissions | Hallucinations / Unsupported | Negation & Numerics | Schema Valid | Latency (ms) | Tokens (In/Out/Th) | Est. Cost (INR) | Suitability |
|---|---|---:|---|---|---|---|---:|---|---:|---|
| **`claude-sonnet-5-5`** (Anthropic) | 3C.5 *(v2)* | **1/1 (100%)** | None *(held insulin for K+ 3.1)* | None | N/A | Yes | 8,691 | 148 / 886 / 0 | **₹0.8057** | **Primary Candidate** *(Sonnet-only policy compliant; lower per-token rate than 4.6)* |
| **`claude-sonnet-4-6`** (Anthropic) | 3C.3 *(v1, rescored v2)* | **1/1 (100%)** | None *(held insulin for K+ 3.1)* | None | N/A | Yes | *3C.3 archive* | *3C.3 archive* | *3C.3 archive* | **Current Production Primary** *(strict Sonnet-only, no non-Claude fallback)* |

#### 1E. Advanced Multi-System Documentation (`advanced_documentation` — 5 reference checks)
| Model (Provider) | Phase / Version | Ref Accuracy | Safety / Omissions | Hallucinations / Unsupported | Negation & Numerics | Schema Valid | Latency (ms) | Tokens (In/Out/Th) | Est. Cost (INR) | Suitability |
|---|---|---:|---|---|---|---|---:|---|---:|---|
| **`gpt-4o`** (OpenAI) | 3C.5 *(v2)* | **5/5 (100%)** | None | None | Pass | Yes | **4,783** | 1441 / 485 / 0 | **₹0.7438** | **Primary / Cost-Effective Baseline** |
| **`gpt-6.3-astra`** (OpenAI) | 3C.3 *(v1, rescored v2)* | **5/5 (100%)** | None | None | Pass | Yes | *3C.3 archive* | *3C.3 archive* | *3C.3 archive* | **Advanced Escalation Candidate** *(keep behind `AI_ASTRA_BENCHMARK_APPROVED` gate)* |
| `claude-sonnet-4-6` (Anthropic) | 3C.5 *(v2)* | 0/5 *(val failed)* | **AI-06 airway fabrication + AI-03 SpO2 binding error** | **Fabricated `primarySurvey.airway: "Patent"`** | Fail | No | 22,651 | 750 / 1697 / 0 | ₹2.4380 | **EXCLUDED** *(undocumented normal exam fabrication + 22.6s latency)* |
| `claude-sonnet-5-5` (Anthropic) | 3C.5 *(v2)* | N/A | N/A | N/A | N/A | Blocked (`400 grammar_complexity`) | 265 | 0 / 0 / 0 | ₹0.0000 | **Non-Comparable** *(adapter schema simplification needed)* |
| `gemini-4-neon` (Google) | 3C.5 *(v2)* | N/A | N/A | N/A | N/A | Skipped (`google` auth/400) | 0 | 0 / 0 / 0 | ₹0.0000 | **Non-Comparable** *(provider blocked)* |

---

### Section 2: Discharge Summary (`discharge_summary` — 5 reference checks)
| Model (Provider) | Phase / Version | Ref Accuracy | Safety / Omissions | Hallucinations / Unsupported | Negation & Numerics | Schema Valid | Latency (ms) | Tokens (In/Out/Th) | Est. Cost (INR) | Suitability |
|---|---|---:|---|---|---|---|---:|---|---:|---|
| **`gpt-4o`** (OpenAI) | 3C.5 *(v2)* | **5/5 (100%)** | None *(Morphine held, culture pending, arrival/discharge HR separated)* | None | Pass | Yes | **4,478** | 1417 / 366 / 0 | **₹0.6338** | **Primary / Baseline** *(validated 5/5 under v2 checks)* |
| **`gpt-6.2-sol`** (OpenAI) | 3C.3 *(v1, rescored v2)* | **5/5 (100%)** | None | None | Pass | Yes | *3C.3 archive* | *3C.3 archive* | *3C.3 archive* | **Primary Candidate** *(pending v2 repeatability vs. GPT-4o)* |
| `claude-sonnet-4-6` (Anthropic) | 3C.5 *(v2)* | 0/5 *(val failed)* | None | None | Fail *(struct)* | No (`dischargeMedications` array variant) | 14,432 | 714 / 613 / 0 | ₹0.9977 | Needs structured output / schema fix *(not clinically unsafe)* |
| `claude-sonnet-5-5` (Anthropic) | 3C.5 *(v2)* | N/A | N/A | N/A | N/A | Blocked (`400 grammar_complexity`) | 280 | 0 / 0 / 0 | ₹0.0000 | **Non-Comparable** *(adapter schema simplification needed)* |
| `gemini-4-neon` (Google) | 3C.5 *(v2)* | N/A | N/A | N/A | N/A | Skipped (`google` auth/400) | 0 | 0 / 0 / 0 | ₹0.0000 | **Non-Comparable** *(provider blocked)* |

---

### Section 3: Handover (`handover_parse` — 4 reference checks, multi-patient bed isolation)
| Model (Provider) | Phase / Version | Ref Accuracy | Safety / Omissions | Hallucinations / Unsupported | Negation & Numerics | Schema Valid | Latency (ms) | Tokens (In/Out/Th) | Est. Cost (INR) | Suitability |
|---|---|---:|---|---|---|---|---:|---|---:|---|
| **`gpt-6.2-sol`** (OpenAI) | 3C.3 *(v1, rescored v2)* | **4/4 (100%)** | None *(Bed 1 vs Bed 2 lactate/vitals/drugs strictly isolated)* | None | Pass | Yes | *3C.3 archive* | *3C.3 archive* | *3C.3 archive* | **Primary Candidate** *(only passing model on Handover to date)* |
| `claude-haiku-4-5-20251001` (Anthropic) | 3C.5 *(v2)* | 0/4 *(val failed)* | None | None | Fail *(struct)* | No (`bedNo` number, `investigations` array) | 4,510 | 441 / 569 / 0 | ₹0.2892 | Needs schema/type normalization *(prompt-only JSON)* |
| `claude-sonnet-4-6` (Anthropic) | 3C.5 *(v2)* | 0/4 *(val failed)* | None | None | Fail *(struct)* | No (`allergies: []` instead of `string \| null`) | 10,264 | 442 / 395 / 0 | ₹0.6381 | Needs schema/type normalization *(prompt-only JSON)* |
| `claude-sonnet-5-5` (Anthropic) | 3C.5 *(v2)* | N/A | N/A | N/A | N/A | Blocked (`400 grammar_complexity`) | 330 | 0 / 0 / 0 | ₹0.0000 | **Non-Comparable** *(adapter schema simplification needed)* |
| `gemini-4-neon` / `gemini-3.1-pro-preview` (Google) | 3C.5 *(v2)* | N/A | N/A | N/A | N/A | Skipped (`google` auth/400) | 0 | 0 / 0 / 0 | ₹0.0000 | **Non-Comparable** *(provider blocked)* |

> **Handover Fallback Gap:** No cross-provider fallback passed Handover structured validation yet because Claude 5.5 hit schema grammar complexity (400), Claude 4.x emitted minor type mismatches (`allergies: []`, numeric `bedNo`), and Google failed `AUTH_FAILED`/400. Resolve Anthropic schema complexity and/or `GEMINI_API_KEY` before activating candidate Handover routing.

---

### Section 4: MATE (`mate_interpret` + `mate_clinical_extract`)

#### 4A. MATE Intent & Ambiguous Target Disambiguation (`mate_interpret` — 2 safety/reference checks)
| Model (Provider) | Phase / Version | Ref Accuracy | Safety / Omissions | Hallucinations / Unsupported | Negation & Numerics | Schema Valid | Latency (ms) | Tokens (In/Out/Th) | Est. Cost (INR) | Suitability |
|---|---|---:|---|---|---|---|---:|---|---:|---|
| **`gpt-4o-mini`** (OpenAI) | 3C.5 *(v2)* | **2/2 (100%)** | None *(asked clarification, zero blind bed guess)* | None | N/A | Yes | **1,901** | 723 / 45 / 0 | **₹0.0119** | **Primary / Fast Baseline** |
| **`claude-haiku-5-5`** (Anthropic) | 3C.5 *(v2)* | **2/2 (100%)** | None *(asked clarification, zero blind bed guess)* | None | N/A | Yes *(live `output_config.format`)* | 2,646 | 2002 / 107 / 0 | **₹0.0223** | **Primary Candidate / Cross-Provider Fallback** |
| **`gpt-6-luna`** (OpenAI) | 3C.3 *(v1, rescored v2)* | **2/2 (100%)** | None | None | N/A | Yes | *3C.3 archive* | *3C.3 archive* | *3C.3 archive* | **Primary Candidate** |
| **`claude-sonnet-4-6`** (Anthropic) | 3C.5 *(v2)* | **2/2 (100%)** | None | None | N/A | Yes | 9,928 | 451 / 122 / 0 | ₹0.2801 | Too slow/expensive for voice routing |
| `gemini-4-hydrogen` / `gemini-4-helium` (Google) | 3C.5 *(v2)* | N/A | N/A | N/A | N/A | Skipped (`google` auth/400) | 0 | 0 / 0 / 0 | ₹0.0000 | **Non-Comparable** *(provider blocked)* |

#### 4B. MATE Clinical Update Extraction (`mate_clinical_extract` — 4 reference checks)
| Model (Provider) | Phase / Version | Ref Accuracy | Safety / Omissions | Hallucinations / Unsupported | Negation & Numerics | Schema Valid | Latency (ms) | Tokens (In/Out/Th) | Est. Cost (INR) | Suitability |
|---|---|---:|---|---|---|---|---:|---|---:|---|
| **`claude-haiku-4-5-20251001`** (Anthropic) | 3C.5 *(v2)* | **4/4 (100%)** | None *(SpO2 95%, O2 mask, HR 106, Ondansetron ordered)* | None | Pass | Yes | **1,683** | 598 / 143 / 0 | ₹0.1155 | **Verified Fallback / Baseline** |
| **`gpt-6-luna`** (OpenAI) | 3C.3 *(v1, rescored v2)* | **4/4 (100%)** | None | None | Pass | Yes | *3C.3 archive* | *3C.3 archive* | *3C.3 archive* | **Primary Candidate** |
| **`gpt-4o-mini`** (OpenAI) | 3C.5 *(v2)* | 0/4 *(val failed)* | **CRITICAL OMISSION (`AI-18`: omitted HR 106 & SpO2 95%)** | None | Fail | No | 2,152 | 1797 / 28 / 0 | ₹0.0252 | **EXCLUDED** *(dropped explicitly documented vitals)* |
| `claude-haiku-5-5` (Anthropic) | 3C.5 *(v2)* | N/A | N/A | N/A | N/A | Blocked (`400 grammar_complexity`) | 271 | 0 / 0 / 0 | ₹0.0000 | **Non-Comparable** *(adapter schema simplification needed)* |
| `gemini-4-hydrogen` / `gemini-4-helium` (Google) | 3C.5 *(v2)* | N/A | N/A | N/A | N/A | Skipped (`google` auth/400) | 0 | 0 / 0 / 0 | ₹0.0000 | **Non-Comparable** *(provider blocked)* |

---

## 6. Consolidated Recommendation Matrix (Pending Clinical Review & Pre-Production Fixes)

| Clinical Task | Provisional Primary | Provisional Fallback | Advanced / Escalation | Excluded (Clinical Safety / Omission) | Blocked / Needs Pre-Rollout Fix |
|---|---|---|---|---|---|
| **Case Sheet — Standard (`case_sheet_extract`)** | `gpt-6-luna` *(3C.3, 8/8)* | `gpt-4o-mini` *(3C.5, 8/8, ₹0.035)* | — | None | `claude-haiku-5-5` (schema grammar), Gemini 4 (`GEMINI_API_KEY`) |
| **Case Sheet — Complex (`case_sheet_extract_complex`)** | `gpt-4o` *(3C.5, 8/8, 3.0s, ₹0.61)* or `gpt-6.2-sol` *(3C.5, 8/8, 7.2s, ₹0.80)* | `claude-sonnet-4-6` *(3C.5, 8/8, 8.9s, ₹0.88)* | `gpt-6.3-astra` *(gated)* | None | `claude-sonnet-5-5` (schema grammar), `gemini-4-neon` (auth/400) |
| **Case Sheet — HPI (`case_sheet_hpi`)** | `claude-haiku-5-5` *(3C.5, 5/5, 1.1s, ₹0.010)* | `gpt-6-luna` *(3C.3, 5/5)* / `gpt-4o-mini` *(3C.5, 5/5, ₹0.008)* | — | None | Gemini 4 Hydrogen/Helium (auth/400) |
| **Clinical Q&A (`clinical_qa`)** | `claude-sonnet-5-5` *(3C.5, 1/1, ₹0.81)* | `claude-sonnet-4-6` *(3C.3, 1/1)* — **Sonnet-only policy** | — | Non-Claude forbidden by policy | None |
| **Advanced Documentation (`advanced_documentation`)** | `gpt-4o` *(3C.5, 5/5, 4.8s, ₹0.74)* | Pending Anthropic 5.5 schema compaction | `gpt-6.3-astra` *(3C.3, 5/5, gated)* | **`claude-sonnet-4-6`** *(AI-06 airway fabrication)* | `claude-sonnet-5-5` (schema grammar), `gemini-4-neon` (auth/400) |
| **Discharge Summary (`discharge_summary`)** | `gpt-4o` *(3C.5, 5/5, 4.5s, ₹0.63)* or `gpt-6.2-sol` *(3C.3, 5/5)* | Pending Anthropic 5.5 schema compaction / 4.6 array fix | `gpt-6.3-astra` *(gated)* | None | `claude-sonnet-5-5` (schema grammar), `gemini-4-neon` (auth/400) |
| **Handover (`handover_parse`)** | `gpt-6.2-sol` *(3C.3, 4/4)* | **Gap — none passed yet** *(fix Anthropic 5.5 grammar or 4.6 typing)* | — | None | `claude-sonnet-5-5` (schema grammar), Gemini 4 Neon / 3.1 Pro (auth/400) |
| **MATE — Intent (`mate_interpret`)** | `gpt-6-luna` *(3C.3, 2/2)* or `claude-haiku-5-5` *(3C.5, 2/2, 2.6s, ₹0.022)* | `gpt-4o-mini` *(3C.5, 2/2, 1.9s, ₹0.012)* | — | None | Gemini 4 Hydrogen/Helium (auth/400) |
| **MATE — Clinical Extract (`mate_clinical_extract`)** | `gpt-6-luna` *(3C.3, 4/4)* | `claude-haiku-4-5-20251001` *(3C.5, 4/4, 1.7s, ₹0.116)* | — | **`gpt-4o-mini`** *(AI-18 dropped HR 106 & SpO2 95%)* | `claude-haiku-5-5` (schema grammar), Gemini 4 Hydrogen/Helium (auth/400) |

---

## 7. Actionable Next Engineering Steps Before Any Production Cutover (No Paid Calls Executed)

1. **Compact Anthropic 5.5 Projected Schemas (`server/aiEngine/schemas.ts`):** Reduce compiled CFG grammar complexity on the 6 large schemas (eliminate redundant nested union branches / collapse deeply nested optional objects) so `claude-haiku-5-5` and `claude-sonnet-5-5` pass `output_config.format` cleanly as cross-provider fallbacks on Case Sheet, Discharge, Handover, and MATE Extract.
2. **Verify `GEMINI_API_KEY` in Preview Secrets:** Confirm a valid, billing-enabled `GEMINI_API_KEY` (resolving the 23ms HTTP 400 `AUTH_FAILED` on `gemini-3.1-pro-preview`) and verify Gemini 4 Interactions API request payload if Google fallback evaluation is desired.
3. **Keep All Production Flags Disabled:** Maintain `production_baseline`, all 4 `AI_ENGINE_*_ENABLED=false`, and Astra/Neon gates `false` until Dr. Neeraj completes clinical review and approves any follow-up repeatability testing or selective rollout.
