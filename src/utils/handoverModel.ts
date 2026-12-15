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
import type { ClinicalCase } from "../types.ts";

// ── helpers ────────────────────────────────────────────────────────────────
const clean = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9.]+/g, " ").trim();
const lines = (v: unknown): string[] =>
  String(v ?? "").split(/\r?\n|\s*•\s*|;\s+/).map((x) => x.trim().replace(/^[-–·*]+\s*/, "").trim()).filter(Boolean);
const uniq = (arr: string[]): string[] => {
  const seen = new Set<string>();
  return arr.filter((x) => { const k = norm(x); if (!k || seen.has(k)) return false; seen.add(k); return true; });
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

const lineTime = (s: string): string => { const m = s.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/); return m ? `${m[1].padStart(2, "0")}:${m[2]}` : ""; };

/** "a" arterial, "v" venous, "c" capillary, "" not stated. */

const lineSpecimen = (s: string): string => /\b(?:abg|arterial)\b/i.test(s) ? "a" : /\b(?:vbg|venous)\b/i.test(s) ? "v" : /\b(?:cbg|capillary)\b/i.test(s) ? "c" : "";

/**

 * Merges lines from several sources (dictated narrative first, then structured entries).

 * A line is dropped only when it adds nothing: its text repeats, or EVERY value in it was already shown for the

 * SAME time (or the repeat carries no time) and a compatible specimen. The same value at a different time

 * (pH 7.31 at 08:00, 12:00, 16:00) or from a different specimen (ABG vs VBG) is a different result and is kept.

 */

export function mergeFindingLines(all: string[]): string[] {

  const seenText = new Set<string>();

  const seenPairs: Array<{ pair: string; time: string; spec: string }> = [];

  const out: string[] = [];

  for (const raw of all) {

    const line = clean(raw);

    if (!line) continue;

    const key = norm(line);

    if (seenText.has(key)) continue;

    seenText.add(key);

    const pairs = valuePairs(line);

    const time = lineTime(line), spec = lineSpecimen(line);

    const covered = (p: string) => seenPairs.some((s) =>

      s.pair === p && (!spec || !s.spec || s.spec === spec) && (!time || s.time === time));

    if (pairs.length > 0 && pairs.every(covered)) continue;

    pairs.forEach((p) => seenPairs.push({ pair: p, time, spec }));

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
  const cr = c.consultantReview;
  if (cr && clean(cr.reviewText)) {
    // Full text — consultant advice is never shortened to fit a layout.
    done.push(`Consultant review${clean(cr.reviewedBy) ? ` (${clean(cr.reviewedBy)})` : ""}: ${clean(cr.reviewText).replace(/\s+/g, " ")}`);
  }

  // Investigations with a documented result, or a documented performed / resulted / reviewed status.
  const resulted = new Set<string>();
  (c.investigations || []).forEach((inv) => {
    const n = clean(inv.testName); if (!n) return;
    const st = readInvStatus((inv as any).status);
    if (investigationLine({ testName: n, result: inv.result })?.kind === "result" || st === "performed" || st === "resulted" || st === "reviewed") { doneInv.push(n); resulted.add(norm(n)); }
  });
  (c.investigationResults || []).forEach((r: any) => { const n = clean(r?.name); if (n && !isPlaceholderResult(r?.value)) { doneInv.push(n); resulted.add(norm(n)); } });

  // To be done: consults requested, investigations the plan names, planned disposition, plan text.
  (Array.isArray(d.consultsRequested) ? d.consultsRequested : []).map(clean).filter(Boolean).forEach((x: string) => toBeDone.push(`Consult requested: ${x}`));
  const pend = (Array.isArray(d.pendingInvestigations) ? d.pendingInvestigations : []).map(clean).filter(Boolean)
    .filter((n: string) => !resulted.has(norm(n)));
  if (pend.length) toBeDone.push(`Pending investigations (as documented): ${pend.join(", ")}`);
  // investigationsOrdered: routed by DOCUMENTED status and reconciled with the results; unknown status stays unknown.
  (c.investigationsOrdered || []).forEach((o) => {
    const n = clean(o?.name); if (!n) return;
    const st = readInvStatus(o.status);
    if (resulted.has(norm(n)) || st === "performed" || st === "resulted" || st === "reviewed") { doneInv.push(n); return; }
    toBeDone.push(`${n} — ${st ? STATUS_LABEL[st] : "listed, result not documented"}`);
  });
  const disp = dispositionLabel(c);
  if (disp) toBeDone.push(`Disposition planned: ${disp}`);
  lines(d.managementPlan).forEach((p) => toBeDone.push(p));

  const diffs: string[] = [];
  (c.differentials || []).forEach((x: any) => { const n = clean(x?.diagnosis); if (n) diffs.push(n); });
  lines(c.provisionalDifferentialDiagnoses).forEach((x) => diffs.push(x));

  return { done: uniq(done), toBeDone: uniq(toBeDone), listedUnknown: uniq(listedUnknown), doneInvestigationNames: uniq(doneInv), differentials: uniq(diffs), allergy: clean(c.sampleHistory?.allergies) };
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
// ── 6. Evidence gate for AI additions ─────────────────────────────────────
const GATE_STOP = new Set(["done", "given", "with", "from", "that", "this", "were", "was", "the", "and", "for", "not", "patient", "documented", "started", "completed", "pending", "await", "awaiting", "result", "results", "status"]);
/**
 * Source text a line may be checked against: the patient record as JSON, with everything that is only an ORDER removed
 * (treatments with status ordered/held, "Ordered:" lines), so an order can never be promoted to a given treatment.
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
/** True when the line can be traced to the evidence: every number present and at least 75% of its content words present. */
export function isSupportedByEvidence(line: string, evidence: string | undefined): boolean {
  if (!evidence) return false;
  const core = String(line || "").replace(/^[✓□⚠\-•*\s]+/, "").replace(/\[[^\]]*\]/g, " ").toLowerCase();
  const nums = core.match(/(?<![a-z0-9.])\d+(?:\.\d+)?/g) || [];
  if (nums.some((n) => !evidence.includes(n))) return false;
  const words = (core.match(/[a-z][a-z0-9]{2,}/g) || []).filter((w) => !GATE_STOP.has(w));
  if (words.length === 0) return false;
  const hit = words.filter((w) => evidence.includes(w)).length;
  return hit / words.length >= 0.75;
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