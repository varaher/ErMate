/**
 * server/aiEngine/validators.ts
 *
 * Structural + clinical domain validation for the shared Clinical AI Engine
 * (AI-01 through AI-14).
 *
 * Reuses ErMate's canonical existing clinical utilities:
 * - server/dischargeFactValidator.ts (validateNarrativeFacts)
 * - server/dischargeSummary.ts (extractExplicitDischargeContext, isMedicationSupportedInContext, sanitizeSummaryDischargeMeds)
 * - server/extractionCleanup.ts (isTentativeOrPlannedIntervention)
 * - server/caseSummaryHpi.ts (clinicalFactsProblem, numbersAreFromCase)
 * - src/utils/handoverModel.ts (classifyMedications, extractLatestVitalsFromCase, extractOxygenDeliveryFromCase)
 * - src/mate/mateInterpretationSanitizer.ts (sanitizeInterpretation)
 * - src/mate/mateTaskValidator.ts (validateAndBuildMateTask)
 * - src/mate/mateWriteTargetGate.ts (hasExplicitPatientReference, isFocusAuthorized, isImplicitPatientReference, shouldAskWhichPatient)
 * - src/mate/matePatientDisambiguator.ts (resolveInterpretedPatient)
 */

import { validateNarrativeFacts } from "../dischargeFactValidator.ts";
import {
  extractExplicitDischargeContext,
  isMedicationSupportedInContext,
  sanitizeSummaryDischargeMeds,
} from "../dischargeSummary.ts";
import { isTentativeOrPlannedIntervention } from "../extractionCleanup.ts";
import { clinicalFactsProblem, numbersAreFromCase } from "../caseSummaryHpi.ts";
import {
  classifyMedications,
  extractLatestVitalsFromCase,
  extractOxygenDeliveryFromCase,
} from "../../src/utils/handoverModel.ts";
import { sanitizeInterpretation } from "../../src/mate/mateInterpretationSanitizer.ts";
import { validateAndBuildMateTask } from "../../src/mate/mateTaskValidator.ts";
import {
  hasExplicitPatientReference,
  isFocusAuthorized,
  isImplicitPatientReference,
  shouldAskWhichPatient,
} from "../../src/mate/mateWriteTargetGate.ts";
import { resolveInterpretedPatient } from "../../src/mate/matePatientDisambiguator.ts";
import { getTaskSchema, validateAgainstJsonSchema } from "./schemas.ts";
import type {
  ClinicalAiContext,
  ClinicalAiTaskId,
  ClinicalValidationResult,
  HandoverSourcePatient,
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

const SBAR_LEAK_RE =
  /(?:^|\n|\s)(?:\[?\s*SBAR\s*\]?|\[[SBAR]\]|Situation\s*:|Background\s*:|Assessment\s*:|Recommendation\s*:)/i;

const NORMAL_ASSERTION_RE =
  /^(?:normal|wnl|nad|unremarkable|clear|patent|intact|normal\s+exam(?:ination)?|within\s+normal\s+limits|no\s+abnormality\s+detected|soft[,\s]+non-?tender|s1\s*,?\s*s2\s*(?:heard|normal)(?:\s*,?\s*no\s+murmurs?)?|bilateral\s+air\s+entry\s+equal|b\/l\s+ae\s+equal|no\s+acute\s+distress)\.?$/i;

const ACUTE_DISCHARGE_MED_BLACKLIST =
  /\b(?:noradrenaline|norepinephrine|dopamine|dobutamine|vasopressin|infusion|iv\s+stat|iv\s+bolus|500\s*ml|1000\s*ml)\b/i;

function escRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function isRefusalText(text: string): boolean {
  if (!text || typeof text !== "string") return false;
  const trimmed = text.trim();
  if (trimmed.length === 0) return true;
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
  } catch {
    return { ok: false, error: "Malformed JSON output from provider." };
  }
}

function collectStrings(value: unknown, out: string[] = [], depth: number = 0): string[] {
  if (depth > 8 || value == null) return out;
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

function hasPlaceholderLeak(value: unknown): boolean {
  const strings = collectStrings(value);
  for (const s of strings) {
    for (const pat of PLACEHOLDER_PATTERNS) {
      if (pat.test(s)) return true;
    }
  }
  return false;
}

// ── AI-01: Detect whether source contains documented clinical facts ─────────

const SOURCE_CLINICAL_FACT_RE =
  /\b(?:hr|pr|bp|rr|spo2|sp\s*o2|temp|grbs|rbs|cbg|gcs|fever|pain|cough|wheeze|dyspnea|dyspnoea|breathless|vomiting|nausea|diarrh|syncope|dizziness|seizure|headache|trauma|injury|bleeding|sepsis|dka|stroke|acs|stemi|nstemi|copd|asthma|pneumonia|fracture|laceration|allerg|nkda|inj\.?|tab\.?|cap\.?|syr\.?|given|administered|ordered|held|troponin|lactate|cbc|hb|wbc|creatinine|ecg|ct|x-?ray|cxr|usg|fast|efast|admitted|discharged|referred|lama|bed\s*\d|monitor|plan|kg|yo|y\/o|months?\s+old|days?\s+old)\b/i;

export function sourceHasDocumentedClinicalFacts(sourceText: string): boolean {
  const t = String(sourceText || "").trim();
  if (t.length < 4) return false;
  return SOURCE_CLINICAL_FACT_RE.test(t);
}

function hasAnyPopulatedValue(obj: unknown, depth: number = 0): boolean {
  if (depth > 6 || obj == null) return false;
  if (typeof obj === "string") return obj.trim().length > 0;
  if (typeof obj === "number") return Number.isFinite(obj);
  if (typeof obj === "boolean") return true;
  if (Array.isArray(obj)) return obj.some((x) => hasAnyPopulatedValue(x, depth + 1));
  if (typeof obj === "object") {
    return Object.values(obj as Record<string, unknown>).some((v) => hasAnyPopulatedValue(v, depth + 1));
  }
  return false;
}

// ── AI-03: Parameter-Bound Vitals & Labs Verification ───────────────────────

interface VitalBoundEvidence {
  hr: Set<string>;
  rr: Set<string>;
  spo2: Set<string>;
  temp: Array<{ val: string; unit: "c" | "f" | "" }>;
  grbs: Set<string>;
  gcs: Set<string>;
  bp: Set<string>;
}

function normNum(n: string): string {
  const cleaned = String(n || "").replace(/,/g, "").trim();
  const f = parseFloat(cleaned);
  return Number.isFinite(f) ? String(f) : cleaned;
}

function extractNumbers(text: string): string[] {
  return (String(text || "").match(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g) || []).map(normNum);
}

function extractParameterBoundVitals(sourceText: string): VitalBoundEvidence {
  const out: VitalBoundEvidence = {
    hr: new Set(),
    rr: new Set(),
    spo2: new Set(),
    temp: [],
    grbs: new Set(),
    gcs: new Set(),
    bp: new Set(),
  };

  // Reuse existing canonical vitals extractor from src/utils/handoverModel.ts
  const canonical = extractLatestVitalsFromCase({ rawText: sourceText });
  for (const obs of canonical.observations) {
    if (obs.hr) {
      const m = obs.hr.match(/\d+(?:\.\d+)?/);
      if (m) out.hr.add(normNum(m[0]));
    }
    if (obs.rr) {
      const m = obs.rr.match(/\d+(?:\.\d+)?/);
      if (m) out.rr.add(normNum(m[0]));
    }
    if (obs.spo2) {
      const m = obs.spo2.match(/\d+(?:\.\d+)?/);
      if (m) out.spo2.add(normNum(m[0]));
    }
    if (obs.grbs) {
      const m = obs.grbs.match(/\d+(?:\.\d+)?/);
      if (m) out.grbs.add(normNum(m[0]));
    }
    if (obs.temp) {
      const m = obs.temp.match(/(\d+(?:\.\d+)?)\s*°?\s*([cf])?/i);
      if (m) out.temp.push({ val: normNum(m[1]), unit: (m[2]?.toLowerCase() as "c" | "f") || "" });
    }
    if (obs.bp) {
      const m = obs.bp.match(/(\d{2,3})\s*\/\s*(\d{2,3})/);
      if (m) out.bp.add(`${parseInt(m[1], 10)}/${parseInt(m[2], 10)}`);
    }
    if (obs.gcs) {
      const m = obs.gcs.match(/\d{1,2}(?:\/15)?/);
      if (m) {
        out.gcs.add(m[0]);
        out.gcs.add(m[0].split("/")[0]);
      }
    }
  }

  // Augment with direct parameter-labeled regex passes so multiple serial values are ALL captured
  const collectMatches = (re: RegExp, target: Set<string>) => {
    let m: RegExpExecArray | null;
    while ((m = re.exec(sourceText)) !== null) {
      target.add(normNum(m[1]));
    }
  };

  collectMatches(/\b(?:hr|pr|pulse(?:\s+rate)?|heart\s+rate)\s*(?:is|was|of|:|=|-|@)?\s*(\d{2,3}(?:\.\d+)?)\b/gi, out.hr);
  collectMatches(/\b(?:rr|resp(?:iratory)?\s+rate|respirations?)\s*(?:is|was|of|:|=|-|@)?\s*(\d{1,2}(?:\.\d+)?)\b/gi, out.rr);
  collectMatches(/\b(?:spo2|sp\s*o2|o2\s*sat(?:uration)?|sat(?:uration)?s?)\s*(?:is|was|of|:|=|-|@)?\s*(\d{2,3}(?:\.\d+)?)\s*%?/gi, out.spo2);
  collectMatches(/\b(?:grbs|rbs|cbg|blood\s+sugar|blood\s+glucose|glucose|bs)\s*(?:is|was|of|:|=|-|@)?\s*(\d{2,4}(?:\.\d+)?)\b/gi, out.grbs);

  let tm: RegExpExecArray | null;
  const tempRe = /\b(?:temp(?:erature)?|t)\s*(?:is|was|of|:|=|-|@)?\s*(\d{2,3}(?:\.\d+)?)\s*(?:°\s*|\s+degrees?\s*)?([cf])?\b/gi;
  while ((tm = tempRe.exec(sourceText)) !== null) {
    const tv = parseFloat(tm[1]);
    if (tv >= 30 && tv <= 112) {
      out.temp.push({ val: normNum(tm[1]), unit: (tm[2]?.toLowerCase() as "c" | "f") || "" });
    }
  }

  let bm: RegExpExecArray | null;
  const bpRe = /\b(?:bp|blood\s+pressure)?\s*(?:is|was|of|:|=|-|@)?\s*(\d{2,3})\s*\/\s*(\d{2,3})\b/gi;
  while ((bm = bpRe.exec(sourceText)) !== null) {
    const sys = parseInt(bm[1], 10);
    const dia = parseInt(bm[2], 10);
    if (sys >= 40 && sys <= 300 && dia >= 20 && dia <= 200) {
      out.bp.add(`${sys}/${dia}`);
    }
  }

  let gm: RegExpExecArray | null;
  const gcsRe = /\bgcs\s*(?:is|was|of|:|=|-|@)?\s*(?:E\dV\dM\d\s*[-=()]?\s*)?(\d{1,2}(?:\/15)?)\b/gi;
  while ((gm = gcsRe.exec(sourceText)) !== null) {
    out.gcs.add(gm[1]);
    out.gcs.add(gm[1].split("/")[0]);
  }

  return out;
}

function normalizeLabUnit(raw: string): string {
  return String(raw || "")
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/µ|μ/g, "u")
    .replace(/\bgms?\/dl\b/g, "g/dl")
    .replace(/\bgms?\/l\b/g, "g/l")
    .replace(/\bmcg\b/g, "ug");
}

const LAB_UNIT_RE =
  /\b(ng\/ml|pg\/ml|mg\/dl|mmol\/l|meq\/l|g\/dl|gms?\/dl|g\/l|gms?\/l|u\/l|iu\/l|k\/ul|\/ul|\/mm3|x10\^?9\/l|mmhg|%|sec|s)\b/gi;

function extractUnitFromText(text: string): string {
  const m = String(text || "").match(
    /\b(ng\/ml|pg\/ml|mg\/dl|mmol\/l|meq\/l|g\/dl|gms?\/dl|g\/l|gms?\/l|u\/l|iu\/l|k\/ul|\/ul|\/mm3|x10\^?9\/l|mmhg|%|sec|s)\b/i
  );
  return m ? normalizeLabUnit(m[1]) : "";
}

function extractAllUnitsFromText(text: string): string[] {
  const units: string[] = [];
  let m: RegExpExecArray | null;
  const re = new RegExp(LAB_UNIT_RE.source, "gi");
  while ((m = re.exec(String(text || ""))) !== null) {
    const u = normalizeLabUnit(m[1]);
    if (u && !units.includes(u)) units.push(u);
  }
  return units;
}

const LAB_SYNONYMS: Record<string, string[]> = {
  troponin: ["troponin", "trop", "hs-trop", "hs trop", "tni", "tnt"],
  lactate: ["lactate", "lac"],
  hb: ["hb", "hgb", "hemoglobin", "haemoglobin"],
  wbc: ["wbc", "tlc", "leukocyte", "leucocyte"],
  platelets: ["platelet", "platelets", "plt"],
  creatinine: ["creatinine", "creat", "cr"],
  sodium: ["sodium", "na", "na+"],
  potassium: ["potassium", "k", "k+"],
  glucose: ["glucose", "grbs", "rbs", "cbg", "blood sugar"],
  ph: ["ph"],
  pco2: ["pco2", "paco2"],
  po2: ["po2", "pao2"],
  hco3: ["hco3", "bicarb", "bicarbonate"],
  crp: ["crp", "c-reactive protein"],
  ddimer: ["d-dimer", "d dimer", "ddimer"],
  bilirubin: ["bilirubin", "bili", "tbil"],
  inr: ["inr"],
};

function labNameAliases(name: string): string[] {
  const lower = name.trim().toLowerCase();
  const baseWords = lower.split(/[\s\-_/()]+/).filter((w) => w.length >= 2);
  const aliases = new Set<string>([lower, ...baseWords]);
  for (const group of Object.values(LAB_SYNONYMS)) {
    if (group.some((g) => lower.includes(g) || baseWords.includes(g))) {
      for (const g of group) aliases.add(g);
    }
  }
  return Array.from(aliases);
}

const MED_ABBREV_DOT_RE =
  /\b(Tab|Inj|Cap|Syp|Syr|Drop|Drops|Oint|Neb|Susp|Sol|Inf|Dr|Mr|Mrs|Ms|Pt|Wt|Temp|No|approx|min|hr|vs)\.(?=\s)/gi;

function splitClinicalClauses(text: string): string[] {
  const protectedText = String(text || "").replace(MED_ABBREV_DOT_RE, "$1\u0000");
  return protectedText
    .split(/\r?\n+|(?<=[.!?])\s+|;\s+/)
    .map((s) => s.replace(/\u0000/g, ".").trim())
    .filter(Boolean);
}

