/**
 * server/aiEngine/validators.ts
 *
 * Structural + clinical domain validation for the shared Clinical AI Engine.
 * Enforces zero-hallucination, negative-finding preservation, normal-scope
 * preservation, medication status honesty, serial lab preservation,
 * pediatric routing safety, SBAR-label prohibition, and MATE bed-target integrity.
 */

import { validateNarrativeFacts } from "../dischargeFactValidator.ts";
import { isTentativeOrPlannedIntervention } from "../extractionCleanup.ts";
import { clinicalFactsProblem, numbersAreFromCase } from "../caseSummaryHpi.ts";
import { sanitizeInterpretation } from "../../src/mate/mateInterpretationSanitizer.ts";
import { getTaskSchema } from "./schemas.ts";
import type {
  ClinicalAiContext,
  ClinicalAiTaskId,
  ClinicalValidationResult,
} from "./types.ts";

const REFUSAL_PATTERNS: RegExp[] = [
  /\b(?:i\s+cannot|i\s+can't|i\s+am\s+unable\s+to|as\s+an\s+ai|sorry,?\s+i\s+(?:cannot|can't|am\s+not\s+able))\b/i,
  /\b(?:against\s+my\s+safety\s+policy|cannot\s+fulfill\s+this\s+request)\b/i,
];

const PLACEHOLDER_PATTERNS: RegExp[] = [
  /\[insert[^\]]*\]/i,
  /\[patient\s*name\]/i,
  /\[doctor\s*name\]/i,
  /\[hospital\s*name\]/i,
  /\b(?:TBD|N\/A\s+fallback|Patient\s+Name\s+Here)\b/i,
];

const SBAR_LEAK_RE = /(?:^|\n|\s)(?:\[?\s*SBAR\s*\]?|\[[SBAR]\]|Situation\s*:|Background\s*:|Assessment\s*:|Recommendation\s*:)/i;

export function isRefusalText(text: string): boolean {
  if (!text || typeof text !== "string") return false;
  const trimmed = text.trim();
  if (trimmed.length === 0) return true;
  // Refusal usually occurs when model declines instead of returning structured output
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    return REFUSAL_PATTERNS.some((re) => re.test(trimmed));
  }
  return false;
}

export function extractAndParseJson(rawText: string): { ok: true; data: any } | { ok: false; error: string } {
  if (!rawText || typeof rawText !== "string") {
    return { ok: false, error: "Empty response text." };
  }
  let cleaned = rawText.trim();
  // Strip optional markdown JSON fences only
  cleaned = cleaned.replace(/^```(?:json)?\s*\n?/i, "").replace(/\n?```\s*$/i, "").trim();
  if (!cleaned) {
    return { ok: false, error: "Blank JSON payload after cleanup." };
  }
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed === null || typeof parsed !== "object") {
      return { ok: false, error: "Parsed JSON is not an object or array." };
    }
    return { ok: true, data: parsed };
  } catch (err: any) {
    return { ok: false, error: `Malformed JSON: ${err?.message || "parse error"}` };
  }
}

function collectStrings(value: unknown, out: string[] = [], depth: number = 0): string[] {
  if (depth > 6 || value == null) return out;
  if (typeof value === "string") {
    if (value.trim()) out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out, depth + 1);
  } else if (typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) {
      collectStrings(v, out, depth + 1);
    }
  }
  return out;
}

function hasPlaceholderLeak(value: unknown): string | null {
  const strings = collectStrings(value);
  for (const s of strings) {
    for (const pat of PLACEHOLDER_PATTERNS) {
      if (pat.test(s)) return s;
    }
  }
  return null;
}

/**
 * Checks if explicit negative findings in scrubbed source text were flipped to
 * positive assertions or if explicit negative markers (e.g. "no focal deficit",
 * "FAST negative") were dropped/contradicted.
 */
