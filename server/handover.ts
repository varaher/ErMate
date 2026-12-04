// ============================================================
// ErMate — Complete Handover System
// File: server/handover.ts
// ============================================================

import Anthropic from '@anthropic-ai/sdk';
import { GoogleGenAI } from '@google/genai';
import { getRelevantLearnedRules, formatLearnedRulesPromptBlock } from './learningService.ts';
import { deidentifyText } from './deidentify.ts';
import { compileAlerts, type HandoverOutput } from './alertCompiler.ts';
import { extractCrossConsultations, shouldRenderConsultSection } from './crossConsultParser.ts';
import { isAbnormal } from './clinicalRanges.ts';
import { extractHandoverIdentity, vitalsOnly, buildHandoverFacts, detectHandoverChecks, type HandoverCheck } from '../src/utils/handoverAssessment.ts';

// ── Models ────────────────────────────────────────────────────
/** The one Gemini Pro model name for clinical text across the server (handover, compile-sheet, M&M audit). */
export const GEMINI_PRO_MODEL = (process.env.GEMINI_PRO_MODEL || '').trim() || 'gemini-3.1-pro-preview';
export const MODELS = {
  // Phase 2: overridable from Cloud Run env without a code change if a model name is retired.
  CLAUDE_SONNET:  process.env.HANDOVER_CLAUDE_SONNET_MODEL || 'claude-sonnet-4-6',
  CLAUDE_HAIKU:   process.env.HANDOVER_CLAUDE_HAIKU_MODEL || 'claude-haiku-4-5-20251001',
  GEMINI_FLASH:   'gemini-2.0-flash',   // whitelisted ONLY for vision/OCR — never call from here
  // Pro-tier only (never Flash). gemini-2.5-pro was shut down by Google on 16 Oct 2026 (every call returned 404 →
  // "AI model name not accepted"). Google's listed replacement is gemini-3.1-pro-preview. Overridable from Cloud Run
  // env GEMINI_PRO_MODEL so the next retirement needs no code change.
  GEMINI_PRO:     GEMINI_PRO_MODEL,
};

// ── Step 1: Preprocess — strip noise ─────────────────────────
// Phase 2 (4 Dec 2026): a line is removed only when it is PURE noise. A line that also carries a clinical value
// (SpO2, BP, pH, lactate, a % or a unit) is always kept — e.g. "O2 mask 5L, SpO2 94%" stays.
const CLINICAL_VALUE = /\b(?:spo2|sp\s?o2|bp|hr|pr|rr|gcs|grbs|ph|pco2|po2|hco3|lactate|lac|k\+?|na\+?|hb|wbc|trop|crp|temp)\b\s*[:=\-]?\s*\d|\d\s*(?:%|mm\s?hg|mg\/dl|mmol|meq|l\/min|lpm)\b/i;
const NOISE_LINES: RegExp[] = [
  /^.*Acknowledged By\s*:.*$/i,
  /^.*Acknowledged Date\s*Time\s*:.*$/i,
  /^.*VIP\s*SCORE.*$/i,
  /^.*WATERLOW.*$/i,
  /^.*DOCUMENTS?\s*HANDED?\s*OVER.*$/i,
  /^.*WITHOUT\s*ANY\s*(?:PHYSICAL\s*)?DAMAGE.*$/i,
  /^.*HANDOVERED?\s*WITHOUT.*$/i,
  /^.*ALL\s*FILES?\s*HANDED?\s*OVER.*$/i,
  /^.*BRUSHED.*TEETH.*$/i,
  /^.*DRESS\s*CHANGED.*$/i,
  /^.*HAD\s*FOOD.*$/i,
  /^.*PATIENT\s*SLEEP\s*WELL.*$/i,
  /^.*IPSG\s*\d.*$/i,
  /^.*EMPLOYEE\s*ID\s*:.*$/i,
  /^.*\bEXT\s*:\s*\d+.*$/i,
];
// Supply / inventory count lines ("NEB MASK 1  NASAL PRONGS 2", "VBG-2 ECG-1 CHEST X RAY-1") — only when the
// whole line is made of such counts.
const INVENTORY_LINE = /^\s*(?:(?:NEB\s*MASK|NASAL\s*PRONGS|O2\s*MASK|VBG|ECG|CHEST\s*X\s*RAY)\s*-?\s*\d+\s*[,;]?\s*)+$/i;

export function preprocessEMR(rawText: string): string {
  if (!rawText || typeof rawText !== 'string') return '';
  const kept = rawText.split(/\r?\n/).filter((line) => {
    if (/^\s*\t+\s*$/.test(line)) return false;                 // empty lab-table rows
    if (CLINICAL_VALUE.test(line)) return true;                  // never drop a clinical value
    if (INVENTORY_LINE.test(line)) return false;
    return !NOISE_LINES.some((re) => re.test(line));
  });
  return kept.join('\n')
    // Collapse repeated NO FRESH COMPLAINTS (keep the last one)
    .replace(/(NO\s*FRESH\s*COMPLAINTS\s*\n?)(?=[\s\S]*NO\s*FRESH\s*COMPLAINTS)/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ── Step 2: Put entries in clinical order (oldest first) ─────
// Phase 2 (4 Dec 2026): the order is worked out from each entry's own date/time — EMR exports may be newest-first,
// oldest-first or mixed. Only when fewer than two entries have a readable time is the old "newest-first"
// assumption used. Short entries ("Trop I positive", "ECG: AF") are kept.
const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
export function parseEntryTime(header: string): number | null {
  const h = header.trim();
  const tm = /(\d{1,2}):(\d{2})\s*(AM|PM)?/i.exec(h);
  let hour = tm ? parseInt(tm[1], 10) : 0;
  const min = tm ? parseInt(tm[2], 10) : 0;
  if (tm && tm[3]) { const pm = /pm/i.test(tm[3]); if (hour === 12) hour = pm ? 12 : 0; else if (pm) hour += 12; }
  let d = /^(\d{1,2})[-\/](\d{1,2})[-\/](\d{2,4})/.exec(h);
  if (d) {
    const y = d[3].length === 2 ? 2000 + parseInt(d[3], 10) : parseInt(d[3], 10);
    return Date.UTC(y, parseInt(d[2], 10) - 1, parseInt(d[1], 10), hour, min);
  }
  d = /^(\d{1,2})-([A-Za-z]{3})-(\d{2,4})/.exec(h);
  if (d && MONTHS[d[2].toLowerCase()] !== undefined) {
    const y = d[3].length === 2 ? 2000 + parseInt(d[3], 10) : parseInt(d[3], 10);
    return Date.UTC(y, MONTHS[d[2].toLowerCase()], parseInt(d[1], 10), hour, min);
  }
  const day = /^\[?Day\s*-?(\d+)\]?/i.exec(h);
  if (day) return Date.UTC(2000, 0, parseInt(day[1], 10), hour, min);
  return null;
}

const ENTRY_HEADER =
  /^(?:\[?Day\s*-?\d+\]?|\d{1,2}[-\/]\d{1,2}[-\/]\d{2,4}|\d{1,2}-[A-Za-z]{3}-\d{2,4})\s+\d{1,2}:\d{2}\s*(?:AM|PM)?\s*(?:\/\s*.+)?$/gim;

export function splitEMREntries(text: string): string[] {
  const starts: number[] = [];
  ENTRY_HEADER.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ENTRY_HEADER.exec(text)) !== null) starts.push(m.index);
  if (!starts.length) return [text.trim()].filter(Boolean);
  const parts: string[] = [];
  if (starts[0] > 0 && text.slice(0, starts[0]).trim()) parts.push(text.slice(0, starts[0]).trim()); // text before the first header
  starts.forEach((s, i) => {
    const chunk = text.slice(s, i + 1 < starts.length ? starts[i + 1] : text.length).trim();
    if (chunk) parts.push(chunk);
  });
  return parts;
}

