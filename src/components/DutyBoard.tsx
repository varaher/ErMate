import React, { useCallback, useEffect, useState } from "react";
import { Activity, RefreshCw } from "lucide-react";
import { BoardRow, DutyBoardData, OverrideStatus, clearDutyOverride, fetchDutyBoard, setDutyOverride } from "../services/dutyBoardService";

/**
 * Duty board (Rota Part 2 · Step 3, 3 Dec 2026). NEW FILE.
 * Built from the SENT rota (who is scheduled) and each doctor's own check-in (who is actually on duty).
 * Being scheduled never marks anyone present. Team Admin / HOD / Rota Manager can mark a doctor
 * Present / Absent / Off duty for a set time with a reason — this changes only the board, never the rota.
 */

const card = "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl";
const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });
const fmtDayTime = (iso: string) => new Date(iso).toLocaleString("en-IN", { weekday: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });

const STATUS: Record<BoardRow["status"], { label: string; cls: string }> = {
  checked_in: { label: "Checked in", cls: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-300 dark:border-emerald-800" },
  awaiting: { label: "Awaiting check-in", cls: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/30 dark:text-amber-300 dark:border-amber-800" },
  checked_out: { label: "Checked out", cls: "bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700" },
  unscheduled_checked_in: { label: "Checked in · not on rota", cls: "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/30 dark:text-sky-300 dark:border-sky-800" },
  upcoming: { label: "Upcoming", cls: "bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/30 dark:text-indigo-300 dark:border-indigo-800" },
  off: { label: "Off duty", cls: "bg-slate-50 text-slate-500 border-slate-200 dark:bg-slate-900 dark:text-slate-400 dark:border-slate-700" },
};
const OVERRIDE_LABEL: Record<OverrideStatus, string> = { present: "Marked present", absent: "Marked absent", off: "Marked off duty" };

export function DutyBoard({ onCounts }: { onCounts?: (c: DutyBoardData["counts"] | null) => void }) {
  const [data, setData] = useState<DutyBoardData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState<string>("");
  const [showOff, setShowOff] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const d = await fetchDutyBoard();
      setData(d); setError(""); onCounts?.(d.counts);
    } catch (e: any) {
      // Left the team / removed / signed in as someone else: never keep showing the old team's board.
      if (e?.status === 401 || e?.status === 403) { setData(null); onCounts?.(null); }
      setError(e?.message || "Could not load the duty board.");
    } finally { setLoading(false); }
  }, [onCounts]);

  useEffect(() => {
    load();
    const onVis = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", onVis);
    const t = setInterval(() => { if (document.visibilityState === "visible") load(); }, 2 * 60 * 1000);
    return () => { document.removeEventListener("visibilitychange", onVis); clearInterval(t); };
  }, [load]);

  const byUid = new Map((data?.rows || []).map((r) => [r.uid, r]));
  // TEAM-A11 step 2: an off-rota doctor with an unlinked check-in is listed under "Also", not hidden in off duty.
  const others = (data?.rows || []).filter((r) => r.effective === "unscheduled_checked_in" || r.effective === "upcoming" || (r.effective === "off" && r.unlinkedCheckIn));
  const off = (data?.rows || []).filter((r) => r.effective === "off" && !r.unlinkedCheckIn);

  return (
    <div className={`${card} p-4 md:p-5 space-y-3`} data-testid="duty-board">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity className="w-4 h-4 text-emerald-500" />
          <h2 className="text-sm font-bold text-slate-900 dark:text-white">Duty board</h2>
          {data && <span className="text-[11px] text-slate-400">{fmtTime(data.now)}</span>}
        </div>
        <button type="button" onClick={load} disabled={loading} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50" aria-label="Refresh duty board">
          <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      {error && !data && <p className="text-xs text-rose-600">{error}</p>}
      {error && data && <p className="text-[11px] text-amber-600">Offline or could not refresh — showing the board from {fmtTime(data.now)}.</p>}
      {!data && !error && <p className="text-xs text-slate-400">Loading…</p>}

      {data && (
        <>
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="p-2 rounded-xl bg-slate-50 dark:bg-slate-950"><div className="text-lg font-black text-slate-900 dark:text-white">{data.counts.scheduledNow}</div><div className="text-[10px] text-slate-500">Scheduled now</div></div>
            <div className="p-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/20"><div className="text-lg font-black text-emerald-700 dark:text-emerald-300">{data.counts.checkedIn}</div><div className="text-[10px] text-slate-500">Checked in</div></div>
            <div className="p-2 rounded-xl bg-amber-50 dark:bg-amber-950/20"><div className="text-lg font-black text-amber-700 dark:text-amber-300">{data.counts.awaiting}</div><div className="text-[10px] text-slate-500">Not checked in</div></div>
          </div>

          {data.groups.length === 0 && (
            <p className="text-xs text-slate-500">Nobody is scheduled right now. Duties appear here when the rota is sent.</p>
          )}
          {data.groups.map((g) => (
            <div key={`${g.shiftType}${g.startIso}`} className="space-y-1">
              <p className="text-[11px] font-bold text-slate-700 dark:text-slate-200">{g.shiftType} · {fmtTime(g.startIso)} – {fmtTime(g.endIso)}</p>
              {g.uids.map((u) => byUid.get(u)).filter(Boolean).map((r) => (
                <Row key={r!.uid} r={r!} canEdit={data.canOverride} editing={editing === r!.uid} onEdit={setEditing} onDone={() => { setEditing(""); load(); }} />
              ))}
            </div>
          ))}

          {others.length > 0 && (
            <div className="space-y-1">
              <p className="text-[11px] font-bold text-slate-700 dark:text-slate-200">Also</p>
              {others.map((r) => <Row key={r.uid} r={r} canEdit={data.canOverride} editing={editing === r.uid} onEdit={setEditing} onDone={() => { setEditing(""); load(); }} />)}
            </div>
          )}

          {off.length > 0 && (
            <div className="space-y-1">
              <button type="button" onClick={() => setShowOff((v) => !v)} className="text-[11px] font-semibold text-blue-600">{showOff ? "Hide" : "Show"} off duty ({off.length})</button>
              {showOff && off.map((r) => <Row key={r.uid} r={r} canEdit={data.canOverride} editing={editing === r.uid} onEdit={setEditing} onDone={() => { setEditing(""); load(); }} />)}
            </div>
          )}

          {(data.counts.unlinkedCheckIn || 0) > 0 && (
            <p className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/20 rounded-xl px-2.5 py-1.5" data-testid="duty-unlinked-note">
              {data.counts.unlinkedCheckIn} check-in{data.counts.unlinkedCheckIn === 1 ? " is" : "s are"} not linked to this team (started before the update or in personal mode). Ask them to end and start their duty again, or mark them present.
            </p>
          )}
          <p className="text-[10px] text-slate-400">Scheduled = on the sent rota. Checked in = the doctor started their duty in ErMate. Being on the rota does not mark anyone present.</p>
        </>
      )}
    </div>
  );
}

