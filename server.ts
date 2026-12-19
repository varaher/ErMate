// Must be first: logs every AI vendor call (provider, model, tokens/audio, cost) for the admin portal.
import "./server/services/aiUsageHook.ts";
import express from "express";
import path from "path";
import fs from "fs";
import dotenv from "dotenv";
import PDFDocument from "pdfkit";
import { GoogleGenAI, Type } from "@google/genai";
import { createServer as createViteServer } from "vite";
import multer from "multer";
import { sarvamBatchTranscribe } from "./server/sarvamBatch.ts";
import { initSarvamRealtimeStream } from "./server/sarvamRealtimeStream.ts";
import { spawn } from "child_process";
import { detectNormalcyPhrases } from "./server/extraction.ts";

// Database and authentication imports
import { db } from "./src/db/index.ts";
import { db as firestoreAdmin } from "./src/lib/firebase-admin.ts";
import { cases, contributions, handovers, hospitalSubscriptions, teamMembers, users } from "./src/db/schema.ts";
import { eq, desc } from "drizzle-orm";
import { requireAuth, type AuthRequest } from "./src/middleware/auth.ts";
import { aiUsageContextMiddleware } from "./server/services/aiUsage.ts";
import adminRouter from "./server/routes/admin.routes.ts";
import { isVerifiedPlatformAdmin } from "./server/services/platformAdmin.ts";
import { sarvamOcr } from "./server/sarvamDocOcr.ts";
import { isBedOnlyName } from "./src/utils/handoverModel.ts";

// Learned AI rules change the instructions given to the AI for EVERY user,
// so only the verified platform admin may create, approve or delete them.
function requirePlatformAdmin(req: AuthRequest, res: express.Response, next: express.NextFunction) {
  // TEAM-A01: same verified check as the admin portal and Team APIs.
  if (!isVerifiedPlatformAdmin(req.user as any)) {
    return res.status(403).json({ success: false, error: "Only the ErMate platform admin can change AI learning rules." });
  }
  return next();
}
import { extractClinicalData, 
  extractHandoverData, 
  generateDischargeSummary, 
  generateDifferentials, 
  applyExaminationDefaults, 
  EXAM_DEFAULTS,
  preprocessEMR,
  reverseEMREntries,
  refineSymptomsText,
  refineEventsText,
  processSampleMedicationsAndPmh
} from "./server/extraction.ts";
import { interpretABG, deterministicAbgAnalysis } from "./server/aiDiagnosis.ts";
import { VOICE_EXTRACTION_PROMPT, extractFromTranscript } from "./server/voiceExtraction.ts";



import extractionRouter from "./server/routes/extraction.routes.ts";
import logbookRouter from "./server/routes/logbook.routes.ts";
import teamRouter from "./server/routes/team.routes.ts";
import mateRouter from "./server/routes/mate.routes.ts";
import protocolFlagsRouter from "./server/routes/protocolFlags.routes.ts";
import icuRouter from "./server/routes/icu.routes.ts";
import opdRouter from "./server/routes/opd.routes.ts";
import hpiRouter from "./server/routes/hpi.routes.ts";
import phase3cDiagnosticRouter from "./server/routes/phase3cDiagnostic.routes.ts";
import phase3dBenchmarkRouter from "./server/routes/phase3dBenchmark.routes.ts";

import { generateMortalityAudit, generateMortalityAuditDocx } from "./server/mortalityAudit.ts";
import { legacySqlGuard, buildSyncUserRecord, evaluateCreditGate, learningFeedbackRejectHandler, errorForLog } from "./server/legacyContainment.ts";
import { 
  extractPatternsFromUnprocessedFeedback, 
  getAllFeedbackCorrections, 
  getAllLearnedRules, 
  updateRuleStatus, 
  createManualLearnedRule, 
  deleteLearnedRule,
  getRelevantLearnedRules
} from "./server/learningService.ts";

import { processScribeChatTurn } from "./server/scribeChatTurn.ts";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { deidentifyText } from "./server/deidentify.ts";
import {
  deidentifyCaseDataForPrompt,
  sanitizeDiagnosticMessage,
  validateOutboundPayloadNoPhi,
} from "./server/aiEngine/privacy.ts";
import { stripDayMarkersDeep } from "./server/dayMarkers.ts";
import { isIcuPayload, buildIcuRoundsPrompt, ICU_ROUNDS_SYSTEM, buildIcuDiscussSystem } from "./server/icuDiscussPrompt.ts";
import { isOpdPayload, buildOpdDiscussSystem } from "./server/opdDiscussPrompt.ts";
import { extractUpdateTag, sanitizeChatUpdate } from "./src/utils/chatUpdateGuard.ts";
import { toSafeHandoverAiInput, getOriginalHandoverIdentity } from "./server/handoverAiInput.ts";
import { GEMINI_PRO_MODEL } from "./server/handover.ts"; // one Gemini Pro name (gemini-2.5-pro was shut down 16 Oct 2026)
import { convertAndChunkAudioToWav } from "./server/audioConvert.ts";
import { sarvamSpeechToText, sarvamSpeechToTextTranslate, isErMateAvailable } from "./server/sarvamClient.ts";
import { extractExplicitDischargeContext, isMedicationSupportedInContext } from "./server/dischargeSummary.ts";
import { deriveInitialCourseInHospital } from "./src/utils/dischargeSyncEngine.ts";
import { validateNarrativeFacts } from "./server/dischargeFactValidator.ts";
import { executeCaseDiscussionWithFailover, executeRoundsDebriefWithFailover } from "./server/aiProviderFailover.ts";

// Load environment variables
dotenv.config();

import { meterCredits } from "./server/services/creditMeter.ts";
import { apiRateLimit } from "./server/middleware/rateLimit.ts";
import paymentsRouter from "./server/routes/payments.ts";
import accountRouter from "./server/routes/account.routes.ts";
import {
  isCaseSheetEngineEnabled,
  isDischargeEngineEnabled,
  isHandoverEngineEnabled,
} from "./server/aiEngine/featureGates.ts";
import {
  createAiDischargeHandler,
  createHandoverChatHandler,
  createHandoverCompileSheetHandler,
  createScribeChatHandler,
  createScribeExtractHandler,
  createVoiceDictationHandler,
} from "./server/routes/phase2Handlers.ts";

const voiceDictationPhase2Handler = createVoiceDictationHandler();
const aiDischargePhase2Handler = createAiDischargeHandler();
const handoverChatPhase2Handler = createHandoverChatHandler();
const scribeExtractPhase2Handler = createScribeExtractHandler();
const scribeChatPhase2Handler = createScribeChatHandler();
const handoverCompileSheetPhase2Handler = createHandoverCompileSheetHandler();
const SCRIBE_EXTRACTION_GUARDRAILS = `

ERMATE CLINICAL EXTRACTION GUARDRAILS — THESE RULES OVERRIDE ANY CONFLICTING EXTRACTION BEHAVIOUR:

ZERO INVENTION
- Extract ONLY information explicitly present in the doctor's current transcript.
- Do not infer normal findings, negative findings, diagnoses, GCS totals, medications,
  procedures, history, psychology fields, or examination findings.
- If uncertain or contradictory, preserve the stated information rather than resolving it.

PRESENTING COMPLAINT
- chiefComplaint/presentingComplaint must contain the actual reason for presentation.
- Do not leave it empty when the doctor explicitly describes symptoms such as weakness,
  chest pain, fever, breathlessness, trauma, abdominal pain, etc.

GCS
- A component alone is NOT a total GCS.
- "GCS E4" means eye response E4 only.
- If only E4, V5, or M6 individually is stated, vitals.gcs MUST be null.
- Populate total GCS only when the doctor explicitly states a total such as "GCS 15"
  OR all three E/V/M components are explicitly available.
- Never convert E4 alone into GCS 15.

EVENTS PRECEDING
- events means the explicit pre-arrival event/circumstance immediately preceding presentation.
- Examples:
  "found lying on the floor at home",
  "two-wheeler hit by car",
  "snake bite while working in field",
  "chest pain started while climbing stairs",
  "found unconscious in bathroom".
- May use explicitly stated place/date/time together with that event.
- Do NOT use a symptom such as "amnesia", "pain", "nausea" or "weakness" by itself as events.
- Do NOT include ER treatment, investigations, consultations, observation or disposition.
- If there is no explicit preceding event, return null.

SECONDARY SURVEY — STRICT FIELD BOUNDARIES

generalExamination:
- ONLY general examination findings.
- Stop when CVS/systemic examination/respiratory/chest/abdomen/CNS/extremities starts.

cvsExamination:
- ONLY cardiovascular examination findings.
- Example: "S1 S2 normal".
- NEVER include chest expansion, respiratory findings, abdominal findings or CNS findings.

respiratoryExamination:
- ONLY respiratory/chest examination findings.
- Example: "normal chest expansion".
- NEVER include abdomen or CNS findings.

abdomenExamination:
- ONLY abdominal EXAMINATION findings.
- Example: "soft and non-distended", "suprapubic tenderness".
- The word "abdomen" appearing in an identification mark, scar, injury description,
  FAST finding, imaging report, procedure, history or any unrelated narrative MUST NOT
  start abdomenExamination.
- NEVER copy earlier transcript text into abdomenExamination.

cnsExamination:
- ONLY neurological/CNS examination findings.
- Preserve explicit weakness, power findings and contradictions exactly.
- If "no focal neurological deficit" is dictated AND focal weakness is also dictated,
  preserve both; do not silently resolve the contradiction.

extremitiesExamination:
- ONLY extremity examination findings.

PSYCHOLOGICAL ASSESSMENT
- Capture ONLY explicitly dictated psychological positives or negatives.
- Never replace a partial assessment with the word "Normal".
- Never invent:
  self-harm history,
  intent to harm others,
  psychiatric history,
  psychiatric treatment,
  support system,
  or "Notes: Normal"
  unless specifically stated.

INVESTIGATIONS VS TREATMENT
- Imaging tests belong only under investigations/imaging.
- Monitoring, medications, observation and symptomatic management are treatment/plan,
  not imaging.
- Do not place treatment text inside CT/X-ray/MRI/USG fields.

ECG
- If the doctor only says "ECG" or "ECG done", record that ECG was obtained/done.
- Do not invent rhythm or interpretation.

NORMAL STATEMENTS
- A finding may be treated as normal only within the exact scope the doctor called normal.
- "Breathing normal" applies to breathing only.
- "Secondary survey normal" may represent the approved secondary-survey normal template.
- Do not extend a normal statement into unrelated sections.
`;

const app = express();
const PORT = 3000;

// Ties every AI vendor call to the doctor and route that caused it (see server/services/aiUsage.ts).
app.use(aiUsageContextMiddleware);

app.use("/api/payments/webhook", express.raw({ type: "application/json" }));

app.use("/api", apiRateLimit());
app.use(express.json({ limit: "10mb" }));
app.use("/api/payments", paymentsRouter);
app.use("/api/account", accountRouter);
app.use(extractionRouter);
app.use("/api/logbook", logbookRouter);
app.use("/api/team", teamRouter);
app.use("/api/admin", adminRouter);
app.use("/api/mate", mateRouter);
app.use("/api/protocol-flags", protocolFlagsRouter);
app.use("/api/case-sheet", hpiRouter); // HPI written from the whole case (server/caseSummaryHpi.ts)
app.use("/api/internal/phase3c", phase3cDiagnosticRouter); // Permanently disabled (HTTP 410)
app.use("/api/internal/phase3d", phase3dBenchmarkRouter); // Preview-only & verified owner-restricted
app.use(icuRouter);
app.use(opdRouter);
const upload = multer({ storage: multer.memoryStorage() });

// Lazy initializer for Anthropic Claude
let anthropicClientInstance: Anthropic | null = null;
function getAnthropicClient(): Anthropic | null {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey || apiKey.trim() === "" || apiKey === "MY_ANTHROPIC_API_KEY") return null;
  if (!anthropicClientInstance) {
    anthropicClientInstance = new Anthropic({ apiKey });
  }
  return anthropicClientInstance;
}

// Lazy initializer for OpenAI
let openaiClientInstance: OpenAI | null = null;
function getOpenAIClient(): OpenAI | null {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey || apiKey.trim() === "") return null;
  if (!openaiClientInstance) {
    openaiClientInstance = new OpenAI({ apiKey });
  }
  return openaiClientInstance;
}

// Lazy initializer for Google GenAI
let aiInstance: GoogleGenAI | null = null;
function getAI(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY" || apiKey.trim() === "") {
    throw new Error("GEMINI_API_KEY is not configured. Please add your Gemini API key in the Secrets panel in AI Studio.");
  }
  if (!aiInstance) {
    const rawInstance = new GoogleGenAI({
      apiKey: apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });

    const originalGenerateContent = rawInstance.models.generateContent.bind(rawInstance.models);

    // Override with a robust retry proxy to intercept transient errors (like 503 UNAVAILABLE or 429 RESOURCE_EXHAUSTED)
       rawInstance.models.generateContent = async function (this: any, ...args: any[]) {
      let lastError: any = null;
      let delay = 1000;
      // Only used as a retry ladder for transient failures — never applied on the
      // first attempt, and never overrides a model the caller explicitly requested
      // unless that exact model itself starts failing.
      const retryModelList = ["gemini-2.0-flash", "gemini-1.5-flash"];
      const originallyRequestedModel = args[0] && typeof args[0] === "object" ? args[0].model : undefined;

      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          return await originalGenerateContent(...args);
        } catch (err: any) {
          lastError = err;
          const status = err.status || err.statusCode || (err.error && err.error?.code);
          const rawErrStr = String(err.message || err);
          const errMsgLower = rawErrStr.toLowerCase();
          
          const isRateLimit = status === 429 || 
            errMsgLower.includes("429") || 
            errMsgLower.includes("exhausted") ||
            errMsgLower.includes("rate limit") ||
            errMsgLower.includes("quota");
            
          const isUnavailable = status === 503 || 
            errMsgLower.includes("503") || 
            errMsgLower.includes("unavailable") || 
            errMsgLower.includes("overloaded") || 
            errMsgLower.includes("high demand");

          const isNotFoundOrDeprecated = status === 404 ||
            errMsgLower.includes("404") ||
            errMsgLower.includes("not found") ||
            errMsgLower.includes("no longer available") ||
            errMsgLower.includes("deprecated");
            
          const isTransient = isRateLimit || isUnavailable || isNotFoundOrDeprecated || !status || status >= 500;
          
          if (isTransient && status !== 401 && status !== 403) {
            console.warn(`[AI] Primary (Gemini) attempt ${attempt} failed (${status || "unknown status"}). Message:`, rawErrStr.substring(0, 150));
            
                       // Dynamic retry fallback — only rotate within retryModelList if the
            // ORIGINALLY requested model was itself one of these two. If the caller
            // asked for a different, specific Gemini model (e.g. gemini-2.5-flash,
            // gemini-2.5-pro), retry that exact same model — never silently swap it.
            if (args[0] && typeof args[0] === "object" && originallyRequestedModel && retryModelList.includes(originallyRequestedModel)) {
              const currentModel = args[0].model || originallyRequestedModel;
              const nextIdx = (retryModelList.indexOf(currentModel) + 1) % retryModelList.length;
              const nextModel = retryModelList[nextIdx];
              console.warn(`[AI] Dynamic Gemini model switch: '${currentModel}' -> '${nextModel}'`);
              args[0].model = nextModel;
            } else {
              console.warn(`[AI] Retrying same model '${originallyRequestedModel}' (attempt ${attempt + 1})`);
            }

            await new Promise((resolve) => setTimeout(resolve, delay));
            delay *= 1.5;
          } else {
            throw err;
          }
        }
      }

      // Format lastError into clean human readable message if all retries failed
      let cleanMsg = lastError?.message || "Gemini service temporarily unavailable.";
      if (typeof cleanMsg === "string" && (cleanMsg.includes("RESOURCE_EXHAUSTED") || cleanMsg.includes("429") || cleanMsg.includes("quota"))) {
        cleanMsg = "Gemini API rate limit or quota reached. Please wait a few seconds before trying again.";
      }
      throw new Error(cleanMsg);
    } as any;

    aiInstance = rawInstance;
  }
  return aiInstance;
}

// API Routes

import { getFfmpegPath } from "./server/ffmpegPath.ts";
const APP_VERSION = "3.3.0";
const BUILD_TIMESTAMP = new Date().toISOString();

function checkFfmpeg() {
  try {
    getFfmpegPath();
    return true;
  } catch (e) {
    return false;
  }
}

// Version & Build Info Endpoint
app.get("/api/version", (req, res) => {
  res.json({
    version: APP_VERSION,
    buildTime: BUILD_TIMESTAMP,
    updatedAt: BUILD_TIMESTAMP,
        releaseNotes: "ErMate v3.3.0: MATE critical alerts (pop-up + voice, repeats every 15 min),ErMate Teams with rota sharing, new Team page, MATE auto bed, WhatsApp share .",
    ffmpegAvailable: checkFfmpeg()
  });
});

// Health Check
app.get("/api/health", (req, res) => {
  const hasKey = !!process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== "MY_GEMINI_API_KEY";
  const hasSarvamKey = !!process.env.SARVAM_API_KEY && process.env.SARVAM_API_KEY !== "MY_SARVAM_API_KEY";
  const hasAnthropicKey = !!process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_API_KEY !== "MY_ANTHROPIC_API_KEY";
  res.json({ 
    status: "ok", 
    version: APP_VERSION,
    buildTime: BUILD_TIMESTAMP,
    geminiConfigured: hasKey, 
    sarvamConfigured: hasSarvamKey,
    anthropicConfigured: hasAnthropicKey,
    ffmpegAvailable: checkFfmpeg(),
    ffmpegSource: "ffmpeg-static",
       pipelineConfig: {
      transcription: "Sarvam v3 (sole engine, no fallback, by design)",
      voiceExtraction: "GPT-4o-mini (Primary) / Claude Haiku (Fallback) [NOT Gemini]",
      handoverExtractionShort: "Claude Haiku (Primary) / Gemini Flash (Fallback)",
      handoverExtractionLong: "Claude Sonnet (Primary) / Gemini Pro (Fallback)",
      dischargeSummary: "Claude Sonnet (Primary) / GPT-4o (Fallback) [NOT Gemini]",
      clinicalDiscussion: "Claude Sonnet ONLY (Fallback: None)",
      differentialDiagnosis: "Claude Sonnet ONLY (Fallback: None)",
      bedsideVision: "Gemini Vision",
      medicalLiterature: "Gemini Search Grounding",
      quickCorrections: "Gemini Flash",
      translation: "Gemini Flash"
    }
  });
});

// Helper to sanitize any backend error before returning to client/physician
function getFriendlyErrorMessage(err: any): string {
  if (!err) return "Processing busy — try again shortly";
  const rawStr = typeof err === "string" ? err : (err?.message || JSON.stringify(err || {}));
  const lower = rawStr.toLowerCase();

  if (
    lower.includes("resource_exhausted") ||
    lower.includes("429") ||
    lower.includes("quota") ||
    lower.includes("rate limit") ||
    lower.includes("overloaded") ||
    lower.includes("generativelanguage") ||
    lower.includes("{") ||
    lower.includes("}") ||
    lower.includes("asr transcription failed") ||
    lower.includes("status code") ||
    lower.includes("typeerror") ||
    lower.includes("syntaxerror")
  ) {
    return "Processing busy — try again shortly";
  }

  return rawStr.length > 90 ? "Processing busy — try again shortly" : rawStr;
}



// ROUTE-16 FIX (Sept 2026): callClaudeTextAPI() has been removed. It was
// dead code — no route in this file called it — but its fallback chain
// (Claude -> GPT-4o-mini -> Gemini 2.0 Flash) directly violated Rule 1
// (Clinical Q&A / text reasoning must never fall back to Gemini). Left
// in place, it was a landmine: any future edit that accidentally wired
// a route to this helper instead of callClaudeSonnetOnly would silently
// reintroduce the exact violation that has already happened three times
// per the audit history. Removed outright rather than left unused.
// P FIX (Sept 2026): removed the module-level isAnthropicDisabled latch.
// It previously turned a single transient 400/401/402/404 into a
// PERMANENT, process-wide outage of every Claude Sonnet route until the
// server was manually restarted — worse than the error it guarded
// against. The key is now checked fresh on every call; a failure here
// falls through to the caller's existing honest-failure message only,
// same as every other route in this file.

async function callClaudeSonnetHandover(prompt: string, systemInstruction: string): Promise<any> {
  return await callClaudeSonnetOnly(prompt, systemInstruction, true);
}

