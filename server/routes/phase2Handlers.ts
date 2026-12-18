/**
 * server/routes/phase2Handlers.ts
 *
 * Modular, dependency-injectable route handlers for Phase 2 Clinical AI Engine
 * integration into Case Sheet, Discharge Summary, and Handover endpoints hosted
 * in server.ts.
 *
 * Guarantees:
 * - Preserves exact existing production behavior when section feature flags are disabled.
 * - Executes strictly server-controlled feature gates & policy modes (ignores client overrides).
 * - Coordinates single-charge idempotent billing (`chargeCreditsIdempotently`) with `meterCredits`.
 * - Zero silent fallback to simulated/heuristic drafts when candidate validation or AI fails.
 */

import { randomUUID } from "node:crypto";
import type { Response } from "express";
import type { AuthRequest } from "../../src/middleware/auth.ts";
import { db as defaultDb } from "../../src/lib/firebase-admin.ts";
import { CREDIT_COSTS } from "../../src/lib/pricing.ts";
import { stripDayMarkersDeep } from "../dayMarkers.ts";
import { deidentifyText, protectInternalClinicians } from "../deidentify.ts";
import {
  EXAM_DEFAULTS,
  detectNormalcyPhrases,
  preprocessEMR,
  processSampleMedicationsAndPmh,
  refineEventsText,
  refineSymptomsText,
  reverseEMREntries,
} from "../extraction.ts";
import { getOriginalHandoverIdentity, toSafeHandoverAiInput } from "../handoverAiInput.ts";
import { processScribeChatTurn } from "../scribeChatTurn.ts";
import { chargeCreditsIdempotently } from "../aiEngine/billing.ts";
import { executeClinicalAiTask, type EngineOptions } from "../aiEngine/engine.ts";
import {
  isCaseSheetEngineEnabled,
  isDischargeEngineEnabled,
  isHandoverEngineEnabled,
  resolveSectionExecutionConfig,
  stripClientGateOverrides,
} from "../aiEngine/featureGates.ts";
import {
  formatClinicalItemSafe,
  mapCaseSheetOutputToExtractionContract,
  mapDischargeOutputToContract,
  mapHandoverOutputToContract,
  type CaseSheetDownstreamContract,
  type DischargeDownstreamContract,
} from "../aiEngine/mappers.ts";
import { deidentifyCaseDataForPrompt, sanitizeDiagnosticMessage } from "../aiEngine/privacy.ts";
import {
  executeMeteredClinicalTask,
  extractStableRequestId,
  resolveServerWorkspaceId,
} from "../aiEngine/routeBilling.ts";
import type {
  ClinicalAiContext,
  ClinicalAiResponse,
  HandoverSourcePatient,
} from "../aiEngine/types.ts";

export interface Phase2HandlerDeps {
  db?: any;
  engineOptions?: EngineOptions;
  baselineHandler?: (req: AuthRequest, res: Response) => Promise<any> | any;
}

function billingSummary(res: ClinicalAiResponse<any>) {
  return {
    chargeable: res.billing.chargeable,
    reason: res.billing.reason,
    committed: res.billing.committed,
    idempotencyKey: res.billing.idempotencyKey,
  };
}

function failureHttpStatus(aiRes: ClinicalAiResponse<any>, workspaceConflict: boolean): number {
  if (workspaceConflict) return 403;
  if (aiRes.verificationStatus === "policy_blocked") {
    return aiRes.safeError?.code === "KEY_UNSET" ? 503 : 422;
  }
  if (aiRes.verificationStatus === "incomplete_clinician_review") return 422;
  return 503;
}

function buildCaseSheetSystemPrompt(pendingClarification?: string): string {
  const clar = pendingClarification
    ? `\nCRITICAL CLARIFICATION: Clinician is answering "${pendingClarification}". Extract it accurately if present.`
    : "";
  return [
    "You are an expert Emergency Medicine Clinical Scribe extracting strictly verified clinical data into JSON.",
    "STRICT GROUNDING RULES:",
    "- Extract ONLY facts explicitly stated in the de-identified clinical note/transcript.",
    "- Return null for absent scalar fields and [] for absent lists. NEVER invent vitals, GCS totals, labs, drugs, allergies, or normal exam findings.",
    "- Preserve neonatal/infant ages exactly with units (days, weeks, months) and preserve weightKg.",
    "- Preserve explicit negative findings (e.g., 'no chest pain', 'no focal deficit', 'FAST negative') and explicit allergies / NKDA without flipping or dropping.",
    "- Bind every vital sign and lab parameter strictly to its documented value, unit, and observation time.",
    "- Distinguish administered/given drugs vs ordered/planned vs held/not-given drugs with explicit dose, route, status, and timeGiven.",
    "- Never output literal placeholders like [Insert Name] or N/A.",
    "- Output strictly valid JSON matching the Case Sheet extraction schema (symptoms, events, drugs, labs, plan required)." + clar,
  ].join("\n");
}

