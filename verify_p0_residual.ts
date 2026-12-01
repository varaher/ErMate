/**
 * ErMate — P0 residual safety corrections (R1–R7), BEHAVIOURAL verification. Run: npx tsx verify_p0_residual.ts
 * Each check executes the real logic (no Firebase): pure functions, the transaction bodies the stores run,
 * and fake transactions that record writes.
 */
import assert from "node:assert/strict";
import { isCaseOperationallyActive, isCaseHandoverEligible, isCaseEligibleFor24hArchive } from "./src/utils/caseLifecycle";
import { archiveIfStillEligible, type ArchiveTx } from "./src/utils/caseArchive";
import {
  planBedLockMigration, desiredLock, bedIsHeld, lockAfterLeaving, findDuplicateOccupancy, assertAdmissionUnchanged, closeOpenStays,
  sameLock, bedKey, type BedLock,
} from "./src/icu/icuBedLocks";
import {
  threeWayMerge, resolveConflictRecord, getAtPath, setAtPath, MergeConflictError, openConflictCount,
} from "./src/utils/docMerge";
import { planMergedWrite } from "./src/utils/mergedWrite";
import { newVisit, applyExtraction, sanitizeExtraction, signBlockers, refreshBadges, allergyHits } from "./src/opd/opdLogic";
import { planPreviewApply, resolveConcurrentDraft, concurrentFromError, APPLY_MERGE_IGNORE } from "./src/opd/opdApplyPlan";
const VISIT_MERGE_IGNORE = APPLY_MERGE_IGNORE; // same set as opdStore.VISIT_MERGE_IGNORE (store imports Firebase)
import { newNote } from "./src/icu/icuLogic";
import type { IcuAdmission, IcuNote } from "./src/icu/icuTypes";
import type { OpdVisit } from "./src/opd/opdTypes";

let passed = 0;
const tests: [string, () => void | Promise<void>][] = [];
const t = (name: string, fn: () => void | Promise<void>) => tests.push([name, fn]);
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

// ══ R1 — FINALIZED discharge summary is not a census exit ══════════════════════
const erCase = (over: any = {}): any => ({
  id: "c1", status: "Active", createdAt: new Date().toISOString(),
  patient: { presentingComplaint: "Chest pain", age: 60 }, vitals: { hr: "110" }, sampleHistory: {}, primaryAssessment: {},
  treatments: [], investigations: [], notes: [], ...over,
});
t("R1: finalised summary, no disposition → still on census, handover and bed occupancy", () => {
  const c = erCase({ bedNo: "4", dischargeInfo: { summaryStatus: "FINALIZED" } });
  assert.equal(isCaseOperationallyActive(c), true);
  assert.equal(isCaseHandoverEligible(c), true);
  const cases = [c, erCase({ id: "c2", bedNo: "5" })];
  const occupied = cases.filter(isCaseOperationallyActive).map((x) => x.bedNo);
  assert.deepEqual(occupied, ["4", "5"], "bed 4 stays occupied");
});
t("R1: the patient leaves only by status, disposition or archive", () => {
  const fin = { dischargeInfo: { summaryStatus: "FINALIZED" } };
  assert.equal(isCaseOperationallyActive(erCase({ ...fin, dispositionDetails: { dispositionType: "Discharge" } })), false);
  assert.equal(isCaseOperationallyActive(erCase({ ...fin, status: "Discharged" })), false);
  assert.equal(isCaseOperationallyActive(erCase({ ...fin, archivedAt: new Date().toISOString() })), false);
  assert.equal(isCaseOperationallyActive(erCase({ dispositionDetails: { dispositionType: "Admit" } })), false);
});
t("R1: finalised summaries are still never auto-archived", () => {
  const old = new Date(Date.now() - 72 * 3600e3).toISOString();
  const shell = { id: "s", status: "Active", createdAt: old, patient: {}, vitals: {}, sampleHistory: {}, treatments: [], investigations: [], notes: [], dischargeInfo: { summaryStatus: "FINALIZED" } } as any;
  assert.equal(isCaseEligibleFor24hArchive(shell), false);
});

