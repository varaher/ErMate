// FILE: src/utils/caseLifecycle.ts   (REPLACE WHOLE FILE — copy everything)
/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Case Lifecycle & 24-Hour Incomplete Case Soft Archive Engine
 *
 * Locked invariants:
 * 1. Never hard-delete clinical records: archive is strictly metadata-based (soft archive).
 * 2. Only incomplete / draft / pending cases are eligible for 24h archival. The 24 hours run from
 *    the LAST EDIT (or creation if never edited), so a case being worked on is never archived.
 * 3. Completed / finalized / discharged records are never auto-archived.
 * 4. Archived cases are excluded from active dashboard cards and MATE bed census,
 *    but remain retrievable and viewable in Case Log / history.
 */

import type { ClinicalCase } from "../types.ts";
import { getCasePendingStatus } from "./caseHelper.ts";

export const INCOMPLETE_CASE_ARCHIVE_MS = 24 * 60 * 60 * 1000; // 24 hours in milliseconds

/**
 * Checks whether a case has already been soft-archived.
 */
export function isCaseArchived(c: ClinicalCase): boolean {
  if (!c) return false;
  // All archive markers, old and new (3 Dec 2026): archivedAt, isArchived, legacy status "Archived".
  return Boolean(c.archivedAt && String(c.archivedAt).trim() !== "")
    || (c as any).isArchived === true
    || (c.status as string) === "Archived";
}

/**
 * Resolves the canonical creation timestamp of a case from available date fields.
 */
export function getCaseCreationTimestamp(c: ClinicalCase): Date | null {
  if (!c) return null;

  if (c.createdAt) {
    const d = new Date(c.createdAt);
    if (!isNaN(d.getTime())) return d;
  }

  if (c.savedTime) {
    const d = new Date(c.savedTime);
    if (!isNaN(d.getTime())) return d;
  }

  if (c.currentAssignmentAt) {
    const d = new Date(c.currentAssignmentAt);
    if (!isNaN(d.getTime())) return d;
  }

  if (c.patient?.dateOpened) {
    const d = new Date(c.patient.dateOpened);
    if (!isNaN(d.getTime())) return d;
    const parts = c.patient.dateOpened.split("|");
    if (parts.length > 1) {
      const dPart = new Date(parts[1].trim());
      if (!isNaN(dPart.getTime())) return dPart;
      const dWithYear = new Date(`${parts[1].trim()} ${new Date().getFullYear()}`);
      if (!isNaN(dWithYear.getTime())) return dWithYear;
    }
  }

  return null;
}

export function getCaseLastActivityTimestamp(c: ClinicalCase): Date | null {
  const created = getCaseCreationTimestamp(c);
  const edited = c?.lastEditedAt ? new Date(c.lastEditedAt) : null;
  const editedOk = edited && !isNaN(edited.getTime()) ? edited : null;
  if (created && editedOk) return editedOk.getTime() > created.getTime() ? editedOk : created;
  return editedOk || created;
}

/**
 * Evaluates whether an active/triage case qualifies for 24-hour soft-archive.
 *
 * Eligibility criteria:
 * - Not already archived (idempotent)
 * - Status is NOT "Discharged" (completed/discharged records are never auto-archived)
 * - Discharge summary status is NOT "FINALIZED"
 * - Case is clinically incomplete (getCasePendingStatus(c).isPending === true)
 * - Elapsed age from creation timestamp is >= 24 hours
 */