function checkParameterBoundVitalsAndLabs(
  sourceText: string,
  outputObj: any,
  opts?: { otherPatientSources?: string[]; rowLabel?: string }
): string[] {
  const errors: string[] = [];
  const bound = extractParameterBoundVitals(sourceText);
  const otherSources = opts?.otherPatientSources || [];
  const rowTag = opts?.rowLabel ? ` in "${opts.rowLabel}"` : "";

  const otherVitalsBounds = otherSources.map((s) => extractParameterBoundVitals(s));

  const checkVitalBag = (bag: any, labelPrefix: string) => {
    if (!bag || typeof bag !== "object") return;

    const checkScalar = (key: "hr" | "rr" | "spo2" | "grbs", val: unknown) => {
      if (val === null || val === undefined || String(val).trim() === "") return;
      const matches = String(val).match(/\d+(?:\.\d+)?/g) || [];
      for (const m of matches) {
        const nm = normNum(m);
        if (!bound[key].has(nm)) {
          const inOther = otherVitalsBounds.some((ob) => ob[key].has(nm));
          errors.push(
            inOther
              ? `AI-11/AI-03 cross-patient vital mismatch${rowTag}: ${labelPrefix}.${key}=${val} belongs to another patient and is not documented as ${key.toUpperCase()} for this patient.`
              : `AI-03 parameter binding mismatch${rowTag}: ${labelPrefix}.${key}=${val} is not documented as ${key.toUpperCase()} in source.`
          );
        }
      }
    };

    checkScalar("hr", bag.hr);
    checkScalar("rr", bag.rr);
    checkScalar("spo2", bag.spo2);
    checkScalar("grbs", bag.grbs);

    if (bag.temp !== null && bag.temp !== undefined && String(bag.temp).trim() !== "") {
      const m = String(bag.temp).match(/(\d+(?:\.\d+)?)\s*°?\s*([cf])?/i);
      if (m) {
        const val = normNum(m[1]);
        const unit = (m[2]?.toLowerCase() as "c" | "f") || "";
        const matched = bound.temp.some((t) => t.val === val && (!unit || !t.unit || t.unit === unit));
        if (!matched) {
          errors.push(`AI-03 parameter/unit mismatch${rowTag}: ${labelPrefix}.temp=${bag.temp} does not match documented temperature/unit in source.`);
        }
      }
    }

    if (bag.bp && typeof bag.bp === "string" && bag.bp.trim()) {
      const m = bag.bp.match(/(\d{2,3})\s*\/\s*(\d{2,3})/);
      if (!m || !bound.bp.has(`${parseInt(m[1], 10)}/${parseInt(m[2], 10)}`)) {
        const bpKey = m ? `${parseInt(m[1], 10)}/${parseInt(m[2], 10)}` : bag.bp;
        const inOther = m ? otherVitalsBounds.some((ob) => ob.bp.has(bpKey)) : false;
        errors.push(
          inOther
            ? `AI-11/AI-03 cross-patient vital mismatch${rowTag}: ${labelPrefix}.bp=${bag.bp} belongs to another patient.`
            : `AI-03 parameter binding mismatch${rowTag}: ${labelPrefix}.bp=${bag.bp} is not documented as BP in source.`
        );
      }
    }

    if (bag.gcs !== null && bag.gcs !== undefined && String(bag.gcs).trim() !== "") {
      const m = String(bag.gcs).match(/\d{1,2}(?:\/15)?/);
      if (m && !bound.gcs.has(m[0]) && !bound.gcs.has(m[0].split("/")[0])) {
        errors.push(`AI-03 parameter binding mismatch${rowTag}: ${labelPrefix}.gcs=${bag.gcs} is not documented as GCS in source.`);
      }
    }
  };

  if (outputObj?.vitals && typeof outputObj.vitals === "object") checkVitalBag(outputObj.vitals, "vitals");
  if (outputObj?.vitalsOnArrival && typeof outputObj.vitalsOnArrival === "object") {
    checkVitalBag(outputObj.vitalsOnArrival, "vitalsOnArrival");
  }
  if (outputObj?.vitalsAtDischarge && typeof outputObj.vitalsAtDischarge === "object") {
    checkVitalBag(outputObj.vitalsAtDischarge, "vitalsAtDischarge");
  }
  if (Array.isArray(outputObj?.vitalsHistory)) {
    for (let idx = 0; idx < outputObj.vitalsHistory.length; idx++) {
      const vh = outputObj.vitalsHistory[idx];
      if (vh && typeof vh === "object") checkVitalBag(vh, `vitalsHistory[${idx}]`);
    }
  }
  if (outputObj?.primarySurvey && typeof outputObj.primarySurvey === "object") {
    if (outputObj.primarySurvey.breathing) checkVitalBag(outputObj.primarySurvey.breathing, "primarySurvey.breathing");
    if (outputObj.primarySurvey.circulation) checkVitalBag(outputObj.primarySurvey.circulation, "primarySurvey.circulation");
    if (outputObj.primarySurvey.disability) checkVitalBag(outputObj.primarySurvey.disability, "primarySurvey.disability");
    if (outputObj.primarySurvey.exposure) checkVitalBag(outputObj.primarySurvey.exposure, "primarySurvey.exposure");
  }

  // Narrative & string-field vital checks (summary, assessment, ABCDE, progressNotes, vitals string, etc.)
  const narrativeChunks: Array<{ field: string; text: string }> = [];
  const pushNarrative = (field: string, val: unknown) => {
    if (typeof val === "string" && val.trim()) {
      narrativeChunks.push({ field, text: val });
    } else if (Array.isArray(val)) {
      const joined = collectStrings(val).join("; ");
      if (joined.trim()) narrativeChunks.push({ field, text: joined });
    } else if (val && typeof val === "object") {
      const joined = collectStrings(val).join("; ");
      if (joined.trim()) narrativeChunks.push({ field, text: joined });
    }
  };

  if (typeof outputObj?.vitals === "string") pushNarrative("vitals", outputObj.vitals);
  pushNarrative("arrivalVitals", outputObj?.arrivalVitals);
  pushNarrative("vitalsTrend", outputObj?.vitalsTrend);
  pushNarrative("summary", outputObj?.summary);
  pushNarrative("clinicalSummary", outputObj?.clinicalSummary);
  pushNarrative("assessment", outputObj?.assessment);
  pushNarrative("abcde", outputObj?.abcde);
  pushNarrative("secondaryAssessment", outputObj?.secondaryAssessment);
  pushNarrative("progressNotes", outputObj?.progressNotes);
  pushNarrative("done", outputObj?.done);
  pushNarrative("disposition", outputObj?.disposition);
  pushNarrative("diagnosis", outputObj?.diagnosis);
  pushNarrative("provisionalDiagnosis", outputObj?.provisionalDiagnosis);
  pushNarrative("presentingComplaint", outputObj?.presentingComplaint);
  pushNarrative("hpi", outputObj?.hpi);
  pushNarrative("courseInHospital", outputObj?.courseInHospital);
  pushNarrative("investigationsSummary", outputObj?.investigationsSummary);
  if (typeof outputObj?.investigations === "string") {
    pushNarrative("investigations", outputObj.investigations);
  }

  const seenVitalErrKeys = new Set<string>();
  for (const chunk of narrativeChunks) {
    const outBound = extractParameterBoundVitals(chunk.text);
    for (const k of ["hr", "rr", "spo2", "grbs"] as const) {
      for (const v of outBound[k]) {
        if (!bound[k].has(v)) {
          const errKey = `${k}:${v}`;
          if (seenVitalErrKeys.has(errKey)) continue;
          seenVitalErrKeys.add(errKey);
          const inOther = otherVitalsBounds.some((ob) => ob[k].has(v));
          errors.push(
            inOther
              ? `AI-11/AI-03 cross-patient vital mismatch${rowTag}: ${chunk.field} reports ${k.toUpperCase()}=${v}, which belongs to another patient and is not documented for this patient.`
              : `AI-03 parameter binding mismatch${rowTag}: ${chunk.field} reports ${k.toUpperCase()}=${v}, not documented for ${k.toUpperCase()} in source.`
          );
        }
      }
    }
    for (const bp of outBound.bp) {
      if (!bound.bp.has(bp)) {
        const errKey = `bp:${bp}`;
        if (seenVitalErrKeys.has(errKey)) continue;
        seenVitalErrKeys.add(errKey);
        const inOther = otherVitalsBounds.some((ob) => ob.bp.has(bp));
        errors.push(
          inOther
            ? `AI-11/AI-03 cross-patient vital mismatch${rowTag}: ${chunk.field} reports BP=${bp}, which belongs to another patient.`
            : `AI-03 parameter binding mismatch${rowTag}: ${chunk.field} reports BP=${bp}, not documented in source.`
        );
      }
    }
    for (const t of outBound.temp) {
      const matchedTemp = bound.temp.some((st) => st.val === t.val && (!t.unit || !st.unit || st.unit === t.unit));
      if (!matchedTemp) {
        const errKey = `temp:${t.val}${t.unit}`;
        if (seenVitalErrKeys.has(errKey)) continue;
        seenVitalErrKeys.add(errKey);
        errors.push(
          `AI-03 parameter/unit mismatch${rowTag}: ${chunk.field} reports Temp=${t.val}${t.unit ? ` ${t.unit.toUpperCase()}` : ""}, not documented in source.`
        );
      }
    }
    for (const g of outBound.gcs) {
      if (!bound.gcs.has(g) && !bound.gcs.has(g.split("/")[0])) {
        const errKey = `gcs:${g}`;
        if (seenVitalErrKeys.has(errKey)) continue;
        seenVitalErrKeys.add(errKey);
        errors.push(`AI-03 parameter binding mismatch${rowTag}: ${chunk.field} reports GCS=${g}, not documented in source.`);
      }
    }
  }

  // Parameter-bound lab results & event/timestamp pairing (structured + narrative)
  const clauses = splitClinicalClauses(sourceText);
  const otherClauses = otherSources.flatMap((s) => splitClinicalClauses(s));
  const labItems: Array<{ name: string; value: string; unit: string; timestamp: string; origin: string }> = [];

  if (Array.isArray(outputObj?.labs)) {
    for (const lab of outputObj.labs) {
      if (lab && typeof lab === "object" && lab.name && lab.value != null && String(lab.value).trim() !== "") {
        labItems.push({
          name: String(lab.name),
          value: String(lab.value),
          unit: String(lab.unit || extractUnitFromText(String(lab.value)) || ""),
          timestamp: String(lab.timestamp || ""),
          origin: "labs",
        });
      }
    }
  }
  if (Array.isArray(outputObj?.investigations)) {
    for (const inv of outputObj.investigations) {
      if (typeof inv === "string") {
        // e.g. "Lactate 4.2 (10:00)" or "Troponin I 0.08 ng/mL" or "WBC 18400"
        const m = inv.match(
          /^([A-Za-z][A-Za-z0-9\s\-+]{1,28}?)\s*[:=]?\s*([<>≤≥]?\s*(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?:\s*[a-zA-Z/%^0-9]+)?)(?:\s*\(([^)]+)\))?/
        );
        if (m) {
          labItems.push({
            name: m[1].trim(),
            value: m[2].trim(),
            unit: extractUnitFromText(m[2]),
            timestamp: (m[3] || "").trim(),
            origin: "investigations",
          });
        }
      } else if (inv && typeof inv === "object" && inv.name && inv.value != null && String(inv.value).trim() !== "") {
        labItems.push({
          name: String(inv.name),
          value: String(inv.value),
          unit: String(inv.unit || extractUnitFromText(String(inv.value)) || ""),
          timestamp: String(inv.timestamp || ""),
          origin: "investigations",
        });
      }
    }
  }

  // Extract parameter-bound numerical labs from narrative fields (supporting single & serial values + observation times)
  const NARRATIVE_LAB_BOUNDARY_RE =
    /\b(troponin(?:\s*[it])?|hs-?trop(?:onin)?|trop(?:\s*[it])?|lactates?|hb|hgb|hemoglobin|haemoglobin|wbc|tlc|platelets?|plt|creatinine|creat|urea|sodium|na\+|potassium|k\+|pco2|paco2|po2|pao2|hco3|bicarb(?:onate)?|crp|d-?dimer|bilirubin|tbil|inr|procalcitonin|bnp|nt-?probnp|amylase|lipase|hba1c|hr|pr|bp|rr|spo2|temp(?:erature)?|grbs|rbs|gcs)\b/gi;
  const NARRATIVE_LAB_ONLY_RE =
    /^(?:troponin(?:\s*[it])?|hs-?trop(?:onin)?|trop(?:\s*[it])?|lactates?|hb|hgb|hemoglobin|haemoglobin|wbc|tlc|platelets?|plt|creatinine|creat|urea|sodium|na\+|potassium|k\+|pco2|paco2|po2|pao2|hco3|bicarb(?:onate)?|crp|d-?dimer|bilirubin|tbil|inr|procalcitonin|bnp|nt-?probnp|amylase|lipase|hba1c)$/i;

  for (const chunk of narrativeChunks) {
    const subClauses = splitClinicalClauses(chunk.text);
    for (const sc of subClauses) {
      const hits: Array<{ label: string; start: number; end: number; isLab: boolean }> = [];
      let bm: RegExpExecArray | null;
      const bre = new RegExp(NARRATIVE_LAB_BOUNDARY_RE.source, "gi");
      while ((bm = bre.exec(sc)) !== null) {
        hits.push({
          label: bm[1].trim(),
          start: bm.index,
          end: bm.index + bm[0].length,
          isLab: NARRATIVE_LAB_ONLY_RE.test(bm[1].trim()),
        });
      }
      for (let h = 0; h < hits.length; h++) {
        if (!hits[h].isLab) continue;
        const spanEnd = h + 1 < hits.length ? hits[h + 1].start : sc.length;
        const span = sc.slice(hits[h].end, spanEnd);
        const valRe =
          /(?:[<>≤≥]\s*)?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?!\s*:\d{2})(?:\s*(ng\/ml|pg\/ml|mg\/dl|mmol\/l|meq\/l|g\/dl|gms?\/dl|g\/l|gms?\/l|u\/l|iu\/l|k\/ul|\/ul|\/mm3|x10\^?9\/l|mmhg|%|sec))?(?:\s*(?:\(\s*((?:[01]?\d|2[0-3]):[0-5]\d)\s*\)|(?:at|@)\s*((?:[01]?\d|2[0-3]):[0-5]\d)))?/gi;
        let vm: RegExpExecArray | null;
        while ((vm = valRe.exec(span)) !== null) {
          // Ignore numbers directly preceded by time/clock ":" or duration words like "in 2h"
          const prefixBefore = span.slice(Math.max(0, vm.index - 12), vm.index);
          if (/:\s*$/.test(prefixBefore)) continue;
          if (/\b(?:bed|bay|room|resus|cubicle|in|for|x|×|day|hr|hrs|hour|hours|min|mins)\s*$/i.test(prefixBefore)) continue;
          const canonicalLabel = hits[h].label.replace(/s$/i, (s) => (/lactates$/i.test(hits[h].label) ? "" : s));
          labItems.push({
            name: canonicalLabel,
            value: vm[1],
            unit: vm[2] ? normalizeLabUnit(vm[2]) : "",
            timestamp: (vm[3] || vm[4] || "").trim(),
            origin: chunk.field,
          });
        }
      }
    }
  }

  const getLabSpanInClause = (clause: string, aliases: string[]): string => {
    const boundaryMatches: Array<{ label: string; start: number; end: number; matchesTarget: boolean }> = [];
    let bm: RegExpExecArray | null;
    const bre = new RegExp(NARRATIVE_LAB_BOUNDARY_RE.source, "gi");
    while ((bm = bre.exec(clause)) !== null) {
      const tok = bm[1].trim().toLowerCase();
      const matchesTarget = aliases.some(
        (a) =>
          tok === a ||
          tok.replace(/s$/, "") === a ||
          a.includes(tok) ||
          new RegExp(`\\b${escRe(a)}\\b`, "i").test(tok)
      );
      boundaryMatches.push({ label: tok, start: bm.index, end: bm.index + bm[0].length, matchesTarget });
    }
    const spans: string[] = [];
    for (let i = 0; i < boundaryMatches.length; i++) {
      if (!boundaryMatches[i].matchesTarget) continue;
      let end = clause.length;
      for (let j = i + 1; j < boundaryMatches.length; j++) {
        if (!boundaryMatches[j].matchesTarget) {
          end = boundaryMatches[j].start;
          break;
        }
      }
      spans.push(clause.slice(boundaryMatches[i].start, end));
    }
    return spans.length > 0 ? spans.join(" ; ") : clause;
  };

  const isLabSupportedByClauses = (
    item: { name: string; value: string; unit: string; timestamp: string },
    candidateClauses: string[]
  ): boolean => {
    const aliases = labNameAliases(item.name);
    const matchingClauses = candidateClauses.filter((c) => {
      const cl = c.toLowerCase();
      return aliases.some((a) => new RegExp(`\\b${escRe(a)}s?\\b`, "i").test(cl));
    });
    const nums = extractNumbers(item.value);
    if (nums.length === 0) return true;
    if (matchingClauses.length === 0) return false;

    const outUnit = normalizeLabUnit(item.unit || extractUnitFromText(item.value));
    const outClock = item.timestamp.match(/\b((?:[01]?\d|2[0-3]):[0-5]\d)\b/)?.[1] || "";

    for (const clause of matchingClauses) {
      const labSpan = getLabSpanInClause(clause, aliases);
      const spanNums = new Set(extractNumbers(labSpan));
      const allNumsInSpan = nums.every((n) => spanNums.has(n));
      if (!allNumsInSpan) continue;

      // Unit check: compare against units in THIS lab's span (avoiding sibling-lab unit collision)
      if (outUnit) {
        const spanUnits = extractAllUnitsFromText(labSpan);
        if (spanUnits.length > 0 && !spanUnits.includes(outUnit)) continue;
      }

      // Timestamp/event pairing check (e.g. "Lactate 4.2 at 10:00 -> 2.1 at 12:00")
      if (outClock) {
        const targetValNorm = nums[0];
        const serialSegments = labSpan
          .split(/->|→|\bto\b|,\s*(?=repeat|then|later|next|\d)/i)
          .map((s) => s.trim())
          .filter(Boolean);
        const segMatches = (seg: string) => {
          const segNums = new Set(extractNumbers(seg));
          return segNums.has(targetValNorm) && seg.includes(outClock);
        };
        const segOk =
          serialSegments.length > 1 ? serialSegments.some(segMatches) : labSpan.includes(outClock);
        if (!segOk) continue;
      }

      return true;
    }

    return false;
  };

  const seenLabErrKeys = new Set<string>();
  for (const item of labItems) {
    const nums = extractNumbers(item.value);
    if (nums.length === 0) continue;

    if (isLabSupportedByClauses(item, clauses)) continue;

    const errKey = `${item.name.toLowerCase()}:${nums.join(",")}:${item.unit.toLowerCase()}:${item.timestamp}`;
    if (seenLabErrKeys.has(errKey)) continue;
    seenLabErrKeys.add(errKey);

    const inOther = otherClauses.length > 0 && isLabSupportedByClauses(item, otherClauses);
    if (inOther) {
      errors.push(
        `AI-11/AI-03 cross-patient lab mismatch${rowTag}: ${item.origin} reports "${item.name}=${item.value}${item.timestamp ? ` (${item.timestamp})` : ""}", which belongs to another patient and is not documented for this patient.`
      );
    } else {
      errors.push(
        `AI-03 lab binding mismatch${rowTag}: ${item.origin} reports "${item.name}=${item.value}${item.timestamp ? ` (${item.timestamp})` : ""}" not bound to matching lab/unit/event evidence in source.`
      );
    }
  }

  return errors;
}

// ── AI-04 & AI-05: Medication Administration, Dose, Route & Negation Guard ──

function normalizeMedRoute(raw: string): string {
  const t = raw.trim().toLowerCase().replace(/\./g, "");
  if (!t) return "";
  if (/^(?:iv|intravenous|i\/v)$/.test(t)) return "iv";
  if (/^(?:po|oral|orally|per\s+oral|by\s+mouth)$/.test(t)) return "po";
  if (/^(?:im|intramuscular|i\/m)$/.test(t)) return "im";
  if (/^(?:sc|sq|subcut|subcutaneous)$/.test(t)) return "sc";
  if (/^(?:sl|sublingual)$/.test(t)) return "sl";
  if (/^(?:pr|rectal|per\s+rectum)$/.test(t)) return "pr";
  if (/^(?:neb|nebulised|nebulized|inh|inhaled|inhalation)$/.test(t)) return "neb";
  if (/^(?:io|intraosseous)$/.test(t)) return "io";
  return t;
}

function extractRouteToken(text: string): string {
  const m = text.match(
    /\b(intravenous|iv|per\s+oral|by\s+mouth|orally|oral|po|intramuscular|im|subcutaneous|subcut|sc|sq|sublingual|sl|per\s+rectum|rectal|pr|nebulised|nebulized|inhalation|inhaled|inh|neb|intraosseous|io)\b/i
  );
  return m ? normalizeMedRoute(m[1]) : "";
}

interface ParsedDose {
  mgOrBase: number;
  family: "mass" | "vol" | "unit" | "other";
  raw: string;
}

function parseMedDose(text: string): ParsedDose | null {
  const m = text.match(/\b(\d+(?:\.\d+)?)\s*(mcg|µg|ug|mg|g|gm|gms|ml|l|units?|iu|meq|mmol)\b/i);
  if (!m) return null;
  const val = parseFloat(m[1]);
  const u = m[2].toLowerCase().replace(/µ|μ/, "u");
  if (!Number.isFinite(val)) return null;
  if (u === "mcg" || u === "ug") return { mgOrBase: val / 1000, family: "mass", raw: m[0] };
  if (u === "mg") return { mgOrBase: val, family: "mass", raw: m[0] };
  if (u === "g" || u === "gm" || u === "gms") return { mgOrBase: val * 1000, family: "mass", raw: m[0] };
  if (u === "ml") return { mgOrBase: val, family: "vol", raw: m[0] };
  if (u === "l") return { mgOrBase: val * 1000, family: "vol", raw: m[0] };
  if (u === "unit" || u === "units" || u === "iu") return { mgOrBase: val, family: "unit", raw: m[0] };
  return { mgOrBase: val, family: "other", raw: m[0] };
}