/** Oldest first. Uses timestamps when at least two entries have one; otherwise assumes a newest-first export. */
export function orderEMREntries(cleanedText: string): { text: string; method: 'timestamps' | 'assumed-newest-first' | 'single' } {
  if (!cleanedText || typeof cleanedText !== 'string') return { text: '', method: 'single' };
  const parts = splitEMREntries(cleanedText);
  if (parts.length <= 1) return { text: cleanedText.trim(), method: 'single' };
  const timed = parts.map((p, i) => ({ p, i, t: parseEntryTime(p.split('\n')[0]) }));
  const known = timed.filter((x) => x.t !== null);
  let ordered: string[];
  let method: 'timestamps' | 'assumed-newest-first';
  if (known.length >= 2) {
    // An undated piece stays with the dated entry it followed in the original text.
    let lastT = -Infinity;
    const keyed = timed.map((x) => { if (x.t !== null) lastT = x.t; return { ...x, k: x.t ?? lastT }; });
    ordered = [...keyed].sort((a, b) => (a.k - b.k) || (a.i - b.i)).map((x) => x.p);
    method = 'timestamps';
  } else {
    ordered = [...parts].reverse();
    method = 'assumed-newest-first';
  }
  return { text: ordered.join('\n\n───────────────────\n\n'), method };
}

/** Kept for existing callers (the compile-sheet route). Now orders by timestamps when available. */
export function reverseEMREntries(cleanedText: string): string {
  const r = orderEMREntries(cleanedText);
  console.log(`[Handover] Entries ordered (${r.method})`);
  return r.text;
}

// ── Step 3: Route to correct model (Claude Primary, Gemini Fallback for Handover) ──────
export function selectModel(charCount: number): {
  model: string;
  provider: 'claude' | 'gemini';
  fallbackModel: string;
  fallbackProvider: 'claude' | 'gemini';
} {
  if (charCount > 8000) {
    return {
      model: MODELS.CLAUDE_SONNET,
      provider: 'claude',
      fallbackModel: MODELS.CLAUDE_HAIKU,
      fallbackProvider: 'claude'
    };
  }
  return {
    model: MODELS.CLAUDE_HAIKU,
    provider: 'claude',
    fallbackModel: MODELS.CLAUDE_SONNET,
    fallbackProvider: 'claude'
  };
}

