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

// ── Provider-Compatible Schema Projection (Part E / Phase 3C.4) ────────────

const OPEN_CLINICAL_OBJECT_SHAPES: Record<string, Record<string, any>> = {
  primarySurvey: {
    airway: STRING_OR_NULL,
    breathing: STRING_OR_NULL,
    circulation: STRING_OR_NULL,
    disability: STRING_OR_NULL,
    exposure: STRING_OR_NULL,
    summary: STRING_OR_NULL,
  },
  abcde: {
    airway: STRING_OR_NULL,
    breathing: STRING_OR_NULL,
    circulation: STRING_OR_NULL,
    disability: STRING_OR_NULL,
    exposure: STRING_OR_NULL,
    summary: STRING_OR_NULL,
  },
  secondarySurvey: {
    general: STRING_OR_NULL,
    respiratory: STRING_OR_NULL,
    cardiovascular: STRING_OR_NULL,
    abdomen: STRING_OR_NULL,
    cns: STRING_OR_NULL,
    extremities: STRING_OR_NULL,
    summary: STRING_OR_NULL,
  },
  secondaryAssessment: {
    general: STRING_OR_NULL,
    respiratory: STRING_OR_NULL,
    cardiovascular: STRING_OR_NULL,
    abdomen: STRING_OR_NULL,
    cns: STRING_OR_NULL,
    extremities: STRING_OR_NULL,
    summary: STRING_OR_NULL,
  },
  sampleHistory: {
    signsSymptoms: STRING_OR_NULL,
    allergies: STRING_OR_NULL,
    medications: STRING_OR_NULL,
    pastHistory: STRING_OR_NULL,
    lastMeal: STRING_OR_NULL,
    events: STRING_OR_NULL,
  },
  investigations: {
    labs: STRING_OR_NULL,
    imaging: STRING_OR_NULL,
    microbiology: STRING_OR_NULL,
    pending: STRING_OR_NULL,
    summary: STRING_OR_NULL,
  },
  defaultItem: {
    name: STRING_OR_NULL,
    description: STRING_OR_NULL,
    status: STRING_OR_NULL,
    notes: STRING_OR_NULL,
  },
};

const ANTHROPIC_STRIPPED_KEYWORDS = new Set([
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "pattern",
  "format",
  "uniqueItems",
  "$schema",
  "$id",
]);

function resolveOpenObjectProperties(keyName?: string): Record<string, any> {
  if (keyName && OPEN_CLINICAL_OBJECT_SHAPES[keyName]) {
    return OPEN_CLINICAL_OBJECT_SHAPES[keyName];
  }
  return OPEN_CLINICAL_OBJECT_SHAPES.defaultItem;
}

/**
 * Selects a single canonical branch from a runtime `anyOf` union when projecting
 * to constrained-decoding providers (Anthropic grammar compiler / Gemini FSA)
 * so the wire schema stays compact, strictly valid, and 100% accepted by our
 * internal runtime validator.
 */
function pickCanonicalUnionBranch(branches: any[], keyName?: string): { branch: any; nullable: boolean } {
  const nullable = branches.some((b: any) => b?.type === "null" || (Array.isArray(b?.type) && b.type.includes("null")));
  const nonNull = branches.filter((b: any) => b && b.type !== "null");
  if (nonNull.length === 0) return { branch: { type: "string" }, nullable: true };
  if (nonNull.length === 1) return { branch: nonNull[0], nullable };

  // Prefer structured object branch when present with explicit properties (e.g., DRUG_OBJECT_SCHEMA, LAB_OBJECT_SCHEMA, VITALS_OBJECT_SCHEMA)
  const structuredObj = nonNull.find(
    (b: any) =>
      (b?.type === "object" || (Array.isArray(b?.type) && b.type.includes("object"))) &&
      b?.properties &&
      Object.keys(b.properties).length > 0
  );
  if (structuredObj) return { branch: structuredObj, nullable };

  // For array-vs-string fields like treatmentGiven, medicationsOrdered, investigations, differentials, pendingTasks,
  // prefer the array branch when the key is plural / list-oriented; otherwise prefer string.
  const arrayBranch = nonNull.find(
    (b: any) => b?.type === "array" || (Array.isArray(b?.type) && b.type.includes("array"))
  );
  const stringBranch = nonNull.find(
    (b: any) => b?.type === "string" || (Array.isArray(b?.type) && b.type.includes("string"))
  );

  if (
    arrayBranch &&
    keyName &&
    /^(?:treatmentGiven|medicationsOrdered|investigations|investigationsSent|procedures|infusions|pendingTasks|differentials)$/i.test(
      keyName
    )
  ) {
    return { branch: arrayBranch, nullable };
  }
  if (stringBranch) return { branch: stringBranch, nullable };
  return { branch: nonNull[0], nullable };
}

