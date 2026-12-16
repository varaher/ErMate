// ============================================================
// ErMate — Final Handover Stabilization & Release-Acceptance Suite (R01–R25)
// 16 Dec 2026 — Covers Phase A (A1–A7), Phase B (B1–B2), Phase C (Export Parity)
// ============================================================

import assert from "node:assert/strict";
import fs from "node:fs";

import { hasDocumentedResult, vitalTiles } from "./src/utils/handoverAssessment";
import { hasAnyClinicalContent, isOnHandoverList } from "./src/utils/caseLifecycle";
import {
  buildCanonicalInvestigations,
  buildEvidenceText,
  buildQuickPasteDone,
  classifyMedications,
  extractLatestVitalsFromCase,
  extractOxygenDeliveryFromCase,
  formatHandoverPlainText,
  formatMedicationBucketsForHandover,
  formatSampleHistoryForHandover,
  isSupportedByEvidence,
  readCasePlan,
  readInitialAssessment,
} from "./src/utils/handoverModel";
import {
  buildCanonicalQuickPasteRow,
  buildCanonicalRegistryRow,
  computeCaseSourceRevision,
  formatPatientAgeSexForHandover,
  sortRowsByBedNumber,
} from "./src/utils/handoverCanonical";
import {
  acceptSourceUpdateForRow,
  addManualRowToSnapshot,
  canApplyAiSuggestionToSnapshot,
  createEmptyHandoverSnapshot,
  createHandoverSnapshotFromRows,
  getActiveExportRows,
  hydrateSnapshotFromFirestoreDoc,
  includeNewRowInSnapshot,
  keepReviewedRowWithCurrentRevision,
  mergeRemoteSnapshot,
  reconcileHandoverSnapshot,
  removeRowFromSnapshot,
  updateRowFieldInSnapshot,
} from "./src/utils/handoverSnapshot";
import { buildHandoverWordDocument, cleanAssessmentForPrint } from "./src/utils/handoverPrintHtml";
import { formatHandoverWhatsApp } from "./src/utils/whatsappShare";
import { toSafeHandoverAiInput } from "./server/handoverAiInput";

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  ✗ ${name}\n    ${err?.message || err}`);
  }
}

const makeBaseCase = (overrides: Record<string, any> = {}): any => ({
  id: "case-1",
  bedNo: "12",
  status: "Active",
  createdAt: "2026-12-16T06:00:00.000Z",
  timestamp: "2026-12-16T06:00:00.000Z",
  patient: {
    name: "Arjun Nair",
    age: 54,
    gender: "Male",
    erNo: "ER-2026-1216",
    weight: "72 kg",
    arrivalTime: "06:15",
    presentingComplaint: "Central chest pain x 2 hours",
  },
  triagePriority: 2,
  treatingERPhysician: "Dr. Meera Menon",
  admittingConsultant: "Dr. Suresh Iyer",
  consultantReview: { consultantName: "Dr. Kavitha Rao (Cardiology)", reviewText: "Needs primary PCI" },
  provisionalPrimaryDiagnosis: "Acute Anterior Wall STEMI",
  vitals: {},
  vitalsHistory: [],
  treatments: [],
  investigations: [],
  investigationsOrdered: [],
  investigationResults: [],
  notes: [],
  ...overrides,
});

// ============================================================
// PHASE A — CLINICAL DATA INTEGRITY (A1–A7)
// ============================================================

test("A1: Canonical Registry row builder & sourceRevision sensitivity + bed sorting", () => {
  const c1 = makeBaseCase({ id: "c1", bedNo: "10", vitals: { hr: "110", bp: "130/80" } });
  const c2 = makeBaseCase({ id: "c2", bedNo: "2", vitals: { hr: "78", bp: "120/76" } });
  const c3 = makeBaseCase({ id: "c3", bedNo: "2A", vitals: { hr: "84", bp: "118/72" } });
  const r1 = buildCanonicalRegistryRow(c1);
  const r2 = buildCanonicalRegistryRow(c2);
  const r3 = buildCanonicalRegistryRow(c3);

  assert.equal(r1.sourceType, "registry");
  assert.ok(r1.sourceRevision && r1.sourceRevision.length > 0);
  const revBefore = computeCaseSourceRevision(c1);
  const revAfter = computeCaseSourceRevision({ ...c1, vitals: { hr: "70", bp: "130/80" } });
  assert.notEqual(revBefore, revAfter, "sourceRevision must change when vitals change");

  const sorted = sortRowsByBedNumber([r1, r3, r2]);
  assert.deepEqual(sorted.map((r) => r.bed), ["2", "2A", "10"]);
});

test("A2: hasDocumentedResult rejects scan ordinals & unavailable/cancelled strings", () => {
  assert.equal(hasDocumentedResult("CT brain scan 2"), false);
  assert.equal(hasDocumentedResult("CXR #2"), false);
  assert.equal(hasDocumentedResult("Troponin: result unavailable"), false);
  assert.equal(hasDocumentedResult("Not performed"), false);
  assert.equal(hasDocumentedResult("Cancelled by consultant"), false);
  assert.equal(hasDocumentedResult("No report"), false);
  assert.equal(hasDocumentedResult("Troponin I <0.04 ng/mL"), true);
  assert.equal(hasDocumentedResult("CT brain: no acute intracranial haemorrhage"), true);
});

test("A2: buildCanonicalInvestigations preserves <0.04 vs >0.04, timed vs untimed lactates, and repeat orders", () => {
  const invRes = buildCanonicalInvestigations({
    investigations: [
      { id: "i1", testName: "Troponin I", result: "<0.04 ng/mL", resultTime: "08:00", status: "resulted" },
      { id: "i2", testName: "Troponin I", result: ">0.04 ng/mL", resultTime: "12:00", status: "resulted" },
      { id: "i3", testName: "Lactate", result: "4.2 mmol/L", resultTime: "08:00", status: "resulted" },
      { id: "i4", testName: "Lactate", result: "4.2 mmol/L", status: "resulted" },
    ],
    investigationsOrdered: [
      { id: "o1", name: "Troponin I", status: "ordered", orderedAt: "14:00" } as any,
    ],
  });

  const tropsResulted = invRes.events.filter((e) => /troponin/i.test(e.name) && e.kind === "result");
  assert.equal(tropsResulted.length, 2, "must keep <0.04 and >0.04 distinct");
  assert.ok(tropsResulted.some((e) => String(e.value).includes("<0.04")));
  assert.ok(tropsResulted.some((e) => String(e.value).includes(">0.04")));

  const lactates = invRes.events.filter((e) => /lactate/i.test(e.name));
  assert.equal(lactates.length, 2, "must keep timed 08:00 lactate and untimed lactate distinct");

  const repeatOrder = invRes.events.filter((e) => /troponin/i.test(e.name) && e.kind !== "result");
  assert.equal(repeatOrder.length, 1, "must keep repeat Troponin I order alongside earlier results");
});

test("A3: extractLatestVitalsFromCase sorts unsorted vitalsHistory chronologically and never stamps earlier params with newer time", () => {
  const c = makeBaseCase({
    vitals: {},
    vitalsHistory: [
      { timestamp: "2026-12-16T14:00:00.000Z", time: "14:00", hr: "90", bp: "126/78" },
      { timestamp: "2026-12-16T08:00:00.000Z", time: "08:00", hr: "118", bp: "94/60", rr: "28", spo2: "93%", grbs: "312 mg/dL", o2Delivery: "Room air" },
      { timestamp: "2026-12-16T11:00:00.000Z", time: "11:00", spo2: "98%", o2Delivery: "10 L NRBM" },
    ],
  });

  const v = extractLatestVitalsFromCase(c);
  assert.ok(v.latestText.includes("14:00"), `Expected 14:00 in latestText: ${v.latestText}`);
  assert.ok(v.latestText.includes("HR 90"), `Expected HR 90 in latestText: ${v.latestText}`);
  assert.ok(!v.latestText.includes("RR 28"), `Earlier RR 28 must NOT be stamped with 14:00 time: ${v.latestText}`);
  assert.ok(!v.latestText.includes("312"), `Earlier GRBS 312 must NOT be stamped with 14:00 time: ${v.latestText}`);
  assert.ok(v.earlierParamsText.includes("RR 28") && v.earlierParamsText.includes("08:00"), `Expected RR 28 [08:00] in earlierParamsText: ${v.earlierParamsText}`);
  assert.ok(v.earlierParamsText.includes("GRBS 312") && v.earlierParamsText.includes("08:00"), `Expected GRBS [08:00] in earlierParamsText: ${v.earlierParamsText}`);
  assert.ok(v.arrivalText.includes("08:00") && v.arrivalText.includes("HR 118"), `Expected arrival vitals from 08:00: ${v.arrivalText}`);
  assert.equal(v.o2Delivery, "10 L NRBM", "Latest chronological O2 delivery (room air -> 10 L NRBM) must win");
  assert.equal(extractOxygenDeliveryFromCase(c), "10 L NRBM");
});

test("A3: Clause-scoped clock parsing prevents unrelated time ('CT booked 10:15. HR 70') from attaching to vitals", () => {
  const v = extractLatestVitalsFromCase({
    vitals: {},
    vitalsHistory: [],
    notes: [{ timestamp: "", content: "CT booked 10:15. HR 70, BP 120/76" }],
  });
  assert.ok(v.latestText.includes("HR 70"), `Expected HR 70 extracted: ${v.latestText}`);
  assert.ok(!v.latestText.includes("10:15"), `Unrelated CT time 10:15 must NOT attach to HR 70: ${v.latestText}`);
});

test("A3: cleanAssessmentForPrint preserves '@ 08:00 · HR 90' when patient cell shows '@ 14:00 · HR 90'", () => {
  const kept = cleanAssessmentForPrint(
    "Vitals: @ 08:00 · HR 90\nDiagnosis: NSTEMI",
    "@ 14:00 · HR 90"
  );
  assert.ok(kept.includes("08:00"), `Different-timestamp serial vital must be preserved: ${kept}`);

  const stripped = cleanAssessmentForPrint(
    "Vitals: @ 14:00 · HR 90\nDiagnosis: NSTEMI",
    "@ 14:00 · HR 90"
  );
  assert.ok(!stripped.includes("14:00"), `Exact same-timestamp echo should still be deduplicated: ${stripped}`);
});

test("A4: classifyMedications enforces 7-state truth, scheduled-future/ordered blocks, dose mismatch, and PRN semantics", () => {
  const result = classifyMedications(
    [
      // Scheduled/ordered with timeGiven must NOT be given
      { drugName: "Ceftriaxone", dose: "2 g", route: "IV", status: "ordered", timeGiven: "14:00" },
      // Future scheduled phrasing with timeGiven must NOT be given
      { drugName: "Vancomycin", dose: "1 g", route: "IV", instruction: "to be given at 14:00", timeGiven: "14:00" },
      // Explicit never given
      { drugName: "Aspirin", dose: "300 mg", route: "PO", instruction: "never given due to GI bleed" },
      // Dose mismatch against note (5000 units vs note saying 2500 units given)
      { drugName: "Heparin", dose: "5000 units", route: "IV" },
      // PRN + explicit admin -> given
      { drugName: "Ondansetron", dose: "4 mg", route: "IV", instruction: "PRN", status: "given", timeGiven: "09:00" },
      // PRN only without admin -> ordered
      { drugName: "Paracetamol", dose: "1 g", route: "IV", instruction: "SOS" },
      // Held
      { drugName: "Metoprolol", dose: "25 mg", route: "PO", status: "held" },
      // Cancelled
      { drugName: "Clopidogrel", dose: "300 mg", route: "PO", status: "cancelled" },
      // Truly undocumented
      { drugName: "Pantoprazole", dose: "40 mg", route: "IV" },
    ],
    [{ content: "Heparin 2500 units given IV at 09:30." }]
  );

  const givenNames = result.given.join(" | ");
  assert.ok(givenNames.includes("Ondansetron"), `PRN with explicit admin must be in given: ${givenNames}`);
  assert.ok(!givenNames.includes("Ceftriaxone"), `status:ordered + timeGiven must NEVER be in given: ${givenNames}`);
  assert.ok(!givenNames.includes("Vancomycin"), `'to be given at 14:00' + timeGiven must NEVER be in given: ${givenNames}`);
  assert.ok(!givenNames.includes("Aspirin"), `'never given' must NEVER be in given: ${givenNames}`);
  assert.ok(!givenNames.includes("Heparin"), `Dose mismatch 5000 units vs 2500 units must NEVER be in given: ${givenNames}`);
  assert.ok(!givenNames.includes("Paracetamol"), `PRN-only must NEVER be in given: ${givenNames}`);

  assert.ok(result.contradictory.some((x) => /Heparin/i.test(x)), "Heparin dose mismatch should be contradictory");
  assert.ok(result.contradictory.some((x) => /Ceftriaxone/i.test(x)), "Ordered+timeGiven should be contradictory");
  assert.ok(result.ordered.some((x) => /Vancomycin/i.test(x)), "Future-scheduled 'to be given at 14:00' + timeGiven must be ordered (never given)");
  assert.ok(result.notGiven.some((x) => /Aspirin/i.test(x)), "Aspirin never given should be notGiven");
  assert.ok(result.held.some((x) => /Metoprolol/i.test(x)), "Metoprolol should be held");
  assert.ok(result.cancelled.some((x) => /Clopidogrel/i.test(x)), "Clopidogrel should be cancelled");
  assert.ok(result.ordered.some((x) => /Paracetamol/i.test(x)), "PRN Paracetamol should be ordered");
  assert.ok(result.unknown.some((x) => /Pantoprazole/i.test(x)), "Pantoprazole should be unknown");

  const formatted = formatMedicationBucketsForHandover(result);
  assert.ok(formatted.doneLines.some((l) => /^✓/.test(l) && l.includes("Ondansetron")));
  const nonGivenJoined = formatted.doneLines.join("\n");
  assert.ok(nonGivenJoined.includes("• Held:"), "Must label Held distinctly");
  assert.ok(nonGivenJoined.includes("• Cancelled / stopped:"), "Must label Cancelled distinctly");
  assert.ok(nonGivenJoined.includes("• Not given:"), "Must label Not given distinctly");
  assert.ok(nonGivenJoined.includes("• Listed — administration status unknown:"), "Must label Undocumented distinctly");
  assert.ok(formatted.pendingLines.some((l) => l.includes("□ Ordered — given not documented:")), "Must label Ordered distinctly");
  assert.ok(formatted.checkLines.some((l) => l.includes("Contradictory medication documentation")));
});

test("A5: Quick Paste completion evidence, ordered+withheld blocking, unconfirmed bare items, pending merge, and multi-bystander extraction", () => {
  const qpDone = buildQuickPasteDone({
    cardDone: [
      "Ordered: Drug E withheld",
      "Drug C ordered",
      "Drug D 5mg",
      "IV Ondansetron 4 mg given",
    ],
    osh: ["Drug F withheld", "Aspirin 300 mg given at OSH"],
  });

  assert.ok(qpDone.notCompleted.some((x) => /Drug E/i.test(x)), "Ordered: Drug E withheld must go to notCompleted");
  assert.ok(!qpDone.orderedNotGiven.some((x) => /Drug E/i.test(x)), "Drug E withheld must NOT be in orderedNotGiven");
  assert.ok(!qpDone.done.some((x) => /^✓/.test(x) && /Drug E/i.test(x)), "Drug E withheld must NEVER get ✓");

  assert.ok(qpDone.orderedNotGiven.some((x) => /Drug C/i.test(x)), "Drug C ordered must go to orderedNotGiven");
  assert.ok(!qpDone.done.some((x) => /^✓/.test(x) && /Drug C/i.test(x)), "Drug C ordered must NEVER get ✓");

  assert.ok(qpDone.unconfirmed.some((x) => /Drug D 5mg/i.test(x)), "Bare 'Drug D 5mg' must go to unconfirmed");
  assert.ok(!qpDone.done.some((x) => /^✓/.test(x) && /Drug D/i.test(x)), "Bare 'Drug D 5mg' must NEVER get ✓");

  assert.ok(qpDone.notCompleted.some((x) => /Drug F/i.test(x)), "OSH Drug F withheld must go to notCompleted");
  assert.ok(qpDone.done.some((x) => /✓ IV Ondansetron 4 mg given/.test(x)), "Explicit 'given' gets ✓");

  // Pending task merge + all bystander updates preserved in canonical QP row
  const qpRow = buildCanonicalQuickPasteRow({
    id: "qp-1",
    bedNo: "5",
    patientName: "Lakshmi Devi",
    ageGender: "62F",
    rawNotes: "Bystander updated regarding high risk of intubation at 09:00.\nSon counselled regarding ICU transfer and prognosis at 11:30.",
    handoverCardData: {
      done: ["Drug D 5mg", "Ordered: Drug E withheld"],
      toBeDone: ["Repeat potassium at 14:00"],
    },
    structuredSBAR: {
      situation: "Shortness of breath",
      background: "COPD on home O2",
      assessment: "Acute exacerbation of COPD",
      recommendation: "Chase cardiology review\nArrange MICU bed",
    },
  } as any);

  assert.ok(qpRow.planToBeDone.includes("Repeat potassium at 14:00"), "Must preserve toBeDone");
  assert.ok(qpRow.planToBeDone.includes("Chase cardiology review"), "Must preserve structuredSBAR.recommendation");
  assert.ok(qpRow.planToBeDone.includes("Arrange MICU bed"), "Must preserve second recommendation line");
  assert.ok(qpRow.bystander.includes("09:00") && qpRow.bystander.includes("11:30"), `Must preserve ALL bystander updates: ${qpRow.bystander}`);
  assert.ok(!qpRow.planDone.includes("✓ Drug D 5mg"), `Bare Drug D must not be ✓ in QP row: ${qpRow.planDone}`);
});

test("A6: Full SAMPLE, procedureNotes, infusions, followUpAdvice, neonatal/infant age, distinct consultants, and Normal-vs-abnormal conflict", () => {
  // Neonatal & infant age formatting
  assert.equal(formatPatientAgeSexForHandover({ age: 5, ageUnit: "days", gender: "Male" }), "5dM");
  assert.equal(formatPatientAgeSexForHandover({ age: 4, ageUnit: "months", gender: "Female" }), "4moF");
  assert.equal(formatPatientAgeSexForHandover({ age: 54, gender: "Male" }), "54M");

  const c = makeBaseCase({
    sampleHistory: {
      allergies: "No known drug allergies",
      medications: "Metformin 500 mg BD, Amlodipine 5 mg OD",
      pastHistory: "T2DM x 10 yrs, HTN",
      lastMeal: "20:00 yesterday (rice & dal)",
      events: "Chest pain started while climbing stairs",
      symptoms: "Diaphoresis, nausea",
    },
    procedureNotes: [
      {
        id: "pr1",
        procedureName: "Right IJV Central Line",
        site: "Right IJV",
        time: "09:15",
        performedBy: "Dr. Kiran",
        outcome: "Successful first pass",
        complications: "None",
        followUp: "Check post-procedure CXR",
      },
    ],
    infusions: [
      { drugName: "Noradrenaline", dose: "4 mg", dilution: "50 mL NS", rate: "8 mL/hr", startTime: "09:30", status: "running" },
      { drugName: "Nitroglycerin", dose: "25 mg", dilution: "50 mL NS", rate: "2 mL/hr", startTime: "08:00", stopTime: "09:10", status: "stopped" },
      { drugName: "Heparin", dose: "25000 U", dilution: "50 mL NS", rate: "2 mL/hr" }, // no status -> listed, NOT running
    ],
    dispositionAndPlan: {
      disposition: "Admit",
      destinationUnit: "CCU",
      followUpAdvice: "Repeat ECG in 30 min if pain recurs",
      pendingInvestigations: ["2D Echo"],
    },
    primaryAssessment: {
      airwayStatus: "Normal",
      airway: "Stridor with pooled secretions",
      breathingStatus: "Normal",
      circulationStatus: "Normal",
      disabilityStatus: "Normal",
      exposureStatus: "Normal",
      survey: {
        breathing: { airEntry: "Reduced on right", wheeze: true },
      },
    },
  });

  const sample = formatSampleHistoryForHandover(c);
  assert.equal(sample.allergyStatus, "explicit_nka");
  assert.ok(/No known drug allergies/i.test(sample.allergy));
  assert.ok(sample.homeMedications.includes("Metformin 500 mg BD"));
  assert.ok(sample.lastMeal.includes("20:00 yesterday"));
  assert.ok(sample.events.includes("climbing stairs"));
  assert.ok(sample.symptoms.includes("Diaphoresis"));

  const plan = readCasePlan(c);
  const procStr = plan.done.join(" | ");
  assert.ok(procStr.includes("Right IJV Central Line") && procStr.includes("09:15") && procStr.includes("Dr. Kiran") && procStr.includes("Check post-procedure CXR"), `Full procedure details missing: ${procStr}`);
  const listedJoined = plan.listedUnknown.join(" | ");
  const doneJoined = plan.done.join(" | ");
  assert.ok(doneJoined.includes("Noradrenaline") && doneJoined.includes("8 mL/hr"), `Running infusion must be surfaced: ${doneJoined}`);
  assert.ok((doneJoined + listedJoined).includes("Nitroglycerin") && (doneJoined + listedJoined).includes("09:10"), `Stopped infusion must carry stop time: ${doneJoined} | ${listedJoined}`);
  assert.ok(listedJoined.includes("Heparin") && !doneJoined.includes("Heparin"), `Undocumented-status infusion must stay listedUnknown, NOT done: ${listedJoined}`);
  assert.ok(plan.toBeDone.some((x) => x.includes("Repeat ECG in 30 min")), `followUpAdvice must surface in toBeDone: ${plan.toBeDone.join(" | ")}`);

  const initial = readInitialAssessment(c);
  assert.ok(initial.primarySurvey.some((n) => /Airway/i.test(n) && /status marked Normal/i.test(n)), `Airway Normal vs stridor conflict must be flagged: ${initial.primarySurvey.join("; ")}`);
  assert.ok(initial.primarySurvey.some((n) => /Breathing/i.test(n) && /status marked Normal/i.test(n)), `Breathing Normal vs structured wheeze/reduced air entry must be flagged: ${initial.primarySurvey.join("; ")}`);

  const row = buildCanonicalRegistryRow(c);
  assert.equal(row.treatingPhysician, "Dr. Meera Menon");
  assert.equal(row.admittingConsultant, "Dr. Suresh Iyer");
  assert.equal(row.reviewingConsultant, "Dr. Kavitha Rao (Cardiology)");
  assert.equal(row.weight, "72 kg");
  assert.ok(row.triage && /2/.test(row.triage));
  assert.ok(row.abcde && /status marked Normal/i.test(row.abcde), `Conflict must surface in abcde: ${row.abcde}`);
});

test("A7: vitalTiles rejects placeholders/time-only tokens; hasAnyClinicalContent rejects placeholders and preserves adjunct/procedure/plan/NKA cases", () => {
  assert.deepEqual(vitalTiles("BP N/A · HR not documented · @ 14:00 · nil · -- · ?"), []);
  const realTiles = vitalTiles("@ 14:00 · BP 120/80 · HR 82 · SpO2 98% (RA) · RR 16");
  assert.ok(realTiles.some((t) => t.label === "BP" && t.value === "120/80"));
  assert.ok(realTiles.some((t) => t.label === "RR" && t.value === "16"));

  // Placeholder-only case -> false
  assert.equal(
    hasAnyClinicalContent({
      id: "empty-1",
      patient: { presentingComplaint: "N/A" },
      provisionalPrimaryDiagnosis: "None",
      vitals: { bp: "--", hr: "Not documented" },
      investigations: [{} as any],
      treatments: [{} as any],
    } as any),
    false
  );

  // Adjunct-only case -> true
  assert.equal(hasAnyClinicalContent({ id: "adj-1", adjuncts: { ecg: "Sinus tachycardia" } } as any), true);
  // Procedure-only case -> true
  assert.equal(hasAnyClinicalContent({ id: "proc-1", proceduresChecked: ["IV Cannulation"] } as any), true);
  // Pending-plan-only case -> true
  assert.equal(hasAnyClinicalContent({ id: "plan-1", dispositionAndPlan: { pendingInvestigations: ["CT Brain"] } } as any), true);
  // Explicit NKA case -> true
  assert.equal(hasAnyClinicalContent({ id: "nka-1", sampleHistory: { allergies: "NKDA" } } as any), true);
});

// ============================================================
// PHASE B — AUTHORITATIVE SNAPSHOT ENGINE & AI SAFETY (B1–B2)
// ============================================================

test("B1 Scenarios 1–5: uninitialized, intentionally empty, removed tombstone, departed blocking, and stale source diff", () => {
  const cA = makeBaseCase({ id: "pat-A", bedNo: "1", vitals: { hr: "110", bp: "120/80" } });
  const cB = makeBaseCase({ id: "pat-B", bedNo: "2", vitals: { hr: "82", bp: "118/76" } });
  const cC = makeBaseCase({ id: "pat-C", bedNo: "3", vitals: { hr: "96", bp: "132/82" } });
  const rA = buildCanonicalRegistryRow(cA);
  const rB = buildCanonicalRegistryRow(cB);
  const rC = buildCanonicalRegistryRow(cC);

  // Scenario 1: Unedited / uninitialized snapshot returns fresh rows
  const uninit = createEmptyHandoverSnapshot({ sourceType: "registry", ownerUid: "u1" });
  const out1 = getActiveExportRows(uninit, [rA, rB], ["pat-A", "pat-B"]);
  assert.deepEqual(out1.map((r) => r.id), ["pat-A", "pat-B"]);

  // Create reviewed snapshot with A and B
  let snap = createHandoverSnapshotFromRows({
    sourceType: "registry",
    ownerUid: "u1",
    rows: [rA, rB],
  });
  assert.equal(snap.initialized, true);
  assert.equal(snap.version, 1);

  // Scenario 3: Clinician removes patient B -> B stays excluded on reconcile & export
  snap = removeRowFromSnapshot(snap, "pat-B");
  assert.ok(snap.removedIds.includes("pat-B"));
  const out3 = getActiveExportRows(snap, [rA, rB], ["pat-A", "pat-B"]);
  assert.deepEqual(out3.map((r) => r.id), ["pat-A"], "Removed patient B must NOT be resurrected");

  // Scenario 2: Clinician removes A as well -> intentionally empty reviewed sheet returns []
  const emptySnap = removeRowFromSnapshot(snap, "pat-A");
  assert.equal(emptySnap.initialized, true);
  assert.equal(emptySnap.rows.length, 0);
  const out2 = getActiveExportRows(emptySnap, [rA, rB], ["pat-A", "pat-B"]);
  assert.deepEqual(out2, [], "Intentionally empty reviewed sheet must return [] and NEVER resurrect fresh rows");

  // Scenario 4: Patient A physically departs -> flagged in departedRowIds AND excluded from active export
  const cADeparted = { ...cA, status: "Discharged", hasLeftEr: true };
  assert.equal(isOnHandoverList(cADeparted, [], []), false);
  const recDeparted = reconcileHandoverSnapshot(snap, [rB], ["pat-B"]);
  assert.deepEqual(recDeparted.departedRowIds, ["pat-A"]);
  const out4 = getActiveExportRows(snap, [rB], ["pat-B"]);
  assert.deepEqual(out4, [], "Departed patient A must be blocked from active export output");

  // Scenario 5: Source case A updated (HR 110 -> HR 70) while clinician edited complaints -> flagged stale without overwriting
  let editedSnap = updateRowFieldInSnapshot(snap, "pat-A", "complaints", "Clinician edited summary");
  const rAUpdated = buildCanonicalRegistryRow(makeBaseCase({ id: "pat-A", bedNo: "1", vitals: { hr: "70", bp: "120/80" } }));
  const recStale = reconcileHandoverSnapshot(editedSnap, [rAUpdated, rB, rC], ["pat-A", "pat-B", "pat-C"]);
  assert.deepEqual(recStale.staleRowIds, ["pat-A"], "Changed source vitals must flag pat-A stale");
  assert.ok(recStale.staleDiffs[0].changedFields.some((f) => f.field === "vitals"), "Diff must identify vitals change");
  assert.equal(recStale.rows.find((r) => r.id === "pat-A")?.complaints, "Clinician edited summary", "Clinician edit must NOT be overwritten");
  assert.deepEqual(recStale.newAvailableIds, ["pat-C"], "Newly eligible patient C must be surfaced in newAvailableIds");

  // Accept source update refreshes pat-A and clears stale
  const accepted = acceptSourceUpdateForRow(recStale, "pat-A", rAUpdated);
  assert.equal(accepted.staleRowIds.length, 0);
  assert.ok(accepted.rows.find((r) => r.id === "pat-A")?.vitals?.includes("HR 70"));

  // Or keep clinician edit with current revision clears stale while keeping clinician text
  const kept = keepReviewedRowWithCurrentRevision(recStale, "pat-A", rAUpdated.sourceRevision || "");
  assert.equal(kept.staleRowIds.length, 0);
  assert.equal(kept.rows.find((r) => r.id === "pat-A")?.complaints, "Clinician edited summary");

  // Include newly arrived patient C
  const withC = includeNewRowInSnapshot(kept, rC);
  assert.ok(withC.rows.some((r) => r.id === "pat-C"));
});

test("B1 Scenarios 6–7: Strict per-source isolation, optimistic concurrency merge, and Firestore v2 + legacy hydration", () => {
  const regRow = buildCanonicalRegistryRow(makeBaseCase({ id: "reg-1", bedNo: "4" }));
  const qpRow = buildCanonicalQuickPasteRow({ id: "qp-1", bedNo: "9", rawText: "Chest pain", patientName: "QP Patient" } as any);

  const regSnap = createHandoverSnapshotFromRows({ sourceType: "registry", ownerUid: "u1", rows: [regRow] });
  const qpSnap = createHandoverSnapshotFromRows({ sourceType: "quickpaste", ownerUid: "u1", rows: [qpRow] });

  // Registry export must never leak quickpaste rows even if mixed array passed
  const regOut = getActiveExportRows(regSnap, [regRow, qpRow], ["reg-1", "qp-1"]);
  assert.deepEqual(regOut.map((r) => r.id), ["reg-1"]);
  const qpOut = getActiveExportRows(qpSnap, [regRow, qpRow], ["reg-1", "qp-1"]);
  assert.deepEqual(qpOut.map((r) => r.id), ["qp-1"]);

  // Manual row stays isolated to its source
  const regWithManual = addManualRowToSnapshot(regSnap, {
    id: "custom-1",
    bed: "Bed 15",
    name: "Manual Patient",
    ageGender: "40M",
    complaints: "Fall",
    history: "",
    assessment: "",
    planDone: "",
    planToBeDone: "",
    bystander: "",
  });
  assert.equal(regWithManual.rows.length, 2);
  assert.equal(qpSnap.rows.length, 1);

  // Optimistic concurrency merge: higher version wins
  const localV2 = updateRowFieldInSnapshot(regSnap, "reg-1", "bystander", "Local v2", "2026-12-16T07:00:00.000Z");
  const remoteV3 = updateRowFieldInSnapshot(localV2, "reg-1", "bystander", "Remote v3", "2026-12-16T07:05:00.000Z");
  const mergedForward = mergeRemoteSnapshot(localV2, remoteV3);
  assert.equal(mergedForward.winner, "remote");
  assert.equal(mergedForward.snapshot.rows[0].bystander, "Remote v3");

  const mergedStaleRemote = mergeRemoteSnapshot(remoteV3, localV2);
  assert.equal(mergedStaleRemote.winner, "local");
  assert.equal(mergedStaleRemote.snapshot.rows[0].bystander, "Remote v3");

  // Firestore hydration preserves historical shift date when flagged, and resets non-historical old date to today
  const hydratedHist = hydrateSnapshotFromFirestoreDoc(
    {
      snapshots: {
        registry: {
          ...regSnap,
          shiftMeta: { date: "14/12/2026", from: "Night", to: "Morning", time: "07:15 AM", isHistoricalDate: true },
        },
      },
    },
    "registry",
    "u1",
    "individual",
    "16/12/2026"
  );
  assert.equal(hydratedHist?.shiftMeta.date, "14/12/2026");

  const hydratedLegacy = hydrateSnapshotFromFirestoreDoc(
    {
      rows: { "reg-1": regRow },
      rowOrder: ["reg-1"],
      meta: { date: "10/12/2026", from: "Night", to: "Morning", time: "07:15 AM" },
      removedHandoverIds: ["pat-old"],
    },
    "registry",
    "u1",
    "individual",
    "16/12/2026"
  );
  assert.equal(hydratedLegacy?.rows.length, 1);
  assert.equal(hydratedLegacy?.shiftMeta.date, "16/12/2026");
  assert.deepEqual(hydratedLegacy?.removedIds, ["pat-old"]);
});

test("B2: AI suggestion staleness guard, postposed negation/uncertainty evidence check, and full de-identified AI input", () => {
  const row = buildCanonicalRegistryRow(makeBaseCase({ id: "pat-1", bedNo: "6" }));
  const snap = createHandoverSnapshotFromRows({ sourceType: "registry", ownerUid: "u1", rows: [row] });

  // Valid suggestion allowed
  assert.equal(
    canApplyAiSuggestionToSnapshot(snap, {
      snapshotId: snap.snapshotId,
      rowId: "pat-1",
      expectedSourceRevision: row.sourceRevision,
    }).allowed,
    true
  );

  // Stale snapshotId rejected
  assert.equal(
    canApplyAiSuggestionToSnapshot(snap, { snapshotId: "old-snap", rowId: "pat-1" }).allowed,
    false
  );

  // Changed source revision rejected
  assert.equal(
    canApplyAiSuggestionToSnapshot(snap, {
      snapshotId: snap.snapshotId,
      rowId: "pat-1",
      expectedSourceRevision: "different-rev",
    }).allowed,
    false
  );

  // Departed row rejected
  const departedSnap = reconcileHandoverSnapshot(snap, [], []);
  assert.equal(
    canApplyAiSuggestionToSnapshot(departedSnap, { snapshotId: departedSnap.snapshotId, rowId: "pat-1" }).allowed,
    false
  );

  // Postposed negation & uncertainty MUST NOT match as supported evidence
  assert.equal(isSupportedByEvidence("chest pain", buildEvidenceText({ hopi: "chest pain denied by patient" })), false);
  assert.equal(isSupportedByEvidence("troponin", buildEvidenceText({ labs: "troponin negative" })), false);
  assert.equal(isSupportedByEvidence("fever", buildEvidenceText({ hopi: "fever absent" })), false);
  assert.equal(isSupportedByEvidence("pulmonary embolism", buildEvidenceText({ notes: "possible pulmonary embolism" })), false);
  assert.equal(isSupportedByEvidence("chest pain", buildEvidenceText({ hopi: "chest pain?" })), false);
  assert.equal(isSupportedByEvidence("troponin 0.84", buildEvidenceText({ labs: "Troponin 0.84 ng/mL" })), true);

  // server/handoverAiInput keeps BOTH ER treatments AND home medications, vitalsHistory, O2, SAMPLE, procedures, infusions, followUpAdvice, zero PHI
  const safeAi = toSafeHandoverAiInput(
    makeBaseCase({
      patient: { name: "Arjun Nair", age: 54, gender: "Male", erNo: "ER-9999", phone: "9876543210" },
      treatments: [{ drugName: "Aspirin", dose: "300 mg", route: "PO", status: "given", timeGiven: "08:15" }],
      sampleHistory: {
        medications: "Atorvastatin 40 mg HS",
        lastMeal: "21:00",
        symptoms: "Sweating",
        allergies: "Penicillin",
      },
      vitalsHistory: [{ timestamp: "08:00", hr: "110", bp: "140/90", o2Delivery: "4 L nasal prongs" }],
      procedureNotes: [{ procedureName: "Foley catheter", site: "Urethral", time: "08:30", outcome: "Clear urine", complications: "None" }],
      infusions: [{ drugName: "Noradrenaline", dose: "4 mg", dilution: "50 mL NS", rate: "6 mL/hr", status: "running" }],
      dispositionAndPlan: { followUpAdvice: "Repeat troponin at 12:00" },
    })
  );
  const serialized = JSON.stringify(safeAi);
  assert.ok(serialized.includes("Aspirin"), "Must include ER treatments");
  assert.ok(serialized.includes("Atorvastatin"), "Must include homeMedications (not dropped by ||)");
  assert.ok(serialized.includes("21:00"), "Must include sampleLastMeal");
  assert.ok(serialized.includes("4 L nasal prongs"), "Must include O2 delivery / vitalsHistory");
  assert.ok(serialized.includes("Noradrenaline") && serialized.includes("6 mL/hr"), "Must include full infusion details");
  assert.ok(serialized.includes("Repeat troponin at 12:00"), "Must include followUpAdvice");
  assert.ok(!serialized.includes("Arjun Nair"), "Must scrub patient name PHI");
  assert.ok(!serialized.includes("9876543210"), "Must scrub phone PHI");
});

test("B2 UI Wiring: HandoverView renders AI suggestions inside sheet view and guards stale async responses", () => {
  const hv = fs.readFileSync("src/components/HandoverView.tsx", "utf8");
  assert.ok(hv.includes("refineReqSeqRef"), "Must track request sequence to prevent stale async races");
  assert.ok(hv.includes("canApplyAiSuggestionToSnapshot"), "Must verify snapshot freshness before applying AI suggestion");
  assert.ok(hv.includes("renderAiSuggestionsPanel()"), "Must render AI suggestions panel inside sheet view");
  assert.ok(hv.includes("Text match in record — verify clinical context"), "Must use honest verification label");
  assert.ok(hv.includes('data-testid="handover-departed-banner"'), "Must render departed reconciliation banner");
  assert.ok(hv.includes('data-testid="handover-stale-banner"'), "Must render stale source update banner");
  assert.ok(hv.includes('data-testid="handover-new-patients-banner"'), "Must render newly arrived patients banner");
});

// ============================================================
// PHASE C — EXPORT PARITY (Word, Print HTML, Plain Text, WhatsApp, PDF Route)
// ============================================================

test("C: Export parity across Word HTML, Plain Text, WhatsApp, and server /api/handover/pdf", () => {
  const c = makeBaseCase({
    vitalsHistory: [
      { timestamp: "2026-12-16T08:00:00.000Z", time: "08:00", hr: "115", bp: "100/60", rr: "26", spo2: "94%", o2Delivery: "Room air" },
      { timestamp: "2026-12-16T14:00:00.000Z", time: "14:00", hr: "86", bp: "124/78", spo2: "98%", o2Delivery: "4 L nasal prongs" },
    ],
    provisionalPrimaryDiagnosis: "Acute Anterior Wall STEMI",
    treatments: [
      { drugName: "Aspirin", dose: "300 mg", route: "PO", status: "given", timeGiven: "08:10" },
      { drugName: "Heparin", dose: "5000 U", route: "IV", status: "ordered" },
    ],
    investigations: [
      { id: "inv1", testName: "ECG", result: "ST elevation V1-V4", resultTime: "08:05", status: "resulted" },
    ],
    dispositionAndPlan: {
      disposition: "Admit",
      destinationUnit: "Cath Lab / CCU",
      pendingInvestigations: ["2D Echo"],
    },
    bystanderUpdates: [{ timestamp: "2026-12-16T09:00:00.000Z", note: "Wife counselled for primary PCI" }],
  });

  const row = buildCanonicalRegistryRow(c);

  // Word / Print HTML
  const wordHtml = buildHandoverWordDocument(
    [[row as any]],
    "City ER",
    {
      date: "16/12/2026",
      from: "Night Shift",
      to: "Morning Shift",
      time: "07:15 AM",
    }
  );
  assert.ok(wordHtml.includes("72 kg"), "Word HTML must include weight");
  assert.ok(wordHtml.includes("Dr. Suresh Iyer"), "Word HTML must include admitting consultant");
  assert.ok(wordHtml.includes("Dr. Kavitha Rao"), "Word HTML must include reviewing consultant");
  assert.ok(wordHtml.includes("Earlier:"), "Word HTML must include earlier parameters with timestamp");
  assert.ok(!/\[S\]|\[B\]|\[A\]|\[R\]/.test(wordHtml), "Word HTML must never emit [S]/[B]/[A]/[R] labels");

  // Plain Text
  const plain = formatHandoverPlainText([row as any], {
    hospital: "City ER",
    date: "16/12/2026",
    from: "Night Shift",
    to: "Morning Shift",
    time: "07:15 AM",
  });
  assert.ok(plain.includes("Dr. Meera Menon"), "Plain text must include treating physician");
  assert.ok(plain.includes("Dr. Suresh Iyer"), "Plain text must include admitting consultant");
  assert.ok(plain.includes("Dr. Kavitha Rao"), "Plain text must include reviewing consultant");
  assert.ok(plain.includes("Earlier Parameters:"), "Plain text must include earlier vitals");
  assert.ok(plain.includes("72 kg"), "Plain text must include weight");
  assert.ok(!/\[S\]|\[B\]|\[A\]|\[R\]/.test(plain), "Plain text must never emit SBAR labels");

  // WhatsApp
  const wa = formatHandoverWhatsApp(
    [
      {
        bed: row.bed,
        name: row.name,
        ageSex: row.ageGender,
        headline: row.diagnosis,
        vitals: row.vitals,
        o2Delivery: row.o2Delivery,
        results: row.results,
        pending: row.planToBeDone,
        plan: row.disposition,
      },
    ],
    { hospital: "City ER", clinician: "Dr. Meera Menon", hideNames: false }
  );
  assert.ok(wa.includes("Acute Anterior Wall STEMI"));
  assert.ok(!/\[S\]|\[B\]|\[A\]|\[R\]/.test(wa), "WhatsApp must never emit SBAR labels");

  // Server /api/handover/pdf template contract
  const srv = fs.readFileSync("server.ts", "utf8");
  assert.ok(srv.includes("Reviewing Cons"), "Server PDF route must render Reviewing Cons distinctly");
  assert.ok(srv.includes("earlierVitals"), "Server PDF route must render earlierVitals");
});

console.log(`\nverify_handover_stabilization_r01_r25: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
