import React, { useEffect, useRef, useState } from "react";
import { X, FileSpreadsheet, Loader2, CalendarCheck, AlertCircle, CheckCircle2, Copy, Upload } from "lucide-react";
import { authenticateGoogleWorkspace, getRecentSpreadsheets, getSpreadsheetData, WorkspaceError } from "../../services/googleWorkspace";
import { authenticatedFetch } from "../../services/authenticatedFetch";
import { publishRota, previewRota, RotaPublishCounts, RotaPreview } from "../../services/rotashifts";
import { syncRotaCalendar } from "../../services/rotaCalendarSync";
import { dateWindows, istDateKeyClient as istDateKey } from "../../lib/rotaPlanner";
import { normalizeShift, ROTA_PING_LEAD_MIN, SAMPLE_ROTA_TSV, RotaShift } from "../../lib/rotasync";
import { classifyRotaFile, rotaFileProblem, xlsxToRows, xlsxSheetNames, csvToRows, rowsToRotaText } from "../../lib/rotaupload";
import { parseGrid, gridToShifts, monthHint, nameKey, normCode, ParsedGrid, GridSlot } from "../../lib/rotaGrid";

interface Props {
  onClose: () => void;
  onSuccess: (count: number) => void;
  teamMembers: { email: string; name: string }[];
  /** 4 Dec 2026: the team's shift timings with their short forms (universal grid rota reading). */
  shifts?: any[];
  /** Team Admin / HOD / Rota Manager: meanings of new short forms and names are saved for next month. */
  canEditSettings?: boolean;
}

type Step = "choose" | "guide" | "auth" | "select" | "tab" | "parsing" | "review" | "syncing" | "done";
interface Row { shift: any; matchedEmail: string | null; matchedName: string | null; clean: RotaShift | null }
interface Problem { title: string; body: string }

function toProblem(err: any, fallbackTitle: string): Problem {
  if (err instanceof WorkspaceError) return { title: err.title, body: err.message };
  return { title: fallbackTitle, body: err?.message || "Please try again." };
}

