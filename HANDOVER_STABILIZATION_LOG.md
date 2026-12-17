# ErMate — Handover Stabilization Log (original audit register)
**Date:** 16 December 2026 · **Owner:** Dr Neeraj Akkarachittoor
**Current baseline:** `df590e93a4e7f5073c353d43aa06fd3e0a9c13fd` + cherry-pick `6aafc043105f3a027b1b70a8cd7b2e1abe44d49f` (cherry-pick commit `37f416ec44bcddc494931d47e7e817e75dbbeaa9`)
**Release decision: HOLD — Handover is not closed (Firebase emulator, two-account isolation, multi-device concurrency, browser print cancellation, physical printing, and actual export artifact verification remain NOT RUN).**

This preserves the original R01–R25 identifiers and H4-01–H4-11 numbering verbatim. Current work cherry-picks commit `6aafc04` (`handover-stale-export-whatsapp-2d8a1af`) cleanly onto `df590e9` with zero conflicts, preserves all documentation and unrelated modules, does not touch `firestore.rules` or `src/types.ts`, and executes without weakening tests or deploying.

Evidence terminology: **PASS (tested scope)** = an actual executed helper/formatter regression passed; not blanket UI or clinical verification. **PARTIAL** = tested improvement with remaining integration, artifact, or security-rules gate. **SOURCE ONLY** denotes executed static assertions/inspection, not a real UI/Firestore action. **NOT RUN** is not evidence of correctness.

Aliases (each names an actual file): S = `verify_handover_stabilization_r01_r25.ts`; G = `verify_handover_residuals.ts`; A = `verify_handover_audit_step1.ts`; I = `verify_handover_integrity.ts`; U = `verify_handover_unification.ts`; F = `verify_handover_fail_closed.ts`; L = `verify_handover_left_out.ts`; B = `verify_handover_book_print.ts`; SE = `verify_handover_stale_export.ts`.

