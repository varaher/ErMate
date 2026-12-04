/**
 * Team invite link kept across sign-up, email verification and app switches (4 Dec 2026). NEW FILE.
 * Before, the link lived only in this browser TAB (sessionStorage): opening it in WhatsApp's browser, then
 * signing in to ErMate in Chrome or the installed app — or verifying email in a new tab — lost it, and the
 * doctor never got to "Request to join". Now kept in localStorage for 7 days, cleared only when the server
 * says the link is invalid / used up, or the doctor closes it. Never cleared by a network failure.
 */
const KEY = "ermate_pending_invite_v2";
const OLD_TOKEN = "ermate_pending_invite_token";
const OLD_HOSPITAL = "ermate_pending_invite_hospital";
const DAYS7 = 7 * 86400000;

type Store = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void };
const safe = (fn: () => Store | undefined): Store | null => { try { return fn() || null; } catch { return null; } };
const local = () => safe(() => (typeof localStorage !== "undefined" ? localStorage : undefined));
const session = () => safe(() => (typeof sessionStorage !== "undefined" ? sessionStorage : undefined));

export function savePendingInvite(token: string, hospital = "", now = Date.now()) {
  const t = String(token || "").trim();
  if (!t) return;
  try { local()?.setItem(KEY, JSON.stringify({ token: t, hospital, savedAt: now })); } catch { /* private mode */ }
  try { session()?.setItem(OLD_TOKEN, t); if (hospital) session()?.setItem(OLD_HOSPITAL, hospital); } catch { /* ignore */ }
}

export function loadPendingInvite(now = Date.now()): { token: string; hospital: string } | null {
  try {
    const raw = local()?.getItem(KEY);
    if (raw) {
      const v = JSON.parse(raw);
      if (v?.token && now - Number(v.savedAt || 0) < DAYS7) return { token: String(v.token), hospital: String(v.hospital || "") };
      local()?.removeItem(KEY);
    }
  } catch { /* ignore */ }
  const old = session()?.getItem(OLD_TOKEN);
  return old ? { token: old, hospital: session()?.getItem(OLD_HOSPITAL) || "" } : null;
}

export function clearPendingInvite() {
  try { local()?.removeItem(KEY); } catch { /* ignore */ }
  try { session()?.removeItem(OLD_TOKEN); session()?.removeItem(OLD_HOSPITAL); } catch { /* ignore */ }
}