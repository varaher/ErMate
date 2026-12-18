/**
 * server/aiEngine/schemas.ts
 *
 * Task-specific JSON schemas, complete runtime schema validation (AI-02, AI-12),
 * and provider-compatible schema projection (OpenAI, Anthropic, Google Interactions).
 * Preserves existing ErMate clinical data shapes without modification.
 */

import {
  ALLOWED_ACCESS_MODES,
  ALLOWED_APP_TABS,
  ALLOWED_SECTIONS,
  ALLOWED_TASK_TYPES,
} from "../../src/mate/mateTaskValidator.ts";
import type { ClinicalAiProvider, ClinicalAiTaskId } from "./types.ts";

export interface TaskSchemaSpec {
  schemaName: string;
  requiredTopLevelKeys: string[];
  jsonSchema: Record<string, any>;
}

const STRING_OR_NULL = { type: ["string", "null"] };
const NUMBER_OR_NULL = { type: ["number", "null"] };
const NUM_OR_STR_OR_NULL = { type: ["number", "string", "null"] };

const DRUG_STATUS_ENUM = [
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
];

const DRUG_OBJECT_SCHEMA = {
  type: "object",
  additionalProperties: true,
  properties: {
    drugName: { type: "string", minLength: 1 },
    name: { type: "string", minLength: 1 },
    dose: STRING_OR_NULL,
    route: STRING_OR_NULL,
    status: { type: ["string", "null"], enum: [...DRUG_STATUS_ENUM, null] },
    timeGiven: STRING_OR_NULL,
    instruction: STRING_OR_NULL,
    frequency: STRING_OR_NULL,
  },
};

const LAB_OBJECT_SCHEMA = {
  type: "object",
  additionalProperties: true,
  required: ["name"],
  properties: {
    name: { type: "string", minLength: 1 },
    value: NUM_OR_STR_OR_NULL,
    result: STRING_OR_NULL,
    unit: STRING_OR_NULL,
    flag: STRING_OR_NULL,
    referenceRange: STRING_OR_NULL,
    status: STRING_OR_NULL,
    timestamp: STRING_OR_NULL,
    orderTime: STRING_OR_NULL,
    resultTime: STRING_OR_NULL,
    isAbnormal: { type: ["boolean", "null"] },
  },
};

const VITALS_OBJECT_SCHEMA = {
  type: ["object", "null"],
  additionalProperties: true,
  properties: {
    hr: NUM_OR_STR_OR_NULL,
    bp: STRING_OR_NULL,
    rr: NUM_OR_STR_OR_NULL,
    spo2: NUM_OR_STR_OR_NULL,
    o2Delivery: STRING_OR_NULL,
    temp: NUM_OR_STR_OR_NULL,
    grbs: NUM_OR_STR_OR_NULL,
    gcs: NUM_OR_STR_OR_NULL,
    painScore: NUM_OR_STR_OR_NULL,
    timestamp: STRING_OR_NULL,
  },
};

