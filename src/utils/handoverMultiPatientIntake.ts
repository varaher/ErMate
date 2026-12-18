/**
 * src/utils/handoverMultiPatientIntake.ts
 *
 * Pure helper for P2-03: normalizes single-patient and multi-patient
 * `/api/handover/parse-structured` responses into isolated QuickPastePatient cards,
 * canonical HandoverTableRow entries, and HandoverRecord summaries.
 *
 * Guarantees:
 * - Zero DOM/React dependency (directly testable in Node & UI).
 * - Multi-patient responses produce N distinct cards, N isolated snapshot rows,
 *   and accurate `caseCount: N`.
 * - Preserves existing single-patient response contract seamlessly.
 * - Explicit failure returns `{ ok: false, preserveInput: true, patients: [], tableRows: [] }`
 *   and NEVER fabricates placeholder cards.
 */

import { buildCanonicalQuickPasteRow, type HandoverTableRow } from "./handoverCanonical.ts";
import type { HandoverPatient, HandoverRecord, QuickPastePatient } from "../types.ts";

export interface HandoverIntakeInput {
  responseOk?: boolean;
  resData: any;
  userText: string;
  senderName: string;
  senderEmail: string;
  hospital: string;
  extractedMeta: { name: string; ageGender: string; time: string; bed: string | null };
  now?: number;
}

export interface HandoverIntakeResult {
  ok: boolean;
  preserveInput: boolean;
  errorMessage?: string;
  patients: QuickPastePatient[];
  tableRows: HandoverTableRow[];
  handoverRecord?: HandoverRecord;
  botSummaryText?: string;
  successBannerText?: string;
  skippedNoticePrefix?: string;
}

function makeHandoverLogIdFallback(now: number): string {
  try {
    if (typeof globalThis.crypto?.randomUUID === "function") {
      return `H-${globalThis.crypto.randomUUID()}`;
    }
  } catch {
    // ignore
  }
  return `H-${now}-${Math.random().toString(36).slice(2, 10)}`;
}

function formatClinicalVal(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v.trim();
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map(formatClinicalVal).filter(Boolean).join("; ");
  if (typeof v === "object") {
    const o = v as Record<string, any>;
    // Vitals object
    if ("bp" in o || "hr" in o || "spo2" in o || "rr" in o || "temp" in o || "gcs" in o) {
      return [
        o.bp ? `BP ${o.bp}` : "",
        o.hr != null ? `HR ${o.hr}` : "",
        o.rr != null ? `RR ${o.rr}` : "",
        o.spo2 != null ? `SpO2 ${o.spo2}%` : "",
        o.o2Delivery ? `on ${o.o2Delivery}` : "",
        o.temp != null ? `Temp ${o.temp}` : "",
        o.grbs != null ? `GRBS ${o.grbs}` : "",
        o.gcs != null ? `GCS ${o.gcs}` : "",
      ]
        .filter(Boolean)
        .join(", ");
    }
    const label = o.drugName || o.drug || o.testName || o.name || o.procedure || o.title || "";
    const val = o.result ?? o.value ?? o.dose ?? "";
    const extra = o.unit || o.route || o.status || "";
    const combined = [label, val, extra].filter((x) => x != null && String(x).trim() !== "").join(" ");
    if (combined) return combined;
  }
  return "";
}

function toStringList(arr: unknown): string[] {
  if (!Array.isArray(arr)) return [];
  return arr.map(formatClinicalVal).filter(Boolean);
}

function formatSbarRecommendation(done: string[], toBeDone: string[]): string {
  const parts: string[] = [];
  if (done.length > 0) parts.push(`Done: ${done.join(", ")}`);
  if (toBeDone.length > 0) parts.push(`To do: ${toBeDone.join(", ")}`);
  return parts.join(" | ");
}

