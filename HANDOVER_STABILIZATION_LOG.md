# ErMate — Handover Stabilization Log (original audit register)
**Date:** 16 December 2026 · **Owner:** Dr Neeraj Akkarachittoor
**Starting commit:** `860ee2d1ff764a6300f08a9c806ccdc2996ea5aa`
**Release decision: HOLD — Handover is not closed.**

This replaces the renumbered register. Original R01–R25 identifiers and H4-01–H4-11 are retained. The current change is limited to the audit register, R21 local cache/scope, R25 log/receipt/procedure mapping, deterministic IST test setup, and additive tests. No production deployment, patient writes, rules changes or unrelated app edits.

Evidence terminology: **PASS (tested scope)** = an actual executed helper/formatter regression passed; not blanket UI or clinical verification. **PARTIAL** = tested improvement with remaining defect or integration gate. **OPEN** = known reproduced failure or unimplemented safety gate. **SOURCE ONLY** denotes executed static assertions/inspection, not a real UI/Firestore action. **NOT RUN** is not evidence of correctness. Run both suites below — a green stabilization suite alone is insufficient.

Aliases (each names an actual file): S = `verify_handover_stabilization_r01_r25.ts`; G = `verify_handover_residuals.ts`; A = `verify_handover_audit_step1.ts`; I = `verify_handover_integrity.ts`; U = `verify_handover_unification.ts`; F = `verify_handover_fail_closed.ts`; L = `verify_handover_left_out.ts`; B = `verify_handover_book_print.ts`. Line numbers refer to this change, not old commits.

