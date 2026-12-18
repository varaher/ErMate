// ============================================================
// ErMate — Canonical Handover Row Builders (Phase A1, 16 Dec 2026)
// ============================================================
// Pure, deterministic, zero-DOM, zero-React builders for BOTH Registry
// and Quick Paste Handover rows. Every screen card, print layout, Word,
// PDF, booklet, plain text, clipboard, and WhatsApp output derives from
// the canonical HandoverTableRow shape produced here.

import type { ClinicalCase, InvestigationItem, PatientDemographics, QuickPastePatient } from "../types.ts";
import { computeCriticalAlerts } from "./criticalAlerts.ts";
import {
  abcdeFrom,
  allergyFrom,
  buildHandoverFacts,
  checksText,
  cleanFragment,
  detectHandoverChecks,
  documentedDiagnosisFrom,
  extractBystanderUpdate,
  extractBystanderUpdates,
  formatAssessmentBlocks,
  hasDocumentedResult,
  isAssessmentFragment,
  isDurationHistory,
  isEmptyDoneToDo,
  isExamFragment,
  isNarrativeFragment,
  isPlanInstruction,
  labResultsFrom,
  repeatsText,
  splitFragments,
  splitLegacyAssessment,
  withImplausibleVitals,
} from "./handoverAssessment.ts";
import {
  buildCanonicalInvestigations,
  buildQuickPasteDone,
  classifyMedications,
  extractLatestVitalsFromCase,
  extractOxygenDeliveryFromCase,
  formatMedicationBucketsForHandover,
  formatSampleHistoryForHandover,
  mergeFindingLines,
  readCasePlan,
  readInitialAssessment,
} from "./handoverModel.ts";

export interface HandoverTableRow {
  id: string;
  bed: string;
  name: string;
  ageGender: string;
  erNo?: string;
  weight?: string;
  triage?: string;
  arrivalTime?: string;
  doctor?: string;
  treatingPhysician?: string;
  admittingConsultant?: string;
  reviewingConsultant?: string;
  stayDuration?: string;
  complaints: string;
  chronologicalNotes?: string;
  history: string;
  sampleHomeMeds?: string;
  sampleLastMeal?: string;
  assessment: string;
  planDone: string;
  planToBeDone: string;
  bystander: string;
  vitals?: string;
  arrivalVitals?: string;
  earlierVitals?: string;
  alerts?: string;
  /** Acceptance V3: items the clinician must confirm before acting (never auto-corrected). */
  checks?: string;
  // Card V3 (two-column layout). Optional: older saved rows fall back to `assessment` / `history`.
  diagnosis?: string;
  differentials?: string;
  allergies?: string;
  allergyStatus?: "positive" | "explicit_nka" | "undocumented";
  o2Delivery?: string;
  vitalsTrend?: string;
  abcde?: string;
  secondaryAssessment?: string;
  devices?: string;
  results?: string;
  investigationsSent?: string;
  progressNotes?: string;
  disposition?: string;
  sourceType?: "registry" | "quickpaste" | "manual";
  sourceCaseId?: string;
  sourceRevision?: string;
  /** Derived for export only; never written into the reviewed clinical record. */
  reviewWarning?: string;
  clinicianEditedFields?: string[];
  lastReviewedAt?: string;
}

const clean = (v: unknown): string =>
  typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";

// Deterministic 32-bit FNV-1a hash for content-based sourceRevision signatures (fast, zero-dependency, pure)
function fnv1aHash(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** Deterministic content revision for a Registry ClinicalCase. Any clinical change bumps this revision. */
export function computeCaseSourceRevision(c: Partial<ClinicalCase> | null | undefined): string {
  if (!c) return "empty";
  const payload = {
    id: c.id,
    bedNo: c.bedNo,
    status: c.status,
    updatedAt: (c as any).updatedAt,
    leftErAt: (c as any).leftErAt,
    departedAt: (c as any).departedAt,
    hasLeftEr: (c as any).hasLeftEr,
    archivedAt: (c as any).archivedAt,
    isArchived: (c as any).isArchived,
    doctorName: c.doctorName,
    admittingConsultant: (c as any).admittingConsultant,
    consultant: (c as any).consultant,
    patient: c.patient,
    vitals: c.vitals,
    vitalsHistory: (c as any).vitalsHistory,
    vitalFlags: c.vitalFlags,
    primaryAssessment: c.primaryAssessment,
    secondaryAssessment: (c as any).secondaryAssessment,
    secondarySurvey: (c as any).secondarySurvey,
    adjuncts: (c as any).adjuncts,
    conditionAtShift: (c as any).conditionAtShift,
    sampleHistory: c.sampleHistory,
    provisionalPrimaryDiagnosis: c.provisionalPrimaryDiagnosis,
    differentials: c.differentials,
    provisionalDifferentialDiagnoses: c.provisionalDifferentialDiagnoses,
    investigations: c.investigations,
    investigationResults: c.investigationResults,
    investigationsOrdered: c.investigationsOrdered,
    investigationResultsSummary: c.investigationResultsSummary,
    investigationImaging: c.investigationImaging,
    treatments: c.treatments,
    medications: (c as any).medications,
    otherMedications: (c as any).otherMedications,
    treatmentNotes: (c as any).treatmentNotes,
    infusions: c.infusions,
    procedureNotes: c.procedureNotes,
    otherProcedures: c.otherProcedures,
    consultantReview: c.consultantReview,
    dispositionDetails: c.dispositionDetails,
    dispositionAndPlan: c.dispositionAndPlan,
    progressNotes: (c as any).progressNotes,
    addendumNotes: (c as any).addendumNotes,
    notes: c.notes,
  };
  try {
    return `reg-${fnv1aHash(JSON.stringify(payload))}`;
  } catch {
    return `reg-${clean(c.id)}-${clean((c as any).updatedAt)}`;
  }
}

/** Deterministic content revision for a QuickPastePatient. */
export function computeQuickPasteSourceRevision(qp: Partial<QuickPastePatient> | null | undefined): string {
  if (!qp) return "empty";
  try {
    return `qp-${fnv1aHash(JSON.stringify({
      id: qp.id,
      bed: qp.bed,
      name: qp.name,
      ageGender: qp.ageGender,
      triage: qp.triage,
      vitals: qp.vitals,
      presentingComplaint: qp.presentingComplaint,
      rawNotes: qp.rawNotes,
      structuredSBAR: qp.structuredSBAR,
      handoverCardData: qp.handoverCardData,
    }))}`;
  } catch {
    return `qp-${clean(qp.id)}`;
  }
}

/** Sorts handover rows by numeric bed number (Bed 1, Bed 2, Bed 3A, Bed 10...). */
export function sortRowsByBedNumber<T>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const parseBed = (item: any) => {
      const rawStr = (item?.bed || item?.bedNo || item?.name || "").trim();
      if (!rawStr) return { num: 999999, suffix: "", raw: "" };
      const match = rawStr.match(/(?:bed|room|bay|cot|icu|hdu)?\s*#?\s*(\d+)\s*([a-z]?)/i);
      if (match) {
        return {
          num: parseInt(match[1], 10),
          suffix: (match[2] || "").toLowerCase(),
          raw: rawStr.toLowerCase(),
        };
      }
      return { num: 999999, suffix: "", raw: rawStr.toLowerCase() };
    };
    const bedA = parseBed(a);
    const bedB = parseBed(b);
    if (bedA.num !== bedB.num) return bedA.num - bedB.num;
    if (bedA.suffix !== bedB.suffix) return bedA.suffix.localeCompare(bedB.suffix);
    return bedA.raw.localeCompare(bedB.raw);
  });
}