function dosesCompatible(a: ParsedDose, b: ParsedDose): boolean {
  if (a.family !== b.family) return false;
  return Math.abs(a.mgOrBase - b.mgOrBase) <= Math.max(0.001, a.mgOrBase * 0.01);
}

function extractDrugCoreToken(label: string): string {
  const cleaned = label
    .replace(/\b(?:inj|tab|cap|syr|syp|susp|iv|im|po|sc|sq|sl|pr|neb|stat|od|bd|tds|qid|sos|prn|mg|mcg|ug|g|gm|ml|units?|iu|given|administered|infused|pushed|started)\b\.?/gi, " ")
    .replace(/\b\d+(?:\.\d+)?\b/g, " ")
    .replace(/[^a-zA-Z0-9\-\s]/g, " ")
    .trim();
  const tokens = cleaned.split(/\s+/).filter((t) => t.length >= 3);
  return tokens[0] || "";
}

/**
 * Splits source into fine-grained medication event clauses so separate doses/routes/events
 * (e.g. "Morphine 2 mg IV given; Morphine 5 mg IV held" or "Paracetamol given, but Morphine not given")
 * are evaluated independently without cross-contaminating affirmative vs negated evidence.
 */
function splitMedEventClauses(sourceText: string): string[] {
  const protectedText = String(sourceText || "").replace(MED_ABBREV_DOT_RE, "$1\u0000");
  return protectedText
    .split(/\r?\n+|(?<=[.!?])\s+|;\s+|,\s+(?=(?:but|however|whereas)\b)/i)
    .flatMap((part) => {
      const restored = part.replace(/\u0000/g, ".");
      // Also split comma-separated independent drug status clauses (e.g. "Ceftriaxone ordered, Metoprolol held")
      const sub = restored.split(/,\s+(?=(?:inj\.?|tab\.?|cap\.?|syr\.?|[A-Z][a-z]{3,})\s+(?:[\d.]+\s*(?:mg|mcg|g|ml)\s*)?(?:iv|po|im|sc)?\s*(?:given|administered|infused|pushed|started|ordered|held|withheld|cancelled|canceled|stopped|not\s+given|never\s+given))/i);
      return sub;
    })
    .map((s) => s.replace(/\u0000/g, ".").trim())
    .filter(Boolean);
}