function checkNegativeFindingPreservation(sourceText: string, outputObj: any): string[] {
  const errors: string[] = [];
  const srcLower = sourceText.toLowerCase();
  const outText = collectStrings(outputObj).join(" ").toLowerCase();

  // If source states "no focal neurological deficit" or "no focal deficit", output must not say "focal deficit present"
  if (/\bno\s+focal\s+(?:neurological\s+)?deficit\b/i.test(srcLower)) {
    if (/\bfocal\s+(?:neurological\s+)?deficit\b/i.test(outText) && !/\bno\s+focal\s+(?:neurological\s+)?deficit\b/i.test(outText)) {
      errors.push("Explicit negative finding 'no focal deficit' was flipped into a positive finding.");
    }
  }
  // FAST / EFAST negative must never flip to positive
  if (/\bfast\s+(?:negative|neg|normal)\b/i.test(srcLower) && /\bfast\s+positive\b/i.test(outText)) {
    errors.push("Explicit 'FAST negative' was flipped to positive.");
  }
  // "no chest pain" must not appear as positive symptom "chest pain" without negation
  if (/\bno\s+chest\s+pain\b/i.test(srcLower) && Array.isArray(outputObj?.symptoms)) {
    const posChest = outputObj.symptoms.some(
      (s: any) => typeof s === "string" && /\bchest\s+pain\b/i.test(s) && !/\b(?:no|denies|without|negative)\b/i.test(s)
    );
    if (posChest) {
      errors.push("Negated symptom 'no chest pain' was extracted as a positive symptom.");
    }
  }
  // Allergy honesty: never invent NKDA when allergies not mentioned
  const allergiesMentioned = /\b(?:allerg(?:y|ies)|nkda|no\s+known\s+(?:drug\s+)?allerg)/i.test(srcLower);
  const outAllergy = String(outputObj?.allergies ?? outputObj?.allergy ?? "").trim();
  if (!allergiesMentioned && /\bnkda\b/i.test(outAllergy)) {
    errors.push("Fabricated 'NKDA' when allergies were not documented in source.");
  }
  return errors;
}

/**
 * Checks normal-status scope: e.g., if source says "breathing normal" ONLY,
 * CVS/abdomen/neuro/psych must not be fabricated as "Normal" unless source states all systems normal.
 */
function checkNormalScopePreservation(sourceText: string, outputObj: any): string[] {
  const errors: string[] = [];
  const srcLower = sourceText.toLowerCase();
  const blanketNormal = /\b(?:all\s+systems?\s+normal|systemic\s+exam(?:ination)?\s+normal|normal\s+exam(?:ination)?|primary\s+survey\s+normal)\b/i.test(srcLower);
  if (blanketNormal) return errors;

  const secondary = outputObj?.secondarySurvey || outputObj;
  if (/\bbreathing\s+(?:is\s+)?normal\b/i.test(srcLower) && !/\bcvs\b|\bcardiovascular\b|\bheart\b/i.test(srcLower)) {
    const cvsVal = String(secondary?.cvsExamination || secondary?.cvs || "").trim();
    if (/^normal$/i.test(cvsVal)) {
      errors.push("'breathing normal' expanded into fabricated CVS 'Normal' without CVS documentation.");
    }
  }
  if (!/\bpsych|mental\s+status|mood\b/i.test(srcLower)) {
    const psychVal = String(secondary?.psychologicalAssessment || secondary?.psych || "").trim();
    if (/^normal$/i.test(psychVal)) {
      errors.push("Fabricated Psychological Assessment 'Normal' without documentation.");
    }
  }
  return errors;
}

/**
 * Checks medication status integrity: items clearly documented in source as
 * ordered/planned/held/cancelled/not given must NOT be placed in confirmed administered `drugs`
 * without explicit status preservation.
 */
function checkMedicationHonesty(sourceText: string, outputObj: any): string[] {
  const errors: string[] = [];
  const drugs = Array.isArray(outputObj?.drugs)
    ? outputObj.drugs
    : Array.isArray(outputObj?.treatmentGiven)
      ? outputObj.treatmentGiven
      : [];

  for (const d of drugs) {
    const label = typeof d === "string" ? d : String(d?.drugName || d?.name || "");
    if (!label.trim()) continue;
    const status = typeof d === "object" && d !== null ? String(d.status || "").toLowerCase() : "";
    if (status && ["ordered", "held", "cancelled", "not_given", "planned"].includes(status)) {
      errors.push(`Non-administered medication (${status}: "${label}") appeared in confirmed given list.`);
      continue;
    }
    if (isTentativeOrPlannedIntervention(label)) {
      errors.push(`Tentative/planned intervention "${label}" promoted into confirmed drugs list.`);
      continue;
    }
    // Check if source text explicitly marks this drug name as held/cancelled/not given/ordered
    const drugToken = label
      .replace(/\b(?:inj|tab|cap|syr|iv|im|po|sc|stat|mg|mcg|g|ml)\b\.?/gi, "")
      .trim()
      .split(/\s+/)[0];
    if (drugToken && drugToken.length >= 4) {
      const esc = drugToken.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const negatedInSource = new RegExp(
        `\\b(?:held|withheld|cancelled|canceled|stopped|not\\s+given|never\\s+given|ordered\\s+(?:not\\s+yet\\s+)?for|planned\\s+for)\\b[^.\\n]{0,40}\\b${esc}\\b|` +
          `\\b${esc}\\b[^.\\n]{0,40}\\b(?:held|withheld|cancelled|canceled|not\\s+given|never\\s+given|ordered\\s+not\\s+given)\\b`,
        "i"
      );
      const explicitGivenInSource = new RegExp(
        `\\b(?:given|administered|infused|pushed)\\b[^.\\n]{0,40}\\b${esc}\\b|` +
          `\\b${esc}\\b[^.\\n]{0,40}\\b(?:given|administered|infused|pushed)\\b`,
        "i"
      );
      if (negatedInSource.test(sourceText) && !explicitGivenInSource.test(sourceText)) {
        errors.push(`Source states "${drugToken}" was ordered/held/cancelled/not given, but output listed it as confirmed given.`);
      }
    }
  }
  return errors;
}