export const CASE_SHEET_EXTRACT_SCHEMA: TaskSchemaSpec = {
  schemaName: "ermate_case_sheet_extraction",
  requiredTopLevelKeys: ["symptoms", "events", "drugs", "labs", "plan"],
  jsonSchema: {
    type: "object",
    additionalProperties: true,
    required: ["symptoms", "events", "drugs", "labs", "plan"],
    properties: {
      demographics: {
        type: ["object", "null"],
        additionalProperties: true,
        properties: {
          age: NUMBER_OR_NULL,
          ageUnit: {
            type: ["string", "null"],
            enum: ["years", "months", "days", "weeks", "y", "yo", "yr", "yrs", "mo", "mos", "m", "d", "w", null],
          },
          ageMonths: NUMBER_OR_NULL,
          ageDays: NUMBER_OR_NULL,
          sex: {
            type: ["string", "null"],
            enum: ["M", "F", "O", "Male", "Female", "Other", "m", "f", "male", "female", "other", null],
          },
          weightKg: NUMBER_OR_NULL,
          triageCategory: STRING_OR_NULL,
          arrivalMode: STRING_OR_NULL,
        },
      },
      chiefComplaint: STRING_OR_NULL,
      presentingComplaint: STRING_OR_NULL,
      hpi: STRING_OR_NULL,
      symptoms: { type: "array", items: { type: "string" } },
      events: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: true,
          properties: {
            time: STRING_OR_NULL,
            description: { type: "string", minLength: 1 },
          },
          required: ["description"],
        },
      },
      vitals: VITALS_OBJECT_SCHEMA,
      vitalsHistory: {
        type: ["array", "null"],
        items: VITALS_OBJECT_SCHEMA,
      },
      primarySurvey: { type: ["object", "null"], additionalProperties: true },
      secondarySurvey: { type: ["object", "null"], additionalProperties: true },
      allergies: STRING_OR_NULL,
      pastHistory: {
        anyOf: [
          { type: "string" },
          { type: "array", items: { type: "string" } },
          { type: "null" },
        ],
      },
      sampleHistory: { type: ["object", "null"], additionalProperties: true },
      drugs: {
        type: "array",
        items: {
          anyOf: [{ type: "string", minLength: 1 }, DRUG_OBJECT_SCHEMA],
        },
      },
      orderedMedications: {
        type: ["array", "null"],
        items: {
          anyOf: [{ type: "string", minLength: 1 }, DRUG_OBJECT_SCHEMA],
        },
      },
      infusions: {
        type: ["array", "null"],
        items: {
          anyOf: [{ type: "string", minLength: 1 }, { type: "object", additionalProperties: true }],
        },
      },
      labs: {
        type: "array",
        items: {
          anyOf: [{ type: "string", minLength: 1 }, LAB_OBJECT_SCHEMA],
        },
      },
      pendingInvestigations: {
        type: ["array", "null"],
        items: {
          anyOf: [{ type: "string", minLength: 1 }, { type: "object", additionalProperties: true }],
        },
      },
      imaging: {
        type: ["array", "null"],
        items: {
          anyOf: [{ type: "string", minLength: 1 }, LAB_OBJECT_SCHEMA],
        },
      },
      procedures: {
        type: ["array", "null"],
        items: {
          anyOf: [{ type: "string", minLength: 1 }, { type: "object", additionalProperties: true }],
        },
      },
      plan: { type: "array", items: { type: "string" } },
      disposition: STRING_OR_NULL,
      provisionalDiagnosis: STRING_OR_NULL,
      diagnosis: {
        anyOf: [
          { type: "string" },
          { type: "array", items: { type: "string" } },
          { type: "null" },
        ],
      },
      differentials: {
        anyOf: [
          { type: "array", items: { anyOf: [{ type: "string" }, { type: "object", additionalProperties: true }] } },
          { type: "string" },
          { type: "null" },
        ],
      },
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
      age: NUM_OR_STR_OR_NULL,
      ageUnit: STRING_OR_NULL,
      gender: STRING_OR_NULL,
      allergy: STRING_OR_NULL,
      allergies: STRING_OR_NULL,
      vitalsOnArrival: VITALS_OBJECT_SCHEMA,
      presentingComplaints: {
        anyOf: [
          { type: "string", minLength: 1 },
          { type: "array", items: { type: "string", minLength: 1 }, minItems: 1 },
        ],
      },
      hpi: STRING_OR_NULL,
      pastHistory: STRING_OR_NULL,
      familyGynaeHistory: STRING_OR_NULL,
      lmp: STRING_OR_NULL,
      generalAndSystemicExam: STRING_OR_NULL,
      primarySurvey: { type: ["object", "null"], additionalProperties: true },
      courseInHospital: { type: "string", minLength: 1 },
      investigations: {
        anyOf: [
          { type: "object", additionalProperties: true },
          { type: "array", items: { anyOf: [{ type: "string" }, LAB_OBJECT_SCHEMA] } },
          { type: "string" },
          { type: "null" },
        ],
      },
      investigationsSummary: STRING_OR_NULL,
      treatmentSummary: STRING_OR_NULL,
      treatmentGiven: {
        anyOf: [
          { type: "array", items: { anyOf: [{ type: "string" }, DRUG_OBJECT_SCHEMA] } },
          { type: "string" },
          { type: "null" },
        ],
      },
      diagnosisAtDischarge: { type: "array", items: { type: "string", minLength: 1 } },
      dischargeMedications: {
        anyOf: [
          { type: "array", items: { type: "string", minLength: 1 } },
          { type: "null" },
        ],
      },
      disposition: { type: "string", minLength: 1 },
      conditionAtDischarge: STRING_OR_NULL,
      vitalsAtDischarge: VITALS_OBJECT_SCHEMA,
      followUpAdvice: STRING_OR_NULL,
      returnPrecautions: STRING_OR_NULL,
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
            id: STRING_OR_NULL,
            sourceCaseId: STRING_OR_NULL,
            sourceRevision: STRING_OR_NULL,
            bedNo: STRING_OR_NULL,
            ageSex: STRING_OR_NULL,
            weightKg: NUMBER_OR_NULL,
            triage: STRING_OR_NULL,
            triageCategory: STRING_OR_NULL,
            allergies: STRING_OR_NULL,
            presentingComplaint: STRING_OR_NULL,
            diagnosis: STRING_OR_NULL,
            provisionalDiagnosis: STRING_OR_NULL,
            differentials: {
              anyOf: [
                { type: "array", items: { type: "string" } },
                { type: "string" },
                { type: "null" },
              ],
            },
            summary: { type: "string" },
            abcde: { type: ["object", "string", "null"], additionalProperties: true },
            secondaryAssessment: { type: ["object", "string", "null"], additionalProperties: true },
            vitals: {
              anyOf: [VITALS_OBJECT_SCHEMA, { type: "string" }, { type: "null" }],
            },
            arrivalVitals: {
              anyOf: [VITALS_OBJECT_SCHEMA, { type: "string" }, { type: "null" }],
            },
            vitalsHistory: {
              type: ["array", "null"],
              items: {
                anyOf: [VITALS_OBJECT_SCHEMA, { type: "string" }],
              },
            },
            o2Delivery: STRING_OR_NULL,
            investigations: {
              anyOf: [
                { type: "array", items: { anyOf: [{ type: "string" }, LAB_OBJECT_SCHEMA] } },
                { type: "object", additionalProperties: true },
                { type: "string" },
                { type: "null" },
              ],
            },
            investigationsSent: {
              anyOf: [
                { type: "array", items: { type: "string" } },
                { type: "string" },
                { type: "null" },
              ],
            },
            treatmentGiven: {
              anyOf: [
                { type: "array", items: { anyOf: [{ type: "string" }, DRUG_OBJECT_SCHEMA] } },
                { type: "string" },
                { type: "null" },
              ],
            },
            medicationsOrdered: {
              anyOf: [
                { type: "array", items: { anyOf: [{ type: "string" }, DRUG_OBJECT_SCHEMA] } },
                { type: "string" },
                { type: "null" },
              ],
            },
            procedures: {
              anyOf: [
                { type: "array", items: { anyOf: [{ type: "string" }, { type: "object", additionalProperties: true }] } },
                { type: "string" },
                { type: "null" },
              ],
            },
            infusions: {
              anyOf: [
                { type: "array", items: { anyOf: [{ type: "string" }, { type: "object", additionalProperties: true }] } },
                { type: "string" },
                { type: "null" },
              ],
            },
            pendingTasks: {
              anyOf: [
                { type: "array", items: { anyOf: [{ type: "string" }, { type: "object", additionalProperties: true }] } },
                { type: "string" },
                { type: "null" },
              ],
            },
            progressNotes: STRING_OR_NULL,
            bystander: STRING_OR_NULL,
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
            id: { type: "string", minLength: 1 },
            sourceCaseId: STRING_OR_NULL,
            sourceRevision: STRING_OR_NULL,
            bedNo: STRING_OR_NULL,
            clinicalSummary: STRING_OR_NULL,
            done: STRING_OR_NULL,
            pendingTasks: {
              anyOf: [
                { type: "array", items: { anyOf: [{ type: "string" }, { type: "object", additionalProperties: true }] } },
                { type: "string" },
                { type: "null" },
              ],
            },
            progressNotes: STRING_OR_NULL,
            disposition: STRING_OR_NULL,
            allergies: STRING_OR_NULL,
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
          value: NUM_OR_STR_OR_NULL,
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
              enum: Array.from(ALLOWED_TASK_TYPES),
            },
            accessMode: {
              type: "string",
              enum: Array.from(ALLOWED_ACCESS_MODES),
            },
            sourceText: STRING_OR_NULL,
            section: {
              type: ["string", "null"],
              enum: [...Array.from(ALLOWED_SECTIONS), null],
            },
            targetTab: {
              type: ["string", "null"],
              enum: [...Array.from(ALLOWED_APP_TABS), null],
            },
            relativeIndex: { type: ["number", "null"], minimum: 0 },
            reminderMinutes: { type: ["number", "null"], minimum: 1 },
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
  case_sheet_extract_complex: CASE_SHEET_EXTRACT_SCHEMA,
  mate_clinical_extract: CASE_SHEET_EXTRACT_SCHEMA,
  discharge_summary: DISCHARGE_SUMMARY_SCHEMA,
  advanced_documentation: DISCHARGE_SUMMARY_SCHEMA,
  handover_parse: HANDOVER_PARSE_SCHEMA,
  handover_compile: HANDOVER_REFINE_SCHEMA,
  handover_refine: HANDOVER_REFINE_SCHEMA,
  mate_interpret: MATE_INTERPRET_SCHEMA,
};

