/**
 * ErMate Handover V3 — clinical acceptance cases (4 Dec 2026). Run: npx tsx verify_handover_acceptance.ts
 *
 * Two complete continuous dictations, kept whole (not cut into sentence tests). De-identified: no patient name,
 * no UHID, no bed; staff names replaced with "Dr A / Dr B / Dr C". Values, ambiguities and transcription errors
 * are kept exactly as dictated — they ARE the test.
 *
 * Covers the deterministic path (checks + the draft used when the AI is unavailable) and the server merge.
 * The live AI paths, voice input, print and save/reopen are in the manual checklist
 * (project doc claude/HANDOVER_V3_ACCEPTANCE_2026-12-04.md).
 */
import assert from "node:assert/strict";
import { buildHandoverFacts, detectHandoverChecks, vitalsOnly, abcdeFrom, allergyFrom, splitLegacyAssessment, vitalTiles } from "./src/utils/handoverAssessment";
import { readFileSync } from "node:fs";
import { buildHeuristicFallback, mergeHandoverChecks } from "./server/handover";

export const CASE_1 = "49year-old male presented with complaints of multiple episodes of vomiting from today morning. Airway patent, breathing respiratory rate 24, saturation 98% room air, chest bilateral equal, air entry sounds, circulation CRT less than 2 seconds Heart rate 1017 BP 130, 90, peripheral pulses present, no radio-radial, no radio-femoral delay. Disability: E4 V5 M6, pupils reactive. GRBS 520, gram positive, exposure, temperature 97.8 degrees Fahrenheit. Adjuvants primary VBG pH 7.40, pCO2 31.3, bicarb 19.1, lactate 10.9, sodium 126, corrected sodium 135, potassium 4.3, lactate of 10.9, creatinine 1.18. History of presenting illness: patient had complaints of multiple episodes of vomiting from today morning, associated with decreased urine output for the last two days. Followed by initially went to general medicine OPD and found to have high sugars, followed by patient was referred here for shifted to ER for further evaluation management. History of fever, abdominal pain, loose stools, breathing difficulty associated. Allergies: no non-drug allergies. General examination: no pallor, clubbing, cyanosis, clubbing, no bruit, chest bilateral air entry present, abdomen soft and non-tender, CNS CNS, no focal neurological deficit, moving all four limbs, CSF1 S2 plus peripheral pulses present. Investigation: CBC, CRP, RFT, LFT, HbA1c. Treatment: injection, IV fluid 1 liter over 1 hour, stat injection human anti-rabies, 6 units IV stat, injection sompraz 40 mg IV stat, injection amoxicillin 4 mg IV stat, monitor vitals, monitor GRBS, as per worsening symptoms, general medicine consultation, plan for admission.Disposition ER observation, differential diagnosis DKA, HHS, ER resident Dr A ER consultant Dr B prepare case sheet as per our format with initial assessment and emergency case record..";

