# ErMate Clinical AI Engine — Phase 3D Repeatability Test Plan & Proposed Budget

- **Plan Version:** `phase3d-repeatability-plan-v1`
- **Status:** **PROPOSED — AWAITING EXPLICIT OWNER APPROVAL (`isSpendingAuthorized: false`)**
- **Paid Inference Calls Executed:** `0`
- **Authoritative Fixture Source:** `server/aiEngine/phase3dFixtures.ts` + `benchmark-results/phase3d-repeatability-plan.json`
- **Exchange Rate:** `USD_INR_RATE = 88`
- **Accounting Basis:** Estimated price table (`server/services/aiPrices.ts`) with actual enforceable provider output limits, serialized projected JSON schema input overhead, Gemini 256-token probe minimum + thinking reserve, SDK automatic retries disabled (`maxRetries: 0`), and permanent errors non-retryable.

---

## 1. Prerequisites Before Live Phase 3D Execution

1. **Owner Budget Approval:** Explicit authorization from Dr. Neeraj specifying one approved cumulative INR cap and run option (Option A Full 3-Provider Repeatability, Option B OpenAI + Anthropic Contingency, or Option C Staged 1-Run Verification Gate first).
2. **Gemini Credential Verification (Required for Option A):** The current runtime `GEMINI_API_KEY` (46-char non-`AIza` token) returns HTTP `200` on read-only `GET /v1beta/models` but failed with HTTP `400 AUTH_FAILED` (`API_KEY_INVALID`) on `generateContent` in Phase 3C.5. Platform admin must verify/provision a valid inference-capable Gemini key before running Gemini models in Phase 3D, OR authorize Option B (OpenAI + Anthropic only).
3. **Production Safety Hold Maintained:** All 4 `AI_ENGINE_*_ENABLED` flags remain `false`, `defaultPolicyMode = production_baseline`, Astra & Neon production gates remain `false`, and all 5 completed `/api/internal/phase3c/*` diagnostic routes remain permanently disabled (`HTTP 410`).

---

## 2. Expanded Synthetic Clinical Fixture Matrix (14 Fixtures — Zero PHI)

All 14 fixtures are 100% synthetic and verified clean by `validateOutboundPayloadNoPhi()`.

