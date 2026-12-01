/**
 * ErMate — OPD Editable Scribe Preview (Phase 1) verification. Run: npx tsx verify_opd_editable_preview.ts
 * Pure logic (no Firebase, no AI calls) + source wiring checks. Numbering follows the spec's STEP 7 list.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { newVisit, sanitizeExtraction, buildOpdEmrSections, signBlockers, printBlockers, allergyHits, carryForwardVisit, buildOpdNoteText } from "./src/opd/opdLogic";
import { getOpdField, setOpdField, mergeDictationIntoDraft, editRxField, lineToObs } from "./src/opd/opdPreviewEdit";
import { threeWayMerge } from "./src/utils/docMerge";
import type { OpdVisit } from "./src/opd/opdTypes";

let passed = 0;
const t = (name: string, fn: () => void) => {
  try { fn(); passed++; console.log(`✓ ${name}`); } catch (e) { console.error(`✗ ${name}`); throw e; }
};
const src = (p: string) => readFileSync(p, "utf8");
const clinic = { id: "c1", name: "Medicine OPD 2", specialty: "GEN_MED" as const };
const mk = (visitType: "NEW" | "FOLLOW_UP" | "REPORT_REVIEW" = "NEW") => newVisit({
  clinic, patientId: "MED011226K7Q", token: 7, visitType, ageYears: 58, sex: "M", authorUid: "u1", authorName: "Dr N",
});
const ext = (raw: any) => sanitizeExtraction(raw);
const set = (v: OpdVisit, k: string, val: string) => setOpdField(v, k, val).next;
const view = src("src/opd/OpdVisitView.tsx");
const prev = src("src/opd/OpdScribePreview.tsx");
const pe = src("src/opd/opdPreviewEdit.ts");

const first = ext({
  chiefComplaint: "Giddiness for 3 days", hpi: "Giddiness on standing, no syncope",
  currentMeds: ["Tab Amlodipine 5 mg OD"], allergies: { nkda: false, items: ["Penicillin"] },
  vitals: [{ name: "BP", value: "150/90", unit: "mmHg", time: null }],
  exam: { cardiovascular: "S1 S2 heard, no murmur", respiratory: "Crepitations absent" },
  diagnoses: [{ text: "Hypertension", suspected: false, trend: null, icd10: null }],
  rx: [{ drug: "Tab Telmisartan", dose: "40 mg", route: "oral", frequency: "OD", duration: "1 month", foodTiming: null, instructions: null, asDictated: "telmisartan 40 OD for a month" }],
  advice: ["Low salt diet"], review: "after 4 weeks",
});

// 1 ─ New dictation opens the editable preview
t("1. dictation builds a reviewed draft and opens the full-screen editable preview (Edit / Done editing)", () => {
  const { next } = mergeDictationIntoDraft(mk(), first, new Set());
  assert.equal(next.core.chiefComplaint, "Giddiness for 3 days");
  assert.match(view, /setReviewBoth\(\{ base: baseRef\.current \|\| visit, draft: next/);
  assert.match(view, /review && !entry && \(\s*<OpdScribePreview/);
  assert.match(prev, /"Done editing" : "Edit"/);
  assert.match(prev, /InlineEditCtx\.Provider/);
});

// 2 ─ Follow-up and report-review work
t("2. follow-up / report-review: since-last-visit and reports editable; identity, code, clinic, visit id, type kept", () => {
  for (const vt of ["FOLLOW_UP", "REPORT_REVIEW"] as const) {
    const base = mk(vt);
    let d = mergeDictationIntoDraft(base, ext({ sinceLastVisit: "Better", reports: [{ name: "HbA1c", value: "8.2", unit: "%", time: "12 Nov" }] }), new Set()).next;
    d = set(d, "since", "Better, no giddiness");
    d = set(d, "reports", "HbA1c: 7.9 % (12 Nov)");
    assert.equal(d.core.sinceLastVisit, "Better, no giddiness");
    assert.deepEqual([d.core.reports[0].name, d.core.reports[0].value, d.core.reports[0].unit, d.core.reports[0].time], ["HbA1c", "7.9", "%", "12 Nov"]);
    for (const k of ["id", "patientId", "clinicId", "clinicName", "token", "visitType", "ageYears", "sex", "visitDate"] as const) assert.deepEqual(d[k], base[k]);
  }
});

// 3 ─ CC and HOPI corrected independently
t("3. chief complaint and HPI are separate fields", () => {
  let d = mergeDictationIntoDraft(mk(), first, new Set()).next;
  d = set(d, "cc", "Giddiness x 3 days");
  assert.equal(d.core.chiefComplaint, "Giddiness x 3 days");
  assert.equal(d.core.hpi, "Giddiness on standing, no syncope");
  d = set(d, "hpi", "Postural giddiness. No syncope, no vomiting.");
  assert.equal(d.core.chiefComplaint, "Giddiness x 3 days");
});

// 4 ─ Positives and negatives keep their meaning
t("4. typed negatives stay negatives; NKDA only when typed; allergy names stay positive", () => {
  let d = set(mk(), "exam:respiratory", "No crepitations, no wheeze");
  assert.equal(d.core.exam.respiratory.status, "documented");
  assert.equal(d.core.exam.respiratory.text, "No crepitations, no wheeze");
  assert.equal(d.core.exam.respiratory.source, "manual");
  d = set(d, "allergies", "No known drug allergies");
  assert.equal(d.core.allergies.status, "nkda");
  d = set(d, "allergies", "Sulfa\nPenicillin");
  assert.deepEqual([d.core.allergies.status, d.core.allergies.items], ["documented", ["Sulfa", "Penicillin"]]);
});

// 5 ─ Blanks stay undocumented
t("5. empty = Not documented (never auto-normal, never negative)", () => {
  let d = set(mk(), "exam:abdomen", "Soft, non-tender");
  d = set(d, "exam:abdomen", "");
  assert.equal(d.core.exam.abdomen.status, "not_documented");
  assert.equal(d.core.exam.abdomen.text, null);
  d = set(set(d, "allergies", "Penicillin"), "allergies", "");
  assert.equal(d.core.allergies.status, "not_documented");
  const ex = buildOpdEmrSections(d).find((s) => s.key === "exam")!;
  assert.equal(ex.text, "Not documented");
  // untouched systems are not filled by editing another one
  assert.equal(set(mk(), "exam:cardiovascular", "S1 S2 normal").core.exam.respiratory.status, "not_documented");
  assert.equal(getOpdField(mk(), "exam:general"), "");
});

// 6 ─ Vitals and units persist
t("6. vitals keep value, unit and time; free text is never dropped", () => {
  const d = set(mk(), "vitals", "BP: 130/80 mmHg\nTemp: 98.6 °F (morning)\nPR 88 /min\nAfebrile");
  const v = d.core.vitals.map((o) => [o.name, o.value, o.unit, o.time]);
  assert.deepEqual(v[0], ["BP", "130/80", "mmHg", null]);
  assert.deepEqual(v[1], ["Temp", "98.6", "°F", "morning"]);
  assert.deepEqual(v[2], ["PR", "88", "/min", null]);
  assert.deepEqual(v[3], ["Note", "Afebrile", null, null]);
  assert.equal(lineToObs("SpO2: 97 %", "vt")!.unit, "%");
});

// 7 ─ Rx edits update the structured Rx
t("7. Rx edits change only that field of the structured line (drug/dose/route/frequency/duration/instructions separate)", () => {
  let d = mergeDictationIntoDraft(mk(), first, new Set()).next;
  const id = d.rx[0].id;
  d = set(d, `rx:${id}:dose`, "80 mg");
  d = set(d, `rx:${id}:instructions`, "Check BP weekly");
  const r = d.rx[0];
  assert.deepEqual([r.drug, r.dose, r.route, r.frequency, r.duration, r.instructions], ["Tab Telmisartan", "80 mg", "oral", "OD", "1 month", "Check BP weekly"]);
  d = set(d, "rxNew", "Tab Metformin");
  assert.equal(d.rx.length, 2);
  assert.deepEqual([d.rx[1].dose, d.rx[1].frequency, d.rx[1].confirmed], [null, null, false]); // no defaults
  d = set(d, `rx:${d.rx[1].id}:drug`, ""); // clearing the drug removes the line
  assert.equal(d.rx.length, 1);
  assert.ok(!/emrEdits\[[^\]]+\]\s*=(?!=)/.test(pe), "edits never write export text overrides");
});

// 8 ─ Confirmation resets
t("8. editing a confirmed line clears its tick; new drug clears the old allergy override; Rx tab uses the same rule", () => {
  const line = { id: "rx1", drug: "Tab Amoxicillin", dose: "500 mg", route: "oral", frequency: "TDS", duration: "5 days", foodTiming: null, instructions: null, asDictated: null, confirmed: true, confirmedAt: "x", allergyOverride: "tolerated before" };
  const a = editRxField(line, "dose", "250 mg");
  assert.deepEqual([a.confirmed, a.confirmedAt, a.allergyOverride], [false, null, "tolerated before"]);
  const b = editRxField(line, "drug", "Tab Azithromycin");
  assert.deepEqual([b.confirmed, b.allergyOverride], [false, null]);
  assert.equal(editRxField(line, "dose", "500 mg"), line, "unchanged value keeps the confirmation");
  assert.match(view, /v\.rx\[i\] = editRxField\(v\.rx\[i\], k as RxField/);
});

// 9 ─ Allergy warnings work
t("9. allergy warnings recalculate after preview edits; print/sign stay blocked until confirmed + override", () => {
  let d = mergeDictationIntoDraft(mk(), first, new Set()).next; // penicillin allergy
  d = set(d, "rxNew", "Cap Ampicillin");
  const id = d.rx[1].id;
  for (const [k, val] of [["dose", "500 mg"], ["route", "oral"], ["frequency", "TDS"], ["duration", "5 days"]]) d = set(d, `rx:${id}:${k}`, val);
  assert.ok(allergyHits(d.rx[1], d.core.allergies).length > 0);
  assert.ok(signBlockers(d).length > 0 && printBlockers(d).length > 0);
  assert.equal(d.unconfirmedRxCount, 2, "badges recomputed");
  d = set(d, "allergies", "Sulfa");
  assert.equal(allergyHits(d.rx[1], d.core.allergies).length, 0, "warning follows the edited allergy list");
  assert.match(prev, /Possible allergy/);
});

// 10 ─ Add More keeps edits
t("10. Add more: extracts only the new dictation and keeps preview edits", () => {
  let d = mergeDictationIntoDraft(mk(), first, new Set()).next;
  d = set(d, "cc", "Giddiness x 3 days");
  const edited = new Set(["cc"]);
  const r = mergeDictationIntoDraft(d, ext({ advice: ["Rise slowly from bed"], vitals: [{ name: "PR", value: "88", unit: "/min", time: null }] }), edited);
  assert.equal(r.next.core.chiefComplaint, "Giddiness x 3 days");
  assert.deepEqual(r.next.core.advice, ["Low salt diet", "Rise slowly from bed"]);
  assert.equal(r.conflicts.length, 0);
  assert.match(view, /onAddMore=\{\(\) => setEntry\(\{ mode: "speak", text: "" \}\)\}/, "Add more opens an EMPTY dictation (no re-extraction of earlier text)");
  assert.match(view, /mergeDictationIntoDraft\(cur\.draft, ext, cur\.edited\)/);
});

// 11 ─ No duplicates
t("11. repeating the same facts adds no duplicate meds, dx, investigations, vitals or Rx", () => {
  let d = mergeDictationIntoDraft(mk(), first, new Set()).next;
  d = mergeDictationIntoDraft(d, first, new Set()).next;
  assert.equal(d.core.currentMeds.length, 1);
  assert.equal(d.core.diagnoses.length, 1);
  assert.equal(d.core.vitals.length, 1);
  assert.equal(d.rx.length, 1);
  assert.equal(d.core.advice.length, 1);
});

// 12 ─ Serial observations stay distinct
t("12. serial measurements (different value or time) are kept", () => {
  let d = mergeDictationIntoDraft(mk(), first, new Set()).next;
  d = mergeDictationIntoDraft(d, ext({ vitals: [{ name: "BP", value: "140/86", unit: "mmHg", time: "after rest" }] }), new Set()).next;
  assert.deepEqual(d.core.vitals.map((o) => o.value), ["150/90", "140/86"]);
});

// 13 ─ Contradictions are shown, never silently overwritten
t("13. new dictation contradicting a corrected field → conflict; clinician value kept until they choose", () => {
  let d = mergeDictationIntoDraft(mk(), first, new Set()).next;
  const id = d.rx[0].id;
  d = set(d, `rx:${id}:dose`, "80 mg");
  d = set(d, "exam:cardiovascular", "Soft ejection systolic murmur");
  const r = mergeDictationIntoDraft(d, ext({
    rx: [{ drug: "Tab Telmisartan", dose: "20 mg", route: null, frequency: null, duration: null, foodTiming: null, instructions: null, asDictated: "telmisartan 20" }],
    exam: { cardiovascular: "S1 S2 normal" },
  }), new Set([`rx:${id}:dose`, "exam:cardiovascular"]));
  assert.equal(r.next.rx[0].dose, "80 mg");
  assert.equal(r.next.core.exam.cardiovascular.text, "Soft ejection systolic murmur");
  assert.deepEqual(r.conflicts.map((c) => c.key).sort(), ["exam:cardiovascular", `rx:${id}:dose`].sort());
  assert.equal(r.conflicts.find((c) => c.key === `rx:${id}:dose`)!.proposed, "20 mg");
  assert.match(src("src/opd/opdApplyPlan.ts"), /Decide the highlighted conflicts first/); // Apply decision moved to opdApplyPlan (Residual R7)
});

// 14 ─ Discard leaves the visit unchanged
t("14. Discard writes nothing", () => {
  const body = view.slice(view.indexOf("const discardReview"), view.indexOf("const applyReview"));
  assert.ok(!/saveVisit|persist|saveExact|setVisit/.test(body));
  assert.match(body, /setReviewBoth\(null\)/);
  const before = mk(); const snap = JSON.stringify(before);
  mergeDictationIntoDraft(before, first, new Set()); set(before, "cc", "x");
  assert.equal(JSON.stringify(before), snap, "draft edits never mutate the saved visit object");
});

// 15 ─ Apply saves exactly the reviewed data; no writes / signing / confirmation before Apply
t("15. Apply saves the reviewed draft (flushes the open edit first); nothing written, signed or confirmed before", () => {
  const apply = view.slice(view.indexOf("const applyReview"), view.indexOf("const handleSign"));
  assert.match(apply, /activeElement as HTMLElement \| null\)\?\.blur/);
  assert.match(apply, /await saveExact\(plan\.base, plan\.draft\)/);
  assert.match(view, /saveVisit\(base, next, \{ abortOnConflict: true \}\)/, "Apply is all-or-nothing (Residual R7)");
  assert.ok(!/signVisit|confirmed = true/.test(apply));
  const ext_ = view.slice(view.indexOf("const runExtract"), view.indexOf("// ── Editable preview actions"));
  assert.ok(!/saveVisit|persist\(|saveExact|startNewPatientVisit|startFollowUpVisit/.test(ext_), "extraction does not write");
  assert.ok(!/confirmed:\s*true/.test(pe));
  assert.ok(!/fetch|authenticatedFetch/.test(pe) && !/authenticatedFetch/.test(prev), "manual editing makes no AI calls");
});

// 16 ─ Failed saves keep edits
t("16. a failed save keeps the preview and the edits, with retry", () => {
  const apply = view.slice(view.indexOf("const applyReview"), view.indexOf("const handleSign"));
  assert.match(apply, /if \(!r\.ok \|\| !r\.saved\) \{\s*setReviewBoth\(\{ \.\.\.now, saving: false, saveError:/);
  assert.ok(apply.indexOf("setReviewBoth(null)") > apply.indexOf("if (!r.ok"), "draft cleared only after a confirmed save");
  assert.match(prev, /saveError &&/);
});

// 17 ─ Concurrent updates detected
t("17. concurrent change on another device → both versions offered, never silently overwritten", () => {
  const base = mk(); (base as any).rev = 1;
  const remote = set(set(base, "advice", "Walk daily"), "cc", "Vertigo"); (remote as any).rev = 2;
  const mine = set(set(base, "advice", "Avoid driving"), "cc", "Giddiness");
  const m = threeWayMerge(base, mine, remote, new Set(["updatedAt", "rev", "ccPreview", "openFlagCount", "unconfirmedRxCount"]));
  assert.deepEqual(m.conflicts, ["core.chiefComplaint"], "same field = conflict");
  assert.deepEqual((m.merged as OpdVisit).core.advice, ["Walk daily", "Avoid driving"], "list additions from both devices kept (Residual R5)");
  assert.match(view, /setReviewBoth\(\{ \.\.\.cur, concurrent: plan\.concurrent/);
  assert.match(prev, /Keep my reviewed version/);
});

// 18 ─ Signed visits protected
t("18. signed visit: preview cannot apply; store refuses signed writes", () => {
  const apply = view.slice(view.indexOf("const applyReview"), view.indexOf("const handleSign"));
  assert.match(apply, /visit\.status === "signed"/);
  assert.match(src("src/opd/opdApplyPlan.ts"), /latest\?\.status === "signed"/);
  assert.match(src("src/utils/mergedWrite.ts"), /remote\.status === "signed"\) throw/); // shared store transaction body
  assert.match(view, /if \(readOnly\) \{ notify\("Visit is signed"/);
});

// 19 ─ EMR export and Rx slip reflect the reviewed data; edits clear stale wording overrides
t("19. export text and note come from the edited structured fields", () => {
  let d = mergeDictationIntoDraft(mk(), first, new Set()).next;
  d.emrEdits = { assessment: "old wording" };
  d = set(d, "dx", "Hypertension — worse\nOrthostatic hypotension (suspected)");
  const a = buildOpdEmrSections(d).find((s) => s.key === "assessment")!;
  assert.ok(!a.edited && /Orthostatic hypotension \(suspected\)/.test(a.text) && /Hypertension — worse/.test(a.text));
  d = set(d, `rx:${d.rx[0].id}:dose`, "80 mg");
  assert.match(buildOpdEmrSections(d).find((s) => s.key === "rx")!.text, /80 mg/);
  assert.match(buildOpdNoteText(d, { name: "Dr N" }), /80 mg/);
  assert.match(src("src/opd/opdRxSlip.ts"), /v\.rx|visit\.rx/, "Rx slip prints the structured rx lines");
});

// 20 ─ Carried-forward + flags preserved; ER / ICU untouched
t("20. carried-forward flags and clarification flags kept; ER/ICU files untouched by this package", () => {
  const prevVisit = mergeDictationIntoDraft(mk(), first, new Set()).next;
  const fu = carryForwardVisit(prevVisit, { clinic, patientId: "MED011226K7Q", token: 3, visitType: "FOLLOW_UP", ageYears: 58, sex: "M", authorUid: "u1", authorName: null });
  const d = set(fu, "advice", "Walk daily");
  assert.ok(d.core.diagnoses.every((x) => x.carried), "unrelated edits do not confirm carried items");
  assert.equal(d.core.allergies.carried, fu.core.allergies.carried);
  const flagged = mergeDictationIntoDraft(mk(), ext({ rx: [{ drug: "Tab Metformin", dose: "500 mg", route: null, frequency: null, duration: null, foodTiming: null, instructions: null, asDictated: "metformin 500" }] }), new Set()).next;
  assert.equal(flagged.flags.filter((f) => !f.resolved).length, 1);
  let r = flagged; const id = r.rx[0].id;
  for (const [k, val] of [["route", "oral"], ["frequency", "BD"]]) r = set(r, `rx:${id}:${k}`, val);
  assert.equal(r.flags.filter((f) => !f.resolved).length, 1, "flag stays until every missing field is given");
  r = set(r, `rx:${id}:duration`, "1 month");
  assert.equal(r.flags.filter((f) => !f.resolved).length, 0);
  assert.ok(!/opdPreviewEdit|OpdScribePreview/.test(src("src/components/CaseSheetPrintView.tsx") + src("src/lib/previewedit.ts") + src("src/icu/IcuNoteView.tsx")));
});

console.log(`\n${passed}/20 OPD editable-preview checks passed`);