function formatContractToScribeExtractShape(
  contract: CaseSheetDownstreamContract,
  rawTranscript: string,
  scrubbedTranscript: string
) {
  const { abcdeNormal, systemicNormal } = detectNormalcyPhrases(scrubbedTranscript);
  const sampleMedStr = (contract.sampleHistory?.medications as string) || "";
  const samplePmhStr =
    typeof contract.pastHistory === "string"
      ? contract.pastHistory
      : Array.isArray(contract.pastHistory)
      ? contract.pastHistory.join(", ")
      : "";
  const drugStrList = contract.drugs.map(formatClinicalItemSafe).filter(Boolean);
  const medPmh = processSampleMedicationsAndPmh(samplePmhStr, sampleMedStr, drugStrList, rawTranscript);

  const ps = contract.primarySurvey || {};
  const airway = ps.airway || (abcdeNormal ? EXAM_DEFAULTS.airway : null);
  const breathing = ps.breathing || (abcdeNormal ? EXAM_DEFAULTS.respiratoryExamination : null);
  const circulation = ps.circulation || (abcdeNormal ? EXAM_DEFAULTS.cvsExamination : null);
  const disability =
    ps.disability ||
    (abcdeNormal ? `Pupils equal & reactive. ${EXAM_DEFAULTS.cnsExamination}` : null);
  const exposure =
    ps.exposure ||
    (abcdeNormal ? "No obvious external injuries, rash, or deformities. Normothermic." : null);

  const sec = contract.secondarySurvey || {};
  const secParts = (
    [
      ["General", sec.general || sec.generalExamination || (systemicNormal ? EXAM_DEFAULTS.generalExamination : "")],
      ["CVS", sec.cvs || sec.cvsExamination || (systemicNormal ? EXAM_DEFAULTS.cvsExamination : "")],
      ["RS", sec.respiratory || sec.respiratoryExamination || (systemicNormal ? EXAM_DEFAULTS.respiratoryExamination : "")],
      ["Abdomen", sec.abdomen || sec.abdomenExamination || (systemicNormal ? EXAM_DEFAULTS.abdomenExamination : "")],
      ["CNS", sec.cns || sec.cnsExamination || (systemicNormal ? EXAM_DEFAULTS.cnsExamination : "")],
      ["Extremities", sec.extremities || sec.extremitiesExamination || ""],
      ["Psych", !contract.pediatricSafety.isPediatric ? (sec.psychologicalAssessment || "") : ""],
    ] as [string, string][]
  )
    .filter(([, v]) => Boolean(v && String(v).trim()))
    .map(([k, v]) => `${k}: ${String(v).trim()}`)
    .join("\n");

  const sexNorm = String(contract.demographics.sex || "").trim().toLowerCase();
  const gender = sexNorm.startsWith("f") ? "Female" : sexNorm.startsWith("m") ? "Male" : "Other";

  const triageRaw = String((contract as any).triageCategory || "").toUpperCase();
  const triageCategory = triageRaw.includes("P1")
    ? "P1 (Immediate)"
    : triageRaw.includes("P2")
    ? "P2 (Urgent)"
    : triageRaw.includes("P3")
    ? "P3 (Non-Urgent)"
    : "P2 (Urgent)";

  const procText = contract.procedures.map(formatClinicalItemSafe).join(" ");
  const isTrauma =
    /\b(?:trauma|wound|fracture|rta|fall|laceration|assault)\b/i.test(
      `${contract.chiefComplaint || ""} ${procText}`
    );

  return {
    name: "Unknown Patient",
    age: contract.demographics.age,
    ageUnit: contract.demographics.ageUnit,
    weightKg: contract.demographics.weightKg,
    gender,
    presentingComplaint: contract.presentingComplaint || contract.hpi || null,
    triageCategory,
    arrivalMode: "Walk-in",
    caseType: isTrauma ? "Trauma" : "Medical",
    vitals: {
      bp: contract.vitals?.bp ?? null,
      hr: contract.vitals?.hr ?? null,
      spo2: contract.vitals?.spo2 ?? null,
      rr: contract.vitals?.rr ?? null,
      temp: contract.vitals?.temp ?? null,
      gcs: contract.vitals?.gcs ?? null,
      grbs: contract.vitals?.grbs ?? null,
      painScore: contract.vitals?.painScore ?? contract.vitals?.pain ?? null,
      o2Delivery: contract.vitals?.o2Delivery ?? null,
      timestamp: contract.vitals?.timestamp ?? null,
    },
    vitalsHistory: contract.vitalsHistory,
    sampleHistory: {
      symptoms: refineSymptomsText(
        contract.symptoms.join(", "),
        contract.chiefComplaint,
        contract.hpi,
        rawTranscript
      ),
      allergies: contract.allergies || "",
      medications: medPmh.medications,
      pastHistory: medPmh.pastHistory,
      lastMeal: contract.sampleHistory?.lastMeal || "",
      events: refineEventsText(
        contract.events.map((e) => (e.time ? `${e.time}: ${e.description}` : e.description)).join("; "),
        contract.hpi,
        contract.chiefComplaint,
        rawTranscript
      ),
      hpi: contract.hpi || null,
    },
    primaryAssessment: {
      airway,
      airwayStatus: airway ? "Normal" : "",
      breathing,
      breathingStatus: breathing ? "Normal" : "",
      circulation,
      circulationStatus: circulation ? "Normal" : "",
      disability,
      disabilityStatus: disability ? "Normal" : "",
      exposure,
      exposureStatus: exposure ? "Normal" : "",
    },
    secondaryAssessment: secParts,
    progressNotes: drugStrList.join("\n"),
    pediatricSafety: contract.pediatricSafety,
    rawExtracted: contract,
  };
}

// ── 1. Case Sheet: POST /api/scribe-extract ──────────────────────────────────

export function createScribeExtractHandler(deps: Phase2HandlerDeps = {}) {
  return async (req: AuthRequest, res: Response) => {
    if (!isCaseSheetEngineEnabled()) {
      if (deps.baselineHandler) return deps.baselineHandler(req, res);
      return res.status(501).json({ success: false, error: "Baseline handler not wired." });
    }

    const safeBody = stripClientGateOverrides(req.body || {});
    const dictation = String(safeBody.dictation || safeBody.transcript || "").trim();
    if (!dictation) {
      return res.status(400).json({ success: false, error: "No dictation provided" });
    }

    const db = deps.db || defaultDb;
    const taskId = dictation.length > 4500 ? "case_sheet_extract_complex" : "case_sheet_extract";
    const sysPrompt = buildCaseSheetSystemPrompt();

    const { aiRes, workspaceConflict } = await executeMeteredClinicalTask<Record<string, any>>({
      req,
      res,
      db,
      section: "case_sheet",
      taskId,
      action: "scribe_extract",
      sourceText: dictation,
      buildPrompt: (scrubbed) => ({
        systemPrompt: sysPrompt,
        userPrompt: `De-identified Clinical Note / Dictation:\n"""\n${scrubbed}\n"""`,
      }),
      context: {
        patientName: typeof safeBody.patientName === "string" ? safeBody.patientName : undefined,
        clinicianName: typeof safeBody.clinicianName === "string" ? safeBody.clinicianName : undefined,
        patientAgeYears: typeof safeBody.patientAgeYears === "number" ? safeBody.patientAgeYears : undefined,
        patientAgeUnit: safeBody.patientAgeUnit,
        establishedDemographics: safeBody.establishedDemographics,
        isPediatric: typeof safeBody.isPediatric === "boolean" ? safeBody.isPediatric : undefined,
        caseWorkspaceId: typeof safeBody.caseWorkspaceId === "string" ? safeBody.caseWorkspaceId : undefined,
      },
      engineOptions: deps.engineOptions,
    });

    if (!aiRes.ok || !aiRes.data) {
      const status = failureHttpStatus(aiRes, workspaceConflict);
      return res.status(status).json({
        success: false,
        code: aiRes.safeError?.code || "CLINICAL_EXTRACTION_FAILED",
        error:
          aiRes.safeError?.message ||
          "Clinical extraction could not be verified. Please review and enter details manually.",
        verificationStatus: aiRes.verificationStatus,
        requiresClinicianReview: true,
        missingDocumentedFacts: aiRes.missingDocumentedFacts || [],
        sourceCorrections: aiRes.sourceCorrections || [],
        billing: billingSummary(aiRes),
        requiresManualEntry: true,
      });
    }

    const contract = mapCaseSheetOutputToExtractionContract(aiRes.data, {
      patientAgeYears: typeof safeBody.patientAgeYears === "number" ? safeBody.patientAgeYears : undefined,
      patientAgeUnit: safeBody.patientAgeUnit,
      establishedDemographics: safeBody.establishedDemographics,
      isPediatric: typeof safeBody.isPediatric === "boolean" ? safeBody.isPediatric : undefined,
    });
    const formattedData = formatContractToScribeExtractShape(contract, dictation, aiRes.deidentifiedSource);

    return res.json({
      success: true,
      data: formattedData,
      extracted: contract,
      pediatricSafety: contract.pediatricSafety,
      verificationStatus: aiRes.verificationStatus,
      requiresClinicianReview: aiRes.requiresClinicianReview,
      sourceCorrections: aiRes.sourceCorrections,
      provider: aiRes.provider,
      model: aiRes.model,
      billing: billingSummary(aiRes),
    });
  };
}