export function isCaseEligibleFor24hArchive(c: ClinicalCase, now = new Date()): boolean {
  if (!c || !c.id) return false;

  // Rule 1: Idempotency - skip already archived cases
  if (isCaseArchived(c)) return false;

  // Rule 1b (3 Dec 2026): a doctor restored this case from the archive — never auto-archive it again.
  if ((c as any).restoredFromArchiveAt) return false;

  // Rule 2: Never archive formally discharged or finalized records
  if (c.status === "Discharged") return false;
  if (c.dischargeInfo?.summaryStatus === "FINALIZED") return false;

  // Rule 3 (Audit P0-01, 1 Dec 2026): documentation completeness and physical presence are independent.
  // A case with ANY documented clinical content is a real patient — it is NEVER archived by time alone
  // (e.g. a patient boarding in the ER for >24 h awaiting an ICU bed). It leaves the active list only through
  // an explicit disposition (discharge / admit / refer / LAMA / death) or a manual HOD archive.
  // Only empty shells (nothing documented) are eligible for the automatic 24 h soft-archive.
  if (hasAnyClinicalContent(c)) return false;

  // Rule 4: Only incomplete/draft cases are eligible
  const pending = getCasePendingStatus(c);
  if (!pending.isPending) return false;

  // Rule 5: Must be >= 24 hours since the last edit (or creation if never edited)
  // An empty draft (nothing documented) ages from creation, so a stray save cannot keep it alive forever.
  const lastActivity = hasAnyClinicalContent(c) ? getCaseLastActivityTimestamp(c) : (getCaseCreationTimestamp(c) || getCaseLastActivityTimestamp(c));
  if (!lastActivity) return false;
  const ageMs = now.getTime() - lastActivity.getTime();
  return ageMs >= INCOMPLETE_CASE_ARCHIVE_MS;
}

/**
 * A patient who is still in the department: not archived/discharged/transferred and with no disposition set.
 * Single source of truth for "who is on the floor right now" (census, handover, bed occupancy).
 *
 * Residual R1 (1 Dec 2026): a FINALIZED discharge summary is a DOCUMENT state, not a patient movement. A summary
 * can be finalised while the patient is still physically in the ER (awaiting transport, pharmacy, a relative…),
 * so it is NOT a reason on its own to drop the patient from the census, handover or bed occupancy. The patient
 * leaves only through status (Discharged / Transferred / Completed / Archived), archive, or a recorded disposition.
 */
export function isCaseOperationallyActive(c: ClinicalCase): boolean {
  if (!c || !c.id) return false;
  if (c.archivedAt || (c as any).isArchived) return false;
  if (c.status === "Discharged" || (c.status as string) === "Transferred" || (c.status as string) === "Completed" || (c.status as string) === "Archived") return false;
  if (c.status !== "Active" && c.status !== "Triage") return false;
  const dispType = c.dispositionDetails?.dispositionType;
  if (dispType && ["Discharge", "Admit", "Refer", "LAMA", "Absconded", "Death"].includes(dispType)) return false;
  return true;
}

/** Cases that belong on a shift handover: on the floor now and not due to leave the list (24h rule). */
export function isCaseHandoverEligible(c: ClinicalCase, now = new Date()): boolean {
  return isCaseOperationallyActive(c) && !isCaseEligibleFor24hArchive(c, now);
}

/**
 * Confirmed physical departure from the ER (distinct from a disposition decision while the patient is still
 * physically waiting in the department). Checked FIRST so neither a manual "Include" nor boarding keeps a
 * physically departed patient on the active handover list.
 */
export function hasConfirmedPhysicalDeparture(c: ClinicalCase): boolean {
  if (!c) return true;
  if (isCaseArchived(c)) return true;
  const anyCase = c as any;
  const hasTimestamp = (v: unknown) => typeof v === "string" && v.trim().length > 0;
  if (
    anyCase.hasLeftEr === true ||
    hasTimestamp(anyCase.leftErAt) ||
    hasTimestamp(anyCase.departedAt) ||
    hasTimestamp(anyCase.physicalDepartureAt) ||
    hasTimestamp(anyCase.dischargedAt) ||
    c.dispositionDetails?.leftEr === true ||
    c.dispositionDetails?.physicallyDeparted === true ||
    hasTimestamp(c.dispositionDetails?.departedAt)
  ) {
    return true;
  }
  const status = String(c.status || "").trim().toLowerCase();
  return [
    "discharged",
    "transferred",
    "completed",
    "archived",
    "deceased",
    "death",
    "lama",
    "absconded",
    "departed",
  ].includes(status);
}

/**
 * Explicit end-of-stay: archived, terminal status, or confirmed physical departure.
 * A disposition decision alone (e.g. Discharge/LAMA/Admit/Refer while status is still Active and no departure
 * timestamp/flag is recorded) does NOT remove the patient from Handover.
 */
export function hasLeftTheEr(c: ClinicalCase): boolean {
  return hasConfirmedPhysicalDeparture(c);
}

/**
 * Why a case is NOT on the handover list. null = it is on the list (or was archived on purpose).
 * mayStillBeHere = the patient has not been confirmed as physically departed, so the doctor can add them back
 * with one tap instead of losing them.
 */