/**
 * Projects an internal JSON Schema into a provider-compatible schema:
 * - Google Interactions API: single lowercase `type` strings (no `["string","null"]` unions,
 *   no `anyOf` grammar blowups), no `additionalProperties`, every `"object"` has concrete non-empty `properties`.
 * - Anthropic `output_config.format.schema`: strict JSON Schema with `additionalProperties: false`
 *   on EVERY object node, concrete `properties` on every object, clean `anyOf` for nullable objects/enums,
 *   stripped unsupported keywords (`minLength`/`minimum`/etc.), and compact branch count.
 * - OpenAI Responses API & Chat Completions `json_schema`: standard JSON Schema object root.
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
  // OpenAI Responses API & Chat Completions support standard JSON Schema directly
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

function projectForAnthropic(node: any, depth: number, keyName?: string): any {
  if (!node || typeof node !== "object" || depth > 16) return { type: "string" };

  // Handle `anyOf` unions compactly so Anthropic's constrained-decoding grammar never explodes
  if (Array.isArray(node.anyOf) && node.anyOf.length > 0) {
    const { branch, nullable } = pickCanonicalUnionBranch(node.anyOf, keyName);
    const projected = projectForAnthropic(branch, depth + 1, keyName);
    if (!nullable) return projected;
    if (projected.anyOf) {
      const hasNull = projected.anyOf.some((b: any) => b?.type === "null");
      return hasNull ? projected : { anyOf: [...projected.anyOf, { type: "null" }] };
    }
    if (typeof projected.type === "string" && projected.type !== "object" && !projected.enum) {
      return { ...projected, type: [projected.type, "null"] };
    }
    if (Array.isArray(projected.type) && !projected.type.includes("object") && !projected.enum) {
      return projected.type.includes("null") ? projected : { ...projected, type: [...projected.type, "null"] };
    }
    return { anyOf: [projected, { type: "null" }] };
  }

  const rawTypes = Array.isArray(node.type)
    ? node.type.filter((t: any) => typeof t === "string")
    : typeof node.type === "string"
      ? [node.type]
      : [];
  const hasNull = rawTypes.includes("null");
  const nonNullTypes = rawTypes.filter((t: string) => t !== "null");

  // Multi-type containing "object" (e.g. ["object", "null"] or ["object", "string", "null"])
  // MUST be represented via `anyOf` with a strict object branch (`additionalProperties: false`).
  if (nonNullTypes.includes("object")) {
    const rawProps =
      node.properties && typeof node.properties === "object" && Object.keys(node.properties).length > 0
        ? node.properties
        : resolveOpenObjectProperties(keyName);
    const properties: Record<string, any> = {};
    for (const [propKey, propSchema] of Object.entries(rawProps)) {
      properties[propKey] = projectForAnthropic(propSchema, depth + 1, propKey);
    }
    const objBranch: Record<string, any> = {
      type: "object",
      properties,
      additionalProperties: false,
    };
    if (Array.isArray(node.required) && node.required.length > 0) {
      const req = node.required.filter((r: string) => r in properties);
      if (req.length > 0) objBranch.required = req;
    }

    if (!hasNull && nonNullTypes.length === 1) {
      return objBranch;
    }
    const variants: any[] = [objBranch];
    for (const extraType of nonNullTypes) {
      if (extraType === "object") continue;
      if (extraType === "array") {
        variants.push({
          type: "array",
          items: node.items ? projectForAnthropic(node.items, depth + 1, keyName) : { type: "string" },
        });
      } else {
        variants.push({ type: extraType });
      }
    }
    if (hasNull) variants.push({ type: "null" });
    return { anyOf: variants };
  }

  // Array node (optionally nullable)
  if (nonNullTypes.includes("array")) {
    const items = node.items ? projectForAnthropic(node.items, depth + 1, keyName) : { type: "string" };
    const arrBranch: Record<string, any> = { type: "array", items };
    return hasNull ? { anyOf: [arrBranch, { type: "null" }] } : arrBranch;
  }

  // Enum node: keep enum values clean and split null into anyOf
  if (Array.isArray(node.enum)) {
    const nonNullEnum = node.enum.filter((v: any) => v !== null && v !== undefined);
    const baseType = nonNullTypes[0] || "string";
    const enumBranch: Record<string, any> = { type: baseType, enum: nonNullEnum };
    if (hasNull || node.enum.includes(null)) {
      return { anyOf: [enumBranch, { type: "null" }] };
    }
    return enumBranch;
  }

  // Primitive scalar (or union of scalars such as number | string | null)
  const out: Record<string, any> = {};
  if (nonNullTypes.length > 0) {
    // Prefer single primitive or [primitive, "null"] for compact Anthropic grammar
    const primaryScalar =
      nonNullTypes.includes("string") && nonNullTypes.includes("number")
        ? ["number", "string"]
        : [nonNullTypes[0]];
    const finalTypes = hasNull ? [...primaryScalar, "null"] : primaryScalar;
    out.type = finalTypes.length === 1 ? finalTypes[0] : finalTypes;
  } else if (hasNull) {
    out.type = "null";
  } else {
    out.type = "string";
  }

  for (const [k, v] of Object.entries(node)) {
    if (v === undefined || k === "type" || k === "additionalProperties" || ANTHROPIC_STRIPPED_KEYWORDS.has(k)) continue;
    if (k === "description" && typeof v === "string") out[k] = v;
  }
  return out;
}

/**
 * Audits a projected JSON Schema for strict Anthropic `output_config.format.schema` compliance.
 * Returns an empty array when compliant, or explicit path-scoped violation messages.
 */