## Original R01–R25 (unchanged numbering)
| ID / original finding | Status | Implementation file | Proving test / current outcome |
|---|---|---|---|
| R01 Investigation results | PASS (tested scope) | `src/utils/handoverModel.ts`; `src/utils/handoverCanonical.ts` | S:139 A2 structured events PASS; G:62 distinct event IDs & flags PASS (H4-06). |
| R02 Serial results/de-dup | PASS (tested scope) | `src/utils/handoverModel.ts` | A:14–21 comparators, serial and qualifiers PASS; G:62 same-time distinct flag/ID PASS. |
| R03 Time vs result | PASS (tested scope) | `src/utils/handoverAssessment.ts`; `src/utils/handoverModel.ts` | S:128,865 A2/B.5 unavailable, scan ordinal and sent-at-clock cases PASS with actual result positives. |
| R04 Vitals | PARTIAL | `src/utils/handoverModel.ts`; `src/utils/handoverCanonical.ts` | S:164,186,895,923 and G:43–58 (clause clock, expired O2, target vitals, cross-midnight dates, Quick Paste newer vitals) PASS; browser UI render NOT RUN. |
| R05 Medication status | PASS (tested scope) | `src/utils/handoverModel.ts` | S:210 seven-state positives and G:32–40 (separate doses, route mismatch, mg/mcg unit mismatch) PASS. |
| R06 Quick Paste done | PASS (tested scope) | `src/utils/handoverModel.ts`; `src/utils/handoverCanonical.ts` | S:264 A5 completion evidence and G:83 (Quick Paste documented pending task) PASS. |
| R07 ABCDE mapping | PASS (tested scope) | `src/utils/handoverModel.ts`; `src/utils/handoverCanonical.ts` | A:66, S:314 mapping and G:66 (distinct clinical narrative alongside diagnosis) PASS. |
| R08 Normal-vs-abnormal conflict | PASS (tested scope) | `src/utils/handoverModel.ts` | A:76 and S:314 explicitly conflicting airway/breathing PASS. |
| R09 SAMPLE/age/consultant | PARTIAL | `src/utils/handoverModel.ts`; `src/utils/handoverSnapshot.ts`; `src/utils/handoverCanonical.ts` | S:314 A6, G:29 (allergy-only change flagged) PASS; full PDF/Word browser artifact parity NOT RUN. |
| R10 PDF | PARTIAL | `src/components/HandoverView.tsx`; `server.ts` | S:658,744 and SE source wiring PASS (`from`/`to`/`time`, `arrivalVitals`, distinct narrative, vector warning + exact `STALE_HANDOVER_WARNING` body); actual authenticated PDF API download & rendered artifact NOT RUN. |
| R11 Quick Paste Word | PASS (limited tested scope) | `src/components/HandoverView.tsx`; `src/utils/handoverPrintHtml.ts` | S:496 separate sources, U:189,195, and SE Word stale warning PASS. Actual Word download NOT RUN. |
| R12 Word/print/booklet parity | PARTIAL | `src/components/HandoverView.tsx`; `src/utils/handoverPrintHtml.ts`; `src/utils/handoverBooklet.ts` | S:658, B (43 printed assertions), G:25,66, and SE stale-export warning + confirmation parity PASS; actual rendered artifacts NOT RUN. |
| R13 Print cleaner | PASS (tested scope) | `src/utils/handoverPrintHtml.ts`; `src/utils/handoverModel.ts` | A:82, S:196 same value different time and G:53 multi-day cross-midnight observation dates PASS. |
| R14 Stale sheet | PARTIAL | `src/utils/handoverSnapshot.ts`; `src/components/HandoverView.tsx` | S:429,496, G:25,29,72, and SE PASS (stale patients retained with `⚠ Record updated after this sheet was reviewed — verify`, bed-specific refresh/export confirmation dialog, empty-export prompt, tombstone merge protection); concurrent multi-device sync NOT RUN. |
| R15 Physical presence | PASS (tested scope) | `src/utils/caseLifecycle.ts`; `src/utils/handoverSnapshot.ts` | S:429 departed exclusion, SE departed exclusion, and L helper/markup tests PASS; real board transition NOT RUN. |
| R16 Empty-case archive | PASS (tested content predicate) | `src/utils/caseLifecycle.ts` | A:87 structured lactate only and S:396 adjuncts/blank content PASS; actual archive flow NOT RUN. |
| R17 Stale AI suggestions | PARTIAL | `src/utils/handoverSnapshot.ts`; `src/components/HandoverView.tsx` | S:570,643 and G:77,80 (snapshotVersion + sourceCaseRevisions + staleRowIds rejection) PASS; live UI batch interaction NOT RUN. |
| R18 AI evidence | PASS (tested scope) | `src/utils/handoverModel.ts` | A:92 and S:570 wrong-time/postposed negation/uncertainty cases PASS; not all possible clinical statements verified. |
| R19 AI input | PASS (tested helper scope) | `server/handoverAiInput.ts` | A:99, S:570 full scrubbed input payload helper PASS; provider call NOT RUN. |
| R20 Bystander | PASS (tested scope) | `src/utils/handoverCanonical.ts`; `src/utils/handoverAssessment.ts` | A:112, S:264 multiple counselling lines PASS. |
| R21 localStorage PHI | PARTIAL | `src/components/HandoverView.tsx`; `src/utils/handoverSnapshot.ts` | S:946,979 helper tests, S:986 mount/cache wiring (SOURCE ONLY), and G:20 foreign versioned merge/hydrate PASS. Actual multi-account Firestore/browser NOT RUN. |
| R22 Post-print cleanup | PARTIAL | `src/components/HandoverView.tsx`; `src/utils/handoverSnapshot.ts` | S:744 PDF response/source order and S:762 subset helper/source wiring PASS. Browser print cancellation/receipt and changed-draft handling NOT RUN. |
| R23 Readiness indicators | PASS (tested scope) | `src/utils/handoverAssessment.ts`; `src/utils/caseLifecycle.ts` | A:118 and S:396,895 labels and empty readiness predicates PASS; no actual UI claim. |
| R24 Copy/WhatsApp | PARTIAL | `src/components/HandoverView.tsx`; `src/utils/whatsappShare.ts`; `src/utils/handoverModel.ts` | S:658, U, G:66,86, SE, and `verify_whatsapp_share.ts` PASS (shared `Given:` + comma default restored; ER Handover uses `givenDoneLabel: true` for `Given/Done: `; stale `reviewWarning` printed); real clipboard/WhatsApp send NOT RUN. |
| R25 Procedure details + handover log | PARTIAL | `src/utils/handoverModel.ts`; `src/utils/handoverLog.ts`; `src/utils/handoverLogPersistence.ts`; `src/components/HandoverView.tsx` | S:1003 procedure/infusion/Plain Text, S:1020 UUID/ISO/digest/receipt helper, S:1054 persistence wiring (SOURCE ONLY), and SE versioned stale-warning logging PASS. Real server timestamps, transactional receipt and Firestore rules authorization NOT RUN. |

