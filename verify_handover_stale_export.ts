// H4-03 regression: an updated record is a warning, never an exclusion.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHandoverSnapshotFromRows, reconcileHandoverSnapshot, getActiveExportRows, acceptSourceUpdateForRow, removeRowFromSnapshot, STALE_HANDOVER_WARNING } from "./src/utils/handoverSnapshot";
import type { HandoverTableRow } from "./src/utils/handoverCanonical";
import { formatHandoverPlainText } from "./src/utils/handoverModel";
import { buildHandoverWordDocument, paginateHybrid } from "./src/utils/handoverPrintHtml";
import { formatHandoverWhatsApp } from "./src/utils/whatsappShare";
import { assertReviewedForLog, buildVersionedHandoverRecord, newHandoverLogId, reviewedHandoverDigest } from "./src/utils/handoverLog";

process.env.TZ = "Asia/Kolkata";
const meta = { date: "17/12/2026", from: "Night", to: "Day", time: "07:15" };
const exactWarning = "⚠ Record updated after this sheet was reviewed — verify";
assert.equal(STALE_HANDOVER_WARNING, exactWarning);

async function main() {
  for (const sourceType of ["registry", "quickpaste"] as const) {
    const rows: HandoverTableRow[] = [1, 2, 3].map(n => ({
      id: `patient-${n}`, bed: `Bed ${n}`, name: `Synthetic ${n}`, ageGender: "50M",
      sourceType, sourceRevision: "r1", complaints: "Synthetic", history: "", assessment: "",
      planDone: "", planToBeDone: "", bystander: "", vitals: "HR 90",
    }));
    const ids = rows.map(r => r.id);
    const compiled = createHandoverSnapshotFromRows({ rows, sourceType, ownerUid: "sender", workspaceScope: "hospital", shiftMeta: meta });
    const fresh = rows.map(r => r.id === ids[1] ? { ...r, vitals: "HR 70", sourceRevision: "r2" } : r);
    const reviewed = reconcileHandoverSnapshot(compiled, fresh, ids);
    assert.deepEqual(reviewed.staleRowIds, [ids[1]]);
    const exported = getActiveExportRows(reviewed, fresh, ids);
    assert.deepEqual(exported.map(r => r.id), ids, "All three patients must remain in the export");
    assert.deepEqual(exported.filter(r => r.reviewWarning).map(r => r.id), [ids[1]]);
    assert.equal(exported[1].reviewWarning, exactWarning);
    assert.equal(exported[1].vitals, "HR 90", "Do not replace reviewed data silently");
    assert.ok(reviewed.rows.every(r => r.reviewWarning === undefined), "Do not mutate the reviewed snapshot");

    const plain = formatHandoverPlainText(exported, meta);
    const word = buildHandoverWordDocument(paginateHybrid(exported), "Synthetic ED", meta);
    const wa = formatHandoverWhatsApp(exported.map(r => ({ bed: r.bed, reviewWarning: r.reviewWarning })), { hideNames: true, givenDoneLabel: true });
    for (const result of [plain, word, wa]) {
      assert.equal(result.split(exactWarning).length - 1, 1, "Exactly one warning in each artifact");
      for (const n of [1, 2, 3]) assert.ok(result.includes(`Bed ${n}`), "All patients present in artifact");
    }
    const refresh = acceptSourceUpdateForRow(reviewed, ids[1], fresh[1]);
    const refreshed = getActiveExportRows(refresh, fresh, ids);
    assert.equal(refreshed.length, 3);
    assert.ok(refreshed.every(r => !r.reviewWarning));
    assert.equal(refreshed[1].vitals, "HR 70");
    assert.deepEqual(getActiveExportRows(removeRowFromSnapshot(reviewed, ids[0]), fresh, ids).map(r => r.id), [ids[1], ids[2]]);
    assert.deepEqual(getActiveExportRows(reviewed, fresh, [ids[0], ids[2]]).map(r => r.id), [ids[0], ids[2]], "Physically departed rows remain excluded");

    // Assessment / earlier vitals etc. must not bypass the warning gate.
    for (const patch of [{ assessment: "Reassessment" }, { arrivalVitals: "HR 100" }, { vitalsTrend: "08:00 HR 80" }, { ageGender: "51M" }, {}]) {
      const changed = rows.map(r => r.id === ids[1] ? { ...r, ...patch, sourceRevision: "r3" } : r);
      assert.deepEqual(getActiveExportRows(compiled, changed, ids).filter(r => r.reviewWarning).map(r => r.id), [ids[1]]);
    }

    if (sourceType === "registry") {
      // Log exact reviewed rows INCLUDING the warnings, never allow an unmarked stale log.
      assertReviewedForLog(reviewed, exported, "sender");
      assert.throws(() => assertReviewedForLog(reviewed, reviewed.rows, "sender"));
      assert.throws(() => assertReviewedForLog(reviewed, [exported[0], exported[2]], "sender"));
      assert.throws(() => assertReviewedForLog(reviewed, [exported[0], { ...exported[1], reviewWarning: "other" }, exported[2]], "sender"));
      const patientsText = exported.map(r => r.bed).join(", "); // even an unmarked caller summary must not lose the marks
      const log = buildVersionedHandoverRecord({
        snapshot: reviewed, rows: exported, id: newHandoverLogId(), serverIso: "2026-12-17T01:45:00.000Z",
        sender: { uid: "sender", name: "Sender", email: "sender@example.test" },
        recipient: { uid: "receiver", name: "Receiver", email: "receiver@example.test" },
        hospital: "hospital", digest: await reviewedHandoverDigest(reviewed, exported), patientsText,
      });
      assert.equal(log.caseCount, 3);
      assert.deepEqual(log.reviewedPatientIds, ids);
      assert.equal(log.patientsText.split(exactWarning).length - 1, 1);
      assert.ok(log.patientsText.indexOf("Bed 2") < log.patientsText.indexOf(exactWarning));
      assert.ok(log.patientsText.indexOf(exactWarning) < log.patientsText.indexOf("Bed 3"));
    }
    console.log(`PASS ${sourceType}: 3 patients exported, 1 warning; text, Word, WhatsApp, refresh, departure, deletion and stale clinical fields`);
  }
  assert.match(formatHandoverWhatsApp([{ given: ["A", "B"] }], { hideNames: true }), /Given: A, B/);
  assert.match(formatHandoverWhatsApp([{ given: ["A", "B"] }], { hideNames: true, givenDoneLabel: true }), /Given\/Done: A; B/);
  console.log("PASS default WhatsApp compatibility and ER-only Given/Done option");

  // Source wiring checks only. Browser/PDF HTTP execution is not claimed.
  const hv = readFileSync("src/components/HandoverView.tsx", "utf8");
  const server = readFileSync("server.ts", "utf8");
  const share = readFileSync("src/components/ShareWhatsAppDialog.tsx", "utf8");
  assert.match(hv, /Refresh these patients now/);
  assert.match(hv, /Export with warning marks/);
  assert.match(hv, /handover-stale-export-beds/);
  assert.match(hv, /No patients to export/);
  assert.match(hv, /reviewWarning: r.reviewWarning/);
  assert.match(hv, /row.reviewWarning && <div/);
  assert.match(hv, /r.reviewWarning && <p/);
  assert.match(hv, /handleDownloadWordDirect = .*requestHandoverExport/);
  assert.match(hv, /handleLogReviewedHandover = .*requestHandoverExport/);
  assert.match(hv, /runBookletPrint = .*requestHandoverExport/);
  assert.match(hv, /requestHandoverExport\(type, rows => handleDownloadHandoverPdf\(type, rows\)\)/);
  assert.match(hv, /onRequestOpen=\{send => requestHandoverExport\("registry"/);
  assert.match(hv, /onRequestOpen=\{send => requestHandoverExport\("quickpaste"/);
  assert.match(share, /if \(onRequestOpen\) onRequestOpen\(send\)/);
  assert.match(server, /if \(isPresent\(p.reviewWarning\)\)/);
  console.log("PASS export confirmation and warning wiring (source checks; runtime not claimed)");
}
main().catch(err => { console.error(err); process.exitCode = 1; });
