# ErMate — Clinical AI Engine Modernization Log (Phase 1 & Phase 1B Foundation Closure)

**Date**: 17 December 2026  
**Baseline**: Phase 1 (`775046e`) → Phase 1B Foundation Defect Closure (`45a2aba` baseline)  
**Phase Scope**: Audit First + Shared Clinical AI Foundation + AI-01–AI-17 Foundation Defect Closure + Agreed Candidate Model Matrix (Part D) + Provider Adapter & Lossless Mapper Verification (Part E) + Full Adversarial & Regression Verification (Part F)  
**Status**: Phase 1B Foundation Defects Closed — Production model defaults **NOT switched** (`getDefaultPolicyMode()` defaults to `"production_baseline"`). Live OpenAI, Anthropic, and Gemini clinical benchmarking remains **NOT RUN**.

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
  - **ACTIVE (wins routing)**: `extractionRouter` (`server/routes/extraction.routes.ts:55`) — `requireAuth` + `meterCredits("handover_parse")`. In Phase 1B, unapproved images are blocked (`imageApprovedForTransmission !== true` returns 403 `UNAPPROVED_IMAGE_BLOCKED` when image-only or skips image to text pipeline when text exists), and `rawText` overlay is de-identified and validated via `validateOutboundPayloadNoPhi`.
  - **SHADOWED (unreachable in Express)**: `server.ts:3183` defines a second `app.post("/api/handover/parse-structured", ...)`, shadowed by `extractionRouter` mounted earlier at line `209`.
  - **UNMOUNTED DEAD FILE**: `server/handover.routes.ts` defines `/api/handover/parse-structured` without `requireAuth` or `meterCredits`, not imported anywhere in `server.ts`.
- **Discharge Summary Triplication**:
  - `POST /api/ai-discharge` (`server.ts:1153`) — **Primary UI route** (`DischargeSummaryView.tsx:542`, `CaseSheetView.tsx:1348`). Calls `deidentifyText`, runs 4-step `claude-sonnet-4-6` → `gpt-4o` → `claude-sonnet-4-5-20250929` → `gpt-4o` (`45s` timeout), runs `stripDayMarkersDeep`, `sanitizeCourseNarrative`, `sanitizeDischargeMeds`, and `validateNarrativeFacts`.
  - `POST /api/discharge-summary/generate` (`extraction.routes.ts:199` → `server/dischargeSummary.ts:generateDischargeSummary`) — Called by `HandoverView.tsx:665`. Calls `deidentifyText`, runs `claude-sonnet-4-6` → `gpt-4o` → heuristic fallback; does not invoke `validateNarrativeFacts`.
  - `POST /api/discharge-summary` (`extraction.routes.ts:174` → `server/extraction.ts:generateDischargeSummary`) — Legacy active plain-text summary (`claude-sonnet-4-6` → `claude-haiku-4-5-20251001`); Phase 1B added `deidentifyCaseDataForPrompt` + `validateOutboundPayloadNoPhi` (`server/extraction.ts:3035`, `3176`).

### 1.3 Active Scoped & Preserved Route Inventory (Verified by Source Inspection)

