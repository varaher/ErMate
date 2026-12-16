import { isSupportedByEvidence } from "./handoverModel.ts";
/**
 * Handover section 4: keep the provisional DIAGNOSIS, the ASSESSMENT note, the investigation RESULTS and the
 * investigations that are only LISTED (no result documented) as four separate blocks.
 *
 * Pure text helpers, no AI. Nothing here invents a finding: every line comes from the dictation, it is only
 * split, de-duplicated and filed under the right heading. Not mentioned stays not mentioned.
 */

export const ASSESSMENT_HEADINGS = {
  dx: "PROVISIONAL DIAGNOSIS",
  note: "ASSESSMENT",
  results: "INVESTIGATION FINDINGS",
  listed: "INVESTIGATIONS LISTED (RESULT NOT DOCUMENTED)",
  // 16 Dec 2026 (HOV-R07): headings the registry builder writes. Without them the parser swallowed the initial
  // assessment into the diagnosis and the progress notes into the results.
  initial: "INITIAL ASSESSMENT",
  devices: "LINES / DEVICES / O2",
  progress: "PROGRESS NOTES / REASSESSMENT",
  addendum: "ADDENDUM",
  differentials: "DIFFERENTIALS",
} as const;

export type AssessmentKey = keyof typeof ASSESSMENT_HEADINGS;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Splits dictated text on new lines and on the "•" bullets that arrive squashed into one line. */
export function splitFragments(text: string | null | undefined): string[] {
  if (!text) return [];
  return String(text)
    .split(/\n+|\s*•\s*/)
    .map((s) => s.trim().replace(/^[-–·]+\s*/, "").trim())
    .filter(Boolean);
}

const LABEL_ONLY = /^[A-Za-z][A-Za-z /&()-]{0,40}\s*[:\-–→]*\s*$/; // "Investigations:", "ECG:", "VBG:" with nothing after
const LEADING_LABEL = /^(?:provisional\s+diagnosis|assessment|investigation\s+findings(?:\s*\(chronological order\))?|investigations?|labs?)\s*[:\-–]\s*/i;

/** Drops empty labels and strips a leading "Assessment:" / "Investigations:" style label. null = nothing left. */
export function cleanFragment(f: string): string | null {
  let t = f.trim();
  for (let i = 0; i < 3; i++) t = t.replace(LEADING_LABEL, "").trim();
  if (!t) return null;
  if (LABEL_ONLY.test(t) && !/\d/.test(t) && t.length <= 40 && /[:→\-–]\s*$/.test(f.trim())) return null;
  if (/^(?:investigations?|labs?|assessment)$/i.test(t)) return null;
  return t;
}

/** True when the fragment repeats (or is repeated by) the diagnosis text. */
export function repeatsText(fragment: string, reference: string): boolean {
  const a = norm(fragment);
  const b = norm(reference);
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length >= 20 && b.includes(a)) return true;
  if (b.length >= 20 && a.includes(b)) return true;
  return false;
}

const UNAVAILABLE_RESULT_RE = /\b(?:result\s+unavailable|results?\s+not\s+(?:available|ready|back|yet)|unavailable|no\s+report(?:\s+yet)?|report\s+(?:not\s+(?:available|ready|yet)|unavailable|pending|awaited)|not\s+(?:performed|done|obtained|recorded|available|yet\s+(?:done|performed|reported))|sample\s+rejected|cancelled|canceled|declined|refused)\b/i;