export const CASE_2 = "Patient presents with complaints of decreased response from today morning, associated from today morning 5 a.m, associated with jerky movements and frothing from mouth. Airway snoring present, threatened. Saturation, bag and mask ventilation followed by plan for intubation. Breathing RR 14, saturation 86, chest bilateral crepitations present, circulation CRT less than 2 seconds and heart rate of 130 per minute. Yeah. BP 160/100, peripheral pulses present, no radio-radial, no radio-femoral delay. Disability: E1 V1 M1. Pupils bilateral 3 mm, non-reactive. GRBS 170 milligram per deciliter, exposure temperature 103 degree Fahrenheit. Adjustment primary: VBG pH 7.45, PCO2 40, bicarbonate 27.8, lactate 3.4, sodium 133, potassium 3.6, Hb 19.2.타이प. Patient Patient had complaints of Complaints of vomiting associated with, complaints of vomiting associated with headache since yesterday evening. Followed by patient went to outside hospital and had taken symptomatic medication and patient became better. Patient then, patient then had complaints of multiple episodes of vomiting. Meeting associated, patient then complained of blurring of vision as per bystander. Patient today morning 5 a.m found to have found to be lying down on the floor with inappropriate, with confused state. Followed by patient was brought to outside hospital at around 7:30. At around 7:30 a.m patient was having stiffening and involuntary urinary passage. On the way to hospital patient's condition worsened with frothing associated with jerky movements, followed by patient was brought to outside hospital. Patient was treated outside hospital with lorazepam 4 mg, followed by fluids and thiamine, and injection pantoprazole, injection emesit, and suctioning was given. Another episode of seizure activity occurred at 9 a.m today at outside hospital and found to have BP of higher side 220/120. Patient then was treated with injection lorazepam 4 mg IMG, a repeat dose was given, and paracetamol 1 gram IV over 20 minutes was given, levetiracetam 1000 plus 1000 mg in 200 mL NS infusion each over 10 minutes, and injection ceftriaxone 2 gram IV stat was given, followed by patient was intubated 3 mg plus 2 mg slow IV, RT intubation attempted, however not successful, injection lorazepam 20 mg IV stat was given, and IV fluid 500 was given, and patient was then referred here for further evaluation and management there. On arrival patient was drowsy, past history no details available, allergies no, non-contributory, family history nil. On examination no pallor, icterus, clubbing, cyanosis, lymphadenopathy, chest bilateral crepitations present, abdomen soft, no guarding noted, CNS: E1 V1 M1. CVS, S1 S2 plus 40, paras present. Investigations: CBC, CRP, RFT, LFT, calcium, magnesium, phosphorus, PT-INR, treatment, monitor vitals, transfer intubation, neurology consultation shared, neurosurgical consultation, much for worsening symptoms. IV fluid, monitor vitals, CRS and doctor's hall here consultant, Dr C prepared the case, hospital pharmacist with initial assessment and emergency case report.";

let passed = 0;
const t = (n: string, f: () => void) => { f(); passed++; console.log(`✓ ${n}`); };
const has = (list: string[], re: RegExp, what: string) => assert.ok(list.some((x) => re.test(x)), `${what}: ${JSON.stringify(list)}`);
const checkLabels = (txt: string) => detectHandoverChecks(txt).map((c) => c.label);

