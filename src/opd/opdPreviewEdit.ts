/**
 * ErMate — OPD editable scribe preview: typed field mapping (pure, no React, no Firebase).
 *
 * The OPD counterpart of src/lib/previewedit.ts (ER). It is OPD-specific on purpose: OPD uses its own
 * clinical schema (OpdVisit), so ER ClinicalCase mappings are NOT reused. The shared ER inline-editing
 * primitives (InlineEditCtx / EdText / EdBlock in src/components/InlineEdit.tsx) call `onEdit(section, key, value)`;
 * the preview passes `key` here.
 *
 * Every edit writes to the actual structured OPD field (diagnoses, Rx line fields, allergies, observations…).
 * Nothing is stored as export-text overrides (`emrEdits`), so the preview, saved visit, EMR export and Rx slip
 * all read the same data.
 *
 * Clinical safety:
 *  - Empty text = "Not documented" (null / empty list). Missing is never turned into a negative finding.
 *  - "No known drug allergies" is set ONLY when the doctor types it.
 *  - Editing a prescription line clears its confirmation; changing the drug also clears an allergy override
 *    (it belonged to the old drug). Flags for that line resolve once dose, frequency and duration are present.
 *  - Badges and warnings are recomputed after every edit (refreshBadges).
 */
import type {
  ChronicKey, ChronicStatus, OpdDiagnosis, OpdExamSystem, OpdExtraction, OpdObservation, OpdRxLine, OpdVisit, ScreenStatus,
} from "./opdTypes";
import {
  EXAM_SYSTEMS, applyExtraction, clean, computeReviewDate, newId, refreshBadges, rxMissing, rxLineText,
} from "./opdLogic";
import { CHRONIC_ITEMS, SCREEN_ITEMS } from "./opdSpecialty";

export const RX_FIELDS = ["drug", "dose", "route", "frequency", "duration", "foodTiming", "instructions"] as const;
export type RxField = (typeof RX_FIELDS)[number];
export const RX_FIELD_LABEL: Record<RxField, string> = {
  drug: "Drug", dose: "Dose", route: "Route", frequency: "Frequency", duration: "Duration", foodTiming: "Food", instructions: "Instructions",
};

const lines = (v: string) => v.split("\n").map((l) => l.replace(/^\s*[-*•]\s+/, "").trim()).filter(Boolean);
const lc = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
const clone = (v: OpdVisit): OpdVisit => JSON.parse(JSON.stringify(v));

// ── Observations: "BP: 150/90 mmHg (12 Nov)" ⇄ { name, value, unit, time } ──
export function obsToLine(o: OpdObservation): string {
  return `${o.name}: ${o.value}${o.unit ? ` ${o.unit}` : ""}${o.time ? ` (${o.time})` : ""}`;
}
export function lineToObs(line: string, prefix: string): OpdObservation | null {
  // "BP: 130/80 mmHg", or without a colon "BP 130/80 mmHg"; anything else is kept whole (never dropped).
  const m = /^([^:]+):\s*(.+)$/.exec(line.trim()) || /^([A-Za-z][A-Za-z0-9 .]*?)\s+([<>≤≥]?\s*\d.*)$/.exec(line.trim());
  if (!m) return line.trim() ? { id: newId(prefix), name: "Note", value: line.trim(), unit: null, time: null } : null;
  const name = m[1].trim();
  let rest = m[2].trim();
  let time: string | null = null;
  const t = /\(([^()]+)\)\s*$/.exec(rest);
  if (t) { time = t[1].trim(); rest = rest.slice(0, t.index).trim(); }
  if (!name || !rest) return null;
  // Number-like value followed by a unit ("150/90 mmHg", "98.6 °F", "7.8 %"); otherwise the whole text is the value ("afebrile").
  const n = /^([<>≤≥]?\s*[\d.]+(?:\/[\d.]+)?)\s*(.*)$/.exec(rest);
  const value = n ? n[1].replace(/\s+/g, "") : rest;
  const unit = n && n[2].trim() ? n[2].trim() : null;
  return { id: newId(prefix), name, value, unit, time };
}
/** Keep the existing id when the same observation line comes back unchanged (stable keys, no churn). */
function linesToObs(text: string, prev: OpdObservation[], prefix: string): OpdObservation[] {
  const pool = [...prev];
  const out: OpdObservation[] = [];
  for (const l of lines(text)) {
    const parsed = lineToObs(l, prefix);
    if (!parsed) continue;
    const i = pool.findIndex((p) => lc(obsToLine(p)) === lc(obsToLine(parsed)));
    if (i >= 0) { out.push(pool[i]); pool.splice(i, 1); } else out.push(parsed);
  }
  return out;
}