export function handoverLeftOutReason(c: ClinicalCase, now = new Date()): { label: string; mayStillBeHere: boolean } | null {
  if (!c || !c.id) return null;
  if (c.archivedAt || (c as any).isArchived || (c.status as string) === "Archived") return null; // archived on purpose
  if (isCaseHandoverEligible(c, now)) return null;
  if (isBoardingForHandover(c)) return null; // included by default while still physically in the ER
  const status = String(c.status || "");
  if (status === "Discharged") return { label: "Marked discharged", mayStillBeHere: false };
  if (["Transferred", "Completed", "Archived", "Deceased", "Death", "LAMA", "Absconded", "Departed"].includes(status)) {
    return { label: `Status: ${status}`, mayStillBeHere: false };
  }
  const disp = c.dispositionDetails?.dispositionType;
  if (hasConfirmedPhysicalDeparture(c)) {
    return { label: disp ? `${disp} — departed ER` : "Physical departure recorded", mayStillBeHere: false };
  }
  if (disp === "Admit") return { label: "Admission decided (still in the ER?)", mayStillBeHere: true };
  if (disp === "Refer") return { label: "Referral decided (still in the ER?)", mayStillBeHere: true };
  if (disp) return { label: `${disp} decided (still in the ER?)`, mayStillBeHere: true };
  if (status !== "Active" && status !== "Triage") return { label: `Status "${status || "not set"}" (not Active)`, mayStillBeHere: true };
  if (isCaseEligibleFor24hArchive(c, now)) return { label: "Empty record older than 24 hours", mayStillBeHere: true };
  return { label: "Not on the active list", mayStillBeHere: true };
}

/**
 * Any disposition DECIDED (Admit, Refer, Discharge, LAMA, Absconded, Death, ER Observation) while the patient is
 * still Active/Triage and NOT confirmed as physically departed. Handover-local rule (Dashboard's shared
 * `isCaseOperationallyActive` is untouched): such a patient stays on the handover by default until confirmed
 * physical departure or terminal status change.
 */
export function isBoardingForHandover(c: ClinicalCase): boolean {
  if (!c || !c.id || hasConfirmedPhysicalDeparture(c)) return false;
  const disp = c.dispositionDetails?.dispositionType;
  if (!disp) return false;
  const status = String(c.status || "");
  return status === "Active" || status === "Triage";
}

/**
 * Final handover list rule. Order matters: (1) a patient with confirmed physical departure is never listed, forced
 * or not; (2) the doctor's own removal; (3) normally eligible / awaiting departure while still Active/Triage;
 * (4) manual inclusion only when the patient is not confirmed departed.
 */
export function isOnHandoverList(c: ClinicalCase, forcedIds: string[], removedIds: string[], now = new Date()): boolean {
  if (!c || !c.id) return false;
  if (hasLeftTheEr(c)) return false;
  if (removedIds.includes(c.id)) return false;
  if (isCaseHandoverEligible(c, now) || isBoardingForHandover(c)) return true;
  if (!forcedIds.includes(c.id)) return false;
  return handoverLeftOutReason(c, now)?.mayStillBeHere === true;
}

export function isRecentForHandoverReview(c: ClinicalCase, now = new Date(), hours = 36): boolean {
  const last = getCaseLastActivityTimestamp(c);
  if (!last) return true; // no timestamp: better shown than lost
  return now.getTime() - last.getTime() <= hours * 3600 * 1000;
}

/**
 * True when any clinical information has been documented on the case.
 */
const CLINICAL_PLACEHOLDER_RE = /^(?:not\s+(?:yet\s+)?documented|n\/?a|nil|none|unknown|unspecified|under\s+evaluation|-+|—+)$/i;

