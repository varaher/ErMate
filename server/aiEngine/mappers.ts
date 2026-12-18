/**
 * server/aiEngine/mappers.ts
 *
 * AI-19 & AI-20 — Locked Pediatric Routing & Lossless Downstream Contract Mappers.
 *
 * Converts validated Clinical AI Engine outputs into ErMate's exact downstream
 * contracts for Case Sheet, Discharge Summary, Handover (including canonical
 * HandoverTableRow export), and MATE without silently dropping fields, stringifying
 * objects to "[object Object]", misrouting pediatric/adult ages, or weakening guards.
 */

import { cleanExtractionOutput } from "../extractionCleanup.ts";
import { sanitizeSummaryDischargeMeds } from "../dischargeSummary.ts";
import { isPediatricPatient, getPediatricAgeBand } from "../../src/utils/pediatricRanges.ts";
import { formatAge, getAgeStage } from "../../src/utils/ageLabel.ts";
import { matePediatricRoute } from "../../src/mate/mateContracts.ts";
import { sanitizeInterpretation } from "../../src/mate/mateInterpretationSanitizer.ts";
import { validateAndBuildMateTask, type ValidatedMateTaskEnvelope } from "../../src/mate/mateTaskValidator.ts";
import {
  resolveInterpretedPatient,
  type ResolvedPatientResult,
} from "../../src/mate/matePatientDisambiguator.ts";
import {
  appendHeldUpdate,
  isFocusAuthorized,
  isImplicitPatientReference,
  shouldAskWhichPatient,
  WHICH_PATIENT_QUESTION,
  type HeldUpdate,
} from "../../src/mate/mateWriteTargetGate.ts";
import type { MateInterpretation } from "../../src/mate/mateInterpretationTypes.ts";
import type { ClinicalCase } from "../../src/types.ts";
import type { HandoverTableRow } from "../../src/utils/handoverCanonical.ts";
import {
  formatStructuredInvestigationResult,
  investigationLine,
} from "../../src/utils/handoverModel.ts";
import type { ClinicalAiContext } from "./types.ts";

// ─────────────────────────────────────────────────────────────────────────────
// Safe Formatting Helpers (Zero "[object Object]" guarantee)
// ─────────────────────────────────────────────────────────────────────────────

const MED_STATUS_SET = new Set([
  "given",
  "administered",
  "completed",
  "done",
  "ordered",
  "pending",
  "scheduled",
  "held",
  "withheld",
  "cancelled",
  "canceled",
  "stopped",
  "not_given",
  "not given",
  "planned",
  "unknown",
]);

function isInfusionObject(obj: Record<string, any>): boolean {
  return Boolean(
    obj.startTime ||
      obj.startedAt ||
      obj.stopTime ||
      obj.stoppedAt ||
      obj.rate ||
      obj.infusionRate ||
      obj.concentration
  );
}

function isMedicationObject(obj: Record<string, any>): boolean {
  if (obj.drugName || obj.drug) return true;
  if (obj.name && !isInfusionObject(obj)) {
    const statusLower = typeof obj.status === "string" ? obj.status.trim().toLowerCase() : "";
    if (
      obj.dose != null ||
      obj.route != null ||
      obj.frequency != null ||
      obj.timeGiven != null ||
      obj.instruction != null ||
      (statusLower && MED_STATUS_SET.has(statusLower))
    ) {
      return true;
    }
  }
  return false;
}

function isProcedureObject(obj: Record<string, any>): boolean {
  return Boolean(
    obj.performer ||
      obj.performedBy ||
      obj.complication ||
      obj.complications ||
      obj.procedure ||
      obj.site ||
      obj.size ||
      obj.outcome
  );
}

function formatInfusionObject(obj: Record<string, any>): string {
  const name = String(obj.name || obj.drugName || obj.drug || "").trim();
  const doseOrRate = [obj.dose, obj.rate, obj.infusionRate, obj.concentration]
    .filter((x) => x != null && String(x).trim() !== "")
    .map((x) => String(x).trim())
    .join(" ");
  const route = obj.route ? String(obj.route).trim() : "";
  const start = obj.startTime || obj.startedAt ? `start ${String(obj.startTime || obj.startedAt).trim()}` : "";
  const stop = obj.stopTime || obj.stoppedAt ? `stop ${String(obj.stopTime || obj.stoppedAt).trim()}` : "";
  const timeWindow = [start, stop].filter(Boolean).join(", ");
  const status = obj.status ? `[${String(obj.status).trim()}]` : "";
  const parts = [
    name ? `Infusion: ${name}` : "Infusion",
    doseOrRate || null,
    route || null,
    timeWindow ? `(${timeWindow})` : null,
    status || null,
  ].filter(Boolean);
  return parts.join(" ").trim();
}

function formatMedicationObject(
  obj: Record<string, any>,
  opts?: { omitStatusTag?: boolean }
): string {
  const name = String(obj.drugName || obj.drug || obj.name || "").trim();
  const statusRaw = typeof obj.status === "string" ? obj.status.trim() : "";
  const statusLower = statusRaw.toLowerCase();
  const showStatus =
    !opts?.omitStatusTag &&
    statusRaw &&
    !["given", "administered", "completed", "done"].includes(statusLower);
  const timeVal = obj.timeGiven || obj.time || obj.timestamp;
  const parts = [
    name,
    obj.dose != null ? String(obj.dose).trim() : "",
    obj.route != null ? String(obj.route).trim() : "",
    obj.frequency != null ? String(obj.frequency).trim() : "",
    obj.instruction != null ? String(obj.instruction).trim() : "",
    showStatus ? `[${statusRaw}]` : "",
    timeVal ? `(${String(timeVal).trim()})` : "",
  ].filter(Boolean);
  return parts.join(" ");
}

function formatProcedureObject(obj: Record<string, any>): string {
  const name = String(obj.name || obj.procedure || obj.description || "").trim();
  const metaParts: string[] = [];
  const timeVal = obj.time || obj.timestamp;
  if (timeVal) metaParts.push(String(timeVal).trim());
  const performer = obj.performer || obj.performedBy;
  if (performer) metaParts.push(`by ${String(performer).trim()}`);
  if (obj.site) metaParts.push(`site: ${String(obj.site).trim()}`);
  if (obj.size) metaParts.push(`size: ${String(obj.size).trim()}`);
  if (obj.status) metaParts.push(String(obj.status).trim());
  if (obj.outcome) metaParts.push(`outcome: ${String(obj.outcome).trim()}`);
  const meta = metaParts.length > 0 ? ` (${metaParts.join(", ")})` : "";
  const compRaw = obj.complications ?? obj.complication;
  const compStr = Array.isArray(compRaw)
    ? compRaw.map(formatClinicalItemSafe).filter(Boolean).join(", ")
    : compRaw != null
    ? String(compRaw).trim()
    : "";
  const comp = compStr ? ` — complications: ${compStr}` : "";
  return `${name}${meta}${comp}`.trim();
}

