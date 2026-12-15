import { authenticatedFetch } from "./authenticatedFetch";

/** Duty board (Rota Part 2 · Step 3). Mirrors server/services/dutyBoard.ts. NEW FILE. */
export type BoardStatus = "checked_in" | "awaiting" | "checked_out" | "unscheduled_checked_in" | "upcoming" | "off";
export type OverrideStatus = "present" | "absent" | "off";
export interface BoardRow {
  uid: string; name: string; designation: string; status: BoardStatus; effective: BoardStatus;
  duty: { shiftType: string; startIso: string; endIso: string } | null;
  checkedInAt: string; checkedOutAt: string;
  /** TEAM-A11 step 2: active check-in not linked to this team (older app / personal mode). Optional for older servers. */
  unlinkedCheckIn?: boolean;
  override: { status: OverrideStatus; reason: string; byName: string; setAt: string; expiresAt: string } | null;
}
export interface DutyBoardData {
  now: string; rows: BoardRow[]; canOverride: boolean;
  counts: { scheduledNow: number; checkedIn: number; awaiting: number; checkedOut: number; unscheduledCheckedIn: number; upcoming: number; off: number; unlinkedCheckIn?: number };
  groups: { shiftType: string; startIso: string; endIso: string; uids: string[] }[];
}

export async function fetchDutyBoard(): Promise<DutyBoardData> {
  const res = await authenticatedFetch("/api/team/duty-board");
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e: any = new Error(data?.error || "Could not load the duty board."); e.status = res.status; throw e; }
  return data as DutyBoardData;
}

export async function setDutyOverride(uid: string, status: OverrideStatus, reason: string, expiresAt: string): Promise<void> {
  const res = await authenticatedFetch("/api/team/duty-board/override", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ uid, status, reason, expiresAt }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || "Could not save.");
}

export async function clearDutyOverride(uid: string): Promise<void> {
  const res = await authenticatedFetch("/api/team/duty-board/override/clear", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ uid }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || "Could not save.");
}