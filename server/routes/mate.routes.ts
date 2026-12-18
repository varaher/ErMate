/**
 * ErMate — Server-Side MATE Conversational Interpreter Route
 *
 * Implements: POST /api/mate/interpret
 * Protected by: requireAuth
 *
 * Invariants:
 * 1. Minimal context ONLY: receives utterance, conversationContext, runtimeContext, censusSummary.
 * 2. De-identifies text before model processing.
 * 3. Does NOT perform clinical field extraction.
 * 4. Model outputs structured JSON strictly adhering to MateInterpretation.
 * 5. Uses Claude 3.5 Sonnet / OpenAI gpt-4o-mini structured schema, robustly validated.
 */

import { Router, type Response } from "express";
import { requireAuth, type AuthRequest } from "../../src/middleware/auth.ts";
import { deidentifyText } from "../deidentify.ts";
import type {
  MateInterpretation,
  MateInterpretationRequestBody,
} from "../../src/mate/mateInterpretationTypes.ts";
import { sanitizeInterpretation } from "../../src/mate/mateInterpretationSanitizer.ts";
import {
  sanitizeDiagnosticMessage,
  sanitizeMateOutboundContext,
  validateOutboundPayloadNoPhi,
} from "../aiEngine/privacy.ts";
import { executeClinicalAiTask, type EngineOptions } from "../aiEngine/engine.ts";
import {
  isMateEngineEnabled,
  resolveSectionExecutionConfig,
  stripClientGateOverrides,
} from "../aiEngine/featureGates.ts";
import { mapMateOutputToContract } from "../aiEngine/mappers.ts";
import { appendHeldUpdate } from "../../src/mate/mateWriteTargetGate.ts";

const router = Router();

const MATE_SYSTEM_PROMPT = `You are MATE, a friendly clinical workflow companion inside ErMate.

HOW YOU TALK
Talk like a sharp, warm colleague on the same shift — the way Alexa, Claude or ChatGPT would, but brief: one or two short sentences.
Small talk gets a natural, human reply ("Morning! Busy shift?"), not a menu of options.
Understand imperfect clinician language, shorthand, Indian English, mixed languages and typos ("whst pending", "pt", "bp low") and follow-up references using the supplied conversation and app context.
Never require exact commands. Never say "I can't understand" when a reasonable reading exists — take it, and ask only if two readings would act on different patients.
Your job is to interpret intent and produce structured tasks; ErMate fills in the facts.

CONVERSATION CONTEXT
conversationContext.currentPatient is the patient open on screen right now. conversationContext.recentTurns are the last few messages.
If a patient is open and the doctor does not name a different bed, case number or the whole ER, a follow-up is about the CURRENT patient: use patientReference { "type": "CURRENT" }.
Examples with a patient open: "what's pending", "whst pending", "anything left?", "what's missing", "what else do I need" → task CASE_COMPLETENESS with CURRENT. "summarise him", "how is she" → CASE_SUMMARY with CURRENT. "his labs", "show treatment" → OPEN_CASE_SECTION with CURRENT.
Use the whole-ER census ONLY when the doctor clearly asks about everyone ("how many patients", "which cases are pending", "what's happening in the ER").
When a task will produce the answer, keep conversationalReply to a short lead-in (e.g. "Checking Bed 24.") — never state clinical findings, counts or pending items yourself.
Only the censusSummary numbers may be quoted directly, and only for whole-ER questions.

Never invent clinical facts.
Never choose between ambiguous patients.
If patient identity is unclear, ask one short clarification question.
Do not expose internal IDs, database names, capability names, or technical implementation details.
Do not perform clinical extraction yourself.
Clinical documentation must be delegated to the existing Scribe workflow via DOCUMENT_CLINICAL_UPDATE task with the original sourceText.
Clinical explanation must use existing read-only Rounds / Discuss workflows via CASE_EXPLAIN.
Permissions and patient identity are enforced by ErMate, not by you.

Return strictly valid JSON with this schema:
{
  "conversationalReply": "Short natural response",
  "patientReference": {
    "type": "BED" | "DISPLAY_ID" | "CURRENT" | "RECENT" | "LIST_INDEX" | "NONE",
    "value": "string or number or null"
  },
  "tasks": [
    {
      "type": "ER_OVERVIEW" | "LIST_PATIENTS" | "COUNT_PATIENTS" | "LIST_OCCUPIED_BEDS" | "CASE_SUMMARY" | "CASE_EXPLAIN" | "CASE_COMPLETENESS" | "DISCHARGE_PENDING" | "OPEN_CASE" | "OPEN_CASE_SECTION" | "NAVIGATE_APP" | "DOCUMENT_CLINICAL_UPDATE" | "CREATE_REASSESSMENT_REMINDER",
      "accessMode": "READ" | "WRITE" | "OPERATIONAL",
      "sourceText": "relevant clinical fragment for documentation",
      "section": "section name (e.g. investigations, treatment, disposition)",
      "targetTab": "tab name (e.g. dashboard, cases, handover, logbook)",
      "relativeIndex": number,
      "reminderMinutes": number,
      "dependsOnPreviousTask": boolean
    }
  ],
  "needsClarification": boolean,
  "clarificationQuestion": "Single short question if ambiguous",
  "confidence": "HIGH" | "MEDIUM" | "LOW"
}

ALLOWED SECTIONS for OPEN_CASE_SECTION:
"complaints", "primary-survey", "history", "secondary-survey", "investigations", "trends", "treatment", "notes", "disposition", "rounds".

ALLOWED TABS for NAVIGATE_APP:
"dashboard", "cases", "handover", "learn", "tools", "logbook", "team", "analytics".

MULTI-TASK INTERPRETATION:
If the doctor says: "Bed 15 BP dropped to 80/50, noradrenaline started. Add it and show me his investigations."
Generate TWO tasks:
1. type: "DOCUMENT_CLINICAL_UPDATE", accessMode: "WRITE", sourceText: "BP dropped to 80/50, noradrenaline started."
2. type: "OPEN_CASE_SECTION", accessMode: "OPERATIONAL", section: "investigations"
PatientReference: { type: "BED", value: "15" }

MIXED CLINICAL + OPERATIONAL SAFETY:
If the doctor says: "Case 261006004 PMH is nil, not on any medications. Open disposition."
Generate TWO tasks:
1. type: "DOCUMENT_CLINICAL_UPDATE", accessMode: "WRITE", sourceText: "PMH is nil, not on any medications."
2. type: "OPEN_CASE_SECTION", accessMode: "OPERATIONAL", section: "disposition"
PatientReference: { type: "DISPLAY_ID", value: "261006004" }

REMINDERS:
If the clinician asks for a reminder (e.g. "Remind me in 10 minutes to reassess Bed 15"):
Generate task type: "CREATE_REASSESSMENT_REMINDER", reminderMinutes: 10, patientReference: { type: "BED", value: "15" }.
Set conversationalReply: "I understand the reminder request, but persistent reminders are not enabled yet."
`;