export function getTaskSchema(taskId: ClinicalAiTaskId): TaskSchemaSpec | undefined {
  return TASK_SCHEMAS[taskId];
}

// ── Complete Runtime JSON Schema Validator (AI-02 / AI-12) ──────────────────

function matchesJsonType(value: unknown, expectedType: string): boolean {
  if (expectedType === "null") return value === null;
  if (expectedType === "array") return Array.isArray(value);
  if (expectedType === "object") return typeof value === "object" && value !== null && !Array.isArray(value);
  if (expectedType === "string") return typeof value === "string";
  if (expectedType === "boolean") return typeof value === "boolean";
  if (expectedType === "number") return typeof value === "number" && Number.isFinite(value);
  if (expectedType === "integer") return typeof value === "number" && Number.isInteger(value);
  return true;
}

function describeType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

export function validateAgainstJsonSchema(
  value: unknown,
  schema: Record<string, any>,
  path: string = "$",
  depth: number = 0
): string[] {
  if (!schema || typeof schema !== "object") return [];
  if (depth > 20) return [`${path}: maximum schema nesting depth exceeded.`];

  const errors: string[] = [];

  // 1. anyOf / oneOf combinators
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    const branchErrors = schema.anyOf.map((branch: any) =>
      validateAgainstJsonSchema(value, branch, path, depth + 1)
    );
    const anyPassed = branchErrors.some((errs: string[]) => errs.length === 0);
    if (!anyPassed) {
      errors.push(`${path}: value of type "${describeType(value)}" did not match any allowed schema variant.`);
    }
    return errors;
  }

  // 2. Type check
  if (schema.type !== undefined) {
    const allowedTypes = Array.isArray(schema.type) ? schema.type : [schema.type];
    const ok = allowedTypes.some((t: string) => matchesJsonType(value, t));
    if (!ok) {
      errors.push(`${path}: expected ${allowedTypes.join(" | ")}, received ${describeType(value)}.`);
      return errors;
    }
  }

  // 3. Enum check
  if (Array.isArray(schema.enum)) {
    const matched = schema.enum.some((e: unknown) => e === value);
    if (!matched) {
      errors.push(`${path}: value is not in allowed enum values.`);
      return errors;
    }
  }

  // Null values satisfy nullable schemas and need no further property/item checks
  if (value === null) return errors;

  // 4. String constraints
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.trim().length < schema.minLength) {
      errors.push(`${path}: string must have at least ${schema.minLength} non-whitespace character(s).`);
    }
  }

  // 5. Numeric constraints
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      errors.push(`${path}: number ${value} is below minimum ${schema.minimum}.`);
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      errors.push(`${path}: number ${value} exceeds maximum ${schema.maximum}.`);
    }
  }

  // 6. Array constraints & items
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      errors.push(`${path}: array must contain at least ${schema.minItems} item(s).`);
    }
    if (schema.items && typeof schema.items === "object") {
      for (let i = 0; i < value.length; i++) {
        errors.push(...validateAgainstJsonSchema(value[i], schema.items, `${path}[${i}]`, depth + 1));
      }
    }
    return errors;
  }

  // 7. Object constraints (required, properties, additionalProperties)
  if (typeof value === "object" && value !== null) {
    const obj = value as Record<string, unknown>;
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!(reqKey in obj) || obj[reqKey] === undefined) {
          errors.push(`${path}.${reqKey}: missing required property.`);
        }
      }
    }

    const props = schema.properties && typeof schema.properties === "object" ? schema.properties : {};
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(obj)) {
        if (!(key in props)) {
          errors.push(`${path}.${key}: unexpected additional property is not allowed.`);
        }
      }
    }

    for (const [key, propSchema] of Object.entries(props)) {
      if (key in obj && obj[key] !== undefined) {
        errors.push(...validateAgainstJsonSchema(obj[key], propSchema as Record<string, any>, `${path}.${key}`, depth + 1));
      }
    }
  }

  return errors;
}

