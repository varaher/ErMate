/**
 * Integrated Handover Clinical Integrity, Unified Model & Export Consistency Verification.
 * Run: npx tsx verify_handover_unification.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  classifyMedications,
  buildQuickPasteDone,
  mergeFindingLines,
  readCasePlan,
  readInitialAssessment,
  formatStructuredInvestigationResult,
  extractOxygenDeliveryFromCase,
  extractLatestVitalsFromCase,
  formatHandoverPlainText,
} from "./src/utils/handoverModel.ts";
import {
  hasLeftTheEr,
  isBoardingForHandover,
  isOnHandoverList,
  handoverLeftOutReason,
  isCaseOperationallyActive,
} from "./src/utils/caseLifecycle.ts";
import {
  hasDocumentedResult,
  vitalsOnly,
  vitalTiles,
} from "./src/utils/handoverAssessment.ts";
import {
  buildHandoverWordBody,
  buildHandoverWordDocument,
  cleanAssessmentForPrint,
} from "./src/utils/handoverPrintHtml.ts";
import { formatHandoverWhatsApp } from "./src/utils/whatsappShare.ts";

let passed = 0;
let failed = 0;
const test = (name: string, fn: () => void) => {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err: any) {
    failed++;
    console.log(`  ✗ [FAIL] ${name} — ${err.message}`);
  }
};

const hv = fs.readFileSync("src/components/HandoverView.tsx", "utf8");
const srv = fs.readFileSync("server.ts", "utf8");

// ── 1. Medication Administration Classification (No Contradictions Promoted to Given) ──
test("contradictory single med (status: given + instruction: hold/cancel/not given) is NEVER in given", () => {
  const m1 = classifyMedications([
    { drugName: "Inj Heparin", dose: "5000 U", route: "IV", status: "given", instruction: "Hold pending CT brain", timeGiven: "" },
  ]);
  assert.equal(m1.given.length, 0, `expected 0 given, got ${JSON.stringify(m1.given)}`);

  const m2 = classifyMedications([
    { drugName: "Inj Enoxaparin", dose: "40 mg", status: "given", instruction: "Cancelled by team", timeGiven: "10:00" },
  ]);
  assert.equal(m2.given.length, 0);

  const m3 = classifyMedications([
    { drugName: "Tab Aspirin", dose: "300 mg", status: "administered", timeGiven: "Not given" },
  ]);
  assert.equal(m3.given.length, 0);
});

test("contradictory duplicate med records (same drug given + held/not_given) NEVER appear in given", () => {
  const m = classifyMedications([
    { drugName: "Inj Heparin", dose: "5000 U", status: "given", timeGiven: "" },
    { drugName: "Inj Heparin", dose: "5000 U", status: "held", timeGiven: "" },
  ]);
  assert.equal(m.given.length, 0, `conflicting duplicate must not be in given: ${JSON.stringify(m.given)}`);
});

test("med marked status: given is NOT promoted to given when clinical note says it was withheld/held/not given", () => {
  const m = classifyMedications(
    [{ drugName: "Aspirin", dose: "300 mg", status: "given", timeGiven: "" }],
    [{ content: "10:30: Aspirin withheld due to active hematemesis" }]
  );
  assert.equal(m.given.length, 0, `note negation must block given: ${JSON.stringify(m.given)}`);
});

test("held / cancelled / ordered / undocumented / IPSG-checked-only meds never enter given", () => {
  const m = classifyMedications([
    { drugName: "Clopidogrel", dose: "300 mg", instruction: "hold", timeGiven: "" },
    { drugName: "Metformin", dose: "500 mg", status: "cancelled", timeGiven: "" },
    { drugName: "Ceftriaxone", dose: "2 g", status: "ordered", timeGiven: "" },
    { drugName: "Pantoprazole", dose: "40 mg", ipsgVerified: true, timeGiven: "" },
  ]);
  assert.equal(m.given.length, 0);
  assert.equal(m.held.length, 1);
  assert.equal(m.cancelled.length, 1);
  assert.equal(m.ordered.length, 1);
  assert.equal(m.unknown.length, 1);
});

test("Quick Paste done classifier blocks contradictory medication statements from ✓", () => {
  const r = buildQuickPasteDone({
    cardDone: ["Heparin 5000 U given", "Heparin 5000 U withheld"],
    investigationNames: ["ECG"],
  });
  assert.ok(!r.done.some((l) => /^✓.*Heparin/i.test(l)), `contradictory Heparin must not have ✓: ${JSON.stringify(r.done)}`);
  assert.ok(r.done.some((l) => /ECG/.test(l)));
});

test("HandoverView removes legacy classifyTreatments completely and uses classifyMedications across workflows", () => {
  assert.equal(/\bfunction\s+classifyTreatments\b/.test(hv), false, "classifyTreatments definition must be removed");
  assert.equal(/\bclassifyTreatments\s*\(/.test(hv), false, "classifyTreatments calls must be replaced");
  assert.ok(/\bclassifyMedications\s*\(/.test(hv), "classifyMedications must be wired in HandoverView");
});

// ── 2. Structured Investigations, Serial Measurements, Vitals Timestamps, RR & O2 Delivery ──
test("HandoverView preserves investigationResults, investigationsOrdered, and does NOT use 18-char substring truncation", () => {
  assert.equal(/substring\(0,\s*18\)/.test(hv), false, "18-char substring truncation drops serial measurements");
  assert.ok(/c\.investigationResults\b/.test(hv), "must read structured c.investigationResults");
  assert.ok(/c\.investigationsOrdered\b/.test(hv), "must read structured c.investigationsOrdered");
});

test("explicit negative findings are preserved as documented results", () => {
  assert.equal(hasDocumentedResult("Troponin I negative"), true);
  assert.equal(hasDocumentedResult("CTPA: No PE"), true);
  assert.equal(hasDocumentedResult("EFAST: No free fluid"), true);
  assert.equal(hasDocumentedResult("Chest X-ray: No pneumothorax"), true);
});

test("HandoverView reads vitalsHistory, rr, o2Delivery and NEVER fabricates current wall-clock time for undated vitals", () => {
  assert.equal(/const nowTime = new Date\(\)\.toLocaleTimeString/.test(hv), false, "must not fabricate wall-clock time");
  assert.ok(/vitalsHistory/.test(hv), "must inspect c.vitalsHistory");
  assert.ok(/o2Delivery|oxygenDelivery/.test(hv), "must preserve oxygen delivery");
});

test("vitalsOnly preserves oxygen delivery (room air / O2 flow) alongside RR and vitalTiles parses it cleanly", () => {
  const vAir = vitalsOnly("BP 130/80 HR 88 RR 22 SpO2 98% room air Temp 98.6 F");
  assert.match(vAir, /RR 22/);
  assert.match(vAir, /SpO2 98%\s*\(room air\)/i);
  const vO2 = vitalsOnly("BP 110/70 HR 110 RR 28 SpO2 94% on 5 L O2 via nasal prongs");
  assert.match(vO2, /RR 28/);
  assert.match(vO2, /SpO2 94%.*5\s*L\s*O2/i);
  const tiles = vitalTiles(vO2);
  assert.ok(tiles.some((t) => t.label === "SpO2" && /94%/.test(t.value)));
  assert.ok(tiles.some((t) => t.label === "RR" && t.value === "28"));
});

// ── 3. Confirmed Physical Departure vs Disposition Decision Alone ──
test("disposition decision alone (Discharge / LAMA / Admit / Refer) with Active status and no physical departure stays on Handover", () => {
  const now = new Date("2026-12-16T08:00:00Z");
  for (const disp of ["Discharge", "LAMA", "Absconded", "Death", "Admit", "Refer", "ER Observation"] as const) {
    const c: any = {
      id: `pt-${disp}`,
      status: "Active",
      bedNo: "Bed 4",
      patient: { presentingComplaint: "Chest pain", age: 50, gender: "Male" },
      vitals: {},
      dispositionDetails: { dispositionType: disp },
    };
    assert.equal(hasLeftTheEr(c), false, `${disp} decision alone must NOT mean physically departed`);
    assert.equal(isBoardingForHandover(c), true, `${disp} with Active status & no departure should stay boarding`);
    assert.equal(isOnHandoverList(c, [], [], now), true, `${disp} pending departure must remain on handover list`);
    assert.equal(handoverLeftOutReason(c, now), null);
  }
});

test("confirmed physical departure (leftErAt / departedAt / hasLeftEr / Discharged status) removes patient from Handover", () => {
  const now = new Date("2026-12-16T08:00:00Z");
  const departed1: any = { id: "d1", status: "Active", leftErAt: "2026-12-16T07:45:00Z", dispositionDetails: { dispositionType: "Discharge" } };
  const departed2: any = { id: "d2", status: "Active", hasLeftEr: true, dispositionDetails: { dispositionType: "Admit" } };
  const departed3: any = { id: "d3", status: "Discharged", dispositionDetails: { dispositionType: "Discharge" } };
  const departed4: any = { id: "d4", status: "Active", dispositionDetails: { dispositionType: "Refer", physicallyDeparted: true } };

  for (const c of [departed1, departed2, departed3, departed4]) {
    assert.equal(hasLeftTheEr(c), true, `${c.id} has confirmed departure`);
    assert.equal(isOnHandoverList(c, [c.id], [], now), false, `${c.id} must drop off even if forced`);
  }
  // Ensure Dashboard operationally-active rule wasn't accidentally changed
  assert.equal(isCaseOperationallyActive({ id: "dash", status: "Active", dispositionDetails: { dispositionType: "Admit" } } as any), false);
});

// ── 4. Unified Model & Distinct Fields & Zero Inferred Clinical Data ──
test("Registry rows populate distinct unified V3 fields and do NOT fabricate 'Under evaluation' when diagnosis is missing", () => {
  assert.equal(/"Under evaluation"|"PROVISIONAL DIAGNOSIS: Under evaluation"/.test(hv), false, "must not invent 'Under evaluation' diagnosis");
  assert.ok(/differentials\?:/.test(hv) && /secondaryAssessment\?:/.test(hv) && /progressNotes\?:/.test(hv), "HandoverTableRow must include unified distinct fields");
});

// ── 5. Export Consistency & No SBAR Labels ──
test("No legacy [S]/[B]/[A]/[R] labels in print/clipboard/modal outputs, and Word export uses unified buildHandoverWordDocument", () => {
  assert.equal(/\[S\] Situation:|\[B\] Background:|\[A\] Assessment:|\[R\] Recommendation:/.test(hv), false, "SBAR labels forbidden in synthesized handover outputs");
  assert.equal(/import\("\.\.\/utils\/docxGenerator"\)/.test(hv), false, "handleDownloadWordDirect must use unified buildHandoverWordDocument, not split docxGenerator");
  assert.ok(/getResolvedHandoverRows/.test(hv), "all exports must resolve through unified clinician-reviewed snapshot helper");
});

test("Word HTML export supports unified PrintRow fields without dropping or duplicating distinct sections", () => {
  const html = buildHandoverWordBody(
    [[{
      bed: "Bed 4",
      name: "Bed 4",
      ageGender: "52M",
      vitals: "BP 130/80 · HR 92 · RR 20 · SpO2 97% (room air)",
      o2Delivery: "Room air",
      complaints: "Chest pain 2h\nNo radiation\nHOPI: Acute retrosternal pressure",
      history: "HTN\nEvents (SAMPLE E): Pain started while walking",
      allergies: "Penicillin",
      diagnosis: "Acute Coronary Syndrome",
      differentials: "Aortic dissection; PE",
      abcde: "Airway: Patent\nBreathing: Equal air entry",
      secondaryAssessment: "CVS: S1 S2 normal, no murmur",
      devices: "IV cannula 18G right forearm",
      results: "Troponin I: 0.45 ng/mL [HIGH]\nECG: ST depression V4-V6",
      investigationsSent: "Lipid profile — ordered [10:00]",
      planDone: "✓ Aspirin 300 mg (PO) at 09:30\n• Enoxaparin — held (pending CT)",
      planToBeDone: "□ Cardiology review\n□ Repeat Troponin at 13:00",
      progressNotes: "Pain reduced to 3/10 after GTN",
      disposition: "Admit to CCU",
      bystander: "[09:45] Wife informed regarding CCU admission",
      checks: "• Contradictory entry verified",
    }]],
    "City Hospital",
    { date: "16/12/2026", from: "Night", to: "Morning", time: "07:15" }
  );
  for (const needle of [
    "Acute Coronary Syndrome",
    "Aortic dissection; PE",
    "Penicillin",
    "Airway: Patent",
    "CVS: S1 S2 normal",
    "18G right forearm",
    "Troponin I: 0.45 ng/mL [HIGH]",
    "Lipid profile",
    "Pain reduced to 3/10 after GTN",
    "Admit to CCU",
    "Wife informed regarding CCU admission",
    "No radiation",
  ]) {
    assert.ok(html.includes(needle), `Word export missing "${needle}"`);
  }
  const fullDoc = buildHandoverWordDocument([[{ bed: "Bed 4", diagnosis: "ACS" }]], "City Hospital", { date: "16/12/2026", from: "Night", to: "Morning", time: "07:15" });
  assert.match(fullDoc, /A4 landscape/);
  assert.equal(cleanAssessmentForPrint("• Vitals: BP 130/80 · HR 92\nASSESSMENT\nStable", "BP 130/80 · HR 92"), "ASSESSMENT\nStable");
});

test("extractLatestVitalsFromCase & extractOxygenDeliveryFromCase preserve real observation times, serial trend, O2 delivery, and RR without inventing clock time", () => {
  const o2FromSurvey = extractOxygenDeliveryFromCase({ primaryAssessment: { survey: { breathing: { o2Delivery: "4 L/min nasal prongs" } } } } as any);
  assert.equal(o2FromSurvey, "4 L/min nasal prongs");
  assert.equal(extractOxygenDeliveryFromCase(null, "SpO2 97% on room air"), "Room air");

  const vit = extractLatestVitalsFromCase({
    vitals: { bp: "110/70", hr: "108", spo2: "93", rr: "26" },
    vitalsHistory: [
      { timestamp: "2026-12-16T06:00:00Z", bp: "90/60", hr: "120", spo2: "89", rr: "30" },
      { timestamp: "2026-12-16T07:30:00Z", bp: "110/70", hr: "108", spo2: "93", rr: "26" },
    ],
    o2Delivery: o2FromSurvey,
  });
  assert.match(vit.latestText, /BP 110\/70/);
  assert.match(vit.latestText, /RR 26/);
  assert.match(vit.latestText, /4 L\/min nasal prongs/);
  assert.equal(vit.trendText.split("\n").length, 2);

  // Undated vitals never fabricate current time
  const undated = extractLatestVitalsFromCase({ vitals: { bp: "120/80", hr: "84" } });
  assert.equal(/^@\s*\d{2}:\d{2}/.test(undated.latestText), false);
});

test("formatStructuredInvestigationResult preserves values, units, ref range, flags, and rejects placeholders", () => {
  assert.equal(
    formatStructuredInvestigationResult({ name: "Lactate", value: "4.8", unit: "mmol/L", referenceRange: "0.5-2.2", flag: "HIGH", timestamp: "06:45" }),
    "Lactate: 4.8 mmol/L [HIGH] (ref: 0.5-2.2) [06:45]"
  );
  assert.equal(formatStructuredInvestigationResult({ name: "Troponin I", value: "Negative", timestamp: "07:00" }), "Troponin I: Negative [07:00]");
  assert.equal(formatStructuredInvestigationResult({ name: "CTPA", value: "Pending" }), "");
});

test("formatHandoverPlainText & formatHandoverWhatsApp render distinct unified fields without SBAR tags or bed-only name duplication", () => {
  const row = {
    bed: "Bed 7",
    name: "Bed 7",
    ageGender: "64M",
    vitals: "BP 130/80 · HR 88 · RR 22 · SpO2 96% (4 L O2 NRBM)",
    o2Delivery: "4 L O2 NRBM",
    vitalsTrend: "[06:00] BP 100/60 · HR 110\n[07:15] BP 130/80 · HR 88",
    complaints: "Breathlessness 4h",
    history: "COPD",
    allergies: "Sulfa",
    diagnosis: "COPD exacerbation",
    differentials: "Pneumonia; PE",
    abcde: "B — Breathing: Bilateral wheeze",
    secondaryAssessment: "CVS: Normal S1 S2",
    devices: "18G IV cannula",
    results: "VBG: pH 7.30, pCO2 58 · Troponin I: Negative",
    investigationsSent: "Sputum culture — ordered",
    planDone: "✓ Nebulised salbutamol at 06:30\n• Systemic steroid — held (verify)",
    planToBeDone: "□ Repeat VBG at 09:00",
    progressNotes: "Wheeze improved post nebulisation",
    disposition: "Admit to HDU",
    bystander: "Daughter informed",
    checks: "Contradictory steroid note — verify",
  };
  const plain = formatHandoverPlainText([row], { hospitalName: "City General", date: "16/12/2026", from: "Night", to: "Day", time: "07:30" });
  assert.doesNotMatch(plain, /\[S\]|\[B\]|\[A\]|\[R\]/);
  assert.doesNotMatch(plain, /Bed 7 · Bed 7/);
  for (const s of ["Differentials: Pneumonia; PE", "Allergies: Sulfa", "Secondary Assessment: CVS: Normal S1 S2", "Progress Notes / Reassessment: Wheeze improved", "Disposition: Admit to HDU"]) {
    assert.ok(plain.includes(s), `Plain text missing "${s}"`);
  }

  const wa = formatHandoverWhatsApp([{
    bed: row.bed, name: row.name, ageSex: row.ageGender, headline: row.diagnosis,
    differentials: row.differentials, vitals: row.vitals, o2Delivery: row.o2Delivery,
    results: row.results, given: ["Nebulised salbutamol at 06:30"], pending: row.planToBeDone, checks: row.checks,
  }], { hospital: "City General", clinician: "Dr. A", hideNames: false });
  assert.match(wa, /Diff: Pneumonia; PE/);
  assert.match(wa, /Results: VBG: pH 7\.30/);
  assert.match(wa, /Verify: Contradictory steroid/);
  assert.doesNotMatch(wa, /\*Bed 7\*.*· Bed 7/);
});

test("Server /api/handover/pdf renders unified handover fields without forcing Patient/N/A placeholders", () => {
  const pdfIdx = srv.indexOf('"/api/handover/pdf"');
  assert.ok(pdfIdx > 0);
  const endIdx = srv.indexOf("// 5d.", pdfIdx);
  assert.ok(endIdx > pdfIdx);
  const pdfSlice = srv.slice(pdfIdx, endIdx);
  assert.ok(/differentials/.test(pdfSlice) && /secondaryAssessment/.test(pdfSlice) && /investigationsSent/.test(pdfSlice) && /progressNotes/.test(pdfSlice) && /vitalsTrend/.test(pdfSlice) && /o2Delivery/.test(pdfSlice));
  assert.equal(/\|\|\s*"Patient"|\|\|\s*"N\/A"/.test(pdfSlice), false, "/api/handover/pdf must not fall back to hardcoded Patient or N/A");
});

console.log(`\nverify_handover_unification: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