// Dedicated helper for Clinical Reasoning & Q&A
async function callClaudeSonnetOnly(prompt: string, systemInstruction: string, expectJson: boolean = false): Promise<any> {
   const safePrompt = deidentifyText(prompt).deidentified;

  const anthropicKey = process.env.ANTHROPIC_API_KEY;
  if (!anthropicKey || anthropicKey.trim() === "" || anthropicKey === "MY_ANTHROPIC_API_KEY") {
    return null;
  }

  const sonnetModels = [
    "claude-sonnet-4-6",
    "claude-sonnet-4-5-20250929"
  ];

  for (const modelName of sonnetModels) {
    try {
      console.log(`[Clinical Reasoning] Querying Claude Sonnet model ${modelName}...`);
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 25000);
      const response = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": anthropicKey,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json"
        },
        signal: controller.signal,
        body: JSON.stringify({
                    model: modelName,
          max_tokens: 4096,
          temperature: 0.0,
          system: expectJson 
            ? systemInstruction + " IMPORTANT: Return ONLY valid raw JSON with no preamble, markdown code fences, or formatting wrapper."
            : systemInstruction,
          messages: [
            {
              role: "user",
              content: safePrompt
            }
          ]
        })
      });
      clearTimeout(timeoutId);

      if (response.ok) {
        const data = await response.json();
        const contentText = data.content?.[0]?.text || "";
        console.log(`[Clinical Reasoning] Claude Sonnet (${modelName}) succeeded ✓`);
        if (!expectJson) return contentText;
        const cleanJson = contentText.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/\s*```$/, "").trim();
        try {
          return JSON.parse(cleanJson);
        } catch {
          return { replyText: contentText, text: contentText };
        }
          } else {
        const errText = await response.text();
        console.warn(`[Clinical Reasoning] Claude Sonnet (${modelName}) status ${response.status}: ${errText}`);

        // 401 (bad key) / 402 (insufficient credit) apply regardless of
        // which model is called — no point retrying a second model with
        // the same key. 400/404 can be model-specific (e.g. a deprecated
        // model name), so let the loop try the next model in that case
        // instead of giving up on the whole request.
        if (response.status === 401 || response.status === 402 || errText.includes("credit balance") || errText.includes("invalid_x_api_key")) {
          console.warn("[Clinical Reasoning] Anthropic API key or credit issue on this request — not retrying with another model.");
          break;
        }
      }
    } catch (err: any) {
      console.warn(`[Clinical Reasoning] Claude Sonnet (${modelName}) exception:`, err?.message || err);
    }
  }

  return null;
}

// Helper for shared transcription logic (Layer 3)
async function performTranscription(file: Express.Multer.File, languageCode: string, model: string, mode: string = "translate"): Promise<{ success: boolean; transcript: string; method: string }> {
  if (file.size < 500) {
    throw new Error("Audio capture too short. Please dictate for a longer duration.");
  }

  const sarvamKey = process.env.SARVAM_API_KEY || process.env.SARVAM_AI_API_KEY;
  if (!sarvamKey || sarvamKey === "MY_SARVAM_API_KEY" || sarvamKey.trim() === "") {
    throw new Error("ErMate Voice API key is missing or invalid. Transcription is disabled.");
  }

  // Maximum size 50MB
  if (file.size > 50 * 1024 * 1024) {
    throw new Error("Voice dictation audio size exceeds the 50MB limit.");
  }

  let chunks: { buffer: Buffer; filename: string }[] = [];
  try {
    const conversionResult = await convertAndChunkAudioToWav(file.buffer, file.originalname || "recording.webm");
    chunks = conversionResult.chunks;
    if (conversionResult.conversionFailed) {
      console.warn(`[Transcription] Audio conversion FAILED, using raw unconverted audio: ${conversionResult.reason}`);
    }
  } catch (convErr: any) {
    console.warn(`[Transcription] FFmpeg conversion/chunking failed: ${convErr.message}`);
    chunks = [{ buffer: file.buffer, filename: file.originalname || "recording.webm" }];
  }
  if (chunks.length === 0) {
    chunks = [{ buffer: file.buffer, filename: file.originalname || "recording.webm" }];
  }

   // REVERTED (Sept 2026): a Gemini 2.0 Flash audio fallback was added here
  // that sent raw, unredacted patient audio (base64, pre-transcription,
  // therefore pre-de-identification — de-identifyText() can only run on
  // text, never on audio) to Google's non-Indian infrastructure whenever
  // Sarvam failed. This directly violated the locked model matrix
  // ("Voice Transcription: Sarvam Saaras v3, sole engine, no fallback")
  // and the DPDP "patient data never leaves India" commitment. Reverted
  // to the original honest-failure design. The real root cause of the
  // Sarvam rejection that motivated this fallback was traced to ffmpeg
  // not being installed in the Cloud Run container (see audioConvert.ts
  // header) — fix that directly rather than routing patient audio
  // through a second vendor.
  let finalTranscript = "";
  try {
    console.log(`[Transcription] Processing ${chunks.length} chunks via ErMate Voice API`);
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      console.log(`[Transcription] Querying chunk ${i + 1}/${chunks.length}`);
      const result = await sarvamSpeechToTextTranslate(chunk.buffer, chunk.filename, mode);
      if (result && result.transcript) {
        finalTranscript += result.transcript.trim() + " ";
      }
    }
  } catch (err: any) {
    console.error(`[Transcription] Sarvam Voice exception: ${err.message}. No fallback — Sarvam is the sole transcription engine by deliberate design.`);
    // Vendor error text stays in the server log above; clinicians get a plain retry message.
    throw new Error("Voice transcription is temporarily unavailable. Please try dictating again.");
  }

  if (!finalTranscript.trim()) {
    throw new Error("No speech was detected in the recording. Please try dictating again, speaking clearly and close to the microphone.");
  }
  return {
    success: true,
    transcript: finalTranscript.trim(),
    method: "ermate_voice"
  };
}

// 4a. Legacy endpoint proxy (Layer 3 compliant)


app.post("/api/sarvam-asr", requireAuth, meterCredits("stt", () => firestoreAdmin), upload.single("file"), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, error: "No audio file provided." });
  }

  const model = req.body.model || "saaras:v3";
  const language_code = req.body.language_code || "en-IN";

  try {
    const result = await performTranscription(req.file, language_code, model);
    res.json(result);
  } catch (error: any) {
    console.error("ASR Controller Error:", error);
    res.status(error.message.includes("too short") ? 400 : 500).json({
      success: false,
      error: error.message || "An error occurred during speech transcription."
    });
  }
});


// Requested /api/sarvam/transcribe endpoint
app.post("/api/sarvam/transcribe", requireAuth, meterCredits("stt", () => firestoreAdmin), upload.single("file"), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, error: "No audio file provided." });
  }
  const model = req.body.model || "saaras:v3";
  const language_code = req.body.language_code || "en-IN";
  const mode = req.body.mode || "translate";
  try {
    const result = await performTranscription(req.file, language_code, model, mode);
    res.json(result);
  } catch (error: any) {
    console.error("ASR Controller Error:", error);
    res.status(error.message.includes("too short") ? 400 : 500).json({
      success: false,
      error: error.message || "An error occurred during speech transcription."
    });
  }
});



// 4c. True Batch STT Fallback
app.post("/api/sarvam/batch-transcribe", requireAuth, meterCredits("stt", () => firestoreAdmin), upload.single("file"), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, error: "No audio file provided." });
  }
  const mode = req.body.mode || "translate";
  try {
    const result = await sarvamBatchTranscribe(req.file.buffer, req.file.originalname || "dictation.webm", mode);
    res.json(result);
  } catch (error: any) {
    console.error("Batch ASR Error:", error);
    res.status(500).json({
      success: false,
      error: error.message || "An error occurred during batch speech transcription."
    });
  }
});


// 4b. Upgraded Unified Transcription Endpoint (Layer 3)
app.post("/api/voice/transcribe", requireAuth, meterCredits("stt", () => firestoreAdmin), upload.single("file"), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, error: "No audio file provided." });
  }

  const model = req.body.model || "saaras:v3";
  const language_code = req.body.language_code || "en-IN";

  try {
    const result = await performTranscription(req.file, language_code, model);
    res.json(result);
  } catch (error: any) {
    console.error("ASR Controller Error:", error);
    res.status(error.message.includes("too short") ? 400 : 500).json({
      success: false,
      error: error.message || "An error occurred during speech transcription."
    });
  }
});

// Clinical Summary Generator using Claude Sonnet
async function generateClinicalSummary(extracted: Record<string, any>): Promise<{
  summary: string;
  workingDiagnosis: string[];
  keyPoints: string[];
  references: string[];
  alerts: string[];
}> {
  const complaint = extracted.presentingComplaint || extracted.chiefComplaint || "Acute presentation";
  const ageSex = `${extracted.age || 'Adult'}${extracted.gender || extracted.sex ? ' ' + (extracted.gender || extracted.sex) : ''}`;
  const bp = extracted.vitals?.bp || "120/80";
  const hr = extracted.vitals?.hr || "80";

  const prompt = `
You are an Emergency Medicine Senior Consultant at an Indian tertiary hospital.
Analyze the following documented clinical case and generate a high-yield post-dictation summary for the ED team.

CASE DATA:
${JSON.stringify({
  patientName: extracted.patientName || extracted.name || "Patient",
  age: extracted.age,
  gender: extracted.gender || extracted.sex,
  complaint,
  vitals: extracted.vitals,
  sampleHistory: extracted.sampleHistory,
  primaryAssessment: extracted.primaryAssessment,
  treatment: extracted.progressNotes || extracted.treatment
}, null, 2)}

Return ONLY a JSON object:
{
  "summary": "2-3 sentence clinical overview of presentation and initial stabilization",
  "workingDiagnosis": ["Primary Working Diagnosis", "Secondary differential if pertinent"],
  "keyPoints": [
    "Most important practical management point",
    "Time-sensitive intervention if needed",
    "Key investigation to not miss",
    "Common clinical pitfall to avoid"
  ],
  "references": [
    "Tintinalli's Emergency Medicine 9th Ed — Chapter XX: [Topic]",
    "Rosen's Emergency Medicine 9th Ed — Chapter XX: [Topic]",
    "ACC/AHA or ESC or WHO Relevant Guidelines"
  ],
  "alerts": [
    "Time-critical red flag alert if any (empty array if stable)"
  ]
}
`;

  const sysInstruction = "You are a Senior Emergency Medicine Consultant generating a post-dictation clinical summary.";

  try {
    const claudeResult = await callClaudeSonnetOnly(prompt, sysInstruction, true);
    if (claudeResult) {
      return claudeResult;
    }
  } catch (error) {
    console.error("Clinical summary error:", error);
  }
  return {
    summary: "",
    workingDiagnosis: [],
    keyPoints: [],
    references: [],
    alerts: []
  };
}

// 1.5. Lens & Eye / Airway Bedside AI Diagnostic Report Generator

// ABG Interpretation
app.post("/api/interpret-abg", requireAuth, meterCredits("interpret_abg", () => firestoreAdmin), async (req: AuthRequest, res) => {
  const { abgValues, patientContext } = req.body;
  try {
    const interpretation = await interpretABG(abgValues, patientContext);
    const deterministic = deterministicAbgAnalysis(abgValues);
    res.json({
      success: true,
      interpretation,
      diagnosis: deterministic?.diagnosis || interpretation.split("\n\n")[0] || interpretation,
      clinicalInterpretation: deterministic?.fullText || interpretation,
      calculatedAnionGap: deterministic?.calculatedAnionGap ?? null,
      isAbnormal: deterministic?.isAbnormal ?? true
    });
  } catch (error: any) {
    console.error("ABG interpretation error:", error);
    res.status(500).json({ error: error?.message || "Failed to interpret ABG" });
  }
});


// 1. AI Clinical Decision Support (CDS) / Differential Diagnosis (Locked to Claude Sonnet)
app.post("/api/clinical-decision-support", requireAuth, meterCredits("decision_support", () => firestoreAdmin), async (req: AuthRequest, res) => {
  const { patient, history, vitals, primaryAssessment } = req.body;
  const prompt = `
    You are an Emergency Medicine expert Clinical Decision Support assistant (Claude Sonnet).
    Analyze the following patient data and generate a JSON array of 3-5 potential differential diagnoses.
    Label each as "CONSISTENT", "POSSIBLE", or "LESS LIKELY".
    Provide brief medical reasoning, citations (e.g. PubMed, WikEM, PALS/ATLS guidelines), and suggested next steps (investigations/treatment).
    
    Patient Demographics & Complaint:
    - Name: ${patient?.name || "Unknown"}
    - Age: ${patient?.age || "Unknown"} years
    - Gender: ${patient?.gender || "Unknown"}
    - Presenting Complaint: ${patient?.presentingComplaint || "Not specified"}
    - Triage Category: ${patient?.triageCategory || "Not specified"}
    
    Vitals:
    - BP: ${vitals?.bp || "Not recorded"}
    - HR: ${vitals?.hr || "Not recorded"} bpm
    - SpO2: ${vitals?.spo2 || "Not recorded"}%
    - RR: ${vitals?.rr || "Not recorded"} /min
    - Temp: ${vitals?.temp || "Not recorded"}°C
    - GCS: ${vitals?.gcs || "Not recorded"}
    
    History (SAMPLE):
    - Signs & Symptoms: ${history?.symptoms || "Not recorded"}
    - Allergies: ${history?.allergies || "Not recorded"}
    - Medications: ${history?.medications || "Not recorded"}
    - Past History: ${history?.pastHistory || "Not recorded"}
    
    Primary Assessment (ABCDE):
    - Airway: ${primaryAssessment?.airway || "Not recorded"}
    - Breathing: ${primaryAssessment?.breathing || "Not recorded"}
    - Circulation: ${primaryAssessment?.circulation || "Not recorded"}
    - Disability: ${primaryAssessment?.disability || "Not recorded"}
    - Exposure: ${primaryAssessment?.exposure || "Not recorded"}
    
    Return ONLY a valid JSON array of objects with keys: "diagnosis", "status", "reasoning", "citations" (array of strings), "nextSteps" (array of strings).
  `;
  
  try {
    const sysInstruction = "You are a clinical decision support system for emergency room physicians. Return strictly valid JSON array.";
    const claudeResult = await callClaudeSonnetOnly(prompt, sysInstruction, true);
    if (claudeResult && Array.isArray(claudeResult) && claudeResult.length > 0) {
      return res.json({ success: true, data: claudeResult, model: "claude-sonnet-4-6" });
    }
    
    return res.json({ success: false, error: "Clinical assistant busy — try again in a moment", reply: "Clinical assistant busy — try again in a moment" });
  } catch (error) {
    console.error("[Clinical Reasoning] CDS Error:", error?.message || error);
    return res.json({ success: false, error: "Clinical assistant busy — try again in a moment", reply: "Clinical assistant busy — try again in a moment" });
  }
});

app.post("/api/lens-report", requireAuth, meterCredits("lens_report", () => firestoreAdmin), async (req: AuthRequest, res) => {
  const { pupilSize, activeFilter, activeOverlay, mallampatiClass, clinicalObservations } = req.body;

  try {
    const ai = getAI();
    const prompt = `
      You are an expert Emergency Medicine consultant and neuro-ophthalmologist / airway specialist.
      Generate a professional bedside clinical diagnostic report based on the following findings from the Lens / Mirror diagnostic tool.

      Diagnostic Mode: ${activeOverlay === "pupil" ? "Pupillary Sizing & Reactivity Scale" : "Mallampati Airway Classification"}
      
      ${activeOverlay === "pupil" ? `
      - Matched Pupil Size: ${pupilSize} mm
      - Active Filter Used: ${activeFilter} (e.g. Cobalt blue filter helps detect corneal abrasions, Contrast enhances scleral vessels)
      ` : `
      - Matched Mallampati Airway Class: ${mallampatiClass}
      `}

      Clinical Observations / Notes provided by user:
      "${clinicalObservations || "No manual observations provided."}"

      Please generate a comprehensive, highly structured medical report in standard Markdown format. It must include:
      1. **EXECUTIVE SUMMARY**: A concise, clear summary of the matched anatomical size or grade.
      2. **CLINICAL CORRELATIONS & SIGNIFICANCE**: What does this measurement typically correlate with in an Emergency Department setting? (e.g., if pupil size is 1-2mm, discuss miosis/opiates/organophosphates; if 7-8mm, discuss mydriasis/brain herniation/trauma/CN III palsy; if Mallampati Class III or IV, discuss difficult intubation risk, ATLS guidelines, and need for video laryngoscopy / backup).
      3. **DIAGNOSTIC RECOMMENDATIONS**: Next clinical steps (e.g., checking light reflexes consensual vs direct, fluorescein dye if cobalt filter used, preparation for difficult airway cart if Class III/IV).
      4. **CONTINGENCY / RED FLAG WARNINGS**: Key red flags for the clinician to monitor closely.

      Keep the tone highly professional, precise, and educational. Add clean bullet points and markdown headers.
    `;

    const response = await ai.models.generateContent({
      model: "gemini-2.0-flash",
      contents: prompt,
    });

    res.json({
      success: true,
      report: response.text?.trim() || ""
    });
  } catch (error: any) {
    console.error("Lens Report AI Error:", error);
    // Dynamic fallback so users get a clean experience even without API key configured
    let fallbackReport = "";
    if (activeOverlay === "pupil") {
      fallbackReport = `### Bedside Pupillary Diagnostic Report
      
**1. EXECUTIVE SUMMARY**
- **Matched Pupil Size**: ${pupilSize} mm
- **Observation Mode**: Interactive Pupillary Comparator (Active Filter: ${activeFilter})

**2. CLINICAL CORRELATIONS & SIGNIFICANCE**
- A pupil diameter of **${pupilSize} mm** falls within the ${pupilSize < 2.5 ? "constricted (miosis)" : pupilSize > 5.5 ? "dilated (mydriasis)" : "normal/ambient"} range.
- ${pupilSize < 2.5 ? "Common etiologies of constricted pupils (miosis) include opioid toxicity, organophosphate poisoning, pontine lesions, or deep sedatives." : pupilSize > 5.5 ? "Common etiologies of dilated pupils (mydriasis) include sympathomimetic drugs, anticholinergics, CN III nerve compression (early uncal herniation), or severe hypoxic encephalopathy." : "This is a physiologically expected resting size under standard emergency department lighting conditions. Compare bilateral responses."}

**3. DIAGNOSTIC RECOMMENDATIONS**
- **Symmetry check**: Test the contralateral pupil to assess for anisocoria (pathological if >1mm difference).
- **Direct & Consensual Light Reflex**: Confirm reactivity. Fixed, dilated pupils are a neurosurgical emergency.
- **Tox-Screen / Neuroimaging**: Order as clinically indicated by systemic signs.

**4. CONTINGENCY / RED FLAG WARNINGS**
- Rapid unilateral dilation or a newly unresponsive pupil must prompt immediate head CT to rule out intracranial mass effect or uncal herniation.`;
    } else {
      fallbackReport = `### Bedside Airway Assessment Report (Mallampati Class ${mallampatiClass})

**1. EXECUTIVE SUMMARY**
- **Assessed Grade**: Mallampati Class ${mallampatiClass}
- **Objective**: Airway visibility evaluation prior to sedation or endotracheal intubation.

**2. CLINICAL CORRELATIONS & SIGNIFICANCE**
- **Class ${mallampatiClass}** represents ${mallampatiClass === "Class I" || mallampatiClass === "Class II" ? "good visibility of the tonsillar pillars and soft palate, indicating a lower likelihood of difficult direct laryngoscopy." : "restricted airway visualization (soft or hard palate only). This strongly correlates with a high Cormack-Lehane grade and difficult endotracheal intubation (high airway risk)."}

**3. DIAGNOSTIC RECOMMENDATIONS**
- Ensure the patient was assessed while sitting upright, mouth open wide, tongue protruded, and **without phonating** to prevent false grading.
- ${mallampatiClass === "Class III" || mallampatiClass === "Class IV" ? "Prepare difficult airway cart. Ensure a video laryngoscope (e.g. McGrath, Glidescope) and a bougie are at the bedside." : "Standard intubation/airway setup is appropriate, but always maintain secondary backup plan."}

**4. CONTINGENCY / RED FLAG WARNINGS**
- In Class III/IV, do not attempt rapid sequence intubation (RSI) without senior clinical backup or a clear rescue strategy (e.g. surgical airway kit, bag-valve mask capability).`;
    }

    res.json({
      success: true,
      report: fallbackReport,
      simulated: true,
      error: error.message
    });
  }
});


// 2. AI Voice Dictation Parser (GPT-4o-mini Primary → Claude Haiku Fallback. NOT Gemini.)
app.post("/api/voice-dictation", requireAuth, meterCredits("voice_dictation", () => firestoreAdmin), async (req: AuthRequest, res) => {
  const { speechText } = req.body;

  if (!speechText) {
    return res.status(400).json({ error: "No speech text provided" });
  }

  // Credit Gating Validation (Layer 4): balance comes from the server-side user record,
  // never from the request body (a client-sent aiCredits is ignored).
  let aiCredits: number | undefined;
  try {
    const userSnap = await firestoreAdmin.collection("users").doc(String(req.user?.uid || "_")).get();
    const stored = userSnap.exists ? userSnap.data()?.aiCredits : undefined;
    const gate = evaluateCreditGate(stored);
    if (typeof stored === "number" && Number.isFinite(stored)) aiCredits = gate.allowed ? stored : 0;
  } catch (e: any) {
    console.warn("[voice-dictation] credit lookup failed; not blocking clinical use:", e?.message || e);
  }
  if (aiCredits !== undefined && Number(aiCredits) < 1 && res.locals?.creditCheckStatus !== "free") {
    return res.status(403).json({ 
      success: false, 
      error: "Insufficient AI Scribe credits. Please refill your credits in the Team & Billing settings." 
    });
  }

  if (isCaseSheetEngineEnabled()) {
    return voiceDictationPhase2Handler(req, res);
  }

  const safeSpeechText = deidentifyText(speechText).deidentified;

  const dictationSysInstruction = `You are an expert ER scribe AI and professional medical translator. You convert clinical dictations (English, Hindi, Tamil, Telugu, Kannada, Malayalam, Bengali, Marathi, Gujarati, or code-switched speech) into clean, standard clinical English and extract structured clinical fields. Return ONLY valid raw JSON with no preamble, markdown fences, or formatting wrapper, matching exactly this shape:
{
  "patientName": string, "age": number, "gender": string,
  "presentingComplaint": string,
  "sampleHistory": { "symptoms": string, "allergies": string, "medications": string, "pastHistory": string, "lastMeal": string, "events": string },
  "vitals": { "bp": string, "hr": string, "spo2": string, "rr": string, "temp": string, "gcs": string },
  "investigations": string[],
  "treatments": [{ "drugName": string, "dose": string, "route": string }]
}

FIELD MAPPING — STRICT:
presentingComplaint / chiefComplaint: The main reason patient came (1-2 lines directly from dictation). NEVER generate generic boilerplate text.
sampleHistory.symptoms: Signs and symptoms described by doctor. Use ONLY what doctor dictated. Do NOT add preambles or narrative boilerplate.
sampleHistory.events: What the patient was doing, or what happened, right before the illness or injury started: the activity, circumstance, trigger or mechanism of injury, ONLY if the doctor said it (medical cases too: "was climbing stairs when the chest pain started", "woke from sleep with chest pain", "after missing dialysis"; trauma: "fell from a ladder", "two-wheeler hit by a car"). NOT symptoms, NOT how long they lasted, NOT "presented to the ED". Do not repeat it inside the HPI. If the doctor did not say it — return an empty string ""! NEVER generate filler like "Acute symptom onset prior to arrival", "Patient presented to ED for urgent evaluation", or "Events leading up to presentation".
If a field is not mentioned or cannot be reasonably inferred, return null or an empty array/string. Do not hallucinate or guess any physiological numbers.

NEVER GENERATE:
  - "Acute symptom onset prior to arrival"
  - "Patient presented to ED for urgent evaluation"
  - "Events Leading Up to Presentation"
  - "Patient History & Presentation"
  - Any text the doctor did not explicitly dictate.`;

  const dictationUserPrompt = `Dictated Speech (potentially in an Indian language or mixed):\n"${safeSpeechText}"`;

  const applyRefinements = (data: any) => {
    if (data && data.sampleHistory) {
      const refinedSymptoms = refineSymptomsText(data.sampleHistory.symptoms, data.presentingComplaint, null, speechText);
      const refinedEvents = refineEventsText(data.sampleHistory.events, null, refinedSymptoms, speechText);
      const medPmh = processSampleMedicationsAndPmh(data.sampleHistory.pastHistory, data.sampleHistory.medications, data.treatments, speechText);
      data.sampleHistory.symptoms = refinedSymptoms;
      data.sampleHistory.events = refinedEvents;
      data.sampleHistory.pastHistory = medPmh.pastHistory;
      data.sampleHistory.medications = medPmh.medications;
    }
    return data;
  };

  // ── TIER 1: GPT-4o-mini PRIMARY ──
  try {
    const openai = getOpenAIClient();
    if (openai) {
      const response = await openai.chat.completions.create({
        model: "gpt-4o-mini",
        temperature: 0.0,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: dictationSysInstruction },
          { role: "user", content: dictationUserPrompt }
        ]
      });
      const rawText = response.choices[0]?.message?.content || "";
      const data = applyRefinements(JSON.parse(rawText));
      console.log("[voice-dictation] GPT-4o-mini succeeded");
      return res.json({
        success: true,
        data,
        remainingCredits: aiCredits !== undefined && aiCredits !== null ? Number(aiCredits) - 1 : undefined,
        provider: "gpt-4o-mini"
      });
    }
  } catch (err: any) {
    console.warn("[voice-dictation] GPT-4o-mini failed, falling back to Claude Haiku:", err?.message || err);
  }

  // ── TIER 2: Claude 3.5 Haiku FALLBACK ──
  try {
    const anthropic = getAnthropicClient();
    if (anthropic) {
      const msg = await anthropic.messages.create({
        model: "claude-haiku-4-5-20251001",
        max_tokens: 2048,
        temperature: 0.0,
        system: dictationSysInstruction,
        messages: [{ role: "user", content: dictationUserPrompt }]
      });
      const rawText = (msg.content[0] as any)?.text || "{}";
      const cleaned = rawText.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```$/s, "").trim();
      const data = applyRefinements(JSON.parse(cleaned));
      console.log("[voice-dictation] Claude 3.5 Haiku fallback succeeded");
      return res.json({
        success: true,
        data,
        remainingCredits: aiCredits !== undefined && aiCredits !== null ? Number(aiCredits) - 1 : undefined,
        provider: "claude-3-5-haiku"
      });
    }
  } catch (err: any) {
    console.error("[voice-dictation] Claude 3.5 Haiku fallback also failed:", err?.message || err);
  }

  // ── TIER 3: Honest failure. No Gemini. Null over hallucination. ──
  return res.status(503).json({
    success: false,
    error: "Voice dictation parsing is temporarily unavailable. Please try again shortly or enter details manually.",
    requiresManualEntry: true
  });
});

// 3. AI Document Scanner (OCR Extraction)
app.post("/api/document-scan", requireAuth, meterCredits("vision_scan", () => firestoreAdmin), async (req: AuthRequest, res) => {
  const { imageText } = req.body;

  // FAB-25 FIX (Sept 2026): fail honestly instead of fabricating a fictional patient record.
  if (!imageText || typeof imageText !== "string" || !imageText.trim()) {
    return res.status(400).json({
      success: false,
      error: "No scanned text was provided. Please scan a document first."
    });
  }

  try {
    // AI-15: De-identify scanned OCR text and never request personal patientName from external AI.
    const safeScanText = deidentifyText(imageText).deidentified;
    const systemInstruction = "You map de-identified OCR text into clean clinical data modules. Return JSON only. Never output personal identifiers.";
    const prompt = `
      You are an expert clinical OCR processing system.
      Read the following de-identified text extracted from a medical record scan and compile structured clinical variables.
      Extract clinical summary, age, allergies, outpatient medications, diagnoses, and relevant past history.

      Scan Text:
      "${safeScanText}"
    `;

    const phiCheck = validateOutboundPayloadNoPhi({
      systemPrompt: systemInstruction,
      userPrompt: prompt,
    });
    if (!phiCheck.clean) {
      console.warn("[Document Scan] Blocked outbound transmission due to residual PHI:", phiCheck.findings.join(","));
      return res.status(422).json({
        success: false,
        code: "PHI_BLOCKED",
        error: "Scanned text still contains protected identifiers after de-identification. Please remove personal details and retry.",
      });
    }

    const ai = getAI();
    const response = await ai.models.generateContent({
      model: "gemini-2.0-flash",
      contents: prompt,
      config: {
        systemInstruction,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            extractedSummary: { type: Type.STRING, description: "General clinical summary of the document" },
            age: { type: Type.INTEGER },
            allergies: { type: Type.STRING },
            medications: { type: Type.STRING },
            pastHistory: { type: Type.STRING },
            diagnoses: { type: Type.STRING }
          },
          required: ["extractedSummary", "allergies", "medications", "pastHistory"]
        }
      }
    });

    const data = JSON.parse(response.text || "{}");
    res.json({ success: true, data });
  } catch (error: any) {
    console.error("[Document Scan] OCR failed, no fallback fabrication:", sanitizeDiagnosticMessage(error?.message || String(error)));
    res.status(503).json({
      success: false,
      error: "Document scanning is temporarily unavailable. Please try again shortly or enter details manually.",
      requiresManualEntry: true
    });
  }
});


// 4. EM Reference Library Query
// ROUTE-17 FIX (Sept 2026): this is a Clinical Q&A / Reference route and
// was incorrectly running on Gemini 2.0 Flash. Per Rule 1 (locked model
// matrix), Clinical Q&A / Reference Chat is Claude 3.5 Sonnet ONLY, no
// fallback, never Gemini. Moved to callClaudeSonnetOnly, matching every
// other Clinical Q&A route in this file.
app.post("/api/em-reference", requireAuth, meterCredits("em_reference", () => firestoreAdmin), async (req: AuthRequest, res) => {
  const { query } = req.body;

  if (!query) {
    return res.status(400).json({ error: "Query is required" });
  }

  const safeQuery = deidentifyText(query).deidentified;

  const prompt = `You are an Emergency Medicine reference chatbot. Answer the user's clinical question concisely, citing guidelines, medical societies, and standard pediatric or adult emergency medicine references (like Tintinalli, WikEM, PALS, or ATLS).
Provide an evidence-based, concise answer. Outline the single key teaching point at the end.

Physician Query: "${safeQuery}"

Return ONLY a valid JSON object matching this exact shape:
{
  "answer": "Detailed clinical guidelines, protocols, or dosage info in Markdown format",
  "citations": ["Guideline source or reference", "..."],
  "keyTeachingPoint": "One-sentence high-yield teaching point"
}`;

  const sysInstruction = "You are a professional Emergency Medicine AI library with zero fluff. Keep responses dense, clinical, and precise. Return strictly valid JSON only.";

  try {
    const claudeResult = await callClaudeSonnetOnly(prompt, sysInstruction, true);
    if (claudeResult && typeof claudeResult === "object" && claudeResult.answer) {
      return res.json({ success: true, data: claudeResult });
    }

    // Rule 1: no fallback model for Clinical Q&A. Honest failure, never Gemini.
    return res.json({
      success: false,
      error: "Claude 3.5 Sonnet clinical reference is temporarily unavailable. Please try again shortly.",
      reply: "Claude 3.5 Sonnet clinical reference is temporarily unavailable. Please try again shortly."
    });
  } catch (error: any) {
    console.error("[Clinical Reasoning] EM Reference Error:", error?.message || error);
    return res.json({
      success: false,
      error: "Claude 3.5 Sonnet clinical reference is temporarily unavailable.",
      reply: "Claude 3.5 Sonnet clinical reference is temporarily unavailable."
    });
  }
});

