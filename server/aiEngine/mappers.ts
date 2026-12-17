/**
 * server/aiEngine/mappers.ts
 *
 * Part E — Lossless Downstream Contract Mappers.
 *
 * Converts validated Clinical AI Engine outputs into ErMate's exact downstream
 * contracts for Case Sheet, Discharge Summary, Handover, and MATE without
 * silently dropping fields, inventing defaults, or weakening existing guards.
 */

import { cleanExtractionOutput } from "../extractionCleanup.ts";
import { sanitizeSummaryDischargeMeds } from "../dischargeSummary.ts";
import { sanitizeInterpretation } from "../../src/mate/mateInterpretationSanitizer.ts";
import { validateAndBuildMateTask, type ValidatedMateTaskEnvelope } from "../../src/mate/mateTaskValidator.ts";
import type { MateInterpretation } from "../../src/mate/mateInterpretationTypes.ts";
import type { ClinicalAiContext } from "./types.ts";

export interface CaseSheetDownstreamContract {
  demographics: {
    age: number | null;
    ageUnit: string | null;
    sex: string | null;
    weightKg: number | null;
  };
  chiefComplaint: string | null;
  symptoms: string[];
  events: Array<{ time: string | null; description: string }>;
  vitals: Record<string, any>;
  primarySurvey: Record<string, any>;
  secondarySurvey: Record<string, any>;
  allergies: string | null;
  pastHistory: string | string[] | null;
  drugs: Array<string | Record<string, any>>;
  orderedMedications: Array<string | Record<string, any>>;
  labs: Array<string | Record<string, any>>;
  imaging: string[];
  provisionalDiagnosis: string | null;
  plan: string[];
  pediatricSafety: {
    isPediatric: boolean;
    weightDocumented: boolean;
  };
}

export function mapCaseSheetOutputToExtractionContract(
  validatedData: Record<string, any>,
  context?: ClinicalAiContext
): CaseSheetDownstreamContract {
  const src: Record<string, any> = validatedData && typeof validatedData === "object" ? validatedData : {};
  // Reuse ErMate's deterministic entity-phrase cleaner for string arrays & events
  const cleanedEntities = cleanExtractionOutput({
    symptoms: Array.isArray(src.symptoms) ? src.symptoms : [],
    events: Array.isArray(src.events) ? src.events : [],
    drugs: Array.isArray(src.drugs) ? src.drugs.filter((d: any) => typeof d === "string") : [],
    plan: Array.isArray(src.plan) ? src.plan : [],
    labs: [],
  });

  // Preserve structured drug objects (dose/route/status/time) losslessly alongside cleaned string entries
  const structuredDrugs: Array<string | Record<string, any>> = Array.isArray(src.drugs)
    ? src.drugs.map((d: any) =>
        typeof d === "object" && d !== null ? { ...d } : cleanedEntities.drugs.shift() || String(d)
      )
    : [];

  const demo = src.demographics && typeof src.demographics === "object" ? src.demographics : {};
  const ageVal = typeof demo.age === "number" && Number.isFinite(demo.age) ? demo.age : null;
  const ageUnit = typeof demo.ageUnit === "string" ? demo.ageUnit : null;
  const weightKg = typeof demo.weightKg === "number" && Number.isFinite(demo.weightKg) ? demo.weightKg : null;

  const isPediatric = Boolean(
    context?.isPediatric ||
      (typeof context?.patientAgeYears === "number" && context.patientAgeYears < 18) ||
      (ageUnit && /^(?:d|day|days|w|wk|week|weeks|mo|mos|month|months)$/i.test(ageUnit)) ||
      (ageVal !== null && ageVal < 18)
  );

  return {
    demographics: {
      age: ageVal,
      ageUnit,
      sex: typeof demo.sex === "string" ? demo.sex : null,
      weightKg,
    },
    chiefComplaint: typeof src.chiefComplaint === "string" ? src.chiefComplaint : null,
    symptoms: cleanedEntities.symptoms,
    events: cleanedEntities.events,
    vitals: src.vitals && typeof src.vitals === "object" ? { ...src.vitals } : {},
    primarySurvey: src.primarySurvey && typeof src.primarySurvey === "object" ? { ...src.primarySurvey } : {},
    secondarySurvey: src.secondarySurvey && typeof src.secondarySurvey === "object" ? { ...src.secondarySurvey } : {},
    allergies: typeof src.allergies === "string" ? src.allergies : null,
    pastHistory:
      typeof src.pastHistory === "string"
        ? src.pastHistory
        : Array.isArray(src.pastHistory)
        ? [...src.pastHistory]
        : null,
    drugs: structuredDrugs,
    orderedMedications: Array.isArray(src.orderedMedications)
      ? src.orderedMedications.map((m: any) => (typeof m === "object" && m !== null ? { ...m } : String(m)))
      : [],
    labs: Array.isArray(src.labs)
      ? src.labs.map((l: any) => (typeof l === "object" && l !== null ? { ...l } : String(l)))
      : [],
    imaging: Array.isArray(src.imaging) ? src.imaging.map((i: any) => String(i)) : [],
    provisionalDiagnosis: typeof src.provisionalDiagnosis === "string" ? src.provisionalDiagnosis : null,
    plan: cleanedEntities.plan,
    pediatricSafety: {
      isPediatric,
      weightDocumented: weightKg !== null,
    },
  };
}

