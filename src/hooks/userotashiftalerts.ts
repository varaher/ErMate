import { useEffect, useRef } from "react";
import { auth } from "../firebase";
import { refreshMyShifts, resetMyShifts, getMyShiftsState } from "../services/rotashifts";
import { pingDue, shiftNoticeText } from "../lib/rotasync";

type Notify = (title: string, message: string, type?: "info" | "success" | "warning", linkView?: string, actionKey?: string) => void;

const REFRESH_MS = 5 * 60 * 1000;
const TICK_MS = 30 * 1000;
/** ROTA-06/13: after this long without a successful refresh, old shifts are not used for reminders
 *  (two missed 5-minute refreshes + margin). */
const STALE_AFTER_MS = 12 * 60 * 1000;

// ROTA-06 (3 Dec 2026): reminder memory is kept per account, so two doctors on one device never
// silence or repeat each other's reminders.
const pingedKey = (uid: string) => `ermate_rota_pinged:${uid}`;
const seenKey = (uid: string) => `ermate_rota_seen_publish:${uid}`;

function readPinged(uid: string): string[] {
  try { const a = JSON.parse(localStorage.getItem(pingedKey(uid)) || "[]"); return Array.isArray(a) ? a.slice(-200) : []; } catch { return []; }
}

/**
 * While ErMate is open: tells the doctor when their rota was sent or changed (including a duty moved or
 * cancelled), and pings 30 minutes before each shift. Only the doctor's CURRENT team's duties are used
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
        const { shifts, latestPublishedAt } = st;
        if (latestPublishedAt) {
          let seen = "";
          try { seen = localStorage.getItem(seenKey(uid)) || ""; } catch { /* ignore */ }
          if (latestPublishedAt > seen) {
            const next = shifts.find((s) => Date.parse(s.startIso) > Date.now());
            const when = next ? new Date(next.startIso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }) : "";
            notifyRef.current(
              "Your rota is updated",
              next ? `Next shift: ${next.shiftType}, ${when}.` : "Some of your duties changed. Open Team to see your shifts.",
              "info", "more",
            );
            try { localStorage.setItem(seenKey(uid), latestPublishedAt); } catch { /* ignore */ }
          }
        }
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
      const pinged = readPinged(uid);
      let changed = false;
      for (const s of st.shifts) {
        const start = Date.parse(s.startIso);
        if (pingDue(start, now) && !pinged.includes(s.id + "|" + s.startIso)) {
          const t = shiftNoticeText(s.shiftType, start, now);
          notifyRef.current(t.title, t.message, "warning", "more");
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