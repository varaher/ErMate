/**
 * verify_rota_part2a.ts — EXECUTED tests for Rota Part 2A (manual rota planner + stable duty identity, 3 Dec 2026).
 *   npx tsx verify_rota_part2a.ts
 * Runs the real preview/publish engine against an in-memory Firestore, the real planner helpers and the real
 * duty board calculation. Source checks only for screen wiring.
 */
import { readFileSync } from "fs";
import { dutyId, runRotaPreview, runRotaPublish, previewToken, planRotaPublish, transferNoteId, type PublishShift } from "./server/services/rotaPublish";
import { computeDutyBoard } from "./server/services/dutyBoard";
import { dutyTimes, viewDates, shiftAnchor, mergeDraft, findOverlaps, draftToSend, rowsForDate, istDate, emptyDraft, draftSize } from "./src/lib/rotaPlanner";

let passed = 0, failed = 0;
const t = (name: string, ok: boolean, extra = "") => { if (ok) passed++; else { failed++; console.log(`FAIL ${name}${extra ? " — " + extra : ""}`); } };
const T = "team1";
const sh = (email: string, startIso: string, endIso: string, shiftType = "Morning"): PublishShift => ({ doctorEmail: email, shiftType, startIso, endIso });
const IST = (d: string) => new Date(Date.parse(`${d}+05:30`)).toISOString();
const A8 = sh("a@x.in", IST("2026-12-04T08:00:00"), IST("2026-12-04T14:00:00"));
const C5 = sh("c@x.in", IST("2026-12-05T08:00:00"), IST("2026-12-05T14:00:00"));
const A20 = sh("a@x.in", IST("2026-12-20T08:00:00"), IST("2026-12-20T14:00:00"));
const clone = (v: any) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
function makeDb(seed: Record<string, any>) {
  const store: Record<string, any> = clone(seed);
  let writes = 0;
  const snapOf = (path: string) => ({ id: path.split("/").pop()!, exists: path in store, data: () => clone(store[path]) });
  const applySet = (path: string, d: any, o?: any) => { writes++; store[path] = o?.merge ? { ...(store[path] || {}), ...clone(d) } : clone(d); };
  const query = (col: string, filters: [string, any][]): any => ({
    _query: true,
    where: (f: string, _op: string, v: any) => query(col, [...filters, [f, v]]),
    get: async () => ({ docs: Object.keys(store).filter(k => k.startsWith(col + "/") && filters.every(([f, v]) => store[k]?.[f] === v)).map(snapOf) }),
  });
  const db: any = {
    store, get writes() { return writes; },
    beforeCommit: null as null | (() => void),
    collection: (c: string) => ({
      doc: (id: string) => ({ path: `${c}/${id}`, set: async (d: any, o?: any) => applySet(`${c}/${id}`, d, o) }),
      where: (f: string, op: string, v: any) => query(c, [[f, v]]),
    }),
    runTransaction: async (fn: any) => {
      const pending: Array<() => void> = [];
      const tx = { get: async (r: any) => (r._query ? r.get() : snapOf(r.path)), set: (r: any, d: any, o?: any) => pending.push(() => applySet(r.path, d, o)) };
      const out = await fn(tx); // a throw here = nothing written (all or nothing)
      pending.forEach(w => w());
      return out;
    },
  };
  return db;
}
const deps = {
  isActiveStatus: (x: unknown) => ["active", "active (joined)"].includes(String(x || "").trim().toLowerCase()),
  isTeamAdmin: (m: any) => m?.isTeamAdmin === true,
  now: () => "2026-12-03T10:00:00.000Z",
};
const member = (uid: string, email: string, extra: any = {}) => ({ [`team_members/${uid}`]: { hospitalId: T, teamId: T, email, status: "active", membershipVerified: true, ...extra } });
const duty = (s: PublishShift, extra: any = {}) => ({ [`rota_shifts/${dutyId(T, s.doctorEmail, s.startIso)}`]: { id: dutyId(T, s.doctorEmail, s.startIso), teamId: T, status: "active", publishedAt: "2026-12-01T00:00:00.000Z", ...s, ...extra } });
const seed = () => ({
  ...member("ADM", "adm@x.in", { isTeamAdmin: true }), ...member("A", "a@x.in"), ...member("B", "b@x.in"), ...member("C", "c@x.in"),
  ...member("U", "u@x.in", { membershipVerified: false }), // not verified
  ...duty(A8), ...duty(C5), ...duty(A20),
});
const wire = (x: PublishShift) => ({ doctorEmail: x.doctorEmail, shiftType: x.shiftType, startIso: x.startIso, endIso: x.endIso });
const admin = (db: any, uid = "ADM") => db.store[`team_members/${uid}`];
const doc = (db: any, id: string) => db.store[`rota_shifts/${id}`];
const A8ID = dutyId(T, "a@x.in", A8.startIso);
async function send(db: any, body: any, uid = "ADM") {
  const pv = await runRotaPreview(db, uid, admin(db, uid), body, deps);
  if (pv.status !== 200) return { pv, r: pv };
  const r = await runRotaPublish(db, uid, admin(db, uid), { ...body, expectedRevision: pv.body.revision }, deps);
  return { pv, r };
}
const countDocs = (db: any) => Object.keys(db.store).filter(k => k.startsWith("rota_shifts/")).length;