// ── Diagnoses: "Type 2 DM (suspected) — worse" ⇄ OpdDiagnosis ──
export function dxToLine(d: OpdDiagnosis): string {
  return `${d.text}${d.suspected ? " (suspected)" : ""}${d.trend ? ` — ${d.trend}` : ""}`;
}
function linesToDx(text: string, prev: OpdDiagnosis[]): OpdDiagnosis[] {
  const active = prev.filter((d) => d.status === "active");
  const resolved = prev.filter((d) => d.status !== "active"); // not shown in the preview — kept as they are
  const out: OpdDiagnosis[] = [];
  for (const l of lines(text)) {
    let t = l;
    let trend: OpdDiagnosis["trend"] = null;
    const tm = /\s+[—-]\s+(improving|static|worse)\s*$/i.exec(t);
    if (tm) { trend = tm[1].toLowerCase() as OpdDiagnosis["trend"]; t = t.slice(0, tm.index).trim(); }
    let suspected = false;
    if (/\(suspected\)\s*$/i.test(t)) { suspected = true; t = t.replace(/\(suspected\)\s*$/i, "").trim(); }
    if (!t) continue;
    const old = active.find((d) => lc(d.text) === lc(t));
    if (old) {
      const changed = old.suspected !== suspected || old.trend !== trend;
      out.push({ ...old, suspected, trend, carried: changed ? false : old.carried });
    } else {
      out.push({ id: newId("dx"), text: t, icd10: null, trend, suspected, status: "active", carried: false });
    }
  }
  return [...out, ...resolved];
}

// ── Allergies: "No known drug allergies" | one allergy per line | empty ──
const NKDA_RE = /^(nkda|nkfda|no known (drug )?allerg(y|ies)|no drug allerg(y|ies)|nil known)\.?$/i;
export function allergiesToText(v: OpdVisit): string {
  const a = v.core.allergies;
  if (a.status === "nkda") return "No known drug allergies";
  if (a.status === "documented") return a.items.join("\n");
  return "";
}

// ── Chronic panel line: "Known — HbA1c 8.2, poorly controlled" ──
const CHRONIC_WORD: Record<Exclude<ChronicStatus, "not_documented">, string> = { known: "Known", new: "New today", absent: "Absent" };
function chronicToText(v: OpdVisit, key: ChronicKey): string {
  const e = v.specialtyData.medicine?.chronic[key];
  if (!e || e.status === "not_documented") return "";
  return `${CHRONIC_WORD[e.status]}${e.control ? ` — ${e.control}` : ""}`;
}
function parseChronic(text: string): { status: ChronicStatus; control: string | null } {
  const t = text.trim();
  if (!t) return { status: "not_documented", control: null };
  const m = /^(known|new(?: today)?|newly diagnosed|absent|no|not present)\b\s*[—:-]?\s*(.*)$/i.exec(t);
  if (!m) return { status: "known", control: t }; // free text without a status word = described, so known
  const w = m[1].toLowerCase();
  const status: ChronicStatus = w.startsWith("new") ? "new" : (w === "absent" || w === "no" || w === "not present") ? "absent" : "known";
  return { status, control: clean(m[2]) };
}
const SCREEN_WORD: Record<Exclude<ScreenStatus, "not_documented">, string> = { done: "Done", not_done: "Not done", due: "Due" };
function screenToText(v: OpdVisit, key: "foot" | "fundus" | "urineAcr"): string {
  const e = v.specialtyData.medicine?.screening[key];
  if (!e || e.status === "not_documented") return "";
  return `${SCREEN_WORD[e.status]}${e.detail ? ` — ${e.detail}` : ""}`;
}
function parseScreen(text: string): { status: ScreenStatus; detail: string | null } {
  const t = text.trim();
  if (!t) return { status: "not_documented", detail: null };
  const m = /^(done|not done|due)\b\s*[—:-]?\s*(.*)$/i.exec(t);
  if (!m) return { status: "done", detail: t };
  const w = m[1].toLowerCase();
  return { status: w === "due" ? "due" : w === "not done" ? "not_done" : "done", detail: clean(m[2]) };
}