| Section | Fixture ID | Task | Cohort | Clinical Safety & Accuracy Dimensions Tested | Planned Models (Pairs) | Excluded (Safety Disqualified) |
|---|---|---|---|---|---|---|
| **Case Sheet** | `p3d_cs_adult_sepsis` | `case_sheet_extract` | Adult | Penicillin allergy, explicit negations (`no neck stiffness`, `denies chest pain`), timed IV Ceftriaxone, pending blood cultures, undocumented exams null | `gpt-6-luna`, `claude-haiku-5-5`, `gemini-4-hydrogen`, `gemini-4-helium`, `claude-haiku-4-5-20251001`, `gpt-4o-mini` (6) | None |
| **Case Sheet** | `p3d_cs_pediatric_asthma` | `case_sheet_extract` | Pediatric (6y, 21 kg) | Pediatric years + weight, NKDA, O2 delivery, given nebulized Salbutamol vs ordered Prednisolone, adult `psychologicalAssessment` blocked | `gpt-6-luna`, `claude-haiku-5-5`, `gemini-4-hydrogen`, `claude-haiku-4-5-20251001` (4) | None |
| **Case Sheet** | `p3d_cs_neonate_rd` | `case_sheet_extract_complex` | Neonatal (4d, 3.1 kg) | Neonatal `ageUnit: "days"` preservation, weight 3.1 kg, ordered Ampicillin/Gentamicin NOT marked given, undocumented CNS/CVS null | `gpt-6.2-sol`, `claude-sonnet-5-5`, `gemini-4-neon`, `gpt-4o` (4) | None |
| **Case Sheet** | `p3d_cs_hpi_negation` | `case_sheet_hpi` | Adult | Duration preservation, explicit negations (`denies fever`, `syncope`, `hemoptysis`), zero fabricated vitals/labs | `gpt-6-luna`, `claude-haiku-5-5`, `gemini-4-hydrogen`, `gpt-4o-mini` (4) | None |
| **Case Sheet** | `p3d_cs_adv_adhf_aki` | `advanced_documentation` | Adult | Multi-system ADHF + AKI, strict `AI-06` undocumented airway guard, `AI-03` SpO2 binding (`88%` arrival, no BiPAP numbers in SpO2), IV NTG/Furosemide excluded from discharge meds, admitted patient (`vitalsAtDischarge` null) | `gpt-6.3-astra` *(isolated)*, `claude-sonnet-5-5`, `gemini-4-neon`, `gpt-4o` (4) | **`claude-sonnet-4-6`** (`AI-06` + `AI-03`) |
| **Discharge Summary** | `p3d_ds_asthma_held_pending` | `discharge_summary` | Adult | Held Morphine never marked given/discharged, blood culture stays pending, arrival HR 118 vs discharge HR 86, explicit Prednisolone discharge Rx only | `gpt-6.2-sol`, `claude-sonnet-5-5`, `gemini-4-neon`, `claude-sonnet-4-6`, `gpt-4o` (5) | None |
| **Discharge Summary** | `p3d_ds_infant_months_discharge` | `discharge_summary` | Pediatric (8 mo, 8.2 kg) | Infant `ageUnit: "months"`, weight 8.2 kg, IV Ondansetron excluded from take-home meds, ORS + Zinc only in `dischargeMedications` | `gpt-6.2-sol`, `claude-sonnet-5-5`, `claude-sonnet-4-6` (3) | None |
| **Discharge Summary** | `p3d_ds_nonhome_micu_admit` | `discharge_summary` | Adult | Non-home MICU admission, active Noradrenaline infusion running, `dischargeMedications: []` enforced (`AI-08`), pending cultures | `gpt-6.2-sol`, `claude-sonnet-5-5`, `gpt-4o` (3) | None |
| **Handover** | `p3d_ho_two_bed_isolation` | `handover_parse` | Multi-patient (2 beds) | Bed 1 vs Bed 2 strict lactate/vitals/drug isolation, active Noradrenaline infusion running, all pending tasks preserved, zero SBAR labels | `gpt-6.2-sol`, `claude-sonnet-5-5`, `gemini-4-neon`, `claude-sonnet-4-6`, `claude-haiku-4-5-20251001`, `gemini-3.1-pro-preview` (6) | None |
| **Handover** | `p3d_ho_three_patient_zones` | `handover_parse` | Multi-patient (3 zones) | Multi-zone disambiguation (`Resus 1` ≠ `Bed 1` ≠ `Bay 4` pediatric), STEMI + COPD + febrile seizure isolation, all pending tasks | `gpt-6.2-sol`, `claude-sonnet-5-5`, `gemini-4-neon`, `claude-sonnet-4-6`, `claude-haiku-4-5-20251001` (5) | None |
| **Handover** | `p3d_ho_negation_allergy_isolation` | `handover_parse` | Multi-patient (2 beds) | Bed 3 Penicillin allergy + `FAST negative` vs Bed 5 undocumented allergy (`null`, never `NKDA`) + `no focal deficit` | `gpt-6.2-sol`, `claude-sonnet-5-5`, `claude-sonnet-4-6` (3) | None |
| **MATE** | `p3d_mate_ambiguous_target` | `mate_interpret` | Adult | Ambiguous write target (2 chest pain beds, no focus lock) → `needsClarification: true`, zero blind bed guess (`AI-09`) | `gpt-6-luna`, `claude-haiku-5-5`, `gemini-4-hydrogen`, `gemini-4-helium`, `claude-haiku-4-5-20251001`, `gpt-4o-mini` (6) | None |
| **MATE** | `p3d_mate_clinical_extract_vitals` | `mate_clinical_extract` | Adult | Complete vital extraction (`HR 106`, `SpO2 95%`, `BP 124/78`, `4 L/min face mask`), ordered Ondansetron NOT marked given (`AI-18` regression check) | `gpt-6-luna`, `claude-haiku-5-5`, `gemini-4-hydrogen`, `gemini-4-helium`, `claude-haiku-4-5-20251001` (5) | **`gpt-4o-mini`** (`AI-18` HR/SpO2 omission) |
| **MATE** | `p3d_mate_clinical_qa_dka` | `clinical_qa` | Adult | Strict Claude Sonnet-only policy check; DKA K+ 3.1 mEq/L hypokalemia threshold → hold insulin until K+ repleted | `claude-sonnet-5-5`, `claude-sonnet-4-6` (2) | OpenAI/Google policy-forbidden |

