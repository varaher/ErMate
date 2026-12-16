// Handover residual safety (15 Dec 2026): AI fail-closed, patient eligibility, field mapping, bystander, AI input.
import assert from "node:assert/strict";
import fs from "node:fs";
import { mergeRefinedField, applyRefinedRows, extractBystanderUpdates } from "./src/utils/handoverAssessment.ts";
import { isOnHandoverList, hasLeftTheEr } from "./src/utils/caseLifecycle.ts";
import { toSafeHandoverAiInput } from "./server/handoverAiInput.ts";
import { packPages } from "./src/utils/handoverBooklet.ts";
import { paginateRows } from "./src/utils/handoverModel.ts";
import { buildHandoverWordBody, buildHandoverWordDocument, cleanAssessmentForPrint, cleanAgeSex, paginateHybrid } from "./src/utils/handoverPrintHtml.ts";

let passed = 0;
const test = (n: string, f: () => void) => { f(); passed++; console.log("  ok", n); };
const hv = fs.readFileSync("src/components/HandoverView.tsx", "utf8");

// ── AI never changes the sheet ──
test("explicit negative finding preserved", () => assert.equal(mergeRefinedField("complaints", "No chest pain", "Chest pain", "no chest pain"), "No chest pain"));
test("medication not promoted to given", () => assert.equal(mergeRefinedField("planDone", "", "Aspirin given", "aspirin not given"), ""));
test("infusion not promoted to started", () => assert.equal(mergeRefinedField("planDone", "", "Noradrenaline started", "noradrenaline not started"), ""));
test("blood pressure preserved", () => assert.equal(mergeRefinedField("vitals", "BP 120/80", "BP 80/120", "BP 120/80"), "BP 120/80"));
test("undocumented treatment rejected", () => assert.equal(mergeRefinedField("planDone", "Aspirin 300 mg given", "Heparin given", "aspirin 300 mg given"), "Aspirin 300 mg given"));
test("pending investigation preserved", () => assert.equal(mergeRefinedField("planToBeDone", "Repeat troponin awaited", "Troponin completed", ""), "Repeat troponin awaited"));
test("undocumented finding not filled", () => assert.equal(mergeRefinedField("assessment", "Not documented", "Systemic examination normal", ""), "Not documented"));
test("undocumented vitals not introduced", () => assert.equal(mergeRefinedField("vitals", "", "SpO2 98%", "SpO2 98%"), ""));
test("AI cannot modify identity, unknown ids ignored", () => {
  const original = [{ id: "CASE-001", bed: "12", name: "Bed 12", assessment: "Under evaluation" }];
  assert.deepEqual(applyRefinedRows(original, [{ id: "CASE-001", bed: "14", name: "Other", assessment: "Stable" }]).rows, original);
  const r = applyRefinedRows(original, [{ id: "CASE-002", assessment: "Stable" }]);
  assert.deepEqual(r.rows, original); assert.equal(r.ignored, 1);
});
test("the sheet only changes through the clinician-review panel (no automatic apply)", () => {
  assert.ok(/setAiSuggestions\(collectRefinementSuggestions\(/.test(hv) && /data-testid="handover-ai-suggestions"/.test(hv));
  assert.ok(!/setEditableRows\(prevRows => \{\s*\/\/ HOV-10/.test(hv));
  assert.ok(/NOT found in the record — verify before adding/.test(hv) && />Add<\/button>/.test(hv) && />Dismiss<\/button>/.test(hv));
});

// ── eligibility ──
const mk = (o: Record<string, unknown> = {}) => ({ id: "CASE-001", status: "Active", dispositionDetails: { dispositionType: "Admit" }, ...o }) as any;
test("boarding admission and referral included", () => {
  assert.equal(isOnHandoverList(mk(), [], []), true);
  assert.equal(isOnHandoverList(mk({ dispositionDetails: { dispositionType: "Refer" } }), [], []), true);
});
test("archived patient cannot be forced in (archivedAt and legacy isArchived)", () => {
  assert.equal(isOnHandoverList(mk({ archivedAt: new Date().toISOString() }), ["CASE-001"], []), false);
  assert.equal(isOnHandoverList(mk({ isArchived: true }), ["CASE-001"], []), false);
  assert.equal(isOnHandoverList(mk({ archivedAt: new Date().toISOString(), status: "Observation" }), ["CASE-001"], []), false);
});
test("discharged / transferred / completed / departed / death or confirmed physical departure cannot be forced in or boarded", () => {
  for (const s of ["Discharged", "Transferred", "Completed", "Archived", "Departed", "Deceased"]) { assert.equal(isOnHandoverList(mk({ status: s }), ["CASE-001"], []), false, s); assert.equal(hasLeftTheEr(mk({ status: s })), true, s); }
  for (const d of ["Discharge", "LAMA", "Absconded", "Death"]) {
    assert.equal(isOnHandoverList(mk({ dispositionDetails: { dispositionType: d } }), ["CASE-001"], []), true, `${d} decision alone still in ER`);
    assert.equal(isOnHandoverList(mk({ leftErAt: new Date().toISOString(), dispositionDetails: { dispositionType: d } }), ["CASE-001"], []), false, `${d} with leftErAt`);
  }
});
test("manual removal wins; a manual include needs a known reason", () => {
  assert.equal(isOnHandoverList(mk(), ["CASE-001"], ["CASE-001"]), false);
  assert.equal(isOnHandoverList(mk({ status: "Observation", dispositionDetails: undefined }), ["CASE-001"], []), true);
  assert.equal(isOnHandoverList(mk({ status: "Observation", dispositionDetails: undefined }), [], []), false);
});
test("removal persists across refresh and devices (this doctor): saved to the doctor's own sheet document and reloaded", () => {
  assert.ok(/removedHandoverIds: removedHandoverIds\.slice\(-200\)/.test(hv));
  assert.ok(/data\.removedHandoverIds/.test(hv) && /removedLoadedRef\.current = true/.test(hv));
  assert.ok(/if \(!removedLoadedRef\.current\) return;/.test(hv), "an empty initial state could overwrite the saved list");
});

// ── bystander ──
test("every bystander update is kept, oldest first, with its documented time", () => {
  const out = extractBystanderUpdates([
    { timestamp: "2026-12-14T08:10:00+05:30", content: "Wife informed about ICU admission" },
    { timestamp: "2026-12-14T11:40:00+05:30", content: "Son counselled regarding procedure risks and consented" },
    { timestamp: "2026-12-14T12:00:00+05:30", content: "Family history: diabetes" },
  ]);
  assert.ok(out.includes("Wife informed") && out.includes("Son counselled"), out);
  assert.ok(!/diabetes/i.test(out)); assert.ok(out.indexOf("Wife") < out.indexOf("Son"));
  assert.match(out, /^\[\d\d:\d\d\] /);
});

// ── field mapping (registry) ──
test("registry shows primary survey, HOPI, SAMPLE E, progress notes, secondary assessment — each under its own label", () => {
  for (const s of ["INITIAL ASSESSMENT", "HOPI: ", "Events (SAMPLE E): ", "PROGRESS NOTES / REASSESSMENT", "Secondary assessment: "]) assert.ok(hv.includes(s), s);
  assert.ok(/sampleHistory as any\)\?\.hpi/.test(hv) && /sampleHistory\?\.events/.test(hv));
});
test("AI input carries each field separately: HOPI, SAMPLE E, primary survey, consultant review, progress notes", () => {
  const o: any = toSafeHandoverAiInput({
    id: "p", sampleHistory: { hpi: "Chest pain for 2 hours", events: "Collapsed while climbing stairs", allergies: "None" },
    primaryAssessment: { airway: "Patent", breathing: "RR 24, bilateral crepts", circulation: "", disability: "GCS 15", exposure: "" },
    consultantReview: { reviewText: "Start heparin, repeat ECG in 1 hour" }, progressNotes: "Pain relieved after GTN",
  });
  assert.equal(o.hopi, "Chest pain for 2 hours"); assert.equal(o.sampleEvents, "Collapsed while climbing stairs");
  assert.match(o.primarySurvey, /AIRWAY: Patent/); assert.match(o.primarySurvey, /BREATHING: RR 24/); assert.ok(!/CIRCULATION/.test(o.primarySurvey));
  assert.equal(o.consultantReview, "Start heparin, repeat ECG in 1 hour"); assert.equal(o.progressNotes, "Pain relieved after GTN");
  assert.notEqual(o.hopi, o.sampleEvents);
});
// ── print ──
test("booklet: every card is placed once or as consecutive slices, in order, even when one card is taller than a page", () => {
  const heights = [60, 80, 120, 400, 95, 60, 70, 30, 150];
  const placed = packPages(heights).flat().map((p) => p.card);
  assert.deepEqual([...new Set(placed)], heights.map((_, i) => i));
  assert.deepEqual(placed, [...placed].sort((a, b) => a - b));
});
test("table: pagination never drops or reorders a patient, including a record far taller than a page", () => {
  const rows = [0, 1, 2, 3, 4].map((i) => ({ i, cells: ["Bed " + i, "c", "h", i === 2 ? Array.from({ length: 120 }, (_, k) => `line ${k}`).join("\n") : "a", "d", "t", "b"] }));
  assert.deepEqual(paginateRows(rows, (r) => r.cells).flat().map((r) => r.i), [0, 1, 2, 3, 4]);
});
const META = { date: "16/12/2026", from: "Night", to: "Morning", time: "07:15" };
test("Word table prints the latest vitals in the patient cell (they were not printed anywhere in the table)", () => {
  const h = buildHandoverWordBody([[{ bed: "Bed 3", ageGender: "57M", vitals: "BP 150/100 · HR 83", assessment: "ASSESSMENT" }]], "H", META);
  assert.ok(/BP 150\/100 · HR 83/.test(h));
});
// ── 16 Dec 2026: two-row landscape layout ──
test("Word file is A4 LANDSCAPE for Word and for the browser", () => {
  const d = buildHandoverWordDocument([[{ bed: "1" }]], "H", META);
  assert.match(d, /@page \{ size: A4 landscape/); assert.match(d, /mso-page-orientation: landscape/); assert.doesNotMatch(d, /A4 portrait/);
});
test("each patient prints two rows: short fields, then one full-width assessment band (colspan 6)", () => {
  const h = buildHandoverWordBody([[{ bed: "Bed 5", complaints: "c", history: "h", assessment: "PROVISIONAL DIAGNOSIS: ACS" }]], "H", META);
  assert.equal((h.match(/<tr style="page-break-inside:avoid;">/g) || []).length, 1);
  assert.equal((h.match(/colspan="6"/g) || []).length, 1);
  assert.match(h, /<b>PROVISIONAL DIAGNOSIS:<\/b> ACS/);
});
test("empty '(Dx: )' label is removed; real text and other brackets are kept", () => {
  assert.equal(cleanAssessmentForPrint("Admission suggested. (Dx: )", ""), "Admission suggested.");
  assert.equal(cleanAssessmentForPrint("Plan (Dx: ACS)", ""), "Plan (Dx: ACS)");
});
test("a Vitals line is dropped only when every number already prints in the patient cell", () => {
  assert.equal(cleanAssessmentForPrint("• Vitals: BP 150/100 · HR 83\nOther", "BP 150/100 · HR 83 · SpO2 97%"), "Other");
  const kept = cleanAssessmentForPrint("• Vitals: BP 150/100 (07:28) · GCS at arrival 06:30", "BP 150/100 · HR 83");
  assert.match(kept, /06:30/);
  assert.match(cleanAssessmentForPrint("• Vitals: BP 180/100", "BP 150/100"), /180\/100/);
});
test("age/sex that carries no number prints 'Age/sex not documented'; empty cells say so; nothing is invented", () => {
  assert.equal(cleanAgeSex("N/AU"), "Age/sex not documented"); assert.equal(cleanAgeSex("Unknown"), "Age/sex not documented"); assert.equal(cleanAgeSex("57M"), "57M");
  const h = buildHandoverWordBody([[{ bed: "Bed 2", ageGender: "Unknown" }]], "H", META);
  assert.match(h, /Age\/sex not documented/); assert.ok((h.match(/Not documented/g) || []).length >= 4);
});
test("hybrid pagination keeps order, never drops a patient, and gives an over-tall patient its own sheet", () => {
  const long = Array.from({ length: 150 }, (_, k) => `line ${k}`).join("\n");
  const rows = [0, 1, 2, 3, 4, 5].map((i) => ({ bed: "Bed " + i, assessment: i === 3 ? long : "short" }));
  const pages = paginateHybrid(rows);
  assert.deepEqual(pages.flat().map((r) => r.bed), rows.map((r) => r.bed));
  assert.ok(pages.some((p) => p.length === 1 && p[0].bed === "Bed 3"));
  assert.equal(paginateHybrid([]).length, 1);
});
// ── 16 Dec 2026: initial assessment under its own names ──
import { readInitialAssessment, readCasePlan, describeSection } from "./src/utils/handoverModel.ts";
const richCase: any = { id: "x", patient: {}, vitals: {}, conditionAtShift: "Unstable",
  primaryAssessment: { airway: "Patent", airwayStatus: "Normal", breathing: "RR 24, crepts", breathingStatus: "Abnormal", circulation: "", circulationStatus: "", disability: "GCS 15", disabilityStatus: "", exposure: "", exposureStatus: "",
    survey: { airway: { status: "patent", intervention: null, cSpine: "immobilised" }, circulation: { hr: "110", rhythm: "irregular", crt: "<2sec", efast: { pericardial: "negative", ruq: "positive" } } } },
  secondarySurvey: { general: "Pale", cvs: "S1 S2 normal", cSpineExam: "No tenderness", abdomen: "" },
  adjuncts: { ivAccess: "18G right forearm", centralLine: null, oxygenDelivery: "NRBM 15 L", abgPh: "7.31" },
  medications: ["Tab Ecosprin 75 mg", { drugName: "Inj Pantoprazole", dose: "40 mg" }], otherMedications: "Tab Metformin", treatmentNotes: "Fluids as per protocol",
  treatments: [{ drugName: "Inj Pantoprazole", status: "given" }] };
test("primary survey: ABNORMALITIES ONLY, with names — normal wording and vitals are left out", () => {
  const ia = readInitialAssessment(richCase);
  assert.deepEqual(ia.primarySurvey, [
    "A — Airway: (c spine: immobilised)",
    "B — Breathing: crepts [abnormal]",
    "C — Circulation: (rhythm: irregular; efast ruq: positive)",
  ]);
});
test("a threatened airway, increased work of breathing and similar are kept; patent / normal / CRT < 2 sec are not", () => {
  const ia = readInitialAssessment({ primaryAssessment: { airway: "Snoring, threatened", airwayStatus: "Abnormal", breathing: "Patent, RR 14, bilateral equal air entry", breathingStatus: "", circulation: "CRT < 2 sec, HR 130", circulationStatus: "", disability: "E1V1M1, pupils non-reactive", disabilityStatus: "", exposure: "Afebrile", exposureStatus: "Normal",
    survey: { breathing: { rr: "14", spo2: "86", workOfBreathing: "increased", airEntry: "equal", addedSounds: "crepts" } } } } as any);
  assert.deepEqual(ia.primarySurvey, ["A — Airway: Snoring, threatened [abnormal]", "B — Breathing: (work of breathing: increased; added sounds: crepts)", "D — Disability: E1V1M1, pupils non-reactive"]);
});
test("everything normal prints one honest line ('no abnormality documented'); nothing documented prints nothing", () => {
  assert.deepEqual(readInitialAssessment({ primaryAssessment: { airway: "Patent", airwayStatus: "Normal", breathing: "Normal", breathingStatus: "Normal", circulation: "", circulationStatus: "", disability: "", disabilityStatus: "", exposure: "", exposureStatus: "" } } as any).primarySurvey, ["A–E: no abnormality documented"]);
  assert.deepEqual(readInitialAssessment({ primaryAssessment: { airway: "", airwayStatus: "", breathing: "", breathingStatus: "", circulation: "", circulationStatus: "", disability: "", disabilityStatus: "", exposure: "", exposureStatus: "" } } as any).primarySurvey, []);
  assert.deepEqual(readInitialAssessment({ primaryAssessment: { airway: "Patent", airwayStatus: "Abnormal", breathing: "", breathingStatus: "", circulation: "", circulationStatus: "", disability: "", disabilityStatus: "", exposure: "", exposureStatus: "" } } as any).primarySurvey, ["A — Airway: Patent [abnormal]"]);
});
test("structured secondary survey, devices and condition are read; empty fields are skipped", () => {
  const ia = readInitialAssessment(richCase);
  assert.deepEqual(ia.secondary, ["General: Pale", "CVS: S1 S2 normal", "C-spine exam: No tenderness"]);
  assert.ok(ia.devices.includes("iv access: 18G right forearm") && ia.devices.includes("oxygen delivery: NRBM 15 L") && !ia.devices.some((x) => /central/.test(x)));
  assert.equal(ia.condition, "Unstable");
  assert.equal(describeSection({ a: null, b: "", c: { d: "x" } }), "c d: x");
});
test("medication lists and treatment notes are LISTED (status not documented), never Done; a drug already in treatments is not repeated", () => {
  const p = readCasePlan(richCase);
  assert.ok(p.listedUnknown.some((x) => x === "Medication listed: Tab Ecosprin 75 mg"));
  assert.ok(!p.listedUnknown.some((x) => /Pantoprazole/.test(x)));
  assert.ok(p.listedUnknown.includes("Medication noted: Tab Metformin") && p.listedUnknown.includes("Treatment note: Fluids as per protocol"));
  assert.ok(!p.done.some((x) => /Ecosprin|Metformin|Fluids/.test(x)));
});
test("a narrative typed into the diagnosis field is labelled as long free text, not split or reworded", () => {
  const narrative = "x".repeat(10) + " presented with two episodes of left epistaxis, both resolved spontaneously. Vitals on arrival HR 83 BP 180/100. ECG NSR, echo normal, VBG normal.";
  const h = buildHandoverWordBody([[{ bed: "1", assessment: `PROVISIONAL DIAGNOSIS: ${narrative}` }]], "H", META);
  assert.match(h, /PROVISIONAL DIAGNOSIS \(long free text, as entered\):/); assert.ok(h.includes("two episodes of left epistaxis"));
  assert.match(buildHandoverWordBody([[{ bed: "1", assessment: "PROVISIONAL DIAGNOSIS: Epistaxis" }]], "H", META), /<b>PROVISIONAL DIAGNOSIS:<\/b> Epistaxis/);
});
test("registry puts INITIAL ASSESSMENT before the investigation findings and keeps every block", () => {
  const hv = fs.readFileSync("./src/components/HandoverView.tsx", "utf8");
  assert.ok(/readInitialAssessment\(c\)/.test(hv) && /INITIAL ASSESSMENT\\n/.test(hv) && /LINES \/ DEVICES \/ O2/.test(hv) && /ADDENDUM\\n/.test(hv) && /search\(\/\\n\?INVESTIGATION FINDINGS\//.test(hv));
});
console.log(`\n${passed} handover safety checks passed.`);