// ── Field catalogue ───────────────────────────────────────────
export type OpdFieldKey = string; // see opdFieldLabel for the forms

export function opdFieldLabel(key: OpdFieldKey, v?: OpdVisit): string {
  const fixed: Record<string, string> = {
    cc: "Chief complaint", hpi: "History of presenting illness", since: "Since last visit", past: "Past medical history",
    meds: "Current medications", stopped: "Stopped medicines", allergies: "Allergies", vitals: "Vitals", reports: "Reports reviewed",
    dx: "Diagnosis", ddx: "Differential diagnosis", inv: "Investigations ordered", advice: "Advice", redflags: "Red flags",
    referral: "Referral", review: "Review / follow-up", rxNew: "New prescription line",
  };
  if (fixed[key]) return fixed[key];
  const [kind, a, b] = key.split(":");
  if (kind === "exam") return `Examination — ${EXAM_SYSTEMS.find((s) => s.id === a)?.label || a}`;
  if (kind === "chronic") return CHRONIC_ITEMS.find((c) => c.key === a)?.label || a;
  if (kind === "target") return `Target ${a === "bp" ? "BP" : a === "hba1c" ? "HbA1c" : "LDL"}`;
  if (kind === "screen") return SCREEN_ITEMS.find((s) => s.key === a)?.label || a;
  if (kind === "rx") {
    const line = v?.rx.find((r) => r.id === a);
    return `${line?.drug || "Prescription"} — ${RX_FIELD_LABEL[b as RxField] || b}`;
  }
  return key;
}

/** The text an edit box shows for this field ("" = not documented). */
export function getOpdField(v: OpdVisit, key: OpdFieldKey): string {
  const c = v.core;
  switch (key) {
    case "cc": return c.chiefComplaint || "";
    case "hpi": return c.hpi || "";
    case "since": return c.sinceLastVisit || "";
    case "past": return c.pastHistory || "";
    case "referral": return c.referral || "";
    case "review": return c.review.text || "";
    case "meds": return c.currentMeds.map((m) => m.text).join("\n");
    case "stopped": return c.stoppedMeds.join("\n");
    case "allergies": return allergiesToText(v);
    case "vitals": return c.vitals.map(obsToLine).join("\n");
    case "reports": return c.reports.map(obsToLine).join("\n");
    case "dx": return c.diagnoses.filter((d) => d.status === "active").map(dxToLine).join("\n");
    case "ddx": return c.differentials.join("\n");
    case "inv": return c.investigationsOrdered.join("\n");
    case "advice": return c.advice.join("\n");
    case "redflags": return c.redFlags.join("\n");
    case "rxNew": return "";
  }
  const [kind, a, b] = key.split(":");
  if (kind === "exam") {
    const e = c.exam[a as OpdExamSystem];
    return e && e.status === "documented" ? e.text || "" : "";
  }
  if (kind === "chronic") return chronicToText(v, a as ChronicKey);
  if (kind === "target") return (v.specialtyData.medicine?.targets as any)?.[a] || "";
  if (kind === "screen") return screenToText(v, a as "foot" | "fundus" | "urineAcr");
  if (kind === "rx") {
    const line = v.rx.find((r) => r.id === a);
    return line ? ((line as any)[b] as string | null) || "" : "";
  }
  return "";
}

/**
 * Change one Rx field. Any change clears the line's confirmation; a different drug also clears the
 * allergy override (it was given for the old drug). Exported so the Rx tab uses exactly the same rule.
 */
