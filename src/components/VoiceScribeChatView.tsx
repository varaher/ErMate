import React, { useState, useEffect, useRef } from "react";
import { Send, ArrowLeft, MoreVertical, Paperclip, Sparkles, MessageSquare, Mic as MicIcon, Activity, AlertTriangle, Plus, X, RefreshCw, Maximize2, Minimize2 } from "lucide-react";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { db, auth } from "../firebase";
import {
  subscribeSessionAndLegacyHistory,
  appendChatMessage,
  updateChatMessage,
  createScribeSession,
  resolveSessionForExistingCase,
  generateNewDiscussionId,
  subscribeDiscussionHistory,
  appendDiscussionMessage,
  saveDiscussionSummary,
  getChatHistory,
  getDiscussionHistory,
} from "../services/scribeChatStorage";
import { resolveWorkspaceForUser, WorkspaceResolutionError } from "../utils/workspaceResolver";
import VoiceRecorder, { isGlobalVoiceRecordingActive } from "./shared/VoiceRecorder";
import { setCriticalFlag } from "../utils/criticalOps";
import Markdown from "react-markdown";
import { getChecklistForKind, type CaseSheetKind } from "../../server/caseSheetChecklist";
import { ScribeReasoningRenderer } from "./ScribeReasoningRenderer";
import { isEstablishedCaseSheet } from "../utils/establishedCaseCheck";
import { PROCEDURE_DEFINITIONS, ProcedureDefinition } from "../data/procedureDefinitions";
import { ProcedureNote } from "../types/procedureNotes";
import { ProcedureNoteFormModal } from "./ProcedureNoteFormModal";
import type { ClinicalCase } from "../types";
import {
  planMateConversation,
} from "../mate/mateConversationPlanner";
import {
  routeMateInput,
} from "../mate/mateRouter";
import {
  extractMateBedReference,
  resolveMateCaseReference,
} from "../mate/mateCaseResolver";
import { allocateOrValidateBed } from "../utils/bedAllocation";
import {
  dispatchMateAction,
} from "../mate/mateActionDispatcher";
import {
  extractMateDisplayIdReference,
  resolveMateCaseByDisplayId,
} from "../mate/mateCaseDisplayResolver";
import { getCasePendingStatus } from "../utils/caseHelper";
import { checkDischargeCompleteness } from "../utils/dischargeCompleteness";
import { tryDeterministicFastPath } from "../mate/mateFastPath";
import { describeNewCriticalAfterUpdate } from "../utils/criticalSpeech";
import { speakMate } from "../mate/mateSpeech";
import { MateVoiceToggle } from "./MateVoiceToggle";
import { isExpectedContextSwitch } from "../mate/contextSwitch";
import MateComposerNotes from "./MateComposerNotes";
import { chatUsage, buildCarryOver } from "../mate/chatLimit";
import { pickNextFreeBed, parseMoveBedCommand, bedPickedNotice } from "../mate/autoBed";
import { interpretWithServer } from "../mate/mateInterpreterClient";
import { formatCaseCompletenessReply, formatDischargePendingReply } from "../mate/mateReplies";
import { normalizeMateBedId } from "../mate/mateBedModel";
import { validateAndBuildMateTask } from "../mate/mateTaskValidator";
import { resolveInterpretedPatient } from "../mate/matePatientDisambiguator";
import { mergePastedSheetIntoExtraction, detectSheetIdentityConflict } from "../mate/pastedSheetParser";
import { applyPastedSheetSections } from "../mate/pastedsheetsections";
import { restoreDayMarkersDeep } from "../mate/dayplaceholder";
import MateModeBar from "./MateModeBar";
import { MateMode, MODE_PLACEHOLDER, MODE_ENTERED, parseModeSwitch, lensFromText, bedFromText, findCaseByBed, buildWardLines, looksClinicalReply } from "../mate/mateModes";
import { stampClinicianUpdates } from "../mate/clinicianUpdateStamp";
import { classifyDischargeRequest } from "../mate/mateDischargeIntent";
import { WHICH_BED_QUESTION, shouldAskWhichBed, classifyWhichBedReply } from "../mate/whichBedGate";
import { hasExplicitPatientReference, isFocusAuthorized, isImplicitPatientReference, shouldAskWhichPatient, isHeldUpdateExpired, appendHeldUpdate, WHICH_PATIENT_QUESTION, type HeldUpdate } from "../mate/mateWriteTargetGate";
import { detectPatientAnnouncement, detectExplicitNewCaseIntent, bedFromUnmatchedReference, shouldStartCaseForVacantBed, groundPatientReference, isLongClinicalPaste, looksLikeFullCaseSheet, shouldHoldPastedSheet, classifyPendingSheetReply } from "../mate/mateNewCaseIntent";
import { computeCensusOrientation, formatErOverviewMessage } from "../mate/mateOrientation";
import { authenticatedFetch } from "../services/authenticatedFetch";
import { createIdempotentHeaders, clearClientOperationId, handleAlreadyCompletedOperation } from "../utils/operationId";
import { splitEdits, applyEdits, editableFields, diffEdits, collectEditedPaths, isChildCapture, getRows, diffRowEdits, ROW_LISTS, EDITS_KEY, type EditRow } from "../lib/extractionedits";

type ChatMode = "dictation" | "discuss";

interface Message {
  id: string;
  sender: "user" | "ai";
  text: string;
  timestamp: string;
  mode?: ChatMode;
  /** MATE app-control replies are labelled "Command" rather than "Discuss". */
  badge?: "command" | "mate";
  /** MATE picked the bed: show a Change bed button under the message. */
  bedNotice?: boolean;
  /** Reply came from a read-only Ask / Chat mode. */
  askMode?: "case" | "ward" | "chat";
  extractionData?: any;
  extractionApplied?: boolean;
  dischargeDraft?: string;
  dischargeApplied?: boolean;
  dischargeIntent?: boolean;
  clinicalReasoning?: {
    differentials?: string[];
    watchFor?: string[];
    references?: string[];
  };
}

/**
 * One MATE for everything: pick how a turn is answered from what was said, not from a toggle.
 * Safe default is "dictation" (captures clinical facts, also replies). A turn is answered
 * read-only ("discuss") only when it is clearly a question with no clinical facts in it.
 */