// ══ R2 — transactional archive revalidation ════════════════════════════════════
const old = new Date(Date.now() - 30 * 3600e3).toISOString();
const emptyShell = (over: any = {}) => ({ id: "e1", status: "Active", createdAt: old, savedTime: old, patient: {}, vitals: {}, sampleHistory: {}, primaryAssessment: {}, treatments: [], investigations: [], notes: [], ...over });
function fakeTx(stored: any | null) {
  const writes: any[] = [];
  const tx: ArchiveTx = {
    get: async () => ({ exists: () => stored !== null, data: () => clone(stored) }),
    update: (_ref, data) => { writes.push(data); },
  };
  return { writes, run: <R,>(fn: (tx: ArchiveTx) => Promise<R>) => fn(tx) };
}
t("R2: stale copy says eligible, saved case now has documentation → NOT archived, nothing written", async () => {
  assert.equal(isCaseEligibleFor24hArchive(emptyShell() as any), true, "in-memory copy looks eligible");
  const f = fakeTx(emptyShell({ patient: { presentingComplaint: "Breathlessness" } }));
  const r = await archiveIfStillEligible(f.run, "ref", "e1");
  assert.deepEqual([r.archived, f.writes.length], [false, 0]);
});
t("R2: saved case got a disposition / was archived / was deleted meanwhile → nothing written", async () => {
  for (const stored of [emptyShell({ status: "Discharged" }), emptyShell({ archivedAt: new Date().toISOString() }), null]) {
    const f = fakeTx(stored);
    const r = await archiveIfStillEligible(f.run, "ref", "e1");
    assert.equal(r.archived, false);
    assert.equal(f.writes.length, 0);
  }
});
t("R2: still eligible → only archive metadata written (no clinical fields, no delete)", async () => {
  const f = fakeTx(emptyShell());
  const r = await archiveIfStillEligible(f.run, "ref", "e1");
  assert.equal(r.archived, true);
  assert.deepEqual(Object.keys(f.writes[0]).sort(), ["archiveReason", "archivedAt", "archivedBy"]);
});

