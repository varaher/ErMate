import { authenticatedFetch } from "./authenticatedFetch";
import type { RotaShift } from "../lib/rotasync";

export interface MyShift {
  id: string;
  shiftType: string;
  startIso: string;
  endIso: string;
  teamName: string;
  publishedAt: string;
}

export interface RotaPublishCounts { new: number; changed: number; unchanged: number; moved: number; cancelled: number }
export interface RotaPublishResult {
  saved: number; skipped: number; doctors: number;
  counts?: RotaPublishCounts; range?: { from: string; to: string } | null; dryRun?: boolean;
}

/**
 * Team Admin / HOD / Rota Manager: save the checked shifts on the server so each doctor's ErMate can remind them.
 * ROTA-03: `replace` (default true) cancels this team's duties on the same dates that are not in this rota,
 * so moved or removed duties stop reminding. `dryRun` only returns what would change.
 */
export async function publishRota(shifts: RotaShift[], opts: { replace?: boolean; dryRun?: boolean } = {}): Promise<RotaPublishResult> {
  const res = await authenticatedFetch("/api/team/rota/publish", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ shifts, replace: opts.replace !== false, dryRun: opts.dryRun === true }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || "Could not save the rota in ErMate.");
  return {
    saved: data.saved || 0, skipped: data.skipped || 0, doctors: data.doctors || 0,
    counts: data.counts, range: data.range ?? null, dryRun: data.dryRun === true,
  };
}

/** The signed-in doctor's own upcoming shifts. */
export async function fetchMyShifts(): Promise<{ shifts: MyShift[]; latestPublishedAt: string }> {
  const res = await authenticatedFetch("/api/team/rota/my-shifts");
  if (!res.ok) throw new Error("Could not load shifts.");
  const data = await res.json();
  return { shifts: Array.isArray(data.shifts) ? data.shifts : [], latestPublishedAt: data.latestPublishedAt || "" };
}