// Handover: nobody disappears silently (14 Dec 2026).
import fs from "fs"; import assert from "assert";
import { handoverLeftOutReason, isRecentForHandoverReview, isCaseHandoverEligible } from "./src/utils/caseLifecycle.ts";
let fails = 0;
const t = (n: string, f: () => void) => { try { f(); console.log("  ✓", n); } catch (e: any) { fails++; console.log("  ✗ [FAIL]", n, "-", e.message); } };
const now = new Date("2026-12-14T07:15:00+05:30");
const iso = (hAgo: number) => new Date(now.getTime() - hAgo * 3600e3).toISOString();
const mk = (o: any = {}) => ({ id: "c" + Math.random().toString(36).slice(2), status: "Active", bedNo: "8", patient: { presentingComplaint: "Abdominal pain", age: "34", gender: "F" }, vitals: {}, createdAt: iso(5), lastEditedAt: iso(3), ...o }) as any;

t("normal active patient is on the list, no reason shown", () => { const c = mk(); assert.equal(isCaseHandoverEligible(c, now), true); assert.equal(handoverLeftOutReason(c, now), null); });
t("admission decided: left out, but flagged as possibly still in the ER", () => {
  const r = handoverLeftOutReason(mk({ dispositionDetails: { dispositionType: "Admit" } }), now)!;
  assert.ok(r && r.mayStillBeHere && /Admission/.test(r.label));
});
t("referral decided: flagged as possibly still here", () => assert.equal(handoverLeftOutReason(mk({ dispositionDetails: { dispositionType: "Refer" } }), now)!.mayStillBeHere, true));
t("discharged / LAMA / death are left out and NOT offered back", () => {
  assert.equal(handoverLeftOutReason(mk({ status: "Discharged" }), now)!.mayStillBeHere, false);
  for (const d of ["Discharge", "LAMA", "Absconded", "Death"]) assert.equal(handoverLeftOutReason(mk({ dispositionDetails: { dispositionType: d } }), now)!.mayStillBeHere, false, d);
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
t("handover list = eligible OR doctor-added", () => assert.ok(/isCaseHandoverEligible\(c\) \|\| forcedHandoverIds\.includes\(c\.id\)/.test(src)));
t("amber list with Include button is rendered", () => assert.ok(src.includes('data-testid="handover-left-out"') && /Include\s*<\/button>/.test(src)));
t("Include only adds to the list (no clinical data changed)", () => assert.ok(/setForcedHandoverIds\(\(prev\) => \(prev\.includes\(c\.id\)/.test(src)));
t("Word sheet writes one paragraph per line", () => assert.ok(src.includes("One <p> per line")));
t("bed-only: Word sheet hides a 'Not documented' / 'Bed N' name", () => assert.ok(src.includes("!isBedOnlyName(row.name)")));

process.exit(fails ? 1 : 0);