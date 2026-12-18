// ============================================================
// ErMate — Handover clinical model (14 Dec 2026, clinical-integrity audit; 16 Dec 2026 audit fixes R02/R05/R06/R08/R18)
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
const PLACEHOLDER_RESULT = /^(?:(?:pending|ordered|awaited|awaiting(?:\s+(?:results?|report))?|sent|planned|scheduled|requested|booked|sample\s*(?:collected|sent|drawn|rejected)|due|advised)(?:\s*(?:at|@|for|on|by)?\s*(?:(?:[01]?\d|2[0-3])[:.][0-5]\d\s*(?:[ap]\.?m\.?|hrs?|hours)?|(?:1[0-2]|0?[1-9])\s*[ap]\.?m\.?|(?:[01]?\d|2[0-3])\s*(?:hrs?|hours)))?|repeat\b.*|to\s*be\b.*|to\s*do|requisition.*|result\s+unavailable|results?\s+not\s+(?:available|ready|back|yet)|unavailable|no\s+report(?:\s+yet)?|report\s+(?:not\s+(?:available|ready|yet)|unavailable|pending|awaited)|not\s*(?:done|performed|available|documented|obtained|recorded|yet).*|cancelled|canceled|declined|refused|n\/?a|nil|-+|—+)$/i;
// B.5: "<test> sent/ordered/planned/scheduled/booked at <time>" with no documented result value is NOT a result.
const SENT_OR_ORDERED_AT_TIME_PLACEHOLDER = /^(?:[a-z][a-z0-9\s\-/()]{0,60}?\s+)?(?:sent|ordered|planned|scheduled|requested|booked|awaited|pending|due|advised|sample\s*(?:collected|sent|drawn))\s*(?:at|@|for|on|by)\s*(?:(?:[01]?\d|2[0-3])[:.][0-5]\d\s*(?:[ap]\.?m\.?|hrs?|hours)?|(?:1[0-2]|0?[1-9])\s*[ap]\.?m\.?|(?:[01]?\d|2[0-3])\s*(?:hrs?|hours))[.\s]*$/i;
export const isPlaceholderResult = (r: unknown): boolean => {
  const t = clean(r);
  if (!t) return true;
  if (PLACEHOLDER_RESULT.test(t)) return true;
  if (SENT_OR_ORDERED_AT_TIME_PLACEHOLDER.test(t) && !/\d+(?:\.\d+)?\s*(?:mg|mmol|ng|pg|u\/l|iu|g\/dl|%|meq|k\/ul)/i.test(t)) {
    return true;
  }
  return false;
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
// 16 Dec 2026 (HOV-R02): a comparator belongs to its number — "<0.04" and ">0.04" are different tokens.
const clinicalTokens = (s: string): Set<string> =>
  new Set(((String(s).normalize("NFC").toLowerCase().match(/(?:[<>≤≥]=?\s*)?[+-]?\d+(?:[.,:/]\d+)*%?|[a-z][a-z0-9]*(?:\/[a-z0-9]+)?/g) || []).map((t) => t.replace(/\s+/g, ""))));
const isSubset = (a: Set<string>, b: Set<string>) => { for (const x of a) if (!b.has(x)) return false; return true; };
/** Words that change the meaning of a finding. If the longer line has one the shorter line lacks, they are DIFFERENT findings.
 *  (Blood-gas specimen words are not here: "pH: 7.31" is still the structured echo of "VBG: pH 7.31 …".) */
const QUALIFIER = /^(?:no|not|non|nil|none|without|negative|neg|absent|never|denies|denied|hemolysed|haemolysed|hemolyzed|clotted|repeat|repeated|post|pre|after|before|prior|previous|old|outside|osh|referring|urine|csf|pleural|ascitic|corrected|uncorrected|fasting|random|rising|falling|trend|delta|query|suspected|likely|possible|ruled|r\/o|equivocal|borderline|critical)$/;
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
    // Dropped only as a pure echo: every token is inside ONE earlier line AND that earlier line adds no qualifier
    // (negation, specimen, haemolysis, repeat/serial, outside-hospital …). When uncertain, KEEP.
    if (hasValue && kept.some((k) => isSubset(tokens, k.tokens) && ![...k.tokens].some((x) => !tokens.has(x) && QUALIFIER.test(x)))) continue;
    kept.push({ tokens });
    out.push(line);
  }
  return out;
}

// ── 1b. Typed Investigation Events (A2 / R02 / R03) ────────────────────────
export interface InvestigationEvent {
  eventId: string;
  source: "investigations" | "investigationResults" | "investigationsOrdered";
  kind: "result" | "order" | "listed";
  name: string;
  value?: string;
  unit?: string;
  referenceRange?: string;
  flag?: string;
  isAbnormal?: boolean;
  status?: InvStatus | null;
  timestamp?: string;
  sortMinutes: number;
  text: string;
}

function parseClockMinutes(ts?: string): number {
  const s = clean(ts);
  if (!s) return 9999;
  const iso = Date.parse(s);
  if (!Number.isNaN(iso) && /T|\d{4}-\d{2}-\d{2}/.test(s)) {
    const d = new Date(iso);
    return d.getHours() * 60 + d.getMinutes();
  }
  const m = /\b([01]?\d|2[0-3]):([0-5]\d)(?:\s*([AP])\.?M\.?)?\b/i.exec(s);
  if (!m) return 9999;
  let hh = parseInt(m[1], 10);
  const mm = parseInt(m[2], 10);
  const ap = (m[3] || "").toUpperCase();
  if (ap === "P" && hh < 12) hh += 12;
  if (ap === "A" && hh === 12) hh = 0;
  return hh * 60 + mm;
}

/**
 * Processes structured investigation sources into typed InvestigationEvent records at the model boundary.
 * Never reclassifies structured results/orders via string heuristics; preserves comparators (<0.04 vs >0.04),
 * distinct serial timestamps, untimed vs timed equal values, and repeat orders alongside earlier results.
 */