## Residual release blockers (same H4 IDs)
| ID | Status | Implementation file | Proving test / outcome |
|---|---|---|---|
| H4-01 Cross-scope local cache and snapshots | PARTIAL | `src/utils/handoverSnapshot.ts`; `src/components/HandoverView.tsx` | S:946,979,986 and G:20 PASS at helper/source level. Legacy root Firestore data, permission/network/session transitions and two-account browser execution NOT RUN. |
| H4-02 Destructive cleanup after print/download | PARTIAL (unchanged) | `src/components/HandoverView.tsx` | S:744,762 PASS helper/source; print initiation is not physical print confirmation, browser print cancellation and changed-version cleanup NOT RUN. |
| H4-03 Stale clinical export/allergies | PARTIAL (helper/source PASS; UI/artifacts NOT RUN) | `src/utils/handoverSnapshot.ts`; `src/components/HandoverView.tsx`; `src/utils/handoverLog.ts`; `src/utils/handoverPrintHtml.ts`; `src/utils/handoverModel.ts`; `src/utils/whatsappShare.ts`; `server.ts` | Stale-export policy updated: all eligible reviewed rows remain in PDF, Word, Print, Booklet, Copy, WhatsApp, and Log Handover outputs with `STALE_HANDOVER_WARNING` (`⚠ Record updated after this sheet was reviewed — verify`) without mutating reviewed snapshot data; `requestHandoverExport` dialog lists affected beds and offers `Refresh these patients now` or `Export with warning marks`, and empty exports alert/display `No patients to export...`; `TRACKED_DIFF_FIELDS` tracks allergies and all displayed clinical fields. G:25,29 and SE (3 patients, all 3 retained, 1 marked stale) PASS. Live UI & export artifact verification NOT RUN. |
| H4-04 Medication event identity/route/unit | PASS (tested scope) | `src/utils/handoverModel.ts` | `classifyMedications` normalizes mass/volume dose units (`mg`/`mcg`/`g`), compares administration routes (`IV` vs `PO`), and scopes sibling conflicts by `(drugKey, doseKey, routeKey)`. G:32,37,40 PASS. |
| H4-05 Observation context and Quick Paste | PARTIAL (helper/formatter PASS; UI NOT RUN) | `src/utils/handoverModel.ts`; `src/utils/handoverCanonical.ts` | Comma-split non-vital/logistic clocks, target/goal vital phrase stripping, non-inheritance of prior `o2Delivery`, cross-midnight `DD/MM` labels, and `rawNotes` epoch comparison against old Quick Paste card vitals all implemented. S:895,923 and G:43,46,50,53,58 PASS. |
| H4-06 Investigation identity/flags | PASS (tested scope) | `src/utils/handoverModel.ts` | `buildCanonicalInvestigations` `dedupKey` preserves explicit record ID, `flag`, `isAbnormal`, and `referenceRange`. G:62 PASS. |
| H4-07 Narrative/export metadata | PARTIAL (helper PASS; PDF API/Word artifact NOT RUN) | `src/utils/handoverModel.ts`; `server.ts`; `src/components/HandoverView.tsx` | `formatHandoverPlainText` and `/api/handover/pdf` preserve distinct `ASSESSMENT`/`ADDENDUM` narrative alongside structured diagnosis/labs; `/api/handover/pdf` receives and renders `from`/`to`/`time` and `arrivalVitals`. G:66 PASS. Live authenticated PDF download & artifact parity NOT RUN. |
| H4-08 Concurrency/historical restore | PARTIAL (helper PASS; multi-device NOT RUN) | `src/utils/handoverSnapshot.ts`; `src/components/HandoverView.tsx` | `hydrateSnapshotFromFirestoreDoc` preserves historical `shiftMeta.date`; `mergeRemoteSnapshot` tracks `removedRowVersions`/`restoredRowVersions` so same-base concurrent deletions cannot resurrect removed rows. G:69,72 PASS. Concurrent devices NOT RUN. |
| H4-09 Stale AI version/source | PARTIAL (helper/source PASS; live UI NOT RUN) | `src/utils/handoverSnapshot.ts`; `src/components/HandoverView.tsx` | `canApplyAiSuggestionToSnapshot` enforces `snapshotVersion`, `sourceCaseRevisions`, and non-stale row checks; `refineSheetWithErMate` checks version on response and `handleAcceptAiSuggestion` advances batch `snapshotVersion`. G:77,80 PASS. |
| H4-10 WhatsApp/pending tasks | PARTIAL (helper PASS; live send NOT RUN) | `src/utils/whatsappShare.ts`; `src/utils/handoverCanonical.ts`; `src/components/HandoverView.tsx` | `buildCanonicalQuickPasteRow` retains pending labs, `facts.plan`, and pending raw lines in `planToBeDone`; shared `formatHandoverWhatsApp` restores default `Given:` + comma separator with ER-only `givenDoneLabel: true` (`Given/Done:`) and emits `To do:` + `Plan:` separately; `HandoverView` includes distinct `progressNotes`. G:83,86, SE, and `verify_whatsapp_share.ts` PASS. Live clipboard/WhatsApp NOT RUN. |
| H4-11 Exact recipient/version acknowledgment | PARTIAL (unchanged) | `src/utils/handoverLog.ts`; `src/utils/handoverLogPersistence.ts`; `src/components/HandoverView.tsx`; `firestore.rules` (unchanged) | S:1020 helper tests and S:1054 SOURCE ONLY wiring PASS; SE versioned stale-warning logging PASS. `firestore.rules` was intentionally not modified (outside Handover scope); emulator and two-account same-hospital tamper tests NOT RUN. |