function buildQuickPasteItemForMultiPatient(
  p: any,
  canonicalRow: Partial<HandoverTableRow> | undefined,
  idx: number,
  now: number,
  usedIds: Set<string>,
  extractedMeta: { name: string; ageGender: string; time: string; bed: string | null }
): { patient: QuickPastePatient; row: HandoverTableRow } {
  const bedStr = String(canonicalRow?.bed || p?.bedNo || p?.bed || extractedMeta.bed || "").trim() || undefined;
  let candidateId = String(p?.id || canonicalRow?.id || `qp-pat-${now}-${idx + 1}`).trim();
  if (!candidateId || usedIds.has(candidateId)) {
    candidateId = `qp-pat-${now}-${idx + 1}`;
    while (usedIds.has(candidateId)) {
      candidateId = `${candidateId}-x`;
    }
  }
  usedIds.add(candidateId);

  const rawName = typeof p?.name === "string" && p.name.trim() && p.name.trim() !== "Bed Patient" ? p.name.trim() : "";
  const resolvedName = rawName || bedStr || extractedMeta.name || `Bed Patient ${idx + 1}`;
  const resolvedAgeSex = String(
    p?.ageSex || p?.ageGender || canonicalRow?.ageGender || extractedMeta.ageGender || "Unknown"
  ).trim();
  const resolvedTriage = String(p?.triage || p?.triageCategory || canonicalRow?.triage || "P2 (Urgent)").trim();
  const isCritical = /P1|RED|CRITICAL/i.test(resolvedTriage);

  const vitalsStr =
    formatClinicalVal(p?.vitalsNow || p?.vitals) ||
    (typeof canonicalRow?.vitals === "string" ? canonicalRow.vitals.trim() : "") ||
    "Not documented";
  const complaint = String(
    p?.presentingComplaint || canonicalRow?.complaints || "Not documented"
  ).trim();
  const diagnosis = String(
    p?.provisionalDiagnosis || p?.diagnosis || canonicalRow?.diagnosis || ""
  ).trim();

  const doneList = canonicalRow?.planDone
    ? String(canonicalRow.planDone).split(/;\s*/).filter(Boolean)
    : [...toStringList(p?.treatmentGiven), ...toStringList(p?.procedures), ...toStringList(p?.infusions)];
  const toBeDoneList = canonicalRow?.planToBeDone
    ? String(canonicalRow.planToBeDone).split(/;\s*/).filter(Boolean)
    : [...toStringList(p?.medicationsOrdered), ...toStringList(p?.pendingTasks)];

  const story = String(p?.summary || canonicalRow?.assessment || "").trim();
  const isolatedRawNotes =
    typeof p?.rawNotes === "string" && p.rawNotes.trim()
      ? p.rawNotes.trim()
      : [bedStr, resolvedAgeSex, complaint, vitalsStr !== "Not documented" ? vitalsStr : "", story]
          .filter(Boolean)
          .join(" — ");

  const handoverCardData: HandoverPatient = {
    patientLabel: {
      name: resolvedName,
      ageSex: resolvedAgeSex,
      bed: bedStr || null,
      erNumber: null,
      admittingConsultant: (canonicalRow?.admittingConsultant || p?.admittingConsultant || null) as any,
      inERSince: extractedMeta.time || null,
      status: isCritical ? "critical" : "unstable",
    },
    presentingComplaint: complaint,
    story,
    pmh: (typeof canonicalRow?.history === "string" && canonicalRow.history) || null,
    diagnosis,
    done: doneList,
    toBeDone: toBeDoneList,
    vitalsNow: vitalsStr !== "Not documented" ? vitalsStr : null,
    criticalAlerts: Array.isArray(p?.criticalAlerts) ? p.criticalAlerts : [],
    bystander: (canonicalRow?.bystander || p?.bystander || null) as any,
    alertRow: vitalsStr !== "Not documented" ? `⚠ ${vitalsStr}` : "⚠ Active ER evaluation",
    ...( {
      extractionStatus: "complete",
      isHeuristicFallback: false,
      differentials: Array.isArray(p?.differentials) ? p.differentials : [],
      outsideHospitalTreatment: [],
      clarifications: [],
      investigationsAwaited: Array.isArray(p?.pendingTasks) ? p.pendingTasks : [],
      timeline: [],
    } as any ),
  };

  const qp: QuickPastePatient = {
    id: candidateId,
    bed: bedStr,
    name: resolvedName,
    ageGender: resolvedAgeSex,
    triage: resolvedTriage,
    vitals: vitalsStr,
    presentingComplaint: complaint,
    rawNotes: isolatedRawNotes || "Pasted clinical notes",
    structuredSBAR: {
      situation: story || diagnosis || complaint,
      background: (typeof canonicalRow?.history === "string" ? canonicalRow.history : "") || "",
      assessment: vitalsStr !== "Not documented" ? vitalsStr : story,
      recommendation: formatSbarRecommendation(doneList, toBeDoneList),
    },
    handoverCardData,
  };

  const builtRow = buildCanonicalQuickPasteRow(qp);
  const tableRow: HandoverTableRow = canonicalRow
    ? {
        ...builtRow,
        ...canonicalRow,
        id: qp.id,
        sourceType: "quickpaste",
        bed: bedStr || canonicalRow.bed || builtRow.bed,
        name: resolvedName,
      }
    : builtRow;

  return { patient: qp, row: tableRow };
}