// ── Provider-Compatible Schema Projection (Part E) ──────────────────────────

/**
 * Projects an internal JSON Schema into a provider-compatible schema:
 * - Google Interactions API: single lowercase `type` strings (no `["string","null"]` unions),
 *   no `additionalProperties`, every `"object"` has non-empty `properties` (otherwise falls back to `type: "string"`),
 *   `anyOf` cleaned cleanly.
 * - Anthropic `output_config.format.schema`: standard JSON Schema draft-2020-12 without unsupported constraints.
 * - OpenAI Responses API `text.format.schema`: standard JSON Schema object root.
 */
export function toProviderJsonSchema(
  schema: Record<string, any>,
  provider: ClinicalAiProvider,
  depth: number = 0
): Record<string, any> {
  if (!schema || typeof schema !== "object" || depth > 16) return { type: "object", properties: {} };

  if (provider === "google") {
    return projectForGoogle(schema, depth);
  }
  if (provider === "anthropic") {
    return projectForAnthropic(schema, depth);
  }
  // OpenAI Responses API supports standard JSON Schema directly
  return cloneCleanSchema(schema, depth);
}

function cloneCleanSchema(node: any, depth: number): any {
  if (!node || typeof node !== "object" || depth > 16) return node;
  if (Array.isArray(node)) return node.map((x) => cloneCleanSchema(x, depth + 1));
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(node)) {
    if (v === undefined) continue;
    out[k] = cloneCleanSchema(v, depth + 1);
  }
  return out;
}

