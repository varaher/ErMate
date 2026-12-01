// FILE: verify_stabilization_p0.ts   (NEW FILE — copy everything)
/**
 * ErMate Stabilization — Phase 1 (P0-01 … P0-06) verification. Run: npx tsx verify_stabilization_p0.ts
 * Pure logic + source checks (no Firebase). Each block maps to one audit item.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isCaseEligibleFor24hArchive } from "./src/utils/caseLifecycle";
import { recomputeIsPediatric } from "./src/components/NewPatientEntryMenu";
import { isPaediatric, newVisit, applyExtraction, sanitizeExtraction, signBlockers, printBlockers } from "./src/opd/opdLogic";
import { threeWayMerge } from "./src/utils/docMerge";

let passed = 0;
const t = (name: string, fn: () => void) => {
  try { fn(); passed++; console.log(`✓ ${name}`); } catch (e) { console.error(`✗ ${name}`); throw e; }
};
const src = (p: string) => readFileSync(p, "utf8");

// ── P0-01 Active patients never archived by time alone ──────────────
t("P0-01: case with documented content is NOT archived after 48 h idle", () => {
  const old = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
  const c: any = {
    id: "c1", status: "Active", createdAt: old, savedTime: old, lastEditedAt: old,
    patient: { name: "", age: 60, presentingComplaint: "Chest pain", dateOpened: old },
    vitals: { hr: "110" }, sampleHistory: {}, primaryAssessment: {}, treatments: [], investigations: [], notes: [],
  };
  assert.equal(isCaseEligibleFor24hArchive(c, new Date()), false);
});

// ── P0-05 Paediatric cutoff identical in ER and OPD (0–16 inclusive) ─
t("P0-05: OPD isPaediatric matches ER recomputeIsPediatric for ages 0–20", () => {
  for (let a = 0; a <= 20; a++) assert.equal(isPaediatric(a), recomputeIsPediatric(a), `age ${a}`);
  assert.equal(isPaediatric(16), true);
  assert.equal(isPaediatric(17), false);
  assert.equal(isPaediatric(null), false);
});

// ── P0-04 OPD: no signing while the prescription is unsafe ─────────
const clinic = { id: "c", name: "Med OPD", specialty: "GEN_MED" as const };
const base = (age: number | null) => newVisit({ clinic, patientId: "MED011226K7Q", token: 1, visitType: "NEW", ageYears: age, sex: "M", authorUid: "u", authorName: null });
const raw = (rx: any[], extra: any = {}) => sanitizeExtraction({ chiefComplaint: "x", rx, allergies: { nkda: false, items: [] }, medicine: { chronic: {}, targets: {}, screening: {} }, ...extra });

t("P0-04: unconfirmed Rx line blocks signing", () => {
  const v = applyExtraction(base(40), raw([{ drug: "Tab Metformin", dose: "500 mg", frequency: "BD", duration: "1 month" }]));
  assert.ok(signBlockers(v).some((b) => /not confirmed/.test(b)));
  v.rx[0].confirmed = true;
  assert.deepEqual(signBlockers(v), []);
  assert.ok(printBlockers(v).some((b) => /Sign the visit/.test(b)));
});
t("P0-04: 16-year-old with Rx and no weight blocks signing (inclusive cutoff)", () => {
  const v = applyExtraction(base(16), raw([{ drug: "Syp Paracetamol", dose: "10 ml", frequency: "QID", duration: "3 days" }]));
  v.rx[0].confirmed = true;
  assert.ok(signBlockers(v).some((b) => /weight not documented/.test(b)));
});
t("P0-04: allergy match without override blocks signing", () => {
  const v = applyExtraction(base(40), raw([{ drug: "Tab Cotrimoxazole", dose: "960 mg", frequency: "BD", duration: "5 days" }], { allergies: { nkda: false, items: ["sulfa"] } }));
  v.rx[0].confirmed = true;
  assert.ok(signBlockers(v).some((b) => /allergy/.test(b)));
  v.rx[0].allergyOverride = "Discussed, benefit outweighs risk";
  assert.deepEqual(signBlockers(v), []);
});
t("P0-04: no Rx → nothing blocks signing", () => {
  assert.deepEqual(signBlockers(applyExtraction(base(40), raw([]))), []);
});
t("P0-04: store re-checks on the merged version; UI disables Sign", () => {
  assert.match(src("src/opd/opdStore.ts"), /signBlockers\(n\)/);
  assert.match(src("src/opd/OpdVisitView.tsx"), /disabled=\{signBlockers\(visit\)\.length > 0\}/);
});

// ── P0-03 Concurrent edits are merged, never silently lost ─────────
t("P0-03: two devices editing different fields → both changes kept", () => {
  const b = { rev: 1, infusions: "Noradrenaline 0.1", labs: { k: "4.0" }, updatedAt: "1" };
  const local = { ...b, infusions: "Noradrenaline 0.2", updatedAt: "3" };          // device A
  const remote = { ...b, rev: 2, labs: { k: "5.8" }, updatedAt: "2" };              // device B (saved first)
  const m = threeWayMerge(b, local, remote);
  assert.equal(m.merged.infusions, "Noradrenaline 0.2");
  assert.equal(m.merged.labs.k, "5.8");
  assert.deepEqual(m.conflicts, []);
});
t("P0-03: both devices change the SAME field → saved value kept, conflict reported", () => {
  const b = { rev: 1, plan: "Continue", updatedAt: "1" };
  const m = threeWayMerge(b, { ...b, plan: "Stop pressors" }, { ...b, rev: 2, plan: "Increase pressors" });
  assert.equal(m.merged.plan, "Increase pressors");
  assert.deepEqual(m.conflicts, ["plan"]);
});
t("P0-03: ICU and OPD saves go through transactions with a merge", () => {
  for (const p of ["src/icu/icuStore.ts", "src/opd/opdStore.ts"]) {
    const s = src(p);
    assert.match(s, /runTransaction/);
    assert.match(s, /planMergedWrite/); // merge + rev now live in the shared transaction body (Residual R5–R7)
  }
  const mw = src("src/utils/mergedWrite.ts");
  assert.match(mw, /threeWayMerge/);
  assert.match(mw, /\.rev = /);
  assert.match(src("src/icu/IcuNoteView.tsx"), /saveNote\(baseRef\.current/);
  assert.match(src("src/opd/OpdVisitView.tsx"), /saveVisit\(baseRef\.current/);
});

// ── P0-02 ICU bed allocation is atomic ─────────────────────────────
t("P0-02: admit / move / close use a bed lock inside one transaction", () => {
  const s = src("src/icu/icuStore.ts");
  for (const fn of ["admitPatient", "moveBed", "closeAdmission"]) {
    const body = s.slice(s.indexOf(`export async function ${fn}`), s.indexOf("\n}\n", s.indexOf(`export async function ${fn}`)));
    assert.match(body, /runTransaction/, `${fn} uses a transaction`);
    assert.match(body, /bedsCol\(uid\)/, `${fn} touches the bed lock`);
  }
  assert.match(src("firestore.rules"), /match \/icuBeds\/\{bedId\}/);
});

// ── P0-06 Discharge document ≠ patient disposition; save is confirmed ─
t("P0-06: finalizing the discharge summary no longer sets status Discharged", () => {
  const app = src("src/App.tsx");
  assert.doesNotMatch(app, /status: isFinalized \? "Discharged"/);
  const fn = app.slice(app.indexOf("const persistDischargeInfo"), app.indexOf("// Finalize discharge summary"));
  assert.match(fn, /updateDoc\(doc\(db, "cases", updated\.id\), sanitizeForFirestore\(dischargePatch\)/, "writes only the discharge fields");
  assert.doesNotMatch(fn, /uid_priya/);
});
t("P1-01: discharge view waits for the confirmed save before showing 'saved'", () => {
  const v = src("src/components/DischargeSummaryView.tsx");
  assert.match(v, /ok = await onSaveDischarge\(info\)/);
  assert.match(v, /if \(ok === false\)/);
  assert.match(src("src/App.tsx"), /handleSaveDischarge = async \(dischargeInfo: DischargeInfo\): Promise<boolean>/);
});

console.log(`\n${passed} stabilization P0 checks passed.`);