// 5. AI Discharge Summary Narrative Generator
app.post("/api/ai-discharge", requireAuth, meterCredits("ai_discharge", () => firestoreAdmin), async (req: AuthRequest, res) => {
  if (isDischargeEngineEnabled()) {
    return aiDischargePhase2Handler(req, res);
  }
  try {
  const { caseData, profileState, hospitalName } = req.body;

  // ── STEP 1: De-identify text fields before sending to AI models (Rule 4) ──
  const safeName = deidentifyText(caseData?.patient?.name || "Patient").deidentified;
  const rawComplaint =
    typeof caseData?.patient?.presentingComplaint === "string"
      ? caseData.patient.presentingComplaint.trim()
      : "";
  const safeComplaint =
    rawComplaint
      ? deidentifyText(rawComplaint).deidentified
      : "";
  const rawEventText = caseData?.sampleHistory?.events || caseData?.sampleHistory?.eventsLeadingToPresentation || caseData?.mlcDetails?.incidentDetails || caseData?.traumaDetails?.mechanism || caseData?.events || "";
  const safeEvents = deidentifyText(rawEventText).deidentified;
  const safeProgressNotes = deidentifyText(caseData?.progressNotes || "").deidentified;
  const safePastHistory = deidentifyText(caseData?.sampleHistory?.pastHistory || "").deidentified;
  // Every free-text field that reaches the LLM goes through deidentifyText (Rule 4).
  const dx = (v: any): string => (typeof v === "string" && v.trim() ? deidentifyText(v).deidentified : "");
  const safeSymptoms = dx(caseData?.sampleHistory?.symptoms);
  const safeHpi = dx(caseData?.sampleHistory?.hpi);
  const safeSurgical = dx(caseData?.sampleHistory?.surgicalHistory);
  const safeFamily = dx(caseData?.sampleHistory?.familyHistory);
  const safeDiagnosis = dx(caseData?.dischargeInfo?.primaryDiagnosis || caseData?.provisionalPrimaryDiagnosis);
  const safeAirway = dx(caseData?.primaryAssessment?.airway);
  const safeBreathing = dx(caseData?.primaryAssessment?.breathing);
  const safeCirculation = dx(caseData?.primaryAssessment?.circulation);
  const safeBirth = dx(caseData?.pediatricDetails?.birthHistory);
  const safeFeeding = dx(caseData?.pediatricDetails?.feedingHistory);
  const safeImmun = dx(caseData?.pediatricDetails?.immunizationHistory);

  const isPediatric = !!caseData?.isPediatric;

  const actualTreatments = Array.isArray(caseData?.treatments) && caseData.treatments.length > 0
    ? caseData.treatments.map((t: any, idx: number) => `${idx + 1}. ${dx(t.drugName) || "Medication"} ${dx(t.dose)} (${dx(t.route) || "PO"}) - ${dx(t.timeGiven) || "Given in ER"}`).join("\n")
    : "None prescribed in ER";

  const actualInvestigations = Array.isArray(caseData?.investigations) && caseData.investigations.length > 0
    ? caseData.investigations.map((i: any) => `${dx(i.testName) || "Test"}: ${dx(i.result) || "Completed"}`).join("\n")
    : "No investigations ordered";

  const prompt = `
    You are an expert ER Clinical Scribe AI.
    Create a highly professional, comprehensive clinical Discharge Summary conforming to JCI and NABH standards.
    Analyze the complete Emergency Room Case Record provided below.

    CRITICAL FACTUAL MANDATE:
    - Rely ONLY on the patient data provided in this ER Case Record.
    - Do NOT invent or hallucinate diagnoses, medications, past history, or clinical findings that are NOT present in the record.
    - DISCHARGE MEDICATIONS MANDATE: Discharge medications must come ONLY from an explicit discharge prescription, take-home medication order, or discharge advice in the record. Medications administered in the ER (e.g. IV antibiotics, stat analgesics, nebulizations, IV infusions) are ER treatments and must NEVER be automatically copied into discharge medications. If no explicit outpatient discharge prescription was given, return "".

    ER Case Record:
    - Patient Name: ${safeName}
    - Age: ${caseData?.patient?.age || "N/A"} years (${isPediatric ? "PEDIATRIC" : "ADULT"})
    - Gender: ${caseData?.patient?.gender || "N/A"}
    - Chief Complaint: ${safeComplaint || "None documented"}
    - Case Type: ${caseData?.patient?.caseType || "Medical"}
    - Triage Category: ${caseData?.patient?.triageCategory || "N/A"}
    ${isPediatric ? `
    PEDIATRIC SPECIFIC DETAILS:
    - Weight: ${caseData?.pediatricDetails?.weight || caseData?.pediatricDetails?.patientWeight || "N/A"} kg
    - PAT (TICLS): Tone: ${caseData?.pediatricDetails?.patAppearanceTone}, Interactivity: ${caseData?.pediatricDetails?.patAppearanceInteractivity}, Consolability: ${caseData?.pediatricDetails?.patAppearanceConsolability}, Look/Gaze: ${caseData?.pediatricDetails?.patAppearanceLookGaze}, Speech/Cry: ${caseData?.pediatricDetails?.patAppearanceSpeechCry}
    - Work of Breathing: ${caseData?.pediatricDetails?.patWorkOfBreathing} | Circulation: ${caseData?.pediatricDetails?.patCirculation}
    - Birth/Feeding/Immunizations: Birth: ${safeBirth || "Not documented"}, Feeding: ${safeFeeding || "Not documented"}, Immunizations: ${safeImmun || "Not documented"}
    ` : ""}

    Vitals on Admission:
    - BP: ${caseData?.vitals?.bp || "N/A"}, HR: ${caseData?.vitals?.hr || "N/A"} bpm, SpO2: ${caseData?.vitals?.spo2 || "N/A"}%
    - RR: ${caseData?.vitals?.rr || "N/A"} /min, Temp: ${caseData?.vitals?.temp || "N/A"}°C, GCS: ${caseData?.vitals?.gcs || "N/A"}

    Clinical SAMPLE History:
    - Symptoms: ${safeSymptoms || "Not documented"}
    - History of Presenting Illness: ${safeHpi || "Not documented"}
    - Allergies: ${caseData?.sampleHistory?.allergies ? deidentifyText(caseData.sampleHistory.allergies).deidentified : "Not documented"}
    - Outpatient Medications: ${caseData?.sampleHistory?.medications ? deidentifyText(caseData.sampleHistory.medications).deidentified : "Not documented"}
    - Past History: ${safePastHistory || "Not documented"}
    - Surgical History: ${safeSurgical || "Not documented"}
    - Family History: ${safeFamily || "Not documented"}
    - Events Leading to Presentation: ${safeEvents || "Not documented"}

    Emergency Assessments:
    - Primary Assessment: Airway: ${safeAirway || "Not documented"}, Breathing: ${safeBreathing || "Not documented"}, Circulation: ${safeCirculation || "Not documented"}
    - Secondary Assessment / Survey: ${typeof caseData?.secondaryAssessment === 'string' && caseData.secondaryAssessment.trim() ? deidentifyText(caseData.secondaryAssessment).deidentified : "Not documented"}

    ER Investigations & Diagnostics:
    ${actualInvestigations}

    Treatments & Interventions Administered:
    ${actualTreatments}

    Continuous Progress Notes:
    ${safeProgressNotes || "Not documented"}

    Provisional / Primary Diagnosis recorded in Case:
    ${safeDiagnosis || "Not documented"}

    YOUR TASK:
    Generate a professionally formatted discharge summary JSON with the following fields:
    ${isPediatric ? "CRITICAL: This is a pediatric patient. Use pediatric-appropriate terminology (PALS), ensure weight-based dosages are highlighted if mentioned in treatments, and gear patient instructions to the caregivers/parents." : ""}
    1. primaryDiagnosis: Extract or confirm the primary diagnosis from the case record. If no primary or provisional diagnosis was recorded, return "".
    2. secondaryDiagnosis: Extract secondary comorbidities or past history if explicitly documented; otherwise return "".
    3. conditionAtDischarge: Document condition at discharge ONLY if explicitly stated in the record (e.g. "STABLE" or "UNSTABLE"). If not documented, return "".
    4. dischargeMedications: Outpatient take-home discharge medications based ONLY on an explicit discharge prescription/advice in the case record. NEVER copy ER treatments administered (IV drugs, fluids, stat doses) into discharge medications. Return "" if no take-home medications were prescribed.
    5. followUpPlan: Follow-up recommendations tailored to the chief complaint (e.g., OPD review in 3-5 days).
    6. patientInstructions: Plain-English summary of treatment received and RED-FLAG symptoms to watch out for.
    7. courseInHospital: Write ONE coherent, chronological clinical narrative describing what happened DURING THE ER encounter in natural professional prose (usually 1-3 paragraphs).
       It should resemble a professionally dictated hospital discharge course.
       Do NOT use section headings (e.g., do NOT write "Presentation:", "Events Leading to Presentation:", "Initial Assessment:", "Investigations:", "Treatment Given:", "Procedures:", "Clinical Course:", "Disposition:").
       Do NOT include "COURSE IN EMERGENCY DEPARTMENT" as a heading.
       Do NOT format as a bullet-list dump or mini-case-sheet.
       CORE RULE: Course in Hospital ≠ Case Sheet summary. Do NOT reproduce full ABCDE, full SAMPLE, or complete vitals table (those have separate discharge sections).
       Answer chronologically:
       1) Why the patient was evaluated in ER (chief complaint & presenting context).
       2) Clinically important issues or notable abnormal findings that affected acute management (e.g. "On arrival, the patient was hypotensive with BP 80/50 mmHg"). Do not list normal ABCDE.
       3) Investigations performed, resulted, or advised with actual status (ordered, performed, resulted, or declined).
       4) Treatments and procedures actually administered with doses and routes.
       5) Consultations, counselling, or patient refusal/decisions if documented (e.g. counselled regarding risks of declining investigations or admission, expressed preference for outpatient follow-up).
       6) Documented reassessments or progress notes. NEVER invent "improved", "stable", or "tolerated well" unless explicitly documented. If no reassessment documented, omit reassessment language.
       7) Final ER disposition and rationale in natural prose.
       LOCKED MANDATES:
       - Do not generate paragraphs describing the absence of documentation.
       - Do not infer that an investigation, medication, consultation, or procedure did not occur merely because it is absent.
       - Events leading to presentation must contain only an explicit precipitating event and never ordinary symptom duration.
       - Use formal medical English, past tense, passive voice where appropriate.
       - Keep Course in Hospital purely FACTUAL. Patient advice belongs in patientInstructions / patientAdvice.
    8. dischargeNarrative: A simplified plain language summary.
    9. patientInstructions: General Instructions & Warning advice on when to return to the ER. If the hospital state is provided (${profileState || "Unknown"}), include relevant local state health helpline numbers (e.g., 1056 for Kerala, 104 for general health helpline) and language localization for instructions. Make sure instructions reflect standard medical guidelines. Include the hospital name (${hospitalName || "Emergency Department"}) in the instructions where relevant.
    10. patientAdvice: Warning advice on when to return to the ER.
  `;

  const sysInstruction = "You generate JCI and NABH compliant professional clinical discharge summaries in structured JSON only. Strictly adhere to facts in the patient record without adding fictional details.";
  const dischargeSchema = {
    primaryDiagnosis: "", secondaryDiagnosis: "", conditionAtDischarge: "",
    dischargeMedications: "", followUpPlan: "", patientInstructions: "",
    courseInHospital: "", dischargeNarrative: "", patientAdvice: ""
  };
  const finalSysInstruction = sysInstruction + " Respond with ONLY valid JSON matching this exact shape: " + JSON.stringify(dischargeSchema);

  // Helper to format and sanitize Course in Hospital (Patch C4A / C4A.1 / Final Narrative)
  const sanitizeCourseNarrative = (courseVal: any) => {
    if (!courseVal) return "";
    let formatted = "";
    if (typeof courseVal === "object") {
      const sentences: string[] = [];
      if (courseVal.presentation && safeComplaint) sentences.push(courseVal.presentation.trim());
      if (courseVal.eventsLeadingToPresentation || courseVal.events) sentences.push((courseVal.eventsLeadingToPresentation || courseVal.events).trim());
      if (courseVal.initialAssessment || courseVal.arrivalAndPrimarySurvey) sentences.push((courseVal.initialAssessment || courseVal.arrivalAndPrimarySurvey).trim());
      if (courseVal.investigations) sentences.push(courseVal.investigations.trim());
      if (courseVal.treatmentGiven || courseVal.treatment) sentences.push((courseVal.treatmentGiven || courseVal.treatment).trim());
      if (courseVal.procedures) sentences.push(courseVal.procedures.trim());
      if (courseVal.consultations) sentences.push(courseVal.consultations.trim());
      if (courseVal.clinicalCourse) sentences.push(courseVal.clinicalCourse.trim());
      if (courseVal.disposition) sentences.push(courseVal.disposition.trim());
      formatted = sentences.length > 0 ? sentences.join(" ") : Object.values(courseVal).filter(v => typeof v === 'string').join(" ");
    } else {
      formatted = String(courseVal);
    }

    formatted = formatted
      .replace(/^#*\s*COURSE\s+IN\s+(?:EMERGENCY\s+DEPARTMENT|HOSPITAL)\s*:?\s*/gim, "")
      .replace(/(?:^|\n)\s*(?:Presentation|Events\s+Leading\s+to\s+Presentation|Initial\s+Assessment|Investigations?|Treatment\s+Given|Treatments?|Procedures?|Consultations?|Clinical\s+Course(?:\s*\/\s*Reassessment)?|Reassessment|Disposition)\s*:\s*/gim, "\n\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    if (!safeComplaint) {
      formatted = formatted
        .replace(/\b(?:with\s+an?\s+)?acute\s+presentation\b\.?/gi, "")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    }
    return formatted;
  };

  // Helper to enforce Patch C3A: Positive provenance for each discharge medication
  const sanitizeDischargeMeds = (d: any) => {
    if (!d) return "";
    const disp = String(d?.disposition || caseData?.dischargeInfo?.dispositionStatus || caseData?.dispositionDetails?.dispositionType || "");
    if (/\b(?:admitted|ward|icu|deceased|death|referred)\b/i.test(disp)) {
      return "";
    }

    // 1. Structured clinician-entered discharge medications are authoritative (Section 3)
    const clinicianDischargeMeds = String(caseData?.dischargeInfo?.dischargeMedications || "").trim();
    if (clinicianDischargeMeds) {
      return clinicianDischargeMeds;
    }

    // 2. Unstructured narrative source validation (Section 4)
    const narrativeSource = [
      caseData?.progressNotes,
      caseData?.treatmentNotes,
      caseData?.plan,
      caseData?.secondaryAssessment,
      caseData?.sampleHistory?.eventsLeadingToPresentation,
      caseData?.sampleHistory?.symptoms
    ].filter(Boolean).join("\n");

    const explicitContext = extractExplicitDischargeContext(narrativeSource);
    if (!explicitContext) {
      return "";
    }

    const secondaryBlacklist = /\b(?:noradrenaline|norepinephrine|dopamine|dobutamine|vasopressin|infusion|iv\s+stat|iv\s+bolus|500\s*ml|1000\s*ml)\b/i;

    const str = Array.isArray(d.dischargeMedications) ? d.dischargeMedications.join("\n") : String(d.dischargeMedications || "");
    return str.split("\n").filter((l: string) => {
      const trimmed = l.trim();
      if (!trimmed) return false;
      if (secondaryBlacklist.test(trimmed)) return false;
      return isMedicationSupportedInContext(trimmed, explicitContext);
    }).join("\n").trim();
  };

  // ── STEP 2: Alternating model ladder (owner-specified): Claude → GPT → Claude → GPT, ONE attempt each. ──
  // Every attempt gets the same deidentified prompt and the same medication/narrative safeguards.
  // If all four fail, STEP 4 serves a deterministic record-only draft (flagged `simulated`). Gemini is never used here.
  const parseDischargeJson = (raw: string): any | null => {
    const cleaned = raw.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```\s*$/s, "").trim();
    try { return JSON.parse(cleaned); } catch { /* try brace extraction */ }
    const first = cleaned.indexOf("{");
    const last = cleaned.lastIndexOf("}");
    if (first >= 0 && last > first) {
      try { return JSON.parse(cleaned.slice(first, last + 1)); } catch { /* give up */ }
    }
    return null;
  };
  const anthropic = getAnthropicClient();
  const openai = getOpenAIClient();
  const modelLadder: Array<{ provider: "claude" | "gpt"; model: string }> = [
    { provider: "claude", model: "claude-sonnet-4-6" },
    { provider: "gpt", model: "gpt-4o" },
    { provider: "claude", model: "claude-sonnet-4-5-20250929" },
    { provider: "gpt", model: "gpt-4o" },
  ];
  for (let i = 0; i < modelLadder.length; i++) {
    const step = modelLadder[i];
    if (step.provider === "claude" && !anthropic) continue;
    if (step.provider === "gpt" && !openai) continue;
    try {
      let rawText = "";
      if (step.provider === "claude") {
        const msg = await anthropic!.messages.create(
          {
            model: step.model,
            max_tokens: 3072,
            temperature: 0.0,
            system: finalSysInstruction,
            messages: [{ role: "user", content: prompt }],
          },
          { timeout: 45000, maxRetries: 0 }
        );
        rawText = (msg.content as any[]).map((blk: any) => (blk?.type === "text" ? blk.text : "")).join("");
      } else {
        const response = await openai!.chat.completions.create(
          {
            model: step.model,
            temperature: 0.0,
            max_tokens: 3072,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: finalSysInstruction },
              { role: "user", content: prompt },
            ],
          },
          { timeout: 45000, maxRetries: 0 }
        );
        rawText = response.choices[0]?.message?.content || "";
      }
      const data = parseDischargeJson(rawText);
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw new Error("Model returned unparseable JSON");
      }
      // The AI sees "[Day N]" in place of dates; they cannot be restored per field, so none is shown to the doctor.
      Object.assign(data, stripDayMarkersDeep(data));
      data.courseInHospital = sanitizeCourseNarrative(data.courseInHospital);
      data.dischargeMedications = sanitizeDischargeMeds(data);
      const factCheck = validateNarrativeFacts(data.courseInHospital, caseData);
      if (!factCheck.valid) {
        console.warn(`[ai-discharge] ${step.model} narrative introduced unproven facts, using deterministic course:`, factCheck.violations);
        data.courseInHospital = deriveInitialCourseInHospital(caseData);
      }
      console.log(`[ai-discharge] ${step.provider}/${step.model} succeeded (ladder step ${i + 1}/${modelLadder.length})`);
      return res.json({ success: true, data, engine: step.model, provider: step.provider, ladderStep: i + 1, fallback: i > 0 });
    } catch (stepErr: any) {
      console.warn(`[ai-discharge] ladder step ${i + 1}/${modelLadder.length} (${step.provider}/${step.model}) failed:`, stepErr?.status || "", stepErr?.message);
      if (i < modelLadder.length - 1) await new Promise((r) => setTimeout(r, 1000));
    }
  }
  console.error("[ai-discharge] All models failed — serving deterministic record-only draft.");

  // ── STEP 4: Factual deterministic backup — built only from what is recorded. Flagged `simulated` so the UI warns the clinician. ──
  const backupData = {
    primaryDiagnosis: caseData?.dischargeInfo?.primaryDiagnosis || caseData?.provisionalPrimaryDiagnosis || "",
    secondaryDiagnosis: caseData?.dischargeInfo?.secondaryDiagnosis || "",
    conditionAtDischarge: caseData?.dischargeInfo?.conditionAtDischarge || "",
    dischargeMedications: caseData?.dischargeInfo?.dischargeMedications || "",
    followUpPlan: caseData?.dischargeInfo?.followUpPlan || "",
    patientInstructions: safeComplaint
      ? `Dear ${safeName}, you were evaluated in our Emergency Department for ${safeComplaint}. Please rest, stay hydrated, and follow up as advised.`
      : `Dear ${safeName}, you were evaluated in our Emergency Department. Please rest, stay hydrated, and follow up as advised.`,
    courseInHospital: caseData?.dischargeInfo?.courseInHospital || deriveInitialCourseInHospital(caseData) || "",
    dischargeNarrative: safeComplaint
      ? `Dear ${safeName}, you were evaluated in the emergency department for ${safeComplaint}.`
      : `Dear ${safeName}, you were evaluated in the emergency department.`,
    patientAdvice: "RETURN TO THE ER IMMEDIATELY if you experience worsening symptoms, breathing difficulty, chest pain, high fever, or severe dizziness."
  };
  return res.json({ success: true, data: backupData, simulated: true, engine: "deterministic" });
  } catch (err: any) {
    console.error("[ai-discharge] CRITICAL ERROR:", err);
    res.status(500).json({ success: false, error: err?.message || "Internal server error" });
  }
});

// 5.5. Unified Clinical Rounds & 7-Lens Case Debrief API (Locked to Claude Sonnet)
app.post("/api/rounds-debrief", requireAuth, meterCredits("rounds_debrief", () => firestoreAdmin), async (req: AuthRequest, res) => {
  const { caseData, lens, userMessage, message, chatHistory, messages, pendingClinicalContext } = req.body;

  if (!caseData) {
    return res.status(400).json({ error: "Patient case data is required" });
  }

    const effectiveUserMessage = userMessage || message || "";
  const effectiveHistory = chatHistory || messages || [];

  // ICU stay → Critical Care 7-lens rounds (record de-identified in icuDiscussPrompt.ts)
  if (isIcuPayload(caseData)) {
    const icuUnavailable = "ICU rounds mentor is temporarily unavailable. Your notes are safe. Please try again shortly.";
    try {
      const icuPrompt = buildIcuRoundsPrompt({ data: caseData, userMessage: effectiveUserMessage, history: effectiveHistory, lens });
      const icuResult = await executeRoundsDebriefWithFailover(icuPrompt, ICU_ROUNDS_SYSTEM);
      if (icuResult.success && icuResult.data) {
        const d = icuResult.data;
        const content = d.content || d.response || icuResult.response || "";
        return res.json({
          success: true,
          data: d,
          response: content,
          reply: content,
          usedLenses: d.usedLenses || [],
          provider: icuResult.provider,
          model: "claude-sonnet-4-6",
        });
      }
      return res.json({ success: false, error: icuUnavailable, reply: icuUnavailable, response: icuUnavailable });
    } catch (error: any) {
      console.error("[ICU Rounds] Error:", error?.message || error);
      return res.json({ success: false, error: icuUnavailable, reply: icuUnavailable, response: icuUnavailable });
    }
  }

  // DPDP Act 2023 Server-side De-identification (Rule 4)
  const age = caseData.patient?.age || "N/A";
  const gender = caseData.patient?.gender || "N/A";
  const safeComplaint = deidentifyText(caseData.patient?.presentingComplaint || "Acute presentation").deidentified;
  const triageCategory = caseData.patient?.triageCategory || "N/A";
  const arrivalMode = caseData.patient?.arrivalMode || "N/A";
  const caseType = caseData.patient?.caseType || "N/A";

  const hr = caseData.vitals?.hr || "N/A";
  const bp = caseData.vitals?.bp || "N/A";
  const rr = caseData.vitals?.rr || "N/A";
  const spo2 = caseData.vitals?.spo2 || "N/A";
  const temp = caseData.vitals?.temp || "N/A";
  const grbs = caseData.vitals?.grbs || "N/A";
  const gcs = caseData.vitals?.gcs || "N/A";

  const sampleHistory = caseData.sampleHistory || {};
  const safeSymptoms = deidentifyText(sampleHistory.symptoms || caseData.symptoms || "Not documented").deidentified;
  const safePastHistory = deidentifyText(sampleHistory.pastHistory || caseData.pastMedicalHistory || "Not documented").deidentified;
  const safeMedications = deidentifyText(sampleHistory.medications || (Array.isArray(caseData.currentMedications) ? caseData.currentMedications.join(", ") : caseData.currentMedications) || "Not documented").deidentified;
  const safeAllergies = deidentifyText(sampleHistory.allergies || caseData.allergies || "Not documented").deidentified;
  const safeEvents = deidentifyText(sampleHistory.events || caseData.events || "Not documented").deidentified;

  const primaryAssessment = caseData.primaryAssessment || {};
  const safeSecondaryAssessment = deidentifyText(typeof caseData.secondaryAssessment === 'string' ? caseData.secondaryAssessment : "").deidentified;
  const investigations = caseData.investigations || [];
  const safeResultsSummary = deidentifyText(caseData.investigationResultsSummary || "").deidentified;
  const treatments = caseData.treatments || [];
  const safeProgressNotes = deidentifyText(caseData.progressNotes || "").deidentified;
  const differentials = caseData.differentials || [];
  const dispositionDetails = caseData.dispositionDetails || {};
  const dischargeInfo = caseData.dischargeInfo || {};

  // Additional Clinical Structures (ABG/VBG, Reassessments, Procedures, PAT, Discharge Rx)
  const abgData = caseData.primaryAssessment?.survey?.adjuncts?.abg || (caseData as any).bloodGasAnalysis || null;
  const abgSummary = abgData ? `Sample: ${abgData.sampleType || "Blood Gas"}, pH: ${abgData.ph || "N/A"}, pCO2: ${abgData.pco2 || "N/A"}, pO2: ${abgData.po2 || "N/A"}, HCO3: ${abgData.hco3 || "N/A"}, BE: ${abgData.be || "N/A"}, Lactate: ${abgData.lactate || "N/A"}, Na: ${abgData.na || "N/A"}, K: ${abgData.k || "N/A"}, Cl: ${abgData.cl || "N/A"}, AG: ${abgData.ag || "N/A"}, Interp: ${abgData.clinicalInterpretation || abgData.interpretation || "N/A"}` : "None documented";

  const reassessments = Array.isArray((caseData as any).reassessments) ? (caseData as any).reassessments : [];
  const reassessmentSummary = reassessments.length > 0 ? JSON.stringify(reassessments) : "None recorded";

  const procedures = Array.isArray(caseData.procedureNotes) ? caseData.procedureNotes : ((caseData as any).procedures || []);
  const procedureSummary = procedures.length > 0 ? JSON.stringify(procedures.map((p: any) => ({ name: p.procedureName || p.name, time: p.performedAt || p.time, findings: p.findings || p.notes }))) : "None recorded";

  const pat = (caseData.patient as any)?.pediatricTriangle || (caseData as any).pediatricAssessmentTriangle || null;
  const patSummary = pat ? `Appearance: ${pat.appearance || "Normal"}, Work of Breathing: ${pat.workOfBreathing || "Normal"}, Circulation to Skin: ${pat.circulationToSkin || "Normal"}` : (caseData.isPediatric ? "Not documented" : "N/A (Adult)");

  const rx = Array.isArray((caseData as any).dischargePrescriptions) ? (caseData as any).dischargePrescriptions : [];
  const rxSummary = rx.length > 0 ? JSON.stringify(rx) : "None prescribed";

  const dispositionText = `Disposition Type: ${dispositionDetails.dispositionType || "In ER Evaluation"}
Duration in ER: ${dispositionDetails.durationInEr || "N/A"}
Observation & ER Notes: ${deidentifyText(dispositionDetails.observationNotes || "N/A").deidentified}`;

  const dischargeText = `Primary Diagnosis: ${dischargeInfo.primaryDiagnosis || caseData.provisionalPrimaryDiagnosis || "Under Evaluation"}
Secondary Diagnosis: ${dischargeInfo.secondaryDiagnosis || "N/A"}
Condition at Discharge/Terminal: ${dischargeInfo.conditionAtDischarge || "N/A"}
Follow-Up / Summary: ${deidentifyText(dischargeInfo.followUpPlan || "N/A").deidentified}`;

  // Check for pending unapplied Scribe dictation context (Patch Discuss/Rounds Parity)
  const pendingCtx = pendingClinicalContext || req.body?.pendingClinicalContext;
  let pendingPromptSection = "";
  if (pendingCtx && typeof pendingCtx === "object" && Object.keys(pendingCtx).length > 0) {
    const pendingLines: string[] = [];
    if (pendingCtx.presentingComplaint) {
      pendingLines.push(`- Pending Chief Complaint: ${deidentifyText(pendingCtx.presentingComplaint).deidentified}`);
    }
    if (pendingCtx.vitals) {
      const pv = pendingCtx.vitals;
      pendingLines.push(`- Pending Vitals: BP ${pv.bp || 'N/A'}, HR ${pv.hr || 'N/A'}, SpO2 ${pv.spo2 || 'N/A'}, RR ${pv.rr || 'N/A'}, Temp ${pv.temp || 'N/A'}`);
    }
    if (pendingCtx.sampleHistory) {
      const ps = pendingCtx.sampleHistory;
      if (ps.symptoms) pendingLines.push(`- Pending Symptoms: ${deidentifyText(ps.symptoms).deidentified}`);
      if (ps.allergies) pendingLines.push(`- Pending Allergies: ${deidentifyText(ps.allergies).deidentified}`);
      if (ps.medications) pendingLines.push(`- Pending Medications: ${deidentifyText(ps.medications).deidentified}`);
      if (ps.pastHistory) pendingLines.push(`- Pending Past History: ${deidentifyText(ps.pastHistory).deidentified}`);
      if (ps.events) pendingLines.push(`- Pending Events: ${deidentifyText(ps.events).deidentified}`);
    }
    if (pendingCtx.primaryAssessment) {
      const pa = pendingCtx.primaryAssessment;
      pendingLines.push(`- Pending Primary Assessment: Airway ${pa.airway || '-'}, Breathing ${pa.breathing || '-'}, Circulation ${pa.circulation || '-'}, Disability ${pa.disability || '-'}`);
    }
    if (pendingCtx.secondarySurvey) {
      const ss = pendingCtx.secondarySurvey;
      const sLines: string[] = [];
      if (ss.generalExam) sLines.push(`General: ${ss.generalExam}`);
      if (ss.chest) sLines.push(`Chest: ${ss.chest}`);
      if (ss.abdomen) sLines.push(`Abdomen: ${ss.abdomen}`);
      if (ss.neurological) sLines.push(`Neuro: ${ss.neurological}`);
      if (sLines.length > 0) pendingLines.push(`- Pending Physical Exam: ${sLines.join('; ')}`);
    }
    if (pendingCtx.provisionalDiagnosis || pendingCtx.provisionalPrimaryDiagnosis) {
      pendingLines.push(`- Pending Provisional Diagnosis: ${pendingCtx.provisionalDiagnosis || pendingCtx.provisionalPrimaryDiagnosis}`);
    }
    if (Array.isArray(pendingCtx.treatments) && pendingCtx.treatments.length > 0) {
      pendingLines.push(`- Pending Treatments: ${pendingCtx.treatments.map((t: any) => `${t.drugName || t.name} ${t.dose || ''}`).join(', ')}`);
    }
    if (Array.isArray(pendingCtx.investigations) && pendingCtx.investigations.length > 0) {
      pendingLines.push(`- Pending Investigations: ${pendingCtx.investigations.map((i: any) => `${i.testName || i.name}: ${i.result || i.value || 'Ordered'}`).join(', ')}`);
    }

    if (pendingLines.length > 0) {
      pendingPromptSection = `
=== PENDING CLINICIAN DICTATION — NOT YET APPLIED TO CASE SHEET ===
IMPORTANT NOTICE: The following clinical details were extracted from the clinician's recent Scribe dictation for this exact patient, but have NOT YET been applied or confirmed into the official Case Sheet:
${pendingLines.join("\n")}
Treat these details as tentative clinical context from the current encounter. You may discuss them conversationally, but acknowledge they are unconfirmed if asked.
==================================================================
`;
    }
  }

  // Detect explicit lens from message or parameter
  const lowerMsg = effectiveUserMessage.toLowerCase();
  let requestedLens = lens;
  if (!requestedLens || requestedLens === "auto" || requestedLens === "rounds-chat") {
    if (lowerMsg.includes("first principles")) requestedLens = "first-principles";
    else if (lowerMsg.includes("devil's advocate") || lowerMsg.includes("devils advocate")) requestedLens = "devils-advocate";
    else if (lowerMsg.includes("pathophysiology") || lowerMsg.includes("pathology")) requestedLens = "pathophysiology";
    else if (lowerMsg.includes("rare but real") || lowerMsg.includes("atypical")) requestedLens = "rare-but-real";
    else if (lowerMsg.includes("guideline")) requestedLens = "guidelines";
    else if (lowerMsg.includes("disease snapshot") || lowerMsg.includes("cheat sheet")) requestedLens = "disease-snapshot";
    else if (lowerMsg.includes("cause of death") || lowerMsg.includes("mortality")) requestedLens = "cause-of-death";
    else if (lowerMsg.includes("full debrief")) requestedLens = "full-debrief";
  }

  const prompt = `
    You are a world-class Emergency Medicine Clinical Educator leading Clinical Rounds for an attending physician or medical resident (Claude Sonnet).
    We are analyzing this active ER patient case:
    - Patient: ${age}y, ${gender} (bed-only record, no name)
    - Chief Complaint: ${safeComplaint}
    - Triage Category: ${triageCategory} | Arrival Mode: ${arrivalMode} | Case Type: ${caseType}
    - Presentation Vitals: HR ${hr} bpm, BP ${bp} mmHg, RR ${rr} cpm, SpO2 ${spo2}%, Temp ${temp}, GRBS ${grbs} mg/dL, GCS ${gcs}
    - SAMPLE History:
      - Symptoms: ${safeSymptoms}
      - Past Medical History: ${safePastHistory}
      - Outpatient Medications: ${safeMedications}
      - Allergies: ${safeAllergies}
      - Events / Story of Presenting Illness: ${safeEvents}
    - Primary Survey (ABCDE): Airway: ${primaryAssessment.airwayStatus || primaryAssessment.airway || "N/A"}, Breathing: ${primaryAssessment.breathingStatus || primaryAssessment.breathing || "N/A"}, Circulation: ${primaryAssessment.circulationStatus || primaryAssessment.circulation || "N/A"}, Disability: ${primaryAssessment.disability || "N/A"}, Exposure: ${primaryAssessment.exposure || "N/A"}
    - Secondary Assessment / Physical Exam: ${safeSecondaryAssessment || "N/A"}
    - Pediatric Assessment Triangle (PAT): ${patSummary}
    - Blood Gas Analysis (ABG/VBG): ${abgSummary}
    - Diagnostics Ordered/Done: ${JSON.stringify(investigations)}
    - Lab / Imaging Results Summary: ${safeResultsSummary || "N/A"}
    - Treatments/Medications Administered: ${JSON.stringify(treatments)}
    - Procedures / Interventions: ${procedureSummary}
    - Serial Reassessments & Vital Trends: ${reassessmentSummary}
    - Progress & Observation Notes (ER Course & Timeline): ${safeProgressNotes}
    - Differential Diagnoses considered: ${JSON.stringify(differentials)}
    - Take-Home Discharge Prescriptions: ${rxSummary}
    - Disposition & Outcome Details:
      ${dispositionText}
      ${dischargeText}
${pendingPromptSection}

    Conversation history so far:
    ${JSON.stringify(effectiveHistory)}

    Clinician's current prompt/query:
    "${effectiveUserMessage || (requestedLens ? `Debrief through ${requestedLens} lens` : "Prepare me for rounds.")}"

    === 7-LENS REASONING ENGINE GUIDELINES ===
    The 7 clinical lenses underpinning Rounds are:
    1. First Principles: Core physiological and biophysical fundamentals (what is failing and why).
    2. Pathophysiology: Cellular and organ-system disease progression specific to this case.
    3. Guidelines: Evidence-based emergency guidance (ACLS, ATLS, Surviving Sepsis, ACC/AHA, etc.).
    4. Devil's Advocate: Cognitive bias challenge (anchoring, premature closure, mimics).
    5. Rare but Real: Critical atypical mimics and life-threatening complications.
    6. Disease Snapshot: Bedside pearls, immediate emergency priorities, classic pitfalls.
    7. Full Debrief / Cause of Death: Comprehensive synthesis or mortality audit.

    === RESPONSE STYLE (CONVERSATIONAL TEACHING) ===
    - Do NOT generate giant, dense, report-like dumps unless explicitly asked for a full written debrief.
    - Default to clean, engaging conversational teaching:
      • Short direct explanation of the core clinical issue
      • 3–6 focused, high-yield bullets
      • One targeted teaching question when appropriate to stimulate clinical reasoning
    - In "usedLenses", return a JSON string array of the clinical lenses you synthesized to produce this answer (e.g. ["First Principles", "Pathophysiology", "Guidelines"]).
    - EMPTY / MINIMALLY DOCUMENTED CASES: Do NOT automatically generate "Chief complaint not documented", "Vitals missing", "Critical gaps", or "Record significantly incomplete" unless the clinician specifically asks ("What is missing?", "Review completeness", "What should I document?"). Focus directly on whatever clinical facts are known or the question asked.

    === QUIZ MODE ===
    - If the user asks "Quiz me", "Prepare me for rounds", "Ask me questions", or is answering a quiz question:
      • If they are answering: evaluate their answer (briefly affirm what was right, point out what was missed).
      • Then ask exactly ONE focused question testing their emergency priorities or diagnostic reasoning.
      • Set "usedLenses" to the lens tested (e.g. ["Guidelines"] or ["First Principles"]).

    === CONSULTANT TEACHING PREPARATION ===
    - If the user asks to prepare teaching rounds (e.g. "Prepare teaching rounds for this patient", "Consultant questions"):
      • Return: Key Teaching Objectives, 5–10 high-yield questions with expected answers and common mistakes, and advanced follow-up questions.

    === EXPLICIT LENS REQUEST ===
    - If a specific lens was requested ("${requestedLens || "auto"}"):
      • Focus deeply on that perspective and include it in "usedLenses".

    Respond strictly in valid JSON matching this schema:
    {
      "content": "Conversational teaching response formatted with clean markdown.",
      "usedLenses": ["First Principles", "Pathophysiology", "Guidelines"],
      "keyTakeaway": "One-sentence high-yield takeaway",
      "suggestedQuestions": ["Follow-up question 1", "Follow-up question 2"]
    }
  `;

  try {
    const sysInstruction = "You are an expert Emergency Medicine Clinical Educator leading rounds with zero fluff. Keep responses dense, clinical, and precise. Return strictly valid JSON.";
    const failoverResult = await executeRoundsDebriefWithFailover(prompt, sysInstruction);

    if (failoverResult.success && failoverResult.data) {
      const dataPayload = failoverResult.data;
      const content = dataPayload.content || dataPayload.response || failoverResult.response || "";
      return res.json({
        success: true,
        data: dataPayload,
        response: content,
        reply: content,
        usedLenses: dataPayload.usedLenses || [],
        provider: failoverResult.provider,
        model: "claude-sonnet-4-6"
      });
    }

    return res.json({
      success: false,
      error: "Clinical rounds mentor is temporarily unavailable. Your case data is safe. Please try again shortly.",
      reply: "Clinical rounds mentor is temporarily unavailable. Your case data is safe. Please try again shortly.",
      response: "Clinical rounds mentor is temporarily unavailable. Your case data is safe. Please try again shortly."
    });
  } catch (error: any) {
    console.error("[Clinical Reasoning] Rounds Debrief Error:", error?.message || error);
    return res.json({
      success: false,
      error: "Clinical rounds mentor is temporarily unavailable. Your case data is safe. Please try again shortly.",
      reply: "Clinical rounds mentor is temporarily unavailable. Your case data is safe. Please try again shortly.",
      response: "Clinical rounds mentor is temporarily unavailable. Your case data is safe. Please try again shortly."
    });
  }
});

// 6. AI Shift Handover Assistant
app.post("/api/handover-chat", requireAuth, meterCredits("handover_chat", () => firestoreAdmin), async (req: AuthRequest, res) => {
  if (isHandoverEngineEnabled()) {
    return handoverChatPhase2Handler(req, res);
  }
  const { messages, currentPatients } = req.body;

  try {
    // AI-15: Bounded allowlist + single de-identification pass shared identically across Claude & Gemini Pro fallback.
    const safeMessages = Array.isArray(messages)
      ? messages.slice(-20).map((m: any) => ({
          role: m?.role === "assistant" ? "assistant" : "user",
          content: deidentifyText(String(m?.content || m?.text || "").slice(0, 2000)).deidentified,
        }))
      : [];
    const safePatients = Array.isArray(currentPatients)
      ? currentPatients.slice(0, 40).map((p: any) => deidentifyCaseDataForPrompt({
          bed: typeof p?.bed === "string" ? p.bed.slice(0, 24) : undefined,
          ageGender: typeof p?.ageGender === "string" ? p.ageGender.slice(0, 24) : undefined,
          complaint: typeof p?.complaint === "string" ? p.complaint.slice(0, 300) : undefined,
          status: typeof p?.status === "string" ? p.status.slice(0, 32) : undefined,
          treatment: typeof p?.treatment === "string" ? p.treatment.slice(0, 400) : undefined,
          pendingActions: typeof p?.pendingActions === "string" ? p.pendingActions.slice(0, 400) : undefined,
          allergies: typeof p?.allergies === "string" ? p.allergies.slice(0, 200) : undefined,
        }))
      : [];

    const claudeSystem = "You are an expert ER Clinical Lead coordinating shift handovers. Output JSON with replyText (string), isReady (boolean), and extractedPatients (array).";
    const prompt = `
      You are an expert Emergency Medicine Clinical Lead. You are taking a de-identified shift handover from an outgoing ER physician.
      Analyze the conversation history and the current patients list.
      
      Conversation History:
      ${JSON.stringify(safeMessages)}

      Current Patients in Handover List:
      ${JSON.stringify(safePatients)}

      Based on the latest user message, perform two tasks:
      1. Formulate a friendly, brief, clinical conversational reply (2-3 sentences max). If they described a patient, acknowledge it and ask highly relevant follow-ups (e.g., about allergies or discharge disposition if they weren't mentioned). If they are done, congratulate them on a safe shift.
      2. Extract and update the structured patient lists. If a new patient was described or an existing patient's details were updated, represent them in the "extractedPatients" array.
         Every patient must have:
         - "bed": string (e.g. "Bed 4", "Resus 1" or "Unknown")
         - "name": string (use bed label or "[PATIENT]" only; never invent or request personal names)
         - "ageGender": string (e.g. "52M", "6F")
         - "complaint": string (e.g. "chest pain")
         - "status": string (must be exactly "Critical" or "Unstable" or "Stable" or "For Discharge")
         - "treatment": string (e.g. "Aspirin, GTN")
         - "pendingActions": string (e.g. "Echo, Cath lab transfer")
         - "allergies": string (e.g. "NKDA" or "Penicillin")
         - "receivingDoctor": string (use "[DOCTOR]" or role/department only)
      
      Set "isReady" to true if you have adequate details for all mentioned patients and the user indicates they want to finish or if we have at least 1-2 fully filled patients.
    `;

    const phiCheck = validateOutboundPayloadNoPhi({
      systemPrompt: claudeSystem,
      userPrompt: prompt,
    });
    if (!phiCheck.clean) {
      console.warn("[HandoverChat] Blocked outbound transmission due to residual PHI:", phiCheck.findings.join(","));
      return res.status(422).json({
        success: false,
        code: "PHI_BLOCKED",
        error: "Protected health identifier detected after de-identification; blocked external transmission.",
      });
    }

    // Handover Synthesis: Claude Sonnet PRIMARY -> Gemini Pro FALLBACK (per locked matrix)
    const claudeResult = await callClaudeSonnetHandover(prompt, claudeSystem);

    if (claudeResult && claudeResult.replyText) {
      return res.json({ success: true, data: claudeResult, provider: "anthropic-claude-sonnet-5" });
    }

    const ai = getAI();
    const geminiCandidates = [GEMINI_PRO_MODEL];
    
    for (const modelCandidate of geminiCandidates) {
      try {
        const response = await ai.models.generateContent({
          model: modelCandidate,
          contents: prompt,
          config: {
            systemInstruction: "You are an expert ER Clinical Lead coordinating shift handovers. Only return valid JSON matching the schema.",
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                replyText: { type: Type.STRING },
                isReady: { type: Type.BOOLEAN },
                extractedPatients: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      bed: { type: Type.STRING },
                      name: { type: Type.STRING },
                      ageGender: { type: Type.STRING },
                      complaint: { type: Type.STRING },
                      status: { type: Type.STRING, description: "Critical, Unstable, Stable, or For Discharge" },
                      treatment: { type: Type.STRING },
                      pendingActions: { type: Type.STRING },
                      allergies: { type: Type.STRING },
                      receivingDoctor: { type: Type.STRING }
                    },
                    required: ["bed", "name", "ageGender", "complaint", "status", "treatment", "pendingActions", "allergies", "receivingDoctor"]
                  }
                }
              },
              required: ["replyText", "isReady", "extractedPatients"]
            }
          }
        });

        const data = JSON.parse(response.text || "{}");
        if (data && data.replyText) {
          return res.json({ success: true, data, provider: `google-${modelCandidate}` });
        }
      } catch (geminiErr: any) {
        console.warn(`[HandoverChat] Candidate ${modelCandidate} failed:`, sanitizeDiagnosticMessage(geminiErr?.message || String(geminiErr)));
      }
    }

    throw new Error("All AI handover chat models unavailable.");
  } catch (error: any) {
    // FAB-25 FIX (Sept 2026): the previous catch block fabricated a
    // complete fictional patient ("James Cole", 45M, anaphylaxis post
    // wasp sting) and returned it as {success: true, simulated: true}
    // whenever the doctor's list was empty at the moment of failure.
    // A frontend that didn't specifically check `simulated` could show
    // a fake patient as if the outgoing physician had actually reported
    // one. Per Rule 8 (null over hallucination), this now returns an
    // honest failure and echoes back only whatever the doctor had
    // already entered — never an invented patient.
    console.error("[HandoverChat] All models failed, no fallback fabrication:", error?.message || error);
    return res.status(503).json({
      success: false,
      error: "Clinical handover assistant is temporarily unavailable. Please try again shortly, or continue entering patient details manually.",
      data: {
        replyText: "I couldn't process that just now — please try again in a moment, or continue entering details manually.",
        isReady: false,
        extractedPatients: Array.isArray(currentPatients) ? currentPatients : []
      }
    });
  }
});

// 5c. MLC EMR Extractor
// ROUTE-19 FIX (Sept 2026): medico-legal field extraction from clinical
// text was running on Gemini 2.5-flash. Gemini's only legitimate role in
// this app is image/OCR/vision — never text-based clinical or legal
// extraction. Moved to Claude Sonnet, single-model, honest failure
// instead of a silent empty/wrong extraction on a medico-legal document.
app.post("/api/mlc-extract", requireAuth, meterCredits("vision_scan", () => firestoreAdmin), async (req: AuthRequest, res) => {
  const { text, caseData } = req.body;
  if (!text) return res.status(400).json({ error: "No text provided" });

  try {
    const safeText = deidentifyText(text).deidentified;
    let prompt = `You are an expert medico-legal physician. Extract the following fields from this raw EMR/Clinical text to populate an Accident Register cum Wound Certificate (MLC).\n\nRaw Text:\n${safeText}\n\nExtract and return ONLY a valid JSON object matching this schema. Omit any markdown formatting.\n{\n  "extractedMlc": {\n    "natureOfIncident": "string",\n    "dateTimeOfIncident": "string",\n    "placeOfIncident": "string",\n    "identificationMark": "string",\n    "informantBroughtBy": "string",\n    "historyStatedBy": "string",\n    "allegedCauseOfInjury": "string",\n    "opinion": "string",\n    "certificateRequestedBy": "string"\n  },\n  "extractedPrimary": {\n    "disability": { "gcsTotal": "number or string", "avpu": "string" },\n    "breathingStatus": "string",\n    "circulationStatus": "string"\n  },\n  "extractedSecondary": {\n    "headAndNeck": "string",\n    "chest": "string",\n    "abdomen": "string",\n    "pelvis": "string",\n    "extremities": "string",\n    "neurological": "string",\n    "skin": "string"\n  }\n}`;

    if (caseData) {
      const safeCaseData = JSON.stringify(caseData);
      prompt += `\n\nExisting Case Data (Do not overwrite with nulls if already exists, only augment): ${safeCaseData}`;
    }

    const sysInstruction = "You are an expert medico-legal extraction system. Return strictly valid JSON only, matching the requested schema exactly.";
    const claudeResult = await callClaudeSonnetOnly(prompt, sysInstruction, true);

    if (claudeResult && typeof claudeResult === "object" && claudeResult.extractedMlc) {
      return res.json(claudeResult);
    }

    // No Gemini fallback for medico-legal text extraction. Honest failure.
    return res.status(503).json({
      error: "MLC extraction is temporarily unavailable. Please try again shortly or enter details manually.",
      requiresManualEntry: true
    });
  } catch (error: any) {
    console.error("[MLC Extract] Error:", error?.message || error);
    res.status(503).json({
      error: "MLC extraction is temporarily unavailable. Please try again shortly or enter details manually.",
      requiresManualEntry: true
    });
  }
});

// 5b. AI Scribe Dictation Extractor
app.post("/api/scribe-extract", requireAuth, meterCredits("scribe_extract", () => firestoreAdmin), async (req: AuthRequest, res) => {
  if (isCaseSheetEngineEnabled()) {
    return scribeExtractPhase2Handler(req, res);
  }
  const { dictation } = req.body;
  if (!dictation) return res.status(400).json({ error: "No dictation provided" });
  try {
    const safeDictation = deidentifyText(dictation).deidentified;
    const result = await extractFromTranscript(safeDictation);
    if (result.success && result.extracted) {
      const ext = result.extracted;

      // VOICE-03 FIX: normal-exam text only applies when the doctor
      // explicitly said an ABCDE / systemic-exam normalcy phrase in
      // THIS dictation. Never applied just because a field is empty.
      const { abcdeNormal, systemicNormal } = detectNormalcyPhrases(safeDictation);
      const medPmh = processSampleMedicationsAndPmh(ext.pmh, ext.medications, ext.treatment, dictation);

      const formattedData = {
        name: ext.name || "Unknown Patient",
        age: ext.age ? (typeof ext.age === "number" ? ext.age : parseInt(ext.age, 10) || null) : null,
        gender: ext.sex === "Female" ? "Female" : ext.sex === "Male" ? "Male" : "Other",
        // FAB-23 FIX: no more "Dictated presentation transcript." filler.
        presentingComplaint: ext.chiefComplaint || ext.hpi || null,
        triageCategory: ext.priority === "P1" ? "P1 (Immediate)" : ext.priority === "P2" ? "P2 (Urgent)" : "P3 (Non-Urgent)",
        arrivalMode: "Walk-in",
        caseType: (ext.procedures?.some((p: string) => /trauma|wound|fracture/i.test(p)) || /trauma|fall|injury/i.test(ext.chiefComplaint || "")) ? "Trauma" : "Medical",
        vitals: {
          // FAB-23 FIX: GCS and pain score are vitals-equivalent — real
          // dictated value only, never a fabricated "15" or "0".
          bp: ext.vitals?.bp || null,
          hr: ext.vitals?.hr || null,
          spo2: ext.vitals?.spo2 || null,
          rr: ext.vitals?.rr || null,
          temp: ext.vitals?.temp || null,
          gcs: ext.vitals?.gcs || null,
          grbs: ext.vitals?.grbs || null,
          painScore: ext.vitals?.pain || null
        },
         sampleHistory: ext.sampleHistory || {
          symptoms: refineSymptomsText(ext.symptoms, ext.chiefComplaint, ext.hpi, dictation),
          allergies: ext.allergies || "",
          medications: medPmh.medications,
          pastHistory: medPmh.pastHistory,
          lastMeal: ext.lastMeal || "",
          events: refineEventsText(ext.events, ext.hpi, ext.chiefComplaint, dictation)
        },
       primaryAssessment: {
          airway: ext.airway || (abcdeNormal ? EXAM_DEFAULTS.airway : null),
          airwayStatus: (ext.airway || abcdeNormal) ? "Normal" : "",
          breathing: ext.breathing || (abcdeNormal ? EXAM_DEFAULTS.respiratoryExamination : null),
          breathingStatus: (ext.breathing || abcdeNormal) ? "Normal" : "",
          circulation: ext.circulation || (abcdeNormal ? EXAM_DEFAULTS.cvsExamination : null),
          circulationStatus: (ext.circulation || abcdeNormal) ? "Normal" : "",
          // GCS never embedded here — only qualitative pupil/motor text
          // is gated by abcdeNormal; GCS itself stays in vitals only.
          disability: ext.disability || (abcdeNormal ? `Pupils equal & reactive. ${EXAM_DEFAULTS.cnsExamination}` : null),
          disabilityStatus: (ext.disability || abcdeNormal) ? "Normal" : "",
          exposure: ext.exposure || (abcdeNormal ? "No obvious external injuries, rash, or deformities. Normothermic." : null),
          exposureStatus: (ext.exposure || abcdeNormal) ? "Normal" : ""
        },
        // Only systems the doctor dictated (or said were normal). An undictated system is left out,
        // never saved as the words "Not documented"; the screens show that label themselves.
        secondaryAssessment: ([
          ["General", ext.generalExamination || (systemicNormal ? EXAM_DEFAULTS.generalExamination : "")],
          ["CVS", ext.cvsExamination || (systemicNormal ? EXAM_DEFAULTS.cvsExamination : "")],
          ["RS", ext.respiratoryExamination || (systemicNormal ? EXAM_DEFAULTS.respiratoryExamination : "")],
          ["Abdomen", ext.abdomenExamination || (systemicNormal ? EXAM_DEFAULTS.abdomenExamination : "")],
          ["CNS", ext.cnsExamination || (systemicNormal ? EXAM_DEFAULTS.cnsExamination : "")],
          ["Psych", ext.psychologicalAssessment || (systemicNormal ? EXAM_DEFAULTS.psychologicalAssessment : "")],
        ] as [string, string][]).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join("\n"),
        progressNotes: Array.isArray(ext.treatment) ? ext.treatment.join("\n") : (ext.treatment || ""),
        rawExtracted: ext
      };

      return res.json({ success: true, data: formattedData });
    }
    throw new Error(result.error || "Scribe extraction failed");
  } catch (error: any) {
    // FAB-24 FIX: the previous catch block fabricated a complete
    // fictional patient ("Arthur Pendelton", 62yo, BP 142/88, HR 94,
    // etc.) via regex-with-fallback-to-invented-defaults, returned as
    // {success: true, simulated: true} — meaning a frontend that didn't
    // specifically check `simulated` could display a fake patient as if
    // real. Per Rule 8 (null over hallucination) and the same pattern
    // used in /api/voice-dictation's Tier 3 honest failure, this now
    // returns a clear, honest failure instead of inventing a case.
    console.error("[Scribe Extraction] Failed, no fallback fabrication:", error?.message || error);
    return res.status(503).json({
      success: false,
      error: "Voice dictation parsing is temporarily unavailable. Please try again shortly or enter details manually.",
      requiresManualEntry: true
    });
  }
});

// 5c. AI Scribe Chat Assistant with Textbook References & Post-Dictation Summarizer
app.post("/api/scribe-chat", requireAuth, meterCredits("scribe_chat", () => firestoreAdmin), async (req: AuthRequest, res) => {
  if (isCaseSheetEngineEnabled()) {
    return scribeChatPhase2Handler(req, res);
  }
  const { userInput, patientAgeYears, caseContext, caseId, messages, caseData } = req.body;

  // New two-way turn format with parallel Extraction & Clinical Reasoning
  if (userInput && typeof userInput === "string" && userInput.trim().length > 0) {
    try {
      const response = await processScribeChatTurn(
        userInput,
        patientAgeYears || null,
        caseContext || {},
        caseId || "C-default",
        messages || [],
        {
          callExtractionModel: async ({ model, temperature, deidentifiedInput, patientAgeYears, pendingClarification }) => {
            let rawText: any = "";
            const promptSuffix = pendingClarification 
              ? `\n\nCRITICAL CONTEXT: The system just asked the user to clarify the patient's ${pendingClarification}. Evaluate the user's input primarily as the answer to this clarification. For example, if pendingClarification is 'age' and the input is '25', you MUST extract age as 25.`
              : "";
            try {
              if (model === "gpt-4o-mini" && process.env.OPENAI_API_KEY) {
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), 25000);
                const openaiRes = await fetch("https://api.openai.com/v1/chat/completions", {
                  method: "POST",
                  headers: {
                    "Authorization": `Bearer ${process.env.OPENAI_API_KEY}`,
                    "Content-Type": "application/json"
                  },
                  signal: controller.signal,
                  body: JSON.stringify({
                    model: "gpt-4o-mini",
                    temperature: 0.0,
                    response_format: { type: "json_object" },
                    messages: [
                      {
  role: "system",
  content: VOICE_EXTRACTION_PROMPT + SCRIBE_EXTRACTION_GUARDRAILS
},
                      { role: "user", content: `Transcript:\n"""\n${deidentifiedInput}\n"""` }
                    ]
                  })
                });
                clearTimeout(timeoutId);
                const json = await openaiRes.json();
                rawText = json?.choices?.[0]?.message?.content || "";
              }
            } catch (err) {
              console.warn("[ScribeTurn] OpenAI extraction failed, using fallback:", err);
            }

            if (!rawText) {
              // Fallback extraction call
              const fbResult = await extractClinicalData(deidentifiedInput);
              rawText = fbResult.extracted || fbResult.data || {};
            }

            let parsed: any = {};
            if (rawText && typeof rawText === "object") {
              parsed = rawText;
            } else if (typeof rawText === "string") {
              const cleanJson = rawText.replace(/```json\n?|\n?```/g, "").trim();
              try {
                parsed = JSON.parse(cleanJson);
              } catch (parseErr) {
                console.error("[ScribeTurn] JSON parse error on extraction output:", parseErr);
                throw new Error("Failed to parse clinical extraction JSON output");
              }
            } else {
              throw new Error("Empty or invalid extraction output received from model");
            }
            return parsed;
          },
          callClinicalReasoningModel: async ({ model, deidentifiedInput, caseContext, chatHistory }) => {
            try {
              const recentHistory = chatHistory && chatHistory.length > 0 ? chatHistory.slice(-6) : [];
              const historyBlock = recentHistory.length > 0
                ? recentHistory.map((m) => `[${(m.role === "user" || m.sender === "user") ? "Doctor" : "ErMate"}]: ${m.content || m.text}`).join("\n")
                : "(This is the first message in this conversation.)";

              const prompt = `You are a collaborative Emergency Medicine Clinical Decision Support assistant discussing a patient with an ER doctor.
CASE CONTEXT:
${JSON.stringify(caseContext || {}, null, 2)}

CONVERSATION SO FAR:
${historyBlock}

THE DOCTOR'S CURRENT MESSAGE:
"${deidentifiedInput}"

CLINICAL STANCE & REASONING OBJECTIVES:
- Support clinician reasoning collaboratively rather than issuing authoritarian directives.
- Distinguish POSSIBLE diagnoses from CONFIRMED indications.
- Identify genuine red flags when present, but specify what clinical findings would increase or decrease concern.
- Ask discriminating questions when key differentiating information is missing.
- Use conditional recommendations where appropriate (e.g., "If [finding] is present, [action] is indicated; in the absence of [features], [alternative] is more likely").
- Avoid unsupported certainty. Do NOT suppress genuine emergencies when clear red flags are actually documented.

WORDING RULES:
- Avoid categorical or authoritarian language such as "mandatory", "must be ruled out", "definitively indicated", "STAT MRI required", or "emergency consultation required", UNLESS the case explicitly contains findings that justify that level of urgency.
- Prefer calibrated, conditional wording such as:
  * "Consider..."
  * "Clarify whether..."
  * "If [finding] is present, urgent evaluation would be indicated."
  * "In the absence of [findings], this diagnosis is less strongly supported."

RESPONSE STRUCTURE:
Format your response in the "summary" key using this concise mobile pattern. Use ONLY headings that have genuine clinical relevance. DO NOT show empty sections.

**Key Considerations & Differentials**
- 2-3 short bullets: potential diagnoses, plausible etiologies, or pertinent red flags under consideration.

**Discriminating Questions & Next Steps**
- 2-3 short bullets: focused history/examination/bedside checks, and conditional investigations or management.

**Clarifications Needed**
- 1-2 short bullets: ONLY when critical information is genuinely missing and needed to calibrate urgency. Omit this section entirely if not needed.

FORMATTING & CONSTRAINTS:
- DO NOT use giant Markdown headings (e.g. # or ##). Use bold text (**) for headings.
- Keep the response concise and mobile-friendly (target total length of 4-8 concise sentences across bullets).
- DO NOT repeat the whole dictation or recreate a fake case sheet.
- DO NOT say "case sheet saved" or acknowledge saving (handled by the system).
- DO NOT state "hemodynamically unstable" or "shock" unless there is actual objective evidence (e.g. hypotension) to support it.
- DO NOT invent missing clinical facts. If unknown, they remain unknown.
- Distinguish clearly between treatment already given by the doctor and your suggested conditional management.
- All reasoning output is advisory only.

JSON OUTPUT:
Return valid JSON with:
- "summary": your mobile-formatted response following the structure above.
- "differentials": array of short string names of relevant differentials when clinically useful.
- "watchFor": array of relevant red flags/concerns when useful.
- "references": array of relevant references when appropriate.`;

              const sysInstruction = "You are an Emergency Medicine Clinical Decision Support assistant. Support clinician reasoning collaboratively with calibrated, conditional, and evidence-grounded insights. Return valid JSON only.";
              const sonnetResult = await callClaudeSonnetOnly(prompt, sysInstruction, true);

              if (sonnetResult && typeof sonnetResult === "object") {
                return {
                  summary: sonnetResult.summary || "Clinical encounter recorded.",
                  differentials: Array.isArray(sonnetResult.differentials) ? sonnetResult.differentials : [],
                  watchFor: Array.isArray(sonnetResult.watchFor) ? sonnetResult.watchFor : [],
                  references: Array.isArray(sonnetResult.references) ? sonnetResult.references : [],
                };
              }

              if (typeof sonnetResult === "string") {
                try {
                  const parsed = JSON.parse(sonnetResult.replace(/```json\n?|\n?```/g, "").trim());
                  return {
                    summary: parsed.summary || sonnetResult,
                    differentials: Array.isArray(parsed.differentials) ? parsed.differentials : [],
                    watchFor: Array.isArray(parsed.watchFor) ? parsed.watchFor : [],
                    references: Array.isArray(parsed.references) ? parsed.references : [],
                  };
                } catch (e) {
                  // Fall through to unavailable response
                }
              }
            } catch (err) {
              console.warn("[ClinicalReasoning] Claude 3.5 Sonnet call failed:", err);
            }

            return {
              summary: "Clinical reference is temporarily unavailable.",
              differentials: [],
              watchFor: [],
              references: [],
            };
          }
        },
        // Sonnet clinical reasoning only when asked (question in the turn, or the app sends includeReasoning: true).
        { includeReasoning: req.body?.includeReasoning === true }
      );

      return res.json({
        success: true,
        pipelineVersion: "scribe-2026-09-22-fulldictation-gate",
        ...response
      });
    } catch (err: any) {
      console.error("[/api/scribe-chat turn error]:", err);
      return res.status(500).json({ success: false, error: err?.message || "Scribe turn execution failed." });
    }
  }

  return res.status(400).json({ success: false, error: "userInput is required for scribe chat turns." });
});

// ─────────────────────────────────────────
// ERMATE SELF-LEARNING ARCHITECTURE ROUTES
// ─────────────────────────────────────────

// 1. Capture Clinician Feedback Correction — DISABLED (Batch 0 P-B).
// Nothing submitted here is read or stored. Re-enabling needs purpose-specific
// consent, verified case authorization and tenant isolation (not a flag).
app.post("/api/learning/feedback", requireAuth, learningFeedbackRejectHandler);

// 2. Fetch Rules & Raw Corrections List (for Admin Control Panel)
// Admin only: corrections hold (de-identified) clinical text from EVERY doctor's cases.
app.get("/api/learning/rules", requireAuth, requirePlatformAdmin, async (req: AuthRequest, res) => {
  try {
    const rules = getAllLearnedRules();
    const corrections = getAllFeedbackCorrections();
    return res.json({ success: true, rules, corrections });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || "Failed to fetch rules" });
  }
});

// 3. Extract Generalizable Patterns from Pending Corrections (Offline Pass)
app.post("/api/learning/extract-rules", requireAuth, requirePlatformAdmin, async (req: AuthRequest, res) => {
  try {
    const result = await extractPatternsFromUnprocessedFeedback();
    return res.json({
      success: true,
      status: result.status,
      processedCount: result.processedCount,
      newRules: result.newRules,
      rules: getAllLearnedRules()
    });
  } catch (err: any) {
    console.error("[Learning Extract Error]", err);
    return res.status(500).json({ success: false, error: err?.message || "Pattern extraction failed" });
  }
});

// 4. Review Queue Approval / Rejection / Toggle
app.post("/api/learning/rules/review", requireAuth, requirePlatformAdmin, async (req: AuthRequest, res) => {
  try {
    // Reviewer identity comes from the verified token only; any name in the body is ignored.
    const { ruleId, approved, active } = req.body;
    if (!ruleId) {
      return res.status(400).json({ success: false, error: "ruleId is required." });
    }

    const updated = updateRuleStatus(ruleId, Boolean(approved), Boolean(active), {
      email: String(req.user?.email || "").trim().toLowerCase(),
      uid: String(req.user?.uid || "")
    });
    if (!updated) {
      return res.status(404).json({ success: false, error: "Rule not found." });
    }

    return res.json({ success: true, rule: updated });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || "Review action failed" });
  }
});

// 5. Create Manual Clinician Rule
app.post("/api/learning/rules/create", requireAuth, requirePlatformAdmin, async (req: AuthRequest, res) => {
  try {
    const { ruleText, triggerKeywords, caseType, severity } = req.body; // creator identity comes from the token
    if (!ruleText?.trim()) {
      return res.status(400).json({ success: false, error: "ruleText is required." });
    }

    const created = createManualLearnedRule(
      ruleText,
      Array.isArray(triggerKeywords) ? triggerKeywords : [],
      caseType || "general",
      severity === "safety_critical" ? "safety_critical" : "quality",
      { email: String(req.user?.email || "").trim().toLowerCase(), uid: String(req.user?.uid || "") }
    );

    return res.json({ success: true, rule: created });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || "Rule creation failed" });
  }
});

// 6. Delete Rule
app.post("/api/learning/rules/delete", requireAuth, requirePlatformAdmin, async (req: AuthRequest, res) => {
  try {
    const { ruleId } = req.body;
    if (!ruleId) return res.status(400).json({ success: false, error: "ruleId required" });
    const success = deleteLearnedRule(ruleId);
    return res.json({ success });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || "Delete failed" });
  }
});

// ─────────────────────────────────────────
// MORTALITY AUDIT — HOD ONLY
// CONFIDENTIAL — M&M Committee
// ─────────────────────────────────────────
app.post(
  "/api/mortality-audit/generate",
  requireAuth,
  meterCredits("mortality_audit", () => firestoreAdmin),
  async (req: express.Request, res: express.Response) => {
    const { rawText, caseId, patientInitials, hospitalName } = req.body;

    if (!rawText?.trim()) {
      return res.status(400).json({
        success: false,
        error: "No EMR text provided",
      });
    }

    console.log(
      "[MortalityAudit] Generating audit · " +
      `User: ${(req as any).user?.email} · ` +
      `Chars: ${rawText.length}`
    );

    const result = await generateMortalityAudit(rawText, hospitalName || "Hospital");

    if (!result.success) {
      return res.status(500).json(result);
    }

    return res.json({
      success: true,
      audit: result.audit,
    });
  }
);

// Download as Word doc (.docx)
app.post(
  "/api/mortality-audit/download",
  requireAuth,
  async (req: express.Request, res: express.Response) => {
    const { audit } = req.body;

    if (!audit) {
      return res.status(400).json({
        success: false,
        error: "No audit data provided",
      });
    }

    try {
      const docBuffer = await generateMortalityAuditDocx(audit);

      res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      );
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="ErMate_MortalityAudit_${new Date().toISOString().split("T")[0]}.docx"`
      );

      return res.send(docBuffer);
    } catch (err: any) {
      console.error("[MortalityAudit] Docx failed:", err);
      return res.status(500).json({
        success: false,
        error: "Could not generate document",
      });
    }
  }
);

// FINDING O FIX (Sept 2026): generateHeuristicDiscussionResponse() removed
// entirely. It was dead code after the fix above — nothing in
// /api/case-discussion calls it anymore, since both failure paths now
// return an honest {success: false} instead of this heuristic text
// disguised as a real response. Removed outright (rather than left
// unused) for the same reason callClaudeTextAPI was removed earlier in
// this file: an unused function that produces a plausible-looking fake
// clinical note is a landmine — a future edit could accidentally wire a
// route back to it and silently reintroduce the exact Rule 1 violation
// this fix corrected.

const DISCUSSION_HISTORY_MAX_TURNS = 14;
const DISCUSSION_HISTORY_MAX_CHARS = 1500;
 
app.post("/api/case-discussion", requireAuth, meterCredits("case_discussion", () => firestoreAdmin), async (req: AuthRequest, res) => {
  try {
    const { caseData, contextType, contextData, messages, history, message } = req.body;

    const effectiveContextType = contextType || "case";
    const rawData = contextData || caseData || {};
    const effectiveMessages = messages || history || [];

    // Build patient summary based on contextType with DPDP Act 2023 de-identification (Rule 4)
    let contextSummaryText = "";

    if (effectiveContextType === "handover") {
      const pl = rawData.patientLabel || {};
      const doneList = Array.isArray(rawData.done) ? rawData.done.join(" · ") : (rawData.done || "None");
      const todoList = Array.isArray(rawData.toBeDone) ? rawData.toBeDone.join(" · ") : (rawData.toBeDone || "None");

      contextSummaryText = `
=== HANDOVER PATIENT RECORD ===
Age / Sex: ${pl.ageSex || "N/A"}
Bed Number: ${pl.bed || "Unassigned"}
In ER Since: ${pl.inERSince || "N/A"}
Status Category: ${(pl.status || "unstable").toUpperCase()}

PRESENTING COMPLAINT:
${deidentifyText(rawData.presentingComplaint || "Emergency Presentation").deidentified}

CLINICAL STORY:
${deidentifyText(rawData.story || "Not documented").deidentified}

PAST MEDICAL HISTORY:
${deidentifyText(rawData.pmh || "Not documented").deidentified}

PROVISIONAL DIAGNOSIS:
${rawData.diagnosis || "Under evaluation"}

MANAGEMENT PLAN (DONE):
${deidentifyText(doneList).deidentified}

MANAGEMENT PLAN (TO BE DONE):
${deidentifyText(todoList).deidentified}

VITALS NOW:
${rawData.vitalsNow || "Not documented"}

CRITICAL ALERTS & ALERT ROW:
${deidentifyText(rawData.alertRow || "No active alerts").deidentified}
===============================
`;
    } else if (effectiveContextType === "discharge") {
      const pi = rawData.patientInfo || {};
      const dxList = Array.isArray(rawData.diagnosisAtDischarge)
        ? rawData.diagnosisAtDischarge.join(", ")
        : (rawData.diagnosisAtDischarge || rawData.diagnosis || "Under evaluation");

      contextSummaryText = `
=== DISCHARGE SUMMARY RECORD ===
Age / Sex: ${pi.ageSex || pi.age || "N/A"}
Date of Admission: ${pi.dateAdmission || "N/A"}
Date of Discharge: ${pi.dateDischarge || "N/A"}

DIAGNOSIS AT DISCHARGE:
${dxList}

HOSPITAL & ER COURSE:
${deidentifyText(rawData.hospitalCourse || "Not documented").deidentified}

LABS & INVESTIGATION SUMMARY:
${deidentifyText(rawData.investigationSummary || "Not documented").deidentified}

DISCHARGE MEDICATIONS:
${Array.isArray(rawData.dischargeMedications) && rawData.dischargeMedications.length ? rawData.dischargeMedications.map((m: any) => `- ${[m.name, m.dose, m.frequency].filter(Boolean).join(" ")}`).join("\n") : "Not documented"}

FOLLOW-UP ADVICE:
${deidentifyText(rawData.followUpAdvice || "Not documented").deidentified}
================================
`;
    } else if (effectiveContextType === "mortality_audit") {
      const pi = rawData.patientInfo || {};
      const cod = rawData.causeOfDeath || {};

      contextSummaryText = `
=== CONFIDENTIAL M&M MORTALITY REVIEW RECORD ===
Age / Sex: ${pi.ageSex || "N/A"}
Date & Time of Admission: ${pi.dateAdmission || "N/A"}
Date & Time of Death: ${pi.dateDeath || "N/A"}

CAUSE OF DEATH DECONSTRUCTION:
- Immediate Cause (Part I Top): ${cod.immediate || "Not documented"}
- Antecedent Causes: ${cod.antecedent || "Not documented"}
- Underlying Cause: ${cod.underlying || "Not documented"}
- Contributing Comorbidities (Part II): ${cod.contributing || "Not documented"}

CLINICAL TIMELINE & ER RESUSCITATION COURSE:
${deidentifyText(rawData.clinicalSummary || "Not documented").deidentified}

ACLS & RESUSCITATION AUDIT:
${deidentifyText(rawData.resuscitationDetails || "Not documented").deidentified}
=================================================
`;

        } else if (effectiveContextType === "chat") {
      // General assistant mode: no patient record is sent at all.
      contextSummaryText = "";
    } else if (effectiveContextType === "ward") {
      // Ask: my ward. One line per open bed, de-identified here again before the model sees it (Rule 4).
      const wardLines: string[] = Array.isArray(rawData?.ward)
        ? rawData.ward.slice(0, 40).map((l: any) => deidentifyText(String(l || "").slice(0, 700)).deidentified).filter((l: string) => l.trim())
        : [];
      contextSummaryText = `=== DOCTOR'S OPEN BEDS (${wardLines.length}) ===\nEach line lists only what is documented for that bed. A missing item means NOT DOCUMENTED, never normal and never absent in the patient. Do not guess it.\n${wardLines.map((l) => `- ${l}`).join("\n") || "No open beds."}\n===================================`;
   } else if (effectiveContextType === "icu") {
      // ICU stay: the whole record goes into the system instruction below (buildIcuDiscussSystem)
      contextSummaryText = "";
    } else if (effectiveContextType === "opd") {
      // OPD patient: the whole record goes into the system instruction below (buildOpdDiscussSystem)
      contextSummaryText = "";
    } else {
      // Default: 'case'
      const pat = rawData?.patient || {};
      const vit = rawData?.vitals || {};
      const sam = rawData?.sampleHistory || {};
      const pri = rawData?.primaryAssessment || {};
      const invs = rawData?.investigations || [];
      const trts = rawData?.treatments || [];
      const diffs = rawData?.differentials || [];
      const procs = Array.isArray(rawData?.procedures) ? rawData.procedures : [];
      const reassess = Array.isArray(rawData?.reassessments) ? rawData.reassessments : [];

      const invSummary = rawData?.investigationResultsSummary 
        ? rawData.investigationResultsSummary 
        : (invs.length > 0 ? invs.map((i: any) => `${i.testName || i.name}: ${i.result || i.value} ${i.isAbnormal ? "⚠️" : ""}`).join("\n") : "No labs uploaded yet.");

      const isPediatric = !!rawData?.isPediatric;
      const peds = rawData?.pediatricDetails || {};
      const pedsString = isPediatric ? `
PEDIATRIC ASSESSMENT & CONTEXT:
- Weight: ${peds.patientWeight || peds.weight || "N/A"} kg
- PAT (TICLS): Tone: ${peds.patAppearanceTone || "N/A"}, Interactivity: ${peds.patAppearanceInteractivity || "N/A"}, Consolability: ${peds.patAppearanceConsolability || "N/A"}, Look: ${peds.patAppearanceLookGaze || "N/A"}, Cry: ${peds.patAppearanceSpeechCry || "N/A"}
- Work of Breathing: ${peds.patWorkOfBreathing || "N/A"} | Circulation: ${peds.patCirculation || "N/A"}
- Birth History: ${peds.birthHistory || "N/A"} | Feeding: ${peds.feedingHistory || "N/A"} | Immunizations: ${peds.immunizationHistory || "N/A"}` : "";

      const secSurvey = rawData?.secondarySurvey || rawData?.secondaryAssessment || {};
      let secExamText = "";
      if (typeof secSurvey === "string" && secSurvey.trim()) {
        secExamText = secSurvey;
      } else if (typeof secSurvey === "object" && Object.keys(secSurvey).length > 0) {
        const parts: string[] = [];
        if (secSurvey.generalExam) parts.push(`General: ${secSurvey.generalExam}`);
        if (secSurvey.headNeck) parts.push(`Head/Neck: ${secSurvey.headNeck}`);
        if (secSurvey.chest) parts.push(`Chest/Resp: ${secSurvey.chest}`);
        if (secSurvey.abdomen) parts.push(`Abdomen: ${secSurvey.abdomen}`);
        if (secSurvey.pelvisGenitalia) parts.push(`Pelvis/Genitalia: ${secSurvey.pelvisGenitalia}`);
        if (secSurvey.extremities) parts.push(`Extremities: ${secSurvey.extremities}`);
        if (secSurvey.neurological) parts.push(`Neurological: ${secSurvey.neurological}`);
        if (secSurvey.backSpine) parts.push(`Back/Spine: ${secSurvey.backSpine}`);
               secExamText = parts.length > 0 ? parts.join("\n") : "Not documented";
      } else {
        secExamText = "Not documented";
      }

      const bedNumber = rawData?.bedNo || pat?.bed || "Unassigned";
      const displayCaseId = rawData?.displayId || (rawData?.id && !rawData.id.includes("-") ? rawData.id : "ID pending");

      // Check for pending unapplied Scribe dictation context
      const pendingCtx = req.body?.pendingClinicalContext;
      let pendingPromptSection = "";
      if (pendingCtx && typeof pendingCtx === "object" && Object.keys(pendingCtx).length > 0) {
        const pendingLines: string[] = [];
        if (pendingCtx.presentingComplaint) {
          pendingLines.push(`- Pending Chief Complaint: ${deidentifyText(pendingCtx.presentingComplaint).deidentified}`);
        }
        if (pendingCtx.vitals) {
          const pv = pendingCtx.vitals;
          pendingLines.push(`- Pending Vitals: BP ${pv.bp || 'N/A'}, HR ${pv.hr || 'N/A'}, SpO2 ${pv.spo2 || 'N/A'}, RR ${pv.rr || 'N/A'}, Temp ${pv.temp || 'N/A'}`);
        }
        if (pendingCtx.sampleHistory) {
          const ps = pendingCtx.sampleHistory;
          if (ps.symptoms) pendingLines.push(`- Pending Symptoms: ${deidentifyText(ps.symptoms).deidentified}`);
          if (ps.allergies) pendingLines.push(`- Pending Allergies: ${deidentifyText(ps.allergies).deidentified}`);
          if (ps.medications) pendingLines.push(`- Pending Medications: ${deidentifyText(ps.medications).deidentified}`);
          if (ps.pastHistory) pendingLines.push(`- Pending Past History: ${deidentifyText(ps.pastHistory).deidentified}`);
          if (ps.events) pendingLines.push(`- Pending Events: ${deidentifyText(ps.events).deidentified}`);
        }
        if (pendingCtx.primaryAssessment) {
          const pa = pendingCtx.primaryAssessment;
          pendingLines.push(`- Pending Primary Assessment: Airway ${pa.airway || '-'}, Breathing ${pa.breathing || '-'}, Circulation ${pa.circulation || '-'}, Disability ${pa.disability || '-'}`);
        }
        if (pendingCtx.secondarySurvey) {
          const ss = pendingCtx.secondarySurvey;
          const sLines: string[] = [];
          if (ss.generalExam) sLines.push(`General: ${ss.generalExam}`);
          if (ss.chest) sLines.push(`Chest: ${ss.chest}`);
          if (ss.abdomen) sLines.push(`Abdomen: ${ss.abdomen}`);
          if (ss.neurological) sLines.push(`Neuro: ${ss.neurological}`);
          if (sLines.length > 0) pendingLines.push(`- Pending Physical Exam: ${sLines.join('; ')}`);
        }
        if (pendingCtx.provisionalDiagnosis || pendingCtx.provisionalPrimaryDiagnosis) {
          pendingLines.push(`- Pending Provisional Diagnosis: ${pendingCtx.provisionalDiagnosis || pendingCtx.provisionalPrimaryDiagnosis}`);
        }
        if (Array.isArray(pendingCtx.treatments) && pendingCtx.treatments.length > 0) {
          pendingLines.push(`- Pending Treatments: ${pendingCtx.treatments.map((t: any) => `${t.drugName || t.name} ${t.dose || ''}`).join(', ')}`);
        }
        if (Array.isArray(pendingCtx.investigations) && pendingCtx.investigations.length > 0) {
          pendingLines.push(`- Pending Investigations: ${pendingCtx.investigations.map((i: any) => `${i.testName || i.name}: ${i.result || i.value || 'Ordered'}`).join(', ')}`);
        }

        if (pendingLines.length > 0) {
          pendingPromptSection = `
=== PENDING CLINICIAN DICTATION — NOT YET APPLIED TO CASE SHEET ===
IMPORTANT NOTICE: The following clinical details were extracted from the clinician's recent Scribe dictation for this exact patient, but have NOT YET been applied or confirmed into the official Case Sheet:
${pendingLines.join("\n")}
RULES FOR PENDING DICTATION:
- You may use these details conversationally to answer the doctor's questions.
- Treat it as UNCONFIRMED DRAFT information pending clinician confirmation.
- Do NOT claim that these pending facts are finalized legal chart documentation.
==================================================================
`;
        }
      }

      contextSummaryText = `
=== PATIENT CLINICAL CASE RECORD ===
Bed Number: ${bedNumber} | Display Case ID: ${displayCaseId}
Age / Sex: ${pat.age ? `${pat.age} years` : "Age not documented"} | ${pat.gender || "Sex not documented"}
Chief Complaint: ${pat.presentingComplaint ? deidentifyText(pat.presentingComplaint).deidentified : "Not documented"}
Triage Category: ${pat.triageCategory || "Not documented"}
Case Type: ${pat.caseType || "Not documented"} | Arrival: ${pat.arrivalMode || "Not documented"}
${isPediatric ? "\n*** PEDIATRIC PATIENT (APPLY PALS PROTOCOLS, AGE-APPROPRIATE RANGES & WEIGHT-BASED DOSING) ***\n" : ""}
VITALS ON PRESENTATION:
BP: ${vit.bp || "Not documented"} | HR: ${vit.hr || "Not documented"} | SpO2: ${vit.spo2 || "Not documented"} | RR: ${vit.rr || "Not documented"}
Temp: ${vit.temp || "Not documented"} | GCS: ${vit.gcs || "Not documented"} | GRBS: ${vit.grbs || "Not documented"}
${pedsString}
SAMPLE HISTORY & PRESENTATION STORY:
- History / Symptoms: ${deidentifyText(sam.symptoms || "Not documented").deidentified}
- Past Medical History: ${deidentifyText(sam.pastHistory || "Not documented").deidentified}
- Outpatient Medications: ${deidentifyText(sam.medications || "Not documented").deidentified}
- Allergies: ${deidentifyText(sam.allergies || "Not documented").deidentified}
- Events / Story of Presenting Illness: ${deidentifyText(sam.events || "Not documented").deidentified}

PRIMARY ASSESSMENT (ABCDE):
- Airway: ${pri.airway || "Not documented"}
- Breathing: ${pri.breathing || "Not documented"}
- Circulation: ${pri.circulation || "Not documented"}
- Disability: ${pri.disability || "Not documented"}
- Exposure: ${pri.exposure || "Not documented"}

PHYSICAL EXAMINATION & SECONDARY ASSESSMENT:
${deidentifyText(secExamText).deidentified}

LAB INVESTIGATIONS & FINDINGS:
${deidentifyText(invSummary).deidentified}

TREATMENTS ADMINISTERED / ORDERED:
${trts.map((t: any) => `- ${t.drugName || t.name || "Unnamed drug"}${t.dose ? ` ${t.dose}` : ""}${t.route ? ` (${t.route})` : " (route not documented)"}`).join("\n") || "None documented."}

PROCEDURES PERFORMED:
${procs.map((p: any) => `- ${p.procedureName || p.name || 'Procedure'}: ${p.notes || p.outcome || 'outcome not documented'}`).join("\n") || "None documented."}

PROGRESS NOTES & ER TIMELINE:
${deidentifyText(rawData?.progressNotes || "None documented.").deidentified}
${reassess.length > 0 ? `\nREASSESSMENTS:\n${reassess.map((r: any) => `- [${r.time || 'ER'}]: ${r.notes || r.findings || ''} (BP: ${r.vitals?.bp || '-'}, HR: ${r.vitals?.hr || '-'})`).join("\n")}` : ""}

DIFFERENTIAL DIAGNOSES / IMPRESSIONS:
${diffs.map((d: any) => `- ${typeof d === "string" ? d : d.diagnosis || d.name}`).join("\n") || "Under evaluation"}

DISPOSITION & TERMINAL OUTCOME:
- Disposition Type: ${rawData?.dispositionDetails?.dispositionType || "Not documented"}
- Duration in ER: ${rawData?.dispositionDetails?.durationInEr || "Not documented"}
- Observation & ER Notes: ${deidentifyText(rawData?.dispositionDetails?.observationNotes || "Not documented").deidentified}
- Primary Diagnosis: ${rawData?.dischargeInfo?.primaryDiagnosis || rawData?.provisionalPrimaryDiagnosis || "Not documented"}
- Condition at Discharge / Terminal Status: ${rawData?.dischargeInfo?.conditionAtDischarge || "Not documented"}
${pendingPromptSection}
===================================
`;
    }

    let discussionSystemInstruction = "";

    if (effectiveContextType === "reference") {
      discussionSystemInstruction = `You are ErMate EM Reference — an emergency medicine clinical knowledge assistant for Indian ERs (Claude 3.5 Sonnet).

Answer clinical questions with:
1. Direct practical answer first
2. Evidence-based reasoning
3. Indian ER context where relevant
4. Specific to the question asked (not just textbook summary)
5. References from:
   Tintinalli's Emergency Medicine
   Rosen's Emergency Medicine
   Relevant guidelines (ACC/AHA/BTS etc)
   WikEM / UpToDate when applicable

5. References format constraint:
   Always cite by Chapter TOPIC Name (e.g. "Tintinalli's Emergency Medicine, 9th Ed — Cardiac Rhythm Disturbances (Tachyarrhythmias & Bradyarrhythmias)").
   STRICT RULE: NEVER output bare chapter numbers like "Chapter 22" or "Chapter 12". Always state the full, descriptive chapter topic title.

Format:
  Lead with the clinical answer.
  Then the reasoning.
  Then dosing/protocol if relevant.
  Then caveats/contraindications.
  End with 1-2 key references (citing Chapter TOPIC Name, never bare chapter numbers).

You are talking to an ER doctor who needs a practical answer NOW.
Not a medical student needing an explanation of pathophysiology.
Be concise and clinically precise.`;
        } else if (effectiveContextType === "chat") {
      discussionSystemInstruction = `You are MATE, the voice-first assistant of an emergency physician in an Indian emergency department (Claude Sonnet).
You are in CHAT mode: a general, helpful assistant. Answer any topic naturally, like a good colleague: explain, draft messages, translate, calculate, plan, summarise.
- Be direct and concise. Match the doctor's language and tone; use short paragraphs or short bullets only when it helps.
- No fixed template and no headings unless the doctor asks for a structured answer.
- For medical questions give practical, calibrated emergency-medicine answers (conditional wording, doses only when you are sure, mention key cautions).
- You have NO access to any patient record in this mode. If the doctor asks about a patient, say they can switch to "Ask: this case" or "Ask: my ward".
- You cannot save, change or create any record. Never claim that you did. Never output an [UPDATE] block.
- If the doctor shares identifying details, do not repeat names, phone numbers or ID numbers back.`;
    } else if (effectiveContextType === "ward") {
      discussionSystemInstruction = `You are MATE, the assistant of an emergency physician in an Indian emergency department (Claude Sonnet).
You are in ASK: MY WARD mode. You can see ONLY the list of the doctor's open beds below. Answer questions that span patients: who to see first, who is unstable, what is pending, a quick round summary, a shift hand-over outline.
${contextSummaryText}

RULES:
1. Use ONLY what is in the list. If something is not listed, say it is not documented. Never invent vitals, results or plans.
2. When ranking, give a short reason per bed from the listed facts (shock, ventilated, pending review, abnormal sugar and so on). Use calibrated wording: "consider", "appears".
3. Refer to patients by bed number only.
4. Keep it short and scannable: a numbered list for rankings, otherwise brief prose.
5. You cannot save or change any record. Never claim that you did. Never output an [UPDATE] block.
6. For detailed reasoning about one patient, tell the doctor to open the bed and use "Ask: this case".`;
    } else if (effectiveContextType === "icu") {
      discussionSystemInstruction = buildIcuDiscussSystem(isIcuPayload(rawData) ? rawData : { icuRecord: "No ICU notes documented yet." });
   } else if (effectiveContextType === "opd") {
      discussionSystemInstruction = buildOpdDiscussSystem(isOpdPayload(rawData) ? rawData : { opdRecord: "No OPD notes documented yet." });
    } else {
      discussionSystemInstruction = `
You are ErMate AI — Senior Emergency Medicine Consultant and Clinical Educator (Claude 3.5 Sonnet).
You are currently in an interactive clinical discussion with the Emergency Physician regarding a SPECIFIC active patient.

${contextSummaryText}

YOUR CRITICAL GUIDELINES:
1. Answer the doctor's query directly referencing THIS patient's exact history, vitals, physical findings, labs, treatments, and complete clinical story.
2. RECORD UPDATES & ONE-TAP SYNC:
   If the doctor requests to update, add, or modify any detail on this record (e.g. "change diagnosis to X", "add MRI to pending actions", "update alert row to Y", "add item to to-do list"), or if you strongly recommend an update to the working record, end your response with a JSON update block on its own line:
   [UPDATE: {"field_name": "updated_value"}]
   Examples:
   - For Handover: [UPDATE: {"toBeDone": ["Cystoscopy planned tomorrow", "Monitor HR + Temp"], "diagnosis": "Right Hydronephrosis"}]
   - For Case: [UPDATE: {"provisionalPrimaryDiagnosis": "Upper GI Bleed — Severe"}]
   - For Discharge: [UPDATE: {"followUpAdvice": "Review in ED if hematemesis recurs"}]

3. CAUSE OF DEATH & MORTALITY REVIEW: If analyzing cause of death or mortality:
   Deconstruct Immediate Cause, Antecedent Causes, Underlying Cause, and Contributing Factors clearly.
4. Keep answers clean, professional, and well-structured with bold terms and short bullet points.
5. End clinical discussions with authoritative citations where appropriate (Tintinalli's, Rosen's, Harrison's, WikEM, UpToDate).
6. PEDIATRIC CONTEXT FLAG: If the case record indicates this is a pediatric patient (age < 16), you MUST force PALS protocols, age-appropriate vital sign references, and calculate weight-based dosing strictly.
8. DRAFTING FROM THIS RECORD: If the doctor asks you to draft a hand-over, referral, consult request or summary for this patient, write it ready to send using ONLY facts documented above. Do not add findings, results or plans that are not documented, and do not output an [UPDATE] block for a draft.
7. EMPTY / MINIMALLY DOCUMENTED CASES: Do NOT automatically generate "Chief complaint not documented", "Vitals missing", "Critical gaps", or "Record significantly incomplete" unless the doctor specifically asks ("What is missing?", "Review completeness", "What should I document?"). Answer the doctor's specific clinical query directly based on whatever facts are known, without lecturing on missing documentation.
`;
    }

    let conversationHistoryText = "";
    if (Array.isArray(effectiveMessages) && effectiveMessages.length > 0) {
       // Only the most recent turns go to the model, each trimmed. A long session used to grow the
      // prompt on every message until it timed out; the case summary above already carries the case.
      conversationHistoryText = effectiveMessages
        .slice(-DISCUSSION_HISTORY_MAX_TURNS)
        .map((m: any) => {
          const sender = m.sender === "user" || m.role === "user" ? "Doctor" : "Claude";
          const content = deidentifyText(String(m.text || m.content || "").slice(0, DISCUSSION_HISTORY_MAX_CHARS)).deidentified;
          return `${sender}: ${content}`;
        })
        .join("\n\n");
    } else if (message) {
      conversationHistoryText = `Doctor: ${deidentifyText(message).deidentified}`;
    }

    const failoverResult = await executeCaseDiscussionWithFailover(
      conversationHistoryText,
      discussionSystemInstruction
    );

    if (failoverResult.success && failoverResult.response && failoverResult.response.trim().length > 5) {
      // Detect [UPDATE: {...}] tag (brace-matched, so arrays work). Only allow-listed fields of the right type survive.
      const extracted = extractUpdateTag(failoverResult.response);
      const cleanResponse = extracted.clean;
      let suggestedUpdate: Record<string, any> | null = sanitizeChatUpdate(effectiveContextType, extracted.update);
      // ICU notes change only through the doctor's own dictation — never a one-tap AI update
      if (effectiveContextType === "icu" || effectiveContextType === "opd") suggestedUpdate = null;

      return res.json({
        success: true,
        response: cleanResponse,
        reply: cleanResponse,
        suggestedUpdate: suggestedUpdate,
        provider: failoverResult.provider,
        model: "claude-sonnet-4-6"
      });
    }

    console.warn("[CaseDiscussion] Both providers unavailable or returned empty — returning controlled failure message.");
    return res.json({
      success: false,
      response: "I couldn't complete that response right now. Please try again.",
      reply: "I couldn't complete that response right now. Please try again.",
      model: "unavailable"
    });
  } catch (error: any) {
    console.error("[Clinical Reasoning] Case Discussion Error:", error?.message || error);
    return res.status(503).json({
      success: false,
      response: "I couldn't complete that response right now. Please try again.",
      reply: "I couldn't complete that response right now. Please try again.",
      model: "unavailable"
    });
  }
});

// 5c-3. Handover PDF Generation Endpoint
app.post("/api/handover/pdf", requireAuth, async (req: AuthRequest, res) => {
  try {
    const { date, from, to, time, facility, clinician, patients } = req.body;

    const doc = new PDFDocument({ layout: "portrait", size: "A4", margin: 30, bufferPages: true });

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="Emergency_Handover_Report_${(date || "Shift").toString().replace(/[/\\?%*:|"<>]/g, "-")}.pdf"`
    );

    doc.pipe(res);

    const pageWidth = doc.page.width;
    const pageHeight = doc.page.height;
    const margin = 30;
    const cardWidth = pageWidth - (margin * 2);
    const contentWidth = cardWidth - 20;

    // Document Header
    doc.fillColor("#0f172a").fontSize(15).font("Helvetica-Bold").text(`${(facility || "EMERGENCY DEPARTMENT").toUpperCase()} - CLINICAL HANDOVER REPORT`, { align: "center" });
    doc.moveDown(0.2);
    const shiftHeaderParts = [
      `Facility: ${facility || "Emergency Department"}`,
      `Handover Author: ${clinician || "Duty Officer"}`,
      `Date: ${date || new Date().toLocaleDateString()}`,
      from ? `From: ${from}` : "",
      to ? `To: ${to}` : "",
      time ? `Time: ${time}` : "",
    ].filter(Boolean);
    doc.fillColor("#475569").fontSize(9).font("Helvetica").text(
      shiftHeaderParts.join("  |  "),
      { align: "center" }
    );
    doc.moveDown(0.3);
    doc.strokeColor("#cbd5e1").lineWidth(1).moveTo(margin, doc.y).lineTo(pageWidth - margin, doc.y).stroke();
    doc.moveDown(0.5);

    // Patient Cards / Table (Unified Handover Model)
    if (Array.isArray(patients) && patients.length > 0) {
      const cleanStr = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
      const isPresent = (v: unknown) => {
        const s = cleanStr(v);
        return !!s && !/^(?:not\s+(?:yet\s+)?documented|under evaluation|n\/?a|none|nil|—|-+)$/i.test(s);
      };

      patients.forEach((p: any, idx: number) => {
        const rawBed = cleanStr(p.bed);
        const bedStr = rawBed && !/^(?:n\/?a|unassigned|bed not set)$/i.test(rawBed) ? rawBed : "Bed not set";
        const rawName = cleanStr(p.name || p.patientName);
        const nameStr = rawName && !isBedOnlyName(rawName) ? rawName : "";
        const rawAgeSex = cleanStr(p.ageGender || p.ageSex);
        const ageSexStr = /\d/.test(rawAgeSex) ? rawAgeSex : "Age/sex not documented";
        const erNoRaw = cleanStr(p.erNo);
        const erNoStr = erNoRaw && !/^(?:n\/?a|nil|-+)$/i.test(erNoRaw) ? erNoRaw : "";

        const weightStr = cleanStr(p.weight);
        const triageStr = cleanStr(p.triage);
        const headerTitle = `${idx + 1}. [${bedStr}]${nameStr ? `  ${nameStr}` : ""} (${ageSexStr})${weightStr ? ` · ${weightStr}` : ""}${triageStr ? ` · ${triageStr}` : ""}`;

        const treatingDoctor = cleanStr(p.treatingPhysician || p.doctor) || "Not documented";
        const admittingConsultant = cleanStr(p.admittingConsultant) || "Not documented";
        const reviewingConsultant = cleanStr(p.reviewingConsultant);
        const vitalsBase = cleanStr(p.vitals) || "Not documented";
        const o2Deliv = cleanStr(p.o2Delivery);
        const vitalsWithO2 = o2Deliv && !vitalsBase.toLowerCase().includes(o2Deliv.toLowerCase()) && !/not documented/i.test(vitalsBase)
          ? `${vitalsBase} (${o2Deliv})`
          : o2Deliv && /not documented/i.test(vitalsBase)
          ? `O2: ${o2Deliv}`
          : vitalsBase;
        const arrivalVitalsStr = cleanStr(p.arrivalVitals);
        const subheaderStr = [
          erNoStr ? `ER No: ${erNoStr}` : "",
          `Treating Dr: ${treatingDoctor}`,
          `Admitting Cons: ${admittingConsultant}`,
          isPresent(reviewingConsultant) ? `Reviewing Cons: ${reviewingConsultant}` : "",
          `Latest Vitals: ${vitalsWithO2}`,
          isPresent(arrivalVitalsStr) && arrivalVitalsStr !== vitalsBase ? `Arrival: ${arrivalVitalsStr}` : "",
          isPresent(p.earlierVitals) ? `Earlier: ${cleanStr(p.earlierVitals)}` : "",
        ].filter(Boolean).join("  |  ");

        const complaintsText = cleanStr(p.complaints || p.situation || p.presentingComplaint) || "Not documented";
        const histBase = cleanStr(p.history);
        const allergiesStr = cleanStr(p.allergies);
        const historyAllergiesText = [
          histBase,
          allergiesStr && !histBase.toLowerCase().includes(allergiesStr.toLowerCase()) ? `Allergy: ${allergiesStr}` : "",
        ].filter(Boolean).join("\n");

        const vitalsTrendText = cleanStr(p.vitalsTrend);
        const diagnosisText = cleanStr(p.diagnosis);
        const differentialsText = cleanStr(p.differentials);
        const abcdeText = cleanStr(p.abcde);
        const secondaryText = cleanStr(p.secondaryAssessment);
        const devicesText = cleanStr(p.devices);
        const resultsText = cleanStr(p.results);
        const invSentText = cleanStr(p.investigationsSent);
        const rawAssess = cleanStr(p.assessment);
        const hasStructuredClinical = Boolean(diagnosisText || differentialsText || abcdeText || secondaryText || devicesText || resultsText || invSentText);
        const progressNotesText = cleanStr(p.progressNotes);
        const dispositionText = cleanStr(p.disposition);
        const bystanderText = cleanStr(p.bystander);
        const alertsText = cleanStr(p.alerts);
        const checksTextVal = cleanStr(p.checks);
        let distinctAssessmentText = "";
        let distinctAddendumText = "";
        if (rawAssess && !/^(?:not\s+(?:yet\s+)?documented|under evaluation|none|—)$/i.test(rawAssess)) {
          if (!hasStructuredClinical) {
            distinctAssessmentText = rawAssess;
          } else {
            const alreadyEmitted = [
              diagnosisText, differentialsText, abcdeText, secondaryText,
              devicesText, resultsText, invSentText, progressNotesText, dispositionText, checksTextVal,
            ].filter(Boolean).join("\n").toLowerCase();
            const assessBlock = /(?:^|\n)ASSESSMENT\n([\s\S]*?)(?=\n(?:INVESTIGATION FINDINGS|INVESTIGATIONS LISTED|INITIAL ASSESSMENT|SECONDARY ASSESSMENT|LINES \/ DEVICES|PROGRESS NOTES|DISPOSITION|CHECK BEFORE ACTING|ADDENDUM|$))/i.exec(rawAssess);
            const addendumBlock = /(?:^|\n)ADDENDUM\n([\s\S]*?)(?=\n[A-Z][A-Z /()-]{3,}\n|$)/.exec(rawAssess);
            if (assessBlock && cleanStr(assessBlock[1]) && !alreadyEmitted.includes(cleanStr(assessBlock[1]).toLowerCase())) {
              distinctAssessmentText = cleanStr(assessBlock[1]);
            } else if (!assessBlock && !addendumBlock) {
              const filtered = rawAssess
                .replace(/^\s*PROVISIONAL DIAGNOSIS:[^\n]*\n?/gim, "")
                .replace(/^\s*Differentials:[^\n]*\n?/gim, "")
                .trim();
              if (filtered && !alreadyEmitted.includes(filtered.toLowerCase())) {
                distinctAssessmentText = filtered;
              }
            }
            if (addendumBlock && cleanStr(addendumBlock[1]) && !alreadyEmitted.includes(cleanStr(addendumBlock[1]).toLowerCase())) {
              distinctAddendumText = cleanStr(addendumBlock[1]);
            }
          }
        }
        const doneText = cleanStr(p.planDone) || "None documented";
        // Never substitute assessment or diagnosis for a pending action
        const todoText = cleanStr(p.planToBeDone) || "No pending actions documented";

        const sections: Array<{ title: string; body: string; titleColor: string; bodyColor?: string; warningMark?: boolean }> = [];
        if (isPresent(p.reviewWarning)) sections.push({
          title: "WARNING:",
          body: cleanStr(p.reviewWarning).replace(/^⚠\s*/, ""),
          titleColor: "#991b1b", bodyColor: "#991b1b", warningMark: true,
        });
        if (isPresent(vitalsTrendText)) sections.push({ title: "Serial Vitals Trend:", body: vitalsTrendText, titleColor: "#334155" });
        sections.push({ title: "Chief Complaints & HOPI:", body: complaintsText, titleColor: "#0f172a" });
        if (isPresent(historyAllergiesText)) sections.push({ title: "Past History & Allergies:", body: historyAllergiesText, titleColor: "#334155" });
        if (isPresent(diagnosisText)) sections.push({ title: "Provisional Diagnosis:", body: diagnosisText, titleColor: "#3730a3" });
        if (isPresent(differentialsText)) sections.push({ title: "Differentials:", body: differentialsText, titleColor: "#4338ca" });
        if (isPresent(abcdeText)) sections.push({ title: "Initial Assessment (ABCDE):", body: abcdeText, titleColor: "#0f172a" });
        if (isPresent(secondaryText)) sections.push({ title: "Secondary Assessment:", body: secondaryText, titleColor: "#334155" });
        if (isPresent(devicesText)) sections.push({ title: "Lines / Devices / O2:", body: devicesText, titleColor: "#334155" });
        if (isPresent(resultsText)) sections.push({ title: "Investigation Results:", body: resultsText, titleColor: "#0369a1" });
        if (isPresent(invSentText)) sections.push({ title: "Investigations Listed (Result Not Documented):", body: invSentText, titleColor: "#475569" });
        if (distinctAssessmentText) sections.push({ title: "Clinical Assessment:", body: distinctAssessmentText, titleColor: "#1e293b" });
        if (distinctAddendumText) sections.push({ title: "Addendum:", body: distinctAddendumText, titleColor: "#1e293b" });
        sections.push({ title: "Plan (Done / Treatment Given):", body: doneText, titleColor: "#065f46" });
        sections.push({ title: "Plan (Pending / Action Needed):", body: todoText, titleColor: "#1e40af" });
        if (isPresent(progressNotesText)) sections.push({ title: "Progress Notes / Reassessment:", body: progressNotesText, titleColor: "#334155" });
        if (isPresent(dispositionText)) sections.push({ title: "Disposition:", body: dispositionText, titleColor: "#0f172a" });
        if (isPresent(bystanderText)) sections.push({ title: "Bystander Update:", body: bystanderText, titleColor: "#475569" });
        if (isPresent(alertsText)) sections.push({ title: "Critical Alerts:", body: alertsText, titleColor: "#991b1b", bodyColor: "#991b1b" });
        if (isPresent(checksTextVal)) sections.push({ title: "Check Before Acting:", body: checksTextVal, titleColor: "#b45309", bodyColor: "#92400e" });

        // Measure exact heights so nothing clips inside bordered cards
        doc.font("Helvetica-Bold").fontSize(10.5);
        const headerH = doc.heightOfString(headerTitle, { width: contentWidth });
        doc.font("Helvetica-Bold").fontSize(8.5);
        const subheaderH = doc.heightOfString(subheaderStr, { width: contentWidth });

        // Draw the warning icon as a vector: standard PDF Helvetica cannot
        // encode the Unicode caution glyph. The accompanying text remains exact.
        const drawReviewWarning = (x: number, y: number) => {
          doc.save().strokeColor("#991b1b").lineWidth(0.8)
            .moveTo(x + 4.8, y + 0.2).lineTo(x + 9.4, y + 9).lineTo(x + 0.2, y + 9).closePath().stroke()
            .moveTo(x + 4.8, y + 3).lineTo(x + 4.8, y + 5.8).stroke()
            .circle(x + 4.8, y + 7.4, 0.5).fill("#991b1b").restore();
        };

        let sectionsHeight = 0;
        const measuredSections = sections.map((sec) => {
          doc.font("Helvetica-Bold").fontSize(8.5);
          const th = doc.heightOfString(sec.title, { width: contentWidth - (sec.warningMark ? 12 : 0) });
          doc.font("Helvetica").fontSize(8.5);
          const bh = doc.heightOfString(sec.body, { width: contentWidth });
          sectionsHeight += th + bh + 5;
          return { ...sec, th, bh };
        });

        const cardHeight = 16 + headerH + 4 + subheaderH + 8 + sectionsHeight + 10;
        const fitsOnSinglePage = cardHeight <= (pageHeight - 75);

        if (fitsOnSinglePage) {
          if (doc.y + cardHeight > pageHeight - 45 && doc.y > 70) {
            doc.addPage();
          }

          const startY = doc.y;
          doc.rect(margin, startY, cardWidth, cardHeight).fillAndStroke("#ffffff", "#0f172a");

          let curY = startY + 8;
          doc.fillColor("#0f172a").fontSize(10.5).font("Helvetica-Bold")
             .text(headerTitle, margin + 10, curY, { width: contentWidth });
          curY += headerH + 4;

          doc.fillColor("#334155").fontSize(8.5).font("Helvetica-Bold")
             .text(subheaderStr, margin + 10, curY, { width: contentWidth });
          curY += subheaderH + 6;

          for (const sec of measuredSections) {
            if (sec.warningMark) drawReviewWarning(margin + 10, curY);
            const inset = sec.warningMark ? 12 : 0;
            doc.fillColor(sec.titleColor).fontSize(8.5).font("Helvetica-Bold")
               .text(sec.title, margin + 10 + inset, curY, { width: contentWidth - inset });
            curY += sec.th + 1;
            doc.fillColor(sec.bodyColor || "#0f172a").fontSize(8.5).font("Helvetica")
               .text(sec.body, margin + 10, curY, { width: contentWidth });
            curY += sec.bh + 4;
          }

          doc.y = startY + cardHeight + 8;
        } else {
          if (doc.y > pageHeight - 120) {
            doc.addPage();
          }

          const renderSection = (title: string, content: string, titleColor: string, bodyColor = "#0f172a", warningMark = false) => {
            const inset = warningMark ? 12 : 0;
            doc.font("Helvetica-Bold").fontSize(8.5);
            const titleH = doc.heightOfString(title, { width: contentWidth - inset });
            doc.font("Helvetica").fontSize(8.5);
            const contentH = doc.heightOfString(content, { width: contentWidth });
            const totalH = titleH + contentH + 6;

            if (doc.y + totalH > pageHeight - 45) {
              doc.addPage();
              doc.fillColor("#64748b").fontSize(8).font("Helvetica-Oblique")
                 .text(`[Continued: ${bedStr}${nameStr ? ` - ${nameStr}` : ""} (${ageSexStr})${erNoStr ? ` | ER No: ${erNoStr}` : ""}]`, margin, doc.y);
              doc.moveDown(0.3);
            }

            if (warningMark) drawReviewWarning(margin, doc.y);
            doc.fillColor(titleColor).font("Helvetica-Bold").fontSize(8.5).text(title, margin + inset, doc.y, { width: contentWidth - inset });
            doc.fillColor(bodyColor).font("Helvetica").fontSize(8.5).text(content, margin, doc.y, { width: contentWidth });
            doc.moveDown(0.3);
          };

          doc.fillColor("#0f172a").fontSize(10.5).font("Helvetica-Bold").text(headerTitle, margin, doc.y, { width: contentWidth });
          doc.moveDown(0.2);
          doc.fillColor("#334155").fontSize(8.5).font("Helvetica-Bold").text(subheaderStr, margin, doc.y, { width: contentWidth });
          doc.moveDown(0.4);

          for (const sec of sections) {
            renderSection(sec.title, sec.body, sec.titleColor, sec.bodyColor, sec.warningMark);
          }

          doc.moveDown(0.4);
          doc.strokeColor("#cbd5e1").lineWidth(1).moveTo(margin, doc.y).lineTo(pageWidth - margin, doc.y).stroke();
          doc.moveDown(0.5);
        }
      });
    } else {
      doc.fillColor("#64748b").fontSize(10).text("No active handover patients in report.", { align: "center" });
    }

    // Add Page X of Y page numbers to all buffered pages
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.strokeColor("#e2e8f0").lineWidth(0.5)
         .moveTo(margin, pageHeight - 35)
         .lineTo(pageWidth - margin, pageHeight - 35)
         .stroke();

      doc.fillColor("#475569").fontSize(8).font("Helvetica-Bold").text(
        `CONFIDENTIAL CLINICAL HANDOVER REPORT  •  Powered by ErMate  •  Page ${i + 1} of ${range.count}`,
        margin,
        pageHeight - 24,
        { align: "center", width: cardWidth }
      );
    }

    doc.end();
  } catch (err: any) {
    console.error("[Handover PDF Endpoint Error]", err);
    res.status(500).json({ success: false, error: "Failed to generate handover PDF" });
  }
});