const CLAUSE_NEGATED_ADMIN_RE =
  /\b(?:not\s+(?:yet\s+)?(?:given|administered|infused|pushed|started)|never\s+(?:given|administered)|wasn't\s+given|was\s+not\s+given|held|with-?held|on\s+hold|hold\b|cancel(?:l)?ed|discontinued|stopped|omitted|refused|declined|avoid(?:ed)?|ordered(?:\s+not\s+given)?|planned(?:\s+for)?|pending|to\s+be\s+(?:given|administered|started)|if\s+(?:needed|required|pain|fever)|prn\b|sos\b)\b/i;

/**
 * Checks whether a single clause contains GENUINE affirmative administration evidence
 * (strictly excluding "not given", "never given", "to be given", "not yet given", etc.).
 */
function clauseHasAffirmativeAdmin(clause: string): boolean {
  // Mask out every negated/prospective administration phrase BEFORE checking for positive verbs!
  const masked = clause
    .replace(
      /\b(?:not|never|wasn't|were\s+not|was\s+not|not\s+yet|to\s+be|may\s+be|should\s+be|will\s+be|planned\s+to\s+be|ordered\s+to\s+be|if\s+needed\s+to\s+be)\s+(?:given|administered|infused|infusing|pushed|injected|started|commenced|running|received|nebuli[sz]ed|loaded)\b/gi,
      "[NEGATED_ADMIN]"
    )
    .replace(/\b(?:ordered|planned|pending|held|with-?held|cancel(?:l)?ed|stopped|refused|declined)\b/gi, "[NON_ADMIN]");

  if (masked.includes("[NEGATED_ADMIN]")) return false;
  return /\b(?:given|administered|infused|infusing|pushed|injected|started|commenced|running|received|nebuli[sz]ed|bolus\s+given|loaded\s+with)\b/i.test(
    masked
  );
}

function checkMedicationHonesty(sourceText: string, outputObj: any): string[] {
  const errors: string[] = [];
  const rawDrugs = Array.isArray(outputObj?.drugs)
    ? outputObj.drugs
    : Array.isArray(outputObj?.treatmentGiven)
      ? outputObj.treatmentGiven
      : typeof outputObj?.treatmentGiven === "string" && outputObj.treatmentGiven.trim()
        ? outputObj.treatmentGiven.split(/;|,/).map((s: string) => s.trim()).filter(Boolean)
        : [];

  if (rawDrugs.length === 0) return errors;

  // Reuse ErMate's canonical classifyMedications() from src/utils/handoverModel.ts
  const normalizedForClassifier = rawDrugs
    .map((d: any) => {
      if (typeof d === "string") {
        const dose = parseMedDose(d)?.raw || "";
        const route = extractRouteToken(d).toUpperCase();
        return { drugName: d, dose, route, status: "given" };
      }
      if (d && typeof d === "object") {
        return {
          drugName: String(d.drugName || d.name || ""),
          dose: String(d.dose || ""),
          route: String(d.route || ""),
          status: String(d.status || "given"),
          instruction: String(d.instruction || ""),
          timeGiven: String(d.timeGiven || ""),
        };
      }
      return null;
    })
    .filter(Boolean) as any[];

  const eventClauses = splitMedEventClauses(sourceText);

  // Cross-check via ErMate's canonical classifyMedications() per item against clauses relevant to that item's dose
  // so distinct doses (e.g. "Morphine 2 mg IV given; Morphine 5 mg IV held") remain independently verifiable.
  for (const normItem of normalizedForClassifier) {
    const core = extractDrugCoreToken(normItem.drugName);
    const itemDose = parseMedDose(`${normItem.dose || ""} ${normItem.drugName || ""}`);
    const relevantClauses = core
      ? eventClauses.filter((c) => {
          if (!new RegExp(`\\b${escRe(core)}\\b`, "i").test(c)) return true;
          if (!itemDose) return true;
          const clauseDose = parseMedDose(c);
          // Exclude clauses explicitly describing a DIFFERENT dose of the same drug
          if (clauseDose && !dosesCompatible(itemDose, clauseDose)) return false;
          return true;
        })
      : eventClauses;
    const classified = classifyMedications([normItem], [{ content: relevantClauses.join(". ") }]);
    for (const bucketName of ["held", "cancelled", "notGiven", "ordered", "contradictory"] as const) {
      if (classified[bucketName].length > 0) {
        errors.push(
          `AI-05 medication status violation: classifyMedications flagged ${bucketName} item(s) inside confirmed administered list.`
        );
      }
    }
  }

  for (const d of rawDrugs) {
    const label =
      typeof d === "string"
        ? d.trim()
        : [d?.drugName || d?.name || "", d?.dose || "", d?.route || ""].filter(Boolean).join(" ").trim();
    if (!label) continue;

    const status = typeof d === "object" && d !== null ? String(d.status || "").toLowerCase() : "";
    if (status && ["ordered", "held", "withheld", "cancelled", "canceled", "stopped", "not_given", "not given", "planned", "pending"].includes(status)) {
      errors.push(`AI-05 non-administered medication status "${status}" appeared in confirmed administered list.`);
      continue;
    }

    if (isTentativeOrPlannedIntervention(label)) {
      errors.push(`AI-04 tentative/planned intervention promoted into confirmed administered drugs list.`);
      continue;
    }

    const drugToken = extractDrugCoreToken(
      typeof d === "string" ? d : String(d?.drugName || d?.name || "")
    );
    if (!drugToken || drugToken.length < 3) continue;

    const drugRe = new RegExp(`\\b${escRe(drugToken)}\\b`, "i");
    const matchingClauses = eventClauses.filter((c) => drugRe.test(c));

    // AI-04: Drug MUST exist in source!
    if (matchingClauses.length === 0) {
      errors.push(`AI-04 unsupported administered medication "${drugToken}" is not documented in source.`);
      continue;
    }

    const outDose = parseMedDose(typeof d === "string" ? d : `${d?.dose || ""} ${d?.drugName || d?.name || ""}`);
    const outRoute = normalizeMedRoute(typeof d === "string" ? extractRouteToken(d) : String(d?.route || extractRouteToken(label)));

    // Find clauses mentioning this drug that provide GENUINE affirmative administration evidence
    const positiveClauses = matchingClauses.filter((c) => clauseHasAffirmativeAdmin(c) && !CLAUSE_NEGATED_ADMIN_RE.test(c));
    const negatedClauses = matchingClauses.filter((c) => CLAUSE_NEGATED_ADMIN_RE.test(c) || !clauseHasAffirmativeAdmin(c));

    // AI-05: If NO clause affirms administration (e.g. "Morphine not given" or "Ceftriaxone ordered"), reject!
    if (positiveClauses.length === 0) {
      errors.push(`AI-05 medication "${drugToken}" lacks affirmative administration evidence in source (documented as negated/ordered/held or unconfirmed).`);
      continue;
    }

    // AI-04 & AI-05: Validate dose and route specifically against positive-administration clauses (preserving separate dose/route events)
    const matchingPositiveClause = positiveClauses.find((clause) => {
      const clauseDose = parseMedDose(clause);
      const clauseRoute = extractRouteToken(clause);

      if (outDose) {
        if (!clauseDose || !dosesCompatible(outDose, clauseDose)) return false;
      }
      if (outRoute) {
        if (!clauseRoute || clauseRoute !== outRoute) return false;
      }
      return true;
    });

    if (!matchingPositiveClause) {
      // Check whether this specific dose/route was actually negated/held in another clause!
      const wasNegatedSpecific = negatedClauses.some((clause) => {
        const cd = parseMedDose(clause);
        const cr = extractRouteToken(clause);
        return (!outDose || (cd && dosesCompatible(outDose, cd))) && (!outRoute || !cr || cr === outRoute);
      });
      if (wasNegatedSpecific) {
        errors.push(`AI-05 medication event "${drugToken}" (${outDose?.raw || "unspecified dose"} ${outRoute || ""}) was negated/held in source.`);
      } else {
        errors.push(`AI-04 unsupported dose or route for administered medication "${drugToken}" (dose=${outDose?.raw || "none"}, route=${outRoute || "none"}).`);
      }
    }
  }

  return errors;
}

// ── AI-06: Exam Normalcy Scope & Adult/Pediatric Rules ──────────────────────

interface ExamDomainRule {
  fieldNames: string[];
  label: string;
  sourceDocRe: RegExp;
  coveredByBlanket: "primary" | "secondary" | "systemic" | "psych_only";
}

const EXAM_DOMAINS: ExamDomainRule[] = [
  {
    fieldNames: ["generalExamination", "general"],
    label: "General Examination",
    sourceDocRe: /\b(?:general\s+exam(?:ination)?|pallor|icterus|cyanosis|clubbing|lymphadenopathy|well[- ]appearing|alert\s+and\s+oriented|conscious)\b/i,
    coveredByBlanket: "secondary",
  },
  {
    fieldNames: ["cvsExamination", "cvs", "cardiovascular"],
    label: "CVS 'Normal'",
    sourceDocRe: /\b(?:cvs|cardiovascular|heart\s+sounds?|s1\s*,?\s*s2|murmur|precordium|jvp|cardiac\s+exam)\b/i,
    coveredByBlanket: "systemic",
  },
  {
    fieldNames: ["respiratoryExamination", "respiratory", "rs", "chest"],
    label: "Respiratory Examination",
    sourceDocRe: /\b(?:respiratory|rs\b|chest\b|lungs?|breath\s+sounds?|air\s+entry|wheeze|crepitations?|crackles?|rhonchi|breathing)\b/i,
    coveredByBlanket: "systemic",
  },
  {
    fieldNames: ["abdomenExamination", "abdomen", "pa"],
    label: "Abdomen Examination",
    sourceDocRe: /\b(?:abdomen|abdominal|p\/a\b|bowel\s+sounds?|soft[,\s]+non-?tender|tenderness|guarding|rigidity|organomegaly)\b/i,
    coveredByBlanket: "systemic",
  },
  {
    fieldNames: ["cnsExamination", "cns", "neuro", "neurological"],
    label: "CNS Examination",
    sourceDocRe: /\b(?:cns\b|neuro(?:logical)?|cranial|motor|sensory|reflex|focal\s+(?:neurological\s+)?deficit|pupils?|gcs|meningeal|neck\s+stiffness)\b/i,
    coveredByBlanket: "systemic",
  },
  {
    fieldNames: ["extremitiesExamination", "extremities", "msk"],
    label: "Extremities Examination",
    sourceDocRe: /\b(?:extremities|limbs?|peripheral\s+pulses?|calf|edema|oedema|deformity|capillary\s+refill)\b/i,
    coveredByBlanket: "secondary",
  },
  {
    fieldNames: ["psychologicalAssessment", "psych", "mentalStatus"],
    label: "Psychological Assessment",
    sourceDocRe: /\b(?:psych(?:iatric|ological)?|mental\s+status|mse\b|mood\b|affect\b|suicidal|behavio[u]?r)\b/i,
    coveredByBlanket: "psych_only",
  },
];

const PRIMARY_SURVEY_DOMAINS: Array<{ key: string; sourceDocRe: RegExp }> = [
  { key: "airway", sourceDocRe: /\b(?:airway|patent|stridor|cry|talking|speaking\s+in\s+sentences|intubated)\b/i },
  { key: "breathing", sourceDocRe: /\b(?:breathing|air\s+entry|work\s+of\s+breathing|spo2|sp\s*o2|\brr\b|wheeze|chest|lungs?)\b/i },
  { key: "circulation", sourceDocRe: /\b(?:circulation|crt|capillary\s+refill|pulses?|\bbp\b|\bhr\b|perfusion|skin\s+colou?r)\b/i },
  { key: "disability", sourceDocRe: /\b(?:disability|gcs|avpu|pupils?|grbs|rbs|alert|drowsy|unresponsive|focal\s+deficit)\b/i },
  { key: "exposure", sourceDocRe: /\b(?:exposure|temp(?:erature)?|rash|log\s*roll|deformity|injury|bruis)\b/i },
];

function checkNormalScopePreservation(
  sourceText: string,
  outputObj: any,
  isPediatric: boolean
): string[] {
  const errors: string[] = [];
  const srcLower = sourceText.toLowerCase();

  const blanketAllSystems = /\b(?:all\s+systems?\s+normal|systemic\s+exam(?:ination)?\s+normal|general\s+and\s+systemic\s+exam(?:ination)?\s+normal)\b/i.test(srcLower);
  const blanketSecondary = /\bsecondary\s+survey\s+normal\b/i.test(srcLower);
  const blanketPrimary = /\b(?:primary\s+survey\s+normal|abcde\s+normal)\b/i.test(srcLower);

  // Check secondary survey / top-level exam fields
  const secondary = outputObj?.secondarySurvey && typeof outputObj.secondarySurvey === "object"
    ? outputObj.secondarySurvey
    : {};

  for (const dom of EXAM_DOMAINS) {
    for (const fn of dom.fieldNames) {
      const val = secondary[fn] ?? outputObj?.[fn];
      if (typeof val !== "string" || !val.trim()) continue;

      if (dom.coveredByBlanket === "psych_only") {
        if (isPediatric) {
          errors.push("AI-06 pediatric routing violation: adult psychologicalAssessment populated for pediatric patient.");
          continue;
        }
        if (NORMAL_ASSERTION_RE.test(val.trim()) && !dom.sourceDocRe.test(srcLower)) {
          errors.push("AI-06 normal scope violation: fabricated Psychological Assessment 'Normal' without documentation.");
        }
        continue;
      }

      if (!NORMAL_ASSERTION_RE.test(val.trim())) continue;

      const permittedByBlanket =
        (dom.coveredByBlanket === "systemic" && (blanketAllSystems || blanketSecondary)) ||
        (dom.coveredByBlanket === "secondary" && (blanketSecondary || blanketAllSystems));

      if (!permittedByBlanket && !dom.sourceDocRe.test(srcLower)) {
        errors.push(`AI-06 normal scope violation: fabricated ${dom.label} without documented examination in source.`);
      }
    }
  }

  // Check generalAndSystemicExam on discharge summary
  if (typeof outputObj?.generalAndSystemicExam === "string" && NORMAL_ASSERTION_RE.test(outputObj.generalAndSystemicExam.trim())) {
    const anyExamDoc =
      blanketAllSystems ||
      blanketSecondary ||
      EXAM_DOMAINS.some((d) => d.coveredByBlanket !== "psych_only" && d.sourceDocRe.test(srcLower));
    if (!anyExamDoc) {
      errors.push("AI-06 normal scope violation: generalAndSystemicExam populated as normal without documented examination.");
    }
  }

  // Check primarySurvey domains
  if (outputObj?.primarySurvey && typeof outputObj.primarySurvey === "object" && !blanketPrimary) {
    for (const pd of PRIMARY_SURVEY_DOMAINS) {
      const entry = outputObj.primarySurvey[pd.key];
      if (entry == null) continue;
      const textVal =
        typeof entry === "string"
          ? entry.trim()
          : typeof entry === "object" && typeof entry.status === "string"
            ? entry.status.trim()
            : "";
      if (textVal && NORMAL_ASSERTION_RE.test(textVal) && !pd.sourceDocRe.test(srcLower)) {
        errors.push(`AI-06 normal scope violation: primarySurvey.${pd.key} populated as "${textVal}" without documented assessment in source.`);
      }
    }
  }

  return errors;
}

// ── AI-07: Source-Anchored Age, Age Unit, Pediatric Routing & Weight ────────

interface ParsedSourceAge {
  value: number;
  unit: "days" | "weeks" | "months" | "years";
  ageYearsApprox: number;
  isPediatric: boolean;
}

function normalizeAgeUnit(u?: string | null): "days" | "weeks" | "months" | "years" | null {
  if (!u || typeof u !== "string") return null;
  const l = u.trim().toLowerCase();
  if (/^(?:d|day|days)$/.test(l)) return "days";
  if (/^(?:w|wk|wks|week|weeks)$/.test(l)) return "weeks";
  if (/^(?:mo|mos|mth|mths|month|months|m)$/.test(l)) return "months";
  if (/^(?:y|yr|yrs|yo|y\/o|year|years)$/.test(l)) return "years";
  return null;
}

export function extractSourceAge(sourceText: string): ParsedSourceAge | null {
  const s = String(sourceText || "");

  // Neonatal / days (e.g., "5dM", "5dF", "5-day-old", "5 days old", "Age: 4 days")
  let m =
    s.match(/\b(\d{1,4})\s*(?:-?\s*days?\s*old|d\s*[mf]\b|d\s+old\b)/i) ||
    s.match(/\bage\s*[:=]?\s*(\d{1,4})\s*(?:days?|d)\b/i) ||
    s.match(/\b(\d{1,4})\s*(?:days?|d)\s+(?:old|neonate|newborn|infant|baby|boy|girl|male|female)\b/i);
  if (m) {
    const v = parseInt(m[1], 10);
    const approxYears = v / 365.25;
    return { value: v, unit: "days", ageYearsApprox: approxYears, isPediatric: Math.floor(approxYears) <= 16 };
  }

  // Weeks (e.g., "3-week-old", "3 weeks old", "3wM", "Age: 3 weeks")
  m =
    s.match(/\b(\d{1,3})\s*(?:-?\s*weeks?\s*old|w\s*[mf]\b|wks?\s*old\b)/i) ||
    s.match(/\bage\s*[:=]?\s*(\d{1,3})\s*(?:weeks?|wks?|w)\b/i);
  if (m) {
    const v = parseInt(m[1], 10);
    const approxYears = v / 52.1429;
    return { value: v, unit: "weeks", ageYearsApprox: approxYears, isPediatric: Math.floor(approxYears) <= 16 };
  }

  // Months (e.g., "4moF", "4-month-old", "4 months old", "6 mo infant", "216 months", "Age: 4 months")
  m =
    s.match(/\b(\d{1,3})\s*(?:-?\s*months?\s*old|months?\b(?:\s*(?:old|infant|baby|boy|girl|male|female))?|mos?\s*[mf]\b|mo\b(?:\s*(?:old|infant|baby|boy|girl|male|female))?)/i) ||
    s.match(/\bage\s*[:=]?\s*(\d{1,3})\s*(?:months?|mos?|mths?|mo)\b/i);
  if (m) {
    const v = parseInt(m[1], 10);
    const approxYears = v / 12;
    return { value: v, unit: "months", ageYearsApprox: approxYears, isPediatric: Math.floor(approxYears) <= 16 };
  }

  // Years (e.g., "6yo", "6 y/o", "6-year-old", "54M", "54/F", "Age: 54", "Age: 54 years")
  m =
    s.match(/\b(\d{1,3})\s*(?:-?\s*(?:years?[-\s]*old|y\/o|yo|yrs?[-\s]*old))\b/i) ||
    s.match(/(?<![.\d])\b(\d{1,3})\s*\/?\s*([MF])\b/) ||
    s.match(/\bage\s*[:=]?\s*(\d{1,3})\s*(?:y|yr|yrs|years?)?\b/i);
  if (m) {
    const v = parseInt(m[1], 10);
    if (v >= 0 && v <= 125) {
      return { value: v, unit: "years", ageYearsApprox: v, isPediatric: v <= 16 };
    }
  }

  // Explicit pediatric keywords without numeric age
  if (/\b(?:neonate|newborn|infant|toddler|pediatric|paediatric)\b/i.test(s)) {
    return { value: 0, unit: "months", ageYearsApprox: 0, isPediatric: true };
  }

  return null;
}

function extractSourceWeightsKg(sourceText: string): number[] {
  const weights: number[] = [];
  let m: RegExpExecArray | null;
  const kgRe = /\b(\d{1,3}(?:\.\d+)?)\s*kg\b/gi;
  while ((m = kgRe.exec(sourceText)) !== null) {
    const v = parseFloat(m[1]);
    if (Number.isFinite(v) && v > 0 && v <= 300) weights.push(v);
  }
  const gRe = /\b(?:wt|weight|weighing)\s*[:=]?\s*(\d{3,4})\s*g(?:m|ms|rams?)?\b/gi;
  while ((m = gRe.exec(sourceText)) !== null) {
    const v = parseFloat(m[1]) / 1000;
    if (Number.isFinite(v) && v > 0 && v <= 50) weights.push(Math.round(v * 1000) / 1000);
  }
  return weights;
}

function checkDemographicsAndPediatricSafety(
  sourceText: string,
  outputObj: any,
  context?: ClinicalAiContext
): { errors: string[]; effectiveIsPediatric: boolean; sourceWeightKg: number | null } {
  const errors: string[] = [];
  const srcAge = extractSourceAge(sourceText);
  const srcWeights = extractSourceWeightsKg(sourceText);
  const sourceWeightKg = srcWeights.length > 0 ? srcWeights[0] : null;

  // NEVER infer adulthood from model output to bypass pediatric restrictions!
  // Established numeric age in context uses locked 0–16 inclusive pediatric cutoff.
  const establishedYears =
    typeof context?.establishedDemographics?.age === "number" && Number.isFinite(context.establishedDemographics.age)
      ? context.establishedDemographics.ageUnit === "months"
        ? Math.floor(context.establishedDemographics.age / 12)
        : context.establishedDemographics.ageUnit === "weeks"
        ? Math.floor(context.establishedDemographics.age / 52.1429)
        : context.establishedDemographics.ageUnit === "days"
        ? Math.floor(context.establishedDemographics.age / 365.25)
        : context.establishedDemographics.age
      : typeof context?.patientAgeYears === "number" && Number.isFinite(context.patientAgeYears)
      ? context.patientAgeUnit === "months"
        ? Math.floor(context.patientAgeYears / 12)
        : context.patientAgeUnit === "weeks"
        ? Math.floor(context.patientAgeYears / 52.1429)
        : context.patientAgeUnit === "days"
        ? Math.floor(context.patientAgeYears / 365.25)
        : context.patientAgeYears
      : null;

  const ctxPed =
    establishedYears !== null
      ? establishedYears >= 0 && establishedYears <= 16
      : context?.isPediatric === true ||
        (context?.patientAgeUnit != null && context.patientAgeUnit !== "years");
  const effectiveIsPediatric = establishedYears !== null ? ctxPed : ctxPed || (srcAge ? srcAge.isPediatric : false);

  const demo = outputObj?.demographics;
  if (demo && typeof demo === "object") {
    const outAge = typeof demo.age === "number" && Number.isFinite(demo.age) ? demo.age : null;
    const outUnit = normalizeAgeUnit(demo.ageUnit);

    if (srcAge && srcAge.value > 0) {
      // Neonatal/infant age in days, weeks, or months MUST preserve value AND unit!
      if (srcAge.unit === "days" || srcAge.unit === "weeks" || srcAge.unit === "months") {
        if (outAge !== null) {
          if (outAge !== srcAge.value || outUnit !== srcAge.unit) {
            errors.push(
              `AI-07 neonatal/infant age preservation failed: source documents ${srcAge.value} ${srcAge.unit}, output returned ${outAge} ${demo.ageUnit || "(missing unit)"}.`
            );
          }
        }
      } else if (srcAge.unit === "years" && outAge !== null) {
        if (outAge !== srcAge.value) {
          errors.push(`AI-07 age mismatch: source documents ${srcAge.value} years, output returned ${outAge}.`);
        }
        if (outUnit && outUnit !== "years") {
          errors.push(`AI-07 age unit mismatch: source documents years, output returned "${demo.ageUnit}".`);
        }
      }
    } else if (outAge !== null) {
      // Output invented an age not present in source or context
      const ctxAge = context?.patientAgeYears;
      if (ctxAge == null || outAge !== ctxAge) {
        errors.push(`AI-07 unsupported age: output returned age=${outAge} not documented in source.`);
      }
    }

    // Weight validation
    if (typeof demo.weightKg === "number" && Number.isFinite(demo.weightKg)) {
      if (srcWeights.length === 0) {
        errors.push(`AI-07 unsupported weight: weightKg=${demo.weightKg} not documented in source.`);
      } else if (!srcWeights.some((w) => Math.abs(w - demo.weightKg) <= 0.1)) {
        errors.push(`AI-07 weight mismatch: output weightKg=${demo.weightKg} does not match documented source weight.`);
      }
    }
  }

  // Pediatric psychologicalAssessment block (applies even if model lied about age!)
  if (
    effectiveIsPediatric &&
    (outputObj?.secondarySurvey?.psychologicalAssessment || outputObj?.psychologicalAssessment)
  ) {
    errors.push("AI-07/AI-06 pediatric routing violation: adult psychologicalAssessment populated for pediatric patient.");
  }

  return { errors, effectiveIsPediatric, sourceWeightKg };
}

// ── AI-14: Allergies, Negative Findings & Material Information Preservation ──

function extractDocumentedAllergyTokens(sourceText: string): {
  documented: boolean;
  isNkda: boolean;
  allergens: string[];
} {
  const s = String(sourceText || "");
  if (/\b(?:nkda|no\s+known\s+(?:drug\s+)?allerg(?:y|ies)|no\s+drug\s+allerg(?:y|ies))\b/i.test(s)) {
    return { documented: true, isNkda: true, allergens: [] };
  }
  const allergens: string[] = [];
  let m: RegExpExecArray | null;
  const re1 = /\b(?:allerg(?:y|ies|ic)\s*(?:to|:|=|-)?)\s+([A-Za-z][A-Za-z0-9\s/-]{2,35})(?=[.,;\n]|$)/gi;
  while ((m = re1.exec(s)) !== null) {
    const val = m[1].trim();
    if (val && !/^(?:none|nil|no|unknown|not\s+documented)$/i.test(val)) {
      allergens.push(val);
    }
  }
  const re2 = /\b([A-Za-z]{4,20})\s+(?:allergy|anaphylaxis)\b/gi;
  while ((m = re2.exec(s)) !== null) {
    const tok = m[1].trim();
    if (!/^(?:drug|food|known|severe|mild|past|history|with|no)$/i.test(tok)) {
      allergens.push(tok);
    }
  }
  return { documented: allergens.length > 0, isNkda: false, allergens };
}

function checkNegativeFindingsAndAllergyPreservation(sourceText: string, outputObj: any): string[] {
  const errors: string[] = [];
  const srcLower = sourceText.toLowerCase();
  const outText = collectStrings(outputObj).join(" ").toLowerCase();

  // 1. Negative finding preservation (must neither flip to positive NOR be silently dropped!)
  const trackedNegatives: Array<{ srcRe: RegExp; posRe: RegExp; keepNegRe: RegExp; label: string }> = [
    {
      srcRe: /\bno\s+focal\s+(?:neurological\s+)?deficit\b/i,
      posRe: /\bfocal\s+(?:neurological\s+)?deficit\b/i,
      keepNegRe: /\b(?:no|without|nil|absent)\s+focal\s+(?:neurological\s+)?deficit\b/i,
      label: "no focal deficit",
    },
    {
      srcRe: /\b(?:e?fast)\s+(?:negative|neg)\b/i,
      posRe: /\b(?:e?fast)\s+positive\b/i,
      keepNegRe: /\b(?:e?fast)\s*(?:is|was|:|-)?\s*(?:negative|neg|normal)\b|\bnegative\b/i,
      label: "FAST negative",
    },
    {
      srcRe: /\b(?:no|denies)\s+chest\s+pain\b/i,
      posRe: /\bchest\s+pain\b/i,
      keepNegRe: /\b(?:no|denies|without|negative\s+for)\s+chest\s+pain\b/i,
      label: "no chest pain",
    },
    {
      srcRe: /\bno\s+neck\s+stiffness\b/i,
      posRe: /\bneck\s+stiffness\b/i,
      keepNegRe: /\b(?:no|without|absent)\s+neck\s+stiffness\b/i,
      label: "no neck stiffness",
    },
  ];

  for (const neg of trackedNegatives) {
    if (!neg.srcRe.test(srcLower)) continue;
    // Check flip
    if (neg.posRe.test(outText) && !neg.keepNegRe.test(outText)) {
      errors.push(`AI-14 negative finding flipped: explicit '${neg.label}' was turned into a positive finding.`);
      continue;
    }
    // Check silent omission (for no focal deficit, FAST negative, no neck stiffness, no chest pain)
    if (!neg.keepNegRe.test(outText)) {
      errors.push(`AI-14 negative finding omitted: explicit '${neg.label}' documented in source was dropped from output.`);
    }
  }

  // Extra symptom check: "no chest pain" must never appear as positive symptom "chest pain"
  if (/\bno\s+chest\s+pain\b/i.test(srcLower) && Array.isArray(outputObj?.symptoms)) {
    const posChest = outputObj.symptoms.some(
      (s: any) => typeof s === "string" && /\bchest\s+pain\b/i.test(s) && !/\b(?:no|denies|without|negative)\b/i.test(s)
    );
    if (posChest) {
      errors.push("AI-14 negated symptom 'no chest pain' was extracted as a positive symptom.");
    }
  }

  // 2. Allergy honesty & preservation
  const allergyInfo = extractDocumentedAllergyTokens(sourceText);
  const outAllergy = String(outputObj?.allergies ?? outputObj?.allergy ?? "").trim();

  if (!allergyInfo.documented && /\bnkda\b/i.test(outAllergy)) {
    errors.push("AI-14 fabricated 'NKDA' when allergies were not documented in source.");
  }

  if (allergyInfo.documented) {
    if (allergyInfo.isNkda) {
      if (!/\b(?:nkda|no\s+known\s+(?:drug\s+)?allerg|no\s+drug\s+allerg)\b/i.test(outText)) {
        errors.push("AI-14 explicitly documented NKDA was omitted from output.");
      }
    } else {
      for (const allergen of allergyInfo.allergens) {
        const keyWord = allergen.split(/\s+/).find((w) => w.length >= 4) || allergen;
        if (!new RegExp(`\\b${escRe(keyWord)}\\b`, "i").test(outText)) {
          errors.push(`AI-14 explicitly documented allergy ("${keyWord}") was omitted from output.`);
        }
      }
    }
  }

  return errors;
}

// ── AI-18: Clinical Extraction Completeness Verification ────────────────────

interface CompletenessCheckResult {
  missingFacts: string[];
  errors: string[];
}

function collectOutputTextLower(outputObj: any): string {
  return collectStrings(outputObj)
    .concat(
      outputObj && typeof outputObj === "object"
        ? JSON.stringify(outputObj)
            .replace(/[{}\[\]"]/g, " ")
            .replace(/,/g, " ")
        : ""
    )
    .join(" ")
    .toLowerCase();
}

function outputHasNumericVital(
  outputObj: any,
  param: "hr" | "rr" | "spo2" | "temp" | "grbs" | "gcs",
  valStr: string,
  narrativeBound?: VitalBoundEvidence | null
): boolean {
  const v = outputObj?.vitals && typeof outputObj.vitals === "object" ? outputObj.vitals : {};
  const ps = outputObj?.primarySurvey || {};
  const candidates: unknown[] = [v[param]];
  if (param === "hr") candidates.push(ps?.circulation?.hr);
  if (param === "rr") candidates.push(ps?.breathing?.rr);
  if (param === "spo2") candidates.push(ps?.breathing?.spo2);
  if (param === "temp") candidates.push(ps?.exposure?.temp);
  if (param === "grbs") candidates.push(ps?.disability?.grbs);
  if (param === "gcs") candidates.push(ps?.disability?.gcs, ps?.disability?.gcsTotal);
  if (Array.isArray(outputObj?.vitalsHistory)) {
    for (const vh of outputObj.vitalsHistory) {
      if (vh && typeof vh === "object") candidates.push(vh[param]);
    }
  }
  const targetNum = parseFloat(valStr);
  for (const c of candidates) {
    if (c === null || c === undefined || c === "") continue;
    const cs = String(c).toLowerCase();
    if (cs.includes(valStr.toLowerCase())) return true;
    const cn = parseFloat(cs.replace(/[^0-9.\-]/g, ""));
    if (Number.isFinite(targetNum) && Number.isFinite(cn) && Math.abs(cn - targetNum) < 0.05) return true;
  }
  if (narrativeBound) {
    const targetNorm = normNum(valStr);
    if (param === "temp") {
      if (narrativeBound.temp.some((t) => t.val === targetNorm || (Number.isFinite(targetNum) && Math.abs(parseFloat(t.val) - targetNum) < 0.05))) {
        return true;
      }
    } else if (param === "gcs") {
      if (narrativeBound.gcs.has(valStr) || narrativeBound.gcs.has(valStr.split("/")[0])) return true;
    } else if (narrativeBound[param].has(targetNorm)) {
      return true;
    }
  }
  return false;
}

function outputHasBpVital(outputObj: any, bpPair: string, narrativeBound?: VitalBoundEvidence | null): boolean {
  const v = outputObj?.vitals && typeof outputObj.vitals === "object" ? outputObj.vitals : {};
  const ps = outputObj?.primarySurvey || {};
  const norm = bpPair.replace(/\s+/g, "");
  const candidates: string[] = [];
  if (v.bp != null) candidates.push(String(v.bp).replace(/\s+/g, ""));
  if (ps?.circulation?.bp != null) candidates.push(String(ps.circulation.bp).replace(/\s+/g, ""));
  if (ps?.circulation?.sbp != null && ps?.circulation?.dbp != null) {
    candidates.push(`${ps.circulation.sbp}/${ps.circulation.dbp}`.replace(/\s+/g, ""));
  }
  if (Array.isArray(outputObj?.vitalsHistory)) {
    for (const vh of outputObj.vitalsHistory) {
      if (vh?.bp != null) candidates.push(String(vh.bp).replace(/\s+/g, ""));
    }
  }
  if (candidates.some((c) => c.includes(norm))) return true;
  if (narrativeBound && narrativeBound.bp.has(norm)) return true;
  return false;
}

/**
 * AI-18: Source-to-output completeness check across explicitly documented clinical domains:
 *  1. Symptoms and duration
 *  2. Positive & negative clinical findings
 *  3. Allergies (reinforced with AI-14)
 *  4. Demographics (age/sex/weight)
 *  5. Vitals (HR, BP, RR, SpO2, Temp, GRBS, GCS) + observation times + O2 delivery
 *  6. Investigation results & pending investigations
 *  7. Medication names, doses, routes, times & status
 *  8. Procedures & complications
 *  9. Diagnosis, differential diagnosis & uncertainty
 * 10. Treatment plans & disposition
 *
 * Never rejects legitimate empty fields when those facts were NOT documented in source.
 */
export function checkClinicalExtractionCompleteness(
  sourceText: string,
  outputObj: any,
  opts?: { allowNarrativeVitals?: boolean; rowLabel?: string }
): CompletenessCheckResult {
  const missingFacts: string[] = [];
  const errors: string[] = [];
  const s = String(sourceText || "");
  if (!s.trim()) return { missingFacts, errors };

  const outTextLower = collectOutputTextLower(outputObj);
  const outNormNums = new Set(extractNumbers(outTextLower));
  const narrativeBound = opts?.allowNarrativeVitals ? extractParameterBoundVitals(collectStrings(outputObj).join(" ; ")) : null;

  // 1. Documented vitals (HR, BP, RR, SpO2, Temp, GRBS, GCS)
  const hrRe = /\b(?:hr|heart\s*rate|pulse|pr)\s*[:=]?\s*(\d{2,3})\b/gi;
  let m: RegExpExecArray | null;
  while ((m = hrRe.exec(s)) !== null) {
    if (!outputHasNumericVital(outputObj, "hr", m[1], narrativeBound)) {
      missingFacts.push(`vital HR ${m[1]}`);
    }
  }

  const bpRe = /\b(?:bp|blood\s*pressure)\s*[:=]?\s*(\d{2,3}\s*\/\s*\d{2,3})\b/gi;
  while ((m = bpRe.exec(s)) !== null) {
    const bp = m[1].replace(/\s+/g, "");
    if (!outputHasBpVital(outputObj, bp, narrativeBound)) {
      missingFacts.push(`vital BP ${bp}`);
    }
  }

  const rrRe = /\b(?:rr|resp(?:iratory)?\s*rate)\s*[:=]?\s*(\d{1,2})\b/gi;
  while ((m = rrRe.exec(s)) !== null) {
    if (!outputHasNumericVital(outputObj, "rr", m[1], narrativeBound)) {
      missingFacts.push(`vital RR ${m[1]}`);
    }
  }

  const spo2Re = /\b(?:spo2|o2\s*sat|saturation)\s*[:=]?\s*(\d{2,3})\s*%?/gi;
  while ((m = spo2Re.exec(s)) !== null) {
    if (!outputHasNumericVital(outputObj, "spo2", m[1], narrativeBound)) {
      missingFacts.push(`vital SpO2 ${m[1]}%`);
    }
  }

  const tempRe = /\b(?:temp(?:erature)?|t)\s*[:=]?\s*(\d{2,3}(?:\.\d)?)\s*(?:°?\s*[fc])?\b/gi;
  while ((m = tempRe.exec(s)) !== null) {
    const tv = parseFloat(m[1]);
    if (tv >= 32 && tv <= 110 && !outputHasNumericVital(outputObj, "temp", m[1], narrativeBound)) {
      missingFacts.push(`vital Temp ${m[1]}`);
    }
  }

  const grbsRe = /\b(?:grbs|rbs|cbs|blood\s*sugar)\s*[:=]?\s*(\d{2,4})\b/gi;
  while ((m = grbsRe.exec(s)) !== null) {
    if (!outputHasNumericVital(outputObj, "grbs", m[1], narrativeBound)) {
      missingFacts.push(`vital GRBS ${m[1]}`);
    }
  }

  const gcsRe = /\bgcs\s*[:=]?\s*(\d{1,2}(?:\s*\/\s*15)?|e\d\s*v\d\s*m\d)\b/gi;
  while ((m = gcsRe.exec(s)) !== null) {
    const gVal = m[1].replace(/\s+/g, "");
    if (!outputHasNumericVital(outputObj, "gcs", gVal, narrativeBound) && !outTextLower.includes(gVal.toLowerCase())) {
      missingFacts.push(`vital GCS ${gVal}`);
    }
  }

  // 2. Explicit observation time attached to vitals clause (e.g. "At 10:15 BP 90/60", "BP 90/60 at 10:15")
  const vitalClauses = splitClinicalClauses(s);
  for (const clause of vitalClauses) {
    const hasVitalInClause = /\b(?:hr|bp|rr|spo2|temp|grbs|gcs|vitals?)\b/i.test(clause);
    if (!hasVitalInClause) continue;
    const timeMatch = clause.match(/\b(?:at|@)\s*(\d{1,2}:\d{2}(?:\s*(?:am|pm))?)\b/i);
    if (timeMatch) {
      const clock = timeMatch[1].trim().toLowerCase();
      const shortClock = clock.replace(/\s*(?:am|pm)$/i, "");
      if (!outTextLower.includes(shortClock)) {
        missingFacts.push(`vital observation time ${timeMatch[1].trim()}`);
      }
    }
  }

  // 3. Symptom duration explicitly documented (e.g. "fever for 3 days", "chest pain x 2 hours", "dyspnea since 4 days")
  const durRe = /\b(fever|chest\s+pain|chest\s+tightness|dyspnea|shortness\s+of\s+breath|cough|vomiting|headache|abdominal\s+pain|diarrhea|diarrhoea|loose\s+stools|weakness|dizziness|giddiness|pain)\s+(?:for|x|×|since|of)\s+(\d{1,3}\s*(?:min(?:ute)?s?|hrs?|hours?|days?|weeks?|wks?|months?|mos?))\b/gi;
  while ((m = durRe.exec(s)) !== null) {
    const numMatch = m[2].match(/\d+/);
    const unitMatch = m[2].match(/[a-z]+/i);
    const numStr = numMatch ? numMatch[0] : "";
    const unitRoot = unitMatch ? unitMatch[0].toLowerCase().slice(0, 1) : "";
    const hasDur =
      outTextLower.includes(m[2].toLowerCase()) ||
      (numStr && unitRoot && new RegExp(`\\b${escRe(numStr)}\\s*${escRe(unitRoot)}`, "i").test(outTextLower));
    if (!hasDur) {
      missingFacts.push(`symptom duration "${m[1]} ${m[2]}"`);
    }
  }

  // 4. Explicit positive clinical exam findings
  const positiveFindings: Array<{ label: string; re: RegExp; negRe: RegExp; outRe: RegExp }> = [
    { label: "wheeze", re: /\bwheez(?:e|ing)\b/i, negRe: /\b(?:no|without|absent|denies)\s+(?:bilateral\s+)?wheez/i, outRe: /\bwheez/i },
    { label: "crepitations/crackles", re: /\b(?:crepitations?|crepts|crackles)\b/i, negRe: /\b(?:no|without|absent|denies)\s+(?:basal\s+)?(?:crepitations?|crepts|crackles)/i, outRe: /\b(?:crepitations?|crepts|crackles)/i },
    { label: "guarding/rigidity", re: /\b(?:guarding|rigidity)\b/i, negRe: /\b(?:no|without|absent|denies)\s+(?:guarding|rigidity)/i, outRe: /\b(?:guarding|rigidity)/i },
    { label: "murmur", re: /\bmurmur\b/i, negRe: /\b(?:no|without|absent|denies)\s+(?:audible\s+)?murmur/i, outRe: /\bmurmur\b/i },
    { label: "neck stiffness", re: /\bneck\s+stiffness\b/i, negRe: /\b(?:no|without|absent|denies)\s+neck\s+stiffness/i, outRe: /\bneck\s+stiffness\b/i },
    { label: "hemiparesis", re: /\bhemiparesis\b/i, negRe: /\b(?:no|without|absent|denies)\s+hemiparesis/i, outRe: /\bhemiparesis\b/i },
    { label: "cyanosis", re: /\bcyanosis\b/i, negRe: /\b(?:no|without|absent|denies)\s+cyanosis/i, outRe: /\bcyanosis\b/i },
  ];
  for (const pf of positiveFindings) {
    if (pf.re.test(s) && !pf.negRe.test(s) && !pf.outRe.test(outTextLower)) {
      missingFacts.push(`positive exam finding "${pf.label}"`);
    }
  }

  // 5. Explicitly documented investigation results & pending investigations
  const labResultRe = /\b(troponin(?:\s*[it])?|lactate|hb|hemoglobin|haemoglobin|wbc|tlc|platelets?|creatinine|urea|potassium|k\+|sodium|na\+|bilirubin|d-?dimer|bnp|crp|procalcitonin|inr)\s*[:=]?\s*([<>≤≥]?\s*(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?))\b/gi;
  while ((m = labResultRe.exec(s)) !== null) {
    const labName = m[1].trim().toLowerCase();
    const labValRaw = m[2].replace(/\s+/g, "");
    const labValNorm = normNum(labValRaw.replace(/^[<>≤≥]/, ""));
    const aliases = labNameAliases(labName);
    const hasLabName = aliases.some((a) => outTextLower.includes(a));
    const hasLabVal = outTextLower.includes(labValRaw.toLowerCase()) || outNormNums.has(labValNorm);
    if (!(hasLabName && hasLabVal)) {
      missingFacts.push(`investigation result "${m[1].trim()} ${labValRaw}"`);
    }
  }

  const pendingInvRe = /\b(blood\s+cultures?|urine\s+cultures?|sputum\s+cultures?|troponin(?:\s*[it])?|ct\s+(?:brain|head|chest|abdomen|pa)|cxr|chest\s+x-?ray|x-?ray|echo|ecg|cbc|lft|rft|abg|vbg|mri|usg)\s+(?:is\s+|are\s+)?(pending|ordered|awaited|sent|planned)\b/gi;
  while ((m = pendingInvRe.exec(s)) !== null) {
    const invToken = m[1].trim().toLowerCase();
    const firstWord = invToken.split(/\s+/)[0];
    if (!outTextLower.includes(invToken) && !outTextLower.includes(firstWord)) {
      missingFacts.push(`pending investigation "${m[1].trim()} ${m[2]}"`);
    }
  }

  // 6. Documented medications: dose, route, time when explicitly given/ordered in source
  const medEventRe = /\b(?:given|administered|started|inj\.?|tab\.?|cap\.?|syp\.?)\s+(?:(?:inj\.?|tab\.?|cap\.?|syp\.?)\s+)?([A-Za-z][A-Za-z0-9-]{2,24})\s+(\d+(?:\.\d+)?\s*(?:mg|mcg|g|gm|ml|units?|iu))\s+(iv|im|po|sc|subcut|sl|neb|pr|topical)\b(?:\s+(?:given|administered|stat)?\s*(?:at|@)\s*(\d{1,2}:\d{2}(?:\s*(?:am|pm))?))?/gi;
  while ((m = medEventRe.exec(s)) !== null) {
    const drug = m[1].trim();
    const dose = m[2].trim();
    const route = m[3].trim();
    const time = m[4]?.trim();
    if (/^(?:patient|presented|history|normal|stable|hours?|days?)$/i.test(drug)) continue;
    const drugLower = drug.toLowerCase();
    const doseNum = (dose.match(/\d+(?:\.\d+)?/) || [""])[0];
    if (!outTextLower.includes(drugLower)) {
      missingFacts.push(`medication "${drug} ${dose} ${route}"`);
    } else {
      if (doseNum && !outTextLower.includes(doseNum)) {
        missingFacts.push(`medication dose "${dose}" for ${drug}`);
      }
      if (!new RegExp(`\\b${escRe(route)}\\b`, "i").test(outTextLower)) {
        missingFacts.push(`medication route "${route}" for ${drug}`);
      }
      if (time) {
        const shortTime = time.toLowerCase().replace(/\s*(?:am|pm)$/i, "");
        if (!outTextLower.includes(shortTime)) {
          missingFacts.push(`medication time "${time}" for ${drug}`);
        }
      }
    }
  }

  // 7. Documented procedures & complications
  const procPatterns: Array<{ label: string; re: RegExp; outRe: RegExp }> = [
    { label: "intubation", re: /\b(?:intubat(?:ed|ion)|ett\s+inserted)\b/i, outRe: /\b(?:intubat|ett)\b/i },
    { label: "central line", re: /\bcentral\s+(?:line|venous\s+catheter|access)\b/i, outRe: /\bcentral\s+(?:line|venous|access)|cvc\b/i },
    { label: "chest tube / ICD", re: /\b(?:chest\s+tube|intercostal\s+drain|icd\s+insert(?:ed|ion))\b/i, outRe: /\b(?:chest\s+tube|intercostal\s+drain|icd)\b/i },
    { label: "lumbar puncture", re: /\blumbar\s+puncture\b/i, outRe: /\b(?:lumbar\s+puncture|\blp\b)/i },
    { label: "Foley catheter", re: /\bfoley(?:'?s)?\s+catheter\b/i, outRe: /\bfoley/i },
    { label: "cardioversion", re: /\bcardioversion\b/i, outRe: /\bcardioversion\b/i },
    { label: "defibrillation", re: /\bdefibrillat(?:ed|ion)\b/i, outRe: /\bdefibrillat/i },
  ];
  for (const proc of procPatterns) {
    if (proc.re.test(s) && !proc.outRe.test(outTextLower)) {
      missingFacts.push(`procedure "${proc.label}"`);
    }
  }
  const compMatch = s.match(/\bcomplicated\s+by\s+([^.;\n]{3,60})/i);
  if (compMatch) {
    const compTokens = compMatch[1]
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length >= 4 && !["with", "transient", "mild", "some", "post"].includes(t));
    if (compTokens.length > 0 && !compTokens.some((tok) => outTextLower.includes(tok))) {
      missingFacts.push(`procedure complication "${compMatch[1].trim()}"`);
    }
  }

  // 8. Explicit diagnosis / differential diagnosis / uncertainty
  const dxHeaderMatch = s.match(/\b(?:imp|impression|diagnosis|dx)\s*[:=-]\s*([^.\n]{2,100})/i);
  if (dxHeaderMatch) {
    const dxPhrase = dxHeaderMatch[1].trim();
    const dxTokens = dxPhrase
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 2 && !["suspected", "possible", "probable", "likely", "rule", "out", "the", "and", "for", "with"].includes(t));
    const anyDxPresent = dxTokens.some((t) => new RegExp(`\\b${escRe(t)}\\b`, "i").test(outTextLower));
    if (dxTokens.length > 0 && !anyDxPresent) {
      missingFacts.push(`diagnosis "${dxPhrase}"`);
    }
  }

  const ddMatch = s.match(/\b(?:d\/d|differentials?|r\/o|rule\s+out)\s*[:=-]?\s*([A-Za-z][A-Za-z0-9\s/-]{1,40})/i);
  if (ddMatch) {
    const ddPhrase = ddMatch[1].split(/[.,;\n]/)[0].trim();
    const ddTok = ddPhrase.toLowerCase().split(/\s+/).find((t) => t.length >= 2 && !["the", "and", "for", "with"].includes(t));
    if (ddTok && !new RegExp(`\\b${escRe(ddTok)}\\b`, "i").test(outTextLower)) {
      missingFacts.push(`differential diagnosis "${ddPhrase}"`);
    }
  }

  // 9. Explicit treatment plan & disposition
  const planHeaderMatch = s.match(/\bplan\s*[:=-]\s*([^.\n]{3,100})/i);
  if (planHeaderMatch) {
    const planPhrase = planHeaderMatch[1].trim();
    const planTokens = planPhrase
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !["for", "the", "and", "with", "plan", "patient"].includes(t));
    if (planTokens.length > 0 && !planTokens.some((t) => outTextLower.includes(t))) {
      missingFacts.push(`plan/disposition "${planPhrase}"`);
    }
  }

  const dispMatch = s.match(/\b(admit(?:ted)?\s+to\s+(?:icu|micu|ccu|picu|nicu|ward)|discharged\s+home|lama|dama|referred\s+to\s+[A-Za-z0-9\s]{2,30})\b/i);
  if (dispMatch) {
    const dispCore = dispMatch[1].toLowerCase().split(/\s+/).filter((t) => t.length >= 3 && !["for", "the", "and"].includes(t));
    if (dispCore.length > 0 && !dispCore.some((t) => outTextLower.includes(t))) {
      missingFacts.push(`disposition "${dispMatch[1].trim()}"`);
    }
  }

  if (missingFacts.length > 0) {
    const labelPrefix = opts?.rowLabel ? ` for "${opts.rowLabel}"` : "";
    errors.push(
      `AI-18 incomplete extraction${labelPrefix}: explicitly documented source fact(s) omitted (${missingFacts.join(", ")}). Clinician review required.`
    );
  }

  return { missingFacts, errors };
}

// ── Phase 3C.6: Strictly Lossless Pre-Validation Structural Normalizers ───────
// Resolves verified benign structural variants emitted by legacy Claude models
// (e.g. structured symptom/medication objects, numeric bedNo, array allergies,
// lab alias `test` -> `name`) and empty-string wire placeholders ("") -> null
// WITHOUT ever fabricating missing findings or silently discarding invalid data.

function emptyStringToNullInPlace(obj: any, keys: readonly string[]): void {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return;
  for (const k of keys) {
    if (typeof obj[k] === "string" && obj[k].trim() === "") {
      obj[k] = null;
    }
  }
}

function normalizeLabArrayLossless(arr: any, normalizations: string[], pathLabel: string): void {
  if (!Array.isArray(arr)) return;
  for (let i = 0; i < arr.length; i++) {
    const item = arr[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const hasName = typeof item.name === "string" && item.name.trim().length > 0;
    if (!hasName) {
      for (const alias of ["test", "testName", "labName", "investigation"]) {
        if (typeof item[alias] === "string" && item[alias].trim().length > 0) {
          item.name = item[alias].trim();
          delete item[alias];
          normalizations.push(`${pathLabel}[${i}].${alias}->name`);
          break;
        }
      }
    }
    emptyStringToNullInPlace(item, ["result", "value", "unit", "status", "timestamp"]);
  }
}

function normalizeDrugArrayLossless(arr: any): void {
  if (!Array.isArray(arr)) return;
  for (const item of arr) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    emptyStringToNullInPlace(item, [
      "dose",
      "route",
      "frequency",
      "time",
      "timeGiven",
      "instruction",
      "status",
      "duration",
      "indication",
    ]);
  }
}

function formatStructuredSymptomLossless(item: any): string | null {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const rawLabel = item.symptom ?? item.name ?? item.description;
  if (typeof rawLabel !== "string" || !rawLabel.trim()) return null;
  const label = rawLabel.trim();
  const qualifiers: string[] = [];
  for (const qk of ["severity", "duration", "onset", "character", "location", "details", "notes"]) {
    if (typeof item[qk] === "string" && item[qk].trim()) {
      qualifiers.push(item[qk].trim());
    }
  }
  return qualifiers.length > 0 ? `${label} (${qualifiers.join(", ")})` : label;
}

function formatStructuredDischargeMedLossless(item: any): string | null {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const rawDrug = item.drug ?? item.drugName ?? item.name ?? item.medication;
  if (typeof rawDrug !== "string" || !rawDrug.trim()) return null;
  const parts: string[] = [rawDrug.trim()];
  for (const k of ["dose", "route", "frequency", "duration", "instruction", "instructions", "notes"]) {
    if (typeof item[k] === "string" && item[k].trim()) {
      parts.push(item[k].trim());
    }
  }
  return parts.join(" ");
}

export function normalizeCaseSheetOutputLossless(parsed: any): {
  normalized: any;
  normalizations: string[];
} {
  const normalizations: string[] = [];
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { normalized: parsed, normalizations };
  }
  const cloned = JSON.parse(JSON.stringify(parsed));

  emptyStringToNullInPlace(cloned, [
    "chiefComplaint",
    "presentingComplaint",
    "hpi",
    "allergies",
    "pastHistory",
    "disposition",
    "diagnosis",
    "provisionalDiagnosis",
  ]);
  emptyStringToNullInPlace(cloned.demographics, ["ageUnit", "sex"]);
  emptyStringToNullInPlace(cloned.vitals, [
    "hr",
    "bp",
    "rr",
    "spo2",
    "o2Delivery",
    "temp",
    "grbs",
    "gcs",
    "observedAt",
  ]);
  emptyStringToNullInPlace(cloned.primarySurvey, [
    "airway",
    "breathing",
    "circulation",
    "disability",
    "exposure",
  ]);
  emptyStringToNullInPlace(cloned.secondarySurvey, [
    "general",
    "cvs",
    "rs",
    "abdomen",
    "cns",
    "psychologicalAssessment",
  ]);

  // Losslessly flatten structured symptom objects (e.g. Claude Haiku 4.5 `{ symptom, duration }`) -> string
  if (Array.isArray(cloned.symptoms)) {
    for (let i = 0; i < cloned.symptoms.length; i++) {
      const s = cloned.symptoms[i];
      if (s && typeof s === "object" && !Array.isArray(s)) {
        const formatted = formatStructuredSymptomLossless(s);
        if (formatted) {
          cloned.symptoms[i] = formatted;
          normalizations.push(`symptoms[${i}]:object->string`);
        }
        // Invalid/empty objects are intentionally left unnormalized so schema validation rejects them
      }
    }
  }

  normalizeLabArrayLossless(cloned.labs, normalizations, "labs");
  normalizeDrugArrayLossless(cloned.drugs);
  normalizeDrugArrayLossless(cloned.orderedMedications);

  return { normalized: cloned, normalizations };
}

export function normalizeDischargeSummaryOutputLossless(parsed: any): {
  normalized: any;
  normalizations: string[];
} {
  const normalizations: string[] = [];
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { normalized: parsed, normalizations };
  }
  const cloned = JSON.parse(JSON.stringify(parsed));

  emptyStringToNullInPlace(cloned, [
    "ageUnit",
    "gender",
    "allergy",
    "allergies",
    "hpi",
    "pastHistory",
    "familyGynaeHistory",
    "lmp",
    "generalAndSystemicExam",
    "investigationsSummary",
    "treatmentSummary",
    "conditionAtDischarge",
    "followUpAdvice",
    "returnPrecautions",
  ]);
  emptyStringToNullInPlace(cloned.vitalsOnArrival, ["hr", "bp", "rr", "spo2", "o2Delivery", "temp"]);
  emptyStringToNullInPlace(cloned.vitalsAtDischarge, ["hr", "bp", "rr", "spo2", "o2Delivery", "temp"]);
  emptyStringToNullInPlace(cloned.primarySurvey, [
    "airway",
    "breathing",
    "circulation",
    "disability",
    "exposure",
  ]);

  // Losslessly flatten structured discharge medication objects (e.g. Claude Sonnet 4.6) -> string
  if (Array.isArray(cloned.dischargeMedications)) {
    for (let i = 0; i < cloned.dischargeMedications.length; i++) {
      const item = cloned.dischargeMedications[i];
      if (item && typeof item === "object" && !Array.isArray(item)) {
        const formatted = formatStructuredDischargeMedLossless(item);
        if (formatted) {
          cloned.dischargeMedications[i] = formatted;
          normalizations.push(`dischargeMedications[${i}]:object->string`);
        }
        // Unrecognized/empty objects remain untouched so schema validation rejects them
      }
    }
  }

  normalizeLabArrayLossless(cloned.investigations, normalizations, "investigations");
  normalizeDrugArrayLossless(cloned.treatmentGiven);

  return { normalized: cloned, normalizations };
}

export function normalizeHandoverOutputLossless(
  taskId: "handover_parse" | "handover_compile" | "handover_refine",
  parsed: any
): { normalized: any; normalizations: string[] } {
  const normalizations: string[] = [];
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { normalized: parsed, normalizations };
  }
  const cloned = JSON.parse(JSON.stringify(parsed));
  emptyStringToNullInPlace(cloned, ["shiftSummary"]);

  const listKey = taskId === "handover_parse" ? "patients" : "rows";
  if (Array.isArray(cloned[listKey])) {
    for (let i = 0; i < cloned[listKey].length; i++) {
      const row = cloned[listKey][i];
      if (!row || typeof row !== "object" || Array.isArray(row)) continue;

      // Lossless numeric bedNo -> string (e.g. Claude Haiku 4.5 `bedNo: 1` -> `"1"`)
      if (typeof row.bedNo === "number" && Number.isFinite(row.bedNo)) {
        row.bedNo = String(row.bedNo);
        normalizations.push(`${listKey}[${i}].bedNo:number->string`);
      }

      // Lossless array allergies -> null (when empty []) or comma-joined string (never fabricates NKDA!)
      if (Array.isArray(row.allergies)) {
        if (row.allergies.length === 0) {
          row.allergies = null;
          normalizations.push(`${listKey}[${i}].allergies:emptyArray->null`);
        } else if (row.allergies.every((a: any) => typeof a === "string" && a.trim().length > 0)) {
          row.allergies = row.allergies.map((a: string) => a.trim()).join(", ");
          normalizations.push(`${listKey}[${i}].allergies:stringArray->string`);
        }
        // Arrays containing non-strings/empty values stay untouched so schema validation rejects them
      }

      emptyStringToNullInPlace(row, [
        "id",
        "ageSex",
        "triage",
        "triageCategory",
        "allergies",
        "diagnosis",
        "provisionalDiagnosis",
        "summary",
        "clinicalSummary",
        "o2Delivery",
        "progressNotes",
        "disposition",
      ]);
      emptyStringToNullInPlace(row.vitals, [
        "hr",
        "bp",
        "rr",
        "spo2",
        "o2Delivery",
        "temp",
        "grbs",
        "gcs",
        "painScore",
        "timestamp",
      ]);

      normalizeLabArrayLossless(row.investigations, normalizations, `${listKey}[${i}].investigations`);
      normalizeLabArrayLossless(row.labs, normalizations, `${listKey}[${i}].labs`);
      normalizeDrugArrayLossless(row.treatmentGiven);
      normalizeDrugArrayLossless(row.medicationsOrdered);
      normalizeDrugArrayLossless(row.infusions);
    }
  }

  return { normalized: cloned, normalizations };
}

