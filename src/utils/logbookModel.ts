/** Universal ER portfolio mapping. Pure, deterministic; never calls AI. */
import type { LogbookEntry, LogbookProcedureEvent } from "../types.ts";
import { getAgeStage } from "./ageLabel.ts";
import { getTriageDisplay } from "./triageScale.ts";

export const LOGBOOK_SCHEMA = 2;
const procedureNames: Record<string, string> = {
  foleys: "Foley catheterization", foley_catheter: "Foley catheterization",
  ng_tube: "NG tube placement", ryles_tube: "NG tube placement",
  intubation: "Endotracheal intubation", rsi_intubation: "Endotracheal intubation",
  central_line: "Central venous access", arterial_line: "Arterial line insertion",
  suturing: "Wound suturing", wound_suturing: "Wound suturing",
  splinting: "Splinting", reduction: "Closed reduction", closed_reduction: "Closed reduction",
  cpr: "CPR", defib: "Defibrillation / cardioversion", defibrillation: "Defibrillation",
  synchronized_cardioversion: "Synchronized cardioversion", nebulization: "Nebulization",
  iv_access: "IV cannulation", abg_punch: "ABG sampling", gastric_lavage: "Gastric lavage",
  irrigation: "Wound irrigation", wound_irrigation: "Wound irrigation",
  short_arm_slab: "Short arm slab", long_arm_slab: "Long arm slab", short_leg_slab: "Short leg slab",
  long_leg_slab: "Long leg slab", joint_reduction: "Joint reduction", procedural_sedation: "Procedural sedation",
  chest_tube: "Chest tube insertion", needle_thoracostomy: "Needle thoracostomy",
  intraosseous_access: "Intraosseous access", abscess_incision_drainage: "Abscess drainage",
  foreign_body_removal: "Foreign body removal", epistaxis_packing: "Epistaxis packing",
  transcutaneous_pacing: "Transcutaneous pacing", lumbar_puncture: "Lumbar puncture",
  thoracentesis: "Thoracentesis", paracentesis: "Paracentesis",
  "12_lead_ecg": "12-lead ECG", ecg: "12-lead ECG", ultrasound: "Ultrasound / POCUS",
};
const text = (v: unknown): string => typeof v === "string" ? v.trim() : "";
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Allowlisted short labels only; remove known identifiers. Not a full de-ID guarantee. */
export function safeClinicalLabel(v: unknown, c: any): string | null {
  let s = text(v);
  if (!s) return null;
  // Do not copy narrative-sized strings or multiline notes into the personal portfolio.
  if (s.length > 240 || /[\r\n]/.test(s)) return null;
  for (const raw of [c?.patient?.name, c?.patient?.uhid, c?.patient?.phone, c?.patient?.address, c?.patient?.id]) {
    const x = text(raw);
    if (x.length >= 2) s = s.replace(new RegExp(escapeRe(x), "gi"), "[redacted]");
  }
  s = s.replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, "[redacted]")
       .replace(/\b(?:MRD|MRN|UHID|patient\s*id)\s*[:#-]?\s*[\w-]+/gi, "[redacted]")
       .replace(/\b\d{7,}\b/g, "[redacted]");
  return s || null;
}

export function shouldSyncCaseToUserLogbook(c: any, uid: string, _email?: string | null): boolean {
  if (!c || !uid || !text(c.id) || c.id.startsWith("trial-")) return false;
  if (c.workspaceType === "individual") return c.ownerUid === uid;
  if (c.workspaceType === "hospital") return c.createdByUid === uid || c.currentAssigneeUid === uid;
  return false; // uncertain legacy identity never becomes a new confirmed record automatically
}
export function hasLogbookConfirmation(c: any, uid: string): boolean {
  return Boolean(uid && c?.logbookConfirmedBy?.[uid] === true &&
    (c.workspaceType === "hospital" || (c.workspaceType === "individual" && c.ownerUid === uid)));
}

function dateOnly(v: unknown): string | null {
  if (typeof v !== "string" || !v.trim()) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const d = new Date(v + "T00:00:00Z");
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
  }
  // Use IST for explicit timestamp values; no guessed date for absent/ambiguous data.
  if (!/^\d{4}-\d{2}-\d{2}T/.test(v)) return null;
  const d = new Date(v);
  if (!Number.isFinite(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", {timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit"}).formatToParts(d);
  const part = (k: string) => parts.find(p => p.type === k)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}