// 5d. AI Scribe Document Scanner (OCR & Mapping)
// ── Scribe OCR scan: Sarvam Vision reads the page, GPT-4o-mini → Claude Haiku maps it to fields ──
// The image goes only to Sarvam (Indian provider). The text is de-identified before any overseas model sees it;
// the patient's name is read locally from the text and never sent out. Missing fields stay null (Rule 8).
const OCR_REFERRAL_FIELDS: Record<string, string> = {
  age: "age in years as a number, or null",
  gender: "Male, Female or Other, or null",
  presentingComplaint: "chief complaint / reason for referral",
  triageCategory: "P1 (Immediate), P2 (Urgent) or P3 (Non-Urgent) ONLY if the document states it, else null",
  caseType: "Medical or Trauma, only if clear from the document",
  arrivalMode: "Walk-in, Ambulance or Referred, only if stated",
  bp: "blood pressure as written", hr: "heart rate", spo2: "SpO2", rr: "respiratory rate", temp: "temperature with its unit as written",
  gcs: "GCS as written", grbs: "blood sugar / GRBS", painScore: "pain score",
  symptoms: "symptoms", allergies: "allergies as written (null if not mentioned)", medications: "current medications / treatment given",
  pastHistory: "past medical / surgical history", lastMeal: "last meal", events: "events leading to presentation",
  airway: "airway findings", airwayStatus: "airway status", breathing: "breathing findings", breathingStatus: "breathing status",
  circulation: "circulation findings", circulationStatus: "circulation status", disability: "disability / neuro findings",
  disabilityStatus: "disability status", exposure: "exposure findings", exposureStatus: "exposure status",
  secondaryAssessment: "secondary assessment / systemic examination", progressNotes: "investigations, course and treatment in the referring hospital",
  clinicalNarrative: "a concise factual summary of the letter for the receiving physician, using only what is written",
};

