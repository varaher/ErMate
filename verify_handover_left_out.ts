// Handover: nobody disappears silently (14 Dec 2026).
import fs from "fs"; import assert from "assert";
import { handoverLeftOutReason, isRecentForHandoverReview, isCaseHandoverEligible, isBoardingForHandover, isOnHandoverList } from "./src/utils/caseLifecycle.ts";
let fails = 0;
const t = (n: string, f: () => void) => { try { f(); console.log("  ✓", n); } catch (e: any) { fails++; console.log("  ✗ [FAIL]", n, "-", e.message); } };
const now = new Date("2026-12-14T07:15:00+05:30");
const iso = (hAgo: number) => new Date(now.getTime() - hAgo * 3600e3).toISOString();
const mk = (o: any = {}) => ({ id: "c" + Math.random().toString(36).slice(2), status: "Active", bedNo: "8", patient: { presentingComplaint: "Abdominal pain", age: "34", gender: "F" }, vitals: {}, createdAt: iso(5), lastEditedAt: iso(3), ...o }) as any;

t("normal active patient is on the list, no reason shown", () => { const c = mk(); assert.equal(isCaseHandoverEligible(c, now), true); assert.equal(handoverLeftOutReason(c, now), null); });
t("admission / referral decided, still Active: BOARDING — on the handover by default (15 Dec 2026)", () => {
  for (const d of ["Admit", "Refer"]) {
    const c = mk({ dispositionDetails: { dispositionType: d } });
    assert.equal(isBoardingForHandover(c), true, d);
    assert.equal(isOnHandoverList(c, [], [], now), true, d);
    assert.equal(handoverLeftOutReason(c, now), null, d);
  }
});
t("boarding for more than 36 hours is still on the list (no 36-hour cut-off)", () => {
  const old = new Date(now.getTime() - 72 * 3600 * 1000).toISOString();
  const c = mk({ dispositionDetails: { dispositionType: "Admit" }, createdAt: old, updatedAt: old });
  assert.equal(isOnHandoverList(c, [], [], now), true);
});
t("boarding patient the doctor removed is off the list; one whose status moved on is not boarding", () => {
  const c = mk({ dispositionDetails: { dispositionType: "Admit" } });
  assert.equal(isOnHandoverList(c, [], [c.id], now), false);
  assert.equal(isBoardingForHandover(mk({ status: "Admitted", dispositionDetails: { dispositionType: "Admit" } })), false);
});
t("a patient added by hand who has confirmed physical departure / terminal status drops off again", () => {
  for (const d of ["Discharge", "LAMA", "Death"]) {
    // Disposition decision alone while Active and physically in ER stays on the list
    const stillHere = mk({ dispositionDetails: { dispositionType: d } });
    assert.equal(isOnHandoverList(stillHere, [stillHere.id], [], now), true, d);
    // Confirmed physical departure removes the patient even if manually included
    const departed = mk({ leftErAt: iso(1), dispositionDetails: { dispositionType: d } });
    assert.equal(isOnHandoverList(departed, [departed.id], [], now), false, d);
  }
  const odd = mk({ status: "Observation" });
  assert.equal(isOnHandoverList(odd, [odd.id], [], now), true);
});
t("discharged status or confirmed physical departure are left out and NOT offered back", () => {
  assert.equal(handoverLeftOutReason(mk({ status: "Discharged" }), now)!.mayStillBeHere, false);
  for (const d of ["Discharge", "LAMA", "Absconded", "Death"]) {
    // Active with disposition decision only is still on handover (null reason)
    assert.equal(handoverLeftOutReason(mk({ dispositionDetails: { dispositionType: d } }), now), null, d);
    // Non-active with disposition and confirmed departure is excluded and not offered back
    assert.equal(handoverLeftOutReason(mk({ status: "Observation", hasLeftEr: true, dispositionDetails: { dispositionType: d } }), now)!.mayStillBeHere, false, d);
  }
});
t("odd status (not Active/Triage) is offered back, with the status shown", () => {
  const r = handoverLeftOutReason(mk({ status: "Observation" }), now)!;
  assert.ok(r.mayStillBeHere && /Observation/.test(r.label));
});
t("archived on purpose is never listed", () => assert.equal(handoverLeftOutReason(mk({ archivedAt: iso(1), status: "Active" }), now), null));
t("recent filter: 36 h window", () => {
  assert.equal(isRecentForHandoverReview(mk({ createdAt: iso(60), lastEditedAt: iso(40) }), now), false);
  assert.equal(isRecentForHandoverReview(mk({ createdAt: iso(60), lastEditedAt: iso(10) }), now), true);
});

const src = fs.readFileSync("src/components/HandoverView.tsx", "utf8");
t("handover list uses the shared rule (eligible / boarding / doctor-added, minus removed)", () => assert.ok(/isOnHandoverList\(c, forcedHandoverIds, removedHandoverIds\)/.test(src) && src.includes('data-testid="handover-boarding"')));
t("amber list with Include button is rendered", () => assert.ok(src.includes('data-testid="handover-left-out"') && /Include\s*<\/button>/.test(src)));
t("Include only adds to the list (no clinical data changed)", () => assert.ok(/setForcedHandoverIds\(\(prev\) => \(prev\.includes\(c\.id\)/.test(src)));
import { buildHandoverWordBody } from "./src/utils/handoverPrintHtml.ts";
const wordHtml = buildHandoverWordBody([[{ id: "a", bed: "Bed 7", name: "Bed 7", ageGender: "45M", complaints: "Chest pain\nHOPI: 2 h", assessment: "ASSESSMENT\nline one\nline two" }]], "H", { date: "d", from: "f", to: "t", time: "x" });
t("Word sheet writes one paragraph per line", () => { assert.ok(/<p[^>]*>Chest pain<\/p><p[^>]*>HOPI: 2 h<\/p>/.test(wordHtml)); assert.ok(/<p[^>]*>line one<\/p><p[^>]*>line two<\/p>/.test(wordHtml)); });
t("bed-only: Word sheet hides a 'Not documented' / 'Bed N' name", () => {
  const h = buildHandoverWordBody([[{ bed: "Bed 7", name: "Bed 7" }, { bed: "Bed 8", name: "Unidentified patient" }]], "H", { date: "d", from: "f", to: "t", time: "x" });
  assert.equal((h.match(/Bed 7/g) || []).length, 2 /* patient cell + band label, never a second "name" line */);
  assert.ok(!/Unidentified patient/.test(h));
});

process.exit(fails ? 1 : 0);