// ── 2. Case Sheet: POST /api/voice-dictation ─────────────────────────────────

export function createVoiceDictationHandler(deps: Phase2HandlerDeps = {}) {
  return async (req: AuthRequest, res: Response) => {
    if (!isCaseSheetEngineEnabled()) {
      if (deps.baselineHandler) return deps.baselineHandler(req, res);
      return res.status(501).json({ success: false, error: "Baseline handler not wired." });
    }

    const safeBody = stripClientGateOverrides(req.body || {});
    const speechText = String(safeBody.speechText || safeBody.dictation || "").trim();
    if (!speechText) {
      return res.status(400).json({ success: false, error: "No speech text provided" });
    }

    const db = deps.db || defaultDb;
    const sysPrompt =
      buildCaseSheetSystemPrompt() +
      '\nEvents field rule: What the patient was doing, or what happened, right before the illness or injury started (only if explicitly dictated). Never add filler.';

    const { aiRes, workspaceConflict } = await executeMeteredClinicalTask<Record<string, any>>({
      req,
      res,
      db,
      section: "case_sheet",
      taskId: "case_sheet_extract",
      action: "voice_dictation",
      sourceText: speechText,
      buildPrompt: (scrubbed) => ({
        systemPrompt: sysPrompt,
        userPrompt: `Dictated Speech (English or Indian language translated):\n"${scrubbed}"`,
      }),
      context: {
        patientName: typeof safeBody.patientName === "string" ? safeBody.patientName : undefined,
        clinicianName: typeof safeBody.clinicianName === "string" ? safeBody.clinicianName : undefined,
        patientAgeYears: typeof safeBody.patientAgeYears === "number" ? safeBody.patientAgeYears : undefined,
        patientAgeUnit: safeBody.patientAgeUnit,
        establishedDemographics: safeBody.establishedDemographics,
        isPediatric: typeof safeBody.isPediatric === "boolean" ? safeBody.isPediatric : undefined,
        caseWorkspaceId: typeof safeBody.caseWorkspaceId === "string" ? safeBody.caseWorkspaceId : undefined,
      },
      engineOptions: deps.engineOptions,
    });

    if (!aiRes.ok || !aiRes.data) {
      const status = failureHttpStatus(aiRes, workspaceConflict);
      return res.status(status).json({
        success: false,
        code: aiRes.safeError?.code || "VOICE_DICTATION_FAILED",
        error:
          aiRes.safeError?.message ||
          "Voice dictation parsing failed clinical validation or AI availability. Please enter details manually.",
        verificationStatus: aiRes.verificationStatus,
        requiresClinicianReview: true,
        missingDocumentedFacts: aiRes.missingDocumentedFacts || [],
        billing: billingSummary(aiRes),
        requiresManualEntry: true,
      });
    }

    const contract = mapCaseSheetOutputToExtractionContract(aiRes.data, {
      patientAgeYears: typeof safeBody.patientAgeYears === "number" ? safeBody.patientAgeYears : undefined,
      patientAgeUnit: safeBody.patientAgeUnit,
      establishedDemographics: safeBody.establishedDemographics,
      isPediatric: typeof safeBody.isPediatric === "boolean" ? safeBody.isPediatric : undefined,
    });
    const legacy = formatContractToScribeExtractShape(contract, speechText, aiRes.deidentifiedSource);

    const data = {
      patientName: null,
      age: contract.demographics.age,
      ageUnit: contract.demographics.ageUnit,
      gender: legacy.gender,
      weightKg: contract.demographics.weightKg,
      presentingComplaint: contract.presentingComplaint,
      sampleHistory: legacy.sampleHistory,
      vitals: legacy.vitals,
      vitalsHistory: contract.vitalsHistory,
      investigations: [...contract.labs, ...contract.imaging].map(formatClinicalItemSafe).filter(Boolean),
      treatments: contract.drugs.map((d) =>
        typeof d === "string" ? { drugName: d, dose: "", route: "" } : d
      ),
      pediatricSafety: contract.pediatricSafety,
    };

    return res.json({
      success: true,
      data,
      extracted: contract,
      provider: aiRes.provider,
      model: aiRes.model,
      verificationStatus: aiRes.verificationStatus,
      requiresClinicianReview: aiRes.requiresClinicianReview,
      billing: billingSummary(aiRes),
    });
  };
}

// ── 3. Case Sheet / MATE Scribe Turn: POST /api/scribe-chat ──────────────────

