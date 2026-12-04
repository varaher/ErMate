import { authenticatedFetch } from "./authenticatedFetch";
import { refreshInboxWith, patchInbox, InboxItem, NotifPrefs, DEFAULT_PREFS } from "../lib/teamInboxStore";

/** Team notifications API (Rota Part 2B · in-app, 3 Dec 2026). NEW FILE. */
export async function fetchInbox(): Promise<{ items: InboxItem[]; unread: number; prefs: NotifPrefs }> {
  const res = await authenticatedFetch("/api/team/notifications");
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || "Could not load notifications.");
  return { items: Array.isArray(data.items) ? data.items : [], unread: Number(data.unread) || 0, prefs: { ...DEFAULT_PREFS, ...(data.prefs || {}) } };
}
export const refreshInbox = (uid: string) => refreshInboxWith(uid, fetchInbox);

export async function markInboxRead(uid: string, opts: { ids?: string[]; all?: boolean }): Promise<void> {
  const res = await authenticatedFetch("/api/team/notifications/read", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(opts),
  });
  if (!res.ok) throw new Error("Could not save.");
  const ids = new Set(opts.ids || []);
  patchInbox(uid, (s) => {
    const items = s.items.map((i) => (opts.all || ids.has(i.id) ? { ...i, read: true } : i));
    return { ...s, items, unread: items.filter((i) => !i.read).length };
  });
}

export async function saveNotifPrefs(uid: string, prefs: NotifPrefs): Promise<NotifPrefs> {
  const res = await authenticatedFetch("/api/team/notifications/prefs", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(prefs),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || "Could not save.");
  const saved = { ...DEFAULT_PREFS, ...(data.prefs || prefs) } as NotifPrefs;
  patchInbox(uid, (s) => ({ ...s, prefs: saved }));
  return saved;
}