/**
 * ROTA-13 (3 Dec 2026): ONE shared copy of the signed-in doctor's duties. NEW FILE.
 * The reminder hook and the "My upcoming duties" card both read it, so the card can never show a duty the
 * reminders already know is cancelled (and vice versa). Keyed by account: switching doctor clears it.
 * No network code here (the loader is passed in), so it is tested directly.
 */
export interface MyShift { id: string; shiftType: string; startIso: string; endIso: string; teamName: string; publishedAt: string }
export interface MyShiftsState { uid: string; shifts: MyShift[]; latestPublishedAt: string; loadedAt: number; loading: boolean; error: string }
const EMPTY: MyShiftsState = { uid: "", shifts: [], latestPublishedAt: "", loadedAt: 0, loading: false, error: "" };
let state: MyShiftsState = EMPTY;
let inflight: Promise<MyShiftsState> | null = null;
let inflightUid = "";
const listeners = new Set<(s: MyShiftsState) => void>();
function emit(next: MyShiftsState) { state = next; listeners.forEach((l) => { try { l(state); } catch { /* ignore */ } }); }

export function getMyShiftsState(uid: string): MyShiftsState { return state.uid === uid ? state : { ...EMPTY, uid }; }
export function subscribeMyShifts(fn: (s: MyShiftsState) => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; }
export function resetMyShifts() { inflight = null; inflightUid = ""; emit(EMPTY); }
/** Marks the copy as old (keeps showing it) so the next tick/open reloads it — e.g. right after sending a rota. */
export function invalidateMyShifts() { if (state.uid && state.loadedAt) emit({ ...state, loadedAt: 1 }); }

export async function refreshMyShiftsWith(uid: string, loader: () => Promise<{ shifts: MyShift[]; latestPublishedAt: string }>): Promise<MyShiftsState> {
  if (!uid) { resetMyShifts(); return state; }
  if (state.uid !== uid) emit({ ...EMPTY, uid });
  if (inflight && inflightUid === uid) return inflight;
  emit({ ...state, loading: true });
  inflightUid = uid;
  const p = (async () => {
    try {
      const r = await loader();
      if (state.uid !== uid) return state; // account changed while loading — drop the answer
      emit({ uid, shifts: r.shifts, latestPublishedAt: r.latestPublishedAt, loadedAt: Date.now(), loading: false, error: "" });
    } catch (e: any) {
      if (state.uid === uid) emit({ ...state, loading: false, error: e?.message || "Could not load shifts." });
    } finally {
      if (inflight === p) { inflight = null; inflightUid = ""; }
    }
    return state;
  })();
  inflight = p;
  return p;
}