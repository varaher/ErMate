import { authenticatedFetch } from "./authenticatedFetch";
import type { RotaShift } from "../lib/rotasync";
import { invalidateMyShifts, refreshMyShiftsWith } from "../lib/myShiftsStore";

import type { MyShift } from "../lib/myShiftsStore";
export type { MyShift };

export interface RotaPublishCounts { new: number; changed: number; unchanged: number; moved: number; cancelled: number }
export interface RotaRange { from: string; to: string }
/** ROTA-18: a duty the server actually saved (or found already saved). External tools use only these. */
export interface CommittedAssignment { id: string; doctorEmail: string; shiftType: string; startIso: string; endIso: string; change: "new" | "changed" | "unchanged" }
export interface RotaPublishResult {
  saved: number; skipped: number; doctors: number;
  counts?: RotaPublishCounts; range?: RotaRange | null; assignments: CommittedAssignment[];
}
export interface RotaPreview {
  revision: string; replace: boolean; range: RotaRange | null; fileRange: RotaRange | null;
  counts: RotaPublishCounts; toCancel: { id?: string; doctorEmail: string; startIso: string; shiftType: string; moved: boolean; explicit?: boolean }[];
  transfers: { id: string; from: string; to: string; startIso: string }[];
  skipped: number; doctors: number;
}
export interface RotaSendOpts { replace?: boolean; range?: RotaRange | null; cancelIds?: string[] }
/** A duty to send. `assignmentId` (Part 2A) = editing an existing duty (reschedule / transfer keeps its id). */
export type SendShift = RotaShift & { assignmentId?: string };

function sendBody(shifts: SendShift[], opts: RotaSendOpts, extra: Record<string, unknown> = {}) {
  const replace = opts.replace === true && !!opts.range; // ROTA-11: never replace by default
  const cancelIds = opts.cancelIds && opts.cancelIds.length ? opts.cancelIds : undefined;
  return JSON.stringify({ shifts, replace, range: replace ? opts.range : undefined, cancelIds, ...extra });
}

/**
 * ROTA-10: check what a send would change. Uses its own route that never writes. An older server without
 * the route answers 404 — we stop rather than fall back to the saving route.
 */
export async function previewRota(shifts: SendShift[], opts: RotaSendOpts = {}): Promise<RotaPreview> {
  const res = await authenticatedFetch("/api/team/rota/preview", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: sendBody(shifts, opts),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 404) throw new Error("ErMate needs an update before rotas can be checked. Please refresh the app.");
  if (!res.ok || data?.preview !== true || !data?.revision) {
    const err: any = new Error(data?.error || "Could not check the rota.");
    err.conflicts = Array.isArray(data?.conflicts) ? data.conflicts : []; // Part 2A: rows to fix
    throw err;
  }
  return {
    revision: String(data.revision), replace: data.replace === true, range: data.range ?? null, fileRange: data.fileRange ?? null,
    counts: data.counts, toCancel: Array.isArray(data.toCancel) ? data.toCancel : [], transfers: Array.isArray(data.transfers) ? data.transfers : [],
    skipped: data.skipped || 0, doctors: data.doctors || 0,
  };
}

/**
 * Team Admin / HOD / Rota Manager: save the checked shifts so each doctor's ErMate can remind them.
 * Must carry the revision from the preview (ROTA-15); the server refuses with 409 if the rota changed since.
 * Adds / updates only unless `replace` with an explicit date range was chosen (ROTA-11).
 */
export async function publishRota(shifts: SendShift[], opts: RotaSendOpts & { expectedRevision: string }): Promise<RotaPublishResult> {
  const res = await authenticatedFetch("/api/team/rota/publish", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: sendBody(shifts, opts, { expectedRevision: opts.expectedRevision }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err: any = new Error(data?.error || "Could not save the rota in ErMate.");
    err.code = data?.code || (res.status === 409 ? "ROTA_CHANGED" : undefined);
    err.conflicts = Array.isArray(data?.conflicts) ? data.conflicts : [];
    throw err;
  }
  invalidateMyShifts();
  return {
    saved: data.saved || 0, skipped: data.skipped || 0, doctors: data.doctors || 0, counts: data.counts, range: data.range ?? null,
    assignments: Array.isArray(data.assignments) ? data.assignments : [],
  };
}

/** The signed-in doctor's own upcoming shifts (raw call — use the shared store below in the app). */
export async function fetchMyShifts(): Promise<{ shifts: MyShift[]; latestPublishedAt: string }> {
  const res = await authenticatedFetch("/api/team/rota/my-shifts");
  if (!res.ok) throw new Error("Could not load shifts.");
  const data = await res.json();
  return { shifts: Array.isArray(data.shifts) ? data.shifts : [], latestPublishedAt: data.latestPublishedAt || "" };
}

// ROTA-13: one shared copy of "my duties" for the reminders and the "My upcoming duties" card.
export { getMyShiftsState, subscribeMyShifts, resetMyShifts, invalidateMyShifts, type MyShiftsState } from "../lib/myShiftsStore";
export function refreshMyShifts(uid: string) { return refreshMyShiftsWith(uid, fetchMyShifts); }
/** Part 2A: the team's active duties between two IST dates (for the rota planner). */
export interface TeamDuty { id: string; doctorEmail: string; doctorUid: string; shiftType: string; startIso: string; endIso: string }
export async function fetchTeamDuties(from: string, to: string): Promise<{ duties: TeamDuty[]; canEdit: boolean }> {
  const res = await authenticatedFetch(`/api/team/rota/duties?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e: any = new Error(data?.error || "Could not load the rota."); e.status = res.status; throw e; }
  return { duties: Array.isArray(data.duties) ? data.duties : [], canEdit: data.canEdit === true };
}