import { doc, runTransaction } from "firebase/firestore";
import { auth, db } from "../firebase";
import { sanitizeForFirestore } from "./firestoreSanitizer";
import type { LogbookEntry } from "../types";
import { buildLogbookEntryFromCase, hasLogbookConfirmation } from "./logbookModel";
export { buildLogbookEntryFromCase, shouldSyncCaseToUserLogbook } from "./logbookModel";
export type LogbookSyncResult = "saved" | "not_eligible" | "pending";
const key = (uid: string) => `ermate:logbook-retry:v2:${uid}`;
export function pendingLogbookIds(uid: string): string[] {
  try { const v = JSON.parse(localStorage.getItem(key(uid)) || "[]"); return Array.isArray(v) ? v.filter(x => typeof x === "string") : []; } catch { return []; }
}
function pending(uid: string, id: string, add: boolean) {
  try {
    const ids = new Set(pendingLogbookIds(uid));
    if (add) ids.add(id); else ids.delete(id);
    localStorage.setItem(key(uid), JSON.stringify([...ids]));
  } catch { /* confirmed source marker supports recovery on a later authorized session */ }
  if (typeof window !== "undefined") window.dispatchEvent(new Event("ermate:logbook-sync"));
}
/** Called only after clinical persistence; re-read authoritative case and check its explicit save marker. */
export async function syncCaseToLogbookDirect(c: {id: string}, uid: string, _email?: string | null): Promise<LogbookSyncResult> {
  if (!uid || auth.currentUser?.uid !== uid || !c?.id || c.id.startsWith("trial-")) return "not_eligible";
  if (!/^[A-Za-z0-9_@.\-]+$/.test(c.id) || `${uid}_${c.id}`.length > 128) return "not_eligible";
  pending(uid, c.id, true);
  try {
    const result = await runTransaction(db, async tx => {
      if (auth.currentUser?.uid !== uid) throw new Error("Account changed");
      const source = await tx.get(doc(db, "cases", c.id));
      if (!source.exists()) return "not_eligible" as const;
      const actual = {...source.data(), id: source.id};
      if (!hasLogbookConfirmation(actual, uid)) return "not_eligible" as const;
      const ref = doc(db, "users", uid, "logbook", `${uid}_${c.id}`);
      const existing = await tx.get(ref);
      const old = existing.exists() ? existing.data() as LogbookEntry : undefined;
      const entry = buildLogbookEntryFromCase(actual, uid, old);
      if (auth.currentUser?.uid !== uid) throw new Error("Account changed");
      tx.set(ref, sanitizeForFirestore(entry)); // one stable entry, retain personal annotations via mapper
      return "saved" as const;
    });
    pending(uid, c.id, false);
    return result;
  } catch {
    // Never convert a successfully saved clinical case into a failed case save.
    // Only case IDs are retained for retry; no patient narratives are cached here.
    return "pending";
  }
}