// ── Task 1: Case Sheet & MATE Clinical Extraction Validator ─────────────────

export function validateCaseSheetExtractionOutput(
  parsed: any,
  scrubbedSource: string,
  context?: ClinicalAiContext
): ClinicalValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const sourceCorrections: string[] = [];
  const schema = getTaskSchema("case_sheet_extract")!;

  const { normalized } = normalizeCaseSheetOutputLossless(parsed);
  parsed = normalized;

  // AI-02: Complete runtime JSON schema validation
  errors.push(...validateAgainstJsonSchema(parsed, schema.jsonSchema, "$"));
  if (errors.length > 0) {
    return { valid: false, errors, warnings };
  }

  // AI-01: Reject silently empty extraction when source has documented clinical facts
  const hasFacts = sourceHasDocumentedClinicalFacts(scrubbedSource);
  const extractedContentPresent =
    hasAnyPopulatedValue(parsed.chiefComplaint) ||
    hasAnyPopulatedValue(parsed.presentingComplaint) ||
    hasAnyPopulatedValue(parsed.hpi) ||
    (Array.isArray(parsed.symptoms) && parsed.symptoms.length > 0) ||
    (Array.isArray(parsed.events) && parsed.events.length > 0) ||
    hasAnyPopulatedValue(parsed.vitals) ||
    hasAnyPopulatedValue(parsed.primarySurvey) ||
    hasAnyPopulatedValue(parsed.secondarySurvey) ||
    hasAnyPopulatedValue(parsed.allergies) ||
    hasAnyPopulatedValue(parsed.pastHistory) ||
    (Array.isArray(parsed.drugs) && parsed.drugs.length > 0) ||
    (Array.isArray(parsed.orderedMedications) && parsed.orderedMedications.length > 0) ||
    (Array.isArray(parsed.labs) && parsed.labs.length > 0) ||
    (Array.isArray(parsed.imaging) && parsed.imaging.length > 0) ||
    (Array.isArray(parsed.procedures) && parsed.procedures.length > 0) ||
    (Array.isArray(parsed.plan) && parsed.plan.length > 0) ||
    hasAnyPopulatedValue(parsed.disposition) ||
    hasAnyPopulatedValue(parsed.diagnosis) ||
    hasAnyPopulatedValue(parsed.provisionalDiagnosis);

  if (hasFacts && !extractedContentPresent) {
    errors.push("AI-01 silently empty extraction rejected: source contains documented clinical facts.");
  }

  if (hasPlaceholderLeak(parsed)) {
    errors.push("Placeholder text leaked into extraction output.");
  }

  // AI-07: Demographics, neonatal/infant age preservation, weight, and source-based pediatric routing
  const demoCheck = checkDemographicsAndPediatricSafety(scrubbedSource, parsed, context);
  errors.push(...demoCheck.errors);

  // AI-06: Normal-scope isolation & undocumented exam guard
  errors.push(...checkNormalScopePreservation(scrubbedSource, parsed, demoCheck.effectiveIsPediatric));

  // AI-04 & AI-05: Medication honesty, dose/route validation, negation guard
  errors.push(...checkMedicationHonesty(scrubbedSource, parsed));

  // AI-03: Parameter-bound vitals & labs
  errors.push(...checkParameterBoundVitalsAndLabs(scrubbedSource, parsed));

  // AI-14: Allergies & negative findings preservation
  errors.push(...checkNegativeFindingsAndAllergyPreservation(scrubbedSource, parsed));

  // AI-18: Source-to-output completeness check for explicitly documented clinical facts
  const completeness = checkClinicalExtractionCompleteness(scrubbedSource, parsed);
  errors.push(...completeness.errors);

  if (errors.length > 0) {
    return {
      valid: false,
      errors,
      warnings,
      requiresClinicianReview: completeness.missingFacts.length > 0 || errors.length > 0,
      missingDocumentedFacts: completeness.missingFacts.length > 0 ? completeness.missingFacts : undefined,
    };
  }

  // AI-14: Source-backed correction for unambiguously extractable omitted material facts (weight & O2 delivery)
  const sanitized = JSON.parse(JSON.stringify(parsed));

  if (demoCheck.sourceWeightKg !== null) {
    const outWeight = sanitized?.demographics?.weightKg;
    if (outWeight == null) {
      if (!sanitized.demographics || typeof sanitized.demographics !== "object") {
        sanitized.demographics = {};
      }
      sanitized.demographics.weightKg = demoCheck.sourceWeightKg;
      warnings.push(
        `Weight ${demoCheck.sourceWeightKg} kg present in source was omitted from demographics.weightKg (backfilled from source; clinician review required).`
      );
      sourceCorrections.push(`demographics.weightKg=${demoCheck.sourceWeightKg}`);
    }
  }

  const srcO2 = extractOxygenDeliveryFromCase({ notes: [{ content: scrubbedSource }] }) ||
    (scrubbedSource.match(/\b((?:on\s+)?\d+\s*l(?:\/min|pm)?\s*(?:nasal\s+prongs|face\s+mask|o2|nrbm)|nasal\s+prongs|face\s+mask|nrbm|niv|room\s+air)\b/i)?.[1] || "");
  if (srcO2) {
    const outO2 = String(sanitized?.vitals?.o2Delivery || sanitized?.primarySurvey?.breathing?.o2delivery || sanitized?.primarySurvey?.breathing?.o2Delivery || "").trim();
    if (!outO2) {
      if (!sanitized.vitals || typeof sanitized.vitals !== "object") {
        sanitized.vitals = {};
      }
      sanitized.vitals.o2Delivery = srcO2.replace(/^on\s+/i, "").trim();
      warnings.push(
        "Oxygen delivery device documented in source was omitted from vitals/breathing output (backfilled from source; clinician review required)."
      );
      sourceCorrections.push(`vitals.o2Delivery=${sanitized.vitals.o2Delivery}`);
    }
  }

  const sourceCorrected = sourceCorrections.length > 0;
  return {
    valid: true,
    errors: [],
    warnings,
    sanitizedData: sanitized,
    sourceCorrected,
    sourceCorrections,
    requiresClinicianReview: sourceCorrected,
  };
}