export function hasAnyClinicalContent(c: ClinicalCase): boolean {
  if (!c) return false;
  const filled = (v: unknown): boolean => {
    if (typeof v === "string") {
      const s = v.trim();
      return s.length > 0 && !CLINICAL_PLACEHOLDER_RE.test(s);
    }
    if (typeof v === "number") return Number.isFinite(v);
    if (typeof v === "boolean") return v === true;
    return false;
  };
  const hasText = (val: unknown, depth = 0): boolean => {
    if (depth > 6 || val === null || val === undefined) return false;
    if (typeof val === "string") {
      const s = val.trim();
      return s.length > 0 && !CLINICAL_PLACEHOLDER_RE.test(s);
    }
    if (typeof val === "number") return Number.isFinite(val);
    if (typeof val === "boolean") return val === true;
    if (Array.isArray(val)) return val.some(x => hasText(x, depth + 1));
    if (typeof val === "object") {
      return Object.entries(val as Record<string, unknown>).some(([k, x]) => {
        if (k === "id" || k === "timestamp" || k === "updatedAt" || k === "createdAt") return false;
        return hasText(x, depth + 1);
      });
    }
    return false;
  };
  const arr = (v: unknown) => Array.isArray(v) && v.some((e) => hasText(e));

  const p: any = c.patient || {};
  if (filled(p.presentingComplaint) || filled(p.name) || filled(p.age) || filled(p.ageMonths) || filled(p.ageDays) || filled(p.weight)) return true;
  const v: any = c.vitals || {};
  if (["hr", "bp", "rr", "spo2", "temp", "gcs", "grbs", "weight"].some(k => filled(v[k]))) return true;
  const sh: any = c.sampleHistory || {};
  if (Object.values(sh).some(filled)) return true;
  if (arr(c.treatments) || arr(c.investigations) || arr(c.notes)) return true;
  if (filled(c.progressNotes) || filled(c.provisionalPrimaryDiagnosis) || filled((c as any).bedNo)) return true;
  if (hasText(c.primaryAssessment)) return true;
  // 16 Dec 2026 (HOV-R16 / HOV-R23): every structured clinical source counts — including adjuncts/devices,
  // dispositionAndPlan pending tasks/consults/followUpAdvice, proceduresChecked, labs, infusions, medications.
  const x: any = c;
  if (["investigationResults", "investigationsOrdered", "procedureNotes", "proceduresChecked", "infusions", "medications", "vitalsHistory", "differentials"].some((k) => arr(x[k]))) return true;
  if (["investigationResultsSummary", "investigationImaging", "investigationLabsOrdered", "provisionalDifferentialDiagnoses", "otherProcedures",
       "otherMedications", "treatmentNotes", "addendumNotes", "secondaryAssessment", "conditionAtShift"].some((k) => filled(x[k]))) return true;
  if (hasText(x.adjuncts) || hasText(x.secondarySurvey) || hasText(x.dispositionAndPlan)) return true;
  if (filled(x.consultantReview?.reviewText) || filled(x.dispositionDetails?.observationNotes) || filled(x.dispositionDetails?.dispositionType)) return true;
  return false;
}

/**
 * Filters out archived cases from active department lists, bedside censuses,
 * and MATE operational reference resolver.
 */
export function filterActiveNonArchivedCases(cases: ClinicalCase[]): ClinicalCase[] {
  if (!cases || !Array.isArray(cases)) return [];
  return cases.filter(c => !isCaseArchived(c));
}
/**
 * "My cases" on Home for a team clinician (3 Dec 2026). Not tied to the duty-session id: with one login shared
 * by several phones each "Start duty" replaced the session and earlier cases vanished on every device.
 * Assigned to this account → mine. Handed to a colleague → theirs. Never assigned → mine if this account created it.
 */
export function isMyCurrentCase(c: ClinicalCase, userEmailLower: string, uid: string | null | undefined): boolean {
  const assignee = String((c as any).currentAssigneeEmail || "").toLowerCase().trim();
  if (assignee) return assignee === userEmailLower;
  return Boolean(
    (c.doctorEmail && c.doctorEmail.toLowerCase().trim() === userEmailLower) ||
    (uid && (((c as any).createdByUid === uid) || (c as any).ownerUid === uid))
  );
}

/** Team-stream cases plus this account's personal (individual-workspace) cases, one entry per id. */
export function mergeCaseStreams(teamCases: ClinicalCase[], personalCases: ClinicalCase[]): ClinicalCase[] {
  const merged = new Map<string, ClinicalCase>();
  for (const c of teamCases) if (c && c.id) merged.set(c.id, c);
  for (const c of personalCases) if (c && c.id && !merged.has(c.id)) merged.set(c.id, c);
  return Array.from(merged.values());
}