// ── CASE 1 ─────────────────────────────────────────────────────────────────────────────────────────────────
const f1 = buildHandoverFacts(CASE_1);
t("C1 identity: 49M; no bed, no name", () => {
  assert.equal(f1.ageSex, "49M");
});
t("C1 presenting complaint: vomiting since morning + ↓ urine output 2 days, not the whole dictation; Gen Med OPD referral", () => {
  assert.match(f1.presentingComplaint, /vomiting/i);
  assert.match(f1.presentingComplaint, /decreased urine output/i);
  assert.ok(f1.presentingComplaint.length <= 200);
  assert.match(f1.referredFrom || "", /general medicine OPD/i);
});
t("C1 arrival vitals: BP 130/90, RR 24, SpO2 98%, Temp 97.8°F, GCS 15 (E4V5M6), GRBS 520; HR shown as “1017?”", () => {
  const v = f1.arrivalVitals;
  for (const re of [/BP 130\/90/, /RR 24/, /SpO2 98%/, /Temp 97\.8°F/, /GCS 15 \(E4V5M6\)/, /GRBS 520/]) assert.match(v, re, v);
  assert.match(v, /HR 1017\?/, "shown as dictated, marked '?' — never dropped, never corrected");
  assert.doesNotMatch(v, /HR 101\b|HR 17\b/);
});
t("C1 results: every VBG / biochemistry value; lactate once; measured and corrected Na apart", () => {
  const r = Object.fromEntries(f1.results.map((x) => [x.testName, x.result]));
  assert.deepEqual([r.pH, r.pCO2, r.HCO3, r.Lactate, r.Na, r["Corrected Na"], r.K, r.Creatinine], ["7.40", "31.3", "19.1", "10.9", "126", "135", "4.3", "1.18"]);
  assert.equal(f1.results.filter((x) => x.testName === "Lactate").length, 1);
});
t("C1 requests apart from results: CBC, CRP, RFT, LFT, HbA1c awaited", () => {
  assert.deepEqual(f1.investigationsAwaited, ["CBC", "CRP", "RFT", "LFT", "HbA1c"]);
});
t("C1 DKA / HHS are differentials, NOT a provisional diagnosis", () => {
  assert.deepEqual(f1.differentials, ["DKA", "HHS"]);
  assert.equal(f1.provisionalDiagnosis, null);
});
t("C1 treatment = ER orders (as dictated, not corrected); plan = monitor, Gen Med consult, admission; disposition ER observation", () => {
  has(f1.erTreatment, /IV fluid 1 liter over 1 hour/i, "fluid");
  has(f1.erTreatment, /sompraz 40 mg/i, "sompraz");
  has(f1.erTreatment, /anti-rabies.*6 units/i, "6 units kept as dictated");
  has(f1.erTreatment, /amoxicillin 4 mg/i, "amoxicillin kept as dictated");
  assert.ok(!f1.erTreatment.some((x) => /insulin/i.test(x)), "never substituted with insulin");
  has(f1.plan, /monitor vitals/i, "plan"); has(f1.plan, /monitor GRBS/i, "plan");
  has(f1.plan, /general medicine consultation/i, "plan"); has(f1.plan, /admission \(planned\)/i, "plan");
  has(f1.plan, /worsening/i, "plan");
  assert.equal(f1.disposition, "ER observation");
  assert.deepEqual(f1.outsideTreatment, [], "no outside-hospital phase in case 1");
});
t("C1 checks: HR 1017 · drug for '6 units' · amoxicillin 4 mg · allergy · associated symptoms", () => {
  const c = checkLabels(CASE_1);
  has(c, /Heart rate “1017”/, "HR"); has(c, /Drug for “6 units IV/, "units");
  has(c, /Amoxicillin 4 mg/, "amox"); has(c, /Allergy statement unclear/, "allergy");
  has(c, /Associated symptoms .*fever/, "assoc");
  assert.equal(c.length, 5, JSON.stringify(c));
});
t("C1 bystander: not documented (nothing invented)", () => assert.equal(f1.bystander, "Not documented"));