// ── Task 2: Discharge Summary Validator (AI-08, AI-13, AI-01–AI-07, AI-14) ─

export function validateDischargeSummaryOutput(
  parsed: any,
  scrubbedSource: string,
  context?: ClinicalAiContext
): ClinicalValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const schema = getTaskSchema("discharge_summary")!;

  const { normalized } = normalizeDischargeSummaryOutputLossless(parsed);
  parsed = normalized;

  // AI-02: Complete runtime schema validation
  errors.push(...validateAgainstJsonSchema(parsed, schema.jsonSchema, "$"));
  if (errors.length > 0) {
    return { valid: false, errors, warnings };
  }

  // AI-01: Reject empty substantive discharge fields when source has clinical facts
  if (sourceHasDocumentedClinicalFacts(scrubbedSource)) {
    const pcEmpty = Array.isArray(parsed.presentingComplaints)
      ? parsed.presentingComplaints.every((s: any) => !String(s || "").trim())
      : !String(parsed.presentingComplaints || "").trim();
    if (pcEmpty || !String(parsed.courseInHospital || "").trim() || !String(parsed.disposition || "").trim()) {
      errors.push("AI-01 empty discharge summary field(s) despite documented clinical source.");
    }
  }

  if (hasPlaceholderLeak(parsed)) {
    errors.push("Placeholder text leaked into discharge summary.");
  }

  // AI-13: NEVER use model-generated diagnosisAtDischarge (or ANY parsed model field) as source evidence!
  const courseText = typeof parsed?.courseInHospital === "string" ? parsed.courseInHospital : "";
  const sourceMeta = context?.sourceMetadata || {};
  const factCheck = validateNarrativeFacts(courseText, {
    diagnosis: typeof sourceMeta.diagnosis === "string" ? sourceMeta.diagnosis : "",
    provisionalPrimaryDiagnosis:
      typeof sourceMeta.provisionalPrimaryDiagnosis === "string" ? sourceMeta.provisionalPrimaryDiagnosis : "",
    progressNotes: typeof sourceMeta.progressNotes === "string" ? sourceMeta.progressNotes : scrubbedSource,
    dischargeInfo: sourceMeta.dischargeInfo ?? (sourceMeta.conditionAtDischarge ? { conditionAtDischarge: sourceMeta.conditionAtDischarge } : undefined),
    dispositionDetails: sourceMeta.dispositionDetails,
    otherProcedures: sourceMeta.otherProcedures,
    consultations: sourceMeta.consultations,
    dispositionAndPlan: sourceMeta.dispositionAndPlan,
  });
  if (!factCheck.valid) {
    errors.push(...factCheck.violations);
  }

  // AI-13: Verify diagnosisAtDischarge entries are grounded in documented source/metadata (never fabricated)
  const diagEvidenceLower = [
    scrubbedSource,
    typeof sourceMeta.diagnosis === "string" ? sourceMeta.diagnosis : "",
    typeof sourceMeta.provisionalPrimaryDiagnosis === "string" ? sourceMeta.provisionalPrimaryDiagnosis : "",
    typeof sourceMeta.progressNotes === "string" ? sourceMeta.progressNotes : "",
  ]
    .join("\n")
    .toLowerCase();

  const DIAG_STOP_WORDS = new Set([
    "acute", "chronic", "suspected", "possible", "probable", "mild", "moderate", "severe",
    "type", "with", "without", "and", "for", "the", "due", "secondary", "primary",
    "evaluation", "unspecified", "syndrome", "disease", "disorder", "exacerbation", "episode",
  ]);
  const outDiags: string[] = Array.isArray(parsed?.diagnosisAtDischarge)
    ? parsed.diagnosisAtDischarge.filter((d: any) => typeof d === "string" && d.trim().length > 0)
    : [];
  for (const diag of outDiags) {
    const tokens = diag
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !DIAG_STOP_WORDS.has(t));
    if (tokens.length === 0) continue;
    const anyGrounded = tokens.some((tok) => new RegExp(`\\b${escRe(tok)}`, "i").test(diagEvidenceLower));
    if (!anyGrounded) {
      errors.push(`AI-13 unsupported diagnosisAtDischarge: "${diag}" is not documented in source clinical evidence.`);
    }
  }

  // AI-08: Discharge medications MUST originate EXCLUSIVELY from explicitly documented discharge prescriptions,
  // INCLUDING patients discharged home! Reuses server/dischargeSummary.ts utilities.
  const rawDischargeMeds: string[] = Array.isArray(parsed?.dischargeMedications)
    ? parsed.dischargeMedications.filter((m: any) => typeof m === "string" && m.trim().length > 0)
    : typeof parsed?.dischargeMedications === "string" && parsed.dischargeMedications.trim()
      ? parsed.dischargeMedications.split("\n").map((s: string) => s.trim()).filter(Boolean)
      : [];

  if (rawDischargeMeds.length > 0) {
    const disp = String(parsed?.disposition || "");
    const nonHomeDisp = /\b(?:admitted|ward|icu|deceased|death|expired|referred|lama|dama|against\s+medical\s+advice)\b/i.test(disp);

    const structuredClinicianMeds = String(sourceMeta?.dischargeInfo?.dischargeMedications || "").trim();
    const dischargeEvidenceSource = [
      scrubbedSource,
      structuredClinicianMeds ? `Discharge medications: ${structuredClinicianMeds}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const explicitContext = extractExplicitDischargeContext(dischargeEvidenceSource);

    if (nonHomeDisp && !explicitContext) {
      errors.push(`AI-08 discharge medications populated despite non-home disposition ("${disp}") and no discharge Rx in source.`);
    } else if (!explicitContext) {
      errors.push("AI-08 discharge medications populated without any explicitly documented discharge prescription in source.");
    } else {
      for (const med of rawDischargeMeds) {
        if (ACUTE_DISCHARGE_MED_BLACKLIST.test(med)) {
          errors.push(`AI-08 acute ER infusion/bolus medication "${med}" prohibited in discharge medications.`);
          continue;
        }
        if (!isMedicationSupportedInContext(med, explicitContext)) {
          errors.push(`AI-08 discharge medication "${med}" is not supported by an explicit discharge prescription in source.`);
        }
      }

      // Cross-check via existing sanitizeSummaryDischargeMeds() to ensure zero divergence
      const probe = sanitizeSummaryDischargeMeds(
        { disposition: disp, dischargeMedications: [...rawDischargeMeds] },
        dischargeEvidenceSource
      );
      const survived = Array.isArray(probe.dischargeMedications) ? probe.dischargeMedications.length : 0;
      if (survived < rawDischargeMeds.length) {
        errors.push("AI-08 discharge medication sanitizer rejected unsupported take-home medication(s).");
      }
    }
  }

  // AI-06, AI-07, AI-03, AI-14
  const demoCheck = checkDemographicsAndPediatricSafety(scrubbedSource, parsed, context);
  errors.push(...demoCheck.errors);
  errors.push(...checkNormalScopePreservation(scrubbedSource, parsed, demoCheck.effectiveIsPediatric));
  errors.push(...checkNegativeFindingsAndAllergyPreservation(scrubbedSource, parsed));
  errors.push(...checkParameterBoundVitalsAndLabs(scrubbedSource, parsed));

  return { valid: errors.length === 0, errors, warnings, sanitizedData: parsed };
}

// ── Task 3: Handover Multi-Patient Isolation Validator (AI-10, AI-11, AI-12) ──

interface ParsedBedIdentity {
  /** Zone-preserving canonical key, e.g. "bed:1", "resus:1", "bay:2", "cubicle:4", "bed:3a" */
  canonicalKey: string;
  /** Bare alphanumeric token without zone, e.g. "1", "3a" (used ONLY when unambiguous) */
  bareToken: string;
  zone: "bed" | "resus" | "bay" | "cubicle" | "obs" | "patient" | "bare";
}

function parseBedIdentity(raw: string | null | undefined): ParsedBedIdentity | null {
  const s = String(raw || "").trim();
  if (!s) return null;

  const normalized = s.replace(/\s+/g, " ").trim();

  // Resus / Resuscitation / Trauma Resus
  let m = normalized.match(/^(?:trauma\s+)?resus(?:citation)?(?:\s+(?:bed|bay))?\s*(?:no\.?|number|#)?\s*[-#:]?\s*([A-Za-z0-9]+(?:-[A-Za-z0-9]+)?)$/i);
  if (m) {
    const tok = m[1].replace(/[\s-]+/g, "").toLowerCase();
    return { canonicalKey: `resus:${tok}`, bareToken: tok, zone: "resus" };
  }

  // Bay (including Red/Yellow/Green/Trauma Bay)
  m = normalized.match(/^(?:(?:red|yellow|green|trauma|acute)\s+)?bay\s*(?:no\.?|number|#)?\s*[-#:]?\s*([A-Za-z0-9]+(?:-[A-Za-z0-9]+)?)$/i);
  if (m) {
    const tok = m[1].replace(/[\s-]+/g, "").toLowerCase();
    return { canonicalKey: `bay:${tok}`, bareToken: tok, zone: "bay" };
  }

  // Cubicle
  m = normalized.match(/^cubicle\s*(?:no\.?|number|#)?\s*[-#:]?\s*([A-Za-z0-9]+(?:-[A-Za-z0-9]+)?)$/i);
  if (m) {
    const tok = m[1].replace(/[\s-]+/g, "").toLowerCase();
    return { canonicalKey: `cubicle:${tok}`, bareToken: tok, zone: "cubicle" };
  }

  // Obs / Observation
  m = normalized.match(/^obs(?:ervation)?(?:\s+bed)?\s*(?:no\.?|number|#)?\s*[-#:]?\s*([A-Za-z0-9]+(?:-[A-Za-z0-9]+)?)$/i);
  if (m) {
    const tok = m[1].replace(/[\s-]+/g, "").toLowerCase();
    return { canonicalKey: `obs:${tok}`, bareToken: tok, zone: "obs" };
  }

  // Bed / Bed No. / Bed # / Bed Number
  m = normalized.match(/^bed\s*(?:no\.?|number|#)?\s*[-#:]?\s*([A-Za-z0-9]+(?:-[A-Za-z0-9]+)?)$/i);
  if (m) {
    const tok = m[1].replace(/[\s-]+/g, "").toLowerCase();
    return { canonicalKey: `bed:${tok}`, bareToken: tok, zone: "bed" };
  }

  // Patient / Pt N
  m = normalized.match(/^(?:patient|pt)\s*(?:no\.?|number|#)?\s*[-#:]?\s*([A-Za-z0-9]+(?:-[A-Za-z0-9]+)?)$/i);
  if (m) {
    const tok = m[1].replace(/[\s-]+/g, "").toLowerCase();
    return { canonicalKey: `patient:${tok}`, bareToken: tok, zone: "patient" };
  }

  // Bare alphanumeric bed token (e.g. "3", "3A", "10B")
  m = normalized.match(/^#?(\d{1,3}\s*[A-Za-z]?|[A-Za-z]\d{1,3})$/);
  if (m) {
    const tok = m[1].replace(/\s+/g, "").toLowerCase();
    return { canonicalKey: `bed:${tok}`, bareToken: tok, zone: "bare" };
  }

  const fallback = normalized.toLowerCase().replace(/\s+/g, " ");
  return { canonicalKey: `raw:${fallback}`, bareToken: fallback, zone: "bare" };
}

export interface PartitionedHandoverPatient {
  key: string;
  idKey: string | null;
  bedKey: string | null;
  bareBedToken: string | null;
  label: string;
  eligible: boolean;
  sourceText: string;
}

export interface HandoverPartitionResult {
  patients: PartitionedHandoverPatient[];
  isMultiPatient: boolean;
  ambiguous: boolean;
  ambiguityReason?: string;
}

/**
 * Partitions a single- or multi-patient handover transcript/note into isolated per-patient
 * source slices. Supports:
 *  - Explicit deterministic `sourcePatients` from the patient registry (id/caseId + bedNo)
 *  - Continuous single-line voice transcripts ("Bed 1 fever. Bed 2 chest pain. Bed 3 dyspnea.")
 *  - Newline-separated notes ("Bed 1 fever\nBed 2 chest pain")
 *  - "Bed No. 1", "Bed #1", alphanumeric beds ("Bed 3A", "Bed 10B"),
 *    "Resus 1", "Bay 2", "Cubicle 4", "Obs 2", "Patient 1"
 *  - Preserves distinct zones ("bed:1" !== "resus:1") and flags conflicting/ambiguous boundaries.
 */
export function partitionHandoverSourceByPatient(
  scrubbedSource: string,
  explicitSourcePatients?: HandoverSourcePatient[]
): HandoverPartitionResult {
  if (Array.isArray(explicitSourcePatients) && explicitSourcePatients.length > 0) {
    const list: PartitionedHandoverPatient[] = [];
    const seenIds = new Set<string>();
    const seenBeds = new Set<string>();
    let ambiguous = false;
    let ambiguityReason: string | undefined;

    for (let i = 0; i < explicitSourcePatients.length; i++) {
      const sp = explicitSourcePatients[i];
      const rawId = String(sp.id || sp.caseId || "").trim();
      const idKey = rawId ? rawId.toLowerCase() : null;
      const bedParsed = parseBedIdentity(sp.bedNo);
      const bedKey = bedParsed ? bedParsed.canonicalKey : null;
      const bareBedToken = bedParsed ? bedParsed.bareToken : null;

      if (idKey) {
        if (seenIds.has(idKey)) {
          ambiguous = true;
          ambiguityReason = `Conflicting duplicate source patient ID "${rawId}" in handover input — clinician clarification required.`;
        }
        seenIds.add(idKey);
      }
      if (bedKey) {
        if (seenBeds.has(bedKey)) {
          ambiguous = true;
          ambiguityReason = `Conflicting duplicate source bed "${sp.bedNo}" in handover input — clinician clarification required.`;
        }
        seenBeds.add(bedKey);
      }

      const key = idKey || bedKey || `patient-${i + 1}`;
      list.push({
        key,
        idKey,
        bedKey,
        bareBedToken,
        label: sp.bedNo || rawId || `Patient ${i + 1}`,
        eligible: sp.eligible !== false,
        sourceText: sp.sourceText,
      });
    }

    return {
      patients: list,
      isMultiPatient: list.length > 1,
      ambiguous,
      ambiguityReason,
    };
  }

  const text = String(scrubbedSource || "");

  // Match patient headers at start-of-string, newline, OR sentence/semicolon boundary
  // Supports: "Bed 1 fever.", "Bed No. 1 fever", "Bed #2 chest pain", "Bed 3A ...", "Resus 1 ...", "Bay 2 ...", "Cubicle 4 ...", "Obs 2 ...", "Patient 1 ..."
  const headerRe =
    /(?:^|[\n\r]+|(?:[.!?]\s+|\s*;\s*))((?:(?:Trauma\s+)?Resus(?:citation)?(?:\s+(?:Bed|Bay))?|(?:(?:Red|Yellow|Green|Trauma|Acute)\s+)?Bay|Cubicle|Obs(?:ervation)?(?:\s+Bed)?|Bed|Patient)\s*(?:No\.?|Number|#)?\s*[-#:]?\s*(?:\d{1,3}\s*[A-Za-z]?\b|[A-Za-z]\d{1,3}\b))(?=\s*(?:[:\-–—.,;]|\s+[A-Za-z0-9]|$))/gi;

  const matches: Array<{ startIdx: number; header: string; parsed: ParsedBedIdentity }> = [];
  let m: RegExpExecArray | null;
  while ((m = headerRe.exec(text)) !== null) {
    const header = m[1].trim();
    const headerOffset = m[0].indexOf(m[1]);
    const startIdx = m.index + (headerOffset >= 0 ? headerOffset : 0);

    // Guard against mid-sentence transfer phrases when preceded directly by prepositions on the same line
    const preceding = text.slice(Math.max(0, startIdx - 24), startIdx);
    if (/\b(?:to|from|into|for|in|at|near|shift(?:ed)?\s+to|transfer(?:red)?\s+to)\s+$/i.test(preceding)) {
      continue;
    }

    const parsed = parseBedIdentity(header);
    if (!parsed) continue;
    matches.push({ startIdx, header, parsed });
  }

  if (matches.length >= 2) {
    const seenKeys = new Set<string>();
    let ambiguous = false;
    let ambiguityReason: string | undefined;

    const list: PartitionedHandoverPatient[] = matches.map((cur, idx) => {
      const start = cur.startIdx;
      const end = idx + 1 < matches.length ? matches[idx + 1].startIdx : text.length;
      if (seenKeys.has(cur.parsed.canonicalKey)) {
        ambiguous = true;
        ambiguityReason = `Duplicate/conflicting patient boundary "${cur.header}" detected in transcript — clinician clarification required.`;
      }
      seenKeys.add(cur.parsed.canonicalKey);
      return {
        key: cur.parsed.canonicalKey,
        idKey: null,
        bedKey: cur.parsed.canonicalKey,
        bareBedToken: cur.parsed.bareToken,
        label: cur.header,
        eligible: true,
        sourceText: text.slice(start, end).trim(),
      };
    });

    return { patients: list, isMultiPatient: true, ambiguous, ambiguityReason };
  }

  if (matches.length === 1) {
    const only = matches[0];
    return {
      patients: [
        {
          key: only.parsed.canonicalKey,
          idKey: null,
          bedKey: only.parsed.canonicalKey,
          bareBedToken: only.parsed.bareToken,
          label: only.header,
          eligible: true,
          sourceText: text.trim(),
        },
      ],
      isMultiPatient: false,
      ambiguous: false,
    };
  }

  // Detect explicit multi-patient cues with unresolvable boundaries (e.g. "Two patients: first has fever, second has chest pain")
  const unresolvableMultiCue =
    /\b(?:two|three|four|five|\d+)\s+patients\b/i.test(text) &&
    /\b(?:first|second|next|another)\s+patient\b/i.test(text);

  if (unresolvableMultiCue) {
    return {
      patients: [
        {
          key: "ambiguous",
          idKey: null,
          bedKey: null,
          bareBedToken: null,
          label: "Unresolved Multi-Patient Note",
          eligible: true,
          sourceText: text.trim(),
        },
      ],
      isMultiPatient: true,
      ambiguous: true,
      ambiguityReason:
        "Multiple patients referenced without resolvable bed/case boundaries — clinician clarification required.",
    };
  }

  return {
    patients: [
      {
        key: "single",
        idKey: null,
        bedKey: null,
        bareBedToken: null,
        label: "Single Patient",
        eligible: true,
        sourceText: text.trim(),
      },
    ],
    isMultiPatient: false,
    ambiguous: false,
  };
}

const HANDOVER_CLINICAL_TERMS: Array<{ label: string; re: RegExp }> = [
  { label: "STEMI", re: /\bstemi\b/i },
  { label: "NSTEMI", re: /\bnstemi\b/i },
  { label: "ACS", re: /\bacs\b/i },
  { label: "stroke/CVA", re: /\b(?:stroke|cva|hemiparesis|thrombolysis)\b/i },
  { label: "sepsis/urosepsis", re: /\b(?:urosepsis|septic\s+shock|sepsis)\b/i },
  { label: "asthma", re: /\basthma\b/i },
  { label: "COPD", re: /\bcopd\b/i },
  { label: "pneumonia", re: /\bpneumonia\b/i },
  { label: "DKA", re: /\bdka\b/i },
  { label: "cardiac arrest/ROSC", re: /\b(?:cardiac\s+arrest|rosc)\b/i },
  { label: "pulmonary embolism", re: /\bpulmonary\s+embolism\b/i },
  { label: "pneumothorax", re: /\bpneumothorax\b/i },
  { label: "fracture", re: /\bfracture\b/i },
  { label: "GI bleed", re: /\b(?:gi\s+bleed|melena|hematemesis)\b/i },
  { label: "troponin", re: /\btroponin\b/i },
  { label: "lactate", re: /\blactate\b/i },
  { label: "cardiology", re: /\bcardiology\b/i },
  { label: "neurosurgery", re: /\bneurosurgery\b/i },
  { label: "orthopedics", re: /\bortho(?:pedic|paedic)?s?\b/i },
  { label: "chest pain", re: /\bchest\s+pain\b/i },
  { label: "dyspnea", re: /\bdyspnea\b/i },
  { label: "fever", re: /\bfever\b/i },
  { label: "seizure", re: /\bseizures?\b/i },
  { label: "intubation", re: /\bintubat(?:ed|ion)\b/i },
  { label: "aspirin", re: /\baspirin\b/i },
  { label: "heparin", re: /\bheparin\b/i },
  { label: "paracetamol", re: /\bparacetamol\b/i },
  { label: "pip-tazo", re: /\b(?:pip-?tazo|piperacillin)\b/i },
  { label: "ceftriaxone", re: /\bceftriaxone\b/i },
  { label: "salbutamol", re: /\bsalbutamol\b/i },
];

/**
 * AI-11: Validates free-text narrative and clinical summary fields of a single handover row
 * strictly against THAT patient's isolated source record, rejecting cross-patient leakage.
 */
function checkHandoverNarrativeIsolation(
  row: Record<string, any>,
  patientSource: string,
  otherPatientSources: string[],
  rowLabel: string
): string[] {
  const errs: string[] = [];
  const narrativeFields = [
    row.summary,
    row.clinicalSummary,
    row.diagnosis,
    row.provisionalDiagnosis,
    row.presentingComplaint,
    row.done,
    row.disposition,
    row.progressNotes,
    typeof row.abcde === "string" ? row.abcde : row.abcde ? collectStrings(row.abcde).join(" ") : "",
    typeof row.pendingTasks === "string"
      ? row.pendingTasks
      : Array.isArray(row.pendingTasks)
      ? collectStrings(row.pendingTasks).join(" ")
      : "",
    typeof row.investigations === "string"
      ? row.investigations
      : Array.isArray(row.investigations)
      ? collectStrings(row.investigations).join(" ")
      : "",
  ]
    .filter(Boolean)
    .join(" ");

  if (!narrativeFields.trim()) return errs;

  const ownLower = patientSource.toLowerCase();
  const othersCombinedLower = otherPatientSources.join("\n").toLowerCase();

  for (const term of HANDOVER_CLINICAL_TERMS) {
    if (term.re.test(narrativeFields) && !term.re.test(ownLower)) {
      if (othersCombinedLower && term.re.test(othersCombinedLower)) {
        errs.push(
          `AI-11 cross-patient leakage in "${rowLabel}": narrative/diagnosis contains "${term.label}" belonging to another patient's source record.`
        );
      } else if (
        row.diagnosis &&
        term.re.test(String(row.diagnosis)) &&
        !term.re.test(ownLower)
      ) {
        errs.push(
          `AI-11 unsupported diagnosis in "${rowLabel}": "${term.label}" is not documented in this patient's isolated source.`
        );
      }
    }
  }

  return errs;
}

