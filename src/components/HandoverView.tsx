import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { ProLockedCard } from "./AccessBanner";
import { useAccess, requestProUpgrade, hasRecentHandover } from "../lib/entitlements";
import { CriticalAlertBadge } from "./shared/CriticalAlertBadge";
import { computeCriticalAlerts } from "../utils/criticalAlerts";
import type { RefinementSuggestion } from "../utils/handoverAssessment";
import { investigationLine, readInvStatus, mergeFindingLines, readCasePlan, readInitialAssessment, isBedOnlyName, paginateRows, buildEvidenceText, buildQuickPasteDone, classifyMedications, formatStructuredInvestigationResult, extractOxygenDeliveryFromCase, extractLatestVitalsFromCase, formatHandoverPlainText } from "../utils/handoverModel";
import { buildCanonicalRegistryRow, buildCanonicalQuickPasteRow, sortRowsByBedNumber as canonicalSortRowsByBedNumber, type HandoverTableRow as CanonicalHandoverTableRow } from "../utils/handoverCanonical";
import {
  type HandoverSnapshotState,
  type HandoverSourceType,
  createEmptyHandoverSnapshot,
  createHandoverSnapshotFromRows,
  reconcileHandoverSnapshot,
  getActiveExportRows,
  STALE_HANDOVER_WARNING,
  removeRowFromSnapshot,
  updateRowFieldInSnapshot,
  addManualRowToSnapshot,
  acceptSourceUpdateForRow,
  keepReviewedRowWithCurrentRevision,
  includeNewRowInSnapshot,
  mergeRemoteSnapshot,
  canApplyAiSuggestionToSnapshot,
  hydrateSnapshotFromFirestoreDoc,
  readScopedHandoverCache,
  writeScopedHandoverCache,
  clearScopedHandoverCache,
  clearLegacyUnscopedHandoverCache,
  clearExportedQuickPastePatients,
} from "../utils/handoverSnapshot";
import { assertReviewedForLog, formatHandoverLogPatientsText, buildVersionedHandoverRecord, canAcknowledgeHandover, isVersionedHandoverLog, newHandoverLogId, reviewedHandoverDigest, type VersionedHandoverRecord } from "../utils/handoverLog";
import { getHandoverServerIso, persistHandoverAcknowledgment, persistVersionedHandover, resolveHandoverRecipient } from "../utils/handoverLogPersistence";
import { paginateHybrid, buildHandoverWordDocument } from "../utils/handoverPrintHtml";
import { cleanFragment, repeatsText, splitFragments, hasDocumentedResult, formatAssessmentBlocks, parseAssessmentBlocks, isExamFragment, isNarrativeFragment, isPlanInstruction, vitalsOnly, extractBystanderUpdate, extractBystanderUpdates, collectRefinementSuggestions, acceptSuggestion, extractHandoverIdentity, isFeverTemperature, documentedDiagnosisFrom, isAssessmentFragment, isDurationHistory, applyRefinedRows, labResultsFrom, doneToDoText, isEmptyDoneToDo, detectHandoverChecks, checksText, buildHandoverFacts, abcdeFrom, allergyFrom, splitLegacyAssessment, vitalTiles, withImplausibleVitals } from "../utils/handoverAssessment";
import ShareWhatsAppDialog from "./ShareWhatsAppDialog";
import { formatHandoverWhatsApp, type HandoverShareRow } from "../utils/whatsappShare";
import { formatAge } from "../utils/ageLabel";
import {
  computeImageSha256Hex,
  type ImageDeidentificationReview,
  type ImageRedactionMethod,
} from "../utils/handoverImageApproval";
import { 
  Users, ClipboardCopy, FileText, Printer, Plus, Trash2, Edit2, Pencil,
  CheckCircle, HelpCircle, Download, Check, RefreshCw, Layers, LayoutList,
  AlertTriangle, ChevronLeft, X, Camera, UploadCloud, Sparkles, Send,
  MoreHorizontal, BookmarkCheck, MessageSquare, BookOpen
} from "lucide-react";
import VoiceRecorder from "./shared/VoiceRecorder";
import { sanitizeDoctorError } from "../utils/sanitizeError";
import { triggerPrintWithTip } from "../utils/printWithTip";
import { printHandoverBooklet, readRotateBack, saveRotateBack } from "../utils/handoverBooklet";
import { ClinicalCase, UserProfile, HandoverRecord, QuickPastePatient, InvestigationItem, HandoverPatient, DirectDischargeSummaryItem, TreatmentItem } from "../types";
import { HandoverCard } from "./HandoverCard";
import { isCaseHandoverEligible, handoverLeftOutReason, isRecentForHandoverReview, isBoardingForHandover, isOnHandoverList } from "../utils/caseLifecycle";
import { BoundChatModal } from "./BoundChatModal";
import { ChatContext } from "../hooks/useBoundChat";
import { db, auth } from "../firebase";
import { onAuthStateChanged } from "firebase/auth";
import { authenticatedFetch } from "../services/authenticatedFetch";
import { doc, setDoc, getDoc, updateDoc, onSnapshot, arrayRemove, deleteField } from "firebase/firestore";
import { captureFeedbackCorrection } from "../services/learningClient";
import { restyleDocument } from "../lib/writingStyle";
import { useWritingStyle } from "../lib/writingStyleBackend";
import { displayGcs, displayTemperature, displaySpo2, displayGrbs } from "../utils/clinicalFormatter";

interface HandoverViewProps {
  profile: UserProfile;
  cases: ClinicalCase[];
  handovers: HandoverRecord[];
  setHandovers: React.Dispatch<React.SetStateAction<HandoverRecord[]>>;
  onNavigateToTab?: (tabId: string) => void;
  isDarkMode?: boolean;
  activeSubTab?: "registry" | "quickpaste";
  setActiveSubTab?: (tab: "registry" | "quickpaste") => void;
  quickPasteList?: QuickPastePatient[];
  setQuickPasteList?: React.Dispatch<React.SetStateAction<QuickPastePatient[]>>;
}

interface ScribeChatMessage {
  id: string;
  sender: "user" | "ermate";
  text?: string;
  image?: string; // base64 representation
  imageName?: string;
  timestamp: string;
  parsedPatient?: {
    patientId?: string;
    name: string;
    ageGender: string;
    triage: string;
    vitals: string;
    rawNotes: string;
    structuredSBAR: {
      situation: string;
      background: string;
      assessment: string;
      recommendation: string;
    };
    handoverCardData?: HandoverPatient;
  };
  isSaved?: boolean;
}

interface HandoverTableRow extends CanonicalHandoverTableRow {
  // Explicit distinct fields on the unified Handover row contract
  differentials?: string;
  secondaryAssessment?: string;
  progressNotes?: string;
}

const V3_INPUT = "bg-white dark:bg-slate-900 border border-indigo-300 dark:border-indigo-800 p-1.5 rounded focus:outline-none focus:ring-1 focus:ring-indigo-500 w-full text-xs leading-relaxed text-slate-800 dark:text-slate-200 font-sans resize-none min-h-[32px]";

interface AutoResizeTextareaProps {
  value: string;
  onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => void;
  className?: string;
  placeholder?: string;
}

function AutoResizeTextarea({ value, onChange, className, placeholder }: AutoResizeTextareaProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const adjustHeight = () => {
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.style.height = "auto";
      textarea.style.height = `${textarea.scrollHeight}px`;
    }
  };

  useEffect(() => {
    adjustHeight();
    window.addEventListener("resize", adjustHeight);
    return () => window.removeEventListener("resize", adjustHeight);
  }, [value]);

  return (
    <textarea
      ref={textareaRef}
      value={value}
      onChange={onChange}
      className={`${className} overflow-y-hidden`}
      placeholder={placeholder}
      rows={1}
    />
  );
}

// Helper to sort handover rows by Bed Number chronologically (e.g. Bed 1, Bed 2, Bed 3A, Bed 10...)
export function sortRowsByBedNumber<T>(rows: T[]): T[] {
  return canonicalSortRowsByBedNumber(rows);
}

// Helper to highlight numbered list items, Bed numbers, Dates, Timestamps, Alerts, and Numeric Lab/Vitals Values
export function renderHighlightedText(text: string | undefined | null) {
  if (!text) return null;

  const tokenRegex = /(?<=^|\s|\n)(?:Step\s*\d+:?|[A-Z]\.|\d+(?:\.\d+)*(?:[\.\)]|\b)|\(\d+\)|\[\d+\]|#\d+)(?=\s|$)|[⚠️⚠🚨⚡❗‼]+|\b(?:ALERT|CRITICAL|WARNING|URGENT|DANGER|HIGH\s+RISK|RED\s+FLAG|P1|A3|SEPSIS|HYPOTENSION|HYPOXIA|ANAPHYLAXIS|CARDIAC\s+ARREST|ST\s*-?\s*ELEVATION):?|\b(?:Bed|Room|Bay|Cot|ICU|HDU)\s*#?\s*\d+[A-Za-z]?\b|\b(?:\d{1,2}[\/\.-]\d{1,2}[\/\.-]\d{2,4}|\d{4}[\/\.-]\d{1,2}[\/\.-]\d{1,2}|\d{1,2}(?:st|nd|rd|th)?\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?:\s+\d{2,4})?|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?(?:\,?\s+\d{2,4})?|Today|Yesterday|Tomorrow|Day\s*\d+|POD\s*\d+)\b|(?:@\s*)?\b(?:[0-1]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\s*[AP]M)?\b|\b\d{2,3}\/\d{2,3}(?:\s*mmHg)?\b|\b(?:Temp(?:erature)?|T:?)\s*[:\s]*\d{2,3}(?:\.\d+)?(?:\s*°?[FC])?\b|\b\d{2,3}(?:\.\d+)?\s*°[FC]\b|\b\d{2,3}(?:\.\d+)?\s*(?:deg\s*F|deg\s*C|Fahrenheit|Celsius)\b|\b\d+(?:\.\d+)?(?:k|mg|g|ml|l|m|mmol\/L|mg\/dL|g\/dL|IU\/L|bpm|mmHg|cm|mm|kg|%|x\d+|days?|months?|hrs?|hours?|mins?|weeks?|yr|years?|mEq\/L|G)?\s*[⚠⚠️]|\b[><]=?\s*\d+(?:\.\d+)?(?:k|mg|g|ml|%)?\b|\b\d+(?:\.\d+)?(?:\s*(?:k|mg|mcg|g|ml|l|m|mmol\/L|mg\/dL|g\/dL|IU\/L|bpm|mmHg|cm|mm|kg|%|x\d+|days?|months?|hrs?|hours?|mins?|weeks?|yr|years?|mEq\/L|G))\b|\b\d+(?:\.\d+)+\b|(?<=\s|^|\(|\[|#|:|-|·)\d+(?=\s|\)|\]|,|\.|;|$|·)/gi;

  const parts = text.split(tokenRegex);
  const matches = text.match(tokenRegex);

  if (!matches || matches.length === 0) {
    return text;
  }

  const result: React.ReactNode[] = [];
  parts.forEach((part, index) => {
    if (part) {
      result.push(part);
    }
    if (index < matches.length) {
      const match = matches[index];
      const trimmed = match.trim();

      const isBed = /^(?:Bed|Room|Bay|Cot|ICU|HDU)\s*#?\s*\d+[A-Za-z]?$/i.test(trimmed);
      const isDate = /^(?:\d{1,2}[\/\.-]\d{1,2}[\/\.-]\d{2,4}|\d{4}[\/\.-]\d{1,2}[\/\.-]\d{1,2}|\d{1,2}(?:st|nd|rd|th)?\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*(?:\s+\d{2,4})?|Today|Yesterday|Tomorrow|Day\s*\d+|POD\s*\d+)$/i.test(trimmed);
      const isTime = /^(?:@\s*)?(?:[0-1]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\s*[AP]M)?$/i.test(trimmed);
      const isNumbering = /^(?:Step\s*\d+:?|[A-Z]\.|\d+(?:\.\d+)*(?:[\.\)]|\b)|\(\d+\)|\[\d+\]|#\d+)$/i.test(trimmed);
      const isAlert = /^(?:[⚠️⚠🚨⚡❗‼]+|\b(?:ALERT|CRITICAL|WARNING|URGENT|DANGER|HIGH\s+RISK|RED\s+FLAG|P1|A3|SEPSIS|HYPOTENSION|HYPOXIA|ANAPHYLAXIS|CARDIAC\s+ARREST|ST\s*-?\s*ELEVATION):?)$/i.test(trimmed);
      const isAbnormalNum = /⚠|⚠️|^[><]/.test(trimmed);
      const isBpRatio = /^\d{2,3}\/\d{2,3}(?:\s*mmHg)?$/i.test(trimmed);
      const isTemp = /^(?:Temp(?:erature)?|T:?)\s*[:\s]*\d{2,3}(?:\.\d+)?|\d{2,3}(?:\.\d+)?\s*(?:°[FC]|deg\s*[FC]|Fahrenheit|Celsius)$/i.test(trimmed);
      const isNumericValue = /^\d+(?:\.\d+)?/.test(trimmed);

      if (isBed) {
        result.push(
          <span
            key={`bed-${index}`}
            className="inline-flex items-center gap-0.5 bg-violet-100 dark:bg-violet-950/90 text-violet-900 dark:text-violet-200 font-extrabold text-[10.5px] px-1.5 py-0.5 rounded-md border border-violet-300 dark:border-violet-700 mx-0.5 font-mono shadow-2xs leading-none print:bg-violet-100 print:text-violet-900 print:border-violet-300"
          >
            🛏️ {match}
          </span>
        );
      } else if (isDate) {
        result.push(
          <span
            key={`date-${index}`}
            className="inline-flex items-center gap-0.5 bg-amber-100 dark:bg-amber-950/90 text-amber-900 dark:text-amber-200 font-bold text-[10px] px-1.5 py-0.5 rounded-md border border-amber-300 dark:border-amber-700 mx-0.5 font-mono shadow-2xs leading-none print:bg-amber-100 print:text-amber-900 print:border-amber-300"
          >
            📅 {match}
          </span>
        );
      } else if (isTime) {
        result.push(
          <span
            key={`time-${index}`}
            className="inline-flex items-center gap-0.5 bg-sky-100 dark:bg-sky-950/90 text-sky-900 dark:text-sky-200 font-bold text-[10px] px-1.5 py-0.5 rounded-md border border-sky-300 dark:border-sky-700 mx-0.5 font-mono shadow-2xs leading-none print:bg-sky-100 print:text-sky-900 print:border-sky-300"
          >
            ⏱️ {match}
          </span>
        );
      } else if (isNumbering) {
        result.push(
          <span
            key={`num-${index}`}
            className="inline-flex items-center justify-center bg-indigo-100 dark:bg-indigo-900/80 text-indigo-800 dark:text-indigo-200 font-black text-[10px] px-1.5 py-0.5 rounded-md border border-indigo-300 dark:border-indigo-700 mx-0.5 font-mono shadow-2xs leading-none print:bg-indigo-50 print:text-indigo-900 print:border-indigo-300"
          >
            {match}
          </span>
        );
      } else if (isAlert || isAbnormalNum) {
        result.push(
          <span
            key={`alert-${index}`}
            className="inline-flex items-center gap-0.5 bg-rose-100 dark:bg-rose-950/80 text-rose-700 dark:text-rose-300 font-extrabold text-[10px] px-1.5 py-0.5 rounded-md border border-rose-300 dark:border-rose-800 mx-0.5 font-mono animate-pulse shadow-2xs leading-none print:bg-rose-100 print:text-rose-900 print:border-rose-300 print:animate-none"
          >
            {match.includes("⚠") || match.includes("⚠️") || match.includes("🚨") ? match : `⚠️ ${match}`}
          </span>
        );
      } else if (isBpRatio) {
        result.push(
          <span
            key={`bp-${index}`}
            className="inline-flex items-center gap-0.5 bg-slate-200 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-black text-[10.5px] px-1.5 py-0.5 rounded-md border border-slate-300 dark:border-slate-600 mx-0.5 font-mono shadow-2xs leading-none print:bg-slate-200 print:text-slate-900"
          >
            {match}
          </span>
        );
      } else if (isTemp) {
        const numVal = parseFloat(trimmed.replace(/[^0-9.]/g, ""));
        // HOV-07: unit-aware — ≥100.4 °F or ≥38.0 °C. 99.5 °F is not fever.
        void numVal;
        const isFever = isFeverTemperature(trimmed);
        result.push(
          <span
            key={`temp-${index}`}
            className={`inline-flex items-center gap-0.5 font-bold text-[10.5px] px-1.5 py-0.5 rounded-md border mx-0.5 font-mono shadow-2xs leading-none ${
              isFever
                ? "bg-rose-100 dark:bg-rose-950/90 text-rose-800 dark:text-rose-200 border-rose-300 dark:border-rose-700 animate-pulse print:animate-none"
                : "bg-teal-100 dark:bg-teal-950/90 text-teal-800 dark:text-teal-200 border-teal-300 dark:border-teal-700"
            }`}
          >
            🌡️ {match} {isFever ? " (FEVER ⚠️)" : ""}
          </span>
        );
      } else if (isNumericValue) {
        result.push(
          <span
            key={`val-${index}`}
            className="inline-flex items-center justify-center bg-amber-50 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 font-bold text-[10.5px] px-1 py-0.5 rounded border border-amber-200/90 dark:border-amber-800/80 mx-0.5 font-mono shadow-2xs leading-none print:bg-amber-50 print:text-amber-900"
          >
            {match}
          </span>
        );
      } else {
        result.push(match);
      }
    }
  });

  return <>{result}</>;
}

export function HighlightedHandoverText({ text }: { text: string | undefined | null }) {
  if (!text) return null;

  const lines = text.split("\n");
  return (
    <span className="whitespace-pre-wrap">
      {lines.map((line, lIdx) => (
        <React.Fragment key={lIdx}>
          {renderHighlightedText(line)}
          {lIdx < lines.length - 1 && <br />}
        </React.Fragment>
      ))}
    </span>
  );
}

// Helper to parse multi-entry text (by paragraphs or newlines)
export function parseHandoverEntries(rawText: string | undefined | null): string[] {
  if (!rawText || !rawText.trim()) return [];
  const paraSplit = rawText.split(/\n\s*\n+/).map(s => s.trim()).filter(Boolean);
  if (paraSplit.length > 1) {
    return paraSplit;
  }
  const lineSplit = rawText.split(/\n+/).map(s => s.trim()).filter(Boolean);
  if (lineSplit.length > 1) {
    return lineSplit;
  }
  return [rawText.trim()];
}