// ══ R3 — ICU bed lock migration ═════════════════════════════════════════════════
const adm = (id: string, unitId: string, bed: string, over: Partial<IcuAdmission> = {}): IcuAdmission => ({
  id, patientLabel: id.toUpperCase(), uhid: null, ageYears: 50, sex: "M", source: "ER", admittedAt: `2026-11-2${id.length}T08:00:00Z`,
  status: "active", outcome: null, outcomeAt: null, unitId, unitName: "MICU", unitType: "MICU" as any, bed,
  stays: [{ unitId, unitName: "MICU", bed, inAt: "2026-11-20T08:00:00Z", outAt: null }],
  problemsPreview: null, supportChips: [], fastHugsGapCount: 0, openFlagCount: 0, latestNoteId: null, updatedAt: "x", ...over,
});
/** Runs the migration exactly as icuStore does, against an in-memory store. */
function runMigration(admissions: IcuAdmission[], locks: Map<string, BedLock>) {
  const active = admissions.filter((a) => a.status === "active");
  const plan = planBedLockMigration(active, [...locks.values()], "2026-12-01T00:00:00Z");
  let written = 0;
  for (const item of plan) {
    const existing = locks.get(bedKey(item.unitId, item.bed)) || null;
    const ids = new Set([...item.admissionIds, ...(existing ? [existing.admissionId, ...(existing.duplicateIds || [])] : [])]);
    const fresh = admissions.filter((a) => ids.has(a.id));
    const want = desiredLock(item.unitId, item.bed, fresh, existing, "2026-12-01T00:00:00Z");
    if (sameLock(want, existing)) continue;
    if (want) locks.set(bedKey(item.unitId, item.bed), want); else locks.delete(bedKey(item.unitId, item.bed));
    written++;
  }
  return written;
}
t("R3: legacy admissions get locks; second run writes nothing (idempotent)", () => {
  const list = [adm("a", "u1", "1"), adm("bb", "u1", "2"), adm("ccc", "u1", "3", { status: "closed" })];
  const before = clone(list);
  const locks = new Map<string, BedLock>();
  assert.equal(runMigration(list, locks), 2);
  assert.deepEqual([...locks.keys()].sort(), ["u1__1", "u1__2"]);
  assert.equal(runMigration(list, locks), 0, "second run: no writes");
  assert.deepEqual(list, before, "admissions untouched");
});
t("R3: duplicate occupancy is detected and recorded; nobody is moved", () => {
  const list = [adm("a", "u1", "1"), adm("bb", "u1", "1"), adm("ccc", "u1", "2")];
  const before = clone(list);
  const locks = new Map<string, BedLock>();
  runMigration(list, locks);
  const l = locks.get("u1__1")!;
  assert.deepEqual(l.duplicateIds, ["a", "bb"]);
  assert.deepEqual(list, before, "no admission was reassigned");
  assert.equal(findDuplicateOccupancy(list).length, 1);
  assert.equal(bedIsHeld(l, null, "u1", "1", null), true, "duplicate bed blocks new admissions");
  assert.equal(runMigration(list, locks), 0, "idempotent with duplicates too");
});
t("R3: resolving a duplicate (one leaves) turns the lock into a normal lock for the other", () => {
  const l: BedLock = { admissionId: "a", unitId: "u1", bed: "1", since: "s", duplicateIds: ["a", "bb"] };
  const r = lockAfterLeaving(l, "a");
  assert.equal(r.action, "set");
  assert.deepEqual((r as any).lock, { admissionId: "bb", unitId: "u1", bed: "1", since: "s" });
  assert.deepEqual(lockAfterLeaving({ admissionId: "bb", unitId: "u1", bed: "1", since: "s" }, "bb"), { action: "delete" });
  assert.deepEqual(lockAfterLeaving({ admissionId: "zz", unitId: "u1", bed: "1", since: "s" }, "bb"), { action: "keep" }, "never release someone else's lock");
});
t("R3: stale lock (holder closed / moved) is cleared by migration; live lock is respected", () => {
  const list = [adm("a", "u1", "1", { status: "closed" })];
  const locks = new Map<string, BedLock>([["u1__1", { admissionId: "a", unitId: "u1", bed: "1", since: "s" }]]);
  runMigration(list, locks);
  assert.equal(locks.has("u1__1"), false);
  const live = adm("bb", "u1", "2");
  assert.equal(bedIsHeld({ admissionId: "bb", unitId: "u1", bed: "2", since: "s" }, live, "u1", "2", null), true);
  assert.equal(bedIsHeld({ admissionId: "bb", unitId: "u1", bed: "2", since: "s" }, { ...live, bed: "7" }, "u1", "2", null), false);
});

// ══ R4 — move / close validate the CURRENT admission ═══════════════════════════
t("R4: move/close refuse an admission closed or moved on another device", () => {
  const onScreen = adm("a", "u1", "1");
  assert.throws(() => assertAdmissionUnchanged(null, onScreen), /not found/);
  assert.throws(() => assertAdmissionUnchanged({ ...onScreen, status: "closed" }, onScreen), /already shifted out/);
  assert.throws(() => assertAdmissionUnchanged({ ...onScreen, bed: "5" }, onScreen), /moved to MICU Bed 5/);
  assert.equal(assertAdmissionUnchanged(onScreen, onScreen).id, "a");
});
t("R4: stays are rebuilt from the saved admission, not the screen copy", () => {
  const saved = adm("a", "u1", "1", { stays: [
    { unitId: "u0", unitName: "HDU", bed: "9", inAt: "t0", outAt: "t1" },
    { unitId: "u1", unitName: "MICU", bed: "1", inAt: "t1", outAt: null },
  ] });
  const stays = closeOpenStays(saved, "t2");
  assert.equal(stays.length, 2);
  assert.deepEqual(stays.map((s) => s.outAt), ["t1", "t2"]);
});