function projectForAnthropic(node: any, depth: number): any {
  if (!node || typeof node !== "object" || depth > 16) return node;
  if (Array.isArray(node)) return node.map((x) => projectForAnthropic(x, depth + 1));

  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(node)) {
    if (v === undefined) continue;
    // Anthropic structured outputs prefer explicit additionalProperties: false on strict object schemas
    // and disallow minLength/minimum on some older parsers, so keep structural keywords clean.
    if (k === "minLength" || k === "minItems" || k === "minimum" || k === "maximum") continue;
    out[k] = projectForAnthropic(v, depth + 1);
  }
  return out;
}

function projectForGoogle(node: any, depth: number): any {
  if (!node || typeof node !== "object" || depth > 16) return { type: "string" };

  if (Array.isArray(node.anyOf)) {
    const nonNull = node.anyOf.filter((b: any) => b?.type !== "null");
    if (nonNull.length === 1) {
      return projectForGoogle(nonNull[0], depth + 1);
    }
    return {
      anyOf: nonNull.map((b: any) => projectForGoogle(b, depth + 1)),
    };
  }

  let primaryType: string = "string";
  if (Array.isArray(node.type)) {
    const nonNull = node.type.filter((t: string) => t !== "null");
    primaryType = nonNull[0] || "string";
  } else if (typeof node.type === "string") {
    primaryType = node.type;
  }

  if (primaryType === "object") {
    const rawProps = node.properties && typeof node.properties === "object" ? node.properties : {};
    const propEntries = Object.entries(rawProps);
    // Gemini Interactions API requires every object schema to have non-empty properties
    if (propEntries.length === 0) {
      return {
        type: "object",
        properties: {
          summary: { type: "string" },
        },
      };
    }
    const properties: Record<string, any> = {};
    for (const [k, v] of propEntries) {
      properties[k] = projectForGoogle(v, depth + 1);
    }
    const out: Record<string, any> = { type: "object", properties };
    if (Array.isArray(node.required) && node.required.length > 0) {
      out.required = node.required.filter((r: string) => r in properties);
    }
    return out;
  }

  if (primaryType === "array") {
    return {
      type: "array",
      items: node.items ? projectForGoogle(node.items, depth + 1) : { type: "string" },
    };
  }

  const out: Record<string, any> = { type: primaryType };
  if (Array.isArray(node.enum)) {
    const cleanedEnum = node.enum.filter((e: any) => e !== null && typeof e === "string");
    if (cleanedEnum.length > 0 && primaryType === "string") {
      out.enum = cleanedEnum;
    }
  }
  return out;
}