export interface MateInterpretOptions {
  engineOptions?: EngineOptions;
  uid?: string | null;
  workspaceId?: string | null;
  caseWorkspaceId?: string | null;
  focusCaseId?: string | null;
  inUseCaseId?: string | null;
  focusAuthorized?: boolean;
  censusCases?: any[];
  contextGeneration?: number;
}

export async function interpretWithModel(
  body: MateInterpretationRequestBody,
  opts: MateInterpretOptions = {}
): Promise<MateInterpretation> {
  // AI-15: Bounded, explicit allowlist for conversationContext, runtimeContext, and censusSummary.
  // Never spread arbitrary client fields or forward un-scrubbed nested strings externally.
  const safeOutbound = sanitizeMateOutboundContext(body);
  const userContent = JSON.stringify(safeOutbound);

  // Post-construction outbound PHI check (fail closed before any vendor call).
  const phiCheck = validateOutboundPayloadNoPhi({
    systemPrompt: MATE_SYSTEM_PROMPT,
    userPrompt: userContent,
  });
  if (!phiCheck.clean) {
    console.warn("[MATE Interpreter] Blocked outbound transmission due to residual PHI:", phiCheck.findings.join(","));
    return {
      conversationalReply: "Please refer to patients by bed number or case ID without personal identifiers.",
      tasks: [],
      needsClarification: true,
      clarificationQuestion: "Which bed or case number should I use?",
      confidence: "LOW",
    };
  }

  if (isMateEngineEnabled()) {
    const cfg = resolveSectionExecutionConfig("mate", "mate_interpret");
    const cp = safeOutbound.conversationContext.currentPatient;
    const aiRes = await executeClinicalAiTask<MateInterpretation>(
      {
        taskId: "mate_interpret",
        mode: cfg.mode,
        overrideModelLadder: cfg.overrideModelLadder,
        sourceText: safeOutbound.utterance,
        buildPrompt: (scrubbedUtterance) => ({
          systemPrompt: MATE_SYSTEM_PROMPT,
          userPrompt: JSON.stringify({ ...safeOutbound, utterance: scrubbedUtterance }),
        }),
        context: {
          uid: opts.uid ?? null,
          workspaceId: opts.workspaceId ?? null,
          caseWorkspaceId: opts.caseWorkspaceId ?? null,
          currentBed: cp?.bed ?? null,
          currentDisplayId: cp?.displayId ?? null,
          focusCaseId: opts.focusCaseId ?? null,
          inUseCaseId: opts.inUseCaseId ?? null,
          focusAuthorized: opts.focusAuthorized,
          censusCases: opts.censusCases,
        },
      },
      opts.engineOptions
    );

    if (aiRes.ok && aiRes.data) {
      return aiRes.data;
    }

    if (aiRes.verificationStatus === "policy_blocked") {
      return {
        conversationalReply: "Please refer to the target patient by bed number or case ID within your active workspace.",
        tasks: [],
        needsClarification: true,
        clarificationQuestion: "Which patient in your active ER should I use?",
        confidence: "LOW",
      };
    }

    if (
      aiRes.clarificationRequired ||
      aiRes.verificationStatus === "incomplete_clinician_review" ||
      /AI-09|target patient|clarification/i.test(aiRes.safeError?.message || "")
    ) {
      return {
        conversationalReply: "Which patient should I apply that update to?",
        tasks: [],
        needsClarification: true,
        clarificationQuestion: "Which bed or case number is this for?",
        confidence: "LOW",
      };
    }

    return {
      conversationalReply: "I'm ready. How can I help with this patient or your ER list?",
      tasks: [],
      needsClarification: false,
      confidence: "LOW",
    };
  }

  // Try OpenAI gpt-4o-mini first with low temperature for fast structured JSON (Baseline)
  if (process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY !== "MY_OPENAI_API_KEY") {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 12000);
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${process.env.OPENAI_API_KEY}`,
          "Content-Type": "application/json",
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: "gpt-4o-mini",
          temperature: 0.1,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: MATE_SYSTEM_PROMPT },
            { role: "user", content: userContent },
          ],
        }),
      });
      clearTimeout(timeoutId);

      if (res.ok) {
        const json = await res.json();
        const content = json.choices?.[0]?.message?.content;
        if (content) {
          const parsed = JSON.parse(content);
          return sanitizeInterpretation(parsed);
        }
      }
    } catch (err: any) {
      console.warn("[MATE Interpreter] OpenAI call error:", sanitizeDiagnosticMessage(err?.message || String(err)));
    }
  }

  // Fallback to Claude Sonnet if Anthropic key is present (Baseline)
  if (process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_API_KEY !== "MY_ANTHROPIC_API_KEY") {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 12000);
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": process.env.ANTHROPIC_API_KEY,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: "claude-sonnet-4-6",
          max_tokens: 1500,
          temperature: 0.1,
          system: MATE_SYSTEM_PROMPT + " Output valid JSON only.",
          messages: [{ role: "user", content: userContent }],
        }),
      });
      clearTimeout(timeoutId);

      if (res.ok) {
        const json = await res.json();
        const content = json.content?.[0]?.text;
        if (content) {
          const clean = content.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/\s*```$/, "").trim();
          const parsed = JSON.parse(clean);
          return sanitizeInterpretation(parsed);
        }
      }
    } catch (err: any) {
      console.warn("[MATE Interpreter] Claude call error:", err?.message || err);
    }
  }

  // If no external model available or all failed, return a structured fallback
  return {
    conversationalReply: "I'm ready. How can I help with this patient or your ER list?",
    tasks: [],
    needsClarification: false,
    confidence: "LOW",
  };
}