export function buildMultiPatientHandoverStateUpdates(input: HandoverIntakeInput): HandoverIntakeResult {
  const now = input.now ?? Date.now();
  const resData = input.resData;

  const hasMultiPatients = Array.isArray(resData?.patients) && resData.patients.length > 0;
  const hasSingleData = Boolean(resData?.data || resData?.extracted);

  if (
    input.responseOk === false ||
    !resData ||
    resData.success === false ||
    (resData.requiresClinicianReview === true && !hasMultiPatients && !hasSingleData) ||
    (!hasMultiPatients && !hasSingleData)
  ) {
    return {
      ok: false,
      preserveInput: true,
      errorMessage:
        typeof resData?.error === "string" && resData.error.trim()
          ? resData.error.trim()
          : "Failed to parse handover details.",
      patients: [],
      tableRows: [],
    };
  }

  const skippedNoticePrefix =
    typeof resData.imageSkippedNotice === "string" && resData.imageSkippedNotice.trim()
      ? `⚠ ${resData.imageSkippedNotice.trim()}\n\n`
      : "";

  const patients: QuickPastePatient[] = [];
  const tableRows: HandoverTableRow[] = [];
  const usedIds = new Set<string>();

  if (hasMultiPatients) {
    const canonicalList: Partial<HandoverTableRow>[] = Array.isArray(resData.canonicalRows)
      ? resData.canonicalRows
      : Array.isArray(resData.data?.canonicalRows)
      ? resData.data.canonicalRows
      : [];

    for (let i = 0; i < resData.patients.length; i++) {
      const item = buildQuickPasteItemForMultiPatient(
        resData.patients[i],
        canonicalList[i],
        i,
        now,
        usedIds,
        input.extractedMeta
      );
      patients.push(item.patient);
      tableRows.push(item.row);
    }
  } else {
    const parsed = resData.data || resData.extracted;
    const resolvedName =
      parsed.patientLabel?.name && parsed.patientLabel.name !== "Bed Patient"
        ? parsed.patientLabel.name
        : parsed.name && parsed.name !== "Bed Patient"
        ? parsed.name
        : input.extractedMeta.name;
    const resolvedAgeSex =
      parsed.patientLabel?.ageSex && parsed.patientLabel.ageSex !== "Unknown"
        ? parsed.patientLabel.ageSex
        : parsed.ageGender || input.extractedMeta.ageGender || "Unknown";
    const resolvedTime = parsed.patientLabel?.inERSince || input.extractedMeta.time;
    const resolvedBed = parsed.patientLabel?.bed || input.extractedMeta.bed || null;

    const handoverCardData: HandoverPatient = {
      patientLabel: {
        name: resolvedName,
        ageSex: resolvedAgeSex,
        bed: resolvedBed,
        erNumber: parsed.patientLabel?.erNumber || null,
        admittingConsultant: parsed.patientLabel?.admittingConsultant || null,
        inERSince: resolvedTime,
        status:
          parsed.patientLabel?.status ||
          (parsed.triage && String(parsed.triage || "").includes("P1") ? "critical" : "unstable"),
      },
      presentingComplaint: parsed.presentingComplaint || "Not documented",
      story: parsed.story || parsed.structuredSBAR?.situation || "",
      pmh: parsed.pmh || parsed.structuredSBAR?.background || null,
      diagnosis: parsed.diagnosis || parsed.structuredSBAR?.situation || "",
      done: Array.isArray(parsed.done) ? parsed.done : [],
      toBeDone: Array.isArray(parsed.toBeDone)
        ? parsed.toBeDone
        : parsed.structuredSBAR?.recommendation
        ? [parsed.structuredSBAR.recommendation]
        : [],
      vitalsNow: parsed.vitalsNow || parsed.vitals || null,
      criticalAlerts: Array.isArray(parsed.criticalAlerts) ? parsed.criticalAlerts : [],
      alertBanner: parsed.alertBanner || undefined,
      bystander: parsed.bystander || null,
      alertRow: parsed.alertRow || (parsed.vitals ? `⚠ ${parsed.vitals}` : "⚠ Active ER evaluation"),
      ...( {
        extractionStatus: resData.extractionStatus || parsed.extractionStatus || "complete",
        isHeuristicFallback: Boolean(resData.isHeuristicFallback || parsed.isHeuristicFallback),
        differentials: parsed.differentials || [],
        outsideHospitalTreatment: parsed.outsideHospitalTreatment || [],
        clarifications: parsed.clarifications || [],
        investigationsAwaited: parsed.investigationsAwaited || [],
        timeline: parsed.timeline || [],
      } as any ),
    };

    const newPatient: QuickPastePatient = {
      id: `qp-pat-${now}`,
      bed: resolvedBed || undefined,
      name: resolvedName,
      ageGender: resolvedAgeSex,
      triage:
        parsed.triage ||
        (handoverCardData.patientLabel.status === "critical" ? "P1 (Immediate)" : "P2 (Urgent)"),
      vitals: handoverCardData.vitalsNow || parsed.vitals || "Not documented",
      presentingComplaint:
        handoverCardData.presentingComplaint ||
        (input.userText ? input.userText.substring(0, 150) : "Not documented"),
      rawNotes: parsed.rawNotes || input.userText || "Pasted clinical notes",
      structuredSBAR: parsed.structuredSBAR || {
        situation: handoverCardData.story || "",
        background: handoverCardData.pmh || "",
        assessment: handoverCardData.vitalsNow || "",
        recommendation: formatSbarRecommendation(handoverCardData.done, handoverCardData.toBeDone),
      },
      handoverCardData,
    };

    patients.push(newPatient);
    tableRows.push(buildCanonicalQuickPasteRow(newPatient));
  }

  const patientsSummaryText = patients
    .map(
      (pt) =>
        `${pt.name} (${pt.triage ? String(pt.triage || "P2").split(" ")[0] : "P2"} - ${pt.presentingComplaint || pt.vitals})`
    )
    .join("; ");

  const handoverRecord: HandoverRecord = {
    id: makeHandoverLogIdFallback(now),
    senderName: input.senderName,
    senderEmail: input.senderEmail,
    timestamp: new Date(now).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + " | Today",
    caseCount: patients.length,
    patientsText: patientsSummaryText,
    hospital: input.hospital,
  };

  const botSummaryText =
    patients.length > 1
      ? `${skippedNoticePrefix}I've compiled **${patients.length} patients** with isolated per-patient handover rows (${patients.map((p) => p.bed || p.name).join(", ")}).`
      : `${skippedNoticePrefix}I've analyzed the clinical details using the complete handover pipeline. **${patients[0].name}** (${patients[0].ageGender} · In ER: ${input.extractedMeta.time}) has been added to your handover records!`;

  const successBannerText =
    patients.length > 1
      ? `${patients.length} patients compiled into isolated handover cards!`
      : skippedNoticePrefix
      ? `Patient ${patients[0].name} compiled from clinical text only (image was not processed).`
      : `Patient ${patients[0].name} successfully compiled!`;

  return {
    ok: true,
    preserveInput: false,
    patients,
    tableRows,
    handoverRecord,
    botSummaryText,
    successBannerText,
    skippedNoticePrefix: skippedNoticePrefix || undefined,
  };
}
