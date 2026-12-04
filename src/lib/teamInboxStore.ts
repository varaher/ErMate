/**
 * Team notifications — shared copy for the signed-in doctor (Rota Part 2B · in-app, 3 Dec 2026). NEW FILE.
 * One copy per account: the pop-up hook, the reminder hook and the Team "Notifications" card read the same
 * state. Switching account clears it. No network code here (loader passed in), so it is tested directly.
 */
export interface InboxItem { id: string; kind: "rota" | "team"; title: string; message: string; link: string; severity: "info" | "warning" | "success"; createdAt: string; read: boolean }
export interface NotifPrefs { reminderLeadMin: 15 | 30 | 60; rota: boolean; reminders: boolean; team: boolean }
export const DEFAULT_PREFS: NotifPrefs = { reminderLeadMin: 30, rota: true, reminders: true, team: true };
export interface InboxState { uid: string; items: InboxItem[]; unread: number; prefs: NotifPrefs; loadedAt: number; loading: boolean; error: string }

const EMPTY: InboxState = { uid: "", items: [], unread: 0, prefs: DEFAULT_PREFS, loadedAt: 0, loading: false, error: "" };
let state: InboxState = EMPTY;
let inflight: Promise<InboxState> | null = null;
let inflightUid = "";
const listeners = new Set<(s: InboxState) => void>();
function emit(next: InboxState) { state = next; listeners.forEach((l) => { try { l(state); } catch { /* ignore */ } }); }

export function getInboxState(uid: string): InboxState { return state.uid === uid ? state : { ...EMPTY, uid }; }
export function subscribeInbox(fn: (s: InboxState) => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; }
export function resetInbox() { inflight = null; inflightUid = ""; emit(EMPTY); }

export async function refreshInboxWith(uid: string, loader: () => Promise<{ items: InboxItem[]; unread: number; prefs: NotifPrefs }>): Promise<InboxState> {
  if (!uid) { resetInbox(); return state; }
  if (state.uid !== uid) emit({ ...EMPTY, uid });
  if (inflight && inflightUid === uid) return inflight;
  emit({ ...state, loading: true });
  inflightUid = uid;
  const p = (async () => {
    try {
      const r = await loader();
      if (state.uid !== uid) return state; // account changed while loading
      emit({ uid, items: r.items, unread: r.unread, prefs: r.prefs, loadedAt: Date.now(), loading: false, error: "" });
    } catch (e: any) {
      if (state.uid === uid) emit({ ...state, loading: false, error: e?.message || "Could not load notifications." });
    } finally {
      if (inflight === p) { inflight = null; inflightUid = ""; }
    }
    return state;
  })();
  inflight = p;
  return p;
}

/** Local update after marking read / saving settings (server is the source of truth on next refresh). */
export function patchInbox(uid: string, fn: (s: InboxState) => InboxState) { if (state.uid === uid) emit(fn(state)); }

/**
 * Which items should pop up now. Per-account "already shown" list keeps each event to ONE pop-up per device;
 * only unread, recent (24 h) items of enabled kinds; at most `max` at once. A device's first run shows none
 * of the backlog (it is in the Team card instead).
 */
export function itemsToPopUp(items: InboxItem[], prefs: NotifPrefs, shown: Set<string>, now: number, firstRun: boolean, max = 3): InboxItem[] {
  if (firstRun) return [];
  return items
    .filter((i) => !i.read && !shown.has(i.id))
    .filter((i) => (i.kind === "rota" ? prefs.rota : prefs.team))
    .filter((i) => now - Date.parse(i.createdAt) <= 24 * 3600_000)
    .slice(0, max);
}