## Original R01–R25 (unchanged numbering)
| ID / original finding | Status | Implementation file:line | Proving test / current outcome |
|---|---|---|---|
| R01 Investigation results | PARTIAL | `src/utils/handoverModel.ts:181`; `src/utils/handoverCanonical.ts:514` | S:139 A2 structured events PASS; G:62 distinct event IDs FAIL (H4-06). |
| R02 Serial results/de-dup | PARTIAL | `src/utils/handoverModel.ts:120,181` | A:14–21 comparators, serial and qualifiers PASS; G:62 same-time distinct flag/ID FAIL. |
| R03 Time vs result | PASS (tested scope) | `src/utils/handoverAssessment.ts:64`; `src/utils/handoverModel.ts:33` | S:128,865 A2/B.5 unavailable, scan ordinal and sent-at-clock cases PASS with actual result positives. |
| R04 Vitals | PARTIAL | `src/utils/handoverModel.ts:1145`; `src/utils/handoverCanonical.ts:800` | S:164,186,895,923 latest/untimed/IST PASS; G:43–58 context, O2, target, date and Quick Paste FAIL. |
| R05 Medication status | PARTIAL | `src/utils/handoverModel.ts:800` | S:210 seven-state positives PASS; G:32–40 separate dose, route and units FAIL. |
| R06 Quick Paste done | PARTIAL | `src/utils/handoverModel.ts:702`; `src/utils/handoverCanonical.ts:800` | S:264 A5 completion evidence PASS; G:83 missing pending raw task FAIL. |
| R07 ABCDE mapping | PARTIAL | `src/utils/handoverModel.ts:540,1352`; `src/utils/handoverCanonical.ts:514` | A:66 and S:314 mapping PASS; G:66 separate narrative alongside diagnosis FAIL. |
| R08 Normal-vs-abnormal conflict | PASS (tested scope) | `src/utils/handoverModel.ts:540` | A:76 and S:314 explicitly conflicting airway/breathing PASS. |
| R09 SAMPLE/age/consultant | PARTIAL | `src/utils/handoverModel.ts:471`; `src/utils/handoverCanonical.ts:212,514` | S:314 A6 passes ages, SAMPLE and separate clinicians; G:29 allergy change FAIL; H4-07 full renderer parity not run. |
| R10 PDF | PARTIAL | `src/components/HandoverView.tsx:2385`; `server.ts:2869–2899` | S:658,744 payload/source-order assertions PASS (SOURCE ONLY for API); G:66 narrative FAIL in text; actual authenticated PDF API NOT RUN. |
| R11 Quick Paste Word | PASS (limited tested scope) | `src/components/HandoverView.tsx:1934`; `src/utils/handoverPrintHtml.ts:392` | S:496 separate sources PASS; U:189,195 unified HTML and source wiring PASS. Actual Word download NOT RUN. |
| R12 Word/print/booklet parity | PARTIAL | `src/components/HandoverView.tsx:1700,2680`; `src/utils/handoverPrintHtml.ts:392`; `src/utils/handoverBooklet.ts:202` | S:658 formatter/source assertions PASS; B passes 43 printed assertions; G:25,66 stale/narrative FAIL; actual rendered artifacts NOT RUN. |
| R13 Print cleaner | PARTIAL | `src/utils/handoverPrintHtml.ts:80`; `src/utils/handoverModel.ts:1145` | A:82; S:196 same value different time PASS; G:53 missing observation dates FAIL. |
| R14 Stale sheet | PARTIAL | `src/utils/handoverSnapshot.ts:200,287,471,540` | S:429,496 stale indicator, tombstones, date PASS; G:25,29,72 stale export/allergy/concurrency FAIL. |
| R15 Physical presence | PASS (tested scope) | `src/utils/caseLifecycle.ts:148,184,234`; `src/utils/handoverSnapshot.ts:287` | S:429 departed exclusion PASS; L helper/markup tests PASS; real board transition NOT RUN. |
| R16 Empty-case archive | PASS (tested content predicate) | `src/utils/caseLifecycle.ts:105,254` | A:87 structured lactate only PASS; S:396 adjuncts/blank content PASS; actual archive flow NOT RUN. |
| R17 Stale AI suggestions | PARTIAL | `src/utils/handoverSnapshot.ts:507`; `src/components/HandoverView.tsx:1767` | S:570,643 basic suggestion/sequence tests PASS; G:77,80 stale source/version FAIL. |
| R18 AI evidence | PASS (tested scope) | `src/utils/handoverModel.ts:655` | A:92 and S:570 wrong-time/postposed negation/uncertainty cases PASS; not all possible clinical statements verified. |
| R19 AI input | PASS (tested helper scope) | `server/handoverAiInput.ts:36` | A:99, S:570 full scrubbed input payload helper PASS; provider call NOT RUN. |
| R20 Bystander | PASS (tested scope) | `src/utils/handoverCanonical.ts:309,514,800`; `src/utils/handoverAssessment.ts:171` | A:112, S:264 multiple counselling lines PASS. |
| R21 localStorage PHI | PARTIAL — targeted changes implemented | `src/components/HandoverView.tsx:438–475,638,985,1083`; `src/utils/handoverSnapshot.ts:471,540,671,695,726,757` | S:946,979 helper tests PASS; S:986 mount and cache wiring PASS (SOURCE ONLY); G:20 foreign versioned merge/hydrate PASS. Actual multi-account Firestore/browser NOT RUN; legacy root Firestore shape/parent props need integration proof. |
| R22 Post-print cleanup | PARTIAL | `src/components/HandoverView.tsx:1334,2385,2680–2686`; `src/utils/handoverSnapshot.ts:816` | S:744 PDF response/source order and S:762 subset helper/source wiring PASS. Browser print cancellation/receipt and changed-draft handling NOT RUN. |
| R23 Readiness indicators | PASS (tested scope) | `src/utils/handoverAssessment.ts:813`; `src/utils/caseLifecycle.ts:254` | A:118 and S:396,895 labels and empty readiness predicates PASS; no actual UI claim. |
| R24 Copy/WhatsApp | PARTIAL | `src/components/HandoverView.tsx:2376,2478,2519`; `src/utils/whatsappShare.ts:45–82`; `src/utils/handoverModel.ts:1352` | S:658 / U helper output and source checks PASS; G:66,86 distinct narrative/disposition FAIL. Real clipboard/WhatsApp not sent. |
| R25 Procedure details + handover log | PARTIAL — targeted changes implemented | `src/utils/handoverModel.ts:346–404`; `src/utils/handoverLog.ts:35,48,64,86,91`; `src/utils/handoverLogPersistence.ts:21,43,57,72`; `src/components/HandoverView.tsx:1712,1748` | S:1003 actual nested procedure/infusion/Plain Text fixtures PASS; S:1020 UUID, ISO input, snapshot and exact recipient receipt helper PASS; S:1054 persistence wiring PASS (SOURCE ONLY). Real server timestamps, transactional receipt and authorization NOT RUN. |

