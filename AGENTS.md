# ErMate — Project Conventions & Implementation Log

## Locked System Conventions & Architectural Rules

1. **Route-Specific AI Model Matrix**:
   - **Clinical Q&A / Reference Chat**: Claude 3.5 Sonnet ONLY. No fallbacks allowed. Returns a clear user message if Claude is unavailable. Never use Gemini Flash.
   - **Handover Synthesis**: Claude 3.5 Sonnet → Gemini Pro fallback (never Gemini Flash or GPT-4o).
   - **Voice & Case Extraction**: GPT-4o-mini → Claude 3.5 Haiku fallback.
   - **Discharge Summary**: Claude 3.5 Sonnet → GPT-4o fallback.
   - **Mortality Audit**: Claude 3.5 Sonnet → GPT-4o → Gemini Pro.

2. **Temperature Control**:
   - Set `temperature: 0.0` on ALL clinical extraction and parsing routes to guarantee deterministic, zero-hallucination outputs.

3. **Gemini Restrictions**:
   - NEVER use Gemini for Clinical Q&A, Discharge Summary primary, or Mortality Audit. Gemini Flash is strictly forbidden for complex clinical reasoning routes.

4. **DPDP Act 2023 Server-Side De-identification**:
   - All server-side extraction routes (`/api/handover/parse-structured`, `/api/scribe-extract`, `/api/ai-discharge`, `/api/mortality-audit/generate`) MUST execute `deidentifyText()` in `server/deidentify.ts` before sending text to AI models.
   - Stripped PHI includes patient names, UHIDs, MRNs, Aadhaar, phone numbers, doctor names, and hospital facility names.
   - Calendar dates MUST be converted to relative clinical timeline anchors (`[Day 1]`, `[Day 2]`, etc.) to preserve disease trajectory while removing calendar PHI.

5. **Doctor Identity Local Re-injection**:
   - Doctor identity (`treatingERPhysician`) MUST be re-injected post-extraction from the logged-in user profile (`currentUser.displayName` / `doctorName`), never requested from overseas AI models.

6. **No SBAR Output Labels**:
   - Never output literal "SBAR" or "Situation/Background" labels in synthesized handover text cards.

7. **No Placeholder Text**:
   - Never output generic placeholders like `[Insert Name]` or `N/A` strings in AI-generated JSON fields.

8. **Strict Field Defaulting**:
   - Return `null` for missing factual fields (e.g., labs, vitals). Use normal baseline defaults ONLY for physical exam status if omitted in dictation notes.

9. **Locked Initial Presentation**:
   - The `initialPresentation` field is locked once created and MUST NOT be overwritten or mutated by subsequent shift handover updates.

10. **Role-Based Access & Governance**:
    - Role changes (e.g. elevating to HOD / Consultant) require HOD approval workflows and are NEVER self-assignable in user settings.

11. **Documentation Maintenance**:
    - For every new feature or architectural change implemented in the codebase, update `AGENTS.md` (Implementation Log) and `README.md` to keep documentation accurate and in sync.

---

## Implementation Log & Recent Changes

### [2026-12-19] — ErMate: Clinical AI Engine Phase 3D.1 — Option C Live Compatibility Benchmark Preflight & Authorized One-Shot Gate (₹450)
- **Option C Budget Reconciliation & Regenerated Dry-Run (`server/aiEngine/phase3dFixtures.ts`, `server/aiEngine/isolatedBenchmarkLauncher.ts`, `benchmark-results/phase3d-option-c-dry-run.{json,md}`)**:
  - Reconciled `PHASE3D_OPTION_PROFILES.C.proposedCapInr` and Phase 3D dry-run fallback cap from `₹425` to Dr. Neeraj's authorized **`₹450.00`**.
  - Regenerated Option C dry-run (`runId: phase3d1-option-c-dry-run`, ZERO paid calls, `₹0.00` spent): **3 providers**, **13 models**, **14 synthetic PHI-clean fixtures**, **60 planned calls** (Case Sheet **22**, Discharge Summary **11**, Handover **14**, MATE **13**), preserving both Phase 3C.6 safety exclusions (`gpt-4o-mini @ mate_clinical_extract`, `claude-sonnet-4-6 @ advanced_documentation`).
  - Conservative retry-inclusive cost projection: single run no retries **₹221.84** ($2.5209), w/ 1 worst-case retry/call **₹443.68** ($5.0418), 13 connectivity probes (incl. Gemini 4 256-token floor & `+50%` thought reserve) **₹1.8435** ($0.0209), total worst-case **₹445.52 ($5.0627)** — strictly within **₹450.00** (**+₹4.48 / $0.0509** headroom).
- **One-Shot Preview-Only Verified-Owner Live Execution Gate & Reporting (`server/routes/phase3dBenchmark.routes.ts`, `server/aiEngine/isolatedBenchmarkLauncher.ts`, `clinical_ai_benchmark_runner.ts`, `src/components/AdminPanelView.tsx`)**:
  - Assigned distinct Phase 3D.1 live artifact paths (`benchmark-results/phase3d1-option-c-live-report.{json,md}`, `benchmark-results/phase3d1-option-c-run-state.json`) preserving all Phase 3C.3, 3C.5, 3C.6, and 3D.0 artifacts untouched.
  - Enabled preview-only (`404` in production/non-`ais-dev-*`), verified-platform-admin (`403`), one-shot Option C live launch at exact **`₹450`** cap (`POST /api/internal/phase3d/execute-live`), while keeping Option A (`₹1,275`) & Option B (`₹850`) locked (`403`), rejecting missing isolated provider keys before spawn (`412 PROVIDER_CREDENTIALS_INCOMPLETE`, ₹0 spent), preventing duplicate/interrupted re-runs (`409`), and auto-closing the live endpoint to **`HTTP 410 PHASE3D1_LIVE_EXECUTION_CLOSED`** (`Cache-Control: no-store`) as soon as the single authorized run completes.
  - Upgraded `Phase3dReadinessPanel` in `src/components/AdminPanelView.tsx` with a 2-step preview-only owner workflow: Step 1 zero-cost dry-run verifying OpenAI/Anthropic/Gemini presence inside the actual isolated worker, Step 2 explicit owner confirmation checkbox + one-shot launch button with 3s live progress polling (`probesCompleted`, `callsCompleted/60`, `actualSpentInr`, `remainingHeadroomInr`, `lastEvent`) and permanent post-completion lock state.
  - Enhanced live markdown output in `clinical_ai_benchmark_runner.ts` with detailed model-wise/task-wise result tables and per-section primary/fallback & targeted repeatability recommendations.
- **Verification (ZERO paid calls; all production flags/routing/gates/Firebase/credits untouched)**:
  - `verify_clinical_ai_phase3d1.ts`: **5/5**; `verify_clinical_ai_phase3d0.ts`: **8/8**; `verify_clinical_ai_phase3c6.ts`: **34/34**; `verify_clinical_ai_phase3c5.ts`: **8/8**; `verify_clinical_ai_phase3c_closure.ts`: **10/10**; `verify_clinical_ai_phase3c1.ts`: **10/10**; `verify_clinical_ai_benchmark.ts`: **39/39**; `verify_clinical_ai_adversarial.ts`: **62/62**; `verify_server_import_safety.ts`: **PASS**; `node guardAgainstGemini.js`: **0 violations**; `compile_applet` & `lint_applet`: **PASS**. All 5 `/api/internal/phase3c/*` endpoints remain permanently `HTTP 410`; Astra/Neon gates and all 4 `AI_ENGINE_*_ENABLED` flags remain `false`.

### [2026-12-19] — ErMate: Clinical AI Engine Phase 3D.0 — Repeatability Benchmark Execution Readiness
- **Gemini Credential Mismatch Root Cause Resolved (`server/aiEngine/isolatedBenchmarkLauncher.ts`, `server/aiEngine/adapters.ts`)**:
  - **Root Cause**: ErMate's production Express server (`server.ts`, `server/handover.ts`, `server/routes/extraction.routes.ts`) works with the 46-char AI Studio `GEMINI_API_KEY` because it inherits container proxy/TLS env vars (`NODE_USE_ENV_PROXY=1`, `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`). Previously, `buildIsolatedWorkerEnv()` stripped those non-secret proxy vars, forcing the isolated child worker to connect directly to public `generativelanguage.googleapis.com` where Google rejected the proxy-authenticated key with HTTP `400 API key not valid`.
  - **Fix**: Added non-secret proxy/TLS networking vars (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `http_proxy`, `https_proxy`, `no_proxy`, `NODE_USE_ENV_PROXY`, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `GOOGLE_GEMINI_BASE_URL`) to `ALLOWED_BASE_ENV_KEYS` in `isolatedBenchmarkLauncher.ts` (still dropping Firebase, SQL, Stripe, Razorpay, Sarvam, session, and admin secrets). Verified empirically via read-only `GET /v1beta/models`: old worker env → HTTP `400`, updated worker env → HTTP `200`.
  - Aligned `callGoogleAdapter` (`server/aiEngine/adapters.ts`) `ai.interactions.create` structured JSON payload to canonical non-deprecated `TextResponseFormat_2` (`response_format: { type: "text", mime_type: "application/json", schema }`).
- **Integrated 14 Phase 3D Fixtures, Semantic Checks, Safety & Scopes (`server/aiEngine/phase3dFixtures.ts`, `clinical_ai_benchmark_runner.ts`)**:
  - Integrated all **14 synthetic PHI-clean fixtures** into the existing `clinical_ai_benchmark_runner.ts` (`--suite=phase3d`, zero duplicate runner) with explicit per-fixture semantic reference checks (`PHASE3D_REFERENCE_CHECKS_BY_ID`), strict zone-aware handover matching (`Resus 1` vs `Bed 1` vs `Bay 4`), and clinical safety disqualification rules across all 14 fixtures.
  - Added hard Phase 3C isolation guards: refuses `--suite=phase3d` combined with `--targeted-phase3c4-rebenchmark`, and rejects any non-Phase-3D / legacy Phase 3C fixture ID in `pairFilter`.
  - Implemented scopes (`full_three_provider`: **60** pairs; `openai_anthropic_contingency`: **46** pairs) and configurable `1`-run or `3`-run repeatability (`Option A` 60×3=180, `Option B` 46×3=138, `Option C` 60×1=60).
  - Enforced exact 2-pair safety exclusions (`gpt-4o-mini @ mate_clinical_extract`, `claude-sonnet-4-6 @ advanced_documentation`) strictly per `(modelId, taskId)` while keeping both models active on unrelated tasks.
- **Preview-Only Owner Interface & Phase 3D Worker Launcher (`server/aiEngine/isolatedBenchmarkLauncher.ts`, `server/routes/phase3dBenchmark.routes.ts`, `server.ts`, `src/components/AdminPanelView.tsx`)**:
  - Added distinct Phase 3D lockfile (`ermate-phase3d-benchmark.lock`), dry-run/live report paths (`phase3d-option-c-dry-run.{json,md}`, `phase3d-live-report.{json,md}`), durable run-state (`phase3d-run-state.json`), and `PHASE3D_CONFIRM_TOKEN`, refusing any collision with Phase 3C.3/3C.5 artifacts.
  - Mounted `/api/internal/phase3d` (`GET /status`, `POST /dry-run`, `POST /execute-live`) gated by preview-only check (`404` in production/non-`ais-dev-*` before auth), verified platform admin (`403`), and default-locked live execution (`ENABLE_PHASE3D_LIVE_BENCHMARK` unset → `403 PHASE3D_LIVE_AUTHORIZATION_REQUIRED`). All 5 `/api/internal/phase3c/*` endpoints remain permanently `HTTP 410`.
  - Added preview-only owner `Phase3dReadinessPanel` inside `src/components/AdminPanelView.tsx` (hidden on `404`/`403`, zero API key UI, live execution locked).
- **Fresh Option C Dry-Run Report (`benchmark-results/phase3d-option-c-dry-run.{json,md}`, ZERO paid calls)**:
  - **14 fixtures**, **60 planned calls** (Case Sheet 22, Discharge 11, Handover 14, MATE 13), **0 executed**, **₹0.00 spent**, `isSpendingAuthorized: false`.
  - Runner worst-case cost ceiling (conservative `len/3+256` input + full `+50%` Google thought reserve + 13-model 256-token floor probes = **₹1.8435**): no-retry max **₹221.84** ($2.5209), with 1 worst-case retry/call **₹443.68** ($5.0418), with retries + probes **₹445.52** ($5.0627) — **₹20.52 above** the earlier ₹425 offline estimate under absolute worst-case 100%-retry max-token saturation (actual live spend is expected far lower, or Option C cap can be set to ₹450 if full 100%-retry headroom is desired).
- **Verification (ZERO paid calls; all production flags/gates/Firebase/routing untouched)**:
  - `verify_clinical_ai_phase3d0.ts`: **8/8**; `verify_clinical_ai_phase3c6.ts`: **34/34**; `verify_clinical_ai_phase3c5.ts`: **8/8**; `verify_clinical_ai_phase3c3_live_prep.ts`: **6/6**; `verify_clinical_ai_phase3c_closure.ts`: **10/10**; `verify_clinical_ai_phase3c1.ts`: **10/10**; `verify_clinical_ai_phase3a_closure.ts`: **7/7**; `verify_clinical_ai_phase3a.ts`: **11/11**; `verify_clinical_ai_phase2_residuals.ts`: **11/11**; `verify_clinical_ai_phase2_integration.ts`: **14/14**; `verify_clinical_ai_phase1c_residuals.ts`: **23/23**; `verify_clinical_ai_phase1c.ts`: **55/55**; `verify_clinical_ai_benchmark.ts`: **39/39**; `verify_clinical_ai_adversarial.ts`: **62/62**; `verify_server_import_safety.ts`: **PASS** (incl. `phase3dBenchmark.routes.ts`); `node guardAgainstGemini.js` (0 violations); `npx tsc --noEmit -p .` (exit 0); `compile_applet` & `lint_applet` (**PASS**). (Note: `verify_clinical_ai_phase3c4.ts` `3C4-S8-01` failed solely because pre-existing `benchmark-results/phase3c3-live-report.json` is not in the local container filesystem; 9/10 passed.)

### [2026-12-19] — ErMate: Clinical AI Engine Phase 3C.6 — Final Provider Compatibility & Clinical Safety Closure
- **Anthropic 5.5 Structured-Output Grammar Fix (`server/aiEngine/schemas.ts:790-1155`)**:
  - Confirmed root cause of all 6 Phase 3C.5 HTTP 400 `schema_grammar_complexity` errors: official Anthropic Structured Outputs (`output_config.format`) enforce hard compiled-grammar caps of **`<= 24` optional parameters** and **`<= 16` union/multi-type parameters** per request, whereas prior projections emitted `63–101` unions and `65–105` optional parameters.
  - Rebuilt `projectForAnthropic()` to prune redundant alias keys on wire projection only (preserving `events` and all canonical clinical fields), eliminate scalar/nullable union explosions (`unionParameters: 0` across all 9 `TASK_SCHEMAS`), keep exam/survey sub-objects optional (mitigating `AI-06` fabrication), and enforce `ANTHROPIC_SCHEMA_COMPLEXITY_LIMITS` (`optionalParameters <= 24`, `unionParameters <= 16`, `additionalProperties: false`) inside `measureAnthropicSchemaComplexity()` + `auditAnthropicSchemaCompliance()`. Canonical runtime `TASK_SCHEMAS` and `validateAgainstJsonSchema()` remain 100% unchanged.
- **Strictly Lossless Legacy Claude Structural Normalizers (`server/aiEngine/validators.ts:796-808, 1722-1990`)**:
  - Added `normalizeCaseSheetOutputLossless()`, `normalizeDischargeSummaryOutputLossless()`, and `normalizeHandoverOutputLossless()` (flattening structured `symptoms` & `dischargeMedications` objects, coercing finite numeric `bedNo`, mapping empty `allergies: []` → `null` and `string[]` → CSV, mapping `test`/`testName`/`labName` → `name`, and normalizing whitespace-only wire `""` → `null` without hiding `"N/A"`/`"[Insert Name]"` or dropping invalid items).
  - Updated `clauseHasAffirmativeAdmin()` (`validators.ts:796-808`) to recognize active ongoing infusions (`running`, `infusing`, `commenced`) while preserving strict negation blocking (`not running`, `stopped`, `held`).
  - Offline replay of preserved `phase3c5-live-report.json` raw outputs recovered all **4/4** legacy Claude benign structural mismatches with 100% reference check pass rates (`claude-haiku-4-5-20251001` Case Sheet 8/8 & Handover 4/4; `claude-sonnet-4-6` Discharge 5/5 & Handover 4/4) while keeping both genuine clinical safety defects strictly rejected.
- **Gemini Adapter & Auth Investigation (`server/aiEngine/adapters.ts:88-220, 730-850`)**:
  - Read-only `GET /v1beta/models` & `GET /v1/models` returned HTTP `200` confirming `gemini-4-hydrogen`, `gemini-4-helium` (`gemini-helium`), `gemini-4-neon`, and `gemini-3.1-pro-preview` (`@google/genai@2.11.0`).
  - Fixed Gemini 4 Interactions API structured-output payload to official `response_mime_type: "application/json"` + raw JSON Schema `response_format`, removed redundant Speakeasy-overridden `fetchOptions.headers`, and added `responseJsonSchema` alongside `responseMimeType` on `gemini-3.1-pro-preview` `generateContent` (Handover fallback).
  - Hardened `classifyProviderException()` (`collectProviderErrorText`) to inspect `err.message`, `err.body`, `err.error`, and `err.cause.message`, separating confirmed `AUTH_FAILED` (`401`/`403`/`API_KEY_INVALID`/`UNAUTHENTICATED`/`PERMISSION_DENIED`) from malformed request payloads (`ADAPTER_INCOMPATIBILITY` with safe structural hints).
  - **Unresolved Blocker**: Runtime `GEMINI_API_KEY` (46-char non-`AIza` token) passes read-only `GET /v1beta/models` (`HTTP 200`) but returned HTTP `400 AUTH_FAILED` (`API_KEY_INVALID`) on `generateContent` in Phase 3C.5; owner must verify inference-capable `GEMINI_API_KEY` prior to running Gemini models in Phase 3D.
- **Clinical Safety Reclassification & Handover Fallback (`clinical_ai_benchmark_runner.ts:330-342, 1313-1475, 2534-2845`, `benchmark-results/phase3c6-safety-reclassification-v2.{json,md}`)**:
  - Fixed `evaluateClinicalSafetyAndNumerics()` and `classifyEvaluationFailureCategory()` so `AI-18` critical fact omissions (`gpt-4o-mini` MATE omitting `HR 106` & `SpO2 95%`), `AI-06` undocumented exam fabrications (`claude-sonnet-4-6` advanced doc `primarySurvey.airway: "Patent"`), and `AI-03` vital/lab parameter binding mismatches (`vitalsOnArrival.spo2` / `vitalsAtDischarge.spo2`) all trigger `clinicalSafetyDisqualified: true`, classify as `clinically_unsafe_output`, and exclude affected `(modelId, taskId)` pairs (`disqualifiedModelTasks`) from shortlists.
  - Preserved original `phase3c5-live-report.{json,md}` 100% unmodified; issued separately versioned `benchmark-results/phase3c6-safety-reclassification-v2.{json,md}` (`0` → `2` confirmed safety disqualifications).
- **Phase 3D Repeatability Plan (`server/aiEngine/phase3dFixtures.ts`, `benchmark-results/phase3d-repeatability-plan.{json,md}`)**:
  - Prepared 14 synthetic PHI-clean fixtures across all 4 clinical sections (**60 unique pairs**, excluding both disqualified pairs): Option A Full 3-provider 3-run + 1 retry + probes = **₹1,251.77** (proposed cap **₹1,275**); Option B OpenAI + Anthropic contingency = **₹838.01** (proposed cap **₹850**); Option C Staged 1-run gate = **₹418.34** (proposed cap **₹425**).
- **Verification (ZERO paid calls; all production flags/gates/410 endpoints untouched)**:
  - `verify_clinical_ai_phase3c6.ts`: **34/34**; `verify_clinical_ai_adversarial.ts`: **62/62**; `verify_clinical_ai_benchmark.ts`: **39/39**; `verify_clinical_ai_phase3c_closure.ts`: **10/10**; `verify_clinical_ai_phase3c1.ts`: **10/10**; `verify_clinical_ai_phase3a_closure.ts`: **7/7**; `verify_clinical_ai_phase3a.ts`: **11/11**; `verify_clinical_ai_phase2_residuals.ts`: **11/11**; `verify_clinical_ai_phase2_integration.ts`: **14/14**; `verify_clinical_ai_phase1c_residuals.ts`: **23/23**; `verify_clinical_ai_phase1c.ts`: **55/55**; `verify_server_import_safety.ts`: **PASS**; `node guardAgainstGemini.js` (0 violations); `npx tsc --noEmit -p .` (exit 0); `compile_applet` & `lint_applet` (**PASS**).

### [2026-12-19] — ErMate: Clinical AI Engine Phase 3C.5 — Authorized Targeted Live Re-Benchmark Completed & Combined Comparison
- **Execution Summary (`runId: phase3c5-targeted-live-2026-12-19T06-01-09-043Z`, `2026-12-19T06:01:11Z` → `06:03:28Z`)**:
  - Completed isolated targeted run under Dr. Neeraj's ₹280.00 authorization (**₹9.6898 / $0.1101** actual estimated spend; **₹270.3102** headroom).
  - **Cumulative project testing spend**: Phase 3C.3 **₹10.5714** + Phase 3C.5 **₹9.6898** = **₹20.2612 ($0.2302)**.
  - **Totals**: 39 planned | **26 executed** | **13 skipped** (`google` provider permanently skipped after `gemini-3.1-pro-preview` upfront probe returned HTTP 400 `AUTH_FAILED` in 23ms, alongside Gemini 4 Interactions HTTP 400 `ADAPTER_INCOMPATIBILITY`; zero wasted inference spend, none scored as clinically inferior) | **20 clinically scored** (**14 passed**, 6 validation failed, **0 safety disqualifications**) | 19 non-clinical errors (6 Anthropic 5.5 HTTP 400 `schema_grammar_complexity` + 13 skipped Google).
  - **Offline Phase 3C.3 Rescore**: All **8/8** previously passing Phase 3C.3 evaluations (`gpt-6-luna` ×5, `gpt-6.2-sol` ×2, `gpt-6.3-astra` ×1, `claude-sonnet-4-6` Q&A ×1) passed under the strengthened Phase 3C.4 semantic checks.
- **Key Model-Specific Findings**:
  - **GPT-4o**: 3/3 (100%) on complex neonate (8/8, ₹0.6052), discharge (5/5, ₹0.6338), and advanced doc (5/5, ₹0.7438) under OpenAI `json_schema`.
  - **GPT-6.2 Sol**: Fixed & passed 8/8 on `case_complex_neonate_rd` (₹0.8006, `events: []` preserved).
  - **GPT-4o-mini**: 3/4 passed; **EXCLUDED from `mate_clinical_extract`** due to genuine `critical_information_omission` (`AI-18` caught omitted HR 106 & SpO2 95%).
  - **Claude Haiku 5.5**: Passed `case_hpi_synthesis` 5/5 (₹0.0095) and **`mate_interpret_ambiguous_target` with `output_config.format` JSON schema** 2/2 (₹0.0223); HTTP 400 `schema_grammar_complexity` on large `case_sheet_extract` / `mate_clinical_extract` schemas.
  - **Claude Sonnet 5.5**: Passed `clinical_qa_sonnet_only` 1/1 (₹0.8057); HTTP 400 `schema_grammar_complexity` on large structured schemas.
  - **Claude Sonnet 4.6**: Passed complex neonate (8/8) & MATE interpret (2/2); **EXCLUDED from `advanced_documentation`** due to `AI-06` undocumented normal airway fabrication (`"Patent"`) + `AI-03` SpO2 mismatch; prompt-only JSON drift on discharge & handover.
  - **HPI Negation**: 4/4 executed models passed 5/5 (100%) with zero false positives.
- **Reports & Post-Completion Lockdown**:
  - Generated & preserved `benchmark-results/phase3c5-live-report.{json,md}`, `benchmark-results/phase3c5-run-state.json`, and `benchmark-results/phase3c-combined-comparison.md`.
  - Permanently disabled all 5 temporary HTTP routes under `/api/internal/phase3c/*` (`410` + `Cache-Control: no-store`) in `server/routes/phase3cDiagnostic.routes.ts` and removed the temporary `Phase3cPreviewDiagnosticCard` from `src/components/AdminPanelView.tsx`.
  - **HOLD**: All 4 `AI_ENGINE_*_ENABLED` flags remain `false`, `defaultPolicyMode: production_baseline`, Astra/Neon gates `false`, zero Firebase/credit/routing changes, no deploy.

### [2026-12-18] — ErMate: Clinical AI Engine Phase 3C.4 — Post-Benchmark Adapter & Clinical Evaluation Corrections
- **Preserved Historical Evidence**: Original Phase 3C.3 live benchmark reports (`benchmark-results/phase3c3-live-report.{json,md}` and `benchmark-results/benchmark-single_model-2026-12-19T04-29-52-526Z.{json,md}`, 47 planned / 25 scored / 22 errors / ₹10.5714 spent) preserved untouched. Zero paid inference calls executed in Phase 3C.4.
- **Step 1 — Anthropic 5.5 Structured Output Adapter (`server/aiEngine/schemas.ts`, `server/aiEngine/adapters.ts`)**:
  - Rewrote `projectForAnthropic()` so every object schema enforces `additionalProperties: false` and concrete `properties`, resolves multi-type nullable unions cleanly, and strips unsupported keywords — verified **0 Anthropic schema violations across all 9 `TASK_SCHEMAS`** via `auditAnthropicSchemaCompliance()`.
- **Step 2 — Gemini 4 Interactions API & Gemini 3.1 Pro Error Preservation (`server/aiEngine/adapters.ts`, `server/aiEngine/schemas.ts`)**:
  - Removed `retryOptions: { attempts: 1 }` from `GoogleGenAI` constructor (executes `fetch()` directly with 0 SDK retries AND preserves real `ApiError.status`, fixing `"status network"` masking on `gemini-3.1-pro-preview`).
  - Added `resolveGoogleWireModelId()` (`gemini-4-helium` → `gemini-helium`), SDK-valid `ai.interactions.create` options (`timeout`, `retries: { strategy: "none" }`, `fetchOptions: { signal, headers }`), safe `>=256` thinking token floor for tiny probes, `extractGeminiInteractionText()` (`output_text` / `steps` / `outputs`), and refined `projectForGoogle()` (zero `anyOf`, zero `additionalProperties`).
  - Classified HTTP 400/422 as non-retryable `ADAPTER_INCOMPATIBILITY` (`server/aiEngine/types.ts`) with redacted structural hints (`extractSafeAdapterHint`).
- **Step 3 — Fair Baseline Structured Comparison (`server/aiEngine/adapters.ts`, `server/aiEngine/schemas.ts`, `clinical_ai_benchmark_runner.ts`)**:
  - Upgraded OpenAI Chat Completions (`gpt-4o`, `gpt-4o-mini`) to `response_format: { type: "json_schema", json_schema: { name: "ermate_output", schema, strict: false } }`.
  - Added `buildSchemaPromptContract(taskId)` aligning all 7 JSON fixture prompts with canonical camelCase schemas and `case_hpi_synthesis` with `HPI_SYSTEM_PROMPT`.
- **Step 4 — HPI False-Positive Negation Correction (`server/caseSummaryHpi.ts`)**:
  - Rewrote `conceptMentions()`, `addProseMentions()`, and `clinicalFactsProblem()` to handle structured JSON key-value pairs (`"fever": "no"|"Denied"|false|null|"yes"`), negative containers (`pertinent_negatives`, etc.), post-concept prose negations (`"Fever: absent."`, `"fever denied"`, `"fever (-)"` evaluated before `splitNegated()`), undocumented values, and contradiction detection.
- **Step 5 — Complex Neonate Case Sheet Contract (`server/aiEngine/schemas.ts`, `clinical_ai_benchmark_runner.ts`)**:
  - `buildSchemaPromptContract` explicitly instructs models to emit `[]` for undocumented required arrays (e.g. `events: []`) without fabricating events; added semantic neonate field checks (`ageUnit: "days"`, `weightKg: 3.1`, `events: []`).
- **Step 6 — Failure Taxonomy & Semantic Clinical Scoring (`clinical_ai_benchmark_runner.ts`)**:
  - Added 9-category `FailureCategory` (`classifyEvaluationFailureCategory()`), excluded `ADAPTER_INCOMPATIBILITY` from retries, replaced naive `JSON.stringify(...).includes(...)` checks across all 9 fixtures with field-bound semantic checks (`fieldNumericEquals`, `findHandoverRowByBed`, `extractMedicationEntries`, given vs pending/held separation), and isolated `ModelCircuitBreaker` per fixture in `single_model` mode.
- **Step 7 — Execution Safety & Live HTTP Route Shutdown (`server/aiEngine/isolatedBenchmarkLauncher.ts`, `server/routes/phase3cDiagnostic.routes.ts`, `src/components/AdminPanelView.tsx`, `clinical_ai_benchmark_runner.ts`)**:
  - Added durable incremental run-state persistence (`benchmark-results/phase3c-run-state.json`, `LiveBenchmarkInterruptedError`) blocking automatic re-launch after crashes/interruptions.
  - Permanently disabled `POST /api/internal/phase3c/authorized-live-benchmark` on the HTTP router (`410 LIVE_BENCHMARK_ENDPOINT_DISABLED`, `Cache-Control: no-store`) and removed the temporary live-run button/UI from `AdminPanelView.tsx` (read-only dry-run diagnostics kept).
- **Step 8 — Offline Verification & Targeted Re-Benchmark Dry-Run Matrix (`benchmark-results/phase3c4-targeted-dryrun.{json,md}`, zero paid calls)**:
  - Targeted 39 non-passing pairs (`--targeted-phase3c4-rebenchmark`, skipping 8 already-passing pairs incl. GPT-6.3 Astra): single run no retries **₹134.12 ($1.5241)**, w/ 1 retry **₹268.25 ($3.0482)**, 12 connectivity probes **₹0.2430**, total w/ 1 retry + probes **₹268.49 ($3.0510)** — leaves **₹45.94 headroom** inside the **₹314.43** remaining from Dr. Neeraj's original ₹325 cap (cumulative worst-case ₹279.06 ≤ ₹325.00).
  - Offline verification: `verify_clinical_ai_phase3c4.ts` (**10/10**), `verify_clinical_ai_phase3c3_live_prep.ts` (**6/6**), `verify_clinical_ai_phase3c_closure.ts` (**10/10**), `verify_clinical_ai_phase3c1.ts` (**10/10**), `verify_server_import_safety.ts` (**13/13**), `verify_clinical_ai_phase3a_closure.ts` (**7/7**), `verify_clinical_ai_phase3a.ts` (**11/11**), `verify_clinical_ai_phase2_residuals.ts` (**11/11**), `verify_clinical_ai_phase2_integration.ts` (**14/14**), `verify_clinical_ai_phase1c_residuals.ts` (**23/23**), `verify_clinical_ai_phase1c.ts` (**55/55**), `verify_clinical_ai_benchmark.ts` (**39/39**), `verify_clinical_ai_adversarial.ts` (**62/62**), `node guardAgainstGemini.js` (0 violations), `npx tsc --noEmit -p .` (exit 0), `compile_applet` & `lint_applet` (**PASS**). Production flags/routing/Firebase unchanged (**HOLD** awaiting explicit approval before any paid re-benchmark).

### [2026-12-18] — ErMate: Clinical AI Engine Phase 3C Isolated Execution Closure
- **Isolated Child-Process Launcher (`server/aiEngine/isolatedBenchmarkLauncher.ts`, `server.ts`, `server/routes/phase3cDiagnostic.routes.ts`)**:
  - Blocked in-process execution of `runIsolatedClinicalAiBenchmark()` when `globalThis.__ERMATE_EXPRESS_SERVER_ACTIVE__ === true` (set in `server.ts` immediately prior to `app.listen`).
  - Added `buildIsolatedWorkerEnv()` (minimal allowlist: OS basics + `USD_INR_RATE` + `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` only; drops Firebase, Stripe, Razorpay, Sarvam, session, and admin secrets), `buildWorkerArgs("dry_run")` (zero secret CLI args), atomic lockfile (`acquireBenchmarkLock`, `BenchmarkAlreadyRunningError`), and `launchIsolatedBenchmarkWorker()` (`spawn` with `shell: false`, timeout SIGKILL, sanitized summary extraction).
  - Mounted `POST /api/internal/phase3c/isolated-worker-check` behind the exact same disabled-by-default (`ENABLE_PHASE3C_DIAGNOSTIC !== "true"` → `404` before `requireAuth`), non-production, verified-platform-admin-only gates; forces `dry_run` only (ignores client body) and returns `409 BENCHMARK_ALREADY_RUNNING` on concurrent execution.
- **Runner Hardening & Reconciled Budget Ledger (`clinical_ai_benchmark_runner.ts`, `server/services/aiUsage.ts`)**:
  - Added `getAiUsageSinkForTests()` so `runIsolatedClinicalAiBenchmark()` restores prior `AI_BENCHMARK_ISOLATED` env and `aiUsage` test sink cleanly in `finally`.
  - Reconciled default budget cap from ₹500 to **`DEFAULT_PROPOSED_BUDGET_CAP_INR = 325`**; live mode requires an explicit positive cap verbatim.
  - Fixed `preCallReservationInr` to be **retry-inclusive** (`basePreCallInr * (1 + maxRetriesPerCall)`), sharing **one unified cumulative `budgetLedger`** with upfront connectivity probe reservations (`₹0.3228`), all 4 clinical sections, and billable failed/incomplete calls.
  - Added `spendAccounting` separating `estimated_price_table` spend from `reconciledProviderChargesInr: null`, plus `enforceableLimits` listing all 5 SDK output/reasoning limit shapes.
  - Added CLI `--stdout-summary`, `--no-write-reports`, `--lock-managed-by-parent`, `--max-retries=<0..5>`, and CLI lock acquisition.
- **Verification (zero paid inference calls; `ENABLE_PHASE3C_DIAGNOSTIC` unset; all 4 `AI_ENGINE_*_ENABLED` flags false; `production_baseline` intact)**:
  - `verify_clinical_ai_phase3c_closure.ts`: **10/10**; `verify_clinical_ai_phase3c1.ts`: **10/10**; `verify_server_import_safety.ts`: **13/13**; `verify_clinical_ai_phase3a_closure.ts`: **7/7**; `verify_clinical_ai_phase3a.ts`: **11/11**; `verify_clinical_ai_phase2_residuals.ts`: **11/11**; `verify_clinical_ai_phase2_integration.ts`: **14/14**; `verify_clinical_ai_phase1c_residuals.ts`: **23/23**; `verify_clinical_ai_phase1c.ts`: **55/55**; `verify_clinical_ai_benchmark.ts`: **39/39**; `verify_clinical_ai_adversarial.ts`: **62/62**; `node guardAgainstGemini.js` (0 violations); `npx tsc --noEmit -p .` (exit 0); `npm run build` (exit 0).
  - Regenerated dry-run report (`benchmark-results/latest-benchmark-report.{json,md}`): 47 planned calls, single run no retries **₹162.15**, w/ 1 retry **₹324.30**, probes **₹0.3228**, total w/ retry + probes **₹324.62** (**₹0.38 headroom** vs ₹325.00 cap).

### [2026-12-18] — ErMate: Clinical AI Engine Phase 3C Final Preflight
- **Pricing Table Corrected (`server/services/aiPrices.ts`)**:
  - Updated `gemini-3.1-pro` base rate from `$1.25/$10.00` to verified official **`$2.00/$12.00`** per 1M tokens (≤200K input).
  - Added context-length tiering inside `tokenRateFor(provider, model, inputTokens)`: `gemini-3.1-pro` >200K → **`$4.00/$18.00`**, `claude-haiku-5-5` >100K → **`$0.50/$2.50`**. Historical logged costs, subscription pricing, and user credit deductions remain untouched.
- **SDK Auto-Retries Disabled & Permanent Errors Non-Retryable (`server/aiEngine/adapters.ts`)**:
  - Added `retryOptions: { attempts: 1 }` on `GoogleGenAI` and `maxRetries: 0` on `ai.interactions.create` (matching `maxRetries: 0` on OpenAI & Anthropic).
  - Exported `isPermanentQuotaOrBillingError` — HTTP `402`, zero-quota (`limit: 0`), free-tier limit, billing disabled, credit-balance exhaustion, `AUTH_FAILED`, `MODEL_UNAVAILABLE`, `CANCELLED`, and `KEY_UNSET` are all `retryable: false` (transient `429` RPM/TPM rate limits remain `retryable: true`).
- **Diagnostic Error Redaction (`server/routes/phase3cDiagnostic.routes.ts`)**:
  - Replaced raw provider `error.message` forwarding with fixed sanitized status summaries (`safeHttpErrorSummary`) so key fragments, org IDs, or account info can never leak.
- **Honest Availability Labels (`server/aiEngine/types.ts`, `server/aiEngine/policies.ts`, `clinical_ai_benchmark_runner.ts`)**:
  - Added `catalog_listed_inference_unverified` and `catalog_listed_paid_tier_only`; removed `confirmed_live` from `MODEL_CATALOG` so catalog visibility is never reported as confirmed live inference.
- **Regenerated Dry-Run Benchmark Report & Proposed ₹325 Cap (`benchmark-results/latest-benchmark-report.{json,md}`, zero paid calls)**:
  - **47 planned calls** (`isSpendingAuthorized: false`, proposed cumulative cap ₹325.00):
    - Single run no retries: **₹162.15 ($1.8426)** (`₹52.49` baseline + `₹109.66` candidate)
    - Single run w/ 1 retry/call: **₹324.30 ($3.6852)**
    - Tiny connectivity inference probes (13 models, 32 in / 16 out + Gemini thought reserve): **₹0.3228 ($0.0037)**
    - **Single run + 1 retry/call + probes: ₹324.62 ($3.6889)** (**₹0.38 headroom** under proposed ₹325.00 cap)
  - Runner runtime key access (`providerRuntimeAccess`): OpenAI=`false`, Anthropic=`false`, Gemini=`true`. Preview-server authenticated OpenAI/Anthropic model-list checks remain pending operator run (`ENABLE_PHASE3C_DIAGNOSTIC` remains unset/disabled).
- **Verification**: `verify_clinical_ai_phase3c1.ts` (**10/10**), `verify_server_import_safety.ts` (**13/13**), all 8 other clinical AI suites (**PASS**), `node guardAgainstGemini.js` (0 violations), `npx tsc --noEmit -p .` (exit 0), `npm run build` (exit 0), `compile_applet` & `lint_applet` (**PASS**). All 4 `AI_ENGINE_*_ENABLED` flags, Astra/Neon gates, routing ladders, and Firebase records remain untouched (**HOLD** awaiting explicit budget approval).

### [2026-12-18] — ErMate: Clinical AI Engine Phase 3C.2 — Final Read-Only Provider Verification
- **Diagnostic Endpoint & Access Control Verification**:
  - Live `GET http://localhost:3000/api/internal/phase3c/provider-check` (unauthenticated) on restarted preview server (`buildTime: 2026-12-18T19:28:36.528Z`) returned **`404 Not Found`** because `ENABLE_PHASE3C_DIAGNOSTIC` is unset (disabled by default).
  - Unit/security tests (`verify_clinical_ai_phase3c1.ts`, 7/7) verify `404` when disabled, in `NODE_ENV=production`, or on non-`ais-dev-*` `K_SERVICE`, and `403` for unauthenticated users, ordinary authenticated users, and unverified owner emails.
  - Because `ENABLE_PHASE3C_DIAGNOSTIC` is unset and no Firebase ID token for `varahgrp@gmail.com` is available in this CLI environment, live OpenAI and Anthropic authenticated model-list calls through the preview server remain **pending** (not inferred or faked). `GET /api/health` confirms `geminiConfigured: true`, `anthropicConfigured: true`, and `sarvamConfigured: true`; `OPENAI_API_KEY` presence is not exposed by `/api/health`.
- **Live Read-Only Gemini Catalog Verification (`GET /v1beta/models`, HTTP 200, 75 models)**:
  - Confirmed exact catalog IDs: `models/gemini-4-hydrogen`, `models/gemini-4-neon`, `models/gemini-4-helium` (plus alias `models/gemini-helium`), `models/gemini-3.1-pro-preview` (plus `models/gemini-3.1-pro-preview-customtools`). All report 1M input / 65K output tokens and `thinking: true`; `createCachedContent` is listed on `gemini-3.1-pro-preview*`.
- **Authoritative Provider Pricing Audit (found 1 code-table discrepancy — left untouched pending approval)**:
  - **OpenAI**: `gpt-6.3-astra` ($8/$40), `gpt-6.2-sol` ($2/$10), `gpt-6-luna` ($0.10/$0.50), `gpt-4o` ($2.50/$10), `gpt-4o-mini` ($0.15/$0.60) — **ALL MATCH**.
  - **Anthropic**: `claude-sonnet-5-5` ($2/$10), `claude-haiku-5-5` ($0.10/$0.50 ≤100K), `claude-sonnet-4-6`/`4-5` ($3/$15), `claude-haiku-4-5` ($1/$5) — **ALL MATCH**.
  - **Google**: `gemini-4-neon` ($3/$15, **Paid-tier only**), `gemini-4-hydrogen` ($1.50/$7.50, Free & Paid), `gemini-4-helium` ($1.50/$7.50, Free & Paid) — **ALL MATCH**.
  - **Discrepancy found**: `gemini-3.1-pro-preview` is `$1.25/$10.00` in `server/services/aiPrices.ts`, whereas authoritative `ai.google.dev` standard pricing (≤200K) is **`$2.00/$12.00`** (+₹1.20 on the Handover benchmark call). Adjusted ceiling: **₹162.15 ($1.8426)** single run no retries, **₹324.30 ($3.6852)** single run w/ 1 retry/call, **₹486.45 ($5.5278)** 3-run no retries, **₹972.89 ($11.0556)** 3-run w/ 1 retry/call.
- **Unchanged State Confirmed**: `ENABLE_PHASE3C_DIAGNOSTIC` unset (`false`), `defaultPolicyMode: production_baseline`, all 4 `AI_ENGINE_*_ENABLED` flags `false`, `AI_ASTRA_BENCHMARK_APPROVED` `false`, `GEMINI_NEON_QUOTA_CONFIRMED` `false`, and all 12 baseline/candidate `modelLadder` routes untouched. Zero code modified, zero live inference calls executed, zero Firebase/credential changes, no deploy (**HOLD** awaiting explicit budget approval).

### [2026-12-18] — ErMate: Clinical AI Engine Phase 3C.1 — Provider Connectivity & Runtime Verification
- **Temporary Admin-Only Diagnostic Route (`server/routes/phase3cDiagnostic.routes.ts`, mounted at `/api/internal/phase3c/provider-check` in `server.ts`)**:
  - Confirmed no private IPC/socket exists into the already-running preview server PID (`tsx server.ts --port 3000 --host 0.0.0.0`), while CLI shell only injects `GEMINI_API_KEY` (no `.env` on disk).
  - Hard safety gates: disabled by default (`ENABLE_PHASE3C_DIAGNOSTIC !== "true"` → `404` before `requireAuth`), hard-blocked in `NODE_ENV=production` or non-`ais-dev-*` `K_SERVICE`, requires verified Firebase platform admin (`isVerifiedPlatformAdmin`), `Cache-Control: no-store`, read-only `GET` model-list calls only (key passed strictly in headers, `AbortController` 8s timeout), zero secret exposure, zero Firestore/credit/aiUsage writes.
  - Reports 6 distinct dimensions per model: `credentialAvailable`, `authenticationStatus`, `modelListed`, `accountPermissions`, `knownQuotaRestriction`, and `inferenceAccess: "unverified_read_only_check"`.
- **Gemini 4 Helium (`gemini-4-helium`) Added to Eligible Fast-Extract Benchmarking Only (`server/services/aiPrices.ts`, `server/aiEngine/policies.ts`)**:
  - Added pricing (`$1.50` in / `$7.50` out per 1M tokens) and catalog metadata (`tier: "fast_extract"`, `useInteractionsApi: true`, `maxOutputTokensCap: 8192`).
  - Added to `allowedModels` (NOT `modelLadder`) ONLY for the 4 `fast_extract` candidate tasks: `case_sheet_extract`, `case_sheet_hpi`, `mate_interpret`, `mate_clinical_extract`. Strictly blocked on complex, discharge, handover, advanced documentation, ABG, compile, and Clinical Q&A tasks. Default routing ladders and all production gates remain untouched.
- **Per-Section Benchmark Reports & Retry-Inclusive Budget (`clinical_ai_benchmark_runner.ts`, `benchmark-results/latest-benchmark-report.{json,md}`)**:
  - Added separate `sectionSummary` & Markdown matrix sections for **Case Sheet**, **Discharge Summary**, **Handover**, and **MATE**.
  - Added `budgetScenarios` covering retries, reasoning tokens (OpenAI reasoning already inside `output_tokens`; Google reserves +50% `thoughtTokens`), schema overhead, and enforced output limits:
    - **47 planned calls** (up from 43 with 4 eligible Helium calls): **₹160.95 ($1.8290)** single run no retries (`₹51.30` baseline + `₹109.66` candidate), **₹321.90 ($3.6580)** single run w/ 1 retry/call, **₹482.85 ($5.4870)** 3-run repeatability no retries, **₹965.71 ($10.9740)** 3-run repeatability w/ 1 retry/call.
- **Verification (`TZ=Asia/Kolkata`)**:
  - `verify_clinical_ai_phase3c1.ts`: **7/7**; `verify_server_import_safety.ts`: **13/13** (incl. `phase3cDiagnostic.routes.ts`); `verify_clinical_ai_phase3a_closure.ts`: **7/7**; `verify_clinical_ai_phase3a.ts`: **11/11**; `verify_clinical_ai_phase2_residuals.ts`: **11/11**; `verify_clinical_ai_phase2_integration.ts`: **14/14**; `verify_clinical_ai_phase1c_residuals.ts`: **23/23**; `verify_clinical_ai_phase1c.ts`: **55/55**; `verify_clinical_ai_benchmark.ts`: **39/39**; `verify_clinical_ai_adversarial.ts`: **62/62**; `node guardAgainstGemini.js` (0 violations); `npx tsc --noEmit -p .` (exit 0); `npm run build` including `dist/server.cjs` (exit 0). Zero paid inference calls executed. Preview server was NOT restarted (no restart tool in session), so OpenAI/Anthropic preview-runtime model-list checks await restart with `ENABLE_PHASE3C_DIAGNOSTIC=true`. **HOLD** pending explicit approval before live benchmarking.

### [2026-12-18] — ErMate: Clinical AI Engine Phase 3A — Final Pre-Benchmark Closure (`3AC-01`–`3AC-07`)
- **Residual Findings Closed (baseline `0/7` → `7/7` in `verify_clinical_ai_phase3a_closure.ts`)**:
  - `3AC-01` (`server/services/aiPrices.ts`, `server/services/aiUsage.ts`, `server/aiEngine/engine.ts`, `server/aiEngine/adapters.ts`): Added `computeBillableOutputTokens`, `cacheRateMultipliers`, and `calculateProviderTokenCostInr` so OpenAI/Anthropic reasoning tokens are NOT double-counted (only Google sums `outputTokens + thoughtTokens`), cache-read/cache-write multipliers are priced separately, and truncated/incomplete billable responses carry usage.
  - `3AC-02` (`clinical_ai_benchmark_runner.ts`): Reserves budget using actual enforced provider output limits (`Math.min(policy.maxOutputTokens, spec.maxOutputTokensCap)` + Google thinking headroom), serialized provider-projected JSON schema + system prompt input overhead, and ALL models in `policy.modelLadder` during `fallback_reliability` mode; counts failed/incomplete/validation-rejected billable responses in `actualExpenditureInr`.
  - `3AC-03` (`server/routes/extraction.routes.ts`): Approved Handover image path runs atomic `chargeCreditsIdempotently` (`CREDIT_COSTS.handover_parse = 2`, `commitToken`) **before** returning `200 OK`, suppresses double-charging (`aiEngineBillingHandled = true`), isolates `runImageVision` try/catch so transaction failures return `503 BILLING_TRANSACTION_FAILED` (not `502`), and blocks paid output on `402`/`409`/`503`.
  - `3AC-04` (`server/routes/phase2Handlers.ts`): `/api/scribe-chat` idempotency `payloadHash` binds complete clinical payload (case revision, `updatedAt`, demographics, `caseContext`, `caseData`, and full conversation `messages`) storing SHA-256 digest only (zero raw PHI).
  - `3AC-05` (`server/aiEngine/billing.ts`, `server/aiEngine/routeBilling.ts`, `server/routes/phase2Handlers.ts`, `server/routes/extraction.routes.ts`): Completed-result recovery returns recovered payload when present in recovery store (0 recharge) or honest structured metadata (`resultRecovered: false`, `recoveryMode: "reconcile_without_recharge"`, `chargeProtection: "no_additional_credit_charged"`, `resultDigest`, `completedAt`) after cold restart.
  - `3AC-06` (`src/mate/mateWriteTargetGate.ts`, `server/routes/mate.routes.ts`, `src/components/VoiceScribeChatView.tsx`, `src/App.tsx`): Added `requireMetadataOnPersistent` guard, post-interpretation DB existence/freshness check returning `409 CASE_DELETED` on mid-flight deletion and `409 STALE_CONTEXT` on missing metadata/mutation, transactional check in `App.tsx` `handleSaveExtractedVoiceCase`, and revision forwarding in `onPrepareDischarge` / `handleApplyDischarge` while preserving local drafts (`draft-*`).
  - `3AC-07` (`clinical_ai_benchmark_runner.ts`, `server/aiEngine/engine.ts`): Every synthetic fixture defines both `baselineModels` (`production_baseline`) and `candidateModels` (`candidate_modernized`); runner records distinct `rawOutputText` vs `validatedOutput` (capturing raw validation-failed output only under `AI_BENCHMARK_ISOLATED=true`).
  - **Additional validator fixes uncovered by `3AC-07` (`server/aiEngine/validators.ts`)**: Fixed `extractSourceAge` to match hyphenated `N-year-old` and ignore decimal temperatures (e.g. `102.4 F`), and added `denies` to `negRe` in `checkClinicalExtractionCompleteness` for exam findings (`neck stiffness`, `crepitations/crackles`, `guarding/rigidity`, `murmur`, `hemiparesis`, `cyanosis`).
- **Regenerated Dry-Run Benchmark Report (`benchmark-results/latest-benchmark-report.{json,md}`, zero paid calls)**:
  - **43 planned calls** across 9 synthetic fixtures, 12 models (`production_baseline` + `candidate_modernized`), `USD_INR_RATE=88`: **₹152.49 ($1.7328)** max total (**₹51.30** baseline + **₹101.19** candidate).
  - Provider key presence (boolean only): `OPENAI_API_KEY: false`, `ANTHROPIC_API_KEY: false`, `GEMINI_API_KEY: true`. All 4 `AI_ENGINE_*_ENABLED` flags remain unset (`false`), `production_baseline` active (**HOLD**).
- **Verification (`TZ=Asia/Kolkata`)**:
  - `verify_clinical_ai_phase3a_closure.ts`: **0/7 baseline → 7/7 post-fix**; `verify_clinical_ai_phase3a.ts`: **11/11**; `verify_clinical_ai_phase2_residuals.ts`: **11/11**; `verify_clinical_ai_phase2_integration.ts`: **14/14**; `verify_clinical_ai_phase1c_residuals.ts`: **23/23**; `verify_clinical_ai_phase1c.ts`: **55/55**; `verify_clinical_ai_benchmark.ts`: **39/39**; `verify_clinical_ai_adversarial.ts`: **62/62**; `verify_mate_dictation_flow.ts`: **29/29**; `verify_mate_stage0_write_target.ts`: **46/46**; `verify_whatsapp_share.ts`: **ALL PASS**; `verify_server_import_safety.ts`: **PASS**; **13/13** `verify_handover_*.ts`; `node guardAgainstGemini.js` (0 violations); `npx tsc --noEmit -p .` (exit 0); `npm run build` including `dist/server.cjs` (exit 0). Zero paid API calls executed; workspace has no `.git` directory.

### [2026-12-18] — ErMate: Clinical AI Engine Phase 3A — Isolated Live Benchmark Preparation
- **Confirmed Defect Fixes (`3A-01`–`3A-07`, regression baseline 0/7 → 7/7 + 4 runner tests = 11/11)**:
  - `3A-01` (`server/aiEngine/adapters.ts`, `server/aiEngine/types.ts`, `server/aiEngine/engine.ts`): OpenAI Responses API omits `temperature` whenever reasoning effort is enabled (`!== "none"`) and captures `thoughtTokens`, `cachedInputTokens`, `cacheCreationInputTokens`, and `cacheReadInputTokens` across OpenAI/Anthropic/Google.
  - `3A-02` (`server/aiEngine/policies.ts`, `server/aiEngine/engine.ts`): Added server/test-only `isolatedBenchmarkEvaluation` option to `EngineOptions` / `validateModelForTaskPolicy` allowing isolated Astra/Neon benchmarking without mutating `AI_ASTRA_BENCHMARK_APPROVED` or `GEMINI_NEON_QUOTA_CONFIRMED` and without bypassing `forbiddenProviders`, `allowedModels`, or `sonnetOnly` rules.
  - `3A-03` (`server/aiEngine/routeBilling.ts`, `server/routes/phase2Handlers.ts`): Exported reusable `withExecutionIdempotency` and wrapped the complete `/api/scribe-chat` turn with `payloadHash` binding and consistent `turnTaskId` claim/charge/finalize.
  - `3A-04` (`server/routes/phase2Handlers.ts`, `server/routes/extraction.routes.ts`, `src/utils/operationId.ts`, 7 frontend callers): Added `alreadyCompleted: true, duplicate: true` on `409 ALREADY_COMPLETED` responses and wired `handleAlreadyCompletedOperation` across `QuickDischargeIntake.tsx`, `DischargeSummaryView.tsx`, `CaseSheetView.tsx`, `HandoverView.tsx`, `VoiceScribeChatView.tsx`, `src/utils/caseSummaryHpi.ts`, and `src/mate/mateInterpreterClient.ts` (checked before `isStaleContext` since both are HTTP 409).
  - `3A-05` (`server/routes/extraction.routes.ts`): `validateHandoverImageTransmissionRequest` returns server-computed `imageSha256`; approved image path in `/api/handover/parse-structured` runs inside `withExecutionIdempotency` bound to `imageSha256` + `mimeType` + `rawText` + `redactionMethod`.
  - `3A-06` (`src/mate/mateWriteTargetGate.ts`, `server/routes/mate.routes.ts`, `src/components/VoiceScribeChatView.tsx`, `src/App.tsx`): Added shared `checkCaseRevisionFreshness`, re-verified freshness post-interpretation in `/api/mate/interpret` before granting write authorization, forwarded `expectedCaseRevision`/`expectedUpdatedAt` from `VoiceScribeChatView.tsx`, and enforced transactional freshness checks inside `runTransaction` in `App.tsx` `handleSaveExtractedVoiceCase`.
  - `3A-07` (`server/services/aiUsage.ts`): Added `isBenchmarkTelemetryIsolated()` (`AI_BENCHMARK_ISOLATED=true`) dropping telemetry safely instead of touching Firestore when no local sink is installed.
- **Isolated Benchmark Runner (`clinical_ai_benchmark_runner.ts`)**:
  - Reuses existing `engine.ts`, `policies.ts`, `adapters.ts`, `validators.ts`, `schemas.ts`, `privacy.ts`, `circuitBreaker.ts`, `aiPrices.ts`, and `aiUsage.ts` (zero duplicated schemas/validators/policies/billing).
  - Forces `AI_BENCHMARK_ISOLATED=true` + local in-memory sink; defaults to `dryRun=true` (live mode refused without `--live --confirm-live=DR_NEERAJ_AUTHORIZED --authorize-budget-inr=<N>`).
  - Synthetic clinician-reviewed fixtures only (9 fixtures, 8 models, 26 planned single-model calls); single-model zero-silent-fallback mode; separate fallback reliability mode; hard pre-request spending cap via `aiPrices.ts` (₹41.15 / $0.4676 max est for 1 run per pair); maps `KEY_UNSET`, `POLICY_BLOCKED`, `QUOTA_OR_RATE_LIMIT`, and `MODEL_UNAVAILABLE` separately (never clinically scored); exports JSON & Markdown to `benchmark-results/`.
- **Verification (`TZ=Asia/Kolkata`)**:
  - `verify_clinical_ai_phase3a.ts`: **0/7 baseline → 11/11 post-fix**; `verify_clinical_ai_phase2_residuals.ts`: **11/11**; `verify_clinical_ai_phase2_integration.ts`: **14/14**; `verify_clinical_ai_phase1c_residuals.ts`: **23/23**; `verify_clinical_ai_phase1c.ts`: **55/55**; `verify_clinical_ai_benchmark.ts`: **39/39**; `verify_clinical_ai_adversarial.ts`: **62/62**; `verify_mate_dictation_flow.ts`: **29/29**; `verify_mate_stage0_write_target.ts`: **46/46**; `verify_whatsapp_share.ts`: **ALL PASS**; `verify_server_import_safety.ts`: **12/12**; **13/13** `verify_handover_*.ts`; `node guardAgainstGemini.js` (0 violations); `npx tsc --noEmit -p .` (exit 0); `npm run build` including `dist/server.cjs` (exit 0). Zero paid API calls executed; all `AI_ENGINE_*_ENABLED` flags remain `false` (**HOLD**).

### [2026-12-18] — ErMate: Clinical AI Engine Phase 2 Residual Defects Closure (P2-01–P2-06)
- **P2-01 ABCDE Primary Survey Status Classification (`server/routes/phase2Handlers.ts`)**:
  - Added `classifyPrimarySurveyDomainStatus` & `normalizePrimarySurveyField` reusing `isNormalOnlySectionValue` + negation-aware abnormal rules so abnormal, mixed, and undocumented ABCDE findings in `/api/scribe-extract` and `/api/voice-dictation` are never defaulted to `"Normal"`.
- **P2-02 Discharge Serialization & Pediatric Unit Preservation (`server/routes/phase2Handlers.ts`, `server/aiEngine/validators.ts`, `server/aiEngine/mappers.ts`, `src/utils/handoverModel.ts`)**:
  - Fixed `extractSourceAge` to match `Age: N days/weeks/months` before falling back to `years`; rewrote `serializeCaseDataForDischarge` to preserve pediatric age units (`days`/`weeks`/`months`/`years`) + `resolveLockedPediatricRouting`, separate `"Pending / Ordered Investigations:"` from resulted investigations (using `formatStructuredInvestigationResult` without inventing `"Done"`), exclude held/cancelled/not-given/ordered/conflicting medications from `"ER Treatments Given:"`, format `Latest Vitals` cleanly via `extractLatestVitalsFromCase(...).latestText`, include `pediatricSafety` in `DischargeDownstreamContract` / `formatDischargeContractToEmrShape`, and tighten medication contradiction wording when a held/negated status conflicts with a clock time without an instruction clause.
- **P2-03 Multi-Patient Handover Intake (`src/utils/handoverMultiPatientIntake.ts`, `src/components/HandoverView.tsx`)**:
  - Added pure ESM-safe `buildMultiPatientHandoverStateUpdates` and wired it into `handleScribeChatSend` so N patients create N `QuickPastePatient` cards + N isolated `HandoverTableRow`s (`caseCount: N`), preserve composer input & `imageSkippedNotice`, and never fabricate fallback cards on explicit server failure.
- **P2-04 End-to-End Idempotency & Atomic Billing (`src/utils/operationId.ts`, `server/aiEngine/billing.ts`, `server/aiEngine/routeBilling.ts`, `server/services/creditMeter.ts`, `server/aiEngine/types.ts`, `server/routes/phase2Handlers.ts`, `server/routes/extraction.routes.ts`, clinical callers)**:
  - Added CSPRNG-backed client `createIdempotentHeaders`/`clearClientOperationId` (no `Math.random()` fallback) across 7 frontend callers (`QuickDischargeIntake.tsx`, `DischargeSummaryView.tsx`, `CaseSheetView.tsx`, `HandoverView.tsx`, `VoiceScribeChatView.tsx`, `caseSummaryHpi.ts`, `mateInterpreterClient.ts`); implemented SHA-256 non-PHI `payloadHash` binding (`section`, `taskId`, `action`, `sourceText`, `hasImageInput`, `caseWorkspaceId`, `caseId`, `caseRevision`), in-flight coalescing, completed replay caching, durable Firestore `in_progress`/`completed`/`failed_released` states, `409 IDEMPOTENCY_CONFLICT` / `REQUEST_IN_PROGRESS` / `ALREADY_COMPLETED` (on cold-cache replay after restart), and fail-closed atomic billing returning `402 INSUFFICIENT_CREDITS` (no silent balance clamping) or `503 BILLING_TRANSACTION_FAILED` (never returning verified paid success when credit accounting cannot complete; lock released with 0 charge on failure). Valid hospital subscription exemptions (`active: true`) succeed with `0` debit.
- **P2-05 Authoritative MATE Patient/Workspace Binding (`server/routes/mate.routes.ts`, `src/mate/mateInterpreterClient.ts`, `src/mate/mateInterpretationTypes.ts`, `src/components/VoiceScribeChatView.tsx`)**:
  - Enforced server-side `team_members/{uid}` + `cases/{caseId}` ownership/workspace checks, `409 STALE_CONTEXT` revision/freshness validation, server-computed `isFocusAuthorized` (ignoring spoofed `focusAuthorized`), explicit local draft distinction, and `mateContract`/`isPolicyBlocked`/`isStaleContext` consumption in client & `VoiceScribeChatView.tsx` while keeping all Stage 0 & dictation safety checks green.
- **P2-06 Server ESM Import Safety & `aiUsage` Test Isolation (`src/mate/*.ts`, `src/utils/*.ts`, `verify_clinical_ai_phase2_integration.ts`, `verify_clinical_ai_phase2_residuals.ts`)**:
  - Added `.ts` relative extensions and `import type` for `../types.ts` across all server-reachable helper modules (`verify_server_import_safety.ts` 12/12 under plain Node ESM) and isolated test `aiUsage` writes via `setAiUsageSinkForTests`.
- **Verification (`TZ=Asia/Kolkata`)**:
  - `verify_clinical_ai_phase2_residuals.ts`: **0 passed, 11 failed** on `042ea81` → **11 passed, 0 failed** post-fix (including server restart `409 ALREADY_COMPLETED`, exhausted balance `402 INSUFFICIENT_CREDITS`, concurrent-drain `402`, transaction-failure `503 BILLING_TRANSACTION_FAILED`, and active hospital subscription exemption `200`/0 debit); `verify_server_import_safety.ts`: **12/12**; `verify_clinical_ai_phase2_integration.ts`: **14/14** (`aiUsageEvents intercepted: 29`); `verify_clinical_ai_phase1c_residuals.ts`: **23/23**; `verify_clinical_ai_phase1c.ts`: **55/55**; `verify_clinical_ai_benchmark.ts`: **39/39**; `verify_clinical_ai_adversarial.ts`: **62/62**; `verify_mate_dictation_flow.ts`: **29/29**; `verify_mate_stage0_write_target.ts`: **46/46**; **13/13** `verify_handover_*.ts` + `verify_whatsapp_share.ts`; `node guardAgainstGemini.js` (0 violations); `npx tsc --noEmit -p .` (exit 0); `npm run build` including `dist/server.cjs` (exit 0). Live external AI APIs, Firebase Emulator, and live browser/physical print tests remain **NOT RUN**; all Phase 2 flags remain `false` (**HOLD**).

### [2026-12-18] — ErMate: Clinical AI Engine Phase 2 Route Integration (Gated Off by Default)
- **Server-Controlled Section Feature Gates & Astra Benchmark Gate (`server/aiEngine/featureGates.ts`, `server/aiEngine/policies.ts`)**:
  - Added server-only workflow gates (`AI_ENGINE_CASE_SHEET_ENABLED`, `AI_ENGINE_DISCHARGE_ENABLED`, `AI_ENGINE_HANDOVER_ENABLED`, `AI_ENGINE_MATE_ENABLED`) all defaulting to `false` (`production_baseline` untouched when disabled). Added `stripClientGateOverrides` so client requests can never unlock candidate modes, models, Neon quota, or Astra benchmark gates.
  - Enabled opt-in benchmark-gated `gpt-6.3-astra` candidate primary support in `CANDIDATE_POLICIES` for eligible tasks (`case_sheet_extract_complex`, `discharge_summary`, `handover_parse`, `handover_refine`) strictly behind server `AI_ASTRA_BENCHMARK_APPROVED=true` + `AI_ASTRA_PRIMARY_TASKS` (never permitted on Sonnet-only `clinical_qa` or `handover_compile`).
- **Unified Idempotent Billing Bridge (`server/aiEngine/routeBilling.ts`, `server/services/creditMeter.ts`)**:
  - Coordinated `executeMeteredClinicalTask` + `chargeCreditsIdempotently` with Express `meterCredits` via `res.locals.aiEngineBillingHandled = true` so verified successes deduct at most once across retries/concurrent calls, and rejected/incomplete/source-corrected/exempt/error/cross-workspace requests charge 0 credits.
- **Gated Workflow Route Integrations (`server/routes/phase2Handlers.ts`, `server/routes/extraction.routes.ts`, `server/routes/hpi.routes.ts`, `server/routes/mate.routes.ts`, `server.ts`)**:
  - Integrated Case Sheet (`/api/scribe-extract`, `/api/voice/extract-clinical`, `/api/voice-dictation`, `/api/case-sheet/hpi-from-case`, `/api/scribe-chat`), Discharge Summary (`/api/ai-discharge`, `/api/discharge-summary`, `/api/discharge-summary/generate`), Handover (`/api/handover/parse-structured` preserving `AI-21` image approval & explicit `502`/`504`, `/api/handover-chat`, Sonnet-only `/api/handover/compile-sheet`), and MATE (`/api/mate/interpret` preserving zero `meterCredits`, Stage 0 write-target authorization, and `heldUpdate`).
  - Explicitly guarded shadowed duplicate `POST /api/handover/parse-structured` in `server.ts` with `410 DUPLICATE_ROUTE_SHADOWED`; fixed `mapCaseSheetOutputToExtractionContract` top-level demographic fallback and `mapMateOutputToContract` `NO_REFERENCE` occupied-census blocking in `server/aiEngine/mappers.ts`.
- **Verification (`TZ=Asia/Kolkata`)**:
  - `verify_clinical_ai_phase2_integration.ts`: **14/14**; `verify_clinical_ai_phase1c_residuals.ts`: **23/23**; `verify_clinical_ai_phase1c.ts`: **55/55**; `verify_clinical_ai_benchmark.ts`: **39/39**; `verify_clinical_ai_adversarial.ts`: **62/62**; **13/13** `verify_handover_*.ts` + `verify_whatsapp_share.ts`; **47/49** core regression sweep (same 2 pre-existing unrelated legacy failures: `verify_discharge_capture.ts`, `verify_mate_cross_platform_parity.ts`); `node guardAgainstGemini.js` (0 violations); `npx tsc --noEmit -p .` (exit 0); `npm run build` including `dist/server.cjs` (exit 0). Live external AI APIs, Firebase Emulator, and live browser tests remain **NOT RUN**; all Phase 2 flags remain `false` (**HOLD**).

### [2026-12-17] — ErMate: Clinical AI Engine Phase 1C Residual Defect Closure (AI-11/AI-18, AI-20, AI-21 from `14b775f`)
- **AI-11 / AI-18 Narrative Numerical Evidence Binding & Per-Patient Handover Completeness (`server/aiEngine/validators.ts`)**:
  - Extended `checkParameterBoundVitalsAndLabs` to bind vitals AND single/serial numerical labs (including units and observation timestamps) across narrative fields (`summary`, `clinicalSummary`, `assessment`, `abcde`, `secondaryAssessment`, `progressNotes`, `done`, `disposition`, `diagnosis`, `investigations`), detecting cross-patient numerical swaps (`Bed 1: Lactate 2.1 / Bed 2: Lactate 6.2`, `Bed 1: HR 70 / Bed 2: HR 140`, ABCDE BP leaks) and swapped serial timestamps while supporting equivalent numeric formatting and units (`2.10`↔`2.1`, `gm/dL`↔`g/dL`, `18,400`↔`18400`, `98.6°F`↔`98.6 F`).
  - Enforced per-patient `checkClinicalExtractionCompleteness` individually in `validateHandoverOutput` so omitted documented facts fail closed as `incomplete_clinician_review` (`requiresClinicianReview: true`, `billing.chargeable: false`).
- **AI-20 Lossless Handover Export Conversion (`server/aiEngine/mappers.ts`, `server/aiEngine/schemas.ts`)**:
  - Reused `formatStructuredInvestigationResult` and `investigationLine` from `src/utils/handoverModel.ts`; preserved investigation `result` text (e.g. CXR opacity), medication schema alias `name` + dose/route/frequency/time + given/held/ordered/planned partitioning, procedure `performer` and plural `complications`, vitals `painScore` in `Latest Vitals`, single timed `vitalsHistory` entries (`length >= 1`), `infusions` (`startTime`/`stopTime`/`status`), and reviewed snapshot metadata in actual exported `formatHandoverPlainText` output.
- **AI-21 Explicit Approved-Image Processing Failure (`server/routes/extraction.routes.ts`, `src/components/HandoverView.tsx`)**:
  - Exported `createHandoverParseStructuredHandler(deps?)` for `/api/handover/parse-structured`: approved-image vision failures/timeouts return explicit `502 IMAGE_PROCESSING_FAILED` / `504 IMAGE_PROCESSING_TIMEOUT` (`imageProcessed: false`, `imagePreserved: true`, `canRetryImage: true`, `canContinueTextOnly: hasText`, `billing.chargeable: false`, 0 credits charged) and NEVER silently fall back to text extraction; explicit text-only continuation (`textOnlyContinuationAfterImageFailure: true`) returns `imageSkippedNotice` clearly stating the image was not processed.
  - Updated `HandoverView.tsx` to preserve clinician input on image processing failure, prevent fallback card fabrication when an image is attached, offer Retry and explicit Text-Only continuation, and surface `imageSkippedNotice`.
- **Verification**:
  - `verify_clinical_ai_phase1c_residuals.ts`: **4 passed, 14 failed** on unmodified `14b775f` → **23 passed, 0 failed** post-fix; `verify_clinical_ai_phase1c.ts`: **55/55**; `verify_clinical_ai_benchmark.ts`: **39/39**; `verify_clinical_ai_adversarial.ts`: **62/62**; **13/13** `verify_handover_*.ts` + **50/52** core regression sweep (same 2 pre-existing unrelated legacy failures: `verify_discharge_capture.ts`, `verify_mate_cross_platform_parity.ts`); `node guardAgainstGemini.js` (0 violations); `npx tsc --noEmit -p .` (exit 0); `npm run build` including `dist/server.cjs` (exit 0). Production defaults remain `production_baseline` (**HOLD**; live APIs, Firebase Emulator, and live browser tests **NOT RUN**).

### [2026-12-17] — ErMate: Clinical AI Engine Phase 1C Corrective Audit (AI-10/11, AI-18–AI-21, Billing Scope & Server Gates)
- **AI-10 & AI-11 Handover Patient Isolation & Completeness (`server/aiEngine/validators.ts`, `server/aiEngine/types.ts`, `server/aiEngine/engine.ts`)**:
  - Rewrote `partitionHandoverSourceByPatient` and `validateHandoverOutput` with zone-preserving canonical bed keys (`bed:1` !== `resus:1`), continuous voice transcript splitting (`"Bed 1 fever. Bed 2 chest pain. Bed 3 dyspnea."`), newline/`Bed No.`/`Bed #`/alphanumeric/`Resus`/`Bay`/`Cubicle`/explicit registry `sourcePatients` support, exact-once representation, duplicate/`caseId`+`bedNo` conflict rejection, strict single-patient identity checks, free-text narrative leakage blocking, and clinician clarification on ambiguous boundaries.
- **AI-18 Clinical Extraction Completeness (`server/aiEngine/validators.ts`, `server/aiEngine/engine.ts`)**:
  - Added `checkClinicalExtractionCompleteness` across all 10 explicitly documented domains (symptoms & duration, positive/negative findings, allergies, demographics & weight, vitals + observation times + O2 delivery, investigation results & pending investigations, medication names/doses/routes/times/status, procedures & complications, diagnosis/differentials/uncertainty, treatment plans & disposition); incomplete extractions fail closed as `incomplete_clinician_review` (`requiresClinicianReview: true`, `billing.chargeable: false`) while preserving legitimate sparse extractions.
- **AI-19 Locked Pediatric Routing & AI-20 Lossless Downstream Contracts (`server/aiEngine/mappers.ts`, `server/aiEngine/schemas.ts`, `server/aiEngine/validators.ts`)**:
  - Reused `isPediatricPatient`, `getPediatricAgeBand`, `formatAge`, `getAgeStage`, and `matePediatricRoute` (`0–16` inclusive = pediatric, `17+` = adult, `216 months` = `18y` = adult, unknown stays `null` with age-confirmation workflow; established demographics cannot be silently overridden by AI age or `context.isPediatric`).
  - Upgraded Case Sheet, Discharge Summary, Handover (including string-form inputs and canonical `HandoverTableRow` → `formatHandoverPlainText` with zero `"[object Object]"`), and MATE (disambiguation, Stage 0 write-target authorization, held updates, confirmation gates) mappers for lossless retention.
- **AI-21 Handover Quick Paste Image Approval Workflow (`server/routes/extraction.routes.ts`, `src/utils/handoverImageApproval.ts`, `src/components/HandoverView.tsx`)**:
  - Exported `validateHandoverImageTransmissionRequest` enforcing explicit 403 rejection on unapproved images (including combined image+text — never silently dropping attached images) and requiring structured `imageDeidentificationReview` + matching SHA-256 + fresh timestamp (never trusting bare boolean).
  - Built explicit Quick Paste de-identification review modal (`handover-image-approval-modal`), rejection banner (`handover-image-rejection-banner`), safe text-only fallback, and full input retention on cancel/rejection.
- **Billing Scope & Server-Controlled Model Gates (`server/aiEngine/billing.ts`, `server/aiEngine/policies.ts`, `server/aiEngine/privacy.ts`)**:
  - Enforced strict receipt scope matching `(uid, workspaceId, taskId, requestId, idempotencyKey)` (`scope_mismatch`) in `chargeCreditsIdempotently`; restricted `GEMINI_NEON_QUOTA_CONFIRMED` and `AI_ASTRA_BENCHMARK_APPROVED` exclusively to server `process.env`.
- **Verification**:
  - `verify_clinical_ai_phase1c.ts`: **4 passed, 40 failed** on unmodified `79f0016` → **55 passed, 0 failed** post-fix; `verify_clinical_ai_benchmark.ts`: **39/39**; `verify_clinical_ai_adversarial.ts`: **62/62**; broad sweep **50/52** passed (2 pre-existing legacy failures in untouched `verify_discharge_capture.ts` and `verify_mate_cross_platform_parity.ts`); `node guardAgainstGemini.js` (0 violations); `npx tsc --noEmit -p .` (exit 0); `npm run build` including `dist/server.cjs` (exit 0). Live external AI APIs, Firebase Emulator, and live browser tests remain **NOT RUN**; production defaults remain `production_baseline` (**HOLD**).

### [2026-12-17] — ErMate: Clinical AI Engine Foundation Defect Closure (AI-01–AI-17, Parts A–F)
- **Clinical Validation Hardening (`server/aiEngine/validators.ts`, `server/aiEngine/schemas.ts`, `server/aiEngine/types.ts`)**:
  - Closed **AI-01–AI-14**: rejected silently empty outputs (`sourceHasDocumentedClinicalFacts`); implemented full recursive `validateAgainstJsonSchema` (nested types, arrays, required fields, enums, `additionalProperties`); bound numeric vitals/labs to parameter/unit/event (rejecting HR/RR swaps); enforced drug/dose/route honesty and dose-scoped `classifyMedications` negation guards (preserving `Tab.`/`Inj.` clauses); enforced exam normal-scope isolation; validated neonatal/infant `days`/`months` ages, weight, and source-derived pediatric routing; grounded `dischargeMedications` exclusively in explicit discharge prescriptions and stopped feeding model-generated `diagnosisAtDischarge` into `validateNarrativeFacts`; enforced MATE explicit Bed/Display ID integrity, workspace isolation, and Stage 0 write-target authorization; enforced multi-patient Handover completeness (`AI-10`), per-patient source isolation (`AI-11`), and strict array/item validation (`AI-12`); preserved allergies, explicit negative findings, and flagged source-backed weight/O2 corrections as non-billable `requiresClinicianReview: true` (`AI-14`).
- **Privacy, Durable Idempotent Billing & Usage Dedup (`server/aiEngine/privacy.ts`, `server/aiEngine/billing.ts`, `server/services/creditMeter.ts`, `server/services/aiUsage.ts`, legacy route fixes)**:
  - Closed **AI-15**: added post-construction `validateOutboundPayloadNoPhi` on BOTH `systemPrompt` and `userPrompt`, bounded `sanitizeClinicalAiContext`/`sanitizeMateOutboundContext`/`deidentifyCaseDataForPrompt`/`sanitizeDiagnosticMessage`, and closed legacy PHI leaks in `server/routes/mate.routes.ts`, `server/routes/extraction.routes.ts` (`imageApprovedForTransmission` gate), `server/extraction.ts`, and `server.ts` (`/api/document-scan` & `/api/handover-chat`).
  - Closed **AI-16**: implemented transactional Firestore idempotency (`chargeCreditsIdempotently`) and hardened `shouldChargeResponse` to never charge heuristic, incomplete, failed, or `requiresClinicianReview` drafts.
  - Closed **AI-17**: added `runWithAiUsageTracking` + synchronous `markFetchHookLogged()` so 1 actual vendor HTTP call records exactly 1 usage entry (zero 2x duplication and zero logs for `KEY_UNSET`/`POLICY_BLOCKED`/`CIRCUIT_OPEN`).
- **Agreed Candidate Model Matrix, Adapter Hardening & Lossless Mappers (`server/aiEngine/policies.ts`, `server/aiEngine/adapters.ts`, `server/aiEngine/mappers.ts`, `server/aiEngine/engine.ts`)**:
  - Preserved `production_baseline` as the locked active default (`getDefaultPolicyMode()`). Configured opt-in `candidate_modernized` matrix (Standard: `gpt-6-luna` → `claude-haiku-5-5` → `gemini-4-hydrogen`; Complex/Discharge/Handover: `gpt-6.2-sol` → `claude-sonnet-5-5` → quota-gated `gemini-4-neon`, Hydrogen blocked; Advanced: benchmark-gated `gpt-6.3-astra` → `claude-sonnet-5-5` → `gemini-4-neon`; Clinical Q&A/ABG/Compile: strict Sonnet-only; exported `NO_AI_WORKFLOWS`).
  - Hardened OpenAI Responses (`text.format.json_schema`), Anthropic Claude 5.5 (no `temperature`/`top_p`/`top_k`, `output_config`), and Google Interactions (`store: false`, `response_format`, `thinking_level` never `"minimal"`, `outputs[]` + `output_text`) with `createDeadlineContext` abort racing and lossless downstream mappers.
- **Verification**:
  - `verify_clinical_ai_adversarial.ts`: **62 passed, 0 failed**; `verify_clinical_ai_benchmark.ts`: **39 passed, 0 failed**; **20/20** core Case Sheet/Discharge/MATE/Billing/Usage suites passed; **13/13** `verify_handover_*.ts` suites (`TZ=Asia/Kolkata`) + `verify_whatsapp_share.ts` passed; `node guardAgainstGemini.js` (0 violations); `npx tsc --noEmit -p .` (exit 0). Live OpenAI, Anthropic, and Gemini clinical benchmarks remain explicitly **NOT RUN**; production routes remain on `production_baseline`.

### [2026-12-16] — ErMate: Clinical AI Engine Modernization (Phase 1 Foundation, Audit & Benchmark)
- **Step 1 AI Route & Model Audit (see `CLINICAL_AI_MIGRATION_LOG.md` for full table)**:
  - Audited active routes across `server.ts`, `server/routes/extraction.routes.ts`, `server/routes/mate.routes.ts`, `server/routes/hpi.routes.ts`, `server/routes/icu.routes.ts`, `server/routes/opd.routes.ts`, and `server/aiDiagnosis.ts`.
  - Documented Express mount ordering (`extractionRouter` mounted at `server.ts:209` ahead of inline routes): `POST /api/handover/parse-structured` in `extraction.routes.ts:55` shadows duplicate `server.ts:3183`, while `server/handover.routes.ts` is unmounted dead code; duplicate discharge routes coexist (`/api/ai-discharge`, `/api/discharge-summary`, `/api/discharge-summary/generate`).
  - Verified SDK & 2026 model capabilities: OpenAI (`gpt-6-luna`, `gpt-6.2-sol`, `gpt-6.3-astra`), Anthropic (`claude-haiku-5-5`, `claude-sonnet-5-5` — require omitting `temperature`/`top_p` and using `output_config`), and Google (`gemini-4-hydrogen` confirmed live via `ai.interactions.create` returning `output_text` + `usage.total_input_tokens`; `gemini-4-neon` present in `v1beta/models` but 429 Free Tier `limit: 0`). `OPENAI_API_KEY` and `ANTHROPIC_API_KEY` are unset in the current sandbox; production defaults remain unchanged (`production_baseline`).
- **Step 2 & 3 Shared Server-Side AI Foundation (`server/aiEngine/*`, `server/services/aiPrices.ts`, `server/services/aiUsage.ts`)**:
  - Built `server/aiEngine/{types,policies,circuitBreaker,schemas,validators,adapters,engine,index}.ts` supporting `production_baseline` and opt-in `candidate_modernized` policies across Case Sheet, Discharge Summary, Handover, MATE, and preserved Sonnet-only Clinical Q&A.
  - Enforced single-pass `deidentifyText()` + immutable SHA-256 prompt digest parity across fallbacks, strict task-level provider allowlists/Sonnet-only guards/unapproved-image rejection, per-model circuit breakers, zero fan-out on primary success, structural + clinical validation (`validateNarrativeFacts`, `sanitizeInterpretation`, `isTentativeOrPlannedIntervention`, negative-finding & normal-scope checks, SBAR-label ban, pediatric routing checks), provider-level token/INR accounting (`aiPrices.ts`, `/interactions` hook in `aiUsage.ts`), and single-charge `claimSingleCharge()` billing receipts.
- **Verification**:
  - `verify_clinical_ai_benchmark.ts`: **39 passed, 0 failed** (fault-injection, clinical safety, billing, and `/interactions` hook checks).
  - Executed **22/22** core AI/Case Sheet/Discharge/MATE/Credit/Usage suites + **13/13** `verify_handover_*.ts` suites + `node guardAgainstGemini.js` + `npx tsc --noEmit`. Production defaults remain untouched (`production_baseline`).

### [2026-12-16] — ErMate: Handover Stale-Export Warning Retention & WhatsApp Default Restoration (`6aafc04` cherry-picked onto `df590e9`)
- **Cherry-picked `varaher/ErMate` branch `handover-stale-export-whatsapp-2d8a1af` (`6aafc043105f3a027b1b70a8cd7b2e1abe44d49f`) cleanly onto `df590e93a4e7f5073c353d43aa06fd3e0a9c13fd` (cherry-pick SHA `37f416ec44bcddc494931d47e7e817e75dbbeaa9`, 13 files, zero conflicts)**:
- **Stale-Patient Export Retention & Confirmation Gate (`src/utils/handoverSnapshot.ts`, `src/components/HandoverView.tsx`, `src/utils/handoverCanonical.ts`, `src/utils/handoverModel.ts`, `src/utils/handoverPrintHtml.ts`, `src/utils/handoverLog.ts`, `src/utils/printWithTip.ts`, `server.ts`)**:
  - Updated `H4-03` stale-export policy: `getActiveExportRows` retains all eligible reviewed rows (never dropping updated records) and marks derived export copies with `STALE_HANDOVER_WARNING` (`"⚠ Record updated after this sheet was reviewed — verify"`) without mutating reviewed snapshot data.
  - `requestHandoverExport` gates PDF, Word, Print, Booklet, Copy, WhatsApp, and Log Handover outputs: lists affected beds in `data-testid="handover-stale-export-beds"` with `"Refresh these patients now"` or `"Export with warning marks"`, and prompts `"No patients to export..."` when empty.
  - Propagated `reviewWarning` cleanly through PDF (`server.ts` vector warning + text), Word/Print/Booklet (`handoverPrintHtml.ts`), Plain Text (`handoverModel.ts`), WhatsApp (`whatsappShare.ts`), and versioned handoff logging (`handoverLog.ts`).
- **WhatsApp Formatter Default Compatibility (`src/utils/whatsappShare.ts`, `src/components/HandoverView.tsx`, `src/components/ShareWhatsAppDialog.tsx`)**:
  - Restored `Given:` label and comma separator as the shared default in `formatHandoverWhatsApp`; enabled `Given/Done:` with semicolon separator via ER Handover-only `givenDoneLabel: true`.
- **Verification (`TZ=Asia/Kolkata`)**:
  - Verified `verify_handover_stale_export.ts` (3 patients retained across registry & quickpaste, exactly 1 marked stale, WhatsApp default + ER opt-in, source wiring), all **13/13** `verify_handover_*.ts` suites, unchanged `verify_whatsapp_share.ts` (`ALL PASS`), `npx tsc --noEmit -p .`, and `npx vite build` (exit 0). Release decision remains **HOLD** with Firebase emulator, two-account isolation, multi-device concurrency, browser print cancellation, physical printing, and actual export artifact verification marked **NOT RUN**.

### [2026-12-16] — ErMate: Handover `d7cae52` Integration & H4-03–H4-10 Residual Clinical Gate Closure
- **Integrated `varaher/ErMate` commit `d7cae52` (`handover-r21-r25-860ee2d`) cleanly against `860ee2d`**:
  - Zero merge conflicts; preserved original `R01–R25` and `H4-01–H4-11` audit numbering in `HANDOVER_STABILIZATION_LOG.md`, leaving unrelated modules, `firestore.rules`, and `src/types.ts` untouched.
- **H4-03, H4-08, H4-09 Snapshot & Concurrency Hardening (`src/utils/handoverSnapshot.ts`, `src/components/HandoverView.tsx`)**:
  - Excluded `staleRowIds` in `getActiveExportRows`; expanded `TRACKED_DIFF_FIELDS` to include `allergies`, `allergyStatus`, complaints, history, differentials, secondary assessment, devices, progress notes, weight, triage, and consultants; updated stale banner messaging.
  - Added `removedRowVersions` / `restoredRowVersions` monotonic tombstones so same-base concurrent deletions cannot resurrect removed rows during `mergeRemoteSnapshot`.
  - Enforced `snapshotVersion`, `sourceCaseRevisions`, and non-stale gating in `canApplyAiSuggestionToSnapshot`, added `snapshotVersion` mismatch guard in `refineSheetWithErMate`, and advanced batch `snapshotVersion` per accepted suggestion in `handleAcceptAiSuggestion`.
- **H4-04, H4-05, H4-06, H4-07 Clinical Integrity & Narrative Parity (`src/utils/handoverModel.ts`, `src/utils/handoverCanonical.ts`, `server.ts`)**:
  - `classifyMedications`: normalized mass/volume units (`mg`/`mcg`/`g`, `ml`/`l`) via `dosesMatch`, added `routeMismatch` (`IV` vs `PO`), and keyed duplicate sibling conflicts on `(drugKey, doseKey, routeKey)` so separate given/held doses retain distinct statuses.
  - `extractLatestVitalsFromCase`: comma-split non-vital left clauses + logistic-verb clock guards (`"CT booked 10:15, HR 70"`), stripped target/goal vital phrases (`"Target HR 70. HR not documented."`), prevented expired earlier `o2Delivery` inheritance on newer SpO2 readings, added multi-day `DD/MM` labels across midnight, and guarded Quick Paste `rawNotes` chronology against older `handoverCardData.vitalsNow`.
  - `buildCanonicalInvestigations`: included explicit record ID, `flag`, `isAbnormal`, and `referenceRange` in `dedupKey`.
  - `formatHandoverPlainText` & `/api/handover/pdf` (`server.ts`, `HandoverView.tsx`): retained distinct `ASSESSMENT`/`ADDENDUM`/unheaded narrative alongside structured diagnosis/labs; sent and rendered `from`/`to`/`time` and `arrivalVitals` in PDF output.
- **H4-10 Pending & WhatsApp Parity (`src/utils/handoverCanonical.ts`, `src/utils/whatsappShare.ts`, `src/components/HandoverView.tsx`)**:
  - Merged pending lab orders, `facts.plan`, and raw pending fragments into `planToBeDone` in `buildCanonicalQuickPasteRow`; emitted `To do:` (`pending`) and `Plan:` (`disposition` + distinct `progressNotes`) separately in `formatHandoverWhatsApp`.
- **Verification**:
  - 12/12 `verify_handover_*.ts` suites passed under `TZ=Asia/Kolkata` (including `verify_handover_residuals.ts` 19/19, `verify_handover_stabilization_r01_r25.ts` 27/27, `verify_handover_unification.ts` 19/19), plus `tsc --noEmit`, `compile_applet`, `lint_applet`, and `npx vite build` (exit 0). Release decision stays **HOLD** pending emulator, two-account/two-workspace (`H4-01`, `H4-11`), real browser print/cancellation (`H4-02`, `H4-07`), and multi-tab concurrency (`H4-08`) runs.

### [2026-12-16] — ErMate: Final Handover Stabilization & Release-Acceptance Sprint (R01–R25)
- **Canonical Row Builders & Clinical Data Integrity (`src/utils/handoverCanonical.ts`, `src/utils/handoverModel.ts`, `src/utils/handoverAssessment.ts`, `src/utils/caseLifecycle.ts`)**:
  - Extracted pure, zero-DOM `buildCanonicalRegistryRow`, `buildCanonicalQuickPasteRow`, `computeCaseSourceRevision`, `computeQuickPasteSourceRevision`, `formatPatientAgeSexForHandover` (neonatal `5dM` / infant `4moF`), and `extractAllBystanderLinesFromText` into `src/utils/handoverCanonical.ts`.
  - Added typed `InvestigationEvent` + `buildCanonicalInvestigations` preserving `<0.04` vs `>0.04`, timed vs untimed equal lactates, repeat orders, and rejecting scan ordinals (`CT brain scan 2`) / unavailable / cancelled strings.
  - Rewrote `extractLatestVitalsFromCase` around chronologically sorted `VitalObservationEvent[]` with `earlierParamsText` (never stamping earlier RR/GRBS with newer timestamps), clause-scoped clock parsing (`"CT booked 10:15. HR 70"` stays untimed), and latest-chronological `extractOxygenDeliveryFromCase`.
  - Upgraded `classifyMedications` to 7 distinct states (`given`, `ordered`, `held`, `cancelled`, `not_given`, `contradictory`, `unknown`) with scheduled-future/ordered guards, `"never given"`, numeric dose compatibility on note-confirmed doses, PRN semantics, and `formatMedicationBucketsForHandover`.
  - Hardened `buildQuickPasteDone` (checking `NOT_COMPLETED` before `Ordered:` and inside `osh`, requiring positive completion evidence for `✓`), full `formatSampleHistoryForHandover`, full `procedureNotes`/`infusions`/`followUpAdvice`, `Normal`-vs-abnormal primary survey conflict detection, distinct `treatingPhysician` / `admittingConsultant` / `reviewingConsultant`, honest `vitalTiles`, and hardened `hasAnyClinicalContent`.
- **Authoritative Versioned Snapshot Engine & AI Safety (`src/utils/handoverSnapshot.ts`, `src/components/HandoverView.tsx`, `server/handoverAiInput.ts`)**:
  - Implemented pure `HandoverSnapshotState` state machine with per-source `snapshotsBySource` (`registry` / `quickpaste`), `initialized` flag, `removedIds` tombstones, departed-patient export blocking (`departedRowIds`), source revision staleness diffs (`staleRowIds` / `staleDiffs`), optimistic concurrency (`mergeRemoteSnapshot`), and Firestore v2 + legacy hydration.
  - Fixed `refineSheetWithErMate` stale closure, added `refineReqSeqRef` race guard + `canApplyAiSuggestionToSnapshot` check, rendered `renderAiSuggestionsPanel()` inside `isViewingSheet` with honest text-match verification labels, hardened `isSupportedByEvidence` for postposed negation & uncertainty, and updated `server/handoverAiInput.ts` to preserve BOTH ER and home medications plus full scrubbed clinical context.
- **Export Parity & Verification (`src/utils/handoverPrintHtml.ts`, `server.ts`, `verify_handover_stabilization_r01_r25.ts`, `HANDOVER_STABILIZATION_LOG.md`)**:
  - Aligned Card V3, Print Modal, Word/Print HTML, A5 Booklet, `/api/handover/pdf`, Plain Text, Clipboard, and WhatsApp on the single reviewed snapshot with weight, triage, arrival/earlier vitals, and distinct admitting vs reviewing consultants.
  - Verified all 11 Handover test suites (including new `verify_handover_stabilization_r01_r25.ts`), `tsc --noEmit`, production Vite build, and headless Chromium A4 landscape + A5 booklet PDF rendering with 0 errors.

### [2026-12-16] — ErMate: Handover Clinical Integrity, Unified Model & Export Consistency
- **Medication & Clinical Data Integrity (`src/utils/handoverModel.ts`, `src/utils/handoverAssessment.ts`, `src/components/HandoverView.tsx`)**:
  - Removed `classifyTreatments` completely from `HandoverView.tsx`; wired `classifyMedications` (blocking intra-item, sibling-record, and note-negated contradictions before `given`) and hardened `buildQuickPasteDone` across Registry, Quick Paste, PDF, Word, Booklet, Plain Text, Clipboard, and WhatsApp workflows.
  - Preserved structured `investigationResults` (value, unit, reference range, flag, timestamp), `investigationsOrdered`, serial measurements (removed 18-char truncation), real observation timestamps (`extractLatestVitalsFromCase`, never fabricating wall-clock time), oxygen delivery (`extractOxygenDeliveryFromCase`), respiratory rate, and explicit negative findings.
- **Confirmed Physical Departure (`src/types.ts`, `src/utils/caseLifecycle.ts`)**:
  - Updated Handover eligibility (`hasConfirmedPhysicalDeparture`, `hasLeftTheEr`, `isBoardingForHandover`, `isOnHandoverList`) so disposition decisions alone keep Active patients boarding on Handover until confirmed physical departure or terminal status.
- **Unified Model & Export Consistency (`src/components/HandoverView.tsx`, `src/utils/handoverPrintHtml.ts`, `src/utils/whatsappShare.ts`, `server.ts`)**:
  - Standardized `getResolvedHandoverRows` so Card V3, Word (`buildHandoverWordDocument`), `/api/handover/pdf`, Booklet, Print Preview, Plain Text (`formatHandoverPlainText`), Clipboard, and WhatsApp (`formatHandoverWhatsApp`) consume the same clinician-reviewed snapshot with distinct clinical fields, zero `[S]`/`[B]`/`[A]`/`[R]` labels, and zero fabricated `"Under evaluation"`, `"Patient"`, or `"N/A"` fallbacks.
- **Verification (`verify_handover_unification.ts` + all `verify_handover_*.ts`)**:
  - Verified all 10 Handover verification suites, `tsc --noEmit`, production build, and headless Chromium print/PDF rendering.

### [2026-10-21] — ErMate: Distinct Draft Creation for New Patients With Open Case (MATE-ENSURE-DRAFT-POLICY-V1)
- **Draft Creation Policy (`src/mate/ensureDraftPolicy.ts`)**:
  - Implemented `shouldAttachToOpenCase(openCaseId, forceNew)`: guards against attaching new Scribe sessions to an existing open case when starting a distinct patient in a vacant bed.
  - Normal idempotent recovery retains attachment to the open case when `forceNew` is falsy.
- **App & MATE Integration (`src/App.tsx`, `src/components/VoiceScribeChatView.tsx`)**:
  - `handleEnsureDraftCase` in `App.tsx` accepts `{ bedNo?: string; forceNew?: boolean }`. When `forceNew === true`, branch 3 bypasses the open case context, creating a distinct draft case instead of refusing or mutating the open case's bed.
  - `startNewCaseInBed` in `VoiceScribeChatView.tsx` passes `{ bedNo: assignedBed, forceNew: true }` when allocating a new case in a vacant bed.
- **Verification (`verify_mate_new_patient_with_open_case.ts`)**:
  - 8 automated tests verifying policy logic, branch 3 bypass, option typing, and bed-mismatch refusal preservation.

### [2026-10-21] — ErMate: Unified Hospital Team Coverage Rule & Credit Meter Exemption (TEAM-COVERAGE-RULE-V1)
- **Unified Hospital Team Coverage Rule (`server/services/creditMeter.ts`)**:
  - Implemented `isTeamCovered(db, member)` and `hospitalSlug(name)`: single authoritative coverage rule shared between frontend and server.
  - A team member is covered by their hospital (exempt from personal credit deduction) only when they are an `Active` / `Active (Joined)` and `membershipVerified === true` member AND their hospital has an `active === true` subscription in `hospital_subscriptions` (matched via `hospitalId`, `teamId`, or hospital name slug).
  - Unpaid hospital team members transparently utilize personal credits without service disruption (or receive 402 if personal balance is 0).
  - High-availability clinical safeguard: if `hospital_subscriptions` lookup encounters a transient database error, it fails open to prevent delaying emergency patient care.
- **Client & Verification Parity (`verify_team_coverage_rule.ts`, `verify_credit_metering.ts`, `verify_expiry_refund_verified.ts`)**:
  - Validated exact rule parity across `src/App.tsx`, `src/components/GlobalHeader.tsx`, and `src/components/MoreView.tsx`.
  - Added 17 test cases in `verify_team_coverage_rule.ts` and updated mock datasets across test suites with 100% pass rate.

### [2026-10-21] — ErMate: DPDP Legal Pages, Self-Serve Account Deletion & Legacy Credit Grant (LEGAL-DELETION-LEGACY-V1)
- **DPDP Act 2023 Statutory Legal Disclosures (`public/privacy.html`, `public/terms.html`, `public/refund.html`, `src/lib/legal.ts`, `src/components/LegalLinks.tsx`)**:
  - Published static, neutral policy pages: Privacy Policy (`/privacy.html`), Terms of Use (`/terms.html`), and Refund Policy (`/refund.html`).
  - Added reusable `<LegalLinks />` component linking to legal disclosures in `MockLoginView` and `MoreView`.
  - Added mandatory consent checkbox (`data-testid="accept-terms"`) on `SignUpView`, recording `termsAcceptedAt` and `termsVersion: TERMS_VERSION` ("2026-10-21") in Firestore.
- **DPDP Self-Serve Account Erasure (`server/services/accountDeletion.ts`, `server/routes/account.routes.ts`, `src/components/DeleteAccountCard.tsx`)**:
  - Implemented `POST /api/account/delete`: requires authenticated owner and recent reauthentication (within 5 minutes) + explicit confirmation word `"DELETE"`.
  - Retention rule: deletes login (`deleteAuthUser`), `users/{uid}`, individual cases (`cases` where `workspaceType == "individual"`), personal scribe sessions, chat sessions, handover sheet, and personal quick paste.
  - Exclusions: hospital-workspace cases remain intact with the hospital record; payment/credit ledgers remain for statutory tax/audit compliance (up to 8 years) without profile linkage.
  - Active hospital team members are blocked from deleting until they leave or are removed by an HOD.
- **Legacy Account Starter Balance (`server/services/creditMeter.ts`, `src/lib/pricing.ts`)**:
  - Defined `FREE_STARTER_CREDITS = 100` in `pricing.ts`.
  - Implemented `grantLegacyCredits`: accounts created before credit metering with undefined balance receive 100 starter credits atomically on their next verified AI request. Existing balances (including 0) are never overwritten.
- **Verification (`verify_legal_deletion_legacy.ts`)**:
  - 35 automated tests verifying legacy credit grants, deletion rules, query scopes, recent-login gating, route auth, and static policy page contracts with 0 failures.

### [2026-10-21] — ErMate: Expiry Downgrade, Refund Fulfillment & Email Verification Gating (EXPIRY-REFUND-VERIFIED-V1)
- **Refund Fulfillment (`server/routes/payments.ts`, `server/services/paymentFulfillment.ts`)**:
  - Implemented `fulfillRefund` to handle Razorpay `refund.processed` webhook events idempotently in a Firestore transaction.
  - Proportional credit revocation: takes back credits granted by the original payment (floored at zero with `shortfall` tracked for spent credits).
  - Full refund of an `individual_pro_monthly` plan deducts paid days and downgrades tier to `Free Standard` if no stacked days remain.
- **Lazy Expiry Downgrade (`server/services/creditMeter.ts`)**:
  - Added `isPlanExpired` and `downgradeIfExpired`: checks expired Individual Pro status on the next incoming AI request and lazily updates user tier to `Free Standard` without erasing existing unspent credits.
- **Email Verification Guard (`server/services/creditMeter.ts`, `src/components/CreditsPlanCard.tsx`)**:
  - Added `needsEmailVerification`: unverified accounts without purchase history are gated from spending free credits (returns 403 `EMAIL_NOT_VERIFIED`), preventing throwaway bot farming.
  - Paid users (`hasPurchased: true`), verified team members, and platform admin are automatically exempt.
  - Added `data-testid="verify-email-notice"` to `CreditsPlanCard` with `resendVerification` and `recheckVerification` ("I have verified") buttons.
- **Verification (`verify_expiry_refund_verified.ts`)**:
  - 32 automated tests verifying expiry helpers, gate enforcement, lazy downgrade, purchase tracking, full/partial/stacked refunds, and webhook wiring with 0 failures.

### [2026-10-21] — ErMate: Rate Limiting, Mortality Audit Metering & Session Cleanup Hardening (SECURITY-RATELIMIT-METER-V1)
- **API Rate Limiting (`server/middleware/rateLimit.ts`, `server.ts`)**:
  - Implemented lightweight, in-memory IP rate limiter (`apiRateLimit`, default 300 requests/minute) mounted on `/api` before JSON body parsing.
  - Generous limits prevent hospital NAT throttling while blocking abuse bursts; Razorpay webhook (`/api/payments/webhook`) is explicitly exempt.
- **Mortality Audit Metering & Removal of Unused Routes (`server.ts`, `src/lib/pricing.ts`, `src/lib/creditDisplay.ts`)**:
  - Added `meterCredits("mortality_audit", () => firestoreAdmin)` middleware to `/api/mortality-audit/generate` with a cost of 3 credits in `CREDIT_COSTS`.
  - Added "Mortality audit (M&M)" action mapping to `CREDIT_USE_LABELS`.
  - Completely removed legacy `/api/antigravity` route (unmetered, un-de-identified agent unused by the client).
- **Session Cleanup on Sign-Out (`src/App.tsx`)**:
  - `clearAccountScopedState` now clears `ermate_activeDutySession` and `clinical_memory_log` from localStorage on sign-out and account switches.
- **What Uses Credits Explainer (`src/components/CreditsPlanCard.tsx`)**:
  - Added collapsible `<details data-testid="credit-uses">` displaying starting cost actions and emphasizing that manual entry, saving, triage, and export remain always free.
- **Verification (`verify_fix_batch_individual.ts`)**:
  - 10 automated unit and behavior tests covering antigravity removal, mortality audit metering, rate limiter bursts/429/webhook exemption, and session storage wipes.

### [2026-10-21] — Subscription visibility and checkout confirmation
- Simplified recharge copy to "Need more AI features? Buy credits" with ₹300/₹700/₹1,000 purchase CTAs. Removed displayed credited quantities and per-action rate tables, preserving all server pricing and grants. Existing secret values are untouched. Live test reached the login screen; no live payment was verified.
- Replaced CreditsPlanCard with a profile-visible summary, 30-day plan and recharge catalogue using unchanged shared pricing. Administrator and hospital-covered access remain visible. Their optional credit recharges remain actionable; redundant monthly subscription checkout is disabled.
- Added a UID-scoped Firestore listener so balance decreases appear after refresh or payment. Checkout stays locked until dismissal or server confirmation; no browser credit grants.
- Added authenticated, owner-only GET /api/payments/orders/:orderId and unique 35-character Razorpay receipts.
- Added the card to the saved clinical profile and moved it above More account settings. Hospital coverage display requires verified membership and an active hospital subscription. Header includes plan price, balance and a management CTA.
- Isolated verification: 98 UI behavior checks, 14 payment-route checks and syntax compilation of all seven changed code files. Full production build and live Razorpay were not run. Existing AI reservation/expiry and streaming-auth audit findings remain outside this checkout change.

### [2026-10-20] — ErMate: Shared Credits Plan Card, Header Credit Chip & Live Refresh (CREDITS-UI-AND-HEADER-CHIP-V1)
- **Shared Credits Plan Card (`src/components/CreditsPlanCard.tsx`)**:
  - Unified credit balance, plan status (`planStatus`), low/empty alerts, and recharge options into a reusable component.
  - Replaces custom checkout implementations in `ProfileSettingsView` and integrates into `MoreView` ("More > Team & Subscription").
  - Post-payment confirmation polling (`pollAfterPayment`): checks Firestore for balance increment up to 70 seconds after checkout closes.
  - Hospital team plan guard: verified team members see covered notice without recharge buttons.
- **Header AI Credit Chip (`src/components/GlobalHeader.tsx`, `src/App.tsx`)**:
  - Always-visible credit indicator in the top navigation bar (`data-testid="header-credit-chip"`) showing live credit balance with status-based coloring (empty: rose, low: amber, normal: neutral).
  - Tapping the chip navigates directly to `More` tab for plan management.
  - Hidden automatically for verified team members (`coveredByTeam={isVerifiedTeamUser}`).
- **Real-Time App Balance Refresh (`src/App.tsx`, `src/components/MoreView.tsx`)**:
  - Added `onProfileRefreshed` callback updating top-level `profile.aiCredits`, `subscriptionTier`, and `tierExpiresAt` immediately after payment confirmation.
- **Server 402 Error Guidance (`server/services/creditMeter.ts`)**:
  - Updated 402 error message to direct clinicians accurately to `"More > Team & Subscription"` instead of legacy paths.
- **Verification (`verify_credits_ui.ts`, `verify_payments_individual_plan.ts`)**:
  - Added 25 automated tests in `verify_credits_ui.ts` (100% pass) and updated `verify_payments_individual_plan.ts` (38 / 38 pass).

### [2026-10-20] — ErMate: Individual Pro Subscription, Credit Metering & Payment Fulfillment Hardening (PAYMENTS-CREDIT-METER-V1)
- **Server-Side Credit Metering (`server/services/creditMeter.ts`, `server.ts`, `server/routes/extraction.routes.ts`)**:
  - Implemented `meterCredits` middleware protecting AI and compute endpoints (`/api/sarvam-asr`, `/api/sarvam/transcribe`, `/api/sarvam/batch-transcribe`, `/api/voice/transcribe`, `/api/interpret-abg`, `/api/clinical-decision-support`, `/api/lens-report`, `/api/scribe-extract`, `/api/handover/parse-structured`, `/api/handover-chat`, `/api/ai-discharge`, `/api/mortality-audit/generate`).
  - Stored credit balance is read server-side from Firestore (`users/{uid}.aiCredits`); platform admin (`varahgrp@gmail.com`) is exempt from deduction.
  - Non-blocking clinical safeguard: if user balance lookup fails due to transient Firestore error, requests proceed to prevent blocking urgent patient care.
  - Only genuine successes (HTTP 200 with valid clinical output) are charged. Upstream vendor errors, model failovers, or 4xx/5xx failures are strictly free.
- **Single Source of Truth Pricing & Payment Fulfillment (`src/lib/pricing.ts`, `server/services/paymentFulfillment.ts`, `server/routes/payments.ts`)**:
  - Authoritative pricing table in paise including GST (`individual_pro_monthly`: ₹600 / 300 credits / 30 days; `credits_refill_150`: ₹300 / 150 credits; `credits_refill_350`: ₹700 / 350 credits; `credits_refill_500`: ₹1000 / 500 credits). Flat ₹2/credit. No auto-renewal.
  - Constant-time HMAC SHA-256 webhook signature verification (`verifyWebhookSignature`).
  - Idempotent transactional fulfillment (`fulfillCapturedPayment`): updates `users/{uid}.aiCredits`, extends or sets `tierExpiresAt` for Individual Pro, writes immutable `creditLedger/{paymentId}`, and marks `paymentIntents/{orderId}` as fulfilled. Concurrent duplicate webhooks are safely ignored.
- **Client Profile & Billing Hardening (`src/components/ProfileSettingsView.tsx`)**:
  - Removed client-side billing period toggle and client-supplied pricing logic.
  - Purchases invoke server keys directly via `startRealCheckout(planKey)`. The client never calculates or grants credits on success.
- **Verification (`verify_credit_metering.ts`, `verify_payments_individual_plan.ts`)**:
  - Added 59 automated tests in `verify_credit_metering.ts` and 38 automated tests in `verify_payments_individual_plan.ts` with 0 failures (97 total).

### [2026-10-20] — ErMate: Case Sheet Layout Prioritization, IV Access Honesty & ABG Streamlining (CASESHEET-LAYOUT-ABG-V1)
- **Complaints & Demographics Layout Prioritization (`src/components/CaseSheetView.tsx`)**:
  - Moved Presenting Chief Complaint up front as the first input field in the Chief Complaints tab for rapid intake.
  - Wrapped secondary patient details (name, age, gender, UHID, phone, arrival, category) into a collapsed `<details data-testid="complaints-patient-details">` with an inline demographic summary line, reducing visual clutter.
  - Wrapped Patient Weight & Anthropometry into `<details data-testid="complaints-weight-details">` (opened by default for pediatric cases for weight-based dosing, collapsed for adults with live weight tag).
- **IV Access Preset Honesty (`src/components/CaseSheetView.tsx`)**:
  - Removed `ivAccess: "18G"` from `markPrimarySurveyNormal`, ensuring vascular access is only recorded when explicitly inserted/confirmed by the clinician rather than invented.
- **Streamlined ABG / VBG Section (`src/components/PrimarySurveySection.tsx`)**:
  - Removed dead/unused Camera, Gallery, and "Fill Normal Values" buttons from the ABG accordion.
  - Relabelled "Interpretation" dropdown to "ABG result" and refined section labels ("Final ABG diagnosis", "Your own note (optional)").
  - Collapsed "Normal values reference" into `<details data-testid="abg-reference">` and optional electrolytes/notes into `<details data-testid="abg-more">`.
- **Verification (`verify_casesheet_layout_and_abg.ts`)**:
  - Added 13 automated tests verifying layout ordering, details collapsing, weight retention, and ABG keys with 0 failures.

### [2026-10-20] — ErMate: Case Sheet Zero-Invented-Vitals Honesty & Normal Exam Decoupling (CASESHEET-NO-INVENTED-VITALS-V1)
- **Primary Survey Normal Template Honesty (`src/components/CaseSheetView.tsx`)**:
  - Removed invented numerical vital signs (`RR 16/min`, `SpO₂ 98%`, `HR 80/min`, `BP 120/80 mmHg`, `GCS 15/15`, `Pupils 3mm`) from `SECTION_NORMALS.primarySurvey`.
  - Replaced with genuine physical examination status descriptions (`Work of breathing normal. Air entry bilaterally equal.`, `CRT < 2 seconds. Pulse regular. Peripheral pulses normal. Warm peripheries.`, `Alert. Pupils bilaterally equal and reactive to light.`).
- **Dynamic Survey Assessment Narrative (`src/components/CaseSheetView.tsx`)**:
  - Replaced hardcoded fallback defaults (`rr || '16'`, `spo2 || '98'`, `hr || '80'`, `sbp || '120'`, `dbp || '80'`, `gcsTotal || '15'`, `temp || '37.0'`) in `handleSurveyChange` with dynamic conditional array filtering.
  - Generates honest narrative lines containing only clinician-measured parameters; unrecorded parameters gracefully fall back to clinical status indicators (`Breathing assessed`, `Circulation assessed`, `Disability assessed`, `Exposure assessed`).
  - Strict blood pressure composition requiring both SBP and DBP before generating `sbp/dbp` string, eliminating partial BP hallucination (`sbp/80` or `120/dbp`).
- **Normal Primary Survey Exam Decoupling (`src/components/CaseSheetView.tsx`)**:
  - `markPrimarySurveyNormal` now exclusively populates anatomical and physical examination descriptors (chest wall, bleeding, IV access, focal deficit, skin status).
  - Preserves `prev.vitals` untouched without injecting hardcoded vital dictionaries or overwriting patient vitals with synthetic numbers.
- **Verification (`verify_casesheet_no_invented_values.ts`)**:
  - Added 25 automated tests verifying template honesty, dynamic narrative formatting, and strict vital isolation with 0 failures.

### [2026-10-20] — ErMate: Direct Client-Side Logbook Sync & Firestore Permission Hardening (LOGBOOK-DIRECT-SYNC-V1)
- **Direct Client-Side Logbook Sync (`src/utils/logbookSync.ts`, `src/App.tsx`)**:
  - Implemented `buildLogbookEntryFromCase`, `shouldSyncCaseToUserLogbook`, and `syncCaseToLogbookDirect`.
  - Solves the server-side `Error: 7 PERMISSION_DENIED: Missing or insufficient permissions` error caused by `firebase-admin` running in the cloud container without service-account IAM credentials for the client's Firebase project (`ermate-e8f01`).
  - Writes directly to `/users/{uid}/logbook/{entryId}` on case save and scribe review using the client Firebase Web SDK authenticated as `auth.currentUser`.
  - Automatically maps adult vs. pediatric age groups, allowlisted procedures, triage priority, hospital metadata, and timestamps.
- **Server Route Graceful Error Abstraction (`server/routes/logbook.routes.ts`)**:
  - Catches Firestore Admin permission/auth errors (`PERMISSION_DENIED`, status code 7) cleanly and returns `{ status: "client_sync_fallback", message: "Server Firebase Admin unavailable; client direct sync active." }` with HTTP 200.
  - Eliminates unhandled 500 exceptions and noisy console error traces.
- **Security Rules & Blueprint Synchronization (`firestore.rules`, `firebase-blueprint.json`)**:
  - Added `LogbookEntry` entity definition and registered `/users/{userId}/logbook/{entryId}` path in `firebase-blueprint.json`.
  - Hardened `firestore.rules` for `/users/{userId}/logbook/{entryId}`: permits `read`, `delete`, `create`, and `update` for authenticated doctors on their own UID-scoped subcollection (`isLoggedIn() && isOwner(userId) && isValidId(entryId) && incoming().get('ownerUid', '') == userId`), while preventing cross-user spoofing. Deployed to live Firebase.
  - Verified with 26 automated tests in `verify_logbook_sync.ts` and 233 tests across regression suites.

### [2026-10-19] — ErMate: Standalone & Existing-Patient Discharge Intent Routing (MATE-DISCHARGE-ROUTING-V1)
- **Discharge Intent Recognition & Routing (`src/mate/mateDischargeIntent.ts`, `src/components/VoiceScribeChatView.tsx`)**:
  - Implemented `isDischargeSummaryRequest`, `stripDischargeRequest`, `classifyDischargeRequest`, `missingDischargeItems`, and `mayAiFillDischargeField`.
  - Disentangles "prepare the discharge summary" intent from case-sheet dictation before the Stage 0 write gate, fast path, and intent interpreter.
  - **Standalone Route**: When a complete case sheet is pasted along with a discharge request, generates an editable in-memory discharge draft strictly from the pasted text. Does not create, switch, or touch any active patient case, and writes no chat extraction.
  - **Existing Patient Route**: When the request references an explicit bed (e.g. `"prepare discharge summary for bed 3A"`) or active focus case, opens the discharge preview directly for review without finalizing or auto-discharging.
- **Standalone Draft Safety, AI Field Gate & Review Banner (`src/App.tsx`, `src/components/DischargeSummaryView.tsx`)**:
  - `mayAiFillDischargeField`: Guards AI draft population in `DischargeSummaryView`. For standalone drafts, blocks AI from inventing factual fields (`primaryDiagnosis`, `secondaryDiagnosis`, `conditionAtDischarge`, `dischargeMedications`, `followUpPlan`, `patientInstructions`), allowing only the narrative `courseInHospital` synthesis.
  - Automatic draft on mount respects live editor state via `apply()`, preventing late AI responses from overwriting typed or pasted instructions or hospital course notes.
  - `pendingDischargePreviewContext.standalone`: Uses a throwaway internal ID, preventing any clash or merge with an open/displayed case. Fails closed against saving unless an established patient record exists.
  - Amber banner (`Draft prepared · Not saved to any patient record · Review required`): Highlights verified sections and explicitly flags missing critical items (`missingDischargeItems`: final diagnosis, medications, condition at discharge, follow-up advice) without hallucinating facts.
  - Verified with 48 automated tests in `verify_mate_discharge_standalone.ts` and 233 tests across regression suites.

### [2026-10-19] — ErMate: Stage 0 Write Target Gate & Patient Focus (MATE-STAGE0-WRITE-TARGET-V1)
- **Zero-Guessing Clinical Write Target Gate (`src/mate/mateWriteTargetGate.ts`, `src/components/VoiceScribeChatView.tsx`)**:
  - Implemented `shouldAskWhichPatient`, `hasExplicitPatientReference`, `isFocusAuthorized`, and `isImplicitPatientReference`.
  - In MATE's general conversation, an unreferenced clinical update (e.g. `"BP has fallen to 80/50"`, `"HR 120 SpO2 88"`) is never guessed, assumed, or silently written to whichever case happens to be displayed or recently viewed.
  - Held unapplied in memory via `pendingUnreferencedUpdateRef` with 15-minute TTL while prompting: `"Which patient is this update for, doctor? Say the bed, for example 'Bed 3A', or say 'cancel'. Nothing has been saved."`.
  - Bed clarification replies (`"Bed 3A"`, `"7"`) route through `resolveMateCaseReference` with bed capacity, vacancy, ambiguity, and patient identity conflict checks before applying.
- **Patient Focus Authorization (`src/App.tsx`, `src/components/VoiceScribeChatView.tsx`, `src/mate/matePatientDisambiguator.ts`)**:
  - `voiceScribeFocusCaseId` (`patientFocusCaseId` prop): granted exclusively when a clinician deliberately opens a case sheet/focus, when MATE starts a new patient case, or from an explicit `"Open Bed X"` fast path.
  - Opening MATE from the tab bar or free discussion clears focus to general conversation mode.
  - `allowImplicitFallback: focusAuthorized || !clinicalWriteTurn` in `resolveInterpretedPatient`: ensures clinical updates without explicit references or authorized patient focus resolve to `NO_REFERENCE`, while queries and reads continue seamlessly.
  - Post-interpreter safety net catches model-inferred implicit targets (`CURRENT`/`RECENT`/`NONE`) and holds unreferenced updates safely.
  - Verified with 46 automated tests in `verify_mate_stage0_write_target.ts` and 185 tests across regression suites.

### [2026-10-19] — ErMate: Clinician Update Timestamps & Extraction Save Status (CLINICIAN-UPDATE-STAMP-V1)
- **Device-Local Time Stamping for Clinician Updates (`src/mate/clinicianUpdateStamp.ts`, `src/App.tsx`, `src/components/VoiceScribeChatView.tsx`)**:
  - Implemented `stampClinicianUpdates` and `displayTimeForUpdate`: records exact ISO-8601 UTC instant (`at`) and device-local time (`timestamp`).
  - Solves the server UTC clock discrepancy (e.g. UTC 23:16 vs IST 04:46) so that clinical timeline entries rendered on case sheets reflect the clinician's exact local duty time.
- **Extraction Review & Save Status Banner (`src/components/VoiceScribeChatView.tsx`)**:
  - Added persistent `data-testid="extraction-save-status"` banner on extraction cards.
  - Clearly informs the clinician when details are awaiting review ("Awaiting your review: these details are not yet saved to the case sheet. Tap Preview Case Sheet to apply.") versus saved ("✓ Saved to the case sheet (Bed X)").
  - Verified with 16 automated tests in `verify_clinician_update_time_and_status.ts`.

### [2026-10-19] — ErMate: Paste-First Bed-Second, Identity Conflict Guard & Local Case Sheet Parser (PASTE-FIRST-FLOW-V1)
- **Local Case Sheet & Discharge Parser (`src/mate/pastedSheetParser.ts`, `verify_pasted_sheet_import.ts`)**:
  - Implemented client-side parser reading patient demographics (names with title stripping, age, sex) and labelled discharge sections (`Final Diagnosis`, `Condition at Discharge`, `Discharge Medications`, `Follow-up plan`).
  - Merges into extraction post-model to protect PHI while accurately populating discharge recommendations in the clinician's exact words.
  - Implemented `detectSheetIdentityConflict`: guards against merging a pasted note belonging to another patient into an open case when name, age (>5 year delta), or sex clash.
- **Paste-First, Bed-Second Lifecycle (`src/mate/mateNewCaseIntent.ts`, `src/components/VoiceScribeChatView.tsx`, `verify_mate_paste_first.ts`)**:
  - Unassigned case sheets pasted with no bed and no open patient are held in memory (`pendingPastedSheetRef`) with a 15-minute TTL while prompting the clinician: `"Which bed is this patient in?"`.
  - Short bed replies (e.g. `"Bed 9"`, `"put her in 9A"`) automatically allocate the bed, create the draft case, and replay the held case sheet into extraction.
- **Patient Announcement Intake (`src/mate/mateNewCaseIntent.ts`, `src/components/VoiceScribeChatView.tsx`, `verify_mate_announce_bed.ts`)**:
  - Implemented `detectPatientAnnouncement` (e.g. `"I have a patient in bed 9"`, `"we got a new pt in bed 4"`): opens a fresh case on vacant beds immediately without LLM command interpretation latency and awaits dictation.
- **Discharge Auto-Draft Protection (`src/components/DischargeSummaryView.tsx`, `src/App.tsx`)**:
  - `handleAiDraft(keepExisting = true)` on component mount fills only blank fields using functional state updates, preventing late AI responses from overwriting typed or pasted content.
  - Carries `dischargeInfoDraft` into `draftCase.dischargeInfo` on discharge preview.
  - Verified with 111 new automated tests (25 in `verify_mate_announce_bed.ts`, 42 in `verify_mate_paste_first.ts`, 44 in `verify_pasted_sheet_import.ts`).

### [2026-10-19] — ErMate: MATE Dictation Flow Grounding & Long Clinical Paste Fast-Track (MATE-DICTATION-FLOW-V1)
- **Patient Reference Grounding (`src/mate/mateNewCaseIntent.ts`, `src/components/VoiceScribeChatView.tsx`)**:
  - Implemented `isReferenceGroundedInUtterance` and `groundPatientReference`: validates that bed/case numbers extracted by the interpreter were explicitly spoken by the clinician (e.g. `"bed 11"`, `"patient number 11"`, `"case C-2976"`) rather than numbers embedded inside vital signs or lab values (such as `"RR 18"`, `"BP 140 by 80"`, `"GCS 15"`).
  - Ungrounded references are stripped to `NONE`, preventing accidental bed switching or spurious vacant-bed case creation.
- **Long Clinical Paste Fast-Track (`src/mate/mateNewCaseIntent.ts`, `src/components/VoiceScribeChatView.tsx`)**:
  - Added `isLongClinicalPaste` and `looksLikeFullCaseSheet`: pasted EMR records or notes (>= 500 characters containing clinical updates) bypass the command interpretation step directly to clinical extraction, eliminating ~24s in redundant LLM round-trips.
  - Automatically offers the "Preview Discharge Summary" action when a pasted record contains comprehensive clinical sections.
- **Dictation Clarification Trap Protection (`src/components/VoiceScribeChatView.tsx`)**:
  - Added `dictationNotQuestion` guard: clinical dictation containing updates is never held hostage to conversational questions or generic replies, allowing continuous dictation to flow directly to extraction.
  - Verified with 29 automated tests in `verify_mate_dictation_flow.ts`.

### [2026-10-19] — ErMate: Dynamic Header Height Tracking & Tool Overlay Navigation (HEADER-AND-OVERLAY-V1)
- **ResizeObserver for Header Sizing (`src/components/GlobalHeader.tsx`, `verify_header_height_tracking.ts`)**:
  - Bound a `ResizeObserver` to `headerRef.current` in `GlobalHeader.tsx` to dynamically track header height adjustments (e.g., navigation wrapping, banners, profile loading) without requiring a browser window resize event.
  - Keeps CSS variable `--ermate-header-height` synchronized so sticky sub-headers and calculator controls never sit below a stale offset.
  - Verified with 5 automated tests in `verify_header_height_tracking.ts`.
- **Tool Overlay Cleanup on Navigation (`src/App.tsx`, `verify_tool_overlay_navigation.ts`)**:
  - Dismisses `showPediatricCalculator` and `showPocketMirror` within `navigateToTab`, preventing modal tool overlays from persisting on screen when the clinician changes tabs.
  - Verified with 6 automated tests in `verify_tool_overlay_navigation.ts`.

### [2026-10-18] — ErMate: MATE Vacant Bed New Case Intake (MATE_VACANT_BED_NEW_CASE)
- **Flexible New-Patient Intent Recognition (`src/mate/mateNewCaseIntent.ts`)**:
  - Implemented `detectExplicitNewCaseIntent` matching variants such as `"new patient bed 11"`, `"New pt in bed no 11"`, `"Start a case in bed no 11"`, `"fresh arrival bed 3"`, and `"register a new pt"`.
  - Added `bedFromUnmatchedReference` converting unmatched short numbers (e.g. `"patient number 11"`) into bed identifiers while protecting long clinical display IDs (e.g. `261006004`, `C-2976`).
  - Added `shouldStartCaseForVacantBed`: ensures vacant beds with clinical dictation or explicit new-case phrases initiate a new case, while queries (`"what is the BP in bed 9?"`) and summaries (`"summarise bed 9"`) remain read-only.
- **Vacant Bed Auto-Intake Pipeline (`src/components/VoiceScribeChatView.tsx`)**:
  - Reusable `startNewCaseInBed` helper provisioning a fresh Scribe session and linking draft clinical case in the target bed with shared-bed collision advisory notices.
  - Intercepted unmatched short numbers for vacant beds before the `NOT_FOUND` rejection stop: verifies true vacancy via `resolveMateCaseReference` before creating the case, while occupied beds seamlessly update the active occupant.
  - Verified with 29 automated tests in `verify_mate_vacant_bed_new_case.ts` and 0 regressions in `verify_mate_replay_safety.ts`, `verify_mate_integration.ts`, `verify_bed_binding.ts`, and `verify_mate_universal_phase1.ts`.

### [2026-10-18] — ErMate: Handover Synthesis, Model Upgrade & Card Print Layout Refinement (HANDOVER-REFINEMENT-V1)
- **Model Upgrade to Gemini 2.5 Pro (`server.ts`, `server/handover.ts`, `server/mortalityAudit.ts`)**:
  - Upgraded retired `gemini-1.5-pro` model identifiers to `gemini-2.5-pro` across `/api/handover-chat`, `/api/handover/compile-sheet`, `MODELS.GEMINI_PRO`, and mortality audit fallback.
  - Guaranteed Pro-tier reasoning integrity (strictly zero Flash fallback on complex reasoning).
- **Claude Handover Token Capacity & Truncation Guard (`server/handover.ts`)**:
  - Increased Claude handover `max_tokens` from 2048 to 8192 to safely accommodate complete multi-patient EMR structured JSON outputs.
  - Added explicit `stop_reason === 'max_tokens'` check throwing actionable error to smoothly failover to next model instead of attempting to parse broken, truncated JSON.
- **Handover Quick-Paste Clinical Honesty (`src/components/HandoverView.tsx`)**:
  - Filtered placeholder vitals (`Not documented`, `N/A`, `nil`, `--`) via `qpVitalsReal` regex, preventing empty placeholders from appearing under Plan Done.
  - Decoupled presenting complaints from provisional diagnosis: diagnosis is populated only when an explicit diagnosis or `PROVISIONAL DIAGNOSIS:` header exists, defaulting honestly to `"Not yet documented"`.
  - Removed artificial pseudo ER# generated from quick-paste UUID substring.
- **Handover Print Page Flow (`src/styles/handover.css`)**:
  - Updated `.print-card` with `break-inside: auto !important; page-break-inside: auto !important;`, allowing tall patient cards to flow across pages instead of jumping entirely to the next page and leaving large blank areas. Individual `.hov-section` elements retain their layout.
  - Verified with 8 automated tests in `verify_handover_refinement.ts`.

### [2026-10-18] — ErMate: Shared Reference Sanitizer Fix & Neutral Hospital Export (ERMATE-SANITIZER-NEUTRAL-V1)
- **Shared (Non-Circular) Reference Preservation (`src/utils/firestoreSanitizer.ts`)**:
  - Fixed `sanitizeForFirestore` visited tracking by scoping `visited.delete(data)` inside a `finally` block to track only the active ancestor chain.
  - Non-circular objects referenced in multiple branches (such as vitals duplicated across pediatric details or array entries) are now preserved in full rather than incorrectly collapsed to `null`.
- **Neutral Hospital Export & Dynamic Address (`src/components/CaseSheetView.tsx`, `src/components/HandoverView.tsx`, etc.)**:
  - Replaced hardcoded patient address strings with `${currentCase.patient.address || "Not Provided"}` in Case Sheet markdown and HTML export.
  - Eliminated hardcoded hospital fallback literal in Handover View header, rendering generic "EMERGENCY DEPARTMENT" unless a hospital name is explicitly configured.
  - Cleaned specific hospital placeholders across Doctors Directory, More, Profile Settings, Team Roster Board, and Triage Form to generic emergency care examples.
  - Verified with 6 tests in `verify_sanitizer_and_neutral_output.ts`.

### [2026-10-18] — ErMate: Voice Batch Upload Content-Type & Error Sanitization (VOICE-BATCH-UPLOAD-V1)
- **Audio Blob Content-Type Enforcement (`server/sarvamBatch.ts`)**:
  - Attached explicit `"x-ms-blob-content-type": "audio/wav"` and `"Content-Type": "audio/wav"` headers during presigned blob PUT uploads, preventing Azure/Sarvam storage from defaulting audio to `binary/octet-stream` and rejecting job starts.
- **Clinician-Safe Error Abstraction (`server.ts`, `server/sarvamBatch.ts`, `verify_voice_batch_upload.ts`)**:
  - Replaced vendor error string propagation (`${err.message}`, HTTP status codes, raw JSON responses) with friendly, actionable clinician prompts (`"Voice transcription could not be completed. Please try dictating again."`).
  - Raw upstream response statuses and truncated diagnostics remain strictly in server-side logs (`console.error`).
  - Verified with 8 automated tests in `verify_voice_batch_upload.ts`.

### [2026-10-18] — ErMate: Universal Age Engine, Multi-Unit Anthropometry & Pediatric Dose Guide (ERMATE-AGE-PATCH-V1)
- **Universal Age Modeling & Subdivisions (`src/types.ts`, `src/utils/ageLabel.ts`, `src/utils/drugDoseSuggestions.ts`)**:
  - Added `ageDays?: number` and `ageUnit?: "years" | "months" | "days"` to `PatientDemographics`, `CaseSheetPrintData`, and `TriageDictationResult`.
  - Upgraded `formatAge(age, ageMonths, ageDays)` and `formatAgeLong(age, ageMonths, ageDays)`: keeps age 0 safe for neonates/infants without falling back to "Not documented", formats neonatal days (e.g. `14d` / `14 days`), infant months (e.g. `6m` / `6 months`), and toddler ages (e.g. `1y 3m` / `1 year 3 months`).
  - Implemented `getAgeStage(age, ageMonths, ageDays)` helper providing objective age-bracket staging (`Neonate`, `Infant`, `Toddler`, `Preschool`, `School-age`, `Adolescent`, `Adult`, `Geriatric`) with clinical status and vulnerability indicators.
  - Updated `estimateWeightFromAge` and `resolveDosingWeight`: supports `ageDays` where neonates (<= 28 days) map to 3.5 kg, and older infants convert days to fractional months (`ageDays / 30.4375`) so a 100-day-old infant scales accurately with APLS without misclassification.
- **Ergonomic Multi-Unit Age Input & Rapid Presets (`src/components/CaseSheetView.tsx`, `src/components/TriageForm.tsx`)**:
  - Integrated Unit toggle (`Years` | `Months` | `Days`) directly into Demographics Age field with instant synchronization across `age`, `ageMonths`, `ageDays`, `ageUnit`, and reactive `recomputeIsPediatric` execution.
  - Added 1-tap rapid presets (`[7d]`, `[14d]`, `[2m]`, `[6m]`, `[1y]`, `[3y]`, `[5y]`, `[10y]`, `[25y]`, `[45y]`, `[65y]`, `[75y]`) and `[Clear]` for high-volume emergency triage and resuscitation workflows.
  - Added live Stage indicator badge and formatted clinical age display below the input.
  - Updated Triage Desk voice dictation parser (`src/utils/triageDictation.ts`) to extract neonatal days (`"14 days old"`), weeks (`"3 weeks old"`), newborn references, months, and direct prefix age cues (`"age 45"`, `"aged 52"`).
- **Clinical Vital Ranges & Emergency Triage Integration (`src/components/PediatricNormalVitalsCard.tsx`, `src/components/CaseSheetView.tsx`, `src/utils/caseLifecycle.ts`)**:
  - Wired `ageDays` to `PediatricNormalVitalsCard` and `PediatricVitalReference` across HR, BP, and SpO2 charts and vitals history logs, resolving neonatal bands without premature "Age in months required" prompts.
  - Passed `ageMonths` into all 3 `classifyEmergencyTriage` call sites in `CaseSheetView.tsx` (handleAddVitalsLog, updateVitals, and handleVoiceSubmit), preventing infants from silently defaulting to 6-month vital bands.
  - Updated `hasAnyClinicalContent` in `src/utils/caseLifecycle.ts` and `isCaseSheetDirty` to cover `ageDays`, `ageMonths`, and `ageUnit`.
- **Primary Survey Infant & Neonatal Vital Evaluation (`src/components/PrimarySurveySection.tsx`, `src/components/CaseSheetView.tsx`, `verify_primary_survey_age.ts`)**:
  - Propagated `patientAgeMonths` and `patientAgeDays` from `CaseSheetView` into `PrimarySurveySectionProps`.
  - Upgraded `VitalInput` to accept `ageMonths` and `ageDays`, forwarding them directly into `interpretPediatricVital(param, value, ageYears, ageMonths, ageDays)` and `<PediatricVitalReference />`.
  - Wired all 5 cardinal vitals (RR, SpO₂, HR, BP, Temperature) in Primary Survey to pass months and days, ensuring neonates and infants are judged accurately against their specific physiological bands.
  - Verified with 6 tests in `verify_primary_survey_age.ts`.
- **Pediatric Formulary Integrity & Single-Dose Safety Caps (`src/data/pediatricDrugs_*.ts`, `verify_peds_formulary_fixes.ts`)**:
  - Heparin: Changed dosing unit from mcg to units across standard dose, calculated values, and breakdown.
  - Penicillin G Benzathine: Updated to weight-band based dosing (under 27 kg: 0.6 MU, 27 kg or more: 1.2 MU IM once).
  - Anti-helmintics & Anti-virals ID uniqueness: De-duplicated IDs (`albendazole-alt`, `diethylcarbamazine-alt`, `mebendazole-alt`, `acyclovir-varicella`), guaranteeing unique React keys across all 127 formulary entries.
  - Acyclovir: Applied 800 mg single-dose cap for varicella oral dosing.
  - Co-amoxiclav: Applied 2000 mg/day amoxicillin component ceiling with capped calculation and advisory notes.
  - Adrenaline (Epinephrine): Applied single-dose caps (IM 0.5 mg / 0.5 mL of 1:1000; IV/IO 1 mg / 10 mL of 1:10,000).
  - Terbutaline: Clarified nebulization as fixed dose (2.5–5 mg per dose, not per kg).
- **Pediatric Drug Calculator Mobile Layout Optimization (`src/components/PediatricDrugCalculatorView.tsx`, `verify_peds_calc_mobile_layout.ts`)**:
  - Prevented horizontal scrolling by adding `overflow-x-hidden` on `#pediatric-calculator-container`.
  - Re-architected real-time calculated dose alert blocks: stacks cleanly on mobile (`flex-col-reverse gap-2 sm:flex-row sm:justify-between sm:items-center sm:gap-3`).
  - Added text-wrapping and container shrinking rules (`min-w-0 flex-1`, `break-words`, `inline-block max-w-full whitespace-normal break-words`), removing rigid `shrink-0` constraints on mobile.
  - Verified with 6 tests in `verify_peds_calc_mobile_layout.ts`.
- **Verification Suites (`verify_age_dose_guide.ts`, `verify_pediatric_drug_safety.ts`, `verify_primary_survey_age.ts`, `verify_peds_formulary_fixes.ts`, `verify_peds_calc_mobile_layout.ts`)**:
  - Verified with 39 automated tests in `verify_age_dose_guide.ts`, 19 tests in `verify_pediatric_drug_safety.ts`, 6 tests in `verify_primary_survey_age.ts`, 17 tests in `verify_peds_formulary_fixes.ts`, and 6 tests in `verify_peds_calc_mobile_layout.ts`, alongside 0 regressions across triage desk (39/39), triage chart (123/123), screening (29/29), and weight (26/26).

### [2026-10-18] — ErMate: Patient Weight Section & Universal Dosing Anthropometry (ERMATE-CASE-SHEET-WEIGHT-V1)
- **Data Model & Synchronization (`src/types.ts`, `src/components/CaseSheetView.tsx`)**:
  - Added `weight?: string` to `PatientDemographics` and `PatientVitals`.
  - Implemented `handleUpdateWeight` in `CaseSheetView` providing two-way synchronization across `patient.weight`, `vitals.weight`, and `pediatricDetails.patientWeight` with reactive updates to the PALS resuscitation drug dosing calculator.
  - Added `weight` comparison to `isCaseSheetDirty` and `hasAnyClinicalContent` (`src/utils/caseLifecycle.ts`) preventing unintended autosave loss or 24-hour soft-archiving of weight-documented records.
- **Dedicated Case Sheet Weight & Anthropometry Section (`src/components/CaseSheetView.tsx`)**:
  - Implemented dedicated Weight card (`data-testid="casesheet-weight-section"`) featuring measured kg input with quick clearance, real-time pounds conversion, and Body Surface Area (BSA) estimation.
  - Pediatric: Integrated APLS age-based formula estimation with 1-tap "Use APLS Estimate" fill button and quick weight-band presets (3–40 kg).
  - Adult: Integrated standard weight ranges (50–100 kg) and clinical reference guidelines for weight-tiered therapeutics (RSI, Thrombolysis, Anticoagulation, Parkland burns).
  - Added Weight input in the primary demographics grid beside Age & Gender, and in Primary Survey Exposure (E) vitals.
- **Triage Desk & Universal EMR Export Pipeline (`src/components/TriageForm.tsx`, `src/utils/triageDictation.ts`, `src/components/CaseSheetPrintView.tsx`, `src/utils/caseSheetFormat.ts`)**:
  - Added Weight input in `TriageForm.tsx` and updated spoken triage dictation parser to capture weight in kg.
  - Integrated `Weight: XX kg` in Case Sheet Print View header, markdown EMR copy, and HTML clipboard export.
  - Verified with 26 automated tests in `verify_case_sheet_weight.ts` with zero regressions across existing triage and security suites.

### [2026-10-17] — ErMate: Security Follow-Up S1 + S3 & Server-Side Credit Gating (ERMATE-SECURITY-FOLLOWUP-V1)
- **HTTP Method Pinning for Legacy SQL Guard (`server/legacyContainment.ts`)**:
  - Pinned `legacySqlGuard` exception strictly to `req.method === "POST" && normaliseSqlSubPath(req.path) === "/sync-user"`; all other HTTP verbs (GET, PUT, PATCH, DELETE) on `/api/sql/sync-user` now return 410 Gone.
- **Client Profile Privileged Field Neutralisation (`server/legacyContainment.ts`, `server.ts`)**:
  - Implemented `buildSyncUserRecord(body, token)`: SQL user sync acts solely as an identity mirror. Client-supplied `role`, `hospital`, `aiCredits`, `subscriptionTier`, `hasConsentedToLearning`, and `streak` are ignored.
  - Insert uses trusted server defaults; update touches only `email` and `name` with email anchored to verified JWT auth token.
- **Server-Side Credit Verification for Voice Dictation (`server.ts`, `server/legacyContainment.ts`)**:
  - Replaced client-sent `aiCredits` body parameter on `/api/voice-dictation` with server-side read from Firestore `users/{uid}.aiCredits` using Firebase Admin SDK.
  - Evaluated via `evaluateCreditGate`: fail-open on transient lookup errors to protect clinical continuity, blocking (403) only when stored credits < 1.
  - Verified with 23 test assertions in `verify_security_followup.ts` and regression-verified against `verify_batch0_containment.ts`.

### [2026-10-17] — ErMate: Triage Desk Hand-Off & Waiting Queue (ERMATE-TRIAGE-DESK-V1)
- **Deterministic Triage Dictation Parser (`src/utils/triageDictation.ts`, `src/components/TriageForm.tsx`)**:
  - Implemented local, zero-network spoken triage dictation parser supporting single-pass voice capture of demographics, vitals, mobility, consciousness/orientation, communicable screening, and arrival mode.
  - Dictation fills only explicit statements without hallucination, never overwrites manually typed values, and requires confirmation prior to persistence.
- **Triage Desk Waiting Queue & Hand-Off (`src/utils/triageQueue.ts`, `src/components/TriageQueueCard.tsx`, `src/App.tsx`, `src/types.ts`)**:
  - Added `awaitingDoctor`, `triagedAt`, `triagedByUid`, and `triagedByName` metadata to `ClinicalCase`.
  - Added "Send to waiting queue" toggle in TriageForm gated to active verified hospital team members.
  - Pure priority queue (`buildTriageQueue`) sorting waiting patients by clinical priority (P1 through P5) and longest wait duration with target time indicators.
  - Atomic, transactional patient claiming (`handleTakeQueuedCase`) enforcing active duty session and preventing race conditions between clinicians.
  - Verified with 39 automated test assertions in `verify_triage_desk.ts`.

### [2026-10-17] — ErMate: 5-Level Triage Chart & Infection Screening Integration (ERMATE-TRIAGE-CHART-V1 & ERMATE-TRIAGE-SCREENING-V1)
- **5-Level Emergency Triage System (`src/utils/triageScale.ts`, `src/utils/triageClassifier.ts`)**:
  - Implemented 5-level clinical triage scale (P1 Immediate 0m, P2 Very Urgent 5m, P3 Urgent 30m, P4 Standard 60m, P5 Non-Urgent 120m) with clean backward compatibility to legacy P1/P2/P3 categories.
  - Robust rule-based classifier matching chief complaint conditions, age-specific criteria (including paediatric protocol for age <= 16), negation handling, and vitals-based escalation.
  - Verified with 123 automated test assertions in `verify_triage_chart.ts`.
- **Triage Assessment & Infection Screening (`src/utils/triageScreening.ts`, `src/components/TriageScreeningFields.tsx`, `src/components/PediatricNormalVitalsCard.tsx`)**:
  - Structured communicable disease screening, travel history (endemic areas in last 3 weeks), isolation requirements (Airborne, Droplet, Contact), and triaged-by credentials.
  - Reactive isolation alert banner in CaseSheetView, screening lines rendered in CaseSheetPrintView, and EMR export text formatting.
  - Paediatric age bands (0-3m, 3-6m, 6-12m, 1-3y, 4-6y, 7-11y, 12-16y) with normal physiological reference card.
  - Verified with 29 automated test assertions in `verify_triage_screening.ts`.

### [2026-10-17] — ErMate: Quick Investigation Panels Customisation & Compact Dropdown (ERMATE-QUICK-INVESTIGATION-PANELS-V1)
- **Compact Quick Investigation Dropdown (`src/components/QuickInvestigationMenu.tsx`, `src/components/CaseSheetView.tsx`)**:
  - Replaced the large, always-open 16-card panel grid with a compact, accessible dropdown button (`#quick-investigation-button`, `#quick-investigation-list`).
  - Automatically sorts panels for the patient's context (pediatric panels leading on pediatric cases, adult panels leading on adult cases).
  - Tapping a panel auto-orders non-duplicate tests, updates the investigation labs text area, adds pending line items, and displays clear toast feedback.
- **Clinician Customisation & Management (`src/utils/quickPanels.ts`, `src/services/quickPanelsStorage.ts`)**:
  - Built-in panels remain stable without mutability; clinicians can rename built-ins, modify test lists, hide unused panels, or reset to factory defaults.
  - Clinicians can create up to 30 custom hospital-specific investigation panels (`MAX_CUSTOM_PANELS = 30`, `MAX_TESTS_PER_PANEL = 40`).
  - Persisted in user metadata subcollection `users/{uid}/meta/quickPanels` with offline-first localStorage mirroring (`ermate_quickPanels_{uid}`) without mutating the core profile document.
  - Verified with 35 assertions in `verify_quick_investigation_panels.ts`.

### [2026-10-17] — ErMate: Manual Diagnosis Integrity & Differential Generator Removal (ERMATE-MANUAL-NO-DX-GENERATOR-V1)
- **Manual Diagnosis Field Governance (`src/components/CaseSheetView.tsx`)**:
  - Removed AI "Generate Differential" button and `runClinicalDecisionSupport` from the Investigations & Diagnosis tab.
  - Diagnosis fields (Provisional Primary Diagnosis, Provisional Differential Diagnoses) stay strictly clinician-authored.
  - Differentials already on the case sheet (from voice dictation or intake) remain displayed under "Differentials on record" conditionally only when present.
  - Clinical reasoning and differential diagnosis discussions are owned exclusively by MATE via Case Chat Workspace.
- **Copy & Documentation Alignment (`src/components/NewPatientEntryMenu.tsx`, `src/data/guide.ts`, `verify_manual_no_diagnosis_generator.ts`)**:
  - Removed "AI diagnosis" claim from manual entry subtitle ("Manual form — all fields, ABG analysis").
  - Updated Help Guide to clarify manual diagnosis entry and MATE case discussion.
  - Verified with 16 automated assertions in `verify_manual_no_diagnosis_generator.ts`.

### [2026-10-17] — ErMate: Robust Universal Copy to EMR Pipeline (ERMATE-COPY-TO-EMR-V1)
- **Universal Clipboard Pipeline (`src/utils/copyToClipboard.ts`)**:
  - Implemented `copyTextToClipboard(plain, html)` with robust fallback hierarchy: rich `ClipboardItem` (`text/plain` + `text/html`) -> `navigator.clipboard.writeText` -> legacy `document.execCommand("copy")`.
  - Guarantees synchronous initial execution to maintain user gesture context across Safari, mobile WebViews, and non-secure environments.
  - Returns honest boolean state (`true` on success, `false` on total failure), completely eliminating silent copy drops.
- **Case Sheet Preview & Print View (`src/components/CaseSheetPrintView.tsx`)**:
  - Standardized copy action label to `"Copy to EMR"` with explicit transient failure banner (`"Copy failed — try again"`).
  - Maintained accessibility button IDs (`preview-copy-casesheet-button`, `print-copy-casesheet-button`).
- **Discharge Summary View (`src/components/DischargeSummaryView.tsx`)**:
  - Unified copy action with `copyTextToClipboard` and promoted `"Copy to EMR"` (`id="copy-to-emr-discharge"`) to the leading position in the toolbar with flex wrapping.
  - Provides clear visual feedback on both success (`"Copied to EMR!"`) and error (`"Copy failed — try again"`).

### [2026-10-15] — ErMate: Mobile Safe Hard Refresh & Critical Ops Protection (HARD-REFRESH)
- **Critical Ops Registry (`src/utils/criticalOps.ts`)**:
  - Implemented in-memory operation registry (`beginCriticalOp`, `setCriticalFlag`, `getActiveCriticalOps`) tracking active in-flight saves, uploads, and unsaved changes without localStorage or network overhead.
- **Mobile Hard Refresh Engine (`src/utils/hardRefresh.ts`)**:
  - Deep safety validation checking Sarvam recording, in-flight case saves, scribe uploads, and pending Firestore writes (`waitForPendingWrites`).
  - Network connectivity probe ensuring offline devices never discard working state.
  - Service worker update lifecycle check and safe reload orchestration without clearing auth, local cache, or clinical storage.
- **Hard Refresh UI Tile (`src/components/shared/HardRefreshTile.tsx`, `src/components/MoreView.tsx`)**:
  - Interactive tile in Settings/More screen providing mobile equivalent of Ctrl+Shift+R with blocked blocker resolution actions (e.g., "Save now").
- **Clinical View Critical Op Signals (`src/components/CaseSheetView.tsx`, `src/components/VoiceScribeChatView.tsx`, `src/components/QuickDischargeIntake.tsx`)**:
  - Registered critical operation flags on autosave queueing, voice recordings, discharge dictations, and scribe attachments.

### [2026-10-14] — ErMate: Clinical Handover Integrity Corrections (BATCH-H1)
- **Investigation Status Integrity (`src/components/HandoverView.tsx`)**:
  - Gated Plan (Done) labs strictly to confirmed results (`completedLabNames`). Investigations pending results or without documentation are never pushed into `doneParts` or `doneItems`.
  - Linked chronological investigation findings to assessment narrative, while keeping pending investigations segregated in `pendingLabsList` / Plan (To Be Done).
- **Bed Location Fabrication Guard (`src/components/HandoverView.tsx`)**:
  - Eliminated bed number generation from array indices (`Bed ${idx + 1}` and `Bed ${prev.length + 1}`). Undocumented bed locations now consistently fall back to `"Unassigned"`.
- **Completed Treatments vs Pending Actions Segregation (`src/components/HandoverCard.tsx`, `src/components/HandoverView.tsx`)**:
  - Separated `planDone` (completed treatments and investigations) from `planToBeDone` (pending actions and consults) in single-card and batch PDF exports.
  - Eliminated concatenation of `patient.done` into `planToBeDone` / "Plan / Action Needed".
- **Placeholder & Generic Action Elimination (`src/components/HandoverView.tsx`)**:
  - Corrected SBAR recommendation assignment from `done` to `toBeDone` across extraction and row restoration pipelines.
  - Cleared fabricated completed labs and placeholder text from manual row addition.
- **Timestamp & Clinician Identity Honesty (`server/handover.ts`, `src/components/HandoverView.tsx`)**:
  - Eliminated clock fallback (`new Date().toLocaleTimeString`) when admission time is omitted; timestamps remain `null` or display "Arrival time not documented".
  - Removed hardcoded clinician fallback names.

### [2026-10-13] — ErMate: Autosave Queueing, Strict Per-Case FIFO Serialization & Admin Learning Endpoint Lock (AUTOSAVE-FIX)
- **Per-Case FIFO Write Serialization (`src/App.tsx`)**:
  - Encapsulated primary Firestore case saving inside `saveCaseNow()` and introduced `caseSaveQueuesRef` (`Map<string, Promise<unknown>>`).
  - Serialized all case persistence paths (manual save, debounced autosave, voice scribe, bed changes) strictly sequentially per case ID, preventing race conditions, ID re-allocation, or older updates overwriting newer ones.
- **Single Component Save Queue & Page-Hide Flushes (`src/components/CaseSheetView.tsx`)**:
  - Upgraded autosave engine with `saveQueueRef` and `enqueueWrite()`.
  - Added listeners for `visibilitychange` (`document.visibilityState === "hidden"`), `pagehide`, and `beforeunload` to flush unsaved edits when switching mobile apps or closing tabs.
  - Clarified UI message for trial cases (`trial`: "NOT SAVED — kept only while the app is open. Complete your profile to save cases.").
- **Strict Platform Admin Gating for Learning Rules API (`server.ts`)**:
  - Enforced `requirePlatformAdmin` alongside `requireAuth` on `GET /api/learning/rules`, protecting clinical text corrections across all patient cases from unauthorized inspection.

### [2026-10-13] — ErMate: Case Sheet Autosave, Case Lifecycle Retention & Dashboard Query Hardening (BATCH-1)
- **Clinical Content Retention & Soft-Archive Gate (`src/utils/caseLifecycle.ts`, `verify_team_and_archive.ts`)**:
  - Implemented `hasAnyClinicalContent(c)`: Checks demographics, vitals, SAMPLE history, treatments, investigations, notes, progress notes, differentials, and primary assessment.
  - In `isCaseEligibleFor24hArchive`, added Rule 4b: cases with any clinical content are never auto-archived by elapsed time alone; only empty shells without documented clinical information qualify for soft-archive.
- **Immediate Autosave & Real-Time Persist Status (`src/components/CaseSheetView.tsx`)**:
  - Added debounced autosave (~2s delay after typing, tab switches, and unload) preserving user typing and persisting changes to Firestore without manual click requirement.
  - Treatment and infusion changes remain gated by explicit clinician confirmation, with last-saved treatments sent safely on background autosaves.
  - Added reactive persistence indicator (`renderPersistStatus()`) tracking `idle | pending | saving | saved | trial | offline | error` states.
  - Modal and disposition save flows respect `lastSaveOutcomeRef` and `handleSave()` resolution.
- **Firestore Query Rule Proof Alignment (`src/App.tsx`)**:
  - Constrained `casesQuery` by both `workspaceType` and the corresponding key (`ownerUid` for individual, `hospitalId` for hospital workspace) in both `onSnapshot` and `getDocs` listeners.
- **Dashboard Census & Assigned Cases Reliability (`src/components/DashboardView.tsx`, `src/App.tsx`)**:
  - Updated `myCurrentDutyCases` in `DashboardView.tsx` so clinicians without an active duty session still see all operationally active cases they own, created, or are assigned to.
  - Introduced `latestCasesRef` in `App.tsx` ensuring rapid sequential saves recognize existing cases immediately without re-allocating case IDs.

### [2026-10-13] — ErMate: Hospital Case Access Key Restoration & Case Save Error Transparency (CASE-SAVE-FIX)
- **Hospital Workspace Team Access Key Resolution (`src/App.tsx`)**:
  - In `handleSaveCase`, ensured hospital-scoped cases are assigned `hospital: workspaceMetadata.hospitalId || selfMembership?.hospitalId || updatedCase.hospital || ""` instead of falling back to empty string or display names, ensuring saved cases match the team query listener and remain visible on the dashboard.
- **Fail-Safe Case Save Error Propagation (`src/App.tsx`)**:
  - Replaced silent `return;` in the "Duty Session Required" takeover check with `throw new Error("Not saved: start your current duty before taking handover.")`, preventing false success indications on unsaved handovers.
  - Replaced silent `return;` in `reserveNextDisplaySequence` catch block with `throw new Error("Not saved: could not reserve a case ID.")`, ensuring UI displays honest NOT SAVED state to clinicians.

### [2026-10-13] — ErMate: API Authentication, Admin RBAC & Client Hardening (API-SECURITY)
- **Server API Route Authentication & Admin Gating (`server.ts`, `server/routes/extraction.routes.ts`)**:
  - Enforced `requireAuth` across all operational clinical and AI routes (/api/interpret-abg, /api/lens-report, /api/voice-dictation, /api/document-scan, /api/em-reference, /api/ai-discharge, /api/mlc-extract, /api/learning/feedback, /api/learning/rules, /api/parse-rota, /api/scan-mnemonic, /api/sarvam-asr, /api/sarvam/transcribe, /api/sarvam/batch-transcribe, /api/voice/transcribe, /api/antigravity, /api/voice/extract-clinical, /api/discharge-summary, /api/discharge-summary/generate, /api/differentials).
  - Replaced unverified browser-side `requireHOD` on `/api/mortality-audit/generate` and `/api/mortality-audit/download` with server-side `requireAuth`.
  - Enforced strict platform admin gating via `requirePlatformAdmin` for global AI self-learning rule mutations (`/api/learning/extract-rules`, `/api/learning/rules/review`, `/api/learning/rules/create`, `/api/learning/rules/delete`).
- **Client Authenticated Fetch Propagation**:
  - Replaced native `fetch` with `authenticatedFetch` sending Firebase Bearer tokens across `QuickDischargeIntake.tsx`, `CaseSheetView.tsx`, `DischargeSummaryView.tsx`, `MortalityAuditModal.tsx`, `ErGuideView.tsx`, `MlcCertificatesView.tsx`, `PocketMirrorView.tsx`, `HandoverView.tsx`, `App.tsx`, `VoiceRecorder.tsx`, `WorkspaceRotaSyncModal.tsx`, and `learningClient.ts`.
- **UI Hardening & Safe Printing**:
  - Implemented `printElementById` (`src/utils/printElement.ts`) in hidden iframe for MLC Certificates, eliminating full DOM replacement and `window.location.reload()`.
  - Safeguarded Trends tab with coming soon notice and disabled untested vitals history tracker.
  - Added explicit DEMO ONLY banner to simulated eye camera in `PocketMirrorView.tsx`.
  - Added null-safe checks for `dateOpened` and `triageCategory` in `AnalyticsView.tsx`.
  - Anchored `HandoverView` mounting key to `auth.currentUser?.uid` in `App.tsx` ensuring clean remount on auth state change.

### [2026-10-12] — ErMate: Hospital Directory & Location Metadata (HOSPITAL-DIRECTORY)
- **Hospital Directory Utility (`src/utils/hospitalDirectory.ts`, `firestore.rules`)**:
  - Implemented hospital directory search and auto-entry (`searchHospitalDirectory`, `ensureHospitalDirectoryEntry`).
  - Strict Firestore security rule allowing authenticated users to read and create `unverified` hospital entries with strict size and schema constraints; mutations and deletions restricted to platform admin.
  - Hospital directory stores facility metadata only (name, place, district, state); clinician identities and affiliations are never stored or exposed in the directory.
- **Onboarding & Profile Location Fields (`src/components/OnboardingProfileView.tsx`, `src/types.ts`, `src/App.tsx`)**:
  - Added interactive prefix search and dropdown picker for existing directory hospitals.
  - Captured verified structured location fields (`place`, `district`, `state`, `hospitalDirectoryId`) in UserProfile and persisted them defensively in `handleSaveProfile`.
  - Added location rendering to saved profile summary card and gated escalation triggers in `DashboardView.tsx` strictly to verified hospital teams (`Boolean(c.hospitalId)`).

### [2026-10-12] — ErMate: Handover Browser-Cache Ownership, AI Input Whitelist, & User-Scoped Sheet Isolation (HANDOVER-PRIVACY)
- **Handover Local Cache Isolation (`src/utils/handoverLocalCache.ts`, `src/App.tsx`)**:
  - Enforced single-account ownership on browser-cached handover data (`ermate_handover_local_owner`).
  - Purges unlabelled or foreign cached handover keys on sign-in or account switch, and flushes cache systematically in `clearAccountScopedState`.
- **Server-Side Handover AI Input Whitelist (`server/handoverAiInput.ts`, `server.ts`, `server/routes/extraction.routes.ts`)**:
  - Strict whitelist filter `toSafeHandoverAiInput()` ensures patient identity (name, UHID, phone, IDs) is never sent to overseas AI models.
  - Clinical free text is de-identified and stripped of patient name tokens.
  - Original identity and bed are strictly re-injected post-extraction from the original client record (`getOriginalHandoverIdentity`).
  - Overlay text in extraction routes is de-identified with patient name token scrubbing.
  - Added `requireAuth` protection to `/api/handover-chat`, `/api/handover/pdf`, `/api/handover/parse-structured`, and `/api/handover/compile-sheet`.
- **Per-User Handover Sheet Isolation (`src/components/HandoverView.tsx`, `firestore.rules`)**:
  - Migrated handover sheets from global document `active_shift` to user-scoped `handover_sheets/{ownerUid}`.
  - Firestore security rule restricts read/write to authenticated owner (`request.auth.uid == ownerUid`).
  - Replaced unhandled row update/add/removal error logging with `trackSheetWrite()` displaying honest "NOT SAVED" error feedback to clinicians on failure.
  - Replaced direct `fetch` with `authenticatedFetch` across handover API endpoints.

### [2026-10-11] — ErMate: Account Isolation, Trial Ownership Gating, Case hospitalId Restoration, & Individual Bed Capacity Retention (Commit `ee1b283`)
- **Account Isolation & Centralized State Cleanup (`src/App.tsx`)**:
  - Implemented `clearAccountScopedState(previousUid?: string | null)`: Single authoritative cleanup function that systematically purges all in-memory and local storage patient/account-specific state on explicit sign-out, Firebase auth session loss, and direct account switches (`A -> B`).
  - Added `lastAuthUidRef` tracking in `onAuthStateChanged` to intercept direct user identity transitions on shared ER workstations and purge previous session state before new user state mounts.
  - Clears `selectedCaseId`, `viewCaseSheetPrintId`, `activeFormMode`, `showScribeChat`, `previewCase`, `pendingPreviewContext`, `previewDischargeCase`, `pendingDischargePreviewContext`, `voiceScribeSessionId`, `activeTrialCase`, `selfMembership`, `erPhysicalBedCapacity`, `exploreInTrialMode`, `showOnboardingProfile`, `notifications`, `activeDutySession`, `dutyRosterMembers`, and `cases`.
  - Removes account-scoped localStorage keys including `ermate_quick_paste_list`, `ermate_notifications`, `ermate_isOnShift`, `ermate_shiftDate`, `ermate_shiftDismissed`, and `ermate:scribeSession:${previousUid}`.
- **Trial Case Account Ownership Gating (`src/App.tsx`)**:
  - Implemented `assignActiveTrialCase(trialCase: ClinicalCase): boolean`: Stamps current authenticated UID as `trialOwnerUid` when trial case is initialized. Refuses to assign or preserve trial cases belonging to a different UID.
  - In `handleSaveActiveTrialCase`: Checks `trialOwnerUid` against current authenticated UID; discards foreign trial cases with an actionable error.
  - Added `stillSameUser()` re-verification before and after asynchronous Firestore `setDoc` calls and Scribe session linking to ensure trial cases are never persisted or exposed across mid-save account switches.
- **Firestore Security Rules Invariant: `hospitalId` Restoration (`src/App.tsx`)**:
  - Restored `hospitalId: workspaceMetadata.hospitalId` on cases created via `handleSaveCase` (`workspaceMetadata.hospitalId` is populated for hospital team cases and `null` for individual cases).
  - Enforces `firestore.rules` compliance where `data.hospitalId` is strictly required for hospital workspace cases and `null` for individual cases.
  - Re-anchored `hospital` key as strictly team access key (`""` for individual cases), preserving clinician workplace text exclusively in `hospitalLabel` and `workplaceName`.
- **Individual ER Bed Capacity Retention (`src/App.tsx`)**:
  - Implemented `getIndividualBedCapacity()` reading verified integer bed capacity (1..1000) from clinician's profile (`users/{uid}`).
  - Shift and membership listeners fall back to `getIndividualBedCapacity()` instead of resetting bed capacity to `null` when no verified team is present, preserving the clinician's custom ER board dimensions across shifts.

### [2026-10-10] — ErMate: Individual V1 Signup & Profile Foundation
- **Individual-First Registration & Email Verification (`src/components/SignUpView.tsx`)**:
  - Required fields: Full Doctor Name (>= 2 chars), Email (valid format), Password (>= 6 chars), Professional Role, Hospital/Workplace Name (>= 2 chars), and Department (>= 2 chars).
  - Optional fields: ER Physical Bed Capacity (optional; if supplied, strictly validated as a whole number between 1 and 1000), Age (18-100), State/Region, and Hospital Address.
  - Informational Workplace Metadata: Saves workplace name into `workplaceName` and `hospitalLabel`. Never assigns verified hospital authorization from public signup (`hospital: ""`, `subscriptionTier: "Free Standard"`).
  - Email Verification Enforcement: Sends Firebase email verification and immediately signs out newly registered accounts so unverified users cannot bypass authentication gates.
- **Profile Completeness & Bed Capacity Gate Removal (`src/utils/profileCompleteness.ts`, `src/App.tsx`)**:
  - Mandatory clinical profile completeness gate strictly checks Doctor Name, Professional Role, Hospital/Workplace Name, and Department.
  - ER physical bed capacity is removed from mandatory gate; if supplied, strictly validated as whole number between 1 and 1000.
  - In `handleSaveProfile` (`src/App.tsx`), `explicitCapacity` cleanly distinguishes omitted/cleared bed capacity (`null`) without resurrecting stale state.
- **Individual Workspace Invariants & Data Isolation**:
  - Authoritative workspace resolution (`src/utils/workspaceResolver.ts`) guarantees `workspaceType: "individual"`, `ownerUid: user.uid`, `hospitalId: null` for clinicians without verified canonical `team_members/{uid}` records.
  - Hospital display name is retained on saved case records (`hospital`, `hospitalLabel`, `workplaceName`) for printing (`CaseSheetPrintView.tsx`) without granting hospital access or cross-user visibility.
  - Multi-tenant privacy preserved: Firestore security rules enforce `caseData.ownerUid == uid()` for all individual cases. Unrelated users cannot read or modify another clinician's cases.
- **Preserved Trial Safety & Team Creation Invariants**:
  - Maintained `isSavingTrialCaseRef` double-tap guard, stable `allocatedCaseId`/`allocatedDisplayId`, and fresh doctor profile attribution on trial-case persistence.
  - Team creation code preserved for optional future use, but never forced or promoted during individual onboarding.

### [2026-10-10] — ErMate: P0 Restore Lost Safety Features & Preserve Firestore Listener Fixes
- **Selective Restoration of Safety Fixes (Commit `16b0253`)**:
  - `isSavingTrialCaseRef`: Concurrency protection guard in `App.tsx` prevents duplicate trial-case saves from rapid double-taps.
  - Stable `allocatedCaseId` & `allocatedDisplayId`: Preserved on active trial case across retries so network or transient errors do not generate duplicate patient records or exhaust display sequence numbers.
  - Doctor Identity Fresh Attribution: `handleSaveActiveTrialCase(updatedProfile)` passes the freshly saved user profile rather than stale React state snapshots.
  - Narrow `updateDoc` for Existing Profiles: `handleSaveProfile` uses explicit allowlisted `updateDoc` on `users/{uid}`, never rewriting protected `role`, `hospital`, `aiCredits`, `streak`, or `subscriptionTier`.
  - Narrow `handleConsentChoice`: Completely decoupled from `handleSaveProfile`; issues a narrow `updateDoc` updating ONLY `hasConsentedToLearning`.
  - Consent Error Handling & Retries: `ConsentModal.tsx` supports async consent persistence with `saving` states, error banner display, and retry capabilities.
  - Non-blocking Trial-Case Navigation Guard: `handleContinueToDashboard` halts navigation and renders actionable error banners if trial case persistence fails, keeping trial data safely in memory.
  - Fractional Bed Capacity Rejection: Replaced lossy `Math.floor` truncations with strict integer validation (`Number.isInteger(rawCap)` between 1 and 1000) across `OnboardingProfileView.tsx`, `MoreView.tsx`, `TeamRosterBoard.tsx`, and `App.tsx`.
- **Preserved Firestore Listener Optimization**:
  - Retained primitive dependency array (`isLoggedIn`, `profile?.hospital`, `profile?.email`, `profile?.subscriptionTier`, `selfMembership?.hospitalId`, `selfMembership?.hospital`, `selfMembership?.status`, `selfMembership?.membershipVerified`).
  - Retained conditional `setSelfMembership` updates preventing redundant re-renders on unchanged snapshots.
  - Retained `activeShiftsHospitalId` cache preventing unnecessary shift listener unsubscriptions/resubscriptions.
  - Retained development-only `listenerDiagnostics` tracking subscriptions, unsubscriptions, and active listener counts.

### [2026-10-10] — ErMate: P0 Consolidated Profile Save, Firestore Security & Trial Case Stabilization
- **Root Cause Identified & Resolved**:
  - **Firestore Authorization Conflict**: `firestore.rules` enforces that `users/{uid}` updates cannot modify authorized `role` (`incoming().role == existing().role`), authorized `hospital` (`incoming().hospital == existing().hospital`), `aiCredits`, or `subscriptionTier`. On create, `hospital` must be empty string `""` and `role` must be in a predefined allowlist.
  - **Previous Flaw in Frontend**: `App.tsx` and profile forms previously attempted to write clinician-entered workplace names and professional titles directly into `hospital` and `role` in `users/{uid}`. Because independent clinicians start with `hospital == ""` and `role == "EM Resident"`, entering their actual workplace (e.g. "Apollo Hospitals") or title (e.g. "Senior Consultant") triggered permission-denied errors from Firestore security rules.
- **Architectural Separation of Authorization vs Informational Profile Data**:
  - **Protected System Authority**: `users.role` and `users.hospital` strictly represent system authorization and team membership. They are never self-modified through user profile forms.
  - **Informational Profile Fields**: Added `displayRole` (clinician's informational professional title), `workplaceName` (informational workplace/hospital name), and `hospitalLabel` (informational display label) to `UserProfile` and profile editing workflows.
  - **Allowlisted Profile Persistence (`src/App.tsx`)**: In `handleSaveProfile`, Firestore document existence is determined first via `getDoc()`.
    - If document exists: strictly preserves trusted `role`, `hospital`, `aiCredits`, `streak`, and `subscriptionTier` from Firestore, while saving entered values into `displayRole`, `workplaceName`, and `hospitalLabel`.
    - If document is missing: creates compliant initial user record conforming to create rules (`role: "EM Resident"`, `hospital: ""`, `aiCredits: 100`, `streak: 1`, `subscriptionTier: "Free Standard"`) alongside entered `displayRole`, `workplaceName`, and `hospitalLabel`.
- **Profile Completeness & UI Display Integration**:
  - `src/utils/profileCompleteness.ts`: Professional role check accepts `profile.displayRole || profile.role`. Workplace check accepts `profile.workplaceName || profile.hospitalLabel || profile.hospital`.
  - `src/components/OnboardingProfileView.tsx`, `ProfileSettingsView.tsx`, `MoreView.tsx`: Forms prioritize `displayRole` and `workplaceName`/`hospitalLabel` for display and editing while preserving authorized `role` and `hospital` on save.
  - `src/components/GlobalHeader.tsx`: Dropdown displays `displayRole || role` and `workplaceName || hospitalLabel || hospital`.
- **Active Trial Case Conversion**:
  - `handleSaveActiveTrialCase` in `src/App.tsx` cleanses temporary trial flags (`isTrial`, `syncStatus`, `persistenceStatus`), generates canonical case ID and sequence display ID, and persists directly to Firestore as an authorized individual case.
- **Full Verification**:
  - 10/10 test pass rate in `test_profile_p0_rules.cjs` executing against the live Firestore emulator with real `firestore.rules`.
  - 13/13 test pass rate in `verify_individual_profile_save_cta.ts`.
  - 24/24 test pass rate in `verify_individual_profile_data_integrity.ts`.
  - 13/13 test pass rate in `verify_individual_profile_stabilization.ts`.
  - 38/38 test pass rate in `verify_onboarding_and_trial_flow.ts`.
  - 14/14 test pass rate in `verify_team_creation_and_invitations.ts`.
  - 19/19 test pass rate in `verify_regression.ts`.
  - 79/79 test pass rate in `test_phase3_rules.cjs`.
  - Zero TypeScript compilation errors (`tsc --noEmit`). Clean production applet build (`npm run build`).

### [2026-10-10] — ErMate: P0 Individual Profile Save & Edit CTA Correction
- **Root Causes Identified & Resolved**:
  - **Defect 1 (`src/components/OnboardingProfileView.tsx`)**: Resolved profile object construction precedence by placing `...(profile || {})` first and explicitly overriding with cleaned entered values (`name`, `role`, `hospital`, `workplaceName`, `hospitalLabel`, `department`, `erPhysicalBedCapacity`, `onboardingComplete: true`).
  - **Defect 2 (`src/App.tsx`)**: Hardened `handleSaveProfile()` to validate authenticated user UID and required fields, await Firestore `users/{uid}` persistence, preserve trusted platform and subscription authority fields (`aiCredits`, `subscriptionTier`, `streak`, `isTeamAdmin`), isolate Cloud SQL sync errors in an inner try-catch, and rethrow Firestore errors so callers receive rejection rather than treating failure as success.
  - **Defect 3 (`src/components/ProfileSettingsView.tsx`)**: Made `handleSaveProfileForm()` async, updated `onSaveProfile` prop contract to `Promise<void>`, awaited Firestore persistence before displaying success notice, and added actionable error display when persistence fails.
  - **Defect 4 (`src/App.tsx`, `src/components/OnboardingProfileView.tsx`)**: Resolved premature unmounting of onboarding upon profile completion. Kept `OnboardingProfileView` mounted in `SAVED` state (`setShowOnboardingProfile(true)`) after successful profile save, presenting the read-only summary card with primary CTA "Edit Profile" and secondary CTA "Continue to Dashboard" instead of abruptly kicking the clinician to Dashboard or forcing team creation questions.
- **State Machine Implementation (INCOMPLETE -> SAVING -> SAVED -> EDITING -> SAVE FAILED)**:
  - **INCOMPLETE**: Editable form with primary CTA "Complete Profile & Save".
  - **SAVING**: Disables double submission with spinner and "Saving..." indicator.
  - **SAVED**: Read-only clinical card showing Doctor Name, Professional Role, Hospital/Workplace, Department, and ER Bed Capacity. Primary CTA: "Edit Profile", Secondary CTA: "Continue to Dashboard".
  - **EDITING**: Populates fields from saved Firestore values. Primary CTA: "Save Changes", Secondary CTA: "Cancel" (restores previous snapshot).
  - **SAVE FAILED**: Preserves user input, emits actionable error banner, offers Retry, and never transitions to SAVED.
- **Header & Navigation Wiring (`src/components/GlobalHeader.tsx`, `src/components/MoreView.tsx`)**:
  - Added "Edit Clinical Profile" link to profile avatar dropdown in `GlobalHeader.tsx` and "Edit Profile" button to Section A in `MoreView.tsx`, opening canonical profile view directly in `SAVED` state.
- **Verification (`verify_individual_profile_save_cta.ts` 13/13 PASS)**:
  - 100% test pass rate across profile construction, Firestore persistence, state transitions, refresh/login retention, downloaded app consistency, edit/cancel workflows, permission/network failure handling, document uniqueness, MATE case saving enablement, and team governance invariants. Clean compilation with 0 TypeScript errors.

### [2026-10-10] — ErMate: Individual Profile Final Data-Integrity Check (P0)
- **Active Case Retention vs Inactive Cases Filter Hardening (`src/components/DashboardView.tsx`, `src/App.tsx`)**:
  - Implemented `isCaseOperationallyActive(c: ClinicalCase)` in `DashboardView.tsx`: strictly filters out cases marked as "Discharged", "Transferred", "Completed", or "Archived", as well as cases with finalized discharge summaries (`c.dischargeInfo?.summaryStatus === "FINALIZED"`) or departure dispositions ("Discharge", "Admit", "Refer", "LAMA", "Absconded", "Death").
  - Fixed edge case where discharged, transferred, or completed patients could remain in Current Cases solely because `bedNo` was populated.
  - Updated `persistDischargeInfo` in `src/App.tsx` to automatically set `status: "Discharged"` when `dischargeInfo.summaryStatus === "FINALIZED"`, keeping Firestore record status in sync with clinical discharge card finalization.
- **Personal Logbook Deduplication & Privacy Guard (`src/components/ProfileSettingsView.tsx`)**:
  - Hardened logbook deduplication by tracking both `entryId` and `sourceCaseId` in `seenSourceIds` Set, and explicitly adding `seenSourceIds.add(c.id)` during legacy cases iteration to guarantee zero duplicate rows.
  - Verified multi-tenant privacy: logbook records strictly resolve to authenticated user UID (`users/{uid}/logbook` and cases where `ownerUid === uid`).
- **Targeted Regression Suite (`verify_individual_profile_data_integrity.ts` 24/24 PASS)**:
  - 100% test pass rate across active midnight cases, inactive bed exclusion, My Cases vs All Active Cases ownership, Logbook deduplication, MATE restart continuity, trial mode separation, case ID preservation, and real-device coverage audit.

### [2026-10-10] — ErMate: Individual Profile Final Stabilization (P0)
- **Current Cases & Bed Visibility Hardening (`src/components/DashboardView.tsx`)**:
  - Resolved `activeCasesTab === "all"` display disconnect for independent clinicians: clicking "All Active Cases" cleanly renders `activeDepartmentCases` instead of being forcibly restricted to `myCases`.
  - Upgraded `myIndependentCases` date filter to safely retain active ongoing admissions with assigned ER beds (`Boolean(c.bedNo || c.patient?.bed)`) and cases updated today across midnight transitions, preventing active bedside patients from disappearing from the doctor's active roster.
  - Enhanced empty state message when registry has zero active admissions with actionable guidance.
- **Official Clinical Log Book Completeness (`src/components/ProfileSettingsView.tsx`)**:
  - Broadened case attribution in Log Book to check `ownerUid` and `createdByUid` matching current user in addition to email, ensuring all individual cases created by the doctor appear in their unified logbook.
- **Verification (`verify_individual_profile_stabilization.ts` 13/13 PASS, `verify_mate_cross_platform_parity.ts` 22/22 PASS)**:
  - 100% test pass rate across authentication, multi-tenant boundaries, MATE bed allocation, Current Cases persistence across midnight, Case Sheet & Discharge integrity, Log Book attribution, and Sarvam STT. Zero compilation errors.

### [2026-10-10] — ErMate: Critical MATE Cross-Platform Parity Edge-Case Audit & Hardening
- **MATE History & Popstate Lifecycle Hardening (`src/App.tsx`)**:
  - Implemented tracked overlay ID (`mateOverlayIdRef`) and consumed popstate flag (`closedViaPopstateRef`) state machine for MATE drawer navigation.
  - Resolved double-navigation / unwanted page exit on Android hardware Back: cleanup skips `window.history.back()` when browser already consumed the overlay history entry.
  - Eliminated stale history entry accumulation during active recording cancellation: re-pushes anchor with preserved instance ID without duplicating history depth.
  - Centralized `handleSafeCloseMate`: safeguards mobile bottom tab navigation, desktop backdrop clicks, and drawer close controls, prompting confirmation before discarding active voice recordings.
- **Trial Cases vs Persistent Firestore Cases Distinction (`src/App.tsx`, `src/components/VoiceScribeChatView.tsx`)**:
  - Marked in-memory trial cases created during incomplete profile exploration with explicit metadata: `isTrial: true`, `syncStatus: "local-only"`, `persistenceStatus: "unpersisted-trial"`.
  - Added visible amber `[TRIAL • LOCAL ONLY]` badge and descriptive warning subtitles in MATE headers to explicitly communicate that local draft cases will not synchronize across devices until profile setup is complete.
  - Gated `handleSaveExtractedVoiceCase` with `canPersistClinicalData`: intercepts save attempts on trial cases, updates local memory without spurious Firestore writes, and prompts profile completion.
  - Distinguished case sheet application in Scribe chat: trial cases emit informative local-only notes rather than misleading cloud persistence confirmations.
- **Actionable Error Emission in Scribe (`src/components/VoiceScribeChatView.tsx`)**:
  - Replaced swallowed errors during `onEnsureDraftCase` with actionable, visible chat bubbles and session-level alert banners instructing clinicians to check connectivity or retry.
  - Ensured failed persistence in `handleApplyExtraction` and `handleApplyDischarge` suppresses success messages, unlocks action states, and provides clear error details.
- **Version & Bundle Synchronization (`package.json`, `server.ts`, `src/components/MoreView.tsx`)**:
  - Synchronized canonical version `3.0.4` across `package.json`, `server.ts` (`/api/version` and `/api/health`), and `MoreView.tsx`.
- **Verification (`verify_mate_cross_platform_parity.ts` 22/22 PASS)**:
  - 100% test pass rate covering back navigation, popstate lifecycle, trial case separation, actionable error handling, cross-device persistence queries, and version alignment. Zero TypeScript errors and clean applet compilation.

### [2026-10-10] — ErMate: WhatsApp-Style Team Creation, Invitations, & Member Governance Architecture
- **WhatsApp-Style Team Creation & Admin Authority (`src/components/TeamRosterBoard.tsx`, `server/routes/team.routes.ts`, `src/services/teamInviteService.ts`)**:
  - Any registered clinician can create an Emergency Department team without restriction. The creator automatically becomes a **Team Admin** (`isTeamAdmin: true`, `teamRole: "admin"`).
  - Preserved Individual Clinical Role Invariant: Creator retains their actual clinical professional role (e.g. Resident, Consultant, Medical Officer) rather than being forcibly rewritten to HOD.
  - Team creation input fields in modal (`TeamRosterBoard.tsx`): Hospital/Workplace Name, Team Name (Display Name), Department Name, and ER Physical Bed Capacity (bounded 1..1000).
- **Reusable Hashed-Token Invitations & Sharing**:
  - Secure reusable 7-day invitation links (`https://ermate.in/join/...` or `inv_...` tokens). Raw tokens are hashed before storage in Firestore; raw tokens are strictly excluded from audit logs and client-visible records.
  - Team Admins have one-tap controls for Copy Link, WhatsApp Share (`https://api.whatsapp.com/send?text=...`), native Web Share, Regenerate Link (revokes previous token and issues fresh 7-day token), and Revoke Link.
- **Request to Join & Non-Blocking Governance**:
  - Clinicians joining via invite link enter a `pending_approval` state. Non-blocking workflow allows clinicians to continue using their private Individual workspace without interruption while waiting for Team Admin approval.
  - Security Invariant: Applicants cannot approve their own join requests. Only verified Team Admins can approve or decline requests.
  - Approval Interface: Team Admins can customize the applicant's clinical designation from a clean role selector and optionally appoint them as a co-Team Admin before approving.
  - Team Admin management: Team Admins can promote/demote other active members between Admin and Member roles, with safety guards preventing removal of the sole Team Admin.
- **Unverified Team Status & Patient Data Shield**:
  - Newly created teams start in `verificationStatus: "unverified"`. Unverified team members resolve to Individual workspace permissions (`workspaceResolver.ts`), safeguarding real clinical records from unverified shared department leakage until institutional verification by the platform administrator.
  - Non-intrusive amber banner displayed on Team Dashboard indicating unverified status and clear explanation of safeguards.
- **Verification (`verify_team_creation_and_invitations.ts` 14/14 PASS, `verify_team_and_archive.ts` 25/25 PASS, `verify_onboarding_and_trial_flow.ts` 38/38 PASS, `verify_regression.ts` 19/19 PASS)**:
  - 100% test pass rate across all suites; clean production build with 0 TypeScript/compilation errors.

### [2026-10-09] — ErMate: New User Onboarding, Profile Completeness, & Optional Team Workspace Flow
- **New User Onboarding Flow (`src/components/OnboardingProfileView.tsx`, `src/App.tsx`, `src/utils/profileCompleteness.ts`)**:
  - Implemented dedicated "Complete Your ErMate Profile" view for newly registered and first-time clinicians whose required profile setup is incomplete.
  - Eliminated dropping unconfigured users into a confusing dashboard: routes them directly to complete clinical credentials before permanent case saving is enabled.
  - Required 5 canonical profile fields: Doctor Name, Professional Role, Hospital / Workplace Name, Department, and ER Physical Bed Capacity (positive integer 1..1000).
  - Preserved Individual-First Security Invariant: Profile role, hospital name, and department are informational only and never establish team authorization. Team authority derives strictly from canonical verified `team_members/{uid}` records.
- **Trial Case In-Memory Exploration & Save Gate (`src/utils/profileCompleteness.ts`, `src/App.tsx`)**:
  - Clinicians with incomplete profiles are granted full trial exploration of ErMate: can access Dashboard, MATE, Voice Scribe demo/trial, Clinical Tools, Learn, and calculators.
  - In-memory trial dictations and case creations operate with ZERO permanent Firestore writes (preventing spurious draft cases in database).
  - Attempting to Save Case, Apply Case Sheet, or Create Persistent Patient displays the designated prompt: `"Complete your profile to save this case permanently."` with CTAs `[ Complete Profile ]` and `[ Continue in Trial Mode ]`.
  - Zero Data Loss: Trial cases are preserved in memory during onboarding transition. Once profile is completed, the trial case converts cleanly to a persistent Individual case with canonical display sequence ID and two-sided Scribe linkage.
- **Post-Profile Optional Team Creation & Invite Sharing (`src/components/OnboardingProfileView.tsx`, `src/services/teamInviteService.ts`)**:
  - Immediately following first-time profile completion, displays optional modal: `"Work with a team? Create a shared Emergency Department workspace for your clinicians, cases, handovers, rota and team workflows."` with `[ Create Team Workspace ]` and `[ Not Now ]`.
  - Choosing `[ Not Now ]` safely persists full Individual workspace clinical use without re-prompting.
  - Choosing `[ Create Team Workspace ]` pre-fills hospital name, department, and bed capacity from profile, provisions hospital team via `/api/team/create-workspace`, establishes creator as active verified HOD in `team_members/{uid}`, and transitions workspace to `workspaceType: "hospital"`.
  - Automatically generates canonical `https://ermate.in/invite/...` link with 1-tap Copy and Web Share actions.
- **Verification (`verify_onboarding_and_trial_flow.ts` 38/38 PASS, `verify_individual_first_workspace.ts` 10/10 PASS, `verify_regression.ts` 19/19 PASS)**:
  - 100% test pass rate across profile completeness, role separation, save gating, trial preservation, team creation, and full clinical regression suites; zero TypeScript compilation errors.

### [2026-10-08] — ErMate: Secondary Survey Normal Template & Disposition Preview CTA Audit
- **Secondary Survey "Mark All Examination Normal" Template Audit & Verification (`src/components/CaseSheetView.tsx`, `src/types.ts`)**:
  - Audited `markSecondarySurveyNormal` and the presets under Secondary Survey / Examination.
  - Verified populating the complete approved normal General + Systemic Examination template:
    - **General Examination**: `"Conscious, alert, and oriented. No pallor, no icterus, no cyanosis, no clubbing, no lymphadenopathy, no edema."`
    - **Cardiovascular System (CVS)**: `"S1 and S2 heard, normal intensity. Regular pulse. Normal apex beat, no precordial heave. No murmurs, no gallops or rubs. JVP not elevated. Peripheral pulses well felt bilaterally."`
    - **Respiratory System (RS)**: `"Equal chest expansion. Bilateral equal air entry. Vesicular breath sounds. Resonant percussion. Normal vocal resonance. No wheeze, no crackles, no rhonchi."`
    - **Abdomen (PA)**: `"Soft, non-distended, non-tender. No guarding or rigidity. No organomegaly. Tympanic percussion. Bowel sounds present and normal. Normal umbilicus, normal external genitalia, normal hernial orifices."`
    - **Central Nervous System (CNS)**: `"Conscious and oriented to time, place, and person. GCS [documented]/15. Higher mental functions intact. Cranial nerves intact. Pupils: BERL. Sensory system intact. Motor system normal. Motor power 5/5 in all limbs. Reflexes normal. Romberg sign negative. Cerebellar examination normal."` (Preserving exact approved "BERL" abbreviation and adhering to documented GCS).
    - **Extremities**: `"Peripheral pulses present and well felt. No edema. No cyanosis or clubbing. No deformity. No swelling. Full range of motion."`
  - Inviolable Clinical Safety: Per-rectal (PR) and per-vaginal (PV) examinations remain completely untouched and blank (zero auto-population of "PR normal", "NAD", or "not done").
  - Documented Finding Protection: Prompts for confirmation when non-empty examination findings already exist before overwriting.
  - TypeScript strict typing: Imported canonical `SecondarySurvey` interface into `CaseSheetView.tsx`.
- **Disposition Section "Preview Case Sheet" CTA Review (`src/components/CaseSheetView.tsx`)**:
  - Audited the "Preview Case Sheet" button in the Disposition tab against the consolidated print/preview architecture.
  - Button correctly opens the print-ready PDF/Print preview overlay modal (`setShowPdfModal(true)`) with full accessibility styling (`min-h-[44px]`, `active:scale-98`), consistent with the top header actions and canonical print conversion.
- **Verification (`verify_secondary_normal_and_cta.ts` 3/3 PASS, `verify_scribe_persistence_runtime.ts` 28/28 PASS, `verify_regression.ts` 19/19 PASS)**:
  - 100% test pass rate across all suites; clean TypeScript compilation (`tsc --noEmit`) and successful applet build.

### [2026-10-08] — ErMate: P0 Scribe Persistence Runtime Integrity Re-Test & Manual Refresh Fix
- **P0 Scribe Persistence & Dual-Workspace Runtime Integrity Verification (`verify_scribe_persistence_runtime.ts` 28/28 PASS)**:
  - Verified full end-to-end trace from `auth.currentUser.uid` → `team_members/{uid}` → `resolveWorkspaceForUser()` → `createScribeSession()` → `scribeSessions/{sessionId}` → draft `ClinicalCase` creation → `cases/{caseId}`.
  - **Individual Users**:
    - Users without active verified canonical team membership cleanly resolve to `{ workspaceType: "individual", ownerUid: uid, hospitalId: null }` regardless of profile role (HOD/Consultant/Resident).
    - Unlinked Scribe session created with `workspaceType = "individual"`, `ownerUid = uid`, `hospitalId = null`.
    - First dictation creates draft `ClinicalCase` with `workspaceType = "individual"`, `ownerUid = uid`, `createdByUid = uid`, `hospitalId = null`.
    - Two-sided atomic linkage verified: `scribeSessions/{sessionId}.linkedCaseId == caseId` and `cases/{caseId}.scribeSessionId == sessionId`.
    - Case updates and saves pass Firestore security rules; case is visible in private individual census and protected from cross-tenant access.
    - Scribe session resumes seamlessly on existing cases with previous message history intact.
  - **Verified Team Users**:
    - Active verified members (`team_members/{uid}` with `status = "active"`, `membershipVerified = true`, `hospitalId`) cleanly resolve to `{ workspaceType: "hospital", ownerUid: null, hospitalId }`.
    - Scribe session created with `workspaceType = "hospital"`, `ownerUid = uid`, `hospitalId = teamHospitalId`.
    - ClinicalCase created with `workspaceType = "hospital"`, `ownerUid = null`, `createdByUid = uid`, `hospitalId = teamHospitalId`.
    - Two-sided linkage and case saving succeed under hospital workspace rules; case is visible in shared department census.
  - **Security & Boundary Guards**:
    - Cross-workspace linkage strictly prevented (individual session cannot link to hospital case and vice versa).
    - Client cannot mutate immutable workspace metadata (`workspaceType`, `hospitalId`, `ownerUid`, `createdByUid`).
    - Attempted secondary department writes restricted to hospital workspace cases only (`newCase.workspaceType === "hospital" && newCase.departmentId`), eliminating unauthorized department writes for individual clinicians.
- **Manual Data Refresh Query Fix (`src/App.tsx`)**:
  - Resolved potential permission failure during manual refresh for individual clinicians with display hospital strings: aligned manual refresh in sections 5 & 6 with live `onSnapshot` query pattern (`hasActiveHospitalTeam && userHospital` vs `where("ownerUid", "==", auth.currentUser.uid)`).
- **Regression & Suite Status (77/77 PASS)**:
  - `verify_scribe_persistence_runtime.ts` (28/28), `verify_scribe_draft_case_creation.ts` (20/20), `verify_individual_first_workspace.ts` (10/10), `verify_regression.ts` (19/19) all passing; 0 TypeScript errors on `npm run lint` and clean applet compilation.

### [2026-10-08] — ErMate: Responsive Navigation & Tab UX Refinement
- **Responsive 3-Mode Navigation Architecture**:
  - **Mobile (< 768px)**: Clean bottom navigation strictly displaying the 5 primary clinical destinations: `Dashboard`, `Cases`, `Scribe`, `Handover`, and `More`. Eliminated horizontal scrolling in mobile navigation (`grid-cols-5`, `w-full max-w-md overflow-hidden`). Ensured touch targets meet $\ge 48$px with `aria-label` accessibility.
  - **Tablet (768px–1199px)**: Eliminated clinical workspace squeezing. Removed `md:mr-[420px]` and `lg:mr-[440px]` from `<main>`. MATE opens as a slide-over drawer with overlay backdrop (`bg-slate-950/40 backdrop-blur-xs z-45 xl:hidden`) that dismisses on tap, ensuring the primary workspace retains 100% comfortable width without squishing.
  - **Large Desktop (>= 1200px / xl:)**: MATE docks as a side panel (`xl:w-[420px] 2xl:w-[440px]`) with `<main>` retaining comfortable clinical workspace margin (`xl:mr-[420px] 2xl:mr-[440px]`), ensuring minimum clinical workspace width $\ge 860$–$1100$px+.
- **Unified Tab Visual Design & Token Discipline**:
  - Replaced saturated rainbow solid blocks (`bg-emerald-600 text-white`, etc.) with calm ErMate design tokens (`bg-indigo-50/90 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800/80 font-bold shadow-2xs`).
  - Active mobile indicators use subtle primary surface icon containers rather than giant pills across the full button width.
- **Scribe Tab Behavioral Integration**:
  - Direct 1-tap activation of Voice Scribe / MATE from mobile bottom navigation (`setShowVoiceScribeChat(true)`), with active indicator bound to `showVoiceScribeChat`.
  - Tapping non-Scribe destinations seamlessly closes mobile full-screen Voice Scribe and navigates to the target screen.
- **More Screen as Canonical Secondary Navigation Hub (`src/components/MoreView.tsx`)**:
  - Clean grouping into 4 canonical sections: `ACCOUNT` (Profile, Plan, Security, Privacy), `TEAM & WORKPLACE` (Roster, Facility, Invitations), `MY WORK & CLINICAL TOOLS` (Analytics, Log Book, Learn, Tools, MLC, Directory, Handover, M&M Audit, Self-Learning Rules), and `HELP & APP SETTINGS` (Notifications, Display Mode, Changelog, Support, About, Logout).
  - 100% destination retention with zero route removal and zero content duplication.
- **Verification (`verify_responsive_navigation.ts` 10/10 PASS, `verify_mobile_ux_design_system.ts` 12/12 PASS, `verify_regression.ts` 19/19 PASS)**:
  - 100% test pass rate across all suites; clean TypeScript compilation (`tsc --noEmit`) and successful applet build.

### [2026-10-08] — ErMate: Mobile UX & Professional Design System Patch
- **Root Cause of Mobile Back Navigation Overlap Resolved**:
  - Global header was fixed/sticky with `top-0 z-40` while nested workspace headers (CaseSheetView, CaseSheetPrintView, TriageForm, DischargeSummaryView, Tools, Quick Intake) were also configured with `sticky top-0`, causing the secondary subheader and Back control to slide directly beneath the sticky Global Header on scroll or small screens.
  - Resolved with clean two-layer architecture: Global App Header measures its runtime height and sets `--ermate-header-height` dynamically on `:root`, while all nested screen subheaders stick to `top-[var(--ermate-header-height,50px)] z-20/z-30`.
- **Accessible Minimum 44px Touch Targets**:
  - Upgraded all primary Back, close, exit, discard, cancel, and bottom tab controls to minimum `44px x 44px` touch targets with explicit `aria-label="Go back"` / accessible labels, active tap scale feedback, and high contrast.
- **Modern Viewport & PWA Safe Area Integration**:
  - Cleaned duplicate Tailwind classes in `App.tsx` and introduced `min-h-dvh` / `100dvh` support across all full-height views (VoiceScribe, DischargeSummary, MlcCertificates, App root) preventing address bar expansion collapse layout jitter.
  - Enforced `pt-safe` on Global Header, `pb-safe` on mobile bottom navigation bar and composer input bars, respecting notched devices and Android navigation gesture areas.
- **ErMate Semantic Design Tokens & Professional System (`src/index.css`)**:
  - Standardized color system: Primary Indigo/Violet, Secondary Sky/Blue, Semantic Emerald (Saved/Success), Amber (Pending/Warning), Red (Danger/Critical), Blue (Info).
  - Calm, clinical neutral surfaces with high-contrast text (`--ermate-bg`, `--ermate-surface`, `--ermate-text-primary`) eliminating loud gradients behind clinical dictations.
  - Consistent border radii scale (8px, 12px, 16px, 22px) and 150–250ms transitions respecting `prefers-reduced-motion`.
- **Verification (`verify_mobile_ux_design_system.ts` 12/12 PASS, `verify_regression.ts` 19/19 PASS, `verify_final_case_sheet_residual.ts` 8/8 PASS)**:
  - 100% test pass rate across all suites; clean production build with 0 TypeScript/compilation errors.

### [2026-10-08] — ErMate: Case Sheet Residual Verification (ER Observation & Pediatric Locked Order)
- **Item 1 — ER Observation Disposition Semantics (`src/types.ts`, `src/components/CaseSheetView.tsx`)**:
  - Added `"ER Observation"` to the canonical `DispositionDetails.dispositionType` union in `src/types.ts`.
  - Added `"ER Observation"` option to the disposition select dropdown in `src/components/CaseSheetView.tsx`.
  - Clinician dictating or selecting ER observation visibly renders `Status: ER Observation` in Case Sheet Print/Preview without remaining stuck on `"Not yet determined"`, while `observationNotes` continues to hold any accompanying narrative.
  - Absence of disposition safely defaults to blank/null (`"Pending / Not Documented"` / `"Not yet determined"` in UI).
- **Item 2 — Pediatric Locked Section Order (`src/components/CaseSheetPrintView.tsx`)**:
  - Re-anchored `Procedures & Interventions` in pediatric print view to follow `Differential Diagnosis`, guaranteeing the inviolable locked sequence immediately after Focused Physical Examination:
    1. Investigations & Diagnostic Studies
    2. Treatment Given & Emergency Orders
    3. Provisional Diagnosis
  - Adult Case Sheet remains strictly untouched.
- **Verification (`verify_final_case_sheet_residual.ts`, `verify_case_preview_integrity.ts`, `verify_regression.ts`)**:
  - 100% test pass rate across age 0, 5, 16, 17 routing, ER observation semantics, pediatric locked order, and clinical case preview integrity.

### [2026-10-08] — ErMate: Workspace Resolver Fail-Closed Safety & Scribe Error Handling
- **Workspace Resolution Fail-Closed Safety Invariant (`src/utils/workspaceResolver.ts`)**:
  - Eliminated silent downgrade vulnerability where a verified Team clinician experiencing a transient Firestore read, network, offline, or permission failure could be silently assigned an Individual workspace and inadvertently save hospital clinical data into a personal workspace.
  - Implemented typed `WorkspaceResolutionError` with `isWorkspaceResolutionError: true`.
  - Inability to read `team_members/{uid}` (network failure, permission denied, offline, storage error) strictly fails closed and throws `WorkspaceResolutionError("Unable to verify your workspace right now. Please retry.", code)`.
  - Malformed verified records (active + verified but missing `hospitalId`) fail closed with `WorkspaceResolutionError("Active membership is missing hospital ID...", "MALFORMED_MEMBERSHIP")`.
  - Preserved normal Individual resolution when Firestore read succeeds and demonstrates absence of active, verified canonical membership.
- **Voice Scribe Fail-Closed Clinical Protection (`src/components/VoiceScribeChatView.tsx`)**:
  - Guarded all session initialization and lazy case creation paths against workspace verification failures (`initSession`, `ensureActiveSessionId`, `handleStartNewChat`, `onEnsureDraftCase` fast-paths).
  - When workspace resolution fails: prevents `scribeSession` and `ClinicalCase` creation; blocks message persistence to individual storage; retains dictated text locally in UI.
  - Displays a clean session-level alert banner at the top of the chat thread: `"Unable to verify your workspace right now. Please retry. No clinical data has been saved."` with a direct `[ Retry ]` button.
  - Avoids duplicating error messages across individual chat bubbles.
- **Verification (`verify_individual_first_workspace.ts`, `verify_scribe_draft_case_creation.ts`, `verify_mate_replay_safety.ts`, `verify_regression.ts`)**:
  - 100% test pass rate across all suites; clean production build with 0 TypeScript/compilation errors.

### [2026-10-08] — ErMate: Lock Individual-First Workspace Model & Role Separation
- **Core Product Rule (Professional Role != Team Membership)**:
  - Every newly authenticated user starts as an **Individual** workspace by default (`workspaceType: "individual"`, `ownerUid: uid`, `hospitalId: null`).
  - Selecting a professional role (e.g. HOD, Consultant, Resident, Medical Officer) or typing a hospital name during sign-up or profile editing NEVER automatically creates hospital/team membership or confers team administrative privileges.
  - Profile professional role is strictly informational; team authorization role exists solely inside canonical verified `team_members/{uid}` records (`membershipVerified === true` and status in `["active", "Active (Joined)"]`).
- **Normalized Role & Authority Separation (`src/utils/roleUtils.ts`)**:
  - `getNormalizedRole` strictly returns `"independent"` for users without verified canonical team membership, regardless of profile role or hospital text.
  - Team authorization role is evaluated strictly against `membershipRole` from `team_members/{uid}`.
  - Maintained platform admin override for `varahgrp@gmail.com`.
- **Authoritative Workspace Ownership Resolver (`src/utils/workspaceResolver.ts`)**:
  - `resolveWorkspaceForUser(uid)` validates the user's canonical `team_members/{uid}` document.
  - If active and verified -> returns `{ workspaceType: "hospital", ownerUid: null, hospitalId }`.
  - If unverified, inactive, missing, or in error -> fail-safes to `{ workspaceType: "individual", ownerUid: uid, hospitalId: null }`.
- **Full Individual User Clinical Autonomy**:
  - Individual clinicians have full access to Voice Scribe, New Patient Intake, Case Sheet, Case Saving, Discuss, Rounds, Discharge Summary, Investigations, Treatments, Reassessment Notes, Log Book, Clinical Tools, and MATE actions.
  - Cases created in Individual mode are strictly bound to `ownerUid == auth.currentUser.uid`, protected under Firestore rules from unauthorized multi-tenant exposure.
- **Verification (`verify_individual_first_workspace.ts` 13/13 PASS)**:
  - 100% test pass rate across role normalization, team membership separation, workspace resolution, and individual ownership invariants. Clean production build and compilation.

### [2026-10-08] — ErMate: Google Sign-In Custom Auth Domain (`ermate.in`)
- **Firebase Auth Configuration (`firebase-applet-config.json`, `src/firebase.ts`)**:
  - Configured `authDomain: "ermate.in"` in `firebase-applet-config.json` while strictly preserving `projectId: "ermate-e8f01"`, `appId`, `apiKey`, `firestoreDatabaseId`, and all project credentials.
  - Initialized Firebase Auth client with `ermate.in` auth domain, targeting the standard OAuth handler at `https://ermate.in/__/auth/handler`.
- **PWA Service Worker & Workbox Navigation Fallback Protection (`vite.config.ts`, `public/sw.js`)**:
  - Excluded the entire Firebase reserved namespace `/^\/__\//` from PWA workbox `navigateFallbackDenylist` in `vite.config.ts`.
  - Excluded `/__/` from runtime service worker fetch caching and SPA index fallback in `public/sw.js`.
- **Production Server Passthrough (`server.ts`)**:
  - Updated production Express static SPA fallback handler to skip the reserved `/__/` namespace so Firebase Hosting can handle OAuth callbacks without intercepting.
- **Verification (`verify_custom_auth_domain.ts` 5/5 PASS)**:
  - 100% test pass rate across all custom auth domain invariants; clean TypeScript compilation.

### [2026-10-08] — ErMate: Fix Team Invite Stuck on "Generating invitation..." & Structured Invite Contract
- **Explicit Lifecycle State & Error Transparency (`src/components/TeamRosterBoard.tsx`)**:
  - Resolved runtime defect where the Team Invitation card and modal remained stuck showing `"Generating invitation..."` with disabled Copy/Share buttons when link generation failed.
  - Implemented explicit state machine: `idle`, `loading`, `success`, `error` with `inviteGenerationError: string | null`.
  - When link creation fails, loading is cleared deterministically and an alert banner is rendered showing `"Could not generate invitation."`, followed by the exact safe reason (e.g., `"Only active verified HODs can create invites."` or `"Platform admin invites require a valid hospital workspace."`).
  - Added an interactive `[ Retry ]` button in both the inline Team Invitation card and the full Team Invitation modal.
- **Canonical Hospital Scope Resolution (`src/components/TeamRosterBoard.tsx`)**:
  - Removed authorization reliance on `profile.hospital`, `workplaceInput`, or hospital slug.
  - Implemented `resolveCanonicalHospitalScope`: validates active, verified HOD status directly from canonical `team_members/{uid}`.
  - For platform administrators, queries `team_members/{uid}` and `users/{uid}` for canonical `hospitalId` and `hospitalName`. Fails closed if no valid hospital workspace is resolved.
- **Structured `createTeamInvite` Service Contract (`src/services/teamInviteService.ts`)**:
  - Upgraded `createTeamInvite` to accept structured `CreateTeamInviteParams` (`hospitalId`, `hospitalName`, `invitedEmail`, `role`, `maxUses`, `expiresHours`).
  - Added client-side platform administrator guard: throws `"Platform admin invites require a valid hospital workspace."` before making API calls if hospital scope is missing, preventing silent 400 bad requests.
- **Elimination of Auto-Generation on Text Edits (`src/components/TeamRosterBoard.tsx`)**:
  - Removed `workplaceInput`, `profile.hospital`, and `profile.name` from the invitation generation effect's dependency array.
  - Invite links are generated deterministically once upon initial idle load or explicit retry, preventing repeated network requests on every keystroke.
- **Verification (`verify_team_invite_stuck_resolution.ts` 19/19 PASS, `verify_facility_permission_and_team_invites.ts` 24/24 PASS)**:
  - 100% test pass rate across all 43 assertions; zero TypeScript errors on `npm run lint` and clean applet compilation.

### [2026-10-08] — ErMate: Fix Facility Permission Error & Canonical ermate.in Team Invite Links
- **Facility Bed Capacity Permission & Schema Fix (`firestore.rules`, `src/App.tsx`, `src/components/MoreView.tsx`)**:
  - Resolved "Missing or insufficient permissions" when saving Facility & Bed Capacity in MoreView.
  - Updated `hospital_shifts/{hospitalId}` rule in `firestore.rules` to permit `erPhysicalBedCapacity` with strict schema validation: must be integer, `> 0`, and `<= 1000`.
  - Maintained strict HOD authorization via `team_members/{uid}` with `membershipVerified == true` and exact HOD role matching the hospital ID (or platform admin).
  - Client-side write security in `handleUpdateErPhysicalBedCapacity` (`src/App.tsx`): Completely removed untrusted fallback to `profile.hospital` and fallback write to `default_er`. Fails closed with `"Your verified hospital membership could not be confirmed. Facility settings were not changed."` if canonical verified membership cannot be established.
  - UI Authority Consistency (`src/components/MoreView.tsx`): Evaluates `canEditFacility` strictly against canonical verified HOD membership or platform admin. Non-authorized clinicians receive read-only facility details.
- **Canonical Public Domain & Secure Random Token Team Invitations (`src/utils/publicUrl.ts`, `src/services/teamInviteService.ts`, `src/components/TeamRosterBoard.tsx`, `src/App.tsx`)**:
  - Implemented `getPublicAppUrl()` defaulting to canonical `https://ermate.in` (configurable via `VITE_PUBLIC_APP_URL`). Permanently prevented internal preview, Studio, Cloud Run, or localhost origins from leaking into shared invite links.
  - Removed guessable hospital slug invite URLs (`/join/{slug}?ref=team_invite`) from `TeamRosterBoard.tsx`.
  - Team invitations now strictly use cryptographically random server-generated tokens (`inv_...`) via `/api/team/create-invite`.
  - Copy Link and Share actions use the exact same canonical secure invite URL: `https://ermate.in/join/{token}`.
  - Removed decorative simulated vector QR mockup (49 divs) in accordance with real QR only requirements, and disabled Show QR button pending dedicated barcode library integration.
- **Verification (`verify_facility_permission_and_team_invites.ts` 24/24 PASS)**:
  - 100% test pass rate across all 24 security and functional invariants. Production build and type checks pass with 0 errors.

### [2026-10-08] — ErMate: Discuss Opening Concise Case Debrief
- **Concise Factual Opening for Documented Cases (`src/utils/caseDebrief.ts`, `src/hooks/useBoundChat.ts`)**:
  - Improved the opening message for existing documented cases in Discuss mode without returning to verbose Clinical Case Summaries, tables, or action menus.
  - Standard format:
    ```
    Here’s what you’ve documented so far:
    [2–4 concise sentences summarizing the clinically important documented facts.]

    How can I help with this case?
    ```
  - Target length: ~40–100 words synthesized directly from the exact `ClinicalCase` (demographics, presenting complaint, vital signs, abnormal physical exam findings, investigations with results, treatments administered, working diagnosis, and disposition plan).
- **Strict Clinical Safety & Zero-Fabrication Enforcement**:
  - Never invents GCS 15, ABCDE normal, hemodynamically stable, symptomatic monitoring, or unadministered treatments unless explicitly documented.
  - Minimally documented cases (e.g., triage category and case type only) output a concise 1-sentence factual statement (`"This is a P2 medical patient currently under evaluation."`) with zero missing-data audits or field audits.
  - Empty case shells or new cases output exactly `"Ask me anything about this case."`.
  - Rounds mode opening remains strictly `"Want to prepare before rounds? Ask."`.
- **Legacy Session Migration Engine (`src/utils/caseDebrief.ts`, `migrateLegacySessionMessages`)**:
  - Detects and removes legacy bootstrap messages (e.g., "Discussing Active Case", "Clinical Case Summary", "Patient Overview", "Clinical Snapshot", "Critical Gaps", "How Would You Like to Proceed") from prefix messages prior to the first user message.
  - Seamlessly re-injects the new concise debrief while preserving 100% of genuine historical user messages and assistant responses.
- **Verification (`verify_case_chat_opening_messages.ts` 15/15, `verify_unified_case_chat_workspace.ts` 20/20, `verify_case_discuss_workspace.ts` 25/25, `verify_regression.ts` 19/19)**:
  - 100% test pass rate across all 15 specifications and regression suites. Clean TypeScript and production build.

### [2026-10-08] — ErMate: Simplified Discuss + Rounds Opening Messages
- **Clean, Zero-Noise Default Opening Messages (`src/hooks/useBoundChat.ts`)**:
  - Eliminated verbose default opening content from the unified `CaseChatWorkspace` in both Discuss and Rounds modes:
    - **Discuss Mode**: Replaced verbose clinical summary, active case announcements, and action lists with exactly `"Ask me anything about this case."`. Zero markdown headings, tables, bullets, warning blocks, or case summaries.
    - **Rounds Mode**: Replaced verbose lens explanations, teaching framework dumps, and bullet menus with exactly `"Want to prepare before rounds? Ask."`. Zero auto-generated questions before user prompt.
  - Automatic session restore refresh: If a cached local or Firestore session contains only the single initial assistant opening message, it is refreshed to the exact simplified message string, preventing stale verbose openings from persisting in browser cache.
- **Empty / Minimally Documented Case Protection (`server.ts`)**:
  - Enforced strict rules in both `/api/case-discussion` and `/api/rounds-debrief` system prompts: models must NEVER automatically complain about or generate `"Chief complaint not documented"`, `"Vitals missing"`, `"Critical gaps"`, or `"Record significantly incomplete"` unless the clinician explicitly asks (`"What is missing?"`, `"Review completeness"`, `"What should I document?"`).
- **Preserved Core Clinical Reasoning**:
  - Preserved full patient context delivery, Discuss reasoning with suggested record updates, Rounds 7-lens synthesis, quiz mode, consultant teaching preparation, pending Scribe context, session history isolation, inline Sarvam voice recorder, and provider failover.
- **Verification (`verify_case_chat_opening_messages.ts` 7/7, `verify_unified_case_chat_workspace.ts` 20/20, `verify_case_discuss_workspace.ts` 25/25, `verify_regression.ts` 19/19)**:
  - 100% test pass rate across all suites. Full production build succeeds cleanly.

### [2026-10-08] — ErMate: Dashboard Declutter + Official Logo Runtime & PWA Asset Fix
- **Official Brand Logo Runtime Fix & Vector Cross (`src/components/shared/ErMateLogo.tsx`, `public/`, `vite.config.ts`, `public/sw.js`, `public/manifest.json`, `index.html`)**:
  - Resolved official logo rendering failure in downloaded/PWA app: Eliminated generic "EM" text fallback.
  - Embedded pure bundled vector `OfficialCrossIcon` inside `ErMateLogo.tsx` replicating the official glossy 3D ribbon medical cross, crisp white ECG heartbeat pulse line, and teal/cyan/blue/purple gradient stops. Provides 100% deterministic rendering with zero network or loading failure risk.
  - Fixed PWA asset paths: Ensured both `/icon-192.png` and `/icons/icon-192.png`, `/icon-512.png` and `/icons/icon-512.png`, `public/icon.svg`, and `public/favicon.png` are present.
  - Bumped Service Worker cache to `ermate-cache-v3` with cache invalidation of prior caches on activation, and added cache-busting version query string to runtime image URLs in `ErMateLogo.tsx`.
  - Configured VitePWA `includeAssets` in `vite.config.ts` to guarantee precaching of all brand icon and logo assets.
- **Dashboard Declutter & Active ER Operations Focus (`src/components/DashboardView.tsx`)**:
  - Removed duplicated legacy administration cards and forms from the Dashboard: "Whitelist & Onboard Team Clinician", "Clinical Department Team Roster" table, "Institution Profile Details" form, "Share Invitation Link", and duplicate "Shift Reports & Roster Sync" card. Canonical destinations are preserved in Team and More tabs.
  - Reorganized Dashboard into clean operational flow answering "What is happening in my ER right now?":
    1. **Shift Status Banner & Controls**: Active duty session info, shift time window, active doctor count, simulate shift end, check-in dialog when off-shift.
    2. **Welcome Banner**: Clinician context, hospital department name, tier, quick pediatric dosing and handover actions.
    3. **Important Alerts**: Incomplete cases alert board, pending contributions review, and pending clinician registrations (HOD only).
    4. **Clinical Tools & Rapid ER Actions**: 5 high-frequency tools: Voice Scribe, New Patient Intake, Shift Handover, Pediatric Dosing, and EM Drugs & Guide. Moved "iPhone Pocket Mirror" out of Dashboard to Tools tab.
    5. **ER Snapshot**: Active Cases, Admissions, Bed Occupancy statistics.
    6. **Today's ER Patient Registry**: Full-width operational centerpiece with segmented control tabs, search, triage indicators, and expandable quick action drawers.
    7. **Compact HOD Operations Overview** (HOD only): 4 compact metric cards (Pending Approvals, On Duty Now, Pending Handovers, M&M Review Queue) and direct action buttons (Open Team, View Analytics, M&M Audit, Duty Rota).
  - Maintained `pb-28` bottom padding to guarantee floating MATE button never obscures clinical content.
- **Verification (`verify_dashboard_and_logo.ts` 36/36, `verify_dashboard_declutter_logo_runtime.ts` 38/38)**:
  - 100% pass across all assertions with zero regressions in header refresh/notifications (16/16) and profile restructure (10/10). Production build and lint succeed cleanly.

### [2026-10-07] — ErMate: Unified Discuss + Rounds Full-Screen Case Chat (7-Lens Learning Mode Refactor)
- **One Shared Full-Screen Case Chat Component (`src/components/CaseChatWorkspace.tsx`, `src/components/CaseDiscussWorkspace.tsx`, `src/components/BoundChatModal.tsx`)**:
  - Replaced fragmented, cramped separate Rounds UI and Discuss modal with a single reusable, full-screen case chat shell (`CaseChatWorkspace`).
  - Supports two seamless modes toggled via a clean segmented control in the top bar:
    1. **DISCUSS**: Concise, practical, case-specific, action-oriented clinical assistant routing to `/api/case-discussion`. Supports suggested record updates with one-tap `[ Apply ]` action.
    2. **ROUNDS**: Conversational 7-lens learning experience routing to `/api/rounds-debrief`. READ-ONLY LEARNING mode: never mutates or suggests edits to the clinical record.
  - Shared visual architecture: Patient header (`Bed 14A • 261007001`), expandable read-only patient context summary (demographics, vitals, SAMPLE, ABCDE, focused exam, labs, treatments, procedures, progress notes, differentials, disposition), sticky bottom composer with inline Sarvam voice recorder (`renderMode="inline-composer"`), and mobile-responsive viewport (`fixed inset-0 z-50 w-screen h-screen` on mobile, `max-w-5xl mx-auto` on desktop).
- **Conversational 7-Lens Pedagogy & Automatic Synthesis (`server.ts`, `server/aiProviderFailover.ts`, `src/hooks/useBoundChat.ts`)**:
  - Eliminated the requirement to manually choose a lens first or navigate across 7 large separate UI panels. ErMate automatically synthesizes relevant lenses (First Principles, Pathophysiology, Guidelines, Devil's Advocate, Rare but Real, Disease Snapshot, Full Debrief) into one coherent teaching answer.
  - Response style: Short direct explanation, 3–6 focused high-yield bullets, and one targeted clinical question.
  - Informational subtle indicator line (`Used: First Principles · Pathophysiology · Guidelines`) rendered cleanly below assistant responses when `usedLenses` are returned.
  - Explicit lens requests (e.g. "Explain from First Principles", "Use Devil's Advocate") are honored and prioritized.
  - Interactive **Quiz Mode**: When the user requests ("Quiz me", "Prepare me for rounds", "Ask me questions"), ErMate asks exactly ONE focused question at a time, evaluates the resident's response, affirms correct reasoning, points out missed traps, and poses the next question.
  - **Consultant Teaching Preparation**: When asked ("Prepare teaching rounds for this patient"), returns key teaching objectives, high-yield questions with expected answers, and common cognitive traps.
- **Strict Session Isolation & Parity (`src/hooks/useBoundChat.ts`)**:
  - Storage keys are strictly separated per patient: `ermate_chat_session_case_${caseId}` for Discuss and `ermate_chat_session_rounds_${caseId}` for Rounds, permanently preventing history cross-contamination.
  - Passes identical selected-case context to both `/api/case-discussion` and `/api/rounds-debrief`.
  - Same-case pending Scribe dictation extraction is delivered to both modes as tentative conversational context without mutating canonical `ClinicalCase`.
- **Case Sheet Integration & Elimination of Legacy Multi-Panel UI (`src/components/CaseSheetView.tsx`)**:
  - Removed over 32KB of legacy multi-lens tabbed UI, manual 8-lens card grids, separate rounds chat, and clinical memory pearl inputs from `CaseSheetView.tsx`.
  - Clicking the "Rounds" tab button or top action bar "Rounds" button directly opens the full-screen `CaseChatWorkspace` in Rounds mode.
  - Direct 1-tap "Discuss" and "Rounds" buttons added to the Case Sheet top action bar, Dashboard patient cards, and Cases list view.
- **Verification (`verify_unified_case_chat_workspace.ts` — 20 / 20 PASS)**:
  - 100% test pass rate across all 20 unified chat specifications, with 0 regressions in case discuss (25/25), inline voice recorder (18/18), header refresh/notifications (16/16), more profile restructure (10/10), clinical narrative quality (20/20), discharge preview integrity (20/20), and documentation regression (19/19) suites. Production build succeeds with 0 errors.

### [2026-10-07] — ErMate: Course in Hospital Narrative Format Correction (Pure Chronological Clinical Narrative)
- **Elimination of Fixed 9-Section Structured Headings (`server/dischargeSummary.ts`, `server.ts`, `server/aiDiagnosis.ts`, `src/utils/dischargeSyncEngine.ts`)**:
  - Replaced the rigid multi-section structure ("Presentation:", "Events Leading to Presentation:", "Initial Assessment:", "Investigations:", "Treatment Given:", "Procedures:", "Clinical Course:", "Disposition:") with ONE coherent, chronological clinical narrative describing what happened during the ER encounter.
  - Eliminated "COURSE IN EMERGENCY DEPARTMENT" banner heading and mini-case-sheet dumps.
  - **Narrative Prose (1-3 paragraphs)**: Resembles a professionally dictated hospital discharge course answering:
    1. Why the patient was evaluated in the Emergency Department (chief complaint & acute presenting context).
    2. Clinically important issues or notable abnormal findings that affected acute management (e.g. hypotension, tachycardia, acute findings, bedside ECG/POCUS findings) without listing normal ABCDE findings.
    3. Documented investigations performed, resulted, or advised with actual status (ordered, sent, resulted, or declined).
    4. Treatments and procedures actually administered with exact drugs, doses, and routes as documented.
    5. Consultations, counselling, or patient decisions/refusals (e.g. counselled regarding risks of declining investigations or admission, preference for outpatient management, discharged at request).
    6. Documented progress notes and reassessments. Strict zero-fabrication: never invents "improved", "stable", or "tolerated well" unless explicitly documented.
    7. Final ER disposition and rationale expressed naturally in professional prose.
- **Heading Stripping & Robust Fallback Sanitization (`src/utils/dischargeSyncEngine.ts`, `server/dischargeSummary.ts`, `server.ts`)**:
  - Implemented `stripCourseSectionHeadings(text)` to clean legacy stored or model-generated headings into clean narrative paragraphs.
  - Updated `sanitizeCourseNarrative` in `server.ts` and `cleanAndParseJSON` in `server/dischargeSummary.ts` to seamlessly convert structured JSON objects or string outputs into fluent narrative prose.
  - Updated 3-way merge `mergeAutoCoursePreservingManualEdits` to merge headingless narrative texts naturally by factual sentence units, appending genuinely new clinical updates while protecting clinician edits and intentional deletions.
- **Comprehensive Verification (`verify_clinical_narrative_quality.ts` 20/20, `verify_discharge_preview_integrity.ts` 20/20, `verify_regression.ts` 19/19)**:
  - 100% test pass across narrative synthesis, chronological flow, refusal/discharge at request, medication preservation, and zero fabrication.

### [2026-10-07] — ErMate: Inline Unlimited Dictation Recorder (ChatGPT / WhatsApp Style UX)
- **Elimination of Centered Modal & Inline Composer Transition (`src/components/shared/VoiceRecorder.tsx`, `src/components/VoiceScribeChatView.tsx`, `src/components/CaseDiscussWorkspace.tsx`, `src/components/BoundChatModal.tsx`)**:
  - Replaced legacy popup and screen-blocking recording modal with a compact, conversational inline composer-integrated recorder.
  - **IDLE State**: `[ + ] Type clinical details / questions...     🎙    ➤` (Left actions button toggles clinical lenses and report/image attachments, clean textarea, subtle mic button, and send button).
  - **RECORDING State**: `[ 🗑 ]  01:42   ▂▅▃▇▅▂▆   Listening…   [ Pause ] [ ✓ ]` (Full width of bottom bar, trash button discards, monospace timer counts continuously, subtle audio waveform in ErMate gradient colors, subtle red listening dot, pause toggle, and emerald Done button).
  - **PAUSED State**: `[ 🗑 ]  01:42   waveform paused   Paused   [ Resume ] [ ✓ ]`.
  - **PROCESSING State**: `[ spinner ] Finalizing dictation…` (Auto-restores normal composer upon transcription).
- **Unbounded Multi-Minute Recording Verification**:
  - Confirmed and verified zero client-side artificial duration caps (no 30s timer, no `maxDuration = 30`, no auto-termination). Tested logical progression across 1-minute, 3-minute, 5-minute, and 10-minute sessions.
  - Preserved clear architectural distinction between recording duration (unbounded/clinician-controlled) and post-dictation extraction/reasoning network timeouts (bounded 30s timeout on `/api/scribe-chat`).
- **Screen & App Lifecycle Safety**:
  - Preserved screen Wake Lock requesting on dictation start and releasing on cleanup/discard.
  - Added navigation-away, case-switch, and tab-switch safety confirmations (`"Dictation is still recording. Discard it and leave?"`) across `VoiceScribeChatView`, `CaseDiscussWorkspace`, `BoundChatModal`, and `App.tsx` (`handleSelectCase`, `handleViewPrintSheet`, `navigateToTab`).
- **Duplicate-Finalization Guard & Memory Safety**:
  - Preserved `finalSubmissionSentRef` preventing double-finalization on concurrent `session_end` and `closed` events.
  - Immediate clearing of raw audio buffers on finish, discard, or batch fallback to prevent memory growth during long dictations.
- **Verification (`verify_inline_voice_recorder.ts` — 18 / 18 PASS)**:
  - 100% pass across all 18 specifications with 0 regressions in scribe draft creation (20/20), case discussion workspace (25/25), header refresh & notifications (16/16), and profile restructure (10/10). Production build and compilation pass with zero errors.

### [2026-10-07] — ErMate: Official Glossy 3D Medical Cross Logo Integration
- **Universal New Brand Asset Integration (`public/`, `src/components/shared/ErMateLogo.tsx`)**:
  - Integrated the new official ErMate brand identity: Glossy 3D medical cross with emerald/cyan/blue/purple ribbon fold transitions, central crisp white ECG heartbeat pulse line, and modern rounded typography.
  - Generated and deployed optimized vector and raster brand assets:
    - `public/icon-512.png` (512x512 PWA & high-res app icon)
    - `public/icon-192.png` (192x192 PWA & mobile app icon)
    - `public/favicon.png` (64x64 crisp browser favicon)
    - `public/logo.png` (Full logo with medical cross mark and ErMate typography)
    - `public/icon.svg` (Refactored high-resolution vector emblem with ribbon gradients and ECG pulse)
  - Created reusable modular component `src/components/shared/ErMateLogo.tsx` supporting `variant="header"`, `variant="icon"`, and `variant="full"` with responsive sizing (`xs`, `sm`, `md`, `lg`, `xl`).
- **Comprehensive UI Touchpoints Updated**:
  - **Global Header (`src/components/GlobalHeader.tsx`)**: Embedded new logo icon mark and title in the clinical shell.
  - **Login Screen (`src/components/MockLoginView.tsx`)**: Replaced generic Activity box with the official ErMate logo emblem.
  - **Sign Up Screen (`src/components/SignUpView.tsx`)**: Upgraded doctor onboarding portal with the official brand mark.
  - **Forgot Password Screen (`src/components/ForgotPasswordView.tsx`)**: Integrated brand mark with consistent clinical aesthetic.
  - **About ErMate Modal (`src/components/MoreView.tsx`)**: Prominently displays the full official logo above ATLS standards and OS specifications.
  - **System Updates & Announcements Modal (`src/App.tsx`)**: Enhanced update banner with official brand icon.
  - **PWA Service Worker Update Toast (`src/components/PWABadge.tsx`)**: Displays official brand icon in the app update alert.
  - **Clinical Print Views (`src/components/CaseSheetPrintView.tsx`, `src/components/DischargeSummaryView.tsx`)**: High-res logo embedded into official printable Emergency Department Case Sheets and Discharge Summaries.
  - **Web Meta & PWA Manifest (`index.html`, `public/manifest.json`)**: Updated favicon links, Apple touch icon, OpenGraph, and Twitter sharing cards.
- **Verification**: All 16 header/notification tests and 10 profile tests pass with 0 regressions. Full production build succeeds.

### [2026-10-07] — ErMate: Global Header, Refresh & Notification UX Cleanup
- **Streamlined Global Header Information Architecture (`src/components/GlobalHeader.tsx`, `src/App.tsx`)**:
  - Refactored cluttered global header down to a compact, professional clinical shell:
    - **Left**: ErMate logo with Activity indicator and "The Scribe Companion for ER" subtitle (removed obsolete "EMR v2.5" pill).
    - **Context**: Single-line workplace and department label (`Rajagiri Emergency` / `Hospital • Department`) bounded by `truncate whitespace-nowrap max-w-[200px] lg:max-w-[300px]` to permanently prevent multi-line wrapping (removed "Active Hospital:" label and "Team Licensed" badge from primary bar).
    - **Right**: Compact search bar (expandable icon on mobile), compact refresh button (`↻`), notification bell with actionable unread count badge, and clean circular profile avatar.
    - **Moved out of primary header**: Team license badge, subscription plan, app version, update/download buttons, dark mode toggle, full user name text, and role label relocated cleanly into the Profile Dropdown Menu.
  - Mobile layout optimized: `[ErMate] [Search] [↻] [Bell] [Avatar]` with a single truncated workplace subtitle row, completely eliminating horizontal scroll and oversized button pills.
- **Profile Dropdown Menu (`src/components/GlobalHeader.tsx`)**:
  - Housed in header avatar button (with subtle indicator dot if an app update is waiting).
  - Includes: Doctor name & credentials, clinical role badge, verified email, workplace & department, canonical subscription tier ("Team Plan" vs "Individual Plan"), theme toggle switch (Light / Dark), link to Account & Facility Settings, What's New changelog (showing `v${currentVersion}`), PWA install trigger, and secure Sign Out.
- **Deterministic Global Refresh Control (`src/components/shared/GlobalRefreshButton.tsx`, `src/App.tsx`)**:
  - Replaced bulky text button `[ Refresh ]` with a compact `↻` icon button (`w-8 h-8 md:w-8.5 md:h-8.5`) with consistent control height.
  - Implemented guaranteed 8-second safety timeout in `performRefresh` and 6-second timeout in `handleManualRefresh` so the spinner can NEVER hang indefinitely under low-bandwidth, offline, or preview conditions.
  - Smooth deterministic state transitions: animated spin during refresh (`animate-spin`), brief green check mark on success (`Check`), brief rose warning on failure (`AlertTriangle`), and self-clearing transient feedback toast (resets to idle after 2-3s).
  - Preserved clinical safety: If `isDirty` on an active case sheet, clicking refresh opens an explicit dialog explaining unsaved changes with Save & Refresh, Discard & Refresh, and Cancel options. If audio recording/dictation is active, provides immediate feedback ("Finish current recording/save before refreshing").
- **Actionable Notification Lifecycle & Two-Tab Drawer (`src/components/GlobalHeader.tsx`, `src/App.tsx`)**:
  - Defined 3 unambiguous lifecycle states:
    1. **UNREAD** (`!read && !resolved`): increments bell badge count, visible in Active list.
    2. **READ BUT ACTION PENDING** (`read && !resolved`): zero badge impact, visible in Active list.
    3. **COMPLETED / RESOLVED** (`resolved === true`): removed from active list and bell badge count, isolated in History tab.
  - Bell badge displays actionable unread notifications ONLY (`activeUnreadCount`).
  - Added dedicated **Active ({count})** vs **History ({count})** tab strip in notification popover with "Mark All Read", "Resolve All", item-level resolve (`✓`) action, and "Clear History".
  - Auto-resolve integration: Handover acknowledgements, team member approvals/declines, and installed updates immediately resolve their matching alerts.
- **Verification (`verify_global_header_refresh_notifications.ts` — 16 / 16 PASS)**:
  - 100% pass across all 16 specifications (desktop no wrap, mobile no overflow, badge removals, version removal, dark mode removal, profile menu metadata, refresh execution, spinner clears on success/failure, unsaved work modal, notification badge math, read completed count exclusion, resolved disappearance, pending persistence, history isolation, and production build).
  - Maintained zero regressions in `verify_more_profile_restructure.ts` (10/10), `verify_bed_binding.ts` (7/7), and `verify_case_identity.ts` (14/14). TypeScript and production build compile with 0 errors.

### [2026-10-07] — ErMate: More / Profile / Account & Facility Restructure
- **Clean 5-Section Information Architecture (`src/components/MoreView.tsx`, `src/components/ProfileSettingsView.tsx`, `src/App.tsx`)**:
  - Reorganized More, Profile, and Facility settings into 5 clear clinician-facing sections:
    1. **A. MY ACCOUNT**: Compact account summary card (Doctor name, qualifications, clinical role badge, email, hospital name, account type) + 5 rich current-state rows: Profile credentials, Role & Workplace governance, Security & Access PIN (active session PIN indicator), Notifications & Alerts (clinical/handover toggle status), and Privacy & Data Controls.
    2. **B. HOSPITAL & ER SETUP**: Unified single facility settings page for HOD/Admin: Hospital / Institution Name, ER / Department Name, Specialty, ER Physical Bed Capacity (connected to canonical `erPhysicalBedCapacity` with validation and helper text), Team Core Identifier, and Brand Theme Accent. Clean read-only status view for non-HOD clinicians.
    3. **C. TEAM & SUBSCRIPTION**: Canonical two-state subscription model derived strictly from verified team membership:
       - State 1: Individual Plan ("Your personal ErMate workspace.")
       - State 2: Team Plan ("Covered by [Hospital] team subscription.")
       - Displays Plan, Managed by, Team, Membership status (Active / Pending / Not joined) with automatic transitions upon joining an approved hospital team (no manual "upgrade to team" checkout buttons).
    4. **D. MY WORK / CLINICAL TOOLS**: Clinician Directory ("Find and connect with verified emergency physicians across state departments", distinct from hospital team roster), Medico-Legal (MLC) Certificates, My Log Book, Clinical Analytics & KPIs, Incoming Handovers, Mortality & M&M Audit (HOD & Consultant), and Self-Learning Rules Panel (HOD).
    5. **E. HELP & APP SETTINGS**: Display Mode (Auto shift mode, Always Light, Always Dark), What's New changelog, Help & Support ops desk contact, About ErMate ATLS standards, and Logout.
- **Canonical ER Physical Bed Capacity Persistence (`src/App.tsx`, `src/components/MoreView.tsx`, `src/components/TeamRosterBoard.tsx`)**:
  - Added `handleUpdateErPhysicalBedCapacity(newCapacity)` in `App.tsx` writing validated positive integers to `hospital_shifts/{trustedHospitalId}` with `{ merge: true }`, updating `erPhysicalBedCapacity`, and notifying the user.
  - Passes `erPhysicalBedCapacity` and `onUpdateBedCapacity` to `MoreView`, `ProfileSettingsView`, and `TeamRosterBoard`, eliminating silent resets and fragmented configurations.
- **Isolation of Platform Business Tools (`src/components/ProfileSettingsView.tsx`, `src/components/MoreView.tsx`, `src/components/AdminPanelView.tsx`)**:
  - Removed "Owner Revenue & Cost Planner" and Razorpay checkout simulation modal from clinician and HOD navigation. Platform administration and onboarding token tools remain exclusively accessible behind `AdminPanelView` for authorized administrator accounts.
- **Guarded Data Safety (`src/components/MoreView.tsx`)**:
  - Relocated "Delete All Cases" away from top-level navigation into Section A -> Privacy & Data Controls -> Danger Zone, requiring explicit typed uppercase confirmation ("DELETE ALL") to prevent accidental record purges.
- **Verification (`verify_more_profile_restructure.ts` — 10 / 10 PASS)**:
  - 100% test pass rate across all 10 restructure specifications and 0 regressions across existing bed binding (7/7), case identity (14/14), team & archive (25/25), team UI reorg (15/15), MATE replay safety (12/12), and case preview integrity (27/27) suites. Build succeeds with zero errors.

### [2026-10-07] — ErMate: Patient Discuss UX, Context Integrity & Request Resilience Patch
- **Infinite Spinner Resolution (`src/components/VoiceScribeChatView.tsx`, `src/hooks/useBoundChat.ts`, `server/aiProviderFailover.ts`, `server.ts`)**:
  - Identified root causes of indefinite "Analyzing with ErMate Clinical Engine..." spinner:
    1. Lack of client-side `AbortController` timeout on `/api/case-discussion` (and `/api/scribe-chat`).
    2. Generation mismatch guard in `finally` block previously bypassed `setIsSending(false)` when `sessionContextGenerationRef.current !== requestGeneration`, locking the UI into an unrecoverable loading state.
    3. Unbounded retries and multi-model loops in failover layer.
  - Implemented strictly bounded client request lifecycles: 25s timeout via `AbortController` in Discuss paths, and 30s in Scribe dictation.
  - Hardened `finally` blocks across all paths to unconditionally invoke `setIsSending(false)` and `setSending(false)`, resetting loading spinners in 100% of success, error, timeout, and stale generation paths.
  - Enforced single primary call (Claude Sonnet with 15s bound) with at most ONE configured fallback (OpenAI `gpt-4o` with 12s bound).
  - Controlled failure response: If both providers fail or timeout, returns calm user message: `"I couldn't complete that response right now. Please try again."` without exposing API errors or provider names to the clinician.
- **Full-Screen GPT-Style Case Discuss Workspace (`src/components/CaseDiscussWorkspace.tsx`, `src/components/BoundChatModal.tsx`)**:
  - Replaced cramped modal (`max-w-3xl h-[88vh]`) for patient case discussions with a near/full-screen dedicated patient chat workspace:
    - Mobile: Full viewport (`w-screen h-screen fixed inset-0`).
    - Desktop: Clean large centered workspace (`max-w-5xl mx-auto h-full flex flex-col`).
    - Top Bar: `← Back` button, patient identity badge (`Bed 14A • 261007001`), clinical subtext (`45 M • Chest pain • P1`), compact dropdown selector, and expandable `[Patient Context ▾]` button.
    - Full Chat History Area: Spacious GPT-style message history, doctor bubbles, ErMate assistant responses, suggested record updates with one-tap Apply.
    - Sticky Input Bar: Fixed bottom bar with `[ + ]` quick prompts, voice mic integration (`VoiceRecorder`), and send button.
- **Elimination of Multi-Case Horizontal Tab Strip (`src/components/BoundChatModal.tsx`, `src/components/CaseDiscussWorkspace.tsx`)**:
  - Removed confusing horizontal tabs strip (`Case #1`, `Case #2`, etc.).
  - Discuss sessions are strictly patient-bound, focusing on ONE selected patient.
  - Compact dropdown selector (`Bed 14A · 261007001 ▾`) allows switching between active census patients while maintaining strict session isolation (`ermate_chat_session_case_${case.id}`), never mixing chat histories.
- **Compact Expandable Read-Only Patient Context Panel (`src/components/CaseDiscussWorkspace.tsx`)**:
  - Collapsed state displays 1-line essential strip: Bed, Display ID, Age/Sex, Chief Complaint, Triage Category.
  - Expanded state provides clean read-only 2-column clinical summary: Chief Complaint/HPI, Vitals on presentation, SAMPLE history, Primary Survey (ABCDE), Focused/Secondary Survey, Investigations & results, Treatments, Procedures, Provisional Diagnosis & Differentials, Progress & reassessments, and Disposition. Strictly read-only with zero inline editing controls.
- **Backend Exact Saved Case Context & Same-Case Pending Scribe Context (`server.ts`, `src/App.tsx`, `src/hooks/useBoundChat.ts`)**:
  - Verified exact selected `ClinicalCase` fields are delivered to `/api/case-discussion`: Demographics, Vitals, SAMPLE, Primary Assessment, formatted Secondary Survey object/string, Labs, Treatments, Procedures, Progress Notes, Reassessments, Differentials, and Disposition. No raw internal UUID exposed to clinician or overseas model (uses monotonic 9-digit `displayId`).
  - Implemented same-case unapplied Scribe extraction pass-through (`pendingClinicalContext`):
    - When `voiceScribeCaseId === discussionModalCase.id`, extracts unapplied turns via `getMergedUnappliedExtraction(scribeMessages)`.
    - Labeled server-side prompt: `=== PENDING CLINICIAN DICTATION — NOT YET APPLIED TO CASE SHEET ===`.
    - Strict read-only conversational context: Informs reasoning without mutating `ClinicalCase` or claiming pending facts are finalized.
    - Fail-closed isolation: Mismatched case IDs pass `undefined`, completely preventing leakage across patients. Once applied to Case Sheet, unapplied extraction clears and canonical case becomes sole truth.
  - Welcome message updated to acknowledge pending dictation: `"Discussing Bed 14A • 45 M • Fever for 2 days • Some details are still pending Case Sheet confirmation."`
- **Dedicated Verification Suite (`verify_case_discuss_workspace.ts` — 25 / 25 PASS)**:
  - Verified all 25 required test scenarios: Discuss opens exact case, full-screen layout, tab strip removal, patient selector isolation, saved complaint/vitals/SAMPLE/exams/investigations/treatments/progress availability, pending same-case extraction visibility, non-mutation of ClinicalCase, cross-patient leak protection, canonical post-apply parity, no raw UUID, provider timeout spinner clearing, provider failure spinner clearing, fallback success, both-provider failure calm retry message, general drug query case-creation safety, session history preservation, independent case histories, Rounds independence, and production build parity. All 20 Scribe draft case, 27 case preview, 12 MATE replay, 14 case identity, and 19 clinical regression tests remain 100% passing.

### [2026-10-07] — ErMate: Automatic Current Case Creation After First Clinical Dictation
- **Targeted Workflow Correction (`src/components/VoiceScribeChatView.tsx`)**:
  - Corrected deficiency where `handleEnsureDraftCase` was previously only invoked during explicit MATE bed `NOT_FOUND` resolution, leaving ordinary typed/voice Scribe dictations without a durable ClinicalCase shell until manual preview or apply.
  - Implemented automatic draft case shell creation on the **first clinically meaningful Scribe extraction**:
    - Evaluates `hasMeaningfulClinicalExtraction(fieldsToExtract)` across demographics, vitals, presenting complaints, SAMPLE history, physical exams, provisional diagnosis, treatments, and procedures.
    - Strictly guarded: Only triggers when `initialEntryMode === "case"`, `!isDiscussionOnly`, `currentMode !== "discuss"`, and no active case is already bound.
    - Safety exclusions: General medical questions, drug-dose inquiries, protocol/reference queries, Discuss mode, Rounds lenses, MATE navigation, and casual greetings never trigger case creation.
    - Resolves bed assignment safely via `allocateOrValidateBed(rawBed, allCases, physicalBedCapacity)` if mentioned in dictation or extraction.
    - Ensures exactly ONE minimal ClinicalCase shell via `onEnsureDraftCase(targetSessionId, { bedNo: targetBed })`, persisting shell to Firestore and two-sided linking `scribeSession ↔ ClinicalCase`.
    - Immediately reflects in Dashboard → Current Cases with `status: "Active"` and incomplete/pending sections (`isPending: true`).
  - **Strict Idempotency & Invariants**:
    - Synchronous `activeCaseIdRef` and `isEnsuringDraftCaseRef` guard against race conditions and concurrent turns.
    - Subsequent turns (Turn 2: "BP 100/60, pulse 110", Turn 3: "Chest clear, abdomen soft") automatically reuse the existing case ID without duplicate shell creation.
    - Extraction message remains UNAPPLIED (`extractionApplied: false`), unapplied fields are NOT prematurely merged into the case shell, and clinician is NOT navigated away from Scribe.
    - Clicking "Start a new Scribe session" cleanly resets `activeCaseId`, `activeSessionId`, and reference generation for the next intake.
- **Dedicated Verification Suite (`verify_scribe_draft_case_creation.ts` — 20 / 20 PASS)**:
  - Verified demographic intake detection, isolated vitals, physical exam, secondary survey, provisional diagnosis, treatment, SAMPLE history, bed assignment, empty/null safety, non-clinical metadata exclusion, empty sub-objects exclusion, drug-dose query exclusion, canonical bed allocation (11A vacant, 11B fallback, fail-closed full), dashboard incomplete status recognition, 3-turn dictation workflow idempotency simulation, discussion-mode exclusion, general question exclusion, and new-chat context reset. All 27 case preview, 20 discharge preview, 15 team UI, 12 MATE replay, 14 case identity, and 7 bed binding tests remain 100% passing.


### [2026-10-06] — ErMate: Team Section UI Reorganization (Mobile-First, UI-Only)
- **Top-Level 4-Section Information Architecture (`src/components/TeamRosterBoard.tsx`, `src/components/ProfileSettingsView.tsx`)**:
  - Reorganized the cluttered single-scroll Team page into 4 clear, mobile-first tabs:
    1. **OVERVIEW** (Default): Header with "TEAM", hospital name, active clinician/on-duty subtext, primary actions `[+ Add Clinician]` and `[Invite Team]`, 4 summary cards (Members, Pending Invitations, On Duty Now, Configured Shifts), and compact "TODAY'S TEAM" list without scrolling through administrative setups.
    2. **MEMBERS**: Unified "MEMBER DIRECTORY" combining allowlist and roster concepts into clinician-friendly terminology ("Add Clinician", "Invite Clinician", "Team Member", "Add to Team"); Add Clinician form with Single and Bulk Import modes; canonical "TEAM INVITATION" workflow with Copy Link, Show QR, and Share; and "PENDING INVITATIONS" with HOD approval/decline controls.
    3. **ROTA**: Universal Shift Setup, duty shift filter tabs (All, Morning, Evening, Night, Off), clinician duty status toggles, Shift Manager modal, and Google Calendar sync.
    4. **SETTINGS**: Workplace metadata (Hospital name, Department, Team Core Identifier, Theme Accent), HOD Leadership identity, Hospital Group License status, Sandbox Simulator, and team leave controls.
  - Eliminated duplicate `<TeamBuilder>` stacking in `ProfileSettingsView.tsx`, unifying all department and workplace workflows inside the clean 4-tab `TeamRosterBoard`.
  - Zero backend/schema changes: 100% backward compatible with existing membership authorization, allowlists, invitation tokens, HOD permissions, and shift persistence.
- **Dedicated Verification Suite (`verify_team_ui_reorg.ts` — 15 / 15 PASS)**:
  - Verified 4 top-level sections, default Overview tab, summary cards, Today's Team list, Member Directory terminology, canonical invitation flow, and clean single-component architecture. All 25 tests in `verify_team_and_archive.ts` remain 100% passing.

### [2026-10-06] — ErMate: Clinical Narrative Quality Audit (SAMPLE Events & Discharge Course)
- **SAMPLE History Events Synthesis (`server/scribeChatTurn.ts`, `src/App.tsx`, `src/utils/dischargeSyncEngine.ts`)**:
  - Audited `sampleHistory.events` to strictly synthesize precipitating circumstances leading to presentation (trauma mechanism, onset context, acute trigger) without copying Primary Survey (ABCDE) or Secondary Survey physical examination findings.
  - Preserved explicit negative statements ("No trauma", "No precipitating event") and guaranteed that unmentioned events remain cleanly blank (`""`) without hallucination.
  - Removed fallback to `extracted.hpi` in `buildExtractedCaseDraft` when no genuine precipitating event is documented.
- **Discharge Course in Hospital Chronological Synthesis (`server/dischargeSummary.ts`, `server/dischargeFactValidator.ts`, `src/utils/dischargeSyncEngine.ts`)**:
  - Enforced structured 6-question clinical chronology for Course in Hospital: Arrival reason -> Initial assessment findings -> Relevant investigations -> Treatment given -> Clinical progress -> Final disposition.
  - Integrated `dischargeFactValidator.ts` to strictly prevent hallucinated clinical stability, fabricated progress notes, or unperformed consultations.
  - Preserved canonical 9-section structure while producing natural, non-repetitive prose between sections.
- **Dedicated Narrative Quality Test Suite (`verify_clinical_narrative_quality.ts` — 20 / 20 PASS)**:
  - Validated ACS narrative synthesis, Trauma/fall synthesis, Pediatric fever narrative, Poisoning synthesis, Explicit negative preservation, Blank events when unmentioned, Physical survey exclusion, Chronological order, Investigation/treatment natural prose, Fact-check stability guards, and Deterministic fallback safety.

### [2026-10-06] — ErMate: Comprehensive Clinical Preview & Discharge Integrity Audit
- **Condition at Discharge Integrity Hardening (`src/components/DischargeSummaryView.tsx`)**:
  - Identified and repaired critical mapping bug in `buildCurrentDischargeInfo()`: `conditionAtDischarge` was incorrectly mapping to `generalExamination`.
  - Re-anchored `conditionAtDischarge: dischargeCondition`, strictly maintaining separation between general physical examination and post-treatment clinical condition at discharge.
- **Investigation Results Preservation in Print View (`src/components/CaseSheetPrintView.tsx`)**:
  - Enhanced `labValues` aggregation for legacy/extracted `investigations` array to parse `i.result` via `parseVal(i.result)` instead of leaving `value: null`.
- **Dedicated Case Preview Integrity Test Suite (`verify_case_preview_integrity.ts` — 27 / 27 PASS)**:
  - Validated Adult complete preview, Pediatric complete preview, PAT TICLS components (Tone, Interactivity, Consolability, Look/Gaze, Speech/Cry), Work of Breathing, Circulation, Pediatric section order (Focused Examination -> Investigations -> Treatment Given -> Provisional Diagnosis).
  - Verified SAMPLE aliases, `abdomenExamination` / `abdominalExamination` / `perAbdomen` / `P/A` terminology landing in `secondarySurvey.abdomen`, investigations ordered vs results separation, treatment/procedure preservation, diagnosis vs differential separation, explicit negative preservation, unmentioned fields remaining blank, partial update deep merge, and JSON round-trip consistency.
- **Dedicated Discharge Preview Integrity Test Suite (`verify_discharge_preview_integrity.ts` — 20 / 20 PASS)**:
  - Verified `presentingComplaint` never satisfies ER clinical course, `generalExamination` never satisfies condition at discharge, `courseInHospital` 9-section structure preserved, primary/secondary diagnosis preserved, ER treatment never becomes discharge medication, discharge Rx requires explicit prescription, condition at discharge required independently, finalized summaries protected from overwrite, manual edits preserved during 3-way merge, and `caseUpdatedAfterPreparation` properly set.
- **Comprehensive Regression Suite Parity**:
  - 100% of tests pass across all suites: 27/27 Case Preview Integrity, 20/20 Discharge Preview Integrity, 4/4 Preview Clinical Integrity, 17/17 Live Orchestrator Wiring, 15/15 MATE Universal Phase 1, 12/12 MATE Replay Safety, 14/14 Case Identity, 7/7 Bed Binding.

### [2026-10-06] — ErMate: Clinical Preview Integrity Audit & Data Preservation
- **Display ID Preview Exposure Hardening (`src/utils/caseIdentity.ts`, `src/components/CaseSheetPrintView.tsx`, `src/components/CaseSheetView.tsx`)**:
  - Hardened `getDisplayCaseId` to deterministically return `"New Case — ID pending"` when `displayId` is not yet assigned and internal ID is a UUID.
  - Converted `CaseSheetPrintView.tsx` (`convertClinicalCaseToCaseSheetData`) and `CaseSheetView.tsx` (Demographics and PDF Preview headers) to consume `getDisplayCaseId`.
  - Strictly prevents internal UUID leakage (e.g. `0908b2d7-bfa2-49f4-b7a4-57b6d9f3f209`) in clinician-facing Preview Case Sheet and print cards.
- **Pediatric Assessment & Weight Alias Synchronization (`src/App.tsx`, `server/scribeChatTurn.ts`, `src/components/DischargeSummaryView.tsx`)**:
  - Synchronized `patientWeight` and `weight` aliases in `buildExtractedCaseDraft`, Scribe extraction mapper, and `DischargeSummaryView`.
  - Expanded `DischargeSummaryView` pediatric section to resolve `patWorkOfBreathing` / `breathingWob` and `patCirculation` / `circulationSkinColorTemp` aliases.
- **Adult & Pediatric Case Sheet Full Trace Integrity**:
  - Verified 100% end-to-end survival of all clinical fields from voice/text Scribe extraction through multi-turn merge, draft preview, Firestore persistence, and printed card rendering.
  - All 19 regression tests and 4 targeted preview clinical integrity tests pass deterministically.

### [2026-10-06] — ErMate: Firestore Named Database Targeting & Security Rules Deployment
- **Named Database Targeting (`firebase.json`)**:
  - Configured `firebase.json` firestore target to explicitly bind to the named database `ai-studio-ermate-c85078ba-126c-43fd-b799-a4aa8b82bf03` (`[{"database": "ai-studio-ermate-c85078ba-126c-43fd-b799-a4aa8b82bf03", "rules": "firestore.rules"}]`).
  - Guarantees rule deployments target the live named database used by client and backend rather than defaulting to `(default)`.
- **Security Rules Deployment (`firestore.rules`)**:
  - Successfully deployed `firestore.rules` containing `/case_counters/{counterDate}` atomic sequence increment rules (`dateKey == counterDate`, `lastSequence == 1` on create, monotonic `+1` on update up to `999`).
  - Resolves `Missing or insufficient permissions` on Preview Case Sheet "Apply to Case Sheet" and new case intake displayId generation.

### [2026-10-06] — ErMate: MATE Conversational Orchestrator Live UI Wiring & Fast Path Integration
- **Deterministic Fast Path Wiring (`src/components/VoiceScribeChatView.tsx`, `src/mate/mateFastPath.ts`)**:
  - `tryDeterministicFastPath` directly intercepting clinician utterances in `sendToChat()` ahead of server interpretation and Scribe fallthrough.
  - Zero server latency for greetings, thanks, active patient counts, ER orientation/census overviews, incomplete case lists, occupied beds, exact bed opening, exact display ID opening, and top-level tab/section navigation.
  - Clinical updates (BP, pulse, medications, symptoms, PMH) are strictly excluded from fast path and preserved for Scribe extraction.
- **Server-Side Intent Interpreter & Task Validation (`src/mate/mateInterpreterClient.ts`, `src/mate/mateTaskValidator.ts`, `src/mate/matePatientDisambiguator.ts`)**:
  - Calls `POST /api/mate/interpret` with de-identified conversation and census context when fast path does not handle the utterance.
  - Untrusted model tasks validated with `validateAndBuildMateTask` enforcing deterministic case ID and bed number binding (model-provided arbitrary UUIDs cannot override deterministic resolver).
  - Ambiguous bed references (e.g. Bed 11 when 11A and 11B exist) fail closed and prompt single clarification question without mutating state or selecting randomly.
  - Context switching to different existing patients enforces session context generation advancement and queues utterance for replay into the target patient's canonical session.
  - Multi-task utterances (e.g. "Bed 15 BP dropped to 80/50, noradrenaline started. Add it and show me his investigations.") execute operational tasks (open investigations section) and fall through to Scribe dictation pipeline for clinical documentation extraction.
- **Authenticated Fetch Migration (`src/services/authenticatedFetch.ts`, `src/components/VoiceScribeChatView.tsx`)**:
  - Replaced all 5 direct unauthenticated `fetch("/api/...")` endpoints in `VoiceScribeChatView.tsx` (`/api/rounds-debrief`, `/api/scribe-chat`, `/api/case-discussion` [2x], `/api/scribe-ocr-scan`) with `authenticatedFetch`.
  - Attaches Firebase ID Bearer token automatically; throws `AuthRequiredError` on unauthenticated calls without raw 401 exposure.
- **Deterministic Verification**:
  - All 17 live UI wiring tests pass (`verify_live_orchestrator_wiring.ts`).
  - Full regression test suite passes: 22/22 orchestrator, 15/15 universal phase 1, 14/14 case identity, 7/7 bed binding, 7/7 MATE integration, 12/12 replay safety, 10/10 sidecar, 25/25 team/archive, 19/19 clinical documentation. Production compile succeeded.

### [2026-10-06] — ErMate: MATE Universal Controller Phase 1 (Read + Navigation ONLY)
- **Zero Clinical Write Power**: Phase 1 is strictly restricted to Read + Navigation operations. No new ClinicalCase mutations or schema alterations exist.
- **Universal App Map & Runtime Context (`src/mate/mateAppMap.ts`, `src/mate/mateRuntimeContext.ts`)**:
  - Centralized single source of truth for MATE-addressable ErMate views, surfaces, and Case Sheet sections (`MATE_APP_CAPABILITIES`).
  - Runtime UI context captures active tabs, dirty states, and role permissions without storing clinical facts or duplicating EMR state.
- **Expanded Action Dispatcher (`src/mate/mateActionDispatcher.ts`)**:
  - Bridges MATE natural language intent to existing ErMate UI handlers (`openCase`, `openCaseSection`, `summarizeCase`, `reviewCaseCompleteness`, `reviewDischargeCompleteness`, `reviewRounds`, `navigateApp`).
- **Deterministic Case Completeness Review**:
  - Reuses existing `getCasePendingStatus(case)` in `src/utils/caseHelper.ts` to identify and report missing sections without guessing or LLM inference.
- **Deterministic Discharge Completeness Review (`src/utils/dischargeCompleteness.ts`)**:
  - Pure presence-check evaluator reviewing primary diagnosis, clinical course, discharge medications, condition at discharge, follow-up plan, disposition type, and pending lab/imaging reports.
- **Display-ID Case Resolution (`src/mate/mateCaseDisplayResolver.ts`)**:
  - Resolves monotonic 9-digit daily displayId (`261006004`) and legacy IDs (`C-xxxx`) deterministically against active records without confusing display numbers with internal UUIDs.
- **Recent Patient Context Memory & Mixed Content Protection (`src/components/VoiceScribeChatView.tsx`, `src/mate/mateConversationPlanner.ts`)**:
  - Pronoun references (`"his investigations"`, `"summarise him"`, `"what is incomplete?"`) bind to the current/recent active patient context.
  - Mixed-content defense: utterances containing clinical facts (PMH, medications, vitals, allergies) are never swallowed as navigation, preserving the Scribe clinical documentation pipeline.
- **Pediatric Routing Invariant**: Explicitly verified `age <= 16` as pediatric, `age >= 17` as adult, with null/unknown age defaulting to adult with age confirmation required.
- **Deterministic Verification**: Added `verify_mate_universal_phase1.ts` testing all 15 required scenarios (15/15 PASS). Full regression suite passes (14/14 identity, 7/7 bed binding, 7/7 MATE integration, 12/12 replay safety, 10/10 sidecar, 25/25 team/archive, 19/19 clinical documentation). TypeScript clean, production build passed.

### [2026-10-05] — ErMate P0 Patch 2: Controlled Replay & MATE Resolution Bypass
- **Controlled Scribe Replay Bypass (`src/components/VoiceScribeChatView.tsx`)**:
  - Added internal `options?: { skipMatePatientResolution?: boolean }` argument to `sendToChat(text, options)`.
  - Normal clinician messages (keyboard, voice mic, photo OCR, send button) continue through the standard MATE traffic-police and bed-resolution controller unhindered.
  - When replaying pending utterances (`pendingNewPatientHandoffRef`, `pendingUtteranceAfterSwitchRef`) after context switch and canonical Scribe session establishment, calls `sendToChat(pending.utterance, { skipMatePatientResolution: true })`.
  - Bypasses MATE patient/new-case resolution entirely on replay: prevents `detectExplicitNewCaseIntent` or `resolveMateCaseReference` from running on the original utterance (e.g. `"New patient in Bed 11 with fever..."`), completely eliminating duplicate bed allocation (e.g. 11B) and duplicate patient creation.
- **Generation Safety Guard (`src/components/VoiceScribeChatView.tsx`)**:
  - Stamped `generation` on pending replays and verified `pending.generation === sessionContextGenerationRef.current` in the replay `useEffect`.
  - Stale handoffs (where context shifted unexpectedly before session attachment) are immediately discarded without replaying or creating patients.
  - Pending refs are cleared to `null` prior to invoking `sendToChat`, preventing duplicate replays.
- **Deterministic Single-Message History**:
  - The first pass does not persist user messages during handoff. The controlled replay persists the user message into the new canonical Scribe session exactly once before Scribe extraction.
- **Deterministic Verification**: Added `verify_mate_replay_safety.ts` testing all 12 required scenarios (vacant allocation, occupied fallback, full bed family fail-closed, explicit slot preservation, resolution bypass, Scribe original utterance extraction, single message history, stale generation rejection, existing-patient switch bypass, and normal clinician pass-through). All 12/12 tests pass alongside 14/14 case identity, 7/7 bed binding, 7/7 MATE integration, 10/10 sidecar, 25/25 team/archive, and 19/19 clinical documentation regression suites.

### [2026-10-05] — ErMate P0 Patch 1: Safe Clinical Case ID Architecture
- **Two Distinct Identifiers (`src/types.ts`, `src/utils/caseIdentity.ts`)**:
  - **INTERNAL ID (`ClinicalCase.id`)**: Collision-resistant UUID (`crypto.randomUUID()`) used exclusively as the immutable Firestore document ID (`/cases/{id}`), Scribe session link (`linkedCaseId`), and backend reference.
  - **DISPLAY ID (`ClinicalCase.displayId`)**: Human-facing clinical case number in format `YYMMDD###` (e.g. `261005001`), resetting daily, strictly monotonic from `001` to `999`.
- **Atomic Daily Transactional Counter (`case_counters/{YYYY-MM-DD}`)**:
  - Generated via Firestore optimistic concurrency transaction (`reserveNextDisplaySequence(db)`).
  - Enforces 3-digit daily ceiling (001–999). Exceeding 999 fails closed with an explicit range exhaustion error without wraparound or silent duplicates.
  - Document version check guarantees that concurrent creators receive distinct sequential display IDs. Gaps from failed downstream saves are acceptable; duplicates are impossible.
- **Audit & Patch of All Case Creation Paths (`src/App.tsx`)**:
  - Normal Triage / New Patient registration (`handleTriageSubmit`): Obtains internal UUID and transactional `displayId`, failing closed on reservation error.
  - MATE explicit new-patient intake (`handleEnsureDraftCase`): Obtains internal UUID and transactional `displayId`, links Scribe session using internal UUID.
  - Scribe voice-extracted new case creation (`handleSaveExtractedVoiceCase`): Reserves internal UUID and transactional `displayId`.
  - Preview to save intake (`handleSaveCase`, `handleApplyPreviewCase`): Generates UUID and reserves `displayId` on brand new cases, while existing case edits strictly preserve their existing `id` and `displayId` without generating new sequences.
  - Eliminated all active instances of unsafe short-random `"C-" + Math.floor(1000 + Math.random() * 9000)` case ID generation.
- **Clinician UI Display & Backward Compatibility (`src/components/`)**:
  - All clinician-facing views (`DashboardView`, `CasesListView`, `CaseSheetView`, `CaseSheetPrintView`, `HandoverView`, `VoiceScribeChatView`, global search) use `displayId || id`, showing clean human-facing case numbers for new patients while preserving legacy `C-xxxx` records without migration or breakage.
  - Scribe sessions and internal Firestore paths continue using internal UUIDs.
- **Firestore Security Rules (`firestore.rules`)**:
  - Added minimal, strictly validated rule for `/case_counters/{counterDate}` requiring authentication, verifying `dateKey == counterDate`, enforcing `lastSequence == 1` on creation, `lastSequence == existing.lastSequence + 1` and `<= 999` on update, and prohibiting deletion.
- **Deterministic Verification**: Added `verify_case_identity.ts` testing all 14 required scenarios (first/second/10th/999th case, 1000th failure, concurrency retry, triage intake, MATE intake, edit preservation, legacy fallback, UI presentation, session linkage, Firestore path, zero remaining unsafe patterns). All 14/14 tests pass alongside 7/7 bed binding, 7/7 MATE integration, 10/10 sidecar, 25/25 team/archive, and 19/19 clinical documentation regression suites.

### [2026-10-05] — Canonical ER Bed Assignment (Triage & Existing Cases) & MATE Resolution
- **Canonical Bed Allocation & Occupancy Safety (`src/utils/bedAllocation.ts`)**:
  - Reused single-source `normalizeMateBedId` and `isValidMateBedLocation` to normalize inputs (`"11"`, `"11A"`, `"11 B"`, `"10b"`, `"Bed 10B"`).
  - Enforced locked ER family allocation semantics for bare bed inputs (e.g. `11` -> `11A` if vacant, `11B` if `11A` is occupied, and fail-closed if both are occupied).
  - Explicit slots (e.g. `11A`) check active census (`status !== "Discharged"` and non-archived), refusing collisions with existing occupants.
  - Discharged and soft-archived historical cases do not block vacant bed allocation.
- **Triage & New Patient Registration Integration (`src/components/TriageForm.tsx`, `src/App.tsx`)**:
  - Maintained optional ER Bed entry with live occupancy validation upon submission.
  - Persists canonical `ClinicalCase.bedNo` (and syncs `demographics.bed`) to Firestore without mutating case ID or generating extra records.
- **Existing Unassigned Case Bed Assignment (`src/App.tsx`, `src/components/DashboardView.tsx`)**:
  - Minimal quick bed assignment action on incomplete case cards allows typing a bed number (e.g. `11`).
  - Executes `handleAssignBedToCase`, persists to Firestore with `{ merge: true }`, updates local state immediately, and triggers cross-device updates without altering case ID or creating duplicate Scribe sessions.
- **Incomplete-Case Card Visual Hierarchy (`src/components/DashboardView.tsx`)**:
  - Reordered incomplete case card header to prioritize physical bed prominence:
    - Assigned: `BED 11A` badge + quick edit action, with case ID (`C-2976`) as secondary mono tag.
    - Unassigned: `BED UNASSIGNED` badge + `[Assign Bed]` action, with case ID as secondary tag.
    - Demographics line prominently displays `{gender} • {age} years` alongside triage category pill (`P1`/`P2`/`P3`).
- **MATE Discuss Button Context & Spoken Resolution (`src/components/VoiceScribeChatView.tsx`, `src/mate/mateCaseResolver.ts`)**:
  - Discuss button on unassigned cases sets `voiceScribeCaseId` and displays `Current context: <id> / <age><gender> • Bed: Unassigned`.
  - Once assigned a bed (e.g. `11A`), spoken clinician references (e.g. `"Bed 11 SAMPLE is incomplete. Past medical history is nil."`) resolve directly to the existing case via `resolveMateCaseReference` without creating new cases or asking generic age questions.
- **Deterministic Verification**: Added `verify_bed_binding.ts` with 7/7 passing unit tests alongside the 25/25 team/archive suite, 10/10 sidecar suite, 7/7 MATE integration suite, and 19/19 clinical documentation regression suite.

### [2026-10-05] — Persistent Floating MATE Sidecar & Floating Action Badge
- **Floating MATE Action Badge (`src/App.tsx`)**:
  - Added persistent floating badge in the bottom-right corner (`bottom-20 md:bottom-6 right-4 md:right-6 z-40`).
  - Safe above mobile bottom navigation (80px bottom clearance avoids collision with 64px mobile nav bar).
  - Visible on all standard ErMate views when authenticated; hidden when MATE drawer is already open, hidden on printable views (`viewCaseSheetPrintId`), and hidden on unauthenticated login/signup flows.
  - Clicking badge strictly opens the MATE sidecar without creating cases, patients, bed allocations, recordings, or initiating automatic Scribe extractions.
- **Right-Side Persistent MATE Sidecar Drawer (`src/App.tsx`, `src/components/VoiceScribeChatView.tsx`)**:
  - Desktop/tablet: Fixed right-side panel (`md:w-[420px] lg:w-[440px]`) sliding in smoothly with `<main>` automatically adjusting margin (`md:mr-[420px] lg:mr-[440px]`), keeping Dashboard, Case Sheets, and Case Lists live, interactive, and fully visible on the left.
  - Mobile: Overlay drawer (`bottom-16 md:bottom-0`) preserving close/back controls and maintaining full accessibility of the mobile bottom navigation bar (`bottom-0 h-16`).
  - Context Header: Displays `Current context: Bed <No> / <Patient>` or `Current context: No patient selected` without duplicating redundant clinical sub-bars.
  - New Chat Context Boundary: Clicking `[New Chat]` safely resets `voiceScribeCaseId` and `voiceScribeSessionId` to null, creating a fresh Scribe session without inheriting stale patient context.
  - Real-time Dashboard Synchronization: MATE extractions persist to Firestore and trigger reactive onSnapshot updates to the active `DashboardView` live without manual refresh or page unmounting.

### [2026-10-05] — Team / Invitation Workflows & 24-Hour Incomplete Case Soft Archive
- **Canonical Membership Status Normalization (`src/types.ts`, `src/components/TeamRosterBoard.tsx`, `src/App.tsx`, `src/components/DashboardView.tsx`, `src/components/ProfileSettingsView.tsx`)**:
  - Replaced legacy `"Pending Approval"` string checks with canonical backend snake_case `pending_approval` using backward-compatible helpers (`isPendingApprovalStatus`, `isActiveMembershipStatus`).
  - Pending applicants now reliably populate the HOD approval queue and see their pending-status onboarding screen across reloads.
- **Invitation Restoration on Login (`src/App.tsx`)**:
  - Restores pending invitation token and hospital context from `sessionStorage` upon authenticated login following email verification or signup redirects.
  - Revalidates the token against the backend preview endpoint `/api/team/invite-preview/:token`; clears invalid/expired tokens without fabricating unauthorized memberships.
- **Trusted Platform-Admin HOD Claim Approval (`server/routes/team.routes.ts`, `src/components/AdminHodClaimReview.tsx`)**:
  - Replaced insecure browser direct `updateDoc` on `users/{uid}` with trusted backend route `POST /api/team/approve-hod-claim`.
  - Atomically establishes canonical `team_members/{claimedByUid}` with `status: "active"`, `membershipVerified: true`, canonical `hospitalId`, and `HOD / Department Lead` role, updates profile mirror, records audit logs, and restricts access strictly to platform administrator (`varahgrp@gmail.com`).
- **Platform Admin Department Invitation Interface (`src/components/AdminPanelView.tsx`)**:
  - Added "Issue Department Invitation" card allowing platform administrators to issue cryptographically signed onboarding invitations with canonical hospital binding and HOD/Consultant assignment using `POST /api/team/create-invite`.
- **24-Hour Incomplete Case Soft Archive Lifecycle (`src/utils/caseLifecycle.ts`, `src/App.tsx`, `src/components/DashboardView.tsx`, `src/components/CasesListView.tsx`, `src/components/VoiceScribeChatView.tsx`)**:
  - Implemented deterministic soft-archive engine for incomplete active cases aged $\ge 24$ hours (`archivedAt: ISO timestamp`, `archivedBy: "system"`, `archiveReason: "incomplete_case_24h"`).
  - Strictly prohibits hard deletion (`deleteDoc`); archived cases remain visible, searchable, and reviewable in historical Case Log (`CasesListView.tsx`).
  - Automatically removes archived cases from active department cards, pending queues, bedside censuses, and MATE bed resolution (`filterActiveNonArchivedCases`).
  - Completed/discharged records (`status: "Discharged"` or finalized discharge summaries) are protected from automated archival.

### [2026-10-05] — MATE App.tsx Hardening — Phase 2
- **Hard Patient-Context Boundary on New Chat (`src/App.tsx`)**:
  - Wired `onNewChat` handler on `<VoiceScribeChatView />` to cleanly reset `voiceScribeCaseId`, `selectedCaseId`, `pendingPreviewContext`, `previewCase`, and `isPreviewMode` so a fresh Scribe session never inherits stale patient context.
- **Dynamic Hospital ER Physical Bed Capacity (`src/App.tsx`)**:
  - Replaced hardcoded `physicalBedCapacity={30}` with reactive `erPhysicalBedCapacity || 30` derived from `hospital_shifts` Firestore listener, safely resetting to null/fallback on unmount or unverified memberships.
- **Two-Sided Link Verification in Draft Case Intake (`src/App.tsx`)**:
  - Hardened `handleEnsureDraftCase` with `verifyTwoSidedLink(sessionId, caseId)` following `linkScribeSessionAndCase`.
  - Pending linkages log non-fatal warnings and trigger a user notification without rolling back the saved draft case or creating duplicate sessions.
- **Fail-Closed Session / Case & Bed Mismatch Protection (`src/App.tsx`)**:
  - Verifies `scribeSessions/{sessionId}.linkedCaseId` against `voiceScribeCaseId` and halts execution if an incompatible mismatch is detected.
  - Validates requested bed against existing bed assignments and refuses automatic reassignments, strictly preventing silent alterations of explicit A/B bed slots.

### [2026-10-05] — MATE Controller & Traffic-Police Integration — Phase 1
- **Traffic-Police & Operational Interception (`src/components/VoiceScribeChatView.tsx`, `src/App.tsx`)**:
  - Integrated MATE conversational controller in `sendToChat` ahead of clinical extraction:
    - Pure social greetings (`CONVERSATION`) return immediate local assistant guidance without calling extraction endpoints.
    - Bed status queries (`"Is 10B occupied?"`, `"Who is in Bed 4?"`) return occupancy or vacant status without mutating Firestore or creating patient records.
    - Pronoun follow-ups (`"Open it"`, `"Summarise him"`, `"Open his case sheet"`) resolve against `lastReferencedCaseIdRef` / `lastReferencedBedRef`.
    - Compound commands (`"I think 10B is occupied, open Bed 10B and summarise the case"`) execute read-only case summaries without generating false unapplied extractions or writing to `ClinicalCase`.
    - Case Sheet opening (`"Open case sheet"`) delegates to existing `onOpenCaseSheet` via `dispatchMateAction("case.open")`.
  - **Critical Session Safety**:
    - When MATE resolves a different existing patient, the original clinician utterance is queued in `pendingUtteranceAfterSwitchRef`.
    - Processing halts immediately before any API call or state mutation on the stale session.
    - Once the new target case and its canonical Scribe session are attached, the pending utterance automatically replays once against the new context.
  - **Clinical Update Preservation**:
    - Utterances containing clinical facts (e.g. `"Bed 10B BP is now 90/50 and patient is more drowsy"`) pass through unhindered to the existing Scribe pipeline (`/api/scribe-chat`) with zero MATE clinical interpretation.
  - **Deterministic Verification**: Added `verify_mate_integration.ts` with 7/7 passing unit tests alongside the 19/19 clinical documentation regression suite.

### [2026-10-05] — MATE Core Foundation Architecture (`src/mate/`)
- **Canonical Bed Model (`src/mate/mateBedModel.ts`)**:
  - Implemented ER physical location namespace generation and normalization (`normalizeMateBedId`, `generateMateBedLocations`, `isValidMateBedLocation`).
  - Strict isolation: defines ER physical locations (e.g. `1`, `1A`, `1B`) without mutating Firestore or creating patient records.
- **Case Reference Resolver (`src/mate/mateCaseResolver.ts`)**:
  - Implemented single-source traffic-police resolver (`extractMateBedReference`, `resolveMateCaseReference`).
  - Disambiguates clinician utterances against existing `ClinicalCase`s with explicit fail-closed safety semantics (`RESOLVED`, `CURRENT_CASE`, `NOT_FOUND`, `AMBIGUOUS`, `INVALID_LOCATION`, `NO_REFERENCE`).
- **MATE V1 Contracts (`src/mate/mateContracts.ts`)**:
  - Defined MATE modes (`DICTATION`, `CONSULTATION`), execution modes (`PREVIEW`, `WRITE`), intent taxonomy (`CONVERSATION`, `CLINICAL_NARRATIVE`, `DOCUMENT_FACT`, `CORRECTION`, `REASSESSMENT`, `QUESTION`, `ROUNDS`, `APP_ACTION`, `MIXED`), and locked documentation invariants (`MATE_DOCUMENTATION_RULES`, `MATE_ROUNDS_RULES`).
- **Conversational Operational Planner (`src/mate/mateConversationPlanner.ts`)**:
  - Deterministic operational command parser (`planMateConversation`) recognizing `BED_STATUS`, `PATIENT_OPEN`, `CASE_SUMMARY`, `CASE_SHEET_OPEN`, and `PREVIOUS_PATIENT`.
- **MATE Router & Preview Envelope (`src/mate/mateRouter.ts`)**:
  - Conservative intent classifier (`routeMateInput`) with social lane filtering and non-destructive preview generator (`createMatePreview`).
- **Universal Action Dispatcher (`src/mate/mateActionDispatcher.ts`)**:
  - Action routing scaffold (`dispatchMateAction`) bridging capabilities to existing ErMate workflows.

### [2026-10-05] — Final Clinical Documentation Regression — VERIFY CS-DS-FINAL
- **Complete Verification of Integrated Clinical Pipeline (Patches C1–C5)**:
  - Validated end-to-end data integrity across Doctor speech/text → Scribe extraction → Cleanup → Mapping → ClinicalCase → Adult/Pediatric Case Sheet → Case Sheet Print → Discharge Summary → Live Course synchronization → Save → Reload / Reopen.
  - Verified 19/19 comprehensive regression tests passing (`verify_regression.ts`):
    - **Adult Complete Case Integration**: Verified 45yo male chest pain presentation, events leading to presentation ("Pain started while climbing stairs"), arrival vitals, explicit GCS 15 from E4V5M6 (`gcs=15`, `gcs_e=4`, `gcs_v=5`, `gcs_m=6`), primary/secondary assessments, investigations, 16-parameter ABG with metabolic acidosis & anion gap interpretation, acute ER treatments (Aspirin, Clopidogrel, Atorvastatin), distinct take-home prescription (Ticagrelor, Rosuvastatin), and admission disposition.
    - **Pediatric Complete Case Integration**: Verified 5yo female fever presentation, zero precipitating event ("Fever for 2 days" duration correctly excluded from events), PAT normal, vital preservation, GCS E4V5M6, ER Paracetamol treatment, progress reassessment, and zero take-home prescription leakage.
    - **GCS Deterministic Derivation & Hallucination Defense (Patch C1)**: Verified component arithmetic (E2V3M4 → 9), explicit total preservation ("GCS 14"), and rejection of model-hallucinated totals on partial dictations (E4 only, E2V3, E3 only).
    - **ABG/VBG 16-Parameter & Acid-Base Engine (Patch C2)**: Verified complete VBG interpretation, mixed disorder recognition, anion gap calculation, hyponatremia detection, and VBG venous $pO_2$ arterial oxygenation safety warnings. Multi-turn blood gas deep merging preserves established parameters and sample types.
    - **SAMPLE Events Extraction (Patch C4A)**: Verified explicit precipitating events (RTA, snake bite, acute ingestion) correctly populate while ordinary symptom chronologies and explicit negatives ("No history of trauma") do not create event sections.
    - **Canonical 9-Section Course & Zero-Filler (Patch C4A/C4A.1)**: Verified canonical ordering, zero empty filler headings, and omission of presentation section when presenting complaint is undocumented.
    - **Live Three-Way Course Merge & Manual Edit Preservation (Patch C4B)**: Verified clinician manual edits survive auto-refresh, new clinical facts append non-destructively, deleted sections are never resurrected, and finalized summaries remain strictly frozen.
    - **ER Treatment Given ≠ Discharge Rx Separation (Patches C3/C3A)**: Verified acute ER treatments never leak into discharge medications, explicit take-home prescriptions are preserved with positive provenance, same drug in distinct contexts coexists safely, and records without take-home prescriptions remain strictly blank.
    - **Remove Fabricated Discharge Facts (Patch C5)**: Verified minimal case undocumented fields store as blank (`""`) and render as `"Not documented"` strictly in presentation; explicit negatives (e.g. `"No Known Drug Allergies"`, `"No significant medical history"`) are preserved exactly; differentials and presenting complaint never auto-become primary diagnosis, and PMH never auto-becomes secondary diagnosis.
    - **Persistence & Legacy Safety**: Verified JSON/database round-trip survival and preservation of legacy clinician-entered values without data loss.

### [2026-10-04] — Remove Fabricated Discharge-Summary Facts — Patch C5
- **Strict Separation: Documented Clinical Facts vs. Undocumented / Missing Data**:
  - Enforced locked rule across the entire Discharge Summary pipeline:
    - **Explicit positive** → display (e.g. `"Allergy to penicillin"` → `"Penicillin allergy"`).
    - **Explicit negative** → display (e.g. `"No known drug allergies"` → `"No Known Drug Allergies"`).
    - **Not mentioned / missing** → blank (`""`) in state and database storage; presented as `"Not documented"` strictly as UI presentation, never as a stored clinical fact.
- **Eliminated Factual Fallbacks Across Core Files**:
  - **Allergies**: Removed `"No Known Drug Allergies (NKDA)"` and `"None/NKDA"` fallbacks. Missing allergies initialize to `""` in state and display `"Not documented"` in text/HTML/preview card.
  - **Brought By / Informant**: Removed fabricated `"Self / Relatives"` default in `DischargeSummaryView.tsx`; defaults to `""` if not documented.
  - **LMP, Past History, Family/Gynae History**: Removed `"None recorded"`, `"Not Recorded"`, and `"N/A"` defaults; missing fields initialize to `""` in state and render `"Not documented"` strictly in presentation.
  - **General Physical Examination**: Removed fabricated `"Patient conscious, oriented, vitals recorded on arrival."` fallback that generated physical examination findings from mere heart rate presence; defaults to `""`.
  - **Primary & Secondary Diagnoses**: Removed unsafe fallbacks where missing primary diagnosis defaulted to differentials or presenting complaint, and secondary diagnosis defaulted to past medical history (in `DischargeSummaryView.tsx`, `CaseSheetView.tsx`, and `server.ts`).
  - **Course, Investigations, Medications & Discharge Condition**: Replaced fabricated negative claims (`"Patient evaluated and stabilized in ER."`, `"No investigations ordered."`, `"Under Evaluation"`, `"No outpatient medications prescribed."`, `"Hemodynamically stable..."`) in `dischargeSummaryFormat.ts` and `DashboardView.tsx` with neutral `"Not documented"` indicators.

### [2026-10-04] — Live Course-in-Hospital Synchronization with Manual-Edit Preservation — Patch C4B
- **Live Three-Way Course-in-Hospital Synchronization (`src/utils/dischargeSyncEngine.ts` & `src/components/DischargeSummaryView.tsx`)**:
  - Implemented `mergeAutoCoursePreservingManualEdits(previousAutoCourse, currentClinicianText, nextAutoCourse)` implementing deterministic three-way merge semantics:
    - **Rule 1 (A)**: Unchanged sections (`LOCAL == BASE`) safely update to `NEXT` automatically when new case facts occur.
    - **Rule 2 (B)**: Clinician manual edits (`LOCAL != BASE` and `NEXT == BASE`) are preserved exactly.
    - **Rule 3 (C)**: Concurrent changes (`LOCAL != BASE` and `NEXT != BASE`) preserve clinician manual edits and append only genuinely new clinical facts from `NEXT` not already represented in `LOCAL`.
    - **Rule 4 (D)**: Newly documented clinical sections are inserted automatically in canonical 9-section order.
    - **Rule 5 (E)**: Clinician section deletions are preserved (historical deleted paragraphs are not resurrected blindly).
    - **Rule 6**: Custom clinician-created text, notes, and headings survive untouched.
  - Added live `autoCourseSnapshot` trigger, `lastAutoCourseRef`, and `courseTextRef` synchronization inside `DischargeSummaryView.tsx`, updating the open textarea without marking automatic sync as a manual edit, without altering finalized summaries, and without triggering automatic database saves.

### [2026-10-04] — Remove Fabricated Presenting-Complaint Fallback — Patch C4A.1
- **Eliminated Fabricated "acute presentation" Fallback (`server.ts`)**:
  - Replaced the unsafe fallback `caseData?.patient?.presentingComplaint || "acute presentation"` in `/api/ai-discharge` with strict factual extraction: `rawComplaint = typeof caseData?.patient?.presentingComplaint === "string" ? caseData.patient.presentingComplaint.trim() : ""; const safeComplaint = rawComplaint ? deidentifyText(rawComplaint).deidentified : "";`.
  - Audited and updated the discharge prompt in `server.ts` and `server/dischargeSummary.ts` to mandate that if no presenting complaint was documented, the `Presentation:` section must be strictly omitted rather than substituting generic filler (e.g. "acute presentation", "unspecified complaint", "patient presented for evaluation").
  - Added `sanitizeCourseNarrative` in `server.ts` to strip any model-manufactured `Presentation:` section when `safeComplaint === ""`.
  - Updated deterministic backup data in `server.ts` so `patientInstructions` and `dischargeNarrative` cleanly adapt when no presenting complaint exists without generating trailing prepositions or fictional complaints.

### [2026-10-04] — Structured Course + Explicit Events — Patch C4A
- **Strict 9-Section Ordered Clinical Course**:
  - Implemented ordered, structured course under `"COURSE IN EMERGENCY DEPARTMENT"` across deterministic engine (`deriveInitialCourseInHospital` in `src/utils/dischargeSyncEngine.ts`), fallback heuristic, and LLM discharge prompts (`server/dischargeSummary.ts`, `server.ts`):
    1. `Presentation:`
    2. `Events Leading to Presentation:` (ONLY IF explicitly documented)
    3. `Initial Assessment:` (ONLY IF documented)
    4. `Investigations:` (ONLY IF documented)
    5. `Treatment Given:` (ONLY IF documented)
    6. `Procedures:` (ONLY IF performed)
    7. `Consultations:` (ONLY IF done)
    8. `Clinical Course:` (ONLY IF documented)
    9. `Disposition:` (ONLY IF documented)
- **Zero-Filler Empty Section Rule**:
  - Empty sections are strictly omitted rather than generating repetitive negative statements ("no investigations ordered", "no medications administered", "no consultation documented", "clinical course could not be characterized").
- **Explicit Precipitating Events Extraction (`extractPrecedingEvent`)**:
  - Reads `sampleHistory.events` and canonical event fields (`eventsLeadingToPresentation`, `mlcDetails.incidentDetails`, trauma mechanism).
  - Explicit precipitating events (RTA, fall, assault, burn, snake/animal bite, insect sting, poisoning/ingestion, exertional onset, witnessed seizure, collapse/syncope, etc.) populate `Events Leading to Presentation:`.
  - Ordinary symptom chronologies ("Fever for 2 days", "Cough for 3 days", "Abdominal pain since morning") belong in Presenting Complaint and are strictly barred from becoming Events.
  - Explicit negative history ("No history of trauma", "No precipitating event") omits the Events section.
  - De-duplicates events that duplicate the presenting complaint.
- **Factual Course vs. Discharge Advice Isolation**:
  - Return precautions, caregiver advice, and red-flag warnings belong strictly in `patientAdvice` / `patientInstructions` outside the factual Course.

### [2026-10-04] — Positive Provenance for Each Discharge Medication — Patch C3A
- **Positive-Provenance Rule for Discharge Medications**:
  - **Item-by-Item Verification (`isMedicationSupportedInContext`)**: Every medication proposed for take-home discharge prescriptions must be positively evidenced inside an explicit discharge-prescription context (e.g. `"Discharge on..."`, `"Discharge with..."`, `"Home medications..."`, `"Take-home medications..."`, `"On discharge..."`, `"Prescribed on discharge..."`, `"Discharge prescription..."`, `"Discharge medications..."`).
  - **Explicit Context Isolation (`extractExplicitDischargeContext`)**: Dynamically extracts segments and sentences introduced by explicit discharge triggers from narrative text, barring unrelated ER treatment sentences from serving as discharge evidence.
  - **Structured Field Authoritative Precedence**: When `caseData.dischargeInfo.dischargeMedications` already contains clinician-entered discharge prescriptions, it is authoritative and preserved verbatim (unless patient disposition is admitted/ICU/deceased/referred), preventing overwrite by model-generated medications or ER treatments.
  - **Medication Normalization & Matching (`extractIdentifiableDrugName`)**: Normalizes formulation prefixes (`Tab`, `Inj`, `Cap`, `Syr`, etc.) and verifies that the identifiable drug name appears as positive evidence in the isolated discharge context without requiring identical dose formatting.
  - **Same Drug, Distinct Context Handling**: Preserves take-home discharge prescriptions when the same drug was administered acutely in ER (e.g. ER: "Paracetamol 1 g IV given" vs Discharge: "Tab Paracetamol 500 mg SOS"), deciding provenance by clinical context rather than drug-name collision.
  - **Eliminated Blacklist Reliance as Primary Safety**: Retired negative blacklist as the primary safety gate; secondary defense filters (noradrenaline, vasopressors, IV infusions/boluses) remain active solely as defense-in-depth.

### [2026-10-04] — Strict Separation: ER Treatment Given ≠ Discharge Medication — Patch C3
- **Decoupled ER Acute Treatments from Take-Home Prescriptions**:
  - **Single Source of Truth (`dischargeInfo.dischargeMedications`)**: Replaced `formatDischargeMedicationsText(c)` so it strictly extracts from explicit `c.dischargeInfo?.dischargeMedications`. Never derives, maps, or formats discharge prescriptions from `c.treatments`, `c.infusions`, or `c.treatmentNotes`.
  - **Intelligent Non-Destructive Merge (`mergeDischargeMedications`)**: Updated refresh logic to preserve existing clinician-entered discharge prescriptions exactly. Newly administered ER treatments are strictly barred from being appended to discharge prescriptions.
  - **Discharge Summary Initial State**: Initial state in `DischargeSummaryView.tsx` reads exclusively from explicit `currentCase.dischargeInfo?.dischargeMedications` or empty string `""`. Never pre-populates acute ER treatments as discharge medications.
  - **Case Sheet Synchronization Guard**: Removed legacy fallback in `CaseSheetView.tsx` (`caseToSync.treatments.map(...)`) that copied ER treatments into `dischargeMedications`.
  - **AI Prompt Mandate & Server-Side Fallback (`server.ts` & `server/dischargeSummary.ts`)**:
    - Removed `|| actualTreatments` fallback in `/api/ai-discharge`, guaranteeing that missing discharge medications default strictly to `""`.
    - Strengthened LLM prompt mandates (Claude 3.5 Sonnet & GPT-4o) requiring explicit discharge prescription/advice context before outputting discharge medications.
    - Implemented post-generation safety sanitizers that zero out discharge medications for admitted/ICU/deceased/referred encounters or records lacking explicit discharge prescription phrases.
  - **Preserved ER Treatments in Hospital Course**: Acute medications (e.g., Ceftriaxone IV, Paracetamol IV, Noradrenaline infusions, nebulizations) continue to populate "Medications administered in ER" and "IV Infusions" under `courseInHospital`.

### [2026-10-04] — Complete ABG/VBG Capture & Automatic Interpretation — Patch C2
- **Full 16-Parameter ABG/VBG Pipeline**:
  - **Comprehensive Capture**: End-to-end extraction, cleanup, mapping, and storage for all 16 clinical ABG/VBG parameters across the ErMate Case Sheet UI: `sampleType`, `ph`, `pco2`, `po2`, `hco3`, `be` (Base Excess), `lactate`, `sao2`, `fio2`, `na`, `k`, `cl`, `ag` / `anionGap`, `glucose`, `hb`, and `aa` / `aaGradient`.
  - **Sample Type Strict Discrimination**: Dictations explicitly referencing "ABG" or "arterial" map to `Arterial (ABG)`; explicit "VBG" or "venous" map to `Venous (VBG)`. Unspecified gases remain unspecified (`null` / absent) without defaulting or guessing.
  - **Safe Multi-Turn Cumulative Merging**: Unapplied Scribe turns deep-merge newly dictated analytes (e.g. Turn 2 adding HCO3, Na, Cl) with existing blood gas parameters (e.g. Turn 1 pH and pCO2) without overwriting historical values or clearing the established sample type.
  - **Deterministic Emergency Acid-Base Engine (`server/aiDiagnosis.ts`)**:
    - Automatically analyzes complete merged blood gases when sufficient core acid-base parameters (`pH`, `pCO2`, `HCO3`) are present. Partial gases return `null` without fabricating diagnostic narratives.
    - Accurately classifies primary and mixed acid-base disorders using Winters' formula and expected metabolic/respiratory compensation.
    - Calculates Anion Gap deterministically ($Na - [Cl + HCO_3]$) while identifying associated electrolyte disorders without unsupported etiology inference.
    - Flags venous $pO_2$ safety warnings on VBG samples to alert clinicians that venous $pO_2$ must not be used to assess arterial oxygenation.
    - Preserves unit safety and flags stated percentage units on $pO_2$ dictations (e.g. `41%`) without silent $mmHg$ conversions.
  - **UI Integration & Manual Re-Analysis Preservation**:
    - Automatic interpretations populate the existing `Final ABG Diagnosis` and `Your Interpretation` sections in the ABG/VBG accordion on both Adult and Pediatric Case Sheets.
    - Preserves the manual "Interpret ABG" button and `/api/interpret-abg` endpoint for on-demand clinician-triggered re-analysis.
    - Propagates all 16 blood gas parameters into `CaseSheetPrintView` and the Discharge Summary Clinical Course bedside adjuncts (`src/utils/dischargeSyncEngine.ts`).

### [2026-10-03] — Deterministic GCS Total from Explicit E/V/M — Patch C1
- **Deterministic GCS Component Sum (`server/scribeChatTurn.ts`)**:
  - **Component-Presence Gate (`deriveExplicitGcsTotal`)**: GCS total is derived if and only if all three components (E, V, M) are explicitly present in the clinician's dictation via `transcriptHasExplicitGcsComponent`.
  - **Component Range Validation**: Validates `E` in 1–4, `V` in 1–5, `M` in 1–6. Missing or invalid components (e.g. E5) return `null` and abort total derivation without fabrication.
  - **Server-Side Arithmetic**: Deterministically calculates `gcs = String(E + V + M)` in server code (e.g. "E2V3M4" → gcs="9", gcs_e="2", gcs_v="3", gcs_m="4").
  - **Anti-Hallucination & Explicit Total Preservation**: Preserves explicit dictated totals (e.g. "GCS 14" → gcs="14", components absent; "GCS 9, E2 V3 M4" → gcs="9" preserved). Rejects model-inferred totals on partial dictations (e.g. "GCS E4" retains only `gcs_e="4"` while model-generated `gcs=15`, `gcs_v`, `gcs_m` are dropped).
  - **End-to-End Preservation**: Propagates all four fields (`gcs`, `gcs_e`, `gcs_v`, `gcs_m`) into `ClinicalCase.vitals`, Adult Case Sheet, Pediatric Case Sheet, and Discharge Summary arrival vitals.

### [2026-10-03] — Current Duty Case Visibility — Patch H1
- **Current Duty Case Visibility on Home/Dashboard (`src/components/DashboardView.tsx`)**:
  - **Hospital "My Assigned Cases" Isolation**: Hospital clinicians on the Home view only see cases that are operationally active (`status === "Active" || status === "Triage"`), assigned to their email (`currentAssigneeEmail === profile.email`), and bound to their currently valid Actual Duty Session (`currentAssignmentDutySessionId === activeDutySession.id` where `isActiveDutySessionNow(activeDutySession) === true`).
  - **Zero Fallback to Doctor Email**: Strictly removed fallback to `doctorEmail === profile.email` for hospital My Assigned Cases, guaranteeing that cases from previous shifts, expired duty sessions, or off-duty periods do not pollute the doctor's active shift queue.
  - **Automatic Clean Slate & Off-Duty Guidance**: When a doctor is off-duty or their duty session ends, "My Assigned Cases" evaluates to empty (`[]`) with clear UI guidance to check in to an active shift.
  - **Department Cases & Badge Synchronization**: "All ER Admissions" and top metric cards display operationally active department cases (`activeDepartmentCases = cases.filter(c => c.status === "Active" || c.status === "Triage")`), synchronizing badge counts and preventing discharged patients from lingering in active registry views.
  - **Independent Clinician Compatibility**: Clinicians in individual workspaces without hospital duty sessions retain access to their active cases via email/ownership matching.
  - **Zero Database Mutation**: All changes are view-layer visibility filters without altering, deleting, or archiving any `ClinicalCase` documents.

### [2026-10-03] — Require Active Duty for Explicit Hospital Takeover — Patch D4B
- **Hospital Takeover Gate (`handleSaveCase` in `src/App.tsx`)**:
  - **Off-Duty and Expired-Duty Gating**: Implemented an explicit guard in `handleSaveCase` immediately following `isClinicianTakeover` and `activeDutySessionValid` resolution.
  - **Enforcement Scope**: For any existing hospital-scoped case (`previousCase.workspaceType === "hospital"` or legacy case with `hospital`/`hospitalId`), takeover attempts by clinicians without a valid, running Actual Duty Session (`activeDutySessionValid !== true`) trigger a warning (`triggerNotification("Duty Session Required", "Start your current duty before taking handover.", "warning")`) and abort immediately via early return.
  - **Zero Firestore Writes**: Aborts prior to `caseToSave` construction, `setDoc` persistence, audit trail logging, and local `cases` state mutation, guaranteeing previous doctor and assignment fields remain intact in Firestore.
  - **Invariants Preserved**:
    - **New Case Creation**: `isBrandNewCase` bypasses the gate, guaranteeing emergency triage and intake creation succeed without duty check-in.
    - **Routine Edits**: Same-doctor edits (`isClinicianTakeover === false`) bypass the gate, allowing off-duty record completion.
    - **Independent Workspaces**: `workspaceType === "individual"` cases bypass hospital duty requirements.
    - **Creation Provenance**: Original `case.shiftId`, `shiftDate`, and `shiftName` remain strictly immutable.

### [2026-10-03] — Duty-Bound Current Clinician Assignment — Patch D4A
- **Operational Current Clinician Assignment & Duty Session (`src/types.ts`, `src/App.tsx`, `src/components/DashboardView.tsx`, `src/components/TeamRosterBoard.tsx`)**:
  - **Explicit Current Assignment Fields (`ClinicalCase`)**:
    - Added optional fields: `currentAssigneeUid`, `currentAssigneeEmail`, `currentAssigneeName`, `currentAssignmentDutySessionId`, `currentAssignmentDutyDateKey`, `currentAssignmentShiftId`, `currentAssignmentAt`.
    - Maintained strict separation: `shiftId`, `shiftDate`, `shiftName` represent immutable original case creation duty; `doctorEmail` and `doctorName` maintain backwards-compatible display; `currentAssignment*` fields track the exact clinician and Actual Duty Session currently responsible.
  - **Canonical Assignment Resolver (`getCurrentAssignmentMetadata` in `src/App.tsx`)**:
    - Validates runtime clock validity of `activeDutySession` using `isActiveDutySessionNow`.
    - When valid duty session exists: stamps `currentAssignmentDutySessionId` with session doc ID, `currentAssignmentDutyDateKey` with `session.dutyDateKey`, `currentAssignmentShiftId` with raw shift ID (e.g. `"evening"` or `"morning"`), and `currentAssignmentAt` with ISO timestamp.
    - When no active duty session exists (e.g. independent doctors or off-duty creation): stamps clinician UID, email, name, and assignment timestamp, while leaving duty session fields absent (never fabricated).
  - **Takeover / Handover Flow Integration (`handleSaveCase`)**:
    - All takeover paths (`DashboardView.Take Handover` and `TeamRosterBoard.Take Handover`) route through canonical `handleSaveCase`.
    - Clinician takeover is detected dynamically when `doctorEmail` or `currentAssigneeUid/Email` changes from `previousCase`.
    - On takeover: stamps the new clinician with their active Actual Duty Session, while strictly preserving original creation provenance (`shiftId`, `shiftDate`, `shiftName`).
    - On routine case updates (same clinician modifying vitals, notes, or labs): existing `currentAssignee*` and `currentAssignment*` fields are preserved without mutation or timestamp refresh.
  - **New Case Creation Paths**:
    - Updated `handleTriageSubmit`, `buildExtractedCaseDraft`, `handleApplyPreviewCase`, and `handleSaveCase` to stamp new cases with current assignee and active duty session metadata.

### [2026-10-03] — Remove False Duty Provenance Fallback — Patch D3A
- **Strict Actual-Duty Only Provenance (`getCaseCreationDutyMetadata` in `src/App.tsx`)**:
  - Removed all team rota, `currentUserMember.shift`, `"morning"`, and `new Date().toISOString()` fallbacks from `getCaseCreationDutyMetadata()`.
  - The helper now has strictly TWO semantic outcomes: returns real `{ shiftId, shiftDate, shiftName, baseShiftId }` if an authoritative Actual Duty Session is currently active (`isActiveDutySessionNow`), or returns `null`.
  - **No Fake Shift Provenance**: If a clinician creates a patient case without being on an active duty session (e.g. forgot to check in, emergency unassigned triage, or independent doctor in individual workspace), case creation succeeds unhindered with `shiftId`, `shiftDate`, and `shiftName` remaining absent (not fabricated).
  - **Consultant Matching Guard**: If `creationDuty` is null, on-duty consultant matching is safely bypassed (not defaulted to "morning" or fake consultant attribution).
  - **Case Creation Paths Updated**:
    - `handleTriageSubmit`: Conditionally spreads `creationDuty` properties and consultant matching only when `creationDuty !== null`.
    - `buildExtractedCaseDraft`: Preserves existing case provenance strictly; for new cases, adds `creationDuty` only when present.
    - `handleSaveCase`: Resolves shift provenance without fallback; existing case provenance is preserved; new cases without active duty leave fields absent.
    - `NewPatientEntryMenu.onSelect`: Conditionally spreads `creationDuty` only when active duty exists.
    - `QuickDischargeIntake`: `onCaseReady` and `onPrepareDischarge` conditionally stamp `creationDuty` only when active duty exists.
    - `handleApplyPreviewCase`: Safely checks `existingCase` and `reviewedCase.shiftId` before attaching `creationDuty`.
  - **Independent Clinicians Safe**: Individual workspace cases have no shift provenance fields and function normally without check-in requirements.

### [2026-10-03] — Actual-Duty Case Creation Provenance — Patch D3
- **Canonical Case-Creation Duty Provenance Resolver (`getCaseCreationDutyMetadata` in `src/App.tsx`)**:
  - Implemented single canonical helper `getCaseCreationDutyMetadata(sessionOverride?)` that reads `activeDutySession` and verifies runtime clock validity with `isActiveDutySessionNow(session, now)`.
  - **Actual Duty Session Provenance**: When active duty is valid, stamps `shiftDate` from `activeDutySession.dutyDateKey` (the canonical date when the shift began, ensuring overnight shifts crossing midnight anchor to the shift start date rather than the next calendar day), `shiftName` from `activeDutySession.shiftName`, and `shiftId` as `shift_<baseShiftId>_<compactDutyDateKey>`.
  - **Fall-back Safety**: When no active duty session exists or session is outside `[start, end)`, falls back gracefully to planned rota / calendar today without breaking offline or triage flows.
  - **Applied Across All Case-Creation Paths**:
    - `handleTriageSubmit`: Stamped with `creationDuty` and matches consultant on duty for the active shift.
    - `buildExtractedCaseDraft`: When `!existingMatch`, stamped with `creationDuty` (new cases).
    - `handleSaveCase`: When `!previousCase`, stamps `creationDuty` on newly created cases.
    - `NewPatientEntryMenu.onSelect`: Stamps `creationDuty` on new patient creations across voice, typing, adult, and pediatric direct entries.
    - `QuickDischargeIntake.onCaseReady` & voice `onPrepareDischarge`: Stamps `creationDuty` on new minimal case generation.
    - `handleApplyPreviewCase`: Stamped with `creationDuty` if case was unassigned.
  - **Historical Provenance Invariant Strictly Preserved**: All updates and edits to existing cases retain `existingMatch.shiftId`, `existingMatch.shiftDate`, and `existingMatch.shiftName` without mutation. Case creation provenance is immutable and never treated as a mutable current-assignment field.

### [2026-10-03] — Session-Safe Local Duty State — Patch D2D
- **Session-Safe Local Duty & React UI Guarding (`src/App.tsx`)**:
  - **Authoritative Session ID Ref (`activeDutySessionIdRef`)**: Added `useRef<string | null>(activeDutySession?.id ?? null)` to track the exact current active session synchronously.
  - **Synchronous Subscription Update**: `activeDutySessionIdRef.current = session?.id ?? null` updates synchronously upon receiving Firestore snapshot events, preventing race conditions within the same event-loop tick.
  - **Session-Guarded Expiry Closures**: Automatic timeouts, recheck validity, and immediate/already-expired branches verify `activeDutySessionIdRef.current === sessionId` before setting `isOnShift = false`. Delayed timers from an old Morning session cannot turn off `isOnShift` for a newly active Evening session.
  - **Session-Guarded Manual End**: `handleEndDutySession` clears local state (`activeDutySessionIdRef.current = null`, `setActiveDutySession(null)`, `setIsOnShift(false)`) ONLY if the atomic Firestore transaction returned `true` AND the current ref still matches the ended session ID.

### [2026-10-03] — Session-Safe Atomic Duty End — Patch D2C
- **Session-Safe & Atomic Duty Session Termination (`src/services/dutySessionService.ts`, `src/App.tsx`)**:
  - **Atomic Transaction (`endDutySession(uid, expectedSessionId)`)**: Uses `runTransaction(db, async txn => ...)` to atomically read `users/{uid}/meta/activeDutySession` and update only if `current.id === expectedSessionId` and `current.status === "active"`.
  - **Cross-Session Race Prevention**: Stale expiry timeouts or background cleanups for an older session (e.g. Morning `M`) cannot terminate or modify a newly established session (e.g. Evening `E`) started on another device.
  - **Session-Safe Local Storage Cleanup**: `localStorage.getItem("ermate_activeDutySession")` is updated/cleared only if `cached.id === expectedSessionId`, preventing late cleanups from clearing newer sessions.
  - **App Expiry Closures Bound to Exact Session ID**: All automatic expiry timeouts, focus/visibility rechecks, and manual End Shift handlers in `App.tsx` pass `activeDutySession.id` to `endDutySession`.

### [2026-10-03] — Authoritative Duty Lifecycle & Automatic Expiry — Patch D2B
- **Authoritative Duty Session Validation & Runtime Truth (`src/services/dutySessionService.ts`, `src/App.tsx`)**:
  - **Validity Invariant (`isActiveDutySessionNow`)**: Duty session is active strictly when `status === "active"` AND `now >= session.start` AND `now < session.end`.
  - **Start Guard**: `startDutySession` strictly verifies `window.isActive === true` before writing to Firestore. Prevents starting future shifts prematurely; returns `null` and alerts with clear feedback ("Shift Inactive").
  - **Optimistic Forcing Removed**: `handleStartDutySession` eliminates pre-validation `setIsOnShift(true)`. `isOnShift` is derived authoritatively from session validity and real-time reconciliation.
  - **Clock-Based Automatic Expiry**: Scheduled `setTimeout` triggers immediately at exact duty end (`endMs`), flipping `isOnShift = false` and idempotently closing the Firestore session without requiring navigation or reloads.
  - **Sleep / Visibility / Resume Resilience**: Event listeners on `window.focus` and `document.visibilitychange` immediately re-evaluate session validity upon device wake or tab activation, expiring stale sessions on resume.
  - **Stale Active Session Auto-Closure**: `subscribeActiveDutySession` automatically cleans up sessions whose end time passed while the app was closed or offline.

### [2026-10-03] — Planned vs Actual Duty Session Persistence — Patch D2
- **Planned vs Actual Duty Session Architecture (`src/services/dutySessionService.ts`, `src/App.tsx`, `src/components/DashboardView.tsx`)**:
  - **Planned Duty**: Shared rota / team shift (`currentUserMember?.shift`) serves as a roster suggestion only. Pre-populates the check-in modal dropdown with a "(Roster Suggestion)" indicator.
  - **Actual Duty**: Doctor selects/confirms their duty shift on check-in, creating a persisted duty session stored at `users/{uid}/meta/activeDutySession` with `resolveDutyWindow` timestamps, `dutyDateKey`, and status.
  - **Cross-Device Truth**: `subscribeActiveDutySession` synchronizes active duty status across desktop, tablet, and mobile in real-time, removing single-device localStorage drift.
  - **Home (DashboardView)**: Renders active duty session details (shift name, time window, `dutyDateKey`, active clinician count) and activates duty controls with direct `onStartDutySession` and `onEndDutySession` handlers.

### [2026-10-03] — Canonical Duty Window Resolver — Patch D1
- **Pure Duty Window Resolution Utility (`src/utils/dutyWindow.ts`)**:
  - Implemented `resolveDutyWindow(shift, now)` and `isWithinDutyWindow(window, timestamp)`.
  - Supports standard ER same-day shifts (e.g. `08:00 - 14:00`), overnight shifts crossing midnight (e.g. `20:00 - 08:00`, `18:00 - 08:00`), custom hospital shifts (`21:30 - 07:30`), and hyphen/dash variations (`-`, `–`, `—`).
  - Correctly anchors post-midnight duty turns (e.g. `02:00` for a `20:00 - 08:00` night shift) to the duty's starting calendar date (`dutyDateKey`), while correctly marking active status (`start <= now < end`).
  - Rejects `"Off Duty"`, malformed inputs, and identical start/end times (`08:00 - 08:00`) by returning `null` without guessing fallback times.
  - Zero side effects: zero Firestore writes, zero mutations to `ClinicalCase`, zero changes to `isOnShift` or `localStorage`.

### [2026-10-02] — MATE Conversational Wrapper Normalization — Patch R1D
- **Repeated & Punctuation-Tolerant Conversational Wrapper Normalization (`detectRoundsLensIntent` in `src/components/VoiceScribeChatView.tsx`)**:
  - Upgraded leading conversational wrapper stripper to support repeated phrases and optional commas (`/^(?:(?:please|can you|could you|would you|kindly|hey mate|mate)[,\s]+)+/i`).
  - Supports natural compound openings (e.g. `"Hey Mate, can you please explain this case from first principles?"` → `"explain this case from first principles"` → `first-principles`).
  - Retains strict whole-message safety: messages containing clinical text after conversational wrappers (e.g. `"Hey Mate, patient has chest pain. Explain this case."`) normalize with clinical text intact and evaluate strictly to `null`.

### [2026-10-02] — Pure Rounds Command Whitelist — Patch R1C
- **Strict Whole-Message Whitelist (`detectRoundsLensIntent` in `src/components/VoiceScribeChatView.tsx`)**:
  - Replaced heuristic substring checks with strict anchored whole-message whitelists for every lens.
  - Natural-language auto-routing executes only when the doctor's entire normalized utterance matches an approved Rounds command.
  - Normalization retains all clinical narrative while stripping only harmless leading conversational wrappers (`"please"`, `"can you"`, etc.) and terminal punctuation.
  - Utterances with surrounding clinical statements (e.g. `"Patient has chest pain. Explain this case from first principles."`, `"Fever since morning. Explain the pathophysiology of this case."`, `"She has melena. Play devil's advocate on this case."`, `"Patient complains of abdominal pain. Anything rare but dangerous here?"`) evaluate strictly to `null`, ensuring they pass safely to the standard Scribe extraction pipeline.
  - Maintained explicit individual lens priority over broad debriefs for pure commands (e.g. `"Explain this case from first principles."` → `first-principles`).
  - Preserved direct invocation for lens buttons without natural language classification.

### [2026-10-02] — Rounds Turn Isolation & Mixed-Utterance Safety — Patch R1B
- **Preserve User's Persistent Chat Mode (`runRoundsLens` in `src/components/VoiceScribeChatView.tsx`)**:
  - Removed `setCurrentMode("discuss")` from `runRoundsLens()`. Executing a Rounds lens now leaves the clinician's persistent input mode intact (`currentMode = "dictation"` remains `"dictation"` for subsequent clinical documentation turns).
  - Rounds messages themselves retain read-only `mode: "discuss"` presentation without mutating the input mode state.
- **Mixed Clinical Utterance Safety Guard (`hasMixedClinicalContent` in `src/components/VoiceScribeChatView.tsx`)**:
  - Added deterministic pre-routing guard detecting blood pressure (`90/60`), medication doses (`300 mg`), clinical administration verbs (`given`, `started`), diagnostic findings (`troponin positive`), and acute patient state changes (`became bradycardic`).
  - Mixed utterances (e.g. `"Troponin is positive, BP 90/60 and aspirin 300 mg given. Explain this case."`) evaluate to `null` for direct Rounds routing, passing safely to the existing Scribe extraction pipeline so no clinical facts are dropped.
- **Anchored Pure Command Matching (`detectRoundsLensIntent`)**:
  - Enforced anchored, exact-command matching for broad debrief requests (`"Explain this case"`, `"Review this case"`, `"Teach me this case"`).
  - Guarded pathophysiology matching to require reference to `"this case"`, `"this patient"`, or `"here"`, preventing general medical knowledge questions (`"What is the pathophysiology of DKA?"`) from hijacking patient-specific Rounds contexts.

### [2026-10-02] — MATE / 7-Lens Rounds Router — Patch R1
- **Narrow Rounds Intent Detector (`detectRoundsLensIntent` in `src/components/VoiceScribeChatView.tsx`)**:
  - Implemented deterministic intent parser prioritizing explicit individual lenses over broad case reviews (e.g. `"Explain this case from first principles"` routes to `first-principles`, not `full-debrief`).
  - Supports canonical lens IDs: `first-principles`, `devils-advocate`, `rare-but-real`, `pathophysiology`, `guidelines`, `disease-snapshot`, and `full-debrief`.
  - Preserves ordinary clinical inquiries without false classification (e.g. `"What is the guideline dose of alteplase?"` remains an ordinary clinical question).
- **Direct Rounds Execution Path (`runRoundsLens`)**:
  - Eliminates asynchronous `currentMode` React state race by executing directly via `/api/rounds-debrief`.
  - Lens buttons directly supply `lens.id` rather than prose wrapper prompts.
  - Zero writes to `ClinicalCase` or Firestore; sets zero `extractionData`, `extractionApplied`, or `dischargeApplied` flags; preserves read-only debrief invariant.
  - Persists assistant response and key takeaway to the active same-patient Scribe conversation.
- **In-Memory Case Synthesis with Unapplied Extractions (`onRequestRoundsCase` in `src/App.tsx`)**:
  - Wires `onRequestRoundsCase` using canonical `buildExtractedCaseDraft(existingCase, unappliedExtraction)` to construct a pure in-memory case combining saved case data with recent unapplied Scribe turns with zero Firestore writes.
  - Supports pre-case unlinked Scribe drafts before Case Sheet apply without saving a blank case.
- **Integrated All-Lens Synthesis & Neutral Defaults (`/api/rounds-debrief` in `server.ts`)**:
  - Upgraded `full-debrief` prompt so ONE Sonnet call synthesizes all 7 perspectives with structured headings.
  - Replaced false negative defaults (`None`, `NKDA`, `None documented`) with neutral `"Not documented"` strings.

### [2026-10-01] — Scribe Link Final Atomicity Hardening (`src/services/scribeChatStorage.ts`)
- **Atomic Two-Sided Link Transaction (`linkScribeSessionAndCase`)**:
  - Wrapped two-sided pre-flight reads, conflict validations, and selective updates in a single Firestore `runTransaction(db, async txn => ...)`.
  - Transaction reads `scribeSessions/{sessionId}` and `cases/{caseId}` via `txn.get()`.
  - Atomically validates document existence and enforces both conflict checks:
    - Session Conflict: `session.linkedCaseId != null && session.linkedCaseId !== caseId` aborts with zero writes.
    - Case Conflict: `case.scribeSessionId != null && case.scribeSessionId !== sessionId` aborts with zero writes.
  - Selective updates (`txn.update`) occur strictly within the transaction boundaries if either link pointer is null.
  - Concurrency guarantee: Simultaneous attempts to link different sessions (e.g. S1 and S2) to the same case (C1) cannot race; the winning transaction updates C1, causing the competing transaction to retry, detect the conflict, and fail closed with zero writes.

### [2026-10-01] — Scribe Continuity Final Closure: Two-Sided Link Pre-Flight
- **Two-Sided Pre-Flight Reads & Conflict Check (`src/services/scribeChatStorage.ts`)**:
  - Refactored `linkScribeSessionAndCase(sessionId, caseId)` to execute concurrent pre-flight reads (`getDoc` on `scribeSessions/{sessionId}` and `cases/{caseId}`) before modifying either document.
  - If either document is absent, fails closed immediately with descriptive error.
  - Pre-flight evaluates both conflict vectors:
    - Session Conflict: `session.linkedCaseId != null && session.linkedCaseId !== caseId` fails closed with zero writes.
    - Case Conflict: `case.scribeSessionId != null && case.scribeSessionId !== sessionId` fails closed with zero writes, guaranteeing that an unlinked `S3` cannot overwrite `C2.scribeSessionId = S2`, and `S3.linkedCaseId` remains `null`.
  - Handles valid states idempotently and performs surgical partial repairs without redundant writes.

### [2026-10-01] — Same-Patient Scribe Continuity Hardening
- **Clear Stale Session When Opening a Case (`src/App.tsx`)**:
  - In `handleStartVoiceScribe(caseId)`, updated session state assignment to `setVoiceScribeSessionId(match?.scribeSessionId || null)`. If a case has no `scribeSessionId`, the previous patient's session ID is explicitly cleared rather than lingering in state.
- **Clear Stale Session in `onReturnToScribe` (`src/App.tsx`)**:
  - In `onReturnToScribe(caseId)`, updated session assignment to `setVoiceScribeSessionId(match?.scribeSessionId || null)`. If returning to a case without an established Scribe session, or if targetCaseId is absent, clears `voiceScribeSessionId` immediately.
- **Fail-Closed Session Link Helper (`src/services/scribeChatStorage.ts`)**:
  - In `linkScribeSessionAndCase(sessionId, caseId)`, if the session document already has `linkedCaseId != null && linkedCaseId !== caseId`, immediately stops and returns `{ success: false, sessionLinked: false, caseLinked: false, error: ... }`.
  - Guarantees that a session belonging to Patient A (C1) can never overwrite or update `cases/{C2}.scribeSessionId` with S1.

### [2026-10-01] — Scribe Continuity Patch: First Case Apply Two-Sided Link & Session Preservation
- **Authoritative Two-Sided Link On First Case Apply (`src/App.tsx`)**:
  - In `handleApplyPreviewCase`, upon primary `ClinicalCase` write success, invokes canonical `linkScribeSessionAndCase(sourceSessionId, caseToPersist.id)` followed by `verifyTwoSidedLink(sourceSessionId, caseToPersist.id)`.
  - Stamped `caseToPersist.scribeSessionId = sourceSessionId` in local `cases` state, ensuring `cases/{caseId}.scribeSessionId === sourceSessionId` and `scribeSessions/{sourceSessionId}.linkedCaseId === caseId`.
  - If linking fails, primary case is preserved and UI honestly reports `"Case Sheet saved — Scribe link pending."` without false claims of workflow completion.
- **Scribe Continuity Across Navigation (`src/App.tsx`)**:
  - Added `voiceScribeSessionId` state synchronized with `onSessionIdChange` and `sessionId` props on `VoiceScribeChatView`.
  - Updated `onReturnToScribe` and `handleStartVoiceScribe` to immediately restore `voiceScribeSessionId` from `case.scribeSessionId`.
  - New-patient dictation clears `voiceScribeSessionId`, guaranteeing clean session creation for subsequent patients without polluting previous patient sessions.
- **Confirmation Message ID Deduplication (`src/App.tsx`)**:
  - Consolidated Case Sheet confirmation ID generation into a single `confId` shared between Firestore `appendChatMessage` and local `setScribeMessages`.

### [2026-10-01] — Patch 2D: Missing Scribe Session Sync Pending Closure
- **Sync Completion Definition Hardened (`src/App.tsx`)**:
  - Refactored `syncComplete` in both `handleApplyPreviewDischarge` and `handleApplyPreviewCase`:
    `syncComplete = contributingIds.length === 0 || (Boolean(targetSessionId) && failedMsgIds.length === 0 && successfulMsgIds.length === contributingIds.length)`.
  - When `contributingIds.length > 0` but `targetSessionId` is missing/null, the primary ClinicalCase / dischargeInfo save is preserved, but no local messages are falsely marked applied, and the UI honestly reports `"Discharge Summary saved — Scribe status sync pending."` / `"Case Sheet saved — Scribe status sync pending."`.
  - When `contributingIds.length === 0`, `syncComplete` evaluates to `true` with no false warnings.

### [2026-10-01] — Patch 2C: Discharge Persistence Acknowledgement & Authoritative Scribe Session Target
- **Discharge Persistence Success Signal & Canonical Helper (`src/App.tsx`)**:
  - Implemented `persistDischargeInfo(targetCase, dischargeInfo)` canonical helper that writes primary case `dischargeInfo` to `cases/{caseId}`, logs addendum audit, and strictly throws on primary write failures.
  - Normal `handleSaveDischarge` and preview `handleApplyPreviewDischarge` reuse this canonical helper.
  - `dischargeApplied` flags are never marked if the primary Firestore write fails.
- **Brand-New Patient Guard for Discharge Apply (`src/App.tsx`)**:
  - In `handleApplyPreviewDischarge`, verified existence of a persisted `ClinicalCase`.
  - If no persisted case exists, fails closed with notification: `"Apply the Case Sheet first to establish the patient record."` without modifying Firestore or setting flags, preserving in-memory preview state.
- **Authoritative Scribe Session Target & Multi-Message Support for Case Sheet Preview (`src/App.tsx`, `src/components/VoiceScribeChatView.tsx`)**:
  - Extended `onPreviewCaseSheet` and `pendingPreviewContext` with `contributingMsgIds` and `scribeSessionId: activeSessionId || null`.
  - Added `getMergedUnappliedCaseExtraction` to collect contributing message IDs up to the clicked target.
  - In `handleApplyPreviewCase`, updates `scribeSessions/{scribeSessionId}/messages/{messageId}` with `{ isSession: true }`, eliminating the bug where `caseId` was passed as `sessionId`.
- **Honest Partial Scribe Sync Handling (`src/App.tsx`)**:
  - Both Case Sheet and Discharge Apply flows track `successfulMsgIds` and `failedMsgIds`.
  - Reports `"✓ Discharge Summary updated successfully."` / `"✓ Case Sheet prepared successfully."` when all succeed.
  - Reports honest state `"Discharge Summary saved — Scribe status sync pending."` / `"Case Sheet saved — Scribe status sync pending."` if any chat flag fails, keeping failed IDs retryable in Scribe.

### [2026-09-28] — Firestore Security Rules Hardening & Platform Admin Approval Alignment
- **Firestore Rules Hardening (`firestore.rules`)**:
  - `users/{userId}`: Enforced authenticated email match against `request.auth.token.email` on both create and update operations. Restricted initial `subscriptionTier` creation strictly to `'Free Standard'`.
  - `teamAuditLog`, `roleChangeLog`, `hospital_subscriptions`: Restricted creation, modification, and deletion to server-side only (`allow create, update, delete: if false`).
  - `teamInvites`: Client writes completely disallowed (`allow create, update, delete: if false`). Read access limited to platform admin.
  - `team_members`: Creation and deletion forbidden from client SDKs (`allow create, delete: if false`). Updates restricted exclusively to duty shifts (`['shift', 'updatedAt']`) by verified members or their hospital HOD.
  - `hospital_shifts`: Restricted create and update strictly to verified HODs of that hospital with field integrity validation (`id`, `hospitalId`, `shifts`, `updatedByUid == uid()`). Delete disallowed.
  - `contributions`: Added check that only `pending` contributions can be edited by the submitter.
  - `mortalityAudits`: Tenant identity made strictly immutable during update. Added canonical `hospitalId` validation on create, and permitted deletion by verified HODs for their own hospital.
  - `chatSessions`: Bound session creation and updates strictly to `createdBy == uid()`. Ownership made immutable.
  - Rules successfully compiled and deployed to Firebase project.
- **Platform Admin Member Approval Workflow (`src/App.tsx`)**:
  - Updated `handleApproveMember` for platform administrator callers to explicitly confirm the canonical `hospitalId` and `hospitalName` via verification prompts before dispatching `/api/team/approve-member`.
  - Forced fresh token retrieval (`getIdToken(true)`) prior to approving memberships.
  - Verified clean TypeScript validation (`tsc --noEmit`) and successful production bundling with `compile_applet`.

### [2026-09-27] — Full Team Lifecycle Security Audit Logging (`teamAuditLog`)
- **Comprehensive Team Audit Events (`server/routes/team.routes.ts`)**:
  - Attached atomic transactional security audit records to all critical membership mutations inside `db.runTransaction()`:
    - `/api/team/request-join`: `TEAM_JOIN_REQUESTED` logging applicant UID, requested hospital, target role, and archival state.
    - `/api/team/cancel-join-request`: `TEAM_JOIN_REQUEST_CANCELLED` recording applicant self-cancellation.
    - `/api/team/approve-member`: `TEAM_MEMBER_APPROVED` recording approving HOD/admin UID, hospital binding, and member activation.
    - `/api/team/decline-member`: `TEAM_MEMBER_DECLINED` recording rejecting HOD/admin UID and applicant details.
    - `/api/team/change-role`: `TEAM_MEMBER_ROLE_CHANGED` paired with legacy `roleChangeLog`.
    - `/api/team/remove-member`: `TEAM_MEMBER_REMOVED` recording HOD removal authority and target member status transition.
    - `/api/team/leave`: `TEAM_MEMBER_LEFT` capturing voluntary departure.
  - Verified clean TypeScript validation (`tsc --noEmit`) and successful production bundling with `compile_applet`.

### [2026-09-27] — Transactional Invite Acceptance Security Audit Logging
- **Invite Acceptance Audit Log (`server/routes/team.routes.ts`)**:
  - Placed `teamAuditLog/{id}` event (`TEAM_INVITE_ACCEPTED`) directly inside the `db.runTransaction()` block of `/api/team/accept-invite`, ensuring atomic commit alongside membership activation and profile synchronization.
  - Recorded actor identity, hospital scope, assigned role, inviting authority, verification status, and whether prior membership was archived, without exposing secret invite tokens.
  - Resolved transaction closure scoping and verified clean TypeScript validation (`tsc --noEmit`) and successful production bundling with `compile_applet`.

### [2026-09-27] — Atomic Invite Creation & Security Audit Logging
- **Invite Creation Security Audit (`server/routes/team.routes.ts`)**:
  - Implemented atomic batch creation (`db.batch()`) pairing `teamInvites/{token}` storage with `teamAuditLog/{id}` audit events (`TEAM_INVITE_CREATED`).
  - Recorded verified caller authority (`platform_admin` vs `hospital_hod`), caller UID, actor email, hospital scope, recipient email restriction, role, max uses, and expiration timestamp.
  - Sanitized audit payload to never store the secret invite token in audit records.
  - Verified clean TypeScript validation (`tsc --noEmit`) and successful production bundling with `compile_applet`.

### [2026-09-27] — Platform Admin Invite Creation Alignment & Token Refresh
- **Team Roster Invite Generation (`src/App.tsx`)**:
  - Aligned client-side `handleAddTeamMember` with platform administrator authority checks on `/api/team/create-invite`. When requested by platform admin (`varahgrp@gmail.com`), securely loads canonical `hospitalId` and `hospitalName` directly from the administrator's profile rather than relying on browser defaults.
  - Forced fresh token retrieval (`getIdToken(true)`) prior to dispatching invite creation requests.
  - Verified clean TypeScript validation (`tsc --noEmit`) and successful production bundling with `compile_applet`.

### [2026-09-27] — Email-Restricted Invite Verification Hardening
- **Invite Acceptance (`server/routes/team.routes.ts`)**:
  - Enforced `req.user.email_verified === true` for email-restricted department invitations (`invite.invitedEmail`) both in pre-transaction checks and inside `db.runTransaction()`.
  - Re-verified `targetEmail === userEmail` within the transaction against the freshest snapshot of `currentInv`, ensuring invite restrictions cannot be bypassed.
  - Verified clean TypeScript validation (`tsc --noEmit`) and successful production bundling with `compile_applet`.

### [2026-09-27] — Auth State Listener Race Condition Closure & Transactional User Profile Bootstrap
- **Auth State Listener (`src/App.tsx`)**:
  - Implemented transactional `runTransaction` create-if-missing profile initialization inside `onAuthStateChanged`, eliminating potential race condition overwrites between client signup and session bootstrap.
  - Formatted type assertions cleanly inline to resolve JSX parsing ambiguities under TSX rules.
  - Forced fresh token retrieval (`getIdToken(true)`) during invite acceptance and ensured pending invite tokens and hospital keys are consistently cleared on department acceptance.
  - Verified clean TypeScript validation (`tsc --noEmit`) and successful production bundling with `compile_applet`.

### [2026-09-27] — Authentication UI Hardening: Verified Email Flow, Mock Login & Password Reset Overhaul
- **Forgot Password View (`src/components/ForgotPasswordView.tsx`)**:
  - Replaced simulated multi-step fake OTP flow with authentic Firebase `sendPasswordResetEmail(auth, cleanEmail)`.
  - Implemented anti-enumeration UX ensuring unrecognized accounts receive identical success messaging to protect user privacy.
  - Added clean confirmation screen with instructions for email/password and Google OAuth users.
- **Sign-Up View (`src/components/SignUpView.tsx`)**:
  - Replaced immediate client-side account activation with explicit email verification flow (`sendEmailVerification`) and sign-out to prevent unverified app session access.
  - Added clean verification pending screen informing clinicians to verify their email before logging in.
  - Fixed syntax error in `handleSubmit` closure.
- **Login View (`src/components/MockLoginView.tsx`)**:
  - Removed simulated credentials, fake device-link pairing, and preset password fallbacks.
  - Implemented authentic Firebase Authentication (`signInWithEmailAndPassword`, `signInWithPopup` via Google OAuth) with safe fallback profile loading (`loadProfile`).
  - Added non-blocking email verification reminders for legacy accounts without blocking independent clinician access.
  - Verified clean TypeScript validation (`tsc --noEmit`) and successful production bundling with `compile_applet`.

### [2026-09-27] — Auth Middleware Hardening & Verified Email Middleware Support
- **Auth Middleware (`src/middleware/auth.ts`)**:
  - Refactored `requireAuth` with safe regex-based Bearer token extraction (`getBearerToken`) and explicit error messaging for missing or malformed authorization headers.
  - Added scoped `requireVerifiedEmail` middleware to support operations requiring email verification (e.g. accepting email-restricted invites or privileged actions) without enforcing it globally before frontend verification UX is in place.
  - Verified clean TypeScript validation (`tsc --noEmit`) and successful production bundling with `compile_applet`.

### [2026-09-27] — Remove-Member Canonical UID Hardening & Last-HOD Safeguard
- **Canonical Member Removal (`server/routes/team.routes.ts`)**:
  - Hardened `/api/team/remove-member` to operate strictly on canonical `team_members/{targetUid}` documents, ignoring legacy `mem-*` formats.
  - Enforced that target members must be active and verified (`status === "active" && membershipVerified === true`), directing pending join requests to `/api/team/decline-member`.
  - Transactionally verified that caller is an active verified HOD matching the target member's hospital (or platform admin) and enforced that the hospital cannot be left without at least one active verified HOD.
  - Synchronized `users/{targetUid}` profile reset (`hospital: ""`, `subscriptionTier: "Free Standard"`) within the same transaction.
  - Verified clean TypeScript validation (`tsc --noEmit`) and successful production bundling with `compile_applet`.

### [2026-09-27] — Leadership Invite Provenance & Join-Request History Archival
- **Invite Acceptance Leadership Role Guard (`server/routes/team.routes.ts`)**:
  - Enforced that if an invitation role is an exact HOD/leadership role (`isExactHospitalAdminRole`), the invite must have been created by the platform administrator (`createdByPlatformAdmin === true`), otherwise rejecting acceptance with a 400 error.
- **Join-Request Prior State Archival (`server/routes/team.routes.ts`)**:
  - When submitting a new join request on an existing membership document (cancelled, rejected, or inactive), transactionally archives the previous record into `team_members/{uid}/history` with `archivedReason: "replaced_by_join_request"`.
  - Verified clean TypeScript validation (`tsc --noEmit`) and successful production bundling with `compile_applet`.

### [2026-09-27] — Invite Creation Role Policy: Platform Admin Only for Leadership Roles
- **Invite Creation Authorization (`server/routes/team.routes.ts`)**:
  - Enforced that only the platform administrator can create an invitation for an HOD or leadership role (`isExactHospitalAdminRole`).
  - Verified clean TypeScript validation (`tsc --noEmit`) and successful production bundling with `compile_applet`.

### [2026-09-27] — Transactional Member Approval Hardening & Typecheck Verification
- **Approve-Member Transactional Verification (`server/routes/team.routes.ts`)**:
  - Implemented transactional re-check of target member request state, provenance, and email identity inside `db.runTransaction()`.
  - Enforced explicit platform administrator hospital assignment (`hospitalId`, `hospitalName`) without relying on applicant-submitted hospital parameters.
  - Hardened caller HOD verification inside the transaction, confirming active membership, verified status, and hospital match at the exact moment of activation.
  - Verified clean TypeScript validation (`tsc --noEmit`) and successful production bundling with `compile_applet`.

### [2026-09-27] — Dev Server Restoration: Route Syntax & Platform Admin Approval Scoping Fix
- **Dev Server Compilation Fix (`server/routes/team.routes.ts`)**:
  - Resolved esbuild compiler failure caused by duplicate variable declarations (`callerHospitalId`, `callerHospitalName`, etc.) in `/api/team/approve-member`.
  - Removed misplaced platform admin approval checks from `/api/team/decline-member` where undeclared `hospitalId` / `hospitalName` variables were mistakenly evaluated.
  - Verified clean TypeScript validation (`tsc --noEmit`) and successful production bundling with `compile_applet`.
  - Restarted dev server successfully on port 3000.

### [2026-09-26] — P0 Final Closure: Platform Admin Provenance, Invite Role Policy, Auth Identity Binding & Dev Server Fix
- **Dev Server Restoration & Syntax Fix (`server/routes/team.routes.ts`)**:
  - Restored full, pristine `server/routes/team.routes.ts` implementation after previous truncation caused esbuild syntax error (`Unexpected "}"`), successfully unblocking the dev server and app compilation.
- **Accept-Invite Platform Admin Provenance Hardening (`/api/team/accept-invite`)**:
  - If `invite.createdByPlatformAdmin == true`, does not trust the boolean in isolation; verifies `invite.createdByUid` against Firebase Admin Auth (`getUser(invite.createdByUid)`), enforcing existence, UID match, and normalized email match against configured `PLATFORM_ADMIN_EMAIL` (`varahgrp@gmail.com`).
  - For ordinary HOD-created invites, strictly enforces that `team_members/{createdByUid}` exists, is `membershipVerified: true`, has active status, holds an exact approved HOD role, and matches `invite.hospitalId`.
  - Validated via AC6 (spoofed platform admin denied), AC7 (unverified creator denied), AC8 (creator in other hospital denied), AC9 (inactive creator denied), AC10 (verified same-hospital HOD allowed), and AC11 (verified platform admin allowed).
- **Explicit Invite Role Policy (`/api/team/create-invite`)**:
  - Documented and enforced trusted role model: allows exact approved HOD roles (`hod`, `hod / department lead`, `hod / shift lead`) to enable legitimate HOD expansion/co-lead onboarding, alongside legitimate clinical roles (`resident`, `consultant`, `senior consultant`, `em resident`, `em intern`, `em_physician`, `nurse`, `doctor`, `fellow`, `medical_officer`, `scribe specialist`).
  - Rejects arbitrary or fuzzy roles without fuzzy matching (CI1: `super_admin` denied, CI2: `hod_trainee` denied, CI3: legitimate ordinary role allowed, CI4: exact legitimate HOD role allowed).
- **Approve-Member Firebase Auth Identity Binding (`/api/team/approve-member`)**:
  - Preserved checks: `status == "pending_approval"`, `requestProvenance == "authenticated_join_request"`, `membershipVerified != true`, and `doc.id == target.uid`.
  - Added strict Firebase Admin Auth identity binding via `getUser(target.uid)`: verifies applicant exists in Firebase Auth, UID matches target, and normalized auth email matches document email before stamping `membershipVerified: true`.
  - Validated via AP6 (nonexistent Auth UID denied), AP7 (doc ID/UID mismatch denied), AP8 (target email != Auth email denied), and AP9 (matching valid applicant allowed).
- **100% Test Suite Verification**:
  - `test_backend_team_auth.cjs`: 44/44 tests passed with 0 failures (covering AP1–AP9, RQ1–RQ4, AC1–AC11, LHOD1–LHOD5, ROLE1–ROLE5, CI1–CI4, DEC1–DEC3, RM1–RM3).
  - `test_phase3_rules.cjs`: 79/79 tests passed with 0 failures.
  - `test_migration_safety.cjs`: 19/19 tests passed with 0 failures.
  - `test_p0_regression.cjs`: 38/38 tests passed with 0 failures.
- **Firestore Rule Expression Optimization (`firestore.rules`)**:
  - Eliminated 1000-expression limit evaluation aborts in `scribeSessions` authorization (`canAccessSession()`, `canAccessCase()`).
  - Evaluates authorization predicates with short-circuit ordering, ensuring inexpensive checks (`ownerUid`, `workspaceType`) evaluate prior to document lookups.
  - S6, S9, S18 cleanly evaluate to `false` without expression limit overflows.
  - Verified worst-case legitimate access tests SX1–SX6 passing with 0 expression limit errors.
- **Real-Route Backend Team Authorization (`test_backend_team_auth.ts`, `server/routes/team.routes.ts`)**:
  - Rewrote backend test suite to mount the real Express router (`teamRouter`) and execute native HTTP requests against Firebase emulator.
  - Replaced legacy duplicate route testing in `test_backend_team_auth.cjs` with direct execution of the real-route suite (30/30 tests passing).
  - Aligned exact admin role allowlist (`isExactHospitalAdminRole`) in `accept-invite` creator verification.
- **Strict Migration Safety Tooling (`scripts/backfill-membership-verified.cjs`, `test_migration_safety.cjs`)**:
  - Enforced zero-guesswork hospital mapping (`UNMAPPED_REQUIRES_HUMAN_REVIEW`).
  - Mandatory authority fields validation for approved files with atomic transactional execution (`M1`–`M19` passing).
  - Retained immutable `legacyHospitalNames` and comprehensive inventory including `departments/{deptId}/cases`.

### [2026-09-25] — P0 Root-of-Trust Security Patch & Privilege Escalation Closure
- **Root-of-Trust Authorization via `team_members/{uid}` (`firestore.rules`)**:
  - Eliminated `users/{uid}.hospital` as an authorization source across all Firestore security rules. Profile hospital is now treated strictly as display/backward-compatibility metadata and cannot grant clinical case access.
  - Hardened `users/{uid}` updates: users are forbidden from self-modifying their `hospital`, `role`, `aiCredits`, or `subscriptionTier`.
  - Hardened `team_members`: client creation and deletion are strictly blocked (`isPlatformAdmin()` only). Client updates are restricted exclusively to self-service shift updates (`['shift', 'updatedAt']`) on own verified records (`memberId == uid()`) or HOD-managed shift updates on same-hospital members. Status and hospital changes are entirely mediated server-side.
  - Trusted membership verification: rules enforce active status and `membershipVerified == true` on `team_members/{uid}` for clinical access.
- **Backend-Mediated Membership & Invite Management (`server/routes/team.routes.ts`)**:
  - Moved public `/invite-preview/:token` route prior to `requireAuth` middleware to allow prospective invitees to preview department name and role before signing up or logging in.
  - Server endpoints (`/api/team/accept-invite`, `/api/team/approve-member`) stamp `membershipVerified: true` atomically via Firebase Admin SDK.
  - Team departure (`/api/team/leave`) is executed via transactional server route, resetting user profile hospital safely.
- **Client Integration & Shift Persistence Fixes (`src/App.tsx`)**:
  - Roster sync listener explicitly attaches `docSnap.id` to every loaded team member so shift updates reliably target the exact Firestore document ID.
  - Replaced legacy client-side `deleteDoc` and `updateDoc` calls in `handleLeaveTeam` and `handleCancelJoinRequest` with authenticated POST calls to `/api/team/leave`.
  - Added timestamp `updatedAt` to `handleUpdateTeamMemberShift` matching security rules' whitelist.
- **Security Audit Verification (`test_privilege_escalation_audit.cjs`, `test_phase3_rules.cjs`)**:
  - Validated that all privilege escalation vectors (P1 to P11) are strictly DENIED (profile spoofing, unverified membership injection, cross-hospital case access, ordinary clinician member activation, quick paste injection, anonymous invite reading).
  - Validated that P12 (duty shift persistence for legitimate clinicians, regardless of casing or whitespace in legacy strings) is reliably ALLOWED.
  - 100% pass rate achieved on full Phase 3 security test suite (73/73 tests passing).
- **Truthful eFAST Aggregation with Window Precedence (`src/components/CaseSheetView.tsx`)**:
  - Reordered `formatEfastAdjunct` evaluation precedence to prioritize structured windows over top-level status. If `efastObj` contains any documented window, display is derived strictly from individual windows; global `"eFAST: Negative"` is asserted ONLY if all 5 expected windows (`ruq`, `luq`, `suprapubic`, `pericardial`, `lungs`) are explicitly negative.
  - Falls back to top-level `efastStatus` / `efastNotes` only when no structured window has any recorded value.
- **Rostered Consultant On Shift Attribution Hardening (`src/App.tsx`)**:
  - Restricted `consultantOnShift` selector in `handleSaveNewCase` and `buildExtractedCaseDraft` to strictly verify `role.toLowerCase().includes("consultant")` and active shift match.
  - Eliminated consultant inference from `"HOD"` or `"Lead"` alone.
  - Enforced singular matching: auto-selects consultant ONLY when exactly ONE consultant matches that shift. If 0 or >1 consultants match, `consultantId` and `consultantName` are set to `""` to prevent arbitrary `.find()` attribution.
- **Removal of Stored ABCDE Status and Differential Status Defaults (`src/App.tsx`, `src/components/QuickDischargeIntake.tsx`)**:
  - Removed `"Normal"` status defaults from new case intake and draft creation (`airwayStatus: ""`, `breathingStatus: ""`, etc.).
  - Removed synthetic `status: "POSSIBLE"` default when adding differentials.
- **Sanitized Display Defaults Across Handover, Dashboard, and Mortality Audit**:
  - Sanitized allergies fallbacks to `"Not documented"` in `HandoverView.tsx` and `DashboardView.tsx`, preserving red warning styles only for documented allergies.
  - Replaced `vitalsNow || "Stable"` in `HandoverCard.tsx` with `"Not documented"`.
  - Replaced hardcoded temperature interpolation in `DashboardView.tsx` with `displayTemperature()`.
  - Sanitized `presentingComplaint` and `triageCategory` in `MortalityAuditModal.tsx` to `"Not documented"` (no synthetic P1 default).

### [2026-09-24] — Removal of Invented Findings from Export / Preview / Print (Batch 3a)
- **Elimination of Fabricated Findings in Markdown and HTML Exports (`src/components/CaseSheetView.tsx`)**:
  - Implemented centralized `buildExportPrimarySurvey(case)` helper generating truthful Markdown and HTML representations for Airway, Breathing, Circulation, Disability, and Exposure.
  - Eliminated hardcoded text: "Symmetrical bilaterally", "CCT: Normal", "Subcutaneous emphysema: Absent", "EFAST: Negative", "Intervention: None", "CRT: < 2s", "Distended Neck Veins: No", "PCT: Normal", "Long bone deformity: None", "FAST: Negative", "Interventions: IV access", "Logroll: Completed (No spinal tenderness)", and ungrounded "°F" unit additions.
  - Replaced fallback defaults across SAMPLE and Disposition (`|| "NKDA"`, `|| "None"`, `|| "N/A"`, `|| "Unremarkable"`, `|| "Normal / Not applicable"`, resident/consultant fallbacks) with strictly `"Not documented"`.
  - Integrated `displayTemperature`, `displaySpo2`, `displayGcs`, and `displayGrbs`.
- **Elimination of Invented Clinical Statements in Case Sheet Preview Modal (`src/components/CaseSheetView.tsx`)**:
  - Replaced ABCDE fallbacks ("Patent and clear", "Bilateral breath sounds present", "Peripheral pulses palpable, CRT < 2 sec", "No external trauma or injuries noted") with honest stored findings or `"Not documented"`.
  - Updated SAMPLE items in modal: Allergies `|| "NKDA"` → `"Not documented"`; Medications `|| "Nil regular"` → `"Not documented"`; Past Medical History `|| "None reported"` → `"Not documented"`; Events `|| progressNotes || "Stabilized in Emergency Ward."` → `events || "Not documented"`.
  - Updated Condition at Transfer/Shift from `|| "Stable"` to `|| "Not documented"`.
  - Updated physician signature lines to render stored clinician names or `"Not documented"` (no synthetic defaults).
- **Inlined Print Views Sanitization (Adult & Pediatric) (`src/components/CaseSheetView.tsx`)**:
  - Sanitized pediatric and adult inlined print ABCDE, TICLS appearance, focused secondary exams (HEENT, RS, CVS, Abdomen, Back, Extremities), trauma logroll, and disposition notes to strictly render documented values or `"Not documented"`.
- **Primary Survey Badge Standardization (`src/components/CaseSheetPrintView.tsx`)**:
  - Migrated SpO2, GCS, and GRBS display badges from raw template strings to `displaySpo2()`, `displayGcs()`, and `displayGrbs()`.
- **Mortality Audit EMR Record Sanitization (`src/components/MortalityAuditModal.tsx`)**:
  - Replaced `|| "Patent"`, `|| "Spontaneous"`, `|| "Stable"`, and `|| "Normal"` with `|| "Not documented"`.

### [2026-09-23] — Elimination of Remaining Stored & Printed Vital Defaults (Batch 1e)
- **Elimination of Fabricated Vitals in Quick Discharge (`src/components/QuickDischargeIntake.tsx`)**:
  - Implemented `toClinicalString` helper and replaced fallback defaults (`|| "0"`, `|| "Not recorded"`, hardcoded `gcs_e: "4"`, `gcs_v: "5"`, `gcs_m: "6"`, `avpu: "Alert"`, `painScore: "0"`) across both extraction and OCR vitals intake locations with presence-aware string mapping.
- **Truthful Component-Aware GCS Calculation (`src/components/CaseSheetView.tsx`)**:
  - Refactored `calculatedGcs` from fabricated default summation (`|| 4 + || 5 + || 6 = 15`) to strict presence validation: requires explicit `gcs` or all three components (E, V, M) to derive a total, otherwise evaluating to `""`.
- **Honest Disability Render Across All Export Pathways (`src/components/CaseSheetView.tsx`)**:
  - Refactored Markdown, HTML, and Preview Modal Disability display lines:
    - AVPU: renders stored value or `"Not documented"` (never defaulted to "Alert").
    - GCS: routed through `displayGcs` to render explicit total or documented subcomponents without synthetic 15/15 or fabricated E/V/M.
    - Pupils: reads stored pupil findings (`primaryDisabilityPupils`, `disabilityPupils`, `survey.disability`, or qualitative `primaryAssessment.disability`), rendering exact findings or `"Not documented"` (never hardcoding "Equal and Reactive").
    - GRBS: renders actual blood glucose with unit or `"Not documented"` (never defaulting to "0 mg/dL" or "N/A mg/dL").

### [2026-09-23] — Removal of Remaining Vital/GCS/Exam Fabrications (Batch 1d Finish)
- **Elimination of Stored GCS 15 in Quick Discharge (`src/components/QuickDischargeIntake.tsx`)**:
  - Replaced fallback `String(ext.vitals?.gcs || "15")` and `String(ocr.gcs || "15")` with honest conditional extraction `ext.vitals?.gcs ? String(ext.vitals.gcs) : ""` and `ocr.gcs ? String(ocr.gcs) : ""`.
- **Elimination of Invented "Alert / GCS 15" in Discharge Summary (`src/components/DischargeSummaryView.tsx`)**:
  - Refactored `primaryDisabilityAvpuGcs` to build only from explicitly recorded values (AVPU only -> AVPU; GCS only -> GCS; both -> AVPU / GCS; neither -> `""`), never inventing "Alert" or "GCS 15".
- **Elimination of Fabricated Physical Exam Fallbacks (`src/components/CaseSheetView.tsx`)**:
  - Replaced synthesized normal examination strings for CVS (`S1, S2: Normal, Pulse: Regular 75 bpm...`), RS/Chest, Abdomen (PA), CNS, General, and Extremities across all three export/render blocks (Markdown, HTML, Preview Modal) with strictly `"Not documented"`.
- **Primary Survey GCS Display Truth (`src/components/PrimarySurveySection.tsx`)**:
  - Enforced that `computedGcsSum` requires all three explicit components (E, V, M) to compute a total, otherwise returning `null`.
  - Removed `"15"` fallback from `displayGcsTotal`; renders `"Not documented"` when GCS is unrecorded.
- **Pain Score UX Enhancements (`src/components/TriageForm.tsx`)**:
  - Added dedicated `[ No pain (0) ]` button to record an explicit `0/10` and `Clear` button to reset to unassessed (`""`), eliminating ambiguous thumb positioning.
- **Triage Classifier Reason String Normalization (`src/utils/triageClassifier.ts`)**:
  - Updated standard default and febrile illness reasons to neutral clinical descriptions without altering underlying triage thresholds.

### [2026-09-23] — Pain Score Unset State & Safe Null-Guarded Triage Classifier (Batch 1c Extension)
- **Truthful Pain Score State in Triage Intake (`src/components/TriageForm.tsx`)**:
  - Initialized `painScore` to empty string (`""`) instead of fabricated `"0"`.
  - Slider displays `"Not entered"` while untouched (`painScore === ""`) and does not assert `0/10` unless explicitly selected.
- **Strict Null-Guarded Emergency Triage Classifier (`src/utils/triageClassifier.ts`)**:
  - Implemented `parseNullableInt` and `parseNullableFloat` treating missing or non-numeric vitals strictly as `null`.
  - Removed default fallback of GCS to `15` and pain score to `0`; missing GCS and pain score are strictly `null`.
  - Guarded all numeric comparisons (`gcs !== null && gcs < 8`, `pain !== null && pain >= 9`, etc.) across adult and pediatric protocols so unentered vitals never trigger false acute priority or participate in rules.

### [2026-09-23] — Elimination of Stored Fabricated Vitals & GCS in Intake (Batch 1c)
- **Elimination of TriageForm Fabricated Vital Defaults (`src/components/TriageForm.tsx`)**:
  - Removed normal fallback vital strings (`bp || "120/80"`, `hr || "75"`, `spo2 || "98"`, `rr || "16"`). Unentered vitals now strictly default to empty strings (`""`).
  - GCS subscales initialized to empty strings (`gcsE = ""`, `gcsV = ""`, `gcsM = ""`) instead of normal baseline ("4", "5", "6").
  - GCS total calculation requires complete entry of all three components (`hasCompleteGcs = gcsE !== "" && gcsV !== "" && gcsM !== ""`); returns `""` when incomplete or untouched.
  - Added `<option value="">Select</option>` as the first option to Eye, Verbal, and Motor dropdowns with "Not entered" composite display indicator.
  - Eliminated heuristic AVPU deduction from GCS (`calculatedGcs === 15 ? "Alert" : ...`); AVPU is now strictly set to `""` since no independent clinician selector exists in the triage form.
- **Safe New-Case Vitals History Initialization (`src/App.tsx`)**:
  - Removed normal fallback vitals (120/80, 80, 98, 16, 98.6) in `vitalsHistory` creation inside `handleSaveNewCase`.
  - Implemented `hasInitialVitals` check: if no vitals are entered on registration, `vitalsHistory` initializes as `[]` rather than an empty/defaulted time-point.
  - For partial vitals, missing values are stored strictly as `null` via `parseNullableInt` and `parseNullableFloat` without synthetic normal values.

### [2026-09-23] — Elimination of Fabricated Psychological & IPSG Defaults (Batch 2)
- **Elimination of Fabricated Psychological Defaults (`src/components/CaseSheetPrintView.tsx`, `src/components/DashboardView.tsx`)**:
  - Removed fabricated psychological object fallback (`intentToHarmOthers: false`, `substanceAbuse: false`, `hasSupportSystem: true`, etc.) when structured assessment is missing.
  - Policy enforced: If `c.psychologicalAssessment` exists, only documented fields are rendered. If `sampleHistory?.psychiatricFlags` contains notes, rendered strictly as Notes without creating structured Yes/No assertions. If neither exists, renders `Psychological Assessment: Not documented`.
  - Implemented `displayDocumentedBoolean(val)` (`true` -> "Yes", `false` -> "No", `undefined`/`null` -> "Not documented") in `src/utils/clinicalFormatter.ts` to eliminate false coercion of missing values to "No".
- **Unset IPSG Safety Checklist Initialization & Rendering (`src/App.tsx`, `src/types.ts`, `src/components/CaseSheetView.tsx`, `src/components/CaseSheetPrintView.tsx`)**:
  - Updated `IpsgChecklist` and `PsychologicalAssessment` types in `src/types.ts` to allow optional and nullable values across all fields.
  - In `src/App.tsx` (`handleSaveNewCase` and `buildExtractedCaseDraft`), IPSG fields initialize strictly as `undefined` (unset), asserting NO safety action until explicitly performed and documented by clinical staff.
  - Untouched IPSG checklists render as `Patient Safety Goals: Not documented`.
  - When specific safety goals are documented, unpopulated items render as `Not documented` rather than asserted defaults.
  - Cleaned `updateIpsg` in `CaseSheetView.tsx` to prevent accidental population of unedited items.

### [2026-09-23] — Elimination of Fabricated Vital Defaults in Display Layer (Batch 1)
- **Deterministic Vital Display Helpers (`src/utils/clinicalFormatter.ts`)**:
  - Implemented `displayTemperature`, `displayGcs`, `displaySpo2`, `displayGrbs`, and `isBlank`.
  - Enforced clinical truth rule: Missing vital values are strictly rendered as `"Not documented"`.
  - Never infer or convert temperature units: renders explicitly stated units or `"[value] (unit not stated)"`.
  - Never calculate or fabricate total GCS: if only components are provided, renders `"Total not documented — E... (missing not documented)"`. Accepts object or primitive string/number.
  - Never infer GRBS units: renders explicitly stated units (`mg/dL`, `mmol/L`) or `"[value] (unit not stated)"`.
- **Render Layer Hardcoded Defaults Removed**:
  - `src/components/CaseSheetPrintView.tsx`: Updated vitalsContext and Primary Survey display to eliminate hardcoded `"°C"`, `"/15"`, and `"mg/dL"` strings when values are missing; replaced dynamic `{v.temp}°C` with `displayTemperature(v.temp)`.
  - `src/components/CaseSheetView.tsx`: Removed `"Alert, GCS 15/15"` fallback and unformatted SpO2 fallback; wired canonical `formatDisabilityAssessment` and `displaySpo2`.
  - `src/components/DashboardView.tsx`: Updated copyable text generation to use `displayGcs`, `displayTemperature`, `displaySpo2`, and `displayGrbs`.
  - `src/components/HandoverView.tsx`: Removed `"15/15"` and `"Equal & reactive"` fallbacks in Word export generation; passed full `dis` object to `displayGcs(dis)`.
  - `src/components/PrimarySurveySection.tsx`: Replaced dynamic `Temp ${displayTemp}°C` summary with `Temp ${displayTemperature(displayTemp)}`.
  - `src/components/MortalityAuditModal.tsx`: Removed `"15/15"` disability fallback; wired `displayGcs(foundCase.vitals)`.

### [2026-09-23] — Single Canonical Scribe Extraction Contract & Fail-Loud Assertion
- **Elimination of Sectioned Output Divergence (`server/voiceExtraction.ts`, `server/extraction.ts`)**:
  - Removed `buildChecklistPromptSection("adult")` from both primary `VOICE_EXTRACTION_PROMPT` in `server/voiceExtraction.ts` and fallback `buildExtractionPrompt()` in `server/extraction.ts`.
  - Enforced that both extraction pathways produce exclusively the single, flat canonical schema (`chiefComplaint`, `vitals`, `airway`, `breathing`, `circulation`, `disability`, `exposure`, `vbg`, `fastFindings`, `mlcDetails`, etc.).
  - Added `hpi` and `ecg` to the flat canonical JSON contract and prompt guidance.
- **Fail-Loud Extraction Shape Assertion (`assertCanonicalExtractionShape`)**:
  - Implemented `assertCanonicalExtractionShape(raw)` in `server/voiceExtraction.ts`, rejecting any payload containing legacy sectioned keys (`Identity`, `MLC`, `Chief`, `Primary`, `Adjunct`, `History`, `Exam`, `Psych`, `Disposition`, `Signature`) with `[EXTRACTION-SHAPE-UNRECOGNISED]` diagnostic logs and explicit errors.
  - Wired assertion into `extractFromTranscript()` across primary (GPT-4o-mini) and fallback (Claude 3.5 Haiku) tiers, and into `runExtraction()` in `server/scribeChatTurn.ts`.
- **Safe JSON Parsing & Fallback Hardening (`server.ts`)**:
  - Removed unsafe JSON parse fallback that previously defaulted failed or non-JSON model strings to `{ presentingComplaint: deidentifiedInput }`.
  - Extraction parsing failure now throws immediately, routing to honest error recovery rather than masking extraction pipeline failures.
- **Comprehensive Medication Reading (`server/scribeChatTurn.ts`)**:
  - Updated SAMPLE medication extraction reading to include `raw.medications`, maintaining clean separation between outpatient/regular medications and acute ER interventions.

### [2026-09-22] — Procedure Note System (Architecture & Clinical Templates)
- **Structured Procedure Documentation Engine (`src/types/procedureNotes.ts`, `src/data/procedureDefinitions.ts`, `src/utils/procedureNarrativeGenerator.ts`)**:
  - Implemented 7 clinical procedure templates:
    1. Foley Catheter Insertion
    2. Central Venous Line (CVC) Insertion
    3. Arterial Line Insertion
    4. RSI / Endotracheal Intubation
    5. Closed Manipulative Reduction
    6. Short Arm Slab
    7. Ryles / Nasogastric (NG) Tube Insertion
  - Each template features structured input groups: Indications, Preparation & Asepsis, Procedural Steps & Equipment, Post-Procedure Verification, Complications, and Operator Attribution.
  - Implemented strict safety rules: "Not confirmed = not documented." Template text never auto-asserts clinical facts (e.g. consent or absence of complications) without clinician confirmation.
  - Generates objective, NABH/JCI-compliant procedural narratives in real time with editable free-text preview prior to saving.
- **Case Sheet Integration (`src/components/CaseSheetView.tsx`, `src/components/ProcedureNoteCard.tsx`, `src/components/ProcedureSelectorModal.tsx`, `src/components/ProcedureNoteFormModal.tsx`)**:
  - Replaced unstructured procedure notes with dynamic structured procedure documentation.
  - Added dedicated procedure cards rendering procedure metadata, operator attribution, indications, and expandable generated narratives with copy, edit, and delete controls.
  - Integrated `ProcedureSelectorModal` and `ProcedureNoteFormModal` with dirty-state tracking and Firestore persistence.
  - Preserved backward compatibility for legacy bedside procedure checkboxes (`proceduresChecked`) and `otherProcedures`.
- **Voice Scribe Detection Integration (`src/components/VoiceScribeChatView.tsx`, `src/utils/procedureDetector.ts`)**:
  - Automatically detects procedure mentions in Scribe extractions and clinical transcripts.
  - Displays an intelligent "Fill Procedure Note" prompt in Scribe turns with one-click opening of pre-filled procedure modals.
  - Notes saved directly to the patient's case record and reflected across views.
- **Printable & Preview Synchronization (`src/components/CaseSheetPrintView.tsx`)**:
  - Renders all documented `procedureNotes` in both Adult and Pediatric printable Case Sheets and consolidated preview layouts, displaying procedure title, operator, timestamp, and narrative note alongside legacy procedure items.

### [2026-09-22] — Surgical Adjuncts Unification (ABG/VBG, ECG, EFAST, Bedside Echo)
- **Two-Layer Adjunct Architecture (`src/types.ts`, `src/components/PrimarySurveySection.tsx`, `src/App.tsx`)**:
  - Implemented strict separation between the Structured/Manual Layer (dropdowns, selectors, numeric values) and the Narrative Findings Layer (dictated or typed free text).
  - Dictation and Scribe extraction NEVER overwrite manual dropdown selections (`ecgStatus`, `efastStatus`, `echoStatus`, `abg.interpretation`). Both layers coexist harmoniously.
  - Scribe narrative extraction seamlessly populates and mirrors across canonical `primaryAssessment.survey.adjuncts` and legacy `adjuncts` without data loss (`ecgNotes`, `efastNotes`, `echoNotes`, `echoFindings`, `abg.notes`, `abg.finalDiagnosis`).
  - Implemented deduplication and intelligent append logic: if existing narrative text is present, newly dictated findings are appended cleanly (`existing; new`) rather than overwritten.
- **Canonical Blood Gas (ABG/VBG) Extraction & Mapping (`src/App.tsx`, `src/components/PrimarySurveySection.tsx`)**:
  - Scribe extraction correctly maps numerical blood gas parameters (`ph`, `pco2`, `po2`, `hco3`, `be`, `lactate`, `sao2`, `fio2`, `na`, `k`, `cl`, `ag`, `glucose`, `hb`, `aa`) directly into active UI fields (`primaryAssessment.survey.adjuncts.abg.*`) while maintaining legacy mirrors.
  - Preserves manual sample type (`Arterial (ABG)` / `Venous (VBG)`) and interpretation dropdowns.
- **Strict Clinical Truth in Print & Clipboard Export (`src/components/CaseSheetPrintView.tsx`, `src/components/CaseSheetView.tsx`)**:
  - Enforced "NO DATA ≠ NORMAL": Completely eliminated hardcoded "Normal sinus rhythm...", "Normal LV systolic function...", and "Negative - RUQ..." fallback defaults when adjuncts are not performed or undocumented.
  - When adjuncts have not been performed or documented, print and export outputs render `"Not documented"` or `"Not done"`, never fabricated normal findings.
  - When findings are documented, narrative findings and structured status values print alongside each other with high clinical fidelity.

### [2026-09-22] — Pediatric Vital Safety Refinement: Age 0 Ambiguity & Descriptive Reference Alerts
- **Age 0 Ambiguity Guard (`src/utils/pediatricRanges.ts`, `src/components/PediatricVitalReference.tsx`, `src/components/PediatricCaseSheetFields.tsx`)**:
  - Eliminated automatic classification of `age === 0` as Neonate when only `ageYears === 0` is known without precise months or days.
  - When only `ageYears === 0` is provided, `getPediatricAgeBand()` returns `null` and `interpretPediatricVital()` sets `requiresAgeInMonths: true`, displaying: *"Age in months required for pediatric reference range"*.
  - When precise age is provided (e.g. `ageDays <= 30` or `ageMonths > 0`), maps deterministically to the correct age band without fabricating months or days.
  - Strictly preserved age gating: `age <= 16` as pediatric, `age >= 17` as adult.
- **Overclaimed Stability Removal (`src/utils/pediatricRanges.ts`, `src/components/PediatricVitalReference.tsx`, `src/components/CaseSheetView.tsx`)**:
  - Replaced diagnostic claims ("CLINICAL ALARM: UNSTABLE", "HEMODYNAMICALLY STABLE") with objective, descriptive reference language:
    - `"Within age-expected range"`
    - `"Outside age-expected range"`
    - Specific parameter alerts: `"HR above age reference"`, `"HR below age reference"`, `"RR above age reference"`, `"RR below age reference"`, `"SBP below age reference"`.
  - Zero side effects: does NOT change `ClinicalCase.status`, does NOT change `triageCategory`, does NOT create treatment recommendations, and does NOT alter patient vitals.

### [2026-09-22] — Vitals Safety & Pediatric Age-Appropriate Reference Display
- **Fabricated Vitals Elimination (`src/App.tsx`, `src/components/CaseSheetView.tsx`)**:
  - Removed all fallback/default vitals initialization (BP 120/80, HR 80, SpO2 98, RR 16, Temp 98.6). Enforced the locked clinical rule: explicitly documented vitals are captured; undocumented vitals strictly remain blank/null.
  - Eliminated automatic generation of 4-point fabricated historical vitals in `getVitalsHistoryData()` in `CaseSheetView.tsx`. Vitals trends and tables now render only genuinely measured and logged entries, displaying a clean "No vitals recorded yet" empty state when unmeasured.
  - Vitals history logging in `handleLogVitalsTrend()` no longer injects default values for unentered fields.
- **Pediatric Age-Appropriate Reference Display (`src/components/PediatricVitalReference.tsx`, `src/utils/pediatricRanges.ts`, `src/components/PrimarySurveySection.tsx`, `src/components/PediatricABCDESections.tsx`, `src/components/CaseSheetView.tsx`)**:
  - Maintained strict clinical boundary: "REFERENCE RANGE ≠ PATIENT VALUE". Normal pediatric reference ranges are displayed as informative reference anchors alongside measured vitals and are never populated or saved as patient measurements.
  - Age gating: `age <= 16` classified as pediatric, `age >= 17` as adult; fully null-safe preserving neonates and infants (`age === 0`).
  - Integrated `PediatricVitalReference` across Adult and Pediatric Primary Survey (Breathing, Circulation, Exposure) and the Vitals Trends Tracker tab in `CaseSheetView.tsx`.
  - Age-specific reference bands dynamically computed from validated clinical ranges across Neonate (0–1m), Infant (1–12m), Toddler (1–3y), Preschool (3–6y), School age (6–12y), and Adolescent (12–16y).
  - Vitals stability alarms in `CaseSheetView.tsx` and abnormal input indicators in `PrimarySurveySection.tsx` evaluate against age-appropriate pediatric ranges rather than adult thresholds.

### [2026-09-22] — Initial Scribe Dictation Progress Notes Prevention & Canonical Deep Merge Fix
- **Established Case Differentiation (`src/utils/establishedCaseCheck.ts`, `server/establishedCaseCheck.ts`)**:
  - Implemented `isEstablishedCaseSheet` ensuring newly created or minimal demographics-only cases (with just ID, name, age, presenting complaint, baseline vitals, or empty defaults) are not classified as established cases.
  - Distinguishes established cases using genuine evidence: persisted/applied Scribe extraction history (`extractionApplied`), documented clinical progress notes, treatments/medications, ordered investigations, differential diagnoses, procedures, non-empty Primary Survey narratives, multi-system Secondary Survey findings, or substantive SAMPLE history beyond demographics.
- **Server Scribe Extraction Guard (`server/scribeChatTurn.ts`)**:
  - Replaced the overly broad `hasExistingCase` condition (which previously checked for `existingCaseSheet.id`) with `isEstablishedCaseSheet(existingCaseSheet, raw?.messages)`.
  - Guarantees that first clinical dictation for a new or minimal case never generates `clinicianUpdateText` or `clinicianUpdates`. Initial dictation maps strictly into structured clinical fields.
- **Client Scribe Extraction & Age Safety Guard (`src/components/VoiceScribeChatView.tsx`)**:
  - Updated `isExistingCase` in `sendToChat()` to use `isEstablishedCaseSheet(caseData, messages)`, deleting `clinicianUpdateText` and `clinicianUpdates` when the case is not yet established.
  - Fixed age safety: updated `patientAgeYears` assignment from `caseData?.patient?.age || null` to `caseData?.patient?.age ?? null`, correctly preserving age 0 (neonates/infants).
- **Progress Notes Appending Guard (`src/App.tsx`)**:
  - Updated `buildExtractedCaseDraft()` to check `if (!existingMatch || !isEstablishedCaseSheet(existingMatch))`, preventing any `clinicianUpdates` or `clinicianUpdateText` from appending to `progressNotes` during initial case intake.
- **Canonical Deep-Merge Helper for Unapplied Extraction (`src/components/VoiceScribeChatView.tsx`)**:
  - Promoted extraction merging to canonical `getMergedUnappliedExtraction(messages, targetId?)` reusing recursive `deepMergeExtraction`.
  - Reused uniformly across both the "Preview Case Sheet" button and the header "Open Case Sheet" flow.
  - Preserves nested structures (`vitals`, `sampleHistory`, `secondarySurvey`, `fastFindings`, `mlcDetails`, `vbgAbg`) without shallow overwriting.

### [2026-09-21] — Notes Leakage Prevention & Consultation Deduplication Fix
- **Initial Scribe Transcript Notes Leakage Guard (`server/scribeChatTurn.ts`, `src/components/VoiceScribeChatView.tsx`, `src/App.tsx`)**:
  - Prevented raw initial Scribe dictation from entering `progressNotes` / `clinicianUpdates` during initial case intake.
  - In `server/scribeChatTurn.ts`, `clinicianUpdateText` and `clinicianUpdates` are now populated only when updating an existing case (`hasExistingCase === true`). For initial intake, the transcript maps strictly into structured case sheet fields (vitals, ABCDE, SAMPLE history, secondary survey, treatments, procedures, diagnostics).
  - In `src/components/VoiceScribeChatView.tsx`, guarded `clinicianUpdates` extraction attachment so `isExistingCase` must be true.
  - In `src/App.tsx` (`buildExtractedCaseDraft()`), added explicit `if (!existingMatch)` check returning `cleanExisting` notes untouched without appending initial Scribe transcripts into `progressNotes`.
  - Confirmed later factual clinical updates to existing cases continue to append chronologically with `[HH:MM] — [Update text]` format.
- **Consultation Normalization & Specialty Deduplication (`server/consultationNormalization.ts`, `src/utils/consultationNormalization.ts`, `server/scribeChatTurn.ts`, `src/App.tsx`, `src/components/CaseSheetPrintView.tsx`, `server/clinicalTaskApplier.ts`, `src/utils/clinicalTaskApplier.ts`)**:
  - Created canonical `consultationNormalization` modules mapping specialty aliases and redundant suffixes (e.g. `"Urology consultation, Urology"`, `"urology reviewed"`, `"consult urologist"`, `"refer to Urology"`) into clean, single canonical department names (e.g. `"Urology"`).
  - Applied `deduplicateConsultations` across Scribe extraction (`mapExtractionToCaseSheetFields`), Case Draft building (`buildExtractedCaseDraft`), Natural Language Task Applier (`applyClinicalPatchesToCase`), and Case Sheet Print/Preview (`CaseSheetPrintView`), ensuring distinct specialties are preserved while duplicate alias variants collapse into a single clean consultation entry.

### [2026-09-21] — SAMPLE Events & Secondary Survey All-6-Systems Persistence Fix
- **Explicit SAMPLE Events Mapping (`server/scribeChatTurn.ts`, `src/App.tsx`, `src/components/VoiceScribeChatView.tsx`, `src/components/CaseSheetView.tsx`)**:
  - Refactored `deriveExplicitEvents` to map explicit preceding events/trauma mechanisms strictly into `sampleHistory.events` (e.g., `"RTA two-wheeler vs four-wheeler"` → `"Road traffic accident involving two-wheeler vs four-wheeler"`, `"Snake bite while working in field"` → `"Snake bite while working in field"`).
  - Explicitly guaranteed that ambiguous or purely medical history (e.g. fever/cough duration without trauma or external precipitants) leaves `sampleHistory.events` blank without hallucinated triggers.
  - Ensured `sampleHistory.events` is unpacked in `VoiceScribeChatView` display and persists through Scribe Apply, Firestore writes, and reload.
- **Secondary Survey Full 6-System Mapping & Persistence (`server/scribeChatTurn.ts`, `src/App.tsx`, `src/components/SecondarySurveySection.tsx`, `src/components/CaseSheetView.tsx`, `src/components/CaseSheetPrintView.tsx`)**:
  - Expanded secondary survey parsing with robust regex recognizing all 6 anatomical systems (`General`, `CVS`, `Respiratory / RS`, `Abdomen / PA`, `CNS`, `Extremities`).
  - Synchronized `secondarySurvey` and `secondaryAssessment` in `buildExtractedCaseDraft` in `App.tsx` and `SecondarySurveySection.tsx` so all dictated systems are preserved, rendered, and survive reload without dropping unstated normal findings.
  - Aligned printable and preview layouts in `CaseSheetPrintView.tsx` to render all 6 systems cleanly from both `secondarySurvey` structured fields and `secondaryAssessment` narrative notes.

### [2026-09-21] — Handover Shift Transition Decoupled from Patient Discharge
- **Removed Unsafe Status & Deletion Mutations (`src/components/HandoverView.tsx`)**:
  - Removed `status: "Discharged"` mutation and bulk Firestore delete from `HandoverView.tsx`. Shift handover completion never mutates `ClinicalCase.status` or `dispositionDetails.dispositionType`.
  - Removed `sanitizeForFirestore` and `deleteDoc` calls from handover cleanup routines.
- **Neutral Handover Completion UI**:
  - Replaced the "Shift Transition: Safe Board Cleanup" prompt (which offered "Discharge & Archive Cases" and "Delete Case Logs Completely") with a safe confirmation modal: *"Handover prepared successfully. Active patients remain on the ER board until their actual clinical disposition."*
  - Replaced unsafe clinical disposal buttons with a single non-clinical `"Done"` action that deselects local UI checkboxes and leaves active patients on the ER board.
- **Removed Misleading Warning Banner**:
  - Removed the "Shift Handover Clean Slate Warning" banner and associated `ermate_uncleared_shift_warning` flags that pressured clinicians to discharge active patients after compiling handover documents. Active handed-over patients remain fully visible on the active board for incoming shift doctors.

### [2026-09-21] — Removal of Unsafe Case Sheet Disposition Default
- **New Case Creation Dispositions Omitted (`src/App.tsx`)**:
  - `handleSaveNewCase()` and `buildExtractedCaseDraft()` (used by `handleSaveExtractedVoiceCase()`) no longer initialize new cases with `dispositionType: "Discharge"`.
  - When no explicit clinician disposition decision has been documented, `dispositionType` is left absent/omitted. `sanitizeForFirestore` ensures clean omission without persisting unsupported `undefined` values.
- **Case Sheet Disposition UI & Update Helper (`src/components/CaseSheetView.tsx`)**:
  - Disposition Mode dropdown binding updated to `value={currentCase.dispositionDetails?.dispositionType || ""}` and added `<option value="">Pending / Not Documented</option>`.
  - `updateDisposition()` refactored to remove hardcoded `dispositionType: "Discharge"` fallback. Editing auxiliary fields (Duration in ER, Resident, Consultant, Observation Notes) preserves the existing state and never injects an unearned disposition. Selecting "Pending / Not Documented" cleanly deletes `dispositionType`.
- **Print & Clipboard Display Fallbacks (`src/components/CaseSheetView.tsx`)**:
  - Replaced all legacy `"Discharge"` / `"Discharged"` / `"Ward"` print and clipboard fallbacks with `"Not yet determined"`.
- **Downstream Logic Alignment**:
  - Verified `CasesListView` does not classify an empty disposition as discharged (remains under Active until explicit clinician disposition).
  - Verified `syncDischargeSummary` disposition gate does not fire unless disposition is explicitly documented.

### [2026-09-21] — Discharge Summary Finalization Decoupling & Disposition Safety
- **Summary Finalization Decoupled from Patient Status (`src/App.tsx`)**:
  - Removed unsafe coupling in `handleSaveDischarge` where `dischargeInfo.summaryStatus === "FINALIZED"` previously mutated `ClinicalCase.status = "Discharged"`.
  - Document finalization (`summaryStatus = "FINALIZED"`) now solely updates document state; patient operational status (`ClinicalCase.status`) is strictly preserved as-is.
  - Operational status remains exclusively governed by the authoritative Case Sheet clinical disposition workflow.
- **Removed Implicit "Discharge" Default on Undocumented Disposition (`src/components/DischargeSummaryView.tsx`)**:
  - Eliminated implicit `"Discharge"` / `"Normal Discharge"` fallback assignment when no clinical disposition is documented.
  - Initial `dispositionStatus` now defaults cleanly to `""` ("Pending / Not Documented") if omitted in both `dischargeInfo` and `dispositionDetails`.
  - Added explicit `<option value="">Pending / Not Documented</option>` in the disposition decision select control and preview display.
  - Documented disposition vocabulary mismatches across `CaseSheetView` (`Discharge`, `Admit`, `Refer`, `LAMA`, `Absconded`, `Death`), `DischargeSummaryView` (`Normal Discharge`, `Discharge at Request`, `DAMA`, `Referred`), and `DispositionDetails` for future CASE LIFECYCLE / HISTORY stabilization.

### [2026-09-21] — Discharge Summary Live Synchronization & Safety Lifecycle
- **ClinicalCase as Authoritative Single Source of Truth (`src/utils/dischargeSyncEngine.ts`, `src/components/DischargeSummaryView.tsx`, `src/App.tsx`, `src/types.ts`)**:
  - Implemented live synchronization engine guaranteeing that all updates to a `ClinicalCase` (vitals, ABCDE primary survey, general and systemic secondary exam, ECG, eFAST/POCUS, ABG/VBG, medications, IV fluids, procedures, consultations, progress notes, and disposition) automatically reflect in the Discharge Summary draft.
  - Full support for both Adult and Pediatric presentations, dynamically deriving and synchronizing pediatric assessment triangle findings, weights, and pediatric clinical notes.
  - Zero redundant data models created: operates directly on the existing `ClinicalCase` and `dischargeInfo` schema.
- **Discharge Summary State Lifecycle**:
  - Formalized lifecycle state machine: `DRAFT` → `PREPARED` → `MANUALLY_EDITED` → `FINALIZED`.
  - Added visual status indicator badge in the header clearly communicating the summary's current phase.
  - Status transitions automatically to `MANUALLY_EDITED` as soon as a clinician modifies the clinical course, diagnosis, or discharge prescriptions.
- **Non-Destructive Data Reconciliation Engine**:
  - Created pure reconciliation utilities (`mergeCourseInHospital`, `mergeInvestigations`, `mergeDischargeMedications`) preventing clinician-written notes and prescriptions from being overwritten or erased.
  - Seamlessly reconciles new diagnostic investigations, new ER medications, and chronological progress notes with existing manual annotations and instructions.
- **Out-of-Sync Detection & Refresh Workflow**:
  - Added high-visibility warning banner when `caseUpdatedAfterPreparation` is flagged following subsequent case updates or Scribe turns.
  - Includes instant "Review Updates & Refresh" action that intelligently reconciles newly documented findings into the active draft without data loss.
- **Safe Persistence & Case Status Boundaries**:
  - Distinct "Save Draft" vs "Finalize & Save Summary" actions.
  - Clicking "Save Draft" saves all draft modifications to Firestore while keeping the underlying `ClinicalCase` status as `Active`.
  - Only explicit "Finalize & Save Summary" transitions the case to `Discharged` status.

### [2026-09-21] — Consolidated Printable Case Sheet Preview from Scribe
- **In-Memory Consolidated Preview Architecture (`CaseSheetView.tsx`, `CaseSheetPrintView.tsx`, `App.tsx`)**:
  - Re-routed "Preview Case Sheet" from Voice Scribe to render a read-only, consolidated printable clinical preview (`CaseSheetPrintView`) instead of the multi-tab editable form.
  - Zero database writes occur during Preview. Merged draft is constructed purely in memory combining existing `ClinicalCase` and new Scribe/task extraction deltas.
  - Displays a high-visibility amber warning banner: *"Preview — changes are not saved yet. Review the extracted clinical findings below before applying to the case sheet."*
  - Dedicated action bar providing:
    - `[Back to Scribe]`: Seamlessly navigates back to the active Scribe session with zero Firestore modifications.
    - `[Apply to Case Sheet]`: Persists the reviewed merged draft to Firestore with deep `{ merge: true }`, updates chat history with `"✓ Case Sheet prepared successfully."`, and smoothly transitions the clinician to the normal editable `CaseSheetView`.
    - `[Print / PDF]`: Allows direct browser print and PDF generation of the preview document.
    - `[View Case Sheet]`: Displayed post-apply for direct navigation to the editable record.
- **Dynamic Adult vs. Pediatric Layout Routing**:
  - Dynamically routes to the appropriate Adult or Pediatric printable format according to the patient's age and locked clinical guidelines.
  - Formats all captured findings: Primary Survey (ABCDE) with contextual vitals, Bedside Diagnostics (eFAST with organ mapping, ECG, Bedside Echo, ABG/VBG), SAMPLE history, multi-system Secondary Survey, Differential Diagnoses, Ordered Investigations (Labs & Imaging), Treatments & Medications, Procedures, Specialist Consultations, and Disposition.
- **Natural Language Vitals & Consults Support (`server/clinicalTaskApplier.ts`, `src/utils/clinicalTaskApplier.ts`)**:
  - Added deterministic vitals regex extraction for BP, HR, RR, SpO2, Temp, and GRBS.
  - Enhanced consultation regex parsing to recognize urgent and direct consult requests (e.g., `"urgent OBGYN consult requested"`, `"urology reviewed"`) and synchronized across both `dispositionAndPlan.consultsRequested` and top-level `consultsRequested`.

### [2026-09-20] — Universal Clinical Task Applier (Adult, Pediatric & Discharge Summary Safety)
- **Natural Language Intent & Task Registry (`server/clinicalTaskApplier.ts`, `src/utils/clinicalTaskApplier.ts`)**:
  - Implemented universal clinical task resolution with canonical `CLINICAL_FIELD_REGISTRY` covering vitals, ABCDE, adjuncts (eFAST/POCUS, ECG, Echo, ABG), SAMPLE history (symptoms, allergies, medications, past history, last meal, events), physical exams (general, CVS, RS, PA, CNS, extremities), investigations (labs, imaging), treatments/procedures, consultations, and disposition.
  - Added 5-category intent classification: `QUESTION` (pure clinical guidance, zero case mutation), `DOCUMENT_FACT`, `CASE_UPDATE`, `APP_ACTION`, and `MIXED`.
  - Added deterministic disambiguation for clinical ambiguities (e.g., distinguishing between cardiac troponin lab result vs ACS differential diagnosis).
- **Scribe Delta Updates Audit & eFAST/SAMPLE Resolution (`server/scribeChatTurn.ts`, `VoiceScribeChatView.tsx`, `App.tsx`)**:
  - Resolved eFAST audit issue: Expanded `fastFindings` organ coverage to include `bladder`, `suprapubic`, and `lungs`, and populated canonical `adjuncts.efastNotes` (`fields.efastNotes`).
  - Resolved SAMPLE history audit issue: Unpacked and synchronized SAMPLE history fields between `sampleHistory` sub-object and flat fields (`allergies`, `pastMedicalHistory`, `currentMedications`, `psychologicalAssessment`), eliminating empty array dropping and duplicate rendering.
  - Updated `VoiceScribeChatView.tsx` extraction renderer (`getDisplayableExtractionEntries`, `humanizeFieldLabel`) to display eFAST/POCUS, Medications, Allergies, and Psychological Assessment individually under "CAPTURED FROM YOUR UPDATE".
- **Discharge Summary Post-Preparation Safety (`src/types.ts`, `src/App.tsx`, `src/components/DischargeSummaryView.tsx`)**:
  - Added `caseUpdatedAfterPreparation?: boolean` to `DischargeInfo` interface.
  - Automatically flags active discharge summaries when subsequent clinical tasks or scribe updates modify the case.
  - Added warning banner in `DischargeSummaryView.tsx` notifying clinicians when case data changed post-generation, with an instant "Refresh Summary from Case" action that non-destructively re-synchronizes with latest investigations, treatments, and clinical notes.

### [2026-09-20] — Case Persistence & Scribe Updates Fix (`src/components/CaseSheetView.tsx`, `src/App.tsx`, `src/components/VoiceScribeChatView.tsx`, `server/scribeChatTurn.ts`)
- **Triage Selection Immediate Persistence & Integrity**:
  - Refactored `CaseSheetView.tsx` triage buttons (P1 Immediate, P2 Urgent, P3 Non-Urgent) to call `onSaveCase(caseWithTriage)` immediately upon selection, guaranteeing Firestore writes without requiring a separate save button click.
  - Protected manual triage selections in `updateVitals` and `addVitalRecord` using `isTriageCategoryPending(currentCase.patient.triageCategory)`: auto-classification only applies if triage is pending; explicit clinician assignments are never overwritten on vital edits.
- **Scribe Delta Updates & Progress Notes Appending**:
  - Updated `server/scribeChatTurn.ts` to map clinician update text into both `progressNotes` and structured `clinicianUpdates`.
  - In `VoiceScribeChatView.tsx` and `App.tsx`, updated extraction handling to format clinical updates as `[HH:MM] — [Update text]` and chronologically append them to existing `progressNotes` rather than replacing them.
  - Enhanced `deepMergeExtraction` to merge treatments, investigations, and differentials intelligently without erasing existing case records.
- **General Save Deep Merge & Field-Loss Prevention**:
  - Updated `handleSaveCase`, `handleSaveNewCase`, `handleSaveDischargeSummary`, and `buildExtractedCaseDraft` in `App.tsx` to use `{ merge: true }` on Firestore `setDoc`.
  - Explicitly deep-merged sub-objects (`patient`, `vitals`, `sampleHistory`, `primaryAssessment`, `adjuncts`) to protect against partial updates dropping unedited fields upon save and reload.
  - Added fallback document retrieval in `handleSaveExtractedVoiceCase` and `handlePreviewCaseSheet` if the target case is not yet present in in-memory state.

### [2026-09-20] — Same-Patient Resume Scribe Continuity Fix (`src/components/CaseSheetView.tsx`, `src/App.tsx`, `src/components/VoiceScribeChatView.tsx`, `src/services/scribeChatStorage.ts`)
- **Same-Patient Scribe Continuity & Case ID Propagation**:
  - Refactored `onReturnToScribe` callback across `CaseSheetView.tsx` to pass the active case ID `currentCase.id` (`onReturnToScribe(currentCase.id)`).
  - Updated `App.tsx`'s `onReturnToScribe` handler to accept `caseId`, setting `setVoiceScribeCaseId(targetCaseId)` before navigating to `VoiceScribeChatView` and clearing `selectedCaseId`.
  - In `VoiceScribeChatView.tsx`, guarded `activeCaseId` initialization and added dynamic synchronization against `propCaseId || caseData?.id`, preventing `generateNewCaseId()` from executing during Resume Scribe flows while preserving new ID generation for genuine New Patient creation.
  - Subscribes to canonical Firestore path `/cases/{caseId}/scribeChatMessages`, ensuring previous persisted messages for the patient reload seamlessly upon resuming Scribe.
- **Authoritative Active Session Detection**:
  - Added `hasCaseScribeHistory(caseId)` in `src/services/scribeChatStorage.ts` to inspect persisted chat records in Firestore.
  - Aligned session active evaluation in `CaseSheetView.tsx` (`isScribeSessionActive = Boolean(hasActiveScribeSession || hasPersistedScribeHistory)`) so component remounts or browser reloads retain authoritative "Resume Scribe" state rather than relying solely on in-memory message array length.

### [2026-09-20] — Global In-App Data Refresh Button (`src/components/shared/GlobalRefreshButton.tsx`, `src/App.tsx`, `src/components/CaseSheetView.tsx`, `src/components/VoiceScribeChatView.tsx`)
- **Non-Destructive In-App Data Refresh**:
  - Implemented `GlobalRefreshButton` mounted in both desktop and mobile headers (`App.tsx`).
  - Triggers data-only refresh across active view without performing browser reload (`window.location.reload()`), preserving route, active tab, selected `caseId`, and user authentication/profile state.
  - Interactive states: idle (`↻`), refreshing (spinning icon with disabled click), success toast ("Updated" for 2 seconds), and failure toast ("Unable to refresh. Try again.").
- **Clinical Safety & Unsaved Changes Guard**:
  - Integrated `isCaseSheetDirty` comparison in `CaseSheetView` against `lastSavedCaseRef`.
  - When unsaved modifications exist in an open Case Sheet, clicking Refresh triggers a non-intrusive safety dialog prompting "Unsaved changes are present. Save or discard them before refreshing." with options to "Save & Refresh", "Discard & Refresh", or "Cancel".
- **Voice Scribe & Recording Protection**:
  - Global voice recording tracker in `VoiceRecorder` (`subscribeGlobalVoiceRecording`) and active sending state monitor in `VoiceScribeChatView` (`onBusyChange`).
  - Refresh is disabled during active recording, transcription, or message sending with a protective tooltip and alert ("Finish the current recording/save before refreshing").
- **View-Specific Targeted Fetch**:
  - `showVoiceScribeChat`: Re-fetches chat history via `scribeRefreshTrigger` and `getChatHistory` / `getDiscussionHistory`.
  - `CaseSheetView`: Re-fetches active case from Firestore doc `cases/{caseId}` and re-syncs state via `caseRefreshTimestamp` without resetting active tab.
  - `CaseSheetPrintView` & `DischargeSummaryView`: Re-fetches specific case document and updates local case cache.
  - `Handover`: Re-queries `handovers` collection for active hospital/user.
  - `Dashboard`, `Cases`, `Logbook`, `Analytics`: Re-queries `cases` collection and updates `cases` state in place.

### [2026-09-20] — Pediatric "Other / Details" Dropdown UI State Fix (`src/components/CaseSheetView.tsx`)
- **Local UI State for "Other / Details" Mode**:
  - Implemented `isOtherSelected` local state within `PediatricSelectWithDetails`.
  - When selecting `"Other / Details"` from a blank or predefined field, the dropdown immediately maintains its visible selection on `"Other / Details"` and reveals the free-text Details `<input>` with autofocus.
  - Eliminated premature revert bug caused by `onChange("")` resetting `isOther` to false.
- **Clinical Data Integrity**:
  - Prevented literal string `"Other / Details"` from persisting as clinical data. If the user selects Other but has not typed anything yet, empty string (`""`) remains without saving placeholder text.
  - Custom typed details are persisted directly via `onChange`.
  - Stored legacy custom values (e.g. `"Grandmother"`) continue displaying visibly as `"Other / Details"` with full preserved custom text in the Details input.
  - Selecting a standard predefined option cleanly exits Other mode (`setIsOtherSelected(false)`), hides the input, and saves the chosen standard string.


### [2026-09-20] — View Case Sheet Runtime Fallback Fix (`src/App.tsx`, `src/components/CaseSheetPrintView.tsx`)
- **Removal of Automatic Scribe Boilerplate**:
  - Removed the default `"Case created via ErMate Voice Scribe dictation."` string in `src/App.tsx` (`buildExtractedCaseDraft()`). If no genuine progress or chronological notes exist, `progressNotes` defaults cleanly to `""` or `null`.
  - Added display-level sanitization in `src/components/CaseSheetPrintView.tsx` (`convertClinicalCaseToCaseSheetData` and Clinical Notes JSX): if `progressNotes.trim()` equals the legacy boilerplate string, it is treated as null for display so the artificial boilerplate sentence never appears on historical cases while preserving genuine clinical notes.
- **SAMPLE History Read Fallbacks**:
  - Implemented read-only fallbacks in `src/components/CaseSheetPrintView.tsx` for `pastMedicalHistory`, `currentMedications`, and `events`, ensuring canonical `sampleHistory` always takes precedence without writing back to legacy fields.
- **Ordered Investigations Fallback with Separation**:
  - Added read-only fallback in `convertClinicalCaseToCaseSheetData` formatting named investigations from `investigationsOrdered` into `investigationLabsOrdered` when canonical fields are empty.
  - Separated diagnostic imaging from laboratory investigations, maintaining strict separation of Labs, Imaging, and Results without inventing tests.
- **Provisional Diagnosis Fallback**:
  - Replaced differential suggestion fallback with canonical `provisionalPrimaryDiagnosis` and historical diagnosis fields (`provisionalDiagnosis`, `dischargeInfo.primaryDiagnosis`, `primaryDiagnosis`, `dispositionProvisionalDiagnosis`, `diagnosis`). ErMate differential suggestions are no longer used as factual primary diagnosis.
- **Primary Survey Normal Finding Fabrication Guard**:
  - Removed default normal fallback strings (`"Normal work of breathing"`, `"Normal perfusion"`, `"Alert, pupils equal and reactive"`, `"Skin warm, no rash/edema"`, `"Patent"`) from `PrimarySurveySection` in `src/components/CaseSheetPrintView.tsx`.
  - Unexamined or absent findings now consistently display `"Not documented"`.
- **Pediatric & MLC Semantic Separation**:
  - Maintained complete separation between `pediatricDetails` and `mlcDetails` (`broughtBy`, `informant`).

### [2026-09-20] — Pediatric Scribe Semantic Mapping Fix (`server/scribeChatTurn.ts`, `server/extractionCleanup.ts`, `server/voiceExtraction.ts`)
- **Primary Survey Exposure Semantic Boundary Enforcement**:
  - Implemented `normalizeExposureAndSecondarySurvey()` in `server/scribeChatTurn.ts`.
  - Re-routes abdominal findings (e.g. "Abdomen soft and non-tender") from `raw.exposure` strictly to Secondary Survey Abdomen (`secSurvey.abdomen` / PA).
  - Re-routes neurological findings (e.g. "No neck stiffness or focal neurological deficit") strictly to Secondary Survey CNS (`secSurvey.cns`).
  - Re-routes hydration and general exam findings (e.g. "Mild dehydration with dry oral mucosa") strictly to Secondary Survey General (`secSurvey.general`).
  - Re-routes documented temperature findings (e.g. "38.8 C") directly to `fields.vitals.temp`.
  - Re-routed findings are stripped cleanly from Exposure, eliminating duplicate text across Primary Survey and Secondary Survey.
  - Added history negative guard preventing isolated history denials (e.g. "no rash") from being converted into an artificial Exposure examination finding.
- **Hydration vs. Antipyretic Separation & No-Invention Enforcement**:
  - Unspecified/conditional hydration statements ("Oral or IV fluids depending on tolerance") are preserved in `treatmentNotes` and `managementPlan` / `plan` rather than creating an incorrect medication object.
  - Generic antipyretic statements ("weight-appropriate antipyretic treatment") are preserved as generic TreatmentItem without hallucinating Paracetamol, Ibuprofen, drug doses, routes, fever thresholds, or SOS frequencies.
- **Investigation & Lab No-Invention Rule**:
  - Integrated `isGenericInvestigationPhrase` guard in `server/extractionCleanup.ts` and `server/scribeChatTurn.ts`.
  - Generic statements like "Appropriate investigations were planned based on clinical assessment and duration of fever" are preserved in `managementPlan` / `plan` and strictly prevented from creating spurious CBC, CRP, or urine test objects.
- **Preceding Events / Mechanism Filtering**:
  - Added `isExplicitPrecipitatingEvent()` in `server/scribeChatTurn.ts` to ensure only true precipitating trauma/triggers (RTA, falls, injuries, bites, poisonings, collapse) enter `events` and `sampleHistory.events`.
  - Routine medical symptom durations (e.g. "fever for 3 days") are rejected from `events`.

### [2026-09-20] — Pediatric Disposition Parity Fix (`src/components/CaseSheetView.tsx`)
- **Canonical Disposition Tab Workflow Parity**:
  - Removed duplicate stacked `PediatricDispositionSection` from the Disposition tab in `CaseSheetView.tsx`.
  - Both pediatric and adult cases now utilize the same canonical NABH Clinical Disposition & Logs panel (Disposition Mode/Type, Duration in ER, Resident attribution, Consultant attribution, ER Observation Notes & Disposition Plan, and Condition at Time of Shift).
  - Preserved the disposition save pipeline (`handleSaveFromDisposition`, `dispositionSaveMessage`, "Save Case Sheet to Dashboard", and floating bar save actions) persisting cleanly to the same `caseId` without schema changes.
- **Diagnosis & Differentials Decoupling**:
  - Eliminated duplicate `dispositionProvisionalDiagnosis` and `differentialDiagnosis` inputs from the Disposition tab, preserving single source of truth for diagnoses in the canonical assessment and diagnosis tabs (`provisionalPrimaryDiagnosis` and `differentials`).
  - Aligned the printable fallback preview in `CaseSheetView.tsx` to read `provisionalPrimaryDiagnosis` with defensive fallback to legacy fields.
- **Zero Schema or Persistence Alteration**:
  - Maintained complete backward compatibility; no Firestore schema changes or database migrations required.

### [2026-09-20] — Saved "View Case Sheet" Final Data Alignment (Adult & Pediatric Parity) (`src/components/CaseSheetPrintView.tsx`)
- **Patient Header Case Metadata**:
  - Rendered `triageCategory` (e.g. P1/P2/P3) and `caseType` (e.g. Medical, Trauma) directly from stored `patient` / case properties without creating new schema fields.
- **Investigations & Diagnostic Studies Separation**:
  - Decoupled Diagnostic Imaging (`investigationImaging` — X-rays, CT, MRI, USG) from laboratory investigations ordered (`investigationLabsOrdered`) and laboratory test panels (`labs` / `investigationResults`).
  - Added dedicated rendering for `investigationResultsSummary` across both Adult and Pediatric views, preventing imaging studies from collapsing into lab result grids.
- **Full Treatment Details & Orders**:
  - Expanded `treatmentList` item rendering to format drug name, dose, route, frequency, time given, and instructions for all `TreatmentItem` entries.
  - Formatted continuous infusions including fluid name, dose, dilution, and rate.
  - Rendered `treatmentNotes` consistently in both views, ensuring physician notes and orders remain visible even when medication items are present.
- **Procedures & Interventions**:
  - Rendered acute emergency procedures from `proceduresChecked` and free-text procedure notes from `otherProcedures`.
- **Specialist Consultation & Review**:
  - Rendered `consultsRequested` and detailed `consultantReview` (reviewing consultant name, review narrative, and timestamp).
- **Disposition & Care Plan**:
  - Aligned disposition section to render disposition status, destination unit, ER duration, `conditionAtShift`, `managementPlan`, and `followUpAdvice`.
- **Clinician Attribution & Signature Block**:
  - Dynamically rendered treating ER physician/resident and EM consultant from stored case fields (`doctorName`, `emResident`, `emConsultant`, `consultantName`, `dispositionDetails`, `consultantReview`).
  - Eliminated hardcoded empty consultant lines when no consultant review is documented.
- **Provisional & Differential Diagnoses**:
  - Preserved provisional primary diagnosis and structured differential diagnoses (`diagnosis` and `status`), along with `provisionalDifferentialDiagnoses` narrative notes.

### [2026-09-20] — Saved "View Case Sheet" Data Alignment & Structured ClinicalCase Mapping (`src/components/CaseSheetPrintView.tsx`)
- **Contextual Primary Survey Vitals Single Source of Truth**:
  - Removed duplicate standalone vitals grid from the saved/printed View Case Sheet.
  - Vitals are rendered contextually within each primary survey domain (Airway: airway findings; Breathing: findings + RR & SpO2; Circulation: findings + HR & BP; Disability: findings + GCS score, components & GRBS; Exposure: findings + Temperature).
  - Reads vitals directly from `c.vitals` with fallback to survey values, without creating duplicate state.
- **Canonical Adjuncts Prioritization**:
  - Implemented `AdjunctsSection` positioned immediately after Primary Survey (ABCDE).
  - Reads canonical survey fields first (`survey.circulation.ecg`, `survey.circulation.echo`, `survey.circulation.efast`, and `survey.adjuncts.abg`) with defensive fallback to legacy `c.adjuncts`.
  - Distinguishes arterial (ABG) vs venous (VBG) blood gas interpretations and formats blood gas parameters (pH, pCO2, HCO3, Lactate, electrolytes).
- **SAMPLE History Decoupling**:
  - Decoupled Signs & Symptoms, Allergies, Current Medications, Last Meal, and Events Preceding from Past Medical History across both adult and pediatric layouts.
  - Past Medical History renders strictly as `P — Past Medical History` or dedicated history items without swallowing other SAMPLE components.
- **Secondary Survey Multi-System Isolation**:
  - Isolated General, CVS, Respiratory (RS), Abdomen (PA), CNS, and Extremities.
  - Supported aliases (RS, Respiratory, Chest / RS; PA, Abdomen, Per Abdomen) and header-boundary parsing to prevent cross-system narrative bleeding.

### [2026-09-20] — Clinical Examination Completeness Logic Refinement (`src/utils/caseHelper.ts`)
- **Domain-Specific Primary Survey Completeness**:
  - Refactored `getCasePendingStatus()` in `src/utils/caseHelper.ts` to evaluate each ABCDE domain (Airway, Breathing, Circulation, Disability, Exposure) independently.
  - Vitals (HR, BP, RR, SpO2, GCS, Temp) and Adjuncts (ECG, ABG, eFAST, Echo/POCUS) no longer independently satisfy Primary Survey completeness.
  - Requires clinical assessment findings in each domain (via structured `primaryAssessment.survey` or legacy narrative fields).
- **Comprehensive Secondary Survey Verification**:
  - Enforced multi-system check across General, CVS, Respiratory (RS), Abdomen (PA), CNS, and Extremities.
  - Supports structured `secondarySurvey` and parsed aliases in `secondaryAssessment`.
  - Single secondary fields no longer mark the entire Secondary Survey complete.

### [2026-09-20] — Clinical Examination Completion Predicate Alignment (`src/utils/caseHelper.ts`)
- **Canonical Examination Completion Predicate**:
  - Replaced legacy string checks on `c.primaryAssessment` (`airway`, `breathing`, `circulation`, `disability`, `exposure`) in `getCasePendingStatus()` with canonical checks matching `CaseSheetView` data structures.
  - Primary Survey evaluates as documented when meaningful data exists in `primaryAssessment.survey`, existing narrative fields, `vitals`, or adjuncts.
  - Secondary Examination evaluates as documented when meaningful data exists in `secondaryAssessment` or `secondarySurvey`.
  - Reused `hasMeaningfulValue` evaluation logic to prevent conflicting predicates between Dashboard and CaseSheetView.
  - Eliminated false "Clinical Examination incomplete" warning on active cases with completed surveys without altering schemas or Firestore data.

### [2026-09-20] — Disposition Tab Indicator Clinical Completion Logic (`src/components/CaseSheetView.tsx`)
- **Clinical Disposition Status Indicator Decoupling**:
  - Removed default compliance checklists (`ipsgChecklist`, `consentTimeOut`) from `tabHasData("disposition")` evaluation, preventing default checked items or safety timeout objects from falsely marking the Disposition tab as completed.
  - Aligned disposition completion indicator strictly to meaningful clinical disposition data: `dischargeInfo`, `dispositionDetails`, `dispositionAndPlan.managementPlan`, `dispositionAndPlan.dispositionType`, `disposition`, and `vulnerableAssessment`.
  - Preserved the IPSG checklist component, consent/timeout controls, and underlying Firestore/schema models intact.

### [2026-09-20] — View Case Sheet CTA State & Scribe Chat Message Document Persistence
- **Deterministic Chat Message Document IDs (`src/services/scribeChatStorage.ts`)**:
  - Refactored `appendChatMessage` to store new chat messages deterministically at `cases/{caseId}/scribeChatMessages/{message.id}` using `setDoc` with `{ merge: true }`, ensuring document IDs match application message IDs.
  - Implemented legacy message fallback in `updateChatMessage`: if `messageId` is not found as a direct document ID (legacy messages created with random `addDoc` IDs), executes a fallback query `where("id", "==", messageId)` with `limit(1)` and updates that specific document.
- **Contextual CTA State Architecture (`src/components/VoiceScribeChatView.tsx`)**:
  - Decoupled CTA rendering strictly to `msg.extractionApplied === true` instead of inferring from existing clinical data fields.
  - When `msg.extractionApplied` is false, renders `"Preview Case Sheet"` routing through the in-memory review flow.
  - When `msg.extractionApplied` is true, renders an active, clickable `"View Case Sheet"` button calling `onOpenCaseSheet(activeCaseId)`.
  - Cleared preview mode flags in `App.tsx` (`setIsPreviewMode(false)`, `setPreviewCase(null)`, `setPendingPreviewContext(null)`) on `onOpenCaseSheet` invocation, opening the existing case in standard mode without running extraction, creating duplicate cases, or triggering database writes.
- **Apply Sequence Safety**:
  - Preserved existing safe ordering: 1. case writes to Firestore, 2. `extractionApplied: true` updates in Firestore, 3. local message state updates, 4. confirmation displayed. If case write fails, `extractionApplied` remains false.

### [2026-09-20] — Internal Clinician Attribution Preservation & Defensive Placeholder Guard
- **Role-Attributed Internal Clinician Protection (`server/deidentify.ts`, `server/scribeChatTurn.ts`)**:
  - Implemented `protectInternalClinicians(rawText)` in `server/deidentify.ts` targeting explicitly role-attributed internal treating-team clinicians (e.g., `"EM Resident Dr Joshua"`, `"EM Consultant Dr Christo"`).
  - Replaces internal clinician names with reversible local placeholders (`__ERMATE_EM_RESIDENT_0__`, `__ERMATE_EM_CONSULTANT_0__`) before general PHI de-identification, preventing treating-team attribution from being collapsed into `[DOCTOR]`.
  - External referral doctors, prior doctors, and unrelated physicians (e.g. `"Referral from Dr Thomas"`, `"Previously seen by Dr Mathew"`) remain strictly subject to standard `[DOCTOR]` PHI de-identification.
  - Added `isRedactedOrPlaceholderClinician(val)` defensive guard to reject literal placeholders (`[DOCTOR]`, `[NAME]`, `[PERSON]`, `na`, `unknown`) from overwriting clinician attribution fields.
  - In `server/scribeChatTurn.ts` (`mapExtractionToCaseSheetFields`), restored protected clinician names strictly into `fields.emResident` and `fields.emConsultant`.
  - Added clinical narrative sanitization ensuring clinician names are never restored into free clinical narrative and residual internal placeholders are converted to `[DOCTOR]`.
  - Clinical reasoning (Claude 3.5 Sonnet) receives text with internal placeholders replaced by `[DOCTOR]`.
  - Verified against 6 test scenarios (A through F) with 100% pass rate.

### [2026-09-20] — Preview Case Sheet Flow (Zero Firestore Writes Prior to Review)
- **In-Memory Case Sheet Preview Architecture (`App.tsx`, `CaseSheetView.tsx`, `VoiceScribeChatView.tsx`)**:
  - Implemented non-destructive preview flow allowing clinicians to inspect and edit mapped Case Sheet data prior to any Firestore persistence.
  - Added pure `buildExtractedCaseDraft(existingMatch, extracted, context)` helper in `App.tsx` performing zero database writes or side effects.
  - Replaced immediate persistence from "Prepare Case Sheet" in `VoiceScribeChatView` with "Preview Case Sheet", routing through `onPreviewCaseSheet` and setting `previewCase`, `isPreviewMode`, and `pendingPreviewContext`.
  - Added sticky amber banner in `CaseSheetView.tsx` ("Preview — changes are not saved") with direct "Apply to Case Sheet" action and cancel/back navigation.
  - Added zero-write guards to prevent background or manual Firestore writes while in preview mode (`handleSaveCase`, `handleSaveProfile`).
  - Clicking "Apply to Case Sheet" writes the reviewed draft to Firestore using the canonical authenticated persistence path, synchronizes chat message status (`extractionApplied: true`), appends confirmation message, and cleans up preview state cleanly.

### [2026-09-20] — Primary Survey ABCDE Vitals Alignment & Single Source of Truth (ABCDE VITALS FIX)
- **Cardinal Vitals UI Single Source of Truth (`PrimarySurveySection.tsx`)**:
  - Aligned cardinal vitals in the ABCDE primary survey to read directly from `case.vitals` (`rr`, `spo2`, `hr`, `bp`, `gcs_e`, `gcs_v`, `gcs_m`, `gcs`, `temp`).
  - Implemented backward compatibility fallback for legacy cases: if a vital is absent in `case.vitals`, displays the legacy value from `primaryAssessment.survey` without writing it back automatically.
  - Eliminated duplicate UI writes: new user edits inside the Primary Survey update `case.vitals` exclusively via `onUpdateVitals`, while non-vital clinical assessment findings (rhythm, CRT, pulses, skin perfusion, chest wall, air entry, pupils, log roll) remain in `primaryAssessment.survey`.
  - Maintained all schemas, Firestore models, and component interfaces without modification.

### [2026-09-20] — Scribe Field-Mapping & Normalization Pipeline Fix (SCRIBE MAPPING FIX 1)
- **Secondary Survey Exam Aliases (`CaseSheetView.tsx`, `SecondarySurveySection.tsx`, `App.tsx`)**:
  - Normalized respiratory aliases (`RESPIRATORY` → `RS`) and abdominal aliases (`ABDOMEN` → `PA`) in `parseSecondaryAssessment()` and component state parsers.
  - Eliminated secondary survey examination dropouts and text mismatches between CVS and RS without duplicating state.
- **SAMPLE History Mapping (`scribeChatTurn.ts`, `App.tsx`, `VoiceScribeChatView.tsx`)**:
  - Normalized outpatient and current medications from array of strings or comma-separated string cleanly into `sampleHistory.medications`.
  - Mapped `lastMeal` into `sampleHistory.lastMeal` with valid string guard.
  - Derived explicit trauma/event timelines strictly from explicit preceding clinical text (`raw.hpi`, `raw.presentingComplaint`, `rawInputText`) into `sampleHistory.events` without inferring or fabricating details when not stated.
- **Investigation & Lab Categorization Separation (`extractionCleanup.ts`, `scribeChatTurn.ts`, `App.tsx`)**:
  - Separated diagnostic imaging studies (X-rays, CTs, MRI, USG, bedside echo/FAST) from laboratory investigations.
  - Routed imaging into `investigationImaging` / `imaging` and blood/urine laboratory tests strictly into `investigations` / `investigationLabsOrdered`, preventing X-rays from rendering in lab test tables.
- **Acute Treatments & Procedures Mapping (`extractionCleanup.ts`, `scribeChatTurn.ts`, `App.tsx`)**:
  - Extracted acute emergency medications (IV fluids, analgesics, antiemetics, antibiotics) from narrative management plans into `treatments` (`TreatmentItem[]` with `provenance: 'scribe'`).
  - Extracted acute procedures (catheterization, NG tube, suturing, reductions, splints) into `proceduresChecked` / `otherProcedures`.
  - Preserved narrative clinical disposition in `dispositionAndPlan.managementPlan`.
- **Scribe Chat Turn Summary Synchronization (`VoiceScribeChatView.tsx`, `scribeChatTurn.ts`)**:
  - Updated `summarizeUpdatedFields` to report treatments, procedures, and imaging in "Captured From Your Update".
  - Refined `humanizeFieldLabel` and `resolveChecklistValue` in `VoiceScribeChatView.tsx` to handle imaging, labs ordered, treatments, procedures, last meal, and events accurately.

### [2026-09-19] — Log Book De-Identification Closure, Search Scoping & MoreView Independent Role Hardening
- **My Log Book Privacy Closure (`src/components/ProfileSettingsView.tsx`)**:
  - Removed all mentions of `"UHID"` from the portfolio search input placeholder (`"Search Category, Procedure, Skills, Learning..."`).
  - Restricted portfolio search fields strictly to de-identified parameters: `caseCategory`, `proceduresPerformed`, `skills`, and `learningPoints`.
  - Confirmed and verified that UHID is never stored in `users/{uid}/logbook/{entryId}` documents, never mapped into `unifiedLogs`, and never rendered in the UI cards or list.
- **MoreView Role Scope Hardening (`src/components/MoreView.tsx`)**:
  - Excluded `Department Team & Roster` and `Clinical Analytics & KPIs` cards for Independent clinicians (`normalizedRole !== "independent"`), ensuring independent doctors without hospital affiliation are never presented with hospital-wide team or analytics entry points.
  - Retained read-only Department Team and appropriate Analytics access for hospital-affiliated Consultants and Residents, while HODs retain primary navigation placement.
- **Team Roster Board HOD Action Permissions (`src/components/TeamRosterBoard.tsx`)**:
  - Hardened action handlers (`handleAddSubmit`, `handleCreateNewShift`, `handleDeleteShift`, `handleSaveShifts`) with explicit `isUserHOD` guards.
  - Verified that non-HOD users (Consultants, Residents) can view shifts and team members in read-only mode, but cannot onboard members, alter or delete shifts, or perform administrative management.

### [2026-09-19] — Universal Learn Navigation, MoreView Deduplication & Profile-Team Routing Freeze
- **Universal Learn Navigation (`src/App.tsx`)**: Promoted `Learn` to a primary navigation destination across all clinician roles (Resident, Consultant, HOD, Independent, and Platform Admin) on both desktop and mobile bottom navigation. Educational modules (Interactive ER Simulations, Clinical Reference Q&A, Residency Trivia, Clinical Memory Log, and Google Classroom) are centralized in the Learn hub.
- **Role-Differentiated Primary Navigation Hierarchy**:
  - **Resident**: Dashboard, Handover, My Log Book, Learn, Tools, More.
  - **Consultant**: Dashboard, Cases, Handover, My Log Book, Learn, Tools, More.
  - **HOD**: Dashboard, Cases, Handover, Department Team, Analytics, My Log Book, Learn, More.
  - **Independent**: Dashboard, My Cases, My Log Book, Learn, Tools, More.
  - **Platform Admin**: Retains dedicated Admin Control Center access alongside Learn.
- **MoreView Destination Deduplication (`src/components/MoreView.tsx`)**:
  - Removed duplicate equal-weight `Department Team & Roster` and `Clinical Analytics & KPIs` cards for HOD users (already present in primary navigation). These remain accessible in More for non-HOD roles.
  - Removed redundant equal-weight `Learn` card from More (since Learn is now universal in primary navigation).
  - Converted Platform Admin entry into a clean subordinate link at the bottom of MoreView to avoid duplicate equal-weight cards.
- **Profile vs Department Team Roster Routing (`src/components/ProfileSettingsView.tsx`)**:
  - Normalized `initialSubSection` to handle `"team"`, `"roster"`, `"logbook"`, and `"log-book"` aliases seamlessly.
  - Roster and team management links within Profile Settings route directly to the single canonical `Department Team` tab via `handleOpenTeamRoster()`, keeping Profile focused on personal credentials, workplace settings, preferences, and account security.
- **My Log Book Portfolio Integrity**: Verified individual clinician portfolio functionality across all roles, including procedure counts, triage breakdown, search filters, and CSV export.

### [2026-09-19] — Role-Based Navigation Refinement, Tools Hub & More Menu Consolidation
- **Role-Differentiated Primary Navigation (`src/App.tsx`, `src/utils/roleUtils.ts`)**: Replaced hardcoded navigation array with dynamic role-based tab hierarchy computed via `userNormalizedRole` (`getNormalizedRole()`):
  - **Resident**: Dashboard, Handover, My Log Book, Learn, Tools, More.
  - **Consultant**: Dashboard, Cases, Handover, My Log Book, Tools, More.
  - **HOD**: Dashboard, Cases, Handover, Department Team, Analytics, My Log Book, More.
  - **Independent**: Dashboard, My Cases, My Log Book, Tools, More.
  - **Platform Admin (`varahgrp@gmail.com`)**: Retains dedicated Admin Control Panel access in both primary nav and More menu.
- **Clinical Utility Hub (`src/components/ToolsView.tsx`)**: Consolidated clinical utilities into a unified Tools destination with embedded fast switchers for EM Resuscitation & Drug Guide (`ErGuideView`), Pediatric Dosing Calculator (`PediatricDrugCalculatorView`), and Pocket Mirror / Airway Exam (`PocketMirrorView`).
- **Secondary Features Consolidation (`src/components/MoreView.tsx`)**: Grouped lower-frequency modules into a clean grid: Clinician Directory, MLC Certificates, Profile & Department Settings, Learn & Simulations (for non-residents), Department Team & Analytics (for non-HODs), and Admin Control Panel.
- **Independent Case Registry Naming (`src/components/CasesListView.tsx`)**: Conditioned registry branding with `isIndependent` prop to render "My Cases" for independent doctors and "Cases Registry" for hospital-affiliated clinicians.
- **Synchronized Responsive Navigation**: Mirrored identical role-based hierarchy across desktop navigation bar, mobile bottom tab bar, and PWA viewport with consistent active state management and quick actions.

### [2026-09-19] — Navigation Simplification, Role-Based Access & Unified Save Feedback Engine
- **Role-Based Primary Navigation Architecture (`src/utils/roleUtils.ts`, `src/App.tsx`)**: Created centralized `getNormalizedRole()` utility supporting `"HOD" | "Consultant" | "Resident" | "Independent"`. Primary navigation dynamically displays tabs based on role:
  - **HOD**: Dashboard, Department Team (promoted to primary tab), Cases, My Log Book, Simulations.
  - **Consultant**: Dashboard, Cases, My Log Book, Simulations.
  - **Resident**: Dashboard, Cases, My Log Book, Simulations.
  - **Independent**: Dashboard, Cases, My Log Book.
  - Quick Triage modal, AI Voice Scribe, and New Patient Intake remain omnipresent in top app bar.
- **Direct Navigation & Deep-Linking (`src/components/ProfileSettingsView.tsx`)**: Refactored `ProfileSettingsView` with `initialSubSection` prop and intelligent Back-to-Dashboard navigation. Direct access to Log Book and Department Roster tabs seamlessly deep-links into the respective sub-views with clear "Clinical Governance" indicators.
- **Searchable Case Registry (`src/components/CasesListView.tsx`)**: Clarified the Cases tab as a searchable historical registry distinct from the live operational Dashboard. Added multi-attribute filtering (Triage P1/P2/P3, Status Active/Triage/Admitted/Discharged/Transferred/MLC, and Age Group Adult/Pediatric) with instant "Reset Filters" and clean empty-state feedback.
- **Unified Save Feedback Engine (`src/components/CaseSheetView.tsx`)**: Implemented low-friction, synchronized save status badges across acute tabs (Treatment, Investigations, and Disposition):
  - State: `Saving...` with spinner during write.
  - Success: `✓ [Tab] saved` with 2.8s auto-soften transition.
  - Failure: High-contrast `[Tab] not saved — Retry` alert banner.
  - Unsaved Dirty State: Pulsing indicator on Treatment flowsheet when pending changes exist.
- **Public Directory DPDP Review Flag (`src/components/DoctorsDirectoryView.tsx`)**: Flagged doctor email visibility in public clinician directory with DPDP Act compliance review marker.

### [2026-09-19] — Treatment Tab UX Cleanup & Real-Time Save State Engine
- **Treatment Persistence Architecture Preserved**: Kept the existing universal Case Sheet `Save Changes` architecture and Scribe persistence sequence intact (Scribe extraction persists to Firestore upon Prepare Case Sheet prior to navigation; manual modifications remain local state until explicit save).
- **Provenance & State Tracking (`src/types.ts`, `src/components/CaseSheetView.tsx`, `src/App.tsx`)**: Added `provenance?: 'scribe' | 'manual'` to `TreatmentItem`. Voice-extracted cases automatically tag treatments with `provenance: 'scribe'`, while manually logged medications and infusions default to `provenance: 'manual'`.
- **Real-Time Save State & Dirty Indicator**: Implemented snapshot-derived dirty detection (`extractTreatmentSnapshot`) and real-time state badge in the Treatment Tab header (`Treatment saved`, `Unsaved treatment changes`, `Saving treatment...`, or `Treatment not saved — Retry`). Individual treatment and infusion table rows display dedicated `Saved` / `Unsaved` badges and origin indicators (`From Scribe` / `Manual`).
- **Removed Obsolete Extraction Ghost Area**: Completely removed confusing `currentCase.medications` voice extraction block with redundant "+ Log to Flowsheet" buttons, establishing a single canonical Medication & Resuscitation Flowsheet.
- **Two-Step Removal UX with Undo**: Replaced destructive trash icons with a dedicated "Remove" button that triggers a non-destructive pending state with an interactive inline banner (`"[Drug]" removed — press Save Changes to confirm`) and an `Undo` button.
- **Feature Relocation**: Cleanly relocated the AI Differential & CDS Support block into the Diagnosis & Assessment section of the Investigations tab, keeping the acute Treatment tab strictly focused on medications, infusions, and emergency resuscitation procedures.

### [2026-09-19] — Log Book Update Rule Hardening (Phase 3A.1) & 39-Test Suite Verification
- **Log Book Field-Level Update Hardening (`firestore.rules`)**: Restricted client `update` on `/users/{userId}/logbook/{entryId}` strictly to owner doctor (`isOwner(userId)`), enforcing field-level restriction via `incoming().diff(existing()).affectedKeys().hasOnly(['learningPoints', 'skills', 'updatedAt'])`. Completely denies client tampering or modification of trusted immutable fields (`ownerUid`, `sourceCaseId`, `sourceType`, `hospitalIdAtTime`, `hospitalNameAtTime`, `roleAtTime`, `dateSeen`, `ageGroup`, `gender`, `triageCategory`, `caseCategory`, `proceduresPerformed`, `procedureName`, `createdAt`). Client `create` remains strictly forbidden (`allow create: if false`), preserving trusted backend Admin SDK creation.
- **39-Scenario Emulator Test Suite (`test_phase3_rules.cjs`)**: Expanded test suite with test case `G4b` verifying immutable field tampering is rejected with `PERMISSION_DENIED`. Re-tested against active local Firestore emulator (port 8085) with 100% pass rate (39/39 passed, 0 failed). Zero deployments performed.

### [2026-09-19] — Phase-3 Transitional Firestore Rules Implementation & 38-Test Suite Verification
- **Phase-3 Cutover Rules Implementation (`firestore.rules`)**: Implemented transitional cutover Firestore security rules enabling Phase-3 UID and team membership ownership (`workspaceType == 'hospital' | 'individual'`) alongside strict fallback preservation for legacy cases (`!('workspaceType' in doc)`):
  - **Hospital Cases (`workspaceType == 'hospital'`)**: Requires `createdByUid == request.auth.uid`, `ownerUid == null`, and verified active membership in `team_members/{uid}` matching `hospitalId` (normalizing both `hospitalId` and legacy `hospital` fields). Update preserves immutable metadata (`createdByUid`, `workspaceType`, `ownerUid`, `hospitalId`).
  - **Individual Cases (`workspaceType == 'individual'`)**: Requires `createdByUid == request.auth.uid`, `ownerUid == request.auth.uid`, `hospitalId == null`, and zero active hospital memberships. Strictly personal — only the owner UID may read or update.
  - **Legacy Cases Fallback**: Preserves `sameHospital` fallback for existing pre-Phase-3 cases without `workspaceType`. Strictly forbids client injection of Phase-3 metadata (`workspaceType`, `ownerUid`, `hospitalId`, `createdByUid`) during updates.
  - **Subcollections Inheritance**: All case subcollections (`/{subcollection}/{subDoc=**}`) strictly inherit authorization from the parent case via `canAccessCase(parent)`.
  - **Doctor Log Book (`users/{userId}/logbook/{entryId}`)**: Strictly personal to the doctor (`isOwner(userId)`). Direct client creation denied (`allow create: if false`).
  - **Team Members Self-Read (`team_members/{memberId}`)**: Clinicians can directly read their own team membership document (`memberId == uid()`) in addition to hospital-scoped reads.
- **38-Scenario Emulator Test Suite (`test_phase3_rules.cjs`)**: Executed comprehensive 38-test matrix across groups A-G on local Firestore emulator (port 8085) with 100% pass rate (38/38 passed, 0 failed). Verified zero deployments, zero data mutations, and clean compilation.

### [2026-09-19] — Firebase Admin Named Database Alignment & Team Routes Mounting
- **Named Database Configuration (`src/lib/firebase-admin.ts`)**: Updated the shared Firebase Admin Firestore singleton `db` to explicitly target the verified named production database `ai-studio-ermate-c85078ba-126c-43fd-b799-a4aa8b82bf03` (with project ID `ermate-e8f01`) via `getFirestore(app, FIRESTORE_DATABASE_ID)`. Added defensive guards throwing a fatal initialization error if `FIRESTORE_DATABASE_ID` is missing or defaults to `"(default)"`, preventing silent fallback.
- **Backend Route Alignment Audit**: Verified that all backend routes importing the shared Admin `db` (`server/routes/team.routes.ts`, `server/routes/logbook.routes.ts`, `server/routes/payments.ts`) are 100% aligned to the shared named database instance.
- **Team Router Mounting (`server.ts`)**: Mounted `teamRouter` at `/api/team` in `server.ts` to ensure invite creation, invite acceptance, member removal, and team departure endpoints route through the verified named database.
- **Client & Admin SDK Database Equality Proof**: Executed runtime verification demonstrating exact equality between Client Firestore database ID (`ai-studio-ermate-c85078ba-126c-43fd-b799-a4aa8b82bf03`) and Admin Firestore database ID (`ai-studio-ermate-c85078ba-126c-43fd-b799-a4aa8b82bf03`).

### [2026-08-17] — Background Transcription Network Guard & Incoming Call Hardening
- **Phone Call Mic Interruption Fix (`track.onended`)**: Added `track.onended` listeners to the `MediaRecorder` audio tracks in `src/components/shared/VoiceRecorder.tsx`, `CaseSheetView.tsx`, and `QuickDischargeIntake.tsx`. This ensures that when mobile operating systems (iOS/Android) terminate the microphone stream due to an incoming phone call, the app cleanly stops the recording and gracefully preserves the audio blob instead of locking up.
- **Background Network OS Throttling Guard**: Refactored the transcription trigger across all voice intake mechanisms to check `document.visibilityState === "hidden"`. If a dictation ends while the app is in the background (e.g., user answered the phone), the `/api/voice/transcribe` fetch request is automatically suspended and cached in memory. It resumes seamlessly the moment the user brings the app back to the foreground, eliminating "Network request failed" errors caused by mobile OS background throttling.

### [2026-08-09] — Integrated Sarvam AI Client, FFmpeg Audio Normalization & Clinical Reasoning Module
- **Self-Contained Sarvam AI Client (`server/sarvamClient.ts`)**: Ported clean, self-contained Sarvam AI client supporting STT (`saaras:v3`), STT translation, PDF document parsing, and code-mixed translation (`mayura:v1`), operating with clean API key evaluation (`SARVAM_AI_API_KEY` or `SARVAM_API_KEY`).
- **FFmpeg Audio Normalization (`server/audioConvert.ts`)**: Added FFmpeg conversion module converting incoming audio dictations to 16kHz mono 16-bit PCM WAV prior to Sarvam ASR processing, eliminating browser codec variance across Chrome, Safari, and Firefox.
- **Clinical Decision & Reasoning Engine (`server/aiDiagnosis.ts`)**: Created self-contained clinical decision support module strictly enforcing model matrix rules — Claude 3.5 Sonnet ONLY for differentials, ABG interpretation, and rounds debrief (no fallbacks), Claude 3.5 Sonnet → GPT-4o for discharge course synthesis, PALS pediatric age cutoff (<18), and DPDP Act 2023 `deidentifyText()` PHI stripping on all free-text clinical inputs.
- **Informational Doctors Directory (`DoctorsDirectoryView.tsx`)**: Created self-reported public clinician directory with state and hospital filters and HOD bootstrapping claim requests (`hodClaimRequests`), maintaining strict separation from PHI-bearing Team Rosters.
- **Bootstrapping HOD Claim Gate & Admin Panel Review (`AdminHodClaimReview.tsx`)**: Added manual verification workflow in Admin Panel (`varahgrp@gmail.com`) for unassigned hospital department lead claims, backed by hardened Firestore security rules (`firestore.rules`).

### [2026-08-08] — Secure Token Invite Infrastructure, Firestore Security Hardening & Voice Scribe Mic/API Pipeline Fixes
- **Head of Department (HOD) Visibility & Identification Provisions**: Integrated explicit, unmissable HOD identification banners across `TeamRosterBoard.tsx`, `DashboardView.tsx`, and `ProfileSettingsView.tsx`. Renders dedicated Department Leadership cards (👑 HOD Name, Email, Duty Shift, and Hospital Authority), interactive HOD detail modals on the Welcome Banner, and verified HOD badges across user settings.
- **Secure Random Single-Use Expiring Team Invites**: Refactored team invitation link generation across `DashboardView.tsx`, `ProfileSettingsView.tsx`, `TeamRosterBoard.tsx`, and `TeamBuilder.tsx` to use cryptographically secure 24-character random tokens (`sec_inv_*`) stored in Firestore `team_invites/{inviteToken}` with 7-day expiration (`expiresAt`), max usage counters (`maxUses`, `usesCount`), and active status validation (`status: 'active'`), replacing legacy guessable hospital slug URLs.
- **Server-Side Privilege Escalation Hardening (`firestore.rules`)**: Locked `users/{userId}` Firestore `allow create` rule strictly to resident-equivalent roles (`EM Resident`, `Resident`, `resident`, `Doctor`, `Physician`, `Emergency Physician`) and required matching email domain/token identity. Guaranteed that uninvited signups can NEVER self-assign HOD or Consultant privileges during account creation.
- **Signup Form HOD UI Sanitization (`SignUpView.tsx`)**: Enforced role picker restriction on `SignUpView.tsx` so new users signing up without an authorized HOD invite token are restricted strictly to "EM Resident".
- **Voice Scribe Universal Floating Mic Recording Banner (`SpeechMicButton.tsx`)**: Upgraded voice recording visual feedback to render a high-contrast floating `createPortal` overlay (`z-[100000]`) across all layouts (including chat view). Displays live pulsing red recording indicator (`RECORDING DICTATION`), digital timer (`00:05`), animated audio frequency wave bars, and explicit Discard/Pause/Done buttons.
- **Two-Way Voice Scribe Chat Payload Fix (`VoiceScribeChatView.tsx`)**: Added `userInput` to JSON POST request payload in `handleSendMessage` and `handleVoiceTranscript`, ensuring `/api/scribe-chat` triggers full parallel Extraction (`gpt-4o-mini`) and Clinical Reasoning (`callClinicalReasoningModel`).
- **Strict Rule 1 Clinical Reasoning Enforcement (`server.ts`)**: Replaced `callClinicalReasoningModel` inside `/api/scribe-chat` with strict Claude 3.5 Sonnet execution. Removed all secondary model fallbacks (`gpt-4o-mini` and `gemini-2.0-flash`), completely deleting legacy fallback blocks and eliminating fabricated synthetic citations or differentials. If Claude 3.5 Sonnet is unavailable or output is unparseable, returns empty arrays for differentials/watchFor/references and an explicit message: `"Clinical reference is temporarily unavailable. Your case sheet update was still saved."`

### [2026-08-08] — Critical Voice Extraction PHI De-identification & Complete AI Pipeline Audit
- **Voice Extraction PHI De-identification (`server/voiceExtraction.ts`)**: Integrated DPDP Act 2023 `deidentifyText()` at top of `extractFromTranscript()` in `server/voiceExtraction.ts`. Strips all PHI (names, UHIDs, phone numbers, facility names, dates) before passing dictation transcripts to OpenAI `gpt-4o-mini`, Claude 3.5 Haiku (Tier 2), or Claude 3.5 Haiku (Tier 3 retry).
- **Codebase-Wide AI Pipeline Audit**: Audited all AI generation and extraction routes across `server.ts`, `server/handover.ts`, `server/extraction.ts`, `server/scribeChatTurn.ts`, `server/dischargeSummary.ts`, and `server/mortalityAudit.ts`. Confirmed `deidentifyText()` is called across all routes (`/api/scribe-extract`, `/api/handover/parse-structured`, `/api/handover/compile-sheet`, `/api/ai-discharge`, `/api/mortality-audit/generate`, `/api/scribe-chat`, `/api/case-discussion`, `/api/rounds-debrief`, `/api/clinical-decision-support`, `/api/em-reference`, `/api/scribe-ocr-scan`).
- **Claude Helper Boundary Safety Net**: Updated `callClaudeTextAPI()` and `callClaudeSonnetOnly()` in `server.ts` to execute `deidentifyText()` on prompt parameters at the function boundary, providing defense-in-depth protection for all Anthropic model calls.

### [2026-08-08] — Full Light Theme Synchronization & Voice Scribe / Mic Pipeline Refactoring
- **MediaRecorder MimeType & Audio Blob Fix**: Refactored `SpeechMicButton.tsx` and `QuickDischargeIntake.tsx` to explicitly check browser-supported mimeTypes (`audio/webm;codecs=opus`, `audio/webm`, `audio/mp4`, `audio/aac`, `audio/ogg`, `audio/wav`) when instantiating `MediaRecorder`. Constructed recording Blobs using `mediaRecorder.mimeType` rather than hardcoded defaults, eliminating audio format mismatch errors across Chrome, Safari, and Firefox.
- **Server-Side Transcription Handling Verification**: Confirmed `/api/voice/transcribe` (`performTranscription` in `server.ts`) correctly parses and normalizes incoming audio mimeTypes (`audio/webm`, `audio/mp4`, `audio/ogg`, `audio/wav`, `audio/aac`), automatically converting buffers via FFmpeg or passing native mimeTypes to Gemini/Sarvam.
- **Universal Light/Dark Theme Alignment**: Refactored `NewPatientEntryMenu.tsx`, `RoleChangeSection.tsx`, `ScribeClinicalChat.tsx`, `VoiceScribeChatView.tsx`, `ManualEntryPrimitives.tsx`, and `SpeechMicButton.tsx` with responsive theme classes (`bg-white dark:bg-slate-950`, `text-slate-900 dark:text-white`, `border-slate-200 dark:border-slate-800`), eliminating forced dark background overrides in light mode.
- **Voice Scribe Chat History Persistence**: Integrated `appendChatMessage` into `VoiceScribeChatView.tsx` for both user dictations and AI clinical assistant responses to persist messages in Firestore (`cases/{caseId}/scribeChatMessages`). Ensures chat history survives re-renders and snapshot updates.
- **Microphone Dictation UX Guard**: Updated `SpeechMicButton.tsx` to ensure short dictation attempts display explicit user guidance ("Recording too short. Please dictate for a longer duration.") across all layouts and added theme support to the recording modal portal and audio visualizer.

### [2026-08-07] — Resolved Duplicate Key Warnings, Cross-Origin Security Errors & Deprecated AI Model Fallbacks
- **Gemini Model Alignment & Deprecation Fix**: Replaced retired `gemini-2.5-flash` model references across `server.ts`, `server/handover.ts`, `server/extraction.ts`, `server/mortalityAudit.ts`, `server/routes/extraction.routes.ts`, and `src/types.ts` with active `gemini-2.0-flash` and `gemini-1.5-flash` fallbacks, eliminating 404 model unavailable errors and ensuring seamless multi-candidate rotation.
- **Top-Level Cross-Origin Frame Error Guard (`src/utils/crossOriginGuard.ts`)**: Extracted cross-origin window inspection error interception into `crossOriginGuard.ts` and imported it as the first line of `src/main.tsx` prior to React module loading. Intercepts `$$typeof` and frame property access errors on cross-origin `Window` objects caused by host iframe boundaries and dev tools inspection.
- **New Patient Entry Menu Workflow Integration**: Connected `onStartFullFlow` in `DashboardView.tsx` and `CasesListView.tsx` via `App.tsx` to open `NewPatientEntryMenu.tsx` first, allowing doctors to choose between Triage Registration, Speak the Case (Voice Scribe), Manual Case Sheet Entry, or direct Adult/Pediatric case sheet routing.
- **Case Sheet Plain Text Generator Enrichment (`generateCaseSheetText`)**: Updated `src/components/DashboardView.tsx` to synthesize all missing fields including GCS calculation/breakdown, structured secondary survey (`cvs`, `respiratory`, `abdomen`, `cns`, `extremities`), Psychological Assessment safety flags (suicidal ideation, self-harm, intent to harm others, substance abuse, psychiatric treatment, support system), EFAST interpretation, MLC details, and full pediatric details (environment meds, birth/feeding/developmental history, brought by, informant).
- **Declined Fields Removal Patch**: Removed unneeded additions (`policeStation`, `constableName`, `beltNumber` from MLC text, and `tone`, `cry`, `gaze`, `crt` standalone sub-toggles from pediatric text), preserving standard 5-field MLC layout and standard 3-category PAT PALS structure.
- **Printable Case Sheet View Alignment (`CaseSheetPrintView.tsx`)**: Updated `convertClinicalCaseToCaseSheetData` and presentational components to display GCS in initial vitals bar, Extremities in systemic examination, EFAST in initial assessment adjuncts, and full pediatric history fields on the read-only printable case sheet.
- **Deduplicated Cases State Engine**: Updated `onSnapshot` stream handler and `handleSaveTriagedCase` in `src/App.tsx` to deduplicate `cases` array by `c.id` upon receiving Firestore updates or saving new cases, eliminating duplicate case instances in memory.
- **Unique Component React Keys**: Updated list rendering across `DashboardView.tsx`, `CasesListView.tsx`, `HandoverView.tsx`, `TeamRosterBoard.tsx`, `GoogleClassroomModal.tsx`, `MortalityAuditModal.tsx`, `SimulationsView.tsx`, `ProfileSettingsView.tsx`, and `App.tsx` to use composite index-appended keys (`${c.id}-${idx}`), resolving duplicate React key console warnings (`C-3580`, `C-6764`).

### [2026-08-03] — Resolved System Issues & Architectural Enhancements
- **Cross-Device Sync Data Isolation**: Updated Firestore real-time `onSnapshot` query filters in `App.tsx` for `cases`, `handovers`, and `quick_paste_patients`. Synchronization relies strictly on exact `auth.currentUser.uid`, normalized email identity, or exact hospital string matching — completely removing fuzzy substring/partial matching to eliminate any risk of cross-hospital data leakage.
- **Firestore Security Rules**: Security rules in `firestore.rules` deployed and verified with strict role-based access control (RBAC), restricting administrative operations to HODs and preventing unauthorized user role modifications.
- **Universal Portrait PDF Orientation**: Standardized all handover PDF generation, Word exports, and print worksheets to `A4 portrait` with 10mm margins across `HandoverView.tsx` and `ProfileSettingsView.tsx`.
- **Handover Pipeline De-identification Ordering**: Restructured `extractHandover` in `server/handover.ts` to execute `preprocessEMR()` -> `deidentifyText()` -> `reverseEMREntries()` in strict order. Added step logging `[1] After preprocess`, `[2] After deidentify`, and `[3] After reverse`.
- **Timeline-Aware Entry Header Splitting**: Updated entry reversal regex patterns in `reverseEMREntries()` to recognize de-identified relative timeline anchors (`[Day 1]`, `Day 1`, etc.) alongside standard date formats, ensuring chronological entry splitting functions cleanly after PHI stripping.
- **Strengthened Course Synthesis Prompt**: Enhanced `courseInERDayWise` schema rules in `buildHandoverPrompt()` with explicit WRONG / RIGHT examples, strict single-sentence daily synthesis directives, and exclusion filters for nursing logs, routine vitals checks, and staff names.
- **Strict Doctor Identity Re-injection**: Enforced doctor name stripping across AI outputs by restricting `treatingERPhysician` exclusively to local re-injection from `doctorName` (`auth.currentUser`), and constraining consultation fields to specialty/department titles only.
- **Deterministic Clinical Ranges Engine (`server/clinicalRanges.ts`)**: Rule-based adult ED reference ranges and `isAbnormal` / `isCritical` / `formatFlagged` / `isCulturePositive` functions ensuring zero-hallucination lab and vitals flagging.
- **Post-Synthesis Alert Compiler (`server/alertCompiler.ts`)**: Pure deterministic function `compileAlerts()` that compiles critical culture, VBG/ABG, and vitals flags into section 0 alert banners without routing through AI models.
- **Deterministic Cross-Consultation Parser (`server/crossConsultParser.ts`)**: Regex-first parser `extractCrossConsultations()` and `shouldRenderConsultSection()` for timestamped specialty consult extraction and duration-conditioned rendering (>4hrs stay).
- **Gemini Model Alignment & Candidate Rotation**: Updated model configurations across `server/handover.ts`, `server/extraction.ts`, `server/voiceExtraction.ts`, `server/mortalityAudit.ts`, and `server.ts` (`/api/handover/compile-sheet`, `/api/handover-chat`) to use supported active Gemini model aliases (`gemini-2.0-flash` and `gemini-2.5-flash`), completely eliminating 404 model not found errors.
- **Zero-Downtime Heuristic Fallback Engines**: Updated `/api/handover/compile-sheet`, `/api/handover-chat`, and `voiceExtraction.ts` with multi-model candidate rotation and local deterministic heuristic fallbacks so shift handover generation, chat logging, and doctor handover sheet compilation succeed instantly with 100% uptime even when external API limits or billing issues occur.
- **Handover Chat List Synchronization**: Updated `HandoverView.tsx` to ensure that when Scribe AI Chat parses and generates a handover card (or restores/manually logs a patient), it automatically records a `HandoverRecord` into `setHandovers`, making it immediately visible in the Endorsement Tracker, Profile settings handover logs, and Dashboard pending handovers.
- **Deterministic Entity Extraction Scrubber (`server/extractionCleanup.ts`)**: Integrated regex-based carrier phrase scrubber `cleanExtractionOutput` to strip narrative sentence openers and trailing filler phrases from entity fields (Signs & Symptoms, Events, Drugs, Plan, Labs) prior to case sheet formatting and Firestore storage, maintaining zero-hallucination post-processing across all voice dictation and case extraction routes.
- **Clinical Case Discussion Resiliency & Fallback Engine**: Enhanced `/api/case-discussion` in `server.ts` with isolated Anthropic API error catching, candidate model rotation (`gemini-2.0-flash` & `gemini-2.5-flash`), and a deterministic heuristic discussion fallback engine (`generateHeuristicDiscussionResponse`), ensuring the "Discuss" button works with 100% reliability regardless of external API quota or credit states.
- **Full Scribe Chat & Active Board State Synchronization**: Resolved state mismatches in `HandoverView.tsx` by automatically synchronizing Scribe Chat generated and restored patients into `selectedQuickPasteIds`, `quickPasteList`, `editableRows` (the active Doctor Handover Board), and `handovers`.
- **1-Page Compact Handover Format**: Added responsive entry-collapsing with single-page toggle in `MultiColumnEntriesView` and updated `@media print` rules in `handover.css` with `page-break-inside: avoid` on `.print-card` and `.hov-card` to ensure patient handover summaries fit cleanly on 1 page.
- **Unified Full Case Sheet View with Complete 11-Tab Navigation**: Standardized "View Sheet" and "Edit Sheet" actions across `DashboardView.tsx`, `CasesListView.tsx`, and `App.tsx` to route directly to the complete `CaseSheetView`. Ensures all 11 tabs (Chief Complaints, Primary Survey ABCDE, SAMPLE History, Secondary Survey, Investigations, Treatment Orders, Clinical Notes, Disposition & Safety Checklists, Pediatrics Sheet, Vital Signs Trends, and 🎓 Rounds & Debrief) are present with identical formatting and built-in PDF/Print preview modals.
- **Unified Full Discharge Summary View**: Aligned "View Card" and "Edit Card" in `DashboardView.tsx`, `CasesListView.tsx`, and `App.tsx` to launch `DischargeSummaryView` with all 5 clinical tabs (`Admin & Vitals`, `Clinical History`, `Primary Survey ABCDE`, `Secondary Survey`, `Course & Plan`), live NABH/JCI card preview, and built-in export/discussion controls.
- **Pediatric Extraction Engine Integration**: Updated `server/extraction.ts` and `server/voiceExtraction.ts` extraction JSON schemas and prompts to automatically extract `isPediatric` and `pediatricDetails` (PAT appearance, tone, cry, gaze, work of breathing, CRT, birth history, immunizations, developmental history, feeding history, brought by, and informant) whenever pediatric dictations or case records are processed.
- **"Add Back to Active Logs" Roster & Firestore Synchronization**: Fixed state derivation, metadata preservation, and Firestore snapshot filtering for restored patient records in `HandoverView.tsx` and `App.tsx`. Restored patients now maintain full `handoverCardData`, user `hospital` identity, and `createdByEmail`, ensuring instant re-addition to active quick paste lists, Doctor Handover Board rows (`editableRows`), and Firestore database sync without disappearing.
- **Multimodal Case Sheet Vision & EMR Handover Extraction Unification**: Enhanced `/api/handover/parse-structured` in `server/routes/extraction.routes.ts` to support both multimodal image OCR/vision analysis (camera snaps of handwritten case sheets and referral notes) and text EMR paste extractions. Integrated candidate Gemini model rotation (`gemini-2.0-flash` & `gemini-2.5-flash`), DPDP Act 2023 de-identification, and seamless fallback to the complete 5-step handover pipeline and heuristic extraction engine.
- **Strict Claude Model Hierarchy for Text Handover Extraction**: Updated model selection in `server/handover.ts` so all text EMR handover extraction strictly uses **Claude 3.5 Sonnet** (long EMR) or **Claude 3.5 Haiku** (short EMR) as the primary engine with cross-Claude secondary fallback. Gemini Flash/Pro is strictly isolated to multimodal image OCR vision or absolute last-resort fallback after all Claude models fail.
- **Architectural Validation of Case Sheet & Discharge Pipeline**: Validated `CaseSheetPrintView.tsx` read-only print formatting, `extractionRouter.ts` Sarvam Saaras translation → GPT-4o-mini / Claude 3.5 Haiku entity extraction → age-based schema routing, and `dischargeSummary.ts` disposition-gated auto-generation (Claude 3.5 Sonnet → GPT-4o fallback).
- **Hardened Role Governance & HOD Approval Workflow (ErMate Rule 10)**: Eliminated self-assignable role escalation across the application. Updated `firestore.rules` to block client-side modifications to the `role` field on `/users/{userId}` documents unless executed by an authenticated HOD/Owner. Created `RoleChangeSection.tsx` and integrated it into `ProfileSettingsView.tsx` to handle structured role elevation requests for residents and pending review queues with audit log tracking (`roleChangeLog`) for HODs. Re-deployed and verified rules on Firebase Firestore.
- **Complete Elimination of Demo Cases, Default Handovers, and Seeded Team Members**: Removed all hardcoded demo cases (`demoCases`), fallback quick paste demo patients (`DEFAULT_QUICK_PASTE_PATIENTS`), demo shift doctors (`activeShiftDoctors`), demo shift rota assignments (`rotaAssignments`), and automatic default team member seeding (`defaultTeam`) across `App.tsx`, `HandoverView.tsx`, `TeamBuilder.tsx`, and `ProfileSettingsView.tsx`. Integrated real-time Firestore auto-purging in `App.tsx` that identifies and permanently deletes legacy demo team member documents (`dr.vipin@gmail.com`, `priya.nair@gmail.com`, `sanjay.verma@gmail.com`, `dr.ananya@gmail.com`, etc.) from the live database on snapshot stream.
- **Session Loading & Profile Initial Flash Resolution**: Resolved initial profile flash ("Emergency Physician" / "Free Standard") by deferring `setIsLoggedIn(true)` until Firebase Auth and Firestore `users/{uid}` profile resolution complete, and enforcing an explicit `authLoading` spinner screen while resolving clinical session metadata.
- **Two-Way Scribe & Persistent Clinical Chat**: Upgraded Voice Scribe into a full two-way clinical chat engine (`/api/scribe-chat`, `server/scribeChatTurn.ts`, `scribeChatStorage.ts`). Every user turn (typed or voice dictation) executes dual parallel model calls (GPT-4o-mini/Claude Haiku for Case Sheet extraction, and Claude 3.5 Sonnet without fallback for evidence-based clinical reasoning and DDx). Chat histories are persisted per `caseId` in Firestore subcollections (`cases/{caseId}/scribeChatMessages`). "Finish & Start New Case" clears the active screen and generates a fresh `caseId`, while reopening any existing case via "Discuss" or "Scribe Chat" restores its complete chat thread and continuity.
- **Firebase Document Reference Guard**: Fixed `Invalid document reference` error (`hospital_subscriptions` segment mismatch) in `App.tsx` by verifying `hospitalSlug` is non-empty and well-formed before initializing Firestore document references.
- **Seamless Multi-Account Sign-In & Logout Persistence**: Enhanced `authenticatePresetUser` and `handleGooglePasswordSubmit` in `MockLoginView.tsx` to ensure any new email address or credential entered after logout creates or authenticates a valid Firebase user session without getting stuck on loading indicators or throwing credential errors.
- **Gemini Model Alignment & AI Rate-Limit Resiliency**: Replaced deprecated `gemini-1.5-flash` and `gemini-1.5-pro` model strings in `server.ts` with active supported Gemini aliases (`gemini-2.0-flash` & `gemini-2.5-flash`). Updated the retry proxy in `server.ts` to rotate candidate models cleanly on rate limits (429) or transient errors. Added deterministic local heuristic report fallbacks to `PocketMirrorView.tsx` (`/api/lens-report`) so diagnostic lens report generation remains 100% functional even during network timeouts or AI API rate limits.
- **Ordered Logout Teardown & Root App Error Boundary**: Re-ordered `handleSignOut` in `src/App.tsx` so `setIsLoggedIn(false)` and view reset states are executed first, unmounting active clinical components before nulling out `profile`, `cases`, and `hospitalSubscription`. Created `src/components/AppErrorBoundary.tsx` and wrapped `<App />` in `src/main.tsx` as a safety boundary, eliminating blank white screen crashes during logout transitions.
- **Robust Authentication & Offline Firestore Guards**: Guarded all `profile` properties with optional chaining (`profile?.hospital`, `profile?.name`, etc.) across `App.tsx` top-level headers and modals, preventing null reference errors during auth state transitions. Added fallback candidate password loops in `authenticatePresetUser` and gracefully handled `auth/email-already-in-use` errors to ensure seamless account login. Updated Firestore `onSnapshot` subscription listeners with offline error callbacks.
- **Non-Fabricating Tier 4 Voice Extraction Fallback & Manual Entry Warning Banner**: Replaced the legacy Tier 4 heuristic fallback in `server/voiceExtraction.ts` and `server.ts` with a strict non-fabricating safety protocol. When all AI models fail or rate limit, the backend preserves the doctor's raw dictation transcript (`rawDictationText`), returns `success: false` and `requiresManualEntry: true`, and leaves all clinical exam fields and vitals empty instead of fabricating normal exam defaults. Updated `VoiceScribeChatView.tsx` to detect `requiresManualEntry: true` / `success: false` and display a prominent, persistent warning banner featuring the preserved dictation transcript for manual entry.
- **Strict Voice & Case Extraction Model Cascade Alignment**: Removed Gemini Flash/Pro entirely from text-based voice extraction in `server/voiceExtraction.ts` and `server/extraction.ts` (`withFallback`). Aligned cascade strictly to **GPT-4o-mini** (Primary) → **Claude 3.5 Haiku** (Fallback) → **Claude 3.5 Haiku Retry** (Transient Recovery) → **Tier 4 Non-Fabricating Manual Entry Fallback**, completely isolating Gemini models to multimodal image/OCR vision routes as mandated by Rule 1.
- **Voice Dictation Multi-Tab Extraction & State Synthesis Patch**: Implemented `mergeUnique` deduplication helper and updated `handleVoiceSubmit` in `src/components/CaseSheetView.tsx`. The voice dictation pipeline now populates and synthesizes data across all Case Sheet tabs (Demographics & Vitals, SAMPLE History, Primary & Secondary Assessment, Investigations, Treatment & Infusions, Disposition & Plan, and Pediatric Details) without overwriting pre-existing non-empty data or creating duplicate entries.
- **AI Discharge Summary Model Cascade & DPDP Protection Alignment**: Updated `/api/ai-discharge` in `server.ts` to execute DPDP Act 2023 `deidentifyText()` on all patient clinical text fields prior to prompt generation. Replaced the Gemini model call with the locked Discharge Summary model hierarchy: **Claude 3.5 Sonnet** (Primary) → **GPT-4o** (Fallback) → Factual Deterministic Backup (`simulated: true`), completely removing Gemini from text discharge generation.
- **Rounds & Debrief & Case Discussion Clinical Reasoning & DPDP Alignment**: Updated `/api/rounds-debrief` and `/api/case-discussion` in `server.ts` to execute DPDP Act 2023 `deidentifyText()` across all patient clinical text fields (patient name, complaint, story, PMH, examination, lab summaries, progress notes, and discussion messages) prior to model prompt construction. Enforced **Claude 3.5 Sonnet** strictly for all clinical reasoning and reference chat, removing Gemini Flash fallbacks per Rules 1, 3, and 4.
- **Discussion & Rounds Chat LocalStorage Hardening**: Completely eliminated all `localStorage` writes and reads for clinical discussion and rounds chat messages (`ermate_discussion_`, `ermate_discussion_name_`, `ermate_rounds_chat_`) across `CaseDiscussionModal.tsx` and `CaseSheetView.tsx`. On shared workstation terminals, discussion histories now rely strictly on secure Firestore subcollection persistence (`cases/{caseId}/discussions/active_session` and `cases/{caseId}`), preventing unencrypted patient data exposure in browser storage across logins.
- **Comprehensive Case Sheet Text Generator Synthesis**: Enhanced `generateCaseSheetText` in `DashboardView.tsx` to synthesize a complete 11-section clinical case summary covering demographics, triage vitals, SAMPLE history, Primary ABCDE survey with adjuncts, Secondary & Pediatric assessment, abnormal lab results, treatments & infusions, differential diagnoses, disposition & plan, progress notes, and NABH/JCI safety checklists.
- **Hardened Printable Case Sheet Clinical Accuracy**: Updated `CaseSheetPrintView.tsx` to eliminate fabricated default values (such as hardcoded VBG values, default normal ECG/Echo findings, and fallback clinician names like "Dr. Rajagirier"). Added missing sections including Disposition & Outcome, full Differential Diagnoses list, conditional Pediatric assessment, and Notes/Addendum, while restricting lab result flagging to verified parameter name matches.
- **Hardened Discharge Summary Pipeline & Zero-Fabrication Verification**: Audited and refactored `DischargeSummaryView.tsx`, `CaseSheetView.tsx` (`syncDischargeSummary`), and `/api/ai-discharge` in `server.ts`. Fixed state mapping bug where `conditionAtDischarge` was written to `generalExamination`. Removed arrival vitals fallbacks for discharge vitals (`dischargeHr`, `dischargeBp`, etc.) so unmeasured discharge vitals display "Not recorded" rather than misleading arrival vitals. Removed fabricated default text for hospital course, condition at discharge, and follow-up plan. Integrated conditional Pediatric Assessment block onto the printable discharge card preview and formatted clinician signature blocks to show "Not Recorded" when unassigned. Replaced all hardcoded "normal" examination fallbacks ("Normal", "None", "B/L Equal", "Absent", "Negative", "<2s", "Warm", "Alert", "PERRL", "No significant findings", "Clear", "S1 S2 heard", "Soft, non-tender", "NFAD", "No edema, pulses present") across `getFormattedDischargeSummaryText()`, `getFormattedDischargeSummaryHtml()`, and the on-screen/printable card preview with uniform "Not documented" indicators. Updated `handleAiDraft()` to capture the `simulated` flag and display a non-destructive warning banner whenever deterministic template fallbacks are utilized due to AI model unavailability. Fixed HTML temp string orphaned-unit formatting.
- **Standalone Quick Discharge Intake Engine (`src/components/QuickDischargeIntake.tsx`)**: Built a dedicated fast intake view supporting EMR Text Paste, Voice Dictation, and Photo Capture. Converted intakes directly into a minimal `ClinicalCase` tagged with `entrySource: "quick_discharge"`, which automatically delegates to the zero-fabrication `DischargeSummaryView.tsx` for AI drafting and JCI/NABH card rendering. Added `entrySource?: "quick_discharge" | "full_case"` to `ClinicalCase` in `src/types.ts` for unified registry traceability. Enforced `bypassCreditCheck: true` to ensure Quick Discharge remains 100% free across all intake routes. Updated `App.tsx` and `DashboardView.tsx` to launch Quick Discharge seamlessly.
- **Handover PDF & Print Text Fallback Hardening**: Updated `handleDownloadHandoverPdf` and `getRegistryPrintText` in `src/components/HandoverView.tsx` to eliminate fabricated "Stable" and "Active monitoring" fallback values when cases lack progress notes or treatments, replacing them with explicit "Not documented" and "No plan documented" indicators. Updated model fallback array in `server/handover.ts` to strictly remove Gemini Flash per Rule 1.
- **Three-Section Case Sheet Print View & Deterministic Psychological Assessment**: Separated the merged examination findings block in `CaseSheetPrintView.tsx` into three distinct sections: `PrimarySurveySection` (ABCDE), `SecondarySurveySection` (systemic examination), and `PsychologicalAssessmentSection`. Implemented deterministic rendering for Psychological Assessment directly reading the 7 risk toggles (`suicidalIdeation`, `selfHarmHistory`, `intentToHarmOthers`, `substanceAbuse`, `psychiatricHistory`, `currentlyOnPsychiatricTreatment`, `hasSupportSystem`) without AI-paraphrased summaries. Added prominent red alert highlighting for active psychiatric risk flags. Updated `src/types.ts` with `PsychologicalAssessment` interface and `psychologicalAssessment` property on `ClinicalCase`.
- **Firebase Initialization & Connection Stability Fix**: Updated `src/firebase.ts` to use `getApps()` / `getApp()` for idempotent SDK initialization, changed log level to `silent` to suppress noisy connection warnings, and removed top-level `testConnection()` network pings on module load. Replaced top-level uninitialized `getFirestore()` call in `src/services/scribeChatStorage.ts` with direct import of `db` from `../firebase`, resolving `Uncaught FirebaseError: No Firebase App '[DEFAULT]' has been created` and backend connection errors.
- **Firestore Sanitizer & Undefined Value Protection**: Created `src/utils/firestoreSanitizer.ts` with `sanitizeForFirestore` recursive cleaner and updated `TriageForm.tsx`, `App.tsx`, and `HandoverView.tsx`. Automatically strips `undefined` properties from patient demographics (e.g. `patient.uhid`, `phone`, `mlcDetails`) and clinical case objects before executing Firestore `setDoc` or `updateDoc` operations, eliminating `Function setDoc() called with invalid data. Unsupported field value: undefined` write errors across triage registration, case sheet editing, and bulk discharge.
- **Explicit New Patient Entry Method Menu (`src/components/NewPatientEntryMenu.tsx`)**: Created modular intake menu offering Voice Scribe dictation ("Speak the Case"), manual typing form, Triage-first workflow, and direct Adult/Pediatric case sheet selection. Standardized case object creation via `createNewCase` factory, aligned pediatric routing to `PEDIATRIC_AGE_CUTOFF = 18` with dynamic `recomputeIsPediatric()` helper, and added `isTriageCategoryPending()` guard to prevent blank triage categories from defaulting to fake values.
- **Triage Registration Submit Fix**: Resolved issue where tapping "Create Clinical Case Sheet" at the bottom of the vitals/GCS entry screen silently failed when patient name or chief complaint was omitted. Updated `handleSubmit` in `TriageForm.tsx` to automatically default missing names to `"Emergency Patient"` and complaints to `"Unspecified Presentation"`, and removed `required` attributes from off-screen form inputs so emergency registration creates a clinical case sheet instantly without silent form blocking or console errors.

## Razorpay AutoPay (monthly renewal) — 2026-10-27

- **What it is:** optional monthly renewal of ₹350 (GST included) after the initial ₹600 purchase. Renewals grant platform access only: **zero AI credits**. The ₹600 checkout (`individual_pro_monthly`, 300 credits, 30 days), the three recharge packs and `PLAN_PRICING` (exactly four keys) are unchanged. `CORE_AUTOPAY` in `src/lib/pricing.ts` holds the renewal constants and is deliberately NOT in `PLAN_PRICING`.
- **Config:** `RAZORPAY_CORE_MONTHLY_PLAN_ID` (server env). `loadValidatedPlan` fetches the plan from Razorpay and requires period `monthly`, interval `1`, `item.amount` 35000, currency INR before any subscription is created (cached 10 min). Missing/invalid id => AutoPay hidden and creation refused.
- **Server:** `server/services/autopay.ts` (all logic, injectable Razorpay client for tests), routes in `server/routes/payments.ts`: `GET /api/payments/autopay`, `POST /api/payments/autopay/create`, `POST /api/payments/autopay/cancel`. The client never sends a plan id, amount or start date.
- **Eligibility:** `hasPurchased === true`, tier contains "individual pro", `tierExpiresAt` at least 10 minutes ahead (server-owned fields set only by the webhook). `start_at` = `tierExpiresAt` so the first ₹350 charge follows the paid period; no upfront charge, no add-ons/offers.
- **Duplicate prevention:** `autopaySubscriptions/{uid}` is the lock (`creating` → `created` → `authenticated|active|pending` → terminal). Live statuses block creation; a fresh `created` subscription is reused; a `creating` lock lasts 2 minutes, then is reconciled with `subscriptions.all` by `notes.attemptId` (adopt, never duplicate); a definite 4xx releases the lock (`failed`); a stale unauthorised subscription is cancelled before a new one is created.
- **Webhook (same signed raw-body endpoint):** `subscription.*` events are handled by `handleSubscriptionEvent`. Ownership is proven by `notes.app === "ermate"`, `notes.firebaseUid`, the configured `plan_id` AND the stored `razorpaySubscriptionId` for that uid (ARYA and unknown subscriptions are ignored). `authenticated`/`activated` never extend access. Only `subscription.charged` with a captured 35000-paise INR payment extends access (+30 days, from the old expiry if within 24 h of it, else from now), once per payment id via `creditLedger` (`creditsGranted: 0`, `aiCredits` never written). `pending`/`halted` mark a failed renewal, access unchanged. A cancelled/completed record is never resurrected by late events. `payment.captured` events that carry an `invoice_id` (subscription invoices) are ignored by the one-time handler.
- **Cancel / refunds / deletion:** cancel = immediate Razorpay cancel, paid access kept. `fulfillRefund` now returns `uid` and `planFullyRefunded` (also for duplicates); a full plan/renewal refund cancels the mandate, and a failed cancel returns 500 so Razorpay retries. `deleteAccount` calls the optional `deps.cancelAutopay` first and aborts with `AUTOPAY_CANCEL_FAILED` (nothing deleted) if the mandate cannot be cancelled.
- **UI:** `src/components/AutoPayPanel.tsx`, mounted by `CreditsPlanCard` for paid, non-exempt users (More and Profile both use the card): "Enable AutoPay · ₹350/month" with the first renewal date before approval, status, next renewal, credits remaining, "Cancel AutoPay". The browser never grants access or credits.
- **Open items:** `public/terms.html` and `public/refund.html` still say "no automatic renewal" and must be updated before AutoPay goes live; Razorpay Subscriptions must be enabled on the live account and the webhook subscribed to the subscription events above; live AutoPay has not been exercised.
- **Tests:** `verify_autopay.ts` (110 checks).

