/**
 * ErMate — OPD Mode pure logic (no Firebase, no React). Tested by verify_opd_mode.ts.
 *
 * Safety rules implemented here:
 *  - Rule 8: empty = null / "Not documented". No clinical defaults — never a dose, frequency, duration,
 *    route or food timing that was not said. "No known allergies" only when dictated.
 *  - Identity: no name / UHID / phone. Random follow-up code links visits; no code = no link.
 *  - Rx: every line needs the doctor's tick; a tick needs dose + frequency + duration (+ route for injections).
 *    Allergy match → red warning; printing needs an override reason. Paediatric (≤ 16) Rx needs weight.
 *  - Attested-normal expansion only for CVS / RS / abdomen — never general, neuro, MSK, skin.
 *  - Follow-up visits carry diagnoses, current meds, allergies and chronic status as "carried — confirm".
 *    Vitals, exam, reports, Rx, advice and review are NEVER carried.
 */

import type {
  ChronicKey, DxTrend, OpdAllergies, OpdCoreSections, OpdExamEntry, OpdExamSystem, OpdExtraction, OpdFlag,
  OpdObservation, OpdRxLine, OpdSpecialty, OpdVisit, OpdVisitType,
} from "./opdTypes";
import { CHRONIC_ITEMS, MEDICINE_BLOCK_ID, SCREEN_ITEMS, emptySpecialtyData } from "./opdSpecialty";

// Locked rule: paediatric = age 0–16 INCLUSIVE — identical to ER's recomputeIsPediatric()
// (NewPatientEntryMenu.tsx: ageYears <= PEDIATRIC_AGE_CUTOFF). Audit P0-05, 1 Dec 2026: OPD used "< 16".
export const PEDIATRIC_AGE_CUTOFF = 16;
export const isPaediatric = (age: number | null | undefined) => typeof age === "number" && Number.isFinite(age) && age <= PEDIATRIC_AGE_CUTOFF;

// ── ids ───────────────────────────────────────────────────────
let idCounter = 0;
export function newId(prefix = "o"): string {
  idCounter = (idCounter + 1) % 1_000_000;
  return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export const clean = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!t) return null;
  if (/^(null|undefined|n\/?a|none|not documented|not mentioned|not stated|unknown|-|—|\[.*insert.*\])$/i.test(t)) return null;
  return t;
};
const lc = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

// ── Patient code (printed on the Rx slip) ─────────────────────
/**
 * Format (from 1 Dec 2026):  CLINIC-DDMMYY-XXX   e.g. MED-011226-K7Q
 *   CLINIC = the clinic's short code (2–4 letters), DDMMYY = first-visit date, XXX = 3 random characters.
 * It carries NO patient information — only where and when the code was issued — and is never derived
 * from name, UHID or phone. Stored without dashes ("MED011226K7Q") as the opdPatients doc id.
 * Older 6-character codes ("K7Q-3MX") are still accepted.
 */
export const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L in the random part
export const CODE_RANDOM_LENGTH = 3;
export const CODE_LENGTH = 6; // legacy random-only codes
const NEW_CODE_RE = /^([A-Z]{2,4})(\d{6})([A-HJKMNP-Z2-9]{3})$/;
const LEGACY_CODE_RE = /^[A-HJKMNP-Z2-9]{6}$/;

function randomIndex(max: number): number {
  const c = (globalThis as any).crypto;
  if (c?.getRandomValues) {
    const buf = new Uint32Array(1);
    // rejection sampling to avoid modulo bias
    const limit = Math.floor(0xffffffff / max) * max;
    do { c.getRandomValues(buf); } while (buf[0] >= limit);
    return buf[0] % max;
  }
  return Math.floor(Math.random() * max);
}

const randomChars = (n: number) => {
  let out = "";
  for (let i = 0; i < n; i++) out += CODE_ALPHABET[randomIndex(CODE_ALPHABET.length)];
  return out;
};

/** Default short code per specialty, used when a clinic has none of its own. */
export const SPECIALTY_SHORT_CODES: Record<OpdSpecialty, string> = {
  GEN_MED: "MED", PAEDS: "PED", OBG: "OBG", GEN_SURG: "SUR", ORTHO: "ORT", UROLOGY: "URO", NEUROSURGERY: "NSU",
  CTVS_VASCULAR: "CTV", PLASTICS: "PLS", SURG_ONC: "SON", MED_ONC: "ONC", RAD_ONC: "RON", NEPHRO: "NEP", NEURO: "NEU",
  CARDIO: "CAR", PSYCH: "PSY", DERM: "DER", ENT: "ENT", OPHTHAL: "EYE", OTHER: "OPD",
};

/** "med" / "Med 2" → "MED"; invalid → null. 2–4 letters only. */
export function normalizeClinicCode(input: string | null | undefined): string | null {
  const c = (input || "").toUpperCase().replace(/[^A-Z]/g, "");
  return c.length >= 2 && c.length <= 4 ? c : null;
}

export function clinicCodeFor(clinic: { code?: string | null; specialty: OpdSpecialty }): string {
  return normalizeClinicCode(clinic.code) || SPECIALTY_SHORT_CODES[clinic.specialty] || "OPD";
}

/** New patient code for this clinic and date. Returns the stored form, e.g. "MED011226K7Q". */
export function generateFollowUpCode(clinicCode = "OPD", date = new Date()): string {
  const cc = normalizeClinicCode(clinicCode) || "OPD";
  const dd = String(date.getDate()).padStart(2, "0");
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const yy = String(date.getFullYear() % 100).padStart(2, "0");
  return `${cc}${dd}${mm}${yy}${randomChars(CODE_RANDOM_LENGTH)}`;
}