/** Formats demographics age & gender honestly — preserves neonatal days and infant months, never invents. */
export function formatPatientAgeSexForHandover(p?: Partial<PatientDemographics> | null): string {
  if (!p) return "Age/sex not documented";
  const gRaw = clean(p.gender);
  const sex = /^m(?:ale)?$/i.test(gRaw) ? "M" : /^f(?:emale)?$/i.test(gRaw) ? "F" : gRaw ? gRaw : "";

  const unit = clean(p.ageUnit).toLowerCase();
  const days = typeof p.ageDays === "number" && Number.isFinite(p.ageDays) ? p.ageDays : null;
  const months = typeof p.ageMonths === "number" && Number.isFinite(p.ageMonths) ? p.ageMonths : null;
  const ageNum = p.age !== undefined && p.age !== null && String(p.age).trim() !== "" ? Number(p.age) : null;

  let agePart = "";
  if (unit === "days" && (days !== null || (ageNum !== null && !Number.isNaN(ageNum)))) {
    const d = days !== null ? days : ageNum!;
    agePart = `${d}d`;
  } else if (unit === "months" && (months !== null || (ageNum !== null && !Number.isNaN(ageNum)))) {
    const mo = months !== null ? months : ageNum!;
    agePart = `${mo}mo`;
  } else if (ageNum !== null && !Number.isNaN(ageNum)) {
    if (ageNum === 0 && days !== null && days > 0) {
      agePart = `${days}d`;
    } else if (ageNum === 0 && months !== null && months > 0) {
      agePart = `${months}mo`;
    } else {
      agePart = `${ageNum}`;
    }
  } else if (days !== null && days > 0) {
    agePart = `${days}d`;
  } else if (months !== null && months > 0) {
    agePart = `${months}mo`;
  }

  if (!agePart && !sex) return "Age/sex not documented";
  if (!agePart) return `Age not documented / ${sex}`;
  return `${agePart}${sex}`;
}