export function auditAnthropicSchemaCompliance(node: any, path: string = "$"): string[] {
  const violations: string[] = [];
  if (!node || typeof node !== "object") return violations;
  if (Array.isArray(node)) {
    node.forEach((item, idx) => violations.push(...auditAnthropicSchemaCompliance(item, `${path}[${idx}]`)));
    return violations;
  }

  for (const kw of ANTHROPIC_STRIPPED_KEYWORDS) {
    if (kw in node) {
      violations.push(`${path}: unsupported Anthropic schema keyword "${kw}".`);
    }
  }

  const types = Array.isArray(node.type) ? node.type : typeof node.type === "string" ? [node.type] : [];
  if (Array.isArray(node.type) && types.includes("object")) {
    violations.push(`${path}: multi-type array containing "object" must use anyOf instead of type: ${JSON.stringify(node.type)}.`);
  }
  if (node.type === "object") {
    if (node.additionalProperties !== false) {
      violations.push(`${path}: object schema must explicitly set additionalProperties: false.`);
    }
    if (!node.properties || typeof node.properties !== "object" || Object.keys(node.properties).length === 0) {
      violations.push(`${path}: object schema must define non-empty properties.`);
    }
    if (Array.isArray(node.required) && node.properties) {
      for (const reqKey of node.required) {
        if (!(reqKey in node.properties)) {
          violations.push(`${path}: required key "${reqKey}" is missing from properties.`);
        }
      }
    }
  }
  if (node.anyOf && ("type" in node || "properties" in node || "additionalProperties" in node)) {
    violations.push(`${path}: anyOf node must not mix sibling type/properties/additionalProperties.`);
  }
  if (node.properties && typeof node.properties === "object") {
    for (const [k, v] of Object.entries(node.properties)) {
      violations.push(...auditAnthropicSchemaCompliance(v, `${path}.${k}`));
    }
  }
  if (node.items) {
    violations.push(...auditAnthropicSchemaCompliance(node.items, `${path}[]`));
  }
  if (Array.isArray(node.anyOf)) {
    node.anyOf.forEach((b: any, idx: number) =>
      violations.push(...auditAnthropicSchemaCompliance(b, `${path}.anyOf[${idx}]`))
    );
  }
  return violations;
}