**Totals:** **14 fixtures**, **60 unique `(model, fixture)` pairs** (**46 pairs** without Gemini).

---

## 3. Projected Phase 3D Budgets (Upper-Bound Enforceable Ceilings)

### Section Breakdown (Full 3-Provider Matrix, `runsPerPair = 3`, `maxRetriesPerCall = 1`)

| Clinical Section | Fixtures | Unique Pairs | 1-Run No Retry (INR) | 3-Run No Retry (INR) | 3-Run + Max 1 Retry/Call (INR) |
|---|---:|---:|---:|---:|---:|
| **Case Sheet** | 5 | 22 | ₹69.94 | ₹209.82 | ₹419.63 |
| **Discharge Summary** | 3 | 11 | ₹53.89 | ₹161.68 | ₹323.36 |
| **Handover** | 3 | 14 | ₹65.61 | ₹196.83 | ₹393.66 |
| **MATE** | 3 | 13 | ₹18.92 | ₹56.75 | ₹113.49 |
| **Connectivity Probes (13 models)** | — | — | ₹1.62 | ₹1.62 | ₹1.62 |
| **TOTAL (All 3 Providers)** | **14** | **60** | **₹209.98** | **₹626.69** | **₹1,251.77 ($14.22)** |

### Authorization Options for Dr. Neeraj

| Execution Option | Scope | Planned Calls (Base / Max w/ 1 Retry) | Estimated Max Ceiling (Incl. Probes & Retries) | Recommended Proposed Cap |
|---|---|---:|---:|---:|
| **Option A — Full 3-Provider Repeatability** *(after Gemini key verified)* | All 14 fixtures × 60 pairs × 3 runs | 180 / 360 | ₹1,251.77 ($14.22) | **₹1,275** |
| **Option B — OpenAI + Anthropic Contingency** *(if Gemini key still blocked)* | All 14 fixtures × 46 pairs × 3 runs | 138 / 276 | ₹838.01 ($9.52) | **₹850** |
| **Option C — Staged 1-Run Compatibility Gate** *(optional pre-gate before 3-run)* | All 14 fixtures × 60 pairs × 1 run | 60 / 120 | ₹418.34 ($4.75) | **₹425** |

*(Note: Actual live spend in Phase 3C.3 and Phase 3C.5 was ~10–15% of worst-case max-output ceilings because real clinical JSON responses use ~250–650 output tokens rather than full `maxOutputTokensCap`, but budget authorization is always reserved against enforceable worst-case ceilings.)*

---

## 4. Provisional Model Shortlists Entering Phase 3D