function formatDoctorLabel(raw?: string | null): string {
  const t = clean(raw);
  if (!t) return "Not documented";
  return /^dr\.?\s+/i.test(t) ? t : `Dr. ${t}`;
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

/**
 * Extracts ALL distinct bystander/family counselling lines from multi-line free text
 * (fixes Quick Paste dropping all bystander updates after the first match).
 */
export function extractAllBystanderLinesFromText(rawText: string): string {
  const src = clean(rawText);
  if (!src) return "";
  const seen = new Set<string>();
  const out: string[] = [];
  const rawLines = src.split(/\r?\n+/).map((l) => l.trim()).filter(Boolean);
  for (const line of rawLines) {
    const hit = extractBystanderUpdate(line);
    if (!hit) continue;
    const key = hit.toLowerCase().replace(/\s+/g, " ").trim();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(hit);
  }
  return out.join("\n");
}

/**
 * Canonical investigation & alert extraction:
 * - Structured sources (`investigations`, `investigationResults`, `investigationsOrdered`) are parsed as
 *   typed `InvestigationEvent` records via `buildCanonicalInvestigations` and NEVER reclassified by string heuristics.
 * - Free-text note lines are parsed separately with comparator-preserving deduplication (`<0.04` != `>0.04`).
 */
export function extractChronologicalInvestigationsForRow(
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
  resultLines: string[];
  listedLines: string[];
} {
  const canon = buildCanonicalInvestigations({
    investigations: investigationsArray,
    investigationResults: structuredResults,
    investigationsOrdered: structuredOrders,
  });

  const alertsList: string[] = [...canon.alerts];
  const structuredResultLines: string[] = [...canon.resultLines];
  const structuredListedLines: string[] = [...canon.listedLines];
  const completedLabNames: string[] = [...canon.doneNames];
  const pendingLabsList: string[] = [...canon.pendingOrders];

  // Add clinical abnormality alerts from structured results that lack explicit isAbnormal flag
  for (const ev of canon.events) {
    if (ev.kind === "result" && !ev.isAbnormal && checkLineForAbnormalities(ev.text)) {
      const stripped = ev.text.replace(/\s*⚠\s*$/, "");
      if (!alertsList.includes(stripped)) alertsList.push(stripped);
    }
  }

  // Process free-text note lines (comparator-preserving dedup!)
  const noteLines: string[] = [];
  const labKeywordsRegexForBlocks = /\b(?:cbc|wbc|hgb|hb|platelet|rft|creatinine|urea|lft|bilirubin|sgot|sgpt|trop|troponin|ckmb|crp|esr|abg|vbg|lactate|grbs|sugar|d-dimer|ddimer|inr|urine|ecg|ekg|cxr|x-ray|xray|ct|mri|usg|echo|fast|ph|pco2|po2|hco3|potassium|sodium)\b/i;
  let freeLines: string[];
  if (blocks) {
    const dx = blocks.diagnosis || "";
    const seen = new Set<string>();
    const keep = (f: string): string | null => {
      const c = cleanFragment(f);
      if (!c || repeatsText(c, dx)) return null;
      // Preserve <, >, <=, >= comparators so "<0.04" and ">0.04" NEVER collide in dedup!
      const k = c.toLowerCase().replace(/[^a-z0-9<>≤≥./:]+/g, " ").trim();
      if (seen.has(k)) return null;
      seen.add(k);
      return c;
    };
    freeLines = splitFragments(rawText).map(keep).filter((x): x is string => !!x);
    splitFragments(blocks.assessmentSource).forEach((f) => {
      const c = keep(f);
      if (!c) return;
      const isNursing = /shifted\s+for|slot\s+called|delay|informed|foley|cannula|iv\s+line|shifted\s+to|bystander/i.test(c);
      if (labKeywordsRegexForBlocks.test(c) && !isNursing) freeLines.push(c);
      else noteLines.push(c);
    });
  } else {
    const combinedText = `${assessmentStr || ""}\n${rawText || ""}`;
    freeLines = combinedText.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  }

  const labKeywordsRegex = /\b(?:cbc|wbc|hgb|hb|platelet|rft|creatinine|urea|lft|bilirubin|sgot|sgpt|trop|troponin|ckmb|crp|esr|abg|vbg|lactate|grbs|sugar|d-dimer|ddimer|inr|pt\/inr|urine|ecg|ekg|cxr|x-ray|xray|ct|mri|usg|echo|fast|labs?|investigations?|results?|blood|ionised|potassium|sodium)\b/i;

  const noteResultEntries: Array<{ text: string; ts: number }> = [];
  const noteListedEntries: Array<{ text: string; ts: number }> = [];

  const allExistingNorm = new Set(
    [...structuredResultLines, ...structuredListedLines].map((x) => x.toLowerCase().replace(/\s+/g, " ").trim())
  );

  for (const line of freeLines) {
    if (isExamFragment(line) || isNarrativeFragment(line) || isAssessmentFragment(line) || isDurationHistory(line)) continue;
    const isNursingLogistics = /shifted\s+for|slot\s+called|half\s+an\s+hour\s+delay|delay|informed|foley|cannula|iv\s+line|shifted\s+to|slot\s+again|bystander/i.test(line);
    if (!labKeywordsRegex.test(line) || isNursingLogistics) continue;

    const normLine = line.toLowerCase().replace(/\s+/g, " ").trim();
    if (allExistingNorm.has(normLine)) continue;
    allExistingNorm.add(normLine);

    const isAbn = checkLineForAbnormalities(line);
    const cleanedLine = isAbn && !line.includes("⚠") ? `${line} ⚠` : line;
    const ts = parseTimestampFromText(line);

    const isPendingInstruction =
      isPlanInstruction(line) ||
      /\b(?:repeat|repeating|ordered|order|to\s*order|sent|to\s*be\s*sent|pending|awaiting|awaited|advise[d]?|plan\b|sample\s*collected|collect\b|to\s*do|scheduled|requisition|check\b|r\/o|rule\s*out|consider|target|keep|if\b|when\b|expected|suspect|query|\?)\b/i.test(line);

    if (isPendingInstruction) {
      noteListedEntries.push({ text: line, ts });
      if (!pendingLabsList.some((p) => p.toLowerCase() === line.toLowerCase())) {
        pendingLabsList.push(line);
      }
    } else if (hasDocumentedResult(line)) {
      noteResultEntries.push({ text: cleanedLine, ts });
      extractAlertStringsFromLine(line).forEach((a) => {
        if (!alertsList.includes(a)) alertsList.push(a);
      });
      const m = line.replace(/^\s*\[[^\]]*\]\s*/, "").match(/^\W*([A-Za-z][A-Za-z0-9 \/]{1,30}?)\s*(?:[:=\-–(]|\d|shows?\b|showed\b|reported\b|negative|positive|normal)/i);
      const n = (m ? m[1] : "").trim();
      if (n && !completedLabNames.some((x) => x.toLowerCase() === n.toLowerCase())) completedLabNames.push(n);
    } else {
      noteListedEntries.push({ text: line, ts });
    }
  }

  noteResultEntries.sort((a, b) => a.ts - b.ts);
  noteListedEntries.sort((a, b) => a.ts - b.ts);

  // Merge free-text results into structured results without losing structured comparators or serial timestamps
  const combinedResults = mergeFindingLines([
    ...noteResultEntries.map((e) => e.text),
    ...structuredResultLines,
  ]);
  const combinedListed = mergeFindingLines([
    ...structuredListedLines,
    ...noteListedEntries.map((e) => e.text),
  ]);

  let formattedAssessment = assessmentStr || "";
  let fullInvText = "";
  if (blocks) {
    fullInvText = [
      combinedResults.length ? `INVESTIGATION FINDINGS\n${combinedResults.join("\n")}` : "",
      combinedListed.length ? `INVESTIGATIONS LISTED (RESULT NOT DOCUMENTED)\n${combinedListed.join("\n")}` : "",
    ].filter(Boolean).join("\n\n");
    formattedAssessment = formatAssessmentBlocks({
      diagnosis: blocks.diagnosis,
      note: noteLines,
      results: combinedResults,
      listed: combinedListed,
    });
  } else if (combinedResults.length || combinedListed.length) {
    const invLines = [...combinedResults, ...combinedListed].map((x) => `• ${x}`).join("\n");
    fullInvText = `INVESTIGATION FINDINGS (Chronological Order):\n${invLines}`;
    formattedAssessment = assessmentStr ? `${assessmentStr}\n\n${fullInvText}`.trim() : fullInvText;
  }

  const planDoneLabsText = completedLabNames.length
    ? `✓ Investigations with result: ${completedLabNames.join(", ")}`
    : "";

  return {
    formattedAssessment,
    alertsList,
    planDoneLabsText,
    pendingLabsList,
    fullInvText,
    resultLines: combinedResults,
    listedLines: combinedListed,
  };
}

function formatArrivalAndStay(admissionTime?: string, now?: Date): { arrivalTime: string; stayDuration: string } {
  const raw = clean(admissionTime);
  if (!raw) return { arrivalTime: "", stayDuration: "Arrival time not documented" };
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return { arrivalTime: raw, stayDuration: `In ER since: ${raw}` };
  const datePart = d.toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" });
  const timePart = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  const arrivalStr = `${datePart} ${timePart}`;
  if (now && !Number.isNaN(now.getTime())) {
    const diffMin = Math.floor((now.getTime() - d.getTime()) / 60_000);
    if (diffMin >= 0 && diffMin < 60 * 24 * 14) {
      const h = Math.floor(diffMin / 60);
      const m = diffMin % 60;
      const los = h > 0 ? `${h}h ${m}m` : `${m}m`;
      return { arrivalTime: arrivalStr, stayDuration: `In ER since: ${arrivalStr} (LOS ${los})` };
    }
  }
  return { arrivalTime: arrivalStr, stayDuration: `In ER since: ${arrivalStr}` };
}

/**
 * Pure canonical Registry Handover row builder (Phase A1–A7).
 * Preserves all structured clinical fields with full provenance, zero fabrication,
 * distinct physician vs admitting vs reviewing consultant, 7-state medications,
 * chronological vitals + arrival vitals + O2 delivery, full SAMPLE, procedures & infusions.
 */
export function buildCanonicalRegistryRow(c: ClinicalCase, now?: Date): HandoverTableRow {
  const meds = classifyMedications(c.treatments as any, c.notes);
  const medFormatted = formatMedicationBucketsForHandover(meds);
  const casePlan = readCasePlan(c);
  const sample = formatSampleHistoryForHandover(c);

  const registryDx = clean(c.provisionalPrimaryDiagnosis);
  const diagnosisDisplay = registryDx || "Not documented";
  const diagnosisText = `PROVISIONAL DIAGNOSIS: ${diagnosisDisplay}`;

  const rawCombinedNotes = (c.notes || []).map((n) => clean(n?.content)).filter(Boolean).join("\n");
  const invOut = extractChronologicalInvestigationsForRow(
    `${rawCombinedNotes}\n${clean(c.investigationResultsSummary)}\n${clean(c.investigationImaging)}`,
    diagnosisText,
    c.investigations || [],
    { diagnosis: diagnosisDisplay },
    c.investigationResults,
    c.investigationsOrdered
  );

  // Done column: completed investigations (names only) + 7-state meds + completed procedures/running infusions/consultant review
  const doneParts: string[] = [];
  if (invOut.planDoneLabsText) doneParts.push(invOut.planDoneLabsText);
  medFormatted.doneLines.forEach((l) => doneParts.push(l));
  casePlan.done.forEach((x) => doneParts.push(`✓ ${x}`));
  {
    const listedNames = invOut.planDoneLabsText
      .replace(/^✓ Investigations with result:\s*/, "")
      .split(", ")
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean);
    const extra = casePlan.doneInvestigationNames.filter(
      (n) => !listedNames.some((l) => l === n.toLowerCase())
    );
    if (extra.length > 0 && !invOut.planDoneLabsText) {
      doneParts.push(`✓ Investigations with result: ${extra.join(", ")}`);
    } else if (extra.length > 0) {
      const idx = doneParts.indexOf(invOut.planDoneLabsText);
      if (idx >= 0) doneParts[idx] = `${invOut.planDoneLabsText}, ${extra.join(", ")}`;
    }
  }
  const planDoneText = doneParts.join("\n");

  // Pending column: exact dedup ONLY (no 24-char prefix hiding)
  const pendingSeen = new Set<string>();
  const pendingParts: string[] = [];
  const pushPending = (line: string) => {
    const t = clean(line);
    if (!t) return;
    const k = t.toLowerCase().replace(/\s+/g, " ");
    if (pendingSeen.has(k)) return;
    pendingSeen.add(k);
    pendingParts.push(t);
  };
  if (invOut.pendingLabsList.length > 0) {
    pushPending(`□ Pending Investigations (as documented): ${invOut.pendingLabsList.join(", ")}`);
  }
  casePlan.toBeDone.forEach((x) => pushPending(`□ ${x}`));
  medFormatted.pendingLines.forEach((l) => pushPending(l));
  if (casePlan.listedUnknown.length > 0) {
    pushPending(`• Listed — status not documented: ${casePlan.listedUnknown.join("; ")}`);
  }
  if (clean(c.dispositionDetails?.observationNotes)) {
    pushPending(`□ ${clean(c.dispositionDetails?.observationNotes)}`);
  }
  const planToBeDoneText = pendingParts.join("\n");

  // Initial & Secondary assessment, devices, progress notes
  let finalAssessment = invOut.formattedAssessment;
  const differentialsStr = casePlan.differentials.join("; ");
  if (differentialsStr) {
    const dd = `Differentials: ${differentialsStr}`;
    finalAssessment = finalAssessment ? `${finalAssessment}\n\n${dd}` : dd;
  }

  const ia = readInitialAssessment(c);
  const secText = clean((c as any).secondaryAssessment);
  const secondaryCombined = [secText, ...ia.secondary].filter(Boolean).join("\n");
  const abcdeText = [
    ia.condition ? `Condition at handover: ${ia.condition}` : "",
    ...ia.primarySurvey,
  ].filter(Boolean).join("\n");
  const devicesText = ia.devices.join("\n");
  const progressText = [
    clean((c as any).progressNotes),
    clean((c as any).addendumNotes) ? `Addendum: ${clean((c as any).addendumNotes)}` : "",
  ].filter(Boolean).join("\n\n");

  {
    const initial = [
      ia.condition ? `Condition at handover: ${ia.condition}` : "",
      ...ia.primarySurvey,
      secText ? `Secondary assessment: ${secText}` : "",
      ...ia.secondary.map((x) => `Secondary survey — ${x}`),
    ].filter(Boolean);
    const initialBlock = initial.length ? `INITIAL ASSESSMENT\n${initial.join("\n")}` : "";
    const devicesBlock = ia.devices.length ? `LINES / DEVICES / O2\n${ia.devices.join("\n")}` : "";
    const tailBlocks = [
      devicesBlock,
      clean((c as any).progressNotes) ? `PROGRESS NOTES / REASSESSMENT\n${clean((c as any).progressNotes)}` : "",
      clean((c as any).addendumNotes) ? `ADDENDUM\n${clean((c as any).addendumNotes)}` : "",
    ].filter(Boolean);
    const at = finalAssessment.search(/\n?INVESTIGATION FINDINGS/);
    if (initialBlock && at > 0) {
      finalAssessment = `${finalAssessment.slice(0, at).trimEnd()}\n\n${initialBlock}\n\n${finalAssessment.slice(at).trimStart()}`;
    } else if (initialBlock) {
      finalAssessment = [finalAssessment, initialBlock].filter(Boolean).join("\n\n");
    }
    if (tailBlocks.length) finalAssessment = [finalAssessment, ...tailBlocks].filter(Boolean).join("\n\n");
  }

  // Chronological vitals + O2 delivery (never invents timestamps or overwrites earlier params' timestamps)
  const o2DeliveryVal = extractOxygenDeliveryFromCase(c, rawCombinedNotes);
  const vitalsInfo = extractLatestVitalsFromCase({
    vitals: c.vitals,
    vitalsHistory: (c as any).vitalsHistory,
    notes: c.notes,
    rawText: rawCombinedNotes,
    o2Delivery: o2DeliveryVal,
  });

  const chronoNotes = c.notes && c.notes.length > 0
    ? [...c.notes].reverse().map((n) => `${n.timestamp || "Time not documented"} ${n.authorRole ? formatDoctorLabel(n.authorName || "Lead") : ""} · ${n.content}`).join("\n\n")
    : (() => {
        const vitalsParts: string[] = [];
        if (clean(c.vitals?.bp)) vitalsParts.push(`BP ${clean(c.vitals?.bp)}`);
        if (clean(c.vitals?.hr)) vitalsParts.push(`HR ${clean(c.vitals?.hr)}`);
        if (clean(c.vitals?.spo2)) vitalsParts.push(`SpO2 ${clean(c.vitals?.spo2)}%`);
        if (clean(c.vitals?.rr)) vitalsParts.push(`RR ${clean(c.vitals?.rr)}`);
        const vitalsLine = vitalsParts.length > 0 ? vitalsParts.join(" · ") : "Vitals not documented";
        if (c.admissionTime) {
          const d = new Date(c.admissionTime);
          if (!Number.isNaN(d.getTime())) {
            const dateStr = d.toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit" });
            const timeStr = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
            const docLabel = clean(c.doctorName) ? formatDoctorLabel(c.doctorName) : "Treating Clinician not documented";
            return `${dateStr} ${timeStr} ${docLabel} · Initial assessment\n${vitalsLine}`;
          }
        }
        return `Assessment time not documented · Initial assessment\n${vitalsLine}`;
      })();

  const structuredBystander = Array.isArray((c as any).bystanderUpdates)
    ? (c as any).bystanderUpdates
        .map((b: any) => (typeof b === "string" ? clean(b) : clean(b?.note || b?.summary || b?.text)))
        .filter(Boolean)
        .join("\n")
    : "";
  const bystanderNote = [
    extractBystanderUpdates(c.notes),
    extractAllBystanderLinesFromText(rawCombinedNotes),
    structuredBystander,
  ]
    .filter(Boolean)
    .reduce<string[]>((acc, block) => {
      block.split("\n").map(clean).filter(Boolean).forEach((l) => {
        if (!acc.some((x) => x.toLowerCase() === l.toLowerCase())) acc.push(l);
      });
      return acc;
    }, [])
    .join("\n");

  // Alerts
  const alertList: string[] = [...invOut.alertsList];
  (c.vitalFlags || []).forEach((f) => { if (f && !alertList.includes(f)) alertList.push(f); });
  computeCriticalAlerts(c).forEach((ca) => {
    const msg = `${ca.label} (${ca.display})`;
    if (!alertList.some((a) => a.toLowerCase().includes(ca.label.toLowerCase()))) alertList.push(msg);
  });
  const combinedForAlerts = `${c.vitals?.bp || ""} ${c.vitals?.hr || ""} ${c.vitals?.spo2 || ""} ${c.investigationResultsSummary || ""} ${c.investigationImaging || ""}`;
  if (/grbs\s*(?:>|:|=)?\s*(?:3[0-9]\d|[4-9]\d\d)/i.test(combinedForAlerts) && !alertList.some((a) => a.toLowerCase().includes("grbs"))) {
    alertList.push("Elevated GRBS (>300)");
  }
  if (/wbc\s*(?:>|:|=)?\s*(?:1[5-9]|[2-9]\d)/i.test(combinedForAlerts) && !alertList.some((a) => a.toLowerCase().includes("wbc"))) {
    alertList.push("Severe Leukocytosis");
  }
  if (/cr\s*(?:>|:|=)?\s*(?:1\.[5-9]|[2-9])/i.test(combinedForAlerts) && !alertList.some((a) => a.toLowerCase().includes("cr"))) {
    alertList.push("Elevated Creatinine");
  }
  if (/inr\s*(?:>|:|=)?\s*(?:1\.[5-9]|[2-9])/i.test(combinedForAlerts) && !alertList.some((a) => a.toLowerCase().includes("inr"))) {
    alertList.push("Coagulopathy / High INR");
  }
  const alertsText = alertList.length > 0 ? `⚠ ${alertList.join(" · ")}` : "";

  const { arrivalTime, stayDuration } = formatArrivalAndStay(c.admissionTime, now);

  // Distinct clinician roles (A6 / R08): NEVER conflate reviewing consultant into admitting consultant
  const treatingPhysician = formatDoctorLabel(c.doctorName || (c as any).treatingERPhysician);
  const admittingConsultant = formatDoctorLabel((c as any).admittingConsultant || (c as any).consultant);
  const reviewingConsultant = formatDoctorLabel(
    c.consultantReview?.reviewedBy || (c.consultantReview as any)?.consultantName || (c as any).specialistConsultName
  );

  const dispSummary = [
    clean((c.dispositionDetails as any)?.dispositionType),
    clean((c.dispositionAndPlan as any)?.destinationUnit) ? `to ${clean((c.dispositionAndPlan as any)?.destinationUnit)}` : "",
    clean((c.dispositionAndPlan as any)?.dispositionStatus),
  ].filter(Boolean).join(" ");

  const registryChecks = [
    ...medFormatted.checkLines,
    ...ia.primarySurvey.filter((l) => /⚠/.test(l)),
    ...detectHandoverChecks(`${rawCombinedNotes}\n${secText}\n${progressText}`).map((ch) => ch.label),
  ];
  const checksCombined = Array.from(new Set(registryChecks.filter(Boolean))).join("\n");

  const weightVal = clean(c.patient?.weight || c.vitals?.weight);
  const weightFormatted = weightVal ? (/kg/i.test(weightVal) ? weightVal : `${weightVal} kg`) : "";
  const triageVal = clean(c.patient?.triageCategory) || ((c as any).triagePriority ? `P${(c as any).triagePriority}` : "");

  const cc = clean(c.patient?.presentingComplaint);
  const hopi = clean((c.sampleHistory as any)?.hpi || (c as any).historyOfPresentIllness);
  const complaintsText = !cc && !hopi ? "Not documented" : [cc, hopi ? `HOPI: ${hopi}` : ""].filter(Boolean).join("\n");

  return {
    id: c.id,
    bed: clean(c.bedNo) || "Bed not set",
    name: clean(c.patient?.name) || "Bed not documented",
    ageGender: formatPatientAgeSexForHandover(c.patient),
    erNo: (c.patient?.uhid || c.patient?.id || c.displayId) ? `ER# ${c.patient?.uhid || c.patient?.id || c.displayId}` : "",
    weight: weightFormatted || undefined,
    triage: triageVal || undefined,
    arrivalTime: arrivalTime || undefined,
    doctor: treatingPhysician,
    treatingPhysician,
    admittingConsultant,
    reviewingConsultant,
    stayDuration,
    complaints: complaintsText,
    chronologicalNotes: chronoNotes,
    history: sample.combinedText,
    sampleHomeMeds: sample.homeMedications || undefined,
    sampleLastMeal: sample.lastMeal || undefined,
    allergies: sample.allergy || "",
    allergyStatus: sample.allergyStatus,
    diagnosis: diagnosisDisplay,
    differentials: differentialsStr,
    o2Delivery: vitalsInfo.o2Delivery || o2DeliveryVal || "",
    vitalsTrend: vitalsInfo.trendText || "",
    arrivalVitals: vitalsInfo.arrivalText || undefined,
    earlierVitals: vitalsInfo.earlierParamsText || undefined,
    abcde: abcdeText,
    secondaryAssessment: secondaryCombined,
    devices: devicesText,
    results: invOut.resultLines.join("\n"),
    investigationsSent: invOut.listedLines.join("\n"),
    progressNotes: progressText,
    disposition: dispSummary,
    assessment: finalAssessment,
    planDone: planDoneText,
    planToBeDone: planToBeDoneText,
    bystander: bystanderNote,
    vitals: vitalsInfo.latestText,
    alerts: alertsText,
    checks: checksCombined,
    sourceType: "registry",
    sourceCaseId: c.id,
    sourceRevision: computeCaseSourceRevision(c),
  };
}

