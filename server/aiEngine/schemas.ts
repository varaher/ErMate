/**
 * server/aiEngine/schemas.ts
 *
 * Task-specific JSON schemas and required structural contracts for
 * Case Sheet, Discharge Summary, Handover, and MATE tasks.
 * Preserves existing ErMate clinical data shapes without modification.
 */

import type { ClinicalAiTaskId } from "./types.ts";

export interface TaskSchemaSpec {
  schemaName: string;
  requiredTopLevelKeys: string[];
  jsonSchema: Record<string, any>;
}

const STRING_OR_NULL = { type: ["string", "null"] };
const NUMBER_OR_NULL = { type: ["number", "null"] };

export const CASE_SHEET_EXTRACT_SCHEMA: TaskSchemaSpec = {
  schemaName: "ermate_case_sheet_extraction",
  requiredTopLevelKeys: ["symptoms", "events", "drugs", "labs", "plan"],
  jsonSchema: {
    type: "object",
    additionalProperties: true,
    required: ["symptoms", "events", "drugs", "labs", "plan"],
    properties: {
      demographics: {
        type: "object",
        additionalProperties: true,
        properties: {
          age: NUMBER_OR_NULL,
          ageUnit: STRING_OR_NULL,
          sex: STRING_OR_NULL,
          weightKg: NUMBER_OR_NULL,
        },
      },
      chiefComplaint: STRING_OR_NULL,
      symptoms: { type: "array", items: { type: "string" } },
      events: {
        type: "array",
        items: {
          type: "object",
          properties: {
            time: STRING_OR_NULL,
            description: { type: "string" },
          },
          required: ["description"],
        },
      },
      vitals: {
        type: "object",
        additionalProperties: true,
        properties: {
          hr: { type: ["number", "string", "null"] },
          bp: STRING_OR_NULL,
          rr: { type: ["number", "string", "null"] },
          spo2: { type: ["number", "string", "null"] },
          o2Delivery: STRING_OR_NULL,
          temp: { type: ["number", "string", "null"] },
          grbs: { type: ["number", "string", "null"] },
          gcs: STRING_OR_NULL,
        },
      },
      primarySurvey: { type: "object", additionalProperties: true },
      secondarySurvey: { type: "object", additionalProperties: true },
      allergies: STRING_OR_NULL,
      pastHistory: { type: ["string", "array", "null"] },
      drugs: { type: "array" },
      orderedMedications: { type: "array" },
      labs: { type: "array" },
      imaging: { type: "array" },
      plan: { type: "array", items: { type: "string" } },
      disposition: STRING_OR_NULL,
      diagnosis: { type: ["string", "array", "null"] },
    },
  },
};

export const DISCHARGE_SUMMARY_SCHEMA: TaskSchemaSpec = {
  schemaName: "ermate_discharge_summary",
  requiredTopLevelKeys: ["presentingComplaints", "courseInHospital", "disposition", "diagnosisAtDischarge"],
  jsonSchema: {
    type: "object",
    additionalProperties: true,
    required: ["presentingComplaints", "courseInHospital", "disposition", "diagnosisAtDischarge"],
    properties: {
      age: STRING_OR_NULL,
      gender: STRING_OR_NULL,
      allergy: STRING_OR_NULL,
      vitalsOnArrival: { type: ["object", "null"], additionalProperties: true },
      presentingComplaints: { type: ["string", "array"] },
      hpi: STRING_OR_NULL,
      pastHistory: STRING_OR_NULL,
      generalAndSystemicExam: STRING_OR_NULL,
      primarySurvey: { type: ["object", "null"], additionalProperties: true },
      courseInHospital: { type: "string" },
      investigations: { type: ["object", "null"], additionalProperties: true },
      diagnosisAtDischarge: { type: "array", items: { type: "string" } },
      dischargeMedications: { type: ["array", "null"], items: { type: "string" } },
      disposition: { type: "string" },
      conditionAtDischarge: STRING_OR_NULL,
      vitalsAtDischarge: { type: ["object", "null"], additionalProperties: true },
      followUpAdvice: STRING_OR_NULL,
    },
  },
};