export function buildCanonicalInvestigations(input: {
  investigations?: ClinicalCase["investigations"];
  investigationResults?: ClinicalCase["investigationResults"];
  investigationsOrdered?: ClinicalCase["investigationsOrdered"];
}): {
  events: InvestigationEvent[];
  resultLines: string[];
  listedLines: string[];
  pendingOrders: string[];
  doneNames: string[];
  alerts: string[];
} {
  const events: InvestigationEvent[] = [];
  const seenKeys = new Set<string>();
  const pushEvent = (ev: InvestigationEvent, explicitId?: string) => {
    // Exact event identity preserves comparator (< / >), exact value, exact timestamp (timed != untimed),
    // distinct flag/abnormal/referenceRange, explicit record ID, and kind.
    const dedupKey = [
      clean(explicitId),
      ev.kind,
      ev.name.toLowerCase().replace(/\s+/g, " ").trim(),
      clean(ev.value).toLowerCase().replace(/\s+/g, ""),
      clean(ev.unit).toLowerCase().replace(/\s+/g, ""),
      clean(ev.flag).toLowerCase(),
      ev.isAbnormal ? "abn" : "norm",
      clean(ev.referenceRange).toLowerCase().replace(/\s+/g, ""),
      clean(ev.status).toLowerCase(),
      clean(ev.timestamp).toLowerCase().replace(/\s+/g, ""),
    ].join("|");
    if (seenKeys.has(dedupKey)) return;
    seenKeys.add(dedupKey);
    events.push(ev);
  };

  (input.investigations || []).forEach((inv: any, idx: number) => {
    const name = clean(inv?.testName ?? inv?.name);
    if (!name) return;
    const rawRes = clean(inv?.result);
    const st = readInvStatus(inv?.status) || (isPlaceholderResult(rawRes) ? readInvStatus(rawRes) : null);
    const ts = clean(inv?.resultTime) || clean(inv?.orderTime);
    const line = investigationLine({
      testName: name,
      result: rawRes,
      status: inv?.status,
      orderTime: inv?.orderTime,
      resultTime: inv?.resultTime,
      isAbnormal: inv?.isAbnormal,
    });
    if (!line) return;
    const isOrder = line.kind === "listed" && (st === "ordered" || st === "sent" || st === "collected" || st === "pending");
    const explicitId = clean(inv?.id);
    pushEvent({
      eventId: explicitId || `inv-${idx}`,
      source: "investigations",
      kind: line.kind === "result" ? "result" : isOrder ? "order" : "listed",
      name,
      value: line.kind === "result" ? rawRes : undefined,
      isAbnormal: !!inv?.isAbnormal,
      status: st,
      timestamp: ts || undefined,
      sortMinutes: parseClockMinutes(ts || rawRes),
      text: `${line.text}${inv?.isAbnormal && line.kind === "result" && !line.text.includes("⚠") ? " ⚠" : ""}`,
    }, explicitId);
  });

  (input.investigationResults || []).forEach((sr: any, idx: number) => {
    const name = clean(sr?.name);
    if (!name) return;
    const formatted = formatStructuredInvestigationResult(sr);
    const ts = clean(sr?.timestamp);
    const explicitId = clean(sr?.id);
    if (formatted) {
      const isAbn = !!sr?.isAbnormal || (!!clean(sr?.flag) && clean(sr?.flag).toUpperCase() !== "NORMAL");
      pushEvent({
        eventId: explicitId || `invres-${idx}`,
        source: "investigationResults",
        kind: "result",
        name,
        value: clean(sr?.value),
        unit: clean(sr?.unit) || undefined,
        referenceRange: clean(sr?.referenceRange) || undefined,
        flag: clean(sr?.flag) || undefined,
        isAbnormal: isAbn,
        status: "resulted",
        timestamp: ts || undefined,
        sortMinutes: parseClockMinutes(ts || formatted),
        text: `${formatted}${isAbn && !formatted.includes("⚠") ? " ⚠" : ""}`,
      }, explicitId);
    } else {
      const st = readInvStatus(sr?.status) || readInvStatus(sr?.value);
      const line = investigationLine({ name, status: sr?.status || sr?.value, resultTime: ts });
      if (line) {
        const isOrder = st === "ordered" || st === "sent" || st === "collected" || st === "pending";
        pushEvent({
          eventId: explicitId || `invres-${idx}`,
          source: "investigationResults",
          kind: isOrder ? "order" : "listed",
          name,
          status: st,
          timestamp: ts || undefined,
          sortMinutes: parseClockMinutes(ts),
          text: line.text,
        }, explicitId);
      }
    }
  });

  (input.investigationsOrdered || []).forEach((ord: any, idx: number) => {
    const name = clean(ord?.name);
    if (!name) return;
    const st = readInvStatus(ord?.status);
    const ts = clean(ord?.orderedAt);
    const line = investigationLine({ name, status: ord?.status, orderTime: ts });
    if (!line) return;
    const isOrder = st === "ordered" || st === "sent" || st === "collected" || st === "pending";
    const explicitId = clean(ord?.id);
    pushEvent({
      eventId: explicitId || `invord-${idx}`,
      source: "investigationsOrdered",
      kind: isOrder ? "order" : "listed",
      name,
      status: st,
      timestamp: ts || undefined,
      sortMinutes: parseClockMinutes(ts),
      text: line.text,
    }, explicitId);
  });

  events.sort((a, b) => a.sortMinutes - b.sortMinutes);

  const resultLines: string[] = [];
  const listedLines: string[] = [];
  const pendingOrders: string[] = [];
  const doneNames: string[] = [];
  const alerts: string[] = [];

  for (const ev of events) {
    if (ev.kind === "result") {
      resultLines.push(ev.text);
      if (!doneNames.some((n) => n.toLowerCase() === ev.name.toLowerCase())) doneNames.push(ev.name);
      if (ev.isAbnormal) alerts.push(ev.text.replace(/\s*⚠\s*$/, ""));
    } else if (ev.kind === "order") {
      listedLines.push(ev.text);
      pendingOrders.push(ev.text);
    } else {
      listedLines.push(ev.text);
    }
  }

  return { events, resultLines, listedLines, pendingOrders, doneNames, alerts };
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

  // Procedure NOTES are records of a procedure that was performed — preserve full site/time/operator/outcome/complications/follow-up.
  (c.procedureNotes || []).forEach((p: any) => {
    const n = clean(p?.procedureName);
    if (!n) return;
    // The actual ProcedureNote contract stores these fields in metadata;
    // keep legacy flat aliases for imported notes. Never invent a time/operator.
    const meta = p?.metadata || {};
    const fields = p?.data?.fields || {};
    const site = clean(p?.site || p?.anatomicalSite) || [clean(fields.side), clean(fields.site)].filter(Boolean).join(" ");
    const date = clean(meta.date || p?.date);
    const time = clean(meta.time || p?.performedAt || p?.time || p?.timestamp);
    const performer = clean(meta.performedBy || p?.performedBy || p?.performer || p?.operator);
    const complications = clean(meta.complications || p?.complications);
    const complicationDetails = clean(meta.complicationDetails || p?.complicationDetails);
    const details = [
      site && `site: ${site}`,
      date && `date: ${date}`,
      time && `time: ${time}`,
      performer && `by: ${performer}`,
      clean(p?.outcome || p?.findings || p?.result) && `outcome: ${clean(p?.outcome || p?.findings || p?.result)}`,
      complications && `complications: ${complications.replace(/_/g, " ")}`,
      complicationDetails && `complication details: ${complicationDetails}`,
      clean(p?.followUp || p?.postProcedurePlan || fields.plan) && `follow-up: ${clean(p?.followUp || p?.postProcedurePlan || fields.plan)}`,
    ].filter(Boolean);
    done.push(details.length ? `Procedure: ${n} (${details.join("; ")})` : `Procedure: ${n}`);
  });
  // Free-text "procedure details" and infusions carry no completion / start flag: listed, never Done (Rule 8).
  lines(c.otherProcedures).forEach((p) => listedUnknown.push(`Procedure noted: ${p}`));
  (c.infusions || []).forEach((i: any) => {
    const fluid = clean(i?.fluidName || i?.drugName);
    const dose = clean(i?.dose);
    const dilution = clean(i?.dilution);
    const rate = clean(i?.rate);
    const documentedStatus = clean(i?.status);
    const status = documentedStatus.toLowerCase();
    const startTime = clean(i?.startTime || i?.startedAt);
    const stopTime = clean(i?.stopTime || i?.stoppedAt);
    const tx = [
      fluid,
      dose,
      dilution && `in ${dilution}`,
      rate && `@ ${rate}`,
      startTime && `start ${startTime}`,
      stopTime && `stop ${stopTime}`,
    ].filter(Boolean).join(" ");
    if (!tx) return;
    if (/^(?:running|started|active|infusing|given)$/.test(status)) {
      done.push(`Infusion (${status}): ${tx}`);
    } else if (/^(?:stopped|held|discontinued|paused|cancelled|canceled)$/.test(status)) {
      listedUnknown.push(`Infusion (${status}): ${tx}`);
    } else {
      listedUnknown.push(documentedStatus ? `Infusion listed (status: ${documentedStatus}): ${tx}` : `Infusion listed: ${tx}`);
    }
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

  // To be done: consults requested, investigations the plan names, planned disposition, plan text, follow-up advice.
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
  if (clean(d.followUpAdvice)) toBeDone.push(`Follow-up advice: ${clean(d.followUpAdvice)}`);

  const diffs: string[] = [];
  (c.differentials || []).forEach((x: any) => { const n = clean(x?.diagnosis); if (n) diffs.push(n); });
  lines(c.provisionalDifferentialDiagnoses).forEach((x) => diffs.push(x));

  return { done: uniq(done), toBeDone: uniq(toBeDone), listedUnknown: uniq(listedUnknown), doneInvestigationNames: uniq(doneInv), differentials: uniq(diffs), allergy: clean(c.sampleHistory?.allergies) };
}

/** Formats full SAMPLE history (PMH, home medications, last meal, events, symptoms, surgical/family/social history, explicit allergy). */
export function formatSampleHistoryForHandover(c: Partial<ClinicalCase>): {
  pastHistory: string;
  homeMedications: string;
  lastMeal: string;
  events: string;
  symptoms: string;
  allergy: string;
  allergyStatus: "positive" | "explicit_nka" | "undocumented";
  combinedText: string;
} {
  const sh: any = c?.sampleHistory || {};
  const pastHistory = clean(sh.pastHistory);
  const homeMedsRaw = sh.medications;
  const homeMedications = Array.isArray(homeMedsRaw)
    ? homeMedsRaw.map((m: any) => typeof m === "string" ? clean(m) : [clean(m?.drugName), clean(m?.dose), clean(m?.frequency)].filter(Boolean).join(" ")).filter(Boolean).join("; ")
    : clean(homeMedsRaw);
  const lastMeal = clean(sh.lastMeal);
  const events = clean(sh.events);
  const symptoms = clean(sh.signsSymptoms || sh.symptoms);
  const surgical = clean(sh.surgicalHistory);
  const family = clean(sh.familyHistory);
  const social = clean(sh.socialHistory);
  const allergy = clean(sh.allergies);
  const allergyStatus: "positive" | "explicit_nka" | "undocumented" = !allergy
    ? "undocumented"
    : /^(?:nka|nkda|no\s+known(?:\s+drug)?\s+allerg(?:y|ies)|nil\s*known|none\s+known|no\s+(?:drug\s+)?allerg(?:y|ies)|nil)$/i.test(allergy)
      ? "explicit_nka"
      : "positive";
  const parts = [
    pastHistory,
    surgical && `Surgical Hx: ${surgical}`,
    homeMedications && `Home meds: ${homeMedications}`,
    lastMeal && `Last meal: ${lastMeal}`,
    symptoms && `Symptoms (SAMPLE S): ${symptoms}`,
    events && `Events (SAMPLE E): ${events}`,
    family && `Family Hx: ${family}`,
    social && `Social Hx: ${social}`,
    allergy && `Allergy: ${allergy}`,
  ].filter(Boolean);
  return { pastHistory, homeMedications, lastMeal, events, symptoms, allergy, allergyStatus, combinedText: parts.join("\n") };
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
    // 16 Dec 2026 (HOV-R08): a "Normal" status NEVER hides abnormal free text OR structured survey findings. Both are shown and the conflict is flagged.
    let kept = segs.filter((x) => !isNormalWording(x) && !isVitalSegment(x));
    const hasAbnormalSurveyDetail = Boolean(detail) && !(k === "airway" && /^c spine:\s*immobilised$/i.test(detail));
    const conflict = status === "Normal" && (kept.length > 0 || hasAbnormalSurveyDetail);
    if (abnormal && kept.length === 0 && txt) kept = [txt];
    const body = [kept.join(", "), detail ? `(${detail})` : ""].filter(Boolean).join(" ");
    if (!body && !abnormal) return "";
    if (conflict) return `${letters[i]} — ${names[k]}: ${body} [⚠ status marked Normal but abnormal finding documented — verify]`;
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
/** A negation word in the few words before a match ("no evidence of chest pain", "ruled out MI", "not given"). */
const NEGATED_BEFORE = /(?:\b(?:no|not|nil|none|denies|denied|without|absent|never|non|negative|free\s+of|ruled\s+out|r\/o|unlikely|excluded)\b|n't)[^.;\n"{}\[\]]{0,35}$/;
/** Postposed negation after a match ("chest pain denied", "fever absent", "dyspnoea ruled out", "troponin negative"). */
const NEGATED_AFTER = /^[^.;\n"{}\[\]]{0,35}\b(?:denied|denies|absent|negative|neg|ruled\s+out|r\/o|not\s+(?:present|seen|noted|found|given|administered|started|done|performed|detected|identified)|withheld|with-held|held|cancelled|canceled|omitted|refused|declined|unlikely|excluded)\b/;
/** Uncertainty qualifiers near a match ("possible PE", "chest pain?"). */
const UNCERTAIN_BEFORE = /(?:\b(?:possible|possibly|probable|probably|suspected|suspect|query|queried|maybe|rule\s+out|r\/o|unlikely|differential|ddx|consider|if\s+needed)\b)[^.;\n"{}\[\]]{0,25}$/;
const UNCERTAIN_AFTER = /^(?:\s*\?|[^.;\n"{}\[\]]{0,20}\b(?:possible|possibly|suspected|unlikely|rule\s+out|r\/o|query)\b)/;
const TIME_RE = /\b(?:[01]?\d|2[0-3]):[0-5]\d\b/g;
/**
 * "Text match" = the suggestion's words appear VERBATIM in the record (after whitespace / case normalisation), at word
 * boundaries (80/120 is not found in 120/80), NOT negated before OR after ("chest pain" is not found in "no evidence of chest
 * pain" OR "chest pain denied"), NOT qualified as uncertain when asserted as fact, and every TIME the suggestion carries
 * appears next to that match ("[14:00] Drug A given" is not found when the record says 08:00).
 * This is a text-match hint for the reviewer, never clinical verification — the UI must advise verifying context.
 */
export function isSupportedByEvidence(line: string, evidence: string | undefined): boolean {
  if (!evidence) return false;
  const norm2 = (s: string) => s.toLowerCase().replace(/\\[nrt]/g, " ").replace(/\s+/g, " ").trim();
  const raw = norm2(String(line || "").replace(/^[✓□⚠\-•*\s]+/, ""));
  const times = raw.match(TIME_RE) || [];
  const core = norm2(raw.replace(/\[[^\]]*\]/g, " ").replace(/^(?:at|@)\s*\d{1,2}[:.]\d{2}\s*/, ""));
  if (core.length < 2) return false;
  const ev = norm2(evidence);
  const lineNegated = /^(?:no|not|nil|denies|denied|without|absent|negative)\b/.test(core) || /\b(?:not|no|nil|without|denied|absent|negative|ruled\s+out)\b/.test(core);
  const lineUncertain = /\b(?:possible|possibly|probable|suspected|query|rule\s+out|r\/o|unlikely|differential)\b|\?/.test(core);
  let from = 0;
  for (;;) {
    const i = ev.indexOf(core, from);
    if (i < 0) return false;
    from = i + 1;
    const before = ev[i - 1] || " ", after = ev[i + core.length] || " ";
    if (/[a-z0-9./]/.test(before) || /[a-z0-9./]/.test(after)) continue;
    const beforeSlice = ev.slice(Math.max(0, i - 55), i);
    const afterSlice = ev.slice(i + core.length, i + core.length + 55);
    const negatedThere = NEGATION.test(ev.slice(Math.max(0, i - 14), i)) || NEGATED_BEFORE.test(beforeSlice) || NEGATED_AFTER.test(afterSlice);
    if (negatedThere && !lineNegated) continue;
    const uncertainThere = UNCERTAIN_BEFORE.test(beforeSlice) || UNCERTAIN_AFTER.test(afterSlice);
    if (uncertainThere && !lineUncertain) continue;
    if (times.length) {
      const win = ev.slice(Math.max(0, i - 160), i + core.length + 160);
      if (!times.every((t) => new RegExp(`(?<![0-9])${t.replace(/^0/, "0?")}(?![0-9])`).test(win))) continue;
    }
    return true;
  }
}

// ── 7. Quick Paste Done column (pure, so the original defect can be tested) ──
/**
 * Done = OSH treatment + everything the card lists as done + names of investigations with a documented result.
 * The sources are merged INDEPENDENTLY: a non-empty card.done never hides completed investigations.
 * "Ordered: …" entries are returned separately — they are orders, not completed treatment.
 * Contradictory medication/action statements (e.g. "Heparin given" paired with "Heparin withheld") are
 * NEVER shown with a checkmark and are surfaced as contradictory for clinician verification.
 */
/** Card "done" wording that is NOT a completed action (16 Dec 2026, HOV-R06). */
const NOT_COMPLETED = /\b(?:withheld|with-held|held|on\s+hold|hold|not\s+(?:given|administered|done|started|performed|completed)|never\s+(?:given|administered|done|started)|omitted|cancel(?:l)?ed|refused|declined|deferred|contraindicated|stopped|discontinued|if\s+(?:needed|required|indicated)|prn|sos)\b/i;
const STILL_TO_DO = /\b(?:ordered|prescribed|to\s+be\s+(?:given|done|sent|started)|planned|plan\s+to|pending|awaiting|awaited|due|scheduled|advised)\b/i;
const POSITIVE_COMPLETION_RE = /\b(?:given|administered|completed|done|infused|started|transfused|nebuli[sz]ed|performed|inserted|intubated|sutured|applied|dressed|pushed|bolus(?:ed)?|loaded|irrigated|catheteri[sz]ed|splinted|reduced|drained|tapped|removed|checked|reviewed|counsel(?:l)?ed|secured|achieved|received)\b/i;
const DRUG_STOP_WORDS = new Set(["inj", "injection", "tab", "tablet", "cap", "capsule", "syr", "syrup", "iv", "im", "sc", "po", "sl", "stat", "od", "bd", "tds", "qid", "given", "administered", "started", "done", "completed", "withheld", "held", "hold", "not", "never", "cancelled", "canceled", "stopped", "discontinued", "omitted", "refused", "declined", "ordered", "pending", "dose", "doses", "repeat", "mg", "mcg", "gm", "g", "ml", "l", "u", "units", "unit", "drug", "drugs", "med", "meds", "medication", "medications", "medicine", "medicines", "treatment", "therapy", "patient", "due", "for", "with", "from", "the", "and", "or", "on", "in", "to", "of", "at", "by", "as", "is", "was", "were", "per", "via", "into", "over", "if", "needed", "required", "indicated", "prn", "sos", "avoid", "deferred", "allergy", "bleeding", "active"]);
const extractSubjectTokens = (s: string): string[] =>
  (clean(s).toLowerCase().match(/[a-z0-9]+/g) || []).filter((w) => !/^\d+$/.test(w) && !DRUG_STOP_WORDS.has(w));

export function buildQuickPasteDone(input: { osh?: string[]; cardDone?: string[]; investigationNames?: string[]; contextText?: string }): {
  done: string[];
  orderedNotGiven: string[];
  notCompleted: string[];
  unconfirmed: string[];
  contradictory: string[];
} {
  const done: string[] = [];
  const orderedNotGiven: string[] = [];
  const notCompleted: string[] = [];
  const unconfirmed: string[] = [];
  const contradictory: string[] = [];
  const posCandidates: string[] = [];

  // OSH items: withhold/not-given/cancelled items are NEVER shown as completed prior treatment
  const oshCompleted: string[] = [];
  (input.osh || []).map(clean).filter(Boolean).forEach((o) => {
    if (NOT_COMPLETED.test(o)) {
      notCompleted.push(`OSH: ${o}`);
    } else if (STILL_TO_DO.test(o)) {
      orderedNotGiven.push(`OSH: ${o}`);
    } else {
      oshCompleted.push(o);
    }
  });
  if (oshCompleted.length) done.push(`OSH (before arrival): ${oshCompleted.join("; ")}`);

  (input.cardDone || []).forEach((d) => {
    const s = clean(d); if (!s) return;
    // CRITICAL (A5 / R06): Check NOT_COMPLETED BEFORE "Ordered:" prefix so "Ordered: Drug E withheld"
    // is never placed in done OR orderedNotGiven.
    if (NOT_COMPLETED.test(s)) {
      notCompleted.push(s.replace(/^\s*ordered:\s*/i, ""));
    } else if (/^\s*ordered:/i.test(s)) {
      orderedNotGiven.push(s.replace(/^\s*ordered:\s*/i, ""));
    } else if (STILL_TO_DO.test(s)) {
      orderedNotGiven.push(s);
    } else if (POSITIVE_COMPLETION_RE.test(s)) {
      posCandidates.push(s);
    } else {
      // Bare medication / unverified action (e.g. "Drug D 5mg") has NO positive completion evidence
      unconfirmed.push(s);
    }
  });

  // Collect negated drug/subject tokens from notCompleted items and optional raw contextText
  const negatedSubjects = new Set<string>();
  notCompleted.forEach((nc) => extractSubjectTokens(nc).forEach((t) => negatedSubjects.add(t)));
  const ctx = clean(input.contextText);
  if (ctx) {
    for (const seg of ctx.split(/\r?\n|\.\s+/)) {
      if (NOT_COMPLETED.test(seg)) {
        extractSubjectTokens(seg).forEach((t) => negatedSubjects.add(t));
      }
    }
  }

  for (const s of posCandidates) {
    const tokens = extractSubjectTokens(s);
    const hasConflict = tokens.some((tok) => negatedSubjects.has(tok));
    if (hasConflict) {
      contradictory.push(s);
    } else {
      done.push(`✓ ${s}`);
    }
  }

  const have = done.join(" ").toLowerCase();
  const names = uniq((input.investigationNames || []).map(clean).filter(Boolean)).filter((n) => !have.includes(`✓ ${n.toLowerCase()}`));
  if (names.length) done.push(`✓ Investigations with result: ${names.join(", ")}`);
  // Shown WITHOUT a checkmark and never as a task: what the card documents as held / not given / cancelled / unconfirmed.
  if (notCompleted.length) done.push(`• Not given / held / cancelled (as documented): ${notCompleted.join("; ")}`);
  if (unconfirmed.length) done.push(`• Listed — administration/completion not confirmed: ${unconfirmed.join("; ")}`);
  if (contradictory.length) done.push(`⚠ Conflicting documentation — verify before acting: ${contradictory.join("; ")}`);
  return { done, orderedNotGiven, notCompleted, unconfirmed, contradictory };
}

// ── 8. Medication administration status (16 Dec 2026, HOV-R05 / A4) ──────────
export type MedStatus = "given" | "ordered" | "held" | "cancelled" | "not_given" | "contradictory" | "unknown";
export interface MedLine { text: string; status: MedStatus; ipsgChecked: boolean; evidence: string }
export interface MedBuckets { given: string[]; ordered: string[]; held: string[]; cancelled: string[]; notGiven: string[]; contradictory: string[]; unknown: string[]; lines: MedLine[] }
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const normDrugKey = (s: string) => clean(s).toLowerCase().replace(/^(?:inj(?:ection)?\.?|tab(?:let)?\.?|cap(?:sule)?\.?|syr(?:up)?\.?)\s+/, "").trim();
const NEG_INSTR_RE = /\b(?:hold|held|with-?held|on\s+hold|avoid|cancel(?:l)?ed|discontinue[d]?|stop(?:ped)?|not\s+(?:given|administered|done)|never\s+(?:given|administered|started|taken)|omitted|refused|declined|deferred)\b/i;
const NEG_TIME_RE = /\b(?:not\s*given|never\s*given|hold|held|with-?held|cancel(?:l)?ed|refused|omitted|declined)\b/i;
const FUTURE_INSTR_RE = /\b(?:to\s+be\s+(?:given|administered|started)|scheduled\s+(?:for|at)|due\s+(?:at|for)|plan\s+to\s+give)\b/i;
const PRN_INSTR_RE = /\b(?:if\s+(?:needed|required|indicated)|prn|sos)\b/i;

function extractNumericDose(s: string): { amount: number; unit: string; raw: string } | null {
  const m = /\b(\d+(?:\.\d+)?)\s*(mg|mcg|µg|ug|gm|g|ml|l|units?|iu|u)\b/i.exec(clean(s));
  if (!m) return null;
  let u = m[2].toLowerCase();
  if (u === "u" || u === "unit") u = "units";
  if (u === "gm") u = "g";
  if (u === "µg" || u === "ug") u = "mcg";
  return { amount: parseFloat(m[1]), unit: u, raw: `${m[1]} ${m[2]}` };
}

function normalizeDoseUnit(rawUnit: string): { family: "mass" | "vol" | "other"; scale: number; unit: string } {
  let u = rawUnit.toLowerCase();
  if (u === "u" || u === "unit") u = "units";
  if (u === "gm") u = "g";
  if (u === "µg" || u === "ug") u = "mcg";
  if (u === "g") return { family: "mass", scale: 1000, unit: "mg" };
  if (u === "mg") return { family: "mass", scale: 1, unit: "mg" };
  if (u === "mcg") return { family: "mass", scale: 0.001, unit: "mg" };
  if (u === "l") return { family: "vol", scale: 1000, unit: "ml" };
  if (u === "ml") return { family: "vol", scale: 1, unit: "ml" };
  return { family: "other", scale: 1, unit: u };
}

function dosesMatch(a: { amount: number; unit: string }, b: { amount: number; unit: string }): boolean {
  const na = normalizeDoseUnit(a.unit);
  const nb = normalizeDoseUnit(b.unit);
  if (na.family !== nb.family) return false;
  if (na.family === "other" && na.unit !== nb.unit) return false;
  return Math.abs(a.amount * na.scale - b.amount * nb.scale) <= 1e-6;
}

function buildDoseKey(doseStr: string, drugStr: string): string {
  const parsed = extractNumericDose(`${doseStr} ${drugStr}`);
  if (parsed) {
    const nu = normalizeDoseUnit(parsed.unit);
    const val = Number((parsed.amount * nu.scale).toPrecision(10));
    return `${nu.family}:${nu.unit}:${val}`;
  }
  const raw = clean(doseStr).toLowerCase().replace(/\s+/g, "");
  return raw ? `raw:${raw}` : "";
}

function normalizeRoute(s: string): string {
  const t = clean(s).toLowerCase().replace(/\./g, "").replace(/\s+/g, " ");
  if (!t) return "";
  if (/^(?:iv|intravenous)$/.test(t)) return "iv";
  if (/^(?:po|oral|orally|per oral|by mouth)$/.test(t)) return "po";
  if (/^(?:im|intramuscular)$/.test(t)) return "im";
  if (/^(?:sc|sq|subcut|subcutaneous)$/.test(t)) return "sc";
  if (/^(?:sl|sublingual)$/.test(t)) return "sl";
  if (/^(?:pr|rectal|per rectum)$/.test(t)) return "pr";
  if (/^(?:inh|inhaled|inhalation|neb|nebulized|nebulised|nebulization|nebulisation)$/.test(t)) return "inh";
  if (/^(?:io|intraosseous)$/.test(t)) return "io";
  if (/^(?:et|endotracheal)$/.test(t)) return "et";
  if (/^(?:topical|local)$/.test(t)) return "topical";
  return t;
}

function extractRouteFromText(s: string): string {
  const t = clean(s).toLowerCase().replace(/\./g, "");
  if (!t) return "";
  const m = /\b(intravenous|iv|per oral|by mouth|orally|oral|po|intramuscular|im|subcutaneous|subcut|sc|sq|sublingual|sl|per rectum|rectal|pr|nebulised|nebulized|nebulisation|nebulization|inhalation|inhaled|inh|neb|intraosseous|io|endotracheal|et|topical)\b/i.exec(t);
  return m ? normalizeRoute(m[1]) : "";
}

export function classifyMedications(
  treatments: Array<{ drugName?: string; dose?: string; route?: string; instruction?: string; timeGiven?: string; ipsgVerified?: boolean; status?: string }> | null | undefined,
  notes?: Array<{ content?: string }> | null,
): MedBuckets {
  const out: MedBuckets = { given: [], ordered: [], held: [], cancelled: [], notGiven: [], contradictory: [], unknown: [], lines: [] };
  const list = (treatments || []).filter((t) => clean(t?.drugName));
  const noteText = (notes || []).map((n) => clean(n?.content)).join("\n").toLowerCase();
  const countByDrug = new Map<string, number>();
  list.forEach((t) => { const k = clean(t.drugName).toLowerCase(); countByDrug.set(k, (countByDrug.get(k) || 0) + 1); });

  const draft = list.map((t) => {
    const drug = clean(t.drugName);
    const dose = clean(t.dose), route = clean(t.route), instr = clean(t.instruction), freq = clean((t as any).frequency), tg = clean(t.timeGiven);
    const st = clean(t.status).toLowerCase();
    const desc = [drug, dose, route && `(${route})`, freq, instr && `— ${instr}`].filter(Boolean).join(" ");
    const isClock = /\b(?:[01]?\d|2[0-3]):[0-5]\d(?:\s*[ap]m)?\b/i.test(tg) && !NEG_TIME_RE.test(tg);

    const hasPosStatus = /^(?:given|administered|completed|done)$/.test(st);
    const hasOrderedStatus = /^(?:ordered|pending|due|stat|to be given|prescribed|scheduled)$/.test(st);
    const hasNegStatus = /^(?:held|withheld|hold|on hold|cancelled|canceled|discontinued|stopped|not given|not_given|never given|omitted|refused|declined)$/.test(st);
    const hasNegInstr = NEG_INSTR_RE.test(instr);
    const hasFutureInstr = FUTURE_INSTR_RE.test(instr);
    const hasPrnInstr = PRN_INSTR_RE.test(instr) || PRN_INSTR_RE.test(freq);
    const hasNegTime = NEG_TIME_RE.test(tg);

    const d = escRe(drug.toLowerCase());
    const dCore = escRe(normDrugKey(drug));
    const negPattern = dCore && dCore !== d ? `(?:\\b${d}\\b|\\b${dCore}\\b)` : `\\b${d}\\b`;
    const noteNegated = noteText
      ? new RegExp(`(?:not\\s+given|never\\s+given|with-?held|held|hold|avoid|cancel(?:l)?ed|omitted|refused|to\\s+be\\s+given)[^.;\\n]{0,40}${negPattern}|${negPattern}[^.;\\n]{0,40}(?:not\\s+given|never\\s+given|with-?held|held|hold|avoid|cancel(?:l)?ed|omitted|refused|to\\s+be\\s+given)`, "i").test(noteText)
      : false;
    const noteGivenMatch = noteText
      ? new RegExp(`(${negPattern}[^.;\\n]{0,55}\\b(?:was\\s+|is\\s+)?(?:given|administered|pushed|infused|started)\\b)`, "i").exec(noteText)
      : null;
    const noteGiven = Boolean(noteGivenMatch);

    // Check dose & route compatibility between record and note clause (e.g. 5 mg vs 5 mcg, IV vs PO)
    const recDose = extractNumericDose(`${dose} ${drug}`);
    const noteDose = noteGivenMatch ? extractNumericDose(noteGivenMatch[1]) : null;
    const doseMismatch = Boolean(recDose && noteDose && !dosesMatch(recDose, noteDose));

    const recRoute = normalizeRoute(route) || extractRouteFromText(`${drug} ${instr}`);
    const noteRoute = noteGivenMatch ? extractRouteFromText(noteGivenMatch[1]) : "";
    const routeMismatch = Boolean(recRoute && noteRoute && recRoute !== noteRoute);

    let status: MedStatus = "unknown";
    let evidence = "administration not documented";

    // Contradiction gates BEFORE any promotion to given
    if ((hasPosStatus || isClock) && (hasNegStatus || hasNegInstr || hasNegTime || noteNegated)) {
      status = "contradictory";
      evidence = noteNegated
        ? "contradictory: marked given/timed, but clinical note documents held/not given"
        : hasNegTime
          ? `contradictory: status ${st || "timed"} conflicts with timeGiven "${tg}"`
          : hasNegStatus && isClock && !instr
            ? `contradictory: status ${st} conflicts with clock time "${tg}"`
            : `contradictory: ${st || "timed"} conflicts with instruction "${instr}"`;
    } else if ((hasPosStatus || isClock) && noteGiven && !noteNegated && (doseMismatch || routeMismatch)) {
      status = "contradictory";
      evidence = doseMismatch && recDose && noteDose
        ? `dose mismatch: record ${recDose.raw} vs note ${noteDose.raw} given — verify`
        : `route mismatch: record ${recRoute.toUpperCase()} vs note ${noteRoute.toUpperCase()} given — verify`;
    } else if (hasNegStatus && isClock) {
      status = "contradictory";
      evidence = `contradictory: status ${st} conflicts with clock time "${tg}"`;
    } else if (hasOrderedStatus && isClock) {
      // B.6: status: "ordered" + scheduled time = "ordered" (NOT "contradictory", NEVER "given")
      status = "ordered";
      evidence = `ordered/scheduled for ${tg} — administration not confirmed`;
    } else if (hasFutureInstr && isClock && !hasPosStatus) {
      // A4: instruction "to be given at 14:00" + timeGiven "14:00" is NOT unconditionally given
      status = "ordered";
      evidence = `instruction says to be given (${tg}) — administration not confirmed`;
    } else if (hasPosStatus) {
      status = "given";
      evidence = hasPrnInstr ? "PRN medication with documented administration (status given)" : "status given";
    } else if (/^(?:held|withheld|hold|on hold)$/.test(st)) {
      status = "held";
      evidence = "status held";
    } else if (/^(?:cancelled|canceled|discontinued|stopped)$/.test(st)) {
      status = "cancelled";
      evidence = `status ${st}`;
    } else if (/^(?:not given|not_given|never given|omitted|refused|declined)$/.test(st)) {
      status = "not_given";
      evidence = `status ${st}`;
    } else if (/\b(?:hold|held|with-?held|avoid)\b/i.test(instr)) {
      status = "held";
      evidence = "instruction says hold";
    } else if (/\b(?:cancel(?:l)?ed|discontinue[d]?|stop(?:ped)?)\b/i.test(instr)) {
      status = "cancelled";
      evidence = "instruction says cancelled/stopped";
    } else if (/\b(?:not|never)\s+(?:given|administered)\b/i.test(instr) || hasNegTime) {
      status = "not_given";
      evidence = "documented not given";
    } else if (hasOrderedStatus || hasFutureInstr) {
      status = "ordered";
      evidence = "ordered, administration not documented";
    } else if (isClock) {
      status = "given";
      evidence = hasPrnInstr ? `PRN administered at ${tg}` : `time given ${tg}`;
    } else if (noteText && noteGiven && !noteNegated) {
      if (doseMismatch && recDose && noteDose) {
        status = "contradictory";
        evidence = `dose mismatch: record ${recDose.raw} vs note ${noteDose.raw} given — verify`;
      } else if (routeMismatch) {
        status = "contradictory";
        evidence = `route mismatch: record ${recRoute.toUpperCase()} vs note ${noteRoute.toUpperCase()} given — verify`;
      } else if ((countByDrug.get(drug.toLowerCase()) || 0) === 1) {
        status = "given";
        evidence = hasPrnInstr ? "PRN medication documented as given in note" : "note documents this drug as given";
      } else {
        status = hasPrnInstr ? "ordered" : "unknown";
        evidence = "a note says this drug was given — which dose is not clear";
      }
    } else if (hasPrnInstr) {
      status = "ordered";
      evidence = "conditional/PRN order, administration not documented";
    } else if (noteText && noteNegated) {
      status = "not_given";
      evidence = "note documents held/not given";
    }

    return {
      drugKey: normDrugKey(drug) || drug.toLowerCase(),
      doseKey: buildDoseKey(dose, drug),
      routeKey: recRoute,
      desc,
      tg,
      isClock,
      ipsgChecked: !!t.ipsgVerified,
      status,
      evidence,
    };
  });

  // Duplicate sibling conflict check: if the same drug has BOTH a given entry and a held/cancelled/not_given/contradictory entry
  // WITH compatible/matching (or unspecified) dose and route, promote the positive entry to `contradictory`.
  // Separate distinct doses (e.g. 5 mg given + 10 mg held) keep their respective statuses.
  const negByDrug = new Map<string, Array<{ doseKey: string; routeKey: string }>>();
  for (const d of draft) {
    if (d.status === "held" || d.status === "cancelled" || d.status === "not_given" || d.status === "contradictory") {
      const arr = negByDrug.get(d.drugKey) || [];
      arr.push({ doseKey: d.doseKey, routeKey: d.routeKey });
      negByDrug.set(d.drugKey, arr);
    }
  }

  for (const d of draft) {
    let status = d.status;
    let evidence = d.evidence;
    if (status === "given") {
      const negs = negByDrug.get(d.drugKey) || [];
      const hasConflict = negs.some((neg) =>
        (!d.doseKey || !neg.doseKey || d.doseKey === neg.doseKey) &&
        (!d.routeKey || !neg.routeKey || d.routeKey === neg.routeKey)
      );
      if (hasConflict) {
        status = "contradictory";
        evidence = "conflicting duplicate medication records (given vs held/not given) — verify";
      }
    }
    const line: MedLine = {
      text: status === "given" && d.isClock ? `${d.desc} at ${d.tg}` : d.desc,
      status,
      ipsgChecked: d.ipsgChecked,
      evidence,
    };
    out.lines.push(line);
    const shown =
      status === "contradictory"
        ? `${line.text} (${evidence})`
        : line.text + (line.ipsgChecked && status !== "given" ? " (IPSG checked — administration not documented)" : status === "unknown" && evidence !== "administration not documented" ? ` (${evidence})` : "");
    ({
      given: out.given,
      ordered: out.ordered,
      held: out.held,
      cancelled: out.cancelled,
      not_given: out.notGiven,
      contradictory: out.contradictory,
      unknown: out.unknown,
    } as Record<MedStatus, string[]>)[status].push(shown);
  }
  return out;
}

/** Distinct display lines for all 7 medication states (A4 / R05). */
export function formatMedicationBucketsForHandover(meds: MedBuckets): { doneLines: string[]; pendingLines: string[]; checkLines: string[] } {
  const doneLines: string[] = [];
  const pendingLines: string[] = [];
  const checkLines: string[] = [];
  if (meds.given.length > 0) doneLines.push(`✓ Treatments given: ${meds.given.join(", ")}`);
  if (meds.held.length > 0) doneLines.push(`• Held: ${meds.held.join("; ")}`);
  if (meds.cancelled.length > 0) doneLines.push(`• Cancelled / stopped: ${meds.cancelled.join("; ")}`);
  if (meds.notGiven.length > 0) doneLines.push(`• Not given: ${meds.notGiven.join("; ")}`);
  if (meds.unknown.length > 0) doneLines.push(`• Listed — administration status unknown: ${meds.unknown.join("; ")}`);
  if (meds.contradictory.length > 0) {
    doneLines.push(`⚠ Conflicting medication documentation — verify before acting: ${meds.contradictory.join("; ")}`);
    meds.contradictory.forEach((m) => checkLines.push(`Contradictory medication documentation — verify before acting: ${m}`));
  }
  if (meds.ordered.length > 0) pendingLines.push(`□ Ordered — given not documented: ${meds.ordered.join(", ")}`);
  return { doneLines, pendingLines, checkLines };
}

// ── 9. Structured investigation results, O2 delivery, serial vitals (A3 / R04) ──
export function formatStructuredInvestigationResult(r: {
  name?: string;
  value?: string;
  unit?: string;
  referenceRange?: string;
  flag?: string;
  isAbnormal?: boolean;
  timestamp?: string;
}): string {
  const name = clean(r?.name);
  const val = clean(r?.value);
  if (!name || isPlaceholderResult(val)) return "";
  const unit = clean(r?.unit);
  const ref = clean(r?.referenceRange);
  const flag = clean(r?.flag);
  const time = clean(r?.timestamp);
  const valWithUnit = unit && !val.toLowerCase().includes(unit.toLowerCase()) ? `${val} ${unit}` : val;
  const flagTag = flag && flag.toUpperCase() !== "NORMAL" ? ` [${flag.toUpperCase()}]` : r?.isAbnormal ? " [ABNORMAL]" : "";
  const refTag = ref ? ` (ref: ${ref})` : "";
  const timeTag = time ? ` [${time}]` : "";
  return `${name}: ${valWithUnit}${flagTag}${refTag}${timeTag}`;
}

const RESP_SUPPORT_RE = /\b(?:(?:on|via|with)\s+)?(?:(\d+(?:\.\d+)?\s*(?:L(?:\/min)?|lpm)\s*(?:O2|oxygen)?\s*(?:via|on)?\s*(?:NRBM|non-?rebreather(?:\s+mask)?|HFNC|Venturi(?:\s+mask)?|nasal\s+(?:prongs|cannula)|simple\s+(?:face\s*)?mask|Hudson\s+mask|face\s*mask))|(?:(NRBM|non-?rebreather(?:\s+mask)?|HFNC|Venturi(?:\s+mask)?|nasal\s+(?:prongs|cannula)|simple\s+(?:face\s*)?mask|Hudson\s+mask|face\s*mask)\s*(?:@|at)?\s*(\d+(?:\.\d+)?\s*(?:L(?:\/min)?|lpm|%))?)|(?:(NIV|BiPAP|CPAP)(?:\s+(?:FiO2\s*\d+%|\d+\/\d+))?)|(?:(intubated|ETT|ET\s+tube|mechanical\s+ventilation|invasive\s+ventilation|ventilator)(?:\s+(?:on\s+)?(?:SIMV|AC\/VC|PRVC|VCV|PCV|FiO2\s*\d+%))?)|(\d+(?:\.\d+)?\s*(?:L(?:\/min)?|lpm)\s*(?:O2|oxygen))|(FiO2\s*\d{2,3}%)|(room\s+air|\bRA\b))\b/gi;

function extractAllRespSupportsFromText(txt: string): string[] {
  const out: string[] = [];
  if (!txt) return out;
  const re = new RegExp(RESP_SUPPORT_RE.source, "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(txt))) {
    const raw = clean(m[0]).replace(/^(?:on|via|with)\s+/i, "").trim();
    if (!raw) continue;
    const normalized = /^(?:room\s+air|RA)$/i.test(raw) ? "Room air" : raw;
    out.push(normalized);
  }
  return out;
}

/**
 * Extracts latest documented oxygen / respiratory support (Room air, nasal cannula, mask, Venturi, NRBM,
 * HFNC, NIV/BiPAP/CPAP, invasive ventilation). When chronological text/history transitions from earlier
 * room air to later NRBM/NIV/HFNC, the LATEST documented respiratory support wins.
 */
export function extractOxygenDeliveryFromCase(c?: Partial<ClinicalCase> | null, rawText?: string): string {
  const candidates: string[] = [];
  const paO2 = clean((c as any)?.primaryAssessment?.survey?.breathing?.o2Delivery);
  if (paO2) candidates.push(paO2);
  const adjO2 = clean((c as any)?.adjuncts?.oxygenDelivery);
  if (adjO2) candidates.push(adjO2);
  const hist = Array.isArray((c as any)?.vitalsHistory) ? (c as any).vitalsHistory : [];
  if (hist.length) {
    const sortedHist = [...hist].sort((a, b) => parseObsEpoch(a?.timestamp, 0) - parseObsEpoch(b?.timestamp, 0));
    for (const h of sortedHist) {
      const hO2 = clean(h?.o2Delivery || h?.oxygenDelivery);
      if (hO2) candidates.push(hO2);
    }
  }
  const txt = clean(rawText);
  if (txt) {
    extractAllRespSupportsFromText(txt).forEach((s) => candidates.push(s));
  }
  return candidates.length ? candidates[candidates.length - 1] : "";
}

function formatObsDateLabel(ts: unknown): string {
  const s = clean(ts);
  if (!s) return "";
  const ddmmyyyy = /^(\d{1,2})[\/-](\d{1,2})[\/-](\d{2,4})\b/.exec(s);
  if (ddmmyyyy) {
    const dd = ddmmyyyy[1].padStart(2, "0");
    const mm = ddmmyyyy[2].padStart(2, "0");
    return `${dd}/${mm}`;
  }
  if (/T|\d{4}-\d{2}-\d{2}/.test(s)) {
    const d = new Date(s);
    if (!Number.isNaN(d.getTime())) {
      const dd = String(d.getDate()).padStart(2, "0");
      const mm = String(d.getMonth() + 1).padStart(2, "0");
      return `${dd}/${mm}`;
    }
  }
  return "";
}

function formatObsTimeOnly(ts: unknown): string {
  const s = clean(ts);
  if (!s) return "";
  const hhmm = /^(\d{1,2}):(\d{2})(?:\s*([ap])\.?m\.?)?$/i.exec(s);
  if (hhmm) {
    let hh = parseInt(hhmm[1], 10);
    const ap = (hhmm[3] || "").toLowerCase();
    if (ap === "p" && hh < 12) hh += 12;
    if (ap === "a" && hh === 12) hh = 0;
    return `${String(hh).padStart(2, "0")}:${hhmm[2]}`;
  }
  const d = new Date(s);
  if (!isNaN(d.getTime())) {
    const h = String(d.getHours()).padStart(2, "0");
    const m = String(d.getMinutes()).padStart(2, "0");
    return `${h}:${m}`;
  }
  return "";
}

function parseObsEpoch(ts: unknown, fallbackSeq: number): number {
  const s = clean(ts);
  if (!s) return Number.NEGATIVE_INFINITY + fallbackSeq;
  if (/T|\d{4}-\d{2}-\d{2}|\d{1,2}[\/-]\d{1,2}[\/-]\d{2,4}/.test(s)) {
    const parsed = Date.parse(s);
    if (!Number.isNaN(parsed)) return parsed;
  }
  const m = /\b([01]?\d|2[0-3]):([0-5]\d)(?:\s*([AP])\.?M\.?)?\b/i.exec(s);
  if (m) {
    let hh = parseInt(m[1], 10);
    const mm = parseInt(m[2], 10);
    const ap = (m[3] || "").toUpperCase();
    if (ap === "P" && hh < 12) hh += 12;
    if (ap === "A" && hh === 12) hh = 0;
    return (hh * 60 + mm) * 60_000;
  }
  return Number.NEGATIVE_INFINITY + fallbackSeq;
}

export interface VitalObservationEvent {
  obsId: string;
  source: "vitalsHistory" | "arrivalVitals" | "note" | "rawText";
  timestampRaw?: string;
  dateStr?: string;
  timeStr: string;
  epochMs: number;
  bp?: string;
  hr?: string;
  spo2?: string;
  rr?: string;
  temp?: string;
  grbs?: string;
  gcs?: string;
  o2Delivery?: string;
  line: string;
}

function formatVitalEventLine(rec: {
  bp?: string; hr?: string; spo2?: string; rr?: string; temp?: string; grbs?: string; gcs?: string; o2Delivery?: string;
}, fallbackO2?: string): string {
  const parts: string[] = [];
  const o2 = clean(rec.o2Delivery) || clean(fallbackO2);
  if (clean(rec.bp)) parts.push(`BP ${clean(rec.bp)}`);
  if (clean(rec.hr)) parts.push(`HR ${clean(rec.hr)}`);
  if (clean(rec.spo2)) {
    const sp = clean(rec.spo2);
    const spFmt = sp.includes("%") ? sp : `${sp}%`;
    parts.push(o2 ? `SpO2 ${spFmt} (${o2})` : `SpO2 ${spFmt}`);
  } else if (o2) {
    parts.push(`O2: ${o2}`);
  }
  if (clean(rec.rr)) parts.push(`RR ${clean(rec.rr)}`);
  if (clean(rec.temp)) parts.push(`Temp ${clean(rec.temp)}`);
  if (clean(rec.grbs)) parts.push(`GRBS ${clean(rec.grbs)}`);
  if (clean(rec.gcs)) parts.push(`GCS ${clean(rec.gcs)}`);
  return parts.join(" · ");
}

const TARGET_VITAL_PHRASE_RE = /\b(?:target|goal|aim(?:\s+for)?|desired|ideal|maintain(?:ing)?|keep(?:ing)?)\s+(?:vitals?\s*(?:at|of|:)?\s*)?(?:(?:B\.?P\.?|blood\s+pressure|SBP|DBP|MAP|HR|PR|pulse(?:\s*rate)?|heart\s*rate|Sp\s?O2|saturation|sats?|RR|resp(?:iratory)?\s*rate|temp(?:erature)?|GRBS|CBG|RBS)\s*(?:of|is|was|at|to|<|>|<=|>=|[:=\-])*\s*\d+(?:\s*(?:\/|to|-)\s*\d+)?(?:\.\d+)?\s*(?:%|bpm|\/min|mmhg|°?\s*[fc])?(?:\s*(?:,|and|\/)\s*)?)+/gi;

function extractVitalsFromSegment(seg: string): {
  bp?: string; hr?: string; spo2?: string; rr?: string; temp?: string; grbs?: string; gcs?: string; o2Delivery?: string;
} {
  if (/^\s*(?:target|goal|aim(?:\s+for)?|desired|ideal)\s*[:\-\s]/i.test(seg) && !/\b(?:actual|measured|now|current)\b/i.test(seg)) {
    return {};
  }
  const sanitized = seg.replace(TARGET_VITAL_PHRASE_RE, " ");
  const bpM = /\b(?:B\.?P\.?|blood\s+pressure)\s*(?:of|is|was)?\s*[:=\-]?\s*(\d{2,3})\s*(?:\/|,|by|over)\s*(\d{2,3})\b/i.exec(sanitized);
  const hrM = /\b(?:HR|PR|pulse(?:\s*rate)?|heart\s*rate)\s*(?:of|is|was)?\s*[:=\-]?\s*(\d{2,3})\b(?!\d)/i.exec(sanitized);
  const spM = /\b(?:Sp\s?O2|saturation|sats?)\s*(?:of|is|was)?\s*[:=\-]?\s*(\d{2,3})\s*%?/i.exec(sanitized);
  const rrM = /\b(?:RR|resp(?:iratory)?\s*rate)\s*(?:of|is|was)?\s*[:=\-]?\s*(\d{1,2})\b/i.exec(sanitized);
  const tpM = /\b(?:temp(?:erature)?|T)\s*(?:of|is|was)?\s*[:=\-]?\s*(\d{2,3}(?:\.\d)?\s*(?:°?\s*[FC])?)/i.exec(sanitized);
  const grM = /\b(?:GRBS|CBG|RBS)\s*[:=\-]?\s*(\d{2,3})\b/i.exec(sanitized);
  const gcM = /\bGCS\s*[:=\-]?\s*(E\d\s*V[\dT]\s*M\d|\d{1,2}(?:\/15)?)\b/i.exec(sanitized);
  const respList = extractAllRespSupportsFromText(sanitized);
  return {
    bp: bpM ? `${bpM[1]}/${bpM[2]}` : undefined,
    hr: hrM ? hrM[1] : undefined,
    spo2: spM ? spM[1] : undefined,
    rr: rrM ? rrM[1] : undefined,
    temp: tpM ? tpM[1].trim() : undefined,
    grbs: grM ? grM[1] : undefined,
    gcs: gcM ? gcM[1].trim() : undefined,
    o2Delivery: respList.length ? respList[respList.length - 1] : undefined,
  };
}

const hasAnyVitalField = (r: { bp?: string; hr?: string; spo2?: string; rr?: string; temp?: string; grbs?: string; gcs?: string }): boolean =>
  Boolean(clean(r.bp) || clean(r.hr) || clean(r.spo2) || clean(r.rr) || clean(r.temp) || clean(r.grbs) || clean(r.gcs));

/**
 * Extracts chronological vital-sign observation events with true observation timestamps (NEVER fabricates
 * wall-clock time, NEVER stamps an older parameter like RR/GRBS with a newer observation's timestamp,
 * NEVER attaches unrelated clock times like "CT booked 10:15. HR 70" or "CT booked 10:15, HR 70" to a vital sign).
 */
export function extractLatestVitalsFromCase(opts: {
  vitals?: any;
  vitalsHistory?: any[];
  notes?: Array<{ timestamp?: string; content?: string }>;
  rawText?: string;
  o2Delivery?: string;
}): {
  latestText: string;
  arrivalText: string;
  earlierParamsText: string;
  o2Delivery: string;
  trendText: string;
  rr: string;
  observations: VitalObservationEvent[];
} {
  const events: VitalObservationEvent[] = [];
  let seq = 0;
  const fallbackO2 = clean(opts.o2Delivery) || "";

  // 1. Structured vitalsHistory (each entry is its own observation event)
  const hist = Array.isArray(opts.vitalsHistory) ? opts.vitalsHistory.filter(Boolean) : [];
  for (const h of hist) {
    const bp = clean(h?.bp) || (h?.systolic && h?.diastolic ? `${h.systolic}/${h.diastolic}` : "");
    const rec = {
      bp,
      hr: clean(h?.hr),
      spo2: clean(h?.spo2),
      rr: clean(h?.rr),
      temp: clean(h?.temp),
      grbs: clean(h?.grbs),
      gcs: clean(h?.gcs),
      o2Delivery: clean(h?.o2Delivery || h?.oxygenDelivery),
    };
    if (!hasAnyVitalField(rec) && !rec.o2Delivery) continue;
    const dateStr = formatObsDateLabel(h?.timestamp);
    const timeStr = formatObsTimeOnly(h?.timestamp);
    const epochMs = parseObsEpoch(h?.timestamp, seq);
    events.push({
      obsId: clean(h?.id) || `vh-${seq++}`,
      source: "vitalsHistory",
      timestampRaw: clean(h?.timestamp) || undefined,
      dateStr: dateStr || undefined,
      timeStr,
      epochMs,
      ...rec,
      line: formatVitalEventLine(rec),
    });
  }

  // 2. Arrival / baseline c.vitals record (keeps its OWN timestamp or untimed — never steals latestHist's timestamp)
  const v = opts.vitals || {};
  const vRec = {
    bp: clean(v?.bp) || (v?.systolic && v?.diastolic ? `${v.systolic}/${v.diastolic}` : ""),
    hr: clean(v?.hr),
    spo2: clean(v?.spo2),
    rr: clean(v?.rr),
    temp: clean(v?.temp),
    grbs: clean(v?.grbs),
    gcs: clean(v?.gcs),
    o2Delivery: clean(v?.o2Delivery || v?.oxygenDelivery),
  };
  if (hasAnyVitalField(vRec)) {
    const vDate = formatObsDateLabel(v?.timestamp);
    const vTime = formatObsTimeOnly(v?.timestamp);
    const vEpoch = parseObsEpoch(v?.timestamp, seq);
    // Avoid duplicating an identical observation already in vitalsHistory at the same time
    const vLine = formatVitalEventLine(vRec);
    const dupInHist = events.some((e) => e.line === vLine && (!vTime || (e.timeStr === vTime && (!vDate || !e.dateStr || e.dateStr === vDate))));
    if (!dupInHist) {
      events.push({
        obsId: `arrival-${seq++}`,
        source: "arrivalVitals",
        timestampRaw: clean(v?.timestamp) || undefined,
        dateStr: vDate || undefined,
        timeStr: vTime,
        epochMs: vEpoch,
        ...vRec,
        line: vLine,
      });
    }
  }

  // 3. Parse timed / untimed observation segments from notes and rawText (sentence/clause-scoped timestamps ONLY)
  const TIMESTAMP_HEADER_RE = /^(?:(?:vitals?|reassess(?:ed|ment)?|obs(?:ervations?)?)\s*(?:@|at)?\s*)?(?:@|at\s+)?\[?\b(?:[01]?\d|2[0-3]):[0-5]\d(?:\s*[ap]\.?m\.?)?\b\]?[\s:,-]*$/i;
  const LOGISTIC_VERB_BEFORE_CLOCK_RE = /\b(?:booked|scheduled|ordered|planned|sent|collected|shifted|called|due|advised)\s*(?:@|at|for)?\s*$/i;
  const parseFreeTextObservations = (text: string, source: "note" | "rawText", noteTs?: string) => {
    if (!clean(text)) return;
    // Split on newlines, sentence periods (not decimals), semicolons, or comma before a clock timestamp (e.g. "08:00 HR 110, 14:00 HR 70")
    const primarySegments = clean(text)
      .split(/\r?\n+|(?<=[.!?])\s+|;\s+|,\s*(?=(?:@|at\s+)?\[?(?:[01]?\d|2[0-3]):[0-5]\d\b)/i)
      .map((s) => s.trim())
      .filter(Boolean);
    const segments: string[] = [];
    for (const rawSeg of primarySegments) {
      if (!rawSeg.includes(",")) {
        segments.push(rawSeg);
        continue;
      }
      const commaParts = rawSeg.split(/\s*,\s*/).map((p) => p.trim()).filter(Boolean);
      let cur = "";
      for (const part of commaParts) {
        if (!cur) {
          cur = part;
          continue;
        }
        const curHasVitals = hasAnyVitalField(extractVitalsFromSegment(cur)) || extractAllRespSupportsFromText(cur).length > 0;
        const curIsTsHeader = TIMESTAMP_HEADER_RE.test(cur);
        if (!curHasVitals && !curIsTsHeader) {
          // Unrelated non-vital left clause (e.g. "CT booked 10:15, HR 70") must never lend its clock to right clause
          segments.push(cur);
          cur = part;
        } else if (curIsTsHeader || (curHasVitals && (hasAnyVitalField(extractVitalsFromSegment(part)) || extractAllRespSupportsFromText(part).length > 0))) {
          cur = `${cur}, ${part}`;
        } else {
          segments.push(cur);
          cur = part;
        }
      }
      if (cur) segments.push(cur);
    }

    for (const seg of segments) {
      const extracted = extractVitalsFromSegment(seg);
      if (!hasAnyVitalField(extracted)) continue;
      // Clock time ONLY counts if present inside THIS vital-bearing clause and NOT immediately preceded by a booking/order verb
      const clockRe = /(?:@|at\s+)?\[?\b([01]?\d|2[0-3]):([0-5]\d)(?:\s*([AP])\.?M\.?)?\b\]?/gi;
      let clauseClockStr = "";
      let cm: RegExpExecArray | null;
      while ((cm = clockRe.exec(seg))) {
        const prefix = seg.slice(0, cm.index);
        if (LOGISTIC_VERB_BEFORE_CLOCK_RE.test(prefix)) continue;
        clauseClockStr = cm[0].replace(/^[@\[\s]+|[\]\s]+$/g, "").replace(/^at\s+/i, "");
        break;
      }
      const rawTs = clauseClockStr || clean(noteTs);
      const dateStr = formatObsDateLabel(rawTs);
      const timeStr = formatObsTimeOnly(rawTs);
      const epochMs = parseObsEpoch(rawTs, seq);
      const line = formatVitalEventLine(extracted);
      if (!line) continue;
      const already = events.some((e) => e.line === line && e.timeStr === timeStr && (!dateStr || !e.dateStr || e.dateStr === dateStr));
      if (!already) {
        events.push({
          obsId: `${source}-${seq++}`,
          source,
          timestampRaw: rawTs || undefined,
          dateStr: dateStr || undefined,
          timeStr,
          epochMs,
          ...extracted,
          line,
        });
      }
    }
  };

  if (Array.isArray(opts.notes)) {
    for (const n of opts.notes) {
      parseFreeTextObservations(clean(n?.content), "note", clean(n?.timestamp));
    }
  }
  if (clean(opts.rawText)) {
    parseFreeTextObservations(clean(opts.rawText), "rawText");
  }

  // Chronological sort: timed events sorted oldest → newest; untimed events remain in arrival order before timed if arrivalVitals, else in order
  const timed = events.filter((e) => Number.isFinite(e.epochMs)).sort((a, b) => a.epochMs - b.epochMs);
  const untimed = events.filter((e) => !Number.isFinite(e.epochMs));
  const ordered = [...untimed, ...timed];

  const uniqueDates = new Set(ordered.map((e) => e.dateStr).filter(Boolean) as string[]);
  const showDateLabel = uniqueDates.size > 1;
  const formatEventLabel = (ev: VitalObservationEvent) => {
    if (!ev.timeStr && !ev.dateStr) return "";
    if (showDateLabel && ev.dateStr && ev.timeStr) return `${ev.dateStr} ${ev.timeStr}`;
    if (showDateLabel && ev.dateStr) return ev.dateStr;
    return ev.timeStr;
  };

  // Determine latest respiratory support chronologically across events + fallbackO2
  const allO2 = [...ordered.map((e) => clean(e.o2Delivery)).filter(Boolean)];
  const resolvedO2 = allO2.length ? allO2[allO2.length - 1] : fallbackO2;

  const latestEvent = timed.length ? timed[timed.length - 1] : (ordered.length ? ordered[ordered.length - 1] : null);
  const arrivalEvent = ordered.length > 1 ? ordered[0] : null;

  // Format latest event WITHOUT absorbing older parameters or expired O2 context from earlier events
  let latestLine = "";
  let latestTime = "";
  if (latestEvent) {
    const latestO2 = clean(latestEvent.o2Delivery) || (latestEvent.spo2 && allO2.length === 0 ? fallbackO2 : "");
    latestLine = formatVitalEventLine(latestEvent, latestO2);
    latestTime = formatEventLabel(latestEvent);
  } else if (resolvedO2) {
    latestLine = `O2: ${resolvedO2}`;
  }

  // Preserve parameters documented ONLY in earlier observations under THEIR OWN timestamps (never under latestTime)
  const earlierGroups: string[] = [];
  if (latestEvent && ordered.length > 1) {
    const covered = new Set<string>();
    (["bp", "hr", "spo2", "rr", "temp", "grbs", "gcs"] as const).forEach((k) => {
      if (clean(latestEvent[k])) covered.add(k);
    });
    const byTime = new Map<string, string[]>();
    for (let i = ordered.length - 2; i >= 0; i--) {
      const ev = ordered[i];
      const missingParts: string[] = [];
      (["bp", "hr", "spo2", "rr", "temp", "grbs", "gcs"] as const).forEach((k) => {
        if (!covered.has(k) && clean(ev[k])) {
          covered.add(k);
          const lbl = k === "bp" ? "BP" : k === "hr" ? "HR" : k === "spo2" ? "SpO2" : k === "rr" ? "RR" : k === "temp" ? "Temp" : k === "grbs" ? "GRBS" : "GCS";
          const val = k === "spo2" && !clean(ev[k]).includes("%") ? `${clean(ev[k])}%` : clean(ev[k]);
          missingParts.push(`${lbl} ${val}`);
        }
      });
      if (missingParts.length) {
        const key = formatEventLabel(ev) || "time not documented";
        byTime.set(key, [...(byTime.get(key) || []), ...missingParts]);
      }
    }
    byTime.forEach((parts, key) => {
      earlierGroups.push(`[${key}] ${parts.join(" · ")}`);
    });
  }

  // Build chronological trend across all distinct observations (when >1 observation exists)
  const trendLines: string[] = [];
  if (ordered.length > 1) {
    for (const ev of ordered) {
      const evLine = formatVitalEventLine(ev);
      const lbl = formatEventLabel(ev);
      if (evLine) trendLines.push(lbl ? `[${lbl}] ${evLine}` : `[time not documented] ${evLine}`);
    }
  }

  const latestText = latestLine
    ? (latestTime
        ? `@ ${latestTime} · ${latestLine}`
        : (latestEvent?.source === "vitalsHistory" ? `[time not documented] · ${latestLine}` : latestLine))
    : "Not documented";
  const arrivalLbl = arrivalEvent ? formatEventLabel(arrivalEvent) : "";
  const arrivalText = arrivalEvent
    ? (arrivalLbl
        ? `@ ${arrivalLbl} · ${formatVitalEventLine(arrivalEvent)}`
        : (arrivalEvent.source === "vitalsHistory"
            ? `[time not documented] · ${formatVitalEventLine(arrivalEvent)}`
            : formatVitalEventLine(arrivalEvent)))
    : "";
  const latestRR = [...ordered].reverse().map((e) => clean(e.rr)).find(Boolean) || "";

  return {
    latestText,
    arrivalText,
    earlierParamsText: earlierGroups.join(" · "),
    o2Delivery: resolvedO2,
    trendText: trendLines.join("\n"),
    rr: latestRR,
    observations: ordered,
  };
}

// ── 10. Unified Plain-Text Handover Formatter (No [S]/[B]/[A]/[R] labels) ──
export function formatHandoverPlainText(
  rows: Array<{
    bed?: string;
    name?: string;
    ageGender?: string;
    erNo?: string;
    weight?: string;
    triage?: string;
    vitals?: string;
    arrivalVitals?: string;
    earlierVitals?: string;
    o2Delivery?: string;
    vitalsTrend?: string;
    complaints?: string;
    history?: string;
    allergies?: string;
    diagnosis?: string;
    differentials?: string;
    abcde?: string;
    secondaryAssessment?: string;
    devices?: string;
    results?: string;
    investigationsSent?: string;
    assessment?: string;
    planDone?: string;
    planToBeDone?: string;
    progressNotes?: string;
    disposition?: string;
    bystander?: string;
    checks?: string;
    alerts?: string;
    reviewWarning?: string;
    treatingPhysician?: string;
    admittingConsultant?: string;
    reviewingConsultant?: string;
  }>,
  meta?: { hospitalName?: string; date?: string; from?: string; to?: string; time?: string; title?: string },
): string {
  const header = [
    `${(meta?.hospitalName || "EMERGENCY DEPARTMENT").toUpperCase()} — ${meta?.title || "CLINICAL SHIFT HANDOVER"}`,
    [meta?.date && `Date: ${meta.date}`, meta?.from && `From: ${meta.from}`, meta?.to && `To: ${meta.to}`, meta?.time && `Shift Time: ${meta.time}`].filter(Boolean).join(" | "),
    `Total Patients: ${rows.length}`,
  ].filter(Boolean).join("\n");

  const blocks = rows.map((r, i) => {
    const identity = [
      `${i + 1}. ${r.bed || "Bed not set"}`,
      !isBedOnlyName(r.name) ? r.name : "",
      clean(r.ageGender) || "Age/sex not documented",
      clean(r.weight) ? `Wt: ${clean(r.weight)}` : "",
      clean(r.triage) ? clean(r.triage) : "",
      clean(r.erNo) && r.erNo !== "N/A" ? `ER#: ${r.erNo}` : "",
    ].filter(Boolean).join(" · ");

    const linesOut: string[] = [identity];
    if (r.reviewWarning) linesOut.push(r.reviewWarning);
    const add = (label: string, val: unknown) => {
      const t = clean(val);
      if (t && !/^(?:not\s+(?:yet\s+)?documented|none|—)$/i.test(t)) linesOut.push(`  ${label}: ${t.replace(/\n+/g, "\n    ")}`);
    };
    add("Treating Physician", r.treatingPhysician);
    add("Admitting Consultant", r.admittingConsultant);
    add("Reviewing Consultant", r.reviewingConsultant);
    add("Latest Vitals", r.vitals);
    if (clean(r.arrivalVitals) && clean(r.arrivalVitals) !== clean(r.vitals)) {
      add("Arrival Vitals", r.arrivalVitals);
    }
    if (clean(r.earlierVitals)) {
      add("Earlier Parameters", r.earlierVitals);
    }
    if (clean(r.o2Delivery) && !clean(r.vitals).toLowerCase().includes(clean(r.o2Delivery).toLowerCase())) {
      add("Oxygen Delivery", r.o2Delivery);
    }
    add("Vitals Trend", r.vitalsTrend);
    add("Presenting Complaints & HOPI", r.complaints);
    add("Past History / SAMPLE", r.history);
    if (clean(r.allergies) && !clean(r.history).toLowerCase().includes(clean(r.allergies).toLowerCase())) {
      add("Allergies", r.allergies);
    }
    add("Provisional Diagnosis", r.diagnosis);
    add("Differentials", r.differentials);
    add("Initial Assessment (ABCDE)", r.abcde);
    add("Secondary Assessment", r.secondaryAssessment);
    add("Lines / Devices / O2", r.devices);
    add("Investigation Results", r.results);
    add("Investigations Listed / Ordered (Result Not Documented)", r.investigationsSent);
    const rawAssess = clean(r.assessment);
    if (rawAssess && !/^(?:not\s+(?:yet\s+)?documented|under evaluation|none|—)$/i.test(rawAssess)) {
      const hasStructured = Boolean(
        clean(r.diagnosis) || clean(r.differentials) || clean(r.abcde) || clean(r.secondaryAssessment) ||
        clean(r.devices) || clean(r.results) || clean(r.investigationsSent)
      );
      if (!hasStructured) {
        add("Clinical Assessment", rawAssess);
      } else {
        const alreadyEmitted = [
          r.diagnosis, r.differentials, r.abcde, r.secondaryAssessment,
          r.devices, r.results, r.investigationsSent, r.progressNotes, r.disposition, r.checks,
        ].map(clean).filter(Boolean).join("\n").toLowerCase();
        const assessBlock = /(?:^|\n)ASSESSMENT\n([\s\S]*?)(?=\n(?:INVESTIGATION FINDINGS|INVESTIGATIONS LISTED|INITIAL ASSESSMENT|SECONDARY ASSESSMENT|LINES \/ DEVICES|PROGRESS NOTES|DISPOSITION|CHECK BEFORE ACTING|ADDENDUM|$))/i.exec(rawAssess);
        const addendumBlock = /(?:^|\n)ADDENDUM\n([\s\S]*?)(?=\n[A-Z][A-Z /()-]{3,}\n|$)/.exec(rawAssess);
        const candidates: Array<[string, string]> = [];
        if (assessBlock && clean(assessBlock[1])) candidates.push(["Clinical Assessment", clean(assessBlock[1])]);
        if (addendumBlock && clean(addendumBlock[1])) candidates.push(["Addendum", clean(addendumBlock[1])]);
        if (!assessBlock && !addendumBlock) {
          const filtered = rawAssess
            .replace(/^\s*PROVISIONAL DIAGNOSIS:[^\n]*\n?/gim, "")
            .replace(/^\s*Differentials:[^\n]*\n?/gim, "")
            .trim();
          if (filtered && !alreadyEmitted.includes(filtered.toLowerCase())) {
            candidates.push(["Clinical Assessment", filtered]);
          }
        }
        for (const [lbl, body] of candidates) {
          if (!alreadyEmitted.includes(body.toLowerCase())) {
            add(lbl, body);
          }
        }
      }
    }
    add("Done / Treatment Given", r.planDone);
    add("To Be Done / Pending", r.planToBeDone);
    add("Progress Notes / Reassessment", r.progressNotes);
    add("Disposition", r.disposition);
    add("Bystander Update", r.bystander);
    add("Alerts", r.alerts);
    add("Check Before Acting", r.checks);
    return linesOut.join("\n");
  });

  return [header, ...blocks].join("\n\n----------------------------------------\n\n");
}