// ── Step 4: The extraction prompt ────────────────────────────
export function buildHandoverPrompt(processedText: string): string {
  const relevantRules = getRelevantLearnedRules(processedText, "handover_synthesis", 8);
  const rulesBlock = formatLearnedRulesPromptBlock(relevantRules);
  return `
You are ErMate's handover synthesis engine for Indian Emergency Departments & Hospital Wards.

You generate concise, clinically complete shift-to-shift handover cards for patients, including ER boarders and ward admissions.

CORE PRINCIPLES:
1. Section 3 (Initial Presentation at Arrival) is WRITE-ONCE and extracted ONLY from the EARLIEST entry (at top of reversed text).
2. Section 10/11 (Adjuncts / Lines / Devices NOW) is MUTABLE and updated for the current shift.
3. Conciseness is achieved by removing repetition and stable/normal data.
4. NEVER remove abnormal, trending, or pending-critical data to save space.

CLINICAL VALIDATION RULES (acceptance V3 — mandatory):
 1. Never convert a dictated differential into a confirmed diagnosis — put it in "differentials"; "diagnosis" stays "" unless a provisional/working diagnosis is explicitly written.
 2. Never invent missing normal findings. Not mentioned = null / "Not documented".
 3. Never silently correct an implausible value (e.g. "heart rate 1017", "amoxicillin 4 mg", "6 units" of a non-unit drug). Copy it as written AND list it in "clarifications".
 4. Never confuse advice with administration: a "Treatment:" / plan list is ORDERED, not given, unless the text says given/administered.
 5. Never confuse historical treatment with current treatment: anything given at an outside/referring hospital goes in "outsideHospitalTreatment", in the order given.
 6. Never combine observations from different time points into one vital set: an outside-hospital value (e.g. BP 220/120 at the outside hospital) belongs to "timeline", never to latestVitals / vitalsNow.
 7. Never treat history given by a bystander as consent.
 8. Never classify presenting complaints or physical examination as investigation results. Tests that are only listed go in "investigationsAwaited".
 9. Preserve every clinically significant value, medication and pending action.
10. Put every uncertain item (implausible value, unclear drug / dose / route / unit, conflicting procedure statements, unclear allergy, unclear current airway) in "clarifications" for the clinician to confirm.
Identity: bed number only. NEVER output a patient's name; if no bed is written use null.
${rulesBlock}

The EMR text below has been put in chronological order.
The OLDEST entry is at the TOP.
The NEWEST entry is at the BOTTOM.
Read TOP to BOTTOM.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
REQUIRED OUTPUT STRUCTURE — STRICT JSON
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

{
  "patientLabel": {
    "name": "string (\"Bed X\" only — NEVER a patient name)",
    "ageSex": "string (e.g. 57F, 48M)",
    "bed": "string | null",
    "currentLocation": "string | null (e.g. ER Bay 3, OT, SICU Bed 2, Ward 4B - track physical location NOW)",
    "erNumber": "string | null",
    "admittingConsultant": "string | null",
    "admittingDepartment": "string | null",
    "admissionDecisionDate": "string | null",
    "daysInERSinceAdmission": "number | null",
    "erBoarder": "boolean (true if admission order exists but patient remains physically in ER)",
    "inERSince": "string | null (earliest timestamp or arrival time)",
    "status": "critical | unstable | stable | discharge",
    "treatingERPhysician": "string | null"
  },

  "alertBanner": {
    "criticalAllergies": "string | null",
    "codeStatus": "string | null",
    "criticalValues": ["string"],
    "pendingCritical": ["string"],
    "isolationPrecautions": "string | null",
    "fallRisk": "boolean",
    "summary": "string (A physician skimming ONLY this line should be safe. State 'No critical alerts flagged' if nothing qualifies)"
  },

  "initialPresentation": {
    "chiefComplaint": "string (ONE LINE original chief complaint from EARLIEST entry)",
    "initialVitals": "string | null (Vitals documented at initial presentation)",
    "abcdeArrival": "string | null (Airway, Breathing, Circulation, Disability, Exposure findings on arrival)",
    "initialImpression": "string | null (Initial clinical impression on arrival)",
    "adjunctsAtArrival": {
      "ecg": "string | null (e.g. Done · NSR rate 78 or ST elevation V1-V4 ⚠)",
      "vbg": "string | null (Extract ALL values e.g. pH 7.2 · pCO2 58.6 · pO2 43.1 · HCO3 25.8 · Lac 6.7 · Glu 428 · Na 136 · K 4.6)",
      "abg": "string | null (Formal ABG if done for intubated/respiratory cases)",
      "grbs": "string | null (e.g. 204 mg/dL)",
      "lactate": "string | null (e.g. 6.7 mmol/L)",
      "troponinPOC": "string | null (e.g. Positive / Negative)",
      "bedsideEcho": "string | null (e.g. Good LV · IVC collapsing · No pericardial effusion · No B-lines)",
      "efast": "string | null (e.g. Pericardial: Negative · RUQ: Negative · LUQ: Negative · Suprapubic: Negative · Lungs: No pneumothorax)",
      "outsideReports": "string | null (e.g. MRI Brain outside 19-07-2026 reviewed · CT Head outside Normal)",
      "physicalOnArrival": "string | null (What patient physically came in with e.g. 18G IV cannula outside · O2 mask 5L)"
    }
  },

  "presentingComplaint": "string (ONE LINE original chief complaint from EARLIEST entry)",

  "adjunctsAtArrival": {
    "ecg": "string | null",
    "vbg": "string | null",
    "abg": "string | null",
    "grbs": "string | null",
    "lactate": "string | null",
    "troponinPOC": "string | null",
    "bedsideEcho": "string | null",
    "efast": "string | null",
    "outsideReports": "string | null",
    "physicalOnArrival": "string | null"
  },

  "courseInERDayWise": [
    {
      "date": "string (e.g. [Day 1] or 25/07/2026)",
      "summary": "string (SYNTHESISE — ONE condensed clinical sentence per calendar day. DO NOT copy raw entry lines or nursing logs!)"
    }
  ],

  "activeProblemList": [
    {
      "problem": "string",
      "status": "Resolved | Ongoing | Pending workup",
      "note": "string | null"
    }
  ],

  "pastMedicalHistory": "string | null (Extract ALL past medical history, comorbidities, and surgical history. If buried in the presenting complaint, extract it here. NEVER return null if PMH exists.)",

  "crossConsultations": [
    {
      "department": "string",
      "consultant": "string (SPECIALTY NAME ONLY e.g. 'General Medicine' or 'Cardiology' — NEVER DOCTOR NAMES like 'Dr. Salini' or 'Dr. Dawn')",
      "dateSeen": "string",
      "recommendation": "string",
      "status": "Completed | Awaiting review | Awaiting re-consult | Not actioned",
      "flagged": "boolean (true if recommendation not yet actioned)"
    }
  ],

  "investigations": {
    "trends": [
      {
        "parameter": "string (e.g. Creatinine, Hb, CRP)",
        "values": "string (Show TREND: e.g. 1.0 → 1.3 → 2.9 ↑↑ or 7.9 → 8.4 → 8.8 ↑ improving)"
      }
    ],
    "normalSummary": "string | null (e.g. Routine bloods otherwise unremarkable throughout)",
    "imaging": "string | null",
    "ecg": "string | null",
    "echo": "string | null",
    "vbg": "string | null",
    "cultures": "string | null",
    "other": "string | null"
  },

  "currentMedications": ["string (Current active orders, flag changes e.g. Inj Ceftriaxone 1g BD [NEW])"],

  "adjunctsNow": {
    "ivAccess": "string | null (e.g. 18G right AC · 16G left forearm)",
    "centralLine": "string | null (e.g. Right IJV · Day 3 of insertion)",
    "arterialLine": "string | null (e.g. Right radial for continuous BP)",
    "catheter": "string | null (e.g. Foley 14F in situ · UO 35ml/hr)",
    "oxygenDelivery": "string | null (e.g. 5L nasal prongs → SpO2 97% or ETT 7.5 depth 22cm CMV mode)",
    "drains": "string | null (e.g. Right PCN tube in situ · Lumbar drain Day 2 · JP drain 50ml/day)",
    "monitoring": "string | null (e.g. Cardiac monitor · SpO2 continuous · NIBP q1h)",
    "ngt": "string | null (e.g. NGT in situ · feeds ongoing)",
    "other": "string | null"
  },

  "adjuncts": {
    "ivAccess": "string | null",
    "centralLine": "string | null",
    "arterialLine": "string | null",
    "catheter": "string | null",
    "oxygenDelivery": "string | null",
    "drains": "string | null",
    "monitoring": "string | null",
    "ngt": "string | null",
    "other": "string | null"
  },

  "managementPlan": {
    "done": ["string (Past tense actions completed)"],
    "pending": ["string (Action items pending with target date/time)"]
  },

  "erBoardingStatus": {
    "reasonForERRetention": "string | null (e.g. No MICU bed available)",
    "whoTrackingBed": "string | null",
    "durationInERPostAdmission": "string | null",
    "riskOfProlongedStay": "string | null (e.g. Fall risk from prolonged ER stay)"
  },

  "bystanderConsent": "string | null",

  "latestVitals": {
    "timestamp": "string | null (e.g. 08:30 AM)",
    "hr": "string | null",
    "bp": "string | null",
    "spo2": "string | null",
    "rr": "string | null",
    "temp": "string | null",
    "gcs": "string | null",
    "grbs": "string | null",
    "trend": "string | null (↑, ↓, → against prior reading)"
  },

  "story": "string (Clinical narrative summary, 2-3 sentences)",
  "pmh": "string | null (Extract ALL past medical history, comorbidities, and surgical history. NEVER return null if PMH exists anywhere in the text)",
  "diagnosis": "string (Extract the FULL primary provisional diagnosis or assessment. DO NOT output generic placeholders like \"Under evaluation\" if clinical details or angiogram findings exist)",
  "done": ["string (List of completed actions)"],
  "toBeDone": ["string (List of pending items)"],
  "vitalsNow": "string | null (Formatted string of latest vitals with timestamp)",
  "criticalAlerts": ["string (Array of abnormal values)"],
  "bystander": "string | null (Bystander update — counselling / consent only; history from a bystander is NOT consent)",
  "differentials": ["string (Documented differential diagnoses, exactly as dictated; never promoted to diagnosis)"],
  "outsideHospitalTreatment": ["string (Treatment given BEFORE arrival at an outside/referring hospital, in order, as dictated)"],
  "timeline": [{ "when": "string (e.g. 'yesterday evening', '05:00', '09:00 · outside')", "what": "string" }],
  "investigationsAwaited": ["string (Tests listed/sent with no result documented)"],
  "clarifications": [{ "label": "string (what to confirm, e.g. 'Heart rate \"1017\" — implausible')", "source": "string (the dictated words)", "severity": "high | check" }],
  "alertRow": "string (LAST LINE of handover card: ⚠ [critical values] · [pending] · [diagnosis] OR ✓ Stable · For discharge · [diagnosis])"
}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
STRICT RULES — NEVER VIOLATE
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
1. Section 3 (chief complaint & arrival findings) MUST come strictly from the earliest entry at the top.
2. Never silently drop an abnormal or pending value.
3. Flag anything new since last handover explicitly.
4. Do NOT repeat 'vitals stable' across multiple days — say 'Stable Day 1-3' once.
5. If a field is absent write null or empty array.
6. Never use nursing handover lines as clinical diagnoses.
7. courseInERDayWise Rules:
   SYNTHESISE — do not copy raw entry lines or nursing logs.
   WRONG (what you must NOT do):
   "08:30: PATIENT VITALS EVALUATED. 09:00: HANDOVER GIVEN TO RN ABILA. 10:15: DR. PRINCE REVIEWED PATIENT."
   RIGHT (what you must produce):
   "[Day 1]: Arrived with breathlessness. SpO₂ 80%→97% on O₂. CT confirmed pericardial effusion. Gen Med reviewed. ICU referral made."

   RULES FOR courseInERDayWise:
   - One line per calendar day maximum.
   - Synthesise all entries for that day into ONE clinical summary sentence.
   - Include ONLY events that changed the clinical picture.
   - EXCLUDE completely: Nursing handover lines, "Vitals checked and recorded", "No fresh complaints", "Handover given to RN [name]", "Documents handed over", staff/doctor names.
   - INCLUDE only: New clinical findings, new investigations + results, new medications started, significant vital changes, consultation outcomes, procedures performed, disposition decisions.

8. Doctor Names & Identities:
   - NEVER output real doctor or consultant names in JSON fields.
   - For consultations: use specialty/department name only ('General Medicine reviewed' NOT 'Dr. Salini reviewed').
   - For treatingERPhysician: output null or '[DOCTOR]'.

9. Return STRICT VALID JSON ONLY. No markdown wrapper, no extra explanations.

EMR TEXT (oldest entry at top):
"""
${processedText}
"""
`;
}