// ══ R5 — list merging by stable item ids ═══════════════════════════════════════
const V = () => {
  const v = newVisit({ clinic: { id: "c", name: "Med", specialty: "GEN_MED" }, patientId: "MED011226K7Q", token: 1, visitType: "NEW", ageYears: 60, sex: "M", authorUid: "u", authorName: null });
  (v as any).rev = 1;
  return v;
};
const obs = (id: string, name: string, value: string, time: string | null = null) => ({ id, name, value, unit: null, time });
t("R5: both devices add vitals → both kept (serial BP readings preserved)", () => {
  const base = V(); base.core.vitals = [obs("v1", "BP", "150/90", "09:00")];
  const mine = clone(base); mine.core.vitals.push(obs("v2", "BP", "140/86", "10:00"));
  const theirs = clone(base); theirs.core.vitals.push(obs("v3", "BP", "138/84", "10:05")); theirs.core.vitals.push(obs("v4", "SpO2", "97"));
  const m = threeWayMerge(base, mine, theirs, VISIT_MERGE_IGNORE);
  assert.deepEqual(m.merged.core.vitals.map((o) => o.id).sort(), ["v1", "v2", "v3", "v4"]);
  assert.equal(m.details.length, 0);
});
t("R5: different fields of the same Rx line merge; plain lists keep both additions/removals", () => {
  const base = V();
  base.rx = [{ id: "r1", drug: "Tab Metformin", dose: "500 mg", route: null, frequency: "BD", duration: null, foodTiming: null, instructions: null, asDictated: null, confirmed: false, confirmedAt: null, allergyOverride: null }];
  base.core.advice = ["Low salt diet", "Walk daily"];
  const mine = clone(base); mine.rx[0].route = "oral"; mine.core.advice = ["Low salt diet", "Walk daily", "Avoid sweets"];
  const theirs = clone(base); theirs.rx[0].duration = "1 month"; theirs.core.advice = ["Low salt diet"];
  const m = threeWayMerge(base, mine, theirs, VISIT_MERGE_IGNORE);
  assert.deepEqual([m.merged.rx[0].route, m.merged.rx[0].duration], ["oral", "1 month"]);
  assert.deepEqual(m.merged.core.advice, ["Low salt diet", "Avoid sweets"]);
  assert.equal(m.details.length, 0);
});
t("R5: deleted on one side and untouched on the other → deleted; deleted vs edited → kept and reported", () => {
  const base = V(); base.core.vitals = [obs("v1", "BP", "150/90"), obs("v2", "PR", "88")];
  const mine = clone(base); mine.core.vitals = [obs("v1", "BP", "150/90")]; // removed v2
  const theirs = clone(base);
  assert.deepEqual(threeWayMerge(base, mine, theirs).merged.core.vitals.map((o) => o.id), ["v1"]);
  const theirs2 = clone(base); theirs2.core.vitals[1].value = "92";
  const m = threeWayMerge(base, mine, theirs2);
  assert.ok(m.merged.core.vitals.some((o) => o.id === "v2" && o.value === "92"), "edited item kept");
  assert.equal(m.details[0].path, "core.vitals[id=v2]");
});