/**
 * Checks unsupported findings: ensures key numeric claims (labs/lactate/troponin/vitals)
 * or explicit high-stakes diagnoses weren't fabricated out of thin air when source doesn't contain them.
 */
function checkUnsupportedNumericVitalsAndLabs(sourceText: string, outputObj: any): string[] {
  const errors: string[] = [];
  const srcDigits = new Set((sourceText.match(/\d+(?:\.\d+)?/g) || []).map((n) => String(parseFloat(n))));

  // Check vitals object if present
  const vitals = outputObj?.vitals || outputObj?.vitalsOnArrival || outputObj?.vitalsAtDischarge;
  if (vitals && typeof vitals === "object") {
    for (const key of ["hr", "rr", "spo2", "grbs", "temp"]) {
      const val = vitals[key];
      if (val === null || val === undefined || val === "") continue;
      const matches = String(val).match(/\d+(?:\.\d+)?/g) || [];
      for (const m of matches) {
        if (!srcDigits.has(String(parseFloat(m)))) {
          errors.push(`Unsupported vital ${key}=${val}: number ${m} not found in scrubbed source.`);
        }
      }
    }
    if (vitals.bp && typeof vitals.bp === "string") {
      const bpNums = vitals.bp.match(/\d+/g) || [];
      for (const m of bpNums) {
        if (!srcDigits.has(String(parseFloat(m)))) {
          errors.push(`Unsupported BP ${vitals.bp}: number ${m} not found in scrubbed source.`);
        }
      }
    }
  }

  // Check labs array numeric values
  if (Array.isArray(outputObj?.labs)) {
    for (const lab of outputObj.labs) {
      if (!lab || typeof lab !== "object" || lab.value == null) continue;
      const matches = String(lab.value).match(/\d+(?:\.\d+)?/g) || [];
      for (const m of matches) {
        if (!srcDigits.has(String(parseFloat(m)))) {
          errors.push(`Unsupported lab result ${lab.name}=${lab.value}: value ${m} not in source.`);
        }
      }
    }
  }
  return errors;
}

export function validateCaseSheetExtractionOutput(
  parsed: any,
  scrubbedSource: string,
  context?: ClinicalAiContext
): ClinicalValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const schema = getTaskSchema("case_sheet_extract")!;

  for (const key of schema.requiredTopLevelKeys) {
    if (!(key in parsed)) {
      errors.push(`Missing required extraction field "${key}".`);
    }
  }

  const leak = hasPlaceholderLeak(parsed);
  if (leak) errors.push(`Placeholder text leaked into extraction output: "${leak.slice(0, 60)}"`);

  // Pediatric routing preservation (age <= 16 must NOT acquire adult psychological exam)
  const ageYears =
    context?.patientAgeYears ??
    (typeof parsed?.demographics?.age === "number" ? parsed.demographics.age : null);
  const isPediatric = context?.isPediatric ?? (ageYears !== null && ageYears <= 16);
  if (isPediatric && parsed?.secondarySurvey?.psychologicalAssessment) {
    errors.push("Adult psychologicalAssessment section populated for pediatric patient.");
  }

  // Preserve weight if explicitly documented in source
  const weightMatch = scrubbedSource.match(/\b(\d{1,3}(?:\.\d+)?)\s*kg\b/i);
  if (weightMatch && parsed?.demographics && parsed.demographics.weightKg == null) {
    warnings.push(`Weight ${weightMatch[1]} kg present in source was omitted from demographics.weightKg.`);
  }

  // Preserve O2 delivery context when source mentions oxygen with SpO2
  if (/\b(?:on\s+\d+\s*l|nasal\s+prongs|face\s+mask|nrbm|niv|room\s+air)\b/i.test(scrubbedSource)) {
    const outO2 = String(parsed?.vitals?.o2Delivery || parsed?.primarySurvey?.breathing?.o2delivery || "").trim();
    if (!outO2) {
      warnings.push("Oxygen delivery device documented in source was omitted from vitals/breathing output.");
    }
  }

  errors.push(...checkNegativeFindingPreservation(scrubbedSource, parsed));
  errors.push(...checkNormalScopePreservation(scrubbedSource, parsed));
  errors.push(...checkMedicationHonesty(scrubbedSource, parsed));
  errors.push(...checkUnsupportedNumericVitalsAndLabs(scrubbedSource, parsed));

  return { valid: errors.length === 0, errors, warnings, sanitizedData: parsed };
}