let anthropicDisabledUntil = 0; // epoch ms; 0 = not disabled
const ANTHROPIC_DISABLE_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes

function isAnthropicCurrentlyDisabled(): boolean {
  return Date.now() < anthropicDisabledUntil;
}

// ── Claude caller ─────────────────────────────────────────────
async function callClaude(
  prompt: string,
  model: string
): Promise<string> {
    if (isAnthropicCurrentlyDisabled()) {
    throw new Error('ErMate is disabled due to previous credit/auth issue.');
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey || apiKey.trim() === '' || apiKey === 'MY_ANTHROPIC_API_KEY') {
      anthropicDisabledUntil = Date.now() + ANTHROPIC_DISABLE_COOLDOWN_MS;
    throw new Error('ANTHROPIC_API_KEY environment variable is missing.');
  }

  try {
    const anthropic = new Anthropic({ apiKey });
    const msg = await anthropic.messages.create({
      model,
      // The handover JSON (many sections) routinely exceeds 2048 tokens for real EMR
      // pastes; a truncated reply is invalid JSON and sent every attempt to the
      // "extraction failed" fallback. 8192 leaves ample headroom.
      // Phase 2: 16k — multi-day EMR handovers were being cut off at 8k ("truncated" -> fallback).
      max_tokens: 16000,
      temperature: 0.0,
      messages: [{ role: 'user', content: prompt }],
    });
    if ((msg as any).stop_reason === 'max_tokens') {
      throw new Error(`Handover reply truncated at max_tokens (${model}); trying next model.`);
    }
    return ((msg.content[0] as any).text as string)
      .replace(/```json\n?/g, '')
      .replace(/```\n?/g, '')
      .trim();
   } catch (err: any) {
    // FIX (Sept 2026): removed status 400 from the disable trigger, same
    // correction applied to callClaudeSonnetOnly in server.ts (Finding P)
    // and extractPatternsFromUnprocessedFeedback in learningService.ts.
    // A 400 is commonly a malformed request or deprecated model name, not
    // a billing/auth problem — it shouldn't disable Claude for handover
    // synthesis sitewide for 5 minutes. Only 401 (bad key) and 402/
    // credit-balance (insufficient credit) genuinely indicate the key
    // itself is the problem.
    if (err?.status === 401 || err?.status === 402 || String(err?.message || "").includes("credit balance")) {
      console.warn('[Handover] Anthropic credit balance low or key issue. Routing handover tasks to Gemini.');
      anthropicDisabledUntil = Date.now() + ANTHROPIC_DISABLE_COOLDOWN_MS;
    }
    throw err;
  }
}

// ── Gemini caller ─────────────────────────────────────────────
async function callGemini(
  prompt: string,
  model: string
): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey.trim() === '') {
    throw new Error('GEMINI_API_KEY environment variable is missing.');
  }
  const ai = new GoogleGenAI({ apiKey });

  // Do NOT include any Flash-tier model here. If the requested Pro model
  // fails, that failure must propagate up to the caller (which falls
  // through to the heuristic fallback) — never silently substitute Flash.
  try {
    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        temperature: 0.0,
        responseMimeType: 'application/json',
      },
    });
    return (response.text || '')
      .replace(/```json\n?/g, '')
      .replace(/```\n?/g, '')
      .trim();
  } catch (err: any) {
    console.warn(`[Handover] Gemini Pro (${model}) failed:`, err?.message || err);
    throw err;
  }
}

// ── Safe JSON parse ───────────────────────────────────────────
function safeJSON(raw: string): any | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    // Try extracting JSON from response
    const match = raw.match(/\{[\s\S]+\}/);
    if (match) {
      try { return JSON.parse(match[0]); } catch {}
    }
    return null;
  }
}

// ── Alert severity ────────────────────────────────────────────
export function getAlertSeverity(
  alertRow: string
): 'critical' | 'warning' | 'stable' {

  if (!alertRow || alertRow.startsWith('✓')) {
    return 'stable';
  }

  const criticalSignals = [
    'HR >1', 'HR 1', 'HR 2',      // tachycardia
    'SpO₂', 'Temp 10',             // hypoxia/fever
    'BP <', 'pH 7.1', 'pH 7.2',   // acidosis
    'Lactate', 'AKI', 'MICU',      // organ dysfunction
    'not reviewed', 'not done',    // missed actions
    'Trop', 'GRBS >3', 'K <',     // critical labs
    'Urology', 'PAC', 'pending ⚠', // urgent pending
  ];

  if (criticalSignals.some(s =>
    alertRow.toLowerCase().includes(s.toLowerCase())
  )) {
    return 'critical';
  }

  return 'warning';
}

// ── Robust Name & Timestamp Extraction Utility ────────────────
export function extractPatientNameAndTimestamp(rawText: string): {
  name: string;
  ageGender: string;
  time: string | null;
  bed: string | null;
} {
  // Shared rule (src/utils/handoverAssessment.ts, 4 Dec 2026): bed number only — never a patient name;
  // "room air" / "bedside" are not beds, "5 min" is not an age, "Dec" / "Dr" are not names.
  return extractHandoverIdentity(rawText);
}