function extractPresentingComplaintFromQp(item: { presentingComplaint?: string; rawNotes?: string; structuredSBAR?: { situation?: string } }): string {
  if (clean(item.presentingComplaint)) return clean(item.presentingComplaint);
  if (!item.rawNotes) return clean(item.structuredSBAR?.situation);
  const raw = item.rawNotes;
  const complaintPatterns = [
    /(?:presenting\s+complaints?|chief\s+complaints?|complaints|c\/o|complaining\s+of|reason\s+for\s+visit|reason\s+for\s+admission|presentation)\s*[:=-]?\s*([^\n\r]+(?:\n[^\n\r]+)?)/i,
    /(?:presented\s+with|history\s+of)\s+([^\n\r\.]+)/i,
  ];
  for (const pat of complaintPatterns) {
    const match = raw.match(pat);
    if (match && match[1] && match[1].trim().length > 3) {
      const cleaned = match[1].trim();
      return cleaned.length > 250 ? cleaned.substring(0, 250) + "..." : cleaned;
    }
  }
  if (clean(item.structuredSBAR?.situation)) return clean(item.structuredSBAR?.situation);
  return raw.length <= 200 ? raw.trim() : raw.substring(0, 180) + "...";
}

/**
 * Pure canonical Quick Paste Handover row builder (Phase A1–A7).
 * Enforces positive completion evidence (`buildQuickPasteDone`), merges ALL independent pending tasks
 * (never letting `toBeDone` hide `structuredSBAR.recommendation` or `investigationsAwaited`),
 * captures ALL bystander updates, and preserves serial vitals + O2 delivery.
 */