/** Stored → display: "MED011226K7Q" → "MED-011226-K7Q"; legacy "K7Q3MX" → "K7Q-3MX". */
export function formatFollowUpCode(raw: string): string {
  const m = NEW_CODE_RE.exec(raw || "");
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  if (LEGACY_CODE_RE.test(raw || "")) return `${raw.slice(0, 3)}-${raw.slice(3)}`;
  return raw;
}

/** Typed / spoken → stored. Accepts "med-011226-k7q", "MED 011226 K7Q", legacy "k7q-3mx". null = not a valid code. */
export function normalizeFollowUpCode(input: string): string | null {
  const raw = (input || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (NEW_CODE_RE.test(raw) || LEGACY_CODE_RE.test(raw)) return raw;
  return null;
}

// ── Dates ─────────────────────────────────────────────────────
export function localDateKey(d = new Date()): string {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

function parseDateKey(key: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key || "");
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

const WORD_NUM: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12,
};

/**
 * "review after 2 weeks" → visit date + 14 days. "1 month" → same day next month.
 * "with reports", "SOS", "if needed" → null (stays as text). Never guesses.
 */
export function computeReviewDate(text: string | null, visitDate: string): string | null {
  const t = (text || "").toLowerCase();
  const base = parseDateKey(visitDate);
  if (!t || !base) return null;
  if (/\bfortnight\b/.test(t)) { base.setDate(base.getDate() + 14); return localDateKey(base); }
  const m = /\b(\d{1,3}|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*(day|days|week|weeks|wk|wks|month|months|mo)\b/.exec(t);
  if (!m) return null;
  const n = /^\d+$/.test(m[1]) ? Number(m[1]) : WORD_NUM[m[1]];
  if (!n || n > 366) return null;
  const unit = m[2];
  if (unit.startsWith("day")) base.setDate(base.getDate() + n);
  else if (unit.startsWith("w")) base.setDate(base.getDate() + n * 7);
  else {
    const day = base.getDate();
    base.setDate(1);
    base.setMonth(base.getMonth() + n);
    const last = new Date(base.getFullYear(), base.getMonth() + 1, 0).getDate();
    base.setDate(Math.min(day, last));
  }
  return localDateKey(base);
}

// ── Exam ──────────────────────────────────────────────────────
export const EXAM_SYSTEMS: { id: OpdExamSystem; label: string }[] = [
  { id: "general", label: "General" },
  { id: "cardiovascular", label: "Cardiovascular" },
  { id: "respiratory", label: "Respiratory" },
  { id: "abdomen", label: "Abdomen" },
  { id: "neurological", label: "Neurological" },
  { id: "musculoskeletal", label: "Musculoskeletal" },
  { id: "skin", label: "Skin" },
  { id: "other", label: "Other" },
];

export const OPD_NORMAL_PHRASES: Partial<Record<OpdExamSystem, string>> = {
  cardiovascular: "S1 and S2 heard. No murmur.",
  respiratory: "Bilateral equal air entry. No added sounds.",
  abdomen: "Soft, non-tender. No organomegaly.",
};

/** Systems a spoken global attestation may expand. Everything else must be said. */
export const ATTESTABLE_SYSTEMS: OpdExamSystem[] = ["cardiovascular", "respiratory", "abdomen"];

export const emptyExamEntry = (): OpdExamEntry => ({ status: "not_documented", text: null, source: null, reason: null, confirmedAt: null });

/** Core vitals an OPD visit is expected to have — missing ones show as "Not documented" and count as gaps. */
export const CORE_VITALS = ["BP", "PR", "RR", "SpO2", "Temp", "Weight"] as const;

// ── Empty / new / carry-forward ───────────────────────────────
export function emptyCore(): OpdCoreSections {
  const exam = {} as Record<OpdExamSystem, OpdExamEntry>;
  for (const s of EXAM_SYSTEMS) exam[s.id] = emptyExamEntry();
  return {
    chiefComplaint: null, hpi: null, pastHistory: null, sinceLastVisit: null,
    currentMeds: [], stoppedMeds: [],
    allergies: { status: "not_documented", items: [], carried: false },
    vitals: [], exam, reports: [], diagnoses: [], differentials: [],
    investigationsOrdered: [], advice: [], redFlags: [], referral: null,
    review: { text: null, date: null },
  };
}

export function newVisit(args: {
  clinic: { id: string; name: string; specialty: OpdSpecialty };
  patientId: string; token: number; visitType: OpdVisitType;
  ageYears: number | null; sex: "M" | "F" | "Other" | null;
  authorUid: string; authorName: string | null; now?: Date;
}): OpdVisit {
  const nowD = args.now || new Date();
  const now = nowD.toISOString();
  return {
    id: newId("visit"), clinicId: args.clinic.id, clinicName: args.clinic.name, specialty: args.clinic.specialty,
    patientId: args.patientId, token: args.token, visitDate: localDateKey(nowD), visitType: args.visitType,
    ageYears: args.ageYears, sex: args.sex, status: "draft", createdAt: now, updatedAt: now, signedAt: null,
    authorUid: args.authorUid, authorName: args.authorName,
    core: emptyCore(), specialtyData: emptySpecialtyData(args.clinic.specialty),
    rx: [], flags: [], printedAt: null, ccPreview: null, openFlagCount: 0, unconfirmedRxCount: 0,
  };
}

/**
 * Follow-up / report-review visit: carries the stable record from the previous visit, marked carried.
 * Previous Rx lines that were confirmed become current medications (carried). Today's measurements start empty.
 */
export function carryForwardVisit(prev: OpdVisit, args: Parameters<typeof newVisit>[0]): OpdVisit {
  const v = newVisit(args);
  const c = v.core;
  const p = prev.core;
  c.pastHistory = p.pastHistory;
  c.diagnoses = p.diagnoses.filter((d) => d.status === "active").map((d) => ({ ...d, id: newId("dx"), carried: true, trend: null }));
  const stopped = new Set(p.stoppedMeds.map(lc));
  const meds: string[] = [];
  for (const m of p.currentMeds) if (!stopped.has(lc(m.text))) meds.push(m.text);
  for (const r of prev.rx) if (r.confirmed) meds.push(rxLineText(r, { markGaps: false }));
  const seen = new Set<string>();
  c.currentMeds = meds.filter((m) => { const k = lc(m); if (seen.has(k)) return false; seen.add(k); return true; })
    .map((text) => ({ id: newId("med"), text, carried: true }));
  if (p.allergies.status !== "not_documented") c.allergies = { status: p.allergies.status, items: [...p.allergies.items], carried: true };
  if (prev.specialtyData.blockId === MEDICINE_BLOCK_ID && prev.specialtyData.medicine && v.specialtyData.medicine) {
    for (const it of CHRONIC_ITEMS) {
      const old = prev.specialtyData.medicine.chronic[it.key];
      if (old && old.status !== "not_documented") {
        // "new" last time is still the same diagnosis today; status carried, control (today's) starts empty.
        v.specialtyData.medicine.chronic[it.key] = { status: old.status === "new" ? "known" : old.status, control: null, carried: true };
      }
    }
  }
  return v;
}

// ── Prescription safety ───────────────────────────────────────
const INJECTABLE = /^\s*(inj\b|inj\.|injection)|\binjection\b|\binfusion\b/i;

/** Fields that must be present before the doctor can confirm a line. */
export function rxMissing(line: Pick<OpdRxLine, "drug" | "dose" | "route" | "frequency" | "duration">): string[] {
  const miss: string[] = [];
  if (!clean(line.dose)) miss.push("dose");
  if (!clean(line.frequency)) miss.push("frequency");
  if (!clean(line.duration)) miss.push("duration");
  if (INJECTABLE.test(line.drug || "") && !clean(line.route)) miss.push("route");
  return miss;
}

export const canConfirmRxLine = (line: OpdRxLine) => rxMissing(line).length === 0;

/**
 * Allergy classes. Conservative and NOT exhaustive (warning text says so). Same-class match only —
 * cross-reactivity (e.g. penicillin → cephalosporin) is not flagged in Phase 1.
 */
const ALLERGY_CLASSES: { id: string; label: string; triggers: RegExp; members: RegExp }[] = [
  { id: "penicillin", label: "Penicillins",
    triggers: /penicillin|amox[iy]?cillin|ampicillin|amoxiclav|augmentin|clavam|moxclav|cloxacillin|piperacillin|benzathine/,
    members: /penicillin|amox[iy]?cillin|ampicillin|amoxiclav|co-?amoxiclav|augmentin|clavam|moxclav|cloxacillin|flucloxacillin|piperacillin|benzathine|piptaz|tazobactam/ },
  { id: "cephalosporin", label: "Cephalosporins",
    triggers: /cephalosporin|\bcef|\bceph|monocef|taxim|zifi/,
    members: /\bcef|\bceph|monocef|taxim|zifi/ },
  { id: "sulfa", label: "Sulfonamides",
    triggers: /sulf|sulph|co-?trimoxazole|septran|bactrim/,
    members: /sulfamethoxazole|sulphamethoxazole|co-?trimoxazole|septran|bactrim|sulfasalazine|sulphasalazine|sulfadiazine/ },
  { id: "nsaid", label: "NSAIDs",
    triggers: /nsaid|ibuprofen|diclofenac|aceclofenac|naproxen|ketorolac|mefenamic|aspirin|etoricoxib|piroxicam|indomethacin|nimesulide|ketoprofen|celecoxib|combiflam|brufen|voveran|zerodol|ecosprin|disprin/,
    members: /ibuprofen|diclofenac|aceclofenac|naproxen|ketorolac|mefenamic|aspirin|etoricoxib|piroxicam|indomethacin|nimesulide|ketoprofen|celecoxib|combiflam|brufen|voveran|zerodol|ecosprin|disprin/ },
  { id: "fluoroquinolone", label: "Fluoroquinolones",
    triggers: /quinolone|floxacin|ciplox|levoflox/,
    members: /floxacin|ciplox|levoflox|oflox|norflox/ },
  { id: "macrolide", label: "Macrolides",
    triggers: /macrolide|azithro|clarithro|erythro|roxithro|\bazee\b/,
    members: /azithro|clarithro|erythro|roxithro|\bazee\b/ },
  { id: "opioid", label: "Opioids",
    triggers: /opioid|morphine|tramadol|codeine|tapentadol|fentanyl|pethidine|oxycodone/,
    members: /morphine|tramadol|codeine|tapentadol|fentanyl|pethidine|oxycodone/ },
];

const normDrug = (s: string) => s.toLowerCase().replace(/sulph/g, "sulf");

/** Allergy entries this Rx line may conflict with. Empty = no match found (NOT a guarantee of safety). */
export function allergyHits(line: Pick<OpdRxLine, "drug">, allergies: OpdAllergies): string[] {
  if (allergies.status !== "documented") return [];
  const drug = normDrug(line.drug || "");
  if (!drug.trim()) return [];
  const hits: string[] = [];
  for (const raw of allergies.items) {
    const a = normDrug(raw);
    if (!a.trim()) continue;
    // direct name match on a meaningful word (≥ 4 letters) either way
    const words = a.split(/[^a-z]+/).filter((w) => w.length >= 4 && !/^(allerg|allergy|allergic|drug|drugs|rash|with|from|tabs?)$/.test(w));
    const direct = words.some((w) => drug.includes(w));
    const cls = ALLERGY_CLASSES.some((c) => c.triggers.test(a) && c.members.test(drug));
    if (direct || cls) hits.push(raw);
  }
  return hits;
}

export function allergyClassLabel(allergy: string): string | null {
  const a = normDrug(allergy);
  return ALLERGY_CLASSES.find((c) => c.triggers.test(a))?.label || null;
}

const hasWeight = (v: OpdVisit) => v.core.vitals.some((o) => /^weight$/i.test(o.name) && /\d/.test(o.value));

/**
 * Prescription-safety problems that must be resolved before the visit can be SIGNED (Audit P0-04, 1 Dec 2026).
 * Previously a visit could be signed with these open; a signed visit is read-only, so the Rx slip could then
 * never print — a dead end. Now signing requires the same checks printing does.
 */
export function rxSafetyBlockers(v: OpdVisit): string[] {
  const out: string[] = [];
  const unconfirmed = v.rx.filter((r) => !r.confirmed).length;
  if (unconfirmed) out.push(`${unconfirmed} prescription ${unconfirmed === 1 ? "line is" : "lines are"} not confirmed.`);
  const allergyLines = v.rx.filter((r) => allergyHits(r, v.core.allergies).length && !clean(r.allergyOverride));
  if (allergyLines.length) out.push(`${allergyLines.length} ${allergyLines.length === 1 ? "line matches" : "lines match"} a documented allergy — add an override reason or remove.`);
  if (v.core.allergies.carried) out.push("Allergies were carried from the last visit — confirm them.");
  if (isPaediatric(v.ageYears) && v.rx.length && !hasWeight(v)) out.push("Paediatric prescription: weight not documented.");
  return out;
}

/** Everything stopping the Rx slip from printing. Empty list = may print. */
export function printBlockers(v: OpdVisit): string[] {
  const out: string[] = [];
  if (v.status !== "signed") out.push("Sign the visit note first.");
  return out.concat(rxSafetyBlockers(v));
}

/** Must be empty before the visit can be signed. */
export const signBlockers = (v: OpdVisit): string[] => {
  const out = rxSafetyBlockers(v);
  const n = (v.mergeConflicts || []).length;
  // Residual R6 (1 Dec 2026): never sign a record holding two unresolved versions of the same field.
  if (n) out.push(`${n} edit${n === 1 ? "" : "s"} conflict with a version saved on another device — choose which to keep.`);
  return out;
};

/** Signing is allowed with these (shown as warnings, not blockers). */
export function signWarnings(v: OpdVisit): string[] {
  const g = visitGapSummary(v);
  const w: string[] = [];
  if (g.openFlags) w.push(`${g.openFlags} ${g.openFlags === 1 ? "item needs" : "items need"} clarification`);
  if (g.carriedUnconfirmed) w.push(`${g.carriedUnconfirmed} carried-forward ${g.carriedUnconfirmed === 1 ? "item" : "items"} not confirmed`);
  if (v.core.allergies.status === "not_documented") w.push("Allergies not documented");
  return w;
}

// ── Display helpers ───────────────────────────────────────────
export function formatObservation(o: Pick<OpdObservation, "name" | "value" | "unit" | "time">): string {
  const isTemp = /^temp/i.test(o.name);
  let value = o.value;
  if (isTemp && /\d/.test(o.value)) value = o.unit ? `${o.value} ${o.unit}` : `${o.value} (unit not stated)`;
  else if (o.unit) value = `${o.value} ${o.unit}`;
  return `${o.name} ${value}${o.time ? ` (${o.time})` : ""}`;
}

/** One Rx line as text. Missing fields are shown, never filled. */
export function rxLineText(r: OpdRxLine, opts: { markGaps?: boolean } = {}): string {
  const markGaps = opts.markGaps !== false;
  const parts = [r.drug, r.dose, r.route, r.frequency, r.duration ? `x ${r.duration}` : null, r.foodTiming].map(clean).filter(Boolean) as string[];
  let t = parts.join(" ");
  if (clean(r.instructions)) t += ` — ${r.instructions}`;
  if (markGaps) {
    const miss = rxMissing(r);
    if (miss.length) t += ` [CLARIFY: ${miss.join(", ")} not stated]`;
  }
  return t;
}

// ── Merging an extraction into a visit ("Apply all") ──────────
const appendText = (a: string | null, b: string | null) => {
  const nb = clean(b);
  if (!nb) return a;
  if (!a) return nb;
  if (lc(a).includes(lc(nb))) return a;
  return `${a}\n${nb}`;
};
const FORM_WORDS = /^(tab|tabs|tablet|cap|caps|capsule|inj|injection|syp|syrup|susp|suspension|drops?|oint|ointment|cream|gel|inhaler|neb|sachet|continue|start|stop|stopped|tablets)$/;
/** First real drug word ("Tab Metformin 500 BD" → "metformin"), used to match the same medicine. */
export function drugKey(text: string): string | null {
  const words = lc(text).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  const w = words.find((x) => x.length >= 4 && /^[a-z]/.test(x) && !FORM_WORDS.test(x));
  return w || null;
}
const uniqPush = (list: string[], items: string[]) => {
  const seen = new Set(list.map(lc));
  for (const it of items) {
    const c = clean(it);
    if (c && !seen.has(lc(c))) { list.push(c); seen.add(lc(c)); }
  }
};

export function applyExtraction(visit: OpdVisit, ext: OpdExtraction, now = new Date()): OpdVisit {
  const nowIso = now.toISOString();
  const v: OpdVisit = JSON.parse(JSON.stringify(visit));
  const c = v.core;

  c.chiefComplaint = appendText(c.chiefComplaint, ext.chiefComplaint);
  c.hpi = appendText(c.hpi, ext.hpi);
  c.pastHistory = appendText(c.pastHistory, ext.pastHistory);
  c.sinceLastVisit = appendText(c.sinceLastVisit, ext.sinceLastVisit);
  c.referral = appendText(c.referral, ext.referral);

  // Medications: dictated current meds confirm carried ones; stopped meds leave the current list.
  for (const m of ext.currentMeds) {
    const t = clean(m);
    if (!t) continue;
    const k = drugKey(t);
    const existing = c.currentMeds.find((x) => lc(x.text) === lc(t) || (!!k && drugKey(x.text) === k));
    if (existing) { existing.carried = false; if (lc(existing.text) !== lc(t)) existing.text = t; continue; }
    c.currentMeds.push({ id: newId("med"), text: t, carried: false });
  }
  for (const s of ext.stoppedMeds) {
    const t = clean(s);
    if (!t) continue;
    const key = drugKey(t);
    c.currentMeds = c.currentMeds.filter((m) => !(key && drugKey(m.text) === key));
    uniqPush(c.stoppedMeds, [t]);
  }

  // Allergies: NKDA only when dictated; any named allergy wins over NKDA.
  const items = ext.allergies.items.map(clean).filter(Boolean) as string[];
  if (items.length) {
    const base = c.allergies.status === "documented" ? [...c.allergies.items] : [];
    uniqPush(base, items);
    c.allergies = { status: "documented", items: base, carried: false };
  } else if (ext.allergies.nkda) {
    if (c.allergies.status !== "documented" || c.allergies.carried) c.allergies = { status: "nkda", items: [], carried: false };
  }

  // Repeated dictation (e.g. "Add more" re-stating a value) must not duplicate an observation, but genuine
  // serial measurements (different value or time) stay separate. Identity = name + value + unit + time.
  const obsKey = (o: { name: string; value: string; unit: string | null; time: string | null }) =>
    [lc(o.name), lc(o.value), lc(o.unit || ""), lc(o.time || "")].join("|");
  const seenVitals = new Set(c.vitals.map(obsKey));
  for (const o of ext.vitals) {
    const value = clean(o.value);
    if (!value) continue;
    const obs = { id: newId("vt"), name: clean(o.name) || "Other", value, unit: clean(o.unit), time: clean(o.time) };
    if (seenVitals.has(obsKey(obs))) continue;
    seenVitals.add(obsKey(obs));
    c.vitals.push(obs);
  }
  const seenReports = new Set(c.reports.map(obsKey));
  for (const o of ext.reports) {
    const value = clean(o.value); const name = clean(o.name);
    if (!value || !name) continue;
    const obs = { id: newId("lab"), name, value, unit: clean(o.unit), time: clean(o.time) };
    if (seenReports.has(obsKey(obs))) continue;
    seenReports.add(obsKey(obs));
    c.reports.push(obs);
  }

  for (const sys of Object.keys(ext.exam) as OpdExamSystem[]) {
    const text = clean(ext.exam[sys]);
    if (!text || !c.exam[sys]) continue;
    c.exam[sys] = { status: "documented", text, source: "dictated", reason: null, confirmedAt: nowIso };
  }
  if (ext.attestedNormal) {
    for (const sys of ATTESTABLE_SYSTEMS) {
      if (clean(ext.exam[sys])) continue;
      if (c.exam[sys].status === "documented" && c.exam[sys].source === "dictated") continue;
      c.exam[sys] = { status: "documented", text: OPD_NORMAL_PHRASES[sys] || null, source: "attested-normal", reason: null, confirmedAt: nowIso };
    }
  }

  for (const d of ext.diagnoses) {
    const t = clean(d.text);
    if (!t) continue;
    const existing = c.diagnoses.find((x) => lc(x.text) === lc(t));
    if (existing) {
      existing.carried = false;
      if (d.trend) existing.trend = d.trend;
      if (clean(d.icd10)) existing.icd10 = clean(d.icd10);
      continue;
    }
    c.diagnoses.push({ id: newId("dx"), text: t, icd10: clean(d.icd10), trend: d.trend, suspected: !!d.suspected, status: "active", carried: false });
  }
  uniqPush(c.differentials, ext.differentials);
  uniqPush(c.investigationsOrdered, ext.investigationsOrdered);
  uniqPush(c.advice, ext.advice);
  uniqPush(c.redFlags, ext.redFlags);

  const rv = clean(ext.review);
  if (rv) c.review = { text: rv, date: computeReviewDate(rv, v.visitDate) };

  // Prescription: every new line starts unconfirmed. Missing fields become clarification flags.
  const haveFlag = new Set(v.flags.map((f) => lc(f.order + "|" + f.issue)));
  const addFlag = (order: string, issue: string) => {
    const k = lc(order + "|" + issue);
    if (haveFlag.has(k)) return;
    haveFlag.add(k);
    v.flags.push({ id: newId("fl"), order, issue, resolved: false } as OpdFlag);
  };
  for (const r of ext.rx) {
    const drug = clean(r.drug);
    if (!drug) continue;
    const dk = drugKey(drug);
    const existing = v.rx.find((x) => lc(x.drug) === lc(drug) || (!!dk && drugKey(x.drug) === dk));
    const line: OpdRxLine = existing || {
      id: newId("rx"), drug, dose: null, route: null, frequency: null, duration: null, foodTiming: null,
      instructions: null, asDictated: null, confirmed: false, confirmedAt: null, allergyOverride: null,
    };
    // A re-dictated line updates only the fields now said, and needs re-confirming.
    for (const k of ["dose", "route", "frequency", "duration", "foodTiming", "instructions"] as const) {
      const val = clean(r[k]);
      if (val) { line[k] = val; if (existing) { existing.confirmed = false; existing.confirmedAt = null; } }
    }
    line.asDictated = appendText(line.asDictated, r.asDictated);
    if (!existing) v.rx.push(line);
    const miss = rxMissing(line);
    if (miss.length) addFlag(line.asDictated || drug, `${miss.join(", ")} not stated`);
  }
  for (const f of ext.flags) {
    const order = clean(f.order); const issue = clean(f.issue);
    if (order && issue) addFlag(order, issue);
  }

  // General Medicine block
  if (v.specialtyData.blockId === MEDICINE_BLOCK_ID && v.specialtyData.medicine) {
    const med = v.specialtyData.medicine;
    for (const key of Object.keys(ext.medicine.chronic) as ChronicKey[]) {
      const e = ext.medicine.chronic[key];
      if (!e || !med.chronic[key]) continue;
      med.chronic[key] = { status: e.status, control: clean(e.control) ?? med.chronic[key].control, carried: false };
    }
    med.targets.bp = clean(ext.medicine.targets.bp) ?? med.targets.bp;
    med.targets.hba1c = clean(ext.medicine.targets.hba1c) ?? med.targets.hba1c;
    med.targets.ldl = clean(ext.medicine.targets.ldl) ?? med.targets.ldl;
    for (const s of SCREEN_ITEMS) {
      const e = ext.medicine.screening[s.key];
      if (e) med.screening[s.key] = { status: e.status, detail: clean(e.detail) };
    }
  }

  v.updatedAt = nowIso;
  return refreshBadges(v);
}

export function refreshBadges(v: OpdVisit): OpdVisit {
  v.ccPreview = clean(v.core.chiefComplaint)?.slice(0, 140) || (v.core.diagnoses[0]?.text?.slice(0, 140) ?? null);
  v.openFlagCount = v.flags.filter((f) => !f.resolved).length;
  v.unconfirmedRxCount = v.rx.filter((r) => !r.confirmed).length;
  return v;
}

// ── Sanitise server output (never trust model JSON shape) ─────
const str = (v: unknown, max = 2000) => { const c = clean(v); return c ? c.slice(0, max) : null; };
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const strList = (v: unknown, max = 300) => arr(v).map((x) => str(x, max)).filter(Boolean) as string[];
const TRENDS: DxTrend[] = ["improving", "static", "worse"];

export function sanitizeExtraction(raw: any): OpdExtraction {
  const r = raw && typeof raw === "object" ? raw : {};
  const obs = (list: unknown) => arr(list)
    .map((o) => ({ name: str(o?.name, 60) || "", value: str(o?.value, 200) || "", unit: str(o?.unit, 30), time: str(o?.time, 40) }))
    .filter((o) => o.name && o.value);
  const exam: Partial<Record<OpdExamSystem, string>> = {};
  for (const s of EXAM_SYSTEMS) { const t = str(r.exam?.[s.id], 1000); if (t) exam[s.id] = t; }
  const chronic: OpdExtraction["medicine"]["chronic"] = {};
  for (const it of CHRONIC_ITEMS) {
    const e = r.medicine?.chronic?.[it.key];
    if (e && ["known", "new", "absent"].includes(e.status)) chronic[it.key] = { status: e.status, control: str(e.control, 300) };
  }
  const screening: OpdExtraction["medicine"]["screening"] = {};
  for (const it of SCREEN_ITEMS) {
    const e = r.medicine?.screening?.[it.key];
    if (e && ["done", "not_done", "due"].includes(e.status)) screening[it.key] = { status: e.status, detail: str(e.detail, 300) };
  }
  return {
    chiefComplaint: str(r.chiefComplaint, 500), hpi: str(r.hpi), pastHistory: str(r.pastHistory, 1000),
    sinceLastVisit: str(r.sinceLastVisit, 1000),
    currentMeds: strList(r.currentMeds), stoppedMeds: strList(r.stoppedMeds),
    allergies: { nkda: r.allergies?.nkda === true, items: strList(r.allergies?.items, 120) },
    vitals: obs(r.vitals), exam, attestedNormal: r.attestedNormal === true, reports: obs(r.reports),
    diagnoses: arr(r.diagnoses).map((d) => ({
      text: str(d?.text ?? d, 300) || "", suspected: d?.suspected === true,
      trend: TRENDS.includes(d?.trend) ? d.trend : null, icd10: str(d?.icd10, 12),
    })).filter((d) => d.text),
    differentials: strList(r.differentials),
    rx: arr(r.rx).map((x) => ({
      drug: str(x?.drug, 120) || "", dose: str(x?.dose, 60), route: str(x?.route, 30), frequency: str(x?.frequency, 60),
      duration: str(x?.duration, 60), foodTiming: str(x?.foodTiming, 60), instructions: str(x?.instructions, 200),
      asDictated: str(x?.asDictated, 300),
    })).filter((x) => x.drug),
    investigationsOrdered: strList(r.investigationsOrdered), advice: strList(r.advice, 500), redFlags: strList(r.redFlags),
    referral: str(r.referral, 300), review: str(r.review, 120),
    medicine: {
      chronic,
      targets: { bp: str(r.medicine?.targets?.bp, 60), hba1c: str(r.medicine?.targets?.hba1c, 60), ldl: str(r.medicine?.targets?.ldl, 60) },
      screening,
    },
    flags: arr(r.flags).map((f) => ({ order: str(f?.order, 300) || "", issue: str(f?.issue, 300) || "" })).filter((f) => f.order && f.issue),
  };
}

export function extractionCounts(ext: OpdExtraction) {
  return {
    history: [ext.chiefComplaint, ext.hpi, ext.pastHistory, ext.sinceLastVisit].filter(Boolean).length,
    meds: ext.currentMeds.length + ext.stoppedMeds.length,
    allergies: ext.allergies.items.length + (ext.allergies.nkda ? 1 : 0),
    vitals: ext.vitals.length,
    exam: Object.keys(ext.exam).length + (ext.attestedNormal ? 1 : 0),
    reports: ext.reports.length,
    diagnoses: ext.diagnoses.length,
    rx: ext.rx.length,
    orders: ext.investigationsOrdered.length + ext.advice.length + ext.redFlags.length,
    flags: ext.flags.length,
  };
}

// ── Gaps ──────────────────────────────────────────────────────
export function missingCoreVitals(v: OpdVisit): string[] {
  const have = new Set(v.core.vitals.map((o) => o.name.toLowerCase().replace(/[^a-z0-9]/g, "")));
  const alias: Record<string, string[]> = { bp: ["bp"], pr: ["pr", "hr", "pulse"], rr: ["rr"], spo2: ["spo2"], temp: ["temp", "temperature"], weight: ["weight", "wt"] };
  return CORE_VITALS.filter((k) => !alias[k.toLowerCase()].some((a) => have.has(a)));
}

export function visitGapSummary(v: OpdVisit) {
  const med = v.specialtyData.medicine;
  const carriedChronic = med ? Object.values(med.chronic).filter((e) => e.carried).length : 0;
  return {
    openFlags: v.flags.filter((f) => !f.resolved).length,
    unconfirmedRx: v.rx.filter((r) => !r.confirmed).length,
    carriedUnconfirmed: v.core.diagnoses.filter((d) => d.carried).length + v.core.currentMeds.filter((m) => m.carried).length
      + (v.core.allergies.carried ? 1 : 0) + carriedChronic,
    missingVitals: missingCoreVitals(v),
    examDocumented: EXAM_SYSTEMS.filter((x) => v.core.exam[x.id].status !== "not_documented").length,
  };
}

// ── Note text (Preview + Copy to EMR) ─────────────────────────
const ND = "Not documented";

export interface EmrSection { key: string; title: string; text: string; edited?: boolean }

const CHRONIC_STATUS_TEXT = { known: "Known", new: "Newly diagnosed", absent: "Absent (as stated)" } as const;
const SCREEN_STATUS_TEXT = { done: "Done", not_done: "Not done", due: "Due" } as const;

export function buildOpdEmrSections(v: OpdVisit): EmrSection[] {
  const c = v.core;
  const lines = (l: string[]) => (l.length ? l.join("\n") : ND);
  const carriedTag = " [carried forward — not yet confirmed]";

  const history: string[] = [];
  history.push(`Chief complaint: ${c.chiefComplaint || ND}`);
  history.push(`History: ${c.hpi || ND}`);
  if (v.visitType !== "NEW") history.push(`Since last visit: ${c.sinceLastVisit || ND}`);
  history.push(`Past history: ${c.pastHistory || ND}`);

  const meds: string[] = c.currentMeds.map((m) => `- ${m.text}${m.carried ? carriedTag : ""}`);
  if (c.stoppedMeds.length) meds.push(`Stopped: ${c.stoppedMeds.join(", ")}`);

  const allergies = c.allergies.status === "documented"
    ? `${c.allergies.items.join(", ")}${c.allergies.carried ? carriedTag : ""}`
    : c.allergies.status === "nkda" ? "No known drug allergies (as stated)" : ND;

  const vitals = [...c.vitals.map(formatObservation), ...missingCoreVitals(v).map((n) => `${n} ${ND.toLowerCase()}`)];

  const exam = EXAM_SYSTEMS.map(({ id, label }) => {
    const e = c.exam[id];
    if (e.status === "documented" && e.text) return `${label}: ${e.text}`;
    if (e.status === "not_assessed") return `${label}: Not assessed${e.reason ? ` (${e.reason})` : ""}`;
    if (e.status === "unable") return `${label}: Unable to assess${e.reason ? ` (${e.reason})` : ""}`;
    return null;
  }).filter(Boolean) as string[];

  const dx = c.diagnoses.filter((d) => d.status === "active").map((d, i) =>
    `${i + 1}. ${d.text}${d.icd10 ? ` (ICD-10 ${d.icd10})` : ""}${d.suspected ? " (suspected)" : ""}${d.trend ? ` — ${d.trend}` : ""}${d.carried ? carriedTag : ""}`);

  const rx = v.rx.map((r, i) => {
    const hits = allergyHits(r, c.allergies);
    return `${i + 1}. ${rxLineText(r)}${r.confirmed ? "" : " [NOT CONFIRMED]"}${hits.length ? ` [ALLERGY: ${hits.join(", ")}${r.allergyOverride ? ` — override: ${r.allergyOverride}` : ""}]` : ""}`;
  });

  const sections: EmrSection[] = [
    { key: "history", title: "HISTORY", text: history.join("\n") },
    { key: "meds", title: "CURRENT MEDICATIONS", text: lines(meds) },
    { key: "allergies", title: "ALLERGIES", text: allergies },
    { key: "vitals", title: "VITALS", text: vitals.join(", ") || ND },
    { key: "exam", title: "EXAMINATION", text: lines(exam) },
    { key: "reports", title: "REPORTS REVIEWED", text: lines(c.reports.map(formatObservation)) },
  ];

  const med = v.specialtyData.medicine;
  if (v.specialtyData.blockId === MEDICINE_BLOCK_ID && med) {
    const ml: string[] = [];
    for (const it of CHRONIC_ITEMS) {
      const e = med.chronic[it.key];
      if (e.status === "not_documented") continue;
      ml.push(`${it.label}: ${CHRONIC_STATUS_TEXT[e.status]}${e.control ? ` — ${e.control}` : ""}${e.carried ? carriedTag : ""}`);
    }
    const t = med.targets;
    if (t.bp || t.hba1c || t.ldl) ml.push(`Targets: ${[t.bp && `BP ${t.bp}`, t.hba1c && `HbA1c ${t.hba1c}`, t.ldl && `LDL ${t.ldl}`].filter(Boolean).join(", ")}`);
    for (const s of SCREEN_ITEMS) {
      const e = med.screening[s.key];
      if (e.status !== "not_documented") ml.push(`${s.label}: ${SCREEN_STATUS_TEXT[e.status]}${e.detail ? ` — ${e.detail}` : ""}`);
    }
    sections.push({ key: "medicine", title: "CHRONIC DISEASE REVIEW", text: lines(ml) });
  }

  const openFlags = v.flags.filter((f) => !f.resolved).map((f) => `[CLARIFY: ${f.order} — ${f.issue}]`);
  sections.push(
    { key: "assessment", title: "ASSESSMENT", text: lines(dx) },
    { key: "differentials", title: "DIFFERENTIAL CONSIDERATIONS", text: lines(c.differentials.map((d) => `- ${d}`)) },
    { key: "rx", title: "PRESCRIPTION", text: lines(rx) },
    { key: "investigations", title: "INVESTIGATIONS ORDERED", text: lines(c.investigationsOrdered.map((x) => `- ${x}`)) },
    { key: "advice", title: "ADVICE", text: lines(c.advice.map((x) => `- ${x}`)) },
    { key: "redflags", title: "RETURN IMMEDIATELY IF", text: lines(c.redFlags.map((x) => `- ${x}`)) },
    { key: "referral", title: "REFERRAL", text: c.referral || ND },
    { key: "review", title: "REVIEW", text: c.review.text ? `${c.review.text}${c.review.date ? ` (on ${c.review.date})` : ""}` : ND },
  );
  if (openFlags.length) sections.push({ key: "flags", title: "TO CLARIFY", text: openFlags.join("\n") });

  return sections.map((sec) => {
    const ov = v.emrEdits?.[sec.key];
    return typeof ov === "string" && ov.trim() ? { ...sec, text: ov.trim(), edited: true } : sec;
  });
}

const VISIT_TYPE_TEXT: Record<OpdVisitType, string> = { NEW: "NEW VISIT", FOLLOW_UP: "FOLLOW-UP VISIT", REPORT_REVIEW: "REPORT REVIEW" };

export function buildOpdNoteText(v: OpdVisit, doctor: { name: string | null; designation?: string | null; regNo?: string | null }): string {
  const header: string[] = [];
  if (v.status !== "signed") header.push("DRAFT — NOT SIGNED");
  header.push(`OPD NOTE · ${VISIT_TYPE_TEXT[v.visitType]}`);
  const ageSex = [v.ageYears !== null ? `${v.ageYears} y` : null, v.sex].filter(Boolean).join(" / ");
  header.push(`${v.clinicName} · Token ${v.token} · ${v.visitDate} · Patient code ${formatFollowUpCode(v.patientId)}${ageSex ? ` · ${ageSex}` : ""}`);
  const body = buildOpdEmrSections(v).map((s) => `${s.title}\n${s.text}`).join("\n\n");
  const sign = doctor.name
    ? `\n\n${v.status === "signed" ? "Signed" : "Prepared"} by: ${doctor.name}${doctor.designation ? `, ${doctor.designation}` : ""}${doctor.regNo ? ` (Reg. ${doctor.regNo})` : ""}`
    : "";
  return `${header.join("\n")}\n\n${body}${sign}`;
}