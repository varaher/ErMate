/**
 * verify_rota_part1.ts — EXECUTED tests for Rota stabilization Part 1 (3 Dec 2026, + ROTA-10..15 corrections).
 *   npx tsx verify_rota_part1.ts
 * Runs the real rota plan, the real preview/publish against an in-memory Firestore, the real shared
 * "my duties" store and the real shift-timing rules; source checks for the screen wiring.
 */
import { readFileSync } from "fs";
import { planRotaPublish, dutyId, istDateKey, checkReplaceRange, rotaRevision, previewToken, runRotaPreview, runRotaPublish, ROTA_MAX_WRITES, type ExistingDuty, type PublishShift } from "./server/services/rotaPublish";
import { refreshMyShiftsWith, getMyShiftsState, resetMyShifts, subscribeMyShifts } from "./src/lib/myShiftsStore";
import { normalizeShiftSlot, validateShiftSlots, toStoredSlot } from "./src/components/ShiftTimingsEditor";

let passed = 0, failed = 0;
const t = (name: string, ok: boolean, extra = "") => { if (ok) passed++; else { failed++; console.log(`FAIL ${name}${extra ? " — " + extra : ""}`); } };

const T = "team1";
const sh = (email: string, startIso: string, endIso: string, shiftType = "Morning"): PublishShift => ({ doctorEmail: email, shiftType, startIso, endIso });
const asExisting = (s: PublishShift, status = "active"): ExistingDuty => ({ id: dutyId(T, s.doctorEmail, s.startIso), teamId: T, status, ...s });

// 4 Dec 08:00–14:00 IST = 02:30–08:30 UTC
const A8 = sh("a@x.in", "2026-12-04T02:30:00.000Z", "2026-12-04T08:30:00.000Z");
const A10 = sh("a@x.in", "2026-12-04T04:30:00.000Z", "2026-12-04T10:30:00.000Z");
const B8 = sh("b@x.in", "2026-12-04T02:30:00.000Z", "2026-12-04T08:30:00.000Z");
const C5 = sh("c@x.in", "2026-12-05T02:30:00.000Z", "2026-12-05T08:30:00.000Z");
const A20 = sh("a@x.in", "2026-12-20T02:30:00.000Z", "2026-12-20T08:30:00.000Z"); // other week
const AL = sh("a@x.in", "2026-12-04T09:30:00.000Z", "2026-12-04T15:30:00.000Z"); // 4 Dec 15:00–21:00 IST (after A8 ends)
/** the dates the file covers — what an admin would pick as the replace range */
const R = (list: PublishShift[]) => { const d = list.map(x => istDateKey(x.startIso)).sort(); return { from: d[0], to: d[d.length - 1] }; };