// ── Extract Treating Physician if explicitly established in source ───
export function extractTreatingPhysicianFromSource(rawText: string, handoverAuthor?: string): string | null {
  if (!rawText || typeof rawText !== "string") return null;
  const patterns = [
    /(?:treating\s*(?:er\s*)?(?:physician|doctor|clinician|resident)|er\s*physician|duty\s*(?:doctor|mo)|attending\s*(?:physician|doctor)|seen\s*by|evaluated\s*by|primary\s*(?:doctor|physician))\s*[:=-]?\s*(?:Dr\.?\s*)?([A-Za-z]+(?:\s+[A-Za-z]+){0,3})/i,
    /(?:Dr\.?\s*([A-Za-z]+(?:\s+[A-Za-z]+){0,3}))\s*\((?:treating|er\s*physician|duty\s*doctor|resident|cmo)\)/i
  ];
  for (const pat of patterns) {
    const match = rawText.match(pat);
    if (match && match[1]) {
      const name = match[1].trim().replace(/[,\.\n\r\(\);].*$/, "").trim();
      if (name.length >= 2 && !/^(?:hospital|emergency|department|resident|officer|physician|doctor|consultant|unit|team|not|nil|none)$/i.test(name)) {
        return name.startsWith("Dr.") || name.startsWith("Dr ") ? name : `Dr. ${name}`;
      }
    }
  }
  // Only use handoverAuthor if the source text explicitly indicates they are the treating physician
  if (handoverAuthor && handoverAuthor.trim().length > 2) {
    const cleanAuthor = handoverAuthor.replace(/^Dr\.?\s*/i, "").trim().toLowerCase();
    const isExplicitlyAuthor = new RegExp(`(?:treating|attending|primary|seen\\s*by|duty\\s*doctor|er\\s*doctor|evaluated\\s*by).*?${cleanAuthor}`, 'i').test(rawText);
    if (isExplicitlyAuthor) {
      return handoverAuthor.startsWith("Dr.") ? handoverAuthor : `Dr. ${handoverAuthor}`;
    }
  }
  return null;
}

// ── Heuristic Fallback Handover Data ──────────────────────────
/**
 * Acceptance V3: the clinician-facing "check before acting" list = what the AI flagged + ErMate's own
 * deterministic checks on the source text. An AI that misses a doubtful item can never hide it.
 */
export function mergeHandoverChecks(aiChecks: unknown, sourceText: string): HandoverCheck[] {
  const out: HandoverCheck[] = [];
  const key = (l: string) => l.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 40);
  const push = (c: HandoverCheck) => { if (c.label && !out.some((o) => key(o.label) === key(c.label))) out.push(c); };
  for (const c of detectHandoverChecks(sourceText)) push(c);
  if (Array.isArray(aiChecks)) for (const a of aiChecks) {
    const label = typeof a === 'string' ? a : String(a?.label || a?.item || a?.issue || '').trim();
    if (!label) continue;
    // Same item already flagged by the rules (e.g. both mention "1017") → keep one.
    const nums = label.match(/\d+(?:\.\d+)?/g) || [];
    if (nums.length && out.some((o) => nums.every((n) => o.label.includes(n)))) continue;
    push({ label, source: String(a?.source || a?.quote || ''), severity: a?.severity === 'high' ? 'high' : 'check' });
  }
  return out;
}

export function buildHeuristicFallback(rawText: string, failureReason = "AI unavailable"): any {
  const extracted = extractPatientNameAndTimestamp(rawText);
  // Acceptance V3: one deterministic pass gives every section; nothing corrected, nothing invented.
  const facts = buildHandoverFacts(rawText);
  let presentingComplaint = facts.presentingComplaint || "Not documented";

  if (rawText && presentingComplaint === "Not documented") {
    const complaintMatch = rawText.match(/(?:presenting\s+complaint|chief\s+complaint|complaints?\s+of|c\/o|complaining\s+of)\s*[:=-]?\s*([^\n\r]+)/i);
    // Needs real words — never a stray "S:" label.
    if (complaintMatch && complaintMatch[1] && /[A-Za-z]{3,}/.test(complaintMatch[1])) {
      // Dictation is often one long paragraph: keep the first sentence only, not the whole note.
      const first = complaintMatch[1].split(/(?<=[a-z0-9)])\.\s+(?=[A-Z])/)[0].trim();
      presentingComplaint = first.length > 220 ? first.slice(0, 220).replace(/\s+\S*$/, '') + '…' : first;
    }
  }

  const phiResult = deidentifyText(rawText);
  const crossConsults = extractCrossConsultations(phiResult.deidentified);

  const fallbackData: any = {
    patientLabel: {
      name: extracted.name,
      ageSex: extracted.ageGender,
      bed: extracted.bed,
      erNumber: null,
      admittingConsultant: null,
      admittingDepartment: null,
      admissionDecisionDate: null,
      daysInERSinceAdmission: null,
      erBoarder: false,
      inERSince: extracted.time,
      status: 'unstable',
      treatingERPhysician: null,
    },
    alertBanner: {
      criticalAllergies: null,
      codeStatus: null,
      criticalValues: [],
      pendingCritical: [],
      isolationPrecautions: null,
      fallRisk: false,
      summary: "No critical alerts flagged"
    },
    presentingComplaint,
    courseInERDayWise: [],
    activeProblemList: [],
    // Clinical course (time-ordered), outside-hospital events marked.
    story: facts.timeline.map((e) => `${e.when}: ${e.what}`).join("\n"),
    timeline: facts.timeline,
    referredFrom: facts.referredFrom,
    pmh: null,
    pastMedicalHistory: null,
    // Rule: a differential is never promoted to a diagnosis.
    diagnosis: facts.provisionalDiagnosis || "",
    differentials: facts.differentials,
    crossConsultations: crossConsults,
    investigations: {
      trends: [],
      normalSummary: null,
      imaging: null,
      ecg: null,
      echo: null,
      vbg: null,
      cultures: null,
      other: facts.results.length ? facts.results.map((r) => `${r.testName} ${r.result}`).join(" · ") : null
    },
    investigationResults: facts.results,
    investigationsAwaited: facts.investigationsAwaited,
    currentMedications: [],
    adjuncts: {
      ivAccess: null,
      catheter: null,
      oxygenDelivery: null,
      monitoring: null,
      other: null
    },
    // No invented task: an AI failure is shown in the alert row, never as a to-do item.
    // Rule 4: ER "Treatment:" lines are ORDERS — shown as ordered, never as given. Rule 5: outside-hospital
    // treatment is kept in its own list.
    managementPlan: { done: [], pending: [] },
    done: facts.erTreatment.map((x) => `Ordered: ${x}`),
    outsideHospitalTreatment: facts.outsideTreatment,
    toBeDone: [
      ...facts.plan,
      ...(facts.investigationsAwaited.length ? [`Await: ${facts.investigationsAwaited.join(", ")}`] : []),
    ],
    disposition: facts.disposition,
    pupils: facts.pupils,
    erBoardingStatus: {
      reasonForERRetention: null,
      whoTrackingBed: null,
      durationInERPostAdmission: null,
      riskOfProlongedStay: null
    },
    bystanderConsent: null,
    latestVitals: {
      timestamp: extracted.time,
      hr: null,
      bp: null,
      spo2: null,
      rr: null,
      temp: null,
      gcs: null,
      grbs: null,
      trend: "→"
    },
    vitalsNow: [facts.arrivalVitals, facts.pupils].filter(Boolean).join(" · ") || null,
    criticalAlerts: [],
    bystander: facts.bystander,
    clarifications: facts.checks,
    alertRow: `⚠ UNVERIFIED DRAFT — AI summary not available (${failureReason}). Sections are copied from the notes; review before handover.`,
    extractionStatus: "failed",
    aiFailureReason: failureReason,
    rawNotes: rawText
  };

   const compiledAlerts = compileAlerts({
    patientHeader: { name: extracted.name, bed: extracted.bed },
    labs: [],
    crossConsultations: crossConsults,
    latestVitals: { timestamp: extracted.time, bp: null, hr: null, rr: null, spo2: null, temp: null, grbs: null, gcs: null }
  });
  if (compiledAlerts) {
    fallbackData.alertBanner.summary = compiledAlerts;
    fallbackData.alertBanner.criticalValues = compiledAlerts.split(" | ");
  }

  return fallbackData;
}

