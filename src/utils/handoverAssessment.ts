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

/** A line that carries a documented value or a stated qualitative result. */
export function hasDocumentedResult(line: string): boolean {
  if (isPlanInstruction(line)) return false;                      // "GRBS Q8H", "to do routine bloods"
  if (isNarrativeFragment(line) || isDurationHistory(line) || isAssessmentFragment(line)) return false;
  // A number counts only as a measured value: "GRBS 105", "Hb: 9.8", "pH 7.31", "Trop I 0.04" — not "2 days".
  if (/\b[A-Za-z][A-Za-z0-9 /().-]{0,30}?\s*[:=\-]?\s*[<>]?\d+(?:\.\d+)?\s*(?:mg\/dl|g\/dl|mmol\/l|meq\/l|%|ng\/ml|u\/l|iu\/l|mm\s?hg|\/cumm|lakhs?|k\/ul|sec|s)?\b/i.test(line) && /\d/.test(line)) return true;
  if (/\b(?:normal|abnormal|positive|negative|elevated|raised|low|high|clear|detected|reactive|non-reactive|no\s+(?:acute|bleed|fracture|pneumothorax|effusion)|shows?|showed|reported|impression|suspected|adequate|congested|collapsing|dilated|reduced|preserved|good|poor|absent|present|rwma|consolidation|cardiomegaly)\b/i.test(line)) return true;
  // "Bedside Echo: Adequate LV function, IVC congested" — a named test followed by findings after a colon.
  const m = /^[A-Za-z][A-Za-z0-9 /&().-]{1,40}:\s*(.+)$/.exec(line.trim());
  return !!(m && m[1].trim().length >= 3 && !/^(?:pending|awaited|sent|ordered|to\s+do|planned?|advised)\b/i.test(m[1].trim()));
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
  const t = String(text || "");
  const out: string[] = [];
  const pick = (label: string, re: RegExp, fmt?: (m: RegExpExecArray) => string) => {
    let m: RegExpExecArray | null = null;
    let last: RegExpExecArray | null = null;
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
    while ((m = g.exec(t))) last = m;                        // latest mention wins
    if (last) out.push(fmt ? fmt(last) : `${label} ${last[1]}`);
  };
  pick("BP", /\bB\.?P\.?\s*[:=\-]?\s*(\d{2,3}\s*\/\s*\d{2,3})/i, (m) => `BP ${m[1].replace(/\s+/g, "")}`);
  pick("HR", /\b(?:HR|PR|pulse(?:\s*rate)?)\s*[:=\-]?\s*(\d{2,3})\b/i);
  pick("SpO2", /\bSp\s?O2\s*[:=\-]?\s*(\d{2,3})\s*%?/i, (m) => `SpO2 ${m[1]}%`);
  pick("RR", /\bRR\s*[:=\-]?\s*(\d{1,2})\b/i);
  pick("Temp", /\b(?:temp(?:erature)?|T)\s*[:=\-]?\s*(\d{2,3}(?:\.\d)?)\s*(°?\s*[FC])?/i, (m) => `Temp ${m[1]}${m[2] ? m[2].replace(/\s+/g, "").replace(/^(?!°)/, "°") : ""}`);
  pick("GRBS", /\b(?:GRBS|CBG|RBS)\s*[:=\-]?\s*(\d{2,3})\b/i);
  pick("GCS", /\bGCS\s*[:=\-]?\s*(E\s?\d\s?V\s?[\dT]\s?M\s?\d|\d{1,2}(?:\s*\/\s*15)?)/i, (m) => `GCS ${m[1].replace(/\s+/g, "")}`);
  return out.join(" · ");
}

/** Who was told what. Never "Family history". null when no counselling is documented. */
export function extractBystanderUpdate(text: string | null | undefined): string | null {
  const lines = String(text || "").split(/\n+|\s*•\s*/).map((l) => l.trim()).filter(Boolean);
  for (const l of [...lines].reverse()) {                    // latest update wins
    if (/\bfamily\s*(?:\/\s*\w+\s*)?history\b|\bgynae?\b|\blmp\b/i.test(l)) continue;
    if (/\b(?:bystanders?|relatives?|attenders?|family|wife|husband|son|daughter|mother|father|parents?|guardian|patient\s+and\s+family)\b/i.test(l)
      && /\b(?:inform(?:ed)?|explain(?:ed)?|counsel(?:l)?ed|updated?|told|consent(?:ed)?|agreed|chose|refused|decision|pending|understood)\b/i.test(l)) {
      return l.replace(/^(?:bystander(?:\s+update)?|family)\s*[:\-–]\s*/i, "").trim();
    }
  }
  return null;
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
  const ageRe = /(\d{1,3})\s*(?:(?:y(?:rs?|ears?)?|yo|y\/o)\s*(?:old)?\s*[\/,\- ]?\s*(M|F|male|female)\b|\/?\s?(M|F)\b)/gi;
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
    if (k) {
      if (cur) blocks.push(cur);
      cur = { key: k, heading: ASSESSMENT_HEADINGS[k], body: "" };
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
  return null;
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
 * comes from the AI, and an empty AI field never blanks what is already there.
 */
const REFINABLE_FIELDS = ["complaints", "history", "assessment", "planDone", "planToBeDone", "bystander", "vitals", "alerts", "doctor", "erNo", "stayDuration"] as const;
export function applyRefinedRows<T extends { id: string }>(existing: T[], aiRows: any[]): { rows: T[]; ignored: number } {
  const counts = new Map<string, number>();
  for (const r of aiRows || []) { const id = String(r?.id ?? "").trim(); if (id) counts.set(id, (counts.get(id) || 0) + 1); }
  const known = new Set(existing.map((e) => String(e.id).trim()));
  let ignored = 0;
  const byId = new Map<string, any>();
  for (const r of aiRows || []) {
    const id = String(r?.id ?? "").trim();
    if (!id || !known.has(id) || (counts.get(id) || 0) > 1) { ignored++; continue; }
    byId.set(id, r);
  }
  const rows = existing.map((row) => {
    const ai = byId.get(String(row.id).trim());
    if (!ai) return row;
    const next: any = { ...row };
    for (const f of REFINABLE_FIELDS) {
      const v = ai[f];
      if (typeof v === "string" && v.trim()) next[f] = v;
    }
    return next as T;
  });
  return { rows, ignored };
}