// ROTA-03
{
  const p = planRotaPublish(T, [A8, C5], [asExisting(A8), asExisting(C5)], R([A8, C5]));
  t("same rota sent again → nothing new, nothing cancelled", p.counts.unchanged === 2 && p.cancels.length === 0 && p.counts.new === 0);
}
{
  const p = planRotaPublish(T, [A10, C5], [asExisting(A8), asExisting(C5)], R([A10, C5]));
  t("8 AM moved to 10 AM → old 8 AM duty cancelled (no double reminder)", p.cancels.some(c => c.id === dutyId(T, A8.doctorEmail, A8.startIso)));
  t("…counted once as moved", p.counts.moved === 1 && p.counts.new === 0 && p.counts.cancelled === 0, JSON.stringify(p.counts));
}
{
  const p = planRotaPublish(T, [B8, C5], [asExisting(A8), asExisting(C5)], R([B8, C5]));
  const old = p.cancels.find(c => c.id === dutyId(T, A8.doctorEmail, A8.startIso));
  t("duty given to another doctor → first doctor's duty cancelled", !!old && old.doctorEmail === "a@x.in");
  t("…both doctors are told", p.affectedEmails.includes("a@x.in") && p.affectedEmails.includes("b@x.in"));
}
{
  const p = planRotaPublish(T, [C5, sh("a@x.in", "2026-12-03T02:30:00.000Z", "2026-12-03T08:30:00.000Z")], [asExisting(A8), asExisting(C5)], { from: "2026-12-03", to: "2026-12-05" });
  t("duty removed from the rota (date inside the range) → cancelled", p.cancels.some(c => c.id === dutyId(T, A8.doctorEmail, A8.startIso) && !c.moved));
}
{
  const p = planRotaPublish(T, [A8, C5], [asExisting(A8), asExisting(C5), asExisting(A20)], R([A8, C5]));
  t("duties on other dates are never touched", !p.cancels.some(c => c.id === dutyId(T, A20.doctorEmail, A20.startIso)));
}
{
  const p = planRotaPublish(T, [A10], [asExisting(A8)], null);
  t("replace off → nothing cancelled", p.cancels.length === 0);
}
{
  const p = planRotaPublish(T, [A8, A8, A8], [], null);
  t("same duty three times in one file → one duty", p.upserts.length === 1 && p.counts.new === 1);
}
{
  const p = planRotaPublish(T, [A8], [asExisting(A8, "cancelled")], null);
  t("a cancelled duty put back → active again (new)", p.upserts[0].isNew === true);
}
{
  const other = { ...asExisting(A8), teamId: "team2" };
  const p = planRotaPublish(T, [C5], [other], R([A8, C5]));
  t("another team's duties are ignored", p.cancels.length === 0);
}
t("IST date: 23:30 IST on 4 Dec is 4 Dec", istDateKey("2026-12-04T18:00:00.000Z") === "2026-12-04");
t("IST date: 00:30 IST on 5 Dec is 5 Dec", istDateKey("2026-12-04T19:00:00.000Z") === "2026-12-05");
{
  // night shift 4 Dec 20:00 → 5 Dec 08:00 belongs to 4 Dec (its start date)
  const N = sh("a@x.in", "2026-12-04T14:30:00.000Z", "2026-12-05T02:30:00.000Z", "Night");
  t("night shift belongs to the date it starts", istDateKey(N.startIso) === "2026-12-04");
  t("…so a 4 Dec replace range accepts it", checkReplaceRange({ from: "2026-12-04", to: "2026-12-04" }, [N]) === "");
}

// ROTA-09 shift timing rules
{
  const n = normalizeShiftSlot({ id: "night", name: "Night", time: "20:00 - 08:00", color: "x" });
  t("'20:00 - 08:00' read as start 20:00, end 08:00, overnight", n.start === "20:00" && n.end === "08:00" && n.overnight === true);
  const off = normalizeShiftSlot({ id: "off", name: "Off Shift", time: "Off Duty" });
  t("'Off Duty' read as an off-duty slot", off.offDuty === true && off.time === "Off Duty");
  t("missing time → cannot save (never defaulted)", validateShiftSlots([{ id: "x", name: "S3", time: "", color: "", start: "", end: "" }]).some(e => /start time/.test(e)));
  t("same start and end → cannot save", validateShiftSlots([{ id: "x", name: "S3", time: "", color: "", start: "08:00", end: "08:00" }]).length > 0);
  t("two shifts with the same name → cannot save", validateShiftSlots([
    { id: "a", name: "Day", time: "", color: "", start: "08:00", end: "14:00" },
    { id: "b", name: "day", time: "", color: "", start: "14:00", end: "20:00" },
  ]).some(e => /Two shifts/.test(e)));
  t("no shifts → cannot save", validateShiftSlots([]).length > 0);
  const stored = toStoredSlot({ id: "d2", name: " D2 ", time: "", color: "c", start: "18:00", end: "08:00" });
  t("stored slot keeps the old 'time' text for older screens", stored.time === "18:00 - 08:00" && stored.overnight === true && stored.name === "D2");
  t("valid set saves", validateShiftSlots([
    { id: "a", name: "Day", time: "", color: "", start: "08:00", end: "18:00" },
    { id: "b", name: "Night", time: "", color: "", start: "18:00", end: "08:00" },
    { id: "off", name: "Off", time: "Off Duty", color: "", offDuty: true },
  ]).length === 0);
}