function sanitizeHandoverPatient(data: any): any {
  if (!data || typeof data !== 'object') return data;
  const result = { ...data };
  const pl = { ...(result.patientLabel || {}) };

  const medTerms = [
    'fever', 'cough', 'cold', 'pain', 'complaint', 'breathless', 'vomiting',
    'distension', 'displacement', 'pcn', 'presented', 'patient', 'history',
    'since', 'edema', 'oedema', 'evaluati', 'c/o', 'dizziness', 'weakness',
    'rhinorrhea', 'sore', 'throat', 'nausea', 'seizure', 'syncope'
  ];

  let rawName = pl.name || result.name;
  if (rawName && typeof rawName === 'string') {
    const lower = rawName.toLowerCase();
    const hasMedTerm = medTerms.some(t => lower.includes(t));
    const isTooLong = rawName.length > 35;
    const hasDigit = /\d/.test(rawName) && !/^Bed\s+\d+$/i.test(rawName);

    if (hasMedTerm || isTooLong || hasDigit) {
      if (!result.presentingComplaint || result.presentingComplaint === 'Presenting complaint recorded.') {
        result.presentingComplaint = rawName;
      }
      rawName = pl.bed ? `Bed ${pl.bed}` : 'Bed Patient';
    }
  } else {
    rawName = pl.bed ? `Bed ${pl.bed}` : 'Bed Patient';
  }

  let cleanAgeSex = pl.ageSex || result.ageGender || 'Unknown';
  if (cleanAgeSex && typeof cleanAgeSex === 'string' && cleanAgeSex !== 'Unknown') {
    const match = cleanAgeSex.match(/(\d{1,3})\s*([MF])/i);
    if (match) {
      cleanAgeSex = `${match[1]}${match[2].toUpperCase()}`;
    } else {
      const ageOnly = cleanAgeSex.match(/\b\d{1,3}\b/);
      if (ageOnly) {
        cleanAgeSex = `${ageOnly[0]}y`;
      } else if (cleanAgeSex.length > 10) {
        cleanAgeSex = 'Unknown';
      }
    }
  }

  // Ensure inERSince is captured if missing
  if (!pl.inERSince && result.rawNotes) {
    const extractedTime = extractPatientNameAndTimestamp(result.rawNotes).time;
    pl.inERSince = extractedTime;
  }

  pl.name = rawName;
  pl.ageSex = cleanAgeSex;
  result.patientLabel = pl;
  result.name = rawName;
  result.ageGender = cleanAgeSex;

  return result;
}