export function createScribeChatHandler(deps: Phase2HandlerDeps = {}) {
  return async (req: AuthRequest, res: Response) => {
    if (!isCaseSheetEngineEnabled()) {
      if (deps.baselineHandler) return deps.baselineHandler(req, res);
      return res.status(501).json({ success: false, error: "Baseline handler not wired." });
    }

    const safeBody = stripClientGateOverrides(req.body || {});
    const userInput = typeof safeBody.userInput === "string" ? safeBody.userInput.trim() : "";
    if (!userInput) {
      return res.status(400).json({ success: false, error: "userInput is required for scribe chat turns." });
    }

    const db = deps.db || defaultDb;
    const locals: Record<string, any> =
      (res as any).locals && typeof (res as any).locals === "object"
        ? (res as any).locals
        : ((res as any).locals = {});
    locals.aiEngineBillingHandled = true;

    const uid = String(req.user?.uid || "").trim();
    const requestId = extractStableRequestId(req);
    const workspaceId = await resolveServerWorkspaceId(db, req);
    const caseWorkspaceId =
      typeof safeBody.caseWorkspaceId === "string" && safeBody.caseWorkspaceId.trim()
        ? safeBody.caseWorkspaceId.trim()
        : null;

    if (workspaceId && caseWorkspaceId && workspaceId !== caseWorkspaceId) {
      return res.status(403).json({
        success: false,
        code: "POLICY_BLOCKED",
        error: "Target case belongs to a different workspace and cannot be modified.",
        billing: { chargeable: false, reason: "policy_blocked" },
      });
    }

    const extractCfg = resolveSectionExecutionConfig("case_sheet", "case_sheet_extract");
    const qaCfg = resolveSectionExecutionConfig("case_sheet", "clinical_qa");

    let latestExtractRes: ClinicalAiResponse<any> | null = null;
    let latestReasoningRes: ClinicalAiResponse<any> | null = null;

    try {
      const turnRes = await processScribeChatTurn(
        userInput,
        safeBody.patientAgeYears ?? null,
        safeBody.caseContext || {},
        String(safeBody.caseId || "C-default"),
        Array.isArray(safeBody.messages) ? safeBody.messages : [],
        {
          callExtractionModel: async ({ deidentifiedInput, patientAgeYears, pendingClarification }) => {
            const taskId = safeBody.fromMate === true ? "mate_clinical_extract" : "case_sheet_extract";
            const aiRes = await executeClinicalAiTask<Record<string, any>>(
              {
                taskId,
                mode: extractCfg.mode,
                overrideModelLadder: extractCfg.overrideModelLadder,
                sourceText: deidentifiedInput,
                buildPrompt: (scrubbed) => ({
                  systemPrompt: buildCaseSheetSystemPrompt(pendingClarification),
                  userPrompt: `De-identified Clinical Turn:\n"""\n${scrubbed}\n"""`,
                }),
                context: {
                  uid: uid || null,
                  workspaceId,
                  caseWorkspaceId,
                  requestId: `${requestId}:extract`,
                  patientAgeYears: typeof patientAgeYears === "number" ? patientAgeYears : null,
                  establishedDemographics: safeBody.establishedDemographics,
                  isPediatric: typeof safeBody.isPediatric === "boolean" ? safeBody.isPediatric : undefined,
                },
              },
              deps.engineOptions
            );
            latestExtractRes = aiRes;
            if (!aiRes.ok || !aiRes.data) {
              throw new Error(aiRes.safeError?.message || "Clinical extraction validation failed.");
            }
            const contract = mapCaseSheetOutputToExtractionContract(aiRes.data, {
              patientAgeYears: typeof patientAgeYears === "number" ? patientAgeYears : null,
              establishedDemographics: safeBody.establishedDemographics,
            });
            return {
              ...aiRes.data,
              chiefComplaint: contract.chiefComplaint,
              presentingComplaint: contract.presentingComplaint,
              hpi: contract.hpi,
              symptoms: contract.symptoms,
              events: contract.events,
              vitals: contract.vitals,
              vitalsHistory: contract.vitalsHistory,
              allergies: contract.allergies,
              pastMedicalHistory:
                typeof contract.pastHistory === "string"
                  ? contract.pastHistory
                  : Array.isArray(contract.pastHistory)
                  ? contract.pastHistory.join(", ")
                  : null,
              pmh:
                typeof contract.pastHistory === "string"
                  ? contract.pastHistory
                  : Array.isArray(contract.pastHistory)
                  ? contract.pastHistory.join(", ")
                  : null,
              drugs: contract.drugs,
              treatment: contract.drugs.map(formatClinicalItemSafe).filter(Boolean),
              labs: contract.labs,
              imaging: contract.imaging,
              procedures: contract.procedures,
              plan: contract.plan,
              differentials: contract.differentials,
              diagnosis: contract.diagnosis,
              age: contract.demographics.age,
              sex: contract.demographics.sex,
              airway: contract.primarySurvey?.airway ?? null,
              breathing: contract.primarySurvey?.breathing ?? null,
              circulation: contract.primarySurvey?.circulation ?? null,
              disability: contract.primarySurvey?.disability ?? null,
              exposure: contract.primarySurvey?.exposure ?? null,
              generalExamination: contract.secondarySurvey?.general ?? contract.secondarySurvey?.generalExamination ?? null,
              cvsExamination: contract.secondarySurvey?.cvs ?? contract.secondarySurvey?.cvsExamination ?? null,
              respiratoryExamination: contract.secondarySurvey?.respiratory ?? contract.secondarySurvey?.respiratoryExamination ?? null,
              abdomenExamination: contract.secondarySurvey?.abdomen ?? contract.secondarySurvey?.abdomenExamination ?? null,
              cnsExamination: contract.secondarySurvey?.cns ?? contract.secondarySurvey?.cnsExamination ?? null,
              extremitiesExamination: contract.secondarySurvey?.extremities ?? contract.secondarySurvey?.extremitiesExamination ?? null,
              psychologicalAssessment: !contract.pediatricSafety.isPediatric
                ? (contract.secondarySurvey?.psychologicalAssessment ?? null)
                : null,
            } as any;
          },
          callClinicalReasoningModel: async ({ deidentifiedInput, caseContext, chatHistory }) => {
            const safeCase = deidentifyCaseDataForPrompt(caseContext || {});
            const historyBlock = Array.isArray(chatHistory) && chatHistory.length > 0
              ? chatHistory
                  .slice(-6)
                  .map((m: any) => `[${m?.role === "user" || m?.sender === "user" ? "Doctor" : "ErMate"}]: ${deidentifyText(String(m?.content || m?.text || "")).deidentified}`)
                  .join("\n")
              : "(First turn)";

            // Strictly Sonnet-only clinical Q&A policy (no OpenAI / no Gemini)
            const qaRes = await executeClinicalAiTask<{ text: string }>(
              {
                taskId: "clinical_qa",
                mode: qaCfg.mode,
                sourceText: deidentifiedInput,
                buildPrompt: (scrubbed) => ({
                  systemPrompt:
                    "You are an Emergency Medicine Clinical Decision Support assistant (Claude Sonnet ONLY). Respond with calibrated, conditional JSON {summary, differentials, watchFor, references}. Never invent patient facts.",
                  userPrompt: `CASE CONTEXT:\n${JSON.stringify(safeCase)}\n\nHISTORY:\n${historyBlock}\n\nDOCTOR QUESTION:\n"${scrubbed}"`,
                }),
                context: {
                  uid: uid || null,
                  workspaceId,
                  caseWorkspaceId,
                  requestId: `${requestId}:qa`,
                },
              },
              deps.engineOptions
            );
            latestReasoningRes = qaRes;
            if (!qaRes.ok || !qaRes.data?.text) {
              throw new Error(qaRes.safeError?.message || "Sonnet clinical reference unavailable.");
            }
            const rawText = qaRes.data.text;
            try {
              const clean = rawText.replace(/```json\n?|\n?```/g, "").trim();
              const parsed = JSON.parse(clean);
              return {
                summary: parsed.summary || rawText,
                differentials: Array.isArray(parsed.differentials) ? parsed.differentials : [],
                watchFor: Array.isArray(parsed.watchFor) ? parsed.watchFor : [],
                references: Array.isArray(parsed.references) ? parsed.references : [],
              };
            } catch {
              return {
                summary: rawText,
                differentials: [],
                watchFor: [],
                references: [],
              };
            }
          },
        },
        { includeReasoning: safeBody.includeReasoning === true }
      );

      const primaryAiRes = latestExtractRes || latestReasoningRes;
      const creditExempt = locals.creditCheckStatus === "free";
      const aiSucceededChargeably =
        primaryAiRes !== null &&
        primaryAiRes.ok === true &&
        primaryAiRes.verificationStatus === "verified_ai_success" &&
        primaryAiRes.billing.chargeable === true;

      // If extraction was attempted and failed (with no deterministic patch), reject honestly and charge 0
      const extractFailedHard =
        latestExtractRes !== null &&
        !latestExtractRes.ok &&
        turnRes.extractionMessage?.type === "error";

      if (extractFailedHard && !turnRes.reasoningMessage?.clinicalReasoning) {
        return res.status(failureHttpStatus(latestExtractRes!, false)).json({
          success: false,
          code: latestExtractRes!.safeError?.code || "CLINICAL_VALIDATION_FAILED",
          error:
            latestExtractRes!.safeError?.message ||
            "Could not extract validated clinical update.",
          verificationStatus: latestExtractRes!.verificationStatus,
          requiresClinicianReview: true,
          missingDocumentedFacts: latestExtractRes!.missingDocumentedFacts || [],
          billing: billingSummary(latestExtractRes!),
          ...turnRes,
        });
      }

      if (!creditExempt && db && uid && primaryAiRes && aiSucceededChargeably) {
        const singleTaskReq = {
          uid,
          workspaceId,
          taskId: primaryAiRes.taskId,
          requestId,
          action: "scribe_chat",
          cost: CREDIT_COSTS.scribe_chat,
          receipt: {
            ...primaryAiRes.billing,
            uid,
            workspaceId,
            requestId,
            idempotencyKey: undefined,
          },
        };
        // Rebuild deterministic idempotency key for outer requestId
        const { buildBillingIdempotencyKey } = await import("../aiEngine/billing.ts");
        singleTaskReq.receipt.idempotencyKey = buildBillingIdempotencyKey({
          uid,
          workspaceId,
          taskId: primaryAiRes.taskId,
          requestId,
        });
        await chargeCreditsIdempotently(db, singleTaskReq);
      }

      return res.json({
        success: true,
        pipelineVersion: "phase2-clinical-ai-engine",
        verificationStatus: primaryAiRes?.verificationStatus || "verified_ai_success",
        requiresClinicianReview: primaryAiRes?.requiresClinicianReview || false,
        provider: primaryAiRes?.provider,
        model: primaryAiRes?.model,
        billing: primaryAiRes
          ? billingSummary(primaryAiRes)
          : { chargeable: false, reason: "deterministic_fast_path", committed: false },
        ...turnRes,
      });
    } catch (err: any) {
      return res.status(503).json({
        success: false,
        error: sanitizeDiagnosticMessage(err?.message || "Scribe turn failed."),
        billing: { chargeable: false, reason: "all_providers_failed", committed: false },
      });
    }
  };
}

