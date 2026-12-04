/**
 * Team notifications (Rota Part 2B · in-app, 3 Dec 2026). NEW FILE.
 *
 * Saved, per-doctor notifications for team events, kept on the server so they survive a closed app, a new
 * phone or a cleared browser, and so every device shows the SAME history:
 *   user_notifications/{uid}/items/{eventId}   (server-only; read through /api/team/notifications)
 *   notification_prefs/{uid}                    (reminder lead time + which kinds to pop up)
 *
 * Event ids are deterministic (account + team + what changed + version), so a retried publish or a
 * double-click never creates a second notification, and every device recognises the same event.
 * No AI is used to write these. Building the events is pure (buildRotaEvents) and tested directly.
 */
import { createHash } from "crypto";
import type { RotaPlan } from "./rotaPublish.ts";

export type NotifKind = "rota" | "team";
export interface TeamEvent {
  id: string; uid: string; kind: NotifKind;
  title: string; message: string; link: "team";
  teamId: string; createdAt: string;
  assignmentIds?: string[];
  severity: "info" | "warning" | "success";
}
export interface NotifPrefs { reminderLeadMin: 15 | 30 | 60; rota: boolean; reminders: boolean; team: boolean }
export const DEFAULT_PREFS: NotifPrefs = { reminderLeadMin: 30, rota: true, reminders: true, team: true };

export const eventId = (...parts: string[]) => createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 32);

export function cleanPrefs(raw: any): NotifPrefs {
  const lead = Number(raw?.reminderLeadMin);
  return {
    reminderLeadMin: lead === 15 || lead === 60 ? lead : 30,
    rota: raw?.rota !== false,
    reminders: raw?.reminders !== false,
    team: raw?.team !== false,
  };
}

const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });

/**
 * One notification per affected doctor per send. A single change gets a specific message
 * ("Your Morning duty on Fri 4 Dec now starts at 10:00 am"); several changes get a summary.
 * `uidOf` resolves email → account (current roster, or the uid stored on the old duty).
 */
