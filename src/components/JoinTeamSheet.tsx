import React, { useCallback, useEffect, useState } from "react";
import { Users, X, CheckCircle2, AlertCircle, Loader2 } from "lucide-react";
import { previewInvite, getJoinStatus, requestToJoin, cancelJoinRequest, InviteCard, JoinStatus } from "../services/teamInviteService";
import { TEAM_ROLE_OPTIONS } from "../lib/teamRoles";

/**
 * Join a team from an invite link — as simple as joining a WhatsApp community (4 Dec 2026). NEW FILE.
 * One screen: the team card (name, hospital, members, admin), the doctor's designation, one button.
 * Works by TEAM ID (never by hospital name). Shows "sent" only after the server confirms the request for
 * THIS team. Already asked / already a member / asked another team: says so, with the safe next step.
 * The Team Admin still approves every request.
 */
interface Props {
  token: string;
  defaultRole?: string;
  onClose: (forget: boolean) => void;   // forget = the link is done with (joined / invalid / declined)
  onOpenTeam: () => void;
  onChanged?: () => void;               // membership changed: refresh the app's team state
}

const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }) : "");

export default function JoinTeamSheet({ token, defaultRole = "", onClose, onOpenTeam, onChanged }: Props) {
  const [card, setCard] = useState<InviteCard | null>(null);
  const [loadError, setLoadError] = useState<{ kind: "invalid" | "network"; error: string } | null>(null);
  const [status, setStatus] = useState<JoinStatus | null>(null);
  const [myTeamName, setMyTeamName] = useState("");
  const [role, setRole] = useState(() => TEAM_ROLE_OPTIONS.find((r) => r.toLowerCase() === String(defaultRole).toLowerCase() && r !== "HOD") || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // P1-9 (15 Dec 2026): the team card loaded but "am I already in it?" failed. Show a retry under the
  // card instead of an error banner above it plus a spinner that never stops.
  const [statusError, setStatusError] = useState("");

  const load = useCallback(async () => {
    setLoadError(null); setError(""); setStatusError("");
    const p = await previewInvite(token);
    if (p.ok === false) { setCard(null); setStatus(null); setLoadError({ kind: p.kind, error: p.error }); return; }
    setCard(p.card);
    try {
      const s = await getJoinStatus(token);
      setStatus(s.status); setMyTeamName(s.myTeamName);
    } catch (e: any) {
      setStatus(null);
      setStatusError(e?.message || "Unable to confirm your membership. Please try again.");
    }
  }, [token]);
 useEffect(() => {
  void load();
}, [load]);

// Keep approval status synchronized while waiting.
// Stop polling when the screen closes or status changes.
useEffect(() => {
  if (status !== "pending_here") return;

  let cancelled = false;
  let checking = false;

  const checkApproval = async () => {
    if (checking || cancelled) return;

    checking = true;

    try {
      const latest = await getJoinStatus(token);

      if (cancelled) return;

      setStatus(latest.status);
      setMyTeamName(latest.myTeamName);
      setError("");

      if (latest.status !== "pending_here") {
        onChanged?.();
      }

    } catch {
      if (!cancelled) {
        setError(
          "Unable to check the latest approval status. Your request has not been cancelled."
        );
      }

    } finally {
      checking = false;
    }
  };

  const timer = setInterval(() => {
    void checkApproval();
  }, 15000);

  return () => {
    cancelled = true;
    clearInterval(timer);
  };

}, [status, token, onChanged]);

const send = async () => {
    if (!card || !role) return;
    setBusy(true); setError("");
    try {
      const r = await requestToJoin(token, role.toLowerCase(), card.teamId);
      setStatus(r.outcome === "already_member" ? "member_here" : "pending_here");
      onChanged?.();
    } catch (e: any) {
      if (e?.code === "PENDING_OTHER") { setStatus("pending_other"); setMyTeamName(e.otherTeam || myTeamName); }
      else if (e?.code === "MEMBER_OTHER") setStatus("member_other");
      else setError(e?.message || "Could not send the request. Try again.");
    } finally { setBusy(false); }
  };
  const cancelOther = async () => {
    setBusy(true); setError("");
    try { await cancelJoinRequest(); setStatus("none"); setMyTeamName(""); onChanged?.(); }
    catch (e: any) { setError(e?.message || "Could not cancel."); }
    finally { setBusy(false); }
  };
  const cancelHere = async () => {
    setBusy(true); setError("");
    try { await cancelJoinRequest(); setStatus("none"); onChanged?.(); }
    catch (e: any) { setError(e?.message || "Could not cancel."); }
    finally { setBusy(false); }
  };

  const btn = "w-full min-h-[48px] rounded-2xl text-sm font-bold disabled:opacity-50";
  return (
    <div className="fixed inset-0 z-[90] bg-slate-900/50 flex items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true" aria-label="Join team" data-testid="join-team-sheet">
      <div className="w-full sm:max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-6 pb-24 sm:pb-6 space-y-5 max-h-[92vh] overflow-y-auto">
        <div className="flex justify-end -mt-2 -mr-2">
          <button type="button" onClick={() => onClose(status === "member_here" || loadError?.kind === "invalid")} aria-label="Close" className="p-2 rounded-full text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"><X className="w-5 h-5" /></button>
        </div>

        {!card && !loadError && <div className="py-10 flex justify-center"><Loader2 className="w-7 h-7 animate-spin text-emerald-500" /></div>}

        {loadError && (
          <div className="text-center space-y-3 py-4">
            <AlertCircle className="w-10 h-10 mx-auto text-rose-500" />
            <p className="text-base font-bold text-slate-900 dark:text-white">{loadError.kind === "invalid" ? "This invite link can't be used" : "Couldn't open the invite"}</p>
            <p className="text-sm text-slate-500">{loadError.error}{loadError.kind === "invalid" ? " Ask your Team Admin for a new link." : ""}</p>
            {loadError.kind === "network" && <button type="button" onClick={load} className={`${btn} bg-emerald-600 text-white`}>Try again</button>}
          </div>
        )}

        {card && (
          <>
            <div className="text-center space-y-2">
              <div className="w-16 h-16 mx-auto rounded-2xl bg-emerald-100 dark:bg-emerald-900/40 flex items-center justify-center"><Users className="w-8 h-8 text-emerald-700 dark:text-emerald-300" /></div>
              <h2 className="text-xl font-black text-slate-900 dark:text-white">{card.teamName}</h2>
              {card.hospitalName && card.hospitalName !== card.teamName && <p className="text-sm text-slate-600 dark:text-slate-300">{card.hospitalName}</p>}
              <p className="text-xs text-slate-500">
                {card.department ? `${card.department} · ` : ""}{card.memberCount} member{card.memberCount === 1 ? "" : "s"}{card.adminName ? ` · Admin: ${card.adminName}` : ""}
              </p>
              {(card.expiresAt || card.usesLeft !== null) && (
                <p className="text-[11px] text-slate-400">Link valid{card.expiresAt ? ` till ${fmtDate(card.expiresAt)}` : ""}{card.usesLeft !== null ? ` · ${card.usesLeft} join${card.usesLeft === 1 ? "" : "s"} left` : ""}</p>
              )}
            </div>

            {status === null && !statusError && <div className="flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-slate-400" /></div>}
            {status === null && statusError && (
              <div className="text-center space-y-2" role="alert">
                <p className="text-sm text-slate-600 dark:text-slate-300">{statusError}</p>
                <button type="button" onClick={load} className={`${btn} bg-emerald-600 text-white`}>Try again</button>
              </div>
            )}

            {status === "none" && (
              <div className="space-y-3">
                <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200" htmlFor="join-role">Your designation</label>
                <select id="join-role" value={role} onChange={(e) => setRole(e.target.value)} className="w-full min-h-[48px] px-3 rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm">
                  <option value="">Choose…</option>
                  {TEAM_ROLE_OPTIONS.filter((r) => r !== "HOD").map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
                <button type="button" onClick={send} disabled={busy || !role} className={`${btn} bg-emerald-600 text-white`}>{busy ? "Sending…" : "Request to join"}</button>
                <p className="text-xs text-center text-slate-500">The Team Admin approves new members. You'll see the team as soon as they do.</p>
              </div>
            )}

            {status === "pending_here" && (
              <div className="text-center space-y-3" data-testid="join-pending">
                <CheckCircle2 className="w-10 h-10 mx-auto text-emerald-500" />
                <p className="text-base font-bold text-slate-900 dark:text-white">Request sent</p>
                <p className="text-sm text-slate-500">Waiting for {card.adminName || "the Team Admin"} to approve. You'll get a notification in ErMate.</p>
                <button
  type="button"
  disabled={busy}
  onClick={async () => {
    setBusy(true);

    try {
      const result = await getJoinStatus(token);

      setStatus(result.status);
      setMyTeamName(result.myTeamName);
      setError("");

      onChanged?.();

    } catch (e: any) {
      setError(
        e?.message ||
        "Could not check approval status."
      );

    } finally {
      setBusy(false);
    }
  }}
  className={`${btn} border border-indigo-300 text-indigo-600`}
>
  {busy ? "Checking…" : "Check approval status"}
</button>

<button
  type="button"
  onClick={() => onClose(false)}
  className={`${btn} bg-slate-900 dark:bg-white text-white dark:text-slate-900`}
>
  OK
</button>

<button
  type="button"
  onClick={cancelHere}
  disabled={busy}
  className="text-xs font-semibold text-rose-600"
>
  Cancel request
</button>

              </div>
            )}

            {status === "member_here" && (
              <div className="text-center space-y-3">
                <CheckCircle2 className="w-10 h-10 mx-auto text-emerald-500" />
                <p className="text-base font-bold text-slate-900 dark:text-white">You're in this team</p>
                <button type="button" onClick={() => { onClose(true); onOpenTeam(); }} className={`${btn} bg-emerald-600 text-white`}>Open team</button>
              </div>
            )}

            {status === "pending_other" && (
              <div className="space-y-3">
                <p className="text-sm text-slate-700 dark:text-slate-200 text-center">You already asked to join <b>{myTeamName || "another team"}</b>. You can wait for that one, or cancel it and ask to join <b>{card.teamName}</b> instead.</p>
                <button type="button" onClick={cancelOther} disabled={busy} className={`${btn} bg-amber-600 text-white`}>{busy ? "Cancelling…" : `Cancel that request`}</button>
                <button type="button" onClick={() => onClose(false)} className={`${btn} border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200`}>Keep it</button>
              </div>
            )}

            {status === "member_other" && (
              <div className="space-y-3 text-center">
                <p className="text-sm text-slate-700 dark:text-slate-200">You're a member of <b>{myTeamName || "another team"}</b>. A doctor can be in one team at a time.</p>
                <p className="text-xs text-slate-500">To move, leave that team from Team, then open this link again.</p>
                <button type="button" onClick={() => onClose(false)} className={`${btn} border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200`}>OK</button>
              </div>
            )}

            {error && <p className="text-sm text-center text-rose-600">{error}</p>}
          </>
        )}
      </div>
    </div>
  );
}