// ── 4. Discharge Summary Shared Engine Execution ─────────────────────────────

export function serializeCaseDataForDischarge(caseData: any): {
  sourceText: string;
  context: Omit<ClinicalAiContext, "uid" | "workspaceId" | "requestId">;
  patientName: string;
} {
  const rawName = typeof caseData?.patient?.name === "string" ? caseData.patient.name : "";
  const scrubbedObj = deidentifyCaseDataForPrompt(caseData || {});
  const lines: string[] = [];

  const age = caseData?.patient?.age ?? caseData?.pediatricDetails?.age;
  const gender = caseData?.patient?.gender;
  if (age != null) lines.push(`Age: ${age} years${caseData?.isPediatric ? " (PEDIATRIC)" : ""}`);
  if (gender) lines.push(`Gender: ${gender}`);
  const wt = caseData?.pediatricDetails?.weight ?? caseData?.pediatricDetails?.patientWeight ?? caseData?.weightKg;
  if (wt != null) lines.push(`Weight: ${wt} kg`);

  if (scrubbedObj?.patient?.presentingComplaint) {
    lines.push(`Chief Complaint: ${scrubbedObj.patient.presentingComplaint}`);
  }
  if (scrubbedObj?.sampleHistory?.symptoms) lines.push(`Symptoms: ${scrubbedObj.sampleHistory.symptoms}`);
  if (scrubbedObj?.sampleHistory?.hpi) lines.push(`HPI: ${scrubbedObj.sampleHistory.hpi}`);
  if (scrubbedObj?.sampleHistory?.allergies) lines.push(`Allergies: ${scrubbedObj.sampleHistory.allergies}`);
  if (scrubbedObj?.sampleHistory?.pastHistory) lines.push(`Past History: ${scrubbedObj.sampleHistory.pastHistory}`);
  if (scrubbedObj?.sampleHistory?.medications) lines.push(`Home Medications: ${scrubbedObj.sampleHistory.medications}`);
  if (scrubbedObj?.sampleHistory?.events || scrubbedObj?.events) {
    lines.push(`Events: ${scrubbedObj?.sampleHistory?.events || scrubbedObj?.events}`);
  }

  if (scrubbedObj?.vitals && typeof scrubbedObj.vitals === "object") {
    const v = scrubbedObj.vitals;
    const vParts = [
      v.bp ? `BP ${v.bp}` : "",
      v.hr != null ? `HR ${v.hr}` : "",
      v.rr != null ? `RR ${v.rr}` : "",
      v.spo2 != null ? `SpO2 ${v.spo2}%` : "",
      v.o2Delivery ? `on ${v.o2Delivery}` : "",
      v.temp != null ? `Temp ${v.temp}` : "",
      v.grbs != null ? `GRBS ${v.grbs}` : "",
      v.gcs != null ? `GCS ${v.gcs}` : "",
    ].filter(Boolean);
    if (vParts.length > 0) lines.push(`Vitals on Arrival: ${vParts.join(", ")}`);
  }

  if (scrubbedObj?.dispositionDetails?.dischargeVitals) {
    const dv = scrubbedObj.dispositionDetails.dischargeVitals;
    const dvParts = [
      dv.bp ? `BP ${dv.bp}` : "",
      dv.hr != null ? `HR ${dv.hr}` : "",
      dv.rr != null ? `RR ${dv.rr}` : "",
      dv.spo2 != null ? `SpO2 ${dv.spo2}%` : "",
      dv.temp != null ? `Temp ${dv.temp}` : "",
      dv.gcs != null ? `GCS ${dv.gcs}` : "",
    ].filter(Boolean);
    if (dvParts.length > 0) lines.push(`Vitals at Discharge: ${dvParts.join(", ")}`);
  }

  if (Array.isArray(scrubbedObj?.investigations) && scrubbedObj.investigations.length > 0) {
    lines.push(
      "Investigations:\n" +
        scrubbedObj.investigations
          .map((i: any) => `- ${i?.testName || i?.name || "Test"}: ${i?.result || i?.value || "Done"}`)
          .join("\n")
    );
  }
  if (Array.isArray(scrubbedObj?.treatments) && scrubbedObj.treatments.length > 0) {
    lines.push(
      "ER Treatments Given:\n" +
        scrubbedObj.treatments
          .map((t: any) => `- ${t?.drugName || t?.name || "Medication"} ${t?.dose || ""} ${t?.route || ""} ${t?.timeGiven || ""}`.trim())
          .join("\n")
    );
  }
  if (scrubbedObj?.progressNotes) lines.push(`Progress Notes: ${scrubbedObj.progressNotes}`);
  if (scrubbedObj?.provisionalPrimaryDiagnosis || scrubbedObj?.dischargeInfo?.primaryDiagnosis) {
    lines.push(
      `Provisional Diagnosis: ${scrubbedObj?.dischargeInfo?.primaryDiagnosis || scrubbedObj?.provisionalPrimaryDiagnosis}`
    );
  }
  if (scrubbedObj?.dischargeInfo?.conditionAtDischarge) {
    lines.push(`Condition at Discharge: ${scrubbedObj.dischargeInfo.conditionAtDischarge}`);
  }
  if (scrubbedObj?.dischargeInfo?.dispositionStatus || scrubbedObj?.dispositionDetails?.dispositionType) {
    lines.push(
      `Disposition: ${scrubbedObj?.dischargeInfo?.dispositionStatus || scrubbedObj?.dispositionDetails?.dispositionType}`
    );
  }
  if (scrubbedObj?.dischargeInfo?.dischargeMedications) {
    lines.push(`Discharge Medications: ${scrubbedObj.dischargeInfo.dischargeMedications}`);
  }

  return {
    sourceText: lines.join("\n"),
    patientName: rawName,
    context: {
      patientName: rawName || undefined,
      patientAgeYears: typeof age === "number" ? age : undefined,
      isPediatric: typeof caseData?.isPediatric === "boolean" ? caseData.isPediatric : undefined,
      caseWorkspaceId:
        typeof caseData?.workspaceId === "string"
          ? caseData.workspaceId
          : typeof caseData?.hospitalId === "string"
          ? caseData.hospitalId
          : undefined,
      sourceMetadata: {
        diagnosis: scrubbedObj?.dischargeInfo?.primaryDiagnosis,
        provisionalPrimaryDiagnosis: scrubbedObj?.provisionalPrimaryDiagnosis,
        progressNotes: scrubbedObj?.progressNotes,
        conditionAtDischarge: scrubbedObj?.dischargeInfo?.conditionAtDischarge,
        dischargeInfo: scrubbedObj?.dischargeInfo,
        dispositionDetails: scrubbedObj?.dispositionDetails,
      },
    },
  };
}