async function main() {
  // ── stable identity: reschedule keeps the same duty ──
  {
    const db = makeDb(seed());
    const before = countDocs(db);
    const moved = { ...A8, startIso: IST("2026-12-04T15:00:00"), endIso: IST("2026-12-04T21:00:00"), assignmentId: A8ID };
    const { pv, r } = await send(db, { shifts: [moved] });
    t("reschedule (manual edit) previews as 1 changed, nothing cancelled", pv.body.counts.changed === 1 && pv.body.counts.new === 0 && pv.body.toCancel.length === 0, JSON.stringify(pv.body));
    t("reschedule keeps the SAME duty id (no new duty, no cancel)", r.status === 200 && doc(db, A8ID).startIso === moved.startIso && doc(db, A8ID).status === "active" && countDocs(db) === before);
    t("committed assignment returns the stable id", r.body.assignments[0].id === A8ID && r.body.assignments[0].change === "changed");
    // re-upload of the new time matches the same duty (by doctor + start) → unchanged
    const again = await send(db, { shifts: [sh("a@x.in", moved.startIso, moved.endIso)] });
    t("uploading the rescheduled duty again → unchanged (matched by doctor + start)", again.r.status === 200 && again.r.body.assignments[0].id === A8ID && again.r.body.assignments[0].change === "unchanged");
    // uploading the ORIGINAL 08:00 slot again creates a separate duty, never overwrites the rescheduled one
    const orig = await send(db, { shifts: [sh("a@x.in", A8.startIso, A8.endIso)] });
    const newId = orig.r.body.assignments?.[0]?.id;
    t("old 08:00 slot uploaded again → new duty with a different id (no collision)", orig.r.status === 200 && !!newId && newId !== A8ID && doc(db, A8ID).startIso === moved.startIso && doc(db, newId).startIso === A8.startIso, JSON.stringify(orig.r.body));
  }
  // ── transfer keeps identity; previous doctor told ──
  {
    const db = makeDb(seed());
    const { pv, r } = await send(db, { shifts: [{ ...A8, doctorEmail: "b@x.in", assignmentId: A8ID }] });
    t("transfer previews as a transfer a → b", pv.body.transfers.length === 1 && pv.body.transfers[0].from === "a@x.in" && pv.body.transfers[0].to === "b@x.in");
    const d = doc(db, A8ID);
    t("transfer keeps the same id, now B's (uid stamped)", r.status === 200 && d.doctorEmail === "b@x.in" && d.doctorUid === "B" && d.previousDoctorEmail === "a@x.in");
    const note = Object.values(db.store).find((x: any) => x?.cancelReason === "transferred") as any;
    t("history note for the first doctor (cancelled, 'transferred') so A's ErMate tells them", !!note && note.doctorEmail === "a@x.in" && note.doctorUid === "A" && note.status === "cancelled" && note.assignmentId === A8ID && note.transferredTo === "b@x.in");
    t("…its id is the documented note id", note?.id === transferNoteId(A8ID, "a@x.in", deps.now()));
    const board = computeDutyBoard({ teamId: T, now: Date.parse(IST("2026-12-04T10:00:00")), members: [{ uid: "A", name: "A", email: "a@x.in" }, { uid: "B", name: "B", email: "b@x.in" }],
      duties: Object.values(db.store).filter((x: any) => x?.teamId === T && x?.startIso) as any, sessions: {} });
    t("duty board follows the transfer (A off, B scheduled, not checked in)", board.rows.find(x => x.uid === "A")!.status === "off" && board.rows.find(x => x.uid === "B")!.status === "awaiting");
  }
  // ── explicit cancellation ──
  {
    const db = makeDb(seed());
    const { pv, r } = await send(db, { shifts: [], cancelIds: [A8ID] });
    t("explicit cancel previews exactly that duty", pv.status === 200 && pv.body.toCancel.length === 1 && pv.body.toCancel[0].id === A8ID && pv.body.toCancel[0].explicit === true);
    t("explicit cancel: cancelled (kept for history), reason recorded, others untouched", r.status === 200 && doc(db, A8ID).status === "cancelled" && doc(db, A8ID).cancelReason === "cancelled_by_admin" && doc(db, dutyId(T, "c@x.in", C5.startIso)).status === "active");
    const unknown = await runRotaPreview(db, "ADM", admin(db), { shifts: [], cancelIds: ["abcdef0123456789"] }, deps);
    t("cancelling an unknown / already-cancelled duty → refused", unknown.status === 400 && unknown.body.code === "ROTA_CONFLICT");
    const bad = await runRotaPreview(db, "ADM", admin(db), { shifts: [], cancelIds: ["../x"] }, deps);
    t("malformed cancel id → refused", bad.status === 400);
    const db2 = makeDb(seed());
    const both = await runRotaPreview(db2, "ADM", admin(db2), { shifts: [{ ...A8, endIso: IST("2026-12-04T13:00:00"), assignmentId: A8ID }], cancelIds: [A8ID] }, deps);
    t("same duty edited AND cancelled → refused", both.status === 400 && /both edited and cancelled/.test(both.body.conflicts.join(" ")));
  }
  // ── conflicting duplicates are rejected, exact duplicates collapse ──
  {
    const db = makeDb(seed());
    const dup = await runRotaPreview(db, "ADM", admin(db), { shifts: [wire(C5), wire({ ...C5, endIso: IST("2026-12-05T16:00:00") })] }, deps);
    t("same doctor + start with different end → refused, not silently first-wins", dup.status === 400 && dup.body.code === "ROTA_CONFLICT" && /two different duties/.test(dup.body.conflicts[0]));
    const same = await runRotaPreview(db, "ADM", admin(db), { shifts: [wire(C5), wire(C5), wire(C5)] }, deps);
    t("exact duplicate rows → one duty", same.status === 200 && same.body.counts.unchanged === 1);
    const twice = await runRotaPreview(db, "ADM", admin(db), { shifts: [{ ...A8, endIso: IST("2026-12-04T13:00:00"), assignmentId: A8ID }, { ...A8, startIso: IST("2026-12-04T07:00:00"), endIso: IST("2026-12-04T12:00:00"), assignmentId: A8ID }] }, deps);
    t("same duty id edited twice → refused", twice.status === 400 && /edited twice/.test(twice.body.conflicts.join(" ")));
    db.store[`rota_shifts/${A8ID}`].status = "cancelled";
    const gone = await runRotaPreview(db, "ADM", admin(db), { shifts: [{ ...A8, assignmentId: A8ID }] }, deps);
    t("editing a duty that was cancelled meanwhile → refused (reload)", gone.status === 400 && /no longer exists/.test(gone.body.conflicts.join(" ")));
  }
  // ── overlaps ──
  {
    const db = makeDb(seed());
    const over = await runRotaPreview(db, "ADM", admin(db), { shifts: [sh("a@x.in", IST("2026-12-04T12:00:00"), IST("2026-12-04T18:00:00"))] }, deps);
    t("new duty overlapping an existing one → refused", over.status === 400 && /overlapping/.test(over.body.conflicts.join(" ")));
    const back = await runRotaPreview(db, "ADM", admin(db), { shifts: [sh("a@x.in", IST("2026-12-04T14:00:00"), IST("2026-12-04T20:00:00"))] }, deps);
    t("back-to-back duty (starts when the other ends) → allowed", back.status === 200);
    const inFile = await runRotaPreview(db, "ADM", admin(db), { shifts: [sh("b@x.in", IST("2026-12-06T08:00:00"), IST("2026-12-06T20:00:00")), sh("b@x.in", IST("2026-12-06T18:00:00"), IST("2026-12-07T08:00:00"), "Night")] }, deps);
    t("two overlapping rows in one file → refused", inFile.status === 400);
    const ok = await runRotaPreview(db, "ADM", admin(db), { shifts: [sh("a@x.in", IST("2026-12-04T12:00:00"), IST("2026-12-04T18:00:00"))], cancelIds: [A8ID] }, deps);
    t("overlap is fine when the old duty is cancelled in the same send", ok.status === 200);
    const other = await runRotaPreview(db, "ADM", admin(db), { shifts: [sh("b@x.in", A8.startIso, A8.endIso)] }, deps);
    t("different doctors on the same shift are not an overlap", other.status === 200);
  }
  // ── concurrent admins / token binding ──
  {
    const db = makeDb({ ...seed(), ...member("ADM2", "adm2@x.in", { isTeamAdmin: true }) });
    const body1 = { shifts: [sh("b@x.in", IST("2026-12-06T08:00:00"), IST("2026-12-06T14:00:00"))] };
    const pv1 = await runRotaPreview(db, "ADM", admin(db), body1, deps);
    const second = await send(db, { shifts: [{ ...A8, endIso: IST("2026-12-04T13:00:00"), assignmentId: A8ID }] }, "ADM2");
    t("second admin's send goes through", second.r.status === 200);
    const late = await runRotaPublish(db, "ADM", admin(db), { ...body1, expectedRevision: pv1.body.revision }, deps);
    t("first admin's older preview is refused after the second admin sent (409)", late.status === 409);
    const pv3 = await runRotaPreview(db, "ADM", admin(db), body1, deps);
    const stolen = await runRotaPublish(db, "ADM2", admin(db, "ADM2"), { ...body1, expectedRevision: pv3.body.revision }, deps);
    t("token bound to the sending account (another admin cannot reuse it)", stolen.status === 409);
    // recipient account changed: b@x.in now belongs to a different uid
    const pv4 = await runRotaPreview(db, "ADM", admin(db), body1, deps);
    db.store["team_members/B"].status = "inactive";
    db.store["team_members/B2"] = { hospitalId: T, teamId: T, email: "b@x.in", status: "active", membershipVerified: true };
    const swapped = await runRotaPublish(db, "ADM", admin(db), { ...body1, expectedRevision: pv4.body.revision }, deps);
    t("token bound to the resolved recipient account (email now another uid → refused)", swapped.status === 409);
    t("token differs by team and by cancel list", previewToken([], [A8], null, { teamId: "t1" }) !== previewToken([], [A8], null, { teamId: "t2" }) && previewToken([], [], null, { cancelIds: ["a1"] }) !== previewToken([], [], null, { cancelIds: [] }));
  }
  // ── overnight and month boundary ──
  {
    const db = makeDb(seed());
    const nye = sh("a@x.in", IST("2026-12-31T20:00:00"), IST("2027-01-01T08:00:00"), "Night");
    const { r } = await send(db, { shifts: [nye] });
    t("night duty across the year/month end is saved once", r.status === 200 && doc(db, r.body.assignments[0].id).endIso === nye.endIso);
    const rr = await send(db, { shifts: [nye], replace: true, range: { from: "2026-12-31", to: "2026-12-31" } });
    t("replace 31 Dec keeps the night duty (it belongs to its start date)", rr.r.status === 200 && rr.r.body.assignments[0].change === "unchanged");
    const jan = await send(db, { shifts: [sh("c@x.in", IST("2027-01-01T08:00:00"), IST("2027-01-01T14:00:00"))], replace: true, range: { from: "2027-01-01", to: "2027-01-01" } });
    t("replacing 1 Jan does not cancel the 31 Dec night duty", jan.r.status === 200 && doc(db, r.body.assignments[0].id).status === "active");
    const nt = dutyTimes("2026-12-31", "20:00", "08:00")!;
    t("planner: 20:00–08:00 on 31 Dec ends 1 Jan 08:00 IST", nt.startIso === nye.startIso && nt.endIso === nye.endIso);
    t("planner: night duty listed on its start date", rowsForDate(mergeDraft([{ id: "x", ...nye }], emptyDraft()), "2026-12-31").length === 1 && rowsForDate(mergeDraft([{ id: "x", ...nye }], emptyDraft()), "2027-01-01").length === 0);
  }
  // ── planner helpers ──
  {
    t("week view starts Monday", viewDates("week", "2026-12-03")[0] === "2026-11-30" && viewDates("week", "2026-12-03").length === 7);
    t("month view = calendar month (Feb 2027 has 28 days)", viewDates("month", "2027-02-14").length === 28 && viewDates("month", "2026-12-09").length === 31);
    t("next month from December → January next year", shiftAnchor("month", "2026-12-15", 1) === "2027-01-01" && shiftAnchor("month", "2027-01-15", -1) === "2026-12-01");
    t("same-day duty does not roll over", dutyTimes("2026-12-04", "08:00", "14:00")!.endIso === IST("2026-12-04T14:00:00"));
    t("bad times refused", dutyTimes("2026-12-04", "8am", "14:00") === null);
    const ex = [{ id: "d1", ...A8 }, { id: "d2", ...C5 }];
    const draft = { adds: [{ tempId: "t1", ...sh("a@x.in", IST("2026-12-04T12:00:00"), IST("2026-12-04T18:00:00")) }], edits: { d2: { ...C5, doctorEmail: "b@x.in" } }, cancels: [] as string[] };
    const rows = mergeDraft(ex, draft);
    t("merge shows new + edited rows", rows.some(r => r.kind === "new") && rows.find(r => r.id === "d2")!.kind === "edited" && rows.find(r => r.id === "d2")!.original!.doctorEmail === "c@x.in");
    t("planner flags the overlap before sending", findOverlaps(rows).has("t1") && findOverlaps(rows).has("d1"));
    t("cancelling the old duty clears the overlap", findOverlaps(mergeDraft(ex, { ...draft, cancels: ["d1"] })).size === 0);
    const out = draftToSend({ ...draft, cancels: ["d1"] });
    t("draft → send: edits carry assignmentId, adds do not, cancels listed", out.shifts.some(s => s.assignmentId === "d2") && out.shifts.some(s => !s.assignmentId) && out.cancelIds[0] === "d1");
    t("draft size counts every change", draftSize({ ...draft, cancels: ["d1"] }) === 3);
    t("istDate in IST", istDate(IST("2026-12-04T23:30:00")) === "2026-12-04");
  }
  // ── plan is pure and backward compatible ──
  {
    const p = planRotaPublish(T, [A8], [{ id: A8ID, teamId: T, status: "active", ...A8 }], null);
    t("old records (formula id) still match by doctor + start", p.upserts[0].id === A8ID && p.counts.unchanged === 1 && p.conflicts.length === 0);
  }
}

