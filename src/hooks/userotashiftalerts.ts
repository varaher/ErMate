import { useEffect, useRef } from "react";
import { auth } from "../firebase";
import { refreshMyShifts, resetMyShifts, getMyShiftsState } from "../services/rotashifts";
import { pingDue, shiftNoticeText } from "../lib/rotasync";
import { getInboxState } from "../lib/teamInboxStore";

type Notify = (title: string, message: string, type?: "info" | "success" | "warning", linkView?: string, actionKey?: string) => void;

const REFRESH_MS = 5 * 60 * 1000;
const TICK_MS = 30 * 1000;
/** ROTA-06/13: after this long without a successful refresh, old shifts are not used for reminders
 *  (two missed 5-minute refreshes + margin). */
const STALE_AFTER_MS = 12 * 60 * 1000;

// ROTA-06 (3 Dec 2026): reminder memory is kept per account, so two doctors on one device never
// silence or repeat each other's reminders.
const pingedKey = (uid: string) => `ermate_rota_pinged:${uid}`;

function readPinged(uid: string): string[] {
  try { const a = JSON.parse(localStorage.getItem(pingedKey(uid)) || "[]"); return Array.isArray(a) ? a.slice(-200) : []; } catch { return []; }
}

/**
 * While ErMate is open: pings before each shift (the doctor's own setting: 15 / 30 / 60 min, default 30;
 * off if they turned reminders off). Rota changes are told by saved team notifications (useTeamNotifications). Only the doctor's CURRENT team's duties are used
 * (the server checks). It cannot ring a phone while the app is closed (that needs push notifications).
 */
export function useRotaShiftAlerts(signedIn: boolean, notify: Notify) {
  const ownerRef = useRef<string>("");
  const notifyRef = useRef(notify);
  notifyRef.current = notify;

  useEffect(() => {
    if (!signedIn) { ownerRef.current = ""; resetMyShifts(); return; }
    let cancelled = false;

    const refresh = async () => {
      const uid = auth.currentUser?.uid || "";
      if (!uid) { ownerRef.current = ""; resetMyShifts(); return; }
      if (ownerRef.current !== uid) { ownerRef.current = uid; }
      try {
        const st = await refreshMyShifts(uid);
        if (cancelled || (auth.currentUser?.uid || "") !== uid || st.uid !== uid || st.error) return;
        // Part 2B: "what changed" now comes from saved team notifications (useTeamNotifications), which say
        // exactly which duty was added, moved, given away or cancelled — no generic notice here any more.
      } catch { /* offline or not in a team: stay quiet */ }
    };

    const tick = () => {
      const uid = auth.currentUser?.uid || "";
      if (!uid || uid !== ownerRef.current) return;
      const now = Date.now();
      const st = getMyShiftsState(uid);
      if (!st.loadedAt || now - st.loadedAt > STALE_AFTER_MS) {
        if (!st.loading) refreshMyShifts(uid).catch(() => {}); // try again sooner than the 5-min cycle
        return; // never remind from an old rota
      }
      // Part 2B: the doctor's own reminder setting (15 / 30 / 60 min, or off). Default 30.
      const prefs = getInboxState(uid).prefs;
      if (!prefs.reminders) return;
      const lead = prefs.reminderLeadMin;
      const pinged = readPinged(uid);
      let changed = false;
      for (const s of st.shifts) {
        const start = Date.parse(s.startIso);
        if (pingDue(start, now, lead) && !pinged.includes(s.id + "|" + s.startIso)) {
          const t = shiftNoticeText(s.shiftType, start, now);
          notifyRef.current(t.title, t.message, "warning", "team");
          pinged.push(s.id + "|" + s.startIso);
          changed = true;
        }
      }
      if (changed) { try { localStorage.setItem(pingedKey(uid), JSON.stringify(pinged.slice(-200))); } catch { /* ignore */ } }
    };

    refresh();
    const r = setInterval(refresh, REFRESH_MS);
    const t = setInterval(tick, TICK_MS);
    return () => { cancelled = true; clearInterval(r); clearInterval(t); };
  }, [signedIn]);
}