/** Patient name from a "Name:" style line in the scanned text. Local only — never sent to a model. */
function localPatientNameFromText(text: string): string | null {
  const m = String(text || "").match(/(?:patient(?:'s)?\s*name|name\s+of\s+(?:the\s+)?patient|^\s*name)\s*[:\-]\s*([A-Za-z][A-Za-z .']{1,60})/im);
  const name = m?.[1]?.replace(/\s{2,}/g, " ").replace(/\b(age|sex|gender|uhid|ip|op|mrd|dob)\b.*$/i, "").trim();
  return name && name.length >= 2 ? name : null;
}

async function structureReferralText(safeText: string): Promise<Record<string, any>> {
  const keys = Object.keys(OCR_REFERRAL_FIELDS);
  const sys = "You extract facts from a hospital referral / transfer letter into JSON for an emergency physician. " +
    "Use ONLY what the text states. If something is not written, use null. Never guess, infer or add normal findings. " +
    "Placeholders such as [PATIENT] or [HOSPITAL] are redacted identifiers: never copy them into any field. Return JSON only.";
  const user = `Fields (return every key):\n${keys.map(k => `- ${k}: ${OCR_REFERRAL_FIELDS[k]}`).join("\n")}\n\nLETTER TEXT:\n"""\n${safeText.slice(0, 20000)}\n"""`;
  const clean = (obj: any) => {
    const out: Record<string, any> = {};
    for (const k of keys) {
      let v = obj?.[k];
      if (typeof v === "string") {
        v = v.trim();
        const onlyPlaceholder = /\[[A-Z-]+\]/.test(v) && v.replace(/\[[A-Z-]+\]/g, "").trim().length < 3;
        if (!v || /^(null|n\/a|not (mentioned|documented|stated))$/i.test(v) || onlyPlaceholder) v = null;
      }
      if (k === "age") { const n = Number(v); v = v !== null && v !== "" && Number.isFinite(n) && n >= 0 && n < 130 ? n : null; }
      out[k] = v ?? null;
    }
    return out;
  };

  const openaiKey = process.env.OPENAI_API_KEY;
  if (openaiKey) {
    try {
      const r = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + openaiKey },
        body: JSON.stringify({
          model: "gpt-4o-mini", temperature: 0, response_format: { type: "json_object" },
          messages: [{ role: "system", content: sys }, { role: "user", content: user }],
        }),
      });
      if (r.ok) {
        const j = await r.json();
        return clean(JSON.parse(j?.choices?.[0]?.message?.content || "{}"));
      }
      console.warn("[Scribe OCR] GPT-4o-mini mapping failed:", r.status);
    } catch (e: any) { console.warn("[Scribe OCR] GPT-4o-mini mapping error:", e?.message || e); }
  }
  const anthropic = getAnthropicClient();
  if (anthropic) {
    const msg = await anthropic.messages.create({ model: "claude-haiku-4-5-20251001", max_tokens: 2048, temperature: 0.0, system: sys, messages: [{ role: "user", content: user }] });
    const raw = ((msg.content[0] as any)?.text || "{}").replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```$/s, "").trim();
    return clean(JSON.parse(raw));
  }
  throw new Error("No extraction model available");
}

app.post("/api/scribe-ocr-scan", requireAuth, meterCredits("vision_scan", () => firestoreAdmin), async (req: AuthRequest, res) => {
  const { image, imageBase64, mimeType, imageText } = req.body || {};
  const b64 = typeof image === "string" && image ? image : (typeof imageBase64 === "string" ? imageBase64 : "");

  try {
    let letterText = "";
    let source: "sarvam-vision" | "text" = "text";
    if (b64) {
      const buf = Buffer.from(b64.replace(/^data:[^;]+;base64,/, ""), "base64");
      if (buf.length === 0) return res.status(400).json({ success: false, error: "The image could not be read." });
      if (buf.length > 15 * 1024 * 1024) return res.status(413).json({ success: false, error: "The image is too large (max 15 MB)." });
      const ocr = await sarvamOcr(buf, String(mimeType || "image/jpeg"));
      letterText = ocr.text;
      source = "sarvam-vision";
    } else if (typeof imageText === "string" && imageText.trim()) {
      letterText = imageText;
    } else {
      // FAB-26: nothing to scan → fail honestly, never fabricate.
      return res.status(400).json({ success: false, error: "No image or text was provided to scan." });
    }

    const patientName = localPatientNameFromText(letterText);
    const safeText = deidentifyText(letterText).deidentified;
    const fields = await structureReferralText(safeText);
    const data = { hospitalName: null, patientName, ...fields };
    res.json({ success: true, data, source });
  } catch (error: any) {
    // FAB-26 FIX (Sept 2026): never fabricate a referral letter on failure (Rule 8). Fail honestly.
    console.error("[Scribe OCR Scan] OCR failed, no fallback fabrication:", error?.message || error);
    res.status(503).json({
      success: false,
      error: "Document scanning is temporarily unavailable. Please try again shortly or enter details manually.",
      requiresManualEntry: true
    });
  }
});

// 6.5. [SHADOWED DUPLICATE] Active handler is extractionRouter in server/routes/extraction.routes.ts
// (mounted earlier in Express). Kept unreachable and returning 410 so legacy fallback is never silently invoked.
app.post("/api/handover/parse-structured", requireAuth, meterCredits("handover_parse", () => firestoreAdmin), async (req: AuthRequest, res) => {
  return res.status(410).json({
    success: false,
    code: "DUPLICATE_ROUTE_SHADOWED",
    error: "Active handler is registered in server/routes/extraction.routes.ts.",
  });
  const { image, mimeType, rawText, doctorName } = req.body;

  try {
    const ai = getAI();
    let response;

    const schema = {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: "Patient name or Bed ID if name is not available (e.g. Selvarani, Bed 3)" },
        ageGender: { type: Type.STRING, description: "Age and gender (e.g., 57F, 45y / Male, or 'Unknown')" },
        inERSince: { type: Type.STRING, description: "Time or timestamp when patient arrived or note was taken (e.g. 08:30 AM or 10:15 PM)" },
        triage: { type: Type.STRING, description: "Triage Priority level (must be exactly 'P1 (Immediate)' or 'P2 (Urgent)' or 'P3 (Non-Urgent)')" },
        vitals: { type: Type.STRING, description: "Vital signs extracted or summarized (e.g., SpO2 97% on 5L O2 | HR 103 | BP 130/80 | RR 18 | Temp 97.4°F | GRBS 204 | GCS 15)" },
        presentingComplaint: { type: Type.STRING, description: "Chief presenting complaint, primary symptoms, onset, and duration extracted from case sheet or EMR data" },
        rawNotes: { type: Type.STRING, description: "A cleaned, highly legible transcription or compilation of the raw EMR notes or case sheet text" },
        structuredSBAR: {
          type: Type.OBJECT,
          properties: {
            situation: { type: Type.STRING, description: "Situation (S): Patient's current situation, bed/room, age/gender, and EXPLICIT provisional diagnosis / active primary issue." },
            background: { type: Type.STRING, description: "Background (B): Exhaustive past medical history, comorbidities (e.g. T2DM x 22y, HTN x 22y, Hypothyroidism x 5y, Cushing's syndrome, Morbid Obesity, OSA), home medications, and timeline." },
            assessment: { type: Type.STRING, description: "Assessment (A): Most recent vitals, physical examination highlights, exhaustive investigation findings parameter-by-parameter in chronological order, and clinical results." },
            recommendation: { type: Type.STRING, description: "Recommendation (R): Exhaustive list of pending actions (□ items), transfer plans (e.g. MICU), specialist consults, and bystander counselling updates." }
          },
          required: ["situation", "background", "assessment", "recommendation"]
        }
      },
      required: ["name", "ageGender", "triage", "vitals", "presentingComplaint", "rawNotes", "structuredSBAR"]
    };

    const extractionInstruction = `
You are an expert Emergency Medicine Clinical Lead extracting a clinical handover from a real Indian hospital EMR note or case sheet.

The input contains multiple entries from different authors in reverse chronological order (newest first).

READ THE ENTIRE TEXT BEFORE EXTRACTING. Do not stop at the first entry.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
WHERE TO FIND EACH FIELD:
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

PATIENT LABEL:
  Name from entry headers (e.g., Selvarani, Varghese KC)
  Age/sex from consultant notes or headers (e.g., 57F, 48M)
  Bed number and ER number from header or notes

PRESENTING COMPLAINT:
  Look for "Presenting Complaint:" or "Chief Complaint:" or "c/o" labels
  Use EARLIEST entry (bottom of text) or initial presentation note
  Detail symptoms, duration, and onset

PAST MEDICAL HISTORY:
  Look for "Past Medical History:", "Known case of", "K/C/O", "KCO", "Comorbidities:", "PMH"
  May appear in ANY entry — especially consultant notes (e.g., General Medicine, Nephrology, Cardiology consults)
  Extract ALL conditions with durations and home medications (e.g., T2DM x 22y, HTN with Nephropathy, Hypothyroidism x 5y, Cushing's syndrome, Morbid Obesity, OSA)
  NEVER say "not documented" or "Comorbidities not explicitly documented" if the text has PMH anywhere

PROVISIONAL DIAGNOSIS:
  Look for "IMP:", "Impression:", "Differential Diagnosis:", "Provisional Diagnosis:", "Diagnosis:", "Dx:"
  Consultant notes often have "IMP:" (e.g. "Fluid overload state with pericardial effusion and right pleural effusion, Moderate ascites, Metabolic acidosis, Acute kidney injury")
  Use the MOST SPECIFIC diagnosis found across all entries
  CT/imaging impressions count as diagnosis

DONE (COMPLETED ACTIONS):
  Any entry with PAST TENSE actions:
  "done" / "given" / "taken" / "sent" / "started" / "inserted" / "shifted" / "administered" / "completed" / "counselled"
  Each completed action = one done item (prefixed with ✓)
  Include: investigations done, medications given, procedures, consultations completed, IV lines, oxygen delivery

TO BE DONE (PENDING / PLAN):
  Any entry with FUTURE actions:
  "Plan:" / "Advice:" / "Adv:" / "to be done" / "pending" / "awaited" / "monitor" / "follow" / "shift to" / "ICU transfer"
  Each pending action = one to-do item (prefixed with □)

VITALS:
  Look in "Primary Assessment:" sections or arrival/nursing notes
  Look for BP, HR, SpO2, RR, Temp, GCS, GRBS
  Use MOST RECENT values (top of text) or arrival values
  NEVER say "not documented" if ANY vital is anywhere in the text

BYSTANDER UPDATE:
  Look for "family counselled", "explained to bystander", "financial counselling", "informed about"
  Include WHO was told and WHAT was communicated (e.g., "Explained in detail regarding need of ICU admission in view of fluid overload, desaturation and metabolic acidosis; financial counselling given")

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
CRITICAL RULES:
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

1. READ EVERY ENTRY in the text. Diagnosis is often in the middle (consultant note) not at the start.

2. NEVER use generic placeholders:
   ✗ "Comorbidities not explicitly documented in raw input"
   ✗ "Vitals not documented"
   ✗ "Evaluation of patient with acute symptoms"
   ✗ "Complete active tasks and consult"
   ✗ "Parsed Notes Review Complete"
   ✗ "Bystanders counselled" (unless that's literally all that's written)
   
   If something is genuinely absent write: null or empty string ""

3. Separate nursing actions from clinical findings:
   Nursing = "Patient shifted for CT", "CT slot called", "Called CT said half hour delay", "Foley inserted"
   Clinical = "CT Abdomen: Pericardial & pleural effusion, moderate ascites"
   
   Nursing actions → DONE list / Chronological notes
   Clinical findings → Assessment / Investigations

4. IMP: in any entry = diagnosis. Extract it as provisional diagnosis.

5. "Adv:" or "Advice:" in any entry = management plan to-do items.

6. Do NOT truncate. Extract ALL done items and ALL to-do items. Long lists are correct for complex patients.
`;

    if (image) {
      // Multimodal Image analysis of Case sheet
      const safeOverlayText = rawText ? deidentifyText(rawText).deidentified : "";
      const imagePart = {
        inlineData: {
          mimeType: mimeType || "image/jpeg",
          data: image,
        },
      };
      const textPart = {
        text: `${extractionInstruction}
        
        Analyze this image of a patient case sheet, referral letter, or clinical chart.
        Optional raw text overlay to assist you:
        "${safeOverlayText}"`
      };

      response = await ai.models.generateContent({
        model: "gemini-2.0-flash",
        contents: { parts: [imagePart, textPart] },
        config: {
          systemInstruction: "You are an expert emergency medical scribe specializing in clinical shift handovers. Convert medical documents and case sheet images into highly structured SBAR/IPASS handovers in JSON.",
          temperature: 0.0,
          responseMimeType: "application/json",
          responseSchema: schema
        }
      });
    } else {
      // Delegate text-based EMR paste analysis to the complete 5-step handover pipeline (preprocess -> reverse -> length route -> LLM -> JSON format)
      const handoverResult = await extractHandoverData(rawText || "", doctorName);
      return res.json(handoverResult);
    }

    const data = JSON.parse(response.text || "{}");
    res.json({ success: true, data });
  } catch (error: any) {
    console.error("Gemini Handover Parse Error:", error);
    
    // Smart heuristic fallback parser
    let name = "Bed Patient";
    let ageGender = "";
    let triage = "P2 (Urgent)";
    let vitals = "";
    let presentingComplaint = "";
    let rawTextClean = rawText || "Image scanned or raw text pasted successfully.";

    if (rawText) {
      const lower = rawText.toLowerCase();
      
      // Presenting Complaint search
      const complaintMatch = rawText.match(/(?:presenting\s+complaint|chief\ complaint|complaints|c\/o|complaining\ of|reason\ for\ visit|reason\ for\ admission|presentation)\s*[:=-]?\s*([^\n\r]+(?:\n[^\n\r]+)?)/i);
      if (complaintMatch && complaintMatch[1] && complaintMatch[1].trim().length > 3) {
        presentingComplaint = complaintMatch[1].trim();
      } else {
        const firstLines = rawText.split(/\n+/).filter(l => l.trim().length > 10);
        presentingComplaint = firstLines.length > 0 ? firstLines[0].trim() : rawText.substring(0, 150);
      }

      // Bed/Name
      const bedMatch = rawText.match(/(?:bed|room|bay|cot|icu|hdu)?\s*#?\s*(\d+[a-z]?)/i);
      if (bedMatch) name = `Bed ${bedMatch[1]}`;
      const nameMatch = rawText.match(/(?:patient|mr\.|ms\.|mrs\.)\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/i);
      if (nameMatch) name = bedMatch ? `Bed ${bedMatch[1]} (${nameMatch[1]})` : nameMatch[1];
      
      // Age/Gender
      const ageMatch = rawText.match(/(\d{1,3})\s*-?(?:year|y\.?o\.?|yo|f|m)/i);
      const genderMatch = rawText.match(/\b(male|female|m|f)\b/i);
      if (ageMatch && genderMatch) {
        ageGender = `${ageMatch[1]}${genderMatch[1].toUpperCase().startsWith("F") ? "F" : "M"}`;
      } else if (ageMatch) {
        ageGender = `${ageMatch[1]}y`;
      }

      // Vitals
      const bpMatch = rawText.match(/(?:bp|blood\s*pressure)\s*[:=-]?\s*(\d{2,3}\/\d{2,3})/i) || rawText.match(/(\d{2,3}\/\d{2,3})/);
      const hrMatch = rawText.match(/(?:hr|pr|pulse|heart rate)\s*[:=-]?\s*(\d{2,3})/i);
      const spo2Match = rawText.match(/(?:spo2|oximetry|saturation)\s*[:=-]?\s*(\d{2,3})%/i);
      const grbsMatch = rawText.match(/(?:grbs|rbs|sugar)\s*[:=-]?\s*(\d{2,3})/i);
      const gcsMatch = rawText.match(/(?:gcs)\s*[:=-]?\s*([e\d\s\w]+)/i);

      let vitalsArr = [];
      if (bpMatch) vitalsArr.push(`BP ${bpMatch[1]}`);
      if (hrMatch) vitalsArr.push(`HR ${hrMatch[1]}`);
      if (spo2Match) vitalsArr.push(`SpO2 ${spo2Match[1]}%`);
      if (grbsMatch) vitalsArr.push(`GRBS ${grbsMatch[1]}`);
      if (gcsMatch) vitalsArr.push(`GCS ${gcsMatch[1].trim()}`);
      if (vitalsArr.length > 0) vitals = vitalsArr.join(" · ");

      // PMH search
      let pmhText = "";
      const pmhMatch = rawText.match(/(?:past\s+medical\s+history|known\s+case\ lawful|known\s+case\s+of|k\/c\/o|kco|comorbidities|pmh)\s*[:=-]?\s*([^\n\r]+(?:\n[^\n\r]+){0,4})/i);
      if (pmhMatch && pmhMatch[1]) {
        pmhText = pmhMatch[1].trim();
      }

      // Diagnosis search
      let diagText = "";
      const diagMatch = rawText.match(/(?:imp|impression|provisional\s+diagnosis|differential|diagnosis|dx)\s*[:=-]?\s*([^\n\r]+(?:\n[^\n\r]+){0,2})/i);
      if (diagMatch && diagMatch[1]) {
        diagText = diagMatch[1].trim();
      }

      // Triage
      if (lower.includes("p1") || lower.includes("immediate") || lower.includes("resus") || lower.includes("stemi") || lower.includes("arrest")) {
        triage = "P1 (Immediate)";
      } else if (lower.includes("p3") || lower.includes("minor") || lower.includes("discharge")) {
        triage = "P3 (Non-Urgent)";
      }

      const backupData = {
        name,
        ageGender: ageGender || "Unknown",
        triage,
        vitals: vitals || "",
        presentingComplaint,
        rawNotes: rawTextClean,
        structuredSBAR: {
          situation: diagText ? `PROVISIONAL DIAGNOSIS: ${diagText}` : presentingComplaint,
          background: pmhText || "",
          assessment: vitals ? `Vitals: ${vitals}` : "",
          recommendation: "Monitor clinical status and follow up pending orders."
        }
      };

      return res.json({
        success: true,
        data: backupData,
        simulated: true,
        error: error.message || "Using smart backup heuristic parser."
      });
    }

    res.status(500).json({ success: false, error: error.message || "Parsing failed." });
  }
});

// 6.6. AI Handover Sheet Compiler (Extracts & Maps All Clinical Data into Doctors' Handover Sheet Columns)
app.post("/api/handover/compile-sheet", requireAuth, meterCredits("handover_compile", () => firestoreAdmin), async (req: AuthRequest, res) => {
  if (isHandoverEngineEnabled()) {
    return handoverCompileSheetPhase2Handler(req, res);
  }
  const { patients } = req.body;
  if (!patients || !Array.isArray(patients) || patients.length === 0) {
    return res.status(400).json({ success: false, error: "No patient records provided for compilation." });
  }

  const processedPatients = patients.map((p: any) => {
    const safe = toSafeHandoverAiInput(p);
    let safeNotes = safe.rawNotes;
    if (safeNotes && safeNotes.trim().length > 0) {
      safeNotes = reverseEMREntries(preprocessEMR(safeNotes));
    }
    return {
      ...safe,
      rawNotes: safeNotes,
      chronologicalNotes: safeNotes
    };
  });

  // FIX: preserve a lookup of the ORIGINAL, real-identity patient records
  // so we can re-inject real name + verified raw notes locally after the AI call,
  // the same way doctor identity is re-injected elsewhere in the app (rule 5).
  const originalById = new Map(patients.map((p: any) => [p.id, p]));

  try {
    const ai = getAI();
    const schema = {
      type: Type.OBJECT,
      properties: {
        rows: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              bed: { type: Type.STRING, description: "Bed or Room number e.g. Bed 13, Bed 3" },
              name: { type: Type.STRING, description: "Patient name e.g. Selvarani, Mini Unnikrishnan" },
              ageGender: { type: Type.STRING, description: "Age and gender e.g. 57F, 48M" },
              erNo: { type: Type.STRING, description: "ER number or patient ID e.g. ER# 1849288" },
              doctor: { type: Type.STRING, description: "Lead clinician / primary doctor e.g. Dr. Manoj, Dr. Elizabeth" },
              stayDuration: { type: Type.STRING, description: "Admission date and stay duration in ER e.g. In ER since: 25-07-2026 (12h)" },
              complaints: { type: Type.STRING, description: "PRESENTING COMPLAINT: Chief complaints, symptoms, duration, and onset from initial presentation" },
              history: { type: Type.STRING, description: "PAST MEDICAL HISTORY: Comorbidities (e.g. T2DM x 22y, HTN x 22y, Hypothyroidism x 5y, Cushing's syndrome, Morbid Obesity, OSA), home medications, surgical history, and allergies" },
              assessment: { type: Type.STRING, description: "PROVISIONAL DIAGNOSIS & ASSESSMENT: Exact provisional diagnosis (e.g. Fluid overload state with pericardial & pleural effusion, moderate ascites, metabolic acidosis, AKI), full imaging/lab report findings" },
              planDone: { type: Type.STRING, description: "MANAGEMENT PLAN DONE ✓: ONLY what is documented as completed: investigations performed, medications documented as GIVEN, IV lines, procedures, catheterization, completed consults, with ✓. A medication that is only ordered, or whose status is not documented, is NOT done." },
              planToBeDone: { type: Type.STRING, description: "MANAGEMENT PLAN TO BE DONE □: Investigations listed or awaited AS DOCUMENTED, consults requested, planned disposition / transfer (e.g. Shift to 3rd MICU), scheduled procedures, and medications ordered but not documented as given, with □" },
              bystander: { type: Type.STRING, description: "BYSTANDER UPDATE: Exact details of WHO was counselled and WHAT was communicated (e.g. Explained in detail regarding need of ICU admission...)" },
              vitals: {
                type: Type.STRING,
                description: "VITALS: Latest vital signs e.g. SpO2 97% on 5L O2 · HR 103 · BP 130/80 · RR 18 · Temp 97.4°F · GRBS 204 · GCS E4V5M6. If any individual vital is missing from the notes, OMIT it entirely from the string — never output a label with no value (e.g. never 'SpO2: %')."
              },
              alerts: { type: Type.STRING, description: "CRITICAL ALERTS STRIP: Warning flags for abnormal labs, dangerous vitals, or urgent pending consults e.g. ⚠ Shifting to MICU · ⚠ Metabolic Acidosis · ⚠ Trop I pending" }
            },
            required: ["id", "bed", "name", "ageGender", "complaints", "history", "assessment", "planDone", "planToBeDone", "bystander", "vitals", "alerts"]
          }
        }
      },
      required: ["rows"]
    };

    const prompt = `
      You are an expert Emergency Medicine Senior Consultant and Scribe Lead.
      Synthesize the following ${patients.length} patient clinical records into a standardized, exhaustive Vertical Portrait Doctors' Handover Sheet.
      PATIENTS DATA TO EXTRACT:
      ${JSON.stringify(processedPatients, null, 2)}

      CRITICAL EXTRACTION RULES:
      0. ZERO HALLUCINATION / DETERMINISTIC OUTPUT (TEMPERATURE = 0.0): Never invent or guess any diagnostic values, vitals, drugs, past history, or doctor names. Return empty string or null for absent items.
      1. ZERO GENERIC PLACEHOLDERS: NEVER output generic strings like "Comorbidities not explicitly documented in raw input", "Vitals not documented", "Evaluation of patient with acute symptoms", "Complete active tasks", "Parsed Notes Review Complete", or "Bystanders counselled". If data is present, extract it thoroughly; if genuinely absent, leave as empty string.
      2. READ EVERY ENTRY IN THE CHRONOLOGICAL NOTES: Scan every single consultant review (General Medicine, Nephrology, MICU), nurse entry, and lab parameter to inform the fields below — but do NOT reproduce the chronological notes themselves in your output; that is handled separately.
      3. SEPARATE NURSING ACTIONS FROM CLINICAL FINDINGS:
         Nursing actions ("Patient shifted for CT", "CT slot called", "Foley catheter inserted", "IV cannulated") -> Place in Management Plan DONE ✓ list.
         Clinical findings ("CT Abdomen: Pericardial & pleural effusion, moderate ascites") -> Place in Provisional Diagnosis & Assessment / Investigation findings.
      4. PAST MEDICAL HISTORY: Scan all entries for "Known case of", "K/C/O", "Comorbidities", "Past Medical History". Extract every single condition with duration and home drugs (e.g., T2DM x 22y, HTN with Nephropathy, Hypothyroidism x 5y, Cushing's syndrome, Morbid Obesity, OSA).
      5. PROVISIONAL DIAGNOSIS: Look for "IMP:", "Impression:", "Differential Diagnosis:", or consultant review conclusions. Extract the explicit diagnosis (e.g., "Fluid overload state with pericardial effusion and right pleural effusion, Moderate ascites, Metabolic acidosis, Acute kidney injury").
      5b. NEVER infer. Do not call an investigation "pending" or "awaited" unless the record says so; if only its name is listed write "result not documented". Do not infer a diagnosis, a finding, that a drug was given, or that a task is complete. Keep explicit positive AND negative findings exactly as documented. Keep every serial value (repeat VBG, repeat creatinine) with its time. Never delete or shorten text that is in the record; you may only add what is missing.
      5c. Differentials stay labelled as differentials, never promoted to the diagnosis. Outside-hospital treatment is labelled "OSH" and kept separate from treatment given here. Do NOT repeat vitals inside the assessment.
      6. MANAGEMENT DONE ✓: Extract ALL past-tense completed actions (IV, VBG, O2 delivery, Foley catheter, CT done, Chest X-ray done, Troponin sent, Echo done, Consults done). Format with ✓.
      7. MANAGEMENT TO BE DONE □: Extract ALL future/pending actions (Shift to MICU, Critical care consultation, Trop I result awaited, NIV if O2 req increases, Monitor VBG/UO). Format with □.
      8. BYSTANDER UPDATE: Extract exact details of family counselling (WHO was told, WHAT was explained).
      9. VITALS: Format latest vitals clearly (SpO2, HR, BP, RR, Temp, GRBS, GCS). Omit any individual value not present in the notes — never leave a blank label.
      10. CRITICAL ALERTS: Flag abnormal lab findings, metabolic acidosis, pending cardiac markers, or ICU transfers with ⚠.
      11. PRESERVE PATIENT ID: The "id" field in each row MUST match the exact "id" field provided in the corresponding input patient object.
    `;

    const fullPrompt = prompt + "\n\nCRITICAL: Return strictly valid JSON containing the 'rows' array matching the specified schema fields.";

    // 14 Dec 2026 (clinical-integrity audit): Claude Sonnet only. No Gemini fallback for clinical text. If Sonnet is
    // unavailable the client keeps ErMate's own deterministic rows (the refine step is optional and never replaces them).
    let aiResponse;
    const modelUsed = "claude-sonnet-4-6";

    try {
      aiResponse = await callClaudeSonnetOnly(
        fullPrompt,
        "You are an expert emergency medical scribe specializing in clinical shift handovers. Only return JSON matching the schema with key 'rows'.",
        true
      );
      if (!aiResponse) throw new Error("Claude Sonnet returned null");
    } catch (sonnetError) {
      console.warn("[compile-sheet] Claude Sonnet unavailable; deterministic rows are kept:", sonnetError);
      return res.status(503).json({ success: false, error: "AI refinement unavailable — the sheet keeps ErMate's own rows.", rows: [] });
    }

    const result = typeof aiResponse === "string" ? JSON.parse(aiResponse) : aiResponse;

    const finalRows = (result.rows || []).map((row: any) => {
      const original = originalById.get(row.id) || {};
      const processed: any = processedPatients.find((p: any) => p.id === row.id) || {};

      return {
        ...row,                                          // AI-extracted fields first (assessment, planDone, etc.)
        id: row.id,
        // Identity and bed are re-attached ONLY from the original request record — never AI-sourced.
        name: getOriginalHandoverIdentity(original).name,
        bed: getOriginalHandoverIdentity(original).bed || row.bed,
        chronologicalNotes: processed.chronologicalNotes || "",  // verified pass-through, never AI-regenerated
        rawNotes: processed.rawNotes || "",
      };
    });

    res.json({ success: true, rows: finalRows, modelUsed });
  } catch (error: any) {
    console.error("AI Compilation Error:", error);
    res.status(500).json({ success: false, error: "Failed to compile sheet" });
  }
});

// 6.7. AI Clinical Mnemonic Scanner from Screenshot or Image

// ==========================================
// ROTA EXTRATION FROM SPREADSHEET
// ==========================================
app.post("/api/parse-rota", requireAuth, meterCredits("parse_rota", () => firestoreAdmin), async (req: AuthRequest, res) => {
  try {
    const { csvData, monthYear, image, mimeType } = req.body;
    // Text from a sheet or CSV, OR a photo / PDF of the rota (base64). Staff rota only, no patient data.
    const imageOk = typeof image === "string" && image.length > 0 && image.length < 8_000_000 &&
      ["image/jpeg", "image/png", "image/webp", "application/pdf"].includes(String(mimeType || ""));
    if (!csvData && !imageOk) return res.status(400).json({ error: "Missing spreadsheet data" });

    const ai = getAI();
    // 4 Dec 2026 - universal grid rotas: for a photo / PDF, ErMate asks only for an exact TRANSCRIPTION of the
    // table (names, dates, the short form in every cell). What each short form means is decided by the team's
    // own settings in the app, never guessed here.
    if (req.body?.mode === "table" && imageOk) {
      const known = Array.isArray(req.body?.knownCodes) ? req.body.knownCodes.map((c: any) => String(c).slice(0, 12)).filter(Boolean).slice(0, 60) : [];
      const tablePrompt = `Transcribe the duty rota table in this image exactly, as a grid of cell text.
Return JSON: {"title": "month or title text if visible, else empty", "rows": [["cell", "cell", ...], ...]}.
Include the header row with the dates exactly as written, the column of staff names, and EVERY cell's text exactly as written (short forms such as ${known.length ? known.join(", ") : "M, A, N1, G1, O, L"}). An empty cell is "". Keep each row's cells in column order so dates line up.
Do not interpret, expand, translate or correct anything. Ignore cell colours. Do not add rows or people that are not in the image.`;
      const tr = await ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: [{ inlineData: { mimeType: String(mimeType), data: image } }, { text: tablePrompt }],
        config: { responseMimeType: "application/json", temperature: 0 },
      });
      let tdata: any = {};
      try { tdata = JSON.parse(tr.text || "{}"); } catch { tdata = JSON.parse(String(tr.text || "{}").replace(/```json/g, "").replace(/```/g, "")); }
      const rows = Array.isArray(tdata.rows) ? tdata.rows.slice(0, 220).map((r: any) => (Array.isArray(r) ? r.slice(0, 45).map((c: any) => String(c ?? "").slice(0, 40)) : [])) : [];
      return res.json({ success: true, table: rows, title: String(tdata.title || "").slice(0, 80) });
    }
    const prompt = `
      You are an expert hospital administrator and scheduling AI.
      Below is a raw CSV/text dump of a doctor's shift Rota for the ER department for ${monthYear || "this month"}.
      
      Extract all the assigned shifts for every doctor.
      For each shift, identify:
      - shiftDate: The date of the shift (ISO format YYYY-MM-DD if possible, or just exact date text)
      - doctorName: Name of the assigned doctor
      - doctorEmail: Try to infer email if present, or leave empty
      - shiftType: e.g. "Morning", "Evening", "Night"
      - startTime: e.g. "08:00 AM" or "2024-08-11T08:00:00" (try to parse into a valid time string if you can)
      - endTime: e.g. "04:00 PM"
      
      Return a JSON array of these shift objects under a 'shifts' key.
      Ensure it is purely valid JSON without any markdown formatting.
      
    ROTA DATA:
      ${csvData ? String(csvData).substring(0, 12000) : "(The rota is in the attached image or PDF. Read every row of the table.)"}
    `;
    
    const result = await ai.models.generateContent({
      model: "gemini-2.5-flash",
    contents: imageOk ? [{ inlineData: { mimeType: String(mimeType), data: image } }, { text: prompt }] : prompt,
      config: {
        responseMimeType: "application/json",
        temperature: 0
      }
    });
    
    const text = result.text;
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      // fallback cleanup
      const clean = text.replace(/```json/g, '').replace(/```/g, '');
      data = JSON.parse(clean);
    }
    
    return res.json({ success: true, shifts: data.shifts || [] });
  } catch (error) {
    console.error("Rota Parse Error:", error);
    return res.status(500).json({ success: false, error: "Failed to parse rota" });
  }
});

app.post("/api/scan-mnemonic", requireAuth, meterCredits("scan_mnemonic", () => firestoreAdmin), async (req: AuthRequest, res) => {
  const { image, mimeType } = req.body;

  if (!image) {
    return res.status(400).json({ success: false, error: "Mnemonic screenshot image is required." });
  }

  try {
    const ai = getAI();
    const schema = {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: "Clear high-yield title for this mnemonic, e.g. 'AEIOU: Indicators for Acute Dialysis' or '5 H's and 5 T's: Reversible Causes of Cardiac Arrest'" },
        mnemonic: { type: Type.STRING, description: "The abbreviated name or keyword of the mnemonic, e.g. AEIOU" },
        category: { type: Type.STRING, description: "Must be one of: 'Cardiology', 'Nephrology', 'Metabolic / Endocrinology', 'Resuscitation', 'Airway', 'Pharmacology', 'Neurology', 'Trauma / Surgery', 'General Emergency'" },
        breakdown: { type: Type.STRING, description: "What each letter or part stands for, in clean Markdown list format (using asterisks for bullets), e.g. * **A** - Acidosis\n* **E** - Electrolytes\n* **I** - Intoxication\n* **O** - Overload\n* **U** - Uremia" },
        explanation: { type: Type.STRING, description: "A detailed clinical explanation, guidelines, context, and usage pearls for the emergency room setting" }
      },
      required: ["title", "mnemonic", "category", "breakdown", "explanation"]
    };

    const imagePart = {
      inlineData: {
        mimeType: mimeType || "image/jpeg",
        data: image,
      },
    };

    const textPart = {
      text: "You are an expert clinical education system. Analyze this screenshot or image containing a medical mnemonic. Extract its Title, Mnemonic Key, Category, a detailed letter-by-letter Markdown Breakdown, and a clean Clinical Explanation. Map all properties into the JSON response schema."
    };

    const response = await ai.models.generateContent({
      model: "gemini-2.0-flash",
      contents: { parts: [imagePart, textPart] },
      config: {
        systemInstruction: "You are an expert clinical reference librarian. Convert medical mnemonic screenshots or notes into clean, highly structured medical education guides. Return JSON only.",
        responseMimeType: "application/json",
        responseSchema: schema
      }
    });

    const data = JSON.parse(response.text || "{}");
    res.json({ success: true, data });
  } catch (error: any) {
    console.error("Gemini Mnemonic Scan Error:", error);
    
    // Fallback parser: if the image cannot be parsed or API key is not configured, return a default simulated clinical mnemonic contribution
    const backupData = {
      title: "FAST: Stroke Assessment Protocol",
      mnemonic: "FAST",
      category: "Neurology",
      breakdown: "* **F** - Face Drooping\n* **A** - Arm Weakness\n* **S** - Speech Difficulty\n* **T** - Time to call Emergency services",
      explanation: "Classic rapid diagnostic pre-hospital and bedside mnemonic to identify acute ischemic stroke patients within the fibrinolysis / mechanical thrombectomy time window."
    };

    res.json({
      success: true,
      data: backupData,
      simulated: true,
      error: error.message || "Using smart fallback mnemonic parser."
    });
  }
});

// ==========================================
// 7. CLOUD SQL (POSTGRESQL) API ENDPOINTS
// ==========================================

// Batch 0 P-A: default-deny for every /api/sql route except /sync-user (all methods, 410).
// Not env-configurable; re-enabling requires hospital-membership/ownership/role authorization.
app.use("/api/sql", legacySqlGuard);

// 7.1. Sync User Profile (Upsert)
app.post("/api/sql/sync-user", requireAuth, async (req: AuthRequest, res) => {
  const { uid } = req.body;

  // Ensure user cannot sync another user's UID unless authorized
  if (req.user?.uid !== uid) {
    return res.status(403).json({ success: false, error: "Forbidden: UID mismatch." });
  }

  // S3: identity mirror only. role/hospital/aiCredits/subscriptionTier/consent from the client are ignored.
  const record = buildSyncUserRecord(req.body, req.user);
  if (!record) {
    return res.status(400).json({ success: false, error: "UID, email, and name are required." });
  }

  try {
    const result = await db.insert(users)
      .values(record.insert)
      .onConflictDoUpdate({
        target: users.uid,
        set: record.update
      })
      .returning();

    res.json({ success: true, data: result[0] });
  } catch (error: any) {
    console.error("Cloud SQL sync-user error:", error);
    res.status(500).json({ success: false, error: "Failed to sync user to database." });
  }
});

// 7.2. Get Cases (Filtered by User's Hospital)
app.get("/api/sql/cases", requireAuth, async (req: AuthRequest, res) => {
  const userHospital = req.query.hospital as string;

  if (!userHospital) {
    return res.status(400).json({ success: false, error: "Hospital parameter is required." });
  }

  try {
    // Return all cases and filter by hospital (matching lowercase and trimmed)
    const allCases = await db.select().from(cases).orderBy(desc(cases.createdAt));
    const filtered = allCases.filter(c => {
      const caseHospital = (c.hospital || "Varah Group Emergency Care").trim().toLowerCase();
      return caseHospital === userHospital.trim().toLowerCase();
    });

    res.json({ success: true, data: filtered });
  } catch (error: any) {
    console.error("Cloud SQL load cases error:", error);
    res.status(500).json({ success: false, error: "Failed to load clinical cases." });
  }
});

// 7.3. Save/Update Case (Upsert)
app.post("/api/sql/cases", requireAuth, async (req: AuthRequest, res) => {
  const caseData = req.body;

  if (!caseData || !caseData.id || !caseData.patient || !caseData.vitals) {
    return res.status(400).json({ success: false, error: "Incomplete case data. ID, Patient details, and Vitals are required." });
  }

  try {
    const result = await db.insert(cases)
      .values({
        id: caseData.id,
        patient: caseData.patient,
        vitals: caseData.vitals,
        sampleHistory: caseData.sampleHistory,
        primaryAssessment: caseData.primaryAssessment,
        secondaryAssessment: caseData.secondaryAssessment,
        investigations: caseData.investigations,
        treatments: caseData.treatments,
        progressNotes: caseData.progressNotes,
        dischargeInfo: caseData.dischargeInfo,
        differentials: caseData.differentials,
        isPediatric: !!caseData.isPediatric,
        status: caseData.status || "Active",
        savedTime: caseData.savedTime || new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        timeSpentMin: caseData.timeSpentMin || 1,
        doctorEmail: caseData.doctorEmail || req.user?.email,
        doctorName: caseData.doctorName,
        hospital: caseData.hospital || "Varah Group Emergency Care"
      })
      .onConflictDoUpdate({
        target: cases.id,
        set: {
          patient: caseData.patient,
          vitals: caseData.vitals,
          sampleHistory: caseData.sampleHistory,
          primaryAssessment: caseData.primaryAssessment,
          secondaryAssessment: caseData.secondaryAssessment,
          investigations: caseData.investigations,
          treatments: caseData.treatments,
          progressNotes: caseData.progressNotes,
          dischargeInfo: caseData.dischargeInfo,
          differentials: caseData.differentials,
          isPediatric: !!caseData.isPediatric,
          status: caseData.status || "Active",
          savedTime: caseData.savedTime,
          timeSpentMin: caseData.timeSpentMin,
          doctorEmail: caseData.doctorEmail || req.user?.email,
          doctorName: caseData.doctorName,
          hospital: caseData.hospital || "Varah Group Emergency Care"
        }
      })
      .returning();

    res.json({ success: true, data: result[0] });
  } catch (error: any) {
    console.error("Cloud SQL save case error:", error);
    res.status(500).json({ success: false, error: "Failed to save clinical case." });
  }
});

// 7.4. Get Handovers (Filtered by User's Hospital)
app.get("/api/sql/handovers", requireAuth, async (req: AuthRequest, res) => {
  const userHospital = req.query.hospital as string;

  if (!userHospital) {
    return res.status(400).json({ success: false, error: "Hospital parameter is required." });
  }

  try {
    const allHandovers = await db.select().from(handovers).orderBy(desc(handovers.createdAt));
    const filtered = allHandovers.filter(h => {
      const handHospital = (h.hospital || "Varah Group Emergency Care").trim().toLowerCase();
      return handHospital === userHospital.trim().toLowerCase();
    });

    res.json({ success: true, data: filtered });
  } catch (error: any) {
    console.error("Cloud SQL load handovers error:", error);
    res.status(500).json({ success: false, error: "Failed to load shift handovers." });
  }
});

// 7.5. Save Handover (Insert/Update)
app.post("/api/sql/handovers", requireAuth, async (req: AuthRequest, res) => {
  const handData = req.body;

  if (!handData || !handData.id || !handData.senderName || !handData.senderEmail) {
    return res.status(400).json({ success: false, error: "ID, sender details, and patient count are required." });
  }

  try {
    const result = await db.insert(handovers)
      .values({
        id: handData.id,
        senderName: handData.senderName,
        senderEmail: handData.senderEmail,
        timestamp: handData.timestamp || new Date().toISOString(),
        caseCount: handData.caseCount || 0,
        patientsText: handData.patientsText || "",
        acknowledgedBy: handData.acknowledgedBy,
        acknowledgedTime: handData.acknowledgedTime,
        hospital: handData.hospital || "Varah Group Emergency Care"
      })
      .onConflictDoUpdate({
        target: handovers.id,
        set: {
          acknowledgedBy: handData.acknowledgedBy,
          acknowledgedTime: handData.acknowledgedTime
        }
      })
      .returning();

    res.json({ success: true, data: result[0] });
  } catch (error: any) {
    console.error("Cloud SQL save handover error:", error);
    res.status(500).json({ success: false, error: "Failed to save handover record." });
  }
});

// 7.6. Get Team Members (Filtered by User's Hospital)
app.get("/api/sql/team-members", requireAuth, async (req: AuthRequest, res) => {
  const userHospital = req.query.hospital as string;

  if (!userHospital) {
    return res.status(400).json({ success: false, error: "Hospital parameter is required." });
  }

  try {
    const allMembers = await db.select().from(teamMembers).orderBy(desc(teamMembers.createdAt));
    const filtered = allMembers.filter(t => {
      const memHospital = (t.hospital || "Varah Group Emergency Care").trim().toLowerCase();
      return memHospital === userHospital.trim().toLowerCase();
    });

    res.json({ success: true, data: filtered });
  } catch (error: any) {
    console.error("Cloud SQL load team-members error:", error);
    res.status(500).json({ success: false, error: "Failed to load team members." });
  }
});

// 7.7. Save Team Member (Upsert)
app.post("/api/sql/team-members", requireAuth, async (req: AuthRequest, res) => {
  const memberData = req.body;

  if (!memberData || !memberData.id || !memberData.name || !memberData.email || !memberData.hospital) {
    return res.status(400).json({ success: false, error: "ID, name, email, and hospital are required." });
  }

  try {
    const result = await db.insert(teamMembers)
      .values({
        id: memberData.id,
        name: memberData.name,
        email: memberData.email,
        role: memberData.role || "EM Resident",
        status: memberData.status || "Pending Invite",
        shift: memberData.shift || "Day Shift (08:00 - 16:00)",
        hospital: memberData.hospital,
        assignedBy: memberData.assignedBy,
        updatedAt: memberData.updatedAt || new Date().toISOString()
      })
      .onConflictDoUpdate({
        target: teamMembers.id,
        set: {
          name: memberData.name,
          email: memberData.email,
          role: memberData.role || "EM Resident",
          status: memberData.status || "Pending Invite",
          shift: memberData.shift || "Day Shift (08:00 - 16:00)",
          hospital: memberData.hospital,
          assignedBy: memberData.assignedBy,
          updatedAt: memberData.updatedAt || new Date().toISOString()
        }
      })
      .returning();

    res.json({ success: true, data: result[0] });
  } catch (error: any) {
    console.error("Cloud SQL save team-member error:", error);
    res.status(500).json({ success: false, error: "Failed to save team member." });
  }
});

// 7.8. Get Contributions (All approved or pending)
app.get("/api/sql/contributions", requireAuth, async (req: AuthRequest, res) => {
  try {
    const list = await db.select().from(contributions).orderBy(desc(contributions.createdAt));
    res.json({ success: true, data: list });
  } catch (error: any) {
    console.error("Cloud SQL load contributions error:", error);
    res.status(500).json({ success: false, error: "Failed to load contributions." });
  }
});

// 7.9. Submit Contribution (Insert)
app.post("/api/sql/contributions", requireAuth, async (req: AuthRequest, res) => {
  const contribData = req.body;

  if (!contribData || !contribData.id || !contribData.title || !contribData.mnemonic || !contribData.breakdown) {
    return res.status(400).json({ success: false, error: "Incomplete contribution data." });
  }

  try {
    const result = await db.insert(contributions)
      .values({
        id: contribData.id,
        title: contribData.title,
        mnemonic: contribData.mnemonic,
        category: contribData.category,
        breakdown: contribData.breakdown,
        explanation: contribData.explanation,
        status: contribData.status || "pending",
        submittedBy: contribData.submittedBy || "Anonymous Clinician",
        submitterEmail: contribData.submitterEmail || req.user?.email || "anonymous@ermate.in",
        createdAt: contribData.createdAt || new Date().toISOString()
      })
      .returning();

    res.json({ success: true, data: result[0] });
  } catch (error: any) {
    console.error("Cloud SQL submit contribution error:", error);
    res.status(500).json({ success: false, error: "Failed to submit clinical contribution." });
  }
});

// 7.10. Approve Contribution (Update)
app.put("/api/sql/contributions/:id/approve", requireAuth, async (req: AuthRequest, res) => {
  const id = req.params.id;

  try {
    const result = await db.update(contributions)
      .set({ status: "approved" })
      .where(eq(contributions.id, id))
      .returning();

    if (result.length === 0) {
      return res.status(404).json({ success: false, error: "Contribution not found." });
    }

    res.json({ success: true, data: result[0] });
  } catch (error: any) {
    console.error("Cloud SQL approve contribution error:", error);
    res.status(500).json({ success: false, error: "Failed to approve contribution." });
  }
});

// 7.11. Delete Contribution
app.delete("/api/sql/contributions/:id", requireAuth, async (req: AuthRequest, res) => {
  const id = req.params.id;

  try {
    const result = await db.delete(contributions)
      .where(eq(contributions.id, id))
      .returning();

    if (result.length === 0) {
      return res.status(404).json({ success: false, error: "Contribution not found." });
    }

    res.json({ success: true, data: { id } });
  } catch (error: any) {
    console.error("Cloud SQL delete contribution error:", error);
    res.status(500).json({ success: false, error: "Failed to delete contribution." });
  }
});

// Global unhandled error handler to ensure JSON responses are always returned instead of HTML error pages
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  console.error("Unhandled server error:", errorForLog(err));
  res.status(err.status || 500).json({
    success: false,
    error: getFriendlyErrorMessage(err)
  });
});


// /api/antigravity removed: unmetered, un-de-identified Gemini agent, unused by the client.


// Pitch Deck PPT / PPTX Download Endpoints
app.get(["/api/download/pitch-deck", "/ErMate_Investor_Pitch_Deck.pptx", "/ErMate_Investor_Pitch_Deck.ppt"], (req, res) => {
  const isPpt = req.query.format === "ppt" || req.path.endsWith(".ppt");
  const filename = isPpt ? "ErMate_Investor_Pitch_Deck.ppt" : "ErMate_Investor_Pitch_Deck.pptx";
  const contentType = isPpt ? "application/vnd.ms-powerpoint" : "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  const filePath = path.join(process.cwd(), "public", filename);
  
  if (fs.existsSync(filePath)) {
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Type", contentType);
    return res.sendFile(filePath);
  }
  return res.status(404).send("Pitch deck file not found");
});

// Setup Vite Dev Server / Static Asset Serving
async function startServer() {
  // Admin portal: admin.ermate.in (any host starting "admin.") opens /admin; /admin also works on ermate.in.
  app.use((req, res, next) => {
    const host = String(req.hostname || "").toLowerCase();
    if (host.startsWith("admin.") && req.method === "GET" && req.path === "/") return res.redirect(302, "/admin");
    next();
  });
  const isAdminPage = (p: string) => p === "/admin" || p.startsWith("/admin/");

  // Legacy deep links (team invites & QR links) redirect cleanly to /app/... preserving token & query string.
  app.get(["/join", "/join/*", "/invite", "/invite/*"], (req, res) => {
    return res.redirect(302, `/app${req.originalUrl}`);
  });
  // Canonicalize exact /app (without trailing slash) -> /app/ (preserving query string).
  app.get("/app", (req, res, next) => {
    if (req.path !== "/app") return next();
    const qs = req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : "";
    return res.redirect(302, `/app/${qs}`);
  });

  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { 
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== "true" ? undefined : false,
      },
      appType: "custom",
    });
    app.get(["/admin", "/admin/*"], async (req, res, next) => {
      try {
        const html = fs.readFileSync(path.join(process.cwd(), "admin.html"), "utf-8");
        res.status(200).set({ "Content-Type": "text/html" }).end(await vite.transformIndexHtml(req.originalUrl, html));
      } catch (e) { next(e); }
    });
    app.get(["/", "/index.html"], (req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(path.join(process.cwd(), "public", "index.html"));
    });
    app.get(["/app/", "/app/*"], async (req, res, next) => {
      try {
        const html = fs.readFileSync(path.join(process.cwd(), "app", "index.html"), "utf-8");
        res.status(200).set({ "Content-Type": "text/html", "Cache-Control": "no-cache" }).end(await vite.transformIndexHtml(req.originalUrl, html));
      } catch (e) { next(e); }
    });
    // In development preview, never serve the production Workbox service worker;
    // return a self-unregistering cleanup worker that clears stale static/precache
    // caches ONLY (never touches IndexedDB, localStorage, Firebase Auth, or user data).
    app.get("/sw.js", (_req, res) => {
      res.setHeader("Content-Type", "application/javascript; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Service-Worker-Allowed", "/");
      res.status(200).send(
        `self.addEventListener("install",function(){self.skipWaiting();});\n` +
        `self.addEventListener("activate",function(e){e.waitUntil((async function(){` +
        `try{var ks=await caches.keys();await Promise.all(ks.filter(function(k){return /^(?:workbox-|ermate-cache-|static-cache)/.test(k);}).map(function(k){return caches.delete(k);}));}catch(_){}` +
        `try{await self.registration.unregister();}catch(_){}` +
        `try{var cs=await self.clients.matchAll({type:"window"});cs.forEach(function(c){c.navigate(c.url);});}catch(_){}` +
        `})());});\n`
      );
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.get(["/admin", "/admin/*"], (req, res, next) => {
      if (!isAdminPage(req.path)) return next();
      res.setHeader("Cache-Control", "no-store");
      res.sendFile(path.join(distPath, "admin.html"));
    });
    app.get(["/", "/index.html"], (req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(path.join(distPath, "index.html"));
    });
    app.use(express.static(distPath, {
      setHeaders(res, filePath) {
        if (
          filePath.endsWith(".html") ||
          filePath.endsWith("sw.js") ||
          filePath.endsWith("manifest.webmanifest") ||
          filePath.endsWith("manifest.json")
        ) {
          res.setHeader("Cache-Control", "no-cache");
        }
        if (filePath.endsWith("sw.js")) {
          res.setHeader("Service-Worker-Allowed", "/");
        }
      },
    }));
    app.get(["/app/", "/app/*"], (req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(path.join(distPath, "app", "index.html"));
    });
    app.get("*", (req, res, next) => {
      // Do not capture Firebase reserved /__/ namespace or API routes
      if (req.path.startsWith("/__/") || req.path.startsWith("/api/")) {
        return next();
      }
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    console.error("Unhandled Error:", errorForLog(err));
    if (!res.headersSent) {
      res.status(err.status || 500).json({ success: false, error: err.message || "Internal Server Error" });
    }
  });


(globalThis as any).__ERMATE_EXPRESS_SERVER_ACTIVE__ = true;
const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`[ErMate Server] Running on http://0.0.0.0:${PORT}`);
  });

  // Set generous connection and request timeouts to support unlimited clinical recordings and long translation/transcription processes
  server.setTimeout(30 * 60 * 1000);
  server.keepAliveTimeout = 30 * 60 * 1000;
  initSarvamRealtimeStream(server);
}
startServer();