export function buildDischargeSystemPrompt(profileState?: string, hospitalName?: string): string {
  return [
    "You generate JCI/NABH compliant clinical Discharge Summaries in strictly valid JSON.",
    "MANDATORY CLINICAL INTEGRITY RULES:",
    "- Use ONLY facts explicitly documented in the source record. NEVER invent diagnoses, vitals, investigations, past history, or outcomes.",
    "- DISCHARGE MEDICATIONS RULE: `dischargeMedications` MUST come ONLY from an explicit outpatient discharge prescription or take-home medication order in the source. NEVER copy ER IV/stat/infusion treatments (e.g. noradrenaline, IV bolus, IV stat) into `dischargeMedications`. If none documented, return null or [].",
    "- Preserve arrival vitals (`vitalsOnArrival`) separately from discharge vitals (`vitalsAtDischarge`).",
    "- `courseInHospital` must be factual prose without section headings or SBAR labels.",
    profileState ? `Include standard emergency return guidance relevant to state: ${deidentifyText(profileState).deidentified}.` : "",
    hospitalName ? "Refer to the facility generically as 'our Emergency Department' without leaking hospital PHI." : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function formatContractToAiDischargeData(
  contract: DischargeDownstreamContract,
  caseData: any
) {
  const cleanCourse = stripDayMarkersDeep(contract.courseInHospital || "");
  const cleanDiag = stripDayMarkersDeep(contract.diagnosisAtDischarge || []);
  const cleanMeds = Array.isArray(contract.dischargeMedications)
    ? stripDayMarkersDeep(contract.dischargeMedications).join("\n")
    : "";

  return {
    primaryDiagnosis: cleanDiag[0] || caseData?.dischargeInfo?.primaryDiagnosis || caseData?.provisionalPrimaryDiagnosis || "",
    secondaryDiagnosis: cleanDiag.slice(1).join("; ") || caseData?.dischargeInfo?.secondaryDiagnosis || "",
    conditionAtDischarge: stripDayMarkersDeep(contract.conditionAtDischarge || ""),
    dischargeMedications: cleanMeds,
    followUpPlan: stripDayMarkersDeep(contract.followUpAdvice || ""),
    patientInstructions: stripDayMarkersDeep(contract.returnPrecautions || contract.followUpAdvice || ""),
    courseInHospital: cleanCourse,
    dischargeNarrative: cleanCourse,
    patientAdvice: stripDayMarkersDeep(
      contract.returnPrecautions ||
        "RETURN TO THE ER IMMEDIATELY if you experience worsening symptoms, breathing difficulty, chest pain, high fever, or severe dizziness."
    ),
    vitalsOnArrival: contract.vitalsOnArrival,
    vitalsAtDischarge: contract.vitalsAtDischarge,
    investigationsSummary: contract.investigationsSummary,
    treatmentSummary: contract.treatmentSummary,
    disposition: contract.disposition,
  };
}

export function formatDischargeContractToPlainSummary(contract: DischargeDownstreamContract): string {
  const sections: string[] = [];
  const complaints = Array.isArray(contract.presentingComplaints)
    ? contract.presentingComplaints.join(", ")
    : contract.presentingComplaints;
  if (complaints) sections.push(`PRESENTING COMPLAINTS:\n${complaints}`);
  if (contract.hpi) sections.push(`HISTORY OF PRESENT ILLNESS:\n${contract.hpi}`);
  if (contract.allergies) sections.push(`ALLERGIES:\n${contract.allergies}`);
  if (contract.pastHistory) {
    sections.push(
      `PAST HISTORY:\n${Array.isArray(contract.pastHistory) ? contract.pastHistory.join(", ") : contract.pastHistory}`
    );
  }
  if (contract.vitalsOnArrival) sections.push(`ARRIVAL VITALS:\n${JSON.stringify(contract.vitalsOnArrival)}`);
  if (contract.investigationsSummary) sections.push(`INVESTIGATIONS:\n${contract.investigationsSummary}`);
  if (contract.courseInHospital) sections.push(`COURSE IN HOSPITAL:\n${contract.courseInHospital}`);
  if (contract.diagnosisAtDischarge?.length) {
    sections.push(`DIAGNOSIS AT DISCHARGE:\n${contract.diagnosisAtDischarge.join("; ")}`);
  }
  if (contract.dischargeMedications?.length) {
    sections.push(`DISCHARGE MEDICATIONS:\n${contract.dischargeMedications.join("\n")}`);
  }
  if (contract.disposition) sections.push(`DISPOSITION:\n${contract.disposition}`);
  if (contract.followUpAdvice) sections.push(`FOLLOW-UP ADVICE:\n${contract.followUpAdvice}`);
  return sections.join("\n\n");
}

export function formatDischargeContractToEmrShape(contract: DischargeDownstreamContract) {
  return {
    age: contract.age != null ? `${contract.age}${contract.ageUnit ? ` ${contract.ageUnit}` : "y"}` : null,
    gender: contract.gender,
    presentingComplaints: Array.isArray(contract.presentingComplaints)
      ? contract.presentingComplaints.join(", ")
      : contract.presentingComplaints,
    hpi: contract.hpi,
    pastHistory: Array.isArray(contract.pastHistory) ? contract.pastHistory.join(", ") : contract.pastHistory,
    allergies: contract.allergies,
    primarySurvey: contract.primarySurvey,
    vitalsOnArrival: contract.vitalsOnArrival,
    vitalsAtDischarge: contract.vitalsAtDischarge,
    investigations: contract.investigationsSummary || contract.investigations,
    treatmentGiven: contract.treatmentSummary || contract.treatmentGiven.map(formatClinicalItemSafe).join("; "),
    diagnosisAtDischarge: contract.diagnosisAtDischarge.join("; "),
    dischargeMedications: Array.isArray(contract.dischargeMedications)
      ? contract.dischargeMedications.join("\n")
      : "",
    disposition: contract.disposition,
    conditionAtDischarge: contract.conditionAtDischarge,
    courseInHospital: contract.courseInHospital,
    followUpAdvice: contract.followUpAdvice,
    returnPrecautions: contract.returnPrecautions,
  };
}

// ── 5. Discharge: POST /api/ai-discharge ─────────────────────────────────────

export function createAiDischargeHandler(deps: Phase2HandlerDeps = {}) {
  return async (req: AuthRequest, res: Response) => {
    if (!isDischargeEngineEnabled()) {
      if (deps.baselineHandler) return deps.baselineHandler(req, res);
      return res.status(501).json({ success: false, error: "Baseline handler not wired." });
    }

    const safeBody = stripClientGateOverrides(req.body || {});
    const { caseData, profileState, hospitalName } = safeBody;
    if (!caseData || typeof caseData !== "object") {
      return res.status(400).json({ success: false, error: "caseData is required" });
    }

    const serialized = serializeCaseDataForDischarge(caseData);
    if (!serialized.sourceText.trim()) {
      return res.status(422).json({
        success: false,
        code: "EMPTY_SOURCE",
        error: "Insufficient documented clinical facts to generate a discharge summary.",
        billing: { chargeable: false, reason: "validation_failed" },
      });
    }

    const db = deps.db || defaultDb;
    const sysPrompt = buildDischargeSystemPrompt(profileState, hospitalName);

    const { aiRes, workspaceConflict } = await executeMeteredClinicalTask<Record<string, any>>({
      req,
      res,
      db,
      section: "discharge_summary",
      taskId: "discharge_summary",
      action: "ai_discharge",
      sourceText: serialized.sourceText,
      buildPrompt: (scrubbed) => ({
        systemPrompt: sysPrompt,
        userPrompt: `ER Case Record:\n${scrubbed}`,
      }),
      context: serialized.context,
      engineOptions: deps.engineOptions,
    });

    if (!aiRes.ok || !aiRes.data) {
      return res.status(failureHttpStatus(aiRes, workspaceConflict)).json({
        success: false,
        code: aiRes.safeError?.code || "DISCHARGE_SUMMARY_FAILED",
        error:
          aiRes.safeError?.message ||
          "Discharge summary failed clinical validation or AI availability. Complete clinician documentation manually.",
        verificationStatus: aiRes.verificationStatus,
        requiresClinicianReview: true,
        missingDocumentedFacts: aiRes.missingDocumentedFacts || [],
        billing: billingSummary(aiRes),
      });
    }

    const contract = mapDischargeOutputToContract(aiRes.data, aiRes.deidentifiedSource, serialized.context);
    const data = formatContractToAiDischargeData(contract, caseData);

    return res.json({
      success: true,
      data,
      contract,
      verificationStatus: aiRes.verificationStatus,
      requiresClinicianReview: aiRes.requiresClinicianReview,
      engine: aiRes.model,
      provider: aiRes.provider,
      fallback: aiRes.fallbackUsed,
      billing: billingSummary(aiRes),
    });
  };
}

// ── 6. Handover: POST /api/handover/compile-sheet (Claude Sonnet ONLY) ───────

export function createHandoverCompileSheetHandler(deps: Phase2HandlerDeps = {}) {
  return async (req: AuthRequest, res: Response) => {
    if (!isHandoverEngineEnabled()) {
      if (deps.baselineHandler) return deps.baselineHandler(req, res);
      return res.status(501).json({ success: false, error: "Baseline handler not wired." });
    }

    const safeBody = stripClientGateOverrides(req.body || {});
    const patients = safeBody.patients;
    if (!Array.isArray(patients) || patients.length === 0) {
      return res.status(400).json({ success: false, error: "No patient records provided for compilation." });
    }

    const originalById = new Map<string, any>();
    const processedPatients: any[] = [];
    const sourcePatients: HandoverSourcePatient[] = [];

    for (const p of patients) {
      const pid = String(p?.id || p?.sourceCaseId || `p-${processedPatients.length + 1}`);
      originalById.set(pid, p);
      const safe = toSafeHandoverAiInput(p);
      let safeNotes = safe.rawNotes;
      if (safeNotes && safeNotes.trim().length > 0) {
        safeNotes = reverseEMREntries(preprocessEMR(safeNotes));
      }
      const bed = String(p?.bedNo || p?.bed || safe.bed || "").trim();
      const combinedSource = [
        bed ? `Bed: ${bed}` : "",
        safe.ageGender ? `Demographics: ${safe.ageGender}` : "",
        safe.complaints ? `Complaints: ${safe.complaints}` : "",
        safe.history ? `PMH: ${safe.history}` : "",
        safe.allergies ? `Allergies: ${safe.allergies}` : "",
        safe.vitals ? `Vitals: ${safe.vitals}` : "",
        safe.assessment ? `Assessment: ${safe.assessment}` : "",
        safe.planDone ? `Done: ${safe.planDone}` : "",
        safe.planToBeDone ? `Pending: ${safe.planToBeDone}` : "",
        safeNotes ? `Notes: ${safeNotes}` : "",
      ]
        .filter(Boolean)
        .join("\n");

      processedPatients.push({
        ...safe,
        id: pid,
        bedNo: bed,
        rawNotes: safeNotes,
        chronologicalNotes: safeNotes,
      });
      sourcePatients.push({
        id: pid,
        caseId: typeof p?.sourceCaseId === "string" ? p.sourceCaseId : pid,
        bedNo: bed || undefined,
        eligible: true,
        sourceText: combinedSource || "Handover record",
      });
    }

    const db = deps.db || defaultDb;
    const { aiRes, workspaceConflict } = await executeMeteredClinicalTask<{ rows: any[] }>({
      req,
      res,
      db,
      section: "handover",
      taskId: "handover_compile",
      action: "handover_compile",
      sourceText: sourcePatients.map((sp) => `[ID:${sp.id} Bed:${sp.bedNo || "Unknown"}]\n${sp.sourceText}`).join("\n\n---\n\n"),
      buildPrompt: (scrubbed) => ({
        systemPrompt:
          "You are an expert emergency medical scribe compiling clinical shift handover rows (Claude Sonnet ONLY). Never use literal SBAR labels or placeholder strings. Preserve exact patient IDs and isolated per-patient facts. Return strictly valid JSON { rows: [...] }.",
        userPrompt: `Compile handover rows from these isolated patient records:\n${scrubbed}`,
      }),
      context: {
        sourcePatients,
        caseWorkspaceId: typeof safeBody.caseWorkspaceId === "string" ? safeBody.caseWorkspaceId : undefined,
      },
      engineOptions: deps.engineOptions,
    });

    if (!aiRes.ok || !aiRes.data) {
      return res.status(failureHttpStatus(aiRes, workspaceConflict)).json({
        success: false,
        code: aiRes.safeError?.code || "HANDOVER_COMPILE_FAILED",
        error: "AI refinement unavailable — the sheet keeps ErMate's own rows.",
        rows: [],
        verificationStatus: aiRes.verificationStatus,
        requiresClinicianReview: true,
        billing: billingSummary(aiRes),
      });
    }

    const finalRows = (aiRes.data.rows || []).map((row: any) => {
      const original = originalById.get(String(row.id)) || {};
      const processed = processedPatients.find((p) => p.id === String(row.id)) || {};
      const ident = getOriginalHandoverIdentity(original);
      return {
        ...row,
        id: row.id,
        name: ident.name,
        bed: ident.bed || row.bedNo || row.bed || "",
        complaints: row.complaints ?? processed.complaints ?? "",
        assessment: row.clinicalSummary || row.assessment || "",
        planDone: row.done || row.planDone || "",
        planToBeDone: Array.isArray(row.pendingTasks)
          ? row.pendingTasks.map(formatClinicalItemSafe).join("; ")
          : row.pendingTasks || row.planToBeDone || "",
        chronologicalNotes: processed.chronologicalNotes || "",
        rawNotes: processed.rawNotes || "",
      };
    });

    return res.json({
      success: true,
      rows: finalRows,
      modelUsed: aiRes.model,
      provider: aiRes.provider,
      verificationStatus: aiRes.verificationStatus,
      requiresClinicianReview: aiRes.requiresClinicianReview,
      billing: billingSummary(aiRes),
    });
  };
}

// ── 7. Handover: POST /api/handover-chat ─────────────────────────────────────

export function createHandoverChatHandler(deps: Phase2HandlerDeps = {}) {
  return async (req: AuthRequest, res: Response) => {
    if (!isHandoverEngineEnabled()) {
      if (deps.baselineHandler) return deps.baselineHandler(req, res);
      return res.status(501).json({ success: false, error: "Baseline handler not wired." });
    }

    const safeBody = stripClientGateOverrides(req.body || {});
    const messages = Array.isArray(safeBody.messages) ? safeBody.messages : [];
    const currentPatients = Array.isArray(safeBody.currentPatients) ? safeBody.currentPatients : [];

    const safeMessages = messages.slice(-20).map((m: any) => ({
      role: m?.role === "assistant" ? "assistant" : "user",
      content: deidentifyText(String(m?.content || m?.text || "").slice(0, 2000)).deidentified,
    }));

    const sourcePatients: HandoverSourcePatient[] = currentPatients.slice(0, 40).map((p: any, idx: number) => {
      const cleanP = deidentifyCaseDataForPrompt({
        bed: typeof p?.bed === "string" ? p.bed.slice(0, 24) : undefined,
        ageGender: typeof p?.ageGender === "string" ? p.ageGender.slice(0, 24) : undefined,
        complaint: typeof p?.complaint === "string" ? p.complaint.slice(0, 300) : undefined,
        status: typeof p?.status === "string" ? p.status.slice(0, 32) : undefined,
        treatment: typeof p?.treatment === "string" ? p.treatment.slice(0, 400) : undefined,
        pendingActions: typeof p?.pendingActions === "string" ? p.pendingActions.slice(0, 400) : undefined,
        allergies: typeof p?.allergies === "string" ? p.allergies.slice(0, 200) : undefined,
      });
      return {
        id: typeof p?.id === "string" ? p.id : `ho-chat-${idx + 1}`,
        bedNo: cleanP?.bed,
        eligible: true,
        sourceText: JSON.stringify(cleanP),
      };
    });

    const userTextSummary = safeMessages.map((m) => `${m.role}: ${m.content}`).join("\n");
    const db = deps.db || defaultDb;

    const { aiRes, workspaceConflict } = await executeMeteredClinicalTask<{
      replyText?: string;
      isReady?: boolean;
      rows: any[];
    }>({
      req,
      res,
      db,
      section: "handover",
      taskId: "handover_refine",
      action: "handover_chat",
      sourceText:
        sourcePatients.length > 0
          ? `${sourcePatients.map((sp) => `[ID:${sp.id} Bed:${sp.bedNo || "Unknown"}]\n${sp.sourceText}`).join("\n\n")}\n\nLatest Chat:\n${userTextSummary}`
          : userTextSummary,
      buildPrompt: (scrubbed) => ({
        systemPrompt:
          "You are an expert ER Clinical Lead coordinating shift handovers. Never use literal SBAR labels or placeholder names. Output strictly valid JSON with replyText, isReady, and rows array preserving exact bed/id bindings.",
        userPrompt: `De-identified Handover Conversation & Active Patients:\n${scrubbed}`,
      }),
      context: {
        sourcePatients: sourcePatients.length > 0 ? sourcePatients : undefined,
        caseWorkspaceId: typeof safeBody.caseWorkspaceId === "string" ? safeBody.caseWorkspaceId : undefined,
      },
      engineOptions: deps.engineOptions,
    });

    if (!aiRes.ok || !aiRes.data) {
      return res.status(failureHttpStatus(aiRes, workspaceConflict)).json({
        success: false,
        code: aiRes.safeError?.code || "HANDOVER_CHAT_FAILED",
        error:
          "Clinical handover assistant could not validate the response safely. Please continue entering patient details manually.",
        verificationStatus: aiRes.verificationStatus,
        requiresClinicianReview: true,
        billing: billingSummary(aiRes),
        data: {
          replyText: "I couldn't process that safely — please continue entering details manually.",
          isReady: false,
          extractedPatients: currentPatients,
        },
      });
    }

    const mapped = mapHandoverOutputToContract({ patients: aiRes.data.rows || [] });
    const extractedPatients = (aiRes.data.rows || []).map((r: any, idx: number) => {
      const cRow = mapped.canonicalRows[idx];
      return {
        bed: cRow?.bed || r.bedNo || r.bed || "Unknown",
        name: cRow?.bed || r.bedNo || "[PATIENT]",
        ageGender: r.ageGender || "",
        complaint: r.complaint || "",
        status: r.status || "Stable",
        treatment: cRow?.planDone || r.done || "",
        pendingActions: cRow?.planToBeDone || (Array.isArray(r.pendingTasks) ? r.pendingTasks.join(", ") : r.pendingTasks || ""),
        allergies: cRow?.allergies || r.allergies || "",
        receivingDoctor: "[DOCTOR]",
      };
    });

    return res.json({
      success: true,
      data: {
        replyText: aiRes.data.replyText || "Handover updated.",
        isReady: Boolean(aiRes.data.isReady),
        extractedPatients,
      },
      canonicalRows: mapped.canonicalRows,
      provider: aiRes.provider,
      model: aiRes.model,
      verificationStatus: aiRes.verificationStatus,
      requiresClinicianReview: aiRes.requiresClinicianReview,
      billing: billingSummary(aiRes),
    });
  };
}