function ageYears(c: any): number | null {
  const p = c?.patient || {};
  if (typeof p.age === "number" && Number.isFinite(p.age) && p.age >= 0 && p.age <= 130) return p.age;
  if (typeof p.age !== "string") return null;
  const m = p.age.trim().match(/^(\d{1,3})(?:\s*(years?|yrs?|y|months?|mo|weeks?|w|days?|d|hours?|hr))?$/i);
  if (!m) return null;
  const n = Number(m[1]); const unit = (m[2] || "y").toLowerCase();
  if (unit.startsWith("mo")) return Math.floor(n / 12);
  if (unit.startsWith("w")) return Math.floor(n / 52);
  if (unit.startsWith("d")) return Math.floor(n / 365);
  if (unit.startsWith("h")) return Math.floor(n / 8760);
  return n <= 130 ? n : null;
}
function procedureEvents(c: any): LogbookProcedureEvent[] {
  const result: LogbookProcedureEvent[] = [];
  const used = new Set<string>(); const noteNames = new Set<string>();
  for (const n of Array.isArray(c.procedureNotes) ? c.procedureNotes : []) {
    if (n?.status !== "completed" || !text(n.id)) continue;
    const id = `note:${n.id}`;
    const name = Object.prototype.hasOwnProperty.call(procedureNames, n.procedureType) ? procedureNames[n.procedureType] : undefined;
    if (!name || used.has(id)) continue;
    used.add(id); noteNames.add(name);
    result.push({ id, name, source: "note", date: dateOnly(n.metadata?.date) });
  }
const raw = Array.isArray(c.proceduresChecked) ? c.proceduresChecked : (Array.isArray(c.procedures) ? c.procedures : []);
  for (const p of raw) {
    if (typeof p !== "string") continue;
    const k = p.toLowerCase().trim().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    const name = (Object.prototype.hasOwnProperty.call(procedureNames, k) ? procedureNames[k] : undefined) || Object.values(procedureNames).find(x => x.toLowerCase() === p.trim().toLowerCase());
    if (!name || noteNames.has(name)) continue;
    const id = `check:${name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`;
    if (used.has(id)) continue;
    used.add(id); result.push({id, name, source: "checklist", date: null});
  }
  // Exact known procedure names in otherProcedures are usable as exposure; unknown free text is flagged, not copied.
  for (const p of text(c.otherProcedures).split(/[,;\n]/)) {
    const name = Object.values(procedureNames).find(x => x.toLowerCase() === p.trim().toLowerCase());
    if (!name || result.some(r => r.name === name)) continue;
    result.push({id: `other:${name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`, name, source: "other", date: null});
  }
  return result;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_");
/**
 * Keeps a clinician's confirmed participation when a procedure's event id changes (a checklist tick later gets a detailed
 * procedure note, or the reverse). Carried over ONLY when the name matches exactly one current event, so two genuinely
 * separate procedures of the same name are never merged. Entries for events that no longer exist are kept untouched.
 */
export function reconcileParticipation(
  events: LogbookProcedureEvent[],
  previous?: LogbookEntry["procedureParticipation"]
): NonNullable<LogbookEntry["procedureParticipation"]> {
  const out: NonNullable<LogbookEntry["procedureParticipation"]> = { ...(previous || {}) };
  const byName = new Map<string, LogbookProcedureEvent[]>();
  for (const e of events) byName.set(e.name, [...(byName.get(e.name) || []), e]);
  for (const [name, list] of byName) {
    if (list.length !== 1) continue;
    const ev = list[0];
    if (out[ev.id]) continue;
    const s = slug(name);
    const prior = [`check:${s}`, `other:${s}`].map(k => out[k]).find(Boolean);
    if (prior) out[ev.id] = prior;
  }
  return out;
}

/** Possible patient identifiers in free text a clinician types into a personal note. Advisory: it cannot prove anonymity. */
export function findIdentifierRisk(v: unknown): string | null {
  const s = typeof v === "string" ? v : "";
  if (!s.trim()) return null;
  if (/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/.test(s)) return "an email address";
  if (/\b(?:MRD|MRN|UHID|IP\s*no|OP\s*no|patient\s*id|aadhaar|aadhar)\b/i.test(s)) return "a hospital or patient number";
  if (/(?:\+?\d[\s-]?){7,}/.test(s.replace(/\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/g, ""))) return "a long number (phone or record number)";
  if (/\b(?:Mr|Mrs|Ms|Miss|Master|Baby|Smt|Shri|Sri)\.?\s+[A-Z][a-z]{2,}/.test(s)) return "a patient's name";
  return null;
}

export function buildLogbookEntryFromCase(c: any, uid: string, old?: LogbookEntry): LogbookEntry {
  const now = new Date().toISOString();
  const age = ageYears(c);
  const p = c.patient || {};
  const stage = getAgeStage(age, p.ageMonths, p.ageDays);
  const cat = text(p.triageCategory || c.vitals?.triageCategory || c.triageCategory);
  const level = [1,2,3,4,5].includes(p.triageLevel) ? p.triageLevel : null;
  const triage = cat || level ? getTriageDisplay({triageCategory: cat || null, triageLevel: level}) : null;
  const legacyCat = /^P[123]\b/i.test(cat) ? cat : null;
  const type = p.caseType === "Medical" || p.caseType === "Trauma" ? p.caseType : null;
  const final = c.dischargeInfo?.summaryStatus === "FINALIZED" ? safeClinicalLabel(c.dischargeInfo?.primaryDiagnosis, c) : null;
  const provisional = safeClinicalLabel(c.provisionalPrimaryDiagnosis, c);
  const validDispositions = ["Discharge", "Admit", "Refer", "LAMA", "Absconded", "Death", "ER Observation"];
  const rawDisposition = text(c.dispositionDetails?.dispositionType);
  const disposition = validDispositions.includes(rawDisposition) ? rawDisposition : null;
  const history = old?.schemaVersion === LOGBOOK_SCHEMA ? old : undefined;
  const dateSeen = dateOnly(p.dateOpened) || dateOnly(c.dateSeen) || dateOnly(c.arrivalDateTime) || dateOnly(c.createdAt) || dateOnly(c.savedTime);
  const events = procedureEvents(c);
  const participation = reconcileParticipation(events, old?.procedureParticipation);
  const keepGender = ["male", "female", "other", "intersex", "unknown", "not documented"].includes(text(p.gender).toLowerCase()) ? text(p.gender) : null;
  return {
    schemaVersion: LOGBOOK_SCHEMA, entryId: `${uid}_${c.id}`, ownerUid: uid, sourceCaseId: c.id,
    sourceType: c.workspaceType === "individual" ? "individual" : "hospital",
    hospitalIdAtTime: history ? (history.hospitalIdAtTime ?? null) : (text(c.hospitalId) || null),
    hospitalNameAtTime: history ? (history.hospitalNameAtTime ?? null) : (text(c.hospitalName || c.hospitalLabel || c.workplaceName) || null),
    roleAtTime: history ? (history.roleAtTime ?? null) : (c.lastEditedBy === uid ? (text(c.lastEditedByRole) || null) : c.createdByUid === uid ? (text(c.createdByRole) || null) : null),
    dateSeen: history?.dateSeen || dateSeen || "unknown",
    ageGroup: age === null ? "unknown" : age <= 16 ? "pediatric" : "adult",
    ageBand: stage.stage,
    gender: keepGender || undefined,
    triageCategory: legacyCat || undefined,
    triageLevel: triage?.level ?? null,
    caseCategory: type || "Not documented",
    provisionalDiagnosis: provisional, finalDiagnosis: final,
    documentedDifferentials: safeClinicalLabel(c.provisionalDifferentialDiagnoses, c),
    disposition, procedureEvents: events,
    proceduresPerformed: [], // never infer personal performance from a case-level checklist
    otherProceduresNeedReview: Boolean(text(c.otherProcedures) || (Array.isArray(c.proceduresChecked) && c.proceduresChecked.some((x: any) => typeof x !== "string" || !procedureNames[x]))),
    clinicalRole: old?.clinicalRole || "Not confirmed",
    clinicalSystem: old?.clinicalSystem || "Not classified",
    procedureParticipation: participation,
    learningPoints: text(old?.learningPoints), skills: Array.isArray(old?.skills) ? old.skills.filter(x => typeof x === "string") : [],
    supervisorLabel: text(old?.supervisorLabel),
    createdAt: history?.createdAt || old?.createdAt || now, updatedAt: now,
  };
}

export function logbookTriageLabel(e: LogbookEntry): string {
  if (e.triageLevel && [1,2,3,4,5].includes(e.triageLevel)) {
    return getTriageDisplay({triageLevel: e.triageLevel, triageCategory: e.triageCategory || null}).label;
  }
  return /^P[123]\b/i.test(e.triageCategory || "") ? `${e.triageCategory} (legacy)` : "Not documented";
}

export function csvCell(v: unknown): string {
  let s = v == null ? "" : String(v);
  if (/^[\s\uFEFF]*[=+\-@\t\r\n]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
}