/**
 * ErMate — shared-login case visibility + archive restore (3 Dec 2026). Run: npx tsx verify_shared_login_cases.ts
 * Behavioural checks on the pure helpers the app now uses, plus wiring checks.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isMyCurrentCase, mergeCaseStreams, isCaseEligibleFor24hArchive, isCaseArchived, isCaseOperationallyActive } from "./src/utils/caseLifecycle";
import { planRestore, archiveHistoryEntry } from "./src/utils/caseArchive";
import { caseQueryPlan, filterAuthorizedCases, mergeCaseParts, syncLevel, caseSyncHealth, EMPTY_SYNC_STATUS } from "./src/utils/caseRetrieval";
import { allocateOrValidateBed } from "./src/utils/bedAllocation";
import { buildRestorePatch } from "./src/utils/caseArchive";

const src = (p: string) => readFileSync(p, "utf8");
let passed = 0;
const t = (name: string, fn: () => void) => { fn(); passed++; console.log(`✓ ${name}`); };
const ME = "er@rajagiri.example";
const UID = "uid_shared";

t("team member also sees their personal (pre-team) cases; no duplicates", () => {
  const team = [{ id: "h1", workspaceType: "hospital" }, { id: "h2", workspaceType: "hospital" }] as any[];
  const personal = [{ id: "p1", workspaceType: "individual", ownerUid: UID }, { id: "h1", workspaceType: "hospital" }] as any[];
  assert.deepEqual(mergeCaseStreams(team, personal).map((c) => c.id).sort(), ["h1", "h2", "p1"]);
  const app = src("src/App.tsx");
  assert.match(app, /const plan = caseQueryPlan\(caseCtx\);/);
  assert.match(app, /unsubscribePersonalCases\(\);/, "listener cleaned up");
});

t("Home 'My cases' is not tied to the duty-session id (shared login on several phones)", () => {
  const caseFromPhoneA = { id: "a", currentAssigneeEmail: ME, currentAssignmentDutySessionId: "session_phoneA" } as any;
  const caseFromPhoneB = { id: "b", currentAssigneeEmail: ME, currentAssignmentDutySessionId: "session_phoneB" } as any;
  assert.ok(isMyCurrentCase(caseFromPhoneA, ME, UID) && isMyCurrentCase(caseFromPhoneB, ME, UID));
  assert.equal(isMyCurrentCase({ id: "c", currentAssigneeEmail: "colleague@x", doctorEmail: ME } as any, ME, UID), false, "handed over → colleague's list");
  assert.equal(isMyCurrentCase({ id: "d", createdByUid: UID } as any, ME, UID), true);
  assert.equal(isMyCurrentCase({ id: "e", doctorEmail: "other@x" } as any, ME, UID), false);
  assert.match(src("src/components/DashboardView.tsx"), /filter\(c => isMyCurrentCase\(c, userEmailLower, auth\.currentUser\?\.uid\)\)/);
});

t("restore clears only archive fields, keeps clinical data, and is not auto-archived again", () => {
  const DEL = { __delete: true };
  const archived = { id: "x", status: "Archived", archivedAt: "2026-12-01T00:00:00Z", archivedBy: "system", archiveReason: "incomplete_case_24h",
    createdAt: "2026-11-25T00:00:00Z", patient: {}, vitals: {}, sampleHistory: {}, treatments: [], investigations: [], notes: [] } as any;
  const p = buildRestorePatch(archived, UID, new Date("2026-12-03T08:00:00Z"), DEL);
  assert.deepEqual(Object.keys(p).sort(), ["archiveReason", "archivedAt", "archivedBy", "restoredFromArchiveAt", "restoredFromArchiveBy", "status"].sort());
  assert.equal(p.status, "Active");
  assert.equal(p.archivedAt, DEL);
  const restored = { ...archived, status: "Active", archivedAt: undefined, archivedBy: undefined, archiveReason: undefined, restoredFromArchiveAt: p.restoredFromArchiveAt };
  assert.equal(isCaseEligibleFor24hArchive(restored, new Date("2026-12-05T00:00:00Z")), false, "a restored empty case stays restored");
  const notArchivedStatus = buildRestorePatch({ ...archived, status: "Discharged" } as any, UID, new Date(), DEL);
  assert.equal(notArchivedStatus.status, undefined, "a discharged case stays discharged");
});

t("Case Registry offers an Archived filter and a Restore button wired to the app", () => {
  const list = src("src/components/CasesListView.tsx");
  assert.match(list, /"MLC", "Archived"\] as const/);
  assert.match(list, /statusFilter === "Archived"/);
  assert.match(list, /\{restoringId === c\.id \? "Restoring…" : "Restore"\}/);
  const app = src("src/App.tsx");
  assert.match(app, /onRestoreCase=\{handleRestoreCase\}/);
  assert.match(app, /archiveHistory: arrayUnion\(plan\.history\)/);
  assert.match(app, /Signed in as \$\{email\} · account …\$\{uidTail\}/, "devices sharing a login can compare account + workspace");
});


// ── cross-device sync package ──
const CTX = { uid: UID, email: ME, hasActiveHospitalTeam: true, teamHospitalId: "rajagiri_er", teamHospitalName: "Rajagiri ER", isPlatformAdmin: false };
const mkCase = (id: string, o: any = {}) => ({ id, status: "Active", patient: {}, vitals: {}, sampleHistory: {}, treatments: [], investigations: [], notes: [], ...o }) as any;

t("one query plan: team + own personal; individual account: personal only; no email-only or collection-wide query", () => {
  assert.deepEqual(caseQueryPlan(CTX).map((p) => p.key), ["team", "personal"]);
  assert.deepEqual(caseQueryPlan({ ...CTX, hasActiveHospitalTeam: false, teamHospitalId: "", teamHospitalName: "" }).map((p) => p.key), ["personal"]);
  for (const spec of caseQueryPlan(CTX)) assert.ok(spec.where.some(([f]) => f === "hospitalId" || f === "ownerUid"));
  const app = src("src/App.tsx");
  assert.equal((app.match(/caseQueryPlan\(caseCtx\)/g) || []).length, 2, "live listener and manual refresh share the plan");
  assert.match(app, /getDocsFromServer\(query\(collection\(db, "cases"\)/, "refresh verifies with the server");
});

t("three devices on one login: 10 personal (phone A) + 15 team (phone B) → desktop shows all 25, once each", () => {
  const phoneA = Array.from({ length: 10 }, (_, i) => mkCase(`p${i}`, { workspaceType: "individual", ownerUid: UID }));
  const phoneB = Array.from({ length: 15 }, (_, i) => mkCase(`h${i}`, { workspaceType: "hospital", hospitalId: "rajagiri_er" }));
  const team = filterAuthorizedCases(phoneB, "team", CTX);
  const personal = filterAuthorizedCases([...phoneA, phoneB[0]], "personal", CTX);
  assert.equal(mergeCaseParts({ team, personal }).length, 25);
});

t("one failed query keeps the other query's cases (never an empty list)", () => {
  const team = [mkCase("h1", { workspaceType: "hospital", hospitalId: "rajagiri_er" })];
  assert.equal(mergeCaseParts({ team, personal: undefined }).length, 1);
  const s1 = { ...EMPTY_SYNC_STATUS, fromCache: { team: false }, errors: { personal: "unavailable" } };
  assert.equal(syncLevel(s1, ["team", "personal"]), "failed");
  assert.equal(syncLevel({ ...EMPTY_SYNC_STATUS, fromCache: { team: false, personal: true } }, ["team", "personal"]), "cached");
  assert.equal(syncLevel({ ...EMPTY_SYNC_STATUS, fromCache: { team: false, personal: false }, pendingWrites: true }, ["team", "personal"]), "pending");
  assert.equal(syncLevel({ ...EMPTY_SYNC_STATUS, fromCache: { team: false, personal: false } }, ["team", "personal"]), "verified");
  assert.match(src("src/App.tsx"), /if \(epoch !== caseStreamEpochRef\.current\) return;/, "stale results from a previous account are ignored");
});

t("all archive markers are recognised; archived cases never count in the ER census", () => {
  for (const c of [mkCase("a", { archivedAt: "x" }), mkCase("b", { isArchived: true }), mkCase("c", { status: "Archived" })]) {
    assert.equal(isCaseArchived(c), true);
    assert.equal(isCaseOperationallyActive(c), false);
  }
});

const bedCheck = (bed: string, active: any[], selfId: string) => {
  const r = allocateOrValidateBed(bed, active, 30, selfId);
  return { ok: r.success, canonical: r.canonicalBed, occupantId: r.existingOccupant?.id };
};
t("restore a discharged case: back as a record, never made active", () => {
  const c = mkCase("d", { status: "Discharged", bedNo: "4", archivedAt: "x", archiveReason: "user_archived" });
  const p = planRestore({ c, activeCases: [], bedCheck, uid: UID, now: new Date(), remove: "DEL" });
  assert.equal(p.kind, "ok");
  assert.equal((p as any).patch.status, undefined);
  assert.equal((p as any).returnsToEr, false);
  assert.match((p as any).history.toState, /record/);
});
t("restore an open case into a now-occupied bed is blocked; restoring without a bed keeps the occupant", () => {
  const c = mkCase("o", { bedNo: "11A", archivedAt: "x" });
  const occupant = mkCase("n", { bedNo: "11A" });
  const p = planRestore({ c, activeCases: [occupant], bedCheck, uid: UID, now: new Date(), remove: "DEL" });
  assert.equal(p.kind, "bedOccupied");
  const p2 = planRestore({ c, activeCases: [occupant], bedCheck, uid: UID, now: new Date(), remove: "DEL", withoutBed: true });
  assert.equal(p2.kind, "ok");
  assert.equal((p2 as any).patch.bedNo, "DEL");
  assert.equal((p2 as any).history.previousBed, "11A");
  assert.equal(occupant.bedNo, "11A", "occupant untouched");
  const free = planRestore({ c, activeCases: [mkCase("z", { bedNo: "11B" })], bedCheck, uid: UID, now: new Date(), remove: "DEL" });
  assert.equal(free.kind, "ok");
  assert.equal((free as any).patch.bedNo, undefined, "bed kept when still free");
});
t("restore never touches clinical fields; history records who/when/before/after", () => {
  const c = mkCase("k", { archivedAt: "x", archiveReason: "incomplete_case_24h", vitals: { hr: "110" }, dischargeInfo: { summaryText: "..." } });
  const p: any = planRestore({ c, activeCases: [], bedCheck, uid: UID, now: new Date("2026-12-03T10:00:00Z"), remove: "DEL" });
  for (const k of Object.keys(p.patch)) assert.ok(["archivedAt", "archivedBy", "archiveReason", "restoredFromArchiveAt", "restoredFromArchiveBy", "isArchived", "status", "bedNo"].includes(k), k);
  assert.deepEqual([p.history.action, p.history.by, p.history.at], ["restore", UID, "2026-12-03T10:00:00.000Z"]);
  assert.match(p.history.fromState, /incomplete_case_24h/);
  assert.equal(archiveHistoryEntry(c, UID, new Date(), "Archived by doctor").action, "archive");
  assert.match(src("src/components/DashboardView.tsx"), /archiveHistory: arrayUnion\(archiveHistoryEntry\(/);
});
t("cases from earlier duty sessions and near midnight stay in the full registry", () => {
  const list = src("src/components/CasesListView.tsx");
  const allBranch = list.slice(list.indexOf("let matchesStatus = true;"), list.indexOf("const matchesTriage"));
  assert.ok(!/DutySession|todayLocalKey|isCaseCreatedOnLocalDay/.test(allBranch), "registry filters ignore day/session");
  const h = caseSyncHealth([mkCase("a", { workspaceType: "hospital", hospitalId: "x", displayId: "031226001" }), mkCase("b", { displayId: "031226001" })]);
  assert.deepEqual([h.total, h.team, h.legacy, h.missingOwnership, h.duplicateDisplayIds], [2, 1, 1, 1, ["031226001"]]);
});

console.log(`\n${passed}/12 shared-login case checks passed`);