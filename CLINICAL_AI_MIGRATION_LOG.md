# ErMate — Clinical AI Engine Modernization Log (Phase 1)

**Date**: 16 December 2026  
**Baseline**: Commit `775046e`  
**Phase Scope**: Audit First + Shared Clinical AI Foundation + Safety Controls + Benchmark & Fault-Tolerance Suite  
**Status**: Phase 1 Complete — Production model defaults **NOT switched** (`AI_POLICY_MODE` defaults to `"production_baseline"`).

---

## 1. Step 1 Audit — AI Entry Points, Registration Order & Duplicate Routes

### 1.1 Express Mount Order (`server.ts`)
1. `server.ts:201`: `app.use(aiUsageContextMiddleware)` (AsyncLocalStorage scope for token/cost hook)
2. `server.ts:205`: `app.use("/api", apiRateLimit())`
3. `server.ts:209`: `app.use(extractionRouter)` — **mounted BEFORE inline routes in `server.ts`**
4. `server.ts:213`: `app.use("/api/mate", mateRouter)`
5. `server.ts:215`: `app.use("/api/case-sheet", hpiRouter)`

### 1.2 Duplicate & Dead Route Findings (Verified by Source Inspection)
- **`POST /api/handover/parse-structured`**:
  - **ACTIVE (wins routing)**: `extractionRouter` (`server/routes/extraction.routes.ts:55`) — `requireAuth` + `meterCredits("handover_parse")`. Image path uses `gemini-2.0-flash` → `gemini-1.5-flash` (raw `image` base64 sent; de-identifies `rawText` overlay); text path delegates to `server/handover.ts:extractHandover`.
  - **SHADOWED (unreachable in Express)**: `server.ts:3183` defines a second `app.post("/api/handover/parse-structured", ...)`, shadowed by `extractionRouter` mounted earlier at line `209`.
  - **UNMOUNTED DEAD FILE**: `server/handover.routes.ts` defines `/api/handover/parse-structured` without `requireAuth` or `meterCredits`, not imported anywhere in `server.ts`.
- **Discharge Summary Triplication**:
  - `POST /api/ai-discharge` (`server.ts:1153`) — **Primary UI route** (`DischargeSummaryView.tsx:542`, `CaseSheetView.tsx:1348`). Calls `deidentifyText`, runs 4-step `claude-sonnet-4-6` → `gpt-4o` → `claude-sonnet-4-5-20250929` → `gpt-4o` (`45s` timeout), runs `stripDayMarkersDeep`, `sanitizeCourseNarrative`, `sanitizeDischargeMeds`, and `validateNarrativeFacts`.
  - `POST /api/discharge-summary/generate` (`extraction.routes.ts:199` → `server/dischargeSummary.ts:generateDischargeSummary`) — Called by `HandoverView.tsx:665`. Calls `deidentifyText`, runs `claude-sonnet-4-6` → `gpt-4o` → heuristic fallback; does not invoke `validateNarrativeFacts`.
  - `POST /api/discharge-summary` (`extraction.routes.ts:174` → `server/extraction.ts:generateDischargeSummary`) — Legacy active plain-text summary (`claude-sonnet-4-6` → `claude-haiku-4-5-20251001`) **without `deidentifyText()`**.

### 1.3 Active Scoped & Preserved Route Inventory (Verified by Source Inspection)