export function detectMateTurnMode(text: string): ChatMode {
  const t = (text || "").trim();
  if (!t) return "dictation";
  const endsWithQuestionMark = /\?\s*$/.test(t);
  // Clear wh-question with no clinical numbers in it ("what are the differentials for chest pain"):
  // answer it, even though it names a symptom. Bed numbers don't count; vitals, ages and doses do.
  const withoutBedRefs = t.replace(/\bbed\s*(?:no\.?|number|#)?\s*\d{1,3}\s*[ab]?\b/gi, " ");
  const whQuestion = /^(?:what|whats|why|how|which|who)\b/i.test(t) && !/\d/.test(withoutBedRefs);
  if (whQuestion) return "discuss";
  if (planMateConversation(t).mayContainClinicalUpdate) return "dictation";
  // "is / are / can ..." only counts as a question when it reads like one. A bare
  // "is allergic to penicillin" or "are bilateral crepitations present" is a dictated finding.
  const auxQuestion = /^(?:is|are|do|does|did|can|could|should|would)\s+(?:bed|the|there|he|she|it|they|this|that|his|her|you|i|we|any)\b/i.test(t);
  const askCommand = /^(?:tell me|explain|give me|suggest|list|compare)\b/i.test(t);
  return endsWithQuestionMark || auxQuestion || askCommand ? "discuss" : "dictation";
}

export { detectExplicitNewCaseIntent } from "../mate/mateNewCaseIntent";

interface VoiceScribeChatViewProps {
  caseId?: string | null;
  caseData?: any;
  sessionId?: string | null;
  onSessionIdChange?: (sessionId: string | null) => void;
  onNewChat?: () => void;
  /** Stage 0: the case the clinician deliberately opened for documentation (Patient Focus). Null = general conversation. */
  patientFocusCaseId?: string | null;
  onBack: () => void;
  onOpenCaseSheet?: (caseId: string) => void;
  onOpenCaseSection?: (caseId: string, sectionId: string) => void;
  onNavigateToTab?: (tabId: string) => void;
  onCaseSheetUpdated?: (fields: any) => void;
  onSaveExtractedCase?: (extracted: any, options?: { autoNavigate?: boolean; existingCaseId?: string; expectedCaseRevision?: number | null; expectedUpdatedAt?: string | null }) => Promise<string>;
  onPrepareDischarge?: (extractedData: any, messageId: string, caseId: string, options?: { expectedCaseRevision?: number | null; expectedUpdatedAt?: string | null }) => Promise<void>;
  onPreviewCaseSheet?: (extracted: any, options?: { existingCaseId?: string | null; msgId?: string; contributingMsgIds?: string[]; scribeSessionId?: string | null }) => void | Promise<void>;
  onPreviewDischargeSummary?: (extracted: any, options?: { existingCaseId?: string | null; msgId?: string; contributingMsgIds?: string[]; scribeSessionId?: string | null; standalone?: boolean }) => void | Promise<void>;
  profile?: any;
  onSaveProfile?: (newProfile: any) => Promise<any>;
  messages?: any;
  onUpdateMessages?: any;
  // NEW — optional, defaults to "case" so every existing call site in
  // App.tsx keeps working unchanged. Only pass "discussion" from a new,
  // not-yet-built entry point that wants a standalone, non-patient chat.
  initialEntryMode?: "case" | "discussion";
  refreshTrigger?: number;
  onBusyChange?: (isBusy: boolean) => void;
  onRequestRoundsCase?: (unappliedExtraction?: any) => ClinicalCase | null;
  allCases?: ClinicalCase[];
  physicalBedCapacity?: number;
  onSwitchCase?: (caseId: string) => void;
  onEnsureDraftCase?: (sessionId: string, options?: { bedNo?: string; forceNew?: boolean }) => Promise<string>;
  /** Move a case to another bed. Refuses an occupied slot. */
  onAssignBed?: (caseId: string, bedInput: string) => Promise<{ success: boolean; error?: string; assignedBed?: string }>;
  isSidecar?: boolean;
  isSidecarExpanded?: boolean;
  onToggleSidecarExpand?: () => void;
}

const LENSES: { id: string; label: string }[] = [
  { id: "first-principles", label: "First Principles" },
  { id: "devils-advocate", label: "Devil's Advocate" },
  { id: "rare-but-real", label: "Rare but Real" },
  { id: "pathophysiology", label: "Pathophysiology" },
  { id: "guidelines", label: "Guidelines" },
  { id: "disease-snapshot", label: "Disease Snapshot" },
  { id: "full-debrief", label: "Full Debrief" },
];

/**
 * Detects whether an utterance contains clinical findings, updates, numbers, or interventions.
 * If true, the utterance is NOT a pure Rounds command and must not be intercepted by Rounds.
 */
function hasMixedClinicalContent(text: string): boolean {
  const lower = text.toLowerCase();
  // 1. Blood pressure readings: e.g. 90/60, 120/80
  if (/\b\d{2,3}\s*\/\s*\d{2,3}\b/.test(lower)) return true;
  // 2. Numerical vitals / lab values with units: e.g. 300 mg, 5 mcg, 98%, 110 bpm
  if (/\b\d+\s*(mg|mcg|ml|g|gm|iu|units?|cpm|bpm|%|mmol|meq)\b/.test(lower)) return true;
  // 3. Treatment administration / medication orders
  if (/\b(given|administered|started|infused|bolus|loading|prescribed|injected)\b/.test(lower)) return true;
  // 4. Lab / diagnostic findings
  if (/\b(troponin|ecg|ekg|lactate|abg|vbg|creatinine|potassium|hemoglobin|platelets?|cxr|pocus)\b/.test(lower)) return true;
  // 5. Patient status / acute clinical state changes
  if (/\b(bradycardic|tachycardic|hypotensive|hypertensive|hypoxic|desaturating|arrested|intubated|drowsy|lethargic)\b/.test(lower)) return true;
  if (/\bpatient\s+(is|was|became|presents?|presented|arrived|developed)\b/.test(lower)) return true;
  // 6. Multiple clauses / sentence boundaries combined with clinical indicators
  if (/[.;\n]/.test(text) && /\b(bp|hr|rr|spo2|temp|iv|po|gcs|sugar|grbs)\b/.test(lower)) return true;

  return false;
}

/**
 * Deterministic Rounds intent detector for patient-linked conversations (Patch R1C).
 * Only auto-routes natural language when the COMPLETE normalized utterance matches an approved
 * pure Rounds command pattern. Anything containing surrounding clinical narrative, multiple clauses,
 * or general medical queries returns null to preserve safe Scribe extraction and discussion.
 * Explicit individual lenses take priority over broad full-case debriefs.
 */
export function detectRoundsLensIntent(text: string): string | null {
  if (!text || typeof text !== "string") return null;

  // Additional safety guard against mixed clinical content / vitals / updates
  if (hasMixedClinicalContent(text)) {
    return null;
  }

  const lower = text.trim().toLowerCase();
  // Strip only leading conversational polite wrappers (including repeated/comma-separated)
  const clean = lower
    .replace(
      /^(?:(?:please|can you|could you|would you|kindly|hey mate|mate)[,\s]+)+/i,
      ""
    )
    .replace(/[?.!]+$/, "")
    .trim();

  // 1. FIRST PRINCIPLES (beats broad review; exact whole-message whitelist)
  if (
    clean === "first principles" ||
    clean === "from first principles" ||
    clean === "take this from first principles" ||
    clean === "take this case back to first principles" ||
    clean === "take this case from first principles" ||
    clean === "explain this case from first principles" ||
    clean === "explain this patient from first principles" ||
    clean === "analyse this case from first principles" ||
    clean === "analyze this case from first principles" ||
    clean === "review this case from first principles" ||
    clean === "deconstruct this case from first principles" ||
    /^(explain|analyse|analyze|review|deconstruct)\s+(this\s+case|this\s+patient|this)\s+(back\s+to\s+|from\s+)first\s+principles$/.test(clean)
  ) {
    return "first-principles";
  }

  // 2. DEVIL'S ADVOCATE (exact whole-message whitelist)
  if (
    clean === "devil's advocate" ||
    clean === "devils advocate" ||
    clean === "play devil's advocate" ||
    clean === "play devils advocate" ||
    clean === "play devil's advocate on this case" ||
    clean === "play devils advocate on this case" ||
    clean === "play devil's advocate in this case" ||
    clean === "play devils advocate in this case" ||
    clean === "challenge my diagnosis" ||
    clean === "challenge this diagnosis" ||
    clean === "challenge my assumptions" ||
    clean === "challenge my assumptions in this case" ||
    clean === "challenge my assumptions on this case" ||
    /^(play\s+)?devils?\s+advocate\s+(on|in|for)\s+(this\s+case|this\s+patient)$/.test(clean) ||
    /^challenge\s+(my|this)\s+(diagnosis|assumptions)(\s+(in|on|for)\s+(this\s+case|this\s+patient))?$/.test(clean)
  ) {
    return "devils-advocate";
  }

  // 3. RARE BUT REAL (exact whole-message whitelist)
  if (
    clean === "rare but real" ||
    clean === "rare but dangerous" ||
    clean === "anything rare but dangerous here" ||
    clean === "anything rare but dangerous in this case" ||
    clean === "anything rare but dangerous on this case" ||
    clean === "anything rare but real here" ||
    clean === "anything rare but real in this case" ||
    clean === "what rare but dangerous diagnoses should i consider" ||
    clean === "what rare but dangerous diagnoses should i consider in this case" ||
    clean === "what rare but dangerous diagnoses should i consider here" ||
    clean === "show me the rare critical mimics in this case" ||
    clean === "show me rare critical mimics in this case" ||
    clean === "show me the rare critical mimics" ||
    clean === "rare critical mimics in this case" ||
    clean === "rare critical mimics" ||
    /^anything\s+rare\s+but\s+(dangerous|real)(\s+(here|in\s+this\s+case|on\s+this\s+case))?$/.test(clean) ||
    /^what\s+rare\s+but\s+dangerous\s+diagnoses\s+should\s+i\s+consider(\s+(here|in\s+this\s+case|on\s+this\s+case))?$/.test(clean) ||
    /^(show\s+me\s+)?(the\s+)?rare\s+critical\s+mimics(\s+(here|in\s+this\s+case|on\s+this\s+case))?$/.test(clean)
  ) {
    return "rare-but-real";
  }

  // 4. PATHOPHYSIOLOGY (case-specific whole-message whitelist; rejects general knowledge questions like DKA)
  if (
    clean === "explain the pathophysiology of this case" ||
    clean === "explain the pathophysiology in this patient" ||
    clean === "explain the pathophysiology of this patient" ||
    clean === "explain the pathophysiology in this case" ||
    clean === "explain the pathophysiology here" ||
    clean === "what is the pathophysiology in this case" ||
    clean === "what is the pathophysiology of this case" ||
    clean === "pathophysiology of this case" ||
    clean === "pathophysiology in this case" ||
    clean === "pathophysiology of this patient" ||
    clean === "pathophysiological explanation of this case" ||
    clean === "pathophysiological explanation in this case" ||
    /^(explain\s+(the\s+)?|what\s+is\s+the\s+)?pathophysiolog(y|ical\s+explanation)\s+(of|in|for)\s+(this\s+case|this\s+patient|this\s+presentation)$/.test(clean)
  ) {
    return "pathophysiology";
  }

  // 5. GUIDELINES (case-specific whole-message whitelist; rejects general dosing/guidelines questions)
  if (
    clean === "review this case against guidelines" ||
    clean === "review this case against current guidelines" ||
    clean === "guideline review of this case" ||
    clean === "guideline review on this case" ||
    clean === "guideline review for this case" ||
    clean === "what do the guidelines say about this case" ||
    clean === "check this case against guidelines" ||
    clean === "check this case against current guidelines" ||
    clean === "evaluate this case against guidelines" ||
    clean === "evaluate this case against current guidelines" ||
    /^(review|check|evaluate)\s+(this\s+case|this\s+patient)\s+against\s+(current\s+)?guidelines$/.test(clean) ||
    /^guideline\s+review\s+(of|on|for)\s+(this\s+case|this\s+patient)$/.test(clean) ||
    /^what\s+do\s+(the\s+)?guidelines\s+say\s+about\s+(this\s+case|this\s+patient)$/.test(clean)
  ) {
    return "guidelines";
  }

  // 6. DISEASE SNAPSHOT (exact whole-message whitelist)
  if (
    clean === "disease snapshot" ||
    clean === "give me a disease snapshot" ||
    clean === "case snapshot" ||
    clean === "give me a case snapshot" ||
    clean === "quick disease overview of this case" ||
    clean === "quick disease overview in this case" ||
    clean === "quick disease overview" ||
    /^(give\s+me\s+a\s+)?(disease|case)\s+snapshot$/.test(clean) ||
    /^quick\s+disease\s+overview(\s+(of|in|for)\s+(this\s+case|this\s+patient))?$/.test(clean)
  ) {
    return "disease-snapshot";
  }

  // 7. FULL DEBRIEF / ALL-LENS (evaluated AFTER individual lenses with anchored whole-message whitelist)
  if (
    clean === "full debrief" ||
    clean === "debrief this case" ||
    clean === "debrief the case" ||
    clean === "complete case analysis" ||
    clean === "teach me this case" ||
    clean === "explain this case" ||
    clean === "explain about this case" ||
    clean === "explain the case" ||
    clean === "explain the whole case" ||
    clean === "review this case" ||
    clean === "review the case" ||
    clean === "review the whole case" ||
    clean === "analyse this case" ||
    clean === "analyze this case" ||
    clean === "analyse the case" ||
    clean === "analyze the case" ||
    clean === "analyse the whole case" ||
    clean === "analyze the whole case" ||
    clean === "what do you think about this whole case" ||
    clean === "what do you think of this whole case" ||
    clean === "what do you think about this case" ||
    clean === "what do you think of this case" ||
    /^(explain|review|teach\s+me|debrief|analyse|analyze|give\s+me\s+a\s+full\s+debrief\s+on)\s+(about\s+)?(this\s+case|the\s+whole\s+case|this\s+patient|the\s+case)$/.test(clean) ||
    /^what\s+do\s+you\s+think\s+(about|of)\s+(this\s+whole\s+case|this\s+case|the\s+case)$/.test(clean)
  ) {
    return "full-debrief";
  }

  return null;
}

// ── UI-01 FIX (Sept 2026) ─────────────────────────────────────────────
// Previously, whether the "Captured from your update" card was shown at
// all was decided by `Object.keys(data).length > 0` (any key present),
// while what actually rendered inside the card used a stricter filter
// (drops isPediatric, empty strings, empty arrays/objects). Those two
// checks could disagree: a turn that only extracted e.g. `isPediatric`
// would pass the first check and render an empty card under the
// "Captured from your update" header — looking exactly like a silent
// extraction failure, when in fact nothing displayable was ever there.
// This single helper is now the ONLY place that decides "does this
// field belong on screen", used both to gate whether the card renders
// and to build the rows inside it, so the two can never disagree again.

function humanizeFieldLabel(key: string): string {
  if (key === "investigationImaging" || key === "imaging") return "Imaging";
  if (key === "investigationLabsOrdered" || key === "labs") return "Labs Ordered";
  if (key === "treatmentGiven" || key === "treatments") return "Treatments";
  if (key === "otherProcedures" || key === "proceduresChecked") return "Procedures";
  if (key === "fastFindings" || key === "efastNotes") return "eFAST / POCUS";
  if (key === "pastMedicalHistory" || key === "pmh" || key === "pastHistory") return "Past Medical History";
  if (key === "currentMedications" || key === "medications") return "Medications";
  if (key === "psychologicalAssessment" || key === "psychiatricFlags") return "Psychological Assessment";
  if (key === "clinicianUpdateText") return "Clinician Update Text";
  if (key === "events") return "Events";
  if (key === "lastMeal") return "Last Meal";
  if (key === "secondarySurvey") return "Secondary Survey";
  if (key === "bladder") return "Pelvis / Bladder";
  if (key === "pelvis") return "Pelvis";
  if (key === "abdomen") return "Abdomen";
  if (key === "heart") return "Heart / Subxiphoid";
  if (key === "lungs") return "Lungs / Pleura";
  if (key === "sampleHistory") return "SAMPLE History";
  return key
    .replace(/([A-Z])/g, " $1")
    .replace(/^./, s => s.toUpperCase())
    .trim();
}

function formatExtractionEntryValue(key: string, val: any): string {
  if (key === "vbgAbg" && val && typeof val === "object") {
    const type = val.type ? `${val.type}: ` : "";
    const vals = Array.isArray(val.values)
      ? val.values
          .map((v: any) =>
            `${v.name ?? v.param ?? ""} ${v.value ?? ""}`.trim()
          )
          .filter(Boolean)
          .join(", ")
      : "";

    return `${type}${vals}`.trim() || "—";
  }

  if (key === "chronologicalNotes" && Array.isArray(val)) {
    return val
      .map((n: any) => n?.entry ?? n)
      .filter(Boolean)
      .join("; ");
  }

  if (
    (key === "secondarySurvey" || key === "fastFindings") &&
    val &&
    typeof val === "object"
  ) {
    return Object.entries(val)
      .filter(([, v]) => v !== null && v !== undefined && v !== "")
      .map(([k, v]) => `${humanizeFieldLabel(k)}: ${String(v)}`)
      .join(", ");
  }

  if (key === "sampleHistory" && val && typeof val === "object") {
    return Object.entries(val)
      .filter(([, v]) => v !== null && v !== undefined && v !== "")
      .map(([k, v]) => `${humanizeFieldLabel(k)}: ${String(v)}`)
      .join("; ");
  }

  if (key === "mlcDetails" && val && typeof val === "object") {
    return Object.entries(val)
      .filter(([k, v]) =>
        k !== "isMlc" &&
        v !== null &&
        v !== undefined &&
        v !== ""
      )
      .map(([k, v]) => `${humanizeFieldLabel(k)}: ${String(v)}`)
      .join(", ");
  }

  if (Array.isArray(val)) {
    return val
      .map(item => {
        if (item && typeof item === "object") {
          return Object.values(item)
            .filter(v => v !== null && v !== undefined && v !== "")
            .join(" ");
        }
        return String(item);
      })
      .filter(Boolean)
      .join(", ");
  }

  if (val && typeof val === "object") {
    return Object.entries(val)
      .filter(([, v]) => v !== null && v !== undefined && v !== "")
      .map(([k, v]) => `${humanizeFieldLabel(k)}: ${String(v)}`)
      .join(", ");
  }

  return String(val);
}

function getDisplayableExtractionEntries(data: any): [string, any][] {
  if (!data || typeof data !== "object") return [];

  // Normalize and unpack sampleHistory if present so all fields show consistently
  const normalizedData = { ...data };
  if (normalizedData.sampleHistory && typeof normalizedData.sampleHistory === "object") {
    const sh = normalizedData.sampleHistory;
    if (sh.allergies && !normalizedData.allergies) normalizedData.allergies = sh.allergies;
    if (sh.pastHistory && !normalizedData.pastMedicalHistory) normalizedData.pastMedicalHistory = sh.pastHistory;
    if (sh.medications && !normalizedData.currentMedications) normalizedData.currentMedications = sh.medications;
    if (sh.psychiatricFlags && !normalizedData.psychologicalAssessment) normalizedData.psychologicalAssessment = sh.psychiatricFlags;
    if (sh.events && !normalizedData.events) normalizedData.events = sh.events;
    if (sh.lastMeal && !normalizedData.lastMeal) normalizedData.lastMeal = sh.lastMeal;
    if (sh.symptoms && !normalizedData.symptoms) normalizedData.symptoms = sh.symptoms;
    delete normalizedData.sampleHistory;
  }

  delete normalizedData.isPediatric;
  delete normalizedData.controlledPatches;
  delete normalizedData.userConfirmationSummary;
  delete normalizedData.intent;
  delete normalizedData.dischargeInfoEdit;

  return Object.entries(normalizedData).filter(([key, val]) => {
    if (val === null || val === undefined || val === "") return false;
    if (Array.isArray(val) && val.length === 0) return false;
    if (typeof val === "object" && !Array.isArray(val)) {
      if (Object.keys(val).length === 0) return false;
      const hasMeaningful = Object.values(val).some(
        v => v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && v.length === 0)
      );
      if (!hasMeaningful) return false;
    }
    return true;
  });
}

function hasDisplayableExtraction(data: any): boolean {
  return getDisplayableExtractionEntries(data).length > 0;
}

export function hasMeaningfulClinicalExtraction(data: any): boolean {
  if (!data || typeof data !== "object") return false;

  // 1. Patient Demographics & Bed
  if (typeof data.patientName === "string" && data.patientName.trim()) return true;
  if (typeof data.name === "string" && data.name.trim()) return true;
  if (data.age !== undefined && data.age !== null && String(data.age).trim() !== "") return true;
  if (typeof data.gender === "string" && data.gender.trim()) return true;
  if (typeof data.bedNo === "string" && data.bedNo.trim()) return true;
  if (typeof data.bed === "string" && data.bed.trim()) return true;
  if (typeof data.uhid === "string" && data.uhid.trim()) return true;

  // 2. Vitals
  if (data.vitals && typeof data.vitals === "object") {
    const v = data.vitals;
    if (v.bp || v.hr || v.pulse || v.spo2 || v.rr || v.temp || v.gcs || v.grbs) return true;
  }

  // 3. Complaints & History
  if (typeof data.presentingComplaint === "string" && data.presentingComplaint.trim()) return true;
  if (typeof data.presentingComplaints === "string" && data.presentingComplaints.trim()) return true;
  if (Array.isArray(data.presentingComplaints) && data.presentingComplaints.length > 0) return true;
  if (typeof data.historyOfPresentIllness === "string" && data.historyOfPresentIllness.trim()) return true;
  if (typeof data.hpi === "string" && data.hpi.trim()) return true;

  // 4. SAMPLE history
  if (data.sampleHistory && typeof data.sampleHistory === "object") {
    const sh = data.sampleHistory;
    if (sh.allergies || sh.pastHistory || sh.medications || sh.events || sh.lastMeal || sh.symptoms || sh.psychiatricFlags) return true;
  }
  if (typeof data.allergies === "string" && data.allergies.trim()) return true;
  if (typeof data.pastMedicalHistory === "string" && data.pastMedicalHistory.trim()) return true;
  if (typeof data.currentMedications === "string" && data.currentMedications.trim()) return true;
  if (typeof data.events === "string" && data.events.trim()) return true;

  // 5. Examinations
  if (data.primarySurvey && typeof data.primarySurvey === "object") {
    const ps = data.primarySurvey;
    if (ps.airway || ps.breathing || ps.circulation || ps.disability || ps.exposure) return true;
  }
  if (data.secondarySurvey && typeof data.secondarySurvey === "object") {
    const ss = data.secondarySurvey;
    if (ss.headNeck || ss.chest || ss.abdomen || ss.pelvis || ss.extremities || ss.spine || ss.neurological) return true;
  }
  if (typeof data.generalExamination === "string" && data.generalExamination.trim()) return true;

  // 6. Diagnosis & Differentials
  if (typeof data.provisionalDiagnosis === "string" && data.provisionalDiagnosis.trim()) return true;
  if (typeof data.diagnosis === "string" && data.diagnosis.trim()) return true;
  if (typeof data.differentialDiagnosis === "string" && data.differentialDiagnosis.trim()) return true;
  if (Array.isArray(data.differentials) && data.differentials.length > 0) return true;

  // 7. Treatment & Investigations
  if (Array.isArray(data.treatmentGiven) && data.treatmentGiven.length > 0) return true;
  if (Array.isArray(data.treatments) && data.treatments.length > 0) return true;
  if (Array.isArray(data.procedures) && data.procedures.length > 0) return true;
  if (Array.isArray(data.proceduresChecked) && data.proceduresChecked.length > 0) return true;
  if (Array.isArray(data.investigations) && data.investigations.length > 0) return true;
  if (Array.isArray(data.labs) && data.labs.length > 0) return true;
  if (data.imaging || data.investigationImaging || data.investigationLabsOrdered) return true;

  // 8. General displayable fallback
  return hasDisplayableExtraction(data);
}

export function detectProcedureFromExtraction(data: any): ProcedureDefinition | null {
  if (!data) return null;
  const procTexts: string[] = [];
  if (Array.isArray(data.procedures)) {
    procTexts.push(...data.procedures.map(String));
  }
  if (typeof data.otherProcedures === "string") {
    procTexts.push(data.otherProcedures);
  }
  if (Array.isArray(data.proceduresChecked)) {
    procTexts.push(...data.proceduresChecked.map(String));
  }

  const combined = procTexts.join(" ").toLowerCase();
  if (!combined.trim()) return null;

  if (combined.includes("foley") || combined.includes("catheter") || combined.includes("urinary catheter")) {
    return PROCEDURE_DEFINITIONS.find(p => p.type === "foley_catheter") || null;
  }
  if (combined.includes("ryle") || combined.includes("ng tube") || combined.includes("nasogastric")) {
    return PROCEDURE_DEFINITIONS.find(p => p.type === "ryles_tube") || null;
  }
  if (combined.includes("intubat") || combined.includes("rsi") || combined.includes("endotracheal")) {
    return PROCEDURE_DEFINITIONS.find(p => p.type === "rsi_intubation") || null;
  }
  if (combined.includes("central line") || combined.includes("cvc") || combined.includes("central venous") || combined.includes("ijv") || combined.includes("subclavian")) {
    return PROCEDURE_DEFINITIONS.find(p => p.type === "central_line") || null;
  }
  if (combined.includes("arterial line") || combined.includes("art line") || combined.includes("radial artery") || combined.includes("a-line")) {
    return PROCEDURE_DEFINITIONS.find(p => p.type === "arterial_line") || null;
  }
  if (combined.includes("short arm") || (combined.includes("slab") && (combined.includes("arm") || combined.includes("wrist") || combined.includes("colles") || combined.includes("radius")))) {
    return PROCEDURE_DEFINITIONS.find(p => p.type === "short_arm_slab") || null;
  }
  if (combined.includes("reduction") || combined.includes("manipulat")) {
    return PROCEDURE_DEFINITIONS.find(p => p.type === "closed_reduction") || null;
  }

  return null;
}

function resolveChecklistValue(id: string, data: any): any {
  if (!data) return undefined;
  switch (id) {
    case "patientName": return data.patientName;
    case "ageSex": return [data.age, data.gender].filter(Boolean).join(" / ") || undefined;
    case "chiefComplaint": return data.presentingComplaint;
    case "airway": return data.airway;
    case "breathing": return data.breathing;
    case "circulation": return data.circulation;
    case "disability": return data.disability;
    case "exposure": return data.exposure;
    case "vbgAbg": return data.vbgAbg;
    case "generalExam": return data.secondarySurvey?.general;
    case "cvsExam": return data.secondarySurvey?.cvs;
    case "chestExam": return data.secondarySurvey?.respiratory;
    case "abdomenExam": return data.secondarySurvey?.abdomen;
    case "cnsExam": return data.secondarySurvey?.cns;
    case "pmh": return data.pastMedicalHistory;
    case "allergies": return data.sampleHistory?.allergies ?? data.allergies;
    case "medications": return data.sampleHistory?.medications ?? (Array.isArray(data.currentMedications) ? data.currentMedications.join(", ") : data.currentMedications);
    case "differentialDiagnosis": return data.differentialDiagnosis;
    case "treatmentPlan": return data.treatmentGiven ?? data.treatments ?? data.plan;
    case "signsSymptoms": return data.symptoms;
    case "lastMeal": return data.sampleHistory?.lastMeal ?? data.lastMeal;
    case "events": return data.sampleHistory?.events ?? data.events;
    default: return undefined;
  }
}

function isValueCaptured(val: any): boolean {
  if (val === null || val === undefined || val === "") return false;
  if (Array.isArray(val) && val.length === 0) return false;
  if (typeof val === "object" && Object.keys(val).length === 0) return false;
  return true;
}

function formatChecklistValue(val: any): string {
  if (Array.isArray(val)) {
    return val.map(item => typeof item === "object" && item !== null
      ? Object.values(item).filter(v => v !== null && v !== "").join(" ")
      : String(item)
    ).join(", ");
  }
  if (typeof val === "object" && val !== null) {
    return Object.entries(val).filter(([, v]) => v !== null && v !== "").map(([k, v]) => `${k}: ${v}`).join(", ");
  }
  return String(val);
}
// Deep-merges extraction data across every dictation turn up to and
// including targetId. A shallow merge (later turn's `vitals` object
// wholesale replacing an earlier turn's) would silently drop real
// dictated values whenever the same nested field (vitals,
// secondarySurvey, mlcDetails, fastFindings, vbgAbg) gets partially
// populated across two separate turns — e.g. HR/SpO2 in the initial
// dictation, then BP mentioned alongside an age-question reply. This
// combines nested objects key-by-key instead of replacing them wholesale.
export function deepMergeExtraction(base: any, incoming: any): any {
  if (!base || typeof base !== "object") return incoming ? { ...incoming } : {};
  if (!incoming || typeof incoming !== "object") return { ...base };

  const result = { ...base };
  for (const [key, val] of Object.entries(incoming)) {
    if (val === null || val === undefined || val === "") continue;
    const existing = result[key];
    if (key === "clinicianUpdates" && Array.isArray(val)) {
      const existingArr = Array.isArray(existing) ? existing : [];
      const combined = [...existingArr];
      for (const item of val) {
        if (!combined.some(c => c && c.text === item.text)) {
          combined.push(item);
        }
      }
      result[key] = combined;
    } else if (Array.isArray(val)) {
      if (Array.isArray(existing)) {
        const combined = [...existing];
        for (const item of val) {
          if (item && typeof item === "object") {
            const existingIdx = combined.findIndex(c => {
              if (!c || typeof c !== "object") return false;
              if (c.id && item.id && c.id === item.id) return true;
              if (c.param && item.param && c.param === item.param) return true;
              if (c.name && item.name && c.name.toLowerCase() === item.name.toLowerCase()) return true;
              if (c.diagnosis && item.diagnosis && c.diagnosis.toLowerCase() === item.diagnosis.toLowerCase()) return true;
              if (c.medication && item.medication && c.medication.toLowerCase() === item.medication.toLowerCase()) return true;
              if (c.drugName && item.drugName && c.drugName.toLowerCase() === item.drugName.toLowerCase()) return true;
              return false;
            });
            if (existingIdx >= 0) {
              if (item.param || item.value !== undefined) {
                combined[existingIdx] = { ...combined[existingIdx], ...item };
              }
            } else {
              combined.push(item);
            }
          } else if (!combined.includes(item)) {
            combined.push(item);
          }
        }
        result[key] = combined;
      } else {
        result[key] = [...val];
      }
    } else if (typeof val === "object") {
      result[key] = (existing && typeof existing === "object" && !Array.isArray(existing))
        ? deepMergeExtraction(existing, val)
        : { ...val };
    } else {
      result[key] = val;
    }
  }
  return result;
}

/**
 * Canonical deep-merge helper for UNAPPLIED Scribe extraction turns.
 * Merges ONLY currently unapplied extraction turns (!msg.extractionApplied).
 * If targetId is provided, merges unapplied turns up to and including targetId.
 * Preserves nested objects (vitals, sampleHistory, secondarySurvey, fastFindings, mlcDetails, vbgAbg)
 * without shallow-replacing them.
 * Returns both the merged object and the array of contributing message IDs.
 */
export function getMergedUnappliedCaseExtraction(messages: Message[], targetId?: string): { merged: any; contributingMsgIds: string[] } {
  let merged: any = {};
  const contributingMsgIds: string[] = [];
  for (const msg of messages) {
    if (msg.extractionData && !msg.extractionApplied) {
      const split = splitEdits(msg.extractionData);
      merged = deepMergeExtraction(merged, split.data);
      // A correction counts from the dictation it was made on, so newer dictation still wins over older edits.
      merged = applyEdits(merged, [split.edits]);
      contributingMsgIds.push(msg.id);
    }
    if (targetId && msg.id === targetId) {
      break;
    }
  }
  return { merged, contributingMsgIds };
}

export function getMergedUnappliedExtraction(messages: Message[], targetId?: string): any {
  return getMergedUnappliedCaseExtraction(messages, targetId).merged;
}

/**
 * Destination-specific deep-merge helper for DISCHARGE SUMMARY.
 * Merges extraction data for all turns where dischargeApplied !== true up to targetId.
 * Does NOT care whether extractionApplied is true (Case Sheet and Discharge are independent).
 */
export function getMergedUnappliedDischargeExtraction(messages: Message[], targetId?: string): { merged: any; contributingMsgIds: string[] } {
  let merged: any = {};
  const contributingMsgIds: string[] = [];
  for (const msg of messages) {
    if (msg.extractionData && !msg.dischargeApplied) {
      const split = splitEdits(msg.extractionData);
      merged = deepMergeExtraction(merged, split.data);
      // A correction counts from the dictation it was made on, so newer dictation still wins over older edits.
      merged = applyEdits(merged, [split.edits]);
      contributingMsgIds.push(msg.id);
    }
    if (targetId && msg.id === targetId) {
      break;
    }
  }
  return { merged, contributingMsgIds };
}

export function mergeExtractionUpTo(messages: Message[], targetId: string): any {
  return getMergedUnappliedExtraction(messages, targetId);
}
export default function VoiceScribeChatView({
  caseId: propCaseId,
  caseData,
  sessionId: propSessionId,
  onSessionIdChange,
  onNewChat,
  onBack,
  onOpenCaseSheet,
  onOpenCaseSection,
  onNavigateToTab,
  onCaseSheetUpdated,
  onSaveExtractedCase,
  onPrepareDischarge,
  onPreviewCaseSheet,
  onPreviewDischargeSummary,
  profile,
  onSaveProfile,
  messages: propMessages,
  onUpdateMessages,
  initialEntryMode = "case",
  refreshTrigger,
  onBusyChange,
  onRequestRoundsCase,
  allCases,
  physicalBedCapacity = 30,
  onSwitchCase,
  onEnsureDraftCase,
  onAssignBed,
  patientFocusCaseId = null,
  isSidecar = false,
  isSidecarExpanded = false,
  onToggleSidecarExpand,
}: VoiceScribeChatViewProps) {
  const processingActionRef = useRef(false);
  // Session context generation guard against stale late async responses
  const sessionContextGenerationRef = useRef<number>(0);

  // MATE Operational Context (remembers ONLY bed/case references; never clinical facts)
  const lastReferencedCaseIdRef = useRef<string | null>(null);
  const lastReferencedBedRef = useRef<string | null>(null);
  const lastReferencedDisplayIdRef = useRef<string | null>(null);
  const lastPresentedCaseIdsRef = useRef<string[]>([]);
  const pendingUtteranceAfterSwitchRef = useRef<{
    targetCaseId: string;
    utterance: string;
    generation: number;
  } | null>(null);

  // Stage 0 — Patient Focus: the only case an unreferenced clinical update may be written to without asking.
  // Set from a deliberate open (prop), or when MATE starts a patient for the doctor. Never inferred from display.
  const focusCaseIdRef = useRef<string | null>(patientFocusCaseId);
  useEffect(() => {
    focusCaseIdRef.current = patientFocusCaseId;
  }, [patientFocusCaseId]);
  // A clinical update that named no patient: held unapplied until the doctor says which patient.
  const pendingUnreferencedUpdateRef = useRef<HeldUpdate | null>(null);

  // Paste-first: a full case sheet that arrived with no bed and no open patient. Held (in memory only)
  // until the doctor gives a bed, then replayed into that new case. Never applied anywhere else.
  // "dictation" = a new patient's dictation that named no bed; same hold, same replay.
  const pendingPastedSheetRef = useRef<{ text: string; generation: number; createdAt: number; kind?: "sheet" | "dictation" } | null>(null);

  // Pending new-patient handoff state
  const pendingNewPatientHandoffRef = useRef<{
    targetCaseId: string;
    targetBed: string;
    utterance: string;
    generation: number;
    notice?: string;
    /** "I have a patient in bed 9": open the case and wait for the dictation / pasted sheet. */
    announceOnly?: boolean;
  } | null>(null);
  // A chat is "case-linked" if either a real caseId was passed in, OR
  // the caller didn't explicitly ask for a standalone discussion.
  const isDiscussionOnly = initialEntryMode === "discussion" && !propCaseId;

  const [messages, setMessages] = useState<Message[]>([
    {
      id: "welcome",
      sender: "ai",
      text: isDiscussionOnly
        ? "ErMate Assistant is ready.\n\n💬 Paste or describe a case to discuss — differentials, next steps, or anything you're unsure about.\n🔍 Use the lenses (⋮ menu) for a deeper clinical breakdown."
        : "ErMate is ready.\n\n🎙️ Dictate the case in your native language and save it to the case sheet.\n💬 Or ask a clinical question — about this patient or any case.",
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    },
  ]);
  const [inputText, setInputText] = useState("");
  // Every window opens in Dictate. Only Dictate can write to a case sheet; the other modes are read-only.
  const [mateMode, setMateMode] = useState<MateMode>("dictate");
  const [isSending, setIsSending] = useState(false);
  const [saveConfirmation, setSaveConfirmation] = useState<{ type: "case" | "discharge" } | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Edit-before-preview: which captured card is open for editing, and the text typed so far.
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<Record<string, string>>({});
  const [editRows, setEditRows] = useState<Record<string, EditRow[]>>({});
  const [editTab, setEditTab] = useState<"case" | "discharge">("case");
  const [processingAction, setProcessingAction] = useState<{messageId: string, type: 'caseSheet' | 'discharge'} | null>(null);
  const [procedureModalState, setProcedureModalState] = useState<{
    isOpen: boolean;
    procDef: ProcedureDefinition;
    initialPrefill?: any;
    messageId?: string;
  } | null>(null);
  const [isVoiceRecordingActive, setIsVoiceRecordingActive] = useState<boolean>(false);

  // Active case ID: starts null for new unlinked dictation chats, or populated if a case already exists
  const [activeCaseId, setActiveCaseId] = useState<string | null>(() => {
    if (isDiscussionOnly) return null;
    return propCaseId || caseData?.id || null;
  });
  const activeCaseIdRef = useRef<string | null>(activeCaseId);

  useEffect(() => {
    activeCaseIdRef.current = activeCaseId;
  }, [activeCaseId]);

  useEffect(() => {
    const target = propCaseId || caseData?.id || null;
    if (target !== activeCaseId) {
      setActiveCaseId(target);
    }
    activeCaseIdRef.current = target;
  }, [propCaseId, caseData?.id]);

  // Scribe session state: ensures continuity across remounts and refresh
  const [activeSessionId, setActiveSessionId] = useState<string | null>(propSessionId || null);
  const activeSessionIdRef = useRef<string | null>(activeSessionId);
  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
  }, [activeSessionId]);

  const isEnsuringDraftCaseRef = useRef<boolean>(false);
  const [sessionAttachError, setSessionAttachError] = useState<string | null>(null);
  const [retryInitSessionTrigger, setRetryInitSessionTrigger] = useState<number>(0);
  const [historyLoadError, setHistoryLoadError] = useState<string | null>(null);
  const [failedMessages, setFailedMessages] = useState<Map<string, { message: any; error: string }>>(new Map());
  // Pending message queue bound to session context generation
  const pendingMessageQueueRef = useRef<{ message: any; generation: number }[]>([]);

  // Advance generation whenever patient or session boundary shifts
  const prevActiveCaseIdRef = useRef<string | null>(activeCaseId);
  const prevActiveSessionIdRef = useRef<string | null>(activeSessionId);
  useEffect(() => {
    if (prevActiveCaseIdRef.current !== activeCaseId || prevActiveSessionIdRef.current !== activeSessionId) {
      // If this transition was initiated by a pending MATE switch or handoff, generation was already advanced
      const isExpectedSwitch = isExpectedContextSwitch({
        activeCaseId,
        incomingCaseId: propCaseId || caseData?.id || null,
        handoffTargetCaseId: pendingNewPatientHandoffRef.current?.targetCaseId,
        switchTargetCaseId: pendingUtteranceAfterSwitchRef.current?.targetCaseId,
      });
      if (!isExpectedSwitch) {
        sessionContextGenerationRef.current += 1;
      }
      prevActiveCaseIdRef.current = activeCaseId;
      prevActiveSessionIdRef.current = activeSessionId;
      if (activeCaseId) {
        lastReferencedCaseIdRef.current = activeCaseId;
        const curCase = allCases?.find(c => c.id === activeCaseId) || caseData;
        if (curCase?.bedNo) lastReferencedBedRef.current = curCase.bedNo;
        if (curCase?.displayId) lastReferencedDisplayIdRef.current = curCase.displayId;
      }
    }
  }, [activeCaseId, activeSessionId, allCases, caseData]);

  const STANDARD_WELCOME_MESSAGE = {
    id: "welcome",
    sender: "ai" as const,
    text: "ErMate is ready.\n\n🎙️ Dictate the case in your native language and save it to the case sheet.\n💬 Or ask a clinical question — about this patient or any case.",
    timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
  };

  // On EVERY activeSessionId change:
  // 1. Synchronously reset UI state to standard welcome-only state
  // 2. Clear any extraction/draft state derived from the previous session
  useEffect(() => {
    if (isDiscussionOnly) return;
    setMessages([STANDARD_WELCOME_MESSAGE]);
    setHistoryLoadError(null);
    setProcedureModalState(null);
    setProcessingAction(null);
    setSaveConfirmation(null);
  }, [activeSessionId, isDiscussionOnly]);

  // Flush messages written before session was ready (strictly matching current context generation)
  useEffect(() => {
    if (!activeSessionId || sessionAttachError) return;
    if (pendingMessageQueueRef.current.length === 0) return;

    const currentGen = sessionContextGenerationRef.current;
    const queue = pendingMessageQueueRef.current.filter(item => item.generation === currentGen);
    pendingMessageQueueRef.current = [];

    const flushQueue = async () => {
      for (const item of queue) {
        const msg = item.message;
        try {
          await appendChatMessage(activeSessionId, msg, { isSession: true });
          setFailedMessages(prev => {
            if (!prev.has(msg.id)) return prev;
            const next = new Map(prev);
            next.delete(msg.id);
            return next;
          });
        } catch (err: any) {
          console.error("[VoiceScribeChatView] Failed to flush queued message:", err);
          const reason = err?.message || "Storage write error";
          setFailedMessages(prev => new Map(prev).set(msg.id, { message: msg, error: reason }));
        }
      }
    };

    flushQueue();
  }, [activeSessionId, sessionAttachError]);

  const handleSaveDetectedProcedure = async (newNote: ProcedureNote) => {
    if (!activeCaseId) return;
    try {
      const caseRef = doc(db, "cases", activeCaseId);
      const caseSnap = await getDoc(caseRef);
      const existingData = caseSnap.exists() ? caseSnap.data() : null;
      const existingProcs: ProcedureNote[] = Array.isArray(existingData?.procedureNotes)
        ? existingData.procedureNotes
        : Array.isArray(caseData?.procedureNotes)
          ? caseData.procedureNotes
          : [];
      const updatedProcs = [...existingProcs.filter((p: ProcedureNote) => p.id !== newNote.id), newNote];
      await setDoc(caseRef, { procedureNotes: updatedProcs }, { merge: true });
      if (onCaseSheetUpdated) {
        onCaseSheetUpdated({ procedureNotes: updatedProcs });
      }
      setProcedureModalState(null);
    } catch (err) {
      console.error("Failed to save procedure note from Scribe:", err);
      setSaveError("Failed to save procedure note.");
    }
  };

  const [currentMode, setCurrentMode] = useState<ChatMode>(isDiscussionOnly ? "discuss" : "dictation");
  const [showLensMenu, setShowLensMenu] = useState(false);
  const [discussionId, setDiscussionId] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputTextareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isUploadingAttachment, setIsUploadingAttachment] = useState(false);

  useEffect(() => {
    const el = inputTextareaRef.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
    }
  }, [inputText]);

  // Lazily create the discussion id on mount for discussion-only chats.
  useEffect(() => {
    if (!isDiscussionOnly) return;
    let cancelled = false;
    const uid = auth.currentUser?.uid || "";
    generateNewDiscussionId(uid).then(id => {
      if (!cancelled) setDiscussionId(id);
    });
    return () => { cancelled = true; };
  }, [isDiscussionOnly]);

  const ensureActiveSessionId = async (): Promise<string | null> => {
    if (activeSessionIdRef.current) return activeSessionIdRef.current;
    if (activeSessionId) return activeSessionId;
    const user = auth.currentUser;
    if (!user) return null;
    try {
      const workspace = await resolveWorkspaceForUser(user.uid);
      const newSessionId = await createScribeSession({
        ownerUid: user.uid,
        workspaceType: workspace.workspaceType,
        hospitalId: workspace.hospitalId,
        mode: "case",
      });
      activeSessionIdRef.current = newSessionId;
      setActiveSessionId(newSessionId);
      onSessionIdChange?.(newSessionId);
      localStorage.setItem(`ermate:scribeSession:${user.uid}`, newSessionId);
      return newSessionId;
    } catch (err: any) {
      console.warn("[VoiceScribeChatView] Failed to ensure activeSessionId:", err);
      const isWsError = err instanceof WorkspaceResolutionError || err?.isWorkspaceResolutionError || err?.name === "WorkspaceResolutionError";
      if (isWsError) {
        setSessionAttachError("Unable to verify your workspace right now. Please retry. No clinical data has been saved.");
      }
      return null;
    }
  };

  // Session initialization / recovery effect
  useEffect(() => {
    let isMounted = true;
    if (isDiscussionOnly) return;

    async function initSession() {
      const user = auth.currentUser;
      if (!user) return;

      // Case A: Scribe opened on an EXISTING case
      const existingCaseItem = caseData || (propCaseId ? { id: propCaseId } : null);
      if (existingCaseItem?.id) {
        try {
          const workspace = await resolveWorkspaceForUser(user.uid);
          const res = await resolveSessionForExistingCase(existingCaseItem, user, workspace);
          if (isMounted) {
            setActiveSessionId(res.sessionId);
            onSessionIdChange?.(res.sessionId);
            setSessionAttachError(null);
            if (res.warning) {
              console.warn(res.warning);
            }
          }
        } catch (err: any) {
          console.error("[VoiceScribeChatView] Session resolve error for existing case:", err);
          if (isMounted) {
            const isWsError = err instanceof WorkspaceResolutionError || err?.isWorkspaceResolutionError || err?.name === "WorkspaceResolutionError";
            const message = isWsError
              ? "Unable to verify your workspace right now. Please retry. No clinical data has been saved."
              : (err?.message || "Unable to attach Scribe history to this case.");
            setSessionAttachError(message);
          }
        }
        return;
      }

      // Case B: Unlinked Scribe session (pre-case dictation)
      let candidateId = propSessionId || activeSessionId;
      if (!candidateId && user.uid) {
        candidateId = localStorage.getItem(`ermate:scribeSession:${user.uid}`);
      }

      if (candidateId) {
        try {
          const snap = await getDoc(doc(db, "scribeSessions", candidateId));
          if (snap.exists() && isMounted) {
            const sData = snap.data();
            // ACTIVE DRAFT SESSION RULE: only reuse if genuinely unlinked
            if (sData?.linkedCaseId == null) {
              setActiveSessionId(candidateId);
              onSessionIdChange?.(candidateId);
              setSessionAttachError(null);
              return;
            } else {
              // Stale key pointing to already-linked session; remove from draft key
              localStorage.removeItem(`ermate:scribeSession:${user.uid}`);
            }
          }
        } catch (e) {
          console.warn("[VoiceScribeChatView] Candidate session verification check failed:", e);
        }
      }

      // Case C: Create a fresh unlinked session doc BEFORE the first message write
      try {
        const workspace = await resolveWorkspaceForUser(user.uid);
        const newSessionId = await createScribeSession({
          ownerUid: user.uid,
          workspaceType: workspace.workspaceType,
          hospitalId: workspace.hospitalId,
          mode: "case",
        });
        if (isMounted) {
          setActiveSessionId(newSessionId);
          onSessionIdChange?.(newSessionId);
          setSessionAttachError(null);
          localStorage.setItem(`ermate:scribeSession:${user.uid}`, newSessionId);
        }
      } catch (err: any) {
        console.error("[VoiceScribeChatView] Failed to create scribeSession doc:", err);
        if (isMounted) {
          const isWsError = err instanceof WorkspaceResolutionError || err?.isWorkspaceResolutionError || err?.name === "WorkspaceResolutionError";
          const message = isWsError
            ? "Unable to verify your workspace right now. Please retry. No clinical data has been saved."
            : `Unable to initialize Scribe session: ${err?.message || "Storage error"}`;
          setSessionAttachError(message);
        }
      }
    }

    initSession();
    return () => {
      isMounted = false;
    };
  }, [propCaseId, caseData?.id, propSessionId, retryInitSessionTrigger]);

  // Subscribe to real-time chat history
  useEffect(() => {
    if (isDiscussionOnly) {
      if (!discussionId) return;
      const unsubscribe = subscribeDiscussionHistory(discussionId, (history) => {
        if (history && history.length > 0) {
          setMessages(
            history.map((h: any) => ({
              id: h.id,
              sender: h.role === "user" ? "user" : "ai",
              text: h.content,
              timestamp: new Date(h.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
              mode: "discuss",
            }))
          );
        }
      });
      return () => unsubscribe();
    } else {
      if (!activeSessionId) return;
      const legacyCaseId = propCaseId || caseData?.id || null;
      const unsubscribe = subscribeSessionAndLegacyHistory(
        activeSessionId,
        legacyCaseId,
        (history) => {
          setHistoryLoadError(null);
          if (history && history.length > 0) {
            setMessages(
              history.map((h: any) => ({
                id: h.id,
                sender: h.role === "user" ? "user" : "ai",
                text: h.content,
                timestamp: new Date(h.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
                extractionData: h.unappliedExtraction !== undefined ? h.unappliedExtraction : undefined,
                extractionApplied: h.extractionApplied || false,
                dischargeDraft: h.dischargeDraft,
                dischargeApplied: h.dischargeApplied || false,
                dischargeIntent: h.dischargeIntent,
                mode: h.mode || (h.unappliedExtraction !== undefined ? "dictation" : undefined),
                clinicalReasoning: h.clinicalReasoning,
              }))
            );
          } else {
            setMessages([STANDARD_WELCOME_MESSAGE]);
          }
        },
        (err) => {
          console.error("[VoiceScribeChatView] Session history subscription error:", err);
          setHistoryLoadError("Unable to load Scribe history");
        }
      );
      return () => unsubscribe();
    }
  }, [isDiscussionOnly, discussionId, activeSessionId, propCaseId, caseData?.id]);

  // Report busy state to parent for refresh button safety
  useEffect(() => {
    onBusyChange?.(isSending);
  }, [isSending, onBusyChange]);

  // Hard Refresh safety: a scribe request or attachment read is in flight (read-only signal).
  useEffect(() => {
    setCriticalFlag(
      "scribeBusy",
      isUploadingAttachment ? "An attachment is still being read." : "A scribe request is still in progress.",
      isSending || isUploadingAttachment
    );
    return () => setCriticalFlag("scribeBusy", "", false);
  }, [isSending, isUploadingAttachment]);

  // Handle explicit manual refresh trigger from Global Refresh button
  useEffect(() => {
    if (!refreshTrigger) return;
    let isMounted = true;

    async function loadFreshChat() {
      try {
        if (isDiscussionOnly && discussionId) {
          const history = await getDiscussionHistory(discussionId);
          if (isMounted && history && history.length > 0) {
            setMessages(
              history.map((h: any) => ({
                id: h.id,
                sender: h.role === "user" ? "user" : "ai",
                text: h.content,
                timestamp: new Date(h.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
                mode: "discuss",
              }))
            );
          }
        } else if (activeSessionId) {
          const legacyCaseId = propCaseId || caseData?.id || null;
          const history = await getChatHistory(activeSessionId, legacyCaseId);
          if (isMounted && history && history.length > 0) {
            setMessages(
              history.map((h: any) => ({
                id: h.id,
                sender: h.role === "user" ? "user" : "ai",
                text: h.content,
                timestamp: new Date(h.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
                extractionData: h.unappliedExtraction !== undefined ? h.unappliedExtraction : undefined,
                extractionApplied: h.extractionApplied || false,
                dischargeDraft: h.dischargeDraft,
                dischargeApplied: h.dischargeApplied || false,
                dischargeIntent: h.dischargeIntent,
                mode: h.mode || (h.unappliedExtraction !== undefined ? "dictation" : undefined),
                clinicalReasoning: h.clinicalReasoning,
              }))
            );
          }
        }
      } catch (err) {
        console.warn("[VoiceScribeChatView] Failed to manually refresh chat history:", err);
      }
    }

    loadFreshChat();
    return () => {
      isMounted = false;
    };
  }, [refreshTrigger, isDiscussionOnly, discussionId, activeSessionId, propCaseId, caseData?.id]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  // On unmount, if this was a discussion-only session with at least one
  // real exchange, generate and save a short AI summary so it can be
  // found later in a "My Discussions" list. Fire-and-forget — never
  // blocks navigation.
  useEffect(() => {
    return () => {
      if (isDiscussionOnly && discussionId && messages.length > 1) {
        const transcript = messages
          .filter(m => m.id !== "welcome")
          .map(m => `${m.sender === "user" ? "Doctor" : "ErMate"}: ${m.text}`)
          .join("\n");
        if (!transcript.trim()) return;
        authenticatedFetch("/api/case-discussion", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: `Summarize the above discussion in one short title (under 8 words) and a 2-3 sentence synopsis. Return ONLY JSON: {"title": "...", "synopsis": "..."}`,
            contextType: "general",
            contextData: {},
            history: [],
            messages: [{ sender: "user", text: `Conversation transcript:\n${transcript}` }],
          }),
        })
          .then(res => res.json())
          .then(data => {
            let parsed: { title?: string; synopsis?: string } = {};
            try {
              const clean = (data.response || "{}").replace(/```json\s*/i, "").replace(/```\s*$/i, "").trim();
              parsed = JSON.parse(clean);
            } catch {
              parsed = { title: "Clinical Discussion", synopsis: data.response?.slice(0, 200) || "" };
            }
            saveDiscussionSummary(discussionId, {
              title: parsed.title || "Clinical Discussion",
              synopsis: parsed.synopsis || "",
            });
          })
          .catch(err => console.warn("[VoiceScribeChatView] Discussion summary generation failed:", err));
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDiscussionOnly, discussionId]);

  const handlePreviewExtraction = (msgId: string, extractionData: any) => {
    setSaveError(null);
    if (onPreviewCaseSheet) {
      const { merged: caseMerged, contributingMsgIds } = getMergedUnappliedCaseExtraction(messages, msgId);
      onPreviewCaseSheet(caseMerged || extractionData, {
        existingCaseId: activeCaseId || null,
        msgId,
        contributingMsgIds,
        scribeSessionId: activeSessionId || null,
      });
    } else if (onOpenCaseSheet && activeCaseId) {
      onOpenCaseSheet(activeCaseId);
    }
  };

  // Keep the doctor's corrections inside this dictation's own data. Nothing reaches the case until the preview is applied.
  const handleSaveExtractionEdits = (msgId: string, fields: ReturnType<typeof editableFields>, draft: Record<string, string>, rowEdits: Record<string, any> = {}) => {
    const edits = { ...diffEdits(fields, draft), ...rowEdits };
    setEditingMsgId(null);
    setEditDraft({});
    setEditRows({});
    if (Object.keys(edits).length === 0) return;
    const target = messages.find(m => m.id === msgId);
    if (!target) return;
    const prior = splitEdits(target.extractionData).edits;
    const nextData = { ...(target.extractionData || {}), [EDITS_KEY]: { ...prior, ...edits } };
    setMessages(prev => prev.map(m => (m.id === msgId ? { ...m, extractionData: nextData } : m)));
    if (activeSessionId) {
      updateChatMessage(activeSessionId, msgId, { unappliedExtraction: JSON.parse(JSON.stringify(nextData)) } as any, { isSession: true }).catch(err => {
        console.warn("Could not save your edits to the chat history; they are still on screen.", err);
      });
    }
  };

  const handlePreviewDischarge = (msgId: string) => {
    setSaveError(null);
    if (onPreviewDischargeSummary) {
      const { merged: dischargeMerged, contributingMsgIds } = getMergedUnappliedDischargeExtraction(messages, msgId);
      onPreviewDischargeSummary(dischargeMerged, {
        existingCaseId: activeCaseId || null,
        msgId,
        contributingMsgIds,
        scribeSessionId: activeSessionId || null,
      });
    }
  };

  /** After an Apply: say (in chat, and aloud if the doctor turned voice on) which critical values the update just caused. Read-only. */
  const announceCriticalAfterApply = (beforeCase: any, extraction: any) => {
    try {
      const r = describeNewCriticalAfterUpdate(beforeCase, extraction);
      if (!r) return;
      const critMsg: Message = {
        id: `crit-${Date.now()}`,
        sender: "ai",
        text: `🔴 ${r.text}\nDecision support only. Please check the patient.`,
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        mode: "dictation",
        badge: "command",
      };
      setMessages(prev => [...prev, critMsg]);
      persistMessage(critMsg);
      speakMate(r.text, { urgent: true });
    } catch (err) {
      console.warn("Critical announcement skipped", err);
    }
  };

  const handleApplyExtraction = async (msgId: string, extractionData: any) => {
    if (processingActionRef.current || processingAction) return;
    processingActionRef.current = true;
    setProcessingAction({ messageId: msgId, type: "caseSheet" });
    setSaveError(null);
    // Snapshot the case BEFORE saving, so "new critical" compares against what it was.
    const caseBeforeApply = (activeCaseId && allCases?.find(c => c.id === activeCaseId)) || caseData || null;
    try {
      if (onSaveExtractedCase) {
        // Navigation occurs automatically upon successful persistence
        await onSaveExtractedCase(extractionData, {
          existingCaseId: activeCaseId || undefined,
          autoNavigate: true,
          expectedCaseRevision: typeof (caseBeforeApply as any)?.revision === "number" ? (caseBeforeApply as any).revision : null,
          expectedUpdatedAt: typeof (caseBeforeApply as any)?.updatedAt === "string" ? (caseBeforeApply as any).updatedAt : null,
        });
      } else if (onCaseSheetUpdated) {
        onCaseSheetUpdated(extractionData);
      }
      
      if (activeSessionId && msgId) {
        await updateChatMessage(activeSessionId, msgId, { extractionApplied: true }, { isSession: true }).catch(err => {
            console.warn("Could not save extractionApplied state to Firestore, but case was saved", err);
        });
      }
      setMessages(prev => prev.map(m => m.id === msgId ? { ...m, extractionApplied: true } : m));
      
      const isTrial = Boolean(activeCaseId?.startsWith("trial-") || (caseData as any)?.isTrial);
      const confirmationId = `${msgId}-case-sheet-prepared`;
      const confirmationMsg: Message = {
        id: confirmationId,
        sender: "ai",
        text: isTrial
          ? "⚠️ Case Sheet updated in Trial Mode (local memory only). Complete your profile to persist this case permanently to Firestore."
          : "✅ Case Sheet prepared successfully.",
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        mode: "dictation",
      };
      
      setMessages(prev => {
        if (prev.some(m => m.id === confirmationId)) return prev;
        return [...prev, confirmationMsg];
      });
      persistMessage(confirmationMsg);
      announceCriticalAfterApply(caseBeforeApply, extractionData);

      // Note: we don't clear processingAction on success because we want the UI locked while navigating
    } catch (e: any) {
      console.warn("Failed to apply extraction", e);
      const errorText = e?.message ? `Failed to save case to Firestore: ${e.message}` : "Unable to save the case to Firestore. Please retry.";
      setSaveError(errorText);
      const errBubble: Message = {
        id: `err-save-${Date.now()}`,
        sender: "ai",
        text: `⚠️ Could not save Case Sheet to Firestore: ${e?.message || "Database write error"}. Please tap Apply Case Sheet again to retry.`,
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        mode: "dictation",
      };
      setMessages(prev => [...prev, errBubble]);
      setProcessingAction(null);
      processingActionRef.current = false;
    }
  };

  const handleApplyDischarge = async (msgId: string, extractionData: any) => {
    if (processingActionRef.current || processingAction) return;
    processingActionRef.current = true;
    setProcessingAction({ messageId: msgId, type: "discharge" });
    setSaveError(null);
    try {
      if (onPrepareDischarge && activeCaseId) {
        const caseBeforeDischarge =
          allCases?.find((c: any) => c?.id === activeCaseId) ||
          (caseData?.id === activeCaseId ? caseData : null);
        await onPrepareDischarge(extractionData, msgId, activeCaseId, {
          expectedCaseRevision:
            typeof caseBeforeDischarge?.revision === "number" ? caseBeforeDischarge.revision : null,
          expectedUpdatedAt:
            typeof caseBeforeDischarge?.updatedAt === "string" ? caseBeforeDischarge.updatedAt : null,
        });
      }
      
      if (activeSessionId && msgId) {
        await updateChatMessage(activeSessionId, msgId, { dischargeApplied: true }, { isSession: true }).catch(err => {
            console.warn("Could not save dischargeApplied state to Firestore, but case was saved", err);
        });
      }
      setMessages(prev => prev.map(m => m.id === msgId ? { ...m, dischargeApplied: true } : m));
      
      const confirmationId = `${msgId}-discharge-prepared`;
      const confirmationMsg: Message = {
        id: confirmationId,
        sender: "ai",
        text: "✅ Discharge Summary prepared successfully.",
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        mode: "dictation",
      };
      
      setMessages(prev => {
        if (prev.some(m => m.id === confirmationId)) return prev;
        return [...prev, confirmationMsg];
      });
      persistMessage(confirmationMsg);

      // Note: we don't clear processingAction on success because we want the UI locked while navigating
    } catch (e: any) {
      console.warn("Failed to apply discharge summary", e);
      const errorText = e?.message ? `Discharge failed: ${e.message}` : "Unable to prepare the discharge summary. Please try again.";
      setSaveError(errorText);
      const errBubble: Message = {
        id: `err-discharge-${Date.now()}`,
        sender: "ai",
        text: `⚠️ Could not persist Discharge Summary to Firestore: ${e?.message || "Database write error"}. Please try again.`,
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        mode: "dictation",
      };
      setMessages(prev => [...prev, errBubble]);
      setProcessingAction(null);
      processingActionRef.current = false;
    }
  };

  const lastPersistTsRef = useRef(0);
  const persistMessage = async (rawMessage: any) => {
    // Many call sites pass the on-screen shape {sender, text, timestamp: "10:01 PM"}.
    // Storage and history restore expect {role, content, timestamp: ISO}; saving the
    // on-screen shape made replies reload as blank bubbles with "Invalid Date".
    const message: any =
      rawMessage && rawMessage.content === undefined && typeof rawMessage.text === "string"
        ? {
            ...rawMessage,
            role: rawMessage.role || (rawMessage.sender === "user" ? "user" : "assistant"),
            type: rawMessage.type || "text",
            content: rawMessage.text,
            // strictly increasing, so a reply never ties with (and sorts before) its question
            timestamp: (() => {
              const t = Math.max(Date.now(), lastPersistTsRef.current + 1);
              lastPersistTsRef.current = t;
              return new Date(t).toISOString();
            })(),
          }
        : rawMessage;
    if (message && message !== rawMessage) {
      delete message.sender;
      delete message.text;
    }
    if (isDiscussionOnly) {
      if (discussionId) {
        try {
          await appendDiscussionMessage(discussionId, message);
        } catch (err: any) {
          console.error("[VoiceScribeChatView] Failed to save discussion message:", err);
        }
      }
      return;
    }

    if (sessionAttachError) {
      console.warn("Cannot persist message while session attach failed:", sessionAttachError);
      setFailedMessages(prev => new Map(prev).set(message.id, { message, error: sessionAttachError }));
      return;
    }

    if (!activeSessionId) {
      console.log("[VoiceScribeChatView] Session ID not yet established, queueing message:", message.id);
      pendingMessageQueueRef.current.push({ message, generation: sessionContextGenerationRef.current });
      return;
    }

    try {
      await appendChatMessage(activeSessionId, message, { isSession: true });
      setFailedMessages(prev => {
        if (!prev.has(message.id)) return prev;
        const next = new Map(prev);
        next.delete(message.id);
        return next;
      });
    } catch (err: any) {
      console.error("[VoiceScribeChatView] Failed to save chat message:", err);
      const reason = err?.message || "Storage write error";
      setFailedMessages(prev => new Map(prev).set(message.id, { message, error: reason }));
    }
  };

  const handleRetryFailedMessage = async (msgId: string) => {
    const item = failedMessages.get(msgId);
    if (!item || !activeSessionId) return;
    try {
      await appendChatMessage(activeSessionId, item.message, { isSession: true });
      setFailedMessages(prev => {
        const next = new Map(prev);
        next.delete(msgId);
        return next;
      });
    } catch (err: any) {
      console.error("Retry failed for message", msgId, err);
      setFailedMessages(prev => new Map(prev).set(msgId, { message: item.message, error: err?.message || "Retry failed" }));
    }
  };

  const handleRetryAllFailed = async () => {
    for (const [msgId] of Array.from(failedMessages.entries())) {
      await handleRetryFailedMessage(msgId);
    }
  };

  const handleSafeBack = () => {
    if (isVoiceRecordingActive || isGlobalVoiceRecordingActive()) {
      if (!window.confirm("Dictation is still recording. Discard it and leave?")) {
        return;
      }
    }
    onBack();
  };

  const handleStartNewChat = async (opts?: { carryOver?: string }) => {
    if (isVoiceRecordingActive || isGlobalVoiceRecordingActive()) {
      if (!window.confirm("Dictation is still recording. Discard it and leave?")) {
        return;
      }
    }
    const user = auth.currentUser;
    if (!user) return;
    try {
      const workspace = await resolveWorkspaceForUser(user.uid);
      const newSessionId = await createScribeSession({
        ownerUid: user.uid,
        workspaceType: workspace.workspaceType,
        hospitalId: workspace.hospitalId,
        mode: isDiscussionOnly ? "discussion" : "case",
      });
      setActiveSessionId(newSessionId);
      activeSessionIdRef.current = newSessionId;
      onSessionIdChange?.(newSessionId);
      localStorage.setItem(`ermate:scribeSession:${user.uid}`, newSessionId);
      setActiveCaseId(null);
      activeCaseIdRef.current = null;
      isEnsuringDraftCaseRef.current = false;
      setMessages([
        {
          id: "welcome",
          sender: "ai",
          text: "ErMate is ready.\n\n🎙️ Dictate the case in your native language and save it to the case sheet.\n💬 Or ask a clinical question — about this patient or any case.",
          timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        },
        ...(opts?.carryOver
          ? [{
              id: `carry-${Date.now()}`,
              sender: "ai" as const,
              text: opts.carryOver,
              timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            }]
          : []),
      ]);
      setFailedMessages(new Map());
      setSessionAttachError(null);
      setMateMode("dictate");
      focusCaseIdRef.current = null;
      pendingUnreferencedUpdateRef.current = null;
      onNewChat?.();
    } catch (err: any) {
      console.error("Failed to start new chat session:", err);
      const isWsError = err instanceof WorkspaceResolutionError || err?.isWorkspaceResolutionError || err?.name === "WorkspaceResolutionError";
      if (isWsError) {
        setSessionAttachError("Unable to verify your workspace right now. Please retry. No clinical data has been saved.");
      } else {
        setSaveError(`Failed to start new chat: ${err?.message || "Error"}`);
      }
    }
  };

  const runRoundsLens = async (lensId: string, doctorPromptText?: string, caseOverride?: any) => {
    if (isSending) return;

    const matchedLens = LENSES.find(l => l.id === lensId);
    const lensLabel = matchedLens?.label || lensId;
    const promptText = (doctorPromptText || "").trim() || `Discuss this case through the ${lensLabel} lens.`;

    setInputText("");
    setIsSending(true);
    const requestGeneration = sessionContextGenerationRef.current;

    const userMsg: Message = {
      id: `u-${Date.now()}`,
      sender: "user",
      text: promptText,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      mode: "discuss",
    };

    setMessages((prev) => [...prev, userMsg]);
    persistMessage({
      id: userMsg.id,
      role: "user",
      type: "text",
      content: promptText,
      timestamp: new Date().toISOString(),
    });

    try {
      // 1. Obtain current in-memory case (saved ClinicalCase + any unapplied Scribe extractions)
      const unappliedExtraction = getMergedUnappliedExtraction(messages);
      let targetCase: ClinicalCase | null = null;
      if (caseOverride) {
        targetCase = caseOverride;
      } else if (onRequestRoundsCase) {
        targetCase = onRequestRoundsCase(unappliedExtraction);
      } else if (caseData) {
        targetCase = caseData;
      }

      if (!targetCase && isDiscussionOnly) {
        const replyText = "Clinical Rounds lenses require patient case details. Dictate or describe the patient first, or ask a general clinical question.";
        const aiMsg: Message = {
          id: `ai-${Date.now()}`,
          sender: "ai",
          text: replyText,
          timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          mode: "discuss",
        };
        setMessages((prev) => [...prev, aiMsg]);
        persistMessage({
          id: aiMsg.id,
          role: "assistant",
          type: "text",
          content: replyText,
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (!targetCase) {
        const replyText = "No patient case information is available yet to debrief. Please dictate the case first.";
        const aiMsg: Message = {
          id: `ai-${Date.now()}`,
          sender: "ai",
          text: replyText,
          timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          mode: "discuss",
        };
        setMessages((prev) => [...prev, aiMsg]);
        persistMessage({
          id: aiMsg.id,
          role: "assistant",
          type: "text",
          content: replyText,
          timestamp: new Date().toISOString(),
        });
        return;
      }

      // 2. Single Claude Sonnet rounds call via /api/rounds-debrief with exact canonical lensId
      const res = await authenticatedFetch("/api/rounds-debrief", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          caseData: targetCase,
          lens: lensId,
          userMessage: promptText,
          chatHistory: messages.map((m) => ({
            sender: m.sender === "user" ? "user" : "ai",
            text: m.text,
          })),
        }),
      });

      const data = await res.json();
      if (sessionContextGenerationRef.current !== requestGeneration) {
        console.warn("[VoiceScribeChatView] Stale rounds debrief response dropped due to generation mismatch.");
        return;
      }
      if (!res.ok || data.success === false) {
        throw new Error(data.error || data.reply || "Clinical Rounds debrief unavailable");
      }

      const content = data.data?.content || data.reply || data.response || "No debrief analysis generated.";
      const keyTakeaway = data.data?.keyTakeaway;
      const fullReply = keyTakeaway ? `${content}\n\n**Key Takeaway:** ${keyTakeaway}` : content;

      const aiMsg: Message = {
        id: `ai-${Date.now()}`,
        sender: "ai",
        text: fullReply,
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        mode: "discuss",
      };

      setMessages((prev) => [...prev, aiMsg]);
      persistMessage({
        id: aiMsg.id,
        role: "assistant",
        type: "text",
        content: fullReply,
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      console.error("[VoiceScribeChatView] Rounds debrief failed:", err);
      const errMsg: Message = {
        id: `err-${Date.now()}`,
        sender: "ai",
        text: `⚠️ Could not reach clinical assistant (${err.message || "network error"}). Your message was saved.`,
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      };
      setMessages((prev) => [...prev, errMsg]);
    } finally {
      setIsSending(false);
    }
  };

  // ── MODES: Ask (case / ward), Chat, Rounds. All read-only; the bed bar and quick commands still work. ──
  const postModeNote = (next: MateMode, userText: string) => {
    const stamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const u: Message = { id: `u-${Date.now()}`, sender: "user", text: userText, timestamp: stamp, mode: "discuss" };
    const a: Message = { id: `ai-${Date.now()}`, sender: "ai", text: MODE_ENTERED[next], timestamp: stamp, mode: "discuss", badge: "mate" };
    setMessages((prev) => [...prev, u, a]);
    setInputText("");
  };

  const runAskMode = async (question: string, mode: "case" | "ward" | "chat", census: any[], activeCase: any) => {
    setInputText("");
    setIsSending(true);
    const requestGeneration = sessionContextGenerationRef.current;
    const stamp = () => new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const userMsg: Message = { id: `u-${Date.now()}`, sender: "user", text: question, timestamp: stamp(), mode: "discuss" };
    setMessages((prev) => [...prev, userMsg]);
    persistMessage({ id: userMsg.id, role: "user", type: "text", content: question, timestamp: new Date().toISOString() });
    const reply = (text: string, extra?: Partial<Message>) => {
      const aiMsg: Message = { id: `ai-${Date.now()}`, sender: "ai", text, timestamp: stamp(), mode: "discuss", ...(extra || {}) };
      setMessages((prev) => [...prev, aiMsg]);
      persistMessage({ id: aiMsg.id, role: "assistant", type: "text", content: text, timestamp: new Date().toISOString() });
    };
    try {
      let contextType = "chat";
      let contextData: any = {};
      let pending: any = undefined;
      if (mode === "case") {
        if (!activeCase) {
          reply("No patient is open. Say “open bed 4”, or switch to Ask: my list.");
          return;
        }
        contextType = "case";
        contextData = activeCase;
        const un = getMergedUnappliedExtraction(messages);
        if (un && Object.keys(un).length > 0) pending = un;
      } else if (mode === "ward") {
        const lines = buildWardLines(census);
        if (lines.length === 0) {
          reply("There are no open beds yet.");
          return;
        }
        contextType = "ward";
        contextData = { ward: lines };
      }
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 75000);
      let res: Response;
      try {
        res = await authenticatedFetch("/api/case-discussion", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            message: question,
            contextType,
            contextData,
            caseData: mode === "case" ? activeCase : {},
            pendingClinicalContext: pending,
            messages: [...messages, userMsg].slice(-14).map((m) => ({
              sender: m.sender === "user" ? "user" : "ai",
              text: String(m.text || "").slice(0, 1500),
            })),
          }),
        });
      } finally {
        clearTimeout(timeoutId);
      }
      const data = await res.json().catch(() => ({}));
      if (sessionContextGenerationRef.current !== requestGeneration) return;
      // suggestedUpdate is deliberately ignored: these modes never write to a case sheet.
      reply(
        data.response || data.reply || (res.ok ? "I couldn't form a clear answer just now." : "I couldn't complete that response right now. Please try again."),
        { askMode: mode },
      );
    } catch (err: any) {
      console.error("[VoiceScribeChatView] Ask mode failed:", err);
      reply("I couldn't complete that response right now. Please try again.");
    } finally {
      setIsSending(false);
    }
  };

  /** Returns true when the turn was fully handled by a read-only mode. */
  const handleModeTurn = async (trimmed: string): Promise<boolean> => {
    if (mateMode === "dictate") return false;
    if (pendingPastedSheetRef.current) return false;
    // A pasted case sheet is dictation by nature: go back to Dictate so it gets the bed + preview flow.
    if (looksLikeFullCaseSheet(trimmed)) {
      setMateMode("dictate");
      return false;
    }
    const census = (allCases || []).filter((c) => !(c as any).archivedAt);
    const activeCase = (activeCaseId ? census.find((c) => c.id === activeCaseId) : null) || caseData || null;
    const recentCase = lastReferencedCaseIdRef.current ? census.find((c) => c.id === lastReferencedCaseIdRef.current) || null : null;
    // Quick commands (move / open / critical list ...) work in every mode and need no AI.
    if (parseMoveBedCommand(trimmed)) return false;
    const fp = tryDeterministicFastPath({ utterance: trimmed, activeCase, recentCase, censusCases: census, physicalCapacity: physicalBedCapacity });
    if (fp && fp.handled) return false;
    if (mateMode === "rounds") {
      const lens = detectRoundsLensIntent(trimmed) || lensFromText(trimmed);
      const target = findCaseByBed(census as any[], bedFromText(trimmed));
      await runRoundsLens(lens, trimmed, target || undefined);
      return true;
    }
    await runAskMode(trimmed, mateMode, census, activeCase);
    return true;
  };

   const sendToChat = async (text: string, options?: { skipMatePatientResolution?: boolean }) => {
    const trimmed = text.trim();
    if (!trimmed || isSending) return;

    const requestGeneration = sessionContextGenerationRef.current;

    // Mode switch by voice or typing ("chat mode", "back to dictate"), then the read-only modes.
    if (!isDiscussionOnly && !options?.skipMatePatientResolution) {
      const wanted = parseModeSwitch(trimmed);
      if (wanted) {
        setMateMode(wanted);
        postModeNote(wanted, trimmed);
        return;
      }
      if (await handleModeTurn(trimmed)) return;
    }

    // Natural-language Rounds routing (patient-linked / case conversation)
    if (!isDiscussionOnly && !options?.skipMatePatientResolution) {
      const roundsLens = detectRoundsLensIntent(trimmed);
      if (roundsLens) {
        await runRoundsLens(roundsLens, trimmed);
        return;
      }
    }

    // ── MATE CONVERSATIONAL ORCHESTRATOR & CONTROLLER ───────────────
    if (!isDiscussionOnly && allCases && !options?.skipMatePatientResolution) {
      const activeCensusCases = allCases.filter(c => !(c as any).archivedAt);
      const activeCase = activeCaseId ? activeCensusCases.find(c => c.id === activeCaseId) || caseData || null : (caseData || null);
      const recentCase = lastReferencedCaseIdRef.current
        ? activeCensusCases.find(c => c.id === lastReferencedCaseIdRef.current) || null
        : null;

      // ── PASTE-FIRST, BED-SECOND: end a stale or abandoned hold before anything else ─────
      // ── PASTE-FIRST, BED-SECOND ────────────────────────────────
      const postPair = (userText: string | null, aiText: string, extra?: Partial<Message>) => {
        const stamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        const out: Message[] = [];
        if (userText !== null) out.push({ id: `u-${Date.now()}`, sender: "user", text: userText, timestamp: stamp, mode: "dictation" });
        out.push({ id: `ai-${Date.now() + 1}`, sender: "ai", text: aiText, timestamp: stamp, mode: "discuss", badge: "command", ...(extra || {}) });
        setMessages((prev) => [...prev, ...out]);
        out.forEach((m) => persistMessage(m));
      };

      {
        const held = pendingPastedSheetRef.current;
        if (held) {
          const expired = held.generation !== sessionContextGenerationRef.current || Date.now() - held.createdAt > 15 * 60 * 1000;
          if (expired) {
            pendingPastedSheetRef.current = null;
          } else if (classifyWhichBedReply(trimmed).kind === "other") {
            // More bed-less dictation for the same new patient keeps the hold (it is added below).
            // A question, another patient or anything else ends the hold; the message is then handled normally.
            const keepDictation =
              held.kind === "dictation" &&
              !hasExplicitPatientReference(trimmed) &&
              !/\?\s*$/.test(trimmed) &&
              planMateConversation(trimmed).mayContainClinicalUpdate;
            if (!keepDictation) {
              pendingPastedSheetRef.current = null;
              postPair(
                null,
                held.kind === "dictation"
                  ? "I dropped the dictation that was waiting for a bed. Nothing was saved. Say it again with a bed when ready."
                  : "I dropped the case sheet that was waiting for a bed. Nothing was added. Paste it again with a bed when ready."
              );
            }
          }
        }
      }

      // ── MOVE BED: "move to Bed 9" ───────────────────────────────────────────
      // Moves only the patient the doctor is deliberately on (Patient Focus). Never guesses, never overwrites another patient.
      const moveBedTo = parseMoveBedCommand(trimmed);
      if (moveBedTo) {
        setInputText("");
        const moveCaseId = activeCaseId || activeCaseIdRef.current;
        const moveCase = moveCaseId ? activeCensusCases.find((c) => c.id === moveCaseId) || null : null;
        if (!moveCase || !isFocusAuthorized(focusCaseIdRef.current, moveCaseId)) {
          postPair(trimmed, "Open the patient first (say \"open Bed 5\"), then say \"move to Bed 9\". Nothing was moved.");
        } else if (!onAssignBed) {
          postPair(trimmed, "Moving a bed is unavailable right now. Nothing was moved.");
        } else {
          const moved = await onAssignBed(moveCase.id, moveBedTo);
          if (moved.success && moved.assignedBed) {
            lastReferencedBedRef.current = moved.assignedBed;
            const movedText = `Moved this patient from Bed ${moveCase.bedNo || "unassigned"} to Bed ${moved.assignedBed}.`;
            postPair(trimmed, movedText);
            speakMate(movedText);
          } else {
            postPair(trimmed, `${moved.error || "Could not move the patient."} Nothing was moved.`);
          }
        }
        return;
      }

      // ── STAGE 0: NEVER GUESS THE PATIENT FOR A CLINICAL WRITE ──────────────
      // An update that names no patient is not written to the open / displayed / last-mentioned case.
      // It is held (nothing saved) until the doctor says which patient, unless a Patient Focus applies.
      const inUseCaseId = activeCaseId || activeCaseIdRef.current;
      const focusAuthorized = isFocusAuthorized(focusCaseIdRef.current, inUseCaseId);
      const clinicalWriteTurn =
        detectMateTurnMode(trimmed) === "dictation" &&
        planMateConversation(trimmed).mayContainClinicalUpdate &&
        !/\?\s*$/.test(trimmed);

      // ── STAGE 2B-1: "PREPARE DISCHARGE SUMMARY" IS AN INTENT, NOT CASE-SHEET DICTATION ───
      // Standalone: a pasted complete case sheet + the request -> an editable discharge DRAFT from the
      // pasted text alone. No ER case is created or switched and nothing is written to any patient.
      // Existing patient: the named bed (or the open case) -> that case's discharge preview.
      // Asking for a draft is never authorization to discharge or to finalize the record.
      const dischargeRoute = classifyDischargeRequest(trimmed);
      if (dischargeRoute.kind !== "NONE") {
        if (!onPreviewDischargeSummary) {
          postPair(trimmed, "The discharge summary screen isn't available from here. Open the patient and use Discharge Summary.");
          return;
        }
        if (dischargeRoute.kind === "STANDALONE") {
          setInputText("");
          setIsSending(true);
          const dischargeGen = sessionContextGenerationRef.current;
          const standaloneController = new AbortController();
          const standaloneTimeout = setTimeout(() => standaloneController.abort(), 30000);
          try {
            // Fresh extraction of the pasted text only: no case, no chat history, so nothing from an open patient can mix in.
            const standaloneBody = {
              userInput: dischargeRoute.clinicalText,
              caseId: null,
              caseData: {},
              patientAgeYears: null,
              caseContext: {},
              messages: [],
            };
            const standaloneIdemp = createIdempotentHeaders("scribe_chat_standalone", standaloneBody);
            const res = await authenticatedFetch("/api/scribe-chat", {
              method: "POST",
              headers: { "Content-Type": "application/json", ...standaloneIdemp.headers },
              signal: standaloneController.signal,
              body: JSON.stringify({ ...standaloneBody, requestId: standaloneIdemp.operationId }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
              const alreadyDone = handleAlreadyCompletedOperation("scribe_chat_standalone", res.status, data);
              if (alreadyDone.isAlreadyCompleted) {
                throw new Error(alreadyDone.message);
              }
              if (res.status !== 500 && res.status !== 502 && res.status !== 503 && res.status !== 504) {
                clearClientOperationId("scribe_chat_standalone");
              }
              throw new Error(data?.error || "Request failed");
            }
            clearClientOperationId("scribe_chat_standalone");
            if (sessionContextGenerationRef.current !== dischargeGen) return;
            const rawFields = data.unappliedExtraction || data.updatedCaseSheetFields || data.extractedFields || {};
            const draftFields: any = restoreDayMarkersDeep(applyPastedSheetSections(mergePastedSheetIntoExtraction({ ...rawFields }, dischargeRoute.clinicalText), dischargeRoute.clinicalText), dischargeRoute.clinicalText);
            delete draftFields.clinicianUpdateText;
            delete draftFields.clinicianUpdates;
            await onPreviewDischargeSummary(draftFields, { existingCaseId: null, standalone: true });
          } catch (err: any) {
            console.error("[VoiceScribeChatView] Standalone discharge draft failed:", err);
            postPair(
              `📄 Case sheet pasted (${dischargeRoute.clinicalText.length} characters)`,
              "I couldn't prepare the discharge draft just now. Nothing was saved and no patient record was created. Please try again."
            );
          } finally {
            clearTimeout(standaloneTimeout);
            setIsSending(false);
          }
          return;
        }

        // Existing patient route
        const dischargeRef = resolveMateCaseReference({
          utterance: trimmed,
          cases: activeCensusCases,
          activeCaseId: null,
          physicalCapacity: physicalBedCapacity,
        });
        let dischargeTarget: any = null;
        if (dischargeRef.status === "RESOLVED" && dischargeRef.caseId) {
          dischargeTarget = activeCensusCases.find((c) => c.id === dischargeRef.caseId) || null;
        } else if (dischargeRef.status === "AMBIGUOUS") {
          setInputText("");
          postPair(trimmed, `Bed ${dischargeRef.referenceValue} has two patients. Say "prepare discharge summary for Bed ${dischargeRef.referenceValue}A" or "${dischargeRef.referenceValue}B".`);
          return;
        } else if (dischargeRef.status === "NOT_FOUND" || dischargeRef.status === "INVALID_LOCATION") {
          setInputText("");
          postPair(trimmed, `There is no patient in Bed ${dischargeRef.referenceValue}. Nothing was opened.`);
          return;
        } else if (activeCase) {
          dischargeTarget = activeCase; // draft preview only; the bed is shown below so the wrong chart is obvious
        }
        if (!dischargeTarget) {
          setInputText("");
          postPair(trimmed, 'Which patient is this discharge summary for, doctor? Say "prepare discharge summary for Bed 3A", or paste the complete case sheet with the request.');
          return;
        }
        setInputText("");
        lastReferencedCaseIdRef.current = dischargeTarget.id;
        postPair(
          trimmed,
          `Opening the discharge summary draft for ${dischargeTarget.bedNo ? `Bed ${dischargeTarget.bedNo}` : "this patient"}. Review the diagnosis, treatment given, medications, condition and follow-up. Nothing is finalised until you save it.`
        );
        await onPreviewDischargeSummary({}, { existingCaseId: dischargeTarget.id });
        return;
      }

      const holdForPatient = (updateText: string) => {
        const prev = pendingUnreferencedUpdateRef.current;
        pendingUnreferencedUpdateRef.current = appendHeldUpdate(prev, updateText, sessionContextGenerationRef.current);
        setInputText("");
        const snippet = updateText.length > 140 ? `${updateText.slice(0, 140)}…` : updateText;
        postPair(
          `🕘 Update waiting for a patient: “${snippet}”`,
          `${WHICH_PATIENT_QUESTION} Say the bed, for example "Bed 3A", or say "cancel". Nothing has been saved.`
        );
      };

      if (isHeldUpdateExpired(pendingUnreferencedUpdateRef.current, sessionContextGenerationRef.current)) {
        pendingUnreferencedUpdateRef.current = null;
      }
      const heldUpdate = pendingUnreferencedUpdateRef.current;
      if (heldUpdate) {
        const heldReply = classifyPendingSheetReply(trimmed);
        if (heldReply.kind === "cancel") {
          pendingUnreferencedUpdateRef.current = null;
          setInputText("");
          postPair(trimmed, "Update discarded. Nothing was saved.");
          return;
        }
        if (heldReply.kind === "bed") {
          setInputText("");
          const dest = resolveMateCaseReference({
            utterance: `Bed ${heldReply.bed}`,
            cases: activeCensusCases,
            activeCaseId: null,
            physicalCapacity: physicalBedCapacity,
          });
          const target = dest.status === "RESOLVED" && dest.caseId ? activeCensusCases.find((c) => c.id === dest.caseId) || null : null;
          if (!target) {
            postPair(
              trimmed,
              dest.status === "AMBIGUOUS"
                ? `Bed ${heldReply.bed} has two patients. Say "${heldReply.bed}A" or "${heldReply.bed}B". Your update is still waiting; nothing was saved.`
                : dest.status === "INVALID_LOCATION"
                  ? `Bed ${heldReply.bed} is outside the configured ER capacity. Your update is still waiting; nothing was saved.`
                  : `There is no patient in Bed ${heldReply.bed}. Your update is still waiting. Name an occupied bed, or say "cancel". Nothing was saved.`
            );
            return;
          }
          const sheetConflict = looksLikeFullCaseSheet(heldUpdate.text)
            ? detectSheetIdentityConflict(heldUpdate.text, {
                name: (target as any)?.patient?.name,
                age: (target as any)?.patient?.age,
                gender: (target as any)?.patient?.gender,
              })
            : null;
          if (sheetConflict) {
            postPair(trimmed, `This sheet does not match Bed ${target.bedNo || heldReply.bed} (${sheetConflict}). Nothing was saved. Name the right bed, or say "cancel".`);
            return;
          }
          pendingUnreferencedUpdateRef.current = null;
          lastReferencedCaseIdRef.current = target.id;
          if (target.bedNo) lastReferencedBedRef.current = target.bedNo;
          if (target.displayId) lastReferencedDisplayIdRef.current = target.displayId;
          postPair(trimmed, `Adding the update to Bed ${target.bedNo || heldReply.bed}. It will appear as a preview to apply; nothing is saved until you apply it.`);
          if (target.id === inUseCaseId) {
            await sendToChat(heldUpdate.text, { skipMatePatientResolution: true });
          } else {
            sessionContextGenerationRef.current += 1;
            pendingUtteranceAfterSwitchRef.current = {
              targetCaseId: target.id,
              utterance: heldUpdate.text,
              generation: sessionContextGenerationRef.current,
            };
            onSwitchCase?.(target.id);
          }
          return;
        }
        // Anything else (a question, a read of another patient, an explicit-bed update) leaves the hold in place.
      }

      // ── NEW PATIENT, NO BED SAID: ASK "WHICH BED?" FIRST ──────────────────
      // MATE never guesses the bed of a new patient. The dictation is held (nothing saved) until the doctor
      // gives a bed, or says "any bed". Dictation that names a bed or case never comes here.
      {
        const heldBed = pendingPastedSheetRef.current;
        if (heldBed?.kind === "dictation" && classifyWhichBedReply(trimmed).kind === "other") {
          const added = appendHeldUpdate(
            { text: heldBed.text, generation: heldBed.generation, createdAt: heldBed.createdAt },
            trimmed,
            heldBed.generation
          );
          pendingPastedSheetRef.current = { ...heldBed, text: added.text };
          setInputText("");
          postPair(trimmed, `Noted. ${WHICH_BED_QUESTION}`);
          return;
        }
        if (
          !heldBed &&
          onEnsureDraftCase &&
          !looksLikeFullCaseSheet(trimmed) &&
          shouldAskWhichBed({
            text: trimmed,
            clinicalWrite: clinicalWriteTurn,
            openCase: activeCase ? { age: (activeCase as any)?.patient?.age, gender: (activeCase as any)?.patient?.gender } : null,
            hasRecentCase: Boolean(recentCase),
            hasBedRef: Boolean(extractMateBedReference(trimmed)),
          })
        ) {
          pendingPastedSheetRef.current = {
            text: trimmed,
            generation: sessionContextGenerationRef.current,
            createdAt: Date.now(),
            kind: "dictation",
          };
          setInputText("");
          const snippet = trimmed.length > 140 ? `${trimmed.slice(0, 140)}…` : trimmed;
          postPair(`🕘 New patient waiting for a bed: “${snippet}”`, WHICH_BED_QUESTION);
          return;
        }
      }

      if (
        shouldAskWhichPatient({
          clinicalWrite: clinicalWriteTurn,
          text: trimmed,
          explicitNewCase: detectExplicitNewCaseIntent(trimmed),
          hasContextCase: Boolean(activeCase || recentCase),
          focusAuthorized,
          pasteFlow: shouldHoldPastedSheet({
            text: trimmed,
            hasOpenPatient: Boolean(activeCaseId && activeCensusCases.some((c) => c.id === activeCaseId)),
          }),
        })
      ) {
        holdForPatient(trimmed);
        return;
      }

      // ── PART 1: DETERMINISTIC FAST PATH ─────────────────────────
      // A held case sheet is waiting on a bed reply: that reply must not be consumed by the fast path.
      const fastPathResult = pendingPastedSheetRef.current ? null : tryDeterministicFastPath({
        utterance: trimmed,
        activeCase,
        recentCase,
        censusCases: activeCensusCases,
        physicalCapacity: physicalBedCapacity,
      });

      if (fastPathResult && fastPathResult.handled) {
        setInputText("");
        if (fastPathResult.listedCaseIds && fastPathResult.listedCaseIds.length > 0) {
          lastPresentedCaseIdsRef.current = fastPathResult.listedCaseIds;
        }
        if (fastPathResult.targetCaseId) {
          lastReferencedCaseIdRef.current = fastPathResult.targetCaseId;
          const tCase = activeCensusCases.find(c => c.id === fastPathResult.targetCaseId);
          if (tCase?.bedNo) lastReferencedBedRef.current = tCase.bedNo;
          if (tCase?.displayId) lastReferencedDisplayIdRef.current = tCase.displayId;
        }

        const userMsg: Message = {
          id: `u-${Date.now()}`,
          sender: "user",
          text: trimmed,
          timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          mode: currentMode,
        };
        const aiMsg: Message = {
          id: `ai-${Date.now()}`,
          sender: "ai",
          text: fastPathResult.replyText || "Done.",
          timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          mode: "discuss",
          badge: fastPathResult.action === "SOCIAL" ? "mate" : "command",
        };
        setMessages(prev => [...prev, userMsg, aiMsg]);
        persistMessage(userMsg);
        persistMessage(aiMsg);
        if (fastPathResult.action === "CRITICAL_LIST") speakMate(fastPathResult.replyText || "");

        if (fastPathResult.action === "NAVIGATE_TAB" && fastPathResult.targetTab) {
          onNavigateToTab?.(fastPathResult.targetTab);
        } else if (fastPathResult.action === "OPEN_CASE" && fastPathResult.targetCaseId) {
          // "Open Bed 3A" is a deliberate open by name: that case becomes the Patient Focus.
          focusCaseIdRef.current = fastPathResult.targetCaseId;
          if (fastPathResult.targetCaseId !== activeCaseId) {
            onSwitchCase?.(fastPathResult.targetCaseId);
          }
          onOpenCaseSheet?.(fastPathResult.targetCaseId);
        } else if (fastPathResult.action === "OPEN_SECTION" && fastPathResult.targetCaseId && fastPathResult.targetSection) {
          if (fastPathResult.targetCaseId !== activeCaseId) {
            onSwitchCase?.(fastPathResult.targetCaseId);
          }
          onOpenCaseSection?.(fastPathResult.targetCaseId, fastPathResult.targetSection);
        }

        return;
      }

      const startNewCaseInBed = async (assignedBed: string, bedRef: string, announceOnly: boolean = false, replayText: string = trimmed): Promise<boolean> => {
        if (!onEnsureDraftCase) return false;
        setInputText("");
        setIsSending(true);
        try {
          const user = auth.currentUser;
          if (!user) throw new Error("Not authenticated");
          const workspace = await resolveWorkspaceForUser(user.uid);
          const newSessionId = await createScribeSession({
            ownerUid: user.uid,
            workspaceType: workspace.workspaceType,
            hospitalId: workspace.hospitalId,
            mode: "case",
          });
          const newCaseId = await onEnsureDraftCase(newSessionId, { bedNo: assignedBed, forceNew: true });
          sessionContextGenerationRef.current += 1;
          const currentGen = sessionContextGenerationRef.current;
          // Tell the doctor when the new patient shares a bed with an existing one.
          const familyBase = String(bedRef).replace(/[AB]$/i, "");
          const familyOccupant = activeCensusCases.find((c) => {
            const nb = normalizeMateBedId(c.bedNo);
            return nb === familyBase || nb === `${familyBase}A` || nb === `${familyBase}B`;
          });
          const familyNotice = familyOccupant
            ? `Bed ${familyBase} already has ${familyOccupant.patient?.name || "a patient"} (${normalizeMateBedId(familyOccupant.bedNo) === familyBase ? `${familyBase}A` : normalizeMateBedId(familyOccupant.bedNo)}). I've placed this new patient in ${assignedBed}.`
            : undefined;
          // MATE just started this patient for the doctor ("Bed 5A is ready. Dictate…"): it is the Patient Focus.
          focusCaseIdRef.current = newCaseId;
          pendingNewPatientHandoffRef.current = {
            targetCaseId: newCaseId,
            targetBed: assignedBed,
            utterance: replayText,
            generation: currentGen,
            notice: familyNotice,
            announceOnly,
          };
          setActiveSessionId(newSessionId);
          onSessionIdChange?.(newSessionId);
          onSwitchCase?.(newCaseId);
          return true;
        } catch (err: any) {
          console.error("[VoiceScribeChatView] Failed to ensure draft case for new patient:", err);
          const isWsError = err instanceof WorkspaceResolutionError || err?.isWorkspaceResolutionError || err?.name === "WorkspaceResolutionError";
          if (isWsError) {
            setSessionAttachError("Unable to verify your workspace right now. Please retry. No clinical data has been saved.");
          } else {
            const errMsg: Message = {
              id: `err-${Date.now()}`,
              sender: "ai",
              text: `⚠️ Could not establish new case for Bed ${assignedBed}: ${err?.message || "Storage error"}`,
              timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            };
            setMessages(prev => [...prev, errMsg]);
          }
          return false;
        } finally {
          setIsSending(false);
        }
      };

      const heldSheet = pendingPastedSheetRef.current;
      if (heldSheet) {
        const reply = classifyWhichBedReply(trimmed);
        const heldIsSheet = heldSheet.kind !== "dictation";
        if (reply.kind === "cancel") {
          pendingPastedSheetRef.current = null;
          setInputText("");
          postPair(trimmed, heldIsSheet ? "Case sheet discarded. Nothing was added or changed." : "Dictation discarded. Nothing was saved.");
          return;
        } else if (reply.kind === "bed" || reply.kind === "any") {
          setInputText("");
          const chosenBed = reply.kind === "bed" ? reply.bed : pickNextFreeBed(activeCensusCases, physicalBedCapacity);
          if (!chosenBed) {
            postPair(trimmed, `Every bed is occupied. Give a bed, or say "cancel". Your ${heldIsSheet ? "case sheet" : "dictation"} is still held. Nothing was saved.`);
            return;
          }
          const dest = resolveMateCaseReference({
            utterance: `Bed ${chosenBed}`,
            cases: activeCensusCases,
            activeCaseId: null,
            physicalCapacity: physicalBedCapacity,
            newCaseIntent: true,
          });
          if (dest.status !== "NOT_FOUND") {
            postPair(
              trimmed,
              dest.status === "INVALID_LOCATION"
                ? `Bed ${chosenBed} is outside the configured ER capacity (${physicalBedCapacity || 30} beds). Your ${heldIsSheet ? "case sheet" : "dictation"} is still held. Give a valid bed, or say "cancel".`
                : `Bed ${chosenBed} has no free slot. Your ${heldIsSheet ? "case sheet" : "dictation"} is still held. Give a vacant bed, or say "cancel".`
            );
            return;
          }
          if (!onEnsureDraftCase) {
            postPair(trimmed, heldIsSheet ? "Case creation is unavailable right now. The case sheet was not applied." : "Case creation is unavailable right now. Nothing was saved.");
            return;
          }
          if (reply.kind === "any") {
            const pickedText = bedPickedNotice(chosenBed, heldIsSheet);
            postPair(trimmed, pickedText, { bedNotice: true });
            speakMate(pickedText);
          } else {
            postPair(trimmed, `Starting the case in Bed ${dest.referenceValue || chosenBed}…`);
          }
          lastReferencedBedRef.current = chosenBed;
          // Release the sheet to the case-and-replay handoff; if the case could not be created it stays held.
          pendingPastedSheetRef.current = null;
          const started = await startNewCaseInBed(dest.referenceValue || chosenBed, chosenBed, false, heldSheet.text);
          if (!started) pendingPastedSheetRef.current = heldSheet;
          return;
        }
      }

      if (shouldHoldPastedSheet({ text: trimmed, hasOpenPatient: Boolean(activeCaseId && activeCensusCases.some((c) => c.id === activeCaseId)) })) {
        // MATE asks which bed first; it never guesses. "any bed" lets MATE pick the lowest free one.
        pendingPastedSheetRef.current = {
          text: trimmed,
          generation: sessionContextGenerationRef.current,
          createdAt: Date.now(),
          kind: "sheet",
        };
        setInputText("");
        postPair(
          `📄 Case sheet pasted (${trimmed.length} characters)`,
          "Got the case sheet. Which bed is this patient in? Reply \"Bed 9\" or \"9A\", or say \"any bed\" and I will pick the next free one. Nothing has been applied yet."
        );
        return;
      }

      // Check for explicit new-patient intake
      const bedRef = extractMateBedReference(trimmed);
      const explicitNewCaseIntent = detectExplicitNewCaseIntent(trimmed);

      if (bedRef && explicitNewCaseIntent) {
        lastReferencedBedRef.current = bedRef;
        const resolution = resolveMateCaseReference({
          utterance: trimmed,
          cases: activeCensusCases,
          activeCaseId,
          physicalCapacity: physicalBedCapacity,
          newCaseIntent: true,
        });

        if (resolution.status === "INVALID_LOCATION") {
          setInputText("");
          const userMsg: Message = {
            id: `u-${Date.now()}`,
            sender: "user",
            text: trimmed,
            timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            mode: currentMode,
          };
          const aiMsg: Message = {
            id: `ai-${Date.now()}`,
            sender: "ai",
            text: `⚠️ Bed ${resolution.referenceValue} is outside the configured ER capacity (${physicalBedCapacity || 30} beds).`,
            timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            mode: "discuss",
            badge: "command",
          };
          setMessages(prev => [...prev, userMsg, aiMsg]);
          persistMessage(userMsg);
          persistMessage(aiMsg);
          return;
        }

        if (resolution.status === "AMBIGUOUS") {
          setInputText("");
          const userMsg: Message = {
            id: `u-${Date.now()}`,
            sender: "user",
            text: trimmed,
            timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            mode: currentMode,
          };
          const aiMsg: Message = {
            id: `ai-${Date.now()}`,
            sender: "ai",
            text: `⚠️ Both Bed ${resolution.referenceValue}A and Bed ${resolution.referenceValue}B are currently occupied. Cannot assign a new patient to Bed ${resolution.referenceValue}.`,
            timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            mode: "discuss",
            badge: "command",
          };
          setMessages(prev => [...prev, userMsg, aiMsg]);
          persistMessage(userMsg);
          persistMessage(aiMsg);
          return;
        }

        if (resolution.status === "RESOLVED") {
          setInputText("");
          const userMsg: Message = {
            id: `u-${Date.now()}`,
            sender: "user",
            text: trimmed,
            timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            mode: currentMode,
          };
          const existingOccupant = activeCensusCases.find(c => c.id === resolution.caseId);
          const aiMsg: Message = {
            id: `ai-${Date.now()}`,
            sender: "ai",
            text: `⚠️ Bed ${resolution.referenceValue} is already occupied by ${existingOccupant?.patient?.name || 'an active patient'}. Please specify a vacant bed or discharge the current occupant first.`,
            timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            mode: "discuss",
            badge: "command",
          };
          setMessages(prev => [...prev, userMsg, aiMsg]);
          persistMessage(userMsg);
          persistMessage(aiMsg);
          return;
        }

        if (resolution.status === "NOT_FOUND" && onEnsureDraftCase) {
          await startNewCaseInBed(resolution.referenceValue || bedRef, bedRef);
          return;
        }
      }

      // A pasted sheet that belongs to a DIFFERENT patient must not be merged into the open chart.
      if (activeCase && looksLikeFullCaseSheet(trimmed)) {
        const conflict = detectSheetIdentityConflict(trimmed, {
          name: (activeCase as any)?.patient?.name,
          age: (activeCase as any)?.patient?.age,
          gender: (activeCase as any)?.patient?.gender,
        });
        if (conflict) {
          setInputText("");
          const stamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
          const conflictUser: Message = { id: `u-${Date.now()}`, sender: "user", text: trimmed, timestamp: stamp, mode: "dictation" };
          const conflictAi: Message = {
            id: `ai-${Date.now()}`,
            sender: "ai",
            text: `This sheet does not match the open patient (${conflict}). Nothing was added or changed. To add it as a new patient say "new patient bed N", or open the right patient first.`,
            timestamp: stamp,
            mode: "discuss",
            badge: "command",
          };
          setMessages(prev => [...prev, conflictUser, conflictAi]);
          persistMessage(conflictUser);
          persistMessage(conflictAi);
          return;
        }
      }

      // "I have a patient in bed 9" (no clinical content yet): if bed 9 is vacant, open the case
      // there now and wait for the dictation / pasted sheet. Decided locally, not by the model.
      if (
        bedRef &&
        !explicitNewCaseIntent &&
        onEnsureDraftCase &&
        detectPatientAnnouncement(trimmed) &&
        !planMateConversation(trimmed).mayContainClinicalUpdate
      ) {
        const announceCheck = resolveMateCaseReference({
          utterance: trimmed,
          cases: activeCensusCases,
          activeCaseId,
          physicalCapacity: physicalBedCapacity,
        });
        if (announceCheck.status === "NOT_FOUND") {
          lastReferencedBedRef.current = bedRef;
          await startNewCaseInBed(bedRef, bedRef, true);
          return;
        }
      }

      // ── PART 2: SERVER INTERPRETATION & TASK VALIDATION ───────────
      const censusSummary = computeCensusOrientation(activeCensusCases);
      setIsSending(true);
      // A pasted case sheet / long note is clinical content, not a command: skip the interpreter
      // (two slow model calls that can only misroute it) and go straight to extraction.
      const skipInterpreter = isLongClinicalPaste(trimmed, planMateConversation(trimmed).mayContainClinicalUpdate);
      const serverInterp: import("../mate/mateInterpreterClient").InterpretWithServerResult = skipInterpreter
        ? { success: false, data: { conversationalReply: "", tasks: [], needsClarification: false, confidence: "LOW" as const } }
        : await interpretWithServer({
        utterance: trimmed,
        inUseCaseId: inUseCaseId || null,
        focusCaseId: focusCaseIdRef.current || null,
        caseWorkspaceId: typeof (activeCase as any)?.hospitalId === "string" ? (activeCase as any).hospitalId : null,
        expectedCaseRevision: (activeCase as any)?.revision ?? null,
        expectedUpdatedAt: typeof (activeCase as any)?.updatedAt === "string" ? (activeCase as any).updatedAt : null,
        isNewDraft: Boolean(!inUseCaseId || /^draft-/i.test(String(inUseCaseId))),
        contextGeneration: sessionContextGenerationRef.current,
        conversationId: activeSessionId || "mate-conv",
        censusCases: activeCensusCases.map((c) => ({
          id: c.id,
          bedNo: c.bedNo || null,
          displayId: c.displayId || null,
          patient: c.patient ? { bedNumber: (c.patient as any).bedNumber || c.bedNo || null } : undefined,
        })),
        conversationContext: {
          lastReferencedBed: lastReferencedBedRef.current,
          lastReferencedDisplayId: lastReferencedDisplayIdRef.current,
          hasActivePatient: Boolean(activeCase),
          lastPresentedCount: lastPresentedCaseIdsRef.current.length,
          currentPatient: activeCase
            ? { bed: activeCase.bedNo || null, displayId: activeCase.displayId || null, status: activeCase.status || null }
            : null,
          recentTurns: messages
            .filter((m) => typeof m.text === "string" && m.text.trim())
            .slice(-6)
            .map((m) => ({ role: m.sender === "user" ? ("doctor" as const) : ("mate" as const), text: m.text.slice(0, 300) })),
        },
        runtimeContext: {
          activeTopLevelTab: "dashboard",
          activeSurface: isSidecar ? "sidecar" : "full",
          hasActiveCase: Boolean(activeCase),
        },
        censusSummary: {
          totalActive: censusSummary.activePatientCount,
          occupiedBeds: censusSummary.occupiedBeds,
          triageCounts: censusSummary.triageCounts,
          incompleteCount: censusSummary.incompleteCount,
          unassignedCount: censusSummary.unassignedCount,
        },
      });
      setIsSending(false);

      if (serverInterp.isAuthError) {
        setInputText("");
        const userMsg: Message = {
          id: `u-${Date.now()}`,
          sender: "user",
          text: trimmed,
          timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          mode: currentMode,
        };
        const aiMsg: Message = {
          id: `ai-${Date.now()}`,
          sender: "ai",
          text: serverInterp.data?.conversationalReply || "Your session needs to be refreshed. Please sign in again.",
          timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          mode: "discuss",
          badge: "command",
        };
        setMessages(prev => [...prev, userMsg, aiMsg]);
        persistMessage(userMsg);
        persistMessage(aiMsg);
        return;
      }

      if (serverInterp.isPolicyBlocked || serverInterp.isStaleContext) {
        setInputText("");
        if (serverInterp.mateContract?.heldUpdate?.text) {
          pendingUnreferencedUpdateRef.current = appendHeldUpdate(
            pendingUnreferencedUpdateRef.current,
            serverInterp.mateContract.heldUpdate.text,
            sessionContextGenerationRef.current
          );
        }
        const blockedReply =
          serverInterp.data?.conversationalReply ||
          serverInterp.errorMessage ||
          (serverInterp.isStaleContext
            ? "This patient chart changed on another screen. Please refresh before applying changes."
            : "This action is not permitted in your active workspace.");
        postPair(trimmed, blockedReply);
        return;
      }

      if (serverInterp.success && serverInterp.data) {
        const interp = serverInterp.data;
        const mateContract = serverInterp.mateContract || null;

        // Server-authoritative MATE contract enforcement (Stage 0 hold, disambiguation, confirmation)
        if (mateContract && mateContract.writeAuthorization?.authorized === false) {
          if (mateContract.heldUpdate?.text) {
            holdForPatient(mateContract.heldUpdate.text);
          } else {
            setInputText("");
            postPair(
              trimmed,
              mateContract.writeAuthorization.clarificationQuestion ||
                interp.clarificationQuestion ||
                WHICH_PATIENT_QUESTION
            );
          }
          return;
        }

        // A. Explicit Clarification needed
        // Never hold clinical dictation hostage to a "which bed?" question: identity ambiguity
        // is resolved deterministically below, and a dictation with no bed starts an unassigned case.
        const dictationNotQuestion = planMateConversation(trimmed).mayContainClinicalUpdate && !/\?\s*$/.test(trimmed);
        if (interp.needsClarification && interp.clarificationQuestion && !dictationNotQuestion) {
          setInputText("");
          const userMsg: Message = {
            id: `u-${Date.now()}`,
            sender: "user",
            text: trimmed,
            timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            mode: currentMode,
          };
          const aiMsg: Message = {
            id: `ai-${Date.now()}`,
            sender: "ai",
            text: interp.clarificationQuestion,
            timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            mode: "discuss",
            badge: "command",
          };
          setMessages(prev => [...prev, userMsg, aiMsg]);
          persistMessage(userMsg);
          persistMessage(aiMsg);
          return;
        }

        // B. Patient Reference Disambiguation
        const resolveRef = (reference: typeof interp.patientReference) => resolveInterpretedPatient({
          reference,
          activeCase,
          recentCase,
          censusCases: activeCensusCases,
          lastPresentedCaseIds: lastPresentedCaseIdsRef.current,
          physicalCapacity: physicalBedCapacity,
       
          allowImplicitFallback: focusAuthorized || !clinicalWriteTurn,
        });
        // Trust a bed / case number from the model only if the doctor actually said it.
        const groundedRef = groundPatientReference(interp.patientReference, trimmed);
        let patientResolution = resolveRef(groundedRef);

        // A short number that is not a case no. ("patient number 11") is the bed number.
        // If that bed is occupied the dictation goes to that patient as usual.
        const unmatchedBed = patientResolution.status === "NOT_FOUND"
          ? bedFromUnmatchedReference(groundedRef)
          : null;
        if (unmatchedBed && groundedRef?.type === "DISPLAY_ID") {
          patientResolution = resolveRef({ type: "BED", value: unmatchedBed });
        }

        // Vacant bed + clinical dictation (or an explicit "new patient") = start that patient here.
        // Occupied beds never reach this point; questions and "summarise bed 9" still stop below.
        if (
          patientResolution.status === "NOT_FOUND" &&
          unmatchedBed &&
          onEnsureDraftCase &&
          shouldStartCaseForVacantBed({
            utterance: trimmed,
            mayContainClinicalUpdate: planMateConversation(trimmed).mayContainClinicalUpdate,
          })
        ) {
          const vacantCheck = resolveMateCaseReference({
            utterance: `Bed ${unmatchedBed}`,
            cases: activeCensusCases,
            activeCaseId,
            physicalCapacity: physicalBedCapacity,
          });
          if (vacantCheck.status === "NOT_FOUND") {
            lastReferencedBedRef.current = unmatchedBed;
            await startNewCaseInBed(unmatchedBed, unmatchedBed);
            return;
          }
        }

        if (patientResolution.status === "AMBIGUOUS") {
          setInputText("");
          const userMsg: Message = {
            id: `u-${Date.now()}`,
            sender: "user",
            text: trimmed,
            timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            mode: currentMode,
          };
          const aiMsg: Message = {
            id: `ai-${Date.now()}`,
            sender: "ai",
            text: patientResolution.clarificationMessage || "Multiple patients match your query. Please specify the bed number.",
            timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            mode: "discuss",
            badge: "command",
          };
          setMessages(prev => [...prev, userMsg, aiMsg]);
          persistMessage(userMsg);
          persistMessage(aiMsg);
          return;
        }

        // Explicit reference (bed / case no. / list index) that matches nothing:
        // stop here. Never fall back to the open patient, or "summarise bed 9"
        // would describe someone else and clinical facts could be aimed at the wrong chart.
        if (patientResolution.status === "NOT_FOUND") {
          setInputText("");
          const userMsg: Message = {
            id: `u-${Date.now()}`,
            sender: "user",
            text: trimmed,
            timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            mode: currentMode,
          };
          const aiMsg: Message = {
            id: `ai-${Date.now()}`,
            sender: "ai",
            text: `${patientResolution.clarificationMessage || "I couldn't find that patient."} Nothing was changed. To start a case say "new patient bed N ...".`,
            timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            mode: "discuss",
            badge: "command",
          };
          setMessages(prev => [...prev, userMsg, aiMsg]);
          persistMessage(userMsg);
          persistMessage(aiMsg);
          return;
        }

        let interpTargetCaseId = patientResolution.caseId;
        let interpTargetCase = patientResolution.matchedCase;

        if (interpTargetCaseId) {
          lastReferencedCaseIdRef.current = interpTargetCaseId;
          if (interpTargetCase?.bedNo) lastReferencedBedRef.current = interpTargetCase.bedNo;
          if (interpTargetCase?.displayId) lastReferencedDisplayIdRef.current = interpTargetCase.displayId;
        }

        // C. Different Existing Patient Switch Safety Guard
        if (interpTargetCaseId && interpTargetCaseId !== activeCaseId) {
          sessionContextGenerationRef.current += 1;
          const currentGen = sessionContextGenerationRef.current;
          pendingUtteranceAfterSwitchRef.current = {
            targetCaseId: interpTargetCaseId,
            utterance: trimmed,
            generation: currentGen,
          };
          onSwitchCase?.(interpTargetCaseId);
          setInputText("");
          return;
        }

        // D. Task Validation
        const validatedTasks = (interp.tasks || []).map(planned => validateAndBuildMateTask({
          plannedTask: planned,
          actorUid: auth.currentUser?.uid || "clinician",
          hospitalId: null,
          conversationId: activeSessionId || "conv-default",
          deterministicCaseId: interpTargetCaseId || activeCaseId,
          deterministicBedNo: interpTargetCase?.bedNo || activeCase?.bedNo || null,
          scribeSessionId: activeSessionId,
          contextGeneration: sessionContextGenerationRef.current,
          sourceUtterance: trimmed,
        })).filter(env => env.isValid && env.mateTask);

        const hasClinicalDoc = validatedTasks.some(t => t.mateTask?.capability === "case.document");

        // Stage 0 safety net: the interpreter decided this is a clinical write but the doctor named no patient.
        if (hasClinicalDoc && !focusAuthorized && isImplicitPatientReference(groundedRef)) {
          holdForPatient(trimmed);
          return;
        }
        if (hasClinicalDoc && mateContract && mateContract.writeAuthorization?.authorized === false) {
          holdForPatient(mateContract.heldUpdate?.text || trimmed);
          return;
        }
        const navTask = validatedTasks.find(t => t.mateTask?.capability === "case.navigate" && t.sanitizedPlannedTask?.section);
        const appNavTask = validatedTasks.find(t => t.mateTask?.capability === "case.navigate" && t.sanitizedPlannedTask?.targetTab);
        const openCaseTask = validatedTasks.find(t => t.mateTask?.capability === "case.open");
        const explainTask = validatedTasks.find(t => t.mateTask?.capability === "case.rounds.review");
        const reminderTask = validatedTasks.find(t => t.mateTask?.capability === "reminder.create");
        const summaryTask = validatedTasks.find(t => t.mateTask?.capability === "case.summary");
        const completenessTask = validatedTasks.find(t => t.sanitizedPlannedTask?.type === "CASE_COMPLETENESS");
        const dischargeTask = validatedTasks.find(t => t.sanitizedPlannedTask?.type === "DISCHARGE_PENDING");

        if (hasClinicalDoc) {
          if (navTask?.sanitizedPlannedTask?.section) {
            onOpenCaseSection?.(interpTargetCaseId || activeCaseId!, navTask.sanitizedPlannedTask.section);
          }
          if (appNavTask?.sanitizedPlannedTask?.targetTab) {
            onNavigateToTab?.(appNavTask.sanitizedPlannedTask.targetTab);
          }
          // Clinical facts present: proceed into Scribe extraction pipeline below
        } else if (reminderTask) {
          setInputText("");
          const userMsg: Message = {
            id: `u-${Date.now()}`,
            sender: "user",
            text: trimmed,
            timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            mode: currentMode,
          };
          const bedLabel = interpTargetCase?.bedNo ? `Bed ${interpTargetCase.bedNo}` : (interpTargetCase?.displayId || "this patient");
          const minutes = reminderTask.sanitizedPlannedTask?.reminderMinutes || 10;
          const aiMsg: Message = {
            id: `ai-${Date.now()}`,
            sender: "ai",
            text: `I understand the reminder request for ${bedLabel} (${minutes} mins), but scheduled persistent notifications are not enabled yet.`,
            timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            mode: "discuss",
            badge: "command",
          };
          setMessages(prev => [...prev, userMsg, aiMsg]);
          persistMessage(userMsg);
          persistMessage(aiMsg);
          return;
        } else if (explainTask) {
          await runRoundsLens("full-debrief", trimmed);
          return;
        } else if (completenessTask) {
          const cToReview = interpTargetCase || activeCase;
          if (cToReview) {
            setInputText("");
            const userMsg: Message = {
              id: `u-${Date.now()}`,
              sender: "user",
              text: trimmed,
              timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
              mode: currentMode,
            };
            const replyText = formatCaseCompletenessReply(cToReview);
            const aiMsg: Message = {
              id: `ai-${Date.now()}`,
              sender: "ai",
              text: replyText,
              timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
              mode: "discuss",
              badge: "command",
            };
            setMessages(prev => [...prev, userMsg, aiMsg]);
            persistMessage(userMsg);
            persistMessage(aiMsg);
            return;
          }
        } else if (dischargeTask) {
          const cToReview = interpTargetCase || activeCase;
          if (cToReview) {
            setInputText("");
            const userMsg: Message = {
              id: `u-${Date.now()}`,
              sender: "user",
              text: trimmed,
              timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
              mode: currentMode,
            };
            const report = checkDischargeCompleteness(cToReview);
            const replyText = formatDischargePendingReply(cToReview, report);
            const aiMsg: Message = {
              id: `ai-${Date.now()}`,
              sender: "ai",
              text: replyText,
              timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
              mode: "discuss",
              badge: "command",
            };
            setMessages(prev => [...prev, userMsg, aiMsg]);
            persistMessage(userMsg);
            persistMessage(aiMsg);
            return;
          }
        } else if (summaryTask) {
          const cToSummarize = interpTargetCase || activeCase;
          if (cToSummarize) {
            setInputText("");
            const userMsg: Message = {
              id: `u-${Date.now()}`,
              sender: "user",
              text: trimmed,
              timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
              mode: currentMode,
            };
            const p = cToSummarize.patient;
            const v = cToSummarize.vitals;
            const complaint = p?.presentingComplaint || "Under Evaluation";
            const vitalsStr = [
              v?.hr ? `HR ${v.hr} bpm` : null,
              v?.bp ? `BP ${v.bp}` : null,
              v?.spo2 ? `SpO2 ${v.spo2}%` : null,
              v?.rr ? `RR ${v.rr}` : null,
              v?.temp ? `Temp ${v.temp}°C` : null,
              v?.gcs ? `GCS ${v.gcs}` : null,
            ].filter(Boolean).join(", ") || "Vitals not recorded";
            const dx = cToSummarize.dischargeInfo?.primaryDiagnosis || cToSummarize.provisionalPrimaryDiagnosis || "Under evaluation";

            const summaryText = `📋 **Bed ${cToSummarize.bedNo || '—'} Case Summary**\n` +
              `• **Patient:** ${p?.name || 'Unknown'}, ${p?.age !== null && p?.age !== undefined ? p.age + 'y/' : ''}${p?.gender || '—'}\n` +
              `• **Presenting Complaint:** ${complaint}\n` +
              `• **Arrival Vitals:** ${vitalsStr}\n` +
              `• **Working Diagnosis:** ${dx}\n` +
              `• **Current Status:** ${cToSummarize.status || 'Active'}`;

            const aiMsg: Message = {
              id: `ai-${Date.now()}`,
              sender: "ai",
              text: summaryText,
              timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
              mode: "discuss",
              badge: "command",
            };
            setMessages(prev => [...prev, userMsg, aiMsg]);
            persistMessage(userMsg);
            persistMessage(aiMsg);
            return;
          }
        } else if (openCaseTask || navTask || appNavTask) {
          setInputText("");
          if (appNavTask?.sanitizedPlannedTask?.targetTab) {
            onNavigateToTab?.(appNavTask.sanitizedPlannedTask.targetTab);
          }
          if (openCaseTask && (interpTargetCaseId || activeCaseId)) {
            onOpenCaseSheet?.(interpTargetCaseId || activeCaseId!);
          }
          if (navTask?.sanitizedPlannedTask?.section && (interpTargetCaseId || activeCaseId)) {
            onOpenCaseSection?.(interpTargetCaseId || activeCaseId!, navTask.sanitizedPlannedTask.section);
          }
          const userMsg: Message = {
            id: `u-${Date.now()}`,
            sender: "user",
            text: trimmed,
            timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            mode: currentMode,
          };
          const replyText = interp.conversationalReply || "Done.";
          const aiMsg: Message = {
            id: `ai-${Date.now()}`,
            sender: "ai",
            text: replyText,
            timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            mode: "discuss",
            badge: "command",
          };
          setMessages(prev => [...prev, userMsg, aiMsg]);
          persistMessage(userMsg);
          persistMessage(aiMsg);
          return;
        } else if (validatedTasks.length === 0 && interp.confidence !== "LOW" && interp.conversationalReply && !dictationNotQuestion) {
          setInputText("");
          const userMsg: Message = {
            id: `u-${Date.now()}`,
            sender: "user",
            text: trimmed,
            timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            mode: currentMode,
          };
          const aiMsg: Message = {
            id: `ai-${Date.now()}`,
            sender: "ai",
            text: interp.conversationalReply,
            timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            mode: "discuss",
            badge: "mate",
          };
          setMessages(prev => [...prev, userMsg, aiMsg]);
          persistMessage(userMsg);
          persistMessage(aiMsg);
          return;
        }
      }
    }
    // ── END OF MATE CONTROLLER ──────────────────────────────────────

    const turnMode: ChatMode = isDiscussionOnly ? "discuss" : detectMateTurnMode(trimmed);

    // ── FALLTHROUGH SAFETY GUARD ────────────────────────────────────
    // Reached only when the MATE interpreter did not handle the turn (failed, timed out,
    // or returned nothing). With no active patient, a dictation that names an EXISTING
    // occupied bed must never fall into new-case creation (duplicate / wrong-patient risk).
    if (
      !isDiscussionOnly &&
      !options?.skipMatePatientResolution &&
      turnMode === "dictation" &&
      allCases &&
      !(activeCaseId || activeCaseIdRef.current) &&
      !detectExplicitNewCaseIntent(trimmed) &&
      extractMateBedReference(trimmed)
    ) {
      const activeCensusCases = allCases.filter((c) => !(c as any).archivedAt);
      const guardResolution = resolveMateCaseReference({
        utterance: trimmed,
        cases: activeCensusCases,
        activeCaseId: null,
        physicalCapacity: physicalBedCapacity,
      });
      if (guardResolution.status === "RESOLVED" || guardResolution.status === "AMBIGUOUS") {
        setInputText("");
        const occupant = guardResolution.caseId
          ? activeCensusCases.find((c) => c.id === guardResolution.caseId)
          : null;
        const guardUserMsg: Message = {
          id: `u-${Date.now()}`,
          sender: "user",
          text: trimmed,
          timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          mode: "dictation",
        };
        const guardAiMsg: Message = {
          id: `ai-${Date.now()}`,
          sender: "ai",
          text: guardResolution.status === "RESOLVED"
            ? `Bed ${guardResolution.referenceValue} is ${occupant?.patient?.name || "an active patient"}. I couldn't process that just now, so nothing was saved. Say "open bed ${guardResolution.referenceValue}" and repeat it.`
            : `More than one patient matches bed ${guardResolution.referenceValue}. Nothing was saved. Say the slot (for example "${guardResolution.referenceValue}A") and repeat it.`,
          timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          mode: "discuss",
        };
        setMessages((prev) => [...prev, guardUserMsg, guardAiMsg]);
        persistMessage(guardUserMsg);
        persistMessage(guardAiMsg);
        return;
      }
    }

    setInputText("");
    setIsSending(true);

    if (turnMode !== currentMode) setCurrentMode(turnMode);

    const userMsg: Message = {
      id: `u-${Date.now()}`,
      sender: "user",
      text: trimmed,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      mode: turnMode,
    };

    setMessages((prev) => [...prev, userMsg]);
    persistMessage({
      id: userMsg.id,
      role: "user",
      type: "text",
      content: trimmed,
      timestamp: new Date().toISOString(),
    });

    try {
      if (turnMode === "discuss") {
        // ── DISCUSS MODE — Claude Sonnet only, read-only, via /api/case-discussion.
        // Bounded client request lifecycle with 75s timeout via AbortController (server allows up to ~70s).
        // suggestedUpdate is deliberately ignored — discuss-mode conversations
        // never write to the real case sheet, regardless of what the model proposes.
        const discussController = new AbortController();
        const discussTimeoutId = setTimeout(() => discussController.abort(), 75000);
        let res: Response;
        try {
          res = await authenticatedFetch("/api/case-discussion", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: discussController.signal,
            body: JSON.stringify({
              message: trimmed,
              contextType: isDiscussionOnly ? "general" : "case",
              contextData: isDiscussionOnly ? {} : (caseData || {}),
              caseData: isDiscussionOnly ? {} : (caseData || {}),
               messages: [...messages, userMsg].slice(-14).map((m) => ({
                sender: m.sender === "user" ? "user" : "ai",
                text: String(m.text || "").slice(0, 1500),
              })),
            }),
          });
        } finally {
          clearTimeout(discussTimeoutId);
        }

        const data = await res.json().catch(() => ({}));
        if (sessionContextGenerationRef.current !== requestGeneration) {
          console.warn("[VoiceScribeChatView] Stale discuss response dropped due to generation mismatch.");
          return;
        }

        const replyText = data.response || data.reply || (res.ok ? "I've reviewed the case, but couldn't form a clear answer just now." : "I couldn't complete that response right now. Please try again.");
        const aiMsg: Message = {
          id: `ai-${Date.now()}`,
          sender: "ai",
          text: replyText,
          timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          mode: "discuss",
        };
        setMessages((prev) => [...prev, aiMsg]);
        persistMessage({
          id: aiMsg.id,
          role: "assistant",
          type: "text",
          content: replyText,
          timestamp: new Date().toISOString(),
        });
      } else {
        // ── DICTATION MODE — GPT-4o-mini extraction (parallel) + Claude
        // Sonnet reasoning, via /api/scribe-chat. Bounded 30s timeout.
        const dictationBody = {
          userInput: trimmed,
          caseId: activeCaseId,
          caseData: caseData || {},
          patientAgeYears: caseData?.patient?.age ?? null,
          caseContext: caseData || {},
          messages: messages,
        };
        const dictationIdemp = createIdempotentHeaders("scribe_chat", {
          userInput: trimmed,
          caseId: activeCaseId,
        });
        const dictationController = new AbortController();
        const dictationTimeoutId = setTimeout(() => dictationController.abort(), 30000);
        let res: Response;
        try {
          res = await authenticatedFetch("/api/scribe-chat", {
            method: "POST",
            headers: { "Content-Type": "application/json", ...dictationIdemp.headers },
            signal: dictationController.signal,
            body: JSON.stringify({ ...dictationBody, requestId: dictationIdemp.operationId }),
          });
        } finally {
          clearTimeout(dictationTimeoutId);
        }

        const data = await res.json();
        if (sessionContextGenerationRef.current !== requestGeneration) {
          console.warn("[VoiceScribeChatView] Stale scribe extraction response dropped due to generation mismatch.");
          return;
        }
        if (!res.ok) {
          const alreadyDone = handleAlreadyCompletedOperation("scribe_chat", res.status, data);
          if (alreadyDone.isAlreadyCompleted) {
            throw new Error(alreadyDone.message);
          }
          if (res.status !== 500 && res.status !== 502 && res.status !== 503 && res.status !== 504) {
            clearClientOperationId("scribe_chat");
          }
          throw new Error(data.error || "Request failed");
        }
        clearClientOperationId("scribe_chat");

        const replyText = data.reply || data.aiReply || data.summary || "Processed case details.";
        const rawFieldsToExtract = data.unappliedExtraction || data.updatedCaseSheetFields || data.extractedFields;
        // Always keep the extraction object (even if empty) so the full
        // checklist card can render and honestly show 0/N captured, rather
        // than silently disappearing — the "Copy to Case Sheet" button itself
        // still only appears when hasDisplayableExtraction() is true (see render).
        const fieldsToExtract = rawFieldsToExtract ? { ...rawFieldsToExtract } : {};
        const isEstablishedCase = isEstablishedCaseSheet(caseData, messages);
        if (isEstablishedCase) {
          // Always the doctor's own words. The server's copy was built from the de-identified text and can
          // carry placeholders such as [HOSPITAL] or [PATIENT] into the case sheet.
          if (trimmed && !/^(?:hi|hello|hey|good\s+morning|good\s+evening|good\s+afternoon)[\s!.]*$/i.test(trimmed)) {
            fieldsToExtract.clinicianUpdateText = trimmed;
          }
          if (trimmed && !/^(?:hi|hello|hey|good\s+morning|good\s+evening|good\s+afternoon)[\s!.]*$/i.test(trimmed)) {
            fieldsToExtract.clinicianUpdates = [
              { text: trimmed, timestamp: userMsg.timestamp }
            ];
          }
        } else {
          delete fieldsToExtract.clinicianUpdateText;
          delete fieldsToExtract.clinicianUpdates;
        }
        // The server's clock is UTC: stamp each update with the exact instant and the clinician's local time.
        if (Array.isArray(fieldsToExtract.clinicianUpdates)) {
          fieldsToExtract.clinicianUpdates = stampClinicianUpdates(fieldsToExtract).clinicianUpdates;
        }
        // A pasted external case sheet is a case sheet: read its labelled header / discharge lines
        // locally (never sent to a model) and fill only what extraction left empty.
        if (looksLikeFullCaseSheet(trimmed)) {
          Object.assign(fieldsToExtract, mergePastedSheetIntoExtraction(fieldsToExtract, trimmed));
          // The sheet's own labelled sections are copied word for word (the model keeps only fragments of a long sheet).
          Object.assign(fieldsToExtract, applyPastedSheetSections(fieldsToExtract, trimmed));
        }
        // "[Day N]" is a privacy marker for the AI only: put the doctor's own dates back, never show the marker.
        Object.assign(fieldsToExtract, restoreDayMarkersDeep(fieldsToExtract, trimmed));
        // A pasted external case sheet also offers "Preview Discharge Summary" (the doctor still chooses).
        const dischargeIntent = data.dischargeIntent || looksLikeFullCaseSheet(trimmed);
        const clinicalReasoning = data.reasoningMessage?.clinicalReasoning || data.clinicalReasoning;

        const aiMsg: Message = {
          id: `ai-${Date.now()}`,
          sender: "ai",
          text: replyText,
          timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          mode: "dictation",
          extractionData: fieldsToExtract,
          extractionApplied: false,
          dischargeIntent: dischargeIntent,
          clinicalReasoning: clinicalReasoning,
        };

        setMessages((prev) => [...prev, aiMsg]);
        persistMessage({
          id: aiMsg.id,
          role: "assistant",
          type: "text",
          content: replyText,
          timestamp: new Date().toISOString(),
          unappliedExtraction: fieldsToExtract ? JSON.parse(JSON.stringify(fieldsToExtract)) : undefined,
          extractionApplied: false,
          dischargeIntent: dischargeIntent,
          mode: "dictation",
          clinicalReasoning: clinicalReasoning,
        });

        // ── AUTOMATIC DRAFT CASE CREATION AFTER FIRST CLINICAL DICTATION ────
        // Locked requirement: For a true NEW PATIENT clinical documentation session:
        // FIRST clinically meaningful Scribe extraction
        // → ensure exactly ONE minimal ClinicalCase shell exists
        // → persist shell to Firestore
        // → link Scribe session ↔ ClinicalCase
        // → patient appears immediately in Current Cases
        // → extracted clinical content remains UNAPPLIED until Preview/Apply
        const hasMeaningfulExtraction = hasMeaningfulClinicalExtraction(fieldsToExtract);
        const isCaseMode = initialEntryMode === "case" && !isDiscussionOnly && (turnMode as string) !== "discuss";
        const currentActiveCaseId = activeCaseId || activeCaseIdRef.current;
        const currentSessionId = activeSessionId || activeSessionIdRef.current;
        const existingSessionLinkedCase = currentSessionId && allCases
          ? allCases.find((c) => c.scribeSessionId === currentSessionId)
          : null;

        if (
          hasMeaningfulExtraction &&
          isCaseMode &&
          !currentActiveCaseId &&
          !existingSessionLinkedCase &&
          !isEnsuringDraftCaseRef.current &&
          onEnsureDraftCase
        ) {
          isEnsuringDraftCaseRef.current = true;
          try {
            let targetSessionId = currentSessionId;
            if (!targetSessionId) {
              targetSessionId = await ensureActiveSessionId();
            }
            if (targetSessionId) {
              const rawBed = (
                (typeof fieldsToExtract.bedNo === "string" && fieldsToExtract.bedNo.trim() ? fieldsToExtract.bedNo.trim() : undefined) ||
                (typeof fieldsToExtract.bed === "string" && fieldsToExtract.bed.trim() ? fieldsToExtract.bed.trim() : undefined) ||
                extractMateBedReference(trimmed) ||
                undefined
              );
              let targetBed = rawBed;
              let bedPickedByMate = false;
              if (!rawBed) {
                // New patient, no bed said, nothing open: MATE picks the lowest free bed and tells the doctor.
                const picked = pickNextFreeBed(allCases || [], physicalBedCapacity);
                if (picked) { targetBed = picked; bedPickedByMate = true; }
              }
              if (rawBed) {
                const alloc = allocateOrValidateBed(rawBed, allCases || [], physicalBedCapacity);
                if (alloc.success && alloc.canonicalBed) {
                  targetBed = alloc.canonicalBed;
                }
              }

              const ensuredCaseId = await onEnsureDraftCase(targetSessionId, { bedNo: targetBed });
              if (ensuredCaseId && bedPickedByMate && targetBed) {
                const pickedText = bedPickedNotice(targetBed, false);
                const pickedMsg: Message = {
                  id: `ai-bedpick-${Date.now()}`,
                  sender: "ai",
                  text: pickedText,
                  timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
                  mode: "discuss",
                  badge: "command",
                  bedNotice: true,
                };
                setMessages((prev) => [...prev, pickedMsg]);
                persistMessage(pickedMsg);
                speakMate(pickedText);
              }
              if (ensuredCaseId) {
                activeCaseIdRef.current = ensuredCaseId;
                focusCaseIdRef.current = ensuredCaseId; // the doctor is dictating this new patient
                setActiveCaseId(ensuredCaseId);
                lastReferencedCaseIdRef.current = ensuredCaseId;
                onSwitchCase?.(ensuredCaseId);
              }
            }
          } catch (ensureErr: any) {
            console.error("[VoiceScribeChatView] Failed to ensure draft case on first clinical extraction:", ensureErr);
            const isWsError = ensureErr instanceof WorkspaceResolutionError || ensureErr?.isWorkspaceResolutionError || ensureErr?.name === "WorkspaceResolutionError";
            if (isWsError) {
              setSessionAttachError("Unable to verify your workspace right now. Please retry. No clinical data has been saved.");
            } else {
              setSessionAttachError(`Unable to create patient record in Firestore: ${ensureErr?.message || "Storage error"}. Please retry.`);
              const errBubble: Message = {
                id: `err-ensure-${Date.now()}`,
                sender: "ai",
                text: `⚠️ Could not create patient record in Firestore (${ensureErr?.message || "Connection or write error"}). Clinical dictation is preserved in this chat. Tap retry or check your network.`,
                timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
                mode: "dictation",
              };
              setMessages((prev) => [...prev, errBubble]);
            }
          } finally {
            isEnsuringDraftCaseRef.current = false;
          }
        } else if (!currentActiveCaseId && existingSessionLinkedCase) {
          activeCaseIdRef.current = existingSessionLinkedCase.id;
          setActiveCaseId(existingSessionLinkedCase.id);
          lastReferencedCaseIdRef.current = existingSessionLinkedCase.id;
          onSwitchCase?.(existingSessionLinkedCase.id);
        }
      }
    } catch (err: any) {
      if (sessionContextGenerationRef.current !== requestGeneration) {
        console.warn("[VoiceScribeChatView] Stale error dropped due to generation mismatch.");
      } else {
        console.error("[VoiceScribeChatView] Send failed:", err);
        const errMsg: Message = {
          id: `err-${Date.now()}`,
          sender: "ai",
          text: "I couldn't complete that response right now. Please try again.",
          timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          mode: "discuss",
        };
        setMessages((prev) => [...prev, errMsg]);
      }
    } finally {
      setIsSending(false);
    }
  };

  // Replay pending utterance once target case AND canonical Scribe session are attached
  useEffect(() => {
    // 1. Explicit new patient handoff replay
    if (pendingNewPatientHandoffRef.current) {
      const pendingNew = pendingNewPatientHandoffRef.current;
      // Stale generation check: discard without replaying if generation shifted
      if (pendingNew.generation !== sessionContextGenerationRef.current) {
        pendingNewPatientHandoffRef.current = null;
        return;
      }
      if (
        activeCaseId === pendingNew.targetCaseId &&
        activeSessionId &&
        !sessionAttachError &&
        !isSending
      ) {
        pendingNewPatientHandoffRef.current = null;
        const handoffNotice = pendingNew.notice;
        if (pendingNew.announceOnly) {
          const stamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
          const announceUser: Message = { id: `u-${Date.now()}`, sender: "user", text: pendingNew.utterance, timestamp: stamp, mode: "dictation" };
          const announceAi: Message = {
            id: `ai-${Date.now()}`,
            sender: "ai",
            text: `Bed ${pendingNew.targetBed} is ready. Dictate, or paste the case sheet.${handoffNotice ? " " + handoffNotice : ""}`,
            timestamp: stamp,
            mode: "discuss",
            badge: "command",
          };
          setMessages((prev) => [...prev, announceUser, announceAi]);
          persistMessage(announceUser);
          persistMessage(announceAi);
          return;
        }
        sendToChat(pendingNew.utterance, { skipMatePatientResolution: true }).then(() => {
          if (!handoffNotice) return;
          const noticeMsg: Message = {
            id: `ai-bednotice-${Date.now()}`,
            sender: "ai",
            text: handoffNotice,
            timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            mode: "discuss",
          };
          setMessages((prev) => [...prev, noticeMsg]);
          persistMessage(noticeMsg);
        });
        return;
      }
    }

    // 2. Existing patient switch replay
    if (pendingUtteranceAfterSwitchRef.current) {
      const pending = pendingUtteranceAfterSwitchRef.current;
      // Stale generation check: discard without replaying if generation shifted
      if (pending.generation !== sessionContextGenerationRef.current) {
        pendingUtteranceAfterSwitchRef.current = null;
        return;
      }
      if (
        activeCaseId === pending.targetCaseId &&
        activeSessionId &&
        !sessionAttachError &&
        !isSending
      ) {
        pendingUtteranceAfterSwitchRef.current = null;
        sendToChat(pending.utterance, { skipMatePatientResolution: true });
      }
    }
  }, [activeCaseId, activeSessionId, sessionAttachError, isSending]);

  const handleLensClick = (lensId: string) => {
    setShowLensMenu(false);
    runRoundsLens(lensId);
  };

  const handleAttachmentSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-selecting the same file later
    if (!file) return;

    const isImage = file.type.startsWith("image/");
    if (!isImage) {
      // Honest limitation — no PDF/Word text-extraction pipeline exists
      // anywhere in this codebase today. Do not fake success.
      setMessages(prev => [...prev, {
        id: `err-attach-${Date.now()}`,
        sender: "ai",
        text: "⚠️ PDF and Word attachments aren't supported yet — please paste the text directly, or attach a photo/screenshot instead.",
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      }]);
      return;
    }

    setIsUploadingAttachment(true);
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = reader.result as string;
          resolve(result.split(",")[1] || "");
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });

      const res = await authenticatedFetch("/api/scribe-ocr-scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image: base64, mimeType: file.type }),
      });
      const data = await res.json();
      if (!data.success || !data.data) {
        throw new Error(data.error || "Could not read the attached image.");
      }

      const scanned = data.data;
      const scannedText = scanned.clinicalNarrative
        || [scanned.patientName, scanned.presentingComplaint, scanned.symptoms].filter(Boolean).join(". ")
        || "Attached document processed, but no readable clinical text was found.";

      // Feed the scanned text through the currently active mode, exactly
      // as if the doctor had typed or dictated it.
      await sendToChat(scannedText);
    } catch (err: any) {
      setMessages(prev => [...prev, {
        id: `err-attach-${Date.now()}`,
        sender: "ai",
        text: `⚠️ Could not process the attached image (${err.message || "unknown error"}). Please try again or paste the text manually.`,
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      }]);
    } finally {
      setIsUploadingAttachment(false);
    }
  };

  const isTrialCase = Boolean(
    (caseData && (caseData.id?.startsWith("trial-") || (caseData as any).isTrial)) ||
    (activeCaseId && activeCaseId.startsWith("trial-"))
  );
  const headerTitle = "ErMate Assistant";
  const headerSubtitle = isDiscussionOnly
    ? "Discuss any case — no patient record required"
    : isTrialCase
      ? `Trial Mode: Stored locally only (Bed ${caseData?.bedNo || caseData?.patient?.bed || "Unassigned"}) • Will not sync across devices`
      : caseData
        ? (caseData.bedNo || caseData.patient?.bed
            ? `Current context: Bed ${caseData.bedNo || caseData.patient?.bed} / ${caseData.patient?.name || "Patient"}`
            : `Current context: ${caseData.displayId || caseData.id} / ${caseData.patient?.age !== null && caseData.patient?.age !== undefined ? `${caseData.patient.age}${caseData.patient.gender?.charAt(0) || ""}` : (caseData.patient?.name || "Patient")} • Bed: Unassigned`)
        : "Dictate the case in your native language, or ask a clinical question";

  return (
    <div className={`flex flex-col h-full w-full bg-white dark:bg-slate-950 overflow-hidden ${isSidecar ? '' : 'h-[calc(100dvh-130px)] min-h-[500px] max-w-5xl mx-auto rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xl'}`}>
      <div className={`bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0 ${isSidecar ? 'px-3.5 py-2.5' : 'px-4 py-3'}`}>
        {isSidecar ? (
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={handleSafeBack}
              aria-label="Go back"
              title="Back"
              className="min-w-[44px] min-h-[44px] -ml-1 px-2 py-2 hover:bg-slate-200 dark:hover:bg-slate-800 rounded-xl text-slate-700 dark:text-slate-200 font-bold text-xs flex items-center justify-center gap-1 cursor-pointer active:scale-95 transition-all select-none shrink-0"
            >
              <ArrowLeft size={18} className="shrink-0 text-slate-600 dark:text-slate-300" />
              <span className="hidden sm:inline">Back</span>
            </button>
            <div className="p-1.5 bg-indigo-500/10 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 rounded-lg shrink-0">
              <Sparkles size={16} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                <h2 className="text-xs font-black text-slate-900 dark:text-white uppercase tracking-wider font-mono">
                  MATE
                </h2>
                {isTrialCase && (
                  <span className="px-1.5 py-0.5 bg-amber-500/20 text-amber-700 dark:text-amber-400 border border-amber-500/30 rounded text-[9px] font-bold uppercase tracking-wider font-mono shrink-0">
                    TRIAL • LOCAL ONLY
                  </span>
                )}
              </div>
              <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate font-mono">
                {caseData
                  ? (caseData.bedNo || caseData.patient?.bed
                      ? `Current context: Bed ${caseData.bedNo || caseData.patient?.bed} / ${caseData.patient?.name || "Patient"}`
                      : `Current context: ${caseData.displayId || caseData.id} / ${caseData.patient?.age !== null && caseData.patient?.age !== undefined ? `${caseData.patient.age}${caseData.patient.gender?.charAt(0) || ""}` : (caseData.patient?.name || "Patient")} • Bed: Unassigned`)
                  : "Current context: No patient selected"}
              </p>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleSafeBack}
              aria-label="Go back"
              className="min-w-[44px] min-h-[44px] -ml-1 px-2.5 py-2 hover:bg-slate-200 dark:hover:bg-slate-800 rounded-xl text-slate-700 dark:text-slate-200 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer active:scale-95 transition-all select-none"
            >
              <ArrowLeft size={18} className="shrink-0 text-slate-600 dark:text-slate-300" />
              <span>Back</span>
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                <h2 className="text-xs font-black text-slate-900 dark:text-white uppercase tracking-wider truncate">
                  {headerTitle}
                </h2>
                {isTrialCase && (
                  <span className="px-1.5 py-0.5 bg-amber-500/20 text-amber-700 dark:text-amber-400 border border-amber-500/30 rounded text-[9px] font-bold uppercase tracking-wider font-mono shrink-0">
                    TRIAL • LOCAL ONLY
                  </span>
                )}
              </div>
              <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">{headerSubtitle}</p>
            </div>
          </div>
        )}

        <div className="flex items-center gap-1.5 shrink-0">
          {(failedMessages.size > 0 || sessionAttachError || historyLoadError) && (
            <div className="px-2 py-0.5 bg-amber-50 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-700/60 text-amber-800 dark:text-amber-300 rounded text-[10px] font-semibold flex items-center gap-1">
              <AlertTriangle size={12} className="text-amber-600 dark:text-amber-400 shrink-0" />
              <span className="truncate max-w-[80px]">{historyLoadError || `Failed (${failedMessages.size || 1})`}</span>
            </div>
          )}

          <MateVoiceToggle />

          {!isDiscussionOnly && (
            <button
              type="button"
              onClick={() => handleStartNewChat()}
              className="px-2 py-1 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-md text-[11px] font-semibold flex items-center gap-1 transition-all cursor-pointer font-mono"
              title="Start a new Scribe session (clears patient context)"
            >
              <Plus size={13} />
              <span>New Chat</span>
            </button>
          )}

          {isSidecar ? (
            <div className="flex items-center gap-1">
              {onToggleSidecarExpand && (
                <button
                  type="button"
                  onClick={onToggleSidecarExpand}
                  className="min-w-[44px] min-h-[44px] p-2.5 hover:bg-slate-200 dark:hover:bg-slate-800 rounded-xl text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 transition-all cursor-pointer flex items-center justify-center active:scale-95"
                  title={isSidecarExpanded ? "Collapse MATE" : "Expand MATE"}
                  aria-label={isSidecarExpanded ? "Collapse MATE" : "Expand MATE"}
                >
                  {isSidecarExpanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
                </button>
              )}
              <button
                type="button"
                onClick={handleSafeBack}
                className="min-w-[44px] min-h-[44px] -mr-1 p-2.5 hover:bg-slate-200 dark:hover:bg-slate-800 rounded-xl text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 transition-all cursor-pointer flex items-center justify-center active:scale-95"
                title="Close MATE"
                aria-label="Close MATE"
              >
                <X size={20} />
              </button>
            </div>
          ) : (
            onOpenCaseSheet && !isDiscussionOnly && (
              <button
                onClick={async () => {
                  const unappliedMessages = messages.filter(m => m.extractionData && !m.extractionApplied);
                  if (unappliedMessages.length > 0 && onPreviewCaseSheet) {
                    const { merged: mergedExtraction, contributingMsgIds } = getMergedUnappliedCaseExtraction(messages);
                    const latestMsg = unappliedMessages[unappliedMessages.length - 1];
                    onPreviewCaseSheet(mergedExtraction, {
                      existingCaseId: activeCaseId || null,
                      msgId: latestMsg?.id,
                      contributingMsgIds,
                      scribeSessionId: activeSessionId || null,
                    });
                    return;
                  }
                  if (onSaveExtractedCase) {
                    try {
                      if (unappliedMessages.length > 0) {
                        const mergedExtraction = getMergedUnappliedExtraction(messages);
                        const caseBeforeApplyAll = (activeCaseId && allCases?.find(c => c.id === activeCaseId)) || caseData || null;
                        await onSaveExtractedCase(mergedExtraction, {
                          existingCaseId: activeCaseId || undefined,
                          autoNavigate: true,
                          expectedCaseRevision: typeof (caseBeforeApplyAll as any)?.revision === "number" ? (caseBeforeApplyAll as any).revision : null,
                          expectedUpdatedAt: typeof (caseBeforeApplyAll as any)?.updatedAt === "string" ? (caseBeforeApplyAll as any).updatedAt : null,
                        });
                        setMessages(prev => prev.map(m => m.extractionData ? { ...m, extractionApplied: true } : m));
                        announceCriticalAfterApply(caseBeforeApplyAll, mergedExtraction);
                      } else {
                        if (messages.filter(m => m.extractionData).length === 0) {
                          const caseBeforeInit = (activeCaseId && allCases?.find(c => c.id === activeCaseId)) || caseData || null;
                          await onSaveExtractedCase({}, {
                            existingCaseId: activeCaseId || undefined,
                            autoNavigate: true,
                            expectedCaseRevision: typeof (caseBeforeInit as any)?.revision === "number" ? (caseBeforeInit as any).revision : null,
                            expectedUpdatedAt: typeof (caseBeforeInit as any)?.updatedAt === "string" ? (caseBeforeInit as any).updatedAt : null,
                          });
                        }
                      }
                    } catch (e) {
                      console.warn("[VoiceScribeChatView] Failed to initialize case:", e);
                      setSaveError("Unable to save this case. Please try again.");
                      return;
                    }
                  }
                  if (activeCaseId) {
                    onOpenCaseSheet(activeCaseId);
                  }
                }}
                className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer"
              >
                <span>📄 Open Case Sheet</span>
              </button>
            )
          )}
        </div>
      </div>

      {!isDiscussionOnly && caseData && !isSidecar && (
        <div className="bg-slate-100 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3.5 py-1.5 text-[10px] font-mono text-slate-500 dark:text-slate-400 flex items-center justify-between shrink-0">
          <span className="truncate">
            {caseData.bedNo || caseData.patient?.bed ? `Bed ${caseData.bedNo || caseData.patient?.bed}` : `${caseData.displayId || caseData.id} • Bed: Unassigned`} • UHID {caseData?.patient?.uhid || "--"} • {caseData?.patient?.age ? `${caseData.patient.age}${caseData.patient.gender?.charAt(0) || caseData.patient.sex?.charAt(0) || ""}` : "--"}
          </span>
          <span className="shrink-0">{caseData?.status || "Active"}</span>
        </div>
      )}

      {!isDiscussionOnly && onPreviewCaseSheet && (() => {
        const { merged: pendingMerged, contributingMsgIds: pendingIds } = getMergedUnappliedCaseExtraction(messages);
        if (pendingIds.length === 0 || !pendingMerged || Object.keys(pendingMerged).length === 0) return null;
        return (
          <div
            role="status"
            className="bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-900 px-3.5 py-2 flex items-center justify-between gap-2 shrink-0"
          >
            <span className="text-[11px] font-semibold text-amber-800 dark:text-amber-300">
              ⚠ Not yet on the case sheet: {pendingIds.length} dictated update{pendingIds.length > 1 ? "s" : ""}
            </span>
            <button
              type="button"
              onClick={() => {
                const latestId = pendingIds[pendingIds.length - 1];
                onPreviewCaseSheet(pendingMerged, {
                  existingCaseId: activeCaseId || null,
                  msgId: latestId,
                  contributingMsgIds: pendingIds,
                  scribeSessionId: activeSessionId || null,
                });
              }}
              className="px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded-md text-[11px] font-bold shrink-0 cursor-pointer"
            >
              Review &amp; Apply
            </button>
          </div>
        );
      })()}

      {/* Chat Thread */}
      <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50/50 dark:bg-transparent min-w-0">
        {sessionAttachError && (
          <div className="p-3 bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 rounded-xl text-xs font-semibold flex items-center justify-between gap-2 shadow-sm">
            <div className="flex items-center gap-2">
              <AlertTriangle size={15} className="text-amber-600 dark:text-amber-400 shrink-0" />
              <span>{sessionAttachError}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setSessionAttachError(null);
                setRetryInitSessionTrigger(prev => prev + 1);
              }}
              className="px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-bold shrink-0 transition-all cursor-pointer flex items-center gap-1 shadow-xs"
            >
              <RefreshCw size={12} />
              <span>Retry</span>
            </button>
          </div>
        )}
        {historyLoadError && (
          <div className="p-3 bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 rounded-xl text-xs font-semibold flex items-center gap-2">
            <AlertTriangle size={15} className="text-rose-500 shrink-0" />
            <span>⚠️ {historyLoadError}</span>
          </div>
        )}
        {messages.map((msg) => (
          <div key={msg.id} className={`flex w-full ${msg.sender === "user" ? "justify-end" : "justify-start"}`}>
            <div
              className={`max-w-[85%] min-w-0 rounded-2xl p-3.5 text-xs leading-relaxed break-words ${
                msg.sender === "user"
                  ? "bg-indigo-600 text-white rounded-tr-none"
                  : "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 rounded-tl-none"
              }`}
            >
              {msg.badge && msg.sender === "ai" ? (
                <div className={`mb-1.5 inline-flex items-center gap-1 text-[9px] font-bold uppercase tracking-wider ${msg.badge === "command" ? "text-emerald-600 dark:text-emerald-400" : "text-indigo-500 dark:text-indigo-400"}`}>
                  <Sparkles size={10} /> {msg.badge === "command" ? "Command" : "MATE"}
                </div>
              ) : msg.mode === "discuss" && msg.sender === "ai" && (
                <div className="mb-1.5 inline-flex items-center gap-1 text-[9px] font-bold uppercase tracking-wider text-purple-500 dark:text-purple-400">
                  <Sparkles size={10} /> {msg.askMode === "case" ? "Ask · case" : msg.askMode === "ward" ? "Ask · list" : msg.askMode === "chat" ? "Chat" : "Discuss"}
                </div>
              )}
              {msg.sender === "user" ? (
                <div className="prose prose-sm prose-invert max-w-none prose-p:my-1 prose-headings:my-2 prose-ul:my-1 prose-li:my-0.5">
                  <Markdown>{msg.text}</Markdown>
                </div>
              ) : (
                <ScribeReasoningRenderer
                  text={msg.text}
                  clinicalReasoning={msg.clinicalReasoning}
                />
              )}
              {msg.askMode === "case" && msg.sender === "ai" && looksClinicalReply(msg.text) && (
                <button
                  type="button"
                  data-testid="use-in-dictate-button"
                  onClick={() => {
                    setMateMode("dictate");
                    setInputText(msg.text);
                    inputTextareaRef.current?.focus();
                  }}
                  className="mt-2 mb-1 inline-flex items-center px-3 py-1.5 rounded-lg border-[1.5px] border-emerald-600 text-emerald-700 dark:text-emerald-300 dark:border-emerald-400 text-[11px] font-bold hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
                >
                  Use in Dictate
                </button>
              )}
              {msg.bedNotice && msg.sender === "ai" && (
                <button
                  type="button"
                  data-testid="change-bed-button"
                  onClick={() => setInputText("Move to Bed ")}
                  className="mt-2 mb-1 inline-flex items-center px-3 py-1.5 rounded-lg border-[1.5px] border-violet-600 text-violet-700 dark:text-violet-300 dark:border-violet-400 text-[11px] font-bold hover:bg-violet-50 dark:hover:bg-violet-950/40"
                >
                  Change bed
                </button>
              )}

                               {msg.mode === "dictation" &&
 msg.sender === "ai" &&
 msg.extractionData !== undefined &&
 (() => {

  const caseMerged = mergeExtractionUpTo(messages, msg.id);
  const { merged: dischargeMerged } = getMergedUnappliedDischargeExtraction(messages, msg.id);
  const merged = msg.extractionApplied ? dischargeMerged : caseMerged;
  const entries = getDisplayableExtractionEntries(merged);

  if (entries.length === 0) return null;

  return (
    <div className="mt-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg overflow-hidden shadow-sm">

      <div className="bg-slate-200 dark:bg-slate-800 px-3 py-2 text-[10px] font-bold text-slate-700 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700 uppercase tracking-wider flex items-center justify-between gap-2">
        <span>CAPTURED FROM YOUR UPDATE</span>
        {msg.extractionApplied !== true && editingMsgId !== msg.id && (
          <button
            type="button"
            data-testid="extraction-edit-button"
            onClick={() => { setEditDraft({}); setEditRows({}); setEditTab("case"); setEditingMsgId(msg.id); }}
            className="px-2.5 py-1 bg-violet-600 hover:bg-violet-700 text-white rounded-md text-[10px] font-bold normal-case tracking-normal cursor-pointer"
          >
            Edit before preview
          </button>
        )}
      </div>

      {merged?.mlcDetails?.possibleMlc && !merged?.mlcDetails?.isMlc && (
        <div className="mx-3 mt-3 p-3 bg-orange-50 dark:bg-orange-900/30 border border-orange-200 dark:border-orange-800 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-orange-800 dark:text-orange-300">
            <span>⚠️</span>
            <span className="font-semibold">Possible MLC detected</span>
          </div>
          <div className="flex gap-2">
            <button 
              onClick={() => {
                const newMessages = [...messages];
                const targetMsg = newMessages.find(m => m.id === msg.id);
                if (targetMsg?.extractionData?.mlcDetails) {
                  targetMsg.extractionData.mlcDetails.isMlc = true;
                  targetMsg.extractionData.mlcDetails.mlcConfirmedByClinician = true;
                  targetMsg.extractionData.mlcDetails.possibleMlc = false;
                  setMessages(newMessages);
                }
              }}
              className="px-2 py-1 bg-orange-600 hover:bg-orange-700 text-white text-[10px] font-bold rounded shadow-sm"
            >
              Confirm
            </button>
            <button 
              onClick={() => {
                const newMessages = [...messages];
                const targetMsg = newMessages.find(m => m.id === msg.id);
                if (targetMsg?.extractionData?.mlcDetails) {
                  targetMsg.extractionData.mlcDetails.isMlc = false;
                  targetMsg.extractionData.mlcDetails.mlcConfirmedByClinician = true;
                  targetMsg.extractionData.mlcDetails.possibleMlc = false;
                  setMessages(newMessages);
                }
              }}
              className="px-2 py-1 bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 text-[10px] font-bold rounded shadow-sm"
            >
              Not MLC
            </button>
          </div>
        </div>
      )}

      {(() => {
        const detectedProc = detectProcedureFromExtraction(merged);
        if (!detectedProc) return null;
        return (
          <div className="mx-3 mt-3 p-2.5 bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800/60 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 text-xs text-sky-800 dark:text-sky-300">
              <Activity className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
              <div>
                <span className="font-semibold block">Procedure Detected: {detectedProc.name}</span>
                <span className="text-[11px] text-sky-600 dark:text-sky-400">Structured guided form ready for clinician confirmation</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setProcedureModalState({
                  isOpen: true,
                  procDef: detectedProc,
                  initialPrefill: {
                    metadata: {
                      indication: detectedProc.defaultIndication || ""
                    }
                  },
                  messageId: msg.id
                });
              }}
              className="px-3 py-1.5 bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold rounded-md shadow-sm transition-all cursor-pointer flex items-center justify-center gap-1.5 shrink-0"
            >
              <Activity className="w-3.5 h-3.5" />
              <span>Fill Procedure Note</span>
            </button>
          </div>
        );
      })()}

      {editingMsgId === msg.id && msg.extractionApplied !== true ? (() => {
        const fields = editableFields(merged, { pediatric: isChildCapture(merged, (caseData as any)?.patient?.age) });
        const editedPaths = collectEditedPaths(messages.slice(0, messages.findIndex(m => m.id === msg.id) + 1).map(m => splitEdits(m.extractionData).edits));
        const tabFields = fields.filter(f => (f.group === "Discharge only") === (editTab === "discharge"));
        const groups = Array.from(new Set(tabFields.map(f => f.group)));
        return (
          <div data-testid="extraction-editor" className="p-3 text-xs text-slate-600 dark:text-slate-400 max-h-[420px] overflow-y-auto space-y-3">
            <div className="flex gap-1.5" role="tablist">
              {(["case", "discharge"] as const).map(t => (
                <button key={t} type="button" role="tab" aria-selected={editTab === t} data-testid={`extraction-edit-tab-${t}`} onClick={() => setEditTab(t)} className={`px-3 py-1 rounded-full text-[11px] font-bold border cursor-pointer ${editTab === t ? "bg-violet-600 border-violet-600 text-white" : "border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300"}`}>
                  {t === "case" ? "Case sheet" : "Discharge only"}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">{editTab === "case" ? "Fix anything the app heard wrongly, or add what is missing. Nothing is saved to the case until you preview it and apply." : "These are not dictated. Fill them here for the discharge summary, or leave blank to complete in the discharge form."}</p>
            {groups.map(g => (
              <div key={g} className="space-y-1.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-violet-700 dark:text-violet-300">{g}</div>
                {tabFields.filter(f => f.group === g).map(f => {
                  const val = editDraft[f.path] !== undefined ? editDraft[f.path] : f.value;
                  const id = `edit-${msg.id}-${f.path}`;
                  return (
                    <div key={f.path} className="grid grid-cols-[88px_minmax(0,1fr)] gap-2 items-start">
                      <label htmlFor={id} className="pt-1.5 text-[11px] text-slate-500 dark:text-slate-400 break-words">
                        {f.label}{editedPaths.has(f.path) && <span className="ml-1 text-violet-600 dark:text-violet-300">(edited)</span>}
                      </label>
                      {f.kind === "bool" ? (
                        <select id={id} value={val} onChange={e => setEditDraft(d => ({ ...d, [f.path]: e.target.value }))} className="w-full p-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-xs">
                          <option value="true">Yes</option>
                          <option value="false">No</option>
                        </select>
                      ) : f.kind === "long" || f.kind === "list" ? (
                        <textarea id={id} rows={f.kind === "list" ? Math.min(6, Math.max(2, f.value.split("\n").length)) : 2} value={val} placeholder={f.value === "" ? "Not documented" : undefined} onChange={e => setEditDraft(d => ({ ...d, [f.path]: e.target.value }))} className="w-full p-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-xs" />
                      ) : (
                        <input id={id} type="text" value={val} placeholder={f.value === "" ? "Not documented" : undefined} onChange={e => setEditDraft(d => ({ ...d, [f.path]: e.target.value }))} className="w-full p-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-xs" />
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
            {ROW_LISTS.filter(d => d.tab === editTab).map(def => {
              const rows: EditRow[] = editRows[def.id] ?? getRows(merged, def.id);
              const setRows = (next: EditRow[]) => setEditRows(r => ({ ...r, [def.id]: next }));
              return (
                <div key={def.id} data-testid={`extraction-rows-${def.id}`} className="space-y-1.5">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-violet-700 dark:text-violet-300">{def.label}</div>
                  {rows.map((r, i) => r.del ? (
                    <div key={i} className="flex items-center justify-between gap-2 rounded-md bg-rose-50 dark:bg-rose-950/40 px-2 py-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                      <span>Removed {r.cells[def.cols[0].key] || "row"}</span>
                      <button type="button" onClick={() => setRows(rows.map((x, j) => (j === i ? { ...x, del: false } : x)))} className="font-bold text-violet-700 dark:text-violet-300 cursor-pointer">Undo</button>
                    </div>
                  ) : (
                    <div key={i} className="grid grid-cols-[minmax(0,1fr)_28px] gap-1.5 items-start">
                      <div className={`grid gap-1.5 min-w-0 ${def.cols.length === 3 ? "grid-cols-3" : "grid-cols-2"}`}>
                        {def.cols.map(c => (
                          <input key={c.key} type="text" aria-label={`${def.label} ${i + 1} ${c.label}`} placeholder={c.label} value={r.cells[c.key] ?? ""} onChange={e => setRows(rows.map((x, j) => (j === i ? { ...x, cells: { ...x.cells, [c.key]: e.target.value } } : x)))} className="w-full min-w-0 p-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-xs" />
                        ))}
                      </div>
                      <button type="button" aria-label={`Delete ${def.label} row ${i + 1}`} onClick={() => setRows(rows.map((x, j) => (j === i ? { ...x, del: true } : x)))} className="h-[30px] w-7 rounded-md bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-300 border border-slate-200 dark:border-slate-700 cursor-pointer">✕</button>
                    </div>
                  ))}
                  <button type="button" data-testid={`extraction-add-${def.id}`} onClick={() => setRows([...rows, { cells: {} }])} className="px-2.5 py-1 rounded-md border border-dashed border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold cursor-pointer">+ {def.addLabel}</button>
                </div>
              );
            })}
            <div className="flex gap-2 pt-1">
              <button type="button" data-testid="extraction-edit-save" onClick={() => handleSaveExtractionEdits(msg.id, fields, editDraft, ROW_LISTS.reduce((acc: Record<string, any>, d) => (editRows[d.id] ? { ...acc, ...diffRowEdits(merged, d.id, editRows[d.id]) } : acc), {}))} className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-md text-[11px] font-bold cursor-pointer">Save edits</button>
              <button type="button" onClick={() => { setEditingMsgId(null); setEditDraft({}); setEditRows({}); }} className="px-3 py-1.5 bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-md text-[11px] font-bold cursor-pointer">Cancel</button>
            </div>
          </div>
        );
      })() : (
      <div className="p-3 text-xs space-y-2 text-slate-600 dark:text-slate-400 max-h-[340px] overflow-y-auto">

        {entries.map(([key, val]) => (
          <div key={key}>
            <strong className="text-slate-800 dark:text-slate-200">
              {humanizeFieldLabel(key)}:
            </strong>{" "}
            {formatExtractionEntryValue(key, val)}
          </div>
        ))}

      </div>
      )}

      <div
        data-testid="extraction-save-status"
        className={`px-3 py-1.5 border-t border-slate-200 dark:border-slate-800 text-[11px] font-semibold ${msg.extractionApplied === true ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}`}
      >
        {msg.extractionApplied === true
          ? `✓ Saved to the case sheet${(allCases || []).find((c) => c.id === activeCaseId)?.bedNo ? ` (Bed ${(allCases || []).find((c) => c.id === activeCaseId)?.bedNo})` : ""}`
          : "Awaiting your review: these details are not yet saved to the case sheet. Tap Preview Case Sheet to apply."}
      </div>

      <div className="p-2 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col sm:flex-row gap-2">
        {msg.extractionApplied === true ? (
          <button
            onClick={() => {
              if (onOpenCaseSheet && activeCaseId) {
                onOpenCaseSheet(activeCaseId);
              }
            }}
            className="flex-1 py-1.5 flex items-center justify-center gap-2 rounded text-xs font-bold transition-all cursor-pointer bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm"
          >
            <span>View Case Sheet</span>
          </button>
        ) : (
          <button
            onClick={() => handlePreviewExtraction(msg.id, caseMerged)}
            className="flex-1 py-1.5 flex items-center justify-center gap-2 rounded text-xs font-bold transition-all cursor-pointer bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm"
          >
            <span>Preview Case Sheet</span>
          </button>
        )}
        <button
          onClick={() => handlePreviewDischarge(msg.id)}
          className="flex-1 py-1.5 flex items-center justify-center gap-2 rounded text-xs font-bold transition-all cursor-pointer shadow-sm bg-purple-600 hover:bg-purple-700 text-white"
        >
          <span>Preview Discharge Summary</span>
        </button>
      </div>
    </div>
  );
})()}

              

              {failedMessages.has(msg.id) && (
                <div className="mt-2 p-2 bg-amber-500/10 border border-amber-500/30 rounded-lg flex items-center justify-between text-xs text-amber-700 dark:text-amber-300">
                  <span className="flex items-center gap-1.5">
                    <AlertTriangle size={13} className="text-amber-500 shrink-0" />
                    <span>⚠️ Not saved — {failedMessages.get(msg.id)?.error || "Storage write error"}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => handleRetryFailedMessage(msg.id)}
                    className="px-2 py-0.5 bg-amber-100 dark:bg-amber-900/40 hover:bg-amber-200 dark:hover:bg-amber-900/60 border border-amber-300 dark:border-amber-700 rounded text-amber-800 dark:text-amber-200 text-[11px] font-semibold transition cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              )}

              <div className="flex items-center justify-between mt-2 text-[9px] font-mono opacity-60">
                <span>{failedMessages.has(msg.id) ? "⚠️ Unsaved" : ""}</span>
                <span>{msg.timestamp}</span>
              </div>
            </div>
          </div>
        ))}

        {(isSending || isUploadingAttachment) && (
          <div className="flex justify-start">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl rounded-tl-none p-3 text-xs text-slate-500 flex items-center gap-2">
              <span className="w-3 h-3 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin" />
              {isUploadingAttachment ? "Reading attachment..." : "Analyzing with ErMate Clinical Engine..."}
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {saveError && (
        <div className="border-t border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950 px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-red-800 dark:text-red-300 text-xs font-bold">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>
            {saveError}
          </div>
          <button
            onClick={() => setSaveError(null)}
            className="px-3 py-1.5 text-red-700 dark:text-red-400 text-xs font-bold rounded-lg hover:bg-red-100 dark:hover:bg-red-900/40 transition-all cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Voice Recorder & Input Section */}
      <div className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 flex flex-col gap-2 relative" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
        {showLensMenu && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setShowLensMenu(false)} />
            <div className="absolute bottom-full left-3 mb-2 z-50 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl shadow-lg overflow-hidden w-56">
              <div className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-slate-400 border-b border-slate-100 dark:border-slate-700 flex items-center gap-1.5">
                <Sparkles size={12} /> Discuss with a lens
              </div>
              {LENSES.map((lens) => (
                <button
                  key={lens.id}
                  onClick={() => handleLensClick(lens.id)}
                  className="w-full text-left px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-indigo-50 dark:hover:bg-slate-700 transition-colors cursor-pointer"
                >
                  {lens.label}
                </button>
              ))}
            </div>
          </>
        )}

        {!isDiscussionOnly && <MateModeBar mode={mateMode} onChange={setMateMode} disabled={isSending} />}
        <MateComposerNotes
          usage={chatUsage(messages as any)}
          showBedNote={!isDiscussionOnly}
          disabled={isSending}
          onContinue={() => handleStartNewChat({ carryOver: buildCarryOver(messages as any) })}
        />
        <div className="relative flex items-center gap-1.5 sm:gap-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-2 sm:p-2.5 shadow-sm focus-within:ring-1 focus-within:ring-indigo-500">
          {!isVoiceRecordingActive && (
            <>
              {/* Left Controls [ + ] */}
              <div className="relative shrink-0 flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setShowLensMenu(v => !v)}
                  className="p-2 sm:p-2.5 rounded-full text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-all cursor-pointer flex items-center justify-center shrink-0 w-9 h-9 sm:w-10 sm:h-10"
                  title="Clinical lenses & actions"
                  id="composer-plus-btn"
                >
                  <Plus size={18} />
                </button>

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isUploadingAttachment}
                  className="p-2 sm:p-2.5 rounded-full text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-all cursor-pointer shrink-0 disabled:opacity-40"
                  title="Attach an image"
                >
                  <Paperclip size={18} />
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*,.pdf,.doc,.docx"
                  onChange={handleAttachmentSelected}
                  className="hidden"
                />
              </div>

              {/* Textarea */}
              <div className="flex-1 flex min-w-0 w-full">
                <textarea
                  ref={inputTextareaRef}
                  value={inputText}
                  onChange={(e) => setInputText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      if (inputText.trim() && !isSending) {
                        sendToChat(inputText);
                      }
                    }
                  }}
                  placeholder={isDiscussionOnly ? "Ask anything about this case..." : MODE_PLACEHOLDER[mateMode]}
                  disabled={isSending}
                  rows={1}
                  className="flex-1 w-full bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:opacity-50 resize-none overflow-y-auto leading-relaxed"
                  style={{ maxHeight: "160px" }}
                />
              </div>
            </>
          )}

          {/* Voice Recorder (inline-composer mode) */}
          <VoiceRecorder
            renderMode="inline-composer"
            onTranscript={sendToChat}
            onRecordingStateChange={setIsVoiceRecordingActive}
            disabled={isSending}
            className={isVoiceRecordingActive ? "w-full" : "shrink-0"}
          />

          {!isVoiceRecordingActive && (
            /* Send Button */
            <button
              onClick={() => {
                if (inputText.trim() && !isSending) {
                  sendToChat(inputText);
                }
              }}
              disabled={!inputText.trim() || isSending}
              className="p-2 sm:p-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-30 disabled:cursor-not-allowed text-white rounded-full cursor-pointer shadow-md transition-all flex items-center justify-center shrink-0 w-9 h-9 sm:w-10 sm:h-10"
              title="Send message"
              id="send-message-btn"
            >
              <Send size={16} className="mr-0.5" />
            </button>
          )}
        </div>
      </div>

      {procedureModalState?.isOpen && procedureModalState.procDef && (
        <ProcedureNoteFormModal
          isOpen={procedureModalState.isOpen}
          onClose={() => setProcedureModalState(null)}
          caseId={activeCaseId || "NEW-CASE"}
          defaultDoctorName={profile?.doctorName || profile?.displayName || ""}
          procDef={procedureModalState.procDef}
          initialPrefill={procedureModalState.initialPrefill}
          onSave={handleSaveDetectedProcedure}
        />
      )}
    </div>
  );
}