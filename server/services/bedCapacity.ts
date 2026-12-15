/**
 * TEAM-A10 (15 Dec 2026): one rule for changing a team's ER physical bed capacity.
 *
 * The team's authoritative capacity lives in hospital_shifts/{teamId}.erPhysicalBedCapacity (that is what
 * the app and MATE read). teams/{teamId}.erPhysicalBedCapacity is a copy kept in the same transaction.
 * Capacity may never drop below a bed that an active case is in: that patient's bed would become
 * "outside the configured ER capacity" and could be hidden or re-allocated.
 *
 * Pure functions — tested directly.
 */
import { normalizeMateBedId } from "../../src/mate/mateBedModel.ts";
import { isCaseOperationallyActive } from "../../src/utils/caseLifecycle.ts";

export const BED_CAPACITY_MIN = 1;
export const BED_CAPACITY_MAX = 1000;

/** Highest bed NUMBER held by an active case (e.g. "32B" → 32), and the beds above a given capacity. */
export function occupiedBeds(cases: any[]): { highest: number; beds: { bed: string; num: number }[] } {
  const beds: { bed: string; num: number }[] = [];
  for (const c of cases || []) {
    if (!c || !isCaseOperationallyActive(c)) continue;
    const bed = normalizeMateBedId(c.bedNo);
    const m = bed ? bed.match(/^(\d+)[AB]?$/) : null;
    if (!bed || !m) continue;
    beds.push({ bed, num: parseInt(m[1], 10) });
  }
  const highest = beds.reduce((h, b) => Math.max(h, b.num), 0);
  return { highest, beds };
}

/** "" when the capacity is allowed, otherwise a plain message for the doctor. */
export function checkBedCapacity(capacity: unknown, cases: any[]): string {
  const cap = Number(capacity);
  if (!Number.isInteger(cap) || cap < BED_CAPACITY_MIN || cap > BED_CAPACITY_MAX) {
    return `ER bed capacity must be a whole number from ${BED_CAPACITY_MIN} to ${BED_CAPACITY_MAX}.`;
  }
  const { beds } = occupiedBeds(cases);
  const above = beds.filter((b) => b.num > cap).map((b) => b.bed).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  if (above.length) {
    const list = above.slice(0, 6).join(", ") + (above.length > 6 ? ` and ${above.length - 6} more` : "");
    const need = Math.max(...beds.map((b) => b.num));
    return `Bed${above.length > 1 ? "s" : ""} ${list} ${above.length > 1 ? "are" : "is"} in use. Move or discharge ${above.length > 1 ? "those patients" : "that patient"} first, or keep the capacity at ${need} or more.`;
  }
  return "";
}