function formatInvestigationObject(obj: Record<string, any>): string {
  const name = String(obj.name || obj.test || obj.testName || "").trim();
  if (!name) return "";
  const rawVal = obj.value != null && String(obj.value).trim() !== "" ? String(obj.value).trim() : "";
  const rawRes = obj.result != null && String(obj.result).trim() !== "" ? String(obj.result).trim() : "";
  const primaryVal = rawVal || rawRes;
  const time = String(obj.timestamp || obj.resultTime || obj.orderTime || obj.time || "").trim();

  if (primaryVal) {
    const structured = formatStructuredInvestigationResult({
      name,
      value: primaryVal,
      unit: obj.unit != null ? String(obj.unit).trim() : undefined,
      referenceRange: obj.referenceRange != null ? String(obj.referenceRange).trim() : undefined,
      flag: obj.flag != null ? String(obj.flag).trim() : undefined,
      isAbnormal: typeof obj.isAbnormal === "boolean" ? obj.isAbnormal : undefined,
      timestamp: time || undefined,
    });
    if (structured) {
      if (rawVal && rawRes && rawRes.toLowerCase() !== rawVal.toLowerCase()) {
        return `${structured} — ${rawRes}`;
      }
      return structured;
    }
  }

  const invLine = investigationLine({
    name,
    result: rawRes || undefined,
    value: rawVal || undefined,
    status: obj.status != null ? String(obj.status).trim() : undefined,
    orderTime: obj.orderTime != null ? String(obj.orderTime).trim() : obj.time != null ? String(obj.time).trim() : undefined,
    resultTime: obj.resultTime != null ? String(obj.resultTime).trim() : obj.timestamp != null ? String(obj.timestamp).trim() : undefined,
    isAbnormal: typeof obj.isAbnormal === "boolean" ? obj.isAbnormal : undefined,
  });
  return invLine ? invLine.text : name;
}

export function formatClinicalItemSafe(item: unknown): string {
  if (item == null) return "";
  if (typeof item === "string") return item.trim();
  if (typeof item === "number" || typeof item === "boolean") return String(item);
  if (Array.isArray(item)) {
    return item.map(formatClinicalItemSafe).filter(Boolean).join("; ");
  }
  if (typeof item === "object") {
    const obj = item as Record<string, any>;
    // 1. Infusion object (start/stop/rate/concentration)
    if (isInfusionObject(obj)) {
      return formatInfusionObject(obj);
    }
    // 2. Medication object (supports both `drugName`/`drug` AND schema alias `name`)
    if (isMedicationObject(obj)) {
      return formatMedicationObject(obj);
    }
    // 3. Procedure object (performer/complication/complications/site/size)
    if (isProcedureObject(obj)) {
      return formatProcedureObject(obj);
    }
    // 4. Lab / Investigation / Imaging object (reuses handoverModel formatters)
    if (obj.name || obj.test || obj.testName) {
      return formatInvestigationObject(obj);
    }
    // 5. Event / Task object
    if (obj.description || obj.task || obj.text || obj.summary) {
      const main = String(obj.description || obj.task || obj.text || obj.summary).trim();
      const time = obj.time || obj.timestamp ? ` (${String(obj.time || obj.timestamp).trim()})` : "";
      return `${main}${time}`.trim();
    }
    // 6. Generic key:value object (never "[object Object]")
    const entries = Object.entries(obj)
      .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== "")
      .map(([k, v]) => `${k}: ${formatClinicalItemSafe(v)}`);
    return entries.join(", ");
  }
  return "";
}

function formatVitalsObjectToLine(vitals: Record<string, any> | string | null | undefined): string {
  if (!vitals) return "";
  if (typeof vitals === "string") return vitals.trim();
  if (typeof vitals !== "object") return "";
  const parts: string[] = [];
  if (vitals.hr != null && String(vitals.hr).trim() !== "") parts.push(`HR ${vitals.hr}`);
  if (vitals.bp != null && String(vitals.bp).trim() !== "") parts.push(`BP ${vitals.bp}`);
  if (vitals.rr != null && String(vitals.rr).trim() !== "") parts.push(`RR ${vitals.rr}`);
  if (vitals.spo2 != null && String(vitals.spo2).trim() !== "") {
    const sp = String(vitals.spo2).trim();
    parts.push(sp.endsWith("%") ? `SpO2 ${sp}` : `SpO2 ${sp}%`);
  }
  if (vitals.temp != null && String(vitals.temp).trim() !== "") parts.push(`Temp ${vitals.temp}`);
  if (vitals.grbs != null && String(vitals.grbs).trim() !== "") parts.push(`GRBS ${vitals.grbs}`);
  if (vitals.gcs != null && String(vitals.gcs).trim() !== "") parts.push(`GCS ${vitals.gcs}`);
  const painVal = vitals.painScore ?? vitals.pain;
  if (painVal != null && String(painVal).trim() !== "") {
    const ps = String(painVal).trim();
    parts.push(ps.includes("/") ? `Pain ${ps}` : `Pain ${ps}/10`);
  }
  if (vitals.crt != null && String(vitals.crt).trim() !== "") parts.push(`CRT ${vitals.crt}`);
  if (vitals.avpu != null && String(vitals.avpu).trim() !== "") parts.push(`AVPU ${vitals.avpu}`);
  if (vitals.pupils != null && String(vitals.pupils).trim() !== "") parts.push(`Pupils ${vitals.pupils}`);
  if (vitals.o2Delivery) parts.push(`O2 ${vitals.o2Delivery}`);
  const time = vitals.timestamp || vitals.time;
  const line = parts.join(", ");
  if (!line) return formatClinicalItemSafe(vitals);
  return time ? `${line} (${time})` : line;
}