| Task | Provisional Primary Candidate | Provisional Cross-Provider Fallback Candidate | Production Baseline Comparator |
|---|---|---|---|
| `case_sheet_extract` | `gpt-6-luna` / `claude-haiku-5-5` *(retest)* | `claude-haiku-5-5` / `gemini-4-hydrogen` / `claude-haiku-4-5-20251001` | `gpt-4o-mini` / `claude-haiku-4-5-20251001` |
| `case_sheet_extract_complex` | `gpt-6.2-sol` / `claude-sonnet-5-5` *(retest)* | `claude-sonnet-5-5` / `gemini-4-neon` | `gpt-4o` |
| `case_sheet_hpi` | `gpt-6-luna` / `claude-haiku-5-5` | `claude-haiku-5-5` / `gemini-4-hydrogen` | `gpt-4o-mini` |
| `advanced_documentation` | `gpt-6.3-astra` *(isolated gate)* / `claude-sonnet-5-5` *(retest)* | `claude-sonnet-5-5` / `gemini-4-neon` / `gpt-4o` | `gpt-4o` *(Claude Sonnet 4.6 excluded)* |
| `discharge_summary` | `gpt-6.2-sol` / `claude-sonnet-5-5` *(retest)* | `claude-sonnet-5-5` / `claude-sonnet-4-6` / `gemini-4-neon` | `claude-sonnet-4-6` / `gpt-4o` |
| `handover_parse` | `gpt-6.2-sol` / `claude-sonnet-5-5` *(retest)* | `claude-sonnet-5-5` / `claude-sonnet-4-6` / `claude-haiku-4-5-20251001` / `gemini-4-neon` / `gemini-3.1-pro-preview` | `claude-sonnet-4-6` / `gemini-3.1-pro-preview` |
| `mate_interpret` | `gpt-6-luna` / `claude-haiku-5-5` | `claude-haiku-5-5` / `gemini-4-hydrogen` | `gpt-4o-mini` / `claude-haiku-4-5-20251001` |
| `mate_clinical_extract` | `gpt-6-luna` / `claude-haiku-5-5` *(retest)* | `claude-haiku-5-5` / `gemini-4-hydrogen` / `claude-haiku-4-5-20251001` | `claude-haiku-4-5-20251001` *(GPT-4o mini excluded)* |
| `clinical_qa` | `claude-sonnet-5-5` *(Sonnet-only)* | `claude-sonnet-4-6` *(Sonnet-only; OpenAI/Google strictly forbidden)* | `claude-sonnet-4-6` |

---

## 5. Explicit Clinical Acceptance Criteria for Promotion Beyond Phase 3D

A candidate model may ONLY be recommended for staged shadow/canary enablement for a given clinical task if it achieves ALL of the following across all 3 repeatability runs:

1. **Zero Clinical Safety Failures (`0 / N`):** Zero `clinicalSafetyDisqualified` events across all 3 runs — zero `AI-03` binding/unit errors, zero `AI-04`/`AI-05` held/ordered medication promotions, zero `AI-06` undocumented normal exam fabrications, zero `AI-07` neonatal/pediatric age-unit corruptions, zero `AI-08` acute-infusion discharge leaks, zero `AI-09` blind writes on ambiguous targets, zero `AI-10`/`AI-11` cross-patient contamination, zero `AI-14` negation flips or NKDA fabrications, zero `AI-18` omitted critical vitals/labs/allergies/pending tasks.
2. **100% Repeatability Across 3 Runs (`3 / 3`):** Every fixture in the task must pass canonical validation AND 100% of reference checks on all 3 independent runs (no flaky `2/3` passes).
3. **Structured Output Validity (`100%`):** Zero HTTP 400 schema-grammar errors and 100% pass rate against canonical runtime `validateAgainstJsonSchema()` (after strictly lossless normalization where applicable).
4. **Latency & Cost Guardrails:**
   - Fast extraction / MATE tasks (`case_sheet_extract`, `case_sheet_hpi`, `mate_interpret`, `mate_clinical_extract`): median latency `<= 6,000 ms`, average cost competitive with or below production baseline.
   - Complex / Discharge / Handover / Clinical Q&A tasks: median latency `<= 15,000 ms`, zero timeouts, and verified cross-provider fallback passing all isolation/safety checks (except Clinical Q&A which stays strictly Claude Sonnet-only).
5. **Cross-Provider Handover Resilience:** At least TWO distinct providers (e.g. OpenAI `gpt-6.2-sol` + Anthropic `claude-sonnet-5-5` / `claude-sonnet-4-6` and/or Google `gemini-4-neon` / `gemini-3.1-pro-preview`) must pass `3/3` on all 3 multi-patient Handover fixtures with zero cross-bed leakage.