// ── CASE 2 ─────────────────────────────────────────────────────────────────────────────────────────────────
const f2 = buildHandoverFacts(CASE_2);
t("C2 identity: age / sex stay unknown", () => assert.equal(f2.ageSex, "Not documented"));
t("C2 presenting complaint summarised (decreased response, jerky movements, frothing) — not the dictation", () => {
  assert.match(f2.presentingComplaint, /decreased response/i);
  assert.match(f2.presentingComplaint, /jerky movements/i);
  assert.ok(f2.presentingComplaint.length <= 200);
});
t("C2 clinical course: yesterday evening → 5 am → 7:30 → 9 am, outside events marked", () => {
  const w = f2.timeline.map((x) => x.when.toLowerCase());
  const i = (re: RegExp) => w.findIndex((x) => re.test(x));
  const [a, b, c, d] = [i(/yesterday evening/), i(/^5\s*am/), i(/7:30/), i(/^9\s*am/)];
  assert.ok(a >= 0 && b > a && c > b && d > c, JSON.stringify(f2.timeline));
  assert.match(f2.timeline[d].when, /outside/);
  assert.match(f2.timeline[d].what, /220\/120/);
});
t("C2 arrival vitals: BP 160/100 (NOT outside 220/120), HR 130, RR 14, SpO2 86%, Temp 103°F, GCS 3 (E1V1M1), GRBS 170; pupils 3 mm non-reactive", () => {
  const v = f2.arrivalVitals;
  for (const re of [/BP 160\/100/, /HR 130/, /RR 14/, /SpO2 86%/, /Temp 103°F/, /GCS 3 \(E1V1M1\)/, /GRBS 170/]) assert.match(v, re, v);
  assert.doesNotMatch(v, /220/);
  assert.match(f2.pupils || "", /3 mm, non-?reactive/);
  assert.doesNotMatch(vitalsOnly(CASE_2), /220/, "vitalsOnly never takes an outside-hospital BP");
});
t("C2 results: VBG pH 7.45, pCO2 40, HCO3 27.8, lactate 3.4, Na 133, K 3.6, Hb 19.2", () => {
  const r = Object.fromEntries(f2.results.map((x) => [x.testName, x.result]));
  assert.deepEqual([r.pH, r.pCO2, r.HCO3, r.Lactate, r.Na, r.K, r.Hb], ["7.45", "40", "27.8", "3.4", "133", "3.6", "19.2"]);
});
t("C2 requests: CBC, CRP, RFT, LFT, calcium, magnesium, phosphorus, PT-INR (and nothing else)", () => {
  assert.deepEqual(f2.investigationsAwaited.map((x) => x.toLowerCase()), ["cbc", "crp", "rft", "lft", "calcium", "magnesium", "phosphorus", "pt-inr"]);
});
t("C2 outside-hospital treatment kept apart, in order; nothing from it shown as ER treatment", () => {
  const o = f2.outsideTreatment.join(" | ");
  const pos = (re: RegExp) => o.search(re);
  assert.ok(pos(/lorazepam 4 mg/i) >= 0 && pos(/thiamine/i) > 0 && pos(/paracetamol 1 gram/i) > 0 && pos(/levetiracetam 1000/i) > 0 && pos(/ceftriaxone 2 gram/i) > 0 && pos(/lorazepam 20 mg/i) > 0, o);
  assert.ok(pos(/thiamine/i) < pos(/paracetamol/i) && pos(/ceftriaxone/i) < pos(/lorazepam 20 mg/i), "chronology kept");
  assert.deepEqual(f2.erTreatment, []);
});
t("C2 pending: airway, neurology (sent), neurosurgery, monitor vitals, watch for worsening", () => {
  has(f2.plan, /secure airway/i, "airway"); has(f2.plan, /neurology consultation — sent/i, "neuro");
  has(f2.plan, /neurosurgical consultation/i, "nsx"); has(f2.plan, /monitor vitals/i, "vitals"); has(f2.plan, /worsening/i, "worse");
});
t("C2 no invented diagnosis; bystander history is not consent", () => {
  assert.equal(f2.provisionalDiagnosis, null);
  assert.deepEqual(f2.differentials, []);
  assert.match(f2.bystander, /consent not documented/i);
});
t("C2 checks: lorazepam 20 mg (high) · unnamed 3+2 mg drug · intubation conflict · route IMG · fluid 500 unit · airway status", () => {
  const all = detectHandoverChecks(CASE_2);
  const c = all.map((x) => x.label);
  has(c, /Lorazepam 20 mg/, "loraz"); assert.equal(all.find((x) => /Lorazepam 20/.test(x.label))?.severity, "high");
  has(c, /Drug for “3 mg plus 2 mg/, "unnamed"); has(c, /Intubation documented as done AND as unsuccessful/, "intub");
  has(c, /Route “IMG”/, "route"); has(c, /IV fluid “500” — unit not stated/, "fluid");
  has(c, /Current airway/, "airway");
  assert.ok(!c.some((x) => /Lorazepam 4 mg/.test(x)), "a normal dose is not flagged");
});

