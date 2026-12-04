/**
 * verify_team_notifications.ts — EXECUTED tests for saved team notifications + reminder settings
 * (Rota Part 2B · in-app, 3 Dec 2026).   npx tsx verify_team_notifications.ts
 */
import { readFileSync } from "fs";
import { dutyId, runRotaPreview, runRotaPublish, type PublishShift } from "./server/services/rotaPublish";
import { buildRotaEvents, approvalEvent, saveEvents, cleanPrefs, eventId, joinRequestEvents } from "./server/services/teamNotify";
import { itemsToPopUp, refreshInboxWith, getInboxState, patchInbox, resetInbox, DEFAULT_PREFS, type InboxItem } from "./src/lib/teamInboxStore";
import { pingDue } from "./src/lib/rotasync";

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
      doc: (id: string) => ({ path: `${c}/${id}`, set: async (d: any, o?: any) => applySet(`${c}/${id}`, d, o),
        collection: (sub: string) => ({ doc: (sid: string) => ({ path: `${c}/${id}/${sub}/${sid}` }) }) }),
      where: (f: string, op: string, v: any) => query(c, [[f, v]]),
    }),
    batch: () => { const ops: Array<() => void> = []; return { set: (r: any, d: any, o?: any) => ops.push(() => applySet(r.path, d, o)), commit: async () => ops.forEach(w => w()) }; },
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
const A8ID = dutyId(T, "a@x.in", A8.startIso);
async function sendAndNotify(db: any, body: any) {
  const pv = await runRotaPreview(db, "ADM", admin(db), body, deps);
  if (pv.status !== 200) throw new Error(JSON.stringify(pv.body));
  const r: any = await runRotaPublish(db, "ADM", admin(db), { ...body, expectedRevision: pv.body.revision }, deps);
  const events = buildRotaEvents({ plan: r.plan, teamId: T, teamName: "City ER", publishedAt: r.publishedAt, existing: r.existing, uidOf: (e: string) => r.roster.get(e) || "" });
  return { r, events };
}
const ev = (events: any[], uid: string) => events.filter(e => e.uid === uid);