## Residual release blockers (same H4 IDs)
| ID | Status | Implementation file:line | Proving test / outcome |
|---|---|---|---|
| H4-01 Cross-scope local cache and snapshots | PARTIAL improved | `src/utils/handoverSnapshot.ts:471,540,671–795`; `src/components/HandoverView.tsx:438–475,638,985,1083` | S:946,979,986 and G:20 PASS at helper/source level. Legacy root Firestore data, permission/network/session transitions and two accounts NOT RUN. |
| H4-02 Destructive cleanup after print/download | PARTIAL unchanged | `src/components/HandoverView.tsx:1334,2385,2680–2686` | S:744,762 PASS helper/source; print initiation is not confirmation, cancelled/changed-version cleanup NOT RUN. |
| H4-03 Stale clinical export/allergies | OPEN | `src/utils/handoverSnapshot.ts:65–80,200,287` | G:25,29 FAIL — old HR exported despite stale flag, allergy-only change not flagged. R25 log blocks flagged stale rows but this does not fix export or missed allergy changes. |
| H4-04 Medication event identity/route/unit | OPEN | `src/utils/handoverModel.ts:800` | G:32,37,40 FAIL — separate dose, PO/IV, mg/mcg matching. |
| H4-05 Observation context and Quick Paste | PARTIAL unchanged | `src/utils/handoverModel.ts:1145`; `src/utils/handoverCanonical.ts:800` | S:895,923 PASS; G:43,46,50,53,58 FAIL — unrelated clock, borrowed O2, target, multi-day labels, stale card. |
| H4-06 Investigation identity/flags | OPEN | `src/utils/handoverModel.ts:181` | G:62 FAIL two distinct event IDs with different flags collapse. |
| H4-07 Narrative/export metadata | OPEN | `src/utils/handoverModel.ts:1352`; `server.ts:2869–2899`; `src/components/HandoverView.tsx:2385` | G:66 FAIL narrative lost; PDF metadata/source inspection only, artifact parity NOT RUN. |
| H4-08 Concurrency/historical restore | PARTIAL unchanged | `src/utils/handoverSnapshot.ts:471,540`; `src/components/HandoverView.tsx:1083` | G:69 PASS saved date; G:72 FAIL same-base concurrent deletion lost. Actual concurrent devices NOT RUN. |
| H4-09 Stale AI version/source | OPEN | `src/utils/handoverSnapshot.ts:507` | G:77,80 FAIL. |
| H4-10 WhatsApp/pending tasks | OPEN | `src/utils/whatsappShare.ts:45–82`; `src/utils/handoverCanonical.ts:800` | G:83,86 FAIL pending omission and disposition omission. |
| H4-11 Exact recipient/version acknowledgment | PARTIAL improved | `src/utils/handoverLog.ts:64–108`; `src/utils/handoverLogPersistence.ts:21–87`; `src/components/HandoverView.tsx:1712,1748`; `firestore.rules:834–849` (unchanged) | S:1020 helper tests PASS; S:1054 SOURCE ONLY. Firestore rules still permit same-hospital updates; cannot assert server-enforced immutable receipt/recipient authorization. Emulator and two account tests NOT RUN. |

## R21 implementation and migration boundary
- On Handover component mount remove legacy unscoped Handover keys, including direct discharge and scribe chat; never adopt their unknown-owner data.
- UID is exact authenticated Firebase UID (no email fallback); trusted canonical team membership yields stable workspace, no cache/profile inference when membership initially unresolved. Component remount key is exact UID/workspace, preventing old state effects from persisting into a new scope. Permission/unauthenticated error does not restore snapshot local cache.
- Six key families include registry/Quick Paste snapshot, refined rows and meta, Quick Paste list, direct discharge and chat. Case-sensitive cache envelope v2 rejects old ambiguous v1 case-folded envelope; v1 scoped caches are not migrated or read. Legacy unscoped drafts are intentionally removed; v1 scoped drafts are inaccessible and cleared on logout. No database records are removed. Firestore-backed Quick Paste prop roster is not mirrored into the browser cache by the ordinary sync effect.
- Versioned snapshot hydrate/merge now reject foreign UID/workspace. Root legacy Firestore hydration still exists for backward compatibility; auth/emulator transition coverage is required. No claim that browser storage is encryption or an authorization boundary.

