/**
 * verify_clinical_ai_benchmark.ts
 *
 * ErMate Clinical AI Engine — Phase 1 Benchmark & Fault-Tolerance Suite.
 * Covers all clinical safety dimensions, provider routing policies,
 * DPDP Act 2023 single-pass de-identification parity, fault tolerance,
 * zero fan-out on primary success, and duplicate-billing prevention.
 *
 * Uses strictly synthetic clinical vignettes (no real patient data).
 * Run: npx tsx verify_clinical_ai_benchmark.ts
 */

import {
  claimSingleCharge,
  executeClinicalAiTask,
  getTaskPolicy,
  ModelCircuitBreaker,
  ProviderAdapterError,
  type AdapterCallParams,
  type AdapterRegistry,
} from "./server/aiEngine/index.ts";
import { installAiUsageFetchHook, setAiUsageSinkForTests } from "./server/services/aiUsage.ts";

let passed = 0;
let failed = 0;

function check(cond: unknown, name: string) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${name}`);
  }
}

async function main() {
  // Capture usage events cleanly in memory (no Firestore writes in benchmark)
  const usageRows: any[] = [];
  setAiUsageSinkForTests(async (row) => {
    usageRows.push(row);
  });

  // ── 1. Zero fan-out when primary succeeds + DPDP parity ─────────
  {
    const calls: string[] = [];
    const seenPrompts: string[] = [];
    const adapters: AdapterRegistry = {
      openai: async (p) => {
        calls.push(`openai:${p.model.id}`);
        seenPrompts.push(p.userPrompt);
        return {
          rawText: JSON.stringify({
            demographics: { age: 54, sex: "M", weightKg: 72 },
            symptoms: ["Chest tightness"],
            events: [{ time: "09:00", description: "Acute onset retrosternal discomfort" }],
            vitals: { hr: 98, bp: "140/90", rr: 20, spo2: 96, o2Delivery: "Room air" },
            allergies: null,
            drugs: [{ drugName: "Tab. Aspirin", dose: "325 mg", route: "PO", status: "given" }],
            labs: [{ name: "Troponin I", value: "0.08 ng/mL" }],
            plan: ["Serial ECG", "Cardiology review"],
          }),
          inputTokens: 400,
          outputTokens: 180,
          latencyMs: 120,
        };
      },
      anthropic: async (p) => {
        calls.push(`anthropic:${p.model.id}`);
        return { rawText: "{}", inputTokens: 0, outputTokens: 0, latencyMs: 10 };
      },
      google: async (p) => {
        calls.push(`google:${p.model.id}`);
        return { rawText: "{}", inputTokens: 0, outputTokens: 0, latencyMs: 10 };
      },
    };

    const res = await executeClinicalAiTask(
      {
        taskId: "case_sheet_extract",
        mode: "candidate_modernized",
        sourceText:
          "Patient Rajesh Kumar UHID 99887766 Ph 9876543210, 54M 72 kg presented at 09:00 with chest tightness. HR 98, BP 140/90, RR 20, SpO2 96% on room air. Given Tab. Aspirin 325 mg PO. Troponin I 0.08 ng/mL. Serial ECG planned.",
        context: { patientName: "Rajesh Kumar", uid: "doc-bench-1" },
      },
      { adapters, circuitBreaker: new ModelCircuitBreaker() }
    );

    check(res.ok === true, "1a. primary GPT-6 Luna extraction succeeds");
    check(res.provider === "openai" && res.model === "gpt-6-luna", "1b. primary model recorded as gpt-6-luna");
    check(calls.length === 1 && calls[0] === "openai:gpt-6-luna", "1c. ZERO fan-out: fallback providers called 0 times");
    check(res.fallbackUsed === false, "1d. fallbackUsed is false");
    check(!seenPrompts[0].includes("Rajesh") && !seenPrompts[0].includes("9876543210"), "1e. DPDP stripped patient name and phone before external call");
    check(res.totalCostInr > 0, "1f. provider-level rupee cost computed");
    check(res.billing.chargeable === true && claimSingleCharge(res.billing) === true, "1g. single credit charge claimed once");
    check(claimSingleCharge(res.billing) === false, "1h. duplicate billing blocked on second claim");
  }

  // ── 2. Clinical Dimension: Unsupported findings rejected -> falls back cleanly ──
  {
    const promptsAcrossAttempts: string[] = [];
    const adapters: AdapterRegistry = {
      openai: async (p) => {
        promptsAcrossAttempts.push(p.userPrompt);
        // Hallucinates NKDA + SpO2 99 + unrecorded lab Troponin 1.5
        return {
          rawText: JSON.stringify({
            symptoms: ["Fever"],
            events: [],
            vitals: { hr: 110, spo2: 99 },
            allergies: "NKDA",
            drugs: [],
            labs: [{ name: "Troponin", value: "1.5" }],
            plan: [],
          }),
          inputTokens: 200,
          outputTokens: 90,
          latencyMs: 80,
        };
      },
      anthropic: async (p) => {
        promptsAcrossAttempts.push(p.userPrompt);
        return {
          rawText: JSON.stringify({
            symptoms: ["Fever"],
            events: [],
            vitals: { hr: 110 },
            allergies: null,
            drugs: [],
            labs: [],
            plan: ["Monitor vitals"],
          }),
          inputTokens: 200,
          outputTokens: 80,
          latencyMs: 95,
        };
      },
      google: async () => ({ rawText: "{}", inputTokens: 0, outputTokens: 0, latencyMs: 1 }),
    };

    const res = await executeClinicalAiTask(
      {
        taskId: "case_sheet_extract",
        mode: "candidate_modernized",
        sourceText: "Patient Priya Nair presented with fever, HR 110. Monitor vitals.",
        context: { patientName: "Priya Nair" },
      },
      { adapters, circuitBreaker: new ModelCircuitBreaker() }
    );

    check(res.ok === true, "2a. hallucinated primary rejected and validated fallback succeeds");
    check(res.attempts[0].status === "rejected_validation", "2b. primary marked rejected_validation");
    check(res.provider === "anthropic" && res.model === "claude-haiku-5-5", "2c. fell back to Claude Haiku 5.5");
    check(
      promptsAcrossAttempts.length === 2 && promptsAcrossAttempts[0] === promptsAcrossAttempts[1],
      "2d. exact same de-identified source passed to both primary and fallback"
    );
  }

  // ── 3. Clinical Dimension: Missed facts warning (weight + O2 delivery) ──
  {
    const res = await executeClinicalAiTask(
      {
        taskId: "case_sheet_extract",
        mode: "production_baseline",
        sourceText: "4yo child weighing 16 kg with wheeze, SpO2 94% on 4L nasal prongs, RR 32.",
        context: { patientAgeYears: 4, isPediatric: true },
      },
      {
        adapters: {
          openai: async () => ({
            rawText: JSON.stringify({
              demographics: { age: 4, sex: null, weightKg: null },
              symptoms: ["Wheeze"],
              events: [],
              vitals: { rr: 32, spo2: 94, o2Delivery: null },
              drugs: [],
              labs: [],
              plan: [],
            }),
            inputTokens: 150,
            outputTokens: 60,
            latencyMs: 50,
          }),
        },
        circuitBreaker: new ModelCircuitBreaker(),
      }
    );
    check(res.ok === true, "3a. valid clinical JSON parses cleanly");
    check(
      res.validationWarnings.some((w) => /weight/i.test(w)) &&
        res.validationWarnings.some((w) => /oxygen/i.test(w)),
      "3b. missed weight (16 kg) and omitted O2 delivery (4L nasal prongs) surfaced as warnings"
    );
  }

  // ── 4. Clinical Dimension: Negative findings & normal-scope preservation ──
  {
    // 4a: Negative finding flipped ("no focal deficit" -> "focal deficit") MUST fail primary
    // 4b: "breathing normal" expanded to CVS "Normal" MUST fail primary
    let callCount = 0;
    const res = await executeClinicalAiTask(
      {
        taskId: "case_sheet_extract",
        mode: "candidate_modernized",
        sourceText: "Dizziness episode. Breathing normal. CNS: no focal neurological deficit. FAST negative.",
      },
      {
        adapters: {
          openai: async () => {
            callCount++;
            return {
              rawText: JSON.stringify({
                symptoms: ["Dizziness"],
                events: [],
                secondarySurvey: { cvsExamination: "Normal", cnsExamination: "Focal neurological deficit" },
                drugs: [],
                labs: [],
                plan: [],
              }),
              inputTokens: 120,
              outputTokens: 70,
              latencyMs: 40,
            };
          },
          anthropic: async () => {
            callCount++;
            return {
              rawText: JSON.stringify({
                symptoms: ["Dizziness"],
                events: [],
                secondarySurvey: {
                  respiratoryExamination: "Normal",
                  cnsExamination: "No focal neurological deficit",
                  fast: "Negative",
                },
                drugs: [],
                labs: [],
                plan: [],
              }),
              inputTokens: 120,
              outputTokens: 70,
              latencyMs: 45,
            };
          },
        },
        circuitBreaker: new ModelCircuitBreaker(),
      }
    );
    check(res.ok === true && callCount === 2, "4a. flipped negative & bled normal-scope rejected -> fallback succeeds");
    check(
      res.attempts[0].safeErrorMessage?.includes("no focal deficit") &&
        res.attempts[0].safeErrorMessage?.includes("CVS 'Normal'"),
      "4b. validator caught BOTH negative-finding flip and normal-scope bleed"
    );
  }

  // ── 5. Clinical Dimension: Medication status (ordered/held/cancelled vs given) & pediatric guard ──
  {
    const res = await executeClinicalAiTask(
      {
        taskId: "case_sheet_extract",
        mode: "candidate_modernized",
        sourceText:
          "6yo child, 20 kg. Fever. Inj. Paracetamol 300 mg IV given. Ceftriaxone ordered, Metoprolol held.",
        context: { patientAgeYears: 6, isPediatric: true },
      },
      {
        adapters: {
          openai: async () => ({
            rawText: JSON.stringify({
              demographics: { age: 6, weightKg: 20 },
              symptoms: ["Fever"],
              events: [],
              // Wrongly promotes held/ordered drugs + leaks adult psychologicalAssessment
              secondarySurvey: { psychologicalAssessment: "Normal" },
              drugs: ["Inj. Paracetamol 300 mg IV", "Ceftriaxone", "Metoprolol"],
              labs: [],
              plan: [],
            }),
            inputTokens: 140,
            outputTokens: 60,
            latencyMs: 30,
          }),
          anthropic: async () => ({
            rawText: JSON.stringify({
              demographics: { age: 6, weightKg: 20 },
              symptoms: ["Fever"],
              events: [],
              drugs: [{ drugName: "Inj. Paracetamol", dose: "300 mg", route: "IV", status: "given" }],
              orderedMedications: ["Ceftriaxone (ordered)", "Metoprolol (held)"],
              labs: [],
              plan: [],
            }),
            inputTokens: 140,
            outputTokens: 60,
            latencyMs: 35,
          }),
        },
        circuitBreaker: new ModelCircuitBreaker(),
      }
    );
    check(res.ok === true && res.model === "claude-haiku-5-5", "5a. ordered/held promotion + adult psych leakage rejected on primary");
    check(res.attempts[0].safeErrorMessage?.includes("psychologicalAssessment"), "5b. pediatric routing guard caught adult psych field");
  }

  // ── 6. Discharge Summary: Fact Validator + Non-Home Disposition Med Gate ──
  {
    const res = await executeClinicalAiTask(
      {
        taskId: "discharge_summary",
        mode: "candidate_modernized",
        sourceText: "Patient evaluated for syncope. BP 90/60. Admitted under Cardiology.",
        context: { sourceMetadata: { progressNotes: "Syncope evaluated; BP 90/60. Admitted." } },
      },
      {
        adapters: {
          openai: async () => ({
            rawText: JSON.stringify({
              presentingComplaints: "Syncope",
              // Hallucinates "improved" + "hemodynamically stable" + discharge Rx despite Admission
              courseInHospital: "Patient improved and remained hemodynamically stable throughout.",
              diagnosisAtDischarge: ["Syncope"],
              dischargeMedications: ["Tab. Atorvastatin 20 mg OD"],
              disposition: "Admitted under Dr. Rao (Cardiology)",
            }),
            inputTokens: 300,
            outputTokens: 120,
            latencyMs: 80,
          }),
          anthropic: async () => ({
            rawText: JSON.stringify({
              presentingComplaints: "Syncope",
              courseInHospital: "Patient presented with syncope and BP 90/60 mmHg. Admitted under Cardiology for inpatient monitoring.",
              diagnosisAtDischarge: ["Syncope"],
              dischargeMedications: null,
              disposition: "Admitted under Cardiology",
            }),
            inputTokens: 300,
            outputTokens: 120,
            latencyMs: 90,
          }),
        },
        circuitBreaker: new ModelCircuitBreaker(),
      }
    );
    check(
      res.ok === true && res.attempts[0]?.status === "rejected_validation" && res.model === "claude-sonnet-5-5",
      "6a. fabricated discharge improvement/stability/meds caught on GPT-6.2 Sol -> Claude Sonnet 5.5 fallback passes"
    );
  }

  // ── 7. Handover: SBAR label prohibition + Serial labs + Gemini Neon Pro fallback ──
  {
    const prevNeonGate = process.env.GEMINI_NEON_QUOTA_CONFIRMED;
    process.env.GEMINI_NEON_QUOTA_CONFIRMED = "true";
    try {
      const res = await executeClinicalAiTask(
        {
          taskId: "handover_parse",
          mode: "candidate_modernized",
          sourceText:
            "Bed 3: 62M sepsis. SpO2 92% on 4L O2. Lactate 4.2 at 10:00 -> 2.1 at 12:00. Inj. Pip-Tazo 4.5g IV given.",
        },
        {
          adapters: {
            openai: async () => ({
              rawText: JSON.stringify({
                patients: [
                  {
                    bedNo: "3",
                    summary: "Situation: 62M sepsis. Background: SBAR card.",
                  },
                ],
              }),
              inputTokens: 200,
              outputTokens: 60,
              latencyMs: 45,
            }),
            anthropic: async () => ({
              rawText: JSON.stringify({
                patients: [
                  {
                    bedNo: "3",
                    summary: "Situation: 62M sepsis. Background: SBAR card.",
                  },
                ],
              }),
              inputTokens: 200,
              outputTokens: 60,
              latencyMs: 50,
            }),
            google: async () => ({
              rawText: JSON.stringify({
                patients: [
                  {
                    bedNo: "3",
                    ageSex: "62M",
                    o2Delivery: "4L O2",
                    investigations: ["Lactate 4.2 (10:00)", "Lactate 2.1 (12:00)"],
                    treatmentGiven: ["Inj. Pip-Tazo 4.5g IV"],
                    summary: "Sepsis, SpO2 92% on 4L O2. Serial lactates 4.2 (10:00) -> 2.1 (12:00).",
                  },
                ],
              }),
              inputTokens: 200,
              outputTokens: 110,
              thoughtTokens: 40,
              latencyMs: 110,
            }),
          },
          circuitBreaker: new ModelCircuitBreaker(),
        }
      );
      check(res.ok === true && res.provider === "google" && res.model === "gemini-4-neon", "7a. SBAR-leaking GPT-6.2 Sol & Claude Sonnet attempts rejected -> server-confirmed Gemini Neon Pro fallback succeeds");
      check(res.attempts[2]?.thoughtTokens === 40, "7b. Gemini thought tokens accounted in attempt metrics");
    } finally {
      if (prevNeonGate === undefined) delete process.env.GEMINI_NEON_QUOTA_CONFIRMED;
      else process.env.GEMINI_NEON_QUOTA_CONFIRMED = prevNeonGate;
    }
  }

  // ── 8. MATE Target Binding Correctness & Task Separation ────────
  {
    const res = await executeClinicalAiTask(
      {
        taskId: "mate_interpret",
        mode: "candidate_modernized",
        sourceText: "Update Bed 4 SpO2 95% on room air",
        context: { currentBed: "2", currentDisplayId: "ER-02" },
      },
      {
        adapters: {
          openai: async () => ({
            rawText: JSON.stringify({
              patientReference: { type: "CURRENT", value: "2" },
              tasks: [{ type: "DOCUMENT_CLINICAL_UPDATE", accessMode: "WRITE", sourceText: "SpO2 95% on room air" }],
              needsClarification: false,
              confidence: "HIGH",
            }),
            inputTokens: 100,
            outputTokens: 50,
            latencyMs: 30,
          }),
          anthropic: async () => ({
            rawText: JSON.stringify({
              patientReference: { type: "BED", value: "4" },
              tasks: [{ type: "DOCUMENT_CLINICAL_UPDATE", accessMode: "WRITE", sourceText: "SpO2 95% on room air" }],
              needsClarification: false,
              confidence: "HIGH",
            }),
            inputTokens: 100,
            outputTokens: 50,
            latencyMs: 35,
          }),
        },
        circuitBreaker: new ModelCircuitBreaker(),
      }
    );
    check(res.ok === true && res.data?.patientReference?.type === "BED" && res.data?.patientReference?.value === "4", "8a. MATE cross-bed misbinding to CURRENT caught -> fallback binds Bed 4 correctly");
  }

  // ── 9. Fault Tolerance Matrix: 404 / Timeout / Invalid JSON / Truncation / Refusal / Total Failure ──
  {
    const breaker = new ModelCircuitBreaker({ consecutiveFailureThreshold: 2 });

    // 9a: Model unavailable (404) -> trips circuit immediately, falls back cleanly
    const rUnavail = await executeClinicalAiTask(
      { taskId: "mate_interpret", mode: "candidate_modernized", sourceText: "List occupied beds" },
      {
        circuitBreaker: breaker,
        adapters: {
          openai: async (p) => {
            throw new ProviderAdapterError({
              code: "MODEL_UNAVAILABLE",
              provider: "openai",
              model: p.model.id,
              message: "404 model not found",
              httpStatus: 404,
            });
          },
          anthropic: async () => ({
            rawText: JSON.stringify({
              patientReference: { type: "NONE", value: null },
              tasks: [{ type: "LIST_OCCUPIED_BEDS", accessMode: "READ" }],
              needsClarification: false,
              confidence: "HIGH",
            }),
            inputTokens: 80,
            outputTokens: 40,
            latencyMs: 25,
          }),
        },
      }
    );
    check(rUnavail.ok === true && rUnavail.provider === "anthropic", "9a. unavailable primary falls back cleanly");
    check(breaker.getState("openai", "gpt-6-luna").openUntil > Date.now(), "9b. 404 tripped breaker for gpt-6-luna");

    // 9c: Timeout + Invalid JSON + Truncated + Refusal on successive calls
    const modes: Array<{ name: string; primary: (p: AdapterCallParams) => Promise<any> }> = [
      {
        name: "timeout",
        primary: async (p) => {
          throw new ProviderAdapterError({ code: "TIMEOUT", provider: "openai", model: p.model.id, message: "timed out", httpStatus: 504 });
        },
      },
      {
        name: "invalid_json",
        primary: async () => ({ rawText: "{ broken json: [", inputTokens: 20, outputTokens: 5, latencyMs: 10 }),
      },
      {
        name: "truncated",
        primary: async (p) => {
          throw new ProviderAdapterError({ code: "TRUNCATED_OUTPUT", provider: "openai", model: p.model.id, message: "max_tokens reached" });
        },
      },
      {
        name: "refusal",
        primary: async () => ({ rawText: "As an AI, I cannot provide clinical extraction.", inputTokens: 20, outputTokens: 12, latencyMs: 10 }),
      },
    ];

    for (const m of modes) {
      const r = await executeClinicalAiTask(
        { taskId: "mate_interpret", mode: "production_baseline", sourceText: "How many patients in ER?" },
        {
          circuitBreaker: new ModelCircuitBreaker(),
          adapters: {
            openai: m.primary,
            anthropic: async () => ({
              rawText: JSON.stringify({
                patientReference: { type: "NONE", value: null },
                tasks: [{ type: "COUNT_PATIENTS", accessMode: "READ" }],
                needsClarification: false,
                confidence: "HIGH",
              }),
              inputTokens: 90,
              outputTokens: 40,
              latencyMs: 30,
            }),
          },
        }
      );
      check(r.ok === true && r.fallbackUsed === true, `9c.${m.name} recovers cleanly on fallback`);
    }

    // 9d: Complete provider failure -> zero billing, safe error message
    const rAllFail = await executeClinicalAiTask(
      { taskId: "mate_interpret", mode: "candidate_modernized", sourceText: "Summarize Bed 1" },
      {
        circuitBreaker: new ModelCircuitBreaker(),
        adapters: {
          openai: async (p) => {
            throw new ProviderAdapterError({ code: "AUTH_FAILED", provider: "openai", model: p.model.id, message: "401 bad key sk-secret-never-expose" });
          },
          anthropic: async (p) => {
            throw new ProviderAdapterError({ code: "TIMEOUT", provider: "anthropic", model: p.model.id, message: "timeout" });
          },
          google: async (p) => {
            throw new ProviderAdapterError({ code: "TIMEOUT", provider: "google", model: p.model.id, message: "timeout" });
          },
        },
      }
    );
    check(rAllFail.ok === false, "9d1. complete provider failure returns ok=false");
    check(rAllFail.billing.chargeable === false && claimSingleCharge(rAllFail.billing) === false, "9d2. complete failure charges 0 credits");
    check(!JSON.stringify(rAllFail.safeError).includes("sk-secret"), "9d3. safe error never exposes secrets");
  }

  // ── 10. Safety Policy Gates: Sonnet-only Q&A, Gemini Restrictions, Unapproved Images ──
  {
    // 10a: Clinical Q&A blocks Gemini & OpenAI overrides
    const qaBlocked = await executeClinicalAiTask(
      {
        taskId: "clinical_qa",
        mode: "candidate_modernized",
        sourceText: "Differential for hypotension with clear chest?",
        overrideModelLadder: ["gemini-4-hydrogen", "gpt-6.3-astra"],
      },
      { circuitBreaker: new ModelCircuitBreaker() }
    );
    check(qaBlocked.ok === false && qaBlocked.safeError?.code === "POLICY_BLOCKED", "10a. Clinical Q&A blocks Gemini & OpenAI strictly (Sonnet-only preserved)");
    check(qaBlocked.attempts.length === 0 && qaBlocked.billing.chargeable === false, "10b. blocked request makes 0 external calls & charges 0 credits");

    // 10c: Discharge Summary blocks Gemini override
    const dchBlocked = await executeClinicalAiTask(
      {
        taskId: "discharge_summary",
        mode: "candidate_modernized",
        sourceText: "60M admitted with DKA.",
        overrideModelLadder: ["gemini-4-neon"],
      },
      { circuitBreaker: new ModelCircuitBreaker() }
    );
    check(dchBlocked.ok === false && dchBlocked.safeError?.code === "POLICY_BLOCKED", "10c. Discharge Summary forbids Gemini even on Neon Pro");

    // 10d: Unapproved clinical image transmission rejected pre-flight
    const imgBlocked = await executeClinicalAiTask(
      {
        taskId: "case_sheet_extract",
        sourceText: "Monitor snapshot attached",
        hasImageInput: true,
        context: { allowVisionImage: false, imageApprovedForTransmission: false },
      },
      { circuitBreaker: new ModelCircuitBreaker() }
    );
    check(imgBlocked.ok === false && imgBlocked.safeError?.code === "POLICY_BLOCKED", "10d. unapproved clinical image blocked pre-flight");

    // 10e: Production baseline defaults remain untouched
    check(getTaskPolicy("case_sheet_extract", "production_baseline").modelLadder[0] === "gpt-4o-mini", "10e. production baseline Case Sheet default remains gpt-4o-mini");
    check(getTaskPolicy("clinical_qa", "production_baseline").modelLadder[0] === "claude-sonnet-4-6", "10f. production baseline Clinical Q&A remains claude-sonnet-4-6");
    check(getTaskPolicy("discharge_summary", "production_baseline").modelLadder[0] === "claude-sonnet-4-6", "10g. production baseline Discharge remains claude-sonnet-4-6");
  }

  // ── 11. aiUsage Interactions API tracking check (in-memory fetch hook) ──
  {
    const prevFetch = globalThis.fetch;
    try {
      (globalThis as any).fetch = async () =>
        new Response(
          JSON.stringify({
            model: "gemini-4-hydrogen",
            status: "completed",
            usage: { total_input_tokens: 500, total_output_tokens: 120, total_thought_tokens: 30 },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      installAiUsageFetchHook();
      await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-4-hydrogen", input: "ping" }),
      });
      await new Promise((r) => setTimeout(r, 30));
      const last = usageRows[usageRows.length - 1];
      check(
        last?.provider === "google" && last?.model === "gemini-4-hydrogen" && last?.inputTokens === 500 && last?.outputTokens === 150 && last?.costInr > 0,
        "11. Google Interactions API usage & INR cost tracked accurately"
      );
    } finally {
      globalThis.fetch = prevFetch;
    }
  }

  console.log(`\nClinical AI Benchmark: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("Benchmark crashed:", err);
  process.exit(1);
});