| Workflow | Endpoint & File | Active Models / Cascade | Timeout | De-identification | Post-Validation / Guard | Metering |
|---|---|---|---|---|---|---|
| Case Sheet Voice/Chat Extract | `POST /api/scribe-chat` (`server.ts:1993`, `scribeChatTurn.ts`) | `gpt-4o-mini` (`fetch`) → `extractClinicalData`; Q&A branch calls `callClaudeSonnetOnly` | `25s` | `protectInternalClinicians` + `deidentifyText` | Intent router + `cleanExtractionOutput` | `scribe_chat` |
| Case Sheet Extract (Direct) | `POST /api/scribe-extract` (`server.ts:1899`, `voiceExtraction.ts`) | `gpt-4o-mini` → `claude-haiku-4-5-20251001` → retry Haiku → heuristic (`success: false`) | None on SDK call | `deidentifyText` | Pediatric cutoff (`age <= 16`) + vitals/drug sanitizers | `scribe_extract` |
| Voice Extract Clinical | `POST /api/voice/extract-clinical` (`extraction.routes.ts:24`, `extraction.ts`) | `extractFromTranscript` → `withFallback` (`claude-haiku-4-5-20251001` → `claude-sonnet-4-6`) → `parseHeuristicClinicalData` | Provider SDK default | `deidentifyText` | `cleanExtractionOutput`; `shouldChargeResponse` now exempts `isHeuristicFallback: true` | `voice_extract` |
| Voice Dictation Field | `POST /api/voice-dictation` (`server.ts:911`) | `gpt-4o-mini` → `claude-haiku-4-5-20251001` → HTTP 503 | None explicit | Partial field-level | `refineSymptomsText`, `refineEventsText`, SAMPLE processor | `voice_dictation` |
| Case Sheet HPI | `POST /api/case-sheet/hpi-from-case` (`hpi.routes.ts:25`, `caseSummaryHpi.ts`) | `gpt-4o-mini` → `claude-haiku-4-5-20251001` → template/null | Fetch default | `buildSafeCaseText` (`deidentifyText` per field) | `numbersAreFromCase` + `clinicalFactsProblem` | Free (`requireAuth`) |
| Document Scan (Case Sheet) | `POST /api/document-scan` (`server.ts:1055`) | `gemini-2.0-flash` | SDK default | **Phase 1B fixed**: `deidentifyText` + `validateOutboundPayloadNoPhi`; `patientName` removed from prompt/schema | JSON cleanup only | `vision_scan` |
| Scribe OCR Scan | `POST /api/scribe-ocr-scan` (`server.ts:3145`) | Sarvam OCR → `deidentifyText` → `gpt-4o-mini` → `claude-haiku-4-5-20251001` | `15s` on structuring | `deidentifyText` post-OCR | Structured referral mapping | `vision_scan` |
| ABG Interpretation | `POST /api/interpret-abg` (`server.ts:747`, `aiDiagnosis.ts:714`) | Deterministic rule engine (`deterministicAbgAnalysis`) | Sync | N/A | 100% deterministic clinical rules (Winters' formula, anion gap, VBG/unit warnings) | `interpret_abg` |
| Discharge Summary | `POST /api/ai-discharge` (`server.ts:1153`) | `claude-sonnet-4-6` → `gpt-4o` → `claude-sonnet-4-5-20250929` → `gpt-4o` → deterministic (`simulated: true`) | `45s` per attempt | `deidentifyText` | `stripDayMarkersDeep`, `sanitizeCourseNarrative`, `sanitizeDischargeMeds`, `validateNarrativeFacts` | `ai_discharge` |
| Handover Parse Structured | `POST /api/handover/parse-structured` (`extraction.routes.ts:55`, `handover.ts`) | Text: Claude Haiku 4.5 / Sonnet 4.6 (`>8k` chars) → Secondary Claude → `gemini-3.1-pro-preview` → heuristic; Image: gated by `imageApprovedForTransmission === true` | SDK default | `deidentifyText` + `validateOutboundPayloadNoPhi` + `imageApprovedForTransmission` gate | `shouldChargeResponse` exempts `extractionStatus: "failed"` | `handover_parse` |
| Handover Compile Sheet | `POST /api/handover/compile-sheet` (`server.ts:3435`) | `callClaudeSonnetOnly` (`claude-sonnet-4-6` → `4.5`) → 503 | `25s` | `toSafeHandoverAiInput` | `reverseEMREntries` + local clinician re-injection | `handover_compile` |
| Handover Chat / Refine | `POST /api/handover-chat` (`server.ts:1762`) | `callClaudeSonnetHandover` (`claude-sonnet-4-6`) → `GEMINI_PRO_MODEL` (`gemini-3.1-pro-preview`) | `25s` / SDK | **Phase 1B fixed**: bounded allowlist + single `deidentifyText` pass + `validateOutboundPayloadNoPhi` shared across Claude & Gemini Pro fallback | `handoverAiInput.ts` | `handover_chat` |
| MATE Interpret | `POST /api/mate/interpret` (`mate.routes.ts:111`) | `gpt-4o-mini` → `claude-sonnet-4-6` → static `LOW` fallback | `12s` per attempt | **Phase 1B fixed**: `sanitizeMateOutboundContext` + `validateOutboundPayloadNoPhi` (dropped `...ctx` / raw `runtimeContext` / raw `censusSummary`) | `sanitizeInterpretation` (`src/mate/mateInterpretationSanitizer.ts`) | None (`requireAuth`) |
| Clinical Q&A / Discuss / Rounds | `/api/case-discussion`, `/api/rounds-debrief`, `/api/clinical-decision-support`, `/api/em-reference` | **Sonnet-only** (`claude-sonnet-4-6` → `claude-sonnet-4-5-20250929`) | `25s–40s` | `deidentifyText` in callers / `callClaudeSonnetOnly` | `aiProviderFailover.ts`; strictly forbids Gemini/OpenAI | Route-specific |

---

## 2. Official Provider Documentation & Sandbox Account Capability Matrix

| Logical Model Name | Official API Model ID | Provider | Official API Parameter Contract | Sandbox Capability Status |
|---|---|---|---|---|
| **GPT-6 Luna** | `gpt-6-luna` | OpenAI | Responses API (`/v1/responses` with `max_output_tokens`, `text.format.json_schema`, `reasoning.effort`) & Chat Completions (`max_completion_tokens`). Pricing: `$0.10 / $0.50` per 1M tokens. | **API Key Unset** (`OPENAI_API_KEY` unset; live clinical runs **NOT RUN**). |
| **GPT-6.2 Sol** | `gpt-6.2-sol` | OpenAI | Responses API / Chat Completions (`max_output_tokens`, `text.format.json_schema`). Pricing: `$2.00 / $10.00` per 1M tokens. | **API Key Unset** (live clinical runs **NOT RUN**). |
| **GPT-6.3 Astra** | `gpt-6.3-astra` | OpenAI | Flagship reasoning (`reasoning.effort`); candidate policy requires `AI_ASTRA_BENCHMARK_APPROVED=true` or `ctx.benchmarkGateApproved`. Pricing: `$8.00 / $40.00` per 1M tokens. | **API Key Unset** (live clinical runs **NOT RUN**). |
| **Claude Haiku 5.5** | `claude-haiku-5-5` | Anthropic | **MUST OMIT `temperature`/`top_p`/`top_k` (400 if passed)**; uses `output_config: { effort, format: { type: "json_schema", schema } }`. Pricing: `$0.10 / $0.50` per 1M tokens. | **API Key Unset** (live clinical runs **NOT RUN**). |
| **Claude Sonnet 5.5** | `claude-sonnet-5-5` | Anthropic | **MUST OMIT `temperature`/`top_p`/`top_k` (400 if passed)**; uses `output_config`. Pricing: `$2.00 / $10.00` per 1M tokens. | **API Key Unset** (live clinical runs **NOT RUN**). |
| **Gemini Hydrogen** | `gemini-4-hydrogen` | Google | `@google/genai` `ai.interactions.create` (`store: false`, `response_format: { type: "text", mime_type: "application/json", schema }`, `generation_config.thinking_level` never `"minimal"`). Pricing: `$1.50 / $7.50` per 1M tokens. | **Non-PHI probe succeeded** (`status: "completed"`); **live clinical benchmark NOT RUN**. |
| **Gemini Neon** | `gemini-4-neon` | Google | `@google/genai` `ai.interactions.create`; candidate policy requires `GEMINI_NEON_QUOTA_CONFIRMED=true` or `ctx.geminiNeonQuotaConfirmed`. Pricing: `$3.00 / $15.00` per 1M tokens. | **Paid Tier Only** (429 Free Tier `limit: 0`; live clinical runs **NOT RUN**). |

---

## 3. Phase 1B Foundation Defect Closure Matrix (AI-01 through AI-17)

Every audited foundation defect (`AI-01`–`AI-17`) was reproduced with adversarial negative cases and paired positive controls in `verify_clinical_ai_adversarial.ts` (62/62 passed) and `verify_clinical_ai_benchmark.ts` (39/39 passed).

| Defect ID | Requirement Closed | Source File & Exact Line(s) | Adversarial & Positive Tests Executed | Observed Result |
|---|---|---|---|---|
| **AI-01** | Reject silently empty extraction / discharge / handover / MATE / HPI output when documented clinical facts exist. | `server/aiEngine/validators.ts:134` (`sourceHasDocumentedClinicalFacts`), `:1165` (Case Sheet), `:1260` (Discharge), `:1479`, `:1517` (Handover), `:1623` (MATE), `:1778` (HPI) | `AI-01a` empty Case Sheet, `AI-01b` empty Discharge, `AI-01c` empty Handover, `AI-01d` empty MATE, `AI-01e` positive control with populated facts (`verify_clinical_ai_adversarial.ts`) | **PASS** (empty outputs rejected; populated control accepted) |
| **AI-02** | Complete recursive runtime JSON Schema validation (nested types, arrays, required fields, enums, `additionalProperties`). | `server/aiEngine/schemas.ts:405` (`validateAgainstJsonSchema`), `server/aiEngine/validators.ts:1139`, `:1248`, `:1460`, `:1604` | `AI-02a` wrong nested vital type, `AI-02b` invalid MATE `intentType` enum, `AI-02c` invalid `demographics.ageUnit` enum (`verify_clinical_ai_adversarial.ts`) | **PASS** (all schema violations rejected at runtime) |
| **AI-03** | Bind every numeric vital/lab to its exact clinical parameter, unit, event, and source evidence (reject HR/RR swap and unit mismatch). | `server/aiEngine/validators.ts:152`–`490` (parameter-bound vitals/labs checks), `:1182`, `:1366` | `AI-03a` HR/RR exchange (`HR 112, RR 24` -> `HR 24, RR 112`), `AI-03b` SpO2/BP swap, `AI-03c` wrong lab binding, `AI-03d` positive correctly bound vitals+labs (`verify_clinical_ai_adversarial.ts`) | **PASS** (all swaps rejected; correctly bound positive passed) |
| **AI-04** | Reject unsupported administered medication, fabricated dose, or fabricated route. | `server/aiEngine/validators.ts:491`–`728`, `:1179` | `AI-04a` unmentioned drug, `AI-04b` wrong dose (`500mg` vs `1g`), `AI-04c` wrong route (`IV` vs `PO`), `AI-04d` positive exact drug+dose+route (`verify_clinical_ai_adversarial.ts`) | **PASS** (unsupported drug/dose/route rejected; exact match passed) |
| **AI-05** | Distinguish negated administration from genuine administration; preserve separate doses/routes/events (`"Morphine not given"` never satisfies `"given"`). | `server/aiEngine/validators.ts:491`–`728` (dose-scoped `classifyMedications` + `splitMedEventClauses` protecting `Tab.`/`Inj.`), `:1179` | `AI-05a` `"Morphine not given"` -> administered rejected, `AI-05b` `"Ceftriaxone ordered, not yet given"` -> administered rejected, `AI-05c` positive separate events `"Morphine 2 mg IV given at 10:00; Morphine 5 mg IV held"` (`verify_clinical_ai_adversarial.ts`) | **PASS** (negated/ordered rejected; dose-distinct positive passed) |
| **AI-06** | Never populate normal findings where examination was not documented; preserve documented normalcy scope and adult/pediatric rules. | `server/aiEngine/validators.ts:729`–`866`, `:1176`, `:1366` | `AI-06a` undocumented CVS/neuro marked `"Normal"`, `AI-06b` `"breathing normal"` leaking into CVS/psych, `AI-06c` positive documented `"Airway patent, breathing normal"` (`verify_clinical_ai_adversarial.ts`) | **PASS** (out-of-scope normalcies rejected; in-scope passed) |
| **AI-07** | Validate age value, age unit (`days`/`months`/`years`), and weight against source; preserve neonatal/infant ages; source-derived pediatric routing. | `server/aiEngine/validators.ts:867`–`1014` (`extractSourceAge`), `:1172`, `:1366` | `AI-07a` `5 days` collapsed to `5 years`, `AI-07b` `4 months` collapsed to `4 years`, `AI-07c` pediatric source (`10yo`) + model claiming `age: 35` to emit adult psych, `AI-07d` fabricated weight, `AI-07e` positive neonate `5 days, 3.2 kg` (`verify_clinical_ai_adversarial.ts`) | **PASS** (all age/unit/pediatric/weight violations rejected; neonate control passed) |
| **AI-08** | Discharge medications must originate exclusively from explicitly documented discharge prescriptions (including patients discharged home); reuses discharge med sanitization. | `server/aiEngine/validators.ts:1317`–`1365` (reuses `extractExplicitDischargeContext`, `isMedicationSupportedInContext`, `sanitizeSummaryDischargeMeds`) | `AI-08a` discharged home with ER-only IV meds fabricated as `dischargeMedications`, `AI-08b` admitted patient with `dischargeMedications`, `AI-08c` positive explicit `"Discharge Rx: Tab. Amoxicillin 500mg TDS x 5 days"` (`verify_clinical_ai_adversarial.ts`) | **PASS** (ER-only & admission discharge meds rejected; explicit Rx passed) |
| **AI-09** | MATE explicit Bed 4 requests must reject `BED=8` as well as wrong `CURRENT`; enforce workspace isolation, patient disambiguation, and Stage 0 write-target authorization. | `server/aiEngine/validators.ts:1595`–`1758` (reuses `validateAndBuildMateTask`, `isFocusAuthorized`, `resolveInterpretedPatient`, `shouldAskWhichPatient`) | `AI-09a` Bed 4 request -> `BED=8`, `AI-09b` Bed 4 request -> `CURRENT` (Bed 2), `AI-09c` cross-workspace target, `AI-09d` unanchored write without focus, `AI-09e` positive authorized Bed 4 -> `BED=4` (`verify_clinical_ai_adversarial.ts`) | **PASS** (all misbindings/cross-workspace/unanchored writes rejected; authorized Bed 4 passed) |
| **AI-10** | Multi-patient Handover extraction must not silently omit any eligible documented patient. | `server/aiEngine/validators.ts:1391` (`partitionHandoverSourceByPatient`), `:1555`–`1563` | `AI-10a` 3-patient source with only 2 returned, `AI-10b` positive all 3 patients present (`verify_clinical_ai_adversarial.ts`) | **PASS** (omitted patient rejected; complete 3-patient list passed) |
| **AI-11** | Validate each Handover patient's findings strictly against that patient's own isolated source record (no cross-patient leakage). | `server/aiEngine/validators.ts:1391`–`1554` | `AI-11a` Bed 1 STEMI/Troponin leaked into Bed 2 asthma patient, `AI-11b` positive isolated Bed 1 & Bed 2 facts (`verify_clinical_ai_adversarial.ts`) | **PASS** (cross-patient leakage rejected; isolated findings passed) |
| **AI-12** | Reject malformed Handover arrays/items (e.g., `patients` as string or primitive items) via strict runtime schema + structural checks. | `server/aiEngine/schemas.ts:405`, `server/aiEngine/validators.ts:1460`–`1475`, `:1510` | `AI-12a` `patients: "Bed 1..."` string, `AI-12b` `patients: ["Bed 1", 42]` primitives (`verify_clinical_ai_adversarial.ts`) | **PASS** (all malformed Handover payloads rejected) |
| **AI-13** | Never feed model-generated `diagnosisAtDischarge` (or any model output) as source evidence into `validateNarrativeFacts`; ground `diagnosisAtDischarge` in documented source. | `server/aiEngine/validators.ts:1268`–`1315` | `AI-13a` model fabricates `diagnosisAtDischarge: ["STEMI"]` + mentions `"STEMI"` in `hospitalCourse` on ankle-sprain source (`verify_clinical_ai_adversarial.ts`) | **PASS** (fabricated diagnosis rejected, never self-justified) |
| **AI-14** | Preserve allergies, explicit negative findings (`no focal deficit`, `FAST negative`, `no chest pain`), and unambiguously extractable material facts (weight, O2) — with source-backed corrections flagged `requiresClinicianReview: true` and non-billable. | `server/aiEngine/validators.ts:1015`–`1125`, `:1185`–`1235`; `server/aiEngine/engine.ts:448`–`460` | `AI-14a` omitted documented Penicillin allergy, `AI-14b` omitted explicit `"no focal deficit"`, `AI-14c` fabricated `"NKDA"`, `AI-14d` omitted weight/O2 triggers source-backed correction with `requiresClinicianReview: true` & `billing.chargeable: false` (`verify_clinical_ai_adversarial.ts`) | **PASS** (all omissions/fabrications caught; source-corrected drafts marked non-billable for review) |
| **AI-15** | Close all PHI leaks in engine context, outbound prompts (BOTH `systemPrompt` & `userPrompt`), error diagnostics, and legacy routes (`mate.routes.ts`, `extraction.routes.ts`, `extraction.ts`, `server.ts`). | `server/aiEngine/privacy.ts:63` (`validateOutboundPayloadNoPhi`), `:168`, `:258` (`sanitizeMateOutboundContext`), `:389` (`deidentifyCaseDataForPrompt`); `server/aiEngine/engine.ts:201`, `:207`, `:235`; `server/routes/mate.routes.ts:111`; `server/routes/extraction.routes.ts:61`, `:76`; `server/extraction.ts:3035`, `:3176`; `server.ts:1055`, `:1762` | `AI-15a` raw patient name/phone/Aadhaar in `systemPrompt` or `userPrompt` blocked, `AI-15b` unapproved image blocked, `AI-15c` MATE `sanitizeMateOutboundContext` strips PHI/arbitrary keys, `AI-15d` diagnostic sanitizer redacts secrets/PHI, `AI-15e` legacy route source verification (`verify_clinical_ai_adversarial.ts`) | **PASS** (all PHI vectors blocked; legacy route leaks closed) |
| **AI-16** | Durable transactional idempotent credit billing (`creditChargeIdempotency/{key}` + `users/{uid}` + `creditUsage/{key}`); never bill failed, heuristic, incomplete, or `requiresClinicianReview` drafts. | `server/aiEngine/billing.ts:44` (`buildBillingIdempotencyKey`), `:65` (`chargeCreditsIdempotently`); `server/services/creditMeter.ts:77` (`shouldChargeResponse`); `server/aiEngine/engine.ts:448` | `AI-16a` concurrent duplicate billing charges exactly once in transactional store, `AI-16b` heuristic/incomplete/`requiresClinicianReview` responses return `shouldChargeResponse === false` (`verify_clinical_ai_adversarial.ts`) + `verify_credit_metering.ts` (59/59) | **PASS** (single durable charge; zero charge on non-verified/fallback drafts) |
| **AI-17** | Prevent 2x usage double-counting when global `installAiUsageFetchHook` is active; log 0 usage records for `KEY_UNSET`, `POLICY_BLOCKED`, or `CIRCUIT_OPEN`. | `server/services/aiUsage.ts:62` (`runWithAiUsageTracking`), `markFetchHookLogged`; `server/aiEngine/engine.ts:342`, `:471` | `AI-17a` active fetch hook + `executeClinicalAiTask` logs exactly 1 usage record per actual vendor HTTP call, `AI-17b` `KEY_UNSET`/`POLICY_BLOCKED`/`CIRCUIT_OPEN` log 0 records (`verify_clinical_ai_adversarial.ts`) + `verify_ai_usage.ts` (26/26) | **PASS** (1 HTTP call = 1 usage record; 0 phantom logs) |

---

## 4. Part D — Agreed Candidate Model Matrix (`candidate_modernized`, Opt-In Only)

Production defaults remain **100% unchanged** (`getDefaultPolicyMode()` in `server/aiEngine/policies.ts:207` defaults to `"production_baseline"`).

| Task Group | Task IDs | Candidate Policy Cascade (`CANDIDATE_POLICIES`) | Hard Guards & Gates |
|---|---|---|---|
| **Standard Case Sheet / HPI / MATE** | `case_sheet_extract`, `hpi_from_case`, `mate_interpret`, `mate_clinical_extract` | `gpt-6-luna` → `claude-haiku-5-5` → `gemini-4-hydrogen` | `allowedProviders: ["openai", "anthropic", "google"]`; per-task schema & clinical validators |
| **Complex Case Sheet / Discharge / Handover Parse & Refine** | `case_sheet_extract_complex`, `discharge_summary`, `handover_parse`, `handover_refine` | `gpt-6.2-sol` → `claude-sonnet-5-5` → `gemini-4-neon` | **`gemini-4-hydrogen` strictly blocked** (`allowedModels` excludes Hydrogen); `gemini-4-neon` requires `GEMINI_NEON_QUOTA_CONFIRMED=true` or `ctx.geminiNeonQuotaConfirmed` |
| **Advanced Documentation** | `advanced_documentation` | `gpt-6.3-astra` → `claude-sonnet-5-5` → `gemini-4-neon` | `gpt-6.3-astra` requires `AI_ASTRA_BENCHMARK_APPROVED=true` or `ctx.benchmarkGateApproved`; `gemini-4-neon` requires quota confirmation; Hydrogen strictly blocked |
| **Clinical Q&A / ABG / Handover Compile** | `clinical_qa`, `abg_interpret`, `handover_compile` | `claude-sonnet-5-5` → `claude-sonnet-4-6` | **`sonnetOnly: true`**; OpenAI and Google strictly forbidden (`forbiddenProviders: ["openai", "google"]`) |
| **Deterministic No-AI Workflows** | `NO_AI_WORKFLOWS` (`server/aiEngine/policies.ts:34`) | None (deterministic code only) | `deterministic_mate_commands`, `registry_handover_compilation`, `handover_exports`, `handover_logging` |

---

## 5. Part E — Provider Adapter Hardening & Lossless Downstream Mappers

- **OpenAI Adapter (`server/aiEngine/adapters.ts:248`)**: Uses `/v1/responses` with `max_output_tokens` and `text.format: { type: "json_schema", strict: true, schema }` for `gpt-6-*` models (and Chat Completions with `max_completion_tokens` for legacy models); hard deadline racing via `createDeadlineContext` (`TIMEOUT` / `CANCELLED`), refusal/truncation/malformed detection.
- **Anthropic Adapter (`server/aiEngine/adapters.ts:419`)**: For Claude 5.5 (`claude-haiku-5-5`, `claude-sonnet-5-5`), strictly omits `temperature`, `top_p`, and `top_k` and sends `output_config: { effort, format: { type: "json_schema", schema } }`; verifies refusal (`stop_reason === "refusal"`) and truncation (`stop_reason === "max_tokens"`).
- **Google Adapter (`server/aiEngine/adapters.ts:540`)**: Uses `@google/genai` `ai.interactions.create` with `store: false`, `response_format: { type: "text", mime_type: "application/json", schema }`, `generation_config.thinking_level` (`thinkingLevelForGemini4` never emits `"minimal"`), reads both `output_text` and `outputs[]`, and tracks thought tokens.
- **Lossless Downstream Mappers (`server/aiEngine/mappers.ts:45`+)**:
  - `mapCaseSheetOutputToExtractionContract` — preserves all Case Sheet clinical fields, vitals, labs, medications, demographics (including neonatal/infant `ageUnit`), weight, O2 delivery, and clinical safety metadata.
  - `mapDischargeOutputToContract` — preserves structured discharge course, disposition, explicitly grounded discharge medications, and follow-up advice.
  - `mapHandoverOutputToContract` — preserves isolated per-patient rows, bed/IDs, vitals, pending items, and warnings.
  - `mapMateOutputToContract` — preserves `intentType`, `patientReference`, `payload`, `needsClarification`, and validated `mateTask` envelope (`caseId`, `workspaceType`).

---

## 6. Part F — Complete Executed Verification Results & Honest Boundaries

### A. Executed Automated Suites (17 Dec 2026)
1. **`npx tsx verify_clinical_ai_adversarial.ts`**: **62 passed, 0 failed** (AI-01–AI-17 negative + positive controls, Part D quota/benchmark/Sonnet/Hydrogen-block gates, real HTTP adapter mocks for OpenAI/Anthropic/Google, hard timeout & abort cancellation, active fetch-hook AI-17 single-log verification, and all 4 lossless contract mappers).
2. **`npx tsx verify_clinical_ai_benchmark.ts`**: **39 passed, 0 failed** (fault-injection, zero fan-out, SHA-256 prompt parity, clinical safety, billing receipts, `/interactions` usage hook, Part D policy alignment).
3. **Core Regression Suites (`20/20` executed & passed)**:
   - `verify_ai_usage.ts`: **26/26 passed**
   - `verify_credit_metering.ts`: **59/59 passed**
   - `verify_server_import_safety.ts`: **PASS**
   - `verify_casesheet_no_invented_values.ts`: **25/25 passed**
   - `verify_pediatric_drug_safety.ts`: **19/19 passed**
   - `verify_discharge_course_samples.ts`: **ALL PASS**
   - `verify_discharge_outcome_course.ts`: **ALL PASS**
   - `verify_discharge_preview_integrity.ts`: **20/20 passed**
   - `verify_mate_integration.ts`: **7/7 passed**
   - `verify_mate_modes.ts`: **ALL PASS**
   - `verify_mate_stage0_write_target.ts`: **46/46 passed**
   - `verify_mate_new_patient_with_open_case.ts`: **8/8 passed**
   - `verify_hpi_clinical_facts.ts`: **29/29 passed**
   - `verify_case_summary_hpi.ts`: **34/34 passed**
   - `verify_scribe_reasoning_and_ocr.ts`: **23/23 passed**
   - `verify_sanitizer_and_neutral_output.ts`: **6/6 passed**
   - `verify_thinking_modes_safety.ts`: **PASS**
   - `verify_expiry_refund_verified.ts`: **32/32 passed**
   - `verify_team_coverage_rule.ts`: **17/17 passed**
   - `verify_legal_deletion_legacy.ts`: **35/35 passed**
   - *(Note: `verify_mate_bed_binding.ts` does not exist in this repository; MATE bed-binding safeguards are covered by `verify_mate_stage0_write_target.ts`, `verify_mate_integration.ts`, `verify_mate_new_patient_with_open_case.ts`, and `verify_clinical_ai_adversarial.ts` AI-09.)*
4. **Handover Regression Suites (`13/13` passed under `TZ=Asia/Kolkata`)**: All `verify_handover_*.ts` suites passed (preserving all `R01–R25` and `H4-01–H4-11` safeguards) + unchanged `verify_whatsapp_share.ts` (**ALL PASS**).
5. **Static & Build Gates**:
   - `node guardAgainstGemini.js`: **PASSED (0 violations)**.
   - `npx tsc --noEmit -p .`: **PASSED (exit 0)**.
   - `compile_applet` & `lint_applet`: **Verified at turn completion**.

### B. Explicitly NOT RUN / Deferred to Phase 2
- **Live OpenAI (`gpt-6-luna`, `gpt-6.2-sol`, `gpt-6.3-astra`) clinical benchmarking**: **NOT RUN** (`OPENAI_API_KEY` unset in sandbox; mocked HTTP adapter tests verify wire protocol only, not live clinical accuracy).
- **Live Anthropic (`claude-haiku-5-5`, `claude-sonnet-5-5`) clinical benchmarking**: **NOT RUN** (`ANTHROPIC_API_KEY` unset in sandbox; mocked HTTP adapter tests verify wire protocol only, not live clinical accuracy).
- **Live Google (`gemini-4-hydrogen`, `gemini-4-neon`) clinical benchmarking**: **NOT RUN** (`gemini-4-neon` returns Free Tier 429 `limit: 0`; `gemini-4-hydrogen` only completed a non-PHI smoke probe, not a clinician-scored clinical benchmark).
- **Production route wiring & `candidate_modernized` activation**: **NOT PERFORMED** (production defaults remain `production_baseline`; no production clinical route switched yet; no production deployment performed).

---

## 7. Phase 1C Corrective Audit (17 Dec 2026 — Starting from Commit `79f0016`)

**Release Status**: **HOLD** — `production_baseline` remains the locked active default (`getDefaultPolicyMode()`), `candidate_modernized` is NOT activated, `gpt-6.3-astra` is NOT activated, no production clinical routes were switched to the candidate engine, and no production deployment was performed.

### A. Phase 1C Defect Closure Matrix (`AI-10`/`AI-11` Hardening + `AI-18–AI-21` + Section 6)

*(All prior `AI-01–AI-17` audit records above are preserved unchanged; Phase 1C records are appended below.)*

| ID | Defect Summary | Root Cause on `79f0016` | Fix Location (File & Line) | Regression Test (`verify_clinical_ai_phase1c.ts`) | Baseline (`79f0016`) → Post-Fix Result | Remaining Runtime Limitations |
|---|---|---|---|---|---|---|
| **AI-10 / AI-11** | Handover patient isolation & completeness failures across continuous transcripts, multi-zone beds, duplicate/conflicting identities, single-patient mismatches, and free-text cross-patient narrative leaks | `partitionHandoverSourceByPatient` only split on newline/colon patterns, stripped zone prefixes (`Bed 1` collided with `Resus 1`), did not reject duplicate outputs or `id`+`bedNo` conflicts, skipped single-patient identity checks, and did not isolate free-text narratives | `server/aiEngine/validators.ts:1548–2020`, `server/aiEngine/types.ts:95`, `server/aiEngine/engine.ts:271,400,518` | `AI-10/11-1a` through `AI-10/11-pos2` (11 assertions: continuous voice transcript, `Bed No. 1` / `Bed #2` / `Bed 3A` / `Resus 1` / `Bay 2` / `Cubicle 4`, zone non-collision, duplicate rejection, `caseId`+`bedNo` conflict rejection, single-patient bed mismatch, Bed 2 STEMI leaking into Bed 1 narrative, ambiguous boundary clinician clarification, plus positive controls) | **FAIL** on `79f0016` → **PASS (11/11)** post-fix | Heuristic narrative leakage matching relies on clinical anchor tokens; live multi-patient voice dictation accuracy across real LLMs is **NOT RUN**. |
| **AI-18** | Partially correct extraction (`"Fever. HR 110. BP 90/60. RR 24."` omitting all vitals) passed validation as `verified_ai_success` and billable | Validator checked only empty-output (`AI-01`) and hallucinated/swapped facts, not source-to-output completeness across documented domains | `server/aiEngine/validators.ts:1270–1530`, `server/aiEngine/engine.ts:432,518` | `AI-18-1a` through `AI-18-8` + `AI-18-pos1` (10 assertions: exact vitals omission reproduction, engine non-billable `incomplete_clinician_review`, sparse positive control, symptom duration, positive exam finding `wheeze`, vitals observation time `10:15`, lab result + pending investigation, med dose/route/time, procedure + complication, diagnosis/differential/uncertainty + plan/disposition) | **FAIL** on `79f0016` → **PASS (10/10)** post-fix | Regex-based completeness checks cover explicit documented clinical cues; nuanced clinical synonyms require live clinician benchmark scoring (**NOT RUN**). |
| **AI-19** | `server/aiEngine/mappers.ts` used `< 18` instead of locked `0–16` pediatric / `17+` adult cutoff, treated any `months` unit (even `216 months` = `18y`) as pediatric, turned unknown age into adult (`false`), and let `context.isPediatric` or conflicting AI age override established demographics | Hardcoded ad-hoc age check in `mapCaseSheetOutputToExtractionContract` instead of reusing ErMate's `isPediatricPatient`, `getPediatricAgeBand`, `formatAge`, `getAgeStage`, and `matePediatricRoute` | `server/aiEngine/mappers.ts:227–370`, `server/aiEngine/validators.ts:810–915`, `server/aiEngine/types.ts:102`, `server/aiEngine/privacy.ts:150–174` | `AI-19-1` through `AI-19-9` (9 assertions: neonate 5d, infant 6mo, 16y pediatric, 17y adult, 18y adult, 216mo adult, unknown age stays `null` + `requiresAgeConfirmation: true`, conflicting AI age 12 / `isPediatric=true` blocked vs established 17y adult, conflicting AI age 28 / `isPediatric=false` blocked vs established 10y pediatric) | **FAIL** on `79f0016` → **PASS (9/9)** post-fix | Live browser Case Sheet pediatric/adult UI routing confirmation is **NOT RUN**. |
| **AI-20** | Lossy downstream contracts dropped HPI, differentials, procedures, disposition, structured imaging (stringified to `"[object Object]"`), discharge demographics/vitals/structured labs, handover stable IDs/triage/string-form vitals/investigations/pending/canonical export, and MATE Stage 0 write authorization & held updates | Simplified Phase 1B mappers dropped fields and called `String(obj)` on structured arrays; Handover mapper did not produce canonical `HandoverTableRow`; MATE mapper bypassed Stage 0 gate & disambiguator | `server/aiEngine/mappers.ts:37–150, 372–950`, `server/aiEngine/schemas.ts` | `AI-20-1`, `AI-20-2`, `AI-20-3a`, `AI-20-3b`, `AI-20-4` (5 end-to-end fixture assertions verifying zero `"[object Object]"`, full Case Sheet/Discharge/Handover/MATE retention, canonical `HandoverTableRow` → `formatHandoverPlainText`, and MATE Stage 0 + held updates) | **FAIL** on `79f0016` → **PASS (5/5)** post-fix | Production routes are not yet switched to these mappers; live end-to-end UI rendering of mapped drafts is **NOT RUN**. |
| **AI-21** | Handover Quick Paste had no clinician image approval workflow: server silently dropped unapproved images when text was present, accepted a bare client boolean without attestation, and UI cleared user input immediately on send and fabricated fallback cards on rejection | `extraction.routes.ts` fell through on `hasImage && hasText` without approval and trusted bare boolean; `HandoverView.tsx` lacked approval modal, SHA-256 attestation, rejection banner, and input retention | `server/routes/extraction.routes.ts:21–182, 224–250`, `src/utils/handoverImageApproval.ts:1–252`, `src/components/HandoverView.tsx:39, 956, 2077–2155, 4578–4755` | `AI-21-1` through `AI-21-13` (13 assertions: image-only block, combined image+text block without dropping image, bare boolean rejection, SHA-256 mismatch rejection, valid attestation allow, text-only allow, UI modal & banner source wiring, client state machine transitions for text-only, image-only + cancel retention, combined rejection retention, retry with SHA-256 attestation, safe text-only switch) | **FAIL** on `79f0016` → **PASS (13/13)** post-fix | Clinician attestation relies on manual visual inspection (automated image OCR PHI detection is not performed); live browser interaction & actual Gemini Vision OCR call are **NOT RUN**. |
| **Sec 6 (Billing Scope & Server Model Gates)** | `chargeCreditsIdempotently` trusted `receipt.idempotencyKey` and did not verify receipt `(uid, workspaceId, taskId, requestId)` against authenticated request; `isGeminiNeonQuotaConfirmed` and `isAstraBenchmarkApproved` honored client/request context flags | `billing.ts:74` preferred caller-supplied receipt key; `policies.ts:523–529` and `privacy.ts:169–170` accepted `ctx.geminiNeonQuotaConfirmed` / `ctx.benchmarkGateApproved` | `server/aiEngine/billing.ts:34–125`, `server/aiEngine/policies.ts:523–534`, `server/aiEngine/privacy.ts:166–168` | `Sec6-1a` through `Sec6-2d` (7 assertions: context flag spoof blocked for Neon & Astra, server env vars unlock gates, cross-user & cross-workspace receipt rejected as `scope_mismatch`, mocked Firestore transaction retry commits single debit `100→98`, repeated scoped request returns `duplicate=true` with `0` debit) | **FAIL** on `79f0016` → **PASS (7/7)** post-fix | Transaction retries verified with an **in-memory mocked Firestore transaction runner** only; real Firebase Emulator & production Firestore contention tests are **NOT RUN**. |

*(Note on test tightening: 3 existing test setups in `verify_clinical_ai_benchmark.ts:355` and `verify_clinical_ai_adversarial.ts:921–975` previously passed `context: { geminiNeonQuotaConfirmed: true }` / `{ benchmarkGateApproved: true }`. Those 3 setups were tightened to toggle `process.env.GEMINI_NEON_QUOTA_CONFIRMED` / `process.env.AI_ASTRA_BENCHMARK_APPROVED` in `try/finally` while explicitly asserting that client context flags are blocked.)*

### B. Baseline Red → Post-Fix Green Proof & Verification Breakdown (17 Dec 2026)

1. **Baseline Red Proof (Executed on unmodified `79f0016` BEFORE Phase 1C edits)**:
   - `npx tsx verify_clinical_ai_phase1c.ts` → **4 passed, 40 failed** (reproduced all AI-10/11, AI-18, AI-19, AI-20, AI-21, billing scope, and context-gate bypass defects).
2. **Post-Fix Mocked & Unit/Contract Execution (Executed AFTER Phase 1C edits)**:
   - `npx tsx verify_clinical_ai_phase1c.ts`: **55 passed, 0 failed**
   - `npx tsx verify_clinical_ai_benchmark.ts`: **39 passed, 0 failed**
   - `npx tsx verify_clinical_ai_adversarial.ts`: **62 passed, 0 failed**
   - Broad regression sweep (`TZ=Asia/Kolkata`, 52 suites total across `verify_casesheet_*.ts`, `verify_discharge_*.ts`, `verify_mate_*.ts`, `verify_scribe_*.ts`, `verify_handover_*.ts`, `verify_whatsapp_share.ts`, `verify_credit_metering.ts`, `verify_ai_usage.ts`, `verify_pediatric_drug_safety.ts`, `verify_server_import_safety.ts`):
     - **50/52 PASSED**, including **13/13** `verify_handover_*.ts`, `verify_whatsapp_share.ts`, `verify_credit_metering.ts` (59/59), `verify_ai_usage.ts` (26/26), `verify_pediatric_drug_safety.ts` (19/19), `verify_server_import_safety.ts`, all `verify_casesheet_*.ts`, all `verify_scribe_*.ts`, **18/19** `verify_mate_*.ts`, and **6/7** `verify_discharge_*.ts`.
     - **2 pre-existing unrelated failures in untouched files** (reported transparently, untouched):
       - `verify_discharge_capture.ts`: 2 legacy formatting assertions (`summary prints RR`, `summary prints GCS`) in untouched `src/utils/dischargeSummaryFormat.ts`.
       - `verify_mate_cross_platform_parity.ts`: 1 legacy version pin assertion (`'3.3.0' !== '3.0.4'`) in untouched `src/data/changelog.ts`.
3. **Source Inspection & Build Verification (Executed)**:
   - `node guardAgainstGemini.js`: **PASSED (0 violations)**.
   - `npx tsc --noEmit -p .`: **PASSED (exit 0)**.
   - `npm run build` (`guardAgainstGemini.js && vite build && esbuild server.ts --bundle --platform=node --format=cjs --packages=external --sourcemap --outfile=dist/server.cjs`): **PASSED (exit 0, `dist/server.cjs` 1.1mb)**.
   - `compile_applet` & `lint_applet`: **Co-executed at turn completion**.
4. **Explicitly NOT RUN (Do Not Misrepresent as Verified)**:
   - **Real External AI API Clinical Execution** (OpenAI `gpt-6-*`, Anthropic `claude-*-5-5`, Google `gemini-4-hydrogen` / `gemini-4-neon`, Gemini Vision OCR): **NOT RUN**.
   - **Real Firebase Emulator / Live Firestore Transaction Contention**: **NOT RUN** (only mocked transaction retries were executed).
   - **Live Browser Execution** (Handover Quick Paste image modal interaction, print/PDF/Word export artifact inspection, cross-account browser sessions): **NOT RUN**.
   - **Production Route Cutover / `candidate_modernized` Activation / Deployment**: **NOT PERFORMED** (Release Status: **HOLD**).

---

## 8. Phase 1C Residual Defect Closure (17 Dec 2026 — Starting from Commit `14b775f`)

**Release Status**: **HOLD** — `production_baseline` remains the locked active default (`getDefaultPolicyMode()`), `candidate_modernized` is NOT activated, no production model defaults changed, and no deployment was performed.

### A. Residual Defect Closure Matrix (`AI-11`/`AI-18`, `AI-20`, `AI-21`)

*(All prior `AI-01–AI-21` audit numbering is preserved unchanged.)*

| ID | Residual Defect Summary | Root Cause on `14b775f` | Fix Location (File & Line) | Regression Test (`verify_clinical_ai_phase1c_residuals.ts`) | Baseline (`14b775f`) → Post-Fix Result | Remaining Runtime Limitations |
|---|---|---|---|---|---|---|
| **AI-11 / AI-18** | Numerical values transferred between patients inside narrative fields (`Bed 1: Lactate 2.1 / Bed 2: Lactate 6.2` swapped in summary; `Bed 1: HR 70 / Bed 2: HR 140` swapped in summary; BP leaked in ABCDE; serial Lactate timestamps swapped in narrative) passed validation; per-patient Handover completeness omitted (`Bed 1: Fever. HR 140. Lactate 6.2.` → `summary: Fever.`) passed as billable `verified_ai_success`; equivalent units/formatting (`gm/dL`↔`g/dL`, `18,400`↔`18400`, `2.10`↔`2.1`) failed lab span unit check | `checkParameterBoundVitalsAndLabs` only checked structured vital/lab fields (not narrative vitals/labs), compared only the first unit in a multi-lab clause, and did not normalize comma-formatted integers or `gm/dL`↔`g/dL`; `validateHandoverOutput` did not run `checkClinicalExtractionCompleteness` per patient | `server/aiEngine/validators.ts:164–172, 228–275, 305–560, 1154–1440, 2138–2285` | `Res1-TestA`, `Res1-TestB`, `Res1-TestC`, `Res1-TestC-Engine`, `Res1-1d`, `Res1-1e`, `Res1-Pos1`, `Res1-Pos2`, `Res1-Pos3` (9 assertions: exact Tests A/B/C, non-billable `incomplete_clinician_review` engine gate, ABCDE cross-patient BP leak, serial narrative timestamp swap, plus matched multi-patient, serial, and equivalent unit/format positive controls) | **FAIL (6 failed)** on `14b775f` → **PASS (9/9)** post-fix | Narrative numerical checks cover documented clinical vital/lab patterns; live multi-patient LLM extraction accuracy is **NOT RUN**. |
| **AI-20** | Handover export mapper silently dropped `investigation.result` (`"Right lower zone opacity"`), medication schema alias `name` dose/route/frequency/time, procedure `performer` & plural `complications`, vitals `painScore` in `Latest Vitals`, single timed `vitalsHistory` (`length === 1`), and `infusions` (`startTime`/`stopTime`/`status`) from actual exported text (`formatHandoverPlainText`) | `formatClinicalItemSafe` only checked `drugName`/`drug` (not `name`) for meds, ignored `obj.result`, `obj.performer`, `obj.complications`, and infusion objects; `formatVitalsObjectToLine` omitted `painScore`; `toCanonicalHandoverTableRow` required `p.vitalsHistory.length > 1` | `server/aiEngine/mappers.ts:31–285, 645–795`, `server/aiEngine/schemas.ts:65–78, 358–367` | `Res2-0` through `Res2-6` (7 assertions verified strictly against **actual `formatHandoverPlainText(mapped.canonicalRows)` output**: zero `"[object Object]"`, CXR result + Lactate value/unit/flag/ref/times, medication `name`+`drugName` & given/held/ordered/planned partitioning, procedure time/performer/complications, `Latest Vitals` `Pain 8`, single timed `vitalsHistory` `09:45 HR 118`, infusion start/stop/status + stable identity/revision) | **FAIL (5 failed)** on `14b775f` → **PASS (7/7)** post-fix | Reuses `formatStructuredInvestigationResult` & `investigationLine` from `src/utils/handoverModel.ts`; live browser PDF/Word visual layout inspection is **NOT RUN**. |
| **AI-21** | When an approved clinical image failed during `/api/handover/parse-structured` (provider error or timeout), server silently fell through to `extractHandoverData(rawText)` and returned `200 OK`; UI `catch` block fabricated a fallback Handover card when an image was attached | `extraction.routes.ts` caught image vision errors and continued straight to text extraction; `HandoverView.tsx` only intercepted 403/422 blocks, allowing 5xx/network image failures to trigger fallback card synthesis | `server/routes/extraction.routes.ts:219–385`, `src/components/HandoverView.tsx:969–977, 2094–2305, 4624–4700` | `Res3-0` through `Res3-6` (7 assertions executed via the **actual exported route handler** `createHandoverParseStructuredHandler` with mocked providers: combined image+text rejection → `502 IMAGE_PROCESSING_FAILED` / 0 text calls / 0 credits charged; combined timeout → `504 IMAGE_PROCESSING_TIMEOUT` / 0 text calls / 0 credits; image-only failure → `canContinueTextOnly=false`; retry succeeds `200 imageProcessed=true`; explicit text-only continuation → `200 imageProcessed=false` + `imageSkippedNotice`; UI source check) | **FAIL (2 failed + 5 skipped)** on `14b775f` → **PASS (7/7)** post-fix | Executed via mocked vision/text providers through the actual Express handler; live Gemini Vision API call & live browser modal clicks are **NOT RUN**. |

### B. Baseline Red → Post-Fix Green Proof & Full Verification Results (17 Dec 2026)

1. **Baseline Red Proof (Executed on unmodified `14b775f` BEFORE fixes)**:
   - `npx tsx verify_clinical_ai_phase1c_residuals.ts` → **4 passed, 14 failed** (reproduced `Res1-TestA`, `Res1-TestB`, `Res1-TestC`, `Res1-TestC-Engine`, `Res1-1d`, `Res1-1e`, `Res1-Pos3`, `Res2-1`, `Res2-2`, `Res2-3`, `Res2-5`, `Res2-6`, `Res3-0`, `Res3-6`; `Res2-4` was also tightened to assert `Latest Vitals` / `row0.vitals` directly without summary text).
2. **Post-Fix Verification Suites (`TZ=Asia/Kolkata`)**:
   - `verify_clinical_ai_phase1c_residuals.ts`: **23 passed, 0 failed**
   - `verify_clinical_ai_phase1c.ts`: **55 passed, 0 failed**
   - `verify_clinical_ai_benchmark.ts`: **39 passed, 0 failed**
   - `verify_clinical_ai_adversarial.ts`: **62 passed, 0 failed**
   - Core clinical & Handover regression sweep (`TZ=Asia/Kolkata`):
     - **13/13** `verify_handover_*.ts` suites PASSED (zero regression of `R01–R25` or `H4-01–H4-11`)
     - `verify_whatsapp_share.ts`, `verify_credit_metering.ts`, `verify_ai_usage.ts`, `verify_expiry_refund_verified.ts`, `verify_legal_deletion_legacy.ts`, `verify_team_coverage_rule.ts`, `verify_pediatric_drug_safety.ts`, `verify_server_import_safety.ts`, all `verify_casesheet_*.ts`, all `verify_scribe_*.ts`, **18/19** `verify_mate_*.ts`, **6/7** `verify_discharge_*.ts`: **ALL PASSED** (**50/52** across the 52-suite core sweep; full repository sweep of all 149 `verify_*.ts` files ran with **132 passed** and **17 pre-existing unrelated failures** in untouched legacy UI/dashboard/team/logbook/discharge-capture/cross-platform suites, including the 2 previously documented legacy failures `verify_discharge_capture.ts` and `verify_mate_cross_platform_parity.ts`).
3. **Static & Build Verification**:
   - `node guardAgainstGemini.js`: **PASSED (0 violations)**
   - `npx tsc --noEmit -p .`: **PASSED (exit 0)**
   - `npm run build` (Vite frontend + `dist/server.cjs` 1.1mb): **PASSED (exit 0)**
   - `compile_applet` & `lint_applet`: **Co-executed at turn completion**
4. **Explicitly NOT RUN**:
   - Live OpenAI / Anthropic / Google / Gemini Vision API calls: **NOT RUN**
   - Real Firebase Emulator / multi-device Firestore concurrency: **NOT RUN**
   - Live browser click-through / physical printing / exported PDF/Word visual inspection: **NOT RUN**
   - Production cutover / `candidate_modernized` activation / deployment: **NOT PERFORMED (HOLD)**

---

## 9. Phase 2 Clinical AI Engine Integration (18 Dec 2026 — Starting from Commit `eb135c3`)

**Release Status**: **HOLD** — `production_baseline` remains active by default (`getDefaultPolicyMode()`), all Phase 2 section gates (`AI_ENGINE_*_ENABLED`) default to `false`, benchmark-gated `gpt-6.3-astra` remains blocked (`AI_ASTRA_BENCHMARK_APPROVED` unset), and no deployment was performed.

### A. Step 1 Route Usage Resolution & Duplicate Cleanup

| Workflow | Endpoint | Authoritative Active Handler | Duplicate / Legacy Handler Disposition | Server Feature Gate Env Var (Default `false`) | Metering / Billing Coordination |
|---|---|---|---|---|---|
| **Case Sheet** | `POST /api/scribe-extract` | `server.ts` → `createScribeExtractHandler` (`server/routes/phase2Handlers.ts`) | None | `AI_ENGINE_CASE_SHEET_ENABLED` | `meterCredits('scribe_extract')` + `executeMeteredClinicalTask` (`chargeCreditsIdempotently`, `res.locals.aiEngineBillingHandled = true`) |
| **Case Sheet** | `POST /api/voice/extract-clinical` | `server/routes/extraction.routes.ts` → `createVoiceExtractClinicalHandler` | None | `AI_ENGINE_CASE_SHEET_ENABLED` | `meterCredits('voice_extract')` + `executeMeteredClinicalTask` |
| **Case Sheet** | `POST /api/voice-dictation` | `server.ts` → `createVoiceDictationHandler` (`server/routes/phase2Handlers.ts`) | Preserves server-side `users/{uid}.aiCredits` lookup when disabled | `AI_ENGINE_CASE_SHEET_ENABLED` | `meterCredits('voice_dictation')` + `executeMeteredClinicalTask` |
| **Case Sheet** | `POST /api/case-sheet/hpi-from-case` | `server/routes/hpi.routes.ts` → `createHpiFromCaseHandler` | None | `AI_ENGINE_CASE_SHEET_ENABLED` | Free (`requireAuth`, not credit-metered) |
| **Case Sheet / Q&A** | `POST /api/scribe-chat` | `server.ts` → `createScribeChatHandler` (`server/routes/phase2Handlers.ts`) | Preserves `processScribeChatTurn` + strict Sonnet-only `clinical_qa` | `AI_ENGINE_CASE_SHEET_ENABLED` | Single `scribe_chat` idempotent deduction via `chargeCreditsIdempotently` |
| **Discharge Summary** | `POST /api/ai-discharge` | `server.ts` → `createAiDischargeHandler` (`server/routes/phase2Handlers.ts`) | Preserves arrival vs discharge vitals + explicit outpatient `dischargeMedications` grounding | `AI_ENGINE_DISCHARGE_ENABLED` | `meterCredits('ai_discharge')` + `executeMeteredClinicalTask` |
| **Discharge Summary** | `POST /api/discharge-summary` | `server/routes/extraction.routes.ts` → `createDischargeSummaryHandler` | Legacy plain-text summary preserved behind flag | `AI_ENGINE_DISCHARGE_ENABLED` | `meterCredits('discharge_summary')` + `executeMeteredClinicalTask` |
| **Discharge Summary** | `POST /api/discharge-summary/generate` | `server/routes/extraction.routes.ts` → `createDischargeSummaryGenerateHandler` | Direct EMR paste handler; no silent heuristic draft on candidate failure | `AI_ENGINE_DISCHARGE_ENABLED` | `meterCredits('discharge_summary')` + `executeMeteredClinicalTask` |
| **Handover** | `POST /api/handover/parse-structured` | `server/routes/extraction.routes.ts` → `createHandoverParseStructuredHandler` | **Shadowed duplicate** in `server.ts:3221` explicitly returns `410 DUPLICATE_ROUTE_SHADOWED`; `server/handover.routes.ts` remains unmounted dead code | `AI_ENGINE_HANDOVER_ENABLED` | `meterCredits('handover_parse')` + `executeMeteredClinicalTask`; AI-21 image approval & explicit `502`/`504` preserved |
| **Handover** | `POST /api/handover-chat` | `server.ts` → `createHandoverChatHandler` (`server/routes/phase2Handlers.ts`) | None | `AI_ENGINE_HANDOVER_ENABLED` | `meterCredits('handover_chat')` + `executeMeteredClinicalTask` |
| **Handover** | `POST /api/handover/compile-sheet` | `server.ts` → `createHandoverCompileSheetHandler` (`server/routes/phase2Handlers.ts`) | Strict Sonnet-only (`handover_compile`); re-injects local identity via `getOriginalHandoverIdentity` | `AI_ENGINE_HANDOVER_ENABLED` | `meterCredits('handover_compile')` + `executeMeteredClinicalTask` |
| **MATE** | `POST /api/mate/interpret` | `server/routes/mate.routes.ts` → `createMateInterpretHandler` | Preserves zero `meterCredits` middleware in `mate.routes.ts`; holds clinical writes on Stage 0 / AI-09 clarification | `AI_ENGINE_MATE_ENABLED` | Intentionally unmetered (`requireAuth` only) |

### B. Feature Gates, Billing Coordination & Rollback Guarantees

1. **Server-Controlled Feature Gates (`server/aiEngine/featureGates.ts`)**:
   - `AI_ENGINE_CASE_SHEET_ENABLED`, `AI_ENGINE_DISCHARGE_ENABLED`, `AI_ENGINE_HANDOVER_ENABLED`, `AI_ENGINE_MATE_ENABLED` all default to `false`.
   - `stripClientGateOverrides` strips `mode`, `policyMode`, `model`, `modelLadder`, `overrideModelLadder`, `featureGate`, `useCandidateEngine`, `engineEnabled`, `benchmarkGateApproved`, `geminiNeonQuotaConfirmed`, `astraPrimary`, and `aiCredits` from request payloads.
   - `gpt-6.3-astra` candidate primary support is added to `allowedModels` of `CANDIDATE_POLICIES` for `case_sheet_extract_complex`, `discharge_summary`, `handover_parse`, and `handover_refine` in `server/aiEngine/policies.ts`, remaining `POLICY_BLOCKED` unless `AI_ASTRA_BENCHMARK_APPROVED=true` AND `AI_ASTRA_PRIMARY_TASKS` lists the eligible task (never allowed for `clinical_qa` or `handover_compile`).
2. **Billing & Workspace Boundary (`server/aiEngine/routeBilling.ts`, `server/services/creditMeter.ts`, `server/aiEngine/billing.ts`)**:
   - `executeMeteredClinicalTask` sets `res.locals.aiEngineBillingHandled = true` so Express `meterCredits`'s `res.on("finish")` hook skips legacy `deductCredits`, preventing double deductions.
   - `chargeCreditsIdempotently` charges at most once per `(uid, workspaceId, taskId, requestId)` on `verified_ai_success` + `billing.chargeable === true`, charging **0 credits** on team/hospital exemptions (`creditCheckStatus === "free"`), cross-workspace 403 blocks, validation 422 rejections, source-corrected drafts, or provider failures.
   - `meterCredits` safely initializes `res.locals` when invoked with minimal mock `EventEmitter` response objects.
3. **Downstream Mapper Fixes (`server/aiEngine/mappers.ts`, `server/routes/mate.routes.ts`)**:
   - `mapCaseSheetOutputToExtractionContract` reads demographics from `src.demographics` with lossless fallback to top-level `age`/`ageUnit`/`sex`/`weightKg` fields.
   - `mapMateOutputToContract` & `createMateInterpretHandler` block `NO_REFERENCE` writes when occupied `censusCases` exist (unless `focusAuthorized` or `explicitNewCase`), and populate `heldUpdate` + `writeAuthorization.authorized = false` on AI-09/Stage 0 clarification.
4. **Immediate Rollback**:
   - Resetting any `AI_ENGINE_*_ENABLED` environment variable to `false` (or unsetting it) immediately reverts that workflow's routes to their exact baseline implementations with zero code deployment or schema migration.
5. **Non-AI Workflows Untouched**:
   - `NO_AI_WORKFLOWS` (`deterministic_mate_commands`, `registry_handover_compilation`, `handover_exports`, `handover_logging`) remain 100% deterministic with zero LLM calls.

### C. Phase 2 Verification Results (`TZ=Asia/Kolkata`)

1. **New Phase 2 Integration Suite (`verify_clinical_ai_phase2_integration.ts`)**: **14 passed, 0 failed** (`P2-01`–`P2-14` covering disabled flags, client override stripping, Case Sheet, Discharge Summary, Handover multi-patient + AI-21 + Sonnet-only compile, MATE Stage 0 + workspace isolation, Astra benchmark gate, concurrent idempotency, team exemption, rollback, and `NO_AI_WORKFLOWS`, executed via mocked provider adapters & transactional mock Firestore).
2. **Existing Foundation & Handover Suites**:
   - `verify_clinical_ai_phase1c_residuals.ts`: **23 passed, 0 failed**
   - `verify_clinical_ai_phase1c.ts`: **55 passed, 0 failed**
   - `verify_clinical_ai_benchmark.ts`: **39 passed, 0 failed**
   - `verify_clinical_ai_adversarial.ts`: **62 passed, 0 failed**
   - All **13/13** `verify_handover_*.ts` suites + `verify_whatsapp_share.ts`: **14/14 PASSED**
   - Core Case Sheet / Discharge / MATE / Credit / Security / Extraction sweep: **47/49 PASSED** (same 2 pre-existing unrelated legacy failures in untouched `verify_discharge_capture.ts` and `verify_mate_cross_platform_parity.ts`).
3. **Static & Build Checks**:
   - `node guardAgainstGemini.js`: **PASSED (0 violations)**
   - `npx tsc --noEmit -p .`: **PASSED (exit 0)**
   - `npm run build` (`vite build` + `esbuild` `dist/server.cjs` 1.4mb): **PASSED (exit 0)**
   - `compile_applet` & `lint_applet`: **Co-executed at turn completion**
4. **Explicitly NOT RUN**:
   - Live OpenAI / Anthropic / Google / Gemini Vision API calls: **NOT RUN**
   - Real Firebase Emulator / live Firestore contention: **NOT RUN**
   - Live browser UI click-through & physical print/export visual inspection: **NOT RUN**
   - Production `AI_ENGINE_*_ENABLED=true` activation or Cloud Run / Firebase deployment: **NOT PERFORMED (HOLD)**

---

## 10. Phase 2 Residual Defects Closure (`042ea81` → P2-01 through P2-06)

- **P2-01 (`server/routes/phase2Handlers.ts`)**: `classifyPrimarySurveyDomainStatus` & `normalizePrimarySurveyField` prevent arbitrary text from defaulting to `"Normal"`; abnormal wins on mixed findings, ambiguous or undocumented domains remain `""`, and both `/api/scribe-extract` and `/api/voice-dictation` expose accurate statuses.
- **P2-02 (`server/routes/phase2Handlers.ts`, `server/aiEngine/validators.ts`, `server/aiEngine/mappers.ts`, `src/utils/handoverModel.ts`)**: Preserved pediatric age units (`days`/`weeks`/`months`/`years`), `resolveLockedPediatricRouting`, resulted vs pending investigations (`Pending / Ordered Investigations:` without inventing `"Done"`), held/cancelled/not-given/ordered/conflicting medication exclusion from `"ER Treatments Given:"`, `Latest Vitals` string serialization, procedure/infusion metadata, and clearer medication contradiction evidence text when a held/negated status conflicts with a clock time without an instruction clause.
- **P2-03 (`src/utils/handoverMultiPatientIntake.ts`, `src/components/HandoverView.tsx`)**: N-patient Quick Paste extraction populates N cards + N isolated canonical `HandoverTableRow`s (`caseCount: N`), surfaces `imageSkippedNotice` on explicit text-only continuation, preserves composer input on failure, and never fabricates fallback cards.
- **P2-04 (`src/utils/operationId.ts`, `server/aiEngine/billing.ts`, `server/aiEngine/routeBilling.ts`, `server/services/creditMeter.ts`, `server/aiEngine/types.ts`, `server/routes/phase2Handlers.ts`, `server/routes/extraction.routes.ts`, 7 frontend callers)**: End-to-end CSPRNG `X-Idempotency-Key` + `requestId` (no `Math.random()` fallback), SHA-256 non-PHI `payloadHash` binding (`section`, `taskId`, `action`, `sourceText`, `hasImageInput`, `caseWorkspaceId`, `caseId`, `caseRevision`), per-DB in-flight coalescing + replay cache, durable `in_progress`/`completed`/`failed_released` states, `409 IDEMPOTENCY_CONFLICT`/`REQUEST_IN_PROGRESS`/`ALREADY_COMPLETED` (cold-cache restart replay), and fail-closed atomic billing returning `402 INSUFFICIENT_CREDITS` (no silent balance clamping) or `503 BILLING_TRANSACTION_FAILED` (never returning verified paid success on billing failure; lock released with 0 charge). Active hospital subscription exemptions (`active: true`) succeed with `0` debit.
- **P2-05 (`server/routes/mate.routes.ts`, `src/mate/mateInterpreterClient.ts`, `src/mate/mateInterpretationTypes.ts`, `src/components/VoiceScribeChatView.tsx`)**: Authoritative `team_members/{uid}` + `cases/{caseId}` ownership/workspace checks, `409 STALE_CONTEXT` revision validation, server-computed `isFocusAuthorized`, explicit local draft handling, and client `mateContract`/`isPolicyBlocked`/`isStaleContext` consumption.
- **P2-06 (`src/mate/*.ts`, `src/utils/*.ts`, `verify_clinical_ai_phase2_integration.ts`, `verify_clinical_ai_phase2_residuals.ts`)**: All 12 `server/routes/*.ts` modules load cleanly under plain Node ESM (`12/12`), and test runs isolate `aiUsage` via `setAiUsageSinkForTests`.
- **Verification (`TZ=Asia/Kolkata`)**:
  - `verify_clinical_ai_phase2_residuals.ts`: **0/11 on `042ea81` → 11/11 post-fix** (covers restart `409 ALREADY_COMPLETED`, exhausted balance `402 INSUFFICIENT_CREDITS`, concurrent-drain `402`, transaction-failure `503 BILLING_TRANSACTION_FAILED`, and active hospital subscription exemption `200`/0 debit)
  - `verify_server_import_safety.ts`: **12/12**
  - `verify_clinical_ai_phase2_integration.ts`: **14/14** (`aiUsageEvents intercepted: 29`)
  - `verify_clinical_ai_phase1c_residuals.ts`: **23/23**; `verify_clinical_ai_phase1c.ts`: **55/55**; `verify_clinical_ai_benchmark.ts`: **39/39**; `verify_clinical_ai_adversarial.ts`: **62/62**
  - `verify_mate_dictation_flow.ts`: **29/29**; `verify_mate_stage0_write_target.ts`: **46/46**; **13/13** `verify_handover_*.ts` + `verify_whatsapp_share.ts`
  - `node guardAgainstGemini.js`: **0 violations**; `npx tsc --noEmit -p .`: **exit 0**; `npm run build` (`vite build` + `esbuild dist/server.cjs`): **exit 0**
  - **NOT RUN**: Live OpenAI / Anthropic / Gemini APIs, live Firebase Emulator / Firestore contention, live browser click-through & physical print tests, production flag activation / deployment (**HOLD**).

---

## 11. Phase 3A — Isolated Clinical AI Benchmark Preparation (18 Dec 2026)

**Release Status**: **HOLD** — `production_baseline` remains active, all 4 `AI_ENGINE_*_ENABLED` flags remain `false`, `AI_ASTRA_BENCHMARK_APPROVED` and `GEMINI_NEON_QUOTA_CONFIRMED` remain unset, zero paid API calls were executed, and zero production Firestore/credit/aiUsage writes occurred. *(Workspace has no `.git` directory; local commit SHA cannot be computed.)*

### A. Confirmed Audit Fixes (`3A-01`–`3A-07`)
- **3A-01 (`server/aiEngine/adapters.ts`, `types.ts`, `engine.ts`)**: OpenAI Responses API omits `temperature` when reasoning is enabled and captures reasoning/cache tokens across OpenAI, Anthropic, and Google.
- **3A-02 (`server/aiEngine/policies.ts`, `engine.ts`)**: Added `isolatedBenchmarkEvaluation` option for isolated Astra/Neon benchmarking without mutating production env gates or bypassing provider/model/Sonnet-only rules.
- **3A-03 (`server/aiEngine/routeBilling.ts`, `server/routes/phase2Handlers.ts`)**: Wrapped complete `/api/scribe-chat` turn in reusable `withExecutionIdempotency` with SHA-256 `payloadHash` binding.
- **3A-04 (`phase2Handlers.ts`, `extraction.routes.ts`, `src/utils/operationId.ts`, 7 frontend callers)**: Explicit `alreadyCompleted: true, duplicate: true` metadata on `409 ALREADY_COMPLETED` and shared `handleAlreadyCompletedOperation` recovery (checked before `isStaleContext` in `mateInterpreterClient.ts`).
- **3A-05 (`server/routes/extraction.routes.ts`)**: Approved Handover image route enforces `withExecutionIdempotency` bound to server-computed `imageSha256`.
- **3A-06 (`src/mate/mateWriteTargetGate.ts`, `server/routes/mate.routes.ts`, `VoiceScribeChatView.tsx`, `src/App.tsx`)**: Shared `checkCaseRevisionFreshness` enforced post-interpretation in `/api/mate/interpret` and inside `runTransaction` in `App.tsx` `handleSaveExtractedVoiceCase`.
- **3A-07 (`server/services/aiUsage.ts`)**: `isBenchmarkTelemetryIsolated()` drops telemetry when `AI_BENCHMARK_ISOLATED=true` and no local sink is set.

### B. Isolated Benchmark Runner Dry-Run Output (`clinical_ai_benchmark_runner.ts`)
- **Planned Calls (1 run/pair, `single_model`, `candidate_modernized`)**: **26 calls** across 9 synthetic clinician-reviewed fixtures and 8 models (`gpt-6-luna`, `gpt-6.2-sol`, `gpt-6.3-astra`, `claude-haiku-5-5`, `claude-sonnet-5-5`, `claude-sonnet-4-6`, `gemini-4-hydrogen`, `gemini-4-neon`).
- **Max Estimated Expenditure (USD/INR = 88)**: **₹41.15 ($0.4676)** for 1 run/pair (or **~₹123.45 / $1.4028** for 3 repeatability runs/pair).
- **Provider Key Availability (no values exposed)**: `OPENAI_API_KEY`: unset, `ANTHROPIC_API_KEY`: unset, `GEMINI_API_KEY`: present.
- **Status Separation**: `KEY_UNSET`, `POLICY_BLOCKED`, `QUOTA_OR_RATE_LIMIT`, and `MODEL_UNAVAILABLE` are classified separately and never scored as clinically inferior.
- **Verification**: `verify_clinical_ai_phase3a.ts` (**11/11**), `verify_clinical_ai_phase2_residuals.ts` (**11/11**), `verify_clinical_ai_phase2_integration.ts` (**14/14**), `verify_clinical_ai_phase1c_residuals.ts` (**23/23**), `verify_clinical_ai_phase1c.ts` (**55/55**), `verify_clinical_ai_benchmark.ts` (**39/39**), `verify_clinical_ai_adversarial.ts` (**62/62**), `verify_mate_dictation_flow.ts` (**29/29**), `verify_mate_stage0_write_target.ts` (**46/46**), `verify_whatsapp_share.ts` (**ALL PASS**), `verify_server_import_safety.ts` (**12/12**), **13/13** `verify_handover_*.ts`, `guardAgainstGemini.js` (0 violations), `npx tsc --noEmit -p .` (exit 0), `npm run build` (exit 0).
- **Reports Generated**: `benchmark-results/latest-benchmark-report.json` and `benchmark-results/latest-benchmark-report.md`.

---

## 12. Phase 3A — Final Pre-Benchmark Closure (18 Dec 2026)

**Release Status**: **HOLD** — `production_baseline` remains active, all 4 `AI_ENGINE_*_ENABLED` flags remain unset (`false`), `AI_ASTRA_BENCHMARK_APPROVED` and `GEMINI_NEON_QUOTA_CONFIRMED` remain unset, zero live paid API calls were executed, and zero production Firestore/credit/aiUsage writes occurred. Baseline commit cited in brief: `e95ce2042943b8c3f6b360b7583b117a2a8135ef` *(local workspace has no `.git` directory)*.

### A. Residual Closure Fixes (`3AC-01`–`3AC-07`, `0/7` → `7/7`)
1. **3AC-01 — Provider-specific token accounting** (`server/services/aiPrices.ts`, `server/services/aiUsage.ts`, `server/aiEngine/engine.ts`, `server/aiEngine/adapters.ts`): Added `computeBillableOutputTokens`, `cacheRateMultipliers`, and `calculateProviderTokenCostInr` (OpenAI/Anthropic do not double-count reasoning tokens; Google sums `outputTokens + thoughtTokens`; cache read/write rates priced separately; truncated billable responses preserve usage).
2. **3AC-02 — Benchmark budget enforcement** (`clinical_ai_benchmark_runner.ts`): Reserves actual enforced provider output limits (`Math.min(policy.maxOutputTokens, spec.maxOutputTokensCap)` + Google thinking headroom), serialized provider-projected JSON schema + system prompt input overhead, and ALL fallback ladder models before dispatch; counts failed/incomplete/validation-rejected billable calls.
3. **3AC-03 — Approved Handover image atomic billing** (`server/routes/extraction.routes.ts`): Executes `chargeCreditsIdempotently` (`CREDIT_COSTS.handover_parse = 2`, `commitToken`) before returning `200 OK`; isolates `runImageVision` error handling so Firestore transaction failures return `503 BILLING_TRANSACTION_FAILED` (never `502` or unpaid paid data).
4. **3AC-04 — Scribe Chat full payload digest binding** (`server/routes/phase2Handlers.ts`): `payloadHash` binds case revision, `updatedAt`, demographics, `caseContext`, `caseData`, and full conversation `messages` (SHA-256 digest only — zero raw PHI persisted).
5. **3AC-05 — Completed-result recovery** (`server/aiEngine/billing.ts`, `server/aiEngine/routeBilling.ts`, `phase2Handlers.ts`, `extraction.routes.ts`): Recovers completed payloads from shared recovery store (0 recharge) or returns explicit non-recovered metadata (`resultRecovered: false`, `recoveryMode: "reconcile_without_recharge"`, `chargeProtection: "no_additional_credit_charged"`, `resultDigest`, `completedAt`).
6. **3AC-06 — Complete MATE revision protection** (`src/mate/mateWriteTargetGate.ts`, `server/routes/mate.routes.ts`, `VoiceScribeChatView.tsx`, `src/App.tsx`): Fails closed on missing persistent revision metadata (`requireMetadataOnPersistent`), returns `409 CASE_DELETED` on mid-flight deletion, always uses `runTransaction` for persistent updates in `handleSaveExtractedVoiceCase`, forwards revision metadata on discharge preparation (`handleApplyDischarge` / `onPrepareDischarge`), and preserves local drafts (`draft-*`).
7. **3AC-07 — Raw vs validated output & baseline comparison** (`clinical_ai_benchmark_runner.ts`, `server/aiEngine/engine.ts`): Every fixture includes `baselineModels` (`production_baseline`) alongside `candidateModels` (`candidate_modernized`); runner records distinct `rawOutputText` vs `validatedOutput` (attaching raw validation-failed output only under `AI_BENCHMARK_ISOLATED=true`).
- **Additional validator defect fixes (`server/aiEngine/validators.ts`)**: `extractSourceAge` now matches hyphenated `N-year-old` and ignores decimal temperatures like `102.4 F`; `checkClinicalExtractionCompleteness` recognizes `denies` negation for exam findings (`neck stiffness`, `crepitations/crackles`, `guarding/rigidity`, `murmur`, `hemiparesis`, `cyanosis`).

### B. Regenerated Dry-Run Benchmark Summary (`benchmark-results/latest-benchmark-report.{json,md}`)
- **Planned Calls (`single_model`, `includeBaselineComparison=true`, 1 run/pair)**: **43 calls** across 9 synthetic fixtures and 12 models.
- **Max Estimated Expenditure (`USD_INR_RATE=88`)**: **₹152.49 ($1.7328)** total (**₹51.30** `production_baseline` + **₹101.19** `candidate_modernized`).
- **Provider Key Presence (bool only)**: `OPENAI_API_KEY: false`, `ANTHROPIC_API_KEY: false`, `GEMINI_API_KEY: true`.
- **Verification**: `verify_clinical_ai_phase3a_closure.ts` (**7/7**), `verify_clinical_ai_phase3a.ts` (**11/11**), `verify_clinical_ai_phase2_residuals.ts` (**11/11**), `verify_clinical_ai_phase2_integration.ts` (**14/14**), `verify_clinical_ai_phase1c_residuals.ts` (**23/23**), `verify_clinical_ai_phase1c.ts` (**55/55**), `verify_clinical_ai_benchmark.ts` (**39/39**), `verify_clinical_ai_adversarial.ts` (**62/62**), `verify_mate_dictation_flow.ts` (**29/29**), `verify_mate_stage0_write_target.ts` (**46/46**), `verify_whatsapp_share.ts` (**ALL PASS**), `verify_server_import_safety.ts` (**PASS**), **13/13** `verify_handover_*.ts`, `node guardAgainstGemini.js` (0 violations), `npx tsc --noEmit -p .` (exit 0), `npm run build` (exit 0).

---

## 13. Phase 3C.1 — Provider Connectivity & Runtime Verification (18 Dec 2026)

**Release Status**: **HOLD (awaiting explicit approval before live benchmarking)** — zero paid inference calls executed, all 4 `AI_ENGINE_*_ENABLED` flags remain `false`, `AI_ASTRA_BENCHMARK_APPROVED` and `GEMINI_NEON_QUOTA_CONFIRMED` remain unset, `ENABLE_PHASE3C_DIAGNOSTIC` remains unset, and default routing ladders are unchanged. *(Workspace has no `.git` directory.)*

### A. Why a Temporary Diagnostic Endpoint Was Unavoidable
- The preview server process (`tsx server.ts --port 3000 --host 0.0.0.0`) receives Secrets panel environment variables (`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `SARVAM_API_KEY` confirmed via `/api/health`).
- The standalone CLI shell only has `GEMINI_API_KEY` injected (no `.env` file on disk) and has no IPC handle/socket into the already-running preview process.
- Implemented temporary route `GET /api/internal/phase3c/provider-check` (`server/routes/phase3cDiagnostic.routes.ts`, mounted in `server.ts`): disabled by default (`404` before `requireAuth`), hard-blocked in `NODE_ENV=production` or non-`ais-dev-*` `K_SERVICE`, requires verified platform admin (`isVerifiedPlatformAdmin`), `Cache-Control: no-store`, header-only API key forwarding, read-only `GET` requests only, zero secret values returned or logged, zero Firestore/credit/aiUsage writes.

### B. Read-Only Model-List Verification Status (CLI vs Preview Runtime)
- **Google Gemini (verified directly via read-only `GET /v1beta/models`, HTTP 200, 75 models)**:
  - `models/gemini-4-hydrogen`: listed, 1M in / 65K out, `thinking: true`; inference unverified in this turn (confirmed live in Phase 1).
  - `models/gemini-4-neon`: listed, 1M in / 65K out, `thinking: true`; prior Phase 1 noted HTTP `429` free-tier `limit: 0` (paid-tier quota gate active).
  - `models/gemini-4-helium`: listed, 1M in / 65K out, `thinking: true`; inference access `unverified_read_only_check`.
  - `models/gemini-3.1-pro-preview`: listed, 1M in / 65K out, `thinking: true`, `createCachedContent` supported; inference access `unverified_read_only_check`.
- **OpenAI (`gpt-6-luna`, `gpt-6.2-sol`, `gpt-6.3-astra`, `gpt-4o-mini`, `gpt-4o`) & Anthropic (`claude-haiku-5-5`, `claude-sonnet-5-5`, `claude-haiku-4-5-20251001`, `claude-sonnet-4-6`, `claude-sonnet-4-5-20250929`)**:
  - Not injected into the CLI shell; preview server was not restarted during this session (no restart tool available), so `/api/internal/phase3c/provider-check` requires a preview restart with `ENABLE_PHASE3C_DIAGNOSTIC=true` to report live preview-server catalog visibility. `ANTHROPIC_API_KEY` presence is confirmed via `/api/health`; `OPENAI_API_KEY` presence is not exposed by `/api/health`.

### C. Gemini 4 Helium Scope & Pricing
- Added `"gemini-4-helium"` pricing (`$1.50` input / `$7.50` output per 1M tokens) in `server/services/aiPrices.ts` and catalog entry (`tier: "fast_extract"`, `useInteractionsApi: true`) in `server/aiEngine/policies.ts`.
- Added to `allowedModels` (NOT `modelLadder`) ONLY on the 4 eligible `fast_extract` candidate tasks: `case_sheet_extract`, `case_sheet_hpi`, `mate_interpret`, `mate_clinical_extract`. Strictly blocked on complex, discharge, handover, advanced documentation, ABG, compile, and Clinical Q&A tasks.

### D. Revised Dry-Run Benchmark Plan & Max Budget (`benchmark-results/latest-benchmark-report.{json,md}`)
- **Totals**: **47 planned calls** (43 prior + 4 eligible Helium calls), `USD_INR_RATE=88`:
  - Single run (no retries): **₹160.95 ($1.8290)** (`₹51.30` baseline + `₹109.66` candidate)
  - Single run (with 1 worst-case retry/call): **₹321.90 ($3.6580)**
  - 3-run repeatability (no retries): **₹482.85 ($5.4870)**
  - 3-run repeatability (with 1 worst-case retry/call): **₹965.71 ($10.9740)**
- **By Clinical Section**:
  - **Case Sheet** (5 fixtures, 24 calls): ₹90.71 no retries / **₹181.42 ($2.0616)** w/ 1 retry
  - **Discharge Summary** (1 fixture, 5 calls): ₹28.48 no retries / **₹56.96 ($0.6473)** w/ 1 retry
  - **Handover** (1 fixture, 6 calls): ₹30.14 no retries / **₹60.27 ($0.6849)** w/ 1 retry
  - **MATE** (2 fixtures, 12 calls): ₹11.63 no retries / **₹23.26 ($0.2643)** w/ 1 retry
- **Verification**: `verify_clinical_ai_phase3c1.ts` (**7/7**), `verify_server_import_safety.ts` (**13/13**), `verify_clinical_ai_phase3a_closure.ts` (**7/7**), `verify_clinical_ai_phase3a.ts` (**11/11**), `verify_clinical_ai_phase2_residuals.ts` (**11/11**), `verify_clinical_ai_phase2_integration.ts` (**14/14**), `verify_clinical_ai_phase1c_residuals.ts` (**23/23**), `verify_clinical_ai_phase1c.ts` (**55/55**), `verify_clinical_ai_benchmark.ts` (**39/39**), `verify_clinical_ai_adversarial.ts` (**62/62**), `node guardAgainstGemini.js` (0 violations), `npx tsc --noEmit -p .` (exit 0), `npm run build` (exit 0).

---

## 14. Phase 3C.2 — Final Read-Only Provider Verification (18 Dec 2026)

**Release Status**: **HOLD (awaiting explicit budget approval)** — zero code changes, zero live inference calls, zero credential/Firebase modifications, no deploy.

- **Restarted preview server verification (`buildTime: 2026-12-18T19:28:36.528Z`)**:
  - `GET /api/health` → `200 OK` (`geminiConfigured: true`, `anthropicConfigured: true`, `sarvamConfigured: true`; `OPENAI_API_KEY` not exposed).
  - `GET /api/internal/phase3c/provider-check` (unauthenticated) → `404 Not Found` (`ENABLE_PHASE3C_DIAGNOSTIC` unset/disabled).
  - Authenticated preview-server checks for OpenAI & Anthropic remain **pending** because `ENABLE_PHASE3C_DIAGNOSTIC` is disabled and no platform-admin Firebase ID token is available in this CLI environment.
- **Live Gemini catalog (`GET /v1beta/models`, HTTP 200, 75 models)**:
  - `models/gemini-4-hydrogen`, `models/gemini-4-neon`, `models/gemini-4-helium` (plus `models/gemini-helium`), `models/gemini-3.1-pro-preview` (plus `models/gemini-3.1-pro-preview-customtools`).
- **Authoritative pricing audit**:
  - All OpenAI, Anthropic, and Gemini 4 rates in `server/services/aiPrices.ts` **match** authoritative docs.
  - **Gap found (code left untouched pending approval)**: `gemini-3.1-pro-preview` is `$1.25/$10.00` in `aiPrices.ts` vs **`$2.00/$12.00`** on `ai.google.dev` (≤200K tokens). Difference on Handover benchmark call: **`+₹1.20` (`₹5.60` → `₹6.80`)**.
  - **Authoritative-adjusted ceilings (`USD_INR_RATE=88`, 47 planned calls)**: single run no retries **₹162.15 ($1.8426)**; single run w/ 1 retry/call **₹324.30 ($3.6852)**; 3-run no retries **₹486.45 ($5.5278)**; 3-run w/ 1 retry/call **₹972.89 ($11.0556)**.
- **Confirmed unchanged**: `ENABLE_PHASE3C_DIAGNOSTIC=false` (unset), `defaultPolicyMode=production_baseline`, all 4 `AI_ENGINE_*_ENABLED=false`, `AI_ASTRA_BENCHMARK_APPROVED=false`, `GEMINI_NEON_QUOTA_CONFIRMED=false`, and all 12 baseline/candidate `modelLadder` routes intact.

---

## 15. Phase 3C Final Preflight (18 Dec 2026)

**Release Status**: **HOLD (awaiting explicit budget approval)** — zero paid inference calls, zero Firebase/credential mutations, no deploy, `ENABLE_PHASE3C_DIAGNOSTIC=false` (unset).

- **Pricing corrected (`server/services/aiPrices.ts`)**: `gemini-3.1-pro` updated to `$2.00/$12.00` (≤200K) and `$4.00/$18.00` (>200K); `claude-haiku-5-5` tiered at `$0.10/$0.50` (≤100K) and `$0.50/$2.50` (>100K). Historical logged costs, subscriptions, and credit deductions unchanged.
- **Retry & error hardening (`server/aiEngine/adapters.ts`, `server/routes/phase3cDiagnostic.routes.ts`)**: Disabled GoogleGenAI automatic retries (`retryOptions: { attempts: 1 }` and `maxRetries: 0`), exported `isPermanentQuotaOrBillingError` (402, `limit: 0`, free-tier limit, billing disabled, credit balance, auth, unavailable, `KEY_UNSET` non-retryable), and replaced raw provider error messages in diagnostic route with fixed `safeHttpErrorSummary` strings.
- **Honest catalog labels (`server/aiEngine/types.ts`, `server/aiEngine/policies.ts`, `clinical_ai_benchmark_runner.ts`)**: Removed `confirmed_live` from `MODEL_CATALOG`; Gemini models now report `catalog_listed_inference_unverified` or `catalog_listed_paid_tier_only`.
- **Dry-run report regenerated (`benchmark-results/latest-benchmark-report.{json,md}`, 47 calls, `isSpendingAuthorized: false`)**:
  - Single run no retries: **₹162.15 ($1.8426)** (`₹52.49` baseline + `₹109.66` candidate)
  - Single run + 1 retry/call: **₹324.30 ($3.6852)**
  - Connectivity probes (13 models, 32 in / 16 out + Gemini thought reserve): **₹0.3228 ($0.0037)**
  - **Total incl. 1 retry/call + probes: ₹324.62 ($3.6889)** (**₹0.38 headroom** vs proposed ₹325.00 cap)
  - Runner runtime key access: OpenAI=`false`, Anthropic=`false`, Gemini=`true` (preview-server authenticated OpenAI/Anthropic model-list checks remain pending operator run).
- **Verification**: `verify_clinical_ai_phase3c1.ts` (**10/10**), `verify_server_import_safety.ts` (**13/13**), all 8 clinical AI regression suites (**PASS**), `node guardAgainstGemini.js` (0 violations), `npx tsc --noEmit -p .` (exit 0), `npm run build` (exit 0).

---

## 16. Phase 3C Isolated Execution Closure (18 Dec 2026)

**Release Status**: **HOLD (isolated runtime ready; awaiting manual preview-server diagnostic check and explicit budget approval)** — zero paid inference calls, zero Firebase/credential mutations, no deploy, `ENABLE_PHASE3C_DIAGNOSTIC` unset/disabled.

- **Isolated Child-Process Execution (`server/aiEngine/isolatedBenchmarkLauncher.ts`, `server.ts`, `server/routes/phase3cDiagnostic.routes.ts`)**:
  - `server.ts` marks `globalThis.__ERMATE_EXPRESS_SERVER_ACTIVE__ = true` before `app.listen`; `runIsolatedClinicalAiBenchmark()` refuses direct in-process execution when active.
  - `buildIsolatedWorkerEnv()` passes only safe OS basics (`PATH`, `HOME`, `TMPDIR`, `TEMP`, `TMP`, `LANG`, `LC_ALL`, `NODE_ENV`, `TZ`, `USD_INR_RATE`) plus `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`; drops Firebase, Stripe, Razorpay, Sarvam, session, and admin secrets.
  - `buildWorkerArgs("dry_run")` passes zero secrets (`--stdout-summary --no-write-reports --lock-managed-by-parent --mode=single_model`); `launchIsolatedBenchmarkWorker()` uses `spawn` with `shell: false`, atomic lockfile (`acquireBenchmarkLock` / `BenchmarkAlreadyRunningError`), and timeout SIGKILL.
  - `POST /api/internal/phase3c/isolated-worker-check` shares the disabled-by-default (`404` before `requireAuth`), non-production, verified-platform-admin-only gates; always runs `dry_run` and returns `409 BENCHMARK_ALREADY_RUNNING` if busy.
- **Runner Isolation, Reconciled ₹325 Cap & Unified Budget Ledger (`clinical_ai_benchmark_runner.ts`, `server/services/aiUsage.ts`)**:
  - Restores previous `AI_BENCHMARK_ISOLATED` env and `aiUsage` test sink (`getAiUsageSinkForTests()`) in `finally`.
  - Reconciled default budget cap from ₹500 → **`DEFAULT_PROPOSED_BUDGET_CAP_INR = 325`**; live mode requires an explicit positive cap verbatim.
  - `preCallReservationInr` is **retry-inclusive** (`basePreCallInr * (1 + maxRetriesPerCall)`); upfront connectivity probe reserve (`₹0.3228`), all 4 clinical sections, and billable failed/incomplete calls share one unified `budgetLedger`.
  - Added `spendAccounting` separating `estimated_price_table` spend from `reconciledProviderChargesInr: null`, plus `enforceableLimits` covering all 5 SDK limit shapes.
- **Dry-Run Report Regenerated (`benchmark-results/latest-benchmark-report.{json,md}`, 47 planned calls)**:
  - Single run no retries: **₹162.15 ($1.8426)** | w/ 1 retry/call: **₹324.30 ($3.6852)** | Connectivity probes: **₹0.3228** | Total w/ 1 retry + probes: **₹324.62 ($3.6889)** (**₹0.38 headroom** vs ₹325.00 cap).
- **Verification**: `verify_clinical_ai_phase3c_closure.ts` (**10/10**), `verify_clinical_ai_phase3c1.ts` (**10/10**), `verify_server_import_safety.ts` (**13/13**), `verify_clinical_ai_phase3a_closure.ts` (**7/7**), `verify_clinical_ai_phase3a.ts` (**11/11**), `verify_clinical_ai_phase2_residuals.ts` (**11/11**), `verify_clinical_ai_phase2_integration.ts` (**14/14**), `verify_clinical_ai_phase1c_residuals.ts` (**23/23**), `verify_clinical_ai_phase1c.ts` (**55/55**), `verify_clinical_ai_benchmark.ts` (**39/39**), `verify_clinical_ai_adversarial.ts` (**62/62**), `node guardAgainstGemini.js` (0 violations), `npx tsc --noEmit -p .` (exit 0), `npm run build` (exit 0).
- **Remaining Manual Step (requires `varahgrp@gmail.com` Firebase ID token in dev preview)**: Temporarily set `ENABLE_PHASE3C_DIAGNOSTIC=true` → call `GET /api/internal/phase3c/provider-check` and `POST /api/internal/phase3c/isolated-worker-check` → unset `ENABLE_PHASE3C_DIAGNOSTIC`.

---

## 17. Phase 3C.4 — Post-Benchmark Adapter & Clinical Evaluation Corrections (18 Dec 2026)

**Release Status**: **HOLD (all adapter/validator/safety fixes verified offline; awaiting explicit approval before targeted paid re-benchmark)** — zero paid inference calls executed, original Phase 3C.3 live reports (`benchmark-results/phase3c3-live-report.{json,md}` and `benchmark-results/benchmark-single_model-2026-12-19T04-29-52-526Z.{json,md}`, ₹10.5714 spent) preserved untouched, all 4 `AI_ENGINE_*_ENABLED` flags remain `false`, `production_baseline` routing/Firebase/credits untouched.

- **Anthropic 5.5 Structured Schema Fix (`server/aiEngine/schemas.ts`, `server/aiEngine/adapters.ts`)**:
  - Root cause: `projectForAnthropic()` left `additionalProperties: true`, open objects without concrete `properties`, and nullable multi-type unions (`type: ["object", "null"]`) across 8 schemas, triggering HTTP 400 on `output_config.format`.
  - Fix: Rewrote `projectForAnthropic()` to enforce `additionalProperties: false`, concrete object properties, single-type canonical union resolution, and keyword stripping; added `auditAnthropicSchemaCompliance()` (**0 violations across all 9 `TASK_SCHEMAS`**).
- **Gemini 4 Interactions API & Gemini 3.1 Pro Fix (`server/aiEngine/adapters.ts`, `server/aiEngine/schemas.ts`, `server/aiEngine/types.ts`)**:
  - Root causes: (1) `retryOptions: { attempts: 1 }` in `GoogleGenAI` wrapped non-2xx errors into `pRetry.AbortError` with `status === undefined` (masking `gemini-3.1-pro-preview` HTTP errors as `"status network"`), (2) `ai.interactions.create` received invalid 2nd-arg options and 16-token probe limits that collided with Gemini 4 thinking tokens, (3) `projectForGoogle()` emitted `anyOf` unions, and (4) `gemini-4-helium` required wire alias `gemini-helium`.
  - Fix: Removed `retryOptions` from `GoogleGenAI` (0 retries + preserved real `ApiError.status`), added `resolveGoogleWireModelId()`, SDK-valid `ai.interactions.create` options (`timeout`, `retries: { strategy: "none" }`, `fetchOptions`), `>=256` thinking token floor on probes, `extractGeminiInteractionText()`, clean `projectForGoogle()` (zero `anyOf`/`additionalProperties`), and non-retryable `ADAPTER_INCOMPATIBILITY` classification for HTTP 400/422 with redacted structural hints.
- **Fair Baseline Structured Comparison (`server/aiEngine/adapters.ts`, `server/aiEngine/schemas.ts`, `clinical_ai_benchmark_runner.ts`)**:
  - Upgraded OpenAI Chat Completions (`gpt-4o`, `gpt-4o-mini`) to `response_format: { type: "json_schema", json_schema: { name: "ermate_output", schema, strict: false } }`.
  - Added `buildSchemaPromptContract(taskId)` aligning all 7 JSON fixture prompts with canonical camelCase keys and explicit `[]` empty-array guidance (resolving the `gpt-6.2-sol` complex neonate `events: []` omission), and aligned `case_hpi_synthesis` with `HPI_SYSTEM_PROMPT`.
- **HPI Negation False-Positive Correction (`server/caseSummaryHpi.ts`)**:
  - Root cause: `splitNegated()` split on `:` and consumed trailing `"absent"`/`"denied"` before post-concept negation matching, breaking JSON (`"fever": "no"`, `"pertinent_negatives": ["Fever"]`) and prose (`"Fever: absent."`).
  - Fix: Structured JSON walker + pre-`splitNegated()` post-concept negation pass + contradiction & undocumented-value handling.
- **Clinical Scoring, 9-Category Failure Taxonomy & Execution Safety (`clinical_ai_benchmark_runner.ts`, `server/aiEngine/isolatedBenchmarkLauncher.ts`, `server/routes/phase3cDiagnostic.routes.ts`, `src/components/AdminPanelView.tsx`)**:
  - Added 9-category `FailureCategory` breakdown (`classifyEvaluationFailureCategory()`), semantic field-bound fixture evaluators across all 9 fixtures, and per-fixture `ModelCircuitBreaker` isolation in `single_model` mode.
  - Added durable incremental run-state persistence (`benchmark-results/phase3c-run-state.json`, `LiveBenchmarkInterruptedError`) blocking automatic re-launch after crashes.
  - Permanently disabled `POST /api/internal/phase3c/authorized-live-benchmark` (`410 LIVE_BENCHMARK_ENDPOINT_DISABLED`) and removed the temporary live-run button/UI from `AdminPanelView.tsx`.
- **Targeted Re-Benchmark Dry-Run Matrix (`benchmark-results/phase3c4-targeted-dryrun.{json,md}`, 39 non-passing pairs, zero paid calls)**:
  - Case Sheet: 20 calls (₹69.83 no-retry / ₹139.65 w/ 1 retry) | Discharge: 4 calls (₹24.76 / ₹49.51) | Handover: 5 calls (₹27.62 / ₹55.24) | MATE: 10 calls (₹11.92 / ₹23.84) | 12 probes: ₹0.2430.
  - **Total targeted 39 calls**: **₹134.12 ($1.5241)** no retries | **₹268.25 ($3.0482)** w/ 1 retry | **₹268.49 ($3.0510)** w/ 1 retry + probes — leaves **₹45.94 headroom** within the **₹314.43** remaining from Dr. Neeraj's original ₹325 cap (cumulative worst-case ₹279.06 ≤ ₹325.00).
- **Offline Verification (13/13 suites + guard + build/lint)**: `verify_clinical_ai_phase3c4.ts` (**10/10**), `verify_clinical_ai_phase3c3_live_prep.ts` (**6/6**), `verify_clinical_ai_phase3c_closure.ts` (**10/10**), `verify_clinical_ai_phase3c1.ts` (**10/10**), `verify_server_import_safety.ts` (**13/13**), `verify_clinical_ai_phase3a_closure.ts` (**7/7**), `verify_clinical_ai_phase3a.ts` (**11/11**), `verify_clinical_ai_phase2_residuals.ts` (**11/11**), `verify_clinical_ai_phase2_integration.ts` (**14/14**), `verify_clinical_ai_phase1c_residuals.ts` (**23/23**), `verify_clinical_ai_phase1c.ts` (**55/55**), `verify_clinical_ai_benchmark.ts` (**39/39**), `verify_clinical_ai_adversarial.ts` (**62/62**), `node guardAgainstGemini.js` (0 violations), `npx tsc --noEmit -p .` (exit 0), `compile_applet` & `lint_applet` (**PASS**).

---

## 18. Phase 3C.5 — Authorized Targeted Live Re-Benchmark Completed & Combined Comparison (19 Dec 2026)

- **Authorization & Cumulative Expenditure**:
  - Run ID: `phase3c5-targeted-live-2026-12-19T06-01-09-043Z` (`2026-12-19T06:01:11.274Z` → `2026-12-19T06:03:28.812Z`, isolated detached worker).
  - Phase 3C.5 estimated spend: **₹9.6898 ($0.1101)** vs ₹280.00 cap (**₹270.3102** remaining headroom).
  - Phase 3C.3 estimated spend: **₹10.5714 ($0.1201)** vs ₹325.00 cap.
  - **Cumulative project testing spend**: **₹20.2612 ($0.2302)**.
- **Execution Outcomes (39 Targeted Evaluations)**:
  - **26 executed** | **13 skipped** (all 13 Google evaluations skipped after `gemini-3.1-pro-preview` upfront probe returned HTTP 400 `AUTH_FAILED` in 23ms, triggering provider-level stop-on-auth-failure; Gemini 4 models also returned HTTP 400 `ADAPTER_INCOMPATIBILITY` on `ai.interactions.create` — ₹0.00 wasted, not scored as clinically inferior).
  - **20 clinically scored**: **14 passed**, 6 validation failed, **0 safety disqualifications** (`clinically_unsafe_output: 0`, `fabricated_clinical_findings: 0`, `evaluation_false_positive: 0`).
  - Failure taxonomy: `adapter_incompatibility: 18` (6 Anthropic 5.5 large-schema grammar rejections + 12 skipped Gemini 4), `structural_validation_failure: 5`, `critical_information_omission: 1` (`gpt-4o-mini` MATE extract), `provider_authentication_failure: 1` (`gemini-3.1-pro-preview`).
- **Model Verification Highlights**:
  - **Claude Haiku 5.5**: Passed `case_hpi_synthesis` (5/5, ₹0.0095) and **`mate_interpret_ambiguous_target` with structured `output_config.format`** (2/2, ₹0.0223); rejected by Anthropic grammar complexity limit on large schemas (`case_sheet_extract`, `mate_clinical_extract`).
  - **Claude Sonnet 5.5**: Passed `clinical_qa_sonnet_only` (1/1, ₹0.8057); rejected by Anthropic grammar complexity limit on large structured schemas.
  - **GPT-6.2 Sol**: Passed `case_complex_neonate_rd` (8/8, ₹0.8006, `events: []` preserved).
  - **GPT-4o**: Passed 3/3 complex structured tasks (neonate 8/8 ₹0.6052, discharge 5/5 ₹0.6338, advanced doc 5/5 ₹0.7438).
  - **Clinical Safety Exclusions**: `gpt-4o-mini` excluded on `mate_clinical_extract` (`AI-18` omitted HR 106 & SpO2 95%); `claude-sonnet-4-6` excluded on `advanced_documentation` (`AI-06` undocumented airway fabrication + `AI-03` SpO2 mismatch).
  - **Offline Rescore**: All 8/8 Phase 3C.3 passing evaluations passed strengthened Phase 3C.4 semantic checks.
- **Reports & Post-Completion Lockdown**:
  - Artifacts: `benchmark-results/phase3c5-live-report.{json,md}`, `benchmark-results/phase3c5-run-state.json`, and `benchmark-results/phase3c-combined-comparison.md`.
  - Permanently disabled all 5 `/api/internal/phase3c/*` endpoints (`HTTP 410`, `Cache-Control: no-store`) in `server/routes/phase3cDiagnostic.routes.ts` and removed temporary `Phase3cPreviewDiagnosticCard` from `src/components/AdminPanelView.tsx`.
  - **HOLD**: All 4 `AI_ENGINE_*_ENABLED` flags remain `false`, `defaultPolicyMode: production_baseline`, Astra/Neon gates `false`, zero Firebase/credit/routing mutations, no deployment.

---

## 19. Phase 3C.6 — Final Provider Compatibility & Clinical Safety Closure (19 Dec 2026)

- **Zero Paid Inference Calls Executed**: Offline investigation, mocked-fetch adapter verification, read-only catalog checks (`GET /v1beta/models`, `GET /v1/models`), offline safety reclassification, and Phase 3D planning only. All 5 `/api/internal/phase3c/*` endpoints remain permanently disabled (`HTTP 410`); all production feature flags (`AI_ENGINE_*_ENABLED`), `production_baseline` routing, and Astra/Neon gates remain untouched.
- **1. Anthropic 5.5 Grammar Complexity Closure (`server/aiEngine/schemas.ts:790-1155`)**:
  - Confirmed against official Anthropic Structured Outputs docs (`output_config.format`): hard caps of `<= 24` optional parameters and `<= 16` union/multi-type parameters per request. Prior projections emitted `63–101` unions and `65–105` optionals on the 6 failing large schemas (`case_sheet_extract`, `case_sheet_extract_complex`, `mate_clinical_extract`, `discharge_summary`, `advanced_documentation`, `handover_parse`).
  - Rebuilt `projectForAnthropic()` to prune redundant alias keys on wire projection only (preserving `events` and all canonical clinical fields), project single scalar types (`unionParameters: 0` across all 9 `TASK_SCHEMAS`), keep exam/survey sub-objects optional to avoid nudging `AI-06` fabrications, and enforce complexity budgets in `measureAnthropicSchemaComplexity()` + `auditAnthropicSchemaCompliance()` (0 violations across all 9 schemas: Case Sheet `18/24` opt, `0/16` unions, 4,207 B; Discharge `9/24` opt, `0/16` unions, 2,945 B; Handover `4/24` opt, `0/16` unions, 2,831 B; MATE Interpret `7/24` opt, `0/16` unions, 1,460 B). Canonical `TASK_SCHEMAS` and `validateAgainstJsonSchema()` unchanged.
- **2. Strictly Lossless Legacy Claude Structural Normalizers (`server/aiEngine/validators.ts:796-808, 1722-1990`)**:
  - Added `normalizeCaseSheetOutputLossless()`, `normalizeDischargeSummaryOutputLossless()`, and `normalizeHandoverOutputLossless()` handling structured `symptoms`/`dischargeMedications` objects, finite numeric `bedNo`, array `allergies` (`[]` → `null`, never `"NKDA"`; `string[]` → CSV), lab `test`/`testName`/`labName` → `name`, and whitespace-only wire `""` → `null` without inventing facts, hiding placeholders (`"N/A"`, `"[Insert Name]"`), or discarding invalid items.
  - Updated `clauseHasAffirmativeAdmin()` (`validators.ts:796-808`) to recognize active ongoing infusions (`running`, `infusing`, `commenced`) while keeping negated forms (`not running`, `stopped`, `held`) strictly blocked.
  - Offline replay of preserved `phase3c5-live-report.json` raw outputs recovered **4/4** legacy Claude structural mismatches (`claude-haiku-4-5-20251001` Case Sheet 8/8 & Handover 4/4; `claude-sonnet-4-6` Discharge 5/5 & Handover 4/4).
- **3. Gemini Adapter & Authentication Investigation (`server/aiEngine/adapters.ts:88-220, 730-850`, `@google/genai@2.11.0`)**:
  - Read-only `GET /v1beta/models` & `GET /v1/models` succeeded (`HTTP 200`), confirming `models/gemini-4-hydrogen`, `models/gemini-4-helium` (`models/gemini-helium`), `models/gemini-4-neon`, and `models/gemini-3.1-pro-preview`.
  - Fixed Interactions API wire payload to official `response_mime_type: "application/json"` + raw JSON Schema `response_format`, removed Speakeasy-overridden `fetchOptions.headers`, and added `responseJsonSchema` alongside `responseMimeType` on `gemini-3.1-pro-preview` (`generateContent`).
  - Hardened `classifyProviderException()` (`collectProviderErrorText`) to inspect `err.message`, `err.body`, `err.error`, and `err.cause.message`, strictly separating `AUTH_FAILED` (`401`/`403`/`API_KEY_INVALID`/`UNAUTHENTICATED`/`PERMISSION_DENIED`) from malformed request payloads (`ADAPTER_INCOMPATIBILITY` with safe structural hints).
  - **Unresolved Blocker**: Runtime `GEMINI_API_KEY` (46-char non-`AIza` token) passes read-only `GET /v1beta/models` (`HTTP 200`) but failed `generateContent` with HTTP `400 AUTH_FAILED` (`API_KEY_INVALID`) in Phase 3C.5. Owner must verify/provision an inference-capable `GEMINI_API_KEY` prior to live Gemini testing in Phase 3D.
- **4. Clinical Safety Classification & Versioned Audit (`clinical_ai_benchmark_runner.ts:330-342, 1313-1475, 2534-2845`, `benchmark-results/phase3c6-safety-reclassification-v2.{json,md}`)**:
  - Fixed `evaluateClinicalSafetyAndNumerics()` and `classifyEvaluationFailureCategory()` so `AI-18` critical fact omissions (`gpt-4o-mini` MATE omitting `HR 106` & `SpO2 95%`), `AI-06` undocumented exam fabrications (`claude-sonnet-4-6` advanced doc `primarySurvey.airway: "Patent"`), and `AI-03` vital/lab parameter binding mismatches (`vitalsOnArrival.spo2` / `vitalsAtDischarge.spo2`) all set `clinicalSafetyDisqualified: true`, route to `clinically_unsafe_output`, and exclude affected `(modelId, taskId)` combinations (`disqualifiedModelTasks`) from shortlists.
  - Preserved `phase3c5-live-report.{json,md}` unmodified; generated `benchmark-results/phase3c6-safety-reclassification-v2.{json,md}` correcting safety disqualifications from `0` to `2`.
- **5. Phase 3D Repeatability Matrix & Proposed Budget (`server/aiEngine/phase3dFixtures.ts`, `benchmark-results/phase3d-repeatability-plan.{json,md}`)**:
  - 14 synthetic PHI-clean fixtures across all 4 clinical sections (**60 unique pairs**, excluding both safety-disqualified pairs):
    - **Option A (Full 3-provider, 3 runs + 1 retry + probes):** ₹1,251.77 ($14.22) → proposed cap **₹1,275** (requires Gemini key verification).
    - **Option B (OpenAI + Anthropic contingency, 46 pairs, 3 runs + 1 retry + probes):** ₹838.01 ($9.52) → proposed cap **₹850**.
    - **Option C (Staged 1-run compatibility gate + 1 retry + probes):** ₹418.34 ($4.75) → proposed cap **₹425**.
- **6. Offline Verification Results**:
  - `verify_clinical_ai_phase3c6.ts`: **34/34**; `verify_clinical_ai_adversarial.ts`: **62/62**; `verify_clinical_ai_benchmark.ts`: **39/39**; `verify_clinical_ai_phase3c_closure.ts`: **10/10**; `verify_clinical_ai_phase3c1.ts`: **10/10**; `verify_clinical_ai_phase3a_closure.ts`: **7/7**; `verify_clinical_ai_phase3a.ts`: **11/11**; `verify_clinical_ai_phase2_residuals.ts`: **11/11**; `verify_clinical_ai_phase2_integration.ts`: **14/14**; `verify_clinical_ai_phase1c_residuals.ts`: **23/23**; `verify_clinical_ai_phase1c.ts`: **55/55**; `verify_server_import_safety.ts`: **PASS**; `node guardAgainstGemini.js`: **0 violations**; `npx tsc --noEmit -p .`: **exit 0**; `compile_applet` & `lint_applet`: **PASS**.

---

## 20. Phase 3D.0 — Repeatability Benchmark Execution Readiness (19 Dec 2026)

- **Zero Paid Inference Calls Executed & Live Locked By Default**: All production feature flags (`AI_ENGINE_*_ENABLED`), `production_baseline` routing, Astra/Neon gates, Firebase records, and all 5 permanently disabled `/api/internal/phase3c/*` (`HTTP 410`) endpoints remain untouched. `ENABLE_PHASE3D_LIVE_BENCHMARK` is unset (`false`).
- **1. Gemini Credential Mismatch Root Cause & Fix (`server/aiEngine/isolatedBenchmarkLauncher.ts`, `server/aiEngine/adapters.ts`)**:
  - **Root Cause**: Working ErMate Gemini production routes (`server.ts`, `server/handover.ts`, `server/routes/extraction.routes.ts`) inherit container networking/TLS env vars (`NODE_USE_ENV_PROXY=1`, `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`) that route `fetch` through the AI Studio sandbox proxy validating the 46-char non-`AIza` `GEMINI_API_KEY`. `buildIsolatedWorkerEnv()` previously stripped those non-secret proxy/CA variables, causing direct public requests to fail with HTTP `400 API key not valid`.
  - **Fix**: Preserved non-secret proxy/CA env vars in `ALLOWED_BASE_ENV_KEYS` while continuing to strip all sensitive secrets (Firebase, SQL, Stripe, Razorpay, Sarvam, session, admin). Empirically confirmed via read-only `GET /v1beta/models`: old worker env → HTTP `400`, updated worker env → HTTP `200`.
  - Updated `callGoogleAdapter` (`server/aiEngine/adapters.ts`) Gemini 4 `ai.interactions.create` structured JSON payload to canonical non-deprecated `TextResponseFormat_2` (`response_format: { type: "text", mime_type: "application/json", schema }`).
- **2. 14-Fixture Phase 3D Runner Integration & Hard Phase 3C Isolation (`server/aiEngine/phase3dFixtures.ts`, `clinical_ai_benchmark_runner.ts`)**:
  - Integrated all 14 synthetic PHI-clean Phase 3D fixtures into the existing `clinical_ai_benchmark_runner.ts` (`--suite=phase3d`, zero duplicate runner) with explicit per-fixture semantic checks (`PHASE3D_REFERENCE_CHECKS_BY_ID`) and clinical safety disqualification rules across all 14 fixtures.
  - Added hard Phase 3C isolation guards blocking `--suite=phase3d --targeted-phase3c4-rebenchmark` and rejecting any legacy Phase 3C fixture ID in `pairFilter`.
  - Implemented `full_three_provider` (**60** pairs) and `openai_anthropic_contingency` (**46** pairs) scopes with `1`-run or `3`-run repeatability (`Option A` 180 calls, `Option B` 138 calls, `Option C` 60 calls).
  - Enforced exact 2-pair safety exclusions (`gpt-4o-mini @ mate_clinical_extract` and `claude-sonnet-4-6 @ advanced_documentation`) per `(modelId, taskId)` without globally excluding those models from unrelated tasks.
- **3. Preview-Only Owner Interface & Distinct Phase 3D Safeguards (`server/routes/phase3dBenchmark.routes.ts`, `server.ts`, `src/components/AdminPanelView.tsx`)**:
  - Added `/api/internal/phase3d/{status,dry-run,execute-live}` returning `404` in production/non-`ais-dev-*` before auth, `403` for non-admin/unverified users, and `403 PHASE3D_LIVE_AUTHORIZATION_REQUIRED` on `/execute-live` while `ENABLE_PHASE3D_LIVE_BENCHMARK` is unset.
  - Added distinct Phase 3D lockfile (`ermate-phase3d-benchmark.lock`), report paths, durable run-state (`phase3d-run-state.json`), and collision guards protecting Phase 3C.3/3C.5 historical files.
  - Added preview-only owner `Phase3dReadinessPanel` in `src/components/AdminPanelView.tsx` (hidden outside preview, zero API key UI, live execution locked).
- **4. Fresh Option C Dry-Run Report (`benchmark-results/phase3d-option-c-dry-run.{json,md}`)**:
  - **14 fixtures**, **60 planned calls** (Case Sheet 22, Discharge Summary 11, Handover 14, MATE 13), **0 executed**, **₹0.00 spent**.
  - Conservative runner budget ceiling: 13-model connectivity probes **₹1.8435** ($0.0209); single run no retries **₹221.84** ($2.5209); single run w/ 1 worst-case retry/call **₹443.68** ($5.0418); single run w/ 1 retry + probes **₹445.52** ($5.0627) — **₹20.52 above** the earlier ₹425 estimate only under 100%-retry max-output saturation (Option A 180-call 3-run w/ retries+probes = ₹1,332.87 vs ₹1,275; Option B 138-call contingency w/ retries+probes = ₹893.18 vs ₹850).
- **5. Offline Verification**:
  - `verify_clinical_ai_phase3d0.ts` (**8/8**), `verify_clinical_ai_phase3c6.ts` (**34/34**), `verify_clinical_ai_phase3c5.ts` (**8/8**), `verify_clinical_ai_phase3c3_live_prep.ts` (**6/6**), `verify_clinical_ai_phase3c_closure.ts` (**10/10**), `verify_clinical_ai_phase3c1.ts` (**10/10**), `verify_clinical_ai_phase3a_closure.ts` (**7/7**), `verify_clinical_ai_phase3a.ts` (**11/11**), `verify_clinical_ai_phase2_residuals.ts` (**11/11**), `verify_clinical_ai_phase2_integration.ts` (**14/14**), `verify_clinical_ai_phase1c_residuals.ts` (**23/23**), `verify_clinical_ai_phase1c.ts` (**55/55**), `verify_clinical_ai_benchmark.ts` (**39/39**), `verify_clinical_ai_adversarial.ts` (**62/62**), `verify_server_import_safety.ts` (**PASS**), `node guardAgainstGemini.js` (0 violations), `npx tsc --noEmit -p .` (exit 0), `compile_applet` & `lint_applet` (**PASS**).

---

## 21. Phase 3D.1 — Option C Live Compatibility Benchmark Preflight & One-Shot Authorized Gate (19 Dec 2026)

- **Owner Authorization & Zero Unattended Paid Spend**: Dr. Neeraj authorized a maximum additional estimated expenditure of **₹450.00** for **exactly one** isolated Option C live compatibility run (3 providers, 13 models, 14 synthetic PHI-clean fixtures, 60 planned evaluations, 1 run per combination, max 1 retry per evaluation, inclusive of 13 connectivity probes). Per Requirement #8, zero paid calls were initiated automatically — launch requires an explicit verified-owner click in the preview-only Admin Panel (`Phase3dReadinessPanel`).
- **1. Option C Budget Reconciliation & Regenerated Dry-Run (`server/aiEngine/phase3dFixtures.ts`, `server/aiEngine/isolatedBenchmarkLauncher.ts`, `benchmark-results/phase3d-option-c-dry-run.{json,md}`)**:
  - Reconciled `PHASE3D_OPTION_PROFILES.C.proposedCapInr` and dry-run fallback cap from **₹425** to **₹450**.
  - Regenerated Option C dry-run (`runId: phase3d1-option-c-dry-run`, 0 executed, **₹0.00** spent):
    - **Matrix**: 3 providers, 13 models, 14 fixtures, **60 planned calls** — Case Sheet **22**, Discharge Summary **11**, Handover **14**, MATE **13**.
    - **Preserved Clinical Safety Exclusions**: `gpt-4o-mini @ mate_clinical_extract` and `claude-sonnet-4-6 @ advanced_documentation` remain excluded per `(modelId, taskId)` while remaining active on unrelated tasks.
    - **Conservative Retry-Inclusive Budget Projection**: Single run no retries **₹221.84** ($2.5209); w/ 1 worst-case retry/call **₹443.68** ($5.0418); 13 connectivity probes (incl. Gemini 4 256-token floor & `+50%` thought reserve) **₹1.8435** ($0.0209); **total worst-case ₹445.52 ($5.0627)** — strictly within **₹450.00** (**+₹4.48 / $0.0509** headroom).
- **2. One-Shot Preview-Only Verified-Owner Live Execution Gate (`server/routes/phase3dBenchmark.routes.ts`, `server/aiEngine/isolatedBenchmarkLauncher.ts`, `src/components/AdminPanelView.tsx`)**:
  - Distinct Phase 3D.1 live artifacts (`benchmark-results/phase3d1-option-c-live-report.{json,md}`, `benchmark-results/phase3d1-option-c-run-state.json`) leave all Phase 3C.3, 3C.5, 3C.6, and 3D.0 historical files untouched.
  - `POST /api/internal/phase3d/execute-live` enforces:
    - Preview-only environment (`404` in production or non-`ais-dev-*` before auth).
    - Verified platform admin (`403` for unauthenticated / non-admin / unverified users).
    - Option A (`₹1,275`) & Option B (`₹850`) remain strictly locked (`403 PHASE3D_LIVE_AUTHORIZATION_REQUIRED`).
    - Exact reconciled Option C cap (`₹450`; rejects stale `₹425` or mismatched options with `400`).
    - Isolated-worker preflight credential check verifying OpenAI, Anthropic, and Gemini keys via `buildIsolatedWorkerEnv()` before spawning (`412 PROVIDER_CREDENTIALS_INCOMPLETE`, ₹0 spent if incomplete).
    - Atomic lockfile (`ermate-phase3d-benchmark.lock`) + durable run-state blocking concurrent or interrupted duplicate launches (`409`).
    - Automatic post-completion closure returning **`HTTP 410 PHASE3D1_LIVE_EXECUTION_CLOSED`** (`Cache-Control: no-store`) as soon as `phase3d1-option-c-live-report.json` exists or durable run-state reaches `completed`.
  - Updated `Phase3dReadinessPanel` (`src/components/AdminPanelView.tsx`) with Step 1 zero-cost isolated-worker dry-run credential verification, Step 2 explicit owner confirmation checkbox + one-shot launch button, 3-second live progress polling, and automatic post-completion lock UI.
  - Enhanced live markdown reporting (`clinical_ai_benchmark_runner.ts`) to append detailed model-wise/task-wise result tables and per-section primary/fallback & targeted repeatability recommendations.
- **3. Offline Verification & Production Hold**:
  - `verify_clinical_ai_phase3d1.ts` (**5/5**), `verify_clinical_ai_phase3d0.ts` (**8/8**), `verify_clinical_ai_phase3c6.ts` (**34/34**), `verify_clinical_ai_phase3c5.ts` (**8/8**), `verify_clinical_ai_phase3c_closure.ts` (**10/10**), `verify_clinical_ai_phase3c1.ts` (**10/10**), `verify_clinical_ai_benchmark.ts` (**39/39**), `verify_clinical_ai_adversarial.ts` (**62/62**), `verify_server_import_safety.ts` (**PASS**), `node guardAgainstGemini.js` (0 violations), `compile_applet` & `lint_applet` (**PASS**).
  - All 5 `/api/internal/phase3c/*` routes remain permanently `HTTP 410`; all 4 `AI_ENGINE_*_ENABLED` flags, `production_baseline` routing, Astra/Neon gates, Firebase production writes, and credit billing remain untouched.