async function main() {
  // ── what each doctor is told ──
  {
    const db = makeDb(seed());
    const { events } = await sendAndNotify(db, { shifts: [sh("b@x.in", IST("2026-12-06T08:00:00"), IST("2026-12-06T14:00:00"))] });
    t("new duty → 'New duty' for that doctor only", events.length === 1 && events[0].uid === "B" && events[0].title === "New duty" && /Morning on/.test(events[0].message));
    t("notification opens Team", events[0].link === "team");
  }
  {
    const db = makeDb(seed());
    const moved = { ...A8, startIso: IST("2026-12-04T10:00:00"), endIso: IST("2026-12-04T16:00:00"), assignmentId: A8ID };
    const { events } = await sendAndNotify(db, { shifts: [moved] });
    t("rescheduled duty → 'Your duty has changed' with old and new time", events.length === 1 && events[0].title === "Your duty has changed" && /moved from .*8:00.* to .*10:00/i.test(events[0].message), events[0]?.message);
    t("changes are 'warning' (stand out)", events[0].severity === "warning");
  }
  {
    const db = makeDb(seed());
    const { events } = await sendAndNotify(db, { shifts: [{ ...A8, doctorEmail: "b@x.in", assignmentId: A8ID }] });
    t("transfer → new doctor told 'given to you'", ev(events, "B")[0]?.title === "A duty was given to you");
    t("transfer → previous doctor told it moved", ev(events, "A")[0]?.title === "Duty moved to another doctor");
  }
  {
    const db = makeDb(seed());
    const { events } = await sendAndNotify(db, { shifts: [], cancelIds: [A8ID] });
    t("cancelled duty → 'Duty cancelled'", events.length === 1 && events[0].uid === "A" && events[0].title === "Duty cancelled");
  }
  {
    const db = makeDb(seed());
    const { events } = await sendAndNotify(db, { shifts: [
      sh("b@x.in", IST("2026-12-06T08:00:00"), IST("2026-12-06T14:00:00")), sh("b@x.in", IST("2026-12-07T08:00:00"), IST("2026-12-07T14:00:00")),
      sh("b@x.in", IST("2026-12-08T20:00:00"), IST("2026-12-09T08:00:00"), "Night")] });
    t("monthly rota → ONE summary per doctor, not one per duty", events.length === 1 && /your rota is updated/.test(events[0].title) && /3 new/.test(events[0].message));
  }
  {
    const db = makeDb(seed());
    const { events } = await sendAndNotify(db, { shifts: [{ doctorEmail: C5.doctorEmail, shiftType: C5.shiftType, startIso: C5.startIso, endIso: C5.endIso }] });
    t("unchanged duty → nobody notified", events.length === 0);
  }
  // ── no duplicates ──
  {
    const db = makeDb(seed());
    const { r, events } = await sendAndNotify(db, { shifts: [sh("b@x.in", IST("2026-12-06T08:00:00"), IST("2026-12-06T14:00:00"))] });
    const again = buildRotaEvents({ plan: r.plan, teamId: T, teamName: "City ER", publishedAt: r.publishedAt, existing: r.existing, uidOf: (e: string) => r.roster.get(e) || "" });
    t("same send rebuilt → same event id (retry-safe)", again[0].id === events[0].id);
    await saveEvents(db, events);
    const path = `user_notifications/B/items/${events[0].id}`;
    t("saved under the doctor's own account", !!db.store[path]);
    db.store[path].readAt = "2026-12-03T11:00:00.000Z";
    await saveEvents(db, again);
    const n = Object.keys(db.store).filter(k => k.startsWith("user_notifications/B/items/")).length;
    t("saving again → still ONE notification, and it stays read", n === 1 && db.store[path].readAt === "2026-12-03T11:00:00.000Z");
    const other = buildRotaEvents({ plan: r.plan, teamId: T, teamName: "City ER", publishedAt: "2026-12-04T00:00:00.000Z", existing: r.existing, uidOf: (e: string) => r.roster.get(e) || "" });
    t("a later send of a change → a new event", other[0].id !== events[0].id);
    const noUid = buildRotaEvents({ plan: r.plan, teamId: T, teamName: "X", publishedAt: r.publishedAt, existing: [], uidOf: () => "" });
    t("doctor without an account → no event (never to the wrong person)", noUid.length === 0);
  }
  {
    const a = approvalEvent("U1", T, "City ER", "2026-12-03T10:00:12.000Z"), b = approvalEvent("U1", T, "City ER", "2026-12-03T10:00:50.000Z");
    t("approval: double-click in the same minute → same event", a.id === b.id && a.title === "You're in the team" && a.kind === "team");
    t("event ids differ per account", eventId("A", "x") !== eventId("B", "x"));
  }
  // ── join requests (4 Dec 2026) ──
  {
    const evs = joinRequestEvents(["ADM", "HOD", "ADM", "U9"], T, "City ER", { uid: "U9", name: "Dr Anu", role: "senior resident" }, "2026-12-04T06:50:10.000Z");
    t("join request → one notification per admin, not to the applicant, no duplicates", evs.length === 2 && evs.every(e => e.uid !== "U9") && new Set(evs.map(e => e.id)).size === 2);
    t("join request text names the doctor and says where to approve", evs[0].title === "New join request" && /Dr Anu \(Senior Resident\) wants to join City ER/.test(evs[0].message) && /Team → Members/.test(evs[0].message) && evs[0].link === "team");
    const again = joinRequestEvents(["ADM"], T, "City ER", { uid: "U9", name: "Dr Anu", role: "" }, "2026-12-04T06:50:55.000Z");
    t("double tap in the same minute → same event", again[0].id === evs.find(e => e.uid === "ADM")!.id);
  }
  // ── settings ──
  t("settings: 15 / 30 / 60 kept, anything else → 30", cleanPrefs({ reminderLeadMin: 15 }).reminderLeadMin === 15 && cleanPrefs({ reminderLeadMin: 60 }).reminderLeadMin === 60 && cleanPrefs({ reminderLeadMin: 45 }).reminderLeadMin === 30 && cleanPrefs({}).reminderLeadMin === 30);
  t("settings: kinds on by default, can be turned off", cleanPrefs({}).rota && cleanPrefs({ rota: false }).rota === false && cleanPrefs({ reminders: false }).reminders === false);
  const start = Date.parse(IST("2026-12-04T08:00:00"));
  t("1-hour setting reminds at 55 min before; 30-min setting does not", pingDue(start, start - 55 * 60000, 60) && !pingDue(start, start - 55 * 60000, 30));
  t("15-min setting waits until 15 min before", !pingDue(start, start - 20 * 60000, 15) && pingDue(start, start - 14 * 60000, 15));
  // ── pop-ups ──
  {
    const now = Date.parse("2026-12-03T12:00:00.000Z");
    const it = (id: string, extra: Partial<InboxItem> = {}): InboxItem => ({ id, kind: "rota", title: "t", message: "m", link: "team", severity: "info", createdAt: "2026-12-03T11:00:00.000Z", read: false, ...extra });
    const items = [it("1"), it("2", { read: true }), it("3", { kind: "team" }), it("4", { createdAt: "2026-12-01T11:00:00.000Z" }), it("5"), it("6"), it("7")];
    t("first run on a device → no backlog pop-ups", itemsToPopUp(items, DEFAULT_PREFS, new Set(), now, true).length === 0);
    const pop = itemsToPopUp(items, DEFAULT_PREFS, new Set(["5"]), now, false);
    t("pop-ups: unread, not shown before, recent, at most 3", pop.map(i => i.id).join() === "1,3,6", pop.map(i => i.id).join());
    t("kind turned off → no pop-up for it", !itemsToPopUp(items, { ...DEFAULT_PREFS, team: false }, new Set(), now, false).some(i => i.kind === "team"));
  }
  // ── shared store per account ──
  {
    resetInbox();
    await refreshInboxWith("A", async () => ({ items: [{ id: "x", kind: "rota", title: "t", message: "m", link: "team", severity: "info", createdAt: "2026-12-03T11:00:00.000Z", read: false }], unread: 1, prefs: { ...DEFAULT_PREFS, reminderLeadMin: 60 } }));
    t("store keeps the doctor's list and setting", getInboxState("A").items.length === 1 && getInboxState("A").prefs.reminderLeadMin === 60);
    t("another account sees nothing of A's", getInboxState("B").items.length === 0 && getInboxState("B").prefs.reminderLeadMin === 30);
    let release: () => void = () => {};
    const slow = refreshInboxWith("A", () => new Promise(res => { release = () => res({ items: [{ id: "late" } as any], unread: 1, prefs: DEFAULT_PREFS }); }));
    await refreshInboxWith("B", async () => ({ items: [], unread: 0, prefs: DEFAULT_PREFS }));
    release(); await slow;
    t("account switch: late answer for the previous account is dropped", getInboxState("B").items.length === 0 && getInboxState("A").items.length === 0);
    patchInbox("B", s => ({ ...s, unread: 5 }));
    t("local update only touches the current account", getInboxState("B").unread === 5);
  }
}

