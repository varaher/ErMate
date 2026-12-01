// FILE: src/opd/opdDiscussContext.ts   (copy everything below this line — new file or replace whole file)
/**
 * OPD Discuss context — pure helper. Builds the de-identified text record sent to the thinking partner.
 * Never included: follow-up code, token, doctor names, calendar dates (visits are "Visit 1 (6 weeks before this visit)").
 * The server de-identifies it again before any LLM call.
 */
import type { OpdVisit } from "./opdTypes";
import { buildOpdEmrSections } from "./opdLogic";
import { OPD_SPECIALTIES } from "./opdTypes";

export const OPD_RECORD_MAX_CHARS = 20_000;
const FULL_VISITS = 2;

function relLabel(visitDate: string, currentDate: string): string {
  const a = new Date(`${visitDate}T00:00:00`);
  const b = new Date(`${currentDate}T00:00:00`);
  const days = Math.round((b.getTime() - a.getTime()) / 86_400_000);
  if (days <= 0) return "this visit";
  if (days < 14) return `${days} days before this visit`;
  if (days < 70) return `${Math.round(days / 7)} weeks before this visit`;
  return `${Math.round(days / 30)} months before this visit`;
}

/** `visits` = all visits of this patient, any order. `current` = the visit being discussed. */
export function buildOpdDiscussRecord(current: OpdVisit, visits: OpdVisit[]): { text: string; truncated: boolean; visitCount: number } {
  const ordered = [...visits].filter((v) => v.createdAt <= current.createdAt || v.id === current.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (!ordered.some((v) => v.id === current.id)) ordered.unshift(current);
  const spec = OPD_SPECIALTIES.find((s) => s.id === current.specialty)?.label || "OPD";
  const head = [
    `OPD RECORD — ${spec}`,
    `Patient: ${current.ageYears !== null ? `${current.ageYears} years` : "age not documented"}, ${current.sex || "sex not documented"}`,
    `Visits on record: ${ordered.length}`,
  ].join("\n");

  const blocks: string[] = [];
  ordered.forEach((v, i) => {
    const label = `${v.id === current.id ? "CURRENT VISIT" : `EARLIER VISIT (${relLabel(v.visitDate, current.visitDate)})`} · ${v.visitType.replace("_", "-").toLowerCase()} · ${v.status === "signed" ? "signed" : "DRAFT, not signed"}`;
    const secs = buildOpdEmrSections(v);
    if (i < FULL_VISITS) {
      blocks.push(`=== ${label} ===\n${secs.map((s) => `${s.title}\n${s.text}`).join("\n\n")}`);
    } else {
      const pick = secs.filter((s) => ["assessment", "rx", "vitals", "reports", "medicine"].includes(s.key));
      blocks.push(`=== ${label} (summary) ===\n${pick.map((s) => `${s.title}: ${s.text.replace(/\n/g, "; ")}`).join("\n")}`);
    }
  });

  // No calendar dates go to the AI: any ISO date (e.g. a review date) becomes relative to the current visit.
  const cur = new Date(`${current.visitDate}T00:00:00`).getTime();
  const relDate = (iso: string) => {
    const days = Math.round((new Date(`${iso}T00:00:00`).getTime() - cur) / 86_400_000);
    if (!Number.isFinite(days)) return "date not stated";
    if (days === 0) return "the day of this visit";
    return days > 0 ? `${days} days after this visit` : `${-days} days before this visit`;
  };
  let text = `${head}\n\n${blocks.join("\n\n")}`.replace(/\b(\d{4}-\d{2}-\d{2})\b/g, (m) => relDate(m));
  let truncated = false;
  if (text.length > OPD_RECORD_MAX_CHARS) {
    text = `${text.slice(0, OPD_RECORD_MAX_CHARS)}\n[Older visits truncated]`;
    truncated = true;
  }
  return { text, truncated, visitCount: ordered.length };
}