export interface DischargeDownstreamContract {
  presentingComplaints: string;
  courseInHospital: string;
  conditionAtDischarge: string | null;
  diagnosisAtDischarge: string[];
  dischargeMedications: string[] | null;
  disposition: string;
  followUpAdvice: string | null;
  returnPrecautions: string | null;
  investigationsSummary: string | null;
  treatmentSummary: string | null;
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

  return {
    presentingComplaints: String(sanitized.presentingComplaints || ""),
    courseInHospital: String(sanitized.courseInHospital || ""),
    conditionAtDischarge: typeof sanitized.conditionAtDischarge === "string" ? sanitized.conditionAtDischarge : null,
    diagnosisAtDischarge: Array.isArray(sanitized.diagnosisAtDischarge)
      ? sanitized.diagnosisAtDischarge.map((d: any) => String(d))
      : [],
    dischargeMedications: Array.isArray(sanitized.dischargeMedications)
      ? sanitized.dischargeMedications.map((m: any) => String(m))
      : null,
    disposition: String(sanitized.disposition || ""),
    followUpAdvice: typeof sanitized.followUpAdvice === "string" ? sanitized.followUpAdvice : null,
    returnPrecautions: typeof sanitized.returnPrecautions === "string" ? sanitized.returnPrecautions : null,
    investigationsSummary:
      typeof sanitized.investigationsSummary === "string" ? sanitized.investigationsSummary : null,
    treatmentSummary: typeof sanitized.treatmentSummary === "string" ? sanitized.treatmentSummary : null,
  };
}

export interface HandoverDownstreamPatientContract {
  bedNo: string | null;
  ageSex: string | null;
  weightKg: number | null;
  triage: string | null;
  presentingComplaint: string | null;
  provisionalDiagnosis: string | null;
  vitals: Record<string, any> | null;
  o2Delivery: string | null;
  allergies: string | null;
  investigations: Array<string | Record<string, any>>;
  treatmentGiven: Array<string | Record<string, any>>;
  medicationsOrdered: Array<string | Record<string, any>>;
  pendingTasks: string[];
  disposition: string | null;
  summary: string | null;
}

export interface HandoverDownstreamContract {
  patients: HandoverDownstreamPatientContract[];
}

export function mapHandoverOutputToContract(validatedData: Record<string, any>): HandoverDownstreamContract {
  const patients: HandoverDownstreamPatientContract[] = Array.isArray(validatedData?.patients)
    ? validatedData.patients.map((p: any) => ({
        bedNo: p?.bedNo ?? null,
        ageSex: p?.ageSex ?? p?.ageGender ?? null,
        weightKg: typeof p?.weightKg === "number" && Number.isFinite(p.weightKg) ? p.weightKg : null,
        triage: p?.triage ?? null,
        presentingComplaint: p?.presentingComplaint ?? null,
        provisionalDiagnosis: p?.provisionalDiagnosis ?? p?.diagnosis ?? null,
        vitals: p?.vitals && typeof p.vitals === "object" ? { ...p.vitals } : null,
        o2Delivery: p?.o2Delivery ?? null,
        allergies: p?.allergies ?? null,
        investigations: Array.isArray(p?.investigations)
          ? p.investigations.map((i: any) => (typeof i === "object" && i !== null ? { ...i } : String(i)))
          : [],
        treatmentGiven: Array.isArray(p?.treatmentGiven)
          ? p.treatmentGiven.map((m: any) => (typeof m === "object" && m !== null ? { ...m } : String(m)))
          : [],
        medicationsOrdered: Array.isArray(p?.medicationsOrdered)
          ? p.medicationsOrdered.map((m: any) => (typeof m === "object" && m !== null ? { ...m } : String(m)))
          : [],
        pendingTasks: Array.isArray(p?.pendingTasks) ? p.pendingTasks.map((t: any) => String(t)) : [],
        disposition: p?.disposition ?? null,
        summary: typeof p?.summary === "string" ? p.summary : null,
      }))
    : [];

  return { patients };
}

export interface MateBindingEnvelope {
  actorUid: string;
  hospitalId: string | null;
  conversationId: string;
  deterministicCaseId: string | null;
  deterministicBedNo: string | null;
  scribeSessionId: string | null;
  contextGeneration: number;
  sourceUtterance: string;
}

export interface MateDownstreamContract {
  interpretation: MateInterpretation;
  validatedTasks: ValidatedMateTaskEnvelope[];
}

export function mapMateOutputToContract(
  validatedData: Record<string, any>,
  binding: MateBindingEnvelope
): MateDownstreamContract {
  const interpretation = sanitizeInterpretation(validatedData);
  const validatedTasks = (interpretation.tasks || []).map((plannedTask) =>
    validateAndBuildMateTask({
      plannedTask,
      actorUid: binding.actorUid,
      hospitalId: binding.hospitalId,
      conversationId: binding.conversationId,
      deterministicCaseId: binding.deterministicCaseId,
      deterministicBedNo: binding.deterministicBedNo,
      scribeSessionId: binding.scribeSessionId,
      contextGeneration: binding.contextGeneration,
      sourceUtterance: binding.sourceUtterance,
    })
  );
  return {
    interpretation,
    validatedTasks,
  };
}