// ── wiring ──
const routes = readFileSync("server/routes/team.routes.ts", "utf8");
const inbox = routes.slice(routes.indexOf('router.get("/notifications"'), routes.indexOf('router.post("/create-team"'));
t("inbox reads only the signed-in doctor's own list", /collection\("user_notifications"\)\.doc\(uid\)/.test(inbox) && !/req\.body\?\.uid|req\.query\.uid/.test(inbox));
t("mark-read only touches existing notifications", /snaps\.filter\(\(x\) => x\.exists\)/.test(inbox));
t("settings cleaned on the server", /cleanPrefs\(req\.body\)/.test(inbox));
t("publish saves notifications after the rota is saved (never blocks it)", /buildRotaEvents\([\s\S]{0,400}saveEvents\(db, events\)/.test(routes) && /Rota notifications failed \(rota itself was saved\)/.test(routes));
t("approval notifies the approved doctor", /approvalEvent\(String\(memberId\)/.test(routes));
t("join via invite link AND via team search notify the admins", (routes.match(/notifyAdminsOfJoinRequest\(/g) || []).length >= 3);
t("join alert goes only to active verified Team Admins / HOD", /isActiveStatus\(m\.status\) && m\.membershipVerified === true && isTeamAdmin\(m\)/.test(routes));
const hook = readFileSync("src/hooks/userotashiftalerts.ts", "utf8");
t("reminders use the doctor's own setting and can be turned off", /if \(!prefs\.reminders\) return;/.test(hook) && /pingDue\(start, now, lead\)/.test(hook));
t("no generic 'rota updated' pop-up any more (specific notifications instead)", !/Your rota is updated/.test(hook));
const app = readFileSync("src/App.tsx", "utf8");
t("App runs the team notification hook", /useTeamNotifications\(!!auth\.currentUser && !!profile, triggerNotification\)/.test(app));
const notifHook = readFileSync("src/hooks/useTeamNotifications.ts", "utf8");
t("pop-ups open Team and are remembered per account", /"team", `team-notif:\$\{i\.id\}`/.test(notifHook) && /ermate_team_notif_shown:\$\{uid\}/.test(notifHook));
const tn = readFileSync("server/services/teamNotify.ts", "utf8");
t("no AI used to write notifications", !/gemini|openai|generateContent|anthropic/i.test(tn));
const card = readFileSync("src/components/TeamNotifications.tsx", "utf8");
t("card is honest: pop-ups only while ErMate is open", /work while ErMate is open/.test(card));

main().then(() => { console.log(`${passed} passed, ${failed} failed`); if (failed) process.exit(1); }).catch((e) => { console.error(e); process.exit(1); });