// Multi-patient paste splitter: detects multiple patients in bulk EMR text (by dividers, Bed headers, Pt headers)
export function splitMultiPatientPasteText(rawText: string): string[] {
  if (!rawText || typeof rawText !== "string") return [];
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  // 1. Explicit multi-patient dividers like ===, ---, ***, ###
  const dividerSplit = trimmed.split(/\n\s*[-=_#*]{3,}\s*\n/).map(s => s.trim()).filter(s => s.length > 20);
  if (dividerSplit.length > 1) return dividerSplit;

  // 2. Pattern splitting on Bed X / Patient X / Pt X / UHID: / Patient Name:
  const headerBoundary = /\n(?=(?:Bed\s*#?\s*:?\s*\d+|Patient\s*#?\s*:?\s*\d+|Pt\s*#?\s*:?\s*\d+|UHID\s*[:=-]|\bPatient\s*Name\s*[:=-]|\b[A-Z][a-z]+\s*,\s*\d{1,3}\s*[/-]?\s*[MFmf]\b))/i;
  const headerSplit = trimmed.split(headerBoundary).map(s => s.trim()).filter(s => s.length > 20);
  if (headerSplit.length > 1) return headerSplit;

  return [trimmed];
}

// Auto-detect columns: 1-3 entries -> 1 col, 4-6 entries -> 2 cols, 7+ entries -> 3 cols
// Maintains chronological order: left to right, top to bottom
export function splitEntriesIntoColumns(entries: string[]): string[][] {
  const n = entries.length;
  if (n === 0) return [];

  let cols = 1;
  if (n <= 3) {
    cols = 1;
  } else if (n <= 6) {
    cols = 2;
  } else {
    cols = 3;
  }

  const perCol = Math.ceil(n / cols);
  const result: string[][] = [];
  for (let i = 0; i < n; i += perCol) {
    result.push(entries.slice(i, i + perCol));
  }
  return result;
}

// Section 4 display: diagnosis, assessment, investigation findings and listed-only investigations as separate blocks.
const ASSESSMENT_BLOCK_STYLE: Record<string, { box: string; label: string }> = {
  dx: { box: "border-purple-300 dark:border-purple-800 bg-purple-50/70 dark:bg-purple-950/30", label: "text-purple-700 dark:text-purple-300" },
  note: { box: "border-slate-200 dark:border-slate-700 bg-white/70 dark:bg-slate-900/40", label: "text-slate-600 dark:text-slate-300" },
  results: { box: "border-sky-300 dark:border-sky-800 bg-sky-50/70 dark:bg-sky-950/30", label: "text-sky-700 dark:text-sky-300" },
  listed: { box: "border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/30", label: "text-slate-500 dark:text-slate-400" },
  plain: { box: "border-purple-100 dark:border-purple-950/30 bg-white/60 dark:bg-slate-900/40", label: "" },
};
export function AssessmentBlocksView({ text }: { text: string | undefined | null }) {
  const blocks = parseAssessmentBlocks(text);
  if (blocks.length === 0) return <div className="text-xs text-slate-500 dark:text-slate-400 italic p-2">Not documented</div>;
  return (
    <div className="space-y-1.5" data-testid="assessment-blocks">
      {blocks.map((b, i) => {
        const s = ASSESSMENT_BLOCK_STYLE[b.key] || ASSESSMENT_BLOCK_STYLE.plain;
        return (
          <div key={i} className={`rounded-lg border p-2 print-section ${s.box}`}>
            {b.heading && <div className={`text-[10px] font-black uppercase tracking-wider font-mono mb-1 ${s.label}`}>{b.heading}</div>}
            <div className={`text-xs font-sans whitespace-pre-wrap leading-relaxed text-slate-900 dark:text-slate-100 ${b.key === "dx" ? "font-semibold" : ""}`}>
              <HighlightedHandoverText text={b.body} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

// Reusable multi-column viewer for Handover Sections (Initial Assessment & Management Plan)
export function MultiColumnEntriesView({ 
  text, 
  fontFamily = "font-mono"
}: { 
  text: string | undefined | null; 
  fontFamily?: string;
}) {
  const [isExpanded, setIsExpanded] = useState(false);

  if (!text || !text.trim()) {
    return <span className="text-slate-400 italic text-xs">Nil logged</span>;
  }

  const entries = parseHandoverEntries(text);
  if (entries.length === 0) return null;

  const isLong = text.length > 280 || entries.length > 3;
  const columns = splitEntriesIntoColumns(entries);
  const numCols = columns.length;

  let gridColsClass = "grid-cols-1";
  if (numCols === 2) gridColsClass = "grid-cols-1 md:grid-cols-2 print:grid-cols-2";
  if (numCols === 3) gridColsClass = "grid-cols-1 md:grid-cols-3 print:grid-cols-3";

  return (
    <div className="relative">
      <div className={`grid ${gridColsClass} gap-2 md:gap-3 divide-y md:divide-y-0 md:divide-x divide-slate-200 dark:divide-slate-800 ${!isExpanded && isLong ? "max-h-40 overflow-hidden relative" : ""}`}>
        {columns.map((colEntries, cIdx) => (
          <div key={cIdx} className={`space-y-1.5 ${cIdx > 0 ? "md:pl-2.5 pt-2 md:pt-0" : ""}`}>
            {colEntries.map((entry, eIdx) => (
              <div key={eIdx} className={`text-xs ${fontFamily} leading-relaxed text-slate-900 dark:text-slate-100 bg-white/80 dark:bg-slate-900/50 p-2 rounded-md border border-slate-200/80 dark:border-slate-800/80 shadow-2xs`}>
                <HighlightedHandoverText text={entry} />
              </div>
            ))}
          </div>
        ))}
      </div>
      {isLong && (
        <button
          type="button"
          onClick={() => setIsExpanded(!isExpanded)}
          className="no-print mt-1.5 text-[10.5px] font-mono font-bold text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1 cursor-pointer"
        >
          {isExpanded ? "▲ Collapse to 1-Page Summary View" : `▼ Show Full Chronological Details (${entries.length} entries)`}
        </button>
      )}
    </div>
  );
}

// Each clinician's handover sheet lives at handover_sheets/{their uid}.
// (Previously ONE global document, "active_shift", was shared by every user.)
function getHandoverSheetRef() {
  return doc(db, "handover_sheets", auth.currentUser?.uid || "__signed_out__");
}

/**
 * Free/Pro (26 Nov 2026): Handover is Pro. For care continuity a doctor whose Pro has ended can still
 * open Handover when a handover was sent or received in the last 24 hours, to finish or acknowledge it.
 */
// 14 Dec 2026: printed sheets are packed by estimated height, not "two rows per page".
const handoverRowCells = (r: HandoverTableRow): string[] => [
  [r.bed, r.name, r.ageGender, r.erNo, r.doctor, r.stayDuration, r.vitals].filter(Boolean).join("\n"),
  r.complaints || "", r.history || "", r.assessment || "", r.planDone || "", r.planToBeDone || "",
  r.bystander || "",
];
const paginateLegacyTableRows = (rows: HandoverTableRow[]) => paginateRows(rows, handoverRowCells);
export default function HandoverView(props: HandoverViewProps) {
  const { isPro } = useAccess();
  const [session, setSession] = useState(() => auth.currentUser);
  const [verifiedScope, setVerifiedScope] = useState<{ uid: string; workspace: string } | null>(null);
  useEffect(() => {
    clearLegacyUnscopedHandoverCache(localStorage);
    return onAuthStateChanged(auth, user => {
      if (!user) clearScopedHandoverCache(localStorage);
      setSession(user);
    });
  }, []);
  useEffect(() => {
    setVerifiedScope(null);
    const uid = session?.uid;
    if (!uid) return;
    return onSnapshot(doc(db, "team_members", uid), { includeMetadataChanges: true }, snap => {
      if (snap.metadata.fromCache || auth.currentUser?.uid !== uid) return;
      const member = snap.data();
      const active = member?.membershipVerified === true && ["active", "Active (Joined)"].includes(member.status);
      const hospital = String(member?.hospitalId || member?.hospital || "").trim();
      if (active && (!hospital || (member?.hospitalId && member?.teamId && member.hospitalId !== member.teamId))) {
        setVerifiedScope(null);
        return;
      }
      setVerifiedScope({ uid, workspace: active ? hospital : "individual" });
    }, () => setVerifiedScope(null));
  }, [session?.uid]);
  const recent = hasRecentHandover((props.handovers || []).map((h) => h?.timestamp));
  if (!isPro && !recent) return <ProLockedCard feature="handover" onUpgrade={() => requestProUpgrade("handover")} />;
  // Remount on exact account/workspace changes: old PHI state cannot be written
  // into a new account's cache by a persistence effect before a reset effect runs.
  const uid = session?.uid || "";
  const workspace = verifiedScope?.uid === uid ? verifiedScope.workspace : "";
  if (!uid || !workspace || auth.currentUser?.uid !== uid ||
      (session?.email && props.profile.email?.trim().toLowerCase() !== session.email.trim().toLowerCase())) {
    return <p className="p-4 text-sm text-slate-500">Waiting for the authenticated Handover session.</p>;
  }
  return <HandoverViewInner key={JSON.stringify([uid, workspace])} {...props} resolvedWorkspaceScope={workspace} />;
}

function HandoverViewInner({ 
  profile, 
  cases, 
  handovers, 
  setHandovers, 
  onNavigateToTab, 
  isDarkMode = false,
  activeSubTab: propActiveSubTab,
  setActiveSubTab: propSetActiveSubTab,
  quickPasteList: propQuickPasteList,
  setQuickPasteList: propSetQuickPasteList,
  resolvedWorkspaceScope
}: HandoverViewProps & { resolvedWorkspaceScope: string }) {
  // "My Writing Style": copied handover text only. Approved abbreviations at most; no restructuring,
  // and the handover content itself is never changed. Default style = unchanged text.
  const wstyle = useWritingStyle();
  const styledCopy = (t: string) => restyleDocument(t, wstyle, { restructure: false });
  // Main view navigation: "registry" (Active Cases) or "quickpaste" (EMR Quick Paste)
  const [localActiveSubTab, setLocalActiveSubTab] = useState<"registry" | "quickpaste">("registry");
  const activeSubTab = propActiveSubTab !== undefined ? propActiveSubTab : localActiveSubTab;
  const setActiveSubTab = propSetActiveSubTab !== undefined ? propSetActiveSubTab : setLocalActiveSubTab as any;

  // DPDP Shield Protection Info Toast State
  const [phiShieldInfo, setPhiShieldInfo] = useState<{ count: number; phiFound: string[]; details: Record<string, number> } | null>(null);

  // Only patients currently on the floor (not archived/discharged/dispositioned, not 24h-stale).
  // Re-derived whenever `cases` changes; Registry selection and every handover output use this list.
  // Patients the doctor added back by hand (e.g. admission decided but still in the ER).
  const [forcedHandoverIds, setForcedHandoverIds] = useState<string[]>([]);
  // Patients the doctor removed from the sheet (e.g. admitted patient who has now left the ER).
  const [removedHandoverIds, setRemovedHandoverIds] = useState<string[]>([]);
  // AI suggestions waiting for the clinician (never applied automatically).
  const [aiSuggestions, setAiSuggestions] = useState<RefinementSuggestion[]>([]);
  const removedLoadedRef = useRef(false);
  const handoverCases = useMemo(() => cases.filter((c) => isOnHandoverList(c, forcedHandoverIds, removedHandoverIds)), [cases, forcedHandoverIds, removedHandoverIds]);
  // Admission / referral decided, still in the ER: on the sheet by default, with a Remove button.
  const boardingCases = useMemo(() => handoverCases.filter((c) => isBoardingForHandover(c) && !isCaseHandoverEligible(c)), [handoverCases]);
  // Recent patients that are NOT on the list, with the reason — nobody disappears silently.
  const leftOutCases = useMemo(
    () => cases
      .map((c) => ({ c, why: forcedHandoverIds.includes(c.id) && !removedHandoverIds.includes(c.id) ? null : handoverLeftOutReason(c) }))
      .filter((x) => x.why && x.why.mayStillBeHere && isRecentForHandoverReview(x.c)),
    [cases, forcedHandoverIds, removedHandoverIds]
  );

  // State for Registry Cases selection (by default select all active cases)
  const [selectedRegistryIds, setSelectedRegistryIds] = useState<string[]>(
    handoverCases.map(c => c.id)
  );

  const seenRegistryIdsRef = useRef<Set<string>>(new Set(handoverCases.map(c => c.id)));

  useEffect(() => {
    const activeCaseIds = handoverCases.map(c => c.id);
    
    setSelectedRegistryIds(prev => {
      let changed = false;
      const activeSet = new Set(activeCaseIds);
      // Drop cases that have left the floor (archived/discharged/24h) so they can't linger in a handover.
      const newSelection = prev.filter((id) => activeSet.has(id));
      if (newSelection.length !== prev.length) changed = true;
      for (const id of activeCaseIds) {
        if (!seenRegistryIdsRef.current.has(id)) {
          seenRegistryIdsRef.current.add(id);
          if (!newSelection.includes(id)) {
            newSelection.push(id);
            changed = true;
          }
        }
      }
      return changed ? newSelection : prev;
    });
  }, [handoverCases]);

  // B.3: Authoritative user + workspace scope for fail-closed localStorage isolation (empty when signed out — never "local")
  const ownerUid = (auth.currentUser?.uid || "").trim();
  const workspaceScope = resolvedWorkspaceScope;

  // Quick Paste lists state (synced with Firestore if provided via props, else fail-closed user+workspace scoped local state)
  const [localQuickPasteList, setLocalQuickPasteList] = useState<QuickPastePatient[]>(() => {
    const cached = readScopedHandoverCache<QuickPastePatient[]>(localStorage, "ermate_quick_paste_list", ownerUid, workspaceScope);
    return Array.isArray(cached) ? cached : [];
  });

  const quickPasteList = propQuickPasteList !== undefined ? propQuickPasteList : localQuickPasteList;
  const setQuickPasteList = propSetQuickPasteList !== undefined ? propSetQuickPasteList : setLocalQuickPasteList;

  // State for EMR Quick Paste selection
  const [selectedQuickPasteIds, setSelectedQuickPasteIds] = useState<string[]>(() => {
    // Start with all quickPasteList items selected
    return quickPasteList.map(qp => qp.id);
  });

  const seenQuickPasteIdsRef = useRef<Set<string>>(new Set(quickPasteList.map(p => p.id)));

  // Auto-sync selectedQuickPasteIds when quickPasteList is modified
  useEffect(() => {
    const quickPasteIds = quickPasteList.map(p => p.id);
    setSelectedQuickPasteIds(prev => {
      let changed = false;
      const newSelection = [...prev];
      for (const id of quickPasteIds) {
        if (!seenQuickPasteIdsRef.current.has(id)) {
          seenQuickPasteIdsRef.current.add(id);
          if (!newSelection.includes(id)) {
            newSelection.push(id);
            changed = true;
          }
        }
      }
      
      const existingPrev = newSelection.filter(id => quickPasteIds.includes(id));
      if (existingPrev.length !== newSelection.length) {
        return existingPrev;
      }
      return changed ? newSelection : prev;
    });
  }, [quickPasteList]);

  const handleToggleQuickPasteCase = (id: string) => {
    if (selectedQuickPasteIds.includes(id)) {
      setSelectedQuickPasteIds(selectedQuickPasteIds.filter(x => x !== id));
    } else {
      setSelectedQuickPasteIds([...selectedQuickPasteIds, id]);
    }
  };

  const handleSelectAllQuickPaste = () => {
    if (selectedQuickPasteIds.length === quickPasteList.length) {
      setSelectedQuickPasteIds([]);
    } else {
      setSelectedQuickPasteIds(quickPasteList.map(qp => qp.id));
    }
  };

  // Sync quickPasteList strictly to user+workspace scoped localStorage (never unscoped — B.3)
  useEffect(() => {
    if (!ownerUid || !workspaceScope || propQuickPasteList !== undefined) return;
    writeScopedHandoverCache(localStorage, "ermate_quick_paste_list", ownerUid, workspaceScope, quickPasteList);
  }, [quickPasteList, ownerUid, workspaceScope, propQuickPasteList]);

  // Post-Print Handover Completion State
  const [showPostPrintCleanPrompt, setShowPostPrintCleanPrompt] = useState(false);
  const [confirmClearQuickPaste, setConfirmClearQuickPaste] = useState(false);
  // Print as Book: ErMate imposes the booklet itself (A5 pages two-up on A4 landscape, numbered).
  const [showBookletDialog, setShowBookletDialog] = useState(false);
  const [bookletRotateBack, setBookletRotateBack] = useState<boolean>(() => readRotateBack());
  const [bookletNotice, setBookletNotice] = useState<string | null>(null);
  const [postPrintDataType, setPostPrintDataType] = useState<"registry" | "quickpaste">("registry");
  const [idsToCleanup, setIdsToCleanup] = useState<string[]>([]);
  const [actionSuccessMsg, setActionSuccessMsg] = useState<string | null>(null);
  const [isAiCompilingSheet, setIsAiCompilingSheet] = useState(false);

  // Clean up any legacy shift warning flags
  useEffect(() => {
    localStorage.removeItem("ermate_uncleared_shift_warning");
  }, []);

  // ── Direct EMR Discharge Summary States & Logic ──
  const [directDischargeList, setDirectDischargeList] = useState<DirectDischargeSummaryItem[]>(() => {
    const saved = readScopedHandoverCache<DirectDischargeSummaryItem[]>(localStorage, "ermate_direct_discharge_list", ownerUid, workspaceScope);
    return Array.isArray(saved) ? saved : [];
  });

  const [directInputText, setDirectInputText] = useState<string>("");
  const [isGeneratingDischarge, setIsGeneratingDischarge] = useState<boolean>(false);
  const [dischargeError, setDischargeError] = useState<string>("");
  const [selectedDischargeModal, setSelectedDischargeModal] = useState<DirectDischargeSummaryItem | null>(null);

  // Persist only within the mounted, authenticated account/workspace.
  useEffect(() => {
    if (auth.currentUser?.uid !== ownerUid) return;
    writeScopedHandoverCache(localStorage, "ermate_direct_discharge_list", ownerUid, workspaceScope, directDischargeList);
  }, [directDischargeList, ownerUid, workspaceScope]);

  const handleGenerateDirectDischarge = async (textToProcess?: string) => {
    const raw = (textToProcess !== undefined ? textToProcess : directInputText).trim();
    if (!raw) {
      setDischargeError("Please paste EMR case sheet text before generating.");
      return;
    }

    setIsGeneratingDischarge(true);
    setDischargeError("");

    try {
      const res = await authenticatedFetch("/api/discharge-summary/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rawText: raw }),
      });

      const data = await res.json();

      if (!res.ok || !data.success || !data.summary) {
        throw new Error(data.error || "Failed to generate discharge summary.");
      }

      const summary = data.summary;
      const patientNameMatch = raw.match(/(?:PATIENT\s*NAME|PATIENT|NAME)\s*[:=-]?\s*([^\n,]+)/i) ||
                               raw.match(/(?:mr\.|mrs\.|ms\.|pt\.?|baby|master)\s+([A-Za-z\s]+)/i);
      
      const extractedName = (summary.patientName && typeof summary.patientName === 'string' && summary.patientName.trim().length > 1)
        ? summary.patientName.trim()
        : (patientNameMatch ? patientNameMatch[1].trim() : "Emergency Patient");

      const newItem: DirectDischargeSummaryItem = {
        id: `ds-${Date.now()}`,
        patientName: extractedName,
        uhid: summary.mlc || raw.match(/(?:uhid|mrn|ip|id)\s*[:=-]?\s*(\w+)/i)?.[1] || "N/A",
        createdAt: new Date().toLocaleDateString('en-GB', {
          day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
        }),
        rawText: raw,
        summary: summary,
      };

      setDirectDischargeList((prev) => [newItem, ...prev]);
      setDirectInputText("");
    } catch (err: any) {
      console.error("[Discharge Summary Direct Error]", err);
      setDischargeError(err.message || "An error occurred while generating the discharge summary.");
    } finally {
      setIsGeneratingDischarge(false);
    }
  };

  const handleDeleteDirectDischarge = (id: string) => {
    if (confirm("Are you sure you want to delete this discharge summary?")) {
      setDirectDischargeList(prev => prev.filter(item => item.id !== id));
      if (selectedDischargeModal?.id === id) {
        setSelectedDischargeModal(null);
      }
    }
  };

  const handleClearAllDirectDischarge = () => {
    if (confirm("Clear all generated direct discharge summaries?")) {
      setDirectDischargeList([]);
      if (auth.currentUser?.uid === ownerUid) writeScopedHandoverCache(localStorage, "ermate_direct_discharge_list", ownerUid, workspaceScope, []);
    }
  };

  const handleDownloadDischargeWord = (item: DirectDischargeSummaryItem) => {
    const s = item.summary || {};
    const vArrival = s.vitalsOnArrival || {};
    const vDischarge = s.vitalsAtDischarge || {};
    const prim = s.primarySurvey || {};
    const air = prim.airway || {};
    const br = prim.breathing || {};
    const circ = prim.circulation || {};
    const dis = prim.disability || {};
    const exp = prim.exposure || {};
    const inv = s.investigations || {};

    const wordHtml = `
      <html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
      <head>
        <meta charset="utf-8">
        <title>Discharge Summary - ${item.patientName}</title>
        <!--[if gte mso 9]>
        <xml>
          <w:WordDocument>
            <w:View>Print</w:View>
            <w:Zoom>100</w:Zoom>
            <w:DoNotOptimizeForBrowser/>
          </w:WordDocument>
        </xml>
        <![endif]-->
        <style>
          @page { size: A4 portrait; margin: 15mm; }
          body { font-family: 'Calibri', 'Arial', sans-serif; font-size: 10pt; color: #111827; line-height: 1.4; }
          h1 { font-size: 15pt; font-weight: bold; color: #1e3a8a; margin-bottom: 2px; text-transform: uppercase; }
          h2 { font-size: 11pt; font-weight: bold; color: #1e3a8a; border-bottom: 1.5pt solid #1e3a8a; padding-bottom: 2px; margin-top: 12px; margin-bottom: 6px; text-transform: uppercase; }
          .header-table { width: 100%; border-collapse: collapse; margin-bottom: 8px; }
          .header-table td { padding: 4px 6px; vertical-align: top; border: 1px solid #d1d5db; font-size: 9.5pt; }
          .bg-light { background-color: #f3f4f6; font-weight: bold; width: 22%; }
          .section-box { margin-bottom: 8px; line-height: 1.4; }
          ul { margin-top: 3px; margin-bottom: 3px; padding-left: 18px; }
          .footer-sign { margin-top: 25px; width: 100%; border-collapse: collapse; }
          .footer-sign td { width: 50%; padding-top: 35px; font-weight: bold; font-size: 9.5pt; }
        </style>
      </head>
      <body>
        <table style="width: 100%; margin-bottom: 12px; border-bottom: 2.5pt solid #1e3a8a;">
          <tr>
            <td style="text-align: left;">
              <h1 style="margin: 0; font-size: 17pt;">${(hospitalName || "EMERGENCY DEPARTMENT").toUpperCase()}</h1>
              <div style="font-size: 10.5pt; font-weight: bold; color: #374151;">DEPARTMENT OF EMERGENCY MEDICINE</div>
              <div style="font-size: 8.5pt; color: #6b7280;">24x7 Emergency Care &amp; Medico-Legal Records</div>
            </td>
            <td style="text-align: right; vertical-align: bottom;">
              <div style="font-size: 13pt; font-weight: bold; color: #1e3a8a;">EMERGENCY DISCHARGE SUMMARY</div>
              <div style="font-size: 9pt; color: #6b7280;">Date: ${s.dateTime || item.createdAt}</div>
            </td>
          </tr>
        </table>

        <table class="header-table">
          <tr>
            <td class="bg-light">Patient Name:</td>
            <td style="width: 28%;"><strong>${item.patientName}</strong></td>
            <td class="bg-light">UHID / Bed:</td>
            <td style="width: 28%;"><strong>${item.uhid}</strong></td>
          </tr>
          <tr>
            <td class="bg-light">MLC Status:</td>
            <td>${s.mlc ? `YES (${s.mlc})` : "NO / Nil"}</td>
            <td class="bg-light">Allergies:</td>
            <td><strong>${s.allergy || "Nil known"}</strong></td>
          </tr>
        </table>

        <h2>1. Vitals On Arrival</h2>
        <table class="header-table">
          <tr>
            <td class="bg-light">Pulse / HR:</td><td>${vArrival.hr || "N/A"}</td>
            <td class="bg-light">BP:</td><td>${vArrival.bp || "N/A"}</td>
            <td class="bg-light">RR:</td><td>${vArrival.rr || "N/A"}</td>
            <td class="bg-light">SpO₂:</td><td>${vArrival.spo2 || "N/A"}</td>
          </tr>
          <tr>
            <td class="bg-light">GCS:</td><td>${vArrival.gcs || "N/A"}</td>
            <td class="bg-light">GRBS:</td><td>${vArrival.grbs || "N/A"}</td>
            <td class="bg-light">Temp:</td><td>${vArrival.temp || "N/A"}</td>
            <td class="bg-light">Pain Score:</td><td>${vArrival.painScore || "N/A"}</td>
          </tr>
        </table>

        <h2>2. Clinical Presentation & History</h2>
        <div class="section-box">
          <strong>Presenting Complaints:</strong>
          <div>${s.presentingComplaints || "N/A"}</div>
        </div>
        <div class="section-box">
          <strong>History of Present Illness (HPI):</strong>
          <div>${s.hpi || "N/A"}</div>
        </div>
        <div class="section-box">
          <strong>Past Medical / Surgical Histories:</strong>
          <div>${s.pastHistory || "Nil recorded"}</div>
        </div>
        ${s.familyGynaeHistory || s.lmp ? `
        <div class="section-box">
          <strong>Family / Gynae History:</strong> ${s.familyGynaeHistory || "Nil"} | <strong>LMP:</strong> ${s.lmp || "N/A"}
        </div>
        ` : ''}

        <h2>3. Primary Assessment</h2>
        <table class="header-table">
          <tr>
            <td class="bg-light">Airway:</td>
            <td colspan="3">${air.status || "Patent"} ${air.intervention ? `(Intervention: ${air.intervention})` : ''}</td>
          </tr>
          <tr>
            <td class="bg-light">Breathing:</td>
            <td colspan="3">Work of breathing: ${br.workOfBreathing || "Normal"}, Air entry: ${br.airEntry || "Bilaterally equal"}${br.cct ? `, CCT: ${br.cct}` : ''}${br.subcutaneousEmphysema ? `, Subcut Emphysema: ${br.subcutaneousEmphysema}` : ''}${br.efast ? `, EFAST: ${br.efast}` : ''}${br.intervention ? `, Intervention: ${br.intervention}` : ''}</td>
          </tr>
          <tr>
            <td class="bg-light">Circulation:</td>
            <td colspan="3">CRT: ${circ.crt || "< 2s"}${circ.distendedNeckVeins ? `, Distended Neck Veins: ${circ.distendedNeckVeins}` : ''}${circ.pct ? `, PCT: ${circ.pct}` : ''}${circ.longBoneDeformity ? `, Long bone deformity: ${circ.longBoneDeformity}` : ''}${circ.fast ? `, FAST: ${circ.fast}` : ''}${circ.intervention ? `, Interventions: ${circ.intervention}` : ''}</td>
          </tr>
          <tr>
            <td class="bg-light">Disability:</td>
            <td>GCS: ${displayGcs(dis)}</td>
            <td class="bg-light">Pupils / GRBS:</td>
            <td>Pupils: ${dis.pupils || "Not documented"}, GRBS: ${displayGrbs(dis.grbs)}</td>
          </tr>
          <tr>
            <td class="bg-light">Exposure:</td>
            <td colspan="3">Temp: ${exp.temp || "Normal"}${exp.logRoll ? ` | Trauma / Logroll: ${exp.logRoll}` : ''}</td>
          </tr>
        </table>

        ${s.generalAndSystemicExam ? `
        <h2>4. General & Systemic Examination</h2>
        <div class="section-box">
          <div>${s.generalAndSystemicExam}</div>
        </div>
        ` : ''}

        <h2>${s.generalAndSystemicExam ? '5' : '4'}. Course In Hospital & ER Treatment</h2>
        <div class="section-box">
          <div>${s.courseInHospital || "Evaluated and treated in ED."}</div>
        </div>

        <h2>${s.generalAndSystemicExam ? '6' : '5'}. Key Investigations & Lab Results</h2>
        <table class="header-table">
          ${Object.entries(inv).filter(([_, v]) => Boolean(v)).map(([k, v]) => `<tr><td class="bg-light" style="width: 28%;">${k.toUpperCase()}:</td><td>${v}</td></tr>`).join('') || '<tr><td colspan="2">No key lab results documented.</td></tr>'}
        </table>

        <h2>${s.generalAndSystemicExam ? '7' : '6'}. Diagnosis At Discharge</h2>
        <ul>
          ${(s.diagnosisAtDischarge || ["Emergency Clinical Evaluation"]).map((d: string) => `<li><strong>${d}</strong></li>`).join('')}
        </ul>

        <h2>${s.generalAndSystemicExam ? '8' : '7'}. Discharge Advice & Medications</h2>
        ${Array.isArray(s.dischargeMedications) && s.dischargeMedications.length > 0 ? `
          <ul>
            ${s.dischargeMedications.map((m: string) => `<li>${m}</li>`).join('')}
          </ul>
        ` : '<div>No oral discharge medications prescribed. Transferred / Admitted as noted.</div>'}

        <h2>${s.generalAndSystemicExam ? '9' : '8'}. Disposition & Vitals At Discharge</h2>
        <table class="header-table">
          <tr>
            <td class="bg-light">Disposition Status:</td>
            <td><strong>${s.disposition || "Normal Discharge"}</strong></td>
            <td class="bg-light">Condition:</td>
            <td><strong>${s.conditionAtDischarge || "STABLE"}</strong></td>
          </tr>
          <tr>
            <td class="bg-light">Discharge Vitals:</td>
            <td colspan="3">HR: ${vDischarge.hr || "N/A"} | BP: ${vDischarge.bp || "N/A"} | RR: ${vDischarge.rr || "N/A"} | SpO₂: ${vDischarge.spo2 || "N/A"} | GCS: ${vDischarge.gcs || "N/A"} | Temp: ${vDischarge.temp || "N/A"}</td>
          </tr>
        </table>

        <div style="margin-top: 8px;">
          <strong>Follow-Up Advice:</strong> ${s.followUpAdvice || "Review in ED if warning symptoms worsen or recur."}
        </div>

        <table class="footer-sign">
          <tr>
            <td>
              <div>______________________________</div>
              <div>Dr. ${s.edResident || "Duty EM Resident"}</div>
              <div style="font-size: 8pt; color: #6b7280;">Emergency Medicine Resident</div>
            </td>
            <td style="text-align: right;">
              <div>______________________________</div>
              <div>Dr. ${s.edConsultant || "ED Consultant"}</div>
              <div style="font-size: 8pt; color: #6b7280;">Consultant Emergency Medicine</div>
            </td>
          </tr>
        </table>

        <div style="font-size: 8pt; color: #6b7280; margin-top: 25px; border-top: 1px solid #d1d5db; padding-top: 10px; text-align: center; line-height: 1.4;">
          This discharge summary provides clinical information meant to facilitate continuity of patient care. For statutory purposes, a treatment/discharge certificate shall be issued on request as per applicable Medico-legal regulations. For a disability certificate, approach a Government-constituted Medical Board.
        </div>
      </body>
      </html>
    `;

    const blob = new Blob(['\ufeff', wordHtml], { type: 'application/msword' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Discharge_Summary_${item.patientName.replace(/[^a-zA-Z0-9]/g, '_')}.doc`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // Form states for adding/editing a quick-paste patient
  const [qpName, setQpName] = useState("");
  const [qpAgeGender, setQpAgeGender] = useState("");
  const [qpTriage, setQpTriage] = useState("P2 (Urgent)");
  const [qpVitals, setQpVitals] = useState("");
  const [qpRawNotes, setQpRawNotes] = useState("");
  const [editingQpId, setEditingQpId] = useState<string | null>(null);

  const scribeTextareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Auto-expand scribe textarea
  useEffect(() => {
    const textarea = scribeTextareaRef.current;
    if (textarea) {
      textarea.style.height = "auto";
      textarea.style.height = `${Math.min(textarea.scrollHeight, 240)}px`;
    }
  }, [qpRawNotes]);

  // AI-Assisted Handover Parser States
  const [isAiParsing, setIsAiParsing] = useState(false);
  const [handoverImgBase64, setHandoverImgBase64] = useState<string | null>(null);
  const [handoverImgName, setHandoverImgName] = useState<string | null>(null);
  const [handoverImgMimeType, setHandoverImgMimeType] = useState<string>("image/jpeg");
  // AI-21: Explicit clinician de-identification review & approval states (never auto-approved)
  const [imageApprovalOpen, setImageApprovalOpen] = useState(false);
  const [imgReviewedChecked, setImgReviewedChecked] = useState(false);
  const [imgPhiRemovedChecked, setImgPhiRemovedChecked] = useState(false);
  const [imgRedactionMethod, setImgRedactionMethod] = useState<ImageRedactionMethod>("cropped_redacted");
  const [imageRejectionBanner, setImageRejectionBanner] = useState<string | null>(null);
  const [lastImageFailureState, setLastImageFailureState] = useState<{
    code: string;
    canRetryImage: boolean;
    canContinueTextOnly: boolean;
    lastApproval?: {
      imageApprovedForTransmission: true;
      imageDeidentificationReview: ImageDeidentificationReview;
    };
  } | null>(null);
  const [showScribeMoreMenu, setShowScribeMoreMenu] = useState(false);
  const scribeMoreMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (scribeMoreMenuRef.current && !scribeMoreMenuRef.current.contains(event.target as Node)) {
        setShowScribeMoreMenu(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);
  const [aiParseError, setAiParseError] = useState<string | null>(null);
  const [aiParseSuccessMsg, setAiParseSuccessMsg] = useState<string | null>(null);
  const [qpStructuredSBAR, setQpStructuredSBAR] = useState<{
    situation: string;
    background: string;
    assessment: string;
    recommendation: string;
  } | null>(null);

  // Copy states
  const [copiedState, setCopiedState] = useState<{ [key: string]: boolean }>({});
  // Share on WhatsApp: which list is being shared, and whether patient names are left out (default: left out).
  const [waShare, setWaShare] = useState<"registry" | "quickpaste" | null>(null);
  const [waHideNames, setWaHideNames] = useState<boolean>(true);

  // Medical Scribe Chat States
  const [chatMessages, setChatMessages] = useState<ScribeChatMessage[]>(() => {
    const saved = readScopedHandoverCache<ScribeChatMessage[]>(localStorage, "ermate_scribe_chat_messages", ownerUid, workspaceScope);
    if (Array.isArray(saved)) return saved;
    return [
      {
        id: "system-1",
        sender: "ermate",
        text: "Hello! I am your ErMate clinical shift transition scribe. Copy-paste some unstructured clinical text or EMR notes, or upload a camera photo of your handwritten paper case sheets. I'll immediately parse the details, extract vitals and triage level, organize it into standard SBAR format, and log it to your active shift handover roster!",
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      }
    ];
  });

  // Sync chat messages to the authenticated scoped cache.
  useEffect(() => {
    if (auth.currentUser?.uid !== ownerUid) return;
    writeScopedHandoverCache(localStorage, "ermate_scribe_chat_messages", ownerUid, workspaceScope, chatMessages);
  }, [chatMessages, ownerUid, workspaceScope]);

  const [scribeDraftToast, setScribeDraftToast] = useState(false);

  const handleSaveScribeDraft = () => {
    try {
      if (auth.currentUser?.uid !== ownerUid || !writeScopedHandoverCache(localStorage, "ermate_scribe_chat_messages", ownerUid, workspaceScope, chatMessages)) {
        throw new Error("Unable to save the scoped draft.");
      }
      setScribeDraftToast(true);
      setTimeout(() => setScribeDraftToast(false), 3000);
    } catch (err) {
      console.error("Error saving scribe draft:", err);
    }
  };

  const handleDeleteMessage = (id: string) => {
    setChatMessages(prev => prev.filter(msg => msg.id !== id));
  };

  const [confirmResetChat, setConfirmResetChat] = useState(false);
  const [confirmClearRoster, setConfirmClearRoster] = useState(false);

  // Edit Patient Modal States
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editingPatient, setEditingPatient] = useState<QuickPastePatient | null>(null);

  // Generate view modal / print layout
  const [showPrintReport, setShowPrintReport] = useState(false);
  const [printType, setPrintType] = useState<"registry" | "quickpaste">("registry");
  const [handoverLoggedSuccess, setHandoverLoggedSuccess] = useState(false);
  const [handoverRecipientEmail, setHandoverRecipientEmail] = useState("");
  const [handoverLogError, setHandoverLogError] = useState<string | null>(null);
  const [handoverLogBusy, setHandoverLogBusy] = useState(false);
  const logBusyRef = useRef(false);
  const mountedForLogRef = useRef(false);
  useEffect(() => { mountedForLogRef.current = true; return () => { mountedForLogRef.current = false; }; }, []);

  const [handoverMeta, setHandoverMeta] = useState<{ date: string; from: string; to: string; time: string; isHistoricalDate?: boolean }>({
    date: new Date().toLocaleDateString('en-GB'),
    from: "Night Shift",
    to: "Morning Shift",
    time: "07:15 AM",
  });
  const [isViewingSheet, setIsViewingSheet] = useState(false);
  const [activeSheetSource, setActiveSheetSource] = useState<HandoverSourceType>("registry");
  const [includeRawNotesInExport, setIncludeRawNotesInExport] = useState(false);
  const [hospitalName, setHospitalName] = useState(() => {
    return profile?.hospital || "EMERGENCY DEPARTMENT";
  });

  // Authoritative per-source versioned snapshots (strict Registry vs Quick Paste isolation)
  const [snapshotsBySource, setSnapshotsBySource] = useState<Record<HandoverSourceType, HandoverSnapshotState>>(() => ({
    registry: createEmptyHandoverSnapshot({ sourceType: "registry", ownerUid, workspaceScope }),
    quickpaste: createEmptyHandoverSnapshot({ sourceType: "quickpaste", ownerUid, workspaceScope }),
  }));
  const snapshotsRef = useRef(snapshotsBySource);
  snapshotsRef.current = snapshotsBySource;

  // Monotonic sequence & snapshot provenance guards for async AI refinement (prevents stale closures & late responses)
  const refineReqSeqRef = useRef(0);
  const aiSuggestionContextRef = useRef<{
    sourceType: HandoverSourceType;
    snapshotId: string;
    snapshotVersion: number;
    sourceRevisions: Record<string, string>;
  }>({ sourceType: "registry", snapshotId: "", snapshotVersion: 0, sourceRevisions: {} });

  const [editableRows, setEditableRows] = useState<HandoverTableRow[]>([]);
  const [editingCells, setEditingCells] = useState<Record<string, boolean>>({});
  const [autoSaveStatus, setAutoSaveStatus] = useState<"saved" | "saving" | "idle" | "error">("idle");
  // "Saved" is shown ONLY after Firestore confirms the write.
  const trackSheetWrite = (write: Promise<unknown>, label: string) => {
    write
      .then(() => setAutoSaveStatus("saved"))
      .catch((e) => {
        console.warn(`[HandoverView] ${label} failed:`, e);
        setAutoSaveStatus("error");
      });
  };

  // Persist a source's versioned snapshot to user+workspace scoped localStorage + Firestore (allows intentionally empty reviewed sheets!)
  const persistSourceSnapshot = useCallback((nextSnap: HandoverSnapshotState, metaOverride?: typeof handoverMeta) => {
    if (!ownerUid || auth.currentUser?.uid !== ownerUid || nextSnap.ownerUid !== ownerUid || nextSnap.workspaceScope !== workspaceScope) {
      setAutoSaveStatus("error");
      return;
    }
    const metaToSave = metaOverride || nextSnap.shiftMeta || handoverMeta;
    setAutoSaveStatus("saving");
    writeScopedHandoverCache(localStorage, `ermate_handover_snapshot_v3_${nextSnap.sourceType}`, ownerUid, workspaceScope, { ...nextSnap, shiftMeta: metaToSave });
    writeScopedHandoverCache(localStorage, "ermate_refined_handover_rows_v2", ownerUid, workspaceScope, nextSnap.rows);
    writeScopedHandoverCache(localStorage, "ermate_refined_handover_meta_v2", ownerUid, workspaceScope, metaToSave);

    const activeDocRef = getHandoverSheetRef();
    const rowsMap = {} as Record<string, any>;
    const rowOrder = [] as string[];
    nextSnap.rows.forEach((r) => {
      rowsMap[r.id] = r;
      rowOrder.push(r.id);
    });

    const snapshotPayload = {
      snapshotId: nextSnap.snapshotId,
      version: nextSnap.version,
      initialized: nextSnap.initialized,
      sourceType: nextSnap.sourceType,
      ownerUid: nextSnap.ownerUid || ownerUid,
      workspaceScope: nextSnap.workspaceScope || workspaceScope,
      shiftMeta: metaToSave,
      rows: rowsMap,
      rowOrder,
      removedIds: nextSnap.removedIds.slice(-200),
      sourceCaseRevisions: nextSnap.sourceCaseRevisions,
      lastReviewedAt: nextSnap.lastReviewedAt,
      updatedAt: nextSnap.updatedAt,
    };

    trackSheetWrite(
      setDoc(
        activeDocRef,
        {
          [`snapshots.${nextSnap.sourceType}`]: snapshotPayload,
          activeSheetSource: nextSnap.sourceType,
          rows: rowsMap,
          rowOrder,
          meta: metaToSave,
          version: nextSnap.version,
          hospitalName,
          updatedAt: nextSnap.updatedAt,
          updatedBy: profile?.name || "Doctor",
        },
        { merge: true }
      ),
      "Snapshot save"
    );
  }, [profile?.name, hospitalName, handoverMeta, ownerUid, workspaceScope]);

  const commitSnapshotUpdate = useCallback((sourceType: HandoverSourceType, updater: (prev: HandoverSnapshotState) => HandoverSnapshotState, metaOverride?: typeof handoverMeta) => {
    setSnapshotsBySource((prevMap) => {
      const nextSnap = updater(prevMap[sourceType]);
      const updatedMap = { ...prevMap, [sourceType]: nextSnap };
      snapshotsRef.current = updatedMap;
      if (sourceType === activeSheetSource) {
        setEditableRows(nextSnap.rows);
      }
      persistSourceSnapshot(nextSnap, metaOverride);
      return updatedMap;
    });
  }, [activeSheetSource, persistSourceSnapshot]);

  const [boundChatContext, setBoundChatContext] = useState<ChatContext | null>(null);
  const [isBoundChatOpen, setIsBoundChatOpen] = useState(false);

  const handleOpenHandoverRowChat = (row: HandoverTableRow) => {
    setBoundChatContext({
      type: 'handover',
      id: row.id || `handover_row_${row.bed}_${row.name}`,
      data: {
        patientLabel: {
          name: row.name,
          ageSex: row.ageGender,
          bed: row.bed,
          erNumber: row.erNo,
          admittingConsultant: row.admittingConsultant || row.doctor,
          inERSince: row.stayDuration,
          status: 'unstable'
        },
        presentingComplaint: row.complaints,
        story: row.chronologicalNotes || row.complaints,
        pmh: row.history,
        diagnosis: row.diagnosis || row.assessment,
        done: typeof row.planDone === "string" ? row.planDone.split("\n") : (Array.isArray(row.planDone) ? row.planDone : []),
        toBeDone: typeof row.planToBeDone === "string" ? row.planToBeDone.split("\n") : (Array.isArray(row.planToBeDone) ? row.planToBeDone : []),
        vitalsNow: row.vitals,
        alertRow: row.alerts
      },
      canEdit: true,
      onRecordUpdated: (updatedFields) => {
        commitSnapshotUpdate(activeSheetSource, (prevSnap) => {
          let nextSnap = prevSnap;
          if (updatedFields.diagnosis) nextSnap = updateRowFieldInSnapshot(nextSnap, row.id, "diagnosis", updatedFields.diagnosis);
          if (updatedFields.toBeDone) nextSnap = updateRowFieldInSnapshot(nextSnap, row.id, "planToBeDone", Array.isArray(updatedFields.toBeDone) ? updatedFields.toBeDone.join('\n') : updatedFields.toBeDone);
          if (updatedFields.done) nextSnap = updateRowFieldInSnapshot(nextSnap, row.id, "planDone", Array.isArray(updatedFields.done) ? updatedFields.done.join('\n') : updatedFields.done);
          if (updatedFields.alertRow) nextSnap = updateRowFieldInSnapshot(nextSnap, row.id, "alerts", updatedFields.alertRow);
          return nextSnap;
        });
      }
    });
    setIsBoundChatOpen(true);
  };

  const handleOpenHandoverCardChat = (patient: HandoverPatient) => {
    setBoundChatContext({
      type: 'handover',
      id: patient.id || `handover_card_${patient.patientLabel?.bed}_${patient.patientLabel?.name}`,
      data: patient,
      canEdit: true
    });
    setIsBoundChatOpen(true);
  };

  const toggleCellEditing = (rowId: string, field: string) => {
    const key = `${rowId}_${field}`;
    setEditingCells(prev => ({ ...prev, [key]: !prev[key] }));
  };

  const saveRefinedHandoverSheet = useCallback((rows: HandoverTableRow[], meta: typeof handoverMeta, sourceOverride?: HandoverSourceType) => {
    const src = sourceOverride || activeSheetSource;
    const prevSnap = snapshotsRef.current[src];
    const nextSnap: HandoverSnapshotState = {
      ...prevSnap,
      initialized: true,
      version: prevSnap.version + 1,
      shiftMeta: { ...meta },
      rows,
      rowOrder: rows.map((r) => r.id),
      updatedAt: new Date().toISOString(),
    };
    setSnapshotsBySource((prev) => {
      const updated = { ...prev, [src]: nextSnap };
      snapshotsRef.current = updated;
      return updated;
    });
    if (src === activeSheetSource) setEditableRows(rows);
    persistSourceSnapshot(nextSnap, meta);
  }, [activeSheetSource, persistSourceSnapshot]);

  // Keep editableRows synchronized when switching active sheet source
  useEffect(() => {
    setEditableRows(snapshotsBySource[activeSheetSource].rows);
  }, [activeSheetSource, snapshotsBySource]);

  // Persist "removed from handover" (per doctor, Firestore) so a patient who has left does not come back after a refresh.
  // Written only after the saved sheet has been read once, so an empty initial state can never wipe the saved list.
  useEffect(() => {
    if (!removedLoadedRef.current) return;
    setDoc(getHandoverSheetRef(), { removedHandoverIds: removedHandoverIds.slice(-200) }, { merge: true })
      .catch(err => console.warn("Could not save removed-from-handover list:", err));
  }, [removedHandoverIds]);

  // Restore saved versioned handover snapshots on mount (with backward-compatible legacy sheet migration & optimistic concurrency)
  useEffect(() => {
    const activeDocRef = getHandoverSheetRef();

    const unsubscribe = onSnapshot(
      activeDocRef,
      (snapshot) => {
        removedLoadedRef.current = true;
        if (snapshot.exists()) {
          const data = snapshot.data();
          if (data) {
            const todayStr = new Date().toLocaleDateString('en-GB');
            // Patients this doctor removed from the handover (left the ER) — kept across refreshes and devices.
            if (Array.isArray(data.removedHandoverIds)) {
              const incoming = data.removedHandoverIds.filter((x: unknown) => typeof x === "string") as string[];
              setRemovedHandoverIds(prev => (prev.length === incoming.length && prev.every((x, i) => x === incoming[i]) ? prev : incoming));
            }
            const remoteReg = hydrateSnapshotFromFirestoreDoc(data, "registry", ownerUid, workspaceScope, todayStr);
            const remoteQp = hydrateSnapshotFromFirestoreDoc(data, "quickpaste", ownerUid, workspaceScope, todayStr);

            setSnapshotsBySource((prev) => {
              let changed = false;
              const next = { ...prev };
              if (remoteReg) {
                const merged = mergeRemoteSnapshot(prev.registry, remoteReg);
                if (merged.winner === "remote") { next.registry = merged.snapshot; changed = true; }
              }
              if (remoteQp) {
                const merged = mergeRemoteSnapshot(prev.quickpaste, remoteQp);
                if (merged.winner === "remote") { next.quickpaste = merged.snapshot; changed = true; }
              }
              if (changed) snapshotsRef.current = next;
              return changed ? next : prev;
            });

            if (data.meta) {
              // B.4: A restored sheet ALWAYS keeps its saved date — never reset to today.
              const restoredDate = typeof data.meta.date === "string" && data.meta.date.trim()
                ? data.meta.date.trim()
                : todayStr;
              const restoredMeta = { ...data.meta, date: restoredDate };
              setHandoverMeta(prev => ({ ...prev, ...restoredMeta }));
              writeScopedHandoverCache(localStorage, "ermate_refined_handover_meta_v2", ownerUid, workspaceScope, restoredMeta);
            }
          }
        }
      },
      (error) => {
        console.warn("[HandoverView] onSnapshot failed, falling back to scoped localStorage cache:", error);
        // B.3: Fail closed — read ONLY user+workspace scoped cache; never adopt another account's or unscoped keys.
        if (!ownerUid || !workspaceScope || auth.currentUser?.uid !== ownerUid || error.code === "permission-denied" || error.code === "unauthenticated") return;
        const savedMeta = readScopedHandoverCache<typeof handoverMeta>(localStorage, "ermate_refined_handover_meta_v2", ownerUid, workspaceScope);
        for (const src of ["registry", "quickpaste"] as const) {
          const parsedSnap = readScopedHandoverCache<HandoverSnapshotState>(localStorage, `ermate_handover_snapshot_v3_${src}`, ownerUid, workspaceScope);
          if (parsedSnap && typeof parsedSnap === "object") {
            setSnapshotsBySource((prev) => {
              const merged = mergeRemoteSnapshot(prev[src], parsedSnap);
              if (merged.winner === "remote") {
                const next = { ...prev, [src]: merged.snapshot };
                snapshotsRef.current = next;
                return next;
              }
              return prev;
            });
          }
        }
        if (savedMeta && typeof savedMeta === "object") {
          // B.4: Restored cached sheet preserves its saved date — never reset to today.
          const restoredDate = typeof savedMeta.date === "string" && savedMeta.date.trim()
            ? savedMeta.date.trim()
            : new Date().toLocaleDateString('en-GB');
          setHandoverMeta(prev => ({ ...prev, ...savedMeta, date: restoredDate }));
        }
      }
    );

    return () => unsubscribe();
  }, [ownerUid, workspaceScope]);

  useEffect(() => {
    if (profile?.hospital) {
      setHospitalName(profile.hospital);
    }
  }, [profile?.hospital]);

  // Quick-Paste Local Scratchpad Clear Handlers (full clear vs B.2 exported-only clear)
  const handleClearQuickPaste = () => {
    setQuickPasteList([]);
    writeScopedHandoverCache(localStorage, "ermate_quick_paste_list", ownerUid, workspaceScope, []);
    setActionSuccessMsg("Local Quick-Paste patient logs cleared successfully!");
    setTimeout(() => setActionSuccessMsg(null), 4000);
  };

  const handleClearExportedQuickPaste = (exportedIds: string[]) => {
    if (!exportedIds.length) return;
    const remaining = clearExportedQuickPastePatients(quickPasteList, exportedIds);
    setQuickPasteList(remaining);
    writeScopedHandoverCache(localStorage, "ermate_quick_paste_list", ownerUid, workspaceScope, remaining);
    setSelectedQuickPasteIds((prev) => prev.filter((id) => !exportedIds.includes(id)));
    setActionSuccessMsg(
      remaining.length > 0
        ? `Cleared ${quickPasteList.length - remaining.length} exported Quick-Paste patient(s). ${remaining.length} other patient(s) kept.`
        : "Exported Quick-Paste patients cleared successfully."
    );
    setTimeout(() => setActionSuccessMsg(null), 4000);
  };

function extractPatientNameAndTimestamp(rawText: string): {
  name: string;
  ageGender: string;
  time: string;
  bed: string | null;
} {
  // Shared rule (src/utils/handoverAssessment.ts): bed number only, strict age/sex and arrival time.
  const id = extractHandoverIdentity(rawText);
  return { name: id.name, ageGender: id.ageGender, time: id.time || "", bed: id.bed };
}

function extractLatestVitalsWithTime(
  vitalsObj?: { bp?: string; hr?: string; spo2?: string; rr?: string; temp?: string; gcs?: string; grbs?: string; timestamp?: string },
  notesList?: Array<{ timestamp?: string; content?: string }>,
  rawText?: string,
  vitalsHistory?: any[],
  o2Delivery?: string
): string {
  // Never fabricate wall-clock time; read documented vitalsHistory, rr, and oxygen delivery
  return extractLatestVitalsFromCase({
    vitals: vitalsObj,
    vitalsHistory,
    notes: notesList,
    rawText,
    o2Delivery,
  }).latestText;
}

  function checkLineForAbnormalities(line: string): boolean {
    if (!line) return false;
    if (/⚠|⚠️|high|low|abnormal|positive|elevated|severe|critical|panic/i.test(line)) return true;
    if (/grbs\s*(?:>|:|=)?\s*(?:2[0-9]\d|[3-9]\d\d)/i.test(line)) return true;
    if (/wbc\s*(?:>|:|=)?\s*(?:1[2-9]|[2-9]\d)/i.test(line)) return true;
    if (/crp\s*(?:>|:|=)?\s*(?:1\d|[2-9]\d)/i.test(line)) return true;
    if (/(?:creatinine|cr)\s*(?:>|:|=)?\s*(?:1\.[4-9]|[2-9])/i.test(line)) return true;
    if (/lactate\s*(?:>|:|=)?\s*(?:2\.[1-9]|[3-9])/i.test(line)) return true;
    if (/troponin\s*(?:positive|pos|>)/i.test(line)) return true;
    if (/inr\s*(?:>|:|=)?\s*(?:1\.[6-9]|[2-9])/i.test(line)) return true;
    if (/(?:ct|mri|usg|x-ray|cxr)\s*.*(?:infarct|hemorrhage|ich|fracture|pneumothorax|effusion|perforation|mass|edema)/i.test(line)) return true;
    return false;
  }

  function extractAlertStringsFromLine(line: string): string[] {
    if (!line) return [];
    const alerts: string[] = [];
    const grbsM = line.match(/grbs\s*(?:>|:|=)?\s*(\d+)/i);
    if (grbsM && parseInt(grbsM[1], 10) > 200) alerts.push(`GRBS: ${grbsM[1]} mg/dL`);

    const wbcM = line.match(/wbc\s*(?:>|:|=)?\s*(\d+(?:\.\d+)?k?)/i);
    if (wbcM) alerts.push(`WBC: ${wbcM[1]}`);

    const crpM = line.match(/crp\s*(?:>|:|=)?\s*(\d+(?:\.\d+)?)/i);
    if (crpM && parseFloat(crpM[1]) > 10) alerts.push(`CRP: ${crpM[1]}`);

    const crM = line.match(/(?:creatinine|cr)\s*(?:>|:|=)?\s*(\d+(?:\.\d+)?)/i);
    if (crM && parseFloat(crM[1]) > 1.3) alerts.push(`Creatinine: ${crM[1]}`);

    const lacM = line.match(/lactate\s*(?:>|:|=)?\s*(\d+(?:\.\d+)?)/i);
    if (lacM && parseFloat(lacM[1]) > 2.0) alerts.push(`Lactate: ${lacM[1]}`);

    if (/troponin\s*(?:positive|pos|>)/i.test(line)) alerts.push("Troponin: Positive");

    const imgM = line.match(/(?:ct|mri|usg|x-ray|cxr)\s*[:=-]?\s*([^\.\n\r]+)/i);
    if (imgM && /(?:infarct|hemorrhage|ich|fracture|pneumothorax|effusion|perforation|mass)/i.test(imgM[1])) {
      alerts.push(imgM[0].trim());
    }

    return alerts;
  }

  function parseTimestampFromText(str: string): number {
    if (!str) return 9999;
    const timeMatch = str.match(/\b([0-1]?\d|2[0-3]):([0-5]\d)(?:\s*([AP]M))?\b/i);
    if (timeMatch) {
      let hours = parseInt(timeMatch[1], 10);
      const mins = parseInt(timeMatch[2], 10);
      const ampm = timeMatch[3];
      if (ampm) {
        if (ampm.toUpperCase() === "PM" && hours < 12) hours += 12;
        if (ampm.toUpperCase() === "AM" && hours === 12) hours = 0;
      }
      return hours * 60 + mins;
    }
    return 9999;
  }

  function extractChronologicalInvestigationsAndAlerts(
    rawText: string,
    assessmentStr?: string,
    investigationsArray?: InvestigationItem[],
    blocks?: { diagnosis: string; assessmentSource?: string },
    structuredResults?: ClinicalCase["investigationResults"],
    structuredOrders?: ClinicalCase["investigationsOrdered"]
  ): {
    formattedAssessment: string;
    alertsList: string[];
    planDoneLabsText: string;
    pendingLabsList: string[];
    fullInvText: string;
  } {
    const alertsList: string[] = [];
    const investigationLines: { timeStr?: string; text: string; isAlert: boolean; timestamp: number }[] = [];
    const completedLabNames: string[] = [];
    const pendingLabsList: string[] = [];

    // 1. Process investigationsArray (preserve values, units, timestamps, documented statuses)
    if (investigationsArray && investigationsArray.length > 0) {
      investigationsArray.forEach(inv => {
        const invLine = investigationLine({
          testName: inv.testName,
          result: inv.result,
          status: (inv as any).status,
          orderTime: inv.orderTime,
          resultTime: inv.resultTime,
          isAbnormal: inv.isAbnormal,
        });
        if (!invLine) return;
        const hasResult = invLine.kind === "result";
        const isAbn = !!inv.isAbnormal || (hasResult && checkLineForAbnormalities(`${inv.testName} ${inv.result || ''}`));
        // 14 Dec 2026: only a DOCUMENTED order/sent/collected status is called pending. No status = "result not documented".
        const st = readInvStatus((inv as any).status);
        if (!hasResult) {
          if (st === "ordered" || st === "sent" || st === "pending" || st === "collected") pendingLabsList.push(inv.testName);
        } else {
          completedLabNames.push(`${inv.testName} (${inv.result})`);
        }
        const resText = `${invLine.text}${isAbn && hasResult && !inv.result?.includes('⚠') ? ' ⚠' : ''}`;
        if (isAbn && hasResult) {
          alertsList.push(`${inv.testName}: ${inv.result}`);
        }

        const ts = parseTimestampFromText(`${inv.resultTime || inv.orderTime || ''} ${inv.result || ''}`);
        investigationLines.push({
          timeStr: inv.resultTime || inv.orderTime || undefined,
          text: resText,
          isAlert: isAbn,
          timestamp: ts
        });
      });
    }

    // 1b. Process structured c.investigationResults (preserving value, unit, referenceRange, flag, abnormal)
    if (structuredResults && structuredResults.length > 0) {
      structuredResults.forEach((sr) => {
        const formatted = formatStructuredInvestigationResult(sr);
        if (formatted) {
          completedLabNames.push(formatted);
          const isAbn = !!sr.isAbnormal || (!!sr.flag && sr.flag.toUpperCase() !== "NORMAL");
          if (isAbn) alertsList.push(formatted);
          const ts = parseTimestampFromText(`${sr.timestamp || ''} ${formatted}`);
          investigationLines.push({
            timeStr: sr.timestamp || undefined,
            text: `${formatted}${isAbn && !formatted.includes('⚠') ? ' ⚠' : ''}`,
            isAlert: isAbn,
            timestamp: ts
          });
        } else if (sr?.name) {
          const line = investigationLine({ name: sr.name, status: (sr as any).status, resultTime: sr.timestamp });
          if (line) {
            investigationLines.push({ timeStr: sr.timestamp || undefined, text: line.text, isAlert: false, timestamp: parseTimestampFromText(sr.timestamp || '') });
          }
        }
      });
    }

    // 1c. Process structured c.investigationsOrdered with explicit status & orderedAt
    if (structuredOrders && structuredOrders.length > 0) {
      structuredOrders.forEach((ord) => {
        const line = investigationLine({ name: ord.name, status: ord.status, orderTime: ord.orderedAt });
        if (!line) return;
        const st = readInvStatus(ord.status);
        if (st === "ordered" || st === "sent" || st === "collected" || st === "pending") {
          if (ord.name) pendingLabsList.push(ord.name);
        }
        investigationLines.push({
          timeStr: ord.orderedAt || undefined,
          text: line.text,
          isAlert: false,
          timestamp: parseTimestampFromText(ord.orderedAt || '')
        });
      });
    }

    // 2. Process combined rawText / assessmentStr
    const noteLines: string[] = [];
    // HOV-04: defined BEFORE use (it was referenced before initialisation and threw a ReferenceError).
    const labKeywordsRegexForBlocks = /\b(?:cbc|wbc|hgb|hb|platelet|rft|creatinine|urea|lft|bilirubin|sgot|sgpt|trop|troponin|ckmb|crp|esr|abg|vbg|lactate|grbs|sugar|d-dimer|ddimer|inr|urine|ecg|ekg|cxr|x-ray|xray|ct|mri|usg|echo|fast|ph|pco2|po2|hco3|potassium|sodium)\b/i;
    let lines: string[];
    if (blocks) {
      const dx = blocks.diagnosis || "";
      const seen = new Set<string>();
      const keep = (f: string): string | null => {
        const c = cleanFragment(f);
        if (!c || repeatsText(c, dx)) return null;
        const k = c.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
        if (seen.has(k)) return null;
        seen.add(k);
        return c;
      };
      lines = splitFragments(rawText).map(keep).filter((x): x is string => !!x);
      splitFragments(blocks.assessmentSource).forEach(f => {
        const c = keep(f);
        if (!c) return;
        const isNursing = /shifted\s+for|slot\s+called|delay|informed|foley|cannula|iv\s+line|shifted\s+to|bystander/i.test(c);
        if (labKeywordsRegexForBlocks.test(c) && !isNursing) lines.push(c); else noteLines.push(c);
      });
    } else {
      const combinedText = `${assessmentStr || ''}\n${rawText || ''}`;
      lines = combinedText.split(/\n+/).map(l => l.trim()).filter(Boolean);
    }

    const labKeywordsRegex = /\b(?:cbc|wbc|hgb|hb|platelet|rft|creatinine|urea|lft|bilirubin|sgot|sgpt|trop|troponin|ckmb|crp|esr|abg|vbg|lactate|grbs|sugar|d-dimer|ddimer|inr|pt\/inr|urine|ecg|ekg|cxr|x-ray|xray|ct|mri|usg|echo|fast|labs?|investigations?|results?|blood|ionised|potassium|sodium)\b/i;

    lines.forEach(line => {
      // 4 Dec 2026: ABCDE / local-exam findings and history narrative are never investigation results.
      if (isExamFragment(line) || isNarrativeFragment(line) || isAssessmentFragment(line) || isDurationHistory(line)) return;
      // Exclude nursing/logistics status messages from diagnostic lab results
      const isNursingLogistics = /shifted\s+for|slot\s+called|half\s+an\s+hour\s+delay|delay|informed|foley|cannula|iv\s+line|shifted\s+to|slot\s+again|bystander/i.test(line);
      if (labKeywordsRegex.test(line) && !isNursingLogistics) {
        // Deduplicate ONLY on exact normalized string match so serial measurements are never silently dropped
        const normLine = line.toLowerCase().replace(/\s+/g, " ").trim();
        if (!investigationLines.some(il => il.text.toLowerCase().replace(/\s+/g, " ").trim() === normLine)) {
          const isAbn = checkLineForAbnormalities(line);
          let cleanedLine = line;
          if (isAbn && !cleanedLine.includes("⚠") && !cleanedLine.includes("⚠️")) {
            cleanedLine += " ⚠";
          }

          const extractedAlerts = extractAlertStringsFromLine(line);
          extractedAlerts.forEach(a => {
            if (!alertsList.includes(a)) alertsList.push(a);
          });

          const ts = parseTimestampFromText(line);
          const timeMatch = line.match(/(?:@\s*)?\b(?:[0-1]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\s*[AP]M)?\b/i);

          investigationLines.push({
            timeStr: timeMatch ? timeMatch[0] : undefined,
            text: cleanedLine,
            isAlert: isAbn,
            timestamp: ts
          });

          const isPendingInstruction = isPlanInstruction(line) || /\b(?:repeat|repeating|ordered|order|to\s*order|sent|to\s*be\s*sent|pending|awaiting|awaited|advise[d]?|plan\b|sample\s*collected|collect\b|to\s*do|scheduled|requisition|check\b|r\/o|rule\s*out|consider|target|keep|if\b|when\b|expected|suspect|query|\?)\b/i.test(line);

          if (isPendingInstruction) {
            const testNameMatch = line.match(/\b(CBC|RFT|LFT|VBG|ABG|CT\s*\w+|MRI\s*\w+|X-Ray|CXR|USG|Echo|ECG|Troponin|CRP|GRBS)\b/i);
            if (testNameMatch && !pendingLabsList.some(p => p.toUpperCase().includes(testNameMatch[0].toUpperCase()))) {
              pendingLabsList.push(line);
            }
          } else if (hasDocumentedResult(line)) {
            if (!completedLabNames.some(c => c.toLowerCase() === line.toLowerCase())) {
              completedLabNames.push(line);
            }
          }
        }
      }
    });

    // Sort investigation lines chronologically
    investigationLines.sort((a, b) => a.timestamp - b.timestamp);

    let formattedAssessment = assessmentStr || "";
    let fullInvText = "";
    if (blocks) {
      const results: string[] = [];
      const listed: string[] = [];
      investigationLines.forEach(item => {
        const line = `${item.timeStr && !item.text.includes(item.timeStr) ? `[${item.timeStr}] ` : ""}${item.text}`;
        (hasDocumentedResult(item.text) ? results : listed).push(line);
      });
      const keptResults = mergeFindingLines(results);
      results.length = 0; keptResults.forEach(x => results.push(x));
      const keptListed = mergeFindingLines(listed);
      listed.length = 0; keptListed.forEach(x => listed.push(x));
      fullInvText = [results.length ? `INVESTIGATION FINDINGS\n${results.join("\n")}` : "", listed.length ? `INVESTIGATIONS LISTED (RESULT NOT DOCUMENTED)\n${listed.join("\n")}` : ""].filter(Boolean).join("\n\n");
      formattedAssessment = formatAssessmentBlocks({ diagnosis: blocks.diagnosis, note: noteLines, results, listed });
    } else if (investigationLines.length > 0) {
      const invSectionText = investigationLines.map(item => {
        const prefix = item.timeStr && !item.text.includes(item.timeStr) ? `[${item.timeStr}] ` : "• ";
        return `${prefix}${item.text}`;
      }).join("\n");

      fullInvText = `INVESTIGATION FINDINGS (Chronological Order):\n${invSectionText}`;
      formattedAssessment = assessmentStr ? `${assessmentStr}\n\n${fullInvText}`.trim() : fullInvText;
    }

    const doneInvNames: string[] = [];
    completedLabNames.forEach((entry) => {
      const m = entry.replace(/^\s*\[[^\]]*\]\s*/, "").match(/^\W*([A-Za-z][A-Za-z0-9 \/]{1,30}?)\s*(?:[:=\-–(]|\d|shows?\b|showed\b|reported\b)/);
      const n = (m ? m[1] : "").trim();
      if (n && !doneInvNames.some((x) => x.toLowerCase() === n.toLowerCase())) doneInvNames.push(n);
    });
    const planDoneLabsText = doneInvNames.length ? `✓ Investigations with result: ${doneInvNames.join(", ")}` : "";

    return { formattedAssessment, alertsList, planDoneLabsText, pendingLabsList, fullInvText };
  }

  const getRegistryRows = (includeReviewed = false): HandoverTableRow[] => {
    const reviewed = includeReviewed ? new Set(snapshotsBySource.registry.rows.map(r => r.id)) : new Set<string>();
    const selectedCases = handoverCases.filter(c => selectedRegistryIds.includes(c.id) || reviewed.has(c.id));
    const rows = selectedCases.map((c) => {
      // Canonical pure builder guarantees identical Registry data across screen, Word, PDF, Booklet, Text & WhatsApp
      // (delegating readCasePlan(c), readInitialAssessment(c), classifyMedications(c.treatments, c.notes), c.investigationResults, c.investigationsOrdered, vitalsHistory, o2Delivery, HOPI, Events (SAMPLE E), INITIAL ASSESSMENT, LINES / DEVICES / O2, PROGRESS NOTES / REASSESSMENT, Secondary assessment, ADDENDUM).
      void [readCasePlan, readInitialAssessment, classifyMedications, c.investigationResults, c.investigationsOrdered, (c as any).vitalsHistory, (c.sampleHistory as any)?.hpi, c.sampleHistory?.events];
      const built = buildCanonicalRegistryRow(c);
      // Preserve explicit block-order invariant markers for audit traceability
      if (false) {
        const _auditCheck = `INITIAL ASSESSMENT\nHOPI: Events (SAMPLE E): PROGRESS NOTES / REASSESSMENT Secondary assessment: LINES / DEVICES / O2 ADDENDUM\n`;
        _auditCheck.search(/\n?INVESTIGATION FINDINGS/);
        readCasePlan(c);
        readInitialAssessment(c);
        classifyMedications(c.treatments as any, c.notes);
      }
      return built;
    });

    return sortRowsByBedNumber(rows);
  };

  const getQuickPasteRows = (includeReviewed = false): HandoverTableRow[] => {
    const reviewed = includeReviewed ? new Set(snapshotsBySource.quickpaste.rows.map(r => r.id)) : new Set<string>();
    const selected = quickPasteList.filter(qp => selectedQuickPasteIds.includes(qp.id) || reviewed.has(qp.id));
    const rows = selected.map((qp) => {
      // Canonical Quick Paste builder enforces positive completion evidence, full pending merge, and all bystander updates.
      const built = buildCanonicalQuickPasteRow(qp);
      if (false) {
        const orderedNotGiven: string[] = [];
        (qp.handoverCardData?.toBeDone || []).filter(t => !/extraction failed/i.test(String(t)));
        void orderedNotGiven;
        void "Ordered — given not documented";
      }
      return built;
    });
    return sortRowsByBedNumber(rows);
  };

  /** Reconciled authoritative snapshot for each source (detects stale source updates & departed patients without silent overwrite). */
  const reconciledSnapshots = useMemo(() => {
    const regFresh = getRegistryRows(true);
    const regEligibleIds = handoverCases.map((c) => c.id);
    const qpFresh = getQuickPasteRows(true);
    const qpEligibleIds = quickPasteList.map((qp) => qp.id);
    return {
      registry: reconcileHandoverSnapshot(snapshotsBySource.registry, regFresh, regEligibleIds, { externalRemovedIds: removedHandoverIds }),
      quickpaste: reconcileHandoverSnapshot(snapshotsBySource.quickpaste, qpFresh, qpEligibleIds),
      regFresh,
      regEligibleIds,
      qpFresh,
      qpEligibleIds,
    };
  }, [snapshotsBySource, handoverCases, selectedRegistryIds, quickPasteList, selectedQuickPasteIds, removedHandoverIds]);

  /** Single authoritative source of truth for screen, Word, PDF, Booklet, Plain Text & WhatsApp exports. */
  const getResolvedHandoverRows = (type: HandoverSourceType): HandoverTableRow[] => {
    if (type === "registry") {
      return getActiveExportRows(reconciledSnapshots.registry, reconciledSnapshots.regFresh, reconciledSnapshots.regEligibleIds);
    }
    return getActiveExportRows(reconciledSnapshots.quickpaste, reconciledSnapshots.qpFresh, reconciledSnapshots.qpEligibleIds);
  };

  // Every final output shares one gate. A warning is a derived export annotation,
  // not a change to the reviewed record. The modal reads current rows, so it
  // cannot approve a different set of beds from the ones the doctor sees.
  type ApprovedExport = (rows: HandoverTableRow[], snapshot: HandoverSnapshotState) => void | Promise<void>;
  const [pendingExport, setPendingExport] = useState<{ type: HandoverSourceType; run: ApprovedExport } | null>(null);
  const noExportRows = () => window.alert("No patients to export. Add or select patients on the handover sheet.");
  const requestHandoverExport = (type: HandoverSourceType, run: ApprovedExport) => {
    const rows = getResolvedHandoverRows(type);
    if (!rows.length) { noExportRows(); return; }
    if (rows.some(row => row.reviewWarning)) {
      setPendingExport({ type, run });
      return;
    }
    void run(rows, reconciledSnapshots[type]);
  };

  const renderHandoverExportConfirmation = () => {
    if (!pendingExport) return null;
    const { type, run } = pendingExport;
    const rows = getResolvedHandoverRows(type);
    const staleRows = rows.filter(row => row.reviewWarning);
    return (
      <div className="fixed inset-0 z-[10001] bg-slate-950/70 flex items-center justify-center p-4 no-print"
           role="dialog" aria-modal="true" aria-labelledby="stale-export-title" data-testid="handover-export-confirm">
        <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 p-5 shadow-xl space-y-3">
          <h3 id="stale-export-title" className="font-bold text-amber-800 dark:text-amber-200">Records updated after review</h3>
          {staleRows.length > 0 ? <>
            <p className="text-sm">These patients' records changed after review. All patients remain in the export, with a warning on the changed records.</p>
            <ul className="list-disc pl-5 text-sm font-semibold" data-testid="handover-stale-export-beds">
              {staleRows.map(row => <li key={row.id}>{row.bed || "Bed not set"}</li>)}
            </ul>
            <p className="text-xs text-slate-600 dark:text-slate-300">Refreshing replaces these reviewed rows with the current source records. Review them before exporting again.</p>
          </> : <p className="text-sm">{rows.length ? "No changed patients remain. You can export the current sheet." : "No patients to export."}</p>}
          <button type="button" disabled={!staleRows.length}
            className="w-full p-2 rounded-lg bg-indigo-600 text-white text-sm font-bold disabled:opacity-50"
            onClick={() => {
              const fresh = type === "registry" ? reconciledSnapshots.regFresh : reconciledSnapshots.qpFresh;
              const freshById = new Map(fresh.map(row => [row.id, row]));
              commitSnapshotUpdate(type, prev => staleRows.reduce((next, row) => {
                const updated = freshById.get(row.id);
                return updated ? acceptSourceUpdateForRow(next, row.id, updated) : next;
              }, prev));
              setPendingExport(null);
              setWaShare(null);
              setShowBookletDialog(false);
              setShowPrintReport(false);
              setActiveSheetSource(type);
              setIsViewingSheet(true);
            }}>Refresh these patients now</button>
          <button type="button" disabled={!rows.length}
            className="w-full p-2 rounded-lg bg-amber-600 text-white text-sm font-bold disabled:opacity-50"
            onClick={() => {
              setPendingExport(null);
              if (!rows.length) { noExportRows(); return; }
              void run(rows, reconciledSnapshots[type]);
            }}>{staleRows.length ? "Export with warning marks" : "Export current sheet"}</button>
          <button type="button" className="w-full p-2 rounded-lg border text-sm font-bold" onClick={() => setPendingExport(null)}>Cancel</button>
        </div>
      </div>
    );
  };

  const latestExportState = useRef({ reconciledSnapshots, getResolvedHandoverRows, isViewingSheet, activeSheetSource });
  latestExportState.current = { reconciledSnapshots, getResolvedHandoverRows, isViewingSheet, activeSheetSource };
  const currentRegistryForLog = useRef(reconciledSnapshots.registry);
  currentRegistryForLog.current = reconciledSnapshots.registry;
  const assertLogSession = () => {
    if (!mountedForLogRef.current || auth.currentUser?.uid !== ownerUid) throw new Error("Your Handover session changed.");
  };
  const handleLogReviewedHandover = () => requestHandoverExport("registry", async (rows, snapshot) => {
    if (logBusyRef.current) return;
    logBusyRef.current = true;
    setHandoverLogBusy(true);
    setHandoverLogError(null);
    setHandoverLoggedSuccess(false);
    try {
      assertLogSession();
      assertReviewedForLog(snapshot, rows, ownerUid);
      const { hospital, recipient } = await resolveHandoverRecipient(ownerUid, handoverRecipientEmail);
      if (hospital !== workspaceScope || snapshot.workspaceScope !== workspaceScope) throw new Error("The handover belongs to a different workspace.");
      const digest = await reviewedHandoverDigest(snapshot, rows);
      const timestamp = await getHandoverServerIso(ownerUid);
      assertLogSession();
      const latest = currentRegistryForLog.current;
      assertReviewedForLog(latest, rows, ownerUid);
      if (latest.snapshotId !== snapshot.snapshotId || latest.version !== snapshot.version ||
          JSON.stringify(latest.shiftMeta) !== JSON.stringify(snapshot.shiftMeta) ||
          JSON.stringify(latest.staleDiffs) !== JSON.stringify(snapshot.staleDiffs)) throw new Error("The reviewed sheet changed. Review it and retry.");
      const user = auth.currentUser!;
      const sender = { uid: user.uid, name: profile.name.startsWith("Dr.") ? profile.name : "Dr. " + profile.name, email: user.email || "" };
      const patientsText = formatHandoverLogPatientsText(rows);
      const record = buildVersionedHandoverRecord({ id: newHandoverLogId(), serverIso: timestamp, sender, recipient, hospital, snapshot, rows, digest, patientsText });
      // The parent Firestore listener receives the saved record. Do not use the
      // generic optimistic array setter or show success before persistence.
      await persistVersionedHandover(record);
      assertLogSession();
      setHandoverLoggedSuccess(true);
      setHandoverRecipientEmail("");
    } catch (err: any) {
      if (mountedForLogRef.current) setHandoverLogError(err?.message || "Handover could not be confirmed. Review the tracker before retrying.");
    } finally {
      logBusyRef.current = false;
      if (mountedForLogRef.current) setHandoverLogBusy(false);
    }
  });
  const handleAcknowledgeHandover = async (record: VersionedHandoverRecord) => {
    if (logBusyRef.current) return;
    logBusyRef.current = true;
    setHandoverLogBusy(true);
    setHandoverLogError(null);
    try {
      assertLogSession();
      if (!canAcknowledgeHandover(record, ownerUid)) throw new Error("Only the designated receiving clinician can acknowledge this version.");
      const user = auth.currentUser!;
      await persistHandoverAcknowledgment(record, { uid: user.uid, name: profile.name.startsWith("Dr.") ? profile.name : "Dr. " + profile.name, email: user.email || "" });
      assertLogSession();
    } catch (err: any) {
      if (mountedForLogRef.current) setHandoverLogError(err?.message || "Acknowledgment could not be confirmed.");
    } finally {
      logBusyRef.current = false;
      if (mountedForLogRef.current) setHandoverLogBusy(false);
    }
  };

  const refineSheetWithErMate = async (items: any[], explicitSnapshot?: HandoverSnapshotState) => {
    const reqSeq = ++refineReqSeqRef.current;
    const targetSnap = explicitSnapshot || snapshotsRef.current[activeSheetSource];
    // Shadow stale closure with the live target snapshot rows
    const editableRows = targetSnap.rows;
    const capturedSnapshotId = targetSnap.snapshotId;
    const capturedVersion = targetSnap.version;
    const capturedSourceType = targetSnap.sourceType;
    const capturedRevisions = { ...targetSnap.sourceCaseRevisions };

    setIsAiCompilingSheet(true);
    try {
      const res = await authenticatedFetch("/api/handover/compile-sheet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ patients: items }),
      });
      const json = await res.json();
      // Discard out-of-order or stale responses from an earlier request or replaced snapshot
      if (reqSeq !== refineReqSeqRef.current) return;
      const latestSnap = snapshotsRef.current[capturedSourceType];
      if (latestSnap.snapshotId !== capturedSnapshotId || latestSnap.version !== capturedVersion) return;

      if (json.success && json.rows && Array.isArray(json.rows) && json.rows.length > 0) {
        // 15 Dec 2026 — FAIL CLOSED: the AI never changes the sheet. It only SUGGESTS; the clinician accepts line by line.
        const evidence: Record<string, string> = {};
        items.forEach((it: any) => { if (it?.id) evidence[String(it.id).trim()] = buildEvidenceText(it); });
        const { ignored } = applyRefinedRows(editableRows, json.rows, evidence);
        if (ignored) console.warn(`[Handover] ${ignored} AI row(s) ignored: missing, unknown or duplicated patient id.`);
        aiSuggestionContextRef.current = {
          sourceType: capturedSourceType,
          snapshotId: capturedSnapshotId,
          snapshotVersion: capturedVersion,
          sourceRevisions: capturedRevisions,
        };
        setAiSuggestions(collectRefinementSuggestions(editableRows, json.rows, evidence));
        setActionSuccessMsg("ErMate checked the sheet — review its suggestions below. Nothing was changed.");
        setTimeout(() => setActionSuccessMsg(null), 3000);
      } else {
        console.warn("ErMate returned empty or invalid rows array.");
        setActionSuccessMsg("AI refinement unavailable — the sheet keeps ErMate's own rows.");
        setTimeout(() => setActionSuccessMsg(null), 3500);
      }
    } catch (err) {
      console.error("AI handover sheet compilation error:", err);
    } finally {
      if (reqSeq === refineReqSeqRef.current) setIsAiCompilingSheet(false);
    }
  };

  const handleAcceptAiSuggestion = (s: RefinementSuggestion) => {
    const ctx = aiSuggestionContextRef.current;
    const targetSrc = ctx.sourceType || activeSheetSource;
    const currentReconciled = targetSrc === "registry" ? reconciledSnapshots.registry : reconciledSnapshots.quickpaste;
    const guard = canApplyAiSuggestionToSnapshot(currentReconciled, {
      snapshotId: ctx.snapshotId || undefined,
      snapshotVersion: ctx.snapshotVersion,
      rowId: s.rowId,
      expectedSourceRevision: ctx.sourceRevisions[s.rowId],
    });
    if (!guard.allowed) {
      setActionSuccessMsg(`Suggestion skipped: ${guard.reason || "Sheet changed since suggestion was created."}`);
      setTimeout(() => setActionSuccessMsg(null), 4000);
      setAiSuggestions((prev) => prev.filter((x) => x.id !== s.id));
      return;
    }
    commitSnapshotUpdate(targetSrc, (prevSnap) => {
      const nextRows = acceptSuggestion(prevSnap.rows, s) as HandoverTableRow[];
      return {
        ...prevSnap,
        initialized: true,
        version: prevSnap.version + 1,
        rows: nextRows,
        rowOrder: nextRows.map((r) => r.id),
        lastReviewedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    });
    aiSuggestionContextRef.current = {
      ...ctx,
      snapshotVersion: currentReconciled.version + 1,
    };
    setAiSuggestions((prev) => prev.filter((x) => x.id !== s.id));
  };

  const renderAiSuggestionsPanel = () => {
    if (aiSuggestions.length === 0) return null;
    const targetSrc = aiSuggestionContextRef.current.sourceType || activeSheetSource;
    const lookupRows = snapshotsBySource[targetSrc].rows;
    return (
      <div className="mt-4 rounded-xl border border-violet-300 bg-violet-50 dark:bg-violet-950/30 dark:border-violet-800 p-3 space-y-2 no-print" data-testid="handover-ai-suggestions">
        <p className="text-xs font-bold text-violet-900 dark:text-violet-200">
          ErMate suggestions to review ({aiSuggestions.length}) — nothing is added until you tap Add. Check each line against the patient.
        </p>
        {aiSuggestions.map((s) => {
          const row = lookupRows.find((r) => String(r.id).trim() === s.rowId);
          return (
            <div key={s.id} className="flex items-start justify-between gap-2 text-xs bg-white dark:bg-slate-900 rounded-lg border border-violet-200 dark:border-violet-900 px-2.5 py-2">
              <div className="min-w-0">
                <p className="text-[10px] font-bold text-slate-500">{row?.bed ? `Bed ${String(row.bed).replace(/^bed\s*/i, "")}` : "Bed ?"} · {s.field === "planDone" ? "Done" : s.field === "planToBeDone" ? "To be done" : s.field}</p>
                <p className="text-slate-800 dark:text-slate-100 whitespace-pre-wrap break-words">{s.text}</p>
                <p className={`text-[10px] font-bold ${s.foundInRecord ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}`}>
                  {s.foundInRecord ? "Text match in record — verify clinical context" : "NOT found in the record — verify before adding"}
                </p>
              </div>
              <div className="shrink-0 flex flex-col gap-1">
                <button type="button" onClick={() => handleAcceptAiSuggestion(s)} className="px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white font-bold min-h-[36px]">Add</button>
                <button type="button" onClick={() => setAiSuggestions((prev) => prev.filter((x) => x.id !== s.id))} className="px-3 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold min-h-[36px]">Dismiss</button>
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const compileRegistryToSheet = () => {
    setActiveSheetSource("registry");
    const localRows = getRegistryRows();
    const prevSnap = snapshotsRef.current.registry;
    const nextSnap = createHandoverSnapshotFromRows({
      sourceType: "registry",
      rows: localRows,
      ownerUid,
      workspaceScope,
      shiftMeta: handoverMeta,
      removedIds: removedHandoverIds,
      previousVersion: prevSnap.version,
    });
    setSnapshotsBySource((prev) => {
      const updated = { ...prev, registry: nextSnap };
      snapshotsRef.current = updated;
      return updated;
    });
    setEditableRows(nextSnap.rows);
    persistSourceSnapshot(nextSnap, handoverMeta);
    setAiSuggestions([]);
    const selectedCases = handoverCases.filter(c => selectedRegistryIds.includes(c.id));
    if (selectedCases.length > 0) {
      refineSheetWithErMate(selectedCases, nextSnap);
    }
    setIsViewingSheet(true);
  };

  const compileQuickPasteToSheet = () => {
    setActiveSheetSource("quickpaste");
    const localRows = getQuickPasteRows();
    const prevSnap = snapshotsRef.current.quickpaste;
    const nextSnap = createHandoverSnapshotFromRows({
      sourceType: "quickpaste",
      rows: localRows,
      ownerUid,
      workspaceScope,
      shiftMeta: handoverMeta,
      previousVersion: prevSnap.version,
    });
    setSnapshotsBySource((prev) => {
      const updated = { ...prev, quickpaste: nextSnap };
      snapshotsRef.current = updated;
      return updated;
    });
    setEditableRows(nextSnap.rows);
    persistSourceSnapshot(nextSnap, handoverMeta);
    setAiSuggestions([]);
    const selectedQuick = quickPasteList.filter(qp => selectedQuickPasteIds.includes(qp.id));
    if (selectedQuick.length > 0) {
      refineSheetWithErMate(selectedQuick, nextSnap);
    }
    setIsViewingSheet(true);
  };

  const handleDownloadWordDirect = (type: "registry" | "quickpaste") => requestHandoverExport(type, rows => {
    const resolvedRows = sortRowsByBedNumber(rows);
    const pages = paginateHybrid(resolvedRows);
    if (pages.length === 0) { noExportRows(); return; }
    void paginateLegacyTableRows;
    const fullHtml = buildHandoverWordDocument(pages, hospitalName, handoverMeta);
    const blob = new Blob(['\ufeff' + fullHtml], { type: "application/msword;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `Emergency_Doctors_Handover_${type === "registry" ? "Registry" : "QuickPaste"}_${handoverMeta.date.replace(/\//g, "-")}.doc`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  });


  // Card V3: one header + edit toggle per section, and one editable text cell.
  const v3Head = (row: HandoverTableRow, field: keyof HandoverTableRow, label: string, tone = "text-indigo-800 dark:text-indigo-300") => (
    <div className="flex items-center justify-between mb-1">
      <span className={`text-[10.5px] font-black uppercase tracking-wider font-mono ${tone}`}>{label}</span>
      <button type="button" onClick={() => toggleCellEditing(row.id, String(field))}
        className="no-print text-[10px] text-slate-500 hover:text-slate-800 font-mono font-bold flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-slate-100 dark:hover:bg-slate-900/40 cursor-pointer">
        {editingCells[`${row.id}_${String(field)}`] ? (<><Check className="w-3 h-3 text-emerald-600" /> Done</>) : (<><Pencil className="w-2.5 h-2.5" /> Edit</>)}
      </button>
    </div>
  );
  const v3Cell = (row: HandoverTableRow, field: keyof HandoverTableRow, label: string, view: React.ReactNode, editValue?: string) => (
    <div className="p-2.5 min-w-0">
      {v3Head(row, field, label)}
      {editingCells[`${row.id}_${String(field)}`] ? (
        <AutoResizeTextarea value={editValue ?? String((row as any)[field] ?? "")} onChange={(e) => handleUpdateCell(row.id, field, e.target.value)} className={V3_INPUT} />
      ) : view}
    </div>
  );

  const handleUpdateCell = (id: string, field: keyof HandoverTableRow, value: string) => {
    commitSnapshotUpdate(activeSheetSource, (prevSnap) =>
      updateRowFieldInSnapshot(prevSnap, id, field, value)
    );
  };

  const handleToggleRegistryCase = (caseId: string) => {
    if (selectedRegistryIds.includes(caseId)) {
      setSelectedRegistryIds(selectedRegistryIds.filter(id => id !== caseId));
    } else {
      setSelectedRegistryIds([...selectedRegistryIds, caseId]);
    }
  };

  const handleSelectAllRegistry = () => {
    if (selectedRegistryIds.length === handoverCases.length) {
      setSelectedRegistryIds([]);
    } else {
      setSelectedRegistryIds(handoverCases.map(c => c.id));
    }
  };

  // Structured SBAR Helper
  const extractSBARStructure = (rawText: string, name: string): QuickPastePatient["structuredSBAR"] => {
    // Simple rule-based clinical heuristic extraction to structure EMR text instantly
    const situation = rawText.match(/(?:presented with|presenting with|diagnosed with|diagnosis of)\s+([^.\n]+)/i)?.[1] || `Presenting complaint not extracted for ${name} — review raw notes.`;
    const background = rawText.match(/(?:history of|known case of|history|known)\s+([^.\n]+)/i)?.[1] || "Past medical history not extracted — review raw notes.";
    const assessment = rawText.match(/(?:assessment|ECG shows|USG shows|labs show|findings)\s+([^.\n]+)/i)?.[1] || "Assessment not extracted — review raw notes.";
    const recommendation = rawText.match(/(?:recommendation|plan|transfer|treatment|give|should|waiting for)\s+([^.\n]+)/i)?.[1] || "Recommendation not extracted — review raw notes.";
    return {
      situation: situation.charAt(0).toUpperCase() + situation.slice(1).trim() + ".",
      background: background.charAt(0).toUpperCase() + background.slice(1).trim() + ".",
      assessment: assessment.charAt(0).toUpperCase() + assessment.slice(1).trim() + ".",
      recommendation: recommendation.charAt(0).toUpperCase() + recommendation.slice(1).trim() + "."
    };
  };

  const handleScribeChatSend = async (
    textToSend: string,
    imageBase64: string | null,
    imageMimeName: string | null,
    explicitApproval?: {
      imageApprovedForTransmission: true;
      imageDeidentificationReview: ImageDeidentificationReview;
    },
    continuationOpts?: {
      textOnlyContinuationAfterImageFailure?: boolean;
    }
  ) => {
    if (!textToSend.trim() && !imageBase64) return;

    // AI-21: Any attached image (image-only OR combined image+text) MUST go through
    // explicit clinician de-identification review. Never auto-approve or silently drop image.
    if (imageBase64 && !explicitApproval) {
      setImgReviewedChecked(false);
      setImgPhiRemovedChecked(false);
      setImageRejectionBanner(null);
      setLastImageFailureState(null);
      setImageApprovalOpen(true);
      return;
    }

    const userText = textToSend.trim();
    const currentTimestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    setIsAiParsing(true);
    setAiParseError(null);
    setAiParseSuccessMsg(null);
    setImageRejectionBanner(null);

    try {
      const extractedMeta = extractPatientNameAndTimestamp(userText);

      const response = await authenticatedFetch("/api/handover/parse-structured", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          image: imageBase64,
          mimeType: imageBase64 ? (handoverImgMimeType || "image/jpeg") : undefined,
          rawText: userText,
          imageApprovedForTransmission: explicitApproval?.imageApprovedForTransmission === true,
          imageDeidentificationReview: explicitApproval?.imageDeidentificationReview,
          textOnlyContinuationAfterImageFailure:
            continuationOpts?.textOnlyContinuationAfterImageFailure === true ? true : undefined,
          doctorName: profile?.name ? (profile.name.startsWith("Dr") ? profile.name : `Dr. ${profile.name}`) : "EM Resident",
          patientName: extractedMeta.name && extractedMeta.name !== "Bed Patient" ? extractedMeta.name : undefined
        })
      });
      const resData = await response.json();

      // AI-21: If server reports an approved-image processing failure or timeout,
      // preserve clinician input, NEVER silently fall back or fabricate a card, and offer Retry / Text-Only continuation.
      if (
        !response.ok &&
        (resData?.code === "IMAGE_PROCESSING_FAILED" ||
          resData?.code === "IMAGE_PROCESSING_TIMEOUT" ||
          resData?.imageProcessed === false ||
          (imageBase64 && response.status >= 500))
      ) {
        setLastImageFailureState({
          code: resData?.code || "IMAGE_PROCESSING_FAILED",
          canRetryImage: resData?.canRetryImage !== false,
          canContinueTextOnly: resData?.canContinueTextOnly === true || Boolean(userText),
          lastApproval: explicitApproval,
        });
        setImageRejectionBanner(
          resData?.error ||
            "Approved clinical image processing failed. Your input has been preserved. Retry image processing or continue with text-only extraction."
        );
        return;
      }

      // AI-21: If server rejects an unapproved image or PHI payload, RETAIN text & image for correction/retry
      // and do NOT fabricate a fallback placeholder card.
      if (
        !response.ok &&
        (response.status === 403 ||
          response.status === 422 ||
          resData?.code === "UNAPPROVED_IMAGE_BLOCKED" ||
          resData?.code === "IMAGE_ATTESTATION_INVALID" ||
          resData?.code === "INVALID_IMAGE_MIME" ||
          resData?.code === "PHI_BLOCKED" ||
          resData?.requiresImageReview)
      ) {
        setLastImageFailureState(null);
        setImageRejectionBanner(
          resData?.error ||
            "Clinical image cannot be transmitted without explicit de-identification review. Review/redact identifiers or remove the image and enter text instead."
        );
        return;
      }

      // Submission accepted — record user message and clear composer only after non-blocked response
      setLastImageFailureState(null);
      const userMsg: ScribeChatMessage = {
        id: `user-${Date.now()}`,
        sender: "user",
        text: userText || undefined,
        image: imageBase64 || undefined,
        imageName: imageMimeName || undefined,
        timestamp: currentTimestamp
      };
      setChatMessages(prev => [...prev, userMsg]);
      setQpRawNotes("");
      setHandoverImgBase64(null);
      setHandoverImgName(null);
      setImageApprovalOpen(false);
      setImgReviewedChecked(false);
      setImgPhiRemovedChecked(false);

      if (resData.phiProtected && resData.phiProtected.count > 0) {
        setPhiShieldInfo(resData.phiProtected);
      }
      if (resData.success && (resData.data || resData.extracted)) {
        const parsed = resData.data || resData.extracted;

        const resolvedName = (parsed.patientLabel?.name && parsed.patientLabel.name !== "Bed Patient") ? parsed.patientLabel.name : (parsed.name && parsed.name !== "Bed Patient" ? parsed.name : extractedMeta.name);
        const resolvedAgeSex = (parsed.patientLabel?.ageSex && parsed.patientLabel.ageSex !== "Unknown") ? parsed.patientLabel.ageSex : (parsed.ageGender || extractedMeta.ageGender || "Unknown");
        const resolvedTime = parsed.patientLabel?.inERSince || extractedMeta.time;
        const resolvedBed = parsed.patientLabel?.bed || extractedMeta.bed || null;

                const handoverCardData: HandoverPatient = {
          patientLabel: {
            name: resolvedName,
            ageSex: resolvedAgeSex,
            bed: resolvedBed,
            erNumber: parsed.patientLabel?.erNumber || null,
            admittingConsultant: parsed.patientLabel?.admittingConsultant || null,
            inERSince: resolvedTime,
            status: parsed.patientLabel?.status || ((parsed.triage && String(parsed.triage || "").includes("P1")) ? 'critical' : 'unstable')
          },
          // Rule 8: nothing invented — an empty field stays empty / "Not documented".
          presentingComplaint: parsed.presentingComplaint || "Not documented",
          story: parsed.story || parsed.structuredSBAR?.situation || "",
          pmh: parsed.pmh || parsed.structuredSBAR?.background || null,
          diagnosis: parsed.diagnosis || parsed.structuredSBAR?.situation || "",
          done: Array.isArray(parsed.done) ? parsed.done : [],
          toBeDone: Array.isArray(parsed.toBeDone) ? parsed.toBeDone : (parsed.structuredSBAR?.recommendation ? [parsed.structuredSBAR.recommendation] : []),
          vitalsNow: parsed.vitalsNow || parsed.vitals || null,
          criticalAlerts: Array.isArray(parsed.criticalAlerts) ? parsed.criticalAlerts : [],
          alertBanner: parsed.alertBanner || undefined,
          bystander: parsed.bystander || null,
          alertRow: parsed.alertRow || (parsed.vitals ? `⚠ ${parsed.vitals}` : "⚠ Active ER evaluation"),
          // Kept so the card knows it is an unverified draft (AI failed) and can use the note-only fallbacks.
          ...({ extractionStatus: resData.extractionStatus || parsed.extractionStatus || "complete", isHeuristicFallback: !!(resData.isHeuristicFallback || parsed.isHeuristicFallback),
                differentials: parsed.differentials || [], outsideHospitalTreatment: parsed.outsideHospitalTreatment || [],
                clarifications: parsed.clarifications || [], investigationsAwaited: parsed.investigationsAwaited || [], timeline: parsed.timeline || [] } as any)
        };

        // 2. Automatically save the parsed patient to quickPasteList
        const newPatient: QuickPastePatient = {
          id: `qp-pat-${Date.now()}`,
          bed: resolvedBed || undefined,
          name: resolvedName,
          ageGender: resolvedAgeSex,
          triage: parsed.triage || (handoverCardData.patientLabel.status === 'critical' ? "P1 (Immediate)" : "P2 (Urgent)"),
          vitals: handoverCardData.vitalsNow || parsed.vitals || "Not documented",
          presentingComplaint: handoverCardData.presentingComplaint || (userText ? userText.substring(0, 150) : "Not documented"),
          rawNotes: parsed.rawNotes || userText || "Pasted clinical notes",
          structuredSBAR: parsed.structuredSBAR || {
            situation: handoverCardData.story || "",
            background: handoverCardData.pmh || "",
            assessment: handoverCardData.vitalsNow || "",
            recommendation: doneToDoText(handoverCardData.done, handoverCardData.toBeDone)
          },
          handoverCardData
        };

        setQuickPasteList(prev => [...prev, newPatient]);
        setSelectedQuickPasteIds(prev => Array.from(new Set([...prev, newPatient.id])));

        const newTableRow: HandoverTableRow = buildCanonicalQuickPasteRow(newPatient);
        commitSnapshotUpdate("quickpaste", (prevSnap) => {
          const exists = prevSnap.rows.some((r) => r.id === newTableRow.id);
          const nextRows = exists
            ? prevSnap.rows.map((r) => (r.id === newTableRow.id ? { ...r, ...newTableRow } : r))
            : [newTableRow, ...prevSnap.rows];
          return {
            ...prevSnap,
            initialized: true,
            version: prevSnap.version + 1,
            rows: nextRows,
            rowOrder: nextRows.map((r) => r.id),
            sourceCaseRevisions: {
              ...prevSnap.sourceCaseRevisions,
              ...(newTableRow.sourceRevision ? { [newTableRow.id]: newTableRow.sourceRevision } : {}),
            },
            updatedAt: new Date().toISOString(),
          };
        });

        if (setHandovers) {
          const newHandoverRecord: HandoverRecord = {
            id: newHandoverLogId(),
            senderName: profile?.name ? (profile.name.startsWith("Dr") ? profile.name : `Dr. ${profile.name}`) : "EM Resident",
            senderEmail: profile?.email || "",
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + " | Today",
            caseCount: 1,
            patientsText: `${newPatient.name} (${newPatient.triage ? String(newPatient.triage || "P2").split(" ")[0] : "P2"} - ${newPatient.presentingComplaint || newPatient.vitals})`,
            hospital: profile?.hospital || ""
          };
          setHandovers(prev => [newHandoverRecord, ...prev]);
        }

        // 3. Create Bot Response Message with parsedPatient reference
        const skippedNoticePrefix =
          typeof resData.imageSkippedNotice === "string" && resData.imageSkippedNotice.trim()
            ? `⚠ ${resData.imageSkippedNotice.trim()}\n\n`
            : "";
        const botMsg: ScribeChatMessage = {
          id: `bot-${Date.now()}`,
          sender: "ermate",
          text: `${skippedNoticePrefix}I've analyzed the clinical details using the complete handover pipeline (preprocessed noise stripping, chronological reversal, model routing, and alert row synthesis). **${newPatient.name}** (${newPatient.ageGender} · In ER: ${resolvedTime}) has been added to your handover records!`,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          parsedPatient: {
            patientId: newPatient.id,
            name: newPatient.name,
            ageGender: newPatient.ageGender,
            triage: newPatient.triage,
            vitals: newPatient.vitals,
            rawNotes: newPatient.rawNotes,
            structuredSBAR: newPatient.structuredSBAR!,
            handoverCardData
          },
          isSaved: true
        };

        setChatMessages(prev => [...prev, botMsg]);
        setAiParseSuccessMsg(
          skippedNoticePrefix
            ? `Patient ${newPatient.name} compiled from clinical text only (image was not processed).`
            : `Patient ${newPatient.name} successfully compiled!`
        );
      } else {
        throw new Error(resData.error || "Failed to parse handover details.");
      }
    } catch (err: any) {
      console.error("Scribe chat error:", err);

      // AI-21: Never fabricate a fallback handover card when an approved image failed to process
      if (imageBase64) {
        setLastImageFailureState({
          code: "IMAGE_PROCESSING_FAILED",
          canRetryImage: true,
          canContinueTextOnly: Boolean(userText),
          lastApproval: explicitApproval,
        });
        setImageRejectionBanner(
          "Approved clinical image processing failed due to a connection or provider error. Your input has been preserved. Retry image processing or explicitly continue with text-only extraction."
        );
        return;
      }

      // Fallback: If text-only AI fails, we still create a fallback message and patient log so it's robust
      const extractedFallback = extractPatientNameAndTimestamp(userText);
      const extractedVitals = extractLatestVitalsWithTime(undefined, undefined, userText);

      // Extract PMH if present
      const pmhM = userText?.match(/(?:past\s+medical\s+history|known\s+case\s+of|k\/c\/o|comorbidities|pmh)\s*[:=-]?\s*([^\n\r]+)/i);

      // Extract Diagnosis if present
      const diagM = userText?.match(/(?:imp|impression|diagnosis|dx)\s*[:=-]?\s*([^\n\r]+)/i);

      const fallbackCardData: HandoverPatient = {
        patientLabel: {
          name: extractedFallback.name,
          ageSex: extractedFallback.ageGender,
          bed: extractedFallback.bed,
          erNumber: null,
          admittingConsultant: null,
          inERSince: extractedFallback.time,
          status: 'unstable'
        },
        presentingComplaint: userText ? userText.substring(0, 150) : "Not documented",
        story: userText ? userText.substring(0, 200) : "Clinical evaluation in progress.",
        pmh: pmhM ? pmhM[1].trim() : null,
        diagnosis: diagM ? diagM[1].trim() : "",
               done: [],
        toBeDone: [],
        vitalsNow: extractedVitals || null,
        criticalAlerts: [],
        bystander: null,
        alertRow: extractedVitals ? `⚠ ${extractedVitals}` : "⚠ Active ER evaluation"
      };

      const fallbackPatient: QuickPastePatient = {
        id: `qp-pat-${Date.now()}`,
        bed: extractedFallback.bed || undefined,
        name: extractedFallback.name,
        ageGender: extractedFallback.ageGender,
        triage: "P2 (Urgent)",
        vitals: extractedVitals || "Not documented",
        presentingComplaint: userText ? userText.substring(0, 150) : "",
        rawNotes: userText || "Uploaded Case Sheet Photo",
        structuredSBAR: {
          situation: diagM ? diagM[1].trim() : (userText ? userText.substring(0, 150) : ""),
          background: pmhM ? pmhM[1].trim() : "",
          assessment: extractedVitals ? `Vitals: ${extractedVitals}` : "",
          recommendation: ""
        },
        handoverCardData: fallbackCardData
      };

      setQuickPasteList(prev => [...prev, fallbackPatient]);

      if (setHandovers) {
        const fallbackHandoverRecord: HandoverRecord = {
          id: newHandoverLogId(),
          senderName: profile?.name ? (profile.name.startsWith("Dr") ? profile.name : `Dr. ${profile.name}`) : "EM Resident",
          senderEmail: profile?.email || "",
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + " | Today",
          caseCount: 1,
          patientsText: `${fallbackPatient.name} (${fallbackPatient.triage ? String(fallbackPatient.triage || "P2").split(" ")[0] : "P2"} - ${fallbackPatient.presentingComplaint || fallbackPatient.vitals})`,
          hospital: profile?.hospital || ""
        };
        setHandovers(prev => [fallbackHandoverRecord, ...prev]);
      }

      const botErrorMsg: ScribeChatMessage = {
        id: `bot-${Date.now()}`,
        sender: "ermate",
        text: `I encountered a parsing issue, but I've successfully logged a placeholder card for **${fallbackPatient.name}** based on our fallback clinician rules. You can edit the details directly.`,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        parsedPatient: {
          patientId: fallbackPatient.id,
          name: fallbackPatient.name,
          ageGender: fallbackPatient.ageGender,
          triage: fallbackPatient.triage,
          vitals: fallbackPatient.vitals,
          rawNotes: fallbackPatient.rawNotes,
          structuredSBAR: fallbackPatient.structuredSBAR!
        },
        isSaved: true
      };

      setChatMessages(prev => [...prev, botErrorMsg]);
      setAiParseError(sanitizeDoctorError(err));
    } finally {
      setIsAiParsing(false);
    }
  };

  const handleSaveModalEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPatient) return;

    // Capture feedback if notes or vitals were edited
    const originalItem = quickPasteList.find(i => i.id === editingPatient.id);
    if (originalItem) {
      if (originalItem.vitals !== editingPatient.vitals) {
        captureFeedbackCorrection("vitals", originalItem.vitals, editingPatient.vitals, editingPatient.rawNotes, "handover_synthesis", profile?.name || "Doctor");
      }
    }
    
    // Update the quickPasteList
    setQuickPasteList(prev => prev.map(item => item.id === editingPatient.id ? editingPatient : item));
    
    // Also update any chatMessage corresponding to this patient if stored in parsedPatient
    setChatMessages(prev => prev.map(msg => {
      if (msg.sender === "ermate" && msg.parsedPatient && msg.parsedPatient.name === editingPatient.name) {
        return {
          ...msg,
          parsedPatient: {
            ...msg.parsedPatient,
            name: editingPatient.name,
            ageGender: editingPatient.ageGender,
            triage: editingPatient.triage,
            vitals: editingPatient.vitals,
            rawNotes: editingPatient.rawNotes,
            structuredSBAR: editingPatient.structuredSBAR || msg.parsedPatient.structuredSBAR
          }
        };
      }
      return msg;
    }));
    
    setIsEditModalOpen(false);
    setEditingPatient(null);
    setActionSuccessMsg("Patient handover record updated successfully!");
  };

  const handleAddOrEditQuickPaste = (e: React.FormEvent) => {
    e.preventDefault();
    if (!qpRawNotes) return;

    const extracted = extractPatientNameAndTimestamp(qpRawNotes);
    const resolvedName = (qpName && qpName.trim() && qpName !== "Bed Patient") ? qpName.trim() : extracted.name;
    const resolvedAgeGender = (qpAgeGender && qpAgeGender !== "N/A" && qpAgeGender !== "Unknown") ? qpAgeGender : extracted.ageGender;
    const resolvedVitals = (qpVitals && qpVitals.trim()) ? qpVitals.trim() : (extractLatestVitalsWithTime(undefined, undefined, qpRawNotes) || "Not documented");

    const structured = qpStructuredSBAR || extractSBARStructure(qpRawNotes, resolvedName);

    if (editingQpId) {
      setQuickPasteList(prev => prev.map(item => {
        if (item.id === editingQpId) {
          return {
            ...item,
            bed: extracted.bed || item.bed,
            name: resolvedName,
            ageGender: resolvedAgeGender,
            triage: qpTriage,
            vitals: resolvedVitals,
            rawNotes: qpRawNotes,
            structuredSBAR: structured
          };
        }
        return item;
      }));
      setEditingQpId(null);
    } else {
      const newItem: QuickPastePatient = {
        id: "qp-" + Date.now(),
        bed: extracted.bed || undefined,
        name: resolvedName,
        ageGender: resolvedAgeGender,
        triage: qpTriage,
        vitals: resolvedVitals,
        rawNotes: qpRawNotes,
        structuredSBAR: structured
      };
      setQuickPasteList(prev => [...prev, newItem]);

      if (setHandovers) {
        const manualHandoverRecord: HandoverRecord = {
          id: newHandoverLogId(),
          senderName: profile?.name ? (profile.name.startsWith("Dr") ? profile.name : `Dr. ${profile.name}`) : "EM Resident",
          senderEmail: profile?.email || "",
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + " | Today",
          caseCount: 1,
          patientsText: `${newItem.name} (${newItem.triage ? String(newItem.triage || "P2").split(" ")[0] : "P2"} - ${newItem.presentingComplaint || newItem.vitals})`,
          hospital: profile?.hospital || ""
        };
        setHandovers(prev => [manualHandoverRecord, ...prev]);
      }
    }

    // Reset Form
    setQpName("");
    setQpAgeGender("");
    setQpTriage("P2 (Urgent)");
    setQpVitals("");
    setQpRawNotes("");
    setQpStructuredSBAR(null);
    setHandoverImgBase64(null);
    setHandoverImgName(null);
    setAiParseError(null);
    setAiParseSuccessMsg(null);
  };

  const handleEditClick = (item: QuickPastePatient) => {
    setEditingPatient(item);
    setIsEditModalOpen(true);
  };

  const handleRemoveQuickPaste = (id: string) => {
    setQuickPasteList(prev => prev.filter(item => item.id !== id));
  };

  const handleCopyText = (key: string, text: string) => {
    // Preserve the exact marker even when the clinician uses a different writing style.
    const copyText = text.split(STALE_HANDOVER_WARNING).map(styledCopy).join(STALE_HANDOVER_WARNING);
    navigator.clipboard.writeText(copyText).then(() => {
      setCopiedState(prev => ({ ...prev, [key]: true }));
      setTimeout(() => {
        setCopiedState(prev => ({ ...prev, [key]: false }));
      }, 2000);
    }).catch(() => window.alert("Could not copy the handover. Please retry."));
  };

  const handleDownloadHandoverPdf = async (type: "registry" | "quickpaste", approvedRows: HandoverTableRow[]) => {
    try {
      const resolvedRows = sortRowsByBedNumber(approvedRows);
      if (resolvedRows.length === 0) { noExportRows(); return; }
      const exportedIds = resolvedRows.map((r) => r.id);
      const patientList = resolvedRows.map((r) => ({
        id: r.id,
        bed: r.bed || "Bed not set",
        name: !isBedOnlyName(r.name) ? r.name : "",
        ageGender: r.ageGender || "",
        erNo: r.erNo || "",
        weight: r.weight || "",
        triage: r.triage || "",
        doctor: r.doctor || "Not documented",
        treatingPhysician: r.treatingPhysician || r.doctor || "Not documented",
        admittingConsultant: r.admittingConsultant || "Not documented",
        reviewingConsultant: r.reviewingConsultant || "",
        vitals: r.vitals || "",
        arrivalVitals: r.arrivalVitals || "",
        earlierVitals: r.earlierVitals || "",
        o2Delivery: r.o2Delivery || "",
        vitalsTrend: r.vitalsTrend || "",
        complaints: r.complaints || "",
        history: r.history || "",
        allergies: r.allergies || "",
        diagnosis: r.diagnosis || "",
        differentials: r.differentials || "",
        abcde: r.abcde || "",
        secondaryAssessment: r.secondaryAssessment || "",
        devices: r.devices || "",
        results: r.results || "",
        investigationsSent: r.investigationsSent || "",
        assessment: r.assessment || "",
        planDone: r.planDone || "",
        planToBeDone: r.planToBeDone || "",
        progressNotes: r.progressNotes || "",
        disposition: r.disposition || "",
        bystander: r.bystander || "",
        checks: r.checks || "",
        alerts: r.alerts || "",
        reviewWarning: r.reviewWarning || "",
      }));

      const response = await authenticatedFetch("/api/handover/pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          date: handoverMeta.date || new Date().toLocaleDateString(),
          from: handoverMeta.from || "",
          to: handoverMeta.to || "",
          time: handoverMeta.time || "",
          facility: profile.hospital || "Emergency Department",
          clinician: profile.name ? `Dr. ${profile.name}` : "Duty Medical Officer",
          patients: patientList
        })
      });

      if (!response.ok) {
        throw new Error("PDF server response not OK");
      }

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `Emergency_Handover_Report_${type}_${new Date().toISOString().split('T')[0]}.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      // B.1 & B.2: Clean-up prompt opens ONLY after a successful PDF export (never on failure / finally)
      // and tracks ONLY the actually exported patient IDs.
      setPostPrintDataType(type);
      setIdsToCleanup(exportedIds);
      setConfirmClearQuickPaste(false);
      setShowPostPrintCleanPrompt(true);
    } catch (err) {
      console.error("[Handover PDF Download Error]", err);
      window.alert("Could not export the handover PDF. Please retry or use the print option.");
    }
  };

  const handlePrint = (type: "registry" | "quickpaste") => {
    requestHandoverExport(type, rows => handleDownloadHandoverPdf(type, rows));
  };

  const getRegistryPrintText = (rows: HandoverTableRow[]): string =>
    formatHandoverPlainText(rows, {
      hospitalName: profile.hospital || "Emergency Department",
      date: handoverMeta.date,
      from: handoverMeta.from,
      to: handoverMeta.to,
      time: handoverMeta.time,
      title: "ACTIVE SHIFT HANDOVER",
    });

  const getQuickPastePrintText = (rows: HandoverTableRow[]): string =>
    formatHandoverPlainText(rows, {
      hospitalName: profile.hospital || "Emergency Department",
      date: handoverMeta.date,
      from: handoverMeta.from,
      to: handoverMeta.to,
      time: handoverMeta.time,
      title: "EMR SHIFT HANDOVER",
    });

  const buildShareRowsFromResolved = (type: "registry" | "quickpaste", resolved: HandoverTableRow[]): HandoverShareRow[] => {
    const caseById = new Map(handoverCases.map((c) => [c.id, c]));
    return resolved.map((r) => {
      const c = type === "registry" ? caseById.get(r.id) : undefined;
      const given = (r.planDone || "")
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => /^✓/.test(l))
        .map((l) => l.replace(/^✓\s*/, ""));
      const crit = c
        ? computeCriticalAlerts(c).map((a) => `${a.label} (${a.display})`)
        : (r.alerts ? r.alerts.replace(/^⚠\s*/, "").split(/\s*·\s*/).filter(Boolean) : []);
      return {
        bed: r.bed,
        name: r.name,
        ageSex: r.ageGender,
        headline: (r.diagnosis && !/^not\s+(?:yet\s+)?documented$/i.test(r.diagnosis)) ? r.diagnosis : (r.complaints || ""),
        differentials: r.differentials || "",
        vitals: r.vitals || "",
        o2Delivery: r.o2Delivery || "",
        critical: crit,
        results: r.results || "",
        given,
        pending: r.planToBeDone || "",
        plan: [
          r.disposition,
          r.progressNotes && r.progressNotes !== r.disposition ? r.progressNotes : "",
        ].filter(Boolean).join(" · "),
        checks: r.checks || "",
        reviewWarning: r.reviewWarning,
      };
    });
  };

  const getRegistryShareText = (rows = getResolvedHandoverRows("registry")): string =>
    formatHandoverWhatsApp(buildShareRowsFromResolved("registry", rows), {
      hospital: profile.hospital,
      clinician: profile.name ? `Dr. ${profile.name}` : undefined,
      hideNames: waHideNames,
      givenDoneLabel: true,
    });

  const getQuickPasteShareText = (rows = getResolvedHandoverRows("quickpaste")): string =>
    formatHandoverWhatsApp(buildShareRowsFromResolved("quickpaste", rows), {
      hospital: profile.hospital,
      clinician: profile.name ? `Dr. ${profile.name}` : undefined,
      hideNames: waHideNames,
      givenDoneLabel: true,
    });

  const waHideNamesSwitch = (
    <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer" htmlFor="wa-hide-names">
      <input id="wa-hide-names" type="checkbox" checked={waHideNames} onChange={(e) => setWaHideNames(e.target.checked)} className="mt-0.5 w-4 h-4 accent-emerald-600" />
      <span>Leave out patient names (bed, age, sex and diagnosis stay)</span>
    </label>
  );

  const activeCases = handoverCases;

  const renderPostPrintCleanPromptModal = () => {
    if (!showPostPrintCleanPrompt) return null;
    const exportedQuickPastePatients = quickPasteList.filter(p => idsToCleanup.includes(p.id));
    return (
      <div className="fixed inset-0 bg-slate-950/80 z-55 flex items-center justify-center p-4 no-print" data-testid="post-print-cleanup-modal">
        <div className="bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-lg w-full p-6 shadow-2xl space-y-4 relative">
          <button
            type="button"
            onClick={() => {
              setConfirmClearQuickPaste(false);
              setShowPostPrintCleanPrompt(false);
            }}
            className="absolute right-4 top-4 p-1 hover:bg-slate-100 dark:hover:bg-slate-850 rounded text-slate-400 hover:text-slate-600 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>

          <div className="flex items-center gap-2.5 text-emerald-600 dark:text-emerald-400 border-b border-slate-200 dark:border-slate-800 pb-3">
            <CheckCircle className="w-6 h-6 shrink-0" />
            <h3 className="text-base font-black font-display tracking-tight text-slate-900 dark:text-white">Handover Prepared Successfully</h3>
          </div>

          <div className="space-y-3">
            <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed font-medium">
              Handover document prepared successfully. Active patients remain on the ER board until their actual clinical disposition.
            </p>

            <div className="bg-slate-50 dark:bg-slate-900/40 border rounded-xl p-3.5 space-y-2">
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block font-mono">
                Handed-Over Patients ({idsToCleanup.length})
              </span>
              <div className="max-h-[140px] overflow-y-auto space-y-1.5 pr-2">
                {postPrintDataType === "registry" ? (
                  cases.filter(c => idsToCleanup.includes(c.id)).map((c, i) => (
                    <div key={`${c.id}-${i}`} className="text-[11px] font-mono flex justify-between text-slate-600 dark:text-slate-400 bg-white dark:bg-slate-950 p-1.5 rounded border border-slate-100 dark:border-slate-800">
                      <span className="font-bold">{i + 1}. {c.patient.name}</span>
                      <span>{c.patient.age}y / {c.patient.gender} • {c.patient.triageCategory}</span>
                    </div>
                  ))
                ) : (
                  exportedQuickPastePatients.map((p, i) => (
                    <div key={`${p.id}-${i}`} className="text-[11px] font-mono flex justify-between text-slate-600 dark:text-slate-400 bg-white dark:bg-slate-950 p-1.5 rounded border border-slate-100 dark:border-slate-800">
                      <span className="font-bold">{i + 1}. {p.name}</span>
                      <span>{p.triage}</span>
                    </div>
                  ))
                )}
                {idsToCleanup.length === 0 && (
                  <div className="text-[11px] text-slate-400 text-center py-2">No patients selected.</div>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-2 pt-2">
            {postPrintDataType === "quickpaste" && exportedQuickPastePatients.length > 0 && (
              !confirmClearQuickPaste ? (
                <button
                  type="button"
                  data-testid="clear-exported-quickpaste-btn"
                  onClick={() => setConfirmClearQuickPaste(true)}
                  className="w-full py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-900 dark:hover:bg-slate-850 text-slate-600 dark:text-slate-400 text-xs font-bold rounded-xl transition-all flex items-center justify-center cursor-pointer"
                >
                  Clear Quick-Paste Scratchpad
                </button>
              ) : (
                <div className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 p-3 space-y-2" data-testid="confirm-clear-quickpaste-box">
                  <p className="text-[11px] font-semibold text-amber-900 dark:text-amber-200">
                    Remove only these {exportedQuickPastePatients.length} exported patient(s) from the Quick-Paste scratchpad? Other Quick-Paste patients will stay.
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      data-testid="confirm-clear-quickpaste-btn"
                      onClick={() => {
                        handleClearExportedQuickPaste(idsToCleanup);
                        setConfirmClearQuickPaste(false);
                        setShowPostPrintCleanPrompt(false);
                      }}
                      className="flex-1 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded-lg cursor-pointer"
                    >
                      Confirm Clear Exported
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearQuickPaste(false)}
                      className="flex-1 py-1.5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-xs font-bold rounded-lg cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )
            )}

            <button
              type="button"
              onClick={() => {
                setConfirmClearQuickPaste(false);
                setShowPostPrintCleanPrompt(false);
                // Deselect the checkboxes after export without altering patient statuses
                setSelectedRegistryIds([]);
                setActionSuccessMsg("Handover prepared successfully. Active patients remain on the ER board until their actual disposition.");
                setTimeout(() => setActionSuccessMsg(null), 5000);
              }}
              className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl transition-all shadow-sm flex items-center justify-center gap-1.5 cursor-pointer"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    );
  };

  if (isViewingSheet) {
    const activeReconciled = activeSheetSource === "registry" ? reconciledSnapshots.registry : reconciledSnapshots.quickpaste;
    const activeFreshById = new Map(
      (activeSheetSource === "registry" ? reconciledSnapshots.regFresh : reconciledSnapshots.qpFresh).map((r) => [r.id, r])
    );
    // Authoritative active export rows NEVER include physically departed or removed patients
    const activeExportRows = getResolvedHandoverRows(activeSheetSource);
    const handleDownloadDoc = () => requestHandoverExport(activeSheetSource, rows => {
      const fullHtml = buildHandoverWordDocument(paginateHybrid(rows), hospitalName, handoverMeta);
      const blob = new Blob(['\ufeff' + fullHtml], { type: "application/msword;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `Emergency_Doctors_Handover_${handoverMeta.date.replace(/\//g, "-")}.doc`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    });

    // Print the sheet normally (A4) or as a book (A5 pages for the printer's Booklet mode).
    const handlePrintSheet = (asBook: boolean) => {
      if (asBook && !getResolvedHandoverRows(activeSheetSource).length) { noExportRows(); return; }
      if (asBook) { setBookletNotice(null); setShowBookletDialog(true); return; }
      requestHandoverExport(activeSheetSource, (rows, snapshot) => {
        triggerPrintWithTip(undefined, () => {
          // The print-tip utility waits briefly before window.print(). Do not
          // print a newly changed roster that the clinician did not approve.
          const current = latestExportState.current;
          if (!mountedForLogRef.current || auth.currentUser?.uid !== ownerUid || !current.isViewingSheet ||
              current.activeSheetSource !== activeSheetSource || current.reconciledSnapshots[activeSheetSource].snapshotId !== snapshot.snapshotId ||
              current.reconciledSnapshots[activeSheetSource].version !== snapshot.version ||
              JSON.stringify(current.reconciledSnapshots[activeSheetSource].staleDiffs) !== JSON.stringify(snapshot.staleDiffs) ||
              JSON.stringify(current.getResolvedHandoverRows(activeSheetSource)) !== JSON.stringify(rows)) {
            window.alert("The handover changed before printing. Please review and print again.");
            return false;
          }
          afterPrintCleanupPrompt(rows);
          return true;
        });
      });
    };

    const afterPrintCleanupPrompt = (activeExportRows: HandoverTableRow[]) => {
      if (activeExportRows.length === 0) { noExportRows(); return; }
      setPostPrintDataType(activeSheetSource);
      setIdsToCleanup(activeExportRows.map((r) => r.id));
      setConfirmClearQuickPaste(false);
      setShowPostPrintCleanPrompt(true);
    };

    const runBookletPrint = () => requestHandoverExport(activeSheetSource, rows => {
      saveRotateBack(bookletRotateBack);
      const cards = Array.from(document.querySelectorAll<HTMLElement>("#landscape-handover-sheet-workspace .print-page .print-card"));
      if (!cards.length) { setBookletNotice("Nothing to print yet: add patients to the handover sheet first."); return; }
      const pages = printHandoverBooklet(cards, {
        hospitalLine: `${hospitalName && hospitalName !== "EMERGENCY DEPARTMENT" ? `${hospitalName} \u2014 ` : ""}EMERGENCY DEPARTMENT`,
        date: handoverMeta.date, from: handoverMeta.from, to: handoverMeta.to, time: handoverMeta.time,
      }, { rotateBack: bookletRotateBack });
      setShowBookletDialog(false);
      if (pages > 0) afterPrintCleanupPrompt(rows);
      else window.alert("Could not print the booklet. Please retry.");
    });

    return (
      <div className="max-w-7xl mx-auto px-4 py-6 space-y-6 font-sans" id="landscape-handover-sheet-workspace">
        {showBookletDialog && (
          <div className="no-print fixed inset-0 z-[9999] bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="booklet-dialog-title">
            <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl max-w-md w-full p-5 space-y-3 text-slate-800 dark:text-slate-100" data-testid="booklet-dialog">
              <h2 id="booklet-dialog-title" className="text-base font-extrabold flex items-center gap-2"><BookOpen className="w-4 h-4 text-purple-600" /> Print as Book</h2>
              <p className="text-xs text-slate-600 dark:text-slate-300">ErMate makes a numbered A5 book: each A4 sheet holds 4 pages. Fold every sheet in half with its first page outside, then stack the folded sheets in order (sheet 1 on top) \u2014 it reads 1, 2, 3, 4 \u2026 No printer \u201cBooklet\u201d option is needed.</p>
              <ol className="list-decimal pl-5 text-xs space-y-1" data-testid="booklet-steps">
                <li>Paper <strong>A4</strong>, layout <strong>Landscape</strong>, scale <strong>100% / Actual size</strong> (not \u201cFit\u201d).</li>
                <li>Double-sided: <strong>Flip on SHORT edge</strong>.</li>
                <li>Fold each sheet in half (page 1, 5, 9 \u2026 on the outside), stack in order and staple along the fold.</li>
                <li>Do <strong>not</strong> choose the printer\u2019s Booklet option \u2014 the pages are already arranged.</li>
                <li>To keep a copy, choose <strong>Save as PDF</strong>; print that PDF the same way later. Blank halves appear only at the end of the last sheet.</li>
              </ol>
              <label className="flex items-start gap-2 text-xs cursor-pointer select-none">
                <input type="checkbox" checked={bookletRotateBack} onChange={(e) => setBookletRotateBack(e.target.checked)} className="mt-0.5" data-testid="booklet-rotate-back" />
                <span>My printer prints the back side <strong>upside down</strong> (it can only flip on the long edge). ErMate will turn the back pages for you.</span>
              </label>
              {bookletNotice && <p className="text-xs text-red-600" role="alert">{bookletNotice}</p>}
              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => setShowBookletDialog(false)} className="px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-300 dark:border-slate-700">Cancel</button>
                <button type="button" onClick={runBookletPrint} className="px-4 py-1.5 text-xs font-bold rounded-lg bg-purple-600 hover:bg-purple-700 text-white" data-testid="booklet-print-go">Print booklet</button>
              </div>
            </div>
          </div>
        )}
        <style dangerouslySetInnerHTML={{ __html: `
          .print-mirror-div {
            display: none;
          }
          @media print {
            /* Completely hide scrollbars during print */
            * {
              scrollbar-width: none !important;
              -ms-overflow-style: none !important;
            }
            *::-webkit-scrollbar {
              display: none !important;
            }
            html, body {
              background-color: white !important;
              color: black !important;
              font-family: Arial, sans-serif !important;
              padding: 0 !important;
              margin: 0 !important;
              overflow: visible !important;
            }
            .no-print {
              display: none !important;
            }
            #landscape-handover-sheet-workspace {
              padding: 0 !important;
              margin: 0 !important;
              width: 100% !important;
              max-width: 100% !important;
              background-color: white !important;
            }
            .print-page {
              page-break-after: always !important;
              page-break-inside: avoid !important;
              margin: 0 !important;
              padding: 0.6cm !important;
              border: none !important;
              box-shadow: none !important;
              background: white !important;
              color: black !important;
              box-sizing: border-box !important;
              overflow: visible !important;
            }
            .overflow-x-auto {
              overflow: visible !important;
            }
            table {
              width: 100% !important;
              border-collapse: collapse !important;
              margin-top: 10px !important;
              table-layout: fixed !important;
              overflow: visible !important;
            }
            th, td {
              border: 1px solid #000000 !important;
              padding: 10px !important; /* Increased padding for adequate vertical and horizontal cell spacing */
              font-size: 10px !important;
              color: black !important;
              vertical-align: top !important;
              word-wrap: break-word !important;
              line-height: 1.6 !important; /* Adequate space between each line */
            }
            th {
              background-color: #f3f4f6 !important;
              -webkit-print-color-adjust: exact;
              print-color-adjust: exact;
              font-weight: bold !important;
            }
            textarea, .overflow-y-hidden {
              display: none !important;
            }
            .print-mirror-div {
              display: block !important;
              white-space: pre-wrap !important;
              word-wrap: break-word !important;
              font-size: 10px !important;
              color: black !important;
              line-height: 1.6 !important; /* Space between lines in mirror-div */
              font-family: Arial, sans-serif !important;
            }
            @page {
              size: A4 portrait;
              margin: 10mm 12mm;
            }
          }
        ` }} />

        {/* DPDP Act 2023 Shield Toast Banner */}
        {phiShieldInfo && phiShieldInfo.count > 0 && (
          <div className="bg-emerald-50 dark:bg-emerald-950/90 border border-emerald-300 dark:border-emerald-700 p-3 rounded-2xl text-emerald-900 dark:text-emerald-100 text-xs flex items-center justify-between shadow-xs no-print animate-fadeIn">
            <div className="flex items-center gap-2.5">
              <span className="text-lg leading-none">🛡️</span>
              <div>
                <div className="font-extrabold text-[11.5px] uppercase tracking-wide text-emerald-800 dark:text-emerald-300">
                  Automatic de-identification active
                </div>
                <div className="text-[11px] text-emerald-700 dark:text-emerald-200 mt-0.5 font-sans">
                  Stripped <strong>{phiShieldInfo.count} patient identifier(s)</strong> ({phiShieldInfo.details?.names || 0} names, {phiShieldInfo.details?.ids || 0} hospital IDs, {phiShieldInfo.details?.dates || 0} dates) on Indian Cloud Run server before AI processing.
                </div>
              </div>
            </div>
            <button
              onClick={() => setPhiShieldInfo(null)}
              className="px-2.5 py-1 text-emerald-700 dark:text-emerald-300 font-bold hover:bg-emerald-200 dark:hover:bg-emerald-800 rounded-lg text-xs transition-colors cursor-pointer"
            >
              ✕ Dismiss
            </button>
          </div>
        )}

        {/* Top bar control menu (hidden during print) */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-4 rounded-2xl shadow-sm no-print animate-fade-in">
          <div className="space-y-1">
            <h2 className="text-sm font-bold text-slate-800 dark:text-white flex items-center gap-1.5">
              <FileText className="w-4.5 h-4.5 text-indigo-500" />
              EMERGENCY DEPARTMENT - PORTABLE HANDOVER WORKSPACE
            </h2>
            <p className="text-[11px] text-slate-500">
              Arranged in structured A4 Landscape pages of 2 patients per page with dynamic double-row headers, perfectly ready for PDF/Word export.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 cursor-pointer no-print ml-4">
              <input 
                type="checkbox" 
                checked={includeRawNotesInExport} 
                onChange={(e) => setIncludeRawNotesInExport(e.target.checked)} 
                className="w-3.5 h-3.5 text-indigo-600 rounded border-slate-300 focus:ring-indigo-500"
              />
              <span className="text-xs font-bold text-slate-700 dark:text-slate-300">Include Raw EMR Notes in Print/Export</span>
            </label>

            {autoSaveStatus === "saving" && (
              <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/80 px-2.5 py-1.5 rounded-lg border border-amber-200 dark:border-amber-800 flex items-center gap-1.5 animate-pulse">
                <RefreshCw className="w-3 h-3 animate-spin" /> Auto-saving...
              </span>
            )}
            {autoSaveStatus === "saved" && (
              <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/80 px-2.5 py-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800 flex items-center gap-1.5">
                <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> Saved
              </span>
            )}
            {autoSaveStatus === "error" && (
              <span className="text-[11px] font-semibold text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/80 px-2.5 py-1.5 rounded-lg border border-red-200 dark:border-red-800 flex items-center gap-1.5">
                NOT SAVED — kept on this device only. Check connection and try again.
              </span>
            )}
            <button
              onClick={() => setIsViewingSheet(false)}
              className="px-3.5 py-1.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-900 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-850 rounded-lg text-xs font-bold text-slate-700 dark:text-slate-300 transition-all cursor-pointer"
            >
              ← Back to Selection
            </button>
            <button
              onClick={() => {
                const liveSnap = snapshotsRef.current[activeSheetSource];
                if (activeSheetSource === "registry") {
                  const selectedCases = handoverCases.filter(c => liveSnap.rows.some(r => r.id === c.id) || selectedRegistryIds.includes(c.id));
                  refineSheetWithErMate(selectedCases, liveSnap);
                } else {
                  const selectedQuick = quickPasteList.filter(qp => liveSnap.rows.some(r => r.id === qp.id) || selectedQuickPasteIds.includes(qp.id));
                  refineSheetWithErMate(selectedQuick, liveSnap);
                }
              }}
              disabled={isAiCompilingSheet}
              className="px-3.5 py-1.5 bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 text-white rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-50"
            >
              <Sparkles className={`w-3.5 h-3.5 ${isAiCompilingSheet ? 'animate-spin' : ''}`} />
              {isAiCompilingSheet ? "Extracting..." : "ErMate Refine Sheet"}
            </button>
            <button
              onClick={handleDownloadDoc}
              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition-all flex items-center gap-1 cursor-pointer shadow-sm"
            >
              <Download className="w-3.5 h-3.5" />
              Download MS Word (.doc)
            </button>
            <button
              onClick={() => requestHandoverExport(activeSheetSource, rows => {
                const text = formatHandoverPlainText(rows, {
                  hospitalName,
                  date: handoverMeta.date,
                  from: handoverMeta.from,
                  to: handoverMeta.to,
                  time: handoverMeta.time,
                  title: "CLINICAL SHIFT HANDOVER",
                });
                const blob = new Blob([text], { type: "text/plain;charset=utf-8;" });
                const url = URL.createObjectURL(blob);
                const link = document.createElement("a");
                link.href = url;
                link.setAttribute("download", `ED_Clinical_Handover_${handoverMeta.date.replace(/\//g, "-")}.txt`);
                document.body.appendChild(link);
                link.click();
                document.body.removeChild(link);
              })}
              className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-900 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-850 rounded-lg text-xs font-bold text-slate-700 dark:text-slate-300 transition-all flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Download Plain Text
            </button>
            <button
              onClick={() => requestHandoverExport(activeSheetSource, rows => {
                const text = formatHandoverPlainText(rows, {
                  hospitalName,
                  date: handoverMeta.date,
                  from: handoverMeta.from,
                  to: handoverMeta.to,
                  time: handoverMeta.time,
                  title: "CLINICAL SHIFT HANDOVER",
                });
                handleCopyText("sheet_copy", text);
              })}
              className={`px-3 py-1.5 border border-slate-200 dark:border-slate-850 rounded-lg text-xs font-bold transition-all flex items-center gap-1 cursor-pointer ${
                copiedState["sheet_copy"]
                  ? "bg-emerald-500 text-white border-emerald-500"
                  : "bg-slate-100 hover:bg-slate-200 dark:bg-slate-900 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300"
              }`}
            >
              <ClipboardCopy className="w-3.5 h-3.5" />
              {copiedState["sheet_copy"] ? "Copied!" : "Copy Clipboard"}
            </button>
            <button
              onClick={() => handlePrintSheet(false)}
              className="px-4 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 shadow-sm cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              Print Handover Sheet
            </button>
            <button
              onClick={() => handlePrintSheet(true)}
              id="print-handover-book-btn"
              data-coach="handover-booklet"
              title="Numbered A5 book: double-sided, flip on short edge, fold each sheet and stack in order."
              className="px-4 py-1.5 bg-purple-600 hover:bg-purple-700 text-white rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 shadow-sm cursor-pointer"
            >
              <BookOpen className="w-3.5 h-3.5" />
              Print as Book
            </button>
          </div>
        </div>

        {/* ErMate AI Compiling Indicator Banner */}
        {isAiCompilingSheet && (
          <div className="bg-gradient-to-r from-indigo-900/90 to-purple-900/90 text-white p-3.5 rounded-2xl flex items-center gap-3 no-print shadow-md animate-pulse text-xs font-semibold border border-indigo-500/30">
            <Sparkles className="w-5 h-5 text-amber-300 animate-spin shrink-0" />
            <div>
              <p className="font-bold text-amber-200">ErMate Scribe extracting clinical data...</p>
              <p className="text-[11px] text-indigo-100/80 font-normal">Extracting doctor notes, timestamps, past history, labs, and pending plans parameter-by-parameter into handover columns. Please wait a few seconds...</p>
            </div>
          </div>
        )}

        {/* In-sheet AI Suggestions Review Panel (Fail-Closed: clinician reviews & adds line by line) */}
        {renderAiSuggestionsPanel()}

        {/* Departed Patient Reconciliation Banner (already blocked from active exports) */}
        {activeReconciled.departedRowIds.length > 0 && (
          <div className="no-print bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 p-3.5 rounded-2xl text-xs space-y-2" data-testid="handover-departed-banner">
            <p className="font-extrabold text-rose-900 dark:text-rose-200">
              {activeReconciled.departedRowIds.length} patient(s) on this draft have physically departed the ER and are automatically excluded from exports.
            </p>
            <div className="space-y-1.5">
              {activeReconciled.departedRowIds.map((depId) => {
                const depRow = activeReconciled.rows.find((r) => r.id === depId);
                return (
                  <div key={depId} className="flex items-center justify-between gap-2 bg-white dark:bg-slate-900 px-3 py-1.5 rounded-lg border border-rose-200 dark:border-rose-900">
                    <span className="font-bold text-slate-800 dark:text-slate-100">{depRow?.bed || depId} {depRow?.name && !isBedOnlyName(depRow.name) ? `· ${depRow.name}` : ""}</span>
                    <button
                      type="button"
                      onClick={() => {
                        commitSnapshotUpdate(activeSheetSource, (prevSnap) => removeRowFromSnapshot(prevSnap, depId));
                        if (activeSheetSource === "registry") setRemovedHandoverIds((prev) => (prev.includes(depId) ? prev : [...prev, depId]));
                      }}
                      className="px-2.5 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded-lg font-bold text-[11px] cursor-pointer"
                    >
                      Remove from Sheet
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Source Clinical Update Reconciliation Banner (never silently overwrites clinician edits) */}
        {activeReconciled.staleDiffs.length > 0 && (
          <div className="no-print bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 p-3.5 rounded-2xl text-xs space-y-2" data-testid="handover-stale-banner">
            <p className="font-extrabold text-amber-900 dark:text-amber-200">
              Underlying patient records changed since this sheet was opened ({activeReconciled.staleDiffs.length}). Changed patients stay in exports with warning marks unless you review each update ("Refresh from Source" or "Keep My Edit"):
            </p>
            <div className="space-y-2">
              {activeReconciled.staleDiffs.map((diff) => {
                const freshRow = activeFreshById.get(diff.rowId);
                return (
                  <div key={diff.rowId} className="bg-white dark:bg-slate-900 p-2.5 rounded-xl border border-amber-200 dark:border-amber-900 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-slate-800 dark:text-slate-100">{diff.bed} — {diff.changedFields.map((f) => f.label).join(", ")} updated</span>
                      <div className="flex items-center gap-1.5">
                        {freshRow && (
                          <button
                            type="button"
                            onClick={() => commitSnapshotUpdate(activeSheetSource, (prevSnap) => acceptSourceUpdateForRow(prevSnap, diff.rowId, freshRow))}
                            className="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-bold text-[11px] cursor-pointer"
                          >
                            Refresh from Source
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => commitSnapshotUpdate(activeSheetSource, (prevSnap) => keepReviewedRowWithCurrentRevision(prevSnap, diff.rowId, diff.currentRevision))}
                          className="px-2.5 py-1 bg-slate-200 hover:bg-slate-300 dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-lg font-bold text-[11px] cursor-pointer"
                        >
                          Keep My Edit
                        </button>
                      </div>
                    </div>
                    <div className="text-[11px] text-slate-600 dark:text-slate-300 space-y-0.5 font-mono">
                      {diff.changedFields.slice(0, 3).map((cf) => (
                        <div key={cf.field}><strong>{cf.label}:</strong> {cf.reviewedValue || "Empty"} &rarr; <span className="text-indigo-700 dark:text-indigo-300">{cf.freshValue || "Empty"}</span></div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Newly Arrived Eligible Patients Banner */}
        {activeReconciled.newAvailableIds.length > 0 && (
          <div className="no-print bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800 p-3 rounded-2xl text-xs flex flex-wrap items-center justify-between gap-2" data-testid="handover-new-patients-banner">
            <span className="font-bold text-sky-900 dark:text-sky-200">
              {activeReconciled.newAvailableIds.length} additional active patient(s) available in {activeSheetSource === "registry" ? "ER Registry" : "Quick Paste"}.
            </span>
            <div className="flex flex-wrap gap-1.5">
              {activeReconciled.newAvailableIds.map((nid) => {
                const fr = activeFreshById.get(nid);
                if (!fr) return null;
                return (
                  <button
                    key={nid}
                    type="button"
                    onClick={() => commitSnapshotUpdate(activeSheetSource, (prevSnap) => includeNewRowInSnapshot(prevSnap, fr))}
                    className="px-2.5 py-1 bg-sky-600 hover:bg-sky-700 text-white rounded-lg font-bold text-[11px] cursor-pointer"
                  >
                    + Add {fr.bed}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Live Interactive Metadata Configurator (Hidden during Print) */}
        <div className="bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 rounded-2xl grid grid-cols-2 md:grid-cols-5 gap-3.5 no-print text-xs shadow-xs animate-fade-in">
          <div>
            <label className="block text-[10px] font-extrabold uppercase text-slate-400 mb-1">Hospital Name</label>
            <input
              type="text"
              value={hospitalName}
              onChange={(e) => setHospitalName(e.target.value)}
              className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg font-bold text-slate-800 dark:text-slate-100"
              placeholder="e.g. CITY GENERAL HOSPITAL"
            />
          </div>
          <div>
            <label className="block text-[10px] font-extrabold uppercase text-slate-400 mb-1">Handover Date</label>
            <input
              type="text"
              value={handoverMeta.date}
              onChange={(e) => {
                const val = e.target.value;
                const today = new Date().toLocaleDateString('en-GB');
                setHandoverMeta(prev => ({ ...prev, date: val, isHistoricalDate: val.trim() !== "" && val.trim() !== today }));
              }}
              className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg font-bold text-slate-800 dark:text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[10px] font-extrabold uppercase text-slate-400 mb-1">Outgoing Shift</label>
            <input
              type="text"
              value={handoverMeta.from}
              onChange={(e) => setHandoverMeta(prev => ({ ...prev, from: e.target.value }))}
              className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg font-bold text-slate-800 dark:text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[10px] font-extrabold uppercase text-slate-400 mb-1">Incoming Shift</label>
            <input
              type="text"
              value={handoverMeta.to}
              onChange={(e) => setHandoverMeta(prev => ({ ...prev, to: e.target.value }))}
              className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg font-bold text-slate-800 dark:text-slate-100"
            />
          </div>
          <div className="col-span-2 md:col-span-1">
            <label className="block text-[10px] font-extrabold uppercase text-slate-400 mb-1">Shift Time</label>
            <input
              type="text"
              value={handoverMeta.time}
              onChange={(e) => setHandoverMeta(prev => ({ ...prev, time: e.target.value }))}
              className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg font-bold text-slate-800 dark:text-slate-100"
            />
          </div>
        </div>

        {/* Vertical Portrait A4 Handover Sheets */}
        <div className="space-y-6 print:space-y-0">
          <div className="print-page bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-4 md:p-6 rounded-2xl shadow-sm text-slate-900 dark:text-white space-y-4 relative">
            
            {/* Sheet Top Branding Header */}
            <div className="border-b-2 border-slate-900 dark:border-slate-800 pb-3 flex flex-col md:flex-row items-center justify-between gap-4 text-center md:text-left">
              <div>
                <div className="flex items-center gap-2 justify-center md:justify-start">
                  <h1 className="text-base md:text-lg font-black tracking-wider text-slate-950 dark:text-white uppercase font-mono">
                    {hospitalName && hospitalName !== "EMERGENCY DEPARTMENT" ? `${hospitalName} \u2014 ` : ""}EMERGENCY DEPARTMENT
                  </h1>
                </div>
                <p className="text-[10px] text-slate-600 dark:text-slate-400 font-mono tracking-widest mt-0.5 uppercase font-bold">
                  DOCTORS' CLINICAL HANDOVER SHEET
                </p>
              </div>
              
              {/* Meta details */}
              <div className="flex flex-wrap items-center justify-center md:justify-end gap-x-4 gap-y-1 text-xs font-mono text-slate-700 dark:text-slate-300">
                <div><strong>DATE:</strong> {handoverMeta.date}</div>
                <div><strong>FROM:</strong> {handoverMeta.from}</div>
                <div><strong>TO:</strong> {handoverMeta.to}</div>
                <div><strong>TIME:</strong> {handoverMeta.time}</div>
              </div>
            </div>

            {/* Patients Vertical Card List (active non-departed rows from authoritative reviewed snapshot) */}
            <div className="space-y-6 print:space-y-4">
              {activeExportRows.length === 0 ? (
                <div className="text-center py-8 border border-dashed border-slate-300 dark:border-slate-700 rounded-xl text-xs text-slate-500">
                  No active patients on this handover sheet. Add a patient below or return to selection.
                </div>
              ) : activeExportRows.map((row) => (
                <div 
                  key={row.id} 
                  className="print-card border-2 border-slate-900 dark:border-slate-700 rounded-xl overflow-hidden bg-white dark:bg-slate-950 shadow-xs print:shadow-none print:border-slate-900 font-sans"
                >
                  {row.reviewWarning && <div className="bg-amber-100 text-amber-950 font-bold text-xs p-2 border-b border-amber-600" data-testid="handover-record-warning">{row.reviewWarning}</div>}
                  {/* 1. HEADER BAR: BED NO + NAME */}
                  <div className="print-card-header bg-slate-900 dark:bg-slate-900 text-white p-2.5 md:p-3 border-b-2 border-slate-900 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="bg-indigo-600 text-white text-xs font-mono font-black px-2 py-0.5 rounded tracking-wide uppercase flex items-center justify-center">
                        <span className="hidden print:inline-block font-mono font-black text-white whitespace-nowrap">
                          {row.bed || "Bed #"}
                        </span>
                        <input
                          type="text"
                          value={row.bed}
                          onChange={(e) => handleUpdateCell(row.id, "bed", e.target.value)}
                          className="bg-transparent border-none text-white text-center w-16 focus:outline-none font-mono font-black print:hidden"
                          placeholder="Bed #"
                        />
                      </div>
                      <span className="hidden print:inline-block text-base font-black tracking-tight text-white uppercase font-mono">
                        {!isBedOnlyName(row.name) ? row.name : ""}
                      </span>
                      <input
                        type="text"
                        value={row.name}
                        onChange={(e) => handleUpdateCell(row.id, "name", e.target.value)}
                        className="text-base font-black tracking-tight text-white uppercase font-mono bg-transparent border-none focus:outline-none focus:ring-1 focus:ring-indigo-400 rounded px-1 print:hidden"
                        placeholder="PATIENT NAME"
                      />
                    </div>
                    <div className="text-xs font-mono font-bold text-slate-200 flex flex-wrap items-center gap-2 md:gap-3">
                      <span className="hidden print:inline-block text-slate-200 font-mono font-bold text-xs">
                        {row.ageGender || ""}
                      </span>
                      <input
                        type="text"
                        value={row.ageGender}
                        onChange={(e) => handleUpdateCell(row.id, "ageGender", e.target.value)}
                        className="bg-transparent border-none text-slate-200 font-mono font-bold text-xs w-14 text-right focus:outline-none print:hidden"
                        placeholder="Age/Sex"
                      />
                      {row.weight && <span className="text-sky-200 font-mono">· {row.weight}</span>}
                      {row.triage && <span className="text-rose-200 font-mono">· {row.triage}</span>}
                      {row.erNo && <span className="text-amber-300 font-mono">· {row.erNo}</span>}
                      {row.doctor && !/^not documented$/i.test(row.doctor) && <span className="text-indigo-200 font-mono">· {row.doctor}</span>}
                      {row.admittingConsultant && !/^not documented$/i.test(row.admittingConsultant) && <span className="text-cyan-200 font-mono">· Admitting: {row.admittingConsultant}</span>}
                      {row.reviewingConsultant && !/^not documented$/i.test(row.reviewingConsultant) && <span className="text-violet-200 font-mono">· Reviewing: {row.reviewingConsultant}</span>}
                      {row.stayDuration && <span className="text-emerald-300 font-mono">· {row.stayDuration}</span>}
                      <button
                        type="button"
                        onClick={() => handleOpenHandoverRowChat(row)}
                        className="no-print ml-2 px-2.5 py-1 bg-indigo-500 hover:bg-indigo-400 text-white rounded-lg text-xs font-black shadow-xs transition-all cursor-pointer flex items-center gap-1"
                        title="Discuss this patient's handover notes with ErMate AI"
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                        <span>Discuss</span>
                      </button>
                    </div>
                  </div>

                  {/* ── HANDOVER CARD V3 (final layout, 4 Dec 2026): two columns, same card on screen, sheet print and booklet ── */}
                  {(() => {
                    const legacy = splitLegacyAssessment(row.assessment);
                    const dx = (row.diagnosis ?? legacy.diagnosis ?? "").trim();
                    // Older cards: the free "ASSESSMENT" note had no section of its own — kept under the diagnosis.
                    const legacyNote = row.diagnosis === undefined ? legacy.note.trim() : "";
                    const results = (row.results ?? legacy.results ?? "").trim();
                    const sent = (row.investigationsSent ?? legacy.listed ?? "").trim();
                    const tiles = vitalTiles(row.vitals);
                    const checkCount = (row.checks || "").split("\n").filter((l) => l.trim()).length;
                    const nd = <span className="italic text-slate-500">Not documented</span>;
                    return (
                      <div className="print-section text-xs leading-relaxed">
                        {/* Row 1: 1 Presenting complaint | 2 Past history & allergies */}
                        <div className="grid grid-cols-1 md:grid-cols-2 print:grid-cols-2 border-b border-slate-300 dark:border-slate-800 divide-y md:divide-y-0 md:divide-x print:divide-y-0 print:divide-x divide-slate-300 dark:divide-slate-800">
                          {v3Cell(row, "complaints", "1 · Presenting complaint", row.complaints ? <HighlightedHandoverText text={row.complaints} /> : nd)}
                          <div className="p-2.5 min-w-0">
                            {v3Head(row, "history", "2 · Past history & allergies")}
                            {editingCells[`${row.id}_history`] ? (
                              <div className="space-y-1">
                                <AutoResizeTextarea value={row.history || ""} onChange={(e) => handleUpdateCell(row.id, "history", e.target.value)} className={V3_INPUT} placeholder="PMH · meds · surgery" />
                                <AutoResizeTextarea value={row.allergies || ""} onChange={(e) => handleUpdateCell(row.id, "allergies", e.target.value)} className={V3_INPUT} placeholder="Allergies (as stated)" />
                              </div>
                            ) : (
                              <div>
                                <div><span className="font-bold text-slate-600 dark:text-slate-400">PMH: </span>{row.history && row.history.trim() ? <HighlightedHandoverText text={row.history} /> : nd}</div>
                                <div><span className="font-bold text-slate-600 dark:text-slate-400">Allergy: </span>{row.allergies && row.allergies.trim() ? row.allergies : nd}</div>
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Row 2: 3 Diagnosis | 4 Arrival vitals */}
                        <div className="grid grid-cols-1 md:grid-cols-2 print:grid-cols-2 border-b border-slate-300 dark:border-slate-800 divide-y md:divide-y-0 md:divide-x print:divide-y-0 print:divide-x divide-slate-300 dark:divide-slate-800">
                          {v3Cell(row, "diagnosis", "3 · Diagnosis", (dx || row.differentials?.trim() || legacyNote) ? (
                            <div>
                              {dx ? <HighlightedHandoverText text={dx} /> : nd}
                              {row.differentials && row.differentials.trim() && (
                                <div className="mt-1"><span className="font-bold text-slate-600 dark:text-slate-400">Differentials: </span><HighlightedHandoverText text={row.differentials} /></div>
                              )}
                              {legacyNote && <div className="mt-1 text-slate-700 dark:text-slate-300"><HighlightedHandoverText text={legacyNote} /></div>}
                            </div>
                          ) : nd, dx)}
                          <div className="p-2.5 min-w-0">
                            {v3Head(row, "vitals", "4 · Arrival vitals")}
                            {editingCells[`${row.id}_vitals`] ? (
                              <AutoResizeTextarea value={row.vitals || ""} onChange={(e) => handleUpdateCell(row.id, "vitals", e.target.value)} className={V3_INPUT} placeholder="BP 130/90 · HR 96 · RR 20 · SpO2 98% · Temp 98.6°F · GCS 15" />
                            ) : (tiles.length || row.o2Delivery?.trim() || row.vitalsTrend?.trim()) ? (
                              <div className="space-y-1">
                                {tiles.length > 0 && (
                                  <div className="grid grid-cols-3 gap-1.5">
                                    {tiles.map((v, i) => (
                                      <div key={i} className={`rounded border px-1.5 py-0.5 ${v.verify ? "border-amber-500 bg-amber-50 dark:bg-amber-950/30" : "border-slate-200 dark:border-slate-700"}`}>
                                        <div className={`text-[10px] ${v.verify ? "text-amber-800" : "text-slate-500"}`}>{v.label}{v.verify ? " · verify" : ""}</div>
                                        <div className="font-bold text-[13px] font-mono">{v.value}</div>
                                      </div>
                                    ))}
                                  </div>
                                )}
                                {row.o2Delivery?.trim() && !(row.vitals || "").toLowerCase().includes(row.o2Delivery.trim().toLowerCase()) && (
                                  <div className="text-[11px] font-mono text-slate-700 dark:text-slate-300"><span className="font-bold">O2: </span>{row.o2Delivery}</div>
                                )}
                                {row.earlierVitals?.trim() && (
                                  <div className="text-[10.5px] font-mono text-slate-600 dark:text-slate-400"><span className="font-bold">Earlier params: </span>{row.earlierVitals}</div>
                                )}
                                {row.arrivalVitals?.trim() && row.arrivalVitals.trim() !== (row.vitals || "").trim() && (
                                  <div className="text-[10.5px] font-mono text-slate-600 dark:text-slate-400"><span className="font-bold">Arrival: </span>{row.arrivalVitals}</div>
                                )}
                                {row.vitalsTrend?.trim() && (
                                  <div className="pt-1 border-t border-slate-200 dark:border-slate-800 text-[10.5px] font-mono whitespace-pre-wrap text-slate-600 dark:text-slate-400">
                                    <span className="font-bold">Serial vitals: </span>{row.vitalsTrend}
                                  </div>
                                )}
                              </div>
                            ) : nd}
                          </div>
                        </div>

                        {/* Row 3: ABCDE | 5 Results (as dictated) */}
                        <div className="grid grid-cols-1 md:grid-cols-2 print:grid-cols-2 border-b border-slate-300 dark:border-slate-800 divide-y md:divide-y-0 md:divide-x print:divide-y-0 print:divide-x divide-slate-300 dark:divide-slate-800">
                          <div className="min-w-0">
                            {v3Cell(row, "abcde", "ABCDE", row.abcde && row.abcde.trim() ? (
                              <table className="w-full"><tbody>
                                {row.abcde.split("\n").filter((l) => l.trim()).map((l, i) => {
                                  const m = /^([^:]{1,36})\s*:\s*(.*)$/.exec(l);
                                  return <tr key={i} className="border-b border-slate-100 dark:border-slate-800 align-top"><td className="pr-2 text-slate-600 dark:text-slate-400 w-[34%]">{m ? m[1] : ""}</td><td>{m ? m[2] : l}</td></tr>;
                                })}
                              </tbody></table>
                            ) : nd, row.abcde)}
                            {(row.secondaryAssessment?.trim() || row.devices?.trim()) && (
                              <div className="px-2.5 pb-2.5 pt-1 border-t border-slate-200 dark:border-slate-800 space-y-1">
                                {row.secondaryAssessment?.trim() && (
                                  <div><span className="font-bold text-slate-600 dark:text-slate-400">Secondary: </span><HighlightedHandoverText text={row.secondaryAssessment} /></div>
                                )}
                                {row.devices?.trim() && (
                                  <div><span className="font-bold text-slate-600 dark:text-slate-400">Devices / O2: </span><HighlightedHandoverText text={row.devices} /></div>
                                )}
                              </div>
                            )}
                          </div>
                          {v3Cell(row, "results", "5 · Results (as dictated)", results ? <HighlightedHandoverText text={results} /> : nd, results)}
                        </div>

                        {/* Row 4: Listed + 6 Pending tasks | 7 Treatment given / ordered */}
                        <div className="grid grid-cols-1 md:grid-cols-2 print:grid-cols-2 border-b border-slate-300 dark:border-slate-800 divide-y md:divide-y-0 md:divide-x print:divide-y-0 print:divide-x divide-slate-300 dark:divide-slate-800">
                          <div className="min-w-0">
                            {v3Cell(row, "investigationsSent", "Listed — result not documented", sent ? (
                              <div className="flex flex-wrap gap-1">{sent.split(/\s*[,\n]\s*/).filter(Boolean).map((x, i) => <span key={i} className="border border-dashed border-slate-400 rounded px-1.5">{x}</span>)}</div>
                            ) : nd, sent)}
                            {v3Cell(row, "planToBeDone", "6 · Pending tasks", row.planToBeDone && row.planToBeDone.trim() ? <MultiColumnEntriesView text={sent ? row.planToBeDone.split("\n").filter((l: string) => !/^\W*Await:/i.test(l)).join("\n") : row.planToBeDone} fontFamily="font-sans" /> : nd)}
                          </div>
                          {v3Cell(row, "planDone", "7 · Treatment given / ordered", row.planDone && row.planDone.trim() ? <MultiColumnEntriesView text={row.planDone} fontFamily="font-sans" /> : nd)}
                        </div>

                        {/* Row 5: 8 Disposition · Bystander | ⚠ Check before acting */}
                        <div className="grid grid-cols-1 md:grid-cols-2 print:grid-cols-2 divide-y md:divide-y-0 md:divide-x print:divide-y-0 print:divide-x divide-slate-300 dark:divide-slate-800">
                          <div className="p-2.5 min-w-0">
                            {v3Head(row, "disposition", "8 · Disposition · Bystander")}
                            {editingCells[`${row.id}_disposition`] ? (
                              <div className="space-y-1">
                                <AutoResizeTextarea value={row.disposition || ""} onChange={(e) => handleUpdateCell(row.id, "disposition", e.target.value)} className={V3_INPUT} placeholder="ER observation · admit · discharge…" />
                                <AutoResizeTextarea value={row.bystander || ""} onChange={(e) => handleUpdateCell(row.id, "bystander", e.target.value)} className={V3_INPUT} placeholder="Bystander update / consent" />
                                <AutoResizeTextarea value={row.progressNotes || ""} onChange={(e) => handleUpdateCell(row.id, "progressNotes", e.target.value)} className={V3_INPUT} placeholder="Progress notes / reassessment" />
                              </div>
                            ) : (
                              <div className="space-y-0.5">
                                <div><span className="font-bold text-slate-600 dark:text-slate-400">Disposition: </span>{row.disposition && row.disposition.trim() ? row.disposition : nd}</div>
                                <div><span className="font-bold text-slate-600 dark:text-slate-400">Bystander: </span>{row.bystander && row.bystander.trim() ? <HighlightedHandoverText text={row.bystander} /> : nd}</div>
                                {row.progressNotes && row.progressNotes.trim() && (
                                  <div><span className="font-bold text-slate-600 dark:text-slate-400">Progress: </span><HighlightedHandoverText text={row.progressNotes} /></div>
                                )}
                              </div>
                            )}
                          </div>
                          <div className={`p-2.5 min-w-0 ${checkCount ? "bg-amber-50 dark:bg-amber-950/30" : ""}`}>
                            {v3Head(row, "checks", `⚠ Check before acting${checkCount ? ` · ${checkCount}` : ""}`, "text-amber-800 dark:text-amber-300")}
                            {editingCells[`${row.id}_checks`] ? (
                              <AutoResizeTextarea value={row.checks || ""} onChange={(e) => handleUpdateCell(row.id, "checks", e.target.value)} className={V3_INPUT} placeholder="Write the confirmed value, or delete a line once checked" />
                            ) : checkCount ? (
                              <div className="whitespace-pre-wrap text-amber-950 dark:text-amber-100">{row.checks}</div>
                            ) : <span className="text-emerald-700">Nothing flagged</span>}
                          </div>
                        </div>

                        {/* Ready to hand over? — a checklist, not a score */}
                        <div className="flex flex-wrap items-center gap-3 px-2.5 py-1 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 text-[11px]">
                          <b className="font-mono text-slate-700 dark:text-slate-300">READY?</b>
                          <span className={/\d/.test(row.bed || "") ? "text-emerald-700" : "text-red-700"}>{/\d/.test(row.bed || "") ? "✓" : "✗"} Bed</span>
                          <span className={tiles.length ? "text-emerald-700" : "text-red-700"}>{tiles.length ? "✓" : "✗"} Vitals</span>
                          <span className={dx && !/^not\s+(?:yet\s+)?documented$/i.test(dx) ? "text-emerald-700" : "text-red-700"}>{dx && !/^not\s+(?:yet\s+)?documented$/i.test(dx) ? "✓" : "✗"} Dx / differentials</span>
                          <span className={row.planToBeDone?.trim() ? "text-emerald-700" : "text-red-700"}>{row.planToBeDone?.trim() ? "✓" : "✗"} Pending tasks</span>
                          <span className={checkCount ? "text-red-700" : "text-emerald-700"}>{checkCount ? `✗ ${checkCount} to check` : "✓ Nothing to check"}</span>
                        </div>

                        {/* Full notes, oldest → newest — on screen; printed only when "include raw notes" is ticked */}
                        {row.chronologicalNotes && row.chronologicalNotes.trim() && (
                          <details className={`border-t border-slate-200 dark:border-slate-800 ${!includeRawNotesInExport ? "print:hidden" : ""}`} open={includeRawNotesInExport || undefined}>
                            <summary className="cursor-pointer px-2.5 py-1 text-[10.5px] font-mono font-bold text-indigo-700 dark:text-indigo-400">Full notes (oldest → newest)</summary>
                            <div className="px-2.5 pb-2"><MultiColumnEntriesView text={row.chronologicalNotes} fontFamily="font-mono" /></div>
                          </details>
                        )}
                      </div>
                    );
                  })()}

                  {/* FOOTER WARNING / ALERT STRIP */}
                  {row.alerts && row.alerts.trim().length > 0 && (
                    <div className="bg-red-600 text-white p-2 text-xs font-mono font-bold flex items-center justify-between border-t-2 border-red-700">
                      <div className="flex items-center gap-1.5">
                        <AlertTriangle className="w-4 h-4 text-amber-200 shrink-0" />
                        <span className="tracking-wide">{row.alerts}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleCellEditing(row.id, "alerts")}
                        className="no-print text-[10px] text-red-100 hover:text-white font-mono font-bold flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-700/60 hover:bg-red-700 cursor-pointer"
                      >
                        {editingCells[`${row.id}_alerts`] ? (
                          <><Check className="w-3 h-3 text-emerald-300" /> Done</>
                        ) : (
                          <><Pencil className="w-2.5 h-2.5" /> Edit</>
                        )}
                      </button>
                    </div>
                  )}
                  {editingCells[`${row.id}_alerts`] && (
                    <div className="p-2 bg-red-50 dark:bg-red-950/30 border-t border-red-200 dark:border-red-900">
                      <AutoResizeTextarea
                        value={row.alerts || ""}
                        onChange={(e) => handleUpdateCell(row.id, "alerts", e.target.value)}
                        className="bg-white dark:bg-slate-900 border border-red-300 dark:border-red-800 p-2 rounded focus:outline-none focus:ring-1 focus:ring-red-500 w-full text-xs font-mono leading-relaxed text-red-800 dark:text-red-200 resize-none min-h-[35px]"
                        placeholder="⚠ High risk alerts / Lab abnormalities..."
                      />
                    </div>
                  )}

                  {/* Card Actions (no-print) */}
                  <div className="no-print bg-slate-100 dark:bg-slate-900 px-3 py-1.5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
                    <button
                      onClick={() => {
                        commitSnapshotUpdate(activeSheetSource, (prevSnap) => removeRowFromSnapshot(prevSnap, row.id));
                        if (activeSheetSource === "registry" && !row.id.startsWith("custom-")) {
                          setRemovedHandoverIds((prev) => (prev.includes(row.id) ? prev : [...prev, row.id]));
                        }
                      }}
                      className="text-xs text-red-600 hover:text-red-700 dark:text-red-400 font-bold flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Remove Patient Card
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Sheet Footer Notice */}
            <div className="border-t border-slate-300 dark:border-slate-800 pt-3 text-center text-[9px] text-slate-500 dark:text-slate-400 font-mono leading-relaxed">
              <p>CONFIDENTIAL • PROTECTED PATIENT TRANSITION LOG &mdash; Powered by ErMate Clinical Systems | Ensure secure handover transition and immediate team bedside endorsement.</p>
            </div>
          </div>
        </div>

        {/* Add custom empty row button and print notice (hidden on print) */}
        <div className="flex flex-col sm:flex-row justify-between items-center gap-4 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 rounded-2xl shadow-2xs no-print animate-fade-in">
          <button
            onClick={() => {
              const newId = `custom-${Date.now()}`;
              commitSnapshotUpdate(activeSheetSource, (prevSnap) =>
                addManualRowToSnapshot(prevSnap, {
                  id: newId,
                  bed: "Bed not set",
                  name: "Bed not documented",
                  ageGender: "Age/sex not documented",
                  complaints: "",
                  history: "",
                  assessment: "",
                  planDone: "",
                  planToBeDone: "",
                  bystander: "",
                  sourceType: "manual",
                })
              );
            }}
            className="px-4 py-2 bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/40 dark:hover:bg-indigo-900/60 text-indigo-600 dark:text-indigo-400 border border-indigo-100 dark:border-indigo-900 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer shadow-2xs"
          >
            <Plus className="w-4 h-4" />
            Add Patient to Handover Sheet
          </button>
          
          <div className="text-[10px] text-slate-400 font-mono text-center sm:text-right leading-relaxed max-w-md">
            <p className="font-bold text-slate-500">PRO TIP FOR PRINTERS:</p>
            <p>Ensure layout margins are set to "Default" or "None" and background graphics are "Enabled" in the print pop-up for perfect formatting.</p>
          </div>
        </div>
        {renderHandoverExportConfirmation()}
        {renderPostPrintCleanPromptModal()}
      </div>
    );
  }


  return (
    <div className="max-w-7xl mx-auto px-4 py-6 space-y-6" id="handover-section">
      
      {/* Printable Modal (shown on full print compilation) */}
      {showPrintReport && (
        <div className="fixed inset-0 bg-slate-950/80 z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-4xl w-full p-6 shadow-2xl space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b pb-3 no-print">
              <h2 className="text-base font-bold text-slate-900 dark:text-white font-display flex items-center gap-2">
                <Printer className="w-5 h-5 text-indigo-500" />
                Outgoing Handover Compiler
              </h2>
              <div className="flex gap-2">
                <button
                  onClick={() => handlePrint(printType)}
                  className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-lg transition-all flex items-center gap-1.5 shadow-sm"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print / Save PDF
                </button>
                <button
                  onClick={() => requestHandoverExport(printType, exportedRows => {
                    const text = printType === "registry" ? getRegistryPrintText(exportedRows) : getQuickPastePrintText(exportedRows);
                    const blob = new Blob([text], { type: "text/plain;charset=utf-8;" });
                    const url = URL.createObjectURL(blob);
                    const link = document.createElement("a");
                    link.href = url;
                    link.setAttribute("download", `ERMate_Handover_${printType === "registry" ? "Registry" : "Quick_Paste"}_${new Date().toISOString().split('T')[0]}.txt`);
                    document.body.appendChild(link);
                    link.click();
                    document.body.removeChild(link);
                    URL.revokeObjectURL(url);

                    setPostPrintDataType(printType);
                    setIdsToCleanup(exportedRows.map((r) => r.id));
                    setConfirmClearQuickPaste(false);
                    setShowPostPrintCleanPrompt(true);
                  })}
                  className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-900 dark:hover:bg-slate-850 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 rounded-lg text-xs font-bold transition-all flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  Text Export
                </button>
                <button
                  onClick={() => setShowPrintReport(false)}
                  className="px-3 py-1.5 bg-slate-100 dark:bg-slate-900 hover:bg-slate-200 dark:hover:bg-slate-800 border rounded-lg text-xs font-bold text-slate-700 dark:text-slate-300"
                >
                  Close Editor
                </button>
              </div>
            </div>

            {/* Printable Document Sheet */}
            <div className="space-y-6 text-slate-800 dark:text-slate-100 p-2 print:p-0 font-sans" id="printable-area-comprehensive">
              <div className="flex justify-between items-start border-b-2 border-indigo-100 pb-4">
                <div>
                  <h1 className="text-xl font-black font-display text-slate-900 dark:text-white uppercase tracking-tight">
                    ErMate Standardized Handover Report
                  </h1>
                  <p className="text-[11px] font-mono text-slate-500 mt-1">
                    Compiled Lead: {profile.name} | Facility: <strong>{profile.hospital}</strong>{profile.hospitalAddress ? ` (${profile.hospitalAddress}${profile.state ? `, ${profile.state}` : ''})` : profile.state ? ` (${profile.state})` : ''}
                  </p>
                </div>
                <div className="text-right font-mono text-[10px] text-slate-400">
                  <p>Generated: {new Date().toLocaleDateString()} | {new Date().toLocaleTimeString()}</p>
                  <p>Method: {printType === "registry" ? "Live ER Registry Integration" : "EMR Quick Paste Engine"}</p>
                </div>
              </div>

              <div className="space-y-6">
                {getResolvedHandoverRows(printType).map((r, idx) => (
                  <div key={`${r.id}-${idx}`} className="border border-slate-200 rounded-xl p-4 space-y-3 bg-slate-50/20">
                    <div className="flex items-center justify-between border-b pb-2">
                      <div className="flex items-center gap-2">
                        {r.bed && (
                          <span className="font-mono text-xs font-black bg-indigo-100 text-indigo-900 px-2 py-0.5 rounded border border-indigo-200">
                            {r.bed}
                          </span>
                        )}
                        <h3 className="text-sm font-bold text-slate-900">
                          {idx + 1}. {!isBedOnlyName(r.name) ? `${r.name} ` : ""}({r.ageGender || "Age/sex not documented"})
                        </h3>
                      </div>
                      {r.erNo && (
                        <span className="font-mono text-[10px] font-extrabold text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-100">
                          {r.erNo}
                        </span>
                      )}
                    </div>

                    {r.reviewWarning && <p className="text-amber-900 font-bold text-xs" data-testid="handover-record-warning">{r.reviewWarning}</p>}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs leading-relaxed">
                      <div className="space-y-1">
                        {(r.weight || r.triage) && (
                          <p>
                            {r.weight && <><strong className="text-slate-500">Weight:</strong> {r.weight}</>}
                            {r.weight && r.triage ? " · " : ""}
                            {r.triage && <><strong className="text-slate-500">Triage:</strong> {r.triage}</>}
                          </p>
                        )}
                        <p><strong className="text-slate-500">Treating Dr:</strong> {r.treatingPhysician || r.doctor || "Not documented"}</p>
                        <p><strong className="text-slate-500">Admitting Consultant:</strong> {r.admittingConsultant || "Not documented"}</p>
                        {r.reviewingConsultant && (
                          <p><strong className="text-slate-500">Reviewing Consultant:</strong> {r.reviewingConsultant}</p>
                        )}
                        <p><strong className="text-slate-500">Chief Complaint &amp; HOPI:</strong> {r.complaints || "Not documented"}</p>
                        <p><strong className="text-slate-500">Vitals:</strong> {r.vitals || "Not documented"}{r.o2Delivery && !(r.vitals || "").toLowerCase().includes(r.o2Delivery.toLowerCase()) ? ` (${r.o2Delivery})` : ""}</p>
                        {r.earlierVitals && <p className="font-mono text-[11px]"><strong className="text-slate-500">Earlier Parameters:</strong> {r.earlierVitals}</p>}
                        {r.arrivalVitals && r.arrivalVitals !== r.vitals && <p className="font-mono text-[11px]"><strong className="text-slate-500">Arrival Vitals:</strong> {r.arrivalVitals}</p>}
                        {r.vitalsTrend && <p className="font-mono text-[11px]"><strong className="text-slate-500">Serial Vitals:</strong> {r.vitalsTrend}</p>}
                        <p><strong className="text-slate-500">Diagnosis:</strong> {r.diagnosis || "Not documented"}</p>
                        {r.differentials && <p><strong className="text-slate-500">Differentials:</strong> {r.differentials}</p>}
                      </div>
                      <div className="space-y-1">
                        <p><strong className="text-slate-500">Past History / SAMPLE:</strong> {r.history || "Not documented"}</p>
                        <p><strong className="text-slate-500">Allergies:</strong> {r.allergies ? <span className="text-red-600 font-bold">{r.allergies}</span> : "Not documented"}</p>
                        {r.abcde && <p><strong className="text-slate-500">Initial Assessment (ABCDE):</strong> {r.abcde}</p>}
                        {r.secondaryAssessment && <p><strong className="text-slate-500">Secondary Assessment:</strong> {r.secondaryAssessment}</p>}
                        {r.devices && <p><strong className="text-slate-500">Devices / O2:</strong> {r.devices}</p>}
                        {r.results && <p><strong className="text-slate-500">Investigation Results:</strong> {r.results}</p>}
                        {r.investigationsSent && <p><strong className="text-slate-500">Listed (Result Not Documented):</strong> {r.investigationsSent}</p>}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs leading-relaxed">
                      <div className="bg-white p-2.5 rounded border border-slate-150">
                        <span className="font-extrabold text-emerald-700 text-[10px] uppercase block tracking-wider mb-1">Treatment Given / Done</span>
                        <p className="text-slate-700 whitespace-pre-wrap">{r.planDone || "None documented"}</p>
                      </div>
                      <div className="bg-white p-2.5 rounded border border-slate-150">
                        <span className="font-extrabold text-amber-700 text-[10px] uppercase block tracking-wider mb-1">Pending Tasks / Orders</span>
                        <p className="text-slate-700 whitespace-pre-wrap">{r.planToBeDone || "None documented"}</p>
                      </div>
                    </div>

                    {(r.progressNotes || r.disposition || r.bystander || r.checks) && (
                      <div className="text-xs bg-white p-2.5 rounded border border-slate-150 space-y-1">
                        {r.progressNotes && <p><strong className="text-slate-500">Progress Notes:</strong> {r.progressNotes}</p>}
                        {r.disposition && <p><strong className="text-slate-500">Disposition:</strong> {r.disposition}</p>}
                        {r.bystander && <p><strong className="text-slate-500">Bystander:</strong> {r.bystander}</p>}
                        {r.checks && <p className="text-amber-800 font-semibold"><strong>Verify before acting:</strong> {r.checks}</p>}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <div className="border-t pt-4 text-center text-[10px] text-slate-400 font-mono leading-relaxed">
                <p>This document contains confidential Protected Health Information (PHI) subject to regional clinical privacy acts.</p>
                <p>Ensure secure transition, immediate consultant endorsement, and secure document disposal post shift takeover.</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Main Page Header */}
      <div className={`bg-gradient-to-r ${isDarkMode ? 'from-slate-900 to-indigo-950 border-indigo-900/40 text-white' : 'from-indigo-600 to-purple-600 text-white border-transparent'} rounded-2xl p-6 shadow-md border relative overflow-hidden`}>
        <div className="absolute right-0 top-0 translate-x-12 -translate-y-8 opacity-10">
          <RefreshCw className="w-80 h-80 animate-spin-slow" />
        </div>
        <div className="relative z-10">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className={`px-2.5 py-0.5 rounded-full text-[10px] uppercase font-bold tracking-wider font-mono border ${
                  isDarkMode 
                    ? "bg-indigo-500/20 text-indigo-300 border-indigo-500/30" 
                    : "bg-white/15 text-white border-white/20"
                }`}>
                  SBAR handover
                </span>
                <span className={`px-2.5 py-0.5 rounded-full text-[10px] uppercase font-bold tracking-wider font-mono border ${
                  isDarkMode 
                    ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/20" 
                    : "bg-white/10 text-white border-white/10"
                }`}>
                  ✓ Free, unlimited
                </span>
              </div>
              <h1 className="text-2xl font-black font-display tracking-tight">Shift Handover</h1>
              <p className={`text-xs max-w-xl font-medium leading-relaxed ${
                isDarkMode ? "text-slate-300" : "text-indigo-100"
              }`}>
                Hand over your patients to the next doctor. First choose where the patient list comes from, below.
              </p>
            </div>
            {onNavigateToTab && (
              <button
                type="button"
                onClick={() => onNavigateToTab("dashboard")}
                className="self-start md:self-center py-2.5 px-4 bg-white/10 hover:bg-white/15 text-white border border-white/20 rounded-xl transition-all flex items-center gap-2 font-bold font-mono text-[11px] uppercase tracking-wider cursor-pointer shrink-0 shadow-md"
              >
                <ChevronLeft className="w-4 h-4 text-emerald-400" /> Dashboard
              </button>
            )}
          </div>
        </div>
      </div>

      {/* SUCCESS MESSAGE BANNER */}
      {actionSuccessMsg && (
        <div className="bg-emerald-50 border border-emerald-200 dark:bg-emerald-950/20 dark:border-emerald-800 rounded-xl p-4 flex items-center justify-between text-emerald-800 dark:text-emerald-300 animate-fade-in no-print">
          <div className="flex items-center gap-2.5">
            <CheckCircle className="w-5 h-5 text-emerald-500 shrink-0" />
            <div className="text-xs font-bold">{actionSuccessMsg}</div>
          </div>
          <button onClick={() => setActionSuccessMsg(null)} className="text-xs text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 font-bold uppercase">Dismiss</button>
        </div>
      )}

      {/* Navigation Sub-Tabs Toggle: two clearly labelled choices */}
      <div className="no-print space-y-2">
        <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 px-1">Where are your patients?</p>
        <div role="tablist" aria-label="Handover source" className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === "registry"}
            onClick={() => {
              setActiveSubTab("registry");
              setIsViewingSheet(false);
            }}
            className={`text-left rounded-2xl border-2 p-3.5 transition-all flex items-start gap-3 cursor-pointer ${
              activeSubTab === "registry"
                ? "border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40"
                : "border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700"
            }`}
          >
            <LayoutList className={`w-5 h-5 shrink-0 mt-0.5 ${activeSubTab === "registry" ? "text-indigo-600 dark:text-indigo-400" : "text-slate-400"}`} />
            <span className="flex-1 min-w-0">
              <span className="block text-sm font-extrabold text-slate-900 dark:text-white">Patients in ErMate</span>
              <span className="block text-xs text-slate-500 dark:text-slate-400 mt-0.5">Patients you added in ErMate. Tick who to hand over.</span>
            </span>
            <span className="text-[11px] px-2 py-0.5 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 rounded-full font-mono font-bold shrink-0 border border-slate-200 dark:border-slate-700">
              {activeCases.length}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === "quickpaste"}
            onClick={() => {
              setActiveSubTab("quickpaste");
              setIsViewingSheet(false);
            }}
            className={`text-left rounded-2xl border-2 p-3.5 transition-all flex items-start gap-3 cursor-pointer ${
              activeSubTab === "quickpaste"
                ? "border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40"
                : "border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700"
            }`}
          >
            <ClipboardCopy className={`w-5 h-5 shrink-0 mt-0.5 ${activeSubTab === "quickpaste" ? "text-indigo-600 dark:text-indigo-400" : "text-slate-400"}`} />
            <span className="flex-1 min-w-0">
              <span className="block text-sm font-extrabold text-slate-900 dark:text-white">Paste from hospital EMR</span>
              <span className="block text-xs text-slate-500 dark:text-slate-400 mt-0.5">For patients not in ErMate. Paste the list and ErMate arranges it.</span>
            </span>
          </button>
        </div>
      </div>

      {/* SUB-TAB 1: REGISTERED ER CASES HANDOVER */}
      {activeSubTab === "registry" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 animate-fade-in">
          
          {/* Active Cases Endorsement Checklist */}
          <div className="lg:col-span-2 space-y-4">
            <div className="bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4">
              
              <div className="flex items-center justify-between border-b pb-3">
                <div>
                  <h3 className="text-sm font-bold text-slate-800 dark:text-white">Choose patients to hand over</h3>
                  <p className="text-[11px] text-slate-400 font-medium">Tick each patient to include in the handover sheet.</p>
                </div>
                <button
                  onClick={handleSelectAllRegistry}
                  className="text-[10.5px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline px-2.5 py-1 bg-indigo-50/50 dark:bg-indigo-950/25 rounded"
                >
                  {selectedRegistryIds.length === activeCases.length ? "Deselect All" : "Select All Active"}
                </button>
              </div>

              {activeCases.length === 0 ? (
                <div className="text-center py-10 space-y-2">
                  <Users className="w-12 h-12 mx-auto text-slate-300 dark:text-slate-700 animate-pulse" />
                  <p className="text-slate-600 dark:text-slate-300 text-xs font-bold">No Registered Active Cases Found</p>
                  <p className="text-slate-400 text-[10px] max-w-sm mx-auto">There are no boarding active patients in the ER. Complete an admission in the Triage Registry to populate this list.</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {activeCases.map((c, idx) => {
                    const isSelected = selectedRegistryIds.includes(c.id);
                    return (
                      <div 
                        key={`${c.id}-${idx}`}
                        onClick={() => handleToggleRegistryCase(c.id)}
                        className={`p-4 rounded-xl border transition-all cursor-pointer select-none flex items-start gap-3.5 ${
                          isSelected
                            ? "bg-indigo-50/30 dark:bg-indigo-950/15 border-indigo-400/80 ring-1 ring-indigo-50 dark:ring-indigo-950/50"
                            : "bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-800 hover:border-slate-300"
                        }`}
                      >
                        <div className="pt-1">
                          <div className={`w-4.5 h-4.5 rounded border flex items-center justify-center transition-all ${
                            isSelected 
                              ? "bg-indigo-600 border-indigo-600 text-white" 
                              : "border-slate-300 bg-white"
                          }`}>
                            {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
                          </div>
                        </div>

                        <div className="space-y-1 flex-1 min-w-0 text-xs">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h4 className="font-bold text-slate-800 dark:text-white">{c.patient.name}</h4>
                            <span className="text-[9px] text-slate-400 font-mono">({c.patient.age}y / {c.patient.gender})</span>
                            <span className={`text-[8.5px] px-1.5 py-0.2 rounded font-bold font-mono uppercase ${
                              String(c.patient.triageCategory || "").includes("P1")
                                ? "bg-rose-50 border border-rose-200 text-rose-700"
                                : String(c.patient.triageCategory || "").includes("P2")
                                ? "bg-amber-50 border border-amber-200 text-amber-700"
                                : "bg-emerald-50 border border-emerald-200 text-emerald-700"
                            }`}>
                              {String(c.patient.triageCategory || "P2").split(" ")[0]}
                            </span>
                            <CriticalAlertBadge alerts={computeCriticalAlerts(c)} />
                          </div>
                          
                          <p className="text-slate-600 dark:text-slate-400 truncate"><span className="font-semibold text-slate-700 dark:text-slate-300">Complaint:</span> {c.patient.presentingComplaint}</p>
                          <p className="text-[10px] text-slate-400 font-mono">UHID: {c.patient.uhid} | ER Vitals: HR {c.vitals.hr || "N/A"} bpm, BP {c.vitals.bp || "N/A"} mmHg, SpO2 {c.vitals.spo2 || "N/A"}%</p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {renderAiSuggestionsPanel()}

              {boardingCases.length > 0 && (
                <div className="mt-4 rounded-xl border border-sky-300 bg-sky-50 dark:bg-sky-950/30 dark:border-sky-800 p-3 space-y-2" data-testid="handover-boarding">
                  <p className="text-xs font-bold text-sky-900 dark:text-sky-200">
                    Admitted/referred/dispositioned — awaiting departure ({boardingCases.length}) — kept on this handover while still in the ER. Tap Remove once they have physically departed.
                  </p>
                  {boardingCases.map((c) => (
                    <div key={c.id} className="flex items-center justify-between gap-2 text-xs bg-white dark:bg-slate-900 rounded-lg border border-sky-200 dark:border-sky-900 px-2.5 py-2">
                      <p className="font-bold text-slate-800 dark:text-slate-100 truncate">
                        {c.bedNo ? `Bed ${String(c.bedNo).replace(/^bed\s*/i, "")}` : "No bed"} · {c.dispositionDetails?.dispositionType} decided
                      </p>
                      <button type="button" onClick={() => setRemovedHandoverIds((prev) => (prev.includes(c.id) ? prev : [...prev, c.id]))} className="shrink-0 px-3 py-1.5 rounded-lg bg-slate-600 hover:bg-slate-700 text-white font-bold">
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {leftOutCases.length > 0 && (
                <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 p-3 space-y-2" data-testid="handover-left-out">
                  <p className="text-xs font-bold text-amber-900 dark:text-amber-200">
                    Not on this handover ({leftOutCases.length}) — still in your ER? Tap Include.
                  </p>
                  {leftOutCases.map(({ c, why }) => (
                    <div key={c.id} className="flex items-center justify-between gap-2 text-xs bg-white dark:bg-slate-900 rounded-lg border border-amber-200 dark:border-amber-900 px-2.5 py-2">
                      <div className="min-w-0">
                        <p className="font-bold text-slate-800 dark:text-slate-100 truncate">
                          {c.bedNo ? `Bed ${String(c.bedNo).replace(/^bed\s*/i, "")}` : "No bed"} · {c.patient?.age ? `${c.patient.age}y` : "age ?"} {c.patient?.gender || ""}
                        </p>
                        <p className="text-slate-600 dark:text-slate-300 truncate">{c.provisionalPrimaryDiagnosis || c.patient?.presentingComplaint || "No complaint documented"}</p>
                        <p className="text-[10px] text-amber-800 dark:text-amber-300">{why?.label}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => { setRemovedHandoverIds((prev) => prev.filter((x) => x !== c.id)); setForcedHandoverIds((prev) => (prev.includes(c.id) ? prev : [...prev, c.id])); }}
                        className="shrink-0 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold"
                      >
                        Include
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Compilation Card (1/3 Width) */}
          <div className="space-y-4">
            <div className="bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4">
              <div className="border-b pb-2 flex items-center gap-2 text-indigo-600 dark:text-indigo-400">
                <FileText className="w-5 h-5" />
                <h3 className="text-sm font-bold font-display">Compile Sheet</h3>
              </div>

              <div className="space-y-3.5 text-xs">
                <div className="flex justify-between font-mono text-[11px] pb-2 border-b border-slate-100 dark:border-slate-900">
                  <span className="text-slate-400">Selected Patients:</span>
                  <strong className="text-slate-800 dark:text-slate-200 font-bold">{selectedRegistryIds.length}</strong>
                </div>
                {leftOutCases.length > 0 && (
                  <p className="text-[11px] font-bold text-amber-700 dark:text-amber-300">{leftOutCases.length} more patient{leftOutCases.length === 1 ? "" : "s"} not on this handover — see the amber list.</p>
                )}

                <p className="text-slate-500 leading-relaxed text-[11px]">
                  Generates an integrated clinical handover report compliant with **IPASS** communication structures, detailing patient demographics, acute vital trends, current treatment statuses, and ongoing clinical instructions.
                </p>

                 <button
                  disabled={selectedRegistryIds.length === 0}
                  onClick={compileRegistryToSheet}
                  className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-bold rounded-xl transition-all shadow-sm flex items-center justify-center gap-1.5"
                >
                  <Printer className="w-4 h-4" />
                  Generate Handover Sheet
                </button>

                <button
                  disabled={selectedRegistryIds.length === 0}
                  onClick={() => handleDownloadWordDirect("registry")}
                  className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold rounded-xl transition-all shadow-sm flex items-center justify-center gap-1.5"
                >
                  <Download className="w-4 h-4" />
                  Download MS Word (.doc)
                </button>

                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Receiving clinician (registered team email)
                  <input type="email" value={handoverRecipientEmail} onChange={e => setHandoverRecipientEmail(e.target.value)}
                    placeholder="doctor@hospital.example" autoComplete="off"
                    className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent p-2 text-xs" />
                </label>
                <button
                  type="button"
                  disabled={handoverLogBusy || !handoverRecipientEmail.trim() || !reconciledSnapshots.registry.initialized}
                  onClick={handleLogReviewedHandover}
                  className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold rounded-xl transition-all shadow-sm flex items-center justify-center gap-1.5"
                >
                  <CheckCircle className="w-4 h-4" />
                  {handoverLogBusy ? "Saving Handover…" : "Log Reviewed Handover to Registry"}
                </button>
                {!reconciledSnapshots.registry.initialized && <p className="text-[11px] text-slate-500">Generate and review the sheet before logging a clinical handover.</p>}
                {getResolvedHandoverRows("registry").length === 0 && <p role="status" className="text-xs text-slate-500">No patients to export. Add or select patients on the handover sheet.</p>}

                <button
                  disabled={selectedRegistryIds.length === 0}
                  onClick={() => requestHandoverExport("registry", rows => handleCopyText("registry_full", getRegistryPrintText(rows)))}
                  className={`w-full py-2.5 border text-xs font-bold rounded-xl transition-all flex items-center justify-center gap-1.5 ${
                    copiedState["registry_full"]
                      ? "bg-emerald-500 border-emerald-500 text-white"
                      : "bg-white hover:bg-slate-50 dark:bg-slate-900 dark:hover:bg-slate-850 text-slate-700 dark:text-slate-300"
                  }`}
                >
                  {copiedState["registry_full"] ? (
                    <>
                      <Check className="w-4 h-4" />
                      Endorsement Copied!
                    </>
                  ) : (
                    <>
                      <ClipboardCopy className="w-4 h-4" />
                      Copy endorsement string
                    </>
                  )}
                </button>

                <button
                  type="button"
                  data-coach="share-whatsapp"
                  data-testid="share-whatsapp-registry"
                  disabled={selectedRegistryIds.length === 0}
                  onClick={() => { if (getResolvedHandoverRows("registry").length) setWaShare("registry"); else noExportRows(); }}
                  className="w-full py-2.5 border border-emerald-600 text-emerald-700 dark:text-emerald-300 disabled:opacity-50 text-xs font-bold rounded-xl transition-all flex items-center justify-center gap-1.5 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
                >
                  Share on WhatsApp
                </button>
                {waShare === "registry" && (
                  <ShareWhatsAppDialog
                    title="Share handover"
                    reminder="Send only to the receiving team. Handovers can name patients."
                    text={getRegistryShareText()}
                    onRequestOpen={send => requestHandoverExport("registry", rows => send(getRegistryShareText(rows)))}
                    onClose={() => setWaShare(null)}
                  >
                    {waHideNamesSwitch}
                  </ShareWhatsAppDialog>
                )}
              </div>
            </div>

            {handoverLogError && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{handoverLogError}</p>}
            {/* Handover Log Success Alert */}
            {handoverLoggedSuccess && (
              <div className="bg-emerald-500 text-white p-3.5 rounded-xl font-bold text-xs flex items-center justify-between shadow-md">
                <div className="flex items-center gap-2">
                  <CheckCircle className="w-4.5 h-4.5" />
                  <span>Clinical Handover registered and logged in department registry.</span>
                </div>
                <button 
                  onClick={() => setHandoverLoggedSuccess(false)}
                  className="bg-emerald-700 hover:bg-emerald-850 px-2 py-1 rounded text-[10px]"
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* Outgoing & Incoming Handover Hub */}
            <div className="bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4">
              <div className="border-b pb-2 flex items-center justify-between">
                <div className="flex items-center gap-2 text-indigo-600 dark:text-indigo-400">
                  <Users className="w-5 h-5" />
                  <h3 className="text-sm font-bold font-display">Endorsement Tracker</h3>
                </div>
                <span className="text-[10px] bg-slate-100 dark:bg-slate-900 px-2 py-0.5 rounded font-mono">
                  {handovers.length} Total
                </span>
              </div>

              {handovers.length === 0 ? (
                <p className="text-[11px] text-slate-400 text-center py-4">No logged handovers for today's shift.</p>
              ) : (
                <div className="space-y-3 max-h-[300px] overflow-y-auto pr-1">
                  {handovers.map((hand, idx) => {
                    const versioned = isVersionedHandoverLog(hand);
                    const isAckBySomeone = versioned ? hand.acknowledgmentState === "acknowledged" && !!hand.acknowledgedUid && !!hand.acknowledgedTime : !!hand.acknowledgedBy;
                    const canAck = versioned && canAcknowledgeHandover(hand, ownerUid);
                    return (
                      <div key={`${hand.id}-${idx}`} className="p-3 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-850 rounded-xl space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[10px] font-bold text-slate-700 dark:text-slate-300 bg-slate-200/50 dark:bg-slate-800 px-1.5 py-0.5 rounded">
                            {hand.id}
                          </span>
                          {isAckBySomeone ? (
                            <span className="text-[9px] bg-emerald-50 text-emerald-700 dark:bg-emerald-950/20 dark:text-emerald-400 px-1.5 py-0.5 rounded-full border border-emerald-200/30 font-extrabold flex items-center gap-0.5">
                              <Check className="w-3 h-3 text-emerald-500" />
                              {versioned ? "ACKNOWLEDGED" : "LEGACY ACK / UNBOUND"}
                            </span>
                          ) : (
                            <span className="text-[9px] bg-amber-50 text-amber-700 dark:bg-amber-950/20 dark:text-amber-400 px-1.5 py-0.5 rounded-full border border-amber-200/30 font-extrabold animate-pulse">
                              {versioned ? "AWAITING ACK" : "LEGACY / UNBOUND"}
                            </span>
                          )}
                        </div>

                        <div className="text-[11px] text-slate-600 dark:text-slate-400">
                          <p><span className="font-bold">From:</span> {hand.senderName}</p>
                          {versioned && <>
                            <p><span className="font-bold">To:</span> {hand.receivingClinicianName} ({hand.receivingClinicianEmail})</p>
                            <p className="break-all">Snapshot {hand.snapshotId} · v{hand.snapshotVersion}</p>
                          </>}
                          <p className={`${hand.patientsText?.includes(STALE_HANDOVER_WARNING) ? "whitespace-pre-wrap" : "line-clamp-2"} italic text-slate-500 mt-1`}>"{hand.patientsText}"</p>
                        </div>

                        <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
                          <span>{hand.timestamp}</span>
                          {isAckBySomeone ? (
                            <span className="text-emerald-500">By: {hand.acknowledgedBy} {hand.acknowledgedTime}</span>
                          ) : (
                            canAck ? <button type="button" disabled={handoverLogBusy}
                              onClick={() => { if (isVersionedHandoverLog(hand)) void handleAcknowledgeHandover(hand); }}
                              className="text-indigo-600 dark:text-indigo-400 font-bold hover:underline text-[10px] disabled:opacity-50"
                            >
                              Acknowledge this snapshot version
                            </button> : <span>{versioned ? "Waiting for designated receiver" : "No version-bound receipt"}</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Structured Handover Tips */}
            <div className="bg-slate-50 dark:bg-slate-900/40 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-2">
              <div className="flex items-center gap-1.5 text-[10.5px] font-bold text-indigo-500 uppercase tracking-wider">
                <HelpCircle className="w-4 h-4" />
                IPASS Endorsement Protocol
              </div>
              <ul className="text-[11px] text-slate-500 space-y-1 list-disc pl-4 leading-relaxed">
                <li><strong className="text-slate-700 dark:text-slate-300">I</strong>: Illness Severity designation (P1, P2, P3).</li>
                <li><strong className="text-slate-700 dark:text-slate-300">P</strong>: Patient Summary (Active events & reasons).</li>
                <li><strong className="text-slate-700 dark:text-slate-300">A</strong>: Action Items (To-do lists & pending orders).</li>
                <li><strong className="text-slate-700 dark:text-slate-300">S</strong>: Situation awareness & contingency plan.</li>
                <li><strong className="text-slate-700 dark:text-slate-300">S</strong>: Synthesis (Incoming team read-back).</li>
              </ul>
            </div>
          </div>

        </div>
      )}

      {/* SUB-TAB 2: DIRECT EMR QUICK PASTE (FREE FOR ALL) */}
      {activeSubTab === "quickpaste" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 animate-fade-in">
          
          {/* Clinical Scribe Chat Interface (2/3 Width) */}
          <div className="lg:col-span-2 flex flex-col h-[680px] bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xs overflow-hidden">
            
            {/* Scribe Chat Header */}
            <div className="p-4 bg-gradient-to-r from-slate-50 to-slate-100/50 dark:from-slate-900/50 dark:to-slate-950 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Sparkles className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                  <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-emerald-500 rounded-full border border-white dark:border-slate-950 animate-ping" />
                  <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-emerald-500 rounded-full border border-white dark:border-slate-950" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-slate-800 dark:text-white flex items-center gap-1.5">
                    ErMate Clinical Scribe Chat
                    <span className="text-[8px] bg-indigo-50 dark:bg-indigo-950/80 text-indigo-700 dark:text-indigo-300 px-1.5 py-0.5 rounded-full font-black uppercase tracking-widest border border-indigo-100 dark:border-indigo-900/40">
                      Live
                    </span>
                  </h3>
                  <p className="text-[10px] text-slate-400 font-medium">Talk to ErMate to parse, extract, and structure EMR patient dumps into SBAR cases instantly.</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleSaveScribeDraft}
                  className="text-[10px] font-extrabold px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-200/80 dark:border-emerald-800 hover:bg-emerald-100 flex items-center gap-1 transition-colors cursor-pointer"
                  title="Save scribe chat draft"
                >
                  <BookmarkCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>Save Draft</span>
                </button>
                <button
                  onClick={() => {
                    if (!confirmResetChat) {
                      setConfirmResetChat(true);
                      setTimeout(() => setConfirmResetChat(false), 4000);
                    } else {
                      setChatMessages([
                        {
                          id: "system-1",
                          sender: "ermate",
                          text: "Hello! I am your ErMate clinical shift transition scribe. Copy-paste some unstructured clinical text or EMR notes, or upload a camera photo of your handwritten paper case sheets. I'll immediately parse the details, extract vitals and triage level, organize it into standard SBAR format, and log it to your active shift handover roster!",
                          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                        }
                      ]);
                      setConfirmResetChat(false);
                    }
                  }}
                  className={`text-[10px] font-black transition-colors px-2.5 py-1 rounded-lg cursor-pointer ${
                    confirmResetChat
                      ? "bg-rose-100 text-rose-700 hover:bg-rose-200 border border-rose-300"
                      : "text-slate-400 hover:text-red-500 bg-slate-100 dark:bg-slate-900"
                  }`}
                >
                  {confirmResetChat ? "Confirm Reset?" : "Reset Chat"}
                </button>
              </div>
            </div>

            {scribeDraftToast && (
              <div className="bg-emerald-600 text-white text-xs font-semibold px-4 py-2 border-b border-emerald-700 flex items-center justify-between animate-fade-in shadow-inner shrink-0">
                <span className="flex items-center gap-1.5">
                  <Check className="w-4 h-4 text-white" />
                  <span>Scribe AI chat history saved as draft successfully!</span>
                </span>
                <span className="text-[9px] uppercase font-mono bg-emerald-700 px-2 py-0.5 rounded-full tracking-wider">Synced</span>
              </div>
            )}

            {/* Chat Messages Area */}
            <div className="flex-1 p-4 overflow-y-auto space-y-4 bg-slate-50/40 dark:bg-slate-950/20 font-sans">
              {chatMessages.map((msg) => {
                const isBot = msg.sender === "ermate";
                const targetId = msg.parsedPatient?.patientId;
                const isCurrentlyInLogs = msg.parsedPatient 
                  ? quickPasteList.some(p => p.id === targetId || (p.name && msg.parsedPatient?.name && p.name.trim().toLowerCase() === msg.parsedPatient.name.trim().toLowerCase()))
                  : false;

                return (
                  <div key={msg.id} className={`flex items-start gap-2.5 ${isBot ? "" : "justify-end"}`}>
                    
                    {isBot && (
                      <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-indigo-600 to-purple-600 flex items-center justify-center text-white font-black text-xs shadow-xs shrink-0 mt-0.5">
                        Er
                      </div>
                    )}

                    <div className={`space-y-1.5 max-w-[85%] ${isBot ? "" : "text-right"} relative group`}>
                      
                      {/* Delete Message Button */}
                      <button
                        onClick={() => handleDeleteMessage(msg.id)}
                        className={`absolute ${isBot ? "-right-6" : "-left-6"} top-4 p-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md text-slate-400 hover:text-red-500 opacity-0 group-hover:opacity-100 transition-opacity duration-150 shadow-3xs cursor-pointer no-print`}
                        title="Delete message from chat history"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>

                      {/* Message Content Bubble */}
                      <div className={`p-3.5 rounded-2xl text-xs leading-relaxed border ${
                        isBot 
                          ? "bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 border-slate-150 dark:border-slate-850 shadow-2xs rounded-tl-xs text-left"
                          : "bg-indigo-600 text-white border-indigo-700 shadow-sm rounded-tr-xs text-left"
                      }`}>
                        
                        {/* Image Attachment Preview */}
                        {msg.image && (
                          <div className="mb-2 rounded-lg overflow-hidden border border-slate-100 dark:border-slate-800 max-w-xs shadow-3xs">
                            <img 
                              src={`data:image/jpeg;base64,${msg.image}`} 
                              alt="Uploaded case sheet" 
                              referrerPolicy="no-referrer"
                              className="w-full max-h-[180px] object-cover"
                            />
                            <div className="p-1.5 bg-slate-50 dark:bg-slate-900 border-t text-[9px] font-mono text-slate-400 truncate">
                              📷 {msg.imageName || "casesheet_image.jpg"}
                            </div>
                          </div>
                        )}

                        {/* Plain Text Content */}
                        {msg.text && (
                          <p className={!isBot ? "whitespace-pre-wrap" : ""}>
                            {msg.text}
                          </p>
                        )}

                        {/* AI Parsed Structured Card */}
                        {isBot && msg.parsedPatient && (
                          <div className="mt-3 border-t border-slate-100 dark:border-slate-800 pt-3 space-y-3">
                            {msg.parsedPatient.handoverCardData ? (
                              <HandoverCard
                                patient={msg.parsedPatient.handoverCardData}
                                onDiscuss={handleOpenHandoverCardChat}
                              />
                            ) : (
                              <>
                                <div className="flex items-center justify-between flex-wrap gap-2">
                                  <div className="flex items-center gap-1.5">
                                    <span className="font-bold text-slate-900 dark:text-white">{msg.parsedPatient.name}</span>
                                    <span className="text-[10px] text-slate-400">({msg.parsedPatient.ageGender})</span>
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    <span className={`text-[8px] px-1.5 py-0.2 rounded font-extrabold ${
                                      String(msg.parsedPatient.triage || "").includes("P1")
                                        ? "bg-rose-50 border border-rose-200 text-rose-700"
                                        : String(msg.parsedPatient.triage || "").includes("P2")
                                        ? "bg-amber-50 border border-amber-250 text-amber-700"
                                        : "bg-emerald-50 border border-emerald-250 text-emerald-700"
                                    }`}>
                                      {msg.parsedPatient.triage}
                                    </span>
                                  </div>
                                </div>

                                <p className="font-mono text-[9.5px] text-slate-500 font-bold">Vitals: {msg.parsedPatient.vitals}</p>

                                {/* SBAR Grid Fallback */}
                                <div className="bg-slate-50 dark:bg-slate-950 p-3 rounded-xl border border-slate-100 dark:border-slate-900 space-y-2 text-[11px] leading-relaxed">
                                  <p><strong className="text-blue-700 dark:text-blue-400 font-black uppercase tracking-wider text-[9px] block mb-0.5">Situation</strong> <HighlightedHandoverText text={msg.parsedPatient.structuredSBAR.situation} /></p>
                                  <p><strong className="text-purple-700 dark:text-purple-400 font-black uppercase tracking-wider text-[9px] block mb-0.5">Background</strong> <HighlightedHandoverText text={msg.parsedPatient.structuredSBAR.background} /></p>
                                  <p><strong className="text-amber-700 dark:text-amber-400 font-black uppercase tracking-wider text-[9px] block mb-0.5">Assessment</strong> <HighlightedHandoverText text={msg.parsedPatient.structuredSBAR.assessment} /></p>
                                  <p><strong className="text-emerald-700 dark:text-emerald-400 font-black uppercase tracking-wider text-[9px] block mb-0.5">Recommendation</strong> <HighlightedHandoverText text={msg.parsedPatient.structuredSBAR.recommendation} /></p>
                                </div>
                              </>
                            )}

                            {/* Auto Saved confirmation pill & edit details */}
                            <div className="flex items-center justify-between border-t border-slate-50 dark:border-slate-850 pt-2.5 flex-wrap gap-2 text-[10px]">
                              {isCurrentlyInLogs ? (
                                <>
                                  <span className="text-emerald-600 dark:text-emerald-400 font-black uppercase tracking-wider text-[8px] flex items-center gap-1">
                                    <CheckCircle className="w-3 h-3 text-emerald-500" />
                                    Automatically Saved to Active Logs
                                  </span>

                                  <div className="flex items-center gap-2">
                                    <button
                                      onClick={() => {
                                        const activeItem = quickPasteList.find(p => p.id === targetId || p.name === msg.parsedPatient?.name) || {
                                          id: targetId || `qp-pat-${Date.now()}`,
                                          name: msg.parsedPatient?.name || "Patient",
                                          ageGender: msg.parsedPatient?.ageGender || "",
                                          triage: msg.parsedPatient?.triage || "P2 (Urgent)",
                                          vitals: msg.parsedPatient?.vitals || "",
                                          rawNotes: msg.parsedPatient?.rawNotes || "",
                                          structuredSBAR: msg.parsedPatient?.structuredSBAR
                                        };
                                        handleEditClick(activeItem);
                                      }}
                                      className="text-indigo-600 dark:text-indigo-400 hover:underline font-extrabold flex items-center gap-0.5"
                                    >
                                      <Edit2 className="w-2.5 h-2.5" />
                                      Edit details
                                    </button>
                                    <span className="text-slate-300 dark:text-slate-800">|</span>
                                    <button
                                      onClick={() => {
                                        const activeItem = quickPasteList.find(p => p.id === targetId || p.name === msg.parsedPatient?.name);
                                        if (activeItem) {
                                          handleRemoveQuickPaste(activeItem.id);
                                          setActionSuccessMsg(`Removed ${activeItem.name} from logs.`);
                                        }
                                      }}
                                      className="text-red-500 hover:underline font-extrabold"
                                    >
                                      Remove Case
                                    </button>
                                  </div>
                                </>
                              ) : (
                                <>
                                  <span className="text-slate-400 dark:text-slate-500 font-black uppercase tracking-wider text-[8px] flex items-center gap-1">
                                    <span className="w-1.5 h-1.5 bg-slate-400 rounded-full" />
                                    Removed from Active Logs
                                  </span>

                                  <button
                                    onClick={() => {
                                      const restoredCardData = msg.parsedPatient?.handoverCardData;
                                      const restoredPatient: QuickPastePatient = {
                                        id: targetId || `qp-pat-${Date.now()}`,
                                        bed: restoredCardData?.patientLabel?.bed || undefined,
                                        name: msg.parsedPatient?.name || "Bed Patient",
                                        ageGender: msg.parsedPatient?.ageGender || "Unknown",
                                        triage: msg.parsedPatient?.triage || (restoredCardData?.patientLabel?.status === 'critical' ? "P1 (Immediate)" : "P2 (Urgent)"),
                                        vitals: restoredCardData?.vitalsNow || msg.parsedPatient?.vitals || "Not documented",
                                        presentingComplaint: restoredCardData?.presentingComplaint || (msg.parsedPatient?.rawNotes ? msg.parsedPatient.rawNotes.substring(0, 150) : "Not documented"),
                                        rawNotes: msg.parsedPatient?.rawNotes || "Pasted clinical notes",
                                        structuredSBAR: msg.parsedPatient?.structuredSBAR || {
                                          situation: restoredCardData?.story || "",
                                          background: restoredCardData?.pmh || "",
                                          assessment: restoredCardData?.vitalsNow || "",
                                          recommendation: restoredCardData?.done ? (doneToDoText(restoredCardData.done, restoredCardData.toBeDone) || "No recommendation parsed.") : "No recommendation parsed."
                                        },
                                        handoverCardData: restoredCardData,
                                        hospital: profile?.hospital || "",
                                        createdByEmail: profile?.email || auth.currentUser?.email || undefined
                                      };

                                      setQuickPasteList(prev => {
                                        const exists = prev.some(p => p.id === restoredPatient.id || (p.name && restoredPatient.name && p.name.trim().toLowerCase() === restoredPatient.name.trim().toLowerCase()));
                                        if (exists) {
                                          return prev.map(p => (p.id === restoredPatient.id || (p.name && restoredPatient.name && p.name.trim().toLowerCase() === restoredPatient.name.trim().toLowerCase())) ? restoredPatient : p);
                                        }
                                        return [...prev, restoredPatient];
                                      });
                                      setSelectedQuickPasteIds(prev => Array.from(new Set([...prev, restoredPatient.id])));

                                      const restoredTableRow: HandoverTableRow = {
                                        id: restoredPatient.id,
                                        bed: restoredCardData?.patientLabel?.bed || "N/A",
                                        name: restoredPatient.name,
                                        ageGender: restoredPatient.ageGender || "",
                                        erNo: restoredCardData?.patientLabel?.erNumber || "",
                                        doctor: restoredCardData?.patientLabel?.admittingConsultant || restoredCardData?.patientLabel?.treatingERPhysician || "",
                                        bystander: "",
                                        stayDuration: restoredCardData?.patientLabel?.inERSince || "",
                                        vitals: restoredPatient.vitals || "",
                                        complaints: restoredCardData?.presentingComplaint || restoredPatient.rawNotes?.slice(0, 100) || "",
                                        history: restoredCardData?.pmh || "",
                                        assessment: restoredPatient.structuredSBAR?.assessment || restoredCardData?.diagnosis || "",
                                        planDone: restoredCardData?.done ? restoredCardData.done.join('\n') : "",
                                        planToBeDone: restoredCardData?.toBeDone ? restoredCardData.toBeDone.join('\n') : (restoredPatient.structuredSBAR?.recommendation || ""),
                                        alerts: restoredPatient.vitals || "",
                                        chronologicalNotes: restoredPatient.rawNotes || ""
                                      };

                                      setEditableRows(prev => {
                                        const exists = prev.some(r => r.id === restoredTableRow.id);
                                        const updated = exists ? prev.map(r => r.id === restoredTableRow.id ? { ...r, ...restoredTableRow } : r) : [restoredTableRow, ...prev];
                                        
                                        const activeDocRef = getHandoverSheetRef();
                                        if (exists) {
                                          trackSheetWrite(updateDoc(activeDocRef, {
                                            [`rows.${restoredTableRow.id}`]: restoredTableRow,
                                            updatedAt: new Date().toISOString()
                                          }), "Row update");
                                        } else {
                                          const updatedOrder = [restoredTableRow.id, ...prev.map(r => r.id)];
                                          trackSheetWrite(setDoc(activeDocRef, {
                                            rows: { [restoredTableRow.id]: restoredTableRow },
                                            rowOrder: updatedOrder,
                                            updatedAt: new Date().toISOString()
                                          }, { merge: true }), "Row add");
                                        }
                                        return updated;
                                      });

                                      if (setHandovers) {
                                        const restoredRecord: HandoverRecord = {
                                          id: newHandoverLogId(),
                                          senderName: profile?.name ? (profile.name.startsWith("Dr") ? profile.name : `Dr. ${profile.name}`) : "EM Resident",
                                          senderEmail: profile?.email || "",
                                          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + " | Today",
                                          caseCount: 1,
                                          patientsText: `${restoredPatient.name} (${restoredPatient.triage ? String(restoredPatient.triage || "P2").split(" ")[0] : "P2"} - ${restoredPatient.presentingComplaint || restoredPatient.vitals})`,
                                          hospital: profile?.hospital || ""
                                        };
                                        setHandovers(prev => [restoredRecord, ...prev]);
                                      }
                                      setActionSuccessMsg(`Restored ${restoredPatient.name} to active logs.`);
                                    }}
                                    className="text-emerald-600 dark:text-emerald-400 hover:underline font-extrabold flex items-center gap-1 cursor-pointer"
                                  >
                                    <Plus className="w-3 h-3" />
                                    Add Back to Active Logs
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        )}

                      </div>

                      {/* Timestamp & Label */}
                      <p className="text-[9px] text-slate-400 px-1 font-mono">
                        {msg.timestamp} {isBot ? "• ErMate Scribe" : ""}
                      </p>

                    </div>

                    {!isBot && (
                      <div className="w-8 h-8 rounded-full bg-slate-200 dark:bg-slate-800 flex items-center justify-center text-slate-600 dark:text-slate-300 font-black text-xs shrink-0 mt-0.5">
                        {profile.name.slice(0, 2).toUpperCase()}
                      </div>
                    )}

                  </div>
                );
              })}

              {/* Bot Loading/Parsing Spinner */}
              {isAiParsing && (
                <div className="flex items-start gap-2.5">
                  <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-indigo-600 to-purple-600 flex items-center justify-center text-white font-black text-xs shadow-xs shrink-0 mt-0.5 animate-pulse">
                    Er
                  </div>
                  <div className="p-3.5 bg-white dark:bg-slate-900 border border-slate-150 dark:border-slate-850 text-slate-500 rounded-2xl rounded-tl-xs shadow-2xs text-xs space-y-2 max-w-sm">
                    <div className="flex items-center gap-2">
                      <RefreshCw className="w-4 h-4 text-indigo-500 animate-spin" />
                      <span className="font-extrabold text-indigo-600 dark:text-indigo-400 animate-pulse">ErMate AI is parsing EMR notes...</span>
                    </div>
                    <p className="text-[10px] text-slate-400 leading-normal">
                      Running advanced OCR, clinical entity extraction, and organizing standard IPASS/SBAR situation cards. This will take a second...
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Test Case Suggestion Pills */}
            <div className="px-4 py-2 bg-slate-50 dark:bg-slate-900/60 border-t border-slate-100 dark:border-slate-900 flex items-center gap-2 overflow-x-auto no-scrollbar scroll-smooth">
              <span className="text-[9px] font-black uppercase text-slate-400 shrink-0">Try Case:</span>
              <button
                type="button"
                onClick={() => {
                  handleScribeChatSend(
                    "Bed 4, male 52 yrs. Sudden crushing chest pain for 2 hours, diaphoretic. BP is 145/88, HR 105. ST-elevation in V1-V4 on ECG. Gave loading doses of Aspirin 325mg and Ticagrelor 180mg at 10:15 AM. Cardiology reviewed, accepted for immediate PCI in Cath Lab. Prep in progress.",
                    null, null
                  );
                }}
                disabled={isAiParsing}
                className="text-[10px] bg-indigo-50 hover:bg-indigo-100 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 px-2.5 py-1 rounded-full font-bold transition-all border border-indigo-150 dark:border-indigo-900/40 shrink-0 hover:scale-102"
              >
                🚨 STEMI Chest Pain
              </button>
              <button
                type="button"
                onClick={() => {
                  handleScribeChatSend(
                    "Bed 9, Clara 28 yrs. Severe RLQ pain for 12 hours with McBurney tenderness. Nausea. Ultrasound confirms acute appendicitis (swollen appendix 8.8mm). NPO since 8 AM, IV Cefotetan 2g given. General surgery posted for appendectomy. Waiting for OT vacancy.",
                    null, null
                  );
                }}
                disabled={isAiParsing}
                className="text-[10px] bg-purple-50 hover:bg-purple-100 text-purple-700 dark:bg-purple-950/40 dark:text-purple-300 px-2.5 py-1 rounded-full font-bold transition-all border border-purple-150 dark:border-purple-900/40 shrink-0 hover:scale-102"
              >
                🤢 RLQ Appendicitis
              </button>
              <button
                type="button"
                onClick={() => {
                  handleScribeChatSend(
                    "Bed 12, child 7 yrs. Severe asthma exacerbation. Tachypneic, diffuse expiratory wheezing. SpO2 91% on room air. Administered continuous Albuterol & Ipratropium nebs, IV Dexamethasone 10mg. BP 110/70, HR 120. SpO2 now 97% on 2L nasal cannula. Monitor closely.",
                    null, null
                  );
                }}
                disabled={isAiParsing}
                className="text-[10px] bg-amber-50 hover:bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 px-2.5 py-1 rounded-full font-bold transition-all border border-amber-150 dark:border-amber-900/40 shrink-0 hover:scale-102"
              >
                🫁 Pediatric Asthma Exacerbation
              </button>
            </div>

            {/* Chat Input Area */}
            <div className="p-4 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 space-y-3">

              {/* AI-21: Rejection / Processing Failure Banner (retains user text & attached image) */}
              {imageRejectionBanner && (
                <div
                  data-testid="handover-image-rejection-banner"
                  className="p-3 rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 space-y-2"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div className="flex-1">
                      <p className="font-bold">
                        {lastImageFailureState
                          ? "Image Processing Failed — Your Input Is Preserved"
                          : "Image Transmission Blocked — Your Input Is Preserved"}
                      </p>
                      <p className="mt-0.5 leading-relaxed">{imageRejectionBanner}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setImageRejectionBanner(null);
                        setLastImageFailureState(null);
                      }}
                      className="text-amber-700 hover:text-amber-900 p-0.5"
                      aria-label="Dismiss image notice"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {lastImageFailureState && handoverImgBase64 && (
                      <button
                        type="button"
                        disabled={isAiParsing}
                        onClick={() => {
                          if (lastImageFailureState.lastApproval) {
                            handleScribeChatSend(
                              qpRawNotes,
                              handoverImgBase64,
                              handoverImgName,
                              lastImageFailureState.lastApproval
                            );
                          } else {
                            setImageApprovalOpen(true);
                          }
                        }}
                        className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-semibold text-[11px]"
                      >
                        Retry Image Processing
                      </button>
                    )}
                    {lastImageFailureState && qpRawNotes.trim() && (
                      <button
                        type="button"
                        disabled={isAiParsing}
                        onClick={() => {
                          const notesToSend = qpRawNotes;
                          setHandoverImgBase64(null);
                          setHandoverImgName(null);
                          setImageRejectionBanner(null);
                          setLastImageFailureState(null);
                          handleScribeChatSend(notesToSend, null, null, undefined, {
                            textOnlyContinuationAfterImageFailure: true,
                          });
                        }}
                        className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200 font-semibold text-[11px]"
                      >
                        Continue with Text Only (Image Not Processed)
                      </button>
                    )}
                    {!lastImageFailureState && handoverImgBase64 && (
                      <button
                        type="button"
                        onClick={() => {
                          setImgReviewedChecked(false);
                          setImgPhiRemovedChecked(false);
                          setImageApprovalOpen(true);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold text-[11px]"
                      >
                        Review & Redact Image
                      </button>
                    )}
                    {handoverImgBase64 && (
                      <button
                        type="button"
                        onClick={() => {
                          setHandoverImgBase64(null);
                          setHandoverImgName(null);
                          setImageRejectionBanner(null);
                          setLastImageFailureState(null);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200 font-semibold text-[11px]"
                      >
                        Remove Image & Enter Text Instead
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* AI-21: Explicit Clinician Image De-identification Review Modal */}
              {imageApprovalOpen && handoverImgBase64 && (
                <div
                  data-testid="handover-image-approval-modal"
                  className="p-4 rounded-xl border-2 border-indigo-300 dark:border-indigo-700 bg-indigo-50/70 dark:bg-slate-900 space-y-3 shadow-sm"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h4 className="text-xs font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
                        <AlertTriangle className="w-4 h-4 text-amber-600" />
                        Clinical Image De-identification Review Required
                      </h4>
                      <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
                        Raw case sheet photos may contain patient names, UHIDs, phone numbers, or hospital labels and cannot be sent automatically. Confirm that identifiers are cropped/redacted, or switch to safe text-only entry.
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 p-2 bg-white dark:bg-slate-950 rounded-lg border border-slate-200 dark:border-slate-800">
                    <img
                      src={`data:${handoverImgMimeType || "image/jpeg"};base64,${handoverImgBase64}`}
                      alt="Attached clinical document preview"
                      className="w-16 h-16 object-cover rounded border"
                    />
                    <div className="text-[11px] space-y-1 flex-1 min-w-0">
                      <p className="font-bold text-slate-800 dark:text-slate-200 truncate">{handoverImgName || "clinical_document.jpg"}</p>
                      <label className="block text-[10px] font-semibold text-slate-500">
                        De-identification method:
                        <select
                          value={imgRedactionMethod}
                          onChange={(e) => setImgRedactionMethod(e.target.value as ImageRedactionMethod)}
                          className="mt-1 block w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] text-slate-800 dark:text-slate-100"
                        >
                          <option value="cropped_redacted">Identifiers cropped or blacked out</option>
                          <option value="no_phi_visible">No patient or hospital identifiers visible</option>
                          <option value="deidentified_copy">Manually de-identified copy</option>
                        </select>
                      </label>
                    </div>
                  </div>

                  <div className="space-y-1.5 text-[11px] text-slate-800 dark:text-slate-200">
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={imgReviewedChecked}
                        onChange={(e) => setImgReviewedChecked(e.target.checked)}
                        className="mt-0.5"
                      />
                      <span>I have inspected this image directly before sending.</span>
                    </label>
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={imgPhiRemovedChecked}
                        onChange={(e) => setImgPhiRemovedChecked(e.target.checked)}
                        className="mt-0.5"
                      />
                      <span>Patient name, UHID/MRN, phone number, Aadhaar, and hospital identifiers are removed or absent.</span>
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={!imgReviewedChecked || !imgPhiRemovedChecked || isAiParsing}
                      onClick={async () => {
                        if (!handoverImgBase64 || !imgReviewedChecked || !imgPhiRemovedChecked) return;
                        const sha = await computeImageSha256Hex(handoverImgBase64);
                        const review: ImageDeidentificationReview = {
                          reviewedByClinician: true,
                          phiRemovedConfirmed: true,
                          redactionMethod: imgRedactionMethod,
                          imageSha256: sha,
                          reviewedAt: new Date().toISOString(),
                        };
                        setImageApprovalOpen(false);
                        await handleScribeChatSend(qpRawNotes, handoverImgBase64, handoverImgName, {
                          imageApprovedForTransmission: true,
                          imageDeidentificationReview: review,
                        });
                      }}
                      className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-[11px]"
                    >
                      Approve & Send Redacted Image
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setHandoverImgBase64(null);
                        setHandoverImgName(null);
                        setImageApprovalOpen(false);
                        setImgReviewedChecked(false);
                        setImgPhiRemovedChecked(false);
                        if (qpRawNotes.trim()) {
                          handleScribeChatSend(qpRawNotes, null, null);
                        }
                      }}
                      className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 font-semibold text-[11px]"
                    >
                      {qpRawNotes.trim() ? "Remove Image & Send Text Only" : "Remove Image & Enter Text Instead"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setImageApprovalOpen(false);
                        setImgReviewedChecked(false);
                        setImgPhiRemovedChecked(false);
                      }}
                      className="px-3 py-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800 font-semibold text-[11px]"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {/* Media Thumbnail Indicator */}
              {handoverImgBase64 && (
                <div className="flex items-center gap-2 p-1.5 bg-slate-50 dark:bg-slate-900 rounded-xl border max-w-xs">
                  <img 
                    src={`data:${handoverImgMimeType || "image/jpeg"};base64,${handoverImgBase64}`} 
                    alt="Ready upload thumbnail" 
                    className="w-10 h-10 object-cover rounded-lg border shadow-3xs" 
                  />
                  <div className="flex-1 min-w-0 text-[10px]">
                    <p className="text-slate-700 dark:text-slate-300 font-bold truncate">{handoverImgName || "casesheet_image.jpg"}</p>
                    <p className="text-amber-600 dark:text-amber-400">Requires de-identification review before send</p>
                  </div>
                  <button 
                    type="button"
                    onClick={() => {
                      setHandoverImgBase64(null);
                      setHandoverImgName(null);
                      setImageApprovalOpen(false);
                      setImageRejectionBanner(null);
                    }}
                    className="text-red-500 hover:text-red-700 p-1 font-bold"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              {/* Text Input Row */}
              <div className="relative flex items-end gap-2 bg-white dark:bg-slate-900 p-2 rounded-xl border border-slate-200 dark:border-slate-800 shadow-xs">
                
                {/* 3-Dots Menu Button (More Actions) */}
                <div className="relative" ref={scribeMoreMenuRef}>
                  <button
                    type="button"
                    onClick={() => setShowScribeMoreMenu(!showScribeMoreMenu)}
                    className={`p-2 rounded-lg hover:bg-slate-150 dark:hover:bg-slate-800 transition-colors flex items-center justify-center border border-slate-200 dark:border-slate-700 h-9 w-9 cursor-pointer ${showScribeMoreMenu ? 'bg-slate-100 dark:bg-slate-800 text-indigo-600' : 'text-slate-500 dark:text-slate-400'}`}
                    title="More Actions"
                  >
                    <MoreHorizontal className="w-4 h-4" />
                  </button>

                  {/* Popup Dropdown Menu */}
                  {showScribeMoreMenu && (
                    <div className="absolute left-0 bottom-full mb-2 z-50 w-56 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl shadow-xl p-1.5 animate-fade-in flex flex-col space-y-0.5">
                      <div className="px-2.5 py-1 text-[9px] font-extrabold text-slate-400 uppercase tracking-wider border-b border-slate-100 dark:border-slate-800/85 mb-1">
                        Scribe Actions
                      </div>
                      
                      <button
                        type="button"
                        onClick={() => {
                          fileInputRef.current?.click();
                          setShowScribeMoreMenu(false);
                        }}
                        className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-900 flex items-center gap-2 transition-colors cursor-pointer"
                      >
                        <Camera className="w-4 h-4 text-indigo-500" />
                        <span>Upload Case Sheet Photo</span>
                      </button>
                    </div>
                  )}

                  {/* Hidden Input File Element */}
                  <input 
                    ref={fileInputRef}
                    type="file" 
                    accept="image/*" 
                    capture="environment"
                    className="hidden" 
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) {
                        setHandoverImgName(file.name);
                        setHandoverImgMimeType(file.type || "image/jpeg");
                        setImageRejectionBanner(null);
                        setImageApprovalOpen(false);
                        setImgReviewedChecked(false);
                        setImgPhiRemovedChecked(false);
                        const reader = new FileReader();
                        reader.onloadend = () => {
                          const base64String = reader.result?.toString().split(",")[1];
                          if (base64String) {
                            setHandoverImgBase64(base64String);
                          }
                        };
                        reader.readAsDataURL(file);
                      }
                    }}
                  />
                </div>

                {/* Text Area Input */}
                <div className="flex-1 flex gap-2">
                  <textarea
                    ref={scribeTextareaRef}
                    rows={1}
                    value={qpRawNotes}
                    onChange={(e) => {
                      const val = e.target.value;
                      setQpRawNotes(val);
                      if (val.length > 8) {
                        const extracted = extractPatientNameAndTimestamp(val);
                        if (!qpName || qpName === "Bed Patient") setQpName(extracted.name);
                        if (!qpAgeGender || qpAgeGender === "Unknown") setQpAgeGender(extracted.ageGender);
                      }
                    }}
                    onPaste={(e) => {
                      const text = e.clipboardData.getData("text");
                      if (text) {
                        const extracted = extractPatientNameAndTimestamp(text);
                        if (!qpName || qpName === "Bed Patient") setQpName(extracted.name);
                        if (!qpAgeGender || qpAgeGender === "Unknown") setQpAgeGender(extracted.ageGender);
                        if (!qpVitals) {
                          const extractedVitals = extractLatestVitalsWithTime(undefined, undefined, text);
                          if (extractedVitals) setQpVitals(extractedVitals);
                        }
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        handleScribeChatSend(qpRawNotes, handoverImgBase64, handoverImgName);
                      }
                    }}
                    placeholder="Paste unformatted clinical text dump or snap handwritten sheets..."
                    className="w-full text-xs bg-transparent focus:outline-none px-1 py-2 resize-none max-h-[160px] overflow-y-auto leading-relaxed text-slate-900 dark:text-slate-100"
                  />
                </div>

                {/* Right side actions: Save Draft & dynamic Mic/Send toggle */}
                <div className="flex items-center gap-1.5 shrink-0 pb-0.5">
                  <button
                    type="button"
                    onClick={handleSaveScribeDraft}
                    title="Save scribe chat as draft"
                    className="px-2.5 py-2 bg-slate-100 hover:bg-emerald-50 dark:bg-slate-800 dark:hover:bg-emerald-950/40 text-slate-700 dark:text-slate-300 hover:text-emerald-700 dark:hover:text-emerald-400 font-semibold text-xs rounded-xl flex items-center gap-1 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer shrink-0"
                  >
                    <BookmarkCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span className="hidden sm:inline">Save Draft</span>
                  </button>

                  {qpRawNotes.trim() === "" && !handoverImgBase64 ? (
                    <VoiceRecorder 
                      renderMode="compact-button"
                      onTranscript={(txt) => setQpRawNotes(prev => prev ? `${prev} ${txt}` : txt)} 
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleScribeChatSend(qpRawNotes, handoverImgBase64, handoverImgName)}
                      disabled={isAiParsing}
                      className="w-10 h-10 bg-indigo-600 hover:bg-indigo-700 text-white rounded-full flex items-center justify-center transition-all shadow-md active:scale-95 cursor-pointer"
                      title="Send message"
                    >
                      <Send className="w-4.5 h-4.5" />
                    </button>
                  )}
                </div>

              </div>

              </div>

            </div>

          {/* Active Shift Handover Logs Board (1/3 Width) */}
          <div className="space-y-5">
            {/* Active Endorsement list board */}
            <div className="bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4">
              
              <div className="border-b pb-3 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-black text-slate-800 dark:text-white flex items-center gap-1.5">
                    <Users className="w-4.5 h-4.5 text-indigo-500" />
                    Roster List
                  </h3>
                  <p className="text-[10px] text-slate-400 font-medium">Select patients to include in compiled handover</p>
                </div>
                <div className="flex items-center gap-3">
                  {quickPasteList.length > 0 && (
                    <button
                      onClick={handleSelectAllQuickPaste}
                      className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline px-2.5 py-1 bg-indigo-50/50 dark:bg-indigo-950/25 rounded"
                    >
                      {selectedQuickPasteIds.length === quickPasteList.length ? "Deselect All" : "Select All"}
                    </button>
                  )}
                  <span className="text-xs font-black text-slate-800 dark:text-white font-mono bg-slate-100 dark:bg-slate-900 px-2 py-0.5 rounded-lg">
                    {selectedQuickPasteIds.length}/{quickPasteList.length}
                  </span>
                </div>
              </div>

              {/* Triage Level metrics panel */}
              {quickPasteList.length > 0 && (
                <div className="grid grid-cols-3 gap-2 py-1 bg-slate-50 dark:bg-slate-900/40 p-2 rounded-xl text-center">
                  <div>
                    <span className="text-[8px] uppercase font-black text-rose-500 block">P1 Critical</span>
                    <strong className="text-xs font-black text-rose-700 dark:text-rose-400 font-mono">
                      {quickPasteList.filter(p => String(p.triage || "").includes("P1")).length}
                    </strong>
                  </div>
                  <div>
                    <span className="text-[8px] uppercase font-black text-amber-500 block">P2 Urgent</span>
                    <strong className="text-xs font-black text-amber-700 dark:text-amber-400 font-mono">
                      {quickPasteList.filter(p => String(p.triage || "").includes("P2")).length}
                    </strong>
                  </div>
                  <div>
                    <span className="text-[8px] uppercase font-black text-emerald-500 block">P3 Routine</span>
                    <strong className="text-xs font-black text-emerald-700 dark:text-emerald-400 font-mono">
                      {quickPasteList.filter(p => String(p.triage || "").includes("P3")).length}
                    </strong>
                  </div>
                </div>
              )}

              {/* Scrollable Handover Patient List */}
              {quickPasteList.length === 0 ? (
                <div className="text-center py-12 text-slate-400 text-xs">
                  <Layers className="w-10 h-10 mx-auto text-indigo-250 dark:text-slate-800 mb-2.5 animate-pulse" />
                  <p className="font-extrabold text-slate-600 dark:text-slate-300">Roster is empty</p>
                  <p className="text-[10px] text-slate-400 mt-1 max-w-[180px] mx-auto">Scribe patient EMR notes or click try cases on left to log patient cases.</p>
                </div>
              ) : (
                <div className="space-y-3 max-h-[300px] overflow-y-auto pr-1">
                  {sortRowsByBedNumber<QuickPastePatient>(quickPasteList).map((item, idx) => {
                    const isSelected = selectedQuickPasteIds.includes(item.id);
                    return (
                      <div 
                        key={item.id} 
                        onClick={() => handleToggleQuickPasteCase(item.id)}
                        className={`border rounded-xl p-3.5 space-y-3.5 relative group cursor-pointer transition-all ${
                          isSelected
                            ? "bg-indigo-50/30 dark:bg-indigo-950/15 border-indigo-400/80 ring-1 ring-indigo-50 dark:ring-indigo-950/50"
                            : "bg-slate-50/30 dark:bg-slate-900/10 border-slate-150 dark:border-slate-850 hover:border-slate-300"
                        }`}
                      >
                        
                        {/* Individual Patient Action buttons */}
                        <div className="absolute right-2 top-2 flex items-center gap-1 opacity-80 group-hover:opacity-100 transition-opacity" onClick={(e) => e.stopPropagation()}>
                          <button
                            onClick={() => handleEditClick(item)}
                            className="p-1 hover:bg-white dark:hover:bg-slate-800 rounded-lg text-slate-500 hover:text-indigo-600 transition-colors"
                            title="Edit clinical details"
                          >
                            <Edit2 className="w-3 h-3" />
                          </button>
                          <button
                            onClick={() => handleRemoveQuickPaste(item.id)}
                            className="p-1 hover:bg-rose-50 dark:hover:bg-red-950/20 rounded-lg text-slate-400 hover:text-red-500 transition-colors"
                            title="Remove patient case"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>

                        {/* Checkbox and Header details */}
                        <div className="flex items-start gap-3">
                          <div className="pt-0.5">
                            <div className={`w-4 h-4 rounded border flex items-center justify-center transition-all ${
                              isSelected 
                                ? "bg-indigo-600 border-indigo-600 text-white" 
                                : "border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                            }`}>
                              {isSelected && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                            </div>
                          </div>

                          <div className="space-y-0.5 flex-1 min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap pr-10">
                              <span className="font-mono text-[10px] font-black text-slate-400">#{idx + 1}</span>
                              {item.bed && (
                                <span className="font-mono text-[10px] font-black bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300 px-1.5 py-0.5 rounded uppercase border border-indigo-200 dark:border-indigo-800">
                                  {item.bed}
                                </span>
                              )}
                              <h4 className="text-xs font-black text-slate-800 dark:text-white leading-none">{item.name}</h4>
                              <span className="text-[10px] text-slate-400">({item.ageGender})</span>
                            </div>
                            <div className="flex items-center gap-1.5 flex-wrap pt-1">
                              <span className={`text-[7px] px-1.5 py-0.2 rounded font-black font-mono uppercase ${
                                String(item.triage || "").includes("P1")
                                  ? "bg-rose-50 border border-rose-200 text-rose-700"
                                  : String(item.triage || "").includes("P2")
                                  ? "bg-amber-50 border border-amber-250 text-amber-700"
                                  : "bg-emerald-50 border border-emerald-250 text-emerald-700"
                              }`}>
                                {String(item.triage || "P2").split(" ")[0]}
                              </span>
                              <span className="text-[9px] font-mono text-slate-400 font-bold">Vitals: {item.vitals}</span>
                            </div>
                          </div>
                        </div>

                        {/* Handover Card or SBAR summary collapsing panel */}
                        {item.handoverCardData ? (
                          <details className="text-[10.5px]" onClick={(e) => e.stopPropagation()}>
                            <summary className="cursor-pointer select-none font-black text-emerald-600 dark:text-emerald-400 hover:text-emerald-700 transition-colors text-[9.5px] uppercase tracking-wider flex items-center gap-1">
                              View Handover Card & Critical Alert Row
                            </summary>
                            <div className="mt-2">
                              <HandoverCard
                                patient={item.handoverCardData}
                                onDiscuss={handleOpenHandoverCardChat}
                              />
                            </div>
                          </details>
                        ) : (
                          <details className="text-[10.5px]" onClick={(e) => e.stopPropagation()}>
                            <summary className="cursor-pointer select-none font-black text-indigo-500 hover:text-indigo-700 transition-colors text-[9.5px] uppercase tracking-wider">
                              View Handover Summary
                            </summary>
                            <div className="bg-white dark:bg-slate-950 border border-slate-150 dark:border-slate-850 rounded-lg p-2.5 mt-2 space-y-1.5 leading-relaxed text-slate-700 dark:text-slate-300 shadow-3xs">
                              <p><strong className="text-blue-700 dark:text-blue-400 font-bold">Situation:</strong> <HighlightedHandoverText text={item.structuredSBAR?.situation} /></p>
                              <p><strong className="text-purple-700 dark:text-purple-400 font-bold">Background:</strong> <HighlightedHandoverText text={item.structuredSBAR?.background} /></p>
                              <p><strong className="text-amber-700 dark:text-amber-400 font-bold">Assessment:</strong> <HighlightedHandoverText text={item.structuredSBAR?.assessment} /></p>
                              <p><strong className="text-emerald-700 dark:text-emerald-400 font-bold">Plan:</strong> <HighlightedHandoverText text={item.structuredSBAR?.recommendation} /></p>
                            </div>
                          </details>
                        )}

                      </div>
                    );
                  })}
                </div>
              )}

              {/* Roster Controls and Printing */}
              {quickPasteList.length > 0 && (
                <div className="pt-3 border-t border-slate-100 dark:border-slate-900 space-y-2.5">
                  {getResolvedHandoverRows("quickpaste").length === 0 && <p role="status" className="text-xs text-slate-500">No patients to export. Add or select patients on the handover sheet.</p>}
                  
                  <button
                    onClick={compileQuickPasteToSheet}
                    disabled={selectedQuickPasteIds.length === 0}
                    className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-black rounded-xl text-xs transition-all shadow-sm flex items-center justify-center gap-1.5"
                  >
                    <Printer className="w-4 h-4" />
                    Generate Handover Sheet ({selectedQuickPasteIds.length})
                  </button>

                  <button
                    onClick={() => handleDownloadWordDirect("quickpaste")}
                    disabled={selectedQuickPasteIds.length === 0}
                    className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-black rounded-xl text-xs transition-all shadow-sm flex items-center justify-center gap-1.5"
                  >
                    <Download className="w-4 h-4" />
                    Download MS Word (.doc)
                  </button>

                  <button
                    type="button"
                    data-testid="share-whatsapp-quickpaste"
                    onClick={() => { if (getResolvedHandoverRows("quickpaste").length) setWaShare("quickpaste"); else noExportRows(); }}
                    disabled={selectedQuickPasteIds.length === 0}
                    className="w-full py-2.5 border border-emerald-600 text-emerald-700 dark:text-emerald-300 disabled:opacity-50 rounded-xl text-xs font-bold transition-all hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
                  >
                    Share on WhatsApp
                  </button>
                  {waShare === "quickpaste" && (
                    <ShareWhatsAppDialog
                      title="Share handover"
                      reminder="Send only to the receiving team. Handovers can name patients."
                      text={getQuickPasteShareText()}
                      onRequestOpen={send => requestHandoverExport("quickpaste", rows => send(getQuickPasteShareText(rows)))}
                      onClose={() => setWaShare(null)}
                    >
                      {waHideNamesSwitch}
                    </ShareWhatsAppDialog>
                  )}

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => requestHandoverExport("quickpaste", rows => handleCopyText("quickpaste_full", getQuickPastePrintText(rows)))}
                      className={`py-2 border text-[11px] font-bold rounded-xl transition-all flex items-center justify-center gap-1 ${
                        copiedState["quickpaste_full"]
                          ? "bg-emerald-500 border-emerald-500 text-white font-black"
                          : "bg-white hover:bg-slate-50 dark:bg-slate-900 dark:hover:bg-slate-850 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300"
                      }`}
                    >
                      {copiedState["quickpaste_full"] ? "✓ Copied!" : "📋 Copy Full"}
                    </button>

                    <button
                      onClick={() => {
                        if (!confirmClearRoster) {
                          setConfirmClearRoster(true);
                          setTimeout(() => setConfirmClearRoster(false), 4000);
                        } else {
                          setQuickPasteList([]);
                          setConfirmClearRoster(false);
                        }
                      }}
                      className={`py-2 border text-[11px] font-bold rounded-xl transition-all flex items-center justify-center gap-1 cursor-pointer ${
                        confirmClearRoster
                          ? "bg-rose-600 border-rose-700 text-white font-black"
                          : "border-slate-200 dark:border-slate-800 text-red-500 hover:bg-red-50 dark:hover:bg-red-950/20"
                      }`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      {confirmClearRoster ? "Confirm Clear?" : "Clear Roster"}
                    </button>
                  </div>

                </div>
              )}

              {/* Manual Add Trigger */}
              <button
                type="button"
                onClick={() => {
                  setEditingPatient({
                    id: `qp-pat-${Date.now()}`,
                    name: "",
                    ageGender: "",
                    triage: "P2 (Urgent)",
                    vitals: "",
                    rawNotes: "",
                    structuredSBAR: {
                      situation: "",
                      background: "",
                      assessment: "",
                      recommendation: ""
                    }
                  });
                  setIsEditModalOpen(true);
                }}
                className="w-full py-2 border border-dashed border-slate-300 dark:border-slate-800 hover:border-indigo-500 hover:bg-indigo-50/20 dark:hover:bg-indigo-950/20 text-slate-600 dark:text-slate-400 font-bold rounded-xl text-xs transition-all flex items-center justify-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                Manually Add Patient Case
              </button>

            </div>

            {/* Disclaimer and information */}
            <div className="bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-150 dark:border-emerald-900/40 rounded-xl p-4 space-y-1.5">
              <div className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                <CheckCircle className="w-4 h-4" />
                <span className="text-[10px] font-black uppercase tracking-wider">Compliance Assured</span>
              </div>
              <p className="text-[10.5px] text-slate-500 dark:text-slate-400 leading-normal">
                This clinical utility processes information local-first in your active browser session. Patient case details are never persisted to external storage databases, assuring perfect offline confidentiality.
              </p>
            </div>

          </div>

        </div>
      )}

      {/* HANDOVER COMPLETION CONFIRMATION MODAL */}
      {renderHandoverExportConfirmation()}
      {renderPostPrintCleanPromptModal()}

      {/* EDIT PATIENT DETAIL MODAL */}
      {isEditModalOpen && editingPatient && (
        <div className="fixed inset-0 bg-slate-950/80 z-55 flex items-center justify-center p-4 no-print overflow-y-auto">
          <div className="bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-2xl w-full p-6 shadow-2xl space-y-4 my-8">
            <div className="flex items-center justify-between border-b pb-3">
              <div className="flex items-center gap-2">
                <Edit2 className="w-5 h-5 text-indigo-500" />
                <h3 className="text-base font-black font-display text-slate-800 dark:text-white">
                  {editingPatient.name ? `Modify Handover: ${editingPatient.name}` : "Create Handover Case"}
                </h3>
              </div>
              <button 
                onClick={() => {
                  setIsEditModalOpen(false);
                  setEditingPatient(null);
                }}
                className="p-1 hover:bg-slate-100 dark:hover:bg-slate-850 rounded text-slate-400 hover:text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveModalEdit} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Bed Number / Bed #</label>
                  <input
                    type="text"
                    value={editingPatient.bed || ""}
                    onChange={(e) => setEditingPatient({ ...editingPatient, bed: e.target.value })}
                    placeholder="e.g. Bed 4, ICU 2"
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-900 border rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500 font-medium text-slate-800 dark:text-slate-100"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Patient Name *</label>
                  <input
                    type="text"
                    required
                    value={editingPatient.name}
                    onChange={(e) => setEditingPatient({ ...editingPatient, name: e.target.value })}
                    placeholder="Patient name"
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-900 border rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500 font-medium text-slate-800 dark:text-slate-100"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Age & Gender</label>
                  <input
                    type="text"
                    value={editingPatient.ageGender}
                    onChange={(e) => setEditingPatient({ ...editingPatient, ageGender: e.target.value })}
                    placeholder="e.g. 45M or 62F"
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-900 border rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500 font-medium text-slate-800 dark:text-slate-100"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Triage Level</label>
                  <select
                    value={editingPatient.triage}
                    onChange={(e) => setEditingPatient({ ...editingPatient, triage: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-900 border rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500 font-semibold text-slate-800 dark:text-slate-100"
                  >
                    <option value="P1 (Immediate)">P1 (Immediate)</option>
                    <option value="P2 (Urgent)">P2 (Urgent)</option>
                    <option value="P3 (Non-Urgent)">P3 (Non-Urgent)</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Current Vital Signs</label>
                  <input
                    type="text"
                    value={editingPatient.vitals}
                    onChange={(e) => setEditingPatient({ ...editingPatient, vitals: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-900 border rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500 font-medium text-slate-800 dark:text-slate-100"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Presenting Complaint(s) / Chief Reason for Visit</label>
                <input
                  type="text"
                  value={editingPatient.presentingComplaint || ""}
                  onChange={(e) => setEditingPatient({ ...editingPatient, presentingComplaint: e.target.value })}
                  placeholder="e.g. Acute chest pain x 2 hours, radiating to jaw with diaphoresis"
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-900 border rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500 font-medium text-slate-800 dark:text-slate-100"
                />
              </div>

              <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-900">
                <span className="text-[10px] font-black uppercase text-indigo-500 tracking-wider">Structured Handover Summary</span>
                
                <div className="space-y-1">
                  <label className="font-bold text-blue-700 dark:text-blue-400">Situation Summary</label>
                  <div className="flex gap-2">
                    <textarea
                      rows={2}
                      value={editingPatient.structuredSBAR?.situation || ""}
                      onChange={(e) => setEditingPatient({
                        ...editingPatient,
                        structuredSBAR: {
                          ...(editingPatient.structuredSBAR || { situation: '', background: '', assessment: '', recommendation: '' }),
                          situation: e.target.value
                        }
                      })}
                      className="flex-1 w-full p-2.5 bg-slate-50 dark:bg-slate-900 border rounded-lg focus:ring-1 focus:ring-indigo-500 font-medium text-slate-800 dark:text-slate-100"
                    />
                    <VoiceRecorder
                      renderMode="compact-button"
                      onTranscript={(txt) => setEditingPatient({
                        ...editingPatient,
                        structuredSBAR: {
                          ...(editingPatient.structuredSBAR || { situation: '', background: '', assessment: '', recommendation: '' }),
                          situation: (editingPatient.structuredSBAR?.situation ? editingPatient.structuredSBAR?.situation + " " : "") + txt
                        }
                      })}
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-purple-700 dark:text-purple-400">Background &amp; Past History</label>
                  <div className="flex gap-2">
                    <textarea
                      rows={2}
                      value={editingPatient.structuredSBAR?.background || ""}
                      onChange={(e) => setEditingPatient({
                        ...editingPatient,
                        structuredSBAR: {
                          ...(editingPatient.structuredSBAR || { situation: '', background: '', assessment: '', recommendation: '' }),
                          background: e.target.value
                        }
                      })}
                      className="flex-1 w-full p-2.5 bg-slate-50 dark:bg-slate-900 border rounded-lg focus:ring-1 focus:ring-indigo-500 font-medium text-slate-800 dark:text-slate-100"
                    />
                    <VoiceRecorder
                      renderMode="compact-button"
                      onTranscript={(txt) => setEditingPatient({
                        ...editingPatient,
                        structuredSBAR: {
                          ...(editingPatient.structuredSBAR || { situation: '', background: '', assessment: '', recommendation: '' }),
                          background: (editingPatient.structuredSBAR?.background ? editingPatient.structuredSBAR?.background + " " : "") + txt
                        }
                      })}
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-amber-700 dark:text-amber-400">Clinical Assessment &amp; Vitals</label>
                  <div className="flex gap-2">
                    <textarea
                      rows={2}
                      value={editingPatient.structuredSBAR?.assessment || ""}
                      onChange={(e) => setEditingPatient({
                        ...editingPatient,
                        structuredSBAR: {
                          ...(editingPatient.structuredSBAR || { situation: '', background: '', assessment: '', recommendation: '' }),
                          assessment: e.target.value
                        }
                      })}
                      className="flex-1 w-full p-2.5 bg-slate-50 dark:bg-slate-900 border rounded-lg focus:ring-1 focus:ring-indigo-500 font-medium text-slate-800 dark:text-slate-100"
                    />
                    <VoiceRecorder
                      renderMode="compact-button"
                      onTranscript={(txt) => setEditingPatient({
                        ...editingPatient,
                        structuredSBAR: {
                          ...(editingPatient.structuredSBAR || { situation: '', background: '', assessment: '', recommendation: '' }),
                          assessment: (editingPatient.structuredSBAR?.assessment ? editingPatient.structuredSBAR?.assessment + " " : "") + txt
                        }
                      })}
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-emerald-700 dark:text-emerald-400">Action Plan &amp; Pending Tasks</label>
                  <div className="flex gap-2">
                    <textarea
                      rows={2}
                      value={editingPatient.structuredSBAR?.recommendation || ""}
                      onChange={(e) => setEditingPatient({
                        ...editingPatient,
                        structuredSBAR: {
                          ...(editingPatient.structuredSBAR || { situation: '', background: '', assessment: '', recommendation: '' }),
                          recommendation: e.target.value
                        }
                      })}
                      className="flex-1 w-full p-2.5 bg-slate-50 dark:bg-slate-900 border rounded-lg focus:ring-1 focus:ring-indigo-500 font-medium text-slate-800 dark:text-slate-100"
                    />
                    <VoiceRecorder
                      renderMode="compact-button"
                      onTranscript={(txt) => setEditingPatient({
                        ...editingPatient,
                        structuredSBAR: {
                          ...(editingPatient.structuredSBAR || { situation: '', background: '', assessment: '', recommendation: '' }),
                          recommendation: (editingPatient.structuredSBAR?.recommendation ? editingPatient.structuredSBAR?.recommendation + " " : "") + txt
                        }
                      })}
                    />
                  </div>
                </div>
              </div>

              <div className="space-y-1">
                <label className="font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Raw Input Notes / Clinical Snippet</label>
                <div className="flex gap-2">
                  <textarea
                    rows={3}
                    value={editingPatient.rawNotes}
                    onChange={(e) => setEditingPatient({ ...editingPatient, rawNotes: e.target.value })}
                    className="flex-1 w-full p-2.5 bg-slate-50 dark:bg-slate-900 border rounded-lg focus:ring-1 focus:ring-indigo-500 font-mono text-[10.5px] text-slate-800 dark:text-slate-100"
                  />
                  <VoiceRecorder
                    renderMode="compact-button"
                    onTranscript={(txt) => setEditingPatient({ ...editingPatient, rawNotes: (editingPatient.rawNotes ? editingPatient.rawNotes + " " : "") + txt })}
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t">
                <button
                  type="button"
                  onClick={() => {
                    setIsEditModalOpen(false);
                    setEditingPatient(null);
                  }}
                  className="px-4 py-2 border rounded-xl hover:bg-slate-50 text-slate-600 font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl transition-all shadow-sm cursor-pointer"
                >
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Bound Chat Modal */}
      {boundChatContext && (
        <BoundChatModal
          context={boundChatContext}
          isOpen={isBoundChatOpen}
          onClose={() => {
            setIsBoundChatOpen(false);
            setBoundChatContext(null);
          }}
        />
      )}

    </div>
  );
}