function Row({ r, canEdit, editing, onEdit, onDone }: { r: BoardRow; canEdit: boolean; editing: boolean; onEdit: (uid: string) => void; onDone: () => void }) {
  const st = STATUS[r.effective];
  const marked = !!r.override && r.effective !== r.status;
  const [status, setStatus] = useState<OverrideStatus>("present");
  const [reason, setReason] = useState("");
  const [hours, setHours] = useState(r.duty && Date.parse(r.duty.endIso) > Date.now() ? "shift" : "4");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const save = async () => {
    setBusy(true); setErr("");
    try {
      const exp = hours === "shift" && r.duty ? r.duty.endIso : new Date(Date.now() + Number(hours) * 3600_000).toISOString();
      await setDutyOverride(r.uid, status, reason, exp);
      onDone();
    } catch (e: any) { setErr(e?.message || "Could not save."); } finally { setBusy(false); }
  };
  const clear = async () => {
    setBusy(true); setErr("");
    try { await clearDutyOverride(r.uid); onDone(); } catch (e: any) { setErr(e?.message || "Could not save."); } finally { setBusy(false); }
  };

  return (
    <div className="p-2 rounded-xl border border-slate-100 dark:border-slate-800 space-y-1">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">{r.name}</p>
          {r.designation && <p className="text-[10px] text-slate-500 truncate">{r.designation}</p>}
        </div>
        <span className={`shrink-0 text-[10px] font-bold px-2 py-0.5 rounded-full border ${st.cls}`}>{st.label}{marked ? " · marked" : ""}</span>
      </div>
      {r.effective === "upcoming" && r.duty && <p className="text-[10px] text-slate-500">{r.duty.shiftType} from {fmtDayTime(r.duty.startIso)}</p>}
      {r.checkedInAt && <p className="text-[10px] text-slate-500">Checked in {fmtTime(r.checkedInAt)}</p>}
      {r.checkedOutAt && <p className="text-[10px] text-slate-500">Checked out {fmtTime(r.checkedOutAt)}</p>}
      {r.unlinkedCheckIn && !r.override && <p className="text-[10px] text-amber-700 dark:text-amber-300">Checked in, but not linked to this team — end and start duty again.</p>}
      {r.override && (
        <p className="text-[10px] text-purple-700 dark:text-purple-300">
          {OVERRIDE_LABEL[r.override.status]}{r.override.byName ? ` by ${r.override.byName}` : ""} — {r.override.reason} (until {fmtTime(r.override.expiresAt)}){marked ? ` · ErMate shows: ${STATUS[r.status].label}` : ""}
          {canEdit && <button type="button" onClick={clear} disabled={busy} className="ml-2 underline">Remove</button>}
        </p>
      )}
      {canEdit && !editing && <button type="button" onClick={() => onEdit(r.uid)} className="text-[10px] font-semibold text-blue-600">Mark status…</button>}
      {canEdit && editing && (
        <div className="space-y-1.5 pt-1">
          <div className="flex gap-1">
            {(["present", "absent", "off"] as OverrideStatus[]).map((s) => (
              <button key={s} type="button" onClick={() => setStatus(s)} className={`flex-1 text-[10px] font-bold px-2 py-1 rounded-lg border ${status === s ? "bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900" : "border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300"}`}>
                {s === "present" ? "Present" : s === "absent" ? "Absent" : "Off duty"}
              </button>
            ))}
          </div>
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="Reason (e.g. covering for Dr X)" className="w-full text-[11px] px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent" />
          <div className="flex items-center gap-2">
            <select value={hours} onChange={(e) => setHours(e.target.value)} className="text-[11px] px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent">
              {r.duty && Date.parse(r.duty.endIso) > Date.now() && <option value="shift">Until this duty ends</option>}
              <option value="2">For 2 hours</option>
              <option value="4">For 4 hours</option>
              <option value="12">For 12 hours</option>
            </select>
            <button type="button" onClick={save} disabled={busy || reason.trim().length < 3} className="text-[11px] font-bold px-3 py-1 rounded-lg bg-emerald-600 text-white disabled:opacity-50">Save</button>
            <button type="button" onClick={() => onEdit("")} className="text-[11px] text-slate-500">Cancel</button>
          </div>
          <p className="text-[10px] text-slate-400">Changes only the board, not the rota. Saved with your name.</p>
        </div>
      )}
      {err && <p className="text-[10px] text-rose-600">{err}</p>}
    </div>
  );
}