export function buildCanonicalQuickPasteRow(qp: QuickPastePatient): HandoverTableRow {
  const card = qp.handoverCardData;

  const bedMatch = clean(qp.name).match(/(?:bed|room|bay|cot|icu|hdu)?\s*#?\s*\d+[a-z]?/i);
  const bedCandidate = qp.bed || card?.patientLabel?.bed || (bedMatch ? bedMatch[0] : "");
  const bedText = /\d/.test(String(bedCandidate)) ? String(bedCandidate).trim() : "Bed not set";
  const bedDigits = String(bedText || "").match(/\d{1,3}\s?[ABab]?/);
  const nameText = bedDigits ? `Bed ${bedDigits[0].replace(/\s+/g, "").toUpperCase()}` : "Bed not documented";

  const ageSexRaw = (card?.patientLabel?.ageSex && !/unknown/i.test(card.patientLabel.ageSex))
    ? card.patientLabel.ageSex
    : (qp.ageGender || "");
  const ageSexText = /\d/.test(ageSexRaw) ? ageSexRaw : "Age/sex not documented";

  const bg = card?.pmh || (
    qp.structuredSBAR?.background &&
    !qp.structuredSBAR.background.includes("comorbid clinical elements") &&
    !qp.structuredSBAR.background.includes("not explicitly documented")
      ? qp.structuredSBAR.background
      : ""
  );

  const sit = card?.presentingComplaint || card?.story || qp.presentingComplaint || qp.structuredSBAR?.situation || extractPresentingComplaintFromQp(qp);
  const qpVitalsReal = (qp.vitals && !/^\s*(?:not\s+documented|n\/?a|nil|-+)\s*$/i.test(qp.vitals)) ? qp.vitals : "";
  const ass = (card as any)?.assessment || qp.structuredSBAR?.assessment || "";
  const sbarDx = (qp.structuredSBAR?.situation || "").match(/^\s*PROVISIONAL\s+DIAGNOSIS:\s*(.+)$/is);
  const facts = buildHandoverFacts(qp.rawNotes || "");
  const cardDiffs: string[] = Array.isArray((card as any)?.differentials) ? (card as any).differentials : [];
  const diffList = cardDiffs.length ? cardDiffs : facts.differentials;
  let dxText = (card?.diagnosis || (sbarDx ? sbarDx[1].trim() : "") || documentedDiagnosisFrom(qp.rawNotes) || "").trim();
  if (/^Differential:/i.test(dxText)) dxText = "";

  const chronoNotes = qp.rawNotes && qp.rawNotes.trim().length > 0
    ? qp.rawNotes.split(/\n\s*\n+/).map((l) => l.trim()).filter(Boolean).join("\n\n")
    : sit;

  const invOut = extractChronologicalInvestigationsForRow(
    qp.rawNotes || "",
    `PROVISIONAL DIAGNOSIS: ${dxText || "Not yet documented"}${ass ? `\nASSESSMENT: ${ass}` : ""}`,
    ((card as any)?.extractionStatus === "failed" || (card as any)?.isHeuristicFallback)
      ? labResultsFrom(qp.rawNotes).map((r, i): InvestigationItem => ({ id: `lab-${i}`, testName: r.testName, result: r.result, orderTime: "", resultTime: "" }))
      : [],
    { diagnosis: dxText || "Not yet documented", assessmentSource: ass }
  );

  const qpAlerts: string[] = Array.isArray(card?.criticalAlerts) ? [...card.criticalAlerts] : [...invOut.alertsList];
  const combinedRaw = `${qp.vitals || ""} ${qp.rawNotes || ""} ${ass}`;
  if (/grbs\s*(?:>|:|=)?\s*(?:3[0-9]\d|[4-9]\d\d)/i.test(combinedRaw) && !qpAlerts.some((a) => a.toLowerCase().includes("grbs"))) qpAlerts.push("Elevated GRBS (>300)");
  if (/bp\s*(?:>|:|=)?\s*(?:1[8-9]\d|2\d\d)/i.test(combinedRaw) && !qpAlerts.some((a) => a.toLowerCase().includes("bp"))) qpAlerts.push("Hypertensive Urgency");
  if (/spo2\s*(?:<|:|=)?\s*(?:8\d|90|91|92)/i.test(combinedRaw) && !qpAlerts.some((a) => a.toLowerCase().includes("spo2"))) qpAlerts.push("Hypoxia / Low SpO2");
  const alertsText = card?.alertRow || (qpAlerts.length > 0 ? `⚠ ${qpAlerts.join(" · ")}` : "");

  // Capture ALL bystander updates (card.bystander + ALL lines in rawNotes & recommendation)
  const bystanderParts: string[] = [];
  const pushBystander = (s: string) => {
    const t = clean(s);
    if (!t || /\bfamily\s*(?:\/\s*\w+\s*)?history\b|\blmp\b/i.test(t)) return;
    if (!bystanderParts.some((x) => x.toLowerCase() === t.toLowerCase())) bystanderParts.push(t);
  };
  if (card?.bystander) pushBystander(card.bystander);
  const allFromRaw = extractAllBystanderLinesFromText(`${qp.rawNotes || ""}\n${qp.structuredSBAR?.recommendation || ""}`);
  allFromRaw.split("\n").forEach(pushBystander);
  const bystanderQP = bystanderParts.join("\n");

  const qpNames = invOut.planDoneLabsText.replace(/^✓ Investigations with result:\s*/, "").split(", ").filter(Boolean);
  const qpDone = buildQuickPasteDone({
    osh: Array.isArray((card as any)?.outsideHospitalTreatment) ? (card as any).outsideHospitalTreatment : [],
    cardDone: card?.done || [],
    investigationNames: qpNames,
    contextText: qp.rawNotes || "",
  });

  // Merge ALL independent pending sources (card.toBeDone + invOut.pendingLabsList + rawNotes pending + orderedNotGiven + structuredSBAR.recommendation)
  const pendingSeen = new Set<string>();
  const pendingLines: string[] = [];
  const pushPending = (rawLine: string) => {
    const t = clean(rawLine).replace(/^□\s*/, "");
    if (!t || /extraction failed/i.test(t) || isEmptyDoneToDo(t)) return;
    const key = t.toLowerCase().replace(/\s+/g, " ");
    if (pendingSeen.has(key)) return;
    if (pendingLines.some((existing) => existing.replace(/^□\s*/, "").toLowerCase() === key)) return;
    pendingSeen.add(key);
    pendingLines.push(`□ ${t}`);
  };
  (card?.toBeDone || []).forEach((t) => pushPending(String(t)));
  invOut.pendingLabsList.forEach((p) => pushPending(p));
  facts.plan.forEach((p) => pushPending(p));
  splitFragments(qp.rawNotes || "").forEach((frag) => {
    const f = cleanFragment(frag);
    if (!f) return;
    if (/\b(?:bystander|relatives?|attenders?|family|wife|husband|son|daughter|mother|father|counsel(?:l)?ed|informed)\b/i.test(f)) return;
    if (/\b(?:withheld|with-held|held|not\s+(?:given|done|performed)|never\s+(?:given|done)|cancelled|canceled|refused|declined)\b/i.test(f)) return;
    if (/\b(?:pending|to\s+be\s+(?:done|given|sent|reviewed|seen|completed)|awaiting|awaited|follow[\s-]?up)\b/i.test(f)) {
      pushPending(f);
    }
  });
  if (qpDone.orderedNotGiven.length > 0) {
    pushPending(`Ordered — given not documented: ${qpDone.orderedNotGiven.join("; ")}`);
  }
  if (qp.structuredSBAR?.recommendation && !isEmptyDoneToDo(qp.structuredSBAR.recommendation)) {
    // Only skip recommendation if it is purely a Done/To-Do echo of items already captured
    const rec = clean(qp.structuredSBAR.recommendation);
    if (!/^Done:\s*/i.test(rec)) pushPending(rec);
  }
  const toBeDoneText = pendingLines.join("\n");

  const treatingDr = formatDoctorLabel(card?.patientLabel?.treatingERPhysician);
  const admittingCons = formatDoctorLabel(card?.patientLabel?.admittingConsultant);

  const o2Deliv = extractOxygenDeliveryFromCase(null, `${qpVitalsReal}\n${qp.rawNotes || ""}`);
  const vitalsInfo = extractLatestVitalsFromCase({
    rawText: `${qpVitalsReal}\n${qp.rawNotes || ""}`,
    o2Delivery: o2Deliv,
  });
  const cardVitalsStr = clean(card?.vitalsNow);
  const cardVitalsInfo = cardVitalsStr ? extractLatestVitalsFromCase({ rawText: cardVitalsStr }) : null;
  const latestRawEpoch = Math.max(-Infinity, ...vitalsInfo.observations.map((o) => o.epochMs));
  const latestCardEpoch = cardVitalsInfo ? Math.max(-Infinity, ...cardVitalsInfo.observations.map((o) => o.epochMs)) : -Infinity;
  const cardMatchesEarlierRawOnly = Boolean(
    cardVitalsStr &&
    vitalsInfo.observations.length > 1 &&
    !Number.isFinite(latestCardEpoch) &&
    vitalsInfo.observations.slice(0, -1).some((o) => o.line && o.line.toLowerCase().includes(cardVitalsStr.toLowerCase()))
  );
  const rawHasNewer =
    (Number.isFinite(latestRawEpoch) && (!Number.isFinite(latestCardEpoch) || latestRawEpoch >= latestCardEpoch)) ||
    cardMatchesEarlierRawOnly;
  const resolvedVitals = withImplausibleVitals(
    (rawHasNewer && vitalsInfo.latestText !== "Not documented")
      ? vitalsInfo.latestText
      : (cardVitalsStr || (vitalsInfo.latestText !== "Not documented" ? vitalsInfo.latestText : "")),
    qp.rawNotes || ""
  );

  const legacy = splitLegacyAssessment(invOut.formattedAssessment || "");
  const awaited: string[] = Array.isArray((card as any)?.investigationsAwaited) && (card as any).investigationsAwaited.length
    ? (card as any).investigationsAwaited
    : facts.investigationsAwaited;
  const aiAbcde = (card as any)?.initialPresentation?.abcdeArrival;
  const baseChecks = Array.isArray((card as any)?.clarifications) && (card as any).clarifications.length
    ? (card as any).clarifications
    : detectHandoverChecks(qp.rawNotes || "");
  const contradictoryChecks = qpDone.contradictory.map((cItem) => `Conflicting medication/action documentation — verify before acting: ${cItem}`);
  const mergedChecks = [checksText(baseChecks), ...contradictoryChecks].filter(Boolean).join("\n");

  const allergyStr = allergyFrom(qp.rawNotes) || "";
  const allergyStatus: "positive" | "explicit_nka" | "undocumented" = !allergyStr
    ? "undocumented"
    : /^(?:nka|nkda|no\s+known|nil|none)/i.test(allergyStr)
      ? "explicit_nka"
      : "positive";

  return {
    id: qp.id,
    bed: bedText,
    name: nameText,
    ageGender: ageSexText,
    erNo: card?.patientLabel?.erNumber ? `ER# ${card.patientLabel.erNumber}` : "",
    triage: clean(qp.triage) || undefined,
    doctor: treatingDr !== "Not documented" ? treatingDr : (admittingCons !== "Not documented" ? `Cons: ${admittingCons}` : "Not documented"),
    treatingPhysician: treatingDr,
    admittingConsultant: admittingCons,
    reviewingConsultant: "Not documented",
    stayDuration: card?.patientLabel?.inERSince ? `In ER since: ${card.patientLabel.inERSince}` : "Arrival time not documented",
    complaints: sit || "Not documented",
    chronologicalNotes: chronoNotes,
    history: bg,
    assessment: invOut.formattedAssessment || ass,
    planDone: qpDone.done.join("\n"),
    planToBeDone: toBeDoneText,
    bystander: bystanderQP,
    vitals: resolvedVitals,
    arrivalVitals: vitalsInfo.arrivalText || undefined,
    earlierVitals: vitalsInfo.earlierParamsText || undefined,
    o2Delivery: vitalsInfo.o2Delivery || o2Deliv || "",
    vitalsTrend: vitalsInfo.trendText || "",
    alerts: alertsText,
    checks: mergedChecks,
    diagnosis: dxText || "Not documented",
    differentials: diffList.join("; "),
    allergies: allergyStr,
    allergyStatus,
    abcde: abcdeFrom(qp.rawNotes) || (typeof aiAbcde === "string" ? aiAbcde : ""),
    secondaryAssessment: clean((card as any)?.secondaryAssessment),
    devices: clean((card as any)?.devices),
    results: legacy.results || facts.results.map((r) => `${r.testName} ${r.result}`).join(" · "),
    investigationsSent: awaited.join(", ") || legacy.listed,
    progressNotes: clean((card as any)?.story),
    disposition: (card as any)?.disposition || facts.disposition || "",
    sourceType: "quickpaste",
    sourceCaseId: qp.id,
    sourceRevision: computeQuickPasteSourceRevision(qp),
  };
}