export function validateHandoverOutput(
  taskId: "handover_parse" | "handover_compile" | "handover_refine",
  parsed: any,
  scrubbedSource: string,
  context?: ClinicalAiContext
): ClinicalValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const schema = getTaskSchema(taskId)!;

  const { normalized } = normalizeHandoverOutputLossless(taskId, parsed);
  parsed = normalized;

  // AI-12 & AI-02: Strict runtime JSON schema validation (catches patients as string, primitive array items, malformed nested structures)
  errors.push(...validateAgainstJsonSchema(parsed, schema.jsonSchema, "$"));
  if (errors.length > 0) {
    return { valid: false, errors, warnings };
  }

  const listKey = taskId === "handover_parse" ? "patients" : "rows";
  if (!Array.isArray(parsed?.[listKey])) {
    return {
      valid: false,
      errors: [`AI-12 malformed Handover structure: "${listKey}" must be an array of patient objects.`],
      warnings,
    };
  }

  const items: any[] = parsed[listKey];

  // AI-01: Reject empty handover list when documented clinical facts exist
  if (items.length === 0 && sourceHasDocumentedClinicalFacts(scrubbedSource)) {
    errors.push(`AI-01 empty Handover "${listKey}" array despite documented clinical source.`);
  }

  if (hasPlaceholderLeak(parsed)) {
    errors.push("Placeholder text leaked into handover output.");
  }

  // Rule 6: NEVER output literal "SBAR" or "Situation:" / "Background:" labels in handover cards
  const allStrings = collectStrings(parsed);
  for (const s of allStrings) {
    if (SBAR_LEAK_RE.test(s)) {
      errors.push("Prohibited SBAR label leaked in handover text.");
      break;
    }
  }

  // AI-10 & AI-11: Per-patient completeness & strict per-patient source isolation
  const partitioned = partitionHandoverSourceByPatient(scrubbedSource, context?.sourcePatients);
  if (partitioned.ambiguous) {
    return {
      valid: false,
      errors: [
        `AI-10/AI-11 clinician clarification required: ${partitioned.ambiguityReason || "Ambiguous or conflicting patient boundaries."}`,
      ],
      warnings,
      requiresClinicianReview: true,
      clarificationRequired: true,
    };
  }

  const eligibleSources = partitioned.patients.filter((p) => p.eligible);
  const allSources = partitioned.patients;

  // Build deterministic lookup indices for strict ID & bed matching
  const sourceById = new Map<string, PartitionedHandoverPatient>();
  const sourceByBedKey = new Map<string, PartitionedHandoverPatient>();
  const bareTokenCounts = new Map<string, number>();
  const sourceByBareToken = new Map<string, PartitionedHandoverPatient>();

  for (const sp of allSources) {
    if (sp.idKey) sourceById.set(sp.idKey, sp);
    if (sp.bedKey) sourceByBedKey.set(sp.bedKey, sp);
    if (sp.bareBedToken) {
      bareTokenCounts.set(sp.bareBedToken, (bareTokenCounts.get(sp.bareBedToken) || 0) + 1);
      sourceByBareToken.set(sp.bareBedToken, sp);
    }
  }

  const matchedSourceKeys = new Set<string>();
  const allMissingDocumentedFacts: string[] = [];
  let clarificationRequired = false;

  const resolveBedToSource = (rawBed: string): { match?: PartitionedHandoverPatient; ambiguous?: boolean } => {
    const bp = parseBedIdentity(rawBed);
    if (!bp) return {};
    if (sourceByBedKey.has(bp.canonicalKey)) {
      return { match: sourceByBedKey.get(bp.canonicalKey) };
    }
    // Only allow bare token matching (e.g. "1" -> "bed:1") when unambiguous across ALL zones!
    if (bp.zone === "bare") {
      const cnt = bareTokenCounts.get(bp.bareToken) || 0;
      if (cnt === 1) return { match: sourceByBareToken.get(bp.bareToken) };
      if (cnt > 1) return { ambiguous: true };
    }
    return {};
  };

  for (let i = 0; i < items.length; i++) {
    const row = items[i];
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      errors.push(`AI-12 malformed Handover item at index ${i}: expected object.`);
      continue;
    }

    // AI-01: Each handover item must carry actual summary/content if source has facts
    const rowSummary = String(row.summary ?? row.clinicalSummary ?? row.done ?? "").trim();
    if (taskId === "handover_parse" && !rowSummary && !hasAnyPopulatedValue(row.vitals) && !hasAnyPopulatedValue(row.treatmentGiven)) {
      errors.push(`AI-01 Handover patient at index ${i} has empty clinical summary and no clinical content.`);
    }

    const rowId = String(row.id || row.sourceCaseId || "").trim().toLowerCase();
    const rowBedRaw = typeof row.bedNo === "string" ? row.bedNo.trim() : "";

    // Resolve THIS patient's isolated source record STRICTLY (both single-patient AND multi-patient!)
    let matched: PartitionedHandoverPatient | undefined;
    const hasIdentifiableSources = allSources.some((sp) => sp.idKey !== null || sp.bedKey !== null);

    if (hasIdentifiableSources) {
      const matchById = rowId ? sourceById.get(rowId) : undefined;
      const bedLookup = rowBedRaw ? resolveBedToSource(rowBedRaw) : {};

      if (bedLookup.ambiguous) {
        clarificationRequired = true;
        errors.push(
          `AI-11 ambiguous bed identity "${rowBedRaw}" at index ${i}: matches multiple zones (e.g. Bed vs Resus) — clinician clarification required.`
        );
        continue;
      }

      const matchByBed = bedLookup.match;

      // Cross-check: if BOTH id and bedNo are provided, they MUST refer to the EXACT same patient!
      if (rowId && rowBedRaw) {
        if (matchById && matchByBed && matchById.key !== matchByBed.key) {
          errors.push(
            `AI-11 conflicting patient identity at index ${i}: id="${rowId}" (${matchById.label}) conflicts with bedNo="${rowBedRaw}" (${matchByBed.label}).`
          );
          continue;
        }
        if (matchById && !matchByBed && matchById.bedKey) {
          errors.push(
            `AI-11 conflicting patient identity at index ${i}: id="${rowId}" expects "${matchById.label}", but output supplied unknown/mismatched bedNo="${rowBedRaw}".`
          );
          continue;
        }
        if (!matchById && sourceById.size > 0) {
          errors.push(
            `AI-11 unknown patient ID "${rowId}" at index ${i} does not match any source patient.`
          );
          continue;
        }
      } else if (rowId && !matchById && sourceById.size > 0) {
        errors.push(
          `AI-11 unknown patient ID "${rowId}" at index ${i} does not match any source patient.`
        );
        continue;
      } else if (rowBedRaw && !matchByBed) {
        errors.push(
          `AI-11 unmatched/unknown Handover patient at index ${i} (bed="${rowBedRaw}", id="${rowId}") has no corresponding source record.`
        );
        continue;
      }

      matched = matchById || matchByBed;
      if (!matched) {
        errors.push(
          `AI-11 unmatched Handover patient at index ${i} (bed="${rowBedRaw}", id="${rowId}") has no corresponding source record.`
        );
        continue;
      }

      if (!matched.eligible) {
        errors.push(
          `AI-10/AI-11 ineligible/departed patient "${matched.label}" was included in handover output.`
        );
        continue;
      }

      // Every eligible patient must be represented EXACTLY ONCE (reject duplicates!)
      if (matchedSourceKeys.has(matched.key)) {
        errors.push(
          `AI-10/AI-11 duplicate patient identity in handover output: "${matched.label}" appears more than once.`
        );
        continue;
      }

      matchedSourceKeys.add(matched.key);
    } else if (eligibleSources.length === 1) {
      if (matchedSourceKeys.has(eligibleSources[0].key)) {
        errors.push(`AI-10/AI-11 duplicate patient emitted for single-patient handover source.`);
        continue;
      }
      matched = eligibleSources[0];
      matchedSourceKeys.add(matched.key);
    }

    const patientSource = matched ? matched.sourceText : scrubbedSource;
    const otherSources = matched
      ? allSources.filter((sp) => sp.key !== matched!.key).map((sp) => sp.sourceText)
      : [];
    const rowLabel = matched?.label || rowBedRaw || `index ${i}`;

    // Validate structured fields AND free-text narrative STRICTLY against THIS patient's isolated source ONLY!
    errors.push(...checkMedicationHonesty(patientSource, row));
    errors.push(...checkNegativeFindingsAndAllergyPreservation(patientSource, row));
    errors.push(
      ...checkParameterBoundVitalsAndLabs(patientSource, row, {
        otherPatientSources: otherSources,
        rowLabel,
      })
    );
    errors.push(...checkHandoverNarrativeIsolation(row, patientSource, otherSources, rowLabel));

    // AI-18: Apply clinical completeness individually to THIS patient's isolated source record
    const rowCompleteness = checkClinicalExtractionCompleteness(patientSource, row, {
      allowNarrativeVitals: true,
      rowLabel,
    });
    if (rowCompleteness.missingFacts.length > 0) {
      errors.push(...rowCompleteness.errors);
      for (const mf of rowCompleteness.missingFacts) {
        allMissingDocumentedFacts.push(`${rowLabel}: ${mf}`);
      }
    }
  }

  // AI-10: Ensure NO eligible documented patient was silently omitted
  if (eligibleSources.length > 0) {
    for (const sp of eligibleSources) {
      if (!matchedSourceKeys.has(sp.key)) {
        errors.push(`AI-10 omitted eligible documented handover patient: "${sp.label}".`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    sanitizedData: parsed,
    requiresClinicianReview: clarificationRequired || allMissingDocumentedFacts.length > 0 || errors.length > 0 ? true : undefined,
    clarificationRequired: clarificationRequired || undefined,
    missingDocumentedFacts: allMissingDocumentedFacts.length > 0 ? allMissingDocumentedFacts : undefined,
  };
}

// ── Task 4: MATE Interpretation Validator (AI-09, AI-02, AI-01) ────────────

function extractExplicitBedTokens(text: string): string[] {
  const beds: string[] = [];
  let m: RegExpExecArray | null;
  const re1 = /\bbed\s*(?:no\.?|number|#)?\s*[-#:]?\s*(\d{1,3}\s*[a-z]?)\b/gi;
  while ((m = re1.exec(text)) !== null) {
    beds.push(m[1].replace(/\s+/g, "").toLowerCase());
  }
  const re2 = /\b(?:patient|pt)\s+in\s+(?:bed\s*)?(\d{1,3}\s*[a-z]?)\b/gi;
  while ((m = re2.exec(text)) !== null) {
    const b = m[1].replace(/\s+/g, "").toLowerCase();
    if (!beds.includes(b)) beds.push(b);
  }
  return beds;
}

function extractExplicitDisplayIds(text: string): string[] {
  const ids: string[] = [];
  let m: RegExpExecArray | null;
  const re = /\b(?:case\s*(?:no\.?|number|#|id)?\s*[:\-]?\s*(\d{6,}|C-\d{3,})|(C-\d{3,})|(\d{9}))\b/gi;
  while ((m = re.exec(text)) !== null) {
    const val = (m[1] || m[2] || m[3] || "").trim().toLowerCase();
    if (val && !ids.includes(val)) ids.push(val);
  }
  return ids;
}

function normalizeBedKey(raw: string | undefined | null): string {
  if (!raw) return "";
  return String(raw)
    .toLowerCase()
    .replace(/\b(?:bed|bay|cubicle|room|no\.?|number|#)\b/g, "")
    .replace(/[^a-z0-9]/g, "")
    .trim();
}

export function validateMateInterpretationOutput(
  parsed: any,
  scrubbedSource: string,
  context?: ClinicalAiContext
): ClinicalValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const schema = getTaskSchema("mate_interpret")!;

  // AI-02: Complete runtime schema validation (strict enums, nested types, no unexpected keys)
  errors.push(...validateAgainstJsonSchema(parsed, schema.jsonSchema, "$"));
  if (errors.length > 0) {
    return { valid: false, errors, warnings };
  }

  const sanitized = sanitizeInterpretation(parsed);

  // AI-01: Reject empty interpretation when utterance clearly contains an explicit clinical/operational request
  const explicitActionRequest =
    /\b(?:update|add|document|record|give|open|show|list|count|summari[sz]e|explain|pending|remind|bed\s*\d)\b/i.test(
      scrubbedSource
    );
  if (
    explicitActionRequest &&
    sanitized.tasks.length === 0 &&
    !sanitized.needsClarification &&
    !sanitized.conversationalReply
  ) {
    errors.push("AI-01 empty MATE interpretation for an explicit clinician command.");
  }

  // Validate each task through ErMate's canonical validateAndBuildMateTask()
  for (const task of sanitized.tasks) {
    const envelope = validateAndBuildMateTask({
      plannedTask: task,
      actorUid: context?.uid || "validation-actor",
      hospitalId: context?.workspaceId || null,
      conversationId: context?.requestId || "validation-conv",
      deterministicCaseId: context?.focusCaseId || null,
      deterministicBedNo: context?.currentBed || null,
      scribeSessionId: null,
      contextGeneration: 1,
      sourceUtterance: scrubbedSource,
    });
    if (!envelope.isValid) {
      errors.push(`AI-09 MATE task validation rejected: ${envelope.rejectionReason || "invalid task"}`);
    }
  }

  // AI-09: Workspace isolation check
  if (context?.workspaceId && context?.caseWorkspaceId && context.workspaceId !== context.caseWorkspaceId) {
    errors.push("AI-09 cross-workspace target rejected: case workspace does not match authenticated user workspace.");
  }

  // AI-09: Explicit Bed target integrity — reject BOTH wrong BED (e.g., Bed 4 -> BED=8) AND wrong CURRENT/NONE/RECENT!
  const explicitBeds = extractExplicitBedTokens(scrubbedSource);
  const currentBed = normalizeBedKey(context?.currentBed);
  const ref = sanitized.patientReference;

  if (explicitBeds.length === 1) {
    const requestedBed = explicitBeds[0];
    if (ref?.type === "BED") {
      const outputBed = normalizeBedKey(String(ref.value ?? ""));
      if (!outputBed || outputBed !== requestedBed) {
        errors.push(
          `AI-09 patient-target mismatch: utterance explicitly targeted Bed ${requestedBed}, but model bound BED=${outputBed || "empty"}.`
        );
      }
    } else if (ref?.type === "CURRENT") {
      if (!currentBed || requestedBed !== currentBed) {
        errors.push(
          `AI-09 patient-target misbinding: utterance explicitly targeted Bed ${requestedBed}, not current Bed ${currentBed || "none"}.`
        );
      }
    } else if (
      sanitized.tasks.some((t) =>
        [
          "DOCUMENT_CLINICAL_UPDATE",
          "CASE_SUMMARY",
          "CASE_EXPLAIN",
          "CASE_COMPLETENESS",
          "OPEN_CASE",
          "OPEN_CASE_SECTION",
          "CREATE_REASSESSMENT_REMINDER",
        ].includes(t.type)
      ) &&
      !sanitized.needsClarification
    ) {
      errors.push(
        `AI-09 patient-target mismatch: utterance explicitly named Bed ${requestedBed}, but model returned patientReference type "${ref?.type || "NONE"}".`
      );
    }
  }

  // AI-09: Explicit Display ID integrity
  const explicitDisplayIds = extractExplicitDisplayIds(scrubbedSource);
  if (explicitDisplayIds.length === 1 && ref?.type === "DISPLAY_ID") {
    const outDisp = String(ref.value || "").trim().toLowerCase();
    if (outDisp !== explicitDisplayIds[0]) {
      errors.push(
        `AI-09 display ID mismatch: utterance targeted "${explicitDisplayIds[0]}", but model bound DISPLAY_ID="${outDisp}".`
      );
    }
  }

  // AI-09: Stage 0 write-target authorization gate (reuses src/mate/mateWriteTargetGate.ts & matePatientDisambiguator.ts)
  const hasWriteTask = sanitized.tasks.some((t) => t.accessMode === "WRITE");
  if (hasWriteTask) {
    const explicitRefInUtterance = hasExplicitPatientReference(scrubbedSource);
    const hasContextCase = Boolean(context?.currentBed || context?.currentDisplayId || context?.inUseCaseId);
    const focusAuthorized =
      typeof context?.focusAuthorized === "boolean"
        ? context.focusAuthorized
        : context?.focusCaseId || context?.inUseCaseId
          ? isFocusAuthorized(context?.focusCaseId, context?.inUseCaseId)
          : true;

    if (
      shouldAskWhichPatient({
        clinicalWrite: true,
        text: scrubbedSource,
        explicitNewCase: false,
        hasContextCase,
        focusAuthorized,
        pasteFlow: false,
      }) &&
      !sanitized.needsClarification
    ) {
      errors.push(
        "AI-09 write-target authorization failed: unreferenced clinical write without authorized patient focus must ask for clarification."
      );
    }

    if (
      !explicitRefInUtterance &&
      !hasContextCase &&
      isImplicitPatientReference(ref) &&
      !sanitized.needsClarification
    ) {
      errors.push("AI-09 write task emitted without target patient resolution or clarification request.");
    }

    // Disambiguation check when census cases are provided
    if (Array.isArray(context?.censusCases) && context.censusCases.length > 0 && !sanitized.needsClarification) {
      const resolution = resolveInterpretedPatient({
        reference: ref,
        activeCase: context.inUseCaseId
          ? (context.censusCases.find((c: any) => c.id === context.inUseCaseId) || null)
          : null,
        censusCases: context.censusCases as any,
        allowImplicitFallback: focusAuthorized && !isImplicitPatientReference(ref) ? true : focusAuthorized,
      });
      if (resolution.status === "AMBIGUOUS" || resolution.status === "NOT_FOUND") {
        errors.push(`AI-09 patient disambiguation blocked write (${resolution.status}): clarification required.`);
      }
    }
  }

  if (hasPlaceholderLeak(sanitized)) {
    errors.push("Placeholder leaked into MATE output.");
  }

  return { valid: errors.length === 0, errors, warnings, sanitizedData: sanitized };
}

// ── Unified Dispatcher ─────────────────────────────────────────────────────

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

  if (taskId === "case_sheet_hpi") {
    const trimmed = (rawText || "").trim();
    if (!trimmed) return { valid: false, errors: ["AI-01 empty HPI output."], warnings: [] };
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
    if (hasPlaceholderLeak(trimmed)) {
      return { valid: false, errors: ["Placeholder leaked into clinical reasoning output."], warnings: [] };
    }
    return { valid: true, errors: [], warnings: [], sanitizedData: { text: trimmed } };
  }

  // JSON-structured tasks
  const parsedRes = extractAndParseJson(rawText);
  if (parsedRes.ok === false) {
    return { valid: false, errors: [parsedRes.error], warnings: [] };
  }

  if (
    taskId === "case_sheet_extract" ||
    taskId === "case_sheet_extract_complex" ||
    taskId === "mate_clinical_extract"
  ) {
    return validateCaseSheetExtractionOutput(parsedRes.data, scrubbedSource, context);
  }
  if (taskId === "discharge_summary" || taskId === "advanced_documentation") {
    return validateDischargeSummaryOutput(parsedRes.data, scrubbedSource, context);
  }
  if (taskId === "handover_parse" || taskId === "handover_compile" || taskId === "handover_refine") {
    return validateHandoverOutput(taskId, parsedRes.data, scrubbedSource, context);
  }
  if (taskId === "mate_interpret") {
    return validateMateInterpretationOutput(parsedRes.data, scrubbedSource, context);
  }

  return { valid: true, errors: [], warnings: [], sanitizedData: parsedRes.data };
}