// ── Normalise one model reply into the handover card (exported for tests) ──
export function normalizeHandoverOutput(
  parsed: any,
  ctx: { rawText: string; doctorName?: string; reversed: string; deidentified: string },
): any {
  const { rawText, doctorName, reversed } = ctx;
  const phiResult = { deidentified: ctx.deidentified };
      // Normalise parsed result
  const pl = parsed.patientLabel || {};
  const name = pl.name || parsed.name || "Bed Patient";
  const ageSex = pl.ageSex || parsed.ageGender || "Unknown";
  const status = pl.status || "unstable";
  const diagnosis = parsed.diagnosis || parsed.provisionalDiagnosis || "";
  
  const mgmtPlan = parsed.managementPlan || {};
  const done = Array.isArray(parsed.done) ? parsed.done : (Array.isArray(mgmtPlan.done) ? mgmtPlan.done : []);
  const toBeDone = Array.isArray(parsed.toBeDone) ? parsed.toBeDone : (Array.isArray(mgmtPlan.pending) ? mgmtPlan.pending : []);
  const vitalsNow = parsed.vitalsNow || parsed.vitals || null;
  const criticalAlerts = Array.isArray(parsed.criticalAlerts) ? parsed.criticalAlerts : [];
  const pmh = parsed.pmh || parsed.pastMedicalHistory || null;
  const story = parsed.story || "";
     const alertRow = parsed.alertRow || "⚠ Alert status not determined by ErMate — review full notes before handover";

const alertBanner = parsed.alertBanner || {
  criticalAllergies: null,
  codeStatus: null,
  criticalValues: criticalAlerts,
  pendingCritical: [],
  isolationPrecautions: null,
  fallRisk: false,
  summary: criticalAlerts.length > 0
    ? criticalAlerts.join(" · ")
    : "⚠ Alert status not determined by ErMate — review full notes before handover"
};
  const courseInERDayWise = Array.isArray(parsed.courseInERDayWise) ? parsed.courseInERDayWise : [];
  const activeProblemList = Array.isArray(parsed.activeProblemList) ? parsed.activeProblemList : [];
  let crossConsultations = Array.isArray(parsed.crossConsultations) ? parsed.crossConsultations : [];
  const currentMedications = Array.isArray(parsed.currentMedications) ? parsed.currentMedications : [];

  // Deterministic cross consultation parsing fallback/enhancement
  const deterministicConsults = extractCrossConsultations(phiResult.deidentified);
  if (crossConsultations.length === 0 && deterministicConsults.length > 0) {
    crossConsultations = deterministicConsults;
  }

  const investigations = parsed.investigations || {
    trends: [],
    normalSummary: null,
    imaging: null,
    ecg: null,
    echo: null,
    vbg: null,
    cultures: null,
    other: null
  };

  const adjunctsNow = parsed.adjunctsNow || parsed.adjuncts || {
    ivAccess: null,
    centralLine: null,
    arterialLine: null,
    catheter: null,
    oxygenDelivery: null,
    drains: null,
    monitoring: null,
    ngt: null,
    other: null
  };

  const adjunctsAtArrival = parsed.adjunctsAtArrival || parsed.initialPresentation?.adjunctsAtArrival || {
    ecg: null,
    vbg: null,
    abg: null,
    grbs: null,
    lactate: null,
    troponinPOC: null,
    bedsideEcho: null,
    efast: null,
    outsideReports: null,
    physicalOnArrival: null
  };

  const initialPresentation = parsed.initialPresentation || {
    chiefComplaint: parsed.presentingComplaint || "Not documented",
    initialVitals: parsed.vitalsNow || null,
    abcdeArrival: null,
    initialImpression: parsed.diagnosis || null,
    adjunctsAtArrival
  };

  const erBoardingStatus = parsed.erBoardingStatus || {
    reasonForERRetention: null,
    whoTrackingBed: null,
    durationInERPostAdmission: null,
    riskOfProlongedStay: null
  };

  const latestVitals = parsed.latestVitals || {
    timestamp: pl.inERSince || null,
    hr: null,
    bp: null,
    spo2: null,
    rr: null,
    temp: null,
    gcs: null,
    grbs: null,
    trend: "→"
  };

  // Post-synthesis Rule-based Alert Compilation
     // Post-synthesis Rule-based Alert Compilation
  const handoverOutputShape: HandoverOutput = {
    patientHeader: {
      name,
      bed: pl.bed || null,
    },
    criticalAllergies: alertBanner.criticalAllergies || null,
    initialPresentation: {
      vitals: {
        hr: latestVitals.hr,
        spo2: latestVitals.spo2,
        rr: latestVitals.rr,
        bp: latestVitals.bp,
        temp: latestVitals.temp,
        grbs: latestVitals.grbs,
      },
      // adjunctsAtArrival.vbg is a free-text STRING per the AI schema,
      // not an object — pass it through as-is, compileAlerts()
      // handles the string-vs-object parsing internally.
      vbgAbg: adjunctsAtArrival.vbg as any,
      troponinPOC: adjunctsAtArrival.troponinPOC || null,
    },
    labs: Array.isArray(investigations.trends) ? investigations.trends.map((t: any) => ({
      panel: t.testName || "Lab Test",
      values: Array.isArray(t.values) ? t.values.map((v: any) => ({
        name: t.testName,
        value: v.val || v.value,
        isAbnormal: Boolean(v.isAbnormal || isAbnormal(t.testName?.toLowerCase() as any, parseFloat(v.val || v.value)))
      })) : []
    })) : [],
    managementPlan: {
      pending: Array.isArray(toBeDone) ? toBeDone : []
    },
    crossConsultations: Array.isArray(crossConsultations) ? crossConsultations : [],
    latestVitals: {
      timestamp: latestVitals.timestamp || null,
      bp: latestVitals.bp || null,
      hr: typeof latestVitals.hr === 'number' ? latestVitals.hr : parseFloat(latestVitals.hr) || null,
      rr: typeof latestVitals.rr === 'number' ? latestVitals.rr : parseFloat(latestVitals.rr) || null,
      spo2: typeof latestVitals.spo2 === 'number' ? latestVitals.spo2 : parseFloat(latestVitals.spo2) || null,
      temp: typeof latestVitals.temp === 'number' ? latestVitals.temp : parseFloat(latestVitals.temp) || null,
      grbs: typeof latestVitals.grbs === 'number' ? latestVitals.grbs : parseFloat(latestVitals.grbs) || null,
      gcs: latestVitals.gcs || null,
    }
  };

  const compiledAlertsString = compileAlerts(handoverOutputShape);
  if (compiledAlertsString) {
    alertBanner.summary = compiledAlertsString;
    alertBanner.criticalValues = compiledAlertsString.split(" | ");
  }

  const normalizedExtracted = {
    patientLabel: {
      name,
      ageSex,
      bed: pl.bed || null,
      currentLocation: pl.currentLocation || (pl.bed ? `Bed ${pl.bed}` : null),
      erNumber: pl.erNumber || null,
      admittingConsultant: pl.admittingConsultant || null,
      admittingDepartment: pl.admittingDepartment || null,
      admissionDecisionDate: pl.admissionDecisionDate || null,
      daysInERSinceAdmission: typeof pl.daysInERSinceAdmission === 'number' ? pl.daysInERSinceAdmission : null,
      erBoarder: Boolean(pl.erBoarder),
      inERSince: pl.inERSince || null,
      status,
      treatingERPhysician: extractTreatingPhysicianFromSource(rawText, doctorName),
    },
    alertBanner,
    initialPresentation,
    adjunctsAtArrival,
    presentingComplaint: initialPresentation.chiefComplaint || parsed.presentingComplaint || "Not documented",
    courseInERDayWise,
    activeProblemList,
    story,
    pmh,
    pastMedicalHistory: pmh,
    diagnosis,
    crossConsultations,
    investigations,
    currentMedications,
    adjunctsNow,
    adjuncts: adjunctsNow,
    managementPlan: {
      done,
      pending: toBeDone
    },
    done,
    toBeDone,
    erBoardingStatus,
    bystanderConsent: parsed.bystanderConsent || parsed.bystander || parsed.bystanderUpdate || null,
    latestVitals,
    vitalsNow,
    criticalAlerts,
    bystander: parsed.bystander || parsed.bystanderUpdate || parsed.bystanderConsent || null,
    alertRow,
    // Acceptance V3 fields (AI schema) — the checks always include ErMate's own deterministic ones.
    differentials: Array.isArray(parsed.differentials) ? parsed.differentials.map(String) : (buildHandoverFacts(rawText).differentials),
    outsideHospitalTreatment: Array.isArray(parsed.outsideHospitalTreatment) ? parsed.outsideHospitalTreatment.map(String) : [],
    timeline: Array.isArray(parsed.timeline) ? parsed.timeline : [],
    investigationsAwaited: Array.isArray(parsed.investigationsAwaited) ? parsed.investigationsAwaited.map(String) : [],
    clarifications: mergeHandoverChecks(parsed.clarifications, rawText),

    // Compatibility fields for QuickPastePatient & SBAR
    id: `qp-pat-${Date.now()}`,
    name,
    ageGender: ageSex,
    triage: status === "critical" ? "P1 (Immediate)" : status === "stable" ? "P3 (Non-Urgent)" : "P2 (Urgent)",
          vitals: vitalsNow || "Not documented",
    rawNotes: parsed.rawNotes || reversed,
    structuredSBAR: parsed.structuredSBAR || {
      situation: story ? `${story} (Dx: ${diagnosis})` : `Patient ${name} (${ageSex}). Dx: ${diagnosis}`,
      background: pmh ? `Past Medical History: ${pmh}` : "See raw notes for past medical history.",
      assessment: vitalsNow ? `Vitals: ${vitalsNow}. Critical: ${criticalAlerts.join("; ")}` : "See raw notes for clinical assessment.",
      recommendation: `Done ✓: ${done.join(", ")} | To Do □: ${toBeDone.join(", ")}`
    }
  };


  return sanitizeHandoverPatient(normalizedExtracted);
}

// ── Why the AI step failed, in words a doctor (and the founder reading logs) can act on ──
export function classifyAiFailure(err: any): string {
  const msg = String(err?.message || err || "");
  const status = err?.status;
  if (/disabled due to previous credit|credit balance/i.test(msg) || status === 402) return "AI credit exhausted";
  if (status === 401 || /api[_ ]key|missing/i.test(msg)) return "AI key not configured";
  if (status === 404 || /not_found_error|model[^.]{0,40}(?:not found|invalid|does not exist|not supported)/i.test(msg)) return "AI model name not accepted";
  if (status === 429 || /rate|quota|resource[_ ]exhausted/i.test(msg)) return "AI busy / quota reached";
  if (/truncated|max_tokens/i.test(msg)) return "notes too long for one summary";
  if (/timeout|timed out|ETIMEDOUT|ECONNRESET|fetch failed|network/i.test(msg)) return "AI service did not respond";
  if (/temporarily disabled/i.test(msg)) return "AI paused after an earlier credit/key error";
  return "AI error";
}
export function summarizeAiFailures(failures: string[]): string {
  const reasons = Array.from(new Set(failures.map((f) => f.split(": ").slice(1).join(": "))));
  return reasons.join("; ") || "AI unavailable";
}