function normalizeStringOrArrayToMixedList(v: unknown): Array<string | Record<string, any>> {
  if (Array.isArray(v)) {
    return v
      .map((item) => {
        if (item == null) return null;
        if (typeof item === "object") return structuredClone(item);
        const s = String(item).trim();
        return s || null;
      })
      .filter((x): x is string | Record<string, any> => x !== null);
  }
  if (typeof v === "string" && v.trim()) {
    return v
      .split(/\s*;\s*|\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (v && typeof v === "object") {
    return [structuredClone(v as Record<string, any>)];
  }
  return [];
}

function normalizeStringOrArrayToStrings(v: unknown): string[] {
  if (Array.isArray(v)) {
    return v.map(formatClinicalItemSafe).filter(Boolean);
  }
  if (typeof v === "string" && v.trim()) {
    return v
      .split(/\s*;\s*|\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (v && typeof v === "object") {
    const formatted = formatClinicalItemSafe(v);
    return formatted ? [formatted] : [];
  }
  return [];
}

// ─────────────────────────────────────────────────────────────────────────────
// AI-19: Locked Pediatric Routing (0-16 inclusive = Pediatric, 17+ = Adult, Unknown = Unknown)
// ─────────────────────────────────────────────────────────────────────────────

export interface PediatricRoutingSafety {
  isPediatric: boolean | null;
  routing: "pediatric" | "adult" | "unknown";
  ageYearsNormalized: number | null;
  ageStage: string;
  ageBand: string | null;
  ageLabel: string;
  weightDocumented: boolean;
  requiresAgeConfirmation: boolean;
  ageConfirmationReason?: string;
  demographicConflict: boolean;
  conflictReason?: string;
}

function normalizeAgeComponentsToYears(params: {
  age?: number | null;
  ageUnit?: string | null;
  ageMonths?: number | null;
  ageDays?: number | null;
}): {
  yearsFloat: number | null;
  ageYearsInt: number | null;
  ageMonthsNorm: number | null;
  ageDaysNorm: number | null;
} {
  const { age, ageUnit, ageMonths, ageDays } = params;

  // Explicit days/months fields alongside years
  if (
    typeof age === "number" &&
    Number.isFinite(age) &&
    age >= 0 &&
    (!ageUnit || /^(?:y|yr|yrs|year|years)$/i.test(ageUnit))
  ) {
    const extraM = typeof ageMonths === "number" && Number.isFinite(ageMonths) && ageMonths >= 0 ? ageMonths : 0;
    const extraD = typeof ageDays === "number" && Number.isFinite(ageDays) && ageDays >= 0 ? ageDays : 0;
    const yearsFloat = age + extraM / 12 + extraD / 365.25;
    return {
      yearsFloat,
      ageYearsInt: Math.floor(yearsFloat),
      ageMonthsNorm: extraM || null,
      ageDaysNorm: extraD || null,
    };
  }

  if (typeof age === "number" && Number.isFinite(age) && age >= 0 && ageUnit) {
    const u = ageUnit.trim().toLowerCase();
    if (/^(?:d|day|days)$/.test(u)) {
      const yearsFloat = age / 365.25;
      return {
        yearsFloat,
        ageYearsInt: Math.floor(yearsFloat),
        ageMonthsNorm: null,
        ageDaysNorm: age,
      };
    }
    if (/^(?:w|wk|wks|week|weeks)$/.test(u)) {
      const days = age * 7;
      const yearsFloat = days / 365.25;
      return {
        yearsFloat,
        ageYearsInt: Math.floor(yearsFloat),
        ageMonthsNorm: null,
        ageDaysNorm: days,
      };
    }
    if (/^(?:m|mo|mos|month|months)$/.test(u)) {
      const yearsFloat = age / 12;
      return {
        yearsFloat,
        ageYearsInt: Math.floor(yearsFloat),
        ageMonthsNorm: age,
        ageDaysNorm: null,
      };
    }
    // Fallback years
    return {
      yearsFloat: age,
      ageYearsInt: Math.floor(age),
      ageMonthsNorm: null,
      ageDaysNorm: null,
    };
  }

  // Only months or days provided without age
  if (typeof ageMonths === "number" && Number.isFinite(ageMonths) && ageMonths >= 0) {
    const yearsFloat = ageMonths / 12;
    return {
      yearsFloat,
      ageYearsInt: Math.floor(yearsFloat),
      ageMonthsNorm: ageMonths,
      ageDaysNorm: null,
    };
  }
  if (typeof ageDays === "number" && Number.isFinite(ageDays) && ageDays >= 0) {
    const yearsFloat = ageDays / 365.25;
    return {
      yearsFloat,
      ageYearsInt: Math.floor(yearsFloat),
      ageMonthsNorm: null,
      ageDaysNorm: ageDays,
    };
  }

  return { yearsFloat: null, ageYearsInt: null, ageMonthsNorm: null, ageDaysNorm: null };
}

/**
 * Reuses ErMate's locked pediatric routing rules:
 * - isPediatricPatient / matePediatricRoute: 0-16 inclusive -> Pediatric, 17+ -> Adult.
 * - Unknown age remains unknown (isPediatric: null) with age-confirmation required.
 * - Normalized units: 216 months = 18y = Adult; 192 months = 16y = Pediatric; 204 months = 17y = Adult.
 * - Established demographics ALWAYS take precedence over conflicting AI age or context.isPediatric boolean.
 */
export function resolveLockedPediatricRouting(
  aiDemo: { age?: number | null; ageUnit?: string | null; weightKg?: number | null },
  context?: ClinicalAiContext
): PediatricRoutingSafety {
  const ed = context?.establishedDemographics;
  const hasEstablishedAge =
    (typeof ed?.age === "number" && Number.isFinite(ed.age)) ||
    (typeof ed?.ageMonths === "number" && Number.isFinite(ed.ageMonths)) ||
    (typeof ed?.ageDays === "number" && Number.isFinite(ed.ageDays)) ||
    (typeof context?.patientAgeYears === "number" && Number.isFinite(context.patientAgeYears)) ||
    (typeof context?.patientAgeMonths === "number" && Number.isFinite(context.patientAgeMonths)) ||
    (typeof context?.patientAgeDays === "number" && Number.isFinite(context.patientAgeDays));

  const establishedNorm = hasEstablishedAge
    ? normalizeAgeComponentsToYears({
        age: typeof ed?.age === "number" ? ed.age : context?.patientAgeYears,
        ageUnit: ed?.ageUnit ?? context?.patientAgeUnit ?? "years",
        ageMonths: typeof ed?.ageMonths === "number" ? ed.ageMonths : context?.patientAgeMonths,
        ageDays: typeof ed?.ageDays === "number" ? ed.ageDays : context?.patientAgeDays,
      })
    : { yearsFloat: null, ageYearsInt: null, ageMonthsNorm: null, ageDaysNorm: null };

  const aiNorm = normalizeAgeComponentsToYears({
    age: aiDemo.age,
    ageUnit: aiDemo.ageUnit,
  });

  const weightDocumented =
    (typeof aiDemo.weightKg === "number" && Number.isFinite(aiDemo.weightKg) && aiDemo.weightKg > 0) ||
    (typeof ed?.weightKg === "number" && Number.isFinite(ed.weightKg) && ed.weightKg > 0);

  // Determine authoritative normalized age (established demographics ALWAYS win over AI)
  const authoritative = hasEstablishedAge ? establishedNorm : aiNorm;

  // Unknown age -> remains unknown with ErMate's established age-confirmation workflow
  if (authoritative.yearsFloat === null || authoritative.ageYearsInt === null) {
    const mateRoute = matePediatricRoute(null);
    return {
      isPediatric: null,
      routing: "unknown",
      ageYearsNormalized: null,
      ageStage: getAgeStage(null).stage,
      ageBand: null,
      ageLabel: formatAge(null),
      weightDocumented,
      requiresAgeConfirmation: true,
      ageConfirmationReason: mateRoute.reason,
      demographicConflict: false,
    };
  }

  // Exact locked cutoff via ErMate's established utilities (0-16 inclusive = Pediatric, 17+ = Adult)
  const authIsPed = isPediatricPatient(authoritative.ageYearsInt);
  const mateRoute = matePediatricRoute(authoritative.ageYearsInt);
  const routing: "pediatric" | "adult" = authIsPed ? "pediatric" : "adult";

  // Detect any demographic conflicts (AI age vs established age, or context.isPediatric flag vs established age)
  const conflictReasons: string[] = [];
  if (hasEstablishedAge && aiNorm.ageYearsInt !== null) {
    const aiIsPed = isPediatricPatient(aiNorm.ageYearsInt);
    if (aiIsPed !== authIsPed || Math.abs((aiNorm.yearsFloat ?? 0) - authoritative.yearsFloat) >= 1) {
      conflictReasons.push(
        `AI extracted age (${aiDemo.age} ${aiDemo.ageUnit || "years"}) conflicts with established patient age (${authoritative.ageYearsInt}y, ${routing}).`
      );
    }
  }
  if (typeof context?.isPediatric === "boolean" && context.isPediatric !== authIsPed) {
    conflictReasons.push(
      `Context flag isPediatric=${context.isPediatric} conflicts with authoritative ${routing} age (${authoritative.ageYearsInt}y).`
    );
  }

  const demographicConflict = conflictReasons.length > 0;
  const ageBandObj = authIsPed
    ? getPediatricAgeBand(
        authoritative.ageYearsInt,
        authoritative.ageMonthsNorm ?? undefined,
        authoritative.ageDaysNorm ?? undefined
      )
    : null;

  return {
    isPediatric: authIsPed,
    routing,
    ageYearsNormalized: Math.round(authoritative.yearsFloat * 100) / 100,
    ageStage: getAgeStage(
      authoritative.ageYearsInt,
      authoritative.ageMonthsNorm,
      authoritative.ageDaysNorm
    ).stage,
    ageBand: ageBandObj ? ageBandObj.label : null,
    ageLabel: formatAge(
      authoritative.ageYearsInt,
      authoritative.ageMonthsNorm,
      authoritative.ageDaysNorm
    ),
    weightDocumented,
    requiresAgeConfirmation: demographicConflict || mateRoute.isPediatric !== authIsPed,
    ageConfirmationReason: demographicConflict ? conflictReasons.join(" ") : undefined,
    demographicConflict,
    conflictReason: demographicConflict ? conflictReasons.join(" ") : undefined,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// AI-20a: Case Sheet Lossless Contract Mapper
// ─────────────────────────────────────────────────────────────────────────────

export interface CaseSheetDownstreamContract {
  demographics: {
    age: number | null;
    ageUnit: string | null;
    sex: string | null;
    weightKg: number | null;
  };
  chiefComplaint: string | null;
  presentingComplaint: string | null;
  hpi: string | null;
  symptoms: string[];
  events: Array<{ time: string | null; description: string }>;
  vitals: Record<string, any>;
  vitalsHistory: Array<Record<string, any>>;
  primarySurvey: Record<string, any>;
  secondarySurvey: Record<string, any>;
  allergies: string | null;
  pastHistory: string | string[] | null;
  sampleHistory: Record<string, any> | null;
  drugs: Array<string | Record<string, any>>;
  orderedMedications: Array<string | Record<string, any>>;
  infusions: Array<string | Record<string, any>>;
  labs: Array<string | Record<string, any>>;
  pendingInvestigations: Array<string | Record<string, any>>;
  imaging: Array<string | Record<string, any>>;
  procedures: Array<string | Record<string, any>>;
  diagnosis: string | null;
  provisionalDiagnosis: string | null;
  differentials: string[];
  plan: string[];
  disposition: string | null;
  pediatricSafety: PediatricRoutingSafety;
}

export function mapCaseSheetOutputToExtractionContract(
  validatedData: Record<string, any>,
  context?: ClinicalAiContext
): CaseSheetDownstreamContract {
  const src: Record<string, any> = validatedData && typeof validatedData === "object" ? validatedData : {};
  const cleanedEntities = cleanExtractionOutput({
    symptoms: Array.isArray(src.symptoms) ? src.symptoms.map(formatClinicalItemSafe).filter(Boolean) : [],
    events: Array.isArray(src.events) ? src.events : [],
    drugs: Array.isArray(src.drugs) ? src.drugs.filter((d: any) => typeof d === "string") : [],
    plan: Array.isArray(src.plan) ? src.plan.map(formatClinicalItemSafe).filter(Boolean) : [],
    labs: [],
  });

  // Preserve structured drug objects (dose/route/status/time) losslessly alongside cleaned string entries
  const cleanedStringDrugs = [...cleanedEntities.drugs];
  const structuredDrugs: Array<string | Record<string, any>> = Array.isArray(src.drugs)
    ? src.drugs
        .map((d: any) =>
          typeof d === "object" && d !== null ? structuredClone(d) : cleanedStringDrugs.shift() || formatClinicalItemSafe(d)
        )
        .filter(Boolean)
    : [];

  const demo = src.demographics && typeof src.demographics === "object" ? src.demographics : {};
  const ageVal =
    typeof demo.age === "number" && Number.isFinite(demo.age)
      ? demo.age
      : typeof src.age === "number" && Number.isFinite(src.age)
      ? src.age
      : null;
  const ageUnit =
    typeof demo.ageUnit === "string"
      ? demo.ageUnit
      : typeof src.ageUnit === "string"
      ? src.ageUnit
      : null;
  const weightKg =
    typeof demo.weightKg === "number" && Number.isFinite(demo.weightKg)
      ? demo.weightKg
      : typeof src.weightKg === "number" && Number.isFinite(src.weightKg)
      ? src.weightKg
      : null;
  const sexVal =
    typeof demo.sex === "string"
      ? demo.sex
      : typeof src.sex === "string"
      ? src.sex
      : null;

  const pediatricSafety = resolveLockedPediatricRouting({ age: ageVal, ageUnit, weightKg }, context);

  const chiefComplaint =
    typeof src.chiefComplaint === "string" && src.chiefComplaint.trim()
      ? src.chiefComplaint.trim()
      : typeof src.presentingComplaint === "string" && src.presentingComplaint.trim()
      ? src.presentingComplaint.trim()
      : null;

  const provisionalDiagnosis =
    typeof src.provisionalDiagnosis === "string" && src.provisionalDiagnosis.trim()
      ? src.provisionalDiagnosis.trim()
      : typeof src.diagnosis === "string" && src.diagnosis.trim()
      ? src.diagnosis.trim()
      : null;

  const diagnosis =
    typeof src.diagnosis === "string" && src.diagnosis.trim()
      ? src.diagnosis.trim()
      : provisionalDiagnosis;

  return {
    demographics: {
      age: ageVal,
      ageUnit,
      sex: sexVal,
      weightKg,
    },
    chiefComplaint,
    presentingComplaint: chiefComplaint,
    hpi: typeof src.hpi === "string" && src.hpi.trim() ? src.hpi.trim() : null,
    symptoms: cleanedEntities.symptoms,
    events: cleanedEntities.events,
    vitals: src.vitals && typeof src.vitals === "object" ? structuredClone(src.vitals) : {},
    vitalsHistory: Array.isArray(src.vitalsHistory)
      ? src.vitalsHistory.filter((v: any) => v && typeof v === "object").map((v: any) => structuredClone(v))
      : [],
    primarySurvey: src.primarySurvey && typeof src.primarySurvey === "object" ? structuredClone(src.primarySurvey) : {},
    secondarySurvey: src.secondarySurvey && typeof src.secondarySurvey === "object" ? structuredClone(src.secondarySurvey) : {},
    allergies: typeof src.allergies === "string" ? src.allergies : null,
    pastHistory:
      typeof src.pastHistory === "string"
        ? src.pastHistory
        : Array.isArray(src.pastHistory)
        ? src.pastHistory.map(formatClinicalItemSafe).filter(Boolean)
        : null,
    sampleHistory: src.sampleHistory && typeof src.sampleHistory === "object" ? structuredClone(src.sampleHistory) : null,
    drugs: structuredDrugs,
    orderedMedications: normalizeStringOrArrayToMixedList(src.orderedMedications),
    infusions: normalizeStringOrArrayToMixedList(src.infusions),
    labs: normalizeStringOrArrayToMixedList(src.labs),
    pendingInvestigations: normalizeStringOrArrayToMixedList(src.pendingInvestigations),
    imaging: normalizeStringOrArrayToMixedList(src.imaging),
    procedures: normalizeStringOrArrayToMixedList(src.procedures),
    diagnosis,
    provisionalDiagnosis,
    differentials: normalizeStringOrArrayToStrings(src.differentials),
    plan: cleanedEntities.plan,
    disposition: typeof src.disposition === "string" && src.disposition.trim() ? src.disposition.trim() : null,
    pediatricSafety,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// AI-20b: Discharge Summary Lossless Contract Mapper
// ─────────────────────────────────────────────────────────────────────────────

export interface DischargeDownstreamContract {
  age: number | null;
  ageUnit: string | null;
  gender: string | null;
  hpi: string | null;
  presentingComplaints: string | string[];
  allergies: string | null;
  pastHistory: string | string[] | null;
  familyGynaeHistory: string | null;
  lmp: string | null;
  generalAndSystemicExam: string | null;
  primarySurvey: Record<string, any> | null;
  vitalsOnArrival: Record<string, any> | null;
  vitalsAtDischarge: Record<string, any> | null;
  investigations: Record<string, any> | Array<string | Record<string, any>> | string | null;
  investigationsSummary: string | null;
  treatmentSummary: string | null;
  treatmentGiven: Array<string | Record<string, any>>;
  courseInHospital: string;
  conditionAtDischarge: string | null;
  diagnosisAtDischarge: string[];
  dischargeMedications: string[] | null;
  disposition: string;
  followUpAdvice: string | null;
  returnPrecautions: string | null;
  pediatricSafety?: PediatricRoutingSafety;
}

export function mapDischargeOutputToContract(
  validatedData: Record<string, any>,
  scrubbedSource: string,
  context?: ClinicalAiContext
): DischargeDownstreamContract {
  const combinedSource = [
    scrubbedSource,
    context?.sourceMetadata?.progressNotes || "",
    context?.sourceMetadata?.dischargeInfo?.dischargeMedications
      ? `Discharge Medications:\n${context.sourceMetadata.dischargeInfo.dischargeMedications}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");

  const copy = structuredClone(validatedData || {});
  const sanitized = sanitizeSummaryDischargeMeds(copy, combinedSource) || copy;

  const presentingComplaints = Array.isArray(sanitized.presentingComplaints)
    ? sanitized.presentingComplaints.map(formatClinicalItemSafe).filter(Boolean)
    : formatClinicalItemSafe(sanitized.presentingComplaints);

  const investigations =
    sanitized.investigations && typeof sanitized.investigations === "object"
      ? structuredClone(sanitized.investigations)
      : typeof sanitized.investigations === "string" && sanitized.investigations.trim()
      ? sanitized.investigations.trim()
      : null;

  const rawAge = typeof sanitized.age === "number" && Number.isFinite(sanitized.age) ? sanitized.age : null;
  const rawAgeUnit =
    typeof sanitized.ageUnit === "string" && sanitized.ageUnit.trim()
      ? sanitized.ageUnit.trim()
      : typeof context?.establishedDemographics?.ageUnit === "string" && context.establishedDemographics.ageUnit.trim()
      ? context.establishedDemographics.ageUnit.trim()
      : typeof context?.patientAgeUnit === "string" && context.patientAgeUnit.trim()
      ? context.patientAgeUnit.trim()
      : null;
  const weightFromCtx =
    typeof context?.establishedDemographics?.weightKg === "number" && Number.isFinite(context.establishedDemographics.weightKg)
      ? context.establishedDemographics.weightKg
      : null;
  const pediatricSafety = resolveLockedPediatricRouting(
    { age: rawAge, ageUnit: rawAgeUnit, weightKg: weightFromCtx },
    context
  );

  return {
    age: rawAge,
    ageUnit: rawAgeUnit,
    gender: typeof sanitized.gender === "string" && sanitized.gender.trim() ? sanitized.gender.trim() : null,
    hpi: typeof sanitized.hpi === "string" && sanitized.hpi.trim() ? sanitized.hpi.trim() : null,
    presentingComplaints,
    allergies: typeof sanitized.allergies === "string" && sanitized.allergies.trim() ? sanitized.allergies.trim() : null,
    pastHistory:
      typeof sanitized.pastHistory === "string" && sanitized.pastHistory.trim()
        ? sanitized.pastHistory.trim()
        : Array.isArray(sanitized.pastHistory)
        ? sanitized.pastHistory.map(formatClinicalItemSafe).filter(Boolean)
        : null,
    familyGynaeHistory:
      typeof sanitized.familyGynaeHistory === "string" && sanitized.familyGynaeHistory.trim()
        ? sanitized.familyGynaeHistory.trim()
        : null,
    lmp: typeof sanitized.lmp === "string" && sanitized.lmp.trim() ? sanitized.lmp.trim() : null,
    generalAndSystemicExam:
      typeof sanitized.generalAndSystemicExam === "string" && sanitized.generalAndSystemicExam.trim()
        ? sanitized.generalAndSystemicExam.trim()
        : null,
    primarySurvey:
      sanitized.primarySurvey && typeof sanitized.primarySurvey === "object"
        ? structuredClone(sanitized.primarySurvey)
        : null,
    vitalsOnArrival:
      sanitized.vitalsOnArrival && typeof sanitized.vitalsOnArrival === "object"
        ? structuredClone(sanitized.vitalsOnArrival)
        : null,
    vitalsAtDischarge:
      sanitized.vitalsAtDischarge && typeof sanitized.vitalsAtDischarge === "object"
        ? structuredClone(sanitized.vitalsAtDischarge)
        : null,
    investigations,
    investigationsSummary:
      typeof sanitized.investigationsSummary === "string" && sanitized.investigationsSummary.trim()
        ? sanitized.investigationsSummary.trim()
        : null,
    treatmentSummary:
      typeof sanitized.treatmentSummary === "string" && sanitized.treatmentSummary.trim()
        ? sanitized.treatmentSummary.trim()
        : null,
    treatmentGiven: normalizeStringOrArrayToMixedList(sanitized.treatmentGiven),
    courseInHospital: formatClinicalItemSafe(sanitized.courseInHospital),
    conditionAtDischarge:
      typeof sanitized.conditionAtDischarge === "string" && sanitized.conditionAtDischarge.trim()
        ? sanitized.conditionAtDischarge.trim()
        : null,
    diagnosisAtDischarge: normalizeStringOrArrayToStrings(sanitized.diagnosisAtDischarge),
    dischargeMedications: Array.isArray(sanitized.dischargeMedications)
      ? sanitized.dischargeMedications.map(formatClinicalItemSafe).filter(Boolean)
      : null,
    disposition: formatClinicalItemSafe(sanitized.disposition),
    followUpAdvice:
      typeof sanitized.followUpAdvice === "string" && sanitized.followUpAdvice.trim()
        ? sanitized.followUpAdvice.trim()
        : null,
    returnPrecautions:
      typeof sanitized.returnPrecautions === "string" && sanitized.returnPrecautions.trim()
        ? sanitized.returnPrecautions.trim()
        : null,
    pediatricSafety,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// AI-20c: Handover Lossless Contract + Canonical HandoverTableRow Export Mapper
// ─────────────────────────────────────────────────────────────────────────────

export interface HandoverDownstreamPatientContract {
  id: string | null;
  sourceCaseId: string | null;
  sourceRevision: string | null;
  bedNo: string | null;
  ageSex: string | null;
  weightKg: number | null;
  triage: string | null;
  presentingComplaint: string | null;
  provisionalDiagnosis: string | null;
  differentials: string[];
  abcde: Record<string, any> | string | null;
  secondaryAssessment: Record<string, any> | string | null;
  vitals: Record<string, any> | string | null;
  arrivalVitals: Record<string, any> | string | null;
  vitalsHistory: Array<Record<string, any>>;
  o2Delivery: string | null;
  allergies: string | null;
  investigations: Array<string | Record<string, any>>;
  investigationsSent: Array<string | Record<string, any>>;
  treatmentGiven: Array<string | Record<string, any>>;
  medicationsOrdered: Array<string | Record<string, any>>;
  procedures: Array<string | Record<string, any>>;
  infusions: Array<string | Record<string, any>>;
  pendingTasks: string[];
  progressNotes: string | null;
  bystander: string | null;
  disposition: string | null;
  summary: string | null;
  treatingPhysician?: string | null;
  admittingConsultant?: string | null;
  reviewingConsultant?: string | null;
  reviewWarning?: string | null;
  lastReviewedAt?: string | null;
  clinicianEditedFields?: string[];
}

export interface HandoverDownstreamContract {
  patients: HandoverDownstreamPatientContract[];
  canonicalRows: HandoverTableRow[];
}

function toCanonicalHandoverTableRow(p: HandoverDownstreamPatientContract, index: number): HandoverTableRow {
  const rowId = p.id || p.sourceCaseId || `ho-ai-${index + 1}`;
  const vitalsLine =
    typeof p.vitals === "string" ? p.vitals : p.vitals ? formatVitalsObjectToLine(p.vitals) : "";
  const arrivalVitalsLine =
    typeof p.arrivalVitals === "string"
      ? p.arrivalVitals
      : p.arrivalVitals
      ? formatVitalsObjectToLine(p.arrivalVitals)
      : "";
  const historyLines = p.vitalsHistory
    .map((vh) => formatVitalsObjectToLine(vh))
    .filter(Boolean);
  const resolvedVitals = vitalsLine || (historyLines.length === 1 ? historyLines[0] : "");
  const resolvedVitalsTrend =
    historyLines.length > 1
      ? historyLines.join(" -> ")
      : historyLines.length === 1 && historyLines[0] !== resolvedVitals
      ? historyLines[0]
      : undefined;

  const abcdeLine =
    typeof p.abcde === "string" ? p.abcde : p.abcde ? formatClinicalItemSafe(p.abcde) : "";
  const secondaryLine =
    typeof p.secondaryAssessment === "string"
      ? p.secondaryAssessment
      : p.secondaryAssessment
      ? formatClinicalItemSafe(p.secondaryAssessment)
      : "";
  const invLine = p.investigations
    .map((inv) =>
      inv && typeof inv === "object" ? formatInvestigationObject(inv as Record<string, any>) : formatClinicalItemSafe(inv)
    )
    .filter(Boolean)
    .join("; ");
  const sentLine = p.investigationsSent
    .map((inv) =>
      inv && typeof inv === "object" ? formatInvestigationObject(inv as Record<string, any>) : formatClinicalItemSafe(inv)
    )
    .filter(Boolean)
    .join("; ");

  const doneParts: string[] = [];
  const pendingParts: string[] = [...p.pendingTasks];

  const routeMedItem = (m: string | Record<string, any>, defaultBucket: "done" | "pending") => {
    if (typeof m === "string") {
      const s = m.trim();
      if (!s) return;
      if (defaultBucket === "pending") {
        pendingParts.push(/^(?:ordered|planned|pending|scheduled)\s*:/i.test(s) ? s : `Ordered: ${s}`);
      } else {
        doneParts.push(s);
      }
      return;
    }
    if (!m || typeof m !== "object") return;
    const statusLower = typeof m.status === "string" ? m.status.trim().toLowerCase() : "";
    if (["ordered", "pending", "scheduled"].includes(statusLower)) {
      const text = formatMedicationObject(m, { omitStatusTag: true });
      if (text) pendingParts.push(`Ordered: ${text}`);
      return;
    }
    if (statusLower === "planned") {
      const text = formatMedicationObject(m, { omitStatusTag: true });
      if (text) pendingParts.push(`Planned: ${text}`);
      return;
    }
    if (["held", "withheld", "cancelled", "canceled", "stopped", "not_given", "not given"].includes(statusLower)) {
      const text = formatMedicationObject(m);
      if (text) doneParts.push(text);
      return;
    }
    if (defaultBucket === "pending") {
      const text = formatMedicationObject(m, { omitStatusTag: true });
      if (text) pendingParts.push(`Ordered: ${text}`);
    } else {
      const text = formatMedicationObject(m);
      if (text) doneParts.push(text);
    }
  };

  for (const m of p.treatmentGiven) routeMedItem(m, "done");
  for (const m of p.medicationsOrdered) routeMedItem(m, "pending");

  for (const proc of p.procedures) {
    const formatted =
      proc && typeof proc === "object" ? formatProcedureObject(proc as Record<string, any>) : formatClinicalItemSafe(proc);
    if (formatted) doneParts.push(formatted);
  }

  for (const inf of p.infusions) {
    const formatted =
      inf && typeof inf === "object" ? formatInfusionObject(inf as Record<string, any>) : formatClinicalItemSafe(inf);
    if (formatted) doneParts.push(formatted);
  }

  const assessmentParts = [p.provisionalDiagnosis, p.summary, abcdeLine, invLine].filter(Boolean);

  return {
    id: rowId,
    sourceCaseId: p.sourceCaseId || p.id || undefined,
    sourceRevision: p.sourceRevision || undefined,
    sourceType: "quickpaste",
    bed: p.bedNo || "",
    name: "",
    ageGender: p.ageSex || "",
    weight: p.weightKg != null ? `${p.weightKg} kg` : undefined,
    triage: p.triage || undefined,
    complaints: p.presentingComplaint || "",
    history: "",
    assessment: assessmentParts.join(". "),
    diagnosis: p.provisionalDiagnosis || undefined,
    differentials: p.differentials.length > 0 ? p.differentials.join(", ") : undefined,
    allergies: p.allergies || undefined,
    o2Delivery: p.o2Delivery || undefined,
    vitals: resolvedVitals || undefined,
    arrivalVitals: arrivalVitalsLine || undefined,
    vitalsTrend: resolvedVitalsTrend,
    abcde: abcdeLine || undefined,
    secondaryAssessment: secondaryLine || undefined,
    results: invLine || undefined,
    investigationsSent: sentLine || undefined,
    planDone: doneParts.join("; "),
    planToBeDone: pendingParts.join("; "),
    progressNotes: p.progressNotes || undefined,
    disposition: p.disposition || undefined,
    bystander: p.bystander || "",
    treatingPhysician: p.treatingPhysician || undefined,
    admittingConsultant: p.admittingConsultant || undefined,
    reviewingConsultant: p.reviewingConsultant || undefined,
    reviewWarning: p.reviewWarning || undefined,
    lastReviewedAt: p.lastReviewedAt || undefined,
    clinicianEditedFields: p.clinicianEditedFields && p.clinicianEditedFields.length > 0 ? p.clinicianEditedFields : undefined,
  };
}

export function mapHandoverOutputToContract(validatedData: Record<string, any>): HandoverDownstreamContract {
  const patients: HandoverDownstreamPatientContract[] = Array.isArray(validatedData?.patients)
    ? validatedData.patients.map((p: any) => {
        const vitalsVal =
          p?.vitals && typeof p.vitals === "object"
            ? structuredClone(p.vitals)
            : typeof p?.vitals === "string" && p.vitals.trim()
            ? p.vitals.trim()
            : null;
        const arrivalVitalsVal =
          p?.arrivalVitals && typeof p.arrivalVitals === "object"
            ? structuredClone(p.arrivalVitals)
            : typeof p?.arrivalVitals === "string" && p.arrivalVitals.trim()
            ? p.arrivalVitals.trim()
            : null;

        return {
          id: typeof p?.id === "string" && p.id.trim() ? p.id.trim() : typeof p?.sourceCaseId === "string" && p.sourceCaseId.trim() ? p.sourceCaseId.trim() : null,
          sourceCaseId: typeof p?.sourceCaseId === "string" && p.sourceCaseId.trim() ? p.sourceCaseId.trim() : typeof p?.id === "string" && p.id.trim() ? p.id.trim() : null,
          sourceRevision: typeof p?.sourceRevision === "string" && p.sourceRevision.trim() ? p.sourceRevision.trim() : null,
          bedNo: typeof p?.bedNo === "string" && p.bedNo.trim() ? p.bedNo.trim() : null,
          ageSex: typeof p?.ageSex === "string" && p.ageSex.trim() ? p.ageSex.trim() : typeof p?.ageGender === "string" && p.ageGender.trim() ? p.ageGender.trim() : null,
          weightKg: typeof p?.weightKg === "number" && Number.isFinite(p.weightKg) ? p.weightKg : null,
          triage: typeof p?.triage === "string" && p.triage.trim() ? p.triage.trim() : typeof p?.triageCategory === "string" && p.triageCategory.trim() ? p.triageCategory.trim() : null,
          presentingComplaint: typeof p?.presentingComplaint === "string" && p.presentingComplaint.trim() ? p.presentingComplaint.trim() : null,
          provisionalDiagnosis:
            typeof p?.provisionalDiagnosis === "string" && p.provisionalDiagnosis.trim()
              ? p.provisionalDiagnosis.trim()
              : typeof p?.diagnosis === "string" && p.diagnosis.trim()
              ? p.diagnosis.trim()
              : null,
          differentials: normalizeStringOrArrayToStrings(p?.differentials),
          abcde:
            p?.abcde && typeof p.abcde === "object"
              ? structuredClone(p.abcde)
              : typeof p?.abcde === "string" && p.abcde.trim()
              ? p.abcde.trim()
              : null,
          secondaryAssessment:
            p?.secondaryAssessment && typeof p.secondaryAssessment === "object"
              ? structuredClone(p.secondaryAssessment)
              : typeof p?.secondaryAssessment === "string" && p.secondaryAssessment.trim()
              ? p.secondaryAssessment.trim()
              : null,
          vitals: vitalsVal,
          arrivalVitals: arrivalVitalsVal,
          vitalsHistory: Array.isArray(p?.vitalsHistory)
            ? p.vitalsHistory.filter((v: any) => v && typeof v === "object").map((v: any) => structuredClone(v))
            : [],
          o2Delivery: typeof p?.o2Delivery === "string" && p.o2Delivery.trim() ? p.o2Delivery.trim() : null,
          allergies: typeof p?.allergies === "string" && p.allergies.trim() ? p.allergies.trim() : null,
          investigations: normalizeStringOrArrayToMixedList(p?.investigations),
          investigationsSent: normalizeStringOrArrayToMixedList(p?.investigationsSent),
          treatmentGiven: normalizeStringOrArrayToMixedList(p?.treatmentGiven),
          medicationsOrdered: normalizeStringOrArrayToMixedList(p?.medicationsOrdered),
          procedures: normalizeStringOrArrayToMixedList(p?.procedures),
          infusions: normalizeStringOrArrayToMixedList(p?.infusions),
          pendingTasks: normalizeStringOrArrayToStrings(p?.pendingTasks),
          progressNotes: typeof p?.progressNotes === "string" && p.progressNotes.trim() ? p.progressNotes.trim() : null,
          bystander: typeof p?.bystander === "string" && p.bystander.trim() ? p.bystander.trim() : null,
          disposition: typeof p?.disposition === "string" && p.disposition.trim() ? p.disposition.trim() : null,
          summary: typeof p?.summary === "string" && p.summary.trim() ? p.summary.trim() : null,
          treatingPhysician: typeof p?.treatingPhysician === "string" && p.treatingPhysician.trim() ? p.treatingPhysician.trim() : null,
          admittingConsultant: typeof p?.admittingConsultant === "string" && p.admittingConsultant.trim() ? p.admittingConsultant.trim() : null,
          reviewingConsultant: typeof p?.reviewingConsultant === "string" && p.reviewingConsultant.trim() ? p.reviewingConsultant.trim() : null,
          reviewWarning: typeof p?.reviewWarning === "string" && p.reviewWarning.trim() ? p.reviewWarning.trim() : null,
          lastReviewedAt: typeof p?.lastReviewedAt === "string" && p.lastReviewedAt.trim() ? p.lastReviewedAt.trim() : null,
          clinicianEditedFields: Array.isArray(p?.clinicianEditedFields)
            ? p.clinicianEditedFields.map((x: any) => String(x).trim()).filter(Boolean)
            : undefined,
        };
      })
    : [];

  const canonicalRows = patients.map((p, idx) => toCanonicalHandoverTableRow(p, idx));
  return { patients, canonicalRows };
}

// ─────────────────────────────────────────────────────────────────────────────
// AI-20d: MATE Lossless Contract Mapper (Disambiguation, Stage 0 Gate, Held Updates)
// ─────────────────────────────────────────────────────────────────────────────

export interface MateBindingEnvelope {
  actorUid: string;
  hospitalId: string | null;
  conversationId: string;
  deterministicCaseId: string | null;
  deterministicBedNo: string | null;
  scribeSessionId: string | null;
  contextGeneration: number;
  sourceUtterance: string;
  // Optional Stage 0 & disambiguation context (preserves full MATE write-target safety)
  censusCases?: ClinicalCase[];
  activeCase?: ClinicalCase | null;
  recentCase?: ClinicalCase | null;
  lastPresentedCaseIds?: string[];
  focusCaseId?: string | null;
  inUseCaseId?: string | null;
  existingHeldUpdate?: HeldUpdate | null;
  explicitNewCase?: boolean;
  pasteFlow?: boolean;
}

export interface MateWriteAuthorizationStatus {
  authorized: boolean;
  focusAuthorized: boolean;
  requiresClarification: boolean;
  clarificationQuestion?: string;
  reason?: string;
}

export interface MateDownstreamContract {
  interpretation: MateInterpretation;
  validatedTasks: ValidatedMateTaskEnvelope[];
  disambiguation: ResolvedPatientResult | null;
  writeAuthorization: MateWriteAuthorizationStatus;
  heldUpdate: HeldUpdate | null;
  requiresConfirmation: boolean;
}

export function mapMateOutputToContract(
  validatedData: Record<string, any>,
  binding: MateBindingEnvelope
): MateDownstreamContract {
  const interpretation = sanitizeInterpretation(validatedData);

  const hasWriteTask = (interpretation.tasks || []).some((t) => t.accessMode === "WRITE");
  const focusAuth = isFocusAuthorized(binding.focusCaseId, binding.inUseCaseId);
  const hasContextCase = Boolean(binding.activeCase || binding.recentCase || binding.inUseCaseId);

  // Stage 0 write-target authorization gate (never silently write to an open/recent case without focus or explicit ref)
  const askWhichPatient = shouldAskWhichPatient({
    clinicalWrite: hasWriteTask,
    text: binding.sourceUtterance || "",
    explicitNewCase: Boolean(binding.explicitNewCase),
    hasContextCase,
    focusAuthorized: focusAuth,
    pasteFlow: Boolean(binding.pasteFlow),
  });

  // Deterministic patient disambiguation (when censusCases are provided)
  let disambiguation: ResolvedPatientResult | null = null;
  if (Array.isArray(binding.censusCases)) {
    const allowImplicit = !hasWriteTask || focusAuth;
    disambiguation = resolveInterpretedPatient({
      reference: interpretation.patientReference,
      activeCase: binding.activeCase || null,
      recentCase: binding.recentCase || null,
      censusCases: binding.censusCases,
      lastPresentedCaseIds: binding.lastPresentedCaseIds || [],
      allowImplicitFallback: allowImplicit,
    });
  }

  const disambigBlocked =
    disambiguation !== null &&
    hasWriteTask &&
    (disambiguation.status === "AMBIGUOUS" ||
      disambiguation.status === "NOT_FOUND" ||
      (disambiguation.status === "NO_REFERENCE" &&
        !focusAuth &&
        (hasContextCase ||
          (Array.isArray(binding.censusCases) &&
            binding.censusCases.length > 0 &&
            !binding.explicitNewCase))));

  const implicitWriteBlocked =
    hasWriteTask &&
    isImplicitPatientReference(interpretation.patientReference) &&
    !focusAuth &&
    hasContextCase &&
    !binding.explicitNewCase;

  const requiresClarification = Boolean(
    interpretation.needsClarification || askWhichPatient || disambigBlocked || implicitWriteBlocked
  );

  const resolvedCaseId =
    !requiresClarification && disambiguation?.status === "RESOLVED"
      ? disambiguation.caseId
      : !requiresClarification
      ? binding.deterministicCaseId
      : null;

  const resolvedBedNo =
    !requiresClarification && disambiguation?.status === "RESOLVED"
      ? disambiguation.bedNo
      : !requiresClarification
      ? binding.deterministicBedNo
      : null;

  // Hold unapplied clinical update if Stage 0 / disambiguation requires clarification
  const heldUpdate: HeldUpdate | null =
    hasWriteTask && requiresClarification
      ? appendHeldUpdate(
          binding.existingHeldUpdate || null,
          binding.sourceUtterance || "",
          binding.contextGeneration
        )
      : binding.existingHeldUpdate || null;

  const writeAuthorization: MateWriteAuthorizationStatus = {
    authorized: !hasWriteTask || !requiresClarification,
    focusAuthorized: focusAuth,
    requiresClarification,
    clarificationQuestion: requiresClarification
      ? disambiguation?.clarificationMessage ||
        (askWhichPatient || implicitWriteBlocked ? WHICH_PATIENT_QUESTION : interpretation.conversationalReply)
      : undefined,
    reason: askWhichPatient || implicitWriteBlocked
      ? "Stage 0 write-target gate: explicit patient identity or authorized Patient Focus required before clinical write."
      : disambigBlocked
      ? `Patient disambiguation status=${disambiguation?.status}`
      : undefined,
  };

  const validatedTasks = (interpretation.tasks || []).map((plannedTask) =>
    validateAndBuildMateTask({
      plannedTask,
      actorUid: binding.actorUid,
      hospitalId: binding.hospitalId,
      conversationId: binding.conversationId,
      deterministicCaseId: resolvedCaseId,
      deterministicBedNo: resolvedBedNo,
      scribeSessionId: binding.scribeSessionId,
      contextGeneration: binding.contextGeneration,
      sourceUtterance: binding.sourceUtterance,
    })
  );

  const requiresConfirmation = Boolean(
    requiresClarification ||
      validatedTasks.some((t) => !t.isValid || t.mateTask?.accessMode === "WRITE")
  );

  return {
    interpretation,
    validatedTasks,
    disambiguation,
    writeAuthorization,
    heldUpdate,
    requiresConfirmation,
  };
}