// ══ R6 — conflicts keep both versions until the doctor decides ══════════════════
t("R6: same field changed on both → saved doc holds the saved value AND a record with both values", () => {
  const base = V(); base.core.chiefComplaint = "Giddiness";
  const mine = clone(base); mine.core.chiefComplaint = "Giddiness x 3 days";
  const remote = clone(base); remote.core.chiefComplaint = "Vertigo"; (remote as any).rev = 2;
  const p = planMergedWrite<OpdVisit>({ base, local: mine, remote, ignore: VISIT_MERGE_IGNORE, signedMessage: "signed", post: refreshBadges });
  assert.equal(p.next.core.chiefComplaint, "Vertigo");
  assert.equal(openConflictCount(p.next), 1);
  const rec = p.next.mergeConflicts![0];
  assert.deepEqual([rec.path, JSON.parse(rec.mineJson), JSON.parse(rec.theirsJson)], ["core.chiefComplaint", "Giddiness x 3 days", "Vertigo"]);
  assert.equal((p.next as any).rev, 3);
  const keepMine = resolveConflictRecord(p.next, rec.id, "mine");
  assert.deepEqual([keepMine.core.chiefComplaint, openConflictCount(keepMine)], ["Giddiness x 3 days", 0]);
  const keepTheirs = resolveConflictRecord(p.next, rec.id, "theirs");
  assert.deepEqual([keepTheirs.core.chiefComplaint, openConflictCount(keepTheirs)], ["Vertigo", 0]);
});
t("R6: open conflicts block signing (OPD and ICU) in the store transaction and in signBlockers", () => {
  const v = V(); v.mergeConflicts = [{ id: "m1", path: "core.hpi", mineJson: '"a"', theirsJson: '"b"', detectedAt: "x" }];
  assert.ok(signBlockers(v).some((b) => /conflict/.test(b)));
  assert.throws(() => planMergedWrite<OpdVisit>({ base: v, local: v, remote: clone(v), ignore: VISIT_MERGE_IGNORE, signedMessage: "s",
    finalize: (n) => ({ ...n, status: "signed" }) }), /Choose which to keep before signing/);
  const n: IcuNote = { ...newNote({ admissionId: "a", kind: "daily", authorUid: "u", authorName: null }), mergeConflicts: v.mergeConflicts };
  assert.throws(() => planMergedWrite<IcuNote>({ base: n, local: n, remote: clone(n), ignore: new Set(["updatedAt", "rev"]), signedMessage: "s",
    finalize: (x) => ({ ...x, status: "signed" }) }), /before signing/);
});
t("R6: a later save from another device keeps unresolved records; a local resolution removes only that one", () => {
  const base = V();
  const withRec = clone(base); withRec.mergeConflicts = [{ id: "m1", path: "core.hpi", mineJson: '"a"', theirsJson: '"b"', detectedAt: "x" }]; (withRec as any).rev = 2;
  const otherEdit = clone(withRec); otherEdit.core.advice = ["Rest"]; (otherEdit as any).rev = 3;
  const local = clone(withRec); local.core.referral = "Cardiology";
  const p = planMergedWrite<OpdVisit>({ base: withRec, local, remote: otherEdit, ignore: VISIT_MERGE_IGNORE, signedMessage: "s" });
  assert.deepEqual([p.next.core.referral, p.next.core.advice, openConflictCount(p.next)], ["Cardiology", ["Rest"], 1]);
  const resolved = resolveConflictRecord(withRec, "m1", "mine");
  const p2 = planMergedWrite<OpdVisit>({ base: withRec, local: resolved, remote: otherEdit, ignore: VISIT_MERGE_IGNORE, signedMessage: "s" });
  assert.equal(openConflictCount(p2.next), 0);
});
t("R6: signed remote is never overwritten", () => {
  const v = V(); const remote = { ...clone(v), status: "signed" as const };
  assert.throws(() => planMergedWrite<OpdVisit>({ base: v, local: v, remote, ignore: VISIT_MERGE_IGNORE, signedMessage: "signed elsewhere" }), /signed elsewhere/);
});