// ── wiring ──
const planner = readFileSync("src/components/RotaPlanner.tsx", "utf8");
t("planner sends through the SAME preview + publish engine as uploads", /previewRota\(/.test(planner) && /publishRota\(/.test(planner) && /expectedRevision: review\.preview\.revision/.test(planner));
t("planner: no separate scheduling collection", !/collection\(|firestore/.test(planner));
t("planner: Review & send blocked while overlaps exist", /disabled=\{overlaps\.size > 0\}/.test(planner));
t("planner: left the team → clears duties and draft", /status === 403\) \{ setDuties\(\[\]\); setLoadedAt\(0\); setDraft\(emptyDraft\(\)\)/.test(planner));
t("planner: stale data labelled", /Loaded \{Math\.round/.test(planner));
const boardUi = readFileSync("src/components/DutyBoard.tsx", "utf8");
t("duty board: left the team → clears the old board", /status === 403\) \{ setData\(null\)/.test(boardUi));
const routes = readFileSync("server/routes/team.routes.ts", "utf8");
const dutiesRoute = routes.slice(routes.indexOf('router.get("/rota/duties"'), routes.indexOf('router.get("/rota/my-shifts"'));
t("/rota/duties: active verified member of THIS team only", /membershipVerified === true \? memberTeamId\(me\)/.test(dutiesRoute) && /where\("teamId", "==", teamId\)/.test(dutiesRoute));
t("/rota/duties: overnight / month-edge duties included by overlap, cancelled hidden", /Date\.parse\(String\(d\.endIso\)\) > startMs && Date\.parse\(String\(d\.startIso\)\) < endMs/.test(dutiesRoute) && /status !== "cancelled"/.test(dutiesRoute));
const svc = readFileSync("server/services/rotaPublish.ts", "utf8") + readFileSync("server/services/dutyBoard.ts", "utf8") + planner + readFileSync("src/lib/rotaPlanner.ts", "utf8");
t("no clinical duty session / handover / case writes from rota code", !/activeDutySession"\)\.set|startDutySession|endDutySession|handover|clinical_cases|cases\//i.test(svc.replace(/activeDutySession[^\n]*\/\/ only what/g, "")));
const tb = readFileSync("src/components/TeamRosterBoard.tsx", "utf8");
t("Rota tab shows the planner (edit only for Team Admin / Rota Manager)", /<RotaPlanner[\s\S]{0,400}canEdit=\{canEditShifts\}/.test(tb));

main().then(() => { console.log(`${passed} passed, ${failed} failed`); if (failed) process.exit(1); }).catch((e) => { console.error(e); process.exit(1); });