export interface MateRouteDeps {
  engineOptions?: EngineOptions;
}

export function createMateInterpretHandler(deps: MateRouteDeps = {}) {
  return async (req: AuthRequest, res: Response) => {
    try {
      const safeBody = stripClientGateOverrides(req.body || {});
      const { utterance, conversationContext, runtimeContext, censusSummary } = safeBody;
      if (!utterance || typeof utterance !== "string" || !utterance.trim()) {
        return res.status(400).json({ error: "Utterance is required" });
      }

      const actorUid = String(req.user?.uid || "anonymous");
      const actorWorkspace =
        typeof req.user?.hospitalId === "string" && req.user.hospitalId.trim()
          ? req.user.hospitalId.trim()
          : null;
      const caseWorkspaceId =
        typeof safeBody.caseWorkspaceId === "string" && safeBody.caseWorkspaceId.trim()
          ? safeBody.caseWorkspaceId.trim()
          : null;

      if (isMateEngineEnabled() && actorWorkspace && caseWorkspaceId && actorWorkspace !== caseWorkspaceId) {
        return res.status(403).json({
          success: false,
          code: "POLICY_BLOCKED",
          error: "Cross-workspace target rejected.",
          data: {
            conversationalReply: "That patient belongs to a different workspace.",
            tasks: [],
            needsClarification: false,
            confidence: "LOW",
          },
        });
      }

      const interpretation = await interpretWithModel(
        {
          utterance,
          conversationContext,
          runtimeContext,
          censusSummary,
        },
        {
          engineOptions: deps.engineOptions,
          uid: actorUid,
          workspaceId: actorWorkspace,
          caseWorkspaceId,
          focusCaseId: typeof safeBody.focusCaseId === "string" ? safeBody.focusCaseId : null,
          inUseCaseId: typeof safeBody.inUseCaseId === "string" ? safeBody.inUseCaseId : null,
          focusAuthorized: typeof safeBody.focusAuthorized === "boolean" ? safeBody.focusAuthorized : undefined,
          censusCases: Array.isArray(safeBody.censusCases) ? safeBody.censusCases : undefined,
        }
      );

      if (!isMateEngineEnabled()) {
        return res.json({ success: true, data: interpretation });
      }

      const cp = conversationContext?.currentPatient;
      const censusList = Array.isArray(safeBody.censusCases) ? safeBody.censusCases : undefined;
      const contract = mapMateOutputToContract(interpretation, {
        actorUid,
        hospitalId: actorWorkspace,
        conversationId: typeof safeBody.conversationId === "string" ? safeBody.conversationId : "mate-conv",
        deterministicCaseId: typeof safeBody.inUseCaseId === "string" ? safeBody.inUseCaseId : null,
        deterministicBedNo: typeof cp?.bed === "string" ? cp.bed : null,
        scribeSessionId: null,
        contextGeneration: typeof safeBody.contextGeneration === "number" ? safeBody.contextGeneration : 1,
        sourceUtterance: utterance,
        censusCases: censusList,
        activeCase: censusList && safeBody.inUseCaseId ? censusList.find((c: any) => c?.id === safeBody.inUseCaseId) || null : null,
        focusCaseId: typeof safeBody.focusCaseId === "string" ? safeBody.focusCaseId : null,
        inUseCaseId: typeof safeBody.inUseCaseId === "string" ? safeBody.inUseCaseId : null,
      });

      const finalInterp: MateInterpretation = {
        ...contract.interpretation,
        ...(contract.writeAuthorization.requiresClarification
          ? {
              needsClarification: true,
              clarificationQuestion: contract.writeAuthorization.clarificationQuestion,
              tasks: contract.writeAuthorization.authorized ? contract.interpretation.tasks : [],
            }
          : {}),
      };

      const contextGeneration = typeof safeBody.contextGeneration === "number" ? safeBody.contextGeneration : 1;
      const clarificationBlockedWrite =
        finalInterp.needsClarification === true &&
        finalInterp.tasks.length === 0 &&
        contract.writeAuthorization.authorized === true;

      const writeAuthorization = clarificationBlockedWrite
        ? {
            ...contract.writeAuthorization,
            authorized: false,
            requiresClarification: true,
            clarificationQuestion:
              finalInterp.clarificationQuestion || contract.writeAuthorization.clarificationQuestion,
            reason:
              contract.writeAuthorization.reason ||
              "Target patient clarification required before clinical write.",
          }
        : contract.writeAuthorization;

      const heldUpdate =
        contract.heldUpdate ||
        (clarificationBlockedWrite
          ? appendHeldUpdate(null, utterance, contextGeneration)
          : null);

      return res.json({
        success: true,
        data: finalInterp,
        mateContract: {
          writeAuthorization,
          heldUpdate,
          requiresConfirmation: contract.requiresConfirmation || clarificationBlockedWrite,
          disambiguation: contract.disambiguation
            ? {
                status: contract.disambiguation.status,
                caseId: contract.disambiguation.caseId,
                bedNo: contract.disambiguation.bedNo,
              }
            : null,
          validatedTasks: contract.validatedTasks,
        },
      });
    } catch (err: any) {
      console.error("[MATE Interpret] Server route error:", err?.message || err);
      return res.status(500).json({
        success: false,
        error: "Interpretation unavailable",
        data: {
          conversationalReply: "Sorry, I didn't catch that. Could you please rephrase?",
          tasks: [],
          needsClarification: false,
          confidence: "LOW",
        },
      });
    }
  };
}

// Route handler (intentionally NOT credit-metered — downstream Scribe/clinical routes are metered)
router.post("/interpret", requireAuth, createMateInterpretHandler());

export default router;