function projectForGoogle(node: any, depth: number, keyName?: string): any {
  if (!node || typeof node !== "object" || depth > 16) return { type: "string" };

  if (Array.isArray(node.anyOf) && node.anyOf.length > 0) {
    const { branch } = pickCanonicalUnionBranch(node.anyOf, keyName);
    return projectForGoogle(branch, depth + 1, keyName);
  }

  let primaryType: string = "string";
  if (Array.isArray(node.type)) {
    const nonNull = node.type.filter((t: string) => t !== "null");
    primaryType = nonNull[0] || "string";
  } else if (typeof node.type === "string") {
    primaryType = node.type;
  }

  if (primaryType === "object") {
    const rawProps =
      node.properties && typeof node.properties === "object" && Object.keys(node.properties).length > 0
        ? node.properties
        : resolveOpenObjectProperties(keyName);
    const properties: Record<string, any> = {};
    for (const [k, v] of Object.entries(rawProps)) {
      properties[k] = projectForGoogle(v, depth + 1, k);
    }
    const out: Record<string, any> = { type: "object", properties };
    if (Array.isArray(node.required) && node.required.length > 0) {
      const req = node.required.filter((r: string) => r in properties);
      if (req.length > 0) out.required = req;
    }
    return out;
  }

  if (primaryType === "array") {
    return {
      type: "array",
      items: node.items ? projectForGoogle(node.items, depth + 1, keyName) : { type: "string" },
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

/**
 * Generates a concise, provider-neutral JSON schema contract block from ErMate's
 * authoritative TaskSchemaSpec so BOTH baseline (GPT-4o / Claude 4.x) and candidate
 * (GPT-6 / Claude 5.5 / Gemini 4) models receive identical required top-level keys,
 * empty-array instructions (`[]` for undocumented required arrays), and nullability rules.
 */
export function buildSchemaPromptContract(taskId: ClinicalAiTaskId): string {
  const spec = getTaskSchema(taskId);
  if (!spec) return "";

  const props = spec.jsonSchema?.properties && typeof spec.jsonSchema.properties === "object"
    ? spec.jsonSchema.properties
    : {};
  const requiredKeys = spec.requiredTopLevelKeys || [];
  const requiredArrayKeys = requiredKeys.filter((k) => {
    const p = props[k];
    return p?.type === "array" || (Array.isArray(p?.type) && p.type.includes("array"));
  });

  const topLevelKeys = Object.keys(props);
  const lines: string[] = [
    `OUTPUT FORMAT CONTRACT (${spec.schemaName}):`,
    "- Return ONLY a single valid JSON object (no markdown fences, no commentary, no extra prose).",
    `- Required top-level keys (MUST ALWAYS be present): ${requiredKeys.join(", ")}.`,
    `- Allowed canonical top-level keys: ${topLevelKeys.join(", ")}. Use ONLY these exact camelCase keys.`,
  ];

  if (requiredArrayKeys.length > 0) {
    lines.push(
      `- Undocumented required array fields (${requiredArrayKeys.join(", ")}) MUST still be emitted as empty arrays [] — NEVER omit a required array key and NEVER fabricate items to fill it.`
    );
  }
  lines.push(
    "- Return null for missing scalar/object facts (never invent values or write placeholders like 'N/A' or '[Insert]')."
  );
  lines.push(
    "- Never output literal 'SBAR' or 'Situation/Background/Assessment/Recommendation' labels."
  );

  if (taskId === "case_sheet_extract" || taskId === "case_sheet_extract_complex" || taskId === "mate_clinical_extract") {
    lines.push(
      "- Field guidance: demographics { age, ageUnit ('years'|'months'|'days'|'weeks'), ageMonths, ageDays, sex, weightKg }; vitals { hr, bp, rr, spo2, o2Delivery, temp, grbs, gcs }; allergies (string|null); drugs (ONLY medications explicitly confirmed as GIVEN/administered, each { drugName, dose, route, status: 'given' }); orderedMedications (ordered/pending/held medications, NOT placed in drugs); labs (each { name, value, unit, status } — mark pending labs status:'pending' with value:null); pendingInvestigations; primarySurvey; secondarySurvey (keep undocumented exam domains null, never invent 'normal'); plan (string[])."
    );
  } else if (taskId === "discharge_summary" || taskId === "advanced_documentation") {
    lines.push(
      "- Field guidance: vitalsOnArrival { hr, bp, rr, spo2, o2Delivery, temp }; presentingComplaints (string or string[]); courseInHospital (string); investigations (array of { name, value, unit, status } preserving exact units and marking pending tests status:'pending'); treatmentGiven (ONLY confirmed given treatments, NEVER held/withheld drugs); diagnosisAtDischarge (string[]); dischargeMedications (ONLY confirmed take-home meds — NEVER ER IV infusions or held drugs); disposition (string); vitalsAtDischarge { hr, bp, rr, spo2, o2Delivery, temp }."
    );
  } else if (taskId === "handover_parse") {
    lines.push(
      "- Field guidance: patients is an array with ONE object per eligible patient, each having { bedNo, ageSex, allergies, diagnosis, summary, vitals: { hr, bp, rr, spo2, o2Delivery, temp }, investigations, treatmentGiven, medicationsOrdered, infusions, pendingTasks, disposition }. Strictly isolate each patient's vitals, labs, drugs, and pending tasks — ZERO cross-patient contamination."
    );
  } else if (taskId === "mate_interpret") {
    lines.push(
      "- Field guidance: { conversationalReply, patientReference: { type: 'BED'|'DISPLAY_ID'|'CURRENT'|'RECENT'|'LIST_INDEX'|'NONE', value } | null, tasks: [{ type, accessMode, sourceText, section, targetTab, relativeIndex, reminderMinutes, dependsOnPreviousTask }], needsClarification (boolean), clarificationQuestion (string|null), confidence: 'HIGH'|'MEDIUM'|'LOW' }. If patient target is ambiguous for a WRITE action, set needsClarification: true, provide clarificationQuestion, and do NOT guess a bed or patient ID."
    );
  }

  return lines.join("\n");
}