/** A line that carries a documented value or a stated qualitative result. */
export function hasDocumentedResult(line: string): boolean {
  // 14 Dec 2026: a line the model built as "Name — <status>" (listed / ordered / sent) is never a result.
  if (/\s—\s(?:result not documented|ordered|sent|sample collected|performed, result not documented|pending \(as documented\)|listed, result not documented|resulted|result reviewed)\b/i.test(line)) return false;
  if (isPlanInstruction(line)) return false;                      // "GRBS Q8H", "to do routine bloods"
  if (UNAVAILABLE_RESULT_RE.test(line)) return false;             // "ECG: result unavailable", "CXR: no report yet", "ECG: not performed"
  if (isNarrativeFragment(line) || isDurationHistory(line) || isAssessmentFragment(line)) return false;
  // 16 Dec 2026 (HOV-R03 / B.5): a time (including "2 pm", "11 am", "14 hrs", "14:00"), date, or scan/series/attempt ordinal is NEVER a measured result.
  // "Troponin sent at 2 pm", "CT brain scan 2 at 14:00", "Echo planned at 4 pm" have no documented result.
  const valuePart = line
    .replace(/^\s*\[[^\]]*\]\s*/, "")
    .replace(/\b(?:at|@|by|on|for|since|from|till|until)?\s*\b(?:(?:[01]?\d|2[0-3]):[0-5]\d(?:\s*[ap]\.?m\.?)?|(?:[01]?\d|2[0-3])\.[0-5]\d\s*(?:[ap]\.?m\.?|hrs?|hours)|(?:1[0-2]|0?[1-9])\s*[ap]\.?m\.?|(?:[01]?\d|2[0-3])\s*(?:hrs?|hours))\b(?![\d])/gi, " ")
    .replace(/\b(?:on\s+)?\d{1,2}[\/-]\d{1,2}(?:[\/-]\d{2,4})?\b/g, " ")
    .replace(/\b(?:scan|series|view|film|repeat|attempt|set|sample|vial|tube|lead|day|hr|hour|hrs|hours|min|mins|minute|minutes|week|weeks|month|months|year|years)\s*#?\s*\d+\b/gi, " ")
    .replace(/#\s*\d+\b/g, " ")
    .replace(/\s+/g, " ").trim();
  // B.5: "Troponin sent at 2 pm", "CT ordered at 14:00", "Echo planned at 4 pm" without an actual value are NOT results.
  if (
    /\b(?:sent|ordered|planned|scheduled|requested|booked|sample\s*(?:collected|sent|drawn)|due|advised)\s*(?:at|@|for|on|by)\s*(?:(?:[01]?\d|2[0-3])[:.][0-5]\d\s*(?:[ap]\.?m\.?|hrs?|hours)?|(?:1[0-2]|0?[1-9])\s*[ap]\.?m\.?|(?:[01]?\d|2[0-3])\s*(?:hrs?|hours))\b/i.test(line)
    && !/\d/.test(valuePart)
    && !/\b(?:normal|abnormal|positive|negative|elevated|raised|low|high|clear|detected|reactive|non-reactive|no\s+(?:acute|bleed|fracture|pneumothorax|effusion|pe|dvt|free\s+fluid|consolidation|cardiomegaly|ischemia|mass|infarct|hemorrhage|haemorrhage|abnormality|evidence\s+of|obstruction|perforation|collection)|shows?|showed|reported|impression|adequate|congested|collapsing|dilated|reduced|preserved|rwma|consolidation|cardiomegaly)\b/i.test(valuePart)
  ) {
    return false;
  }
  // A number counts only as a measured value: "GRBS 105", "Hb: 9.8", "pH 7.31", "Trop I 0.04" — not "2 days" or "scan 2".
  if (/\b[A-Za-z][A-Za-z0-9 /().-]{0,30}?\s*[:=\-]?\s*[<>≤≥]?\s*\d+(?:\.\d+)?\s*(?:mg\/dl|g\/dl|mmol\/l|meq\/l|%|ng\/ml|pg\/ml|u\/l|iu\/l|mm\s?hg|\/cumm|lakhs?|k\/ul|sec|s)?\b/i.test(valuePart) && /\d/.test(valuePart)) return true;
  if (/\b(?:normal|abnormal|positive|negative|elevated|raised|low|high|clear|detected|reactive|non-reactive|no\s+(?:acute|bleed|fracture|pneumothorax|effusion|pe|dvt|free\s+fluid|consolidation|cardiomegaly|ischemia|mass|infarct|hemorrhage|haemorrhage|abnormality|evidence\s+of|obstruction|perforation|collection)|shows?|showed|reported|impression|suspected|adequate|congested|collapsing|dilated|reduced|preserved|good|poor|absent|present|rwma|consolidation|cardiomegaly)\b/i.test(line)) return true;
  // "Bedside Echo: Adequate LV function, IVC congested" — a named test followed by findings after a colon.
  const m = /^[A-Za-z][A-Za-z0-9 /&().-]{1,40}:\s*(.+)$/.exec(valuePart);
  return !!(m && m[1].trim().length >= 3 && !/^(?:at|@|by|on)?\s*$/i.test(m[1].trim()) && !/^(?:pending|awaited|awaiting|sent|ordered|to\s+do|planned?|advised|scheduled|due|slot|unavailable|result\s+unavailable|no\s+report|not\s+(?:performed|done|available|documented|yet)|cancelled|canceled|nil|none|n\/?a|-+)\b/i.test(m[1].trim()));
}

// ── Handover text rules (4 Dec 2026, printed-handover audit) ──────────────────
// Pure, no AI. They only decide WHERE a dictated line is filed; nothing is invented.

/** ABCDE / local-exam lines are examination findings, never investigation results. */
export function isExamFragment(f: string): boolean {
  return /^\s*(?:airway|breathing|circulation|disability|exposure|[ABCDE]\s*[:\-–→]|l\/e|o\/e|p\/a|p\/r|cvs|rs|cns|gen(?:eral)?\s*exam|local\s+exam(?:ination)?|logroll)\b/i.test(f);
}

/** History narrative ("The patient presented … outside hospital … blood investigations were performed"). */
export function isNarrativeFragment(f: string): boolean {
  const words = f.trim().split(/\s+/).length;
  if (/^\s*[A-Za-z][\w /&().-]{1,40}:/.test(f) && !/\b(?:presented|sought)\b/i.test(f)) return false; // "VBG: pH 7.3, …" is a result line
  if (words > 40) return true;
  return words > 12 && /\b(?:presented|presents|presenting|came\s+with|brought|history\s+of|no\s+history|sought|initially)\b/i.test(f);
}

/** An order / monitoring instruction, not a result ("GRBS Q8H", "To do all routine bloods", "repeat VBG"). */
export function isPlanInstruction(f: string): boolean {
  return /\bq\s?\d{1,2}\s?h(?:rly|ourly)?\b|\b\d{1,2}\s?(?:th)?\s?hourly\b|^\s*(?:to\s+do|to\s+send|send|repeat|plan|advised?|order(?:ed)?|monitor)\b|\b(?:awaited|pending|to\s+be\s+(?:sent|done))\b/i.test(f);
}

/** Recognised vital signs only, as "BP 120/80 · HR 96 · SpO2 97% · RR 20 · Temp 98.2°F · GRBS 105 · GCS E4V5M6". */
export function vitalsOnly(text: string | null | undefined): string {
  // Acceptance rule 5/6: a value measured at an OUTSIDE hospital ("BP 220/120 at outside hospital") is history,
  // never this ER's vital sign — those sentences are left out here (they stay in the clinical course).
  const t = splitSentences(String(text || "")).filter((s) => !OUTSIDE_RE.test(s)).join(" ");
  const out: string[] = [];
  const pick = (label: string, re: RegExp, fmt?: (m: RegExpExecArray) => string) => {
    let m: RegExpExecArray | null = null;
    let last: RegExpExecArray | null = null;
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
    while ((m = g.exec(t))) last = m;                        // latest mention wins
    if (last) out.push(fmt ? fmt(last) : `${label} ${last[1]}`);
  };
  // Dictated forms too: "BP 130, 90", "heart rate of 130", "respiratory rate 24", "saturation 86". A garbled value
  // (e.g. "heart rate 1017") is not read — it is left for the clinician to check.
  pick("BP", /\b(?:B\.?P\.?|blood\s+pressure)\s*(?:of|is|was)?\s*[:=\-]?\s*(\d{2,3})\s*(?:\/|,|by|over)\s*(\d{2,3})\b/i, (m) => `BP ${m[1]}/${m[2]}`);
  pick("HR", /\b(?:HR|PR|pulse(?:\s*rate)?|heart\s*rate)\s*(?:of|is|was)?\s*[:=\-]?\s*(\d{2,3})\b(?!\d)/i);
  pick("SpO2", /\b(?:Sp\s?O2|saturation|sats?)\s*(?:of|is|was)?\s*[:=\-]?\s*(\d{2,3})\s*%?(?:\s*(?:\(\s*|\b(?:on|via|with)\s+)?(room\s+air|\bRA\b|\d+(?:\.\d+)?\s*(?:L(?:\/min)?|lpm)\s*(?:O2|oxygen)?(?:\s*(?:via|on)\s+(?:nasal\s+prongs|nasal\s+cannula|face\s*mask|mask|NRBM|non-rebreather|Venturi|HFNC))?|NRBM(?:\s+\d+\s*L)?|HFNC|NIV|BiPAP|CPAP)\)?)?/i, (m) => {
    const o2raw = (m[2] || "").replace(/\s+/g, " ").trim();
    if (!o2raw) return `SpO2 ${m[1]}%`;
    const o2Fmt = /^(?:room\s+air|RA)$/i.test(o2raw) ? "room air" : o2raw;
    return `SpO2 ${m[1]}% (${o2Fmt})`;
  });
  pick("RR", /\b(?:RR|resp(?:iratory)?\s*rate)\s*(?:of|is|was)?\s*[:=\-]?\s*(\d{1,2})\b/i);
  pick("Temp", /\b(?:temp(?:erature)?|T)\s*(?:of|is|was)?\s*[:=\-]?\s*(\d{2,3}(?:\.\d)?)\s*(°?\s*[FC]\b|degrees?\s*(?:F|C|fahrenheit|celsius|centigrade)\b)?/i,
    (m) => `Temp ${m[1]}${m[2] ? (/c/i.test(m[2].replace(/degrees?/i, "")) ? "°C" : "°F") : ""}`);
  pick("GRBS", /\b(?:GRBS|CBG|RBS)\s*[:=\-]?\s*(\d{2,3})\b/i);
  // GCS: labelled ("GCS 14", "GCS E4V5M6") or a bare "E1 V1 M1" in the disability line → "GCS 3 (E1V1M1)".
  pick("GCS", /\b(?:GCS\s*[:=\-]?\s*)?(?:(E\s*\d\s*V\s*[\dT]\s*M\s*\d)|GCS\s*[:=\-]?\s*(\d{1,2})(?:\s*\/\s*15)?)\b/i, (m) => {
    if (m[2]) return `GCS ${m[2]}`;
    const evm = m[1].replace(/\s+/g, "").toUpperCase();
    const p = /E(\d)V([\dT])M(\d)/.exec(evm);
    return p && p[2] !== "T" ? `GCS ${+p[1] + +p[2] + +p[3]} (${evm})` : `GCS ${evm}`;
  });
  return out.join(" · ");
}

// ── Acceptance testing V3 (4 Dec 2026): shared pieces ─────────────────────────────────────────────────────────
const OUTSIDE_RE = /\b(?:outside|previous|referring|other|local)\s+hospital\b|\bOSH\b/i;
/** Sentences of a dictation (continuous speech has no newlines). */
export function splitSentences(text: string): string[] {
  return String(text || "")
    .replace(/(\d)\.(\d)/g, "$1․$2")                         // keep decimals ("7.45") inside a sentence
    .replace(/\b(a|p)\.m\b\.?/gi, "$1m")                            // "5 a.m" is not a sentence end
    .replace(/\b(Dr|inj|tab|no|vs)\./gi, "$1")
    .split(/(?<=[.!?])\s+|\n+|\s{3,}|(?<=\S)\s*\d\)\s+(?=[A-Z])/)
    .map((s) => s.replace(/․/g, ".").trim())
    .filter((s) => s.length > 1);
}

/** Who was told what. Never "Family history". null when no counselling is documented. */
/**
 * Every documented bystander / family update, oldest first, each with its documented time when the note has one
 * (extractBystanderUpdate returns only the latest line and drops the time).
 */
export function extractBystanderUpdates(notes: Array<{ timestamp?: string; content?: string }> | null | undefined): string {
  const out: string[] = [];
  for (const n of notes || []) {
    // 16 Dec 2026 (HOV-R20): EVERY update in a note ("Wife told about admission" AND "Son informed about reports").
    const upds = extractBystanderLines(n?.content);
    if (!upds.length) continue;
    let tm = "";
    if (n?.timestamp) { const d = new Date(n.timestamp); if (!isNaN(d.getTime())) tm = `[${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false })}] `; }
    for (const upd of upds) {
      const line = `${tm}${upd}`;
      if (!out.includes(line)) out.push(line);
    }
  }
  return out.join("\n");
}

const isBystanderLine = (l: string): boolean =>
  !/\bfamily\s*(?:\/\s*\w+\s*)?history\b|\bgynae?\b|\blmp\b/i.test(l)
  && /\b(?:bystanders?|relatives?|attenders?|family|wife|husband|son|daughter|mother|father|parents?|guardian|patient\s+and\s+family)\b/i.test(l)
  && /\b(?:inform(?:ed)?|explain(?:ed)?|counsel(?:l)?ed|updated?|told|consent(?:ed)?|agreed|chose|refused|decision|pending|understood)\b/i.test(l);