export function WorkspaceRotaSyncModal({ onClose, onSuccess, teamMembers, shifts = [], canEditSettings = false }: Props) {
  const [loading, setLoading] = useState(false);
  const [spreadsheets, setSpreadsheets] = useState<any[]>([]);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [step, setStep] = useState<Step>("choose");
  const [source, setSource] = useState<"upload" | "google">("google");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState(0);
  const [total, setTotal] = useState(0);
  const [validatedRows, setValidatedRows] = useState<Row[]>([]);
  const [confirmedToken, setConfirmedToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [result, setResult] = useState<{ invites: number; attempted: number; saved: number; doctors: number; calendarNote: string; saveNote: string; counts?: RotaPublishCounts } | null>(null);
  // ROTA-10/11: what sending will change (checked on the server's read-only preview), and — only if the
  // admin ticks it AND picks dates — which dates to replace. Default: add / update only, nothing removed.
  const [replaceRange, setReplaceRange] = useState(false);
  const [rangeFrom, setRangeFrom] = useState("");
  const [rangeTo, setRangeTo] = useState("");
  const [preview, setPreview] = useState<(RotaPreview & { key: string }) | { key: string; error: string } | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [previewNonce, setPreviewNonce] = useState(0);

  // ── Universal grid rota (4 Dec 2026): names × dates × the hospital's own short forms ──
  const slots: GridSlot[] = React.useMemo(() => (shifts || []).map((s: any) => ({
    id: String(s?.id || ""), name: String(s?.name || ""), offDuty: s?.offDuty === true || /off/i.test(String(s?.time || "")) && !s?.start,
    start: s?.start || (String(s?.time || "").match(/(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})/)?.[1] || ""),
    end: s?.end || (String(s?.time || "").match(/(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})/)?.[2] || ""),
    codes: Array.isArray(s?.codes) ? s.codes : [],
  })), [shifts]);
  const [grid, setGrid] = useState<ParsedGrid | null>(null);
  const [rotaSettings, setRotaSettings] = useState<{ codes: Record<string, string>; aliases: Record<string, string> }>({ codes: {}, aliases: {} });
  const [newCodes, setNewCodes] = useState<Record<string, string>>({});     // code -> slot id | "off" | "ignore"
  const [newAliases, setNewAliases] = useState<Record<string, string>>({}); // name key -> email | "" (not in team)
  const [tabs, setTabs] = useState<{ names: string[]; bytes: Uint8Array; pick: number } | null>(null);
  useEffect(() => {
    authenticatedFetch("/api/team/rota/settings").then(r => r.ok ? r.json() : null).then(d => { if (d) setRotaSettings({ codes: d.codes || {}, aliases: d.aliases || {} }); }).catch(() => {});
  }, []);
  const knownCodes = React.useMemo(() => [...new Set([...slots.flatMap(s => s.codes || []), ...Object.keys(rotaSettings.codes)].map(normCode))], [slots, rotaSettings]);
  const gridResult = React.useMemo(() => {
    if (!grid) return null;
    const codes: Record<string, string> = { ...rotaSettings.codes };
    for (const [c, v] of Object.entries(newCodes)) if (v && v !== "ignore") codes[c] = v;
    return gridToShifts(grid, slots, teamMembers, { codes, aliases: { ...rotaSettings.aliases, ...newAliases } });
  }, [grid, slots, teamMembers, rotaSettings, newCodes, newAliases]);
  const unresolvedCodes = (gridResult?.unknownCodes || []).filter(u => !newCodes[u.code]);
  const undecidedNames = (gridResult?.unmatchedNames || []).filter(n => newAliases[nameKey(n.name)] === undefined);
  useEffect(() => {
    if (!gridResult) return;
    setValidatedRows(gridResult.shifts.map(s => {
      const clean = normalizeShift({ doctorEmail: s.doctorEmail, shiftType: s.shiftType, startIso: s.startIso, endIso: s.endIso });
      return { shift: { doctorName: s.doctorName, shiftType: `${s.shiftType} (${s.code}) · ${s.date}`, doctorEmail: s.doctorEmail }, matchedEmail: s.doctorEmail, matchedName: s.doctorName, clean };
    }));
  }, [gridResult]);
  /** Rows from a sheet / photo: a grid is read with the team's short forms; anything else goes to the AI list reader. */
  const readRows = async (rows: string[][], hint: string) => {
    const g = parseGrid(rows, hint);
    if (g && g.cells.length) { setGrid(g); return; }
    setGrid(null);
    await runParse({ csvData: rowsToRotaText(rows) });
  };
  const readTab = async (bytes: Uint8Array, index: number, name: string) => {
    setStep("parsing"); setLoading(true); setProblem(null);
    try {
      const rows = await xlsxToRows(bytes, index);
      if (rows.length === 0) throw new Error("That tab is empty. Choose the tab with this month's rota.");
      await readRows(rows, name);
      setStep("review");
    } catch (err: any) {
      setProblem(toProblem(err, "Could not read that tab."));
      setStep("tab");
    } finally { setLoading(false); }
  };

  const connect = async () => {
    setSource("google");
    setStep("auth");
    setLoading(true);
    setProblem(null);
    try {
      const token = await authenticateGoogleWorkspace();
      const files = await getRecentSpreadsheets(token);
      setSpreadsheets(files);
      setStep("select");
    } catch (err: any) {
      setProblem(toProblem(err, "Could not connect to Google."));
      setStep("guide");
    } finally {
      setLoading(false);
    }
  };

  const copySample = async () => {
    try {
      await navigator.clipboard.writeText(SAMPLE_ROTA_TSV);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setProblem({ title: "Could not copy.", body: "Your browser blocked copying. Type the six column names yourself: Date, Shift, Doctor, Email, Start, End." });
    }
  };

  // Reads the rota (text from a sheet / CSV, or a photo / PDF) and builds the review list.
  const runParse = async (payload: { csvData?: string; image?: string; mimeType?: string }) => {
    const parseRes = await authenticatedFetch("/api/parse-rota", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, monthYear: new Date().toLocaleDateString() })
    });
    const parseData = await parseRes.json().catch(() => ({}));
    if (!parseData.success) throw new Error(parseData.error || "ErMate could not read that rota. Check it has the six columns and try again.");

    const shifts = parseData.shifts || [];
    if (shifts.length === 0) throw new Error("No shifts were found. Check the columns: Date, Shift, Doctor, Email, Start, End.");

    // An AI-read email is never trusted on its own: it must exactly match a real team member.
    const rosterByEmail = new Map(teamMembers.map(m => [m.email.toLowerCase().trim(), m.name]));
    const validated: Row[] = shifts.map((shift: any) => {
      const rawEmail = (shift.doctorEmail || "").toLowerCase().trim();
      const matchedName = rosterByEmail.get(rawEmail) || null;
      return { shift, matchedEmail: matchedName ? rawEmail : null, matchedName, clean: normalizeShift(shift) };
    });
    setValidatedRows(validated);
  };

  const handleSelectFile = async (fileId: string) => {
    setLoading(true);
    setProblem(null);
    setStep("parsing");
    try {
      const token = await authenticateGoogleWorkspace();
      const rows = await getSpreadsheetData(token, fileId);
      if (!rows.length) throw new Error("That sheet is empty. Add your rota on the first tab and try again.");
      await readRows(rows.map((r: any[]) => r.map((c: any) => String(c ?? ""))), String(spreadsheets.find(f => f.id === fileId)?.name || ""));
      setConfirmedToken(token);
      setStep("review");
    } catch (err: any) {
      setProblem(toProblem(err, "Could not read that sheet."));
      setStep("select");
    } finally {
      setLoading(false);
    }
  };

  // Photo: shrink to at most 1800 px and re-save as JPEG, so a phone photo stays small and readable.
  const photoToBase64 = async (file: File): Promise<string> => {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
    return dataUrl.split(",")[1] || "";
  };

  const fileToBase64 = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(",")[1] || "");
      r.onerror = () => reject(new Error("Could not read that file."));
      r.readAsDataURL(file);
    });

  const handleUpload = async (file: File) => {
    setProblem(null);
    const kind = classifyRotaFile(file.name, file.type);
    const bad = rotaFileProblem(kind, file.size);
    if (bad) { setProblem(bad); return; }
    setSource("upload");
    setGrid(null); setNewCodes({}); setNewAliases({}); setTabs(null);
    setLoading(true);
    setStep("parsing");
    try {
      if (kind === "xlsx") {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const names = await xlsxSheetNames(bytes).catch(() => [] as string[]);
        if (names.length > 1) {
          // one tab per month is common: suggest this month's (or next month's) tab, else the last tab
          const now = new Date(); const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
          const fits = (d: Date) => names.findIndex(n => { const h = monthHint(n); return h.month === d.getMonth() + 1 && (!h.year || h.year === d.getFullYear()); });
          const pick = [fits(now), fits(next)].find(i => i >= 0) ?? names.length - 1;
          setTabs({ names, bytes, pick });
          setStep("tab");
          return;
        }
        const rows = await xlsxToRows(bytes);
        if (rows.length === 0) throw new Error("No rows were found in that file.");
        await readRows(rows, `${names[0] || ""} ${file.name}`);
      } else if (kind === "csv") {
        const rows = csvToRows(await file.text());
        if (rows.length === 0) throw new Error("No rows were found in that file.");
        await readRows(rows, file.name);
      } else {
        // photo / PDF: the AI only TRANSCRIBES the table; the team's short forms decide what each cell means
        const b64 = kind === "pdf" ? await fileToBase64(file) : await photoToBase64(file).catch(() => { throw new Error("That photo could not be opened. Save it as a JPEG or PNG and try again."); });
        const mime = kind === "pdf" ? "application/pdf" : "image/jpeg";
        const tr = await authenticatedFetch("/api/parse-rota", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: "table", image: b64, mimeType: mime, knownCodes }) });
        const td = await tr.json().catch(() => ({}));
        const table: string[][] = Array.isArray(td?.table) ? td.table : [];
        const g = table.length ? parseGrid(table, `${td?.title || ""} ${file.name}`) : null;
        if (g && g.cells.length) setGrid(g);
        else { setGrid(null); await runParse({ image: b64, mimeType: mime }); }
      }
      setStep("review");
    } catch (err: any) {
      setProblem(toProblem(err, "Could not read that file."));
      setStep("choose");
    } finally {
      setLoading(false);
    }
  };

  const sendable = (r: Row) => !!r.matchedEmail && !!r.clean;

  const handleConfirmSync = async () => {
    if (source === "google" && !confirmedToken) return;
    if (!preview || "error" in preview || preview.key !== previewKey) return; // ROTA-10: only after a valid, current preview
    if (preview.replace && (preview.counts.cancelled + preview.counts.moved) > 0 && !confirmReplace) return;
    setStep("syncing");
    const rowsToSync = validatedRows.filter(sendable);
    setTotal(rowsToSync.length);
    setProgress(0);

    // ErMate's own rota is saved FIRST. ROTA-14: if that fails, NO Google Calendar invites are sent —
    // otherwise doctors would get Calendar invites that ErMate does not know about.
    let pub;
    try {
      pub = await publishRota(rowsToSync.map(r => r.clean as RotaShift), {
        replace: preview.replace, range: preview.range, expectedRevision: preview.revision,
      });
    } catch (e: any) {
      if (e?.code === "ROTA_CHANGED") {
        setProblem({ title: "The rota changed.", body: e.message });
        setPreview(null);
        setConfirmReplace(false);
        setPreviewNonce(n => n + 1); // check again
        setStep("review");
        return;
      }
      setResult({ invites: 0, attempted: 0, saved: 0, doctors: 0, calendarNote: "", saveNote: `${e?.message || "Could not save the rota in ErMate."} Nothing was sent${source === "google" ? " — no Calendar invites either" : ""}.`, counts: undefined });
      setStep("done");
      return;
    }

    // ROTA-18 + Part 2C: Calendar follows only what the SERVER saved. For the dates this send touched, the
    // admin's Google Calendar is reconciled with ErMate: new duty → invite; changed or given to another doctor
    // → the SAME event is updated; cancelled → its event is cancelled; unchanged → nothing; earlier failures
    // → retried. Rows the server rejected never get an invite.
    // Remember new short forms and names for next month (never blocks: the rota is already saved).
    if (canEditSettings && grid) {
      const codes = Object.fromEntries(Object.entries(newCodes).filter(([, v]) => v && v !== "ignore"));
      if (Object.keys(codes).length || Object.keys(newAliases).length) {
        authenticatedFetch("/api/team/rota/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ codes, aliases: newAliases }) }).catch(() => {});
      }
    }
    if (source !== "google" || !confirmedToken) {
      // Upload path: ErMate only, never Google Calendar.
      setProgress(rowsToSync.length);
      setResult({ invites: 0, attempted: 0, saved: pub.saved, doctors: pub.doctors, calendarNote: "", saveNote: "", counts: pub.counts });
      setStep("done");
      return;
    }
    const days = [
      ...pub.assignments.map(a => istDateKey(a.startIso)),
      ...(preview.toCancel || []).map(c => istDateKey(c.startIso)),
    ].filter(Boolean).sort();
    const nameOf = (email: string) => teamMembers.find(m => m.email.toLowerCase().trim() === email)?.name || email;
    let invites = 0, attempted = 0, firstCalendarError = "";
    if (days.length) {
      for (const win of dateWindows(days[0], days[days.length - 1], 60)) {
        try {
          const r = await syncRotaCalendar(confirmedToken, win.from, win.to, nameOf, (d, t) => { setTotal(t); setProgress(d); });
          invites += r.created + r.updated + r.cancelled;
          attempted += r.created + r.updated + r.cancelled + r.failed;
          if (!firstCalendarError) firstCalendarError = r.authExpired ? "Google sign-in expired — use Sync Google Calendar in the Rota planner to finish." : (r.firstError || r.linkSaveError);
        } catch (e: any) {
          if (!firstCalendarError) firstCalendarError = e?.message || "Could not reach Google Calendar.";
        }
      }
    }

    setResult({ invites, attempted, saved: pub.saved, doctors: pub.doctors, calendarNote: firstCalendarError, saveNote: "", counts: pub.counts });
    setStep("done");
  };

  const finish = () => {
    if (result) onSuccess(result.invites);
    else onClose();
  };

  const skipped = validatedRows.filter(r => !sendable(r)).length;
  const sendCount = validatedRows.filter(sendable).length;
  const doctorCount = new Set(validatedRows.filter(sendable).map(r => r.matchedEmail)).size;

  // ROTA-10: ask the server's read-only preview what sending would change. Sending is only allowed for the
  // exact rows + options that were previewed (the key), and carries the preview's revision (ROTA-15).
  const wantReplace = replaceRange && !!rangeFrom && !!rangeTo;
  const previewKey = step === "review"
    ? `${wantReplace ? `${rangeFrom}..${rangeTo}` : "add"}|${validatedRows.filter(sendable).map(r => `${(r.clean as RotaShift)?.doctorEmail}@${(r.clean as RotaShift)?.startIso}-${(r.clean as RotaShift)?.endIso}:${(r.clean as RotaShift)?.shiftType}`).join(",")}`
    : "";
  useEffect(() => {
    if (!previewKey || sendCount === 0) { setPreview(null); return; }
    if (replaceRange && !wantReplace) { setPreview(null); return; } // waiting for both dates
    let stop = false;
    setPreview(null);
    setConfirmReplace(false);
    const key = previewKey;
    previewRota(validatedRows.filter(sendable).map(r => r.clean as RotaShift), { replace: wantReplace, range: wantReplace ? { from: rangeFrom, to: rangeTo } : null })
      .then(p => { if (!stop) setPreview({ ...p, key }); })
      .catch(e => { if (!stop) setPreview({ key, error: [e?.message || "Could not check the changes.", ...((e?.conflicts || []) as string[]).slice(0, 8)].join(" • ") }); });
    return () => { stop = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewKey, replaceRange, previewNonce]);
  const okPreview = preview && !("error" in preview) && preview.key === previewKey ? preview : null;
  const removing = okPreview ? okPreview.counts.cancelled + okPreview.counts.moved : 0;
  const canSend = sendCount > 0 && !!okPreview && (!okPreview.replace || removing === 0 || confirmReplace) && unresolvedCodes.length === 0;
  const fmtDay = (d: string) => new Date(`${d}T00:00:00+05:30`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6">
      <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-lg bg-white dark:bg-slate-900 rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col max-h-[90vh]">
        <div className="px-6 py-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-slate-50/50 dark:bg-slate-900/50">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-emerald-100 dark:bg-emerald-900/30 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
              <CalendarCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-800 dark:text-white">Workspace Rota Sync</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">Send your rota. Doctors get ErMate reminders before each shift</p>
            </div>
          </div>
          <button onClick={onClose} aria-label="Close" className="p-2 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-full text-slate-400 transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 flex-1 overflow-y-auto">
          {problem && (
            <div role="alert" className="mb-5 p-4 bg-rose-50 dark:bg-rose-900/20 border border-rose-200 dark:border-rose-800 rounded-xl flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-bold text-rose-700 dark:text-rose-300">{problem.title}</p>
                <p className="text-sm text-rose-700 dark:text-rose-300 mt-0.5">{problem.body}</p>
              </div>
            </div>
          )}

          {step === "choose" && (
            <div className="space-y-3">
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv,.txt,.pdf,image/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) handleUpload(f);
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-full px-4 py-3 text-sm font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl transition-colors flex items-center justify-center gap-2"
              >
                <Upload className="w-4 h-4" />
                Upload rota file
              </button>
              <p className="text-xs text-center text-slate-500 dark:text-slate-400">
                Excel (.xlsx), CSV, PDF or a clear photo. No Google sign-in needed. Each row needs: date, shift, doctor, email, start and end time. A night shift that ends the next morning (20:00 to 08:00) is understood.
              </p>
              <button
                type="button"
                onClick={copySample}
                className="mx-auto flex items-center gap-1.5 text-xs font-bold text-purple-700 dark:text-purple-300 hover:underline"
              >
                <Copy className="w-3.5 h-3.5" />
                {copied ? "Copied. Paste it into a new sheet." : "Copy sample rota to paste into a sheet"}
              </button>
              <p className="text-center text-xs text-slate-400">or</p>
              <button
                type="button"
                onClick={() => { setProblem(null); setStep("guide"); }}
                className="w-full px-4 py-2.5 text-sm font-bold border border-slate-200 dark:border-slate-700 text-purple-700 dark:text-purple-300 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Use Google Sheets and send calendar invites
              </button>
              <p className="text-xs text-center text-slate-500 dark:text-slate-400">
                Needs Google permission. Google may show a warning until ErMate is verified.
              </p>
            </div>
          )}

          {step === "guide" && (
            <div className="space-y-4">
              <button type="button" onClick={() => { setProblem(null); setStep("choose"); }} className="text-xs font-bold text-slate-500 hover:underline">
                ← Back
              </button>
              <ol className="list-decimal pl-5 space-y-2 text-sm text-slate-700 dark:text-slate-200">
                <li>Keep your rota in a <b>Google Sheet</b>. An Excel file in Drive will not show up. Open it in Drive and choose File, Save as Google Sheets.</li>
                <li>Use these columns on the <b>first tab</b>. ErMate reads the first 100 rows.</li>
                <li>Each doctor's email must be the email they joined your team with.</li>
                <li>Tap Connect Google. On the Google screen, <b>tick Drive, Sheets and Calendar</b>.</li>
              </ol>
              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
                <table className="w-full text-[11px] text-left">
                  <thead className="bg-purple-50 dark:bg-purple-950/30 text-purple-700 dark:text-purple-300">
                    <tr><th className="px-2 py-1.5">Date</th><th className="px-2 py-1.5">Shift</th><th className="px-2 py-1.5">Doctor</th><th className="px-2 py-1.5">Email</th><th className="px-2 py-1.5">Start</th><th className="px-2 py-1.5">End</th></tr>
                  </thead>
                  <tbody className="text-slate-600 dark:text-slate-300">
                    <tr><td className="px-2 py-1">20 Nov</td><td className="px-2 py-1">Morning</td><td className="px-2 py-1">Dr A</td><td className="px-2 py-1">a@…</td><td className="px-2 py-1">08:00</td><td className="px-2 py-1">14:00</td></tr>
                    <tr><td className="px-2 py-1">20 Nov</td><td className="px-2 py-1">Night</td><td className="px-2 py-1">Dr B</td><td className="px-2 py-1">b@…</td><td className="px-2 py-1">20:00</td><td className="px-2 py-1">08:00</td></tr>
                  </tbody>
                </table>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">A night shift that ends the next morning (20:00 to 08:00) is understood.</p>
              <button
                type="button"
                onClick={copySample}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-purple-700 dark:text-purple-300 hover:underline"
              >
                <Copy className="w-3.5 h-3.5" />
                {copied ? "Copied. Paste it into a new Google Sheet." : "Copy sample rota to paste into a new sheet"}
              </button>
              <button
                type="button"
                onClick={connect}
                className="w-full px-4 py-3 text-sm font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl transition-colors"
              >
                {problem ? "Try again" : "Connect Google"}
              </button>
            </div>
          )}

          {step === "auth" && loading && (
            <div className="py-12 flex flex-col items-center justify-center text-center">
              <Loader2 className="w-10 h-10 text-emerald-500 animate-spin mb-4" />
              <p className="text-sm font-bold text-slate-600 dark:text-slate-300">Connecting to Google...</p>
              <p className="text-xs text-slate-500 mt-2">Finish the steps in the Google window.</p>
            </div>
          )}

          {step === "select" && (
            <div className="space-y-4">
              <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">Select your rota sheet from Drive:</p>
              {spreadsheets.length === 0 && !loading && (
                <div className="py-4 text-center text-sm text-slate-500 dark:text-slate-400 space-y-1">
                  <p className="font-bold">No Google Sheets found.</p>
                  <p>Your rota may be an Excel file. In Drive, open it and choose File, Save as Google Sheets. Then try again.</p>
                  <button type="button" onClick={connect} className="mt-2 px-4 py-2 text-sm font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl">Try again</button>
                </div>
              )}
              <div className="space-y-2">
                {spreadsheets.map(file => (
                  <button
                    key={file.id}
                    onClick={() => handleSelectFile(file.id)}
                    className="w-full flex items-center gap-3 p-4 rounded-xl border border-slate-200 dark:border-slate-800 hover:border-emerald-500 hover:bg-emerald-50 dark:hover:bg-emerald-950/20 transition-all text-left group"
                  >
                    <FileSpreadsheet className="w-6 h-6 text-emerald-600 dark:text-emerald-500 group-hover:scale-110 transition-transform" />
                    <span className="text-sm font-bold text-slate-700 dark:text-slate-200 flex-1 truncate">{file.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {step === "tab" && tabs && (
            <div className="space-y-3" data-testid="rota-tab-picker">
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">This file has {tabs.names.length} tabs. Which one is the rota to send?</p>
              <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
                {tabs.names.map((n, i) => (
                  <button key={i} type="button" onClick={() => readTab(tabs.bytes, i, n)}
                    className={`w-full text-left px-3 py-2.5 rounded-xl border text-sm font-semibold ${i === tabs.pick ? "border-emerald-500 bg-emerald-50 dark:bg-emerald-950/20 text-emerald-800 dark:text-emerald-200" : "border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200"}`}>
                    {n}{i === tabs.pick ? " · suggested" : ""}
                  </button>
                ))}
              </div>
            </div>
          )}

          {step === "review" && grid && gridResult && (
            <div className="space-y-3 p-3 rounded-xl border border-slate-200 dark:border-slate-800" data-testid="rota-grid-summary">
              <p className="text-xs text-slate-700 dark:text-slate-200">
                <b>Read as a grid:</b> {grid.names.length} names × {grid.dates.length} days ({grid.dates[0]} to {grid.dates[grid.dates.length - 1]}).
                {" "}{gridResult.shifts.length} duties · {gridResult.offCells} off / leave cells skipped.
              </p>
              {gridResult.unknownCodes.length > 0 && (
                <div className="space-y-1.5" data-testid="rota-unknown-codes">
                  <p className="text-xs font-bold text-amber-700 dark:text-amber-300">What do these short forms mean? ({unresolvedCodes.length} left)</p>
                  {gridResult.unknownCodes.map(u => (
                    <div key={u.code} className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono font-bold px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">{u.code}</span>
                      <span className="text-slate-500">{u.count}× (e.g. {u.example})</span>
                      <select value={newCodes[u.code] || ""} onChange={e => setNewCodes(p => ({ ...p, [u.code]: e.target.value }))}
                        className="ml-auto text-xs px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
                        <option value="">Choose…</option>
                        {slots.filter(s => !s.offDuty && s.start && s.end).map(s => <option key={s.id} value={s.id}>{s.name} ({s.start}–{s.end})</option>)}
                        <option value="off">Not a duty (off / leave)</option>
                        <option value="ignore">Skip these cells this time</option>
                      </select>
                    </div>
                  ))}
                  <p className="text-[10px] text-slate-500">Missing a shift (for example a 12-hour duty)? Add it in Shift timings with its short form, then upload again.{canEditSettings ? " Your answers are remembered for next month." : ""}</p>
                </div>
              )}
              {gridResult.unmatchedNames.length > 0 && (
                <div className="space-y-1.5" data-testid="rota-unmatched-names">
                  <p className="text-xs font-bold text-slate-700 dark:text-slate-200">Names not matched to your team</p>
                  {gridResult.unmatchedNames.map(n => (
                    <div key={n.name} className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-semibold">{n.name}</span>
                      <span className="text-slate-500">{n.cells} duties</span>
                      <select value={newAliases[nameKey(n.name)] ?? "?"} onChange={e => setNewAliases(p => ({ ...p, [nameKey(n.name)]: e.target.value }))}
                        className="ml-auto text-xs px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
                        <option value="?" disabled>Who is this?</option>
                        {teamMembers.map(m => <option key={m.email} value={m.email.toLowerCase()}>{m.name}</option>)}
                        <option value="">Not in the ErMate team (skip)</option>
                      </select>
                    </div>
                  ))}
                  <p className="text-[10px] text-slate-500">Their duties are not sent until you say who they are.</p>
                </div>
              )}
            </div>
          )}

          {step === "review" && (
            <div className="space-y-4">
              <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">
                Review before sending. Only doctors on your team, with a clear shift time, are sent.
              </p>
              <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                {validatedRows.map((row, idx) => {
                  const ok = sendable(row);
                  const why = !row.matchedEmail ? "✗ Not on team, skipped" : !row.clean ? "✗ Time unclear, skipped" : "✓ On your team";
                  return (
                    <div
                      key={idx}
                      className={`p-3 rounded-xl border flex items-center justify-between gap-3 text-sm ${
                        ok
                          ? "border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/20"
                          : "border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/20"
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="font-bold text-slate-800 dark:text-slate-100 truncate">
                          {row.shift.doctorName || "Unknown"} — {row.shift.shiftType || "Shift"}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                          {row.shift.doctorEmail || "No email read"}
                        </p>
                      </div>
                      <span className={`text-xs font-bold shrink-0 ${ok ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}`}>{why}</span>
                    </div>
                  );
                })}
              </div>
              {skipped > 0 && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {skipped} skipped. For a doctor not on your team, ask them to join with the team link using the same email as the sheet.
                </p>
              )}
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {source === "google"
                  ? <>{sendCount} shift{sendCount === 1 ? "" : "s"} for {doctorCount} doctor{doctorCount === 1 ? "" : "s"} will get a Google Calendar email and an ErMate reminder {ROTA_PING_LEAD_MIN} minutes before each shift.</>
                  : <>{sendCount} shift{sendCount === 1 ? "" : "s"} for {doctorCount} doctor{doctorCount === 1 ? "" : "s"} will get an ErMate notice and a reminder {ROTA_PING_LEAD_MIN} minutes before each shift.</>}
              </p>
              <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 space-y-1.5" data-testid="rota-change-preview">
                {okPreview ? (
                  <p className="text-xs text-slate-700 dark:text-slate-200">
                    <span className="font-bold">What changes{okPreview.range ? ` (${fmtDay(okPreview.range.from)} – ${fmtDay(okPreview.range.to)})` : ""}:</span>{" "}
                    {okPreview.counts.new} new · {okPreview.counts.changed} changed · {okPreview.counts.moved} moved · {okPreview.counts.cancelled} removed · {okPreview.counts.unchanged} unchanged
                  </p>
                ) : preview && "error" in preview ? (
                  <p className="text-xs text-rose-600">{preview.error}</p>
                ) : replaceRange && !wantReplace ? (
                  <p className="text-xs text-amber-600">Choose the first and last date to replace.</p>
                ) : (
                  <p className="text-xs text-slate-400">Checking what changes…</p>
                )}
                <label className="flex items-start gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                  <input type="checkbox" checked={replaceRange} disabled={skipped > 0 || undecidedNames.length > 0} onChange={e => {
                    setReplaceRange(e.target.checked);
                    if (e.target.checked && !rangeFrom && okPreview?.fileRange) { setRangeFrom(okPreview.fileRange.from); setRangeTo(okPreview.fileRange.to); }
                  }} className="mt-0.5" />
                  <span>
                    Replace the rota for chosen dates. Duties on those dates that are not in this file are cancelled and their
                    reminders stop. Leave unticked to only add and update duties.
                    {skipped > 0 && <span className="block text-amber-600">Not available: {skipped} row{skipped === 1 ? "" : "s"} could not be matched. Fix them first, or their duties would be wrongly cancelled.</span>}
                  </span>
                </label>
                {replaceRange && skipped === 0 && (
                  <div className="flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300" data-testid="rota-replace-range">
                    <span>From</span>
                    <input type="date" value={rangeFrom} onChange={e => setRangeFrom(e.target.value)} className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent" />
                    <span>to</span>
                    <input type="date" value={rangeTo} onChange={e => setRangeTo(e.target.value)} className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent" />
                  </div>
                )}
                {okPreview?.replace && removing > 0 && (
                  <div className="p-2 rounded-lg bg-rose-50 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-800 space-y-1" data-testid="rota-cancel-list">
                    <p className="text-[11px] font-bold text-rose-700 dark:text-rose-300">These {removing} dut{removing === 1 ? "y" : "ies"} will be cancelled:</p>
                    <ul className="max-h-28 overflow-y-auto text-[11px] text-rose-700 dark:text-rose-300 space-y-0.5">
                      {okPreview.toCancel.map((c, i) => (
                        <li key={i}>{teamMembers.find(m => m.email.toLowerCase() === c.doctorEmail)?.name || c.doctorEmail} · {c.shiftType || "Duty"} · {new Date(c.startIso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" })}{c.moved ? " (moved)" : ""}</li>
                      ))}
                    </ul>
                    <label className="flex items-center gap-2 text-[11px] font-semibold text-rose-700 dark:text-rose-300">
                      <input type="checkbox" checked={confirmReplace} onChange={e => setConfirmReplace(e.target.checked)} />
                      Yes, cancel these duties
                    </label>
                  </div>
                )}
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  onClick={onClose}
                  className="px-4 py-2 text-sm font-bold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={handleConfirmSync}
                  disabled={!canSend}
                  className="px-4 py-2 text-sm font-bold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-xl transition-colors"
                >
                  Send to {doctorCount} doctor{doctorCount === 1 ? "" : "s"}
                </button>
              </div>
            </div>
          )}

          {(step === "parsing" || step === "syncing") && (
            <div className="py-12 flex flex-col items-center justify-center text-center">
              <Loader2 className="w-10 h-10 text-emerald-500 animate-spin mb-6" />
              <h3 className="text-base font-bold text-slate-800 dark:text-white mb-2">
                {step === "parsing" ? "Reading your rota..." : source === "google" ? "Sending invites" : "Sending to your team"}
              </h3>
              {step === "syncing" && total > 0 && (
                <div className="w-full max-w-xs">
                  <div className="h-2 w-full bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden mb-2">
                    <div
                      className="h-full bg-emerald-500 transition-all duration-300"
                      style={{ width: `${(progress / total) * 100}%` }}
                    />
                  </div>
                  <p className="text-xs font-bold text-slate-500">{progress} of {total} processed</p>
                </div>
              )}
            </div>
          )}

          {step === "done" && result && (
            <div className="space-y-4">
              <div className={`p-4 rounded-xl border flex items-start gap-3 ${result.saveNote ? "bg-rose-50 dark:bg-rose-950/20 border-rose-200 dark:border-rose-800" : "bg-emerald-50 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-800"}`}>
                {result.saveNote
                  ? <AlertCircle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                  : <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />}
                <div className="text-sm text-emerald-800 dark:text-emerald-200">
                  {result.saved > 0 ? (
                    <p className="font-bold">Rota sent to {result.doctors} doctor{result.doctors === 1 ? "" : "s"} in ErMate.</p>
                  ) : (
                    <p className="font-bold">{result.saveNote ? "The rota was not sent." : "No duties needed saving."}</p>
                  )}
                  {result.counts && (
                    <p className="mt-1">
                      {result.counts.new} new · {result.counts.changed} changed · {result.counts.moved} moved · {result.counts.cancelled} removed · {result.counts.unchanged} unchanged
                    </p>
                  )}
                  {source === "google" && !result.saveNote && <p className="mt-1">Google Calendar: {result.invites} of {result.attempted} event{result.attempted === 1 ? "" : "s"} created, updated or cancelled.</p>}
                </div>
              </div>
              {result.calendarNote && (
                <p className="text-xs text-rose-700 dark:text-rose-300">Some Calendar changes did not go: {result.calendarNote} The rota in ErMate is saved. Use "Sync Google Calendar" in the Rota planner to retry.</p>
              )}
              {result.saveNote && (
                <p className="text-xs text-rose-700 dark:text-rose-300">{result.saveNote}</p>
              )}
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {source === "google"
                  ? "If you change the rota later, send it again — ErMate updates it without duplicates, and the same Calendar events are updated or cancelled (no repeat invites). To remove duties, tick Replace and choose the dates."
                  : "If you change the rota later, upload it again — ErMate updates it without duplicates. To remove duties, tick Replace and choose the dates."}
              </p>
              <button onClick={finish} className="w-full px-4 py-2.5 text-sm font-bold border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800">
                Done
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}