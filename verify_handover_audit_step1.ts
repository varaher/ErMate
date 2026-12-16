// Handover audit 16 Dec 2026 — Step 1 regression (pure helpers). Synthetic records only, no patient data.
// Run: npx tsx verify_handover_audit_step1.ts
import assert from "node:assert/strict";
import { mergeFindingLines, readInitialAssessment, isSupportedByEvidence, buildQuickPasteDone, classifyMedications } from "./src/utils/handoverModel.ts";
import { hasDocumentedResult, splitLegacyAssessment, extractBystanderUpdates, extractBystanderLines, vitalTiles, parseAssessmentBlocks } from "./src/utils/handoverAssessment.ts";
import { cleanAssessmentForPrint } from "./src/utils/handoverPrintHtml.ts";
import { hasAnyClinicalContent } from "./src/utils/caseLifecycle.ts";
import { toSafeHandoverAiInput } from "./server/handoverAiInput.ts";

let pass = 0;
const t = (n: string, f: () => void) => { f(); pass++; console.log("  ok", n); };

// HOV-R02
t("R02 troponin <0.04 and >0.04 are both kept", () => {
  assert.equal(mergeFindingLines(["Troponin <0.04 ng/mL", "Troponin >0.04 ng/mL"]).length, 2);
});
t("R02 K 5.5 not hemolysed / hemolysed are both kept (either order)", () => {
  assert.equal(mergeFindingLines(["K 5.5 not hemolysed", "K 5.5 hemolysed"]).length, 2);
  assert.equal(mergeFindingLines(["K 5.5 hemolysed", "K 5.5 not hemolysed"]).length, 2);
});
t("R02 repeat value is kept; structured echo still collapses", () => {
  assert.equal(mergeFindingLines(["Repeat K 5.5", "K 5.5"]).length, 2);
  assert.equal(mergeFindingLines(["VBG: pH 7.31, pCO2 48", "pH: 7.31"]).length, 1);
});
// HOV-R03
t("R03 'CT brain at 14:00' is not a result; real findings still are", () => {
  assert.equal(hasDocumentedResult("CT brain at 14:00"), false);
  assert.equal(hasDocumentedResult("CT brain: at 14:00"), false);
  assert.equal(hasDocumentedResult("[14:00] CT brain: no acute bleed"), true);
  assert.equal(hasDocumentedResult("[08:00] VBG pH 7.31"), true);
});
// HOV-R05
t("R05 IPSG checked with no status is NOT given", () => {
  const m = classifyMedications([{ drugName: "Inj Ceftriaxone", dose: "1 g", ipsgVerified: true, timeGiven: "" }]);
  assert.equal(m.given.length, 0);
  assert.equal(m.lines[0].status, "unknown");
  assert.match(m.unknown[0], /IPSG checked — administration not documented/);
});
t("R05 one 'given' note cannot confirm two doses of the same drug", () => {
  const m = classifyMedications([{ drugName: "Insulin", dose: "1 unit", timeGiven: "" }, { drugName: "Insulin", dose: "2 units", timeGiven: "" }], [{ content: "Insulin given" }]);
  assert.equal(m.given.length, 0);
});
t("R05 a single dose with a 'given' note is given", () => {
  assert.equal(classifyMedications([{ drugName: "Ondansetron", dose: "4 mg", timeGiven: "" }], [{ content: "Ondansetron given" }]).given.length, 1);
});
t("R05 held / cancelled are never ordered (no task), ordered stays ordered", () => {
  const m = classifyMedications([
    { drugName: "Metoprolol", status: "held", timeGiven: "" },
    { drugName: "Heparin", instruction: "cancelled", timeGiven: "" },
    { drugName: "Pantoprazole", status: "ordered", timeGiven: "" },
    { drugName: "Paracetamol", status: "given", timeGiven: "10:00" },
  ]);
  assert.equal(m.held.length, 1); assert.equal(m.cancelled.length, 1);
  assert.deepEqual(m.ordered.map((x) => x.split(" ")[0]), ["Pantoprazole"]);
  assert.equal(m.given.length, 1);
});
// HOV-R06
t("R06 Quick Paste 'withheld' / 'not given' never get a checkmark", () => {
  const r = buildQuickPasteDone({ cardDone: ["Drug A withheld", "Drug B not given", "Drug C given"] });
  assert.ok(!r.done.some((d) => /✓ Drug [AB]/.test(d)));
  assert.ok(r.done.includes("✓ Drug C given"));
  assert.equal(r.notCompleted.length, 2);
  assert.ok(r.done.some((d) => /^• Not given \/ held/.test(d)));
});
// HOV-R07
t("R07 new headings are their own blocks, not diagnosis / results", () => {
  const txt = "PROVISIONAL DIAGNOSIS\nDKA\n\nINITIAL ASSESSMENT\nB — Breathing: Kussmaul\n\nINVESTIGATION FINDINGS\n• pH 7.1\n\nDifferentials: HHS\n\nPROGRESS NOTES / REASSESSMENT\nBetter at 4 h";
  const s = splitLegacyAssessment(txt);
  assert.equal(s.diagnosis, "DKA");
  assert.equal(s.results, "• pH 7.1");
  assert.match(s.initial, /Kussmaul/); assert.match(s.progress, /Better/); assert.equal(s.differentials, "HHS");
  assert.ok(!/Kussmaul|Better|HHS/.test(s.diagnosis + s.results));
  assert.ok(parseAssessmentBlocks(txt).some((b) => b.key === "initial"));
});
// HOV-R08
t("R08 status Normal with severe text is NOT 'no abnormality'", () => {
  const ia = readInitialAssessment({ primaryAssessment: { breathingStatus: "Normal", breathing: "Severe work of breathing" } } as any);
  assert.ok(!ia.primarySurvey.includes("A–E: no abnormality documented"));
  assert.match(ia.primarySurvey.join("\n"), /Severe work of breathing.*verify/);
});
// HOV-R13
t("R13 print cleaner keeps 'RR 20 on 5 L O2' when the cell has HR 20 · GRBS 5", () => {
  assert.match(cleanAssessmentForPrint("Vitals: RR 20 on 5 L O2", "HR 20 · GRBS 5 · SpO2 92%"), /RR 20 on 5 L O2/);
  assert.equal(cleanAssessmentForPrint("Vitals: HR 20, SpO2 92%", "HR 20 · GRBS 5 · SpO2 92%"), "");
});
// HOV-R16
t("R16 a case with only a structured lactate result has clinical content", () => {
  assert.equal(hasAnyClinicalContent({ id: "t", status: "Active", investigationResults: [{ name: "Lactate", value: "6.4" }] } as any), true);
  assert.equal(hasAnyClinicalContent({ id: "t", status: "Active" } as any), false);
});
// HOV-R18
t("R18 wrong time and 'no evidence of' are not text matches", () => {
  assert.equal(isSupportedByEvidence("[14:00] Drug A given", "[08:00] Drug A given"), false);
  assert.equal(isSupportedByEvidence("[08:00] Drug A given", "[08:00] Drug A given"), true);
  assert.equal(isSupportedByEvidence("chest pain", "No evidence of chest pain"), false);
  assert.equal(isSupportedByEvidence("chest pain", "c/o chest pain since morning"), true);
});
// HOV-R19
t("R19 AI payload keeps structured results, orders, A–E and a medication array", () => {
  const out = toSafeHandoverAiInput({
    investigationResults: [{ name: "Lactate", value: "6.4", unit: "mmol/L", flag: "HIGH" }],
    investigationsOrdered: [{ name: "CT brain", status: "ordered" }],
    primaryAssessment: { breathingStatus: "Abnormal", survey: { breathing: { workOfBreathing: "increased" } } },
    medications: ["Tab Metformin 500 mg", { drugName: "Tab Amlodipine", dose: "5 mg" }],
  });
  assert.match(out.investigationResults, /Lactate: 6\.4 mmol\/L \[HIGH\]/);
  assert.match(out.investigationsOrdered, /CT brain \(ordered\)/);
  assert.match(out.primarySurvey, /workOfBreathing increased/);
  assert.match(out.medications, /Metformin.*Amlodipine 5 mg/);
});
// HOV-R20
t("R20 two counselling lines in one note are both kept", () => {
  assert.deepEqual(extractBystanderLines("Wife told about admission\nSon informed about pending reports"), ["Wife told about admission", "Son informed about pending reports"]);
  assert.equal(extractBystanderUpdates([{ content: "Wife told about admission\nSon informed about pending reports" }]).split("\n").length, 2);
  assert.equal(extractBystanderLines("Family history of DM").length, 0);
});
// HOV-R23
t("R23 'Not documented' gives no vital tile", () => {
  assert.equal(vitalTiles("Not documented").length, 0);
  assert.equal(vitalTiles("BP 120/80 · HR 90").length, 2);
});

console.log(`\n${pass} handover audit step-1 checks passed`);