// Handover clinical-integrity checks (14 Dec 2026). Synthetic cases only — no patient data.
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  investigationLine, mergeFindingLines, readCasePlan, isBedOnlyName, paginateRows, estimateRowHeight, isPlaceholderResult,
} from "./src/utils/handoverModel.ts";
import { applyRefinedRows, mergeRefinedField, hasDocumentedResult } from "./src/utils/handoverAssessment.ts";
import { toSafeHandoverAiInput } from "./server/handoverAiInput.ts";

let pass = 0;
const t = (n: string, f: () => void) => { f(); pass++; console.log("  ok", n); };
const read = (p: string) => fs.readFileSync(p, "utf8");
const hv = read("src/components/HandoverView.tsx");
const srv = read(fs.readdirSync(".").find((f) => /^serv.r\.ts$/.test(f))!);

// ── investigations ────────────────────────────────────────────────────────
t("a documented value is a result", () => {
  const l = investigationLine({ testName: "Creatinine", result: "2.1 mg/dL" })!;
  assert.equal(l.kind, "result");
  assert.match(l.text, /Creatinine: 2\.1/);
  assert.ok(!/Result available/i.test(l.text));
});
t("no result and no status → listed, 'result not documented', NEVER pending", () => {
  const l = investigationLine({ testName: "CBC" })!;
  assert.equal(l.kind, "listed");
  assert.match(l.text, /CBC — result not documented/);
  assert.ok(!/pending|awaited/i.test(l.text));
});
t("documented statuses are echoed as documented: ordered / sent / collected / performed / resulted / reviewed", () => {
  const want: Record<string, RegExp> = { ordered: /ordered/, sent: /sent/, collected: /sample collected/, performed: /performed, result not documented/, resulted: /resulted/, reviewed: /result reviewed/ };
  for (const [st, re] of Object.entries(want)) {
    const l = investigationLine({ testName: "Trop I", status: st })!;
    assert.equal(l.kind, "listed");
    assert.match(l.text, re, st);
  }
});
t("a placeholder in the result field is not a result", () => {
  for (const r of ["pending", "Awaited", "sent", "sample collected", "repeat after 4h", "to be done", "", "-"]) assert.ok(isPlaceholderResult(r), r);
  assert.ok(!isPlaceholderResult("7.31"));
});
t("a listed line is never classified as a documented result by the sheet", () => {
  assert.equal(hasDocumentedResult("CBC — result not documented"), false);
  assert.equal(hasDocumentedResult("Trop I — sent"), false);
  assert.equal(hasDocumentedResult("Creatinine: 2.1 mg/dL"), true);
});
t("time is kept with the line when documented", () => {
  assert.match(investigationLine({ testName: "VBG", result: "pH 7.31", resultTime: "14:20" })!.text, /\[14:20\]/);
});

// ── de-duplication keeps serial values ────────────────────────────────────
t("the same value written two ways is shown once", () => {
  const out = mergeFindingLines(["VBG: pH 7.31, pCO2 48, HCO3 19", "pH: 7.31", "pCO2: 48"]);
  assert.equal(out.length, 1);
});
t("a repeat value (serial VBG) is a different value and is kept", () => {
  const out = mergeFindingLines(["VBG 10:00 pH 7.20 lactate 5.1", "VBG 14:00 pH 7.34 lactate 2.2"]);
  assert.equal(out.length, 2);
  assert.ok(out.join("\n").includes("7.20") && out.join("\n").includes("7.34"));
});
t("70 serial VBG lines are all kept", () => {
  const rows = Array.from({ length: 70 }, (_, i) => `VBG ${String(i).padStart(2, "0")}:00 pH 7.${10 + (i % 80)} pCO2 ${30 + i}`);
  assert.equal(mergeFindingLines(rows).length, 70);
});
t("an exact repeat line is dropped, a line with new information is not", () => {
  const out = mergeFindingLines(["CXR: right lower zone opacity", "cxr: right lower zone opacity", "CXR: right lower zone opacity, no effusion"]);
  assert.equal(out.length, 2);
});