// ── Main extraction function ──────────────────────────────────
export async function extractHandover(
  rawText: string,
  doctorName?: string,
  patientName?: string
): Promise<{
  success: boolean;
  data?: any;
  extracted?: any;
  error?: string;
  /** "complete" = AI summary; "failed" = unverified draft copied from the notes (HOV-01). */
  extractionStatus?: "complete" | "failed";
  isHeuristicFallback?: boolean;
  phiProtected?: { count: number; phiFound: string[]; details: Record<string, number> };
  meta?: {
    originalChars: number;
    cleanedChars: number;
    modelUsed: string;
    entriesFound: number;
  };
}> {
  if (!rawText || !rawText.trim()) {
    return {
      success: false,
      error: 'No text provided for handover extraction'
    };
  }

  // STEP 1 — Preprocess (strip noise)
  const cleaned = preprocessEMR(rawText);
  console.log('[1] After preprocess:', cleaned.slice(0, 200));

  // STEP 2 — De-identify (strip PHI)
  const phiResult = deidentifyText(cleaned);
  console.log('[2] After deidentify:', phiResult.deidentified.slice(0, 200));
  if (phiResult.phiCount > 0) {
    console.log(`[Handover] DPDP Protection Active: Stripped ${phiResult.phiCount} PHI item(s) (${phiResult.phiFound.slice(0, 3).join(', ')})`);
  }

  // STEP 3 — Reverse (oldest first)
  let deidentifiedText = phiResult.deidentified;
  if (patientName && patientName !== "Bed Patient") {
    const nameParts = patientName.split(/\s+/).filter(p => p.length > 2);
    for (const part of nameParts) {
      const escapedName = part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const namePattern = new RegExp(`\\b${escapedName}\\b`, "gi");
      const countBefore = (deidentifiedText.match(namePattern) || []).length;
      if (countBefore > 0) {
        deidentifiedText = deidentifiedText.replace(namePattern, "[PATIENT]");
        phiResult.phiCount += countBefore;
        phiResult.phiFound.push("Patient Name (Explicit)");
      }
    }
  }
  const reversed = reverseEMREntries(deidentifiedText);
  console.log('[3] After reverse:', reversed.slice(0, 200));

  // Count entries
  const entriesFound = (reversed.match(/───────────────────/g) || []).length + 1;
  console.log(`[Handover] Entries found: ${entriesFound}`);

  // STEP 3 — Select model
  const { model, provider, fallbackModel, fallbackProvider } = selectModel(reversed.length);
  console.log(`[Handover] Model selected: ${model} (${reversed.length} chars)`);

  // STEP 4 — Extract
  const prompt = buildHandoverPrompt(reversed);

  const tryExtract = async (
    m: string, p: 'claude' | 'gemini'
  ): Promise<string> => {
    if (p === 'claude') {
      if (isAnthropicCurrentlyDisabled()) {
        throw new Error('Anthropic temporarily disabled — skipping to next attempt.');
      }
      return await callClaude(prompt, m);
    }
    // Only ever reached for the explicit Gemini Pro attempt below.
    // Never call Gemini Flash for clinical text extraction/reasoning.
    if (m !== MODELS.GEMINI_PRO) {
      throw new Error(`Refused: Gemini Flash is not permitted for clinical text extraction (requested model: ${m})`);
    }
    return callGemini(prompt, MODELS.GEMINI_PRO);
   };

  // Fallback chain per Rule 1: Primary Claude -> Secondary Claude -> Gemini Pro (never Gemini Flash)
  const attempts: Array<{ model: string; provider: 'claude' | 'gemini' }> = [
    { model, provider },
    { model: fallbackModel, provider: fallbackProvider },
    { model: MODELS.GEMINI_PRO, provider: 'gemini' },
  ];

  const failures: string[] = [];
  for (const attempt of attempts) {
    try {
      const raw = await tryExtract(attempt.model, attempt.provider);
      const parsed = safeJSON(raw);

      if (!parsed) {
        console.warn(`[Handover] JSON parse failed for ${attempt.model}`);
        failures.push(`${attempt.model}: unreadable reply`);
        continue;
      }

      // Normalise parsed result (shared, unit-tested: normalizeHandoverOutput)
      const sanitizedHandover = normalizeHandoverOutput(parsed, { rawText, doctorName, reversed, deidentified: phiResult.deidentified });

      return {
        success: true,
        extractionStatus: "complete",
        extracted: sanitizedHandover,
        data: sanitizedHandover,
        phiProtected: {
          count: phiResult.phiCount,
          phiFound: phiResult.phiFound,
          details: phiResult.details
        },
        meta: {
          originalChars: rawText.length,
          cleanedChars: cleaned.length,
          modelUsed: attempt.model,
          entriesFound,
        },
      };
    } catch (err: any) {
      console.warn(`[Handover] ${attempt.model} failed:`, err?.message || err);
      failures.push(`${attempt.model}: ${classifyAiFailure(err)}`);
    }
  }

  console.warn('[Handover] All model attempts failed. Using heuristic fallback.', failures);
  const fallback = buildHeuristicFallback(rawText, summarizeAiFailures(failures));
  fallback.aiFailures = failures;
  return {
    // HOV-01: kept `success: true` so the notes are not lost, but the status says FAILED and the card is an unverified draft.
    success: true,
    extractionStatus: "failed",
    isHeuristicFallback: true,
    extracted: fallback,
    data: fallback,
    meta: {
      originalChars: rawText.length,
      cleanedChars: cleaned.length,
      modelUsed: 'heuristic-fallback',
      entriesFound,
    }
  };
}

/**
 * saveHandoverPatient
 * Implements write-once logic for Section 3 (Initial Presentation at Arrival).
 * First write locks initialPresentation with a timestamp.
 * Subsequent writes preserve initialPresentation and update mutable current shift fields.
 */
export function saveHandoverPatient(existing: any | null, incoming: any): any {
  const isLocked = Boolean(existing?.initialPresentation_lockedAt || existing?.initialPresentation?.lockedAt);
  const now = new Date().toISOString();

  if (isLocked && existing) {
    return {
      ...incoming,
      initialPresentation_lockedAt: existing.initialPresentation_lockedAt || existing.initialPresentation?.lockedAt || now,
      initialPresentation: existing.initialPresentation,
      adjunctsAtArrival: existing.adjunctsAtArrival || existing.initialPresentation?.adjunctsAtArrival,
      presentingComplaint: existing.presentingComplaint || incoming.presentingComplaint,
      adjunctsNow: incoming.adjunctsNow || incoming.adjuncts,
      adjuncts: incoming.adjunctsNow || incoming.adjuncts,
    };
  } else {
    const lockedAt = incoming.initialPresentation_lockedAt || now;
    const initialPres = incoming.initialPresentation || {
      chiefComplaint: incoming.presentingComplaint || "Presenting complaint recorded.",
      initialVitals: incoming.latestVitals?.bp ? `BP ${incoming.latestVitals.bp}, HR ${incoming.latestVitals.hr}` : undefined,
      adjunctsAtArrival: typeof incoming.adjunctsAtArrival === 'string' 
        ? incoming.adjunctsAtArrival 
        : (incoming.adjunctsAtArrival ? Object.values(incoming.adjunctsAtArrival).filter(Boolean).join(' · ') : undefined),
      lockedAt,
    };

    return {
      ...incoming,
      initialPresentation_lockedAt: lockedAt,
      initialPresentation: {
        ...initialPres,
        lockedAt,
      },
      adjunctsAtArrival: incoming.adjunctsAtArrival || incoming.adjuncts,
      adjunctsNow: incoming.adjunctsNow || incoming.adjuncts,
      adjuncts: incoming.adjunctsNow || incoming.adjuncts,
    };
  }
}