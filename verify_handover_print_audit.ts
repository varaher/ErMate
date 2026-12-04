/**
 * ErMate — printed-handover audit (4 Dec 2026). Run: npx tsx verify_handover_print_audit.ts
 * Inputs are the exact lines seen on the printed handover sheet.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  extractHandoverIdentity, vitalsOnly, extractBystanderUpdate, isExamFragment, isNarrativeFragment, isPlanInstruction, hasDocumentedResult,
  isFeverTemperature, documentedDiagnosisFrom, isAssessmentFragment, isDurationHistory, applyRefinedRows,
} from "./src/utils/handoverAssessment";
import { classifyAiFailure, summarizeAiFailures, extractPatientNameAndTimestamp, orderEMREntries, preprocessEMR, parseEntryTime } from "./server/handover";

let passed = 0;
const t = (n: string, f: () => void) => { f(); passed++; console.log(`✓ ${n}`); };
const src = (p: string) => readFileSync(p, "utf8");

t("identity: 'room air' is not bed AIR, 'Dec'/'Dr' are not names, '5 min' is not 5M; bed number only", () => {
  const raw = "04-12-2026 07:44 AM / Dr. Shabnam Shashi (Emergency)\nSpO2 98% on room air. Reviewed after 5 min. Bedside screening echo done.";
  const id = extractHandoverIdentity(raw);
  assert.equal(id.bed, null);
  assert.equal(id.name, "Bed not documented");
  assert.equal(id.ageGender, "Not documented");
  const id2 = extractHandoverIdentity("Bed 11A, 20F, arrived at 07:38 AM. c/o cough and breathing difficulty since 2 days");
  assert.deepEqual([id2.bed, id2.name, id2.ageGender, id2.time], ["11A", "Bed 11A", "20F", "07:38 AM"]);
  assert.equal(extractHandoverIdentity("Patient Name: Raman Pillai, 58/M bed 4").name, "Bed 4", "a written name is never used");
  assert.equal(extractPatientNameAndTimestamp("on room air").bed, null, "server uses the same rule");
});

t("investigations: ABCDE exam and history narrative are not results; echo findings are a result; GRBS Q8H is a plan", () => {
  assert.equal(isExamFragment("Disability→ GCS: E4V5M6, Pupils bilaterally equal and reactive to light; GRBS- 105"), true);
  assert.equal(isExamFragment("ECG: Normal Sinus Rythm, QT prolongation"), false);
  assert.equal(isNarrativeFragment("The patient presented to the Emergency Department with complaints of cough and breathing difficulty for 2 days. There is no history of vomiting, loose stools, abdominal pain or recent travel. The patient initially sought medical attention at an outside hospital yesterday, where blood investigations were performed"), true);
  assert.equal(isNarrativeFragment("VBG: pH 7.31, pCO2 38, pO2 40, HCO3 18.2, Lactate 2.7, Na 134, K 4.1, Glucose 271, and other values reported in full here today for review"), false);
  assert.equal(hasDocumentedResult("Bedside Screening Echo: Adequate LV function, IVC congested, No RWMA, No RA/RV"), true);
  assert.equal(isPlanInstruction("GRBS Q8H"), true);
  assert.equal(hasDocumentedResult("GRBS Q8H"), false);
  assert.equal(isPlanInstruction("To do all routine blood investigations"), true);
  const hv = src("src/components/HandoverView.tsx");
  assert.match(hv, /if \(isExamFragment\(line\) \|\| isNarrativeFragment\(line\) \|\| isAssessmentFragment\(line\) \|\| isDurationHistory\(line\)\) return;/);
});

t("vitals: only recognised vital signs (no 'logroll …', 'L/E face …')", () => {
  assert.equal(vitalsOnly("Temp: 96.5°F , ;logroll no spinal tenderness or deformity , L/E face- A 3x8 .3 x cm laceration on forehead."), "Temp 96.5°F");
  assert.equal(vitalsOnly("BP 130/80 HR 96 SpO2 97 % RR 20 GRBS 105 GCS E4 V5 M6 Temp 99.5 F"), "BP 130/80 · HR 96 · SpO2 97% · RR 20 · Temp 99.5°F · GRBS 105 · GCS E4V5M6");
  assert.equal(vitalsOnly("L/E: laceration"), "");
});

t("bystander: 'Family / Gynae History: Nil LMP: N/A' is not a bystander update; real counselling is", () => {
  assert.equal(extractBystanderUpdate("Family / Gynae History: Nil\nLMP: N/A"), null);
  assert.equal(extractBystanderUpdate("Bystanders informed. They chose suturing of wound by ER doctor"), "Bystanders informed. They chose suturing of wound by ER doctor");
  assert.equal(extractBystanderUpdate("bystanders -- Decision regarding admission - PENDING"), "bystanders -- Decision regarding admission - PENDING");
});

t("AI failure is shown with its reason, never as a fake to-do item", () => {
  assert.equal(classifyAiFailure({ status: 402, message: "credit balance too low" }), "AI credit exhausted");
  assert.equal(classifyAiFailure({ status: 401 }), "AI key not configured");
  assert.equal(classifyAiFailure({ message: "Handover reply truncated at max_tokens" }), "notes too long for one summary");
  assert.equal(classifyAiFailure({ status: 404, message: "not_found_error: model: claude-x" }), "AI model name not accepted");
  assert.equal(summarizeAiFailures(["a: AI credit exhausted", "b: AI credit exhausted", "c: AI busy / quota reached"]), "AI credit exhausted; AI busy / quota reached");
  const server = src("server/handover.ts");
  assert.ok(!/toBeDone: \["Ermate extraction failed/.test(server));
  assert.match(server, /AI summary not available \(\$\{failureReason\}\)/);
  const hv = src("src/components/HandoverView.tsx");
  assert.ok(!/toBeDone: \["ErMate extraction failed/.test(hv));
  assert.match(hv, /filter\(t => !\/extraction failed\/i\.test\(String\(t\)\)\)/, "old saved rows lose the fake task too");
});

t("sheet date is always today; empty PMH prints 'Not documented'", () => {
  const hv = src("src/components/HandoverView.tsx");
  assert.equal((hv.match(/date: new Date\(\)\.toLocaleDateString\('en-GB'\) \}\)\)/g) || []).length, 2);
  assert.match(hv, /row\.history && row\.history\.trim\(\) \? <HighlightedHandoverText text=\{row\.history\} \/> : <span className="italic text-slate-500">Not documented<\/span>/);
});


// ── second pass: independent audit fixtures (HOV-01…10) ──
t("HOV-02 demographics: volumes, temperatures and doses never become age; infant units kept; unknown stays unknown", () => {
  const age = (x: string) => extractHandoverIdentity(x).ageGender;
  assert.equal(age("IV fluid 150 ml given. Female patient."), "Not documented");
  assert.equal(age("150 F"), "Not documented");
  assert.equal(age("Temp 99 F, Temp: 98.6F"), "Not documented");
  assert.equal(age("Inj paracetamol 20 mg"), "Not documented");
  assert.equal(age("3 months M with fever"), "3mo M");
  assert.equal(age("10 days old female"), "10d F");
  assert.deepEqual([age("20F c/o cough"), age("58/M"), age("45 y/o F")], ["20F", "58M", "45F"]);
});
t("HOV-03 classification: HOPI with numbers, diagnoses and monitoring advice are not results; real results are", () => {
  assert.equal(hasDocumentedResult("c/o cough and breathing difficulty since 2 days, blood investigations done outside"), false);
  assert.equal(isDurationHistory("cough for 2 days"), true);
  assert.equal(isAssessmentFragment("Pancreatic diabetes with uncontrolled blood sugars"), true);
  assert.equal(hasDocumentedResult("Pancreatic diabetes with uncontrolled blood sugars"), false);
  assert.equal(hasDocumentedResult("Repeat GRBS after 2 hours"), false);
  assert.equal(hasDocumentedResult("GRBS 105"), true);
  assert.equal(hasDocumentedResult("GRBS 251 mg/dL"), true);
  assert.equal(hasDocumentedResult("Troponin I sent, result awaited"), false);
  assert.equal(documentedDiagnosisFrom("c/o cough\nImp: Pancreatic diabetes with uncontrolled sugars"), "Pancreatic diabetes with uncontrolled sugars");
  assert.equal(documentedDiagnosisFrom("no impression yet"), null);
});
t("HOV-04 the investigation parser no longer uses a constant before it is defined", () => {
  const hv = src("src/components/HandoverView.tsx");
  const def = hv.indexOf("const labKeywordsRegexForBlocks");
  const use = hv.indexOf("labKeywordsRegexForBlocks.test(c)");
  assert.ok(def > 0 && use > def);
});
t("HOV-05 results are not repeated under management done", () => {
  assert.match(src("src/components/HandoverView.tsx"), /const planDoneLabsText = "";/);
});
t("HOV-07 fever is unit-aware: 99.5 °F is not fever; 100.4 °F and 38.2 °C are", () => {
  assert.equal(isFeverTemperature("99.5°F"), false);
  assert.equal(isFeverTemperature("100.4 F"), true);
  assert.equal(isFeverTemperature("38.2 °C"), true);
  assert.equal(isFeverTemperature("37.4"), false);
  assert.equal(isFeverTemperature("101"), true);
});
t("HOV-08 informing a doctor is not bystander counselling", () => {
  assert.equal(extractBystanderUpdate("Informed to Dr. Anjali S (Emergency)"), null);
  assert.equal(extractBystanderUpdate("Case discussed with medicine resident, informed"), null);
  assert.equal(extractBystanderUpdate("Wife informed about need for ICU admission; decision pending"), "Wife informed about need for ICU admission; decision pending");
});
t("HOV-10 AI rows apply only by exact id; same bed ≠ same patient; identity never from AI; empty AI never blanks", () => {
  const rows = [
    { id: "p1", bed: "Bed 11A", name: "Bed 11A", ageGender: "20F", complaints: "Cough", vitals: "Temp 98.2°F" },
    { id: "p2", bed: "Bed 11A", name: "Bed 11A", ageGender: "58M", complaints: "Chest pain", vitals: "" },
  ];
  const ai = [
    { id: "p2", bed: "Bed 3", name: "Raman", ageGender: "60M", complaints: "Chest pain since 2h", vitals: "" },
    { id: "unknown", complaints: "x" },
    { bed: "Bed 11A", complaints: "would have matched by bed" },
  ];
  const { rows: out, ignored } = applyRefinedRows(rows, ai);
  assert.equal(ignored, 2);
  assert.deepEqual(out[0], rows[0], "p1 untouched though it shares bed 11A");
  assert.deepEqual([out[1].bed, out[1].name, out[1].ageGender, out[1].complaints], ["Bed 11A", "Bed 11A", "58M", "Chest pain since 2h"]);
  const dup = applyRefinedRows(rows, [{ id: "p1", complaints: "a" }, { id: "p1", complaints: "b" }]);
  assert.equal(dup.ignored, 2, "duplicated id is rejected");
  assert.match(src("src/components/HandoverView.tsx"), /applyRefinedRows\(prevRows, json\.rows\)/);
});
t("HOV-01 a failed AI summary is marked FAILED / UNVERIFIED DRAFT, not a normal handover", () => {
  const server = src("server/handover.ts");
  assert.match(server, /extractionStatus: "failed",\s*isHeuristicFallback: true/);
  assert.match(server, /UNVERIFIED DRAFT — AI summary not available/);
  assert.match(server, /extractionStatus: "complete",/);
});

// ── Phase 2: chronology + preprocessing ─────────────────────
const E = (h: string, b: string) => `${h} / Dr. A (Emergency)\n${b}`;
const pos = (txt: string, ...keys: string[]) => keys.map((k) => txt.indexOf(k));
t("P2 newest-first export is put oldest-first by timestamps", () => {
  const raw = [E("04-12-2026 09:10 AM", "Trop I positive"), E("04-12-2026 07:44 AM", "Chest pain since 2h, BP 150/90"), E("03-12-2026 11:30 PM", "Arrived by ambulance")].join("\n");
  const r = orderEMREntries(raw);
  assert.equal(r.method, "timestamps");
  const [a, b, c] = pos(r.text, "Arrived by ambulance", "Chest pain", "Trop I positive");
  assert.ok(a < b && b < c, "date change across midnight is respected");
});
t("P2 oldest-first export is NOT reversed (old code reversed it blindly)", () => {
  const raw = [E("04-12-2026 07:44 AM", "Started on NIV"), E("04-12-2026 10:15 AM", "NIV weaned to 4L O2")].join("\n");
  const r = orderEMREntries(raw);
  const [a, b] = pos(r.text, "Started on NIV", "NIV weaned");
  assert.ok(a < b);
});
t("P2 mixed order + 12 AM/PM + DD-Mon-YY + [Day N] headers", () => {
  const raw = [E("04-Dec-26 12:30 PM", "noon entry"), E("04-Dec-26 12:05 AM", "midnight entry"), E("04-Dec-26 08:00 AM", "morning entry")].join("\n");
  const [m, am, pm] = pos(orderEMREntries(raw).text, "midnight entry", "morning entry", "noon entry");
  assert.ok(m < am && am < pm);
  assert.ok(parseEntryTime("[Day 2] 08:00 AM")! > parseEntryTime("[Day 1] 11:00 PM")!);
  assert.equal(parseEntryTime("Bed 4 seen"), null);
});
t("P2 short entries are kept (old code dropped parts ≤ 20 chars)", () => {
  const raw = [E("04-12-2026 07:44 AM", "Chest pain since 2 hours, ECG ST elevation"), E("04-12-2026 08:00 AM", "Trop I +ve")].join("\n");
  assert.match(orderEMREntries(raw).text, /Trop I \+ve/);
});
t("P2 no timestamps → old newest-first assumption only as fallback; single entry unchanged", () => {
  assert.equal(orderEMREntries("Bed 4. Chest pain. ECG normal.").method, "single");
  assert.equal(orderEMREntries("").text, "");
});
t("P2 preprocess keeps clinical values on device / ABG lines; still drops pure noise", () => {
  const raw = "O2 MASK 5L, SpO2 94%\nVBG-1 pH 7.21 lactate 4.2\nNEB MASK 1 NASAL PRONGS 2\nVIP SCORE 0\nWATERLOW 12\nBP 90/60 after 1L NS";
  const out = preprocessEMR(raw);
  assert.match(out, /SpO2 94%/);
  assert.match(out, /pH 7\.21 lactate 4\.2/);
  assert.match(out, /BP 90\/60/);
  assert.doesNotMatch(out, /NASAL PRONGS 2|VIP SCORE|WATERLOW/);
});

console.log(`\n${passed}/20 printed-handover checks passed`);