// Wiring (source checks)
const app = readFileSync("src/App.tsx", "utf8");
const saveFn = app.slice(app.indexOf("const handleUpdateHospitalShifts"), app.indexOf("const handleUpdateErPhysicalBedCapacity"));
t("ROTA-01: Team Admin / Rota Manager may save shift timings", /membership\.isTeamAdmin === true/.test(saveFn) && /membership\.isRotaManager === true/.test(saveFn));
t("ROTA-08: a failed save is passed back to the editor", /throw err instanceof Error \? err/.test(saveFn));
t("ROTA-08: another admin's newer save is not overwritten", /runTransaction\(db,/.test(saveFn) && /Someone else changed the shift timings/.test(saveFn));
t("ROTA-12: overnight / off-duty changes also count as a conflict", /x\?\.overnight === true, x\?\.offDuty === true/.test(saveFn));
const board = readFileSync("src/components/TeamRosterBoard.tsx", "utf8");
t("ROTA-09: unknown shift is never shown as the first shift", !/\|\| activeShifts\[0\]/.test(board) && (board.match(/\|\| UNSET_SHIFT/g) || []).length === 3);
t("ROTA-09: no free-text 'Duty Hours' box left", !/placeholder="e\.g\. 08:00 - 16:00"/.test(board) && !/placeholder="e\.g\. 07:00 - 15:00"/.test(board));
t("ROTA-01: editor permission = Team Admin or Rota Manager", /const canEditShifts = isRotaManager \|\| isUserTeamAdmin;/.test(board));
const editor = readFileSync("src/components/ShiftTimingsEditor.tsx", "utf8");
t("editor uses time pickers", (editor.match(/type="time"/g) || []).length >= 2);
t("editor blocks deleting a shift that doctors are on", /Move them to another shift first/.test(editor));
t("'Saved' shown only after the save succeeds", /await onSave\(rows\.map\(toStoredSlot\), editBaseRef\.current\);[\s\S]{0,120}setDirty\(false\);[\s\S]{0,40}setStatus\(\{ ok: true/.test(editor));
t("ROTA-12: save compares against the timings the edit STARTED from, not the live copy", /editBaseRef = useRef/.test(editor) && !/onSave\(rows\.map\(toStoredSlot\), shifts\)/.test(editor));
t("ROTA-12: base only follows live changes while there are no unsaved edits", /if \(!dirty\) \{ setRows\(base\); editBaseRef\.current = shifts; \}/.test(editor));
t("ROTA-12: conflict keeps the user's edits and offers 'Load their version'", /setConflict\(true\)/.test(editor) && /Load their version/.test(editor));
const hook = readFileSync("src/hooks/userotashiftalerts.ts", "utf8");
// Part 2B: "rota changed" pop-ups moved to useTeamNotifications (saved, specific notifications) — memory still per account.
t("ROTA-06: reminder memory per account", /ermate_rota_pinged:\$\{uid\}/.test(hook) && /ermate_team_notif_shown:\$\{uid\}/.test(readFileSync("src/hooks/useTeamNotifications.ts", "utf8")));
t("ROTA-06/13: no reminders from an old cached rota (12 min)", /STALE_AFTER_MS = 12 \* 60 \* 1000/.test(hook) && /now - st\.loadedAt > STALE_AFTER_MS/.test(hook));
t("ROTA-13: hook reads the shared store", /refreshMyShifts\(uid\)/.test(hook) && /getMyShiftsState\(uid\)/.test(hook) && !/shiftsRef/.test(hook));
const routes = readFileSync("server/routes/team.routes.ts", "utf8");
const my = routes.slice(routes.indexOf('router.get("/rota/my-shifts"'), routes.indexOf('router.post("/create-team"'));
t("ROTA-04: my-shifts uses the current active verified team", /membershipVerified === true \? memberTeamId\(me\)/.test(my) && /teamId \|\| ""\) === myTeamId/.test(my));
t("ROTA-04/03: cancelled duties never remind", /s\.status !== "cancelled"/.test(my));
t("ROTA-15: my-shifts skips duties stamped for another uid", /!s\.doctorUid \|\| s\.doctorUid === uid/.test(my));
t("ROTA-10: separate preview route", /router\.post\("\/rota\/preview"/.test(routes) && /runRotaPreview\(/.test(routes));
const modal = readFileSync("src/components/shared/WorkspaceRotaSyncModal.tsx", "utf8");
t("ErMate rota saved BEFORE Google Calendar", modal.indexOf("publishRota(rowsToSync") < modal.indexOf("syncRotaCalendar(confirmedToken"));
{
  const send = modal.slice(modal.indexOf("const handleConfirmSync"), modal.indexOf("syncRotaCalendar(confirmedToken"));
  const catchBlock = send.slice(send.indexOf("} catch (e: any) {"));
  t("ROTA-14: failed ErMate save → returns before any Calendar invite", /setStep\("done"\);\s*return;\s*\}/.test(catchBlock));
  t("ROTA-10: Send only with a valid preview for the exact rows", /preview\.key !== previewKey\) return/.test(send) && /disabled=\{!canSend\}/.test(modal));
  t("ROTA-15: send carries the preview revision", /expectedRevision: preview\.revision/.test(send));
  t("ROTA-15: 'rota changed' sends the admin back to a fresh check", /ROTA_CHANGED/.test(send) && /setPreviewNonce/.test(send));
  // Part 2C: Calendar now reconciles against the duties the SERVER holds (fetchTeamDuties), for the dates of the
  // server-confirmed assignments — never from local upload rows.
  t("ROTA-18: Calendar uses only server-confirmed duties", /pub\.assignments\.map\(a => istDateKey\(a\.startIso\)\)/.test(modal) && !/for \(const row of rowsToSync\)/.test(modal) && /fetchTeamDuties\(from, to\)/.test(readFileSync("src/services/rotaCalendarSync.ts", "utf8")));
}
t("ROTA-11: replace is OFF by default", /useState\(false\);\s*const \[rangeFrom/.test(modal));
t("ROTA-11: replace needs both dates and lists every duty to cancel", /rota-replace-range/.test(modal) && /rota-cancel-list/.test(modal) && /Yes, cancel these duties/.test(modal));
// 4 Dec 2026: also blocked while grid names are undecided (same rule, wider).
t("ROTA-11: replace is blocked when rows were not matched", /disabled=\{skipped > 0( \|\| undecidedNames\.length > 0)?\}/.test(modal));
t("send screen shows what changes", /rota-change-preview/.test(modal));
const svc = readFileSync("src/services/rotashifts.ts", "utf8");
t("ROTA-10: client preview uses /rota/preview and stops on 404 (no fallback to publish)", /\/api\/team\/rota\/preview/.test(svc) && /status === 404/.test(svc) && !/dryRun/.test(svc));
t("ROTA-11: client never sends replace without a range", /opts\.replace === true && !!opts\.range/.test(svc));
const guides = readFileSync("src/components/TeamGuides.tsx", "utf8");
t("guides: hide choice is per account", /ermate\.guide\.\$\{name\}\.\$\{VERSION\}:\$\{auth\.currentUser\?\.uid/.test(guides));
t("guides: no claim of reminders while the app is closed", !/app is closed|phone is locked/i.test(guides.replace(/cannot ring|while ErMate is open/g, "")));
t("guides: send text matches add/update default", /nothing else is removed/.test(guides) && /tick Replace and choose the dates/.test(guides));
t("ROTA-13: card reads the shared store and refreshes", /subscribeMyShifts\(/.test(guides) && /visibilitychange/.test(guides) && !/fetchMyShifts/.test(guides));


// ───────────── EXECUTED: preview / publish against an in-memory Firestore (ROTA-10/11/15) ─────────────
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
const admin = (db: any) => db.store["team_members/ADM"];
const wire = (x: PublishShift) => ({ doctorEmail: x.doctorEmail, shiftType: x.shiftType, startIso: x.startIso, endIso: x.endIso });
const active = (db: any, s: PublishShift) => db.store[`rota_shifts/${dutyId(T, s.doctorEmail, s.startIso)}`]?.status;

async function behaviour() {
  // ROTA-10: preview never writes
  {
    const db = makeDb(seed());
    const r = await runRotaPreview(db, "ADM", admin(db), { shifts: [wire(A10), wire(C5)], replace: true, range: R([A10, C5]) }, deps);
    t("ROTA-10: preview answers with counts + revision", r.status === 200 && r.body.preview === true && !!r.body.revision && r.body.counts.moved === 1, JSON.stringify(r.body));
    t("ROTA-10: preview wrote NOTHING", db.writes === 0);
    t("ROTA-11: preview lists the exact duty to cancel", r.body.toCancel.length === 1 && r.body.toCancel[0].doctorEmail === "a@x.in");
  }
  // publish needs a revision; dryRun on publish is refused (old clients can never save by "previewing")
  {
    const db = makeDb(seed());
    const a = await runRotaPublish(db, "ADM", admin(db), { shifts: [wire(A10)] }, deps);
    t("ROTA-15: publish without a preview revision → refused, nothing written", a.status === 400 && db.writes === 0);
    const b = await runRotaPublish(db, "ADM", admin(db), { shifts: [wire(A10)], dryRun: true, expectedRevision: "x" }, deps);
    t("ROTA-10: publish with dryRun → refused, nothing written", b.status === 400 && db.writes === 0);
  }
  // ROTA-11: default = add / update only
  {
    const db = makeDb(seed());
    const pv = await runRotaPreview(db, "ADM", admin(db), { shifts: [wire(AL)] }, deps);
    const r = await runRotaPublish(db, "ADM", admin(db), { shifts: [wire(AL)], expectedRevision: pv.body.revision }, deps);
    t("ROTA-11: default send adds the new duty", r.status === 200 && active(db, AL) === "active");
    t("ROTA-11: default send cancels NOTHING (old 8 AM and other dates kept)", active(db, A8) === "active" && active(db, C5) === "active" && active(db, A20) === "active");
    t("ROTA-15: duty stamped with the doctor's uid", db.store[`rota_shifts/${dutyId(T, "a@x.in", AL.startIso)}`].doctorUid === "A");
  }
  // ROTA-11: replace rules
  {
    const db = makeDb(seed());
    const noRange = await runRotaPreview(db, "ADM", admin(db), { shifts: [wire(A10)], replace: true }, deps);
    t("ROTA-11: replace without dates → refused", noRange.status === 400 && /first and last date/.test(noRange.body.error));
    const outside = await runRotaPreview(db, "ADM", admin(db), { shifts: [wire(A10), wire(C5)], replace: true, range: { from: "2026-12-04", to: "2026-12-04" } }, deps);
    t("ROTA-11: replace with a duty outside the dates → refused", outside.status === 400 && /outside the dates/.test(outside.body.error));
    const huge = await runRotaPreview(db, "ADM", admin(db), { shifts: [wire(A10)], replace: true, range: { from: "2026-12-01", to: "2027-03-01" } }, deps);
    t("ROTA-11: replace range too long → refused", huge.status === 400);
    const partial = await runRotaPreview(db, "ADM", admin(db), { shifts: [wire(A10), { doctorEmail: "ghost@x.in", shiftType: "Night", startIso: "2026-12-05T14:30:00.000Z", endIso: "2026-12-06T02:30:00.000Z" }], replace: true, range: R([A10, C5]) }, deps);
    t("ROTA-11: partial upload (unmatched row) cannot replace", partial.status === 400 && partial.body.skipped === 1 && /could not be matched/.test(partial.body.error));
    const addOnly = await runRotaPreview(db, "ADM", admin(db), { shifts: [wire(AL), { doctorEmail: "ghost@x.in", shiftType: "N", startIso: "2026-12-05T14:30:00.000Z", endIso: "2026-12-06T02:30:00.000Z" }] }, deps);
    t("…but the same file can still be ADDED (skipped row reported)", addOnly.status === 200 && addOnly.body.skipped === 1 && addOnly.body.counts.cancelled === 0);
    t("…and all of that wrote nothing", db.writes === 0);

    const pv = await runRotaPreview(db, "ADM", admin(db), { shifts: [wire(A10), wire(C5)], replace: true, range: R([A10, C5]) }, deps);
    const r = await runRotaPublish(db, "ADM", admin(db), { shifts: [wire(A10), wire(C5)], replace: true, range: R([A10, C5]), expectedRevision: pv.body.revision }, deps);
    t("ROTA-11: replace with dates → moved 8 AM duty cancelled (kept for history)", r.status === 200 && active(db, A8) === "cancelled" && active(db, A10) === "active");
    t("ROTA-11: replace never touches dates outside the range", active(db, A20) === "active");
  }
  // ROTA-15: revision conflict (another admin sent in between) → 409, nothing written
  {
    const db = makeDb(seed());
    const pv = await runRotaPreview(db, "ADM", admin(db), { shifts: [wire(AL)] }, deps);
    db.store[`rota_shifts/${dutyId(T, "b@x.in", B8.startIso)}`] = { id: dutyId(T, "b@x.in", B8.startIso), teamId: T, status: "active", publishedAt: "2026-12-03T09:00:00.000Z", ...B8 };
    const before = db.writes;
    const r = await runRotaPublish(db, "ADM", admin(db), { shifts: [wire(AL)], expectedRevision: pv.body.revision }, deps);
    t("ROTA-15: rota changed since preview → 409 ROTA_CHANGED", r.status === 409 && r.body.code === "ROTA_CHANGED");
    t("ROTA-15: …and nothing was written", db.writes === before && active(db, AL) === undefined);
    t("revision changes when a duty is cancelled", rotaRevision([{ id: "x", teamId: T, status: "active" } as any]) !== rotaRevision([{ id: "x", teamId: T, status: "cancelled" } as any]));
  }
  // ROTA-15: verified membership
  {
    const db = makeDb(seed());
    const r = await runRotaPreview(db, "ADM", admin(db), { shifts: [wire(sh("u@x.in", A8.startIso, A8.endIso))] }, deps);
    t("ROTA-15: unverified member cannot receive a duty", r.status === 400 && r.body.skipped === 1);
    const unv = { ...admin(db), membershipVerified: false };
    const r2 = await runRotaPreview(db, "ADM", unv, { shifts: [wire(A10)] }, deps);
    t("ROTA-15: unverified admin cannot send", r2.status === 403);
    const plain = db.store["team_members/A"];
    const r3 = await runRotaPreview(db, "A", plain, { shifts: [wire(A10)] }, deps);
    t("ordinary member cannot send", r3.status === 403);
  }
  // ROTA-15: too many writes in one send → refused, nothing written
  {
    const s0 = seed();
    for (let i = 0; i < ROTA_MAX_WRITES + 5; i++) {
      const start = new Date(Date.parse("2026-12-04T02:30:00.000Z") + (i % 20) * 86400000 + Math.floor(i / 20) * 60000).toISOString();
      Object.assign(s0, duty(sh("b@x.in", start, new Date(Date.parse(start) + 3600000).toISOString())));
    }
    const db = makeDb(s0);
    const range = { from: "2026-12-04", to: "2026-12-24" };
    const pv = await runRotaPreview(db, "ADM", admin(db), { shifts: [wire(A10)], replace: true, range }, deps);
    t("ROTA-15: preview already refuses more than 450 changes", pv.status === 400 && /Too many changes/.test(pv.body.error));
    // a valid token for this exact send (as if previewed elsewhere) still cannot get past the limit
    const existing = Object.entries(db.store).filter(([k]) => k.startsWith("rota_shifts/")).map(([k, v]: any) => ({ id: k.split("/")[1], ...v }));
    const token = previewToken(existing, [A10], range, { teamId: T, uid: "ADM", roster: new Map([["a@x.in", "A"]]), cancelIds: [] });
    const r = await runRotaPublish(db, "ADM", admin(db), { shifts: [wire(A10)], replace: true, range, expectedRevision: token }, deps);
    t("ROTA-15: more than 450 changes in one send → refused, nothing written", r.status === 400 && /Too many changes/.test(r.body.error) && db.writes === 0, JSON.stringify(r.body));
  }

  // ROTA-16: token bound to the exact reviewed send
  {
    const db = makeDb(seed());
    const pv = await runRotaPreview(db, "ADM", admin(db), { shifts: [wire(AL)] }, deps);
    const other = await runRotaPublish(db, "ADM", admin(db), { shifts: [wire(B8)], expectedRevision: pv.body.revision }, deps);
    t("ROTA-16: different rows than previewed → refused, nothing written", other.status === 409 && db.writes === 0);
    const timeEdit = await runRotaPublish(db, "ADM", admin(db), { shifts: [wire({ ...AL, endIso: "2026-12-04T16:30:00.000Z" })], expectedRevision: pv.body.revision }, deps);
    t("ROTA-16: same doctor/start but different end time → refused", timeEdit.status === 409 && db.writes === 0);
    const pvR = await runRotaPreview(db, "ADM", admin(db), { shifts: [wire(A10), wire(C5)], replace: true, range: R([A10, C5]) }, deps);
    const modeSwap = await runRotaPublish(db, "ADM", admin(db), { shifts: [wire(A10), wire(C5)], replace: true, range: { from: "2026-12-03", to: "2026-12-06" }, expectedRevision: pvR.body.revision }, deps);
    t("ROTA-16: different replace dates than previewed → refused", modeSwap.status === 409 && db.writes === 0);
    const addInstead = await runRotaPublish(db, "ADM", admin(db), { shifts: [wire(A10), wire(C5)], expectedRevision: pvR.body.revision }, deps);
    t("ROTA-16: previewed as replace, sent as add → refused", addInstead.status === 409 && db.writes === 0);
    t("ROTA-16: token differs by mode", previewToken([], [A10], null) !== previewToken([], [A10], R([A10])));
    const ok = await runRotaPublish(db, "ADM", admin(db), { shifts: [wire(AL)], expectedRevision: pv.body.revision }, deps);
    t("ROTA-16: exact previewed send goes through", ok.status === 200);
    // ROTA-18: committed assignments come back
    t("ROTA-18: publish returns the committed duties", Array.isArray(ok.body.assignments) && ok.body.assignments.length === 1 && ok.body.assignments[0].doctorEmail === "a@x.in" && ok.body.assignments[0].change === "new");
    const pv2 = await runRotaPreview(db, "ADM", admin(db), { shifts: [wire(AL)] }, deps);
    const again = await runRotaPublish(db, "ADM", admin(db), { shifts: [wire(AL)], expectedRevision: pv2.body.revision }, deps);
    t("ROTA-18: same duty sent again is marked unchanged (no new invite)", again.status === 200 && again.body.assignments[0].change === "unchanged");
  }
  // ROTA-17: authority + membership re-checked INSIDE the transaction
  {
    const db = makeDb(seed());
    const pv = await runRotaPreview(db, "ADM", admin(db), { shifts: [wire(AL)] }, deps);
    const realTx = db.runTransaction;
    db.runTransaction = (fn: any) => { db.store["team_members/ADM"].isTeamAdmin = false; return realTx(fn); }; // demoted after the check
    const r = await runRotaPublish(db, "ADM", { ...admin(db), isTeamAdmin: true }, { shifts: [wire(AL)], expectedRevision: pv.body.revision }, deps);
    t("ROTA-17: admin demoted just before the write → refused, nothing written", r.status === 403 && db.writes === 0, JSON.stringify(r));
  }
  {
    const db = makeDb(seed());
    const pv = await runRotaPreview(db, "ADM", admin(db), { shifts: [wire(AL), wire(C5)] }, deps);
    const realTx = db.runTransaction;
    db.runTransaction = (fn: any) => { db.store["team_members/C"].status = "inactive"; return realTx(fn); }; // C left meanwhile
    const r = await runRotaPublish(db, "ADM", admin(db), { shifts: [wire(AL), wire(C5)], expectedRevision: pv.body.revision }, deps);
    t("ROTA-17: recipient left just before the write → refused (no duty for an ex-member), nothing written", r.status === 409 && db.writes === 0, JSON.stringify(r.body));
  }
  // every cancellation is listed (no 200 cap)
  {
    const s0 = seed();
    for (let i = 0; i < 260; i++) {
      const start = new Date(Date.parse("2026-12-04T02:30:00.000Z") + (i % 20) * 86400000 + Math.floor(i / 20) * 60000).toISOString();
      Object.assign(s0, duty(sh("b@x.in", start, new Date(Date.parse(start) + 3600000).toISOString())));
    }
    const db = makeDb(s0);
    const pv = await runRotaPreview(db, "ADM", admin(db), { shifts: [wire(A10)], replace: true, range: { from: "2026-12-04", to: "2026-12-24" } }, deps);
    t("preview lists EVERY duty to be cancelled (260+, not capped at 200)", pv.status === 200 && pv.body.toCancel.length === pv.body.counts.cancelled + pv.body.counts.moved && pv.body.toCancel.length >= 260, String(pv.body.toCancel?.length));
  }

  // ROTA-13: shared "my duties" store
  {
    resetMyShifts();
    let calls = 0;
    const loader = async () => { calls++; return { shifts: [{ id: "d1", shiftType: "Morning", startIso: A8.startIso, endIso: A8.endIso, teamName: "ER", publishedAt: "p1" }], latestPublishedAt: "p1" }; };
    const seen: string[] = [];
    const off = subscribeMyShifts(st => seen.push(st.uid));
    await Promise.all([refreshMyShiftsWith("A", loader), refreshMyShiftsWith("A", loader)]);
    t("ROTA-13: two readers at once share one load", calls === 1 && getMyShiftsState("A").shifts.length === 1);
    t("ROTA-13: listeners are told", seen.includes("A"));
    await refreshMyShiftsWith("A", async () => ({ shifts: [], latestPublishedAt: "p2" }));
    t("ROTA-13: a cancelled duty disappears for every reader", getMyShiftsState("A").shifts.length === 0);
    t("ROTA-13: another account never sees A's duties", getMyShiftsState("B").shifts.length === 0);
    // account switch while loading: the late answer for A is dropped
    let release: () => void = () => {};
    const slow = refreshMyShiftsWith("A", () => new Promise(res => { release = () => res({ shifts: [{ id: "late", shiftType: "x", startIso: A8.startIso, endIso: A8.endIso, teamName: "", publishedAt: "" }], latestPublishedAt: "p3" }); }));
    await refreshMyShiftsWith("B", async () => ({ shifts: [], latestPublishedAt: "" }));
    release(); await slow;
    t("ROTA-13: answer for the previous account is dropped after a switch", getMyShiftsState("B").shifts.length === 0 && getMyShiftsState("A").shifts.length === 0);
    await refreshMyShiftsWith("B", async () => { throw new Error("offline"); });
    t("ROTA-13: a failed refresh keeps the last list and reports the error", getMyShiftsState("B").error === "offline" && getMyShiftsState("B").loadedAt > 0);
    off();
  }
}

behaviour().then(() => {
  console.log(`${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}).catch((e) => { console.error(e); process.exit(1); });