export const HANDOVER_PARSE_SCHEMA: TaskSchemaSpec = {
  schemaName: "ermate_handover_structured",
  requiredTopLevelKeys: ["patients"],
  jsonSchema: {
    type: "object",
    additionalProperties: true,
    required: ["patients"],
    properties: {
      patients: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: true,
          required: ["bedNo", "summary"],
          properties: {
            bedNo: STRING_OR_NULL,
            ageSex: STRING_OR_NULL,
            triageCategory: STRING_OR_NULL,
            diagnosis: STRING_OR_NULL,
            summary: { type: "string" },
            abcde: { type: ["object", "string", "null"] },
            vitals: { type: ["object", "string", "null"] },
            o2Delivery: STRING_OR_NULL,
            investigations: { type: ["array", "object", "string", "null"] },
            treatmentGiven: { type: ["array", "string", "null"] },
            pendingTasks: { type: ["array", "string", "null"] },
            disposition: STRING_OR_NULL,
          },
        },
      },
    },
  },
};

export const HANDOVER_REFINE_SCHEMA: TaskSchemaSpec = {
  schemaName: "ermate_handover_refinement",
  requiredTopLevelKeys: ["rows"],
  jsonSchema: {
    type: "object",
    additionalProperties: true,
    required: ["rows"],
    properties: {
      rows: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: true,
          required: ["id"],
          properties: {
            id: { type: "string" },
            clinicalSummary: { type: ["string", "null"] },
            done: { type: ["string", "null"] },
            pendingTasks: { type: ["array", "string", "null"] },
            disposition: { type: ["string", "null"] },
          },
        },
      },
    },
  },
};

export const MATE_INTERPRET_SCHEMA: TaskSchemaSpec = {
  schemaName: "ermate_mate_interpretation",
  requiredTopLevelKeys: ["tasks", "needsClarification", "confidence"],
  jsonSchema: {
    type: "object",
    additionalProperties: false,
    required: ["tasks", "needsClarification", "confidence"],
    properties: {
      conversationalReply: STRING_OR_NULL,
      patientReference: {
        type: ["object", "null"],
        additionalProperties: false,
        required: ["type", "value"],
        properties: {
          type: {
            type: "string",
            enum: ["BED", "DISPLAY_ID", "CURRENT", "RECENT", "LIST_INDEX", "NONE"],
          },
          value: STRING_OR_NULL,
        },
      },
      tasks: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["type", "accessMode"],
          properties: {
            type: {
              type: "string",
              enum: [
                "ER_OVERVIEW",
                "LIST_PATIENTS",
                "COUNT_PATIENTS",
                "LIST_OCCUPIED_BEDS",
                "CASE_SUMMARY",
                "CASE_EXPLAIN",
                "CASE_COMPLETENESS",
                "DISCHARGE_PENDING",
                "OPEN_CASE",
                "OPEN_CASE_SECTION",
                "NAVIGATE_APP",
                "DOCUMENT_CLINICAL_UPDATE",
                "CREATE_REASSESSMENT_REMINDER",
              ],
            },
            accessMode: { type: "string", enum: ["READ", "WRITE", "OPERATIONAL"] },
            sourceText: STRING_OR_NULL,
            section: STRING_OR_NULL,
            targetTab: STRING_OR_NULL,
            relativeIndex: NUMBER_OR_NULL,
            reminderMinutes: NUMBER_OR_NULL,
            dependsOnPreviousTask: { type: ["boolean", "null"] },
          },
        },
      },
      needsClarification: { type: "boolean" },
      clarificationQuestion: STRING_OR_NULL,
      confidence: { type: "string", enum: ["HIGH", "MEDIUM", "LOW"] },
    },
  },
};

export const TASK_SCHEMAS: Partial<Record<ClinicalAiTaskId, TaskSchemaSpec>> = {
  case_sheet_extract: CASE_SHEET_EXTRACT_SCHEMA,
  mate_clinical_extract: CASE_SHEET_EXTRACT_SCHEMA,
  discharge_summary: DISCHARGE_SUMMARY_SCHEMA,
  handover_parse: HANDOVER_PARSE_SCHEMA,
  handover_compile: HANDOVER_REFINE_SCHEMA,
  handover_refine: HANDOVER_REFINE_SCHEMA,
  mate_interpret: MATE_INTERPRET_SCHEMA,
};

export function getTaskSchema(taskId: ClinicalAiTaskId): TaskSchemaSpec | undefined {
  return TASK_SCHEMAS[taskId];
}