## R21 & R25 boundaries (preserved)
- Mount scrub clears legacy unscoped Handover keys; UID- & workspace-scoped v2 envelopes fail closed on mismatch/error; `hydrateSnapshotFromFirestoreDoc` preserves `shiftMeta.date` and rejects foreign owners/workspaces.
- Explicit Log Reviewed Handover uses UUIDs, SHA-256 snapshot digest, and server-clock nonce (`handoverLog.ts` / `handoverLogPersistence.ts`), now carrying `STALE_HANDOVER_WARNING` in `rows` and `patientsText` whenever unrefreshed stale patients are explicitly exported. `firestore.rules` remains out of Handover scope, so same-hospital client tamper protection (H4-11) stays PARTIAL until rules + emulator verification run.

## Executed verification (after cherry-pick of `6aafc04` onto `df590e9`, `TZ=Asia/Kolkata`)
| Suite / Check | Actual result |
|---|---|
| `verify_handover_acceptance.ts` | PASS 26/26 (exit 0) |
| `verify_handover_assessment.ts` | PASS 16/16 (exit 0) |
| `verify_handover_audit_step1.ts` | PASS 17/17 (exit 0) |
| `verify_handover_book_print.ts` | PASS (43 assertions, exit 0) |
| `verify_handover_fail_closed.ts` | PASS 34/34 (exit 0) |
| `verify_handover_integrity.ts` | PASS 36/36 (exit 0) |
| `verify_handover_left_out.ts` | PASS (exit 0) |
| `verify_handover_print_audit.ts` | PASS 26/26 (exit 0) |
| `verify_handover_refinement.ts` | PASS 8/8 (exit 0) |
| `verify_handover_residuals.ts` | **PASS 19/19 (exit 0)** |
| `verify_handover_stabilization_r01_r25.ts` | **PASS 27/27 (exit 0)** |
| `verify_handover_stale_export.ts` | **PASS (exit 0 — 3 patients retained, 1 marked stale across registry & quickpaste; WhatsApp default/ER opt-in; source wiring)** |
| `verify_handover_unification.ts` | **PASS 19/19 (exit 0)** |
| `verify_whatsapp_share.ts` (unchanged) | **ALL PASS (exit 0)** |
| `npx tsc --noEmit -p .` | PASS (exit 0) |
| `npx vite build` | PASS (exit 0, built in 25.12s) |

## NOT RUN (must not be marked Verified)
- Firebase emulator: actual Firestore write/read permissions, `serverTimestamp()` resolution, query/index coverage, and versioned receipt transactions (H4-11).
- Two-account / two-hospital-workspace live testing: auth transitions, exact receiving clinician sign-off, unauthorized same-hospital client tamper prevention, and cross-hospital denial (H4-01, H4-11).
- Multi-device concurrency / browser tabs: multi-client edit/deletion conflict resolution and snapshot sync (H4-08).
- Browser print cancellation and live browser interactive flows: component mount/remount, `/api/handover/pdf` HTTP download + cleanup prompt behavior, browser print cancellation handling (H4-02), confirmation modal interaction, Word/booklet download, AI suggestion batch click-through (H4-09), and clipboard/WhatsApp share.
- Physical printing and actual export artifact verification: generated PDF & Word/print visual inspection (H4-03, H4-07).
- Live clinical use or patient data; **NO production deployment**.

**Next release gate:** Execute Firebase emulator security-rules + two-account isolation (H4-01, H4-11), real browser print/cancellation/PDF download verification (H4-02, H4-07), and multi-device concurrency tests (H4-08) before declaring Handover closed or deploying.