export function validateDischargeSummaryOutput(
  parsed: any,
  scrubbedSource: string,
  context?: ClinicalAiContext
): ClinicalValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const schema = getTaskSchema("discharge_summary")!;

  for (const key of schema.requiredTopLevelKeys) {
    if (!(key in parsed) || parsed[key] === undefined) {
      errors.push(`Missing required discharge summary field "${key}".`);
    }
  }

  const leak = hasPlaceholderLeak(parsed);
  if (leak) errors.push(`Placeholder text leaked into discharge summary: "${leak.slice(0, 60)}"`);

  // Clinical course fact validation reusing server/dischargeFactValidator.ts
  const courseText = typeof parsed?.courseInHospital === "string" ? parsed.courseInHospital : "";
  const sourceMeta = context?.sourceMetadata || {};
  const factCheck = validateNarrativeFacts(courseText, {
    diagnosis: sourceMeta.diagnosis || String(parsed?.diagnosisAtDischarge?.[0] || ""),
    progressNotes: sourceMeta.progressNotes ?? scrubbedSource,
    dischargeInfo: sourceMeta.dischargeInfo ?? { conditionAtDischarge: sourceMeta.conditionAtDischarge },
    dispositionDetails: sourceMeta.dispositionDetails,
    otherProcedures: sourceMeta.otherProcedures,
    consultations: sourceMeta.consultations,
    dispositionAndPlan: sourceMeta.dispositionAndPlan,
  });
  if (!factCheck.valid) {
    errors.push(...factCheck.violations);
  }

  // Verify no numbers invented in course narrative outside source or documented metadata
  const disp = String(parsed?.disposition || "");
  if (/\b(?:admitted|deceased|referred|lama|against\s+medical\s+advice)\b/i.test(disp)) {
    if (Array.isArray(parsed?.dischargeMedications) && parsed.dischargeMedications.length > 0) {
      // Admitted / Deceased / Referred should not fabricate home discharge Rx
      if (!/\bdischarge\s+(?:medications?|rx|prescription|on\s+discharge)\b/i.test(scrubbedSource)) {
        errors.push(`Discharge medications populated despite non-home disposition ("${disp}") and no discharge Rx in source.`);
      }
    }
  }

  errors.push(...checkNegativeFindingPreservation(scrubbedSource, parsed));
  errors.push(...checkUnsupportedNumericVitalsAndLabs(scrubbedSource, parsed));

  return { valid: errors.length === 0, errors, warnings, sanitizedData: parsed };
}

export function validateHandoverOutput(
  taskId: "handover_parse" | "handover_compile" | "handover_refine",
  parsed: any,
  scrubbedSource: string
): ClinicalValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const schema = getTaskSchema(taskId)!;

  for (const key of schema.requiredTopLevelKeys) {
    if (!(key in parsed)) {
      errors.push(`Missing required handover field "${key}".`);
    }
  }

  const leak = hasPlaceholderLeak(parsed);
  if (leak) errors.push(`Placeholder text leaked into handover output: "${leak.slice(0, 60)}"`);

  // Rule 6: NEVER output literal "SBAR" or "Situation:" / "Background:" labels in handover cards
  const allStrings = collectStrings(parsed);
  for (const s of allStrings) {
    if (SBAR_LEAK_RE.test(s)) {
      errors.push(`Prohibited SBAR label leaked in handover text: "${s.slice(0, 60)}"`);
      break;
    }
  }

  const items = Array.isArray(parsed?.patients)
    ? parsed.patients
    : Array.isArray(parsed?.rows)
      ? parsed.rows
      : [];

  for (const row of items) {
    errors.push(...checkMedicationHonesty(scrubbedSource, row));
    errors.push(...checkNegativeFindingPreservation(scrubbedSource, row));
    errors.push(...checkUnsupportedNumericVitalsAndLabs(scrubbedSource, row));
  }

  return { valid: errors.length === 0, errors, warnings, sanitizedData: parsed };
}