// ── Server: draft when AI fails, and AI output always gets the deterministic checks ─────────────────────────
t("Server draft (AI unavailable) carries the facts and the checks; marked FAILED", () => {
  const d = buildHeuristicFallback(CASE_2, "test");
  assert.equal(d.extractionStatus, "failed");
  assert.match(d.vitalsNow, /BP 160\/100/);
  assert.ok(d.clarifications.length >= 6);
  assert.ok(d.outsideHospitalTreatment.length >= 5);
  assert.equal(d.diagnosis, "");
  const d1 = buildHeuristicFallback(CASE_1, "test");
  assert.deepEqual(d1.differentials, ["DKA", "HHS"]);
  assert.ok(d1.toBeDone.some((x: string) => /Await: CBC, CRP, RFT, LFT, HbA1c/.test(x)));
});
t("Server merge: AI clarifications + deterministic checks, no duplicates; an AI that misses one never hides it", () => {
  const merged = mergeHandoverChecks([{ label: "Heart rate “1017” — implausible, verify", source: "x", severity: "check" }], CASE_1);
  assert.equal(merged.filter((x) => /1017/.test(x.label)).length, 1);
  assert.equal(merged.length, 5);
  assert.equal(mergeHandoverChecks(undefined, CASE_2).length, detectHandoverChecks(CASE_2).length);
});

// ── Card V3 layout (final mock) ─────────────────────────────────────────────────────────────────────────────
t("V3 ABCDE: findings only (vitals are in the tiles), abdomen added; outside-hospital text never used", () => {
  const a1 = abcdeFrom(CASE_1);
  assert.match(a1, /^Airway: Patent$/m); assert.match(a1, /^Breathing: Chest bilateral equal/m);
  assert.match(a1, /^Disability: E4 V5 M6, pupils reactive$/m); assert.match(a1, /^Abdomen: Soft and non-tender$/m);
  assert.doesNotMatch(a1, /1017|130, 90|respiratory rate|GRBS/);
  const a2 = abcdeFrom(CASE_2);
  assert.match(a2, /^Airway: Snoring present, threatened/m); assert.match(a2, /bag and mask/);
  assert.match(a2, /^Disability: E1 V1 M1\. Pupils bilateral 3 mm, non-reactive$/m);
  assert.doesNotMatch(a2, /220\/120|lorazepam/i);
});
t("V3 allergy kept exactly as dictated (and flagged separately)", () => {
  assert.equal(allergyFrom(CASE_1), "no non-drug allergies");
  assert.equal(allergyFrom(CASE_2), "no, non-contributory");
  assert.equal(allergyFrom("Chest pain since 2 h"), null);
});
t("V3 older saved cards: diagnosis / results / listed split out of the old one-box assessment", () => {
  const old = "PROVISIONAL DIAGNOSIS\nACS\n\nINVESTIGATION FINDINGS\nTrop I positive\n\nINVESTIGATIONS LISTED (RESULT NOT DOCUMENTED)\nCBC, RFT";
  const sp = splitLegacyAssessment(old);
  assert.deepEqual({ diagnosis: sp.diagnosis, results: sp.results, listed: sp.listed, note: sp.note }, { diagnosis: "ACS", results: "Trop I positive", listed: "CBC, RFT", note: "" });
});
t("V3 vitals tiles; a value with '?' is marked verify", () => {
  const v = vitalTiles("BP 130/90 · HR 1017? · GCS 15 (E4V5M6)");
  assert.deepEqual(v.map((x) => [x.label, x.value, x.verify]), [["BP", "130/90", false], ["HR", "1017?", true], ["GCS", "15 (E4V5M6)", false]]);
});
t("V3 card order: 1 PC | 2 PMH & allergy → 3 Dx | 4 Vitals → ABCDE | 5 Results → Sent + 6 Pending | 7 Treatment → 8 Disposition | Check", () => {
  const ui = readFileSync("src/components/HandoverView.tsx", "utf8");
  const order = ['"1 · Presenting complaint"', '"2 · Past history & allergies"', '"3 · Diagnosis"', '"4 · Arrival vitals"', '"ABCDE"',
    '"5 · Results (as dictated)"', '"Listed — result not documented"', '"6 · Pending tasks"', '"7 · Treatment given / ordered"', '"8 · Disposition · Bystander"', '`⚠ Check before acting'];
  let last = -1;
  for (const o of order) { const i = ui.indexOf(o); assert.ok(i > last, `${o} out of order`); last = i; }
});

console.log(`\n${passed}/26 acceptance checks passed`);