| Workflow | Endpoint & File | Active Models / Cascade | Timeout | De-identification | Post-Validation / Guard | Metering |
|---|---|---|---|---|---|---|
| Case Sheet Voice/Chat Extract | `POST /api/scribe-chat` (`server.ts:1993`, `scribeChatTurn.ts`) | `gpt-4o-mini` (`fetch`) → `extractClinicalData`; Q&A branch calls `callClaudeSonnetOnly` | `25s` | `protectInternalClinicians` + `deidentifyText` | Intent router + `cleanExtractionOutput`; note `server.ts:2012` skips Haiku fast-path and drops `promptSuffix` | `scribe_chat` |
| Case Sheet Extract (Direct) | `POST /api/scribe-extract` (`server.ts:1899`, `voiceExtraction.ts`) | `gpt-4o-mini` → `claude-haiku-4-5-20251001` → retry Haiku → heuristic (`success: false`) | None on SDK call | `deidentifyText` | Pediatric cutoff (`age <= 16`) + vitals/drug sanitizers | `scribe_extract` |
| Voice Extract Clinical | `POST /api/voice/extract-clinical` (`extraction.routes.ts:24`, `extraction.ts`) | `extractFromTranscript` → `withFallback` (`claude-haiku-4-5-20251001` → `claude-sonnet-4-6`) → `parseHeuristicClinicalData` | Provider SDK default | `deidentifyText` | `cleanExtractionOutput`; heuristic sets `isHeuristicFallback: true` (`success: true`, missing `fallback: true`) | `voice_extract` |
| Voice Dictation Field | `POST /api/voice-dictation` (`server.ts:911`) | `gpt-4o-mini` → `claude-haiku-4-5-20251001` → HTTP 503 | None explicit | Partial field-level | `refineSymptomsText`, `refineEventsText`, SAMPLE processor; redundant credit lookup | `voice_dictation` |
| Case Sheet HPI | `POST /api/case-sheet/hpi-from-case` (`hpi.routes.ts:25`, `caseSummaryHpi.ts`) | `gpt-4o-mini` → `claude-haiku-4-5-20251001` → template/null | Fetch default | `buildSafeCaseText` (`deidentifyText` per field) | `numbersAreFromCase` + `clinicalFactsProblem` | Free (`requireAuth`) |
| Document Scan (Case Sheet) | `POST /api/document-scan` (`server.ts:1038`) | `gemini-2.0-flash` | SDK default | **None (`imageText` raw)** | JSON cleanup only | `vision_scan` |
| Scribe OCR Scan | `POST /api/scribe-ocr-scan` (`server.ts:3145`) | Sarvam OCR → `deidentifyText` → `gpt-4o-mini` → `claude-haiku-4-5-20251001` | `15s` on structuring | `deidentifyText` post-OCR | Structured referral mapping | `vision_scan` |
| ABG Interpretation | `POST /api/interpret-abg` (`server.ts:747`, `aiDiagnosis.ts:714`) | Deterministic rule engine (`deterministicAbgAnalysis`) | Sync | N/A | 100% deterministic clinical rules (Winters' formula, anion gap, VBG/unit warnings) | `interpret_abg` |
| Discharge Summary | `POST /api/ai-discharge` (`server.ts:1153`) | `claude-sonnet-4-6` → `gpt-4o` → `claude-sonnet-4-5-20250929` → `gpt-4o` → deterministic (`simulated: true`) | `45s` per attempt | `deidentifyText` | `stripDayMarkersDeep`, `sanitizeCourseNarrative`, `sanitizeDischargeMeds`, `validateNarrativeFacts` | `ai_discharge` |
| Handover Parse Structured | `POST /api/handover/parse-structured` (`extraction.routes.ts:55`, `handover.ts`) | Text: Claude Haiku 4.5 / Sonnet 4.6 (`>8k` chars) → Secondary Claude → `gemini-3.1-pro-preview` → heuristic; Image: `gemini-2.0-flash` → `1.5-flash` | SDK default | `deidentifyText` + `patientName` scrub | Chronological reversal + fallback draft; note failed AI sets `extractionStatus: "failed"` + `success: true` | `handover_parse` |
| Handover Compile Sheet | `POST /api/handover/compile-sheet` (`server.ts:3435`) | `callClaudeSonnetOnly` (`claude-sonnet-4-6` → `4.5`) → 503 | `25s` | `toSafeHandoverAiInput` | `reverseEMREntries` + local clinician re-injection | `handover_compile` |
| Handover Chat / Refine | `POST /api/handover-chat` (`server.ts:1744`) | `callClaudeSonnetHandover` (`claude-sonnet-4-6`) → `GEMINI_PRO_MODEL` (`gemini-3.1-pro-preview`) | `25s` / SDK | Claude wrapper runs `deidentifyText`; **Gemini fallback used raw `prompt`** | `handoverAiInput.ts` | `handover_chat` |
| MATE Interpret | `POST /api/mate/interpret` (`mate.routes.ts:211`) | `gpt-4o-mini` → `claude-sonnet-4-6` → static `LOW` fallback | `12s` per attempt | `deidentifyText` + compact bed/status context | `sanitizeInterpretation` (`src/mate/mateInterpretationSanitizer.ts`) | None (`requireAuth`) |
| Clinical Q&A / Discuss / Rounds | `/api/case-discussion`, `/api/rounds-debrief`, `/api/clinical-decision-support`, `/api/em-reference` | **Sonnet-only** (`claude-sonnet-4-6` → `claude-sonnet-4-5-20250929`) | `25s–40s` | `deidentifyText` in callers / `callClaudeSonnetOnly` | `aiProviderFailover.ts`; strictly forbids Gemini/OpenAI | Route-specific |

---

## 2. Official Provider Documentation & Sandbox Account Capability Matrix

| Logical Model Name | Official API Model ID | Provider | Official API Parameter Contract | Sandbox Capability Status (16 Dec 2026) |
|---|---|---|---|---|
| **GPT-6 Luna** | `gpt-6-luna` | OpenAI | Verified via `platform.openai.com`: Responses API (`/v1/responses` with `max_output_tokens`, `text.format`, `reasoning.effort`) & Chat Completions (`max_completion_tokens`). Pricing: `$0.10 / $0.50` per 1M tokens. | **API Key Unset** (`OPENAI_API_KEY` not configured in sandbox; not live-tested). |
| **GPT-6.2 Sol** | `gpt-6.2-sol` | OpenAI | Verified via `platform.openai.com`: Responses / Chat Completions. Pricing: `$2.00 / $10.00` per 1M tokens. | **API Key Unset** (`OPENAI_API_KEY` not configured). |
| **GPT-6.3 Astra** | `gpt-6.3-astra` | OpenAI | Verified via `platform.openai.com`: Flagship reasoning (`reasoning.effort`). Pricing: `$8.00 / $40.00` per 1M tokens. | **API Key Unset** (`OPENAI_API_KEY` not configured). |
| **Claude Haiku 5.5** | `claude-haiku-5-5` | Anthropic | Verified via `platform.claude.com`: **MUST OMIT `temperature`/`top_p`/`top_k` (400 error if passed)**; use `output_config: { effort, format: { type: "json_schema", schema } }`. Pricing: `$0.10 / $0.50` per 1M tokens (`<=100K`). | **API Key Unset** (`ANTHROPIC_API_KEY` not configured). |
| **Claude Sonnet 5.5** | `claude-sonnet-5-5` | Anthropic | Verified via `platform.claude.com`: **MUST OMIT `temperature`/`top_p`/`top_k` (400 error if passed)**; use `output_config`. Pricing: `$2.00 / $10.00` per 1M tokens. | **API Key Unset** (`ANTHROPIC_API_KEY` not configured). |
| **Gemini Hydrogen** | `gemini-4-hydrogen` | Google | Confirmed in `v1beta/models` + `@google/genai` `ai.interactions.create` (`store: false`, `response_format`, `generation_config.thinking_level`, no `temperature`). Returns `status`, `output_text`, `usage.total_input_tokens / total_output_tokens / total_thought_tokens`. Pricing: `$1.50 / $7.50` per 1M tokens. | **Confirmed Live** via `GEMINI_API_KEY` (`ai.interactions.create` returned `status: "completed"`, `hasUsage: true` on non-PHI probe). |
| **Gemini Neon** | `gemini-4-neon` | Google | Confirmed in `v1beta/models` + `ai.interactions.create`. Pricing: `$3.00 / $15.00` per 1M tokens. | **Paid Tier Only** (Live probe returned `429 Rate limit exceeded for model gemini-4-neon (limit: 0 input tokens per minute on Free Tier)`). |

---

## 3. Shared Clinical AI Engine Architecture (Phase 1 Files)

- `server/aiEngine/types.ts` — Task IDs, model metadata (`supportsTemperature`, `supportsOutputConfig`, `preferResponsesApi`, `useInteractionsApi`), error codes, `AttemptRecord`, and `BillingReceipt`.
- `server/aiEngine/policies.ts` — `production_baseline` (locked active defaults) + opt-in `candidate_modernized` policy matrix, strict task-specific `allowedProviders` / `forbiddenProviders`, `sonnetOnly` guard for Clinical Q&A/ABG/Handover Compile, and Pro-only Gemini restriction for Handover fallback (`discharge_summary` and `clinical_qa` forbid Gemini).
- `server/aiEngine/circuitBreaker.ts` — Per-(provider, model) circuit breaker with immediate auth/404 cooldown (`5m`), threshold cooldown (`1m`), and half-open single-probe recovery.
- `server/aiEngine/schemas.ts` — Task JSON schemas matching existing clinical shapes for Case Sheet extraction, Discharge Summary, Handover parse/refine, and MATE interpretation.
- `server/aiEngine/validators.ts` — Structural checks (JSON validity, refusal rejection, placeholder ban) + clinical domain checks:
  - Case Sheet: pediatric `psychologicalAssessment` guard (`age <= 16`), negative-finding flip prevention (`"no focal deficit"`, `"FAST negative"`, `"no chest pain"`, no fabricated `"NKDA"`), normal-scope isolation (`"breathing normal"` cannot fill CVS/psych), tentative/ordered/held drug guard via `isTentativeOrPlannedIntervention`, unsupported vitals/lab number guard, weight & oxygen warnings.
  - Discharge Summary: integrates `validateNarrativeFacts` (`server/dischargeFactValidator.ts`) + gates home `dischargeMedications` on non-home dispositions (`Admitted`, `LAMA`, `Deceased`, `Referred`).
  - Handover: Rule 6 literal `"SBAR"` / `"Situation:"` / `"Background:"` ban, medication status honesty, negative findings & numeric grounding.
  - MATE: integrates `sanitizeInterpretation` (`src/mate/mateInterpretationSanitizer.ts`), blocks cross-bed misbinding to `"CURRENT"`, enforces clarification on unanchored writes.
- `server/aiEngine/adapters.ts` — OpenAI, Anthropic, and Google adapters handling exact 2026 parameter differences, `AbortController` timeouts, and `TRUNCATED_OUTPUT` / `PROVIDER_REFUSAL` detection without exposing secrets.
- `server/aiEngine/engine.ts` — `executeClinicalAiTask()` + `claimSingleCharge()`: pre-flight image/PHI guard, single-pass `deidentifyText()` + SHA-256 prompt digest parity across fallbacks, zero fan-out on primary success, total time budget, provider-level INR accounting, and idempotent single-charge billing protection.
- `server/aiEngine/index.ts` — Barrel exports.
- `server/services/aiPrices.ts` & `server/services/aiUsage.ts` — Additive 2026 model rates and Google `/interactions` endpoint usage tracking.
- `verify_clinical_ai_benchmark.ts` — Synthetic clinical benchmark and fault-tolerance test suite.

---

## 4. Verification Evidence & Honest Boundaries

### A. Executed Tests & Checks (Observed Pass Results)
1. `npx tsx verify_clinical_ai_benchmark.ts`: **39 passed, 0 failed** (zero fan-out, DPDP SHA-256 parity across retries, unsupported findings rejection, missed weight/O2 warnings, negative findings & normal-scope isolation, medication ordered/held/cancelled vs given, pediatric psych guard, discharge fact validation + admission Rx gate, handover SBAR ban + thought tokens, MATE Bed 4 vs CURRENT misbinding, 404/timeout/invalid-JSON/truncation/refusal recovery, total failure zero-charge, duplicate billing lock, Sonnet-only Q&A & Gemini restrictions, unapproved image block, `/interactions` usage hook).
2. Existing regression suites executed via `npx tsx`:
   - `verify_ai_usage.ts`: passed
   - `verify_credit_metering.ts`: passed
   - `verify_server_import_safety.ts`: passed
   - `verify_learning_safety.ts`: passed
   - `verify_sanitizer_and_neutral_output.ts`: passed
   - `verify_scribe_reasoning_and_ocr.ts`: passed
   - `verify_scribe_draft_case_creation.ts`: passed
   - `verify_hpi_clinical_facts.ts`: passed
   - `verify_case_summary_hpi.ts`: passed
   - `verify_pediatric_drug_safety.ts`: passed
   - `verify_casesheet_no_invented_values.ts`: passed
   - `verify_casesheet_layout_and_abg.ts`: passed
   - `verify_discharge_course_samples.ts`: passed
   - `verify_discharge_outcome_course.ts`: passed
   - `verify_discharge_preview_integrity.ts`: 20 / 20 passed
   - `verify_mate_integration.ts`: 7 / 7 passed
   - `verify_mate_modes.ts`: ALL PASS
   - `verify_mate_bed_binding.ts`: passed
   - `verify_mate_stage0_write_target.ts`: 46 passed, 0 failed
   - `verify_mate_new_patient_with_open_case.ts`: 8 passed, 0 failed
   - `verify_thinking_modes_safety.ts`: All checks passed
   - All **13/13** `verify_handover_*.ts` suites passed (including `verify_handover_stabilization_r01_r25.ts` 27/27, `verify_handover_residuals.ts` 19/19, `verify_handover_unification.ts` 19/19).
3. `node guardAgainstGemini.js`: **PASSED** (0 violations).
4. `npx tsc --noEmit`: **PASSED** (exit code 0).
5. Live non-PHI Gemini API discovery (`GET v1beta/models` + `ai.interactions.create`): `gemini-4-hydrogen` succeeded (`status: "completed"`); `gemini-4-neon` returned Free Tier 429 (`limit: 0`).

### B. Verified by Source Inspection Only
- Express route registration order (`server.ts:209` `extractionRouter` shadowing `server.ts:3183`, dead file `server/handover.routes.ts`).
- Legacy route PHI/metering gaps (`POST /api/document-scan` missing `deidentifyText`, `POST /api/handover-chat` Gemini fallback passing un-deidentified `prompt`, `POST /api/discharge-summary` missing `deidentifyText`, `POST /api/voice/extract-clinical` and `POST /api/handover/parse-structured` heuristic fallback credit-charging semantics).
- SDK TypeScript signatures (`openai@6.49.0` `responses.create` & `chat.completions.create`; `@anthropic-ai/sdk@0.115.0` `output_config`; `@google/genai@2.4.0` `interactions.create`).

### C. Not Run / Deferred to Phase 2
- **Live OpenAI (`gpt-6-luna`, `gpt-6.2-sol`, `gpt-6.3-astra`) and Live Anthropic (`claude-haiku-5-5`, `claude-sonnet-5-5`) clinical runs**: NOT RUN (`OPENAI_API_KEY` and `ANTHROPIC_API_KEY` are unset in sandbox).
- **Live Gemini Neon (`gemini-4-neon`) inference**: NOT RUN (account Free Tier rate limit is 0 input tokens/minute).
- **Live route wiring / production default switchover**: Intentionally NOT performed in Phase 1 per Step 5 scope boundary. Phase 2 should wire Case Sheet, Discharge Summary, Handover, and MATE Express handlers onto `executeClinicalAiTask`, remediate the Phase 1 audit gaps (`document-scan` PHI, `handover-chat` fallback de-id, shadowed/dead duplicate routes, heuristic fallback `fallback: true` flags), and verify live vendor keys before flipping `AI_POLICY_MODE`.
