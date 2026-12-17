// Explicit unresolved release gates from the 860ee2d independent audit.
// These assert the desired safe behavior, not the currently observed defects.
// Failing checks deliberately block clinical release; no test is skipped or inverted.
import assert from "node:assert/strict";
import { createHandoverSnapshotFromRows, reconcileHandoverSnapshot, getActiveExportRows, STALE_HANDOVER_WARNING, mergeRemoteSnapshot, canApplyAiSuggestionToSnapshot, hydrateSnapshotFromFirestoreDoc, updateRowFieldInSnapshot, removeRowFromSnapshot } from "./src/utils/handoverSnapshot";
import { classifyMedications, buildCanonicalInvestigations, extractLatestVitalsFromCase, formatHandoverPlainText } from "./src/utils/handoverModel";
import { buildCanonicalQuickPasteRow } from "./src/utils/handoverCanonical";
import { formatHandoverWhatsApp } from "./src/utils/whatsappShare";

process.env.TZ = "Asia/Kolkata";
let pass = 0, fail = 0;
function test(name: string, fn: () => void) {
  try { fn(); console.log("PASS", name); pass++; }
  catch (e) { console.error("FAIL", name, String(e)); fail++; }
}
const row: any = { id: "A", bed: "Bed 1", name: "Synthetic A", ageGender: "50M", sourceType: "registry", sourceRevision: "r1", vitals: "HR 110", allergies: "NKDA", complaints: "", assessment: "", history: "", planDone: "", planToBeDone: "", bystander: "" };
const snapshot = createHandoverSnapshotFromRows({ sourceType: "registry", rows: [row], ownerUid: "user-A", workspaceScope: "hospital-A", shiftMeta: { date: "15/12/2026", from: "Night", to: "Morning", time: "07:15" }, nowIso: "2026-12-15T01:00:00.000Z" });
const fresh = { ...row, vitals: "HR 70", sourceRevision: "r2" };
const rec = reconcileHandoverSnapshot(snapshot, [fresh], ["A"]);
test("H4-01: foreign versioned merge/hydration rejected", () => {
  const foreign = { ...snapshot, version: snapshot.version + 1, ownerUid: "user-B", workspaceScope: "hospital-B" };
  assert.equal(mergeRemoteSnapshot(snapshot, foreign).winner, "local");
  assert.equal(hydrateSnapshotFromFirestoreDoc({ snapshots: { registry: foreign } }, "registry", "user-A", "hospital-A", "16/12/2026"), null);
});
test("H4-03: stale reviewed row remains in export with an explicit verification warning", () => {
  assert.deepEqual(rec.staleRowIds, ["A"]);
  const exported = getActiveExportRows(rec, [fresh], ["A"]);
  assert.equal(exported.length, 1);
  assert.equal(exported[0].id, "A");
  assert.equal(exported[0].vitals, "HR 110");
  assert.equal(exported[0].reviewWarning, STALE_HANDOVER_WARNING);
  assert.equal(rec.rows[0].reviewWarning, undefined, "Warning must not mutate reviewed clinical data");
});
test("H4-03: allergy-only change flagged", () => {
  assert.deepEqual(reconcileHandoverSnapshot(snapshot, [{ ...row, allergies: "Penicillin", sourceRevision: "r2" }], ["A"]).staleRowIds, ["A"]);
});
test("H4-04: separate given and held doses retain respective statuses", () => {
  const lines = classifyMedications([{drugName:"Drug X",dose:"5 mg",status:"given",timeGiven:"08:00"},{drugName:"Drug X",dose:"10 mg",status:"held"}]).lines;
  assert.equal(lines[0].status, "given");
  assert.equal(lines[1].status, "held");
});
test("H4-04: mismatched administration route cannot confirm order", () => {
  assert.notEqual(classifyMedications([{drugName:"Drug X",dose:"5 mg",route:"IV"}],[{content:"Drug X 5 mg PO given"}]).lines[0].status, "given");
});
test("H4-04: mismatched dose unit cannot confirm order", () => {
  assert.notEqual(classifyMedications([{drugName:"Drug X",dose:"5 mg"}],[{content:"Drug X 5 mcg given"}]).lines[0].status, "given");
});
test("H4-05: unrelated same-clause clock must not be measurement time", () => {
  assert.doesNotMatch(extractLatestVitalsFromCase({rawText:"CT booked 10:15, HR 70"}).latestText, /10:15/);
});
test("H4-05: expired oxygen context not attributed to newer saturation", () => {
  const out = extractLatestVitalsFromCase({vitalsHistory:[{timestamp:"08:00",spo2:95,o2Delivery:"Room air"},{timestamp:"14:00",spo2:88}]}).latestText;
  assert.doesNotMatch(out, /room air/i);
});
test("H4-05: target without documented measurement not displayed as actual", () => {
  assert.doesNotMatch(extractLatestVitalsFromCase({rawText:"Target HR 70. HR not documented."}).latestText, /HR 70/);
});
test("H4-05: distinct dated observations across midnight retain date labels", () => {
  const trend = extractLatestVitalsFromCase({vitalsHistory:[{timestamp:"2026-12-15T23:30:00+05:30",hr:90},{timestamp:"2026-12-16T00:30:00+05:30",hr:70}]}).trendText;
  assert.match(trend, /15[\/.-]12|12[\/.-]15|2026-12-15|15 Dec/i);
  assert.match(trend, /16[\/.-]12|12[\/.-]16|2026-12-16|16 Dec/i);
});
test("H4-05: newer raw Quick Paste observation not displaced by old card", () => {
  const r = buildCanonicalQuickPasteRow({id:"Q",name:"Bed 1",rawNotes:"08:00 HR 110\n14:00 HR 70",handoverCardData:{vitalsNow:"HR 110"}} as any);
  assert.match(r.vitals || "", /HR 70/);
});
test("H4-06: independent result event IDs and flags survive same time/value", () => {
  const out = buildCanonicalInvestigations({investigationResults:[{id:"event1",name:"K",value:"5",unit:"mmol/L",timestamp:"08:00",flag:"NORMAL"},{id:"event2",name:"K",value:"5",unit:"mmol/L",timestamp:"08:00",flag:"HIGH"}]} as any);
  assert.equal(out.events.filter(e => e.kind === "result").length, 2);
});
test("H4-07: distinct narrative retained alongside diagnosis", () => {
  assert.match(formatHandoverPlainText([{bed:"1",diagnosis:"Pneumonia",assessment:"ASSESSMENT\nDeteriorated, family informed"}]), /Deteriorated, family informed/);
});
test("H4-08: historical date preserved", () => {
  assert.equal(hydrateSnapshotFromFirestoreDoc({snapshots:{registry:snapshot}},"registry","user-A","hospital-A","16/12/2026")?.shiftMeta.date,"15/12/2026");
});
test("H4-08: same-base concurrent deletion must not resurrect removed patient", () => {
  const removed = removeRowFromSnapshot(snapshot,"A");
  const edited = {...updateRowFieldInSnapshot(snapshot,"A","diagnosis","Edited"),updatedAt:"2099-01-01T00:00:00Z"};
  assert.ok(!mergeRemoteSnapshot(removed,edited).snapshot.rows.some(r=>r.id==="A"));
});
test("H4-09: old source revision cannot authorize suggestion", () => {
  assert.equal(canApplyAiSuggestionToSnapshot(rec,{rowId:"A",expectedSourceRevision:"r1",snapshotId:snapshot.snapshotId,snapshotVersion:snapshot.version}).allowed,false);
});
test("H4-09: old snapshot version cannot authorize suggestion", () => {
  assert.equal(canApplyAiSuggestionToSnapshot(updateRowFieldInSnapshot(snapshot,"A","diagnosis","Edited"),{rowId:"A",expectedSourceRevision:"r1",snapshotId:snapshot.snapshotId,snapshotVersion:snapshot.version}).allowed,false);
});
test("H4-10: Quick Paste independent documented pending task retained", () => {
  assert.match(buildCanonicalQuickPasteRow({id:"Q",name:"Bed 1",rawNotes:"Repeat ECG pending",handoverCardData:{toBeDone:["Review patient"]}} as any).planToBeDone || "", /Repeat ECG/i);
});
test("H4-10: WhatsApp retains pending and disposition separately", () => {
  const text = formatHandoverWhatsApp([{bed:"1",pending:"Repeat K",plan:"Admit ICU"}],{hideNames:true});
  assert.match(text,/Repeat K/); assert.match(text,/Admit ICU/);
});
console.log(`Residual clinical gates: ${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
