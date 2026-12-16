// ============================================================
// ErMate — Handover clinical model (14 Dec 2026, clinical-integrity audit)
// ============================================================
// Pure, deterministic, NO AI, no network. One place that decides, for the registry AND Quick Paste sheets:
//   - which investigation lines are results and which are only listed (never "pending" unless documented),
//   - how structured and dictated lines are merged without losing serial values,
//   - what the Done / To-Be-Done columns hold from the structured case fields that used to be ignored,
//   - how rows are split into printed pages by measured height.
// Nothing here invents a finding, a status or a completed task: a value is copied as documented, or it is
// "not documented". Type-only imports, so the file is safe anywhere.
import type { ClinicalCase } from "../types";

// ── helpers ────────────────────────────────────────────────────────────────
const clean = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9.]+/g, " ").trim();
const lines = (v: unknown): string[] =>
  String(v ?? "").split(/\r?\n|\s*•\s*|;\s+/).map((x) => x.trim().replace(/^[-–·*]+\s*/, "").trim()).filter(Boolean);
// Exact-text de-duplication only (whitespace-normalised). Punctuation, signs, units and case are clinical content.
const uniq = (arr: string[]): string[] => {
  const seen = new Set<string>();
  return arr.filter((x) => {
    const k = String(x).normalize("NFC").replace(/\s+/g, " ").trim();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

/** Words that mean "no result yet" when they are written in a result field. */
const PLACEHOLDER_RESULT = /^(?:pending|ordered|awaited|awaiting(?:\s+(?:results?|report))?|sent|sample\s*(?:collected|sent|drawn)|scheduled|due|repeat\b.*|to\s*be\b.*|to\s*do|advised|requisition.*|not\s*(?:done|available|documented|yet).*|n\/?a|nil|-+)$/i;
export const isPlaceholderResult = (r: unknown): boolean => {
  const t = clean(r);
  return !t || PLACEHOLDER_RESULT.test(t);
};

// ── 1. Investigations ──────────────────────────────────────────────────────
export type InvStatus = "ordered" | "sent" | "collected" | "performed" | "resulted" | "reviewed" | "pending";
const STATUS_WORDS: Record<string, InvStatus> = {
  ordered: "ordered", order: "ordered", sent: "sent", "sample sent": "sent", collected: "collected", "sample collected": "collected",
  performed: "performed", done: "performed", completed: "performed", resulted: "resulted", reported: "resulted", reviewed: "reviewed", pending: "pending", awaited: "pending",
};
const STATUS_LABEL: Record<InvStatus, string> = {
  ordered: "ordered", sent: "sent", collected: "sample collected", performed: "performed, result not documented",
  resulted: "resulted", reviewed: "result reviewed", pending: "pending (as documented)",
};
export const readInvStatus = (raw: unknown): InvStatus | null => {
  const k = clean(raw).toLowerCase();
  return k ? (STATUS_WORDS[k] || null) : null;
};

export interface InvLine { kind: "result" | "listed"; text: string; abnormal?: boolean }
/**
 * One investigation → one line. A line is a RESULT only when a real value is documented. Otherwise it is LISTED:
 * "CBC — result not documented" (or the documented status). It is never called "pending" on its own.
 */
export function investigationLine(inv: { testName?: string; name?: string; result?: string; value?: string; status?: string; orderTime?: string; resultTime?: string; isAbnormal?: boolean }): InvLine | null {
  const name = clean(inv.testName ?? inv.name);
  if (!name) return null;
  const result = clean(inv.result ?? inv.value);
  const time = clean(inv.resultTime) || clean(inv.orderTime);
  const t = time ? ` [${time}]` : "";
  if (!isPlaceholderResult(result)) return { kind: "result", text: `${name}: ${result}${t}`, abnormal: !!inv.isAbnormal };
  const st = readInvStatus(inv.status) || readInvStatus(result);
  return { kind: "listed", text: `${name} — ${st ? STATUS_LABEL[st] : "result not documented"}${t}` };
}

// Analyte names that mean the same thing, so "pH: 7.40" and "VBG - ph 7.40, pco2 35.5" are recognised as one value.
const ALIAS: Record<string, string> = {
  ph: "ph", pco2: "pco2", paco2: "pco2", hco3: "hco3", bicarb: "hco3", bicarbonate: "hco3", lac: "lactate", lactate: "lactate",
  na: "na", sodium: "na", k: "k", potassium: "k", hb: "hb", hgb: "hb", haemoglobin: "hb", hemoglobin: "hb",
  creat: "creatinine", creatinine: "creatinine", cr: "creatinine", bili: "bilirubin", bilirubin: "bilirubin", urea: "urea",
  glucose: "glucose", grbs: "glucose", rbs: "glucose", cbg: "glucose", wbc: "wbc", plt: "platelets", platelets: "platelets",
  trop: "troponin", troponin: "troponin", po2: "po2", sao2: "sao2", spo2: "spo2",
};
/** "name=value" pairs found in a line. The same value written two ways gives the same pair. */

export function valuePairs(line: string): string[] {

  const out: string[] = [];

  const re = /\b([a-z][a-z0-9]{1,12})\s*(?:is|was|[:=\-–]|of)?\s*(\d+(?:\.\d+)?)\b/gi;

  let m: RegExpExecArray | null;

  while ((m = re.exec(line))) {

    const key = ALIAS[m[1].toLowerCase()];

    if (key) out.push(`${key}=${parseFloat(m[2])}`);

  }

  return out;

}

/** Clinical tokens: words, units (mg/dl), signed numbers, ratios (120/80), times (08:00), dates (13/12/2026), percentages. */
const clinicalTokens = (s: string): Set<string> =>
  new Set((String(s).normalize("NFC").toLowerCase().match(/[+-]?\d+(?:[.,:/]\d+)*%?|[a-z][a-z0-9]*(?:\/[a-z0-9]+)?/g) || []));
const isSubset = (a: Set<string>, b: Set<string>) => { for (const x of a) if (!b.has(x)) return false; return true; };
/**
 * Merges lines from several sources (dictated narrative first, then structured entries). When uncertain, KEEP.
 * A line is dropped only when (1) its exact text repeats, or (2) it carries a value and EVERYTHING in it — every word,
 * unit, sign, time, date and number — already appears inside ONE earlier line (a structured echo such as "pH: 7.31"
 * of the narrative "VBG 08:00 pH 7.31, pCO2 48"). So a different time or date, specimen (ABG/VBG), unit
 * (mg/dL vs mmol/L), sign (-5 / +5), ratio (120/80 vs 80/120) or extra interpretation ("… with metabolic acidosis")
 * always makes it a different line and it is kept.
 */
export function mergeFindingLines(all: string[]): string[] {
  const seenText = new Set<string>();
  const kept: Array<{ tokens: Set<string> }> = [];
  const out: string[] = [];
  for (const raw of all) {
    const line = clean(raw);
    if (!line) continue;
    const key = line.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
    if (seenText.has(key)) continue;
    seenText.add(key);
    const tokens = clinicalTokens(line);
    const hasValue = /\d/.test(line);
    if (hasValue && kept.some((k) => isSubset(tokens, k.tokens))) continue;
    kept.push({ tokens });
    out.push(line);
  }
  return out;
}

// ── 2. Plan columns from the structured case fields ───────────────────────
export interface CasePlan {
  /** Documented as performed / completed (procedure NOTES, consultant review). */
  done: string[];
  toBeDone: string[];
  /** Populated but completion is NOT documented (free-text procedures, infusions with no start). Never shown as Done. */
  listedUnknown: string[];
  /** Names of investigations with a documented result / performed / resulted / reviewed status. */
  doneInvestigationNames: string[];
  differentials: string[];
  allergy: string;
}
const dispositionLabel = (c: ClinicalCase): string => {
  const d: any = c.dispositionAndPlan || {};
  const type = clean((c.dispositionDetails as any)?.dispositionType);
  const unit = clean(d.destinationUnit);
  const status = clean(d.dispositionStatus);
  const parts = [type && `${type}`, unit && `to ${unit}`, !type && status ? status : ""].filter(Boolean);
  return parts.join(" ");
};
/** Reads fields the handover used to ignore. Everything is copied as documented; nothing is inferred. */
export function readCasePlan(c: ClinicalCase): CasePlan {
  const d: any = c.dispositionAndPlan || {};
  const done: string[] = [];
  const toBeDone: string[] = [];
  const listedUnknown: string[] = [];
  const doneInv: string[] = [];

  // Procedure NOTES are records of a procedure that was performed (performed-by, time, complications) → Done.
  (c.procedureNotes || []).forEach((p: any) => { const n = clean(p?.procedureName); if (n) done.push(`Procedure: ${n}`); });
  // Free-text "procedure details" and infusions carry no completion / start flag: listed, never Done (Rule 8).
  lines(c.otherProcedures).forEach((p) => listedUnknown.push(`Procedure noted: ${p}`));
  (c.infusions || []).forEach((i) => {
    const tx = [clean(i.fluidName), clean(i.dose), clean(i.rate) && `@ ${clean(i.rate)}`].filter(Boolean).join(" ");
    if (tx) listedUnknown.push(`Infusion listed: ${tx}`);
  });
  // 16 Dec 2026: medication lists and treatment notes carry no "given" flag: listed, never Done (Rule 8).
  {
    const known = (c.treatments || []).map((t: any) => clean(t?.drugName).toLowerCase()).filter(Boolean);
    (Array.isArray((c as any).medications) ? (c as any).medications : []).forEach((m: any) => {
      const tx = typeof m === "string" ? clean(m) : [clean(m?.drugName), clean(m?.dose), clean(m?.route), clean(m?.frequency)].filter(Boolean).join(" ");
      if (tx && !known.some((k: string) => tx.toLowerCase().includes(k))) listedUnknown.push(`Medication listed: ${tx}`);
    });
    lines((c as any).otherMedications).forEach((m) => listedUnknown.push(`Medication noted: ${m}`));
    lines((c as any).treatmentNotes).forEach((m) => listedUnknown.push(`Treatment note: ${m}`));
  }
  const cr = c.consultantReview;
  if (cr && clean(cr.reviewText)) {
    // Full text — consultant advice is never shortened to fit a layout.
    done.push(`Consultant review${clean(cr.reviewedBy) ? ` (${clean(cr.reviewedBy)})` : ""}: ${clean(cr.reviewText).replace(/\s+/g, " ")}`);
  }

  // Investigations. Each entry is its OWN instance (order time, result time, status). Nothing is reconciled by test name:
  // an earlier troponin result never removes a later troponin order, and a pending list is never cancelled by a result.
  (c.investigations || []).forEach((inv) => {
    const n = clean(inv.testName); if (!n) return;
    const rec = inv as unknown as Record<string, unknown>;
    const st = readInvStatus(rec.status);
    const time = clean(rec.resultTime) || clean(rec.orderTime);
    const sfx = time ? ` [${time}]` : "";
    if (investigationLine({ testName: n, result: inv.result })?.kind === "result") { doneInv.push(n); return; }
    switch (st) {
      case "performed": done.push(`${n} — performed, result not documented${sfx}`); break;
      case "resulted": done.push(`${n} — resulted, value not documented${sfx}`); break;
      case "reviewed": done.push(`${n} — reviewed, findings not documented${sfx}`); break;
      case "ordered": case "sent": case "collected": case "pending": toBeDone.push(`${n} — ${STATUS_LABEL[st]}${sfx}`); break;
      default: /* no result, no status: shown by the investigation lines as "result not documented" */ break;
    }
  });
  (c.investigationResults || []).forEach((r: any) => { const n = clean(r?.name); if (n && !isPlaceholderResult(r?.value)) doneInv.push(n); });

  // To be done: consults requested, investigations the plan names, planned disposition, plan text.
  (Array.isArray(d.consultsRequested) ? d.consultsRequested : []).map(clean).filter(Boolean).forEach((x: string) => toBeDone.push(`Consult requested: ${x}`));
  const pend = (Array.isArray(d.pendingInvestigations) ? d.pendingInvestigations : []).map(clean).filter(Boolean);
  if (pend.length) toBeDone.push(`Pending investigations (as documented): ${pend.join(", ")}`);
  (c.investigationsOrdered || []).forEach((o) => {
    const n = clean(o?.name); if (!n) return;
    const st = readInvStatus(o.status);
    const sfx = clean(o.orderedAt) ? ` [${clean(o.orderedAt)}]` : "";
    switch (st) {
      case "performed": done.push(`${n} — performed, result not documented${sfx}`); break;
      case "resulted": done.push(`${n} — resulted, value not documented${sfx}`); break;
      case "reviewed": done.push(`${n} — reviewed, findings not documented${sfx}`); break;
      case "ordered": case "sent": case "collected": case "pending": toBeDone.push(`${n} — ${STATUS_LABEL[st]}${sfx}`); break;
      default: listedUnknown.push(`${n} — investigation status not documented${sfx}`); break;
    }
  });
  const disp = dispositionLabel(c);
  if (disp) toBeDone.push(`Disposition planned: ${disp}`);
  lines(d.managementPlan).forEach((p) => toBeDone.push(p));

  const diffs: string[] = [];
  (c.differentials || []).forEach((x: any) => { const n = clean(x?.diagnosis); if (n) diffs.push(n); });
  lines(c.provisionalDifferentialDiagnoses).forEach((x) => diffs.push(x));

  return { done: uniq(done), toBeDone: uniq(toBeDone), listedUnknown: uniq(listedUnknown), doneInvestigationNames: uniq(doneInv), differentials: uniq(diffs), allergy: clean(c.sampleHistory?.allergies) };
}

// ── 2b. Initial assessment fields (16 Dec 2026): primary survey A–E with names, structured secondary survey, devices, condition ──
const humanKey = (k: string) => k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
const EMPTY_VAL = /^(?:null|undefined|-+|n\/?a|not\s+applicable|not_applicable)?$/i;
/** Values that only say "nothing wrong here". The handover leaves them out of the primary survey; abnormal and unknown wording is kept. */
const NORMAL_VALUE = /^(?:patent|normal|regular|equal|clear|negative|no[ _]?b[ _]?lines|not[ _]done|not[ _]applicable|none|nil|no|nad|wnl|intact|<\s*2\s*s(?:ec(?:onds?)?)?|crt\s*<\s*2\s*s(?:ec(?:onds?)?)?|(?:airway|breathing|circulation|disability|exposure)\s+(?:patent|normal|intact)|bilateral(?:ly)?\s+equal(?:\s+air\s+entry)?|equal\s+air\s+entry|peripheral\s+pulses\s+(?:present|normal)|gcs\s*15|e4\s*v5\s*m6|alert|afebrile)[.\s]*$/i;
/** RR, SpO2, HR, BP are vitals: the sheet prints them once, in the patient cell. */
const VITAL_KEY = /^(?:rr|spo2|hr|sbp|dbp|bp|temp|temperature|gcs|grbs)$/i;
const VITAL_SEGMENT = /^(?:rr|resp(?:iratory)? rate|spo2|sat(?:uration)?|hr|heart rate|pulse|bp|temp(?:erature)?|grbs|gcs)\b[\s:=]*[\d/.]+\s*(?:%|bpm|\/min|mmhg|°?[fc])?[^a-z]*$/i;
export const isNormalWording = (v: unknown): boolean => NORMAL_VALUE.test(clean(v).replace(/_/g, " "));
const isVitalSegment = (v: unknown): boolean => VITAL_SEGMENT.test(clean(v));
/** "key: value; sub key: value" for every non-empty field of a (nested) record. With dropNormal: vitals and "normal"-type values are left out. */
export function describeSection(o: any, prefix = "", opts: { dropNormal?: boolean } = {}): string {
  if (!o || typeof o !== "object") return "";
  const out: string[] = [];
  for (const k of Object.keys(o)) {
    if (opts.dropNormal && VITAL_KEY.test(k)) continue;
    const v = (o as any)[k];
    const label = prefix ? `${prefix} ${humanKey(k)}` : humanKey(k);
    if (Array.isArray(v)) { const t = v.map((x) => clean(x)).filter((x) => !EMPTY_VAL.test(x) && !(opts.dropNormal && isNormalWording(x))).join(", "); if (t) out.push(`${label}: ${t}`); }
    else if (v && typeof v === "object") { const t = describeSection(v, label, opts); if (t) out.push(t); }
    else { const t = clean(v); if (!EMPTY_VAL.test(t) && !(opts.dropNormal && isNormalWording(t))) out.push(`${label}: ${t.replace(/_/g, " ")}`); }
  }
  return out.join("; ");
}
const SECONDARY_LABEL: Record<string, string> = { general: "General", cvs: "CVS", respiratory: "Respiratory", abdomen: "Abdomen", cns: "CNS", extremities: "Extremities", cSpineExam: "C-spine exam" };
export interface InitialAssessment { condition: string; primarySurvey: string[]; secondary: string[]; devices: string[]; }
/** Everything the initial assessment holds, each under its own name. A–E carry their words, not just the letter. */
export function readInitialAssessment(c: ClinicalCase): InitialAssessment {
  const pa: any = c.primaryAssessment || {};
  const names: Record<string, string> = { airway: "Airway", breathing: "Breathing", circulation: "Circulation", disability: "Disability", exposure: "Exposure" };
  const letters = ["A", "B", "C", "D", "E"];
  // 16 Dec 2026: ABNORMALITIES ONLY. "Patent", "normal", "CRT < 2 sec", RR/SpO2/HR/BP (they are in the vitals) are left out.
  // Explicit status "Normal" = nothing printed. Anything that is not clearly normal wording is kept; when every part of an
  // "Abnormal" entry looks normal, the whole entry is kept (retain when uncertain).
  let surveyHasContent = false;
  const primarySurvey = (["airway", "breathing", "circulation", "disability", "exposure"] as const).map((k, i) => {
    const txt = clean(pa[k]);
    const status = clean(pa[`${k}Status`]);
    const detail = describeSection(pa.survey?.[k], "", { dropNormal: true });
    if (txt || status || describeSection(pa.survey?.[k])) surveyHasContent = true;
    const abnormal = status === "Abnormal";
    const segs = txt.split(/\s*[;,]\s*|\.\s+/).map((x) => x.trim()).filter(Boolean);
    let kept = status === "Normal" ? [] : segs.filter((x) => !isNormalWording(x) && !isVitalSegment(x));
    if (abnormal && kept.length === 0 && txt) kept = [txt];
    const body = [kept.join(", "), detail ? `(${detail})` : ""].filter(Boolean).join(" ");
    if (!body && !abnormal) return "";
    return `${letters[i]} — ${names[k]}: ${body || "abnormal (details not documented)"}${abnormal && body ? " [abnormal]" : ""}`;
  }).filter(Boolean);
  if (primarySurvey.length === 0 && surveyHasContent) primarySurvey.push("A–E: no abnormality documented");
  const ss: any = (c as any).secondarySurvey || {};
  const secondary = Object.keys(ss).map((k) => { const t = clean(ss[k]); return t ? `${SECONDARY_LABEL[k] || humanKey(k)}: ${t}` : ""; }).filter(Boolean);
  const devices = Object.keys((c as any).adjuncts || {}).map((k) => { const t = clean((c as any).adjuncts[k]); return EMPTY_VAL.test(t) ? "" : `${humanKey(k)}: ${t}`; }).filter(Boolean);
  return { condition: clean((c as any).conditionAtShift), primarySurvey, secondary, devices };
}

// ── 3. Identity: the bed is printed once ──────────────────────────────────
/** True when the "name" is only a bed label or a placeholder (bed-only policy): it must not print under the bed. */
export const isBedOnlyName = (name: unknown): boolean => {
  const t = clean(name);
  return !t || /^(?:bed\s*#?\s*\d+[a-z]?|not documented|unidentified patient|bed not documented|anonymous|patient|bed patient|unknown|n\/a)$/i.test(t);
};

// ── 4. AI refinement: add, never replace ──────────────────────────────────
// (applyRefinedRows in handoverAssessment.ts uses the same rule; this copy is for the UI and the tests.)
export const isEmptyish = (s: unknown): boolean => {
  const t = clean(s);
  return !t || /^(?:not\s+(?:yet\s+)?documented|under evaluation|n\/?a|nil|-+)$/i.test(t);
};

// ── 5. Pagination by measured height ──────────────────────────────────────
// Column widths of the Rajagiri sheet (percent of the page), the Word template's font and padding.
export const COLUMN_PCT = [15, 15, 13, 20, 13, 14, 10] as const;
const CONTENT_PX = 703;          // A4 portrait minus 12 mm margins, at 96 dpi
const CHAR_PX = 5.7;             // average Arial 8.5pt character
const LINE_PX = 18;              // line-height 1.6
const CELL_PAD_PX = 18;          // 8 px padding top and bottom + borders
/** Estimated printed height (px) of one row: the tallest cell decides. */
export function estimateRowHeight(cells: string[]): number {
  let max = 1;
  cells.forEach((text, i) => {
    const usable = Math.max(40, (COLUMN_PCT[i] ?? 10) / 100 * CONTENT_PX - 16);
    const perLine = Math.max(6, Math.floor(usable / CHAR_PX));
    const n = String(text || "").split(/\r?\n/).reduce((acc, l) => acc + Math.max(1, Math.ceil(l.length / perLine)), 0);
    if (n > max) max = n;
  });
  return max * LINE_PX + CELL_PAD_PX;
}
export const PAGE_ROW_BUDGET_PX = 820; // A4 content height minus the sheet header and the column header
/**
 * Packs rows onto pages by height (not "two per page"). A row taller than a page gets its own sheet and flows
 * over as many printed pages as it needs. Order is never changed.
 */
export function paginateRows<T>(rows: T[], cellsOf: (r: T) => string[], budget = PAGE_ROW_BUDGET_PX): T[][] {
  const pages: T[][] = [];
  let cur: T[] = [];
  let used = 0;
  for (const r of rows) {
    const h = estimateRowHeight(cellsOf(r));
    if (cur.length && used + h > budget) { pages.push(cur); cur = []; used = 0; }
    cur.push(r);
    used += h;
    if (h > budget) { pages.push(cur); cur = []; used = 0; }
  }
  if (cur.length) pages.push(cur);
  return pages.length ? pages : [[]];
}
// ── 6. Traceability of an AI suggestion (INFORMATION ONLY — nothing is ever auto-applied) ──
/**
 * Source text a suggestion may be compared with: the patient record as JSON, with everything that is only an ORDER
 * removed (treatments with status ordered/held, "Ordered:" lines).
 */
export function buildEvidenceText(item: unknown): string {
  const strip = (v: any): any => {
    if (Array.isArray(v)) return v
      .filter((x) => !(x && typeof x === "object" && /^(?:ordered|held)$/i.test(String((x as any).status || "")) && ((x as any).drugName || (x as any).dose)))
      .filter((x) => !(typeof x === "string" && /^\s*ordered\b/i.test(x)))
      .map(strip);
    if (v && typeof v === "object") { const o: any = {}; for (const k of Object.keys(v)) o[k] = strip(v[k]); return o; }
    return v;
  };
  try { return JSON.stringify(strip(item)).toLowerCase(); } catch { return ""; }
}
const NEGATION = /(?:\bno|\bnot|\bnil|\bnone|\bdenies|\bdenied|\bwithout|\babsent|\bnever|\bnon|\bnegative|n't)[\s:,-]*$/;
/**
 * "Found in the record" = the suggestion appears VERBATIM in the record (after whitespace / case normalisation), at
 * word boundaries (so 80/120 is not found in 120/80, "aspirin 300 mg" is not found in "aspirin 300 mg/day"), and is
 * not negated there when the suggestion itself is not ("chest pain" is not found in "no chest pain"). Anything else —
 * paraphrase, merged facts, a dose or value from a different item — is "not found in the record" and needs the
 * clinician's check. This is a hint for the reviewer, never an approval.
 */
export function isSupportedByEvidence(line: string, evidence: string | undefined): boolean {
  if (!evidence) return false;
  const norm2 = (s: string) => s.toLowerCase().replace(/\\[nrt]/g, " ").replace(/\s+/g, " ").trim();
  const core = norm2(String(line || "").replace(/^[✓□⚠\-•*\s]+/, "").replace(/\[[^\]]*\]/g, " "));
  if (core.length < 2) return false;
  const ev = norm2(evidence);
  const lineNegated = NEGATION.test(core.slice(0, 0)) || /^(?:no|not|nil|denies|without|absent|negative)\b/.test(core) || /\b(?:not|no|nil|without)\b/.test(core);
  let from = 0;
  for (;;) {
    const i = ev.indexOf(core, from);
    if (i < 0) return false;
    const before = ev[i - 1] || " ", after = ev[i + core.length] || " ";
    const okBefore = !/[a-z0-9./]/.test(before), okAfter = !/[a-z0-9./]/.test(after);
    const negatedThere = NEGATION.test(ev.slice(Math.max(0, i - 14), i));
    if (okBefore && okAfter && (lineNegated || !negatedThere)) return true;
    from = i + 1;
  }
}

// ── 7. Quick Paste Done column (pure, so the original defect can be tested) ──
/**
 * Done = OSH treatment + everything the card lists as done + names of investigations with a documented result.
 * The sources are merged INDEPENDENTLY: a non-empty card.done never hides completed investigations.
 * "Ordered: …" entries are returned separately — they are orders, not completed treatment.
 */
export function buildQuickPasteDone(input: { osh?: string[]; cardDone?: string[]; investigationNames?: string[] }): { done: string[]; orderedNotGiven: string[] } {
  const done: string[] = [];
  const orderedNotGiven: string[] = [];
  const osh = (input.osh || []).map(clean).filter(Boolean);
  if (osh.length) done.push(`OSH (before arrival): ${osh.join("; ")}`);
  (input.cardDone || []).forEach((d) => {
    const s = clean(d); if (!s) return;
    if (/^\s*ordered:/i.test(s)) orderedNotGiven.push(s.replace(/^\s*ordered:\s*/i, ""));
    else done.push(`✓ ${s}`);
  });
  const have = done.join(" ").toLowerCase();
  const names = uniq((input.investigationNames || []).map(clean).filter(Boolean)).filter((n) => !have.includes(`✓ ${n.toLowerCase()}`));
  if (names.length) done.push(`✓ Investigations with result: ${names.join(", ")}`);
  return { done, orderedNotGiven };
}