export function buildRotaEvents(args: {
  plan: RotaPlan; teamId: string; teamName: string; publishedAt: string;
  existing: { id: string; doctorEmail?: string; doctorUid?: string; startIso?: string; endIso?: string; shiftType?: string }[];
  uidOf: (email: string) => string;
}): TeamEvent[] {
  const { plan, teamId, teamName, publishedAt } = args;
  const old = new Map(args.existing.map((e) => [e.id, e]));
  type Line = { aid: string; text: string; sort: string; kind: "new" | "changed" | "cancelled" | "in" | "out" };
  const per = new Map<string, Line[]>();
  const add = (email: string, uidHint: string, l: Line) => {
    const uid = uidHint || args.uidOf(email);
    if (!uid) return;
    if (!per.has(uid)) per.set(uid, []);
    per.get(uid)!.push(l);
  };

  for (const u of plan.upserts) {
    if (!u.isNew && !u.isChanged) continue;
    const s = u.shift;
    if (u.previousEmail) {
      const o = old.get(u.id);
      add(s.doctorEmail, "", { aid: u.id, kind: "in", sort: s.startIso, text: `${s.shiftType} on ${when(s.startIso)} is now yours` });
      add(u.previousEmail, String(o?.doctorUid || ""), { aid: u.id, kind: "out", sort: String(o?.startIso || s.startIso), text: `${String(o?.shiftType || s.shiftType)} on ${when(String(o?.startIso || s.startIso))} was given to another doctor` });
    } else if (u.isNew) {
      add(s.doctorEmail, "", { aid: u.id, kind: "new", sort: s.startIso, text: `${s.shiftType} on ${when(s.startIso)}` });
    } else {
      const o = old.get(u.id);
      const moved = o && (o.startIso !== s.startIso || o.endIso !== s.endIso);
      add(s.doctorEmail, "", {
        aid: u.id, kind: "changed", sort: s.startIso,
        text: moved && o?.startIso ? `${s.shiftType} moved from ${when(String(o.startIso))} to ${when(s.startIso)}–${time(s.endIso)}` : `${s.shiftType} on ${when(s.startIso)} was updated`,
      });
    }
  }
  for (const c of plan.cancels) {
    const o = old.get(c.id);
    add(c.doctorEmail, String(o?.doctorUid || ""), { aid: c.id, kind: "cancelled", sort: c.startIso, text: `${c.shiftType || "Duty"} on ${when(c.startIso)} was cancelled` });
  }

  const out: TeamEvent[] = [];
  for (const [uid, lines] of per) {
    lines.sort((a, b) => a.sort.localeCompare(b.sort));
    const ids = [...new Set(lines.map((l) => l.aid))].sort();
    const id = eventId(uid, teamId, "rota", publishedAt, ids.join(","));
    const n = (k: Line["kind"]) => lines.filter((l) => l.kind === k).length;
    let title: string, message: string, severity: TeamEvent["severity"] = "info";
    if (lines.length === 1) {
      const l = lines[0];
      title = l.kind === "new" ? "New duty" : l.kind === "changed" ? "Your duty has changed" : l.kind === "cancelled" ? "Duty cancelled" : l.kind === "in" ? "A duty was given to you" : "Duty moved to another doctor";
      message = `${l.text}.`;
      if (l.kind !== "new") severity = "warning";
    } else {
      const parts = [
        n("new") && `${n("new")} new`, n("in") && `${n("in")} given to you`, n("changed") && `${n("changed")} changed`,
        n("cancelled") && `${n("cancelled")} cancelled`, n("out") && `${n("out")} moved to others`,
      ].filter(Boolean);
      title = `${teamName}: your rota is updated`;
      const firstNew = lines.find((l) => l.kind === "new" || l.kind === "in" || l.kind === "changed");
      message = `${parts.join(", ")}.${firstNew ? ` First: ${firstNew.text}.` : ""}`;
      if (n("cancelled") || n("changed") || n("out")) severity = "warning";
    }
    out.push({ id, uid, kind: "rota", title, message, link: "team", teamId, createdAt: publishedAt, assignmentIds: ids.slice(0, 100), severity });
  }
  return out;
}

export function approvalEvent(uid: string, teamId: string, teamName: string, at: string): TeamEvent {
  return {
    id: eventId(uid, teamId, "approved", at.slice(0, 16)), // same minute = same event (double-click safe)
    uid, kind: "team", title: "You're in the team", message: `${teamName} approved your request. Open Team to see the rota and duty board.`,
    link: "team", teamId, createdAt: at, severity: "success",
  };
}

/** A doctor asked to join (invite link or team search): tells each Team Admin / HOD. Same minute = same event. */
export function joinRequestEvents(adminUids: string[], teamId: string, teamName: string, applicant: { uid: string; name: string; role: string }, at: string): TeamEvent[] {
  const who = applicant.name || "A doctor";
  const role = applicant.role ? ` (${applicant.role.replace(/\b\w/g, (c) => c.toUpperCase())})` : "";
  return [...new Set(adminUids)].filter((u) => u && u !== applicant.uid).map((uid) => ({
    id: eventId(uid, teamId, "join_request", applicant.uid, at.slice(0, 16)),
    uid, kind: "team" as const, title: "New join request",
    message: `${who}${role} wants to join ${teamName}. Open Team → Members to approve.`,
    link: "team" as const, teamId, createdAt: at, severity: "warning" as const,
  }));
}

/** Saves events; same id = same document, so retries never duplicate. Never throws (publish already done). */
export async function saveEvents(db: any, events: TeamEvent[]): Promise<number> {
  let saved = 0;
  for (let i = 0; i < events.length; i += 400) {
    const batch = db.batch();
    for (const e of events.slice(i, i + 400)) {
      // merge without readAt: a retry never marks an already-read notification unread again
      batch.set(db.collection("user_notifications").doc(e.uid).collection("items").doc(e.id), e, { merge: true });
    }
    try { await batch.commit(); saved += Math.min(400, events.length - i); } catch (err) { console.error("saveEvents failed", err); }
  }
  return saved;
}