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
  if (/\d/.test(line)) return true;
  return /\b(?:normal|abnormal|positive|negative|elevated|raised|low|high|clear|detected|reactive|non-reactive|no\s+(?:acute|bleed|fracture|pneumothorax|effusion)|shows?|showed|reported|impression|suspected)\b/i.test(line);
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