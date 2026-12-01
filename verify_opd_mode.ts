// FILE: verify_opd_mode.ts   (REPLACE WHOLE FILE — copy everything)
/**
 * OPD Mode Phase 1 — logic verification (no network, no Firebase).
 * Run: npx tsx verify_opd_mode.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  allergyHits, applyExtraction, buildOpdEmrSections, buildOpdNoteText, canConfirmRxLine, carryForwardVisit, CODE_ALPHABET,
  clinicCodeFor, computeReviewDate, drugKey, formatFollowUpCode, generateFollowUpCode, newVisit, normalizeClinicCode, normalizeFollowUpCode, printBlockers,
  rxMissing, sanitizeExtraction, signWarnings, visitGapSummary,
} from "./src/opd/opdLogic";
import { buildRxSlipHtml } from "./src/opd/opdRxSlip";
import { buildOpdTrends } from "./src/opd/opdTrends";
import { buildOpdDiscussRecord } from "./src/opd/opdDiscussContext";
import { buildOpdExtractionPrompt } from "./server/opdPrompt";
import { activeBlockFor, MEDICINE_BLOCK_ID } from "./src/opd/opdSpecialty";
import type { OpdVisit } from "./src/opd/opdTypes";

let passed = 0;
const test = (name: string, fn: () => void) => {
  try { fn(); passed++; console.log(`✓ ${name}`); } catch (e) { console.error(`✗ ${name}`); throw e; }
};

const NOW = new Date(2026, 10, 30, 10, 0, 0); // 30 Nov 2026, 10 AM
const clinic = { id: "clinic_1", name: "Medicine OPD 2", specialty: "GEN_MED" as const };
const base = (over: Partial<Parameters<typeof newVisit>[0]> = {}) => newVisit({
  clinic, patientId: "K7Q3MX", token: 23, visitType: "NEW", ageYears: 58, sex: "M", authorUid: "u1", authorName: "Dr Test", now: NOW, ...over,
});
const sign = (v: OpdVisit): OpdVisit => ({ ...v, status: "signed", signedAt: NOW.toISOString() });

// Model output shaped like a correct extraction of acceptance test 1.
const raw1 = {
  chiefComplaint: "Burning feet for 2 months",
  hpi: "Burning sensation of both feet for 2 months",
  pastHistory: null, sinceLastVisit: null,
  currentMeds: ["Metformin 500 BD", "Amlodipine 5"],
  stoppedMeds: [],
  allergies: { nkda: false, items: [] },
  vitals: [{ name: "BP", value: "150/90", unit: "mmHg", time: null }],
  exam: {}, attestedNormal: false, reports: [],
  diagnoses: [{ text: "Type 2 diabetes mellitus", suspected: false, trend: null, icd10: null }, { text: "Hypertension", suspected: false, trend: null, icd10: null }],
  differentials: ["Diabetic peripheral neuropathy"],
  rx: [{ drug: "Pregabalin", dose: null, route: null, frequency: null, duration: null, foodTiming: null, instructions: null, asDictated: "start pregabalin" }],
  investigationsOrdered: ["HbA1c", "Lipid profile"],
  advice: [], redFlags: [], referral: null, review: "after 4 weeks",
  medicine: { chronic: { DM: { status: "known", control: null }, HTN: { status: "known", control: null } }, targets: {}, screening: {} },
  flags: [{ order: "Amlodipine 5", issue: "frequency not stated" }],
};

test("Prompt carries the locked rules", () => {
  const p = buildOpdExtractionPrompt("x", "NEW", true);
  assert.match(p, /Never fill a missing field/);
  assert.match(p, /nkda": true ONLY if/);
  assert.match(p, /GENERAL MEDICINE PANEL/);
  assert.doesNotMatch(buildOpdExtractionPrompt("x", "NEW", false), /GENERAL MEDICINE PANEL/);
});

test("Medicine block is the only built block; others use the core", () => {
  assert.equal(activeBlockFor("GEN_MED")?.blockId, MEDICINE_BLOCK_ID);
  assert.equal(activeBlockFor("NEPHRO"), null);
  assert.equal(base().specialtyData.blockId, MEDICINE_BLOCK_ID);
  assert.equal(base({ clinic: { ...clinic, specialty: "NEPHRO" } }).specialtyData.blockId, "core_only");
});

test("AT1: new visit — nothing invented, Rx gaps flagged, review date calculated", () => {
  const v = applyExtraction(base(), sanitizeExtraction(raw1), NOW);
  assert.equal(v.specialtyData.medicine!.chronic.DM.status, "known");
  assert.equal(v.specialtyData.medicine!.chronic.HTN.status, "known");
  assert.equal(v.core.vitals.length, 1);
  assert.deepEqual(v.core.currentMeds.map((m) => m.text), ["Metformin 500 BD", "Amlodipine 5"]);
  assert.equal(v.rx.length, 1);
  const rx = v.rx[0];
  assert.equal(rx.dose, null); assert.equal(rx.frequency, null); assert.equal(rx.duration, null);
  assert.equal(rx.confirmed, false);
  assert.deepEqual(rxMissing(rx), ["dose", "frequency", "duration"]);
  assert.equal(canConfirmRxLine(rx), false);
  assert.ok(v.flags.some((f) => /pregabalin/i.test(f.order) && /dose, frequency, duration/.test(f.issue)));
  assert.ok(v.flags.some((f) => /Amlodipine/.test(f.order)));
  assert.deepEqual(v.core.investigationsOrdered, ["HbA1c", "Lipid profile"]);
  assert.equal(v.core.review.date, "2026-12-28");
  // Rule 8: vitals not said stay not documented; allergies not documented (NOT NKDA)
  assert.deepEqual(visitGapSummary(v).missingVitals, ["PR", "RR", "SpO2", "Temp", "Weight"]);
  assert.equal(v.core.allergies.status, "not_documented");
  const text = buildOpdEmrSections(v).map((s) => `${s.title}\n${s.text}`).join("\n");
  assert.match(text, /ALLERGIES\nNot documented/);
  assert.match(text, /Pregabalin \[CLARIFY: dose, frequency, duration not stated\] \[NOT CONFIRMED\]/);
  assert.doesNotMatch(text, /No known/);
  // print blocked: unsigned + unconfirmed
  const b = printBlockers(sign(v));
  assert.ok(b.some((x) => /not confirmed/.test(x)));
  assert.ok(signWarnings(v).some((w) => /Allergies not documented/.test(w)));
});

test("Confirming requires dose, frequency, duration (and route for injections)", () => {
  const v = applyExtraction(base(), sanitizeExtraction({ ...raw1, rx: [
    { drug: "Tab Pregabalin", dose: "75 mg", frequency: "HS", duration: "1 month", asDictated: "pregabalin 75 HS for a month" },
    { drug: "Inj Ceftriaxone", dose: "1 g", frequency: "OD", duration: "5 days" },
  ] }), NOW);
  assert.equal(canConfirmRxLine(v.rx[0]), true);
  assert.deepEqual(rxMissing(v.rx[1]), ["route"]);
});

test("Patient code: CLINIC-DDMMYY-XXX, random tail, no ambiguous characters, normalises input", () => {
  const d = new Date(2026, 11, 1);
  const seen = new Set<string>();
  for (let i = 0; i < 300; i++) {
    const c = generateFollowUpCode("MED", d);
    assert.match(c, /^MED011226[A-HJKMNP-Z2-9]{3}$/);
    seen.add(c);
  }
  assert.ok(seen.size > 250);
  assert.equal(formatFollowUpCode("MED011226K7Q"), "MED-011226-K7Q");
  assert.equal(normalizeFollowUpCode("med-011226-k7q"), "MED011226K7Q");
  assert.equal(normalizeFollowUpCode("MED 011226 K7Q"), "MED011226K7Q");
  assert.equal(normalizeFollowUpCode("MED-011226-K0Q"), null); // 0 never in the random tail
  assert.equal(normalizeFollowUpCode("MED-0112-K7Q"), null);
  // legacy 6-character codes still work
  assert.equal(formatFollowUpCode("K7Q3MX"), "K7Q-3MX");
  assert.equal(normalizeFollowUpCode("k7q-3mx"), "K7Q3MX");
  // clinic short codes
  assert.equal(normalizeClinicCode("med 2"), "MED");
  assert.equal(normalizeClinicCode("x"), null);
  assert.equal(clinicCodeFor({ specialty: "NEPHRO" }), "NEP");
  assert.equal(clinicCodeFor({ code: "ren", specialty: "NEPHRO" }), "REN");
  assert.equal(generateFollowUpCode("??", d).slice(0, 3), "OPD");
});

test("Rules: codes match the Firestore regexes, and no identity keys are stored", () => {
  const rules = readFileSync("firestore.rules", "utf8");
  assert.ok(rules.includes("^[A-Z]{2,4}[0-9]{6}[A-HJKMNP-Z2-9]{3}$"));
  assert.ok(rules.includes("^[A-HJKMNP-Z2-9]{6}$"));
  const re = /^[A-Z]{2,4}[0-9]{6}[A-HJKMNP-Z2-9]{3}$/;
  for (let i = 0; i < 200; i++) assert.ok(re.test(generateFollowUpCode("NEU", new Date())));
  const v = base();
  for (const k of ["name", "patientName", "patientLabel", "uhid", "phone"]) assert.equal(k in v, false);
});

test("AT2: follow-up carries diagnoses, meds, chronic status — never vitals, exam, Rx", () => {
  let v1 = applyExtraction(base(), sanitizeExtraction({ ...raw1,
    allergies: { nkda: false, items: ["sulfa"] },
    rx: [{ drug: "Tab Pregabalin", dose: "75 mg", frequency: "HS", duration: "1 month" }] }), NOW);
  v1.rx[0].confirmed = true;
  v1 = sign(v1);
  const later = new Date(2026, 11, 28, 10);
  const v2 = carryForwardVisit(v1, { clinic, patientId: "K7Q3MX", token: 4, visitType: "FOLLOW_UP", ageYears: 58, sex: "M", authorUid: "u1", authorName: null, now: later });
  assert.ok(v2.core.diagnoses.length === 2 && v2.core.diagnoses.every((d) => d.carried));
  assert.ok(v2.core.currentMeds.some((m) => /Pregabalin 75 mg HS x 1 month/.test(m.text) && m.carried));
  assert.equal(v2.core.allergies.carried, true);
  assert.equal(v2.specialtyData.medicine!.chronic.DM.carried, true);
  assert.equal(v2.core.vitals.length, 0);
  assert.equal(v2.rx.length, 0);
  assert.equal(v2.core.review.text, null);
  assert.ok(printBlockers(sign(v2)).some((b) => /Allergies were carried/.test(b)));
  // Trend: 2 BP points
  const v2b = applyExtraction(v2, sanitizeExtraction({ ...raw1, rx: [], vitals: [{ name: "BP", value: "138/84", unit: "mmHg" }] }), later);
  const t = buildOpdTrends([v1, v2b], ["BP"]);
  assert.deepEqual(t.find((s) => s.key === "BP_SYS")!.points.map((p) => p.value), [150, 138]);
  // Dictated current med confirms the carried one instead of duplicating it
  const metCount = v2b.core.currentMeds.filter((m) => drugKey(m.text) === "metformin").length;
  assert.equal(metCount, 1);
});

test("AT4: sulfa allergy + cotrimoxazole → red flag, print needs override", () => {
  let v = applyExtraction(base(), sanitizeExtraction({ ...raw1,
    allergies: { nkda: false, items: ["allergic to sulfa"] },
    rx: [{ drug: "Tab Cotrimoxazole", dose: "960 mg", frequency: "BD", duration: "5 days" }] }), NOW);
  assert.deepEqual(allergyHits(v.rx[0], v.core.allergies), ["allergic to sulfa"]);
  v.rx[0].confirmed = true;
  v = sign(v);
  assert.ok(printBlockers(v).some((b) => /allergy/.test(b)));
  v.rx[0].allergyOverride = "Benefit outweighs risk, discussed";
  assert.deepEqual(printBlockers(v), []);
  // brand + class matching
  assert.equal(allergyHits({ drug: "Tab Augmentin 625" }, { status: "documented", items: ["Penicillin"], carried: false }).length, 1);
  assert.equal(allergyHits({ drug: "Tab Paracetamol 650" }, { status: "documented", items: ["NSAIDs"], carried: false }).length, 0);
  assert.equal(allergyHits({ drug: "Tab Combiflam" }, { status: "documented", items: ["ibuprofen"], carried: false }).length, 1);
});

test("NKDA only when dictated; a named allergy wins", () => {
  const v = applyExtraction(base(), sanitizeExtraction({ ...raw1, allergies: { nkda: true, items: [] } }), NOW);
  assert.equal(v.core.allergies.status, "nkda");
  const v2 = applyExtraction(v, sanitizeExtraction({ ...raw1, allergies: { nkda: false, items: ["penicillin"] } }), NOW);
  assert.equal(v2.core.allergies.status, "documented");
});

test("AT5: paediatric (age 6) with Rx and no weight → print blocked", () => {
  let v = applyExtraction(base({ ageYears: 6 }), sanitizeExtraction({ ...raw1,
    rx: [{ drug: "Syp Paracetamol", dose: "5 ml", frequency: "QID", duration: "3 days" }] }), NOW);
  v.rx[0].confirmed = true;
  v = sign(v);
  assert.ok(printBlockers(v).some((b) => /weight not documented/.test(b)));
  const w = applyExtraction({ ...v, status: "draft" }, sanitizeExtraction({ ...raw1, rx: [], vitals: [{ name: "Weight", value: "20", unit: "kg" }] }), NOW);
  assert.ok(!printBlockers(sign(w)).some((b) => /weight/.test(b)));
});

test("Attested normal fills CVS/RS/abdomen only; named exception wins", () => {
  const v = applyExtraction(base(), sanitizeExtraction({ ...raw1, attestedNormal: true, exam: { abdomen: "Mild epigastric tenderness" } }), NOW);
  assert.equal(v.core.exam.cardiovascular.source, "attested-normal");
  assert.equal(v.core.exam.respiratory.source, "attested-normal");
  assert.equal(v.core.exam.abdomen.text, "Mild epigastric tenderness");
  assert.equal(v.core.exam.neurological.status, "not_documented");
  assert.equal(v.core.exam.general.status, "not_documented");
});

test("Review date parsing never guesses", () => {
  assert.equal(computeReviewDate("after 2 weeks", "2026-11-30"), "2026-12-14");
  assert.equal(computeReviewDate("review in one month", "2026-01-31"), "2026-02-28");
  assert.equal(computeReviewDate("10 days", "2026-11-30"), "2026-12-10");
  assert.equal(computeReviewDate("with reports", "2026-11-30"), null);
  assert.equal(computeReviewDate("SOS", "2026-11-30"), null);
});

test("AT7: Copy to EMR has DRAFT header when unsigned; doctor re-injected locally", () => {
  const v = applyExtraction(base(), sanitizeExtraction(raw1), NOW);
  const t = buildOpdNoteText(v, { name: "Dr A", designation: "Consultant", regNo: "TCMC 123" });
  assert.match(t, /^DRAFT — NOT SIGNED/);
  assert.match(t, /Patient code K7Q-3MX/);
  assert.match(t, /Prepared by: Dr A, Consultant \(Reg\. TCMC 123\)/);
  assert.doesNotMatch(buildOpdNoteText(sign(v), { name: null }), /DRAFT/);
});

test("AT8: Rx slip — blank Name/UHID lines, escaped, refuses when blocked", () => {
  let v = applyExtraction(base(), sanitizeExtraction({ ...raw1,
    allergies: { nkda: true, items: [] },
    rx: [{ drug: "Tab <b>Metformin</b>", dose: "500 mg", frequency: "BD", duration: "1 month", foodTiming: "after food" }] }), NOW);
  assert.equal(buildRxSlipHtml(v, { name: "Dr A" }).ok, false);
  v.rx[0].confirmed = true;
  v = sign(v);
  const out = buildRxSlipHtml(v, { name: "Dr A", regNo: "123" });
  assert.equal(out.ok, true);
  if (out.ok) {
    assert.match(out.html, /Name: <span class="blank">/);
    assert.match(out.html, /UHID: <span class="blank short">/);
    assert.match(out.html, /K7Q-3MX/);
    assert.match(out.html, /&lt;b&gt;Metformin/);
    assert.doesNotMatch(out.html, /<b>Metformin/);
  }
});

test("Discuss record: no follow-up code, token or calendar dates", () => {
  const v1 = sign(applyExtraction(base(), sanitizeExtraction(raw1), NOW));
  const v2 = carryForwardVisit(v1, { clinic, patientId: "K7Q3MX", token: 9, visitType: "FOLLOW_UP", ageYears: 58, sex: "M", authorUid: "u1", authorName: null, now: new Date(2026, 11, 28) });
  const rec = buildOpdDiscussRecord(v2, [v1, v2]);
  assert.doesNotMatch(rec.text, /K7Q|3MX|Token|2026-/);
  assert.match(rec.text, /4 weeks before this visit/);
  assert.equal(rec.visitCount, 2);
});

test("Sanitiser drops placeholders and junk", () => {
  const e = sanitizeExtraction({ chiefComplaint: "N/A", rx: [{ drug: "", dose: "1" }, { drug: "Tab X", dose: "not stated" }], allergies: { nkda: "yes" } });
  assert.equal(e.chiefComplaint, null);
  assert.equal(e.rx.length, 1);
  assert.equal(e.rx[0].dose, null);
  assert.equal(e.allergies.nkda, false);
});

test("Server wiring: route mounted, OPD Discuss path, no Gemini", () => {
  const server = readFileSync("server.ts", "utf8");
  assert.match(server, /app\.use\(opdRouter\)/);
  assert.match(server, /effectiveContextType === "opd"/);
  const route = readFileSync("server/routes/opd.routes.ts", "utf8");
  assert.match(route, /deidentifyText/);
  assert.match(route, /requireAuth/);
  assert.doesNotMatch(route + readFileSync("server/opdPrompt.ts", "utf8") + readFileSync("server/opdDiscussPrompt.ts", "utf8"), /gemini/i);
});

console.log(`\n${passed} OPD checks passed.`);
// ── Home tiles: purple Voice scribe left, green Manual entry right (ICU and OPD, 1 Dec 2026)
{
  const fs = await import("node:fs");
  const r = (p: string) => fs.readFileSync(p, "utf8");
  const tiles = r("src/components/shared/VoiceManualTiles.tsx");
  const okT = (n: string, c: boolean) => { console.log(`${c ? "PASS" : "FAIL"} ${n}`); if (!c) process.exitCode = 1; };
  okT("tiles: voice first (left), manual second (right)", tiles.indexOf("Voice scribe") < tiles.indexOf("Manual entry"));
  okT("tiles: voice purple, manual green", /purple-500 to-purple-700[\s\S]*Voice scribe/.test(tiles) && /emerald-500 to-emerald-700[\s\S]*Manual entry/.test(tiles));
  okT("tiles: two columns", tiles.includes("grid-cols-2"));
  for (const [n, p] of [["ICU", "src/icu/IcuHomeView.tsx"], ["OPD", "src/opd/OpdHomeView.tsx"]]) {
    const s = r(p);
    okT(`${n} home uses the two tiles`, s.includes("<VoiceManualTiles"));
    okT(`${n} tiles are Pro-gated`, new RegExp(`guardPro\\("${n.toLowerCase()}"\\)`).test(s));
  }
  okT("ICU admit sheet no longer asks for name or UHID", !/Patient name/.test(r("src/icu/IcuHomeView.tsx")) && !/UHID/.test(r("src/icu/IcuHomeView.tsx")));
  okT("manual intent skips the choose sheet (ICU, OPD)", /entryIntent === "manual" \? null/.test(r("src/icu/IcuNoteView.tsx")) && /entryIntent === "manual"\) return/.test(r("src/opd/OpdVisitView.tsx")));
  okT("voice intent opens the recorder (ICU, OPD)", /entryIntent === "voice" \? "speak"/.test(r("src/icu/IcuNoteView.tsx")) && /entryIntent === "voice" \? "speak"/.test(r("src/opd/OpdVisitView.tsx")));
}