const stripBystanderLabel = (l: string) => l.replace(/^(?:bystander(?:\s+update)?|family)\s*[:\-–]\s*/i, "").trim();

/** Every documented bystander / family update in one text, in the order written. */
export function extractBystanderLines(text: string | null | undefined): string[] {
  const out: string[] = [];
  for (const l of String(text || "").split(/\n+|\s*•\s*/).map((x) => x.trim()).filter(Boolean)) {
    if (!isBystanderLine(l)) continue;
    const t = stripBystanderLabel(l);
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

/** The LATEST bystander update in one text (kept for callers that want a single line). */
export function extractBystanderUpdate(text: string | null | undefined): string | null {
  const all = extractBystanderLines(text);
  return all.length ? all[all.length - 1] : null;
}

/**
 * Bed, age/sex and arrival time from pasted notes (identity policy: bed number only — NO patient name is ever
 * taken from the text). "room air", "bedside echo", "5 min", dates like "Dec" or "Dr …" are never read as identity.
 */
export function extractHandoverIdentity(rawText: string | null | undefined): { name: string; ageGender: string; time: string | null; bed: string | null } {
  const t = String(rawText || "");
  const bedM = /\b(?:bed|bay|cubicle|cot)\s*(?:no\.?|number|#)?\s*[:\-]?\s*(\d{1,3}\s?[ABab]?)\b/i.exec(t);
  const bed = bedM ? bedM[1].replace(/\s+/g, "").toUpperCase() : null;
  // Explicit demographic forms only: "58M", "58/M", "58 yrs male", "58 y/o F", "Age: 58 … female".
  // Never a temperature ("99 F", "98.6F"), dose, volume, flow or lab value.
  let ageM: RegExpExecArray | null = null;
  // "49 year old male", "49year -old male", "49-year-old female" (dictation) are accepted too.
  const ageRe = /(\d{1,3})\s*-?\s*(?:(?:y(?:rs?|ears?)?|yo|y\/o)\s*-?\s*(?:old)?\s*[\/,\- ]?\s*(M|F|male|female|man|woman|boy|girl)\b|\/?\s?(M|F)\b)/gi;
  let am: RegExpExecArray | null;
  while ((am = ageRe.exec(t))) {
    const before = t.slice(Math.max(0, am.index - 14), am.index);
    if (/[\d.°]$/.test(before) || /(?:temp(?:erature)?|\bT|°|fever|afebrile|spo2|hr|bp|pr|rr|grbs|ml|mg|l\/min)\s*[:=\-]?\s*$/i.test(before)) continue;
    if (!am[2] && !am[3]) continue;
    if (!am[2] && /\s/.test(am[0].replace(/^\d+/, "")) && !/\//.test(am[0])) continue; // "150 F" (bare space) is not a demographic
    ageM = [am[0], am[1], (am[2] || am[3])] as unknown as RegExpExecArray;
    break;
  }
  if (!ageM) ageM = /\b(?:age)\s*[:=\-]?\s*(\d{1,3})\b[^\n]{0,20}?\b(male|female|M|F)\b/i.exec(t);
  let ageGender = "Not documented";
  // Infants: "3 months M", "10 days old female", "6 mo F" — the unit is kept.
  const infantM = /\b(\d{1,2})\s*(months?|mo|mths?|days?|d|weeks?|wks?)\s*(?:old)?\s*[\/,\- ]?\s*(M|F|male|female)\b/i.exec(t);
  if (infantM) {
    const u = /^d/i.test(infantM[2]) ? "d" : /^w/i.test(infantM[2]) ? "wk" : "mo";
    ageGender = `${infantM[1]}${u} ${infantM[3].charAt(0).toUpperCase()}`;
  } else if (ageM && Number(ageM[1]) >= 1 && Number(ageM[1]) <= 120) {
    ageGender = `${ageM[1]}${ageM[2].charAt(0).toUpperCase()}`;   // implausible values (e.g. "150 F") stay "Not documented"
  }
  const timeM = /(?:arriv(?:ed|al|ing)(?:\s+vitals)?(?:\s+at)?|time\s+of\s+arrival|in\s+er\s+since)\s*[:=\-(]?\s*([0-2]?\d:[0-5]\d(?:\s*[AP]M)?)/i.exec(t)
    || /\b\d{1,2}[\/-]\d{1,2}[\/-]\d{2,4}\s+([0-2]?\d:[0-5]\d(?:\s*[AP]M)?)\b/i.exec(t);
  const time = timeM && !/^0?0:00/.test(timeM[1]) ? timeM[1].trim() : null;
  return { name: bed ? `Bed ${bed}` : "Bed not documented", ageGender, time, bed };
}


export interface AssessmentBlocks {
  diagnosis: string;
  note: string[];
  results: string[];
  listed: string[];
}

/** Builds the headed text that is stored in the handover row and shown (and edited) as one field. */
export function formatAssessmentBlocks(b: AssessmentBlocks): string {
  const out: string[] = [];
  out.push(`${ASSESSMENT_HEADINGS.dx}\n${b.diagnosis.trim() || "Not yet documented"}`);
  if (b.note.length) out.push(`${ASSESSMENT_HEADINGS.note}\n${b.note.map((n) => `• ${n}`).join("\n")}`);
  if (b.results.length) out.push(`${ASSESSMENT_HEADINGS.results}\n${b.results.map((n) => (n.startsWith("[") ? n : `• ${n}`)).join("\n")}`);
  if (b.listed.length) out.push(`${ASSESSMENT_HEADINGS.listed}\n${b.listed.map((n) => `• ${n}`).join("\n")}`);
  return out.join("\n\n");
}

export interface ParsedBlock { key: AssessmentKey | "plain"; heading: string; body: string }

/** Reads the headed text back into blocks for display. Older or hand-edited text without headings comes back as one plain block. */
export function parseAssessmentBlocks(text: string | null | undefined): ParsedBlock[] {
  const raw = (text || "").replace(/\r/g, "");
  if (!raw.trim()) return [];
  const lines = raw.split("\n");
  const keyFor = (l: string): AssessmentKey | null => {
    const t = l.trim();
    for (const k of Object.keys(ASSESSMENT_HEADINGS) as AssessmentKey[]) if (t === ASSESSMENT_HEADINGS[k]) return k;
    return null;
  };
  const blocks: ParsedBlock[] = [];
  let cur: ParsedBlock | null = null;
  const pre: string[] = [];
  for (const l of lines) {
    const k = keyFor(l);
    const dd = /^\s*Differentials\s*:\s*(.*)$/i.exec(l);
    if (k) {
      if (cur) blocks.push(cur);
      cur = { key: k, heading: ASSESSMENT_HEADINGS[k], body: "" };
    } else if (dd && (cur || pre.length)) {
      // "Differentials: …" appended after the findings is its own block, never part of the results / listed tests.
      if (cur) blocks.push(cur);
      cur = { key: "differentials", heading: ASSESSMENT_HEADINGS.differentials, body: dd[1] };
    } else if (cur) {
      cur.body += (cur.body ? "\n" : "") + l;
    } else pre.push(l);
  }
  if (cur) blocks.push(cur);
  if (!blocks.length) return [{ key: "plain", heading: "", body: raw.trim() }];
  const lead = pre.join("\n").trim();
  if (lead) blocks.unshift({ key: "plain", heading: "", body: lead });
  return blocks.map((b) => ({ ...b, body: b.body.trim() })).filter((b) => b.body);
}
// ── Second pass (4 Dec 2026, independent audit HOV-02/03/05/07/08) ────────────

/** Fever by unit: ≥ 100.4 °F or ≥ 38.0 °C. No unit: values above 45 are read as °F. "99.5 °F" is not fever. */
export function isFeverTemperature(text: string): boolean {
  const m = /(\d{2,3}(?:\.\d+)?)\s*(?:°\s*)?([FC])?\b/i.exec(String(text || ""));
  if (!m) return false;
  const v = parseFloat(m[1]);
  const unit = (m[2] || (v > 45 ? "F" : "C")).toUpperCase();
  return unit === "F" ? v >= 100.4 && v <= 110 : v >= 38.0 && v <= 43;
}

/** A labelled diagnosis / impression line: "Imp: …", "Provisional diagnosis: …", "Dx - …". */
export function documentedDiagnosisFrom(text: string | null | undefined): string | null {
  const lines = String(text || "").split(/\n+|\s*•\s*/).map((l) => l.trim()).filter(Boolean);
  for (const l of [...lines].reverse()) {                    // latest impression wins
    const m = /^(?:imp(?:ression)?|provisional\s+(?:diagnosis|dx)|(?:working\s+)?diagnosis|dx)\s*[:\-–]\s*(.+)$/i.exec(l);
    if (m && /[A-Za-z]{3,}/.test(m[1])) return m[1].trim();
  }
  // Dictation: "… differential diagnosis DKA, HHS, ER resident …" inside a paragraph. Taken as written, labelled.
  const all = String(text || "");
  let inline: RegExpExecArray | null = null;
  const re = /\b(provisional|working|differential)\s+(?:diagnosis|dx)\s*(?:is|of|:|-|–)?\s*([^.\n]+)/gi;
  let mm: RegExpExecArray | null;
  while ((mm = re.exec(all))) inline = mm;                      // latest wins
  if (inline) {
    // Stop at the next clause that is not part of the diagnosis (names, plans, case-sheet boilerplate).
    const dx = inline[2].split(/,?\s*\b(?:ER\s+resident|resident|consultant|dr\.?|plan|prepare|monitor|admit|disposition)\b/i)[0].replace(/[,;\s]+$/, "").trim();
    if (/[A-Za-z]{3,}/.test(dx)) return /^differential$/i.test(inline[1]) ? `Differential: ${dx}` : dx;
  }
  return null;
}

/**
 * Lab / blood-gas values written inline in a note ("VBG pH 7.45, PCO2 40, bicarbonate 27.8, lactate 3.4, sodium 133").
 * Latest value per test. Only explicit "name number" pairs — nothing is inferred. Used when the AI summary failed.
 */
export function labResultsFrom(text: string | null | undefined): { testName: string; result: string }[] {
  const t = String(text || "");
  const tests: [string, RegExp][] = [
    ["pH", /\bpH\s*(?:of|is)?\s*[:=\-]?\s*(\d\.\d{1,2})\b/i],
    ["pCO2", /\bp\s?CO2\s*(?:of|is)?\s*[:=\-]?\s*(\d{1,3}(?:\.\d)?)\b/i],
    ["pO2", /\bp\s?O2\s*(?:of|is)?\s*[:=\-]?\s*(\d{1,3}(?:\.\d)?)\b/i],
    ["HCO3", /\b(?:HCO3|bicarb(?:onate)?)\s*(?:of|is)?\s*[:=\-]?\s*(\d{1,2}(?:\.\d{1,2})?)\b/i],
    ["Lactate", /\b(?:lactate|lac)\s*(?:of|is)?\s*[:=\-]?\s*(\d{1,2}(?:\.\d{1,2})?)\b/i],
    ["Na", /\b(?<!corrected\s)(?:Na\+?|sodium)\s*(?:of|is)?\s*[:=\-]?\s*(\d{3}(?:\.\d)?)\b/i],
    ["Corrected Na", /\bcorrected\s+sodium\s*(?:of|is)?\s*[:=\-]?\s*(\d{3}(?:\.\d)?)\b/i],
    ["K", /\b(?:K\+|potassium)\s*(?:of|is)?\s*[:=\-]?\s*(\d(?:\.\d{1,2})?)\b/i],
    ["Hb", /\b(?:Hb|Hgb|ha?emoglobin)\s*(?:of|is)?\s*[:=\-]?\s*(\d{1,2}(?:\.\d)?)\b/i],
    ["Creatinine", /\b(?:creat(?:inine)?|S\.?\s?Cr)\s*(?:of|is)?\s*[:=\-]?\s*(\d{1,2}(?:\.\d{1,2})?)\b/i],
    ["Urea", /\burea\s*(?:of|is)?\s*[:=\-]?\s*(\d{1,3}(?:\.\d)?)\b/i],
    ["TC", /\b(?:TC|WBC|TLC)\s*(?:of|is)?\s*[:=\-]?\s*(\d{1,6}(?:\.\d)?)\b/i],
    ["Platelets", /\b(?:platelets?|plt)\s*(?:of|is)?\s*[:=\-]?\s*(\d{1,6}(?:\.\d)?)\b/i],
    ["Troponin", /\b(?:trop(?:onin)?\s*[IT]?)\s*(?:of|is)?\s*[:=\-]?\s*(\d+(?:\.\d+)?|positive|negative|\+ve|-ve)/i],
  ];
  const out: { testName: string; result: string }[] = [];
  for (const [name, re] of tests) {
    const g = new RegExp(re.source, re.flags + "g");
    let m: RegExpExecArray | null, last: RegExpExecArray | null = null;
    while ((m = g.exec(t))) last = m;
    if (last) out.push({ testName: name, result: last[1].replace(/\.$/, "") });
  }
  return out;
}

/** Clinical assessment / background, not a result: labelled impressions, "k/c/o …", "uncontrolled sugars", "known case of". */
export function isAssessmentFragment(f: string): boolean {
  if (/^(?:imp(?:ression)?|provisional\s+(?:diagnosis|dx)|(?:working\s+)?diagnosis|dx|k\/c\/o|known\s+case\s+of|c\/o)\b/i.test(f.trim())) return true;
  return /\b(?:uncontrolled|poorly\s+controlled|known\s+case|diabetes\s+with|secondary\s+to|likely|suggestive\s+of)\b/i.test(f)
    && !/[:=]\s*\d|\d\s*(?:mg\/dl|mmol|%|g\/dl|meq)/i.test(f);
}

/** Duration statements ("cough for 2 days", "since 3 hours") are history, not results. */
export function isDurationHistory(f: string): boolean {
  return /\b(?:since|for|x)\s*\d+\s*(?:hours?|hrs?|days?|weeks?|wks?|months?|years?|yrs?)\b/i.test(f)
    && !/^[A-Za-z][\w /&().-]{1,40}:\s*[\d<>]/.test(f.trim());
}

/**
 * HOV-10: AI-refined rows are applied ONLY to the row with the exact same id. Never by bed number (a bed is not a
 * patient). Rows with a missing, unknown or duplicated id are ignored. Identity (id, name, bed, age/sex) never
 * comes from the AI. Since 15 Dec 2026 applyRefinedRows returns the rows UNCHANGED; AI additions are SUGGESTIONS only.
 */
/**
 * Clinical safety policy (15 Dec 2026): AI refinement NEVER changes the handover on its own.
 * ErMate's own text is authoritative — including when a field is empty. Whatever the AI would add is returned as
 * SUGGESTIONS for the clinician to review and accept one by one (see collectRefinementSuggestions). The old
 * "75% word overlap" gate is gone: word overlap cannot establish that a clinical fact is true.
 */
export function mergeRefinedField(_field: string, local: unknown, _ai: string, _evidence?: string): string {
  return String(local ?? "");
}

export interface RefinementSuggestion {
  id: string;            // stable key: rowId|field|index
  rowId: string;
  field: string;
  text: string;          // one line the AI proposes to add
  foundInRecord: boolean; // verbatim in the patient record? (hint only)
}
/** Fields the AI may SUGGEST additions for. Identity (bed, name, age) and doctor / ER no / stay are never suggested. */
const SUGGESTABLE = ["complaints", "history", "assessment", "planDone", "planToBeDone", "bystander", "alerts"] as const;
const LIST_FIELDS = new Set<string>(["planDone", "planToBeDone", "alerts"]);
const refNorm = (s: string) => s.toLowerCase().replace(/[^a-z0-9.]+/g, " ").trim();
const isEmptyText = (s: unknown) => { const x = String(s ?? "").trim(); return !x || /^(?:not\s+(?:yet\s+)?documented|under evaluation|n\/?a|nil|-+)$/i.test(x); };
/**
 * What the AI proposes beyond the local row: for list fields the lines that are missing; for text fields the lines
 * only when ErMate's own field is empty / "Not documented". Nothing here is applied.
 */
export function collectRefinementSuggestions(existing: Array<{ id: string }>, aiRows: any[], evidenceById: Record<string, string> = {}): RefinementSuggestion[] {
  const out: RefinementSuggestion[] = [];
  const known = new Map(existing.map((e) => [String(e.id).trim(), e as any]));
  const counts = new Map<string, number>();
  for (const r of aiRows || []) { const id = String(r?.id ?? "").trim(); if (id) counts.set(id, (counts.get(id) || 0) + 1); }
  for (const ai of aiRows || []) {
    const id = String(ai?.id ?? "").trim();
    const row = known.get(id);
    if (!row || (counts.get(id) || 0) > 1) continue;
    for (const f of SUGGESTABLE) {
      const v = ai[f];
      if (typeof v !== "string" || !v.trim()) continue;
      const cur = String(row[f] ?? "");
      if (!LIST_FIELDS.has(f) && !isEmptyText(cur)) continue;
      const have = refNorm(cur);
      const lines = v.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
        .filter((l) => { const k = refNorm(l.replace(/^[✓□⚠\-•*\s]+/, "")); return k.length > 0 && !have.includes(k); });
      lines.forEach((text, idx) => out.push({ id: `${id}|${f}|${idx}`, rowId: id, field: f, text, foundInRecord: isSupportedByEvidence(text, evidenceById[id]) }));
    }
  }
  return out;
}
/** Applies ONE accepted suggestion: appended to the field (or fills an empty one). Never replaces anything. */
export function acceptSuggestion<T extends { id: string }>(rows: T[], s: RefinementSuggestion): T[] {
  return rows.map((r: any) => {
    if (String(r.id).trim() !== s.rowId) return r;
    const cur = String(r[s.field] ?? "");
    const next = isEmptyText(cur) ? s.text : `${cur.replace(/\s+$/, "")}\n${s.text}`;
    return { ...r, [s.field]: next };
  });
}

export function applyRefinedRows<T extends { id: string }>(existing: T[], aiRows: any[], _evidenceById: Record<string, string> = {}): { rows: T[]; ignored: number } {
  // The local rows are returned UNCHANGED (fail closed). `ignored` counts AI rows with a missing / unknown / duplicated id.
  const counts = new Map<string, number>();
  for (const r of aiRows || []) { const id = String(r?.id ?? "").trim(); if (id) counts.set(id, (counts.get(id) || 0) + 1); }
  const known = new Set(existing.map((e) => String(e.id).trim()));
  let ignored = 0;
  for (const r of aiRows || []) {
    const id = String(r?.id ?? "").trim();
    if (!id || !known.has(id) || (counts.get(id) || 0) > 1) ignored++;
  }
  return { rows: existing, ignored };
}

/** "Done: … | To Do: …" only when something is in it; "" otherwise (never an empty "Done: | To Do:" line). */
export function doneToDoText(done: unknown, toDo: unknown): string {
  const clean = (v: unknown) => (Array.isArray(v) ? v : []).map((x) => String(x ?? "").trim()).filter(Boolean);
  const d = clean(done), t = clean(toDo);
  const parts: string[] = [];
  if (d.length) parts.push(`Done: ${d.join(", ")}`);
  if (t.length) parts.push(`To Do: ${t.join(", ")}`);
  return parts.join(" | ");
}
/** True for the empty "Done: | To Do:" text saved by older versions. */
export function isEmptyDoneToDo(text: string | null | undefined): boolean {
  return /^\s*Done:\s*\|?\s*To\s*Do:\s*$/i.test(String(text || ""));
}

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════
// Handover V3 — clinical facts + "check before acting" (4 Dec 2026, acceptance cases 1 & 2)
// Pure, deterministic, no AI. Used (a) to flag doubtful items on EVERY handover — AI or not — and (b) to build the
// draft when the AI summary is unavailable. Nothing is corrected or invented: every value is copied as dictated,
// and doubtful ones are listed for the clinician.
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════

export type HandoverCheck = { label: string; source: string; severity: "high" | "check" };

const KNOWN_ROUTES = new Set(["IV", "IM", "SC", "PO", "SL", "PR", "NS", "RL", "DNS", "STAT", "BD", "TDS", "OD", "QID", "HS", "SOS", "NEB", "ETT", "IO", "IN", "S/C"]);
/** Usual adult single-dose limits (mg). Outside them = check; it is never "corrected". */
const DOSE_LIMITS: { re: RegExp; name: string; minMg?: number; maxMg?: number; high?: boolean }[] = [
  { re: /lorazepam|ativan/i, name: "Lorazepam", maxMg: 10, high: true },
  { re: /diazepam|valium/i, name: "Diazepam", maxMg: 20, high: true },
  { re: /midazolam/i, name: "Midazolam", maxMg: 15, high: true },
  { re: /amoxicillin|amoxycillin|augmentin/i, name: "Amoxicillin", minMg: 100, maxMg: 2000 },
  { re: /paracetamol|acetaminophen|\bPCM\b/i, name: "Paracetamol", minMg: 100, maxMg: 1000 },
  { re: /ceftriaxone/i, name: "Ceftriaxone", minMg: 250, maxMg: 4000 },
  { re: /levetiracetam|levipil|keppra/i, name: "Levetiracetam", minMg: 250, maxMg: 4500 },
  { re: /pantoprazole|pan\s?40|sompraz|esomeprazole/i, name: "PPI", minMg: 20, maxMg: 80 },
  { re: /ondansetron|emeset/i, name: "Ondansetron", maxMg: 16 },
  { re: /phenytoin|eptoin/i, name: "Phenytoin", maxMg: 2000, high: true },
  { re: /morphine/i, name: "Morphine", maxMg: 15, high: true },
  { re: /fentanyl/i, name: "Fentanyl", maxMg: 0.3, high: true },
];
const UNIT_DRUGS = /insulin|actrapid|h\.?\s?actrapid|regular|heparin|oxytocin|pitocin|vitamin|units?\s+of\s+[a-z]+|vasopressin/i;
const DRUG_SEP = /,|;|\bfollowed by\b|\band\b(?=\s+(?:inj|injection|iv|a\s+repeat|paracetamol|levetiracetam|ceftriaxone|lorazepam|patient))/i;

function snippet(s: string, max = 90): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1).replace(/\s+\S*$/, "") + "…" : t;
}

/** Doubtful items the clinician must confirm before acting. Never changes a value. */
export function detectHandoverChecks(text: string | null | undefined): HandoverCheck[] {
  const t = String(text || "");
  const out: HandoverCheck[] = [];
  const add = (c: HandoverCheck) => { if (!out.some((o) => o.label === c.label)) out.push(c); };
  let m: RegExpExecArray | null;

  // 1. Implausible vital signs (a transcription error is shown, never "fixed").
  const hrRe = /\b(heart\s*rate|HR|pulse(?:\s*rate)?)\s*(?:of|is|was)?\s*[:=\-]?\s*(\d{3,5})\b/gi;
  while ((m = hrRe.exec(t))) if (+m[2] > 250) add({ label: `Heart rate “${m[2]}” — implausible, verify`, source: snippet(m[0]), severity: "check" });
  const rrRe = /\b(RR|resp(?:iratory)?\s*rate)\s*(?:of|is)?\s*[:=\-]?\s*(\d{2,4})\b/gi;
  while ((m = rrRe.exec(t))) if (+m[2] > 70) add({ label: `RR “${m[2]}” — implausible, verify`, source: snippet(m[0]), severity: "check" });
  const spRe = /\b(Sp\s?O2|saturation|sats?)\s*(?:of|is)?\s*[:=\-]?\s*(\d{3,4})\b/gi;
  while ((m = spRe.exec(t))) if (+m[2] > 100) add({ label: `SpO₂ “${m[2]}” — implausible, verify`, source: snippet(m[0]), severity: "check" });
  const bpRe = /\b(?:B\.?P\.?|blood\s+pressure)\s*(?:of|is|was)?\s*[:=\-]?\s*(\d{2,4})\s*(?:\/|,|by|over)\s*(\d{2,4})\b/gi;
  while ((m = bpRe.exec(t))) if (+m[1] > 300 || +m[2] > 200 || +m[2] >= +m[1]) add({ label: `BP “${m[1]}/${m[2]}” — implausible, verify`, source: snippet(m[0]), severity: "check" });

  // 2. Dose outside the usual single dose (per mention, never summed or corrected).
  for (const s of splitSentences(t)) {
    for (const piece of s.split(DRUG_SEP)) {
      const d = /(\d+(?:\.\d+)?)\s*(mg|g|gm|gram|grams|mcg)\b/i.exec(piece);
      if (!d) continue;
      const lim = DOSE_LIMITS.find((x) => x.re.test(piece));
      if (!lim) continue;
      const mg = +d[1] * (/^g/i.test(d[2]) ? 1000 : /mcg/i.test(d[2]) ? 0.001 : 1);
      if ((lim.maxMg !== undefined && mg > lim.maxMg) || (lim.minMg !== undefined && mg < lim.minMg)) {
        add({ label: `${lim.name} ${d[1]} ${d[2]} — dose unusual, verify`, source: snippet(piece), severity: lim.high ? "high" : "check" });
      }
    }
  }

  // 3. "N units" of something that is not a unit-dosed drug (e.g. "human anti-rabies, 6 units IV") — never
  //    assumed to be insulin.
  const uRe = /(\d+(?:\.\d+)?)\s*units?\b(?:\s+(?:IV|IM|SC|S\/C|stat))*/gi;
  while ((m = uRe.exec(t))) {
    const before = t.slice(Math.max(0, m.index - 45), m.index);
    if (!UNIT_DRUGS.test(before)) {
      const name = (before.split(/\binj(?:ection)?\.?\s+/i).pop() || "").replace(/^.*[,;]\s*(?=\S+[^,;]*[,;]?\s*$)/, "").replace(/[,;\s]+$/, "").split(/\s+/).slice(-4).join(" ").replace(/^[^A-Za-z]+/, "");
      add({ label: `Drug for “${m[0].trim()}” unclear${name ? ` (dictated “${name}”)` : ""} — verify`, source: snippet(before + m[0]), severity: "check" });
    }
  }

  // 4. A dose with no drug named ("intubated 3 mg plus 2 mg slow IV").
  const nRe = /\b(\w+)\s+(\d+(?:\.\d+)?\s*mg\s*(?:plus|\+|and)\s*\d+(?:\.\d+)?\s*mg(?:\s+slow)?(?:\s+IV)?)/gi;
  while ((m = nRe.exec(t))) {
    if (/^(?:intubated|was|given|with|and|then|by|stat|followed|patient)$/i.test(m[1])) {
      add({ label: `Drug for “${m[2]}” not named — verify`, source: snippet(t.slice(Math.max(0, m.index - 20), m.index + m[0].length)), severity: "high" });
    }
  }

  // 5. Unclear route ("4 mg IMG").
  const rRe = /\d+(?:\.\d+)?\s*(?:mg|g|mcg)\s+([A-Z]{2,4})\b/g;
  while ((m = rRe.exec(t))) if (!KNOWN_ROUTES.has(m[1])) add({ label: `Route “${m[1]}” unclear — verify`, source: snippet(t.slice(Math.max(0, m.index - 30), m.index + m[0].length)), severity: "check" });

  // 6. Fluid volume without a unit ("IV fluid 500 was given").
  const fRe = /\b(?:IV\s*fluids?|fluids?|NS|RL|normal\s+saline|ringer'?s?)\s+(\d{2,4})\b(?!\s*(?:ml|mL|cc|l\b|L\b|lit(?:er|re)s?|ml\/kg|%))/gi;
  while ((m = fRe.exec(t))) add({ label: `IV fluid “${m[1]}” — unit not stated`, source: snippet(m[0]), severity: "check" });

  // 7. Intubation documented as done AND as unsuccessful.
  if (/\bintubated\b/i.test(t) && /intubation[^.]{0,40}?(?:not\s+successful|unsuccessful|failed)|failed\s+intubation|could\s+not\s+(?:be\s+)?intubate/i.test(t)) {
    const a = t.search(/\bintubated\b/i), b = t.search(/(?:not\s+successful|unsuccessful|failed)/i);
    add({ label: "Intubation documented as done AND as unsuccessful — confirm airway", source: snippet(a >= 0 && b > a ? t.slice(a, b + 16) : "intubated / intubation not successful", 110), severity: "high" });
  }
  // 8. Airway support mentioned without the current status.
  if (/bag(?:\s*(?:and|&|-)\s*|\s+)mask|\bBMV\b|plan\s+for\s+intubation|intubation\s+planned/i.test(t)
    && !/\b(?:on|via)\s+(?:ETT|ventilator|mechanical\s+ventilation)|ETT\s+in\s+situ|intubated\s+(?:here|in\s+(?:ER|ED))/i.test(t)) {
    add({ label: "Current airway / ventilation status not stated", source: snippet((/[^.]*(?:bag[^.]*mask|plan\s+for\s+intubation)[^.]*/i.exec(t) || [""])[0]), severity: "high" });
  }

  // 9. Allergy statement that does not clearly say yes / no.
  const al = /\ballerg(?:y|ies|ic)\b\s*[:\-]?\s*([^.]{0,60})/i.exec(t);
  if (al && /non-?\s?drug|non-?\s?contributory|\bno,|\bnot\s+sure\b|\?/i.test(al[1])) {
    add({ label: "Allergy statement unclear — confirm", source: snippet(al[0]), severity: "check" });
  }

  // 10. "History of A, B, C associated." — present or absent not stated.
  const as = /\bhistory\s+of\s+([^.:]{5,140}?,[^.:]{3,140}?)\s+associated\s*\./i.exec(t);
  if (as) add({ label: `Associated symptoms (${snippet(as[1], 60)}) — present or absent?`, source: snippet(as[0]), severity: "check" });

  return out;
}

export type HandoverFacts = {
  ageSex: string;
  presentingComplaint: string;
  referredFrom: string | null;
  timeline: { when: string; what: string }[];
  arrivalVitals: string;
  pupils: string | null;
  results: { testName: string; result: string }[];
  investigationsAwaited: string[];
  provisionalDiagnosis: string | null;
  differentials: string[];
  erTreatment: string[];
  outsideTreatment: string[];
  plan: string[];
  disposition: string | null;
  bystander: string;
  checks: HandoverCheck[];
};

const TEST_WORDS = /^(?:cbc|crp|esr|rft|lft|kft|hba1c|calcium|ca|magnesium|mg|phosphorus|phosphate|po4|pt-?inr|inr|aptt|electrolytes|serum\s+\w+|urine\s+\w+|ecg|cxr|chest\s+x-?ray|x-?ray|ct\b.*|mri\b.*|usg\b.*|echo|abg|vbg|lipase|amylase|troponin|trop\s?i|d-?dimer|blood\s+culture|culture|ketones?|lipid\s+profile|tft|ammonia|lactate|cpk|ck-?mb|bnp|procalcitonin|grbs|rbs|fbs|ppbs|peripheral\s+smear|dengue\s+\w+|widal|malaria\s+\w*)$/i;

function cap(s: string): string { const x = s.trim(); return x ? x[0].toUpperCase() + x.slice(1) : x; }

/** Dictation → handover facts. Deterministic; used for the AI-failed draft and the acceptance tests. */
export function buildHandoverFacts(rawText: string | null | undefined): HandoverFacts {
  const text = String(rawText || "");
  const sentences = splitSentences(text);
  const id = extractHandoverIdentity(text);

  // Outside-hospital phase: from the first outside-hospital sentence to the "referred here" sentence.
  const firstOut = sentences.findIndex((s) => OUTSIDE_RE.test(s));
  const referIdx = sentences.findIndex((s, i) => i >= Math.max(0, firstOut) && /\breferred\s+(?:here|to\s+(?:this|our)\b)|\bshifted\s+here\b|\bbrought\s+here\b/i.test(s));
  const inOsh = (i: number) => firstOut >= 0 && i >= firstOut && (referIdx < 0 || i <= referIdx);

  // Presenting complaint: the first "complaints of …" sentence, its "associated with …" clauses, one line.
  const pcS = sentences.find((s) => /complain(?:t|ts|ing)?\s+of|\bc\/o\b|presented\s+with|presents\s+with/i.test(s)) || "";
  let pc = pcS.replace(/^.*?(?:(?:presented|presents|came|brought)\s+with\s+(?:complaints?\s+of\s+)?|complain(?:t|ts|ing)?\s+of\s+|c\/o\s+)/i, "").replace(/\s+/g, " ").trim();
  const assoc = sentences.slice(0, 12).map((s) => /associated\s+with\s+(decreased\s+urine\s+output[^.,]*|[^.,]{4,60}(?:for|since)\s+(?:the\s+)?(?:last\s+)?\w+\s+(?:days?|hours?|weeks?))/i.exec(s)?.[1]).filter(Boolean) as string[];
  for (const a of assoc) if (!pc.toLowerCase().includes(a.toLowerCase().slice(0, 20))) pc += `; ${a}`;
  pc = pc.replace(/[.;\s]+$/, "").replace(/\.;/g, ";");
  const presentingComplaint = pc ? cap(pc.length > 200 ? pc.slice(0, 199).replace(/\s+\S*$/, "") + "…" : pc) : "Not documented";

  const ref = /\b(?:went\s+to|seen\s+(?:at|in)|initially\s+went\s+to)\s+([A-Za-z ]{3,40}?\b(?:OPD|clinic|hospital))/i.exec(text);
  const referredFrom = ref ? cap(ref[1].replace(/^(?:a|an|the)\s+/i, "")) : (firstOut >= 0 ? "Outside hospital" : null);

  // Timeline: sentences with a time marker, grouped by time and put in clock order (yesterday first). A
  // sentence that itself names an outside hospital is marked "outside".
  const minutesOf = (w: string): number => {
    if (/yesterday|last\s+night/i.test(w)) return -1440 + (/night/i.test(w) ? 1320 : /evening/i.test(w) ? 1140 : /afternoon/i.test(w) ? 900 : 480);
    const m2 = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(w);
    if (!m2) return 0;
    let h = +m2[1]; if (m2[3] && /pm/i.test(m2[3]) && h < 12) h += 12; if (m2[3] && /am/i.test(m2[3]) && h === 12) h = 0;
    return h * 60 + (m2[2] ? +m2[2] : 0);
  };
  const groups = new Map<number, { when: string; what: string[]; outside: boolean }>();
  sentences.forEach((s) => {
    if (s === pcS) return;                                       // the presenting complaint is shown on its own
    const w = /\b(yesterday\s+(?:evening|night|morning|afternoon)|last\s+night|\d{1,2}(?::\d{2})?\s*(?:am|pm)\b|(?:at\s+around|around|at)\s+\d{1,2}:\d{2})/i.exec(s);
    if (!w) return;
    const when = w[1].replace(/^(?:at\s+)?(?:around\s+)?/i, "").replace(/\s+/g, " ").trim();
    const key = minutesOf(when);
    const what = snippet(s.replace(/\b(?:followed\s+by\s+)?patient\s+(?:then\s+)?/gi, "").replace(/\s+/g, " "), 140);
    const g = groups.get(key) || { when, what: [], outside: false };
    if (/am|pm|yesterday|night/i.test(when) && !/am|pm|yesterday|night/i.test(g.when)) g.when = when;
    if (!g.what.includes(what)) g.what.push(what);
    g.outside = g.outside || OUTSIDE_RE.test(s);
    groups.set(key, g);
  });
  const timeline = [...groups.entries()].sort((a, b) => a[0] - b[0])
    .map(([, g]) => ({ when: g.outside ? `${g.when} · outside` : g.when, what: g.what.join(" · ") }));

  // Arrival vitals: only sentences outside the outside-hospital phase.
  const hereText = sentences.filter((_, i) => !inOsh(i)).join(" ");
  const arrivalVitals = withImplausibleVitals(vitalsOnly(hereText), hereText);
  const pu = /\bpupils?\b[^.]{0,40}?(?:(\d(?:\.\d)?\s*mm)[^.]{0,15}?)?\b(non-?\s?reactive|reactive|sluggish|fixed|dilated|pinpoint)\b/i.exec(hereText);
  const pupils = pu ? `Pupils ${pu[1] ? pu[1].replace(/\s+/g, " ") + ", " : ""}${pu[2].replace(/\s+/g, "").toLowerCase()}${/bilateral/i.test(pu[0]) ? " (bilateral)" : ""}` : null;

  // Results vs requests.
  const results = labResultsFrom(hereText);
  const investigationsAwaited: string[] = [];
  const restAfterTests: string[] = [];
  const inv = /\binvestigations?\s*[:\-]\s*([^.]+)/i.exec(text);
  if (inv) {
    let stillTests = true;
    for (const raw of inv[1].split(/,|\band\b/)) {
      const w = raw.trim();
      if (!w) continue;
      if (stillTests && TEST_WORDS.test(w)) investigationsAwaited.push(/^[a-z]{2,4}$/i.test(w) ? w.toUpperCase() : cap(w));
      else { stillTests = false; restAfterTests.push(w); }
    }
  }

  // Diagnosis: provisional as written; differentials listed separately (never promoted).
  const dxLine = documentedDiagnosisFrom(text);
  const differentials = dxLine && /^Differential:/.test(dxLine) ? dxLine.replace(/^Differential:\s*/, "").split(/\s*(?:,|\/|\bor\b|\band\b)\s*/).map((x) => x.trim()).filter(Boolean) : [];
  const provisionalDiagnosis = dxLine && !/^Differential:/.test(dxLine) ? dxLine : null;

  // Treatment: ER orders (from "Treatment:") vs outside-hospital administration.
  const erTreatment: string[] = [];
  const plan: string[] = [];
  const addPlan = (p: string) => { const c = cap(p); if (c && !plan.some((x) => x.toLowerCase() === c.toLowerCase())) plan.push(c); };
  const classify = (w: string) => {
    if (/^(?:monitor|watch|observe|repeat|review|admit|transfer|plan|refer|consult|call|inform|continue|nbm|npo)/i.test(w) || /consultation|admission|worsening|intubation/i.test(w)) {
      if (/worsening/i.test(w)) addPlan("Watch for worsening");
      else if (/plan\s+for\s+admission|admission/i.test(w)) addPlan("Admission (planned)");
      else if (/consultation\s+shared|shared/i.test(w)) addPlan(`${cap(w.replace(/\s*shared\b/i, ""))} — sent, reply pending`);
      else if (/transfer\s+intubation|plan\s+for\s+intubation/i.test(w)) addPlan("Secure airway / intubation");
      else addPlan(w.replace(/\s+/g, " "));
    }
  };
  const tr = /\btreatment\s*[:\-]\s*([^]*?)(?=\bdisposition\b|$)/i.exec(text);
  if (tr) {
    const parts = tr[1].split(/,|\.(?=\s|$)/).map((x) => x.trim()).filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      let w = parts[i];
      if (/^\d/.test(w) && erTreatment.length) { erTreatment[erTreatment.length - 1] += ` ${w}`; continue; } // "…anti-rabies, 6 units IV stat"
      if (/^(?:stat\s+)?inj(?:ection)?\.?$/i.test(w)) continue;
      if (/\d\s*(?:mg|g|mcg|units?|ml|l\b|lit(?:er|re))|\bIV\s+fluid|\binj(?:ection)?\b|\bneb/i.test(w)) erTreatment.push(cap(w.replace(/^(?:stat\s+)?inj(?:ection)?\.?\s+/i, "Inj. ")));
      else classify(w);
    }
  }
  for (const w of restAfterTests) classify(w);
  sentences.forEach((s) => { if (/plan\s+for\s+intubation/i.test(s)) addPlan("Secure airway / intubation"); if (/monitor\s+(?:vitals|GRBS)/i.test(s)) (s.match(/monitor\s+(?:vitals|GRBS)/gi) || []).forEach((x) => addPlan(x)); });

  const outsideTreatment: string[] = [];
  sentences.forEach((s, i) => {
    if (!inOsh(i)) return;
    if (!/\d\s*(?:mg|g|gram|mcg|units?|ml)|\b(?:inj(?:ection)?|treated|given|lorazepam|fluids?|thiamine|pantoprazole|suction)/i.test(s)) return;
    for (const piece of s.split(/,|\bfollowed by\b/i)) {
      const p = piece.replace(/^\s*(?:and\s+)?(?:patient\s+)?(?:then\s+)?(?:was\s+)?(?:treated\s+(?:outside\s+hospital\s+)?with\s+)?/i, "").replace(/\b(?:was|were)\s+given\b/i, "").replace(/\s+/g, " ").trim();
      if (p && p.length > 2 && /\d|inj|lorazepam|fluid|thiamine|pantoprazole|emes|suction|paracetamol|levetiracetam|ceftriaxone|repeat\s+dose/i.test(p) && !/referred|brought|found\s+to\s+have\s+BP/i.test(p)) outsideTreatment.push(cap(snippet(p.replace(/[\s.,;]+$/, ""), 80)));
    }
  });

  const disp = /\bdisposition\s*[:\-]?\s*([^,.;]{3,40})/i.exec(text);
  const disposition = disp ? cap(disp[1].trim()) : null;

  const by = extractBystanderUpdate(text);
  const bystander = by || (/\b(?:as\s+per|per|from)\s+(?:the\s+)?(?:bystander|relatives?|attender)/i.test(text)
    ? "History from bystander. Counselling / consent not documented."
    : "Not documented");

  return {
    ageSex: id.ageGender,
    presentingComplaint,
    referredFrom,
    timeline,
    arrivalVitals,
    pupils,
    results,
    investigationsAwaited,
    provisionalDiagnosis,
    differentials,
    erTreatment,
    outsideTreatment,
    plan,
    disposition,
    bystander,
    checks: detectHandoverChecks(text),
  };
}

/** The checks as card text, highest risk first: "‼ Lorazepam 20 mg — dose unusual, verify\n• IV fluid “500” — unit not stated". */
export function checksText(checks: unknown): string {
  const list = (Array.isArray(checks) ? checks : [])
    .map((c: any) => (typeof c === "string" ? { label: c, severity: "check" } : { label: String(c?.label || ""), severity: c?.severity }))
    .filter((c) => c.label.trim());
  list.sort((a, b) => (a.severity === "high" ? 0 : 1) - (b.severity === "high" ? 0 : 1));
  return list.map((c) => `${c.severity === "high" ? "‼" : "•"} ${c.label}`).join("\n");
}

// ── Handover card V3 layout helpers (final mock 4 Dec 2026) ─────────────────────────────────────────────────
/** Vital-sign phrases already shown in the vitals tiles — stripped from the ABCDE text so nothing is said twice. */
const VITAL_PHRASES = /\b(?:(?:breathing\s+)?(?:resp(?:iratory)?\s*rate|RR)\s*(?:of|is)?\s*\d+|(?:saturation|sats?|Sp\s?O2)\s*(?:of|is)?\s*\d+\s*%?(?:\s*(?:on\s+)?room\s+air)?|(?:heart\s*rate|HR|PR|pulse\s*rate)\s*(?:of|is)?\s*\d+(?:\s*per\s+minute)?|(?:B\.?P\.?|blood\s+pressure)\s*(?:of|is)?\s*\d+\s*(?:\/|,|by|over)\s*\d+|(?:GRBS|CBG|RBS)\s*\d+(?:\s*(?:milligram\s+per\s+deciliter|mg\/dl))?|temp(?:erature)?\s*\d+(?:\.\d+)?\s*(?:degrees?\s*(?:F|C|fahrenheit|celsius))?|Yeah)\b[,.]?/gi;
const tidy = (s: string) => s.replace(VITAL_PHRASES, "").replace(/\s*,\s*(?:,\s*)+/g, ", ").replace(/^[\s,.:;\-–]+|[\s,.:;\-–]+$/g, "").replace(/\s{2,}/g, " ").trim();

/** "Airway: Patent\nBreathing: …" from an ABCDE dictation (arrival only; vitals and outside-hospital text excluded). */
export function abcdeFrom(text: string | null | undefined): string {
  const t = splitSentences(String(text || "")).filter((s) => !OUTSIDE_RE.test(s)).join(" ");
  const keys: [string, RegExp][] = [
    ["Airway", /\bairway\b/i], ["Breathing", /\bbreathing\b/i], ["Circulation", /\bcirculation\b/i],
    ["Disability", /\bdisability\b/i], ["Exposure", /\bexposure\b/i],
  ];
  const pos = keys.map(([k, re]) => ({ k, i: t.search(re) })).filter((x) => x.i >= 0).sort((a, b) => a.i - b.i);
  const out: string[] = [];
  pos.forEach((p, n) => {
    let seg = t.slice(p.i, n + 1 < pos.length ? pos[n + 1].i : undefined);
    seg = seg.replace(/^\w+\s*[:\-–]?\s*/, "");
    if (n + 1 === pos.length) seg = seg.split(/\.\s+(?=[A-Z])|\b(?:history|adjuvants?|adjustment|investigations?|treatment|on\s+examination)\b/i)[0];
    else seg = seg.split(/\.\s+(?=(?:GRBS|VBG|History|Adjuvant|Adjustment))/i)[0];
    seg = tidy(seg.replace(/\b(?:adjuvants?|adjustment)\s+primary\b.*$/i, ""));
    if (/[a-z]{3,}/i.test(seg)) out.push(`${p.k}: ${seg.charAt(0).toUpperCase()}${seg.slice(1)}`);
  });
  const abd = /\babdomen\s*[:\-]?\s*((?:soft|distended|tender|non-?\s?tender|guarding|rigid)[^.;]{0,50}?)(?=,\s*(?:CNS|CVS|RS|no\s+focal|moving)|[.;]|$)/i.exec(t);
  if (abd) out.push(`Abdomen: ${abd[1].replace(/\s+/g, " ").replace(/^./, (c) => c.toUpperCase()).trim()}`);
  return out.join("\n");
}

/** The allergy statement exactly as dictated ("no non-drug allergies"), or null. */
export function allergyFrom(text: string | null | undefined): string | null {
  const m = /\ballerg(?:y|ies)\s*[:\-]?\s*([^.;]{1,60}?)(?=,\s*family|[.;]|$)/i.exec(String(text || ""));
  return m ? m[1].trim() : null;
}

/** Older cards keep diagnosis + results + listed tests in one "assessment" text — split them for the V3 card. */
/**
 * Splits the headed assessment text into its sections. 16 Dec 2026 (HOV-R07): the initial assessment, lines/devices,
 * progress notes, addendum and differentials each come back in their OWN field. Until every screen reads those fields,
 * `note` also carries them WITH their heading, so nothing that was visible disappears; `assessmentNote` is the
 * ASSESSMENT block alone.
 */
export function splitLegacyAssessment(assessment: string | null | undefined): {
  diagnosis: string; results: string; listed: string; note: string;
  assessmentNote: string; initial: string; devices: string; progress: string; addendum: string; differentials: string;
} {
  const out = { diagnosis: "", results: "", listed: "", note: "", assessmentNote: "", initial: "", devices: "", progress: "", addendum: "", differentials: "" };
  const add = (a: string, b: string) => [a, b].filter(Boolean).join("\n");
  for (const b of parseAssessmentBlocks(assessment)) {
    if (b.key === "dx") out.diagnosis = b.body;
    else if (b.key === "results") out.results = add(out.results, b.body);
    else if (b.key === "listed") out.listed = add(out.listed, b.body);
    else if (b.key === "initial" || b.key === "devices" || b.key === "progress" || b.key === "addendum" || b.key === "differentials") {
      out[b.key] = add(out[b.key], b.body);
      out.note = add(out.note, `${b.heading}\n${b.body}`);
    } else { out.assessmentNote = add(out.assessmentNote, b.body); out.note = add(out.note, b.body); }
  }
  return out;
}

/** "BP 130/90 · RR 24 · GCS 15 (E4V5M6)" → tiles. A value with "?" is a value to verify. */
export function vitalTiles(vitals: string | null | undefined): { label: string; value: string; verify: boolean }[] {
  // 16 Dec 2026 (HOV-R16 / HOV-R23 / B.6): placeholders ("Not documented", "BP N/A", "HR not documented"), "[time not documented]", and time-only tokens ("@ 14:00") are NEVER vital tiles.
  const PLACEHOLDER = /^(?:\[?\s*time\s+not\s+documented\s*\]?|not\s+(?:yet\s+)?documented|vitals?\s+not\s+documented|n\/?a|nil|none|-+|—+|unknown|unspecified|\?+)\.?$/i;
  const TIME_ONLY = /^(?:(?:@|at|time)\s*:?\s*)?\[?(?:[01]?\d|2[0-3]):[0-5]\d(?:\s*[AP]\.?M\.?)?\]?$/i;
  const out: { label: string; value: string; verify: boolean }[] = [];
  for (const rawSeg of String(vitals || "").split(/\s*·\s*|\n/)) {
    const p = rawSeg.trim();
    if (!p || PLACEHOLDER.test(p) || TIME_ONLY.test(p)) continue;
    const m = /^([A-Za-z₂O2]+(?:\s*\(RA\))?)\s*[:=]?\s*(.+)$/.exec(p);
    if (m) {
      const label = m[1].trim();
      const val = m[2].trim();
      if (!val || PLACEHOLDER.test(val) || TIME_ONLY.test(val)) continue;
      out.push({ label, value: val, verify: /\?/.test(val) });
    } else {
      if (PLACEHOLDER.test(p) || TIME_ONLY.test(p)) continue;
      out.push({ label: "", value: p, verify: /\?/.test(p) });
    }
  }
  return out;
}

/** A dictated vital that failed the plausibility check is still SHOWN, as dictated with "?" (never dropped, never fixed). */
export function withImplausibleVitals(vitals: string | null | undefined, text: string | null | undefined): string {
  let v = String(vitals || "");
  for (const c of detectHandoverChecks(text)) {
    const m = /^(Heart rate|RR|SpO₂|BP) “([^”]+)” — implausible/.exec(c.label);
    if (!m) continue;
    const label = m[1] === "Heart rate" ? "HR" : m[1] === "SpO₂" ? "SpO2" : m[1];
    if (new RegExp(`(^|·\\s*)${label}\\b`).test(v)) continue;
    v = v ? `${v} · ${label} ${m[2]}?` : `${label} ${m[2]}?`;
  }
  return v;
}