// ── plan columns from structured fields ───────────────────────────────────
const baseCase: any = {
  id: "c1", sampleHistory: { allergies: "Penicillin" }, dispositionAndPlan: {}, investigations: [], treatments: [],
};
t("procedures and infusions are Done; consults requested and planned disposition are To Be Done", () => {
  const p = readCasePlan({
    ...baseCase, otherProcedures: "Foley catheter\nICD insertion", infusions: [{ id: "i", fluidName: "Noradrenaline", dose: "4 mg", dilution: "50 ml", rate: "5 ml/h" }],
    dispositionAndPlan: { consultsRequested: ["Cardiology"], pendingInvestigations: ["Echo"], destinationUnit: "MICU" },
    dispositionDetails: { dispositionType: "Admit" },
  });
  const done = p.done.join("\n"), todo = p.toBeDone.join("\n");
  assert.match(done, /Procedure: Foley catheter/); assert.match(done, /Infusion: Noradrenaline/);
  assert.match(todo, /Consult requested: Cardiology/); assert.match(todo, /Pending investigations \(as documented\): Echo/); assert.match(todo, /Disposition planned: Admit to MICU/);
  assert.ok(!/Cardiology/.test(done));
});
t("differentials are read separately from the diagnosis", () => {
  const p = readCasePlan({ ...baseCase, differentials: [{ diagnosis: "ACS" }, { diagnosis: "PE" }], provisionalDifferentialDiagnoses: "Aortic dissection" });
  assert.deepEqual(p.differentials, ["ACS", "PE", "Aortic dissection"]);
});
t("allergy is read; nothing is invented when fields are empty", () => {
  assert.equal(readCasePlan(baseCase).allergy, "Penicillin");
  const e = readCasePlan({ id: "x" } as any);
  assert.deepEqual([e.done, e.toBeDone, e.differentials, e.allergy], [[], [], [], ""]);
});
t("an investigation ordered with no status is listed, not 'pending'", () => {
  const p = readCasePlan({ ...baseCase, investigationsOrdered: [{ name: "CT brain" }, { name: "Echo", status: "ordered" }] });
  assert.ok(p.toBeDone.some((x) => /CT brain — listed, result not documented/.test(x)));
  assert.ok(p.toBeDone.some((x) => /Echo — ordered/.test(x)));
  assert.ok(!p.toBeDone.some((x) => /pending/i.test(x) && /CT brain/.test(x)));
});

// ── AI merge: add, never replace ──────────────────────────────────────────
t("AI cannot replace documented text", () => {
  assert.equal(mergeRefinedField("assessment", "Sepsis, lactate 4.1", "Possible infection"), "Sepsis, lactate 4.1");
  assert.equal(mergeRefinedField("complaints", "Chest pain x 2h", "Chest discomfort"), "Chest pain x 2h");
});
t("AI fills an empty or 'Not documented' field", () => {
  assert.equal(mergeRefinedField("history", "", "T2DM"), "T2DM");
  assert.equal(mergeRefinedField("history", "Not documented", "T2DM"), "T2DM");
});
t("AI adds only missing lines to Done / To Be Done and keeps every local line", () => {
  const local = "✓ Foley catheter\n✓ ECG done";
  const out = mergeRefinedField("planDone", local, "✓ ECG done\n✓ IV cannula");
  assert.ok(out.includes("Foley catheter") && out.includes("ECG done") && out.includes("IV cannula"));
  assert.equal((out.match(/ECG done/g) || []).length, 1);
});
t("applyRefinedRows keeps source tokens, keeps identity, ignores unknown ids", () => {
  const rows: any[] = [{ id: "a", bed: "8", name: "Bed 8", assessment: "NSTEMI, trop 0.9", planDone: "✓ Aspirin 300 mg", complaints: "" }];
  const r = applyRefinedRows(rows, [{ id: "a", bed: "99", name: "Someone", assessment: "ACS", planDone: "✓ Heparin", complaints: "Chest pain" }, { id: "zz", assessment: "x" }]);
  assert.equal(r.ignored, 1);
  const o = r.rows[0] as any;
  assert.equal(o.bed, "8"); assert.equal(o.name, "Bed 8");
  assert.ok(o.assessment.includes("NSTEMI") && o.assessment.includes("0.9"));
  assert.ok(o.planDone.includes("Aspirin 300 mg") && o.planDone.includes("Heparin"));
  assert.equal(o.complaints, "Chest pain");
});

// ── AI input whitelist ────────────────────────────────────────────────────
t("AI input never says 'result pending' and carries status and structured fields", () => {
  const out = toSafeHandoverAiInput({
    id: "p1", bedNo: "8", investigations: [{ testName: "CBC", result: "" }, { testName: "Trop", result: "", status: "sent" }, { testName: "Cr", result: "2.0", resultTime: "10:00" }],
    treatments: [{ drugName: "Aspirin", dose: "300 mg", route: "PO", status: "given", timeGiven: "09:10" }, { drugName: "Heparin", dose: "5000 U", route: "IV" }],
    differentials: [{ diagnosis: "ACS" }], otherProcedures: "Foley", infusions: [{ fluidName: "NS", dose: "1 L", rate: "100 ml/h" }],
    dispositionAndPlan: { consultsRequested: ["Cardiology"], pendingInvestigations: ["Echo"], destinationUnit: "MICU" },
    secondaryAssessment: "Chest clear", treatmentNotes: "Held metformin",
  });
  assert.ok(!/result pending/i.test(out.investigations));
  assert.match(out.investigations, /CBC: result not documented/);
  assert.match(out.investigations, /Trop: status sent, result not documented/);
  assert.match(out.investigations, /Cr: 2\.0 \[10:00\]/);
  assert.match(out.treatments, /Aspirin 300 mg PO \(given 09:10\)/);
  assert.match(out.treatments, /Heparin 5000 U IV \(given\/ordered status not documented\)/);
  assert.equal(out.differentials, "ACS"); assert.equal(out.procedures, "Foley");
  assert.match(out.infusions, /NS 1 L @ 100 ml\/h/);
  assert.equal(out.consultsRequested, "Cardiology"); assert.equal(out.pendingInvestigations, "Echo");
  assert.match(out.plannedDisposition, /MICU/); assert.equal(out.secondaryAssessment, "Chest clear"); assert.equal(out.treatmentNotes, "Held metformin");
});