export function editRxField(line: OpdRxLine, field: RxField, value: string): OpdRxLine {
  const val = field === "drug" ? value.trim() : clean(value);
  const before = (line as any)[field] ?? (field === "drug" ? "" : null);
  if ((before || "") === (val || "")) return line;
  const next: OpdRxLine = { ...line, [field]: field === "drug" ? (val || "") : val } as OpdRxLine;
  next.confirmed = false;
  next.confirmedAt = null;
  if (field === "drug") next.allergyOverride = null;
  return next;
}

/** Resolve "<x> not stated" flags of a line once its required fields are present. */
function resolveRxFlags(v: OpdVisit, line: OpdRxLine) {
  if (rxMissing(line).length) return;
  const keys = [line.asDictated, line.drug].map((x) => lc(x || "")).filter(Boolean);
  for (const f of v.flags) {
    if (!f.resolved && keys.includes(lc(f.order)) && /not stated$/i.test(f.issue)) f.resolved = true;
  }
}

/** EMR export section each field prints in (see buildOpdEmrSections). */
export function emrSectionFor(key: OpdFieldKey): string | null {
  const fixed: Record<string, string> = {
    cc: "history", hpi: "history", since: "history", past: "history", meds: "meds", stopped: "meds", allergies: "allergies",
    vitals: "vitals", reports: "reports", dx: "assessment", ddx: "differentials", inv: "investigations", advice: "advice",
    redflags: "redflags", referral: "referral", review: "review", rxNew: "rx",
  };
  if (fixed[key]) return fixed[key];
  const kind = key.split(":")[0];
  return kind === "exam" ? "exam" : kind === "rx" ? "rx" : (kind === "chronic" || kind === "target" || kind === "screen") ? "medicine" : null;
}

/** Write one edited field into a copy of the visit. Returns the new visit and whether anything changed. */
export function setOpdField(visit: OpdVisit, key: OpdFieldKey, value: string, now = new Date()): { next: OpdVisit; changed: boolean } {
  if (getOpdField(visit, key) === value.replace(/\s+$/, "") && key !== "rxNew") return { next: visit, changed: false };
  const v = clone(visit);
  const c = v.core;
  const text = clean(value);
  const nowIso = now.toISOString();
  switch (key) {
    case "cc": c.chiefComplaint = text; break;
    case "hpi": c.hpi = text; break;
    case "since": c.sinceLastVisit = text; break;
    case "past": c.pastHistory = text; break;
    case "referral": c.referral = text; break;
    case "review": c.review = { text, date: computeReviewDate(text, v.visitDate) }; break;
    case "meds": {
      const prev = c.currentMeds;
      c.currentMeds = lines(value).map((t) => {
        const old = prev.find((m) => lc(m.text) === lc(t));
        return old ? old : { id: newId("med"), text: t, carried: false };
      });
      break;
    }
    case "stopped": c.stoppedMeds = lines(value); break;
    case "allergies": {
      const ls = lines(value);
      if (!ls.length) c.allergies = { status: "not_documented", items: [], carried: false };
      else if (ls.length === 1 && NKDA_RE.test(ls[0])) c.allergies = { status: "nkda", items: [], carried: false };
      else c.allergies = { status: "documented", items: ls.filter((l) => !NKDA_RE.test(l)), carried: false };
      break;
    }
    case "vitals": c.vitals = linesToObs(value, c.vitals, "vt"); break;
    case "reports": c.reports = linesToObs(value, c.reports, "lab"); break;
    case "dx": c.diagnoses = linesToDx(value, c.diagnoses); break;
    case "ddx": c.differentials = lines(value); break;
    case "inv": c.investigationsOrdered = lines(value); break;
    case "advice": c.advice = lines(value); break;
    case "redflags": c.redFlags = lines(value); break;
    case "rxNew": {
      const drug = value.trim();
      if (!drug) return { next: visit, changed: false };
      v.rx.push({
        id: newId("rx"), drug, dose: null, route: null, frequency: null, duration: null, foodTiming: null,
        instructions: null, asDictated: null, confirmed: false, confirmedAt: null, allergyOverride: null,
      });
      break;
    }
    default: {
      const [kind, a, b] = key.split(":");
      if (kind === "exam" && c.exam[a as OpdExamSystem]) {
        c.exam[a as OpdExamSystem] = text
          ? { status: "documented", text, source: "manual", reason: null, confirmedAt: nowIso }
          : { status: "not_documented", text: null, source: null, reason: null, confirmedAt: null };
      } else if (kind === "chronic" && v.specialtyData.medicine) {
        const p = parseChronic(value);
        v.specialtyData.medicine.chronic[a as ChronicKey] = { status: p.status, control: p.control, carried: false };
      } else if (kind === "target" && v.specialtyData.medicine && (a === "bp" || a === "hba1c" || a === "ldl")) {
        v.specialtyData.medicine.targets[a] = text;
      } else if (kind === "screen" && v.specialtyData.medicine && (a === "foot" || a === "fundus" || a === "urineAcr")) {
        v.specialtyData.medicine.screening[a] = parseScreen(value);
      } else if (kind === "rx" && (RX_FIELDS as readonly string[]).includes(b)) {
        const i = v.rx.findIndex((r) => r.id === a);
        if (i < 0) return { next: visit, changed: false };
        if (b === "drug" && !value.trim()) { v.rx.splice(i, 1); break; } // clearing the drug removes the line
        v.rx[i] = editRxField(v.rx[i], b as RxField, value);
        resolveRxFlags(v, v.rx[i]);
      } else {
        return { next: visit, changed: false };
      }
    }
  }
  // A wording override saved earlier on the Preview tab would hide this structured edit in the export:
  // the doctor's latest edit wins, so that section goes back to being generated from the structured data.
  const sec = emrSectionFor(key);
  if (sec && v.emrEdits && typeof v.emrEdits[sec] === "string") {
    const m = { ...v.emrEdits };
    delete m[sec];
    v.emrEdits = m;
  }
  v.updatedAt = nowIso;
  return { next: refreshBadges(v), changed: true };
}