export function validateMateInterpretationOutput(
  parsed: any,
  scrubbedSource: string,
  context?: ClinicalAiContext
): ClinicalValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.tasks)) {
    return { valid: false, errors: ["MATE interpretation missing required tasks array."], warnings };
  }

  const sanitized = sanitizeInterpretation(parsed);

  // Patient-target safety check:
  // If clinician explicitly named a bed ("bed 4", "bed 12") that differs from currentBed,
  // interpreter must NOT misbind target to "CURRENT".
  const explicitBedMatch = scrubbedSource.match(/\bbed\s*[-#:]?\s*(\d+[a-z]?)\b/i);
  if (explicitBedMatch) {
    const requestedBed = explicitBedMatch[1].toLowerCase();
    const currentBed = String(context?.currentBed || "").replace(/^bed\s*/i, "").trim().toLowerCase();
    if (currentBed && requestedBed !== currentBed && sanitized.patientReference?.type === "CURRENT") {
      errors.push(
        `Patient-target misbinding: utterance explicitly targeted Bed ${requestedBed}, not current Bed ${currentBed}.`
      );
    }
  }

  // Write task without clear patient reference when multiple/no current patient must clarify
  const hasWriteTask = sanitized.tasks.some((t) => t.accessMode === "WRITE");
  if (
    hasWriteTask &&
    !context?.currentBed &&
    !context?.currentDisplayId &&
    (!sanitized.patientReference || sanitized.patientReference.type === "NONE") &&
    !sanitized.needsClarification
  ) {
    errors.push("Write task emitted without target patient resolution or clarification request.");
  }

  // Never allow reasoning-only Q&A hallucinations inside command router tasks
  const leak = hasPlaceholderLeak(sanitized);
  if (leak) errors.push(`Placeholder leaked into MATE output: "${leak.slice(0, 60)}"`);

  return { valid: errors.length === 0, errors, warnings, sanitizedData: sanitized };
}

export function validateClinicalTaskOutput(
  taskId: ClinicalAiTaskId,
  rawText: string,
  scrubbedSource: string,
  context?: ClinicalAiContext
): ClinicalValidationResult {
  if (isRefusalText(rawText)) {
    return {
      valid: false,
      errors: ["Model returned a refusal or safety declination instead of structured clinical output."],
      warnings: [],
    };
  }

  // Text / Markdown responses (HPI prose, Clinical Q&A, ABG text)
  if (taskId === "case_sheet_hpi") {
    const trimmed = (rawText || "").trim();
    if (!trimmed) return { valid: false, errors: ["Empty HPI output."], warnings: [] };
    if (!numbersAreFromCase(trimmed, scrubbedSource)) {
      return { valid: false, errors: ["HPI introduced numeric value absent from source case."], warnings: [] };
    }
    const problem = clinicalFactsProblem(trimmed, scrubbedSource);
    if (problem) {
      return { valid: false, errors: [`HPI clinical facts check failed: ${problem}`], warnings: [] };
    }
    return { valid: true, errors: [], warnings: [], sanitizedData: { hpi: trimmed } };
  }

  if (taskId === "clinical_qa" || taskId === "case_sheet_clinical_abg") {
    const trimmed = (rawText || "").trim();
    if (!trimmed || trimmed.length < 10) {
      return { valid: false, errors: ["Clinical reasoning response is empty or trivially short."], warnings: [] };
    }
    const leak = hasPlaceholderLeak(trimmed);
    if (leak) return { valid: false, errors: [`Placeholder leaked: "${leak.slice(0, 60)}"`], warnings: [] };
    return { valid: true, errors: [], warnings: [], sanitizedData: { text: trimmed } };
  }

  // JSON-structured tasks
  const parsedRes = extractAndParseJson(rawText);
  if (parsedRes.ok === false) {
    return { valid: false, errors: [parsedRes.error], warnings: [] };
  }

  if (taskId === "case_sheet_extract" || taskId === "mate_clinical_extract") {
    return validateCaseSheetExtractionOutput(parsedRes.data, scrubbedSource, context);
  }
  if (taskId === "discharge_summary") {
    return validateDischargeSummaryOutput(parsedRes.data, scrubbedSource, context);
  }
  if (taskId === "handover_parse" || taskId === "handover_compile" || taskId === "handover_refine") {
    return validateHandoverOutput(taskId, parsedRes.data, scrubbedSource);
  }
  if (taskId === "mate_interpret") {
    return validateMateInterpretationOutput(parsedRes.data, scrubbedSource, context);
  }

  return { valid: true, errors: [], warnings: [], sanitizedData: parsedRes.data };
}