// ── identity ──────────────────────────────────────────────────────────────
t("bed-only: 'Bed N' and placeholders are not printed as a name under the bed", () => {
  for (const n of ["Bed 8", "Bed 24A", "Not documented", "Unidentified patient", "", "Bed not documented"]) assert.ok(isBedOnlyName(n), n);
  assert.ok(!isBedOnlyName("Ramesh"));
  assert.ok(!/<div[^>]*>\$\{row\.name\}<\/div>(?!\s*`)/.test(hv.replace(/\$\{!isBedOnlyName\(row\.name\)[^}]*\}/g, "")), "unconditional name print");
});

// ── pagination ────────────────────────────────────────────────────────────
t("short rows share a sheet; order is never changed", () => {
  const rows = Array.from({ length: 5 }, (_, i) => ({ i, cells: ["Bed " + i, "fever", "HTN", "Sepsis", "✓ ECG", "□ CBC", "BP 100/60"] }));
  const pages = paginateRows(rows, (r) => r.cells);
  assert.ok(pages.length >= 1 && pages.length <= 3);
  assert.deepEqual(pages.flat().map((r) => r.i), [0, 1, 2, 3, 4]);
});
t("a very long row gets a sheet of its own and nothing is dropped", () => {
  const long = Array.from({ length: 70 }, (_, i) => `VBG ${i}:00 pH 7.${i} pCO2 4${i}`).join("\n");
  const rows = [{ i: 0, cells: ["Bed 1", "x", "y", long, "", "", ""] }, { i: 1, cells: ["Bed 2", "x", "y", "short", "", "", ""] }, { i: 2, cells: ["Bed 3", "x", "y", "short", "", "", ""] }];
  const pages = paginateRows(rows, (r) => r.cells);
  assert.ok(estimateRowHeight(rows[0].cells) > 820);
  assert.deepEqual(pages[0].map((r) => r.i), [0]);
  assert.deepEqual(pages.flat().map((r) => r.i), [0, 1, 2]);
});
t("an empty list still prints one sheet", () => assert.equal(paginateRows([], () => []).length, 1));

// ── wiring ────────────────────────────────────────────────────────────────
t("registry + Quick Paste are wired to the model (no 'Result available:', no assumed pending)", () => {
  assert.ok(!/Result available:/.test(hv.replace(/\/\/[^\n]*/g, "")), "Result available: noise returned");
  assert.ok(!/"Pending result"/.test(hv) && !/Sample collected \(Pending\)/.test(hv));
  assert.ok(/readCasePlan\(c\)/.test(hv) && /paginateRows\(/.test(hv) && /investigationLine\(/.test(hv));
  assert.ok(!/const chunkRows/.test(hv.replace(/\n\s*\/\/.*/g, "")) || !/chunkRows\([^)]*,\s*2\)/.test(hv), "two-rows-per-page packing remains");
});
t("Quick Paste: Ordered is not Done; assessment is not the diagnosis; Await lines stay in the table", () => {
  assert.ok(/orderedNotGiven/.test(hv) && /Ordered — given not documented/.test(hv));
  assert.ok(!/const ass = card\?\.diagnosis/.test(hv));
  assert.ok(!/planToBeDone: toBeDoneText\.split\("\\n"\)\.filter\(\(l\) => !\/\^\\W\*Await/.test(hv));
});
t("card label is honest", () => { assert.ok(/Listed — result not documented/.test(hv) && !/Sent — result awaited"/.test(hv)); });
t("compile-sheet has no Gemini fallback and labels the model honestly", () => {
  const i = srv.indexOf('/api/handover/compile-sheet');
  const body = srv.slice(i, srv.indexOf("// 6.7.", i));
  assert.ok(!/generateContent|GEMINI_PRO_MODEL|gemini-pro-fallback/.test(body), "Gemini in compile-sheet");
  assert.ok(!/claude-3-5-sonnet/.test(body));
  assert.ok(/claude-sonnet-4-6/.test(body));
  assert.ok(/NEVER infer/.test(body));
});
t("no UHID / patient name added to the AI input", () => {
  const out = toSafeHandoverAiInput({ id: "p", patient: { name: "Test Person" }, rawNotes: "Test Person has chest pain" });
  assert.ok(!/Test Person/.test(JSON.stringify(out)));
});

console.log(`\n${pass} checks passed`);