import { useEffect, useRef } from "react";
import { auth } from "../firebase";
import { refreshInbox } from "../services/teamNotifications";
import { itemsToPopUp, resetInbox } from "../lib/teamInboxStore";

type Notify = (title: string, message: string, type?: "info" | "success" | "warning", linkView?: string, actionKey?: string) => void;

/**
 * Team notifications (Rota Part 2B · in-app, 3 Dec 2026). NEW FILE.
 * While ErMate is open: loads the doctor's saved team notifications every 2 minutes and when the app comes
 * back to the front, and pops up each NEW one once on this device (bell + toast, tapping opens Team).
 * The full history stays in Team → Notifications. Per-account memory, so two doctors on one phone never
 * see each other's notifications. Does not ring the phone while ErMate is closed (that is background push).
 */
const shownKey = (uid: string) => `ermate_team_notif_shown:${uid}`;
const REFRESH_MS = 2 * 60 * 1000;

export function useTeamNotifications(signedIn: boolean, notify: Notify) {
  const notifyRef = useRef(notify);
  notifyRef.current = notify;

  useEffect(() => {
    if (!signedIn) { resetInbox(); return; }
    let cancelled = false;
    const run = async () => {
      const uid = auth.currentUser?.uid || "";
      if (!uid) { resetInbox(); return; }
      const st = await refreshInbox(uid);
      if (cancelled || st.uid !== uid || (auth.currentUser?.uid || "") !== uid || st.error) return;
      let raw: string | null = null;
      try { raw = localStorage.getItem(shownKey(uid)); } catch { /* ignore */ }
      const firstRun = raw === null;
      let shown: string[] = [];
      try { shown = JSON.parse(raw || "[]"); if (!Array.isArray(shown)) shown = []; } catch { shown = []; }
      const set = new Set(shown);
      for (const i of itemsToPopUp(st.items, st.prefs, set, Date.now(), firstRun)) {
        notifyRef.current(i.title, i.message, i.severity, "team", `team-notif:${i.id}`);
      }
      // everything loaded now counts as shown on this device (backlog is in the Team card)
      for (const i of st.items) set.add(i.id);
      try { localStorage.setItem(shownKey(uid), JSON.stringify([...set].slice(-300))); } catch { /* ignore */ }
    };
    run().catch(() => {});
    const t = setInterval(() => { if (document.visibilityState === "visible") run().catch(() => {}); }, REFRESH_MS);
    const onVis = () => { if (document.visibilityState === "visible") run().catch(() => {}); };
    document.addEventListener("visibilitychange", onVis);
    return () => { cancelled = true; clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, [signedIn]);
}