## R25 implementation and boundary
- Explicit Log Reviewed Handover requires initialized reviewed Registry snapshot, exact active rows, no flagged stale or departed rows, designated active verified team member looked up by registered email. Log and receipt use cryptographic UUIDs, snapshot ID/version, reviewed-patient IDs, SHA-256 of the captured reviewed rows and shift metadata, sender/receiver UID/name/email, pending/acknowledged state, confirmed server-time ISO strings.
- ISO timestamp comes from a nonce-bound committed Firestore `serverTimestamp()` in the sender's owner-only sheet, read back from server. The log and acknowledgment also store native commit-time `createdAt` / `acknowledgedAt` server timestamps. ISO clock sample is immediately before the write, not the exact transaction commit instant. Success only after persistence promise completes. Transaction reads membership/receipt and validates recipient/version/digest before updating. No client clock fallback for explicit handover or acknowledgment. A pending receipt has no acknowledged time. Historical/automatic scratchpad records remain unbound; they cannot be signed off as version-bound receipts. No new full patient content duplicated into the log beyond summary plus IDs/digest.
- Actual procedure schema stores date, time, performer and complication status/details in `metadata`; prior flat-only mapper missed them. Nested and flat shapes preserved, plus infusion start/stop and documented status including unknown/ordered status (not marked given). Source tests cover canonical row and text; full artifact tests not run.
- Existing `firestore.rules` and shared `src/types.ts` are outside the authorized file scope. The typed handover-specific extension remains compatible with legacy App readers. Client-side transaction checks are not a security rules boundary, so H4-11 remains PARTIAL. No claim that alternate same-hospital client writes cannot tamper with a log. Exact reviewed snapshot digest is stored; historical immutable full sheet content is not added, and receiving clinician must still actually see the handover.

## Executed tests (isolated pinned-source workspace)
Native Node v24 TypeScript stripping with local resolver for extensionless imports; no existing test assertions removed or relaxed. Invoking environment set to UTC; S and G themselves set `process.env.TZ = "Asia/Kolkata"` and pass their deterministic timezone assertions. New residual suite asserts desired behavior and intentionally exits nonzero while defects remain.

| Suite | Actual result |
|---|---|
| verify_handover_audit_step1.ts | PASS 17/17 |
| verify_handover_fail_closed.ts | PASS 34/34 |
| verify_handover_integrity.ts | PASS 36/36 |
| verify_handover_left_out.ts | PASS 14/14 |
| verify_handover_unification.ts | PASS 19/19 |
| verify_handover_assessment.ts | PASS 16 checks |
| verify_handover_book_print.ts | PASS 43 assertions, exit 0 |
| verify_handover_refinement.ts | PASS 8/8 |
| verify_handover_stabilization_r01_r25.ts | PASS 27/27 (21 original + six additive; UTC caller) |
| verify_handover_acceptance.ts | BLOCKED at module import: missing @anthropic-ai/sdk |
| verify_handover_print_audit.ts | BLOCKED at module import: missing @anthropic-ai/sdk |
| verify_handover_residuals.ts | **FAIL: 2 passed, 17 failed** (known open release gates; see H4 rows) |

Original five suites 120/120. Nine of eleven preexisting suites passed, two dependency-blocked; new residual suite executed and failed intentionally. No assertion in the existing suite was inverted to hide a defect.

## NOT RUN (must not be marked Verified)
- Firebase emulator: actual write/read permissions, clock transform resolution, query/index adequacy and versioned transaction receipt.
- Two-account test / two hospital-workspaces: auth transitions, exact receiving clinician sign-off, unauthorized same-hospital client writes and cross-hospital denial.
- Concurrent devices / tabs: conflict prevention, cached drafts and membership/snapshot transitions, server clock nonce contention.
- Real browser: component mount and account/workspace remount, PDF success/failure, print cancellation, Word/booklet, signoff and clipboard; source assertions above are not browser results.
- Physical print and actual booklet/printer behavior; real generated PDF/Word artifact parity.
- Full dependency installation, application typecheck, Vite production build, actual provider route execution, production smoke tests.
- Live clinical use or patient data; no deployment.

**Next release gate:** implement remaining H4 residuals; run all suites including the deliberately failing clinical gates, real authenticated/emulator integration and clinician-reviewed artifacts. Do not call Handover closed based on the passed subset. Do not deploy.