// ══ R7 — OPD editable preview: all-or-nothing save ═════════════════════════════
t("R7: store save with abortOnConflict throws and produces NO write plan", () => {
  const base = V(); base.core.hpi = "x";
  const mine = clone(base); mine.core.hpi = "mine";
  const remote = clone(base); remote.core.hpi = "theirs"; (remote as any).rev = 2;
  let plan: any = null;
  try { plan = planMergedWrite<OpdVisit>({ base, local: mine, remote, ignore: VISIT_MERGE_IGNORE, signedMessage: "s", abortOnConflict: true, post: refreshBadges }); }
  catch (e) {
    assert.ok(e instanceof MergeConflictError);
    const c = concurrentFromError(e)!;
    assert.deepEqual([c.details[0].mine, c.details[0].theirs], ["mine", "theirs"]);
  }
  assert.equal(plan, null, "nothing to write");
});
t("R7: Apply plan — blocked / concurrent / merged save / older copy ignored", () => {
  const base = V(); base.core.advice = ["A"];
  const draft = clone(base); draft.core.chiefComplaint = "Cough"; draft.core.advice = ["A", "B"];
  assert.equal(planPreviewApply({ base, draft, latest: base, openPreviewConflicts: 1, openConcurrent: false }).kind, "blocked");
  assert.equal(planPreviewApply({ base, draft, latest: { ...base, status: "signed" }, openPreviewConflicts: 0, openConcurrent: false }).kind, "blocked");
  const other = clone(base); other.core.referral = "ENT"; (other as any).rev = 2;
  const s = planPreviewApply({ base, draft, latest: other, openPreviewConflicts: 0, openConcurrent: false });
  assert.equal(s.kind, "save");
  assert.deepEqual([(s as any).draft.core.chiefComplaint, (s as any).draft.core.referral, (s as any).base], ["Cough", "ENT", other]);
  const clash = clone(base); clash.core.chiefComplaint = "Fever"; (clash as any).rev = 2;
  const c = planPreviewApply({ base, draft, latest: clash, openPreviewConflicts: 0, openConcurrent: false });
  assert.equal(c.kind, "concurrent");
  const older = clone(base); (older as any).rev = 0; older.core.chiefComplaint = "stale";
  const o = planPreviewApply({ base: { ...base, rev: 1 } as any, draft, latest: older, openPreviewConflicts: 0, openConcurrent: false });
  assert.equal(o.kind, "save");
  assert.equal((o as any).draft.core.chiefComplaint, "Cough", "older copy never merged back");
  const cs = (c as any).concurrent;
  assert.equal(resolveConcurrentDraft(cs, "mine").core.chiefComplaint, "Cough");
  assert.equal(resolveConcurrentDraft(cs, "theirs").core.chiefComplaint, "Fever");
  assert.deepEqual(resolveConcurrentDraft(cs, "mine").core.advice, ["A", "B"], "non-conflicting preview edits kept either way");
});
t("R7: preview conflict paths with list items resolve item-by-item", () => {
  const base = V(); base.core.vitals = [obs("v1", "BP", "150/90")];
  const draft = clone(base); draft.core.vitals[0].value = "130/80";
  const latest = clone(base); latest.core.vitals[0].value = "160/95"; (latest as any).rev = 2;
  const c = planPreviewApply({ base, draft, latest, openPreviewConflicts: 0, openConcurrent: false });
  assert.equal(c.kind, "concurrent");
  assert.equal((c as any).concurrent.details[0].path, "core.vitals[id=v1].value");
  assert.equal(resolveConcurrentDraft((c as any).concurrent, "mine").core.vitals[0].value, "130/80");
  assert.equal(getAtPath(setAtPath(base, "core.vitals[id=v1]", null), "core.vitals").length, 0);
});

// ══ Carried fix: allergy matcher spelling ═════════════════════════════════════
t("Allergy: penicillin allergy flags Amoxicillin / Amoxycillin", () => {
  const al = { status: "documented" as const, items: ["Penicillin"], carried: false };
  assert.ok(allergyHits({ drug: "Tab Amoxicillin 500" }, al).length > 0);
  assert.ok(allergyHits({ drug: "Cap Amoxycillin" }, al).length > 0);
  assert.equal(allergyHits({ drug: "Tab Paracetamol" }, al).length, 0);
});

(async () => {
  for (const [name, fn] of tests) {
    try { await fn(); passed++; console.log(`✓ ${name}`); }
    catch (e) { console.error(`✗ ${name}`); throw e; }
  }
  console.log(`\n${passed}/${tests.length} P0 residual checks passed`);
})();