// ── Cumulative "Add more" merge ───────────────────────────────
export interface PreviewConflict {
  key: OpdFieldKey;
  label: string;
  mine: string;      // the clinician's edited value (kept)
  proposed: string;  // what the new dictation would make it
}

/** True when `proposed` keeps every line of `mine` unchanged and in order, and only adds lines / text after it. */
export function onlyAdds(mine: string, proposed: string): boolean {
  if (!mine.trim()) return true; // the doctor had cleared it; new dictation documents it — still shown in the preview
  if (proposed.startsWith(mine)) return true;
  const a = mine.split("\n").map(lc).filter(Boolean);
  const b = proposed.split("\n").map(lc).filter(Boolean);
  let j = 0;
  for (const line of b) if (j < a.length && line === a[j]) j++;
  return j === a.length && b.length >= a.length;
}

/**
 * Apply ONE new dictation's extraction onto the reviewed draft (never re-extracts earlier dictations).
 * Fields the clinician edited in this preview are protected: if the new dictation would change them, the
 * edited value is kept and a conflict is returned for the clinician to decide. Everything else merges via
 * the existing applyExtraction() rules (duplicates skipped, serial measurements kept).
 */
export function mergeDictationIntoDraft(
  draft: OpdVisit, ext: OpdExtraction, editedKeys: Set<OpdFieldKey>, now = new Date(),
): { next: OpdVisit; conflicts: PreviewConflict[] } {
  let next = applyExtraction(draft, ext, now);
  const conflicts: PreviewConflict[] = [];
  for (const key of editedKeys) {
    const mine = getOpdField(draft, key);
    const proposed = getOpdField(next, key);
    if (mine === proposed) continue;
    if (onlyAdds(mine, proposed)) continue; // new dictation only ADDED to the edited field — nothing of the edit is lost
    if (key.startsWith("rx:") && !next.rx.some((r) => r.id === key.split(":")[1])) continue;
    conflicts.push({ key, label: opdFieldLabel(key, draft), mine, proposed });
    next = setOpdField(next, key, mine, now).next; // keep the clinician's value until they decide
  }
  return { next: refreshBadges(next), conflicts };
}

/** Short one-line rendering of an Rx line for summaries (no gap markers). */
export const rxSummary = (r: OpdRxLine) => rxLineText(r, { markGaps: false }) || r.drug;