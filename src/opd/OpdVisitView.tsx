import React, { useEffect, useMemo, useRef, useState } from "react";
import { describeConflicts, resolveConflictRecord } from "../utils/docMerge";
import MergeConflictsCard from "../components/shared/MergeConflictsCard";
import { concurrentFromError, planPreviewApply, resolveConcurrentDraft, type ConcurrentState } from "./opdApplyPlan";
import {
  ArrowLeft, AlertTriangle, Check, ClipboardCopy, Copy, FileSignature, Keyboard, MessageSquare, Plus, Printer,
  ShieldAlert, Trash2, TrendingUp, X,
} from "lucide-react";
import type { ChatContext } from "../hooks/useBoundChat";
import VoiceRecorder from "../components/shared/VoiceRecorder";
import { authenticatedFetch } from "../services/authenticatedFetch";
import { copyTextToClipboard } from "../utils/copyToClipboard";
import type { UserProfile } from "../types";
import type {
  ChronicStatus, DxTrend, OpdExamSystem, OpdExtraction, OpdObservation, OpdRxLine, OpdVisit, ScreenStatus,
} from "./opdTypes";
import { OPD_SPECIALTIES } from "./opdTypes";
import {
  EXAM_SYSTEMS, OPD_NORMAL_PHRASES, ATTESTABLE_SYSTEMS, allergyClassLabel, allergyHits, buildOpdEmrSections,
  buildOpdNoteText, canConfirmRxLine, clean, computeReviewDate, formatFollowUpCode, formatObservation, isPaediatric, newId,
  printBlockers, refreshBadges, rxMissing, rxSafetyBlockers, sanitizeExtraction, signBlockers, signWarnings, visitGapSummary,
} from "./opdLogic";
import { CHRONIC_ITEMS, MEDICINE_BLOCK_ID, SCREEN_ITEMS, activeBlockFor, plannedBlockFor } from "./opdSpecialty";
import { markPrinted, saveVisit, signVisit, subscribePatientVisits } from "./opdStore";
import { printRxSlip } from "./opdRxSlip";
import { buildOpdDiscussRecord } from "./opdDiscussContext";
import OpdEntryChoice, { type OpdEntryMode } from "./OpdEntryChoice";
import OpdScribePreview, { type ConcurrentChange } from "./OpdScribePreview";
import { RX_FIELDS, editRxField, mergeDictationIntoDraft, setOpdField, type PreviewConflict, type RxField } from "./opdPreviewEdit";

const OpdTrendsView = React.lazy(() => import("./OpdTrendsView"));
const CaseChatWorkspace = React.lazy(() => import("../components/CaseChatWorkspace"));

type Notify = (title: string, message: string, type?: "info" | "success" | "warning") => void;
type Tab = "note" | "specialty" | "rx" | "preview";
type Update = (fn: (v: OpdVisit) => void) => void;

interface Props {
  initialVisit: OpdVisit;
  profile: UserProfile | null;
  onBack: () => void;
  notify: Notify;
  /** Set when the doctor picked Voice scribe or Manual entry on the OPD home. */
  entryIntent?: "voice" | "manual" | null;
}

const card = "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl";
const sectionTitle = "text-xs font-bold text-slate-600 dark:text-slate-400 uppercase tracking-wide px-1";
const input = "w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-purple-500/30";
const ND = "Not documented";

export default function OpdVisitView({ initialVisit, profile, onBack, notify, entryIntent }: Props) {
  const [visit, setVisit] = useState<OpdVisit>(initialVisit);
  const [history, setHistory] = useState<OpdVisit[]>([initialVisit]);
  const [tab, setTab] = useState<Tab>("note");
  // Editable scribe preview (OPD Phase 1, 1 Dec 2026). The reviewed draft is the single source of truth
  // until Apply: nothing is written to Firestore, nothing is signed or confirmed while it is open.
  //   base    = the saved visit the draft started from (to detect changes made on another device)
  //   edited  = fields the doctor corrected in the preview (protected from later dictation)
  const [review, setReview] = useState<ReviewState | null>(null);
  const reviewRef = useRef<ReviewState | null>(null);
  const setReviewBoth = (r: ReviewState | null) => { reviewRef.current = r; setReview(r); };
  const [extracting, setExtracting] = useState(false);
  const [entry, setEntry] = useState<{ mode: OpdEntryMode; text: string } | null>(null);
  const [showTrends, setShowTrends] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const autoEntryShown = React.useRef(false);

  const doctor = { name: profile?.name || null, designation: profile?.displayRole || null, regNo: profile?.regNo || null };
  const readOnly = visit.status === "signed";
  const gaps = visitGapSummary(visit);
  const specLabel = OPD_SPECIALTIES.find((s) => s.id === visit.specialty)?.label || "OPD";
  const label = `${visit.clinicName} · Token ${visit.token}`;

  // All visits of this patient (for trends + discuss) and live sync of the open visit.
  useEffect(() => {
    let unsub = () => {};
    try {
      unsub = subscribePatientVisits(visit.patientId, (list) => {
        setHistory(list.length ? list : [visit]);
        const mine = list.find((x) => x.id === visit.id);
        // Adopt the saved version only if it is newer; it then becomes the merge base (Audit P0-03).
        if (mine) setVisit((cur) => {
          // Residual R6: local edits not yet confirmed saved are never replaced by the remote copy. The base
          // stays put, so the next save merges both devices' changes (conflicts kept as records).
          if (unsavedRef.current && mine.status !== "signed") return cur;
          if (mine.updatedAt > cur.updatedAt) { baseRef.current = mine; return mine; }
          return cur;
        });
      }, (e) => notify("Could not load visits", e.message, "warning"));
    } catch (e: any) {
      notify("Could not load visits", e?.message || "", "warning");
    }
    return () => unsub();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visit.patientId, visit.id]);

  // A brand-new, untouched draft opens Speak / Type / Paste once.
  useEffect(() => {
    if (autoEntryShown.current || visit.status !== "draft" || visit.createdAt !== visit.updatedAt) return;
    autoEntryShown.current = true;
    if (entryIntent === "manual") return;
    setEntry({ mode: entryIntent === "voice" ? "speak" : "choose", text: "" });
  }, [visit.status, visit.createdAt, visit.updatedAt]);

  // Concurrency-safe saving (Audit P0-03): saves run one after another and merge with changes
  // another device saved meanwhile. baseRef = the version this screen last loaded or saved.
  const baseRef = useRef<OpdVisit | null>(initialVisit);
  const saveChain = useRef<Promise<unknown>>(Promise.resolve());
  const unsavedRef = useRef(false);
  const [unsaved, setUnsaved] = useState(false);
  const reportConflicts = (conflicts: string[], saved: OpdVisit) => {
    if (!conflicts.length) return;
    setVisit(saved);
    notify("Changed on another device", `Both versions of ${describeConflicts(conflicts)} are kept — choose which to keep (top of the note).`, "warning");
  };
  const persist = async (next: OpdVisit) => {
    if (next.status === "signed") return;
    setVisit(next);
    unsavedRef.current = true;
    saveChain.current = saveChain.current.then(async () => {
      try {
        const r = await saveVisit(baseRef.current, next);
        baseRef.current = r.saved;
        unsavedRef.current = false;
        setUnsaved(false);
        reportConflicts(r.conflicts, r.saved);
      } catch (e: any) {
        setUnsaved(true); // edits stay on screen and are saved with the next change or Retry
        notify("Not saved", e?.message || "Check your connection and try again.", "warning");
      }
    });
    await saveChain.current;
  };

  const update: Update = (fn) => {
    if (readOnly) return;
    const next: OpdVisit = JSON.parse(JSON.stringify(visit));
    fn(next);
    next.updatedAt = new Date().toISOString();
    void persist(refreshBadges(next));
  };

  /**
   * Save exactly this version (no optimistic UI), ALL OR NOTHING: if the save finds a conflict with another
   * device it writes nothing and returns the conflict (Residual R7). Resolves ok only after Firestore confirmed.
   */
  type ExactResult = { ok: boolean; saved?: OpdVisit; error?: string; concurrent?: ConcurrentState };
  const saveExact = async (base: OpdVisit | null, next: OpdVisit): Promise<ExactResult> => {
    let out: ExactResult = { ok: false };
    saveChain.current = saveChain.current.then(async () => {
      try {
        const r = await saveVisit(base, next, { abortOnConflict: true });
        baseRef.current = r.saved;
        out = { ok: true, saved: r.saved };
      } catch (e: any) {
        const c = concurrentFromError(e);
        out = c ? { ok: false, concurrent: c } : { ok: false, error: e?.message || "Check your connection and try again." };
      }
    });
    await saveChain.current;
    return out;
  };

  const runExtract = async (text: string) => {
    const t = text.trim();
    if (!t) return;
    if (readOnly) { notify("Visit is signed", "A signed visit can no longer be changed.", "info"); return; }
    setExtracting(true);
    try {
      const res = await authenticatedFetch("/api/opd/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: t, visitType: visit.visitType, blockId: visit.specialtyData.blockId }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body?.success) {
        notify("Scribe could not read that", body?.error || `Error ${res.status}. Nothing was saved.`, "warning");
        return;
      }
      const ext = sanitizeExtraction(body.data);
      const cur = reviewRef.current;
      if (!cur) {
        // First dictation: the draft starts from the visit as it is now.
        const { next } = mergeDictationIntoDraft(visit, ext, new Set());
        setReviewBoth({ base: baseRef.current || visit, draft: next, edited: new Set(), spoken: [t], lastExt: ext, conflicts: [], concurrent: null, saving: false, saveError: null });
      } else {
        // "Add more": only the NEW dictation is merged into the reviewed draft; earlier edits are kept.
        const { next, conflicts } = mergeDictationIntoDraft(cur.draft, ext, cur.edited);
        const keep = cur.conflicts.filter((c) => !conflicts.some((n) => n.key === c.key));
        setReviewBoth({ ...cur, draft: next, spoken: [...cur.spoken, t], lastExt: ext, conflicts: [...keep, ...conflicts], saveError: null });
      }
      setEntry(null);
    } catch (e: any) {
      notify("Scribe unavailable", e?.message || "Nothing was saved.", "warning");
    } finally {
      setExtracting(false);
    }
  };

  // ── Editable preview actions ──
  const editReviewField = (key: string, value: string) => {
    const cur = reviewRef.current;
    if (!cur) return;
    const { next, changed } = setOpdField(cur.draft, key, value);
    if (!changed) return;
    const edited = new Set(cur.edited);
    if (key !== "rxNew") edited.add(key);
    // A field the doctor just typed is no longer an open dictation conflict.
    setReviewBoth({ ...cur, draft: next, edited, conflicts: cur.conflicts.filter((c) => c.key !== key), saveError: null });
  };

  const resolveReviewConflict = (c: PreviewConflict, use: "mine" | "new") => {
    const cur = reviewRef.current;
    if (!cur) return;
    const draft = use === "new" ? setOpdField(cur.draft, c.key, c.proposed).next : cur.draft;
    setReviewBoth({ ...cur, draft, conflicts: cur.conflicts.filter((x) => x.key !== c.key) });
  };

  const resolveConcurrent = (use: "mine" | "theirs") => {
    const cur = reviewRef.current;
    if (!cur?.concurrent) return;
    // The other device's version becomes the new base; each conflicting field takes the doctor's choice.
    const remote = cur.concurrent.remote;
    if (!baseRef.current || ((remote as any).rev || 0) > ((baseRef.current as any).rev || 0)) baseRef.current = remote;
    setReviewBoth({ ...cur, base: cur.concurrent.remote, draft: resolveConcurrentDraft(cur.concurrent, use), concurrent: null });
  };

  const discardReview = () => {
    const cur = reviewRef.current;
    if (cur && cur.edited.size > 0 && !window.confirm("Discard this preview and your corrections? The saved note stays as it was.")) return;
    setReviewBoth(null); // nothing was written; the saved visit is untouched
  };

  const applyReview = async (): Promise<boolean> => {
    // Let an open inline edit commit before reading the draft (the box saves on blur).
    (document.activeElement as HTMLElement | null)?.blur?.();
    await new Promise((r) => setTimeout(r, 0));
    const cur = reviewRef.current;
    if (!cur || cur.saving) return false;
    const plan = planPreviewApply({
      base: cur.base, draft: cur.draft,
      latest: visit.status === "signed" && baseRef.current?.status !== "signed" ? visit : baseRef.current,
      openPreviewConflicts: cur.conflicts.length, openConcurrent: !!cur.concurrent,
    });
    if (plan.kind === "blocked") { setReviewBoth({ ...cur, saveError: plan.error }); return false; }
    if (plan.kind === "concurrent") { setReviewBoth({ ...cur, concurrent: plan.concurrent, saveError: null }); return false; }
    setReviewBoth({ ...cur, draft: plan.draft, saving: true, saveError: null });
    const r = await saveExact(plan.base, plan.draft);
    const now = reviewRef.current || cur;
    if (r.concurrent) {
      // Another device saved during the save itself. NOTHING was written; the doctor chooses, then applies again.
      setReviewBoth({ ...now, draft: plan.draft, saving: false, saveError: null, concurrent: r.concurrent });
      return false;
    }
    if (!r.ok || !r.saved) {
      setReviewBoth({ ...now, saving: false, saveError: `Not saved: ${r.error}. Your preview is kept — try again.` });
      return false;
    }
    setVisit(r.saved);
    setReviewBoth(null);
    notify("Saved to note", "Check the Rx tab — every line needs your tick before printing or signing.", "success");
    return true;
  };

  const handleSign = async () => {
    // Audit P0-04: prescription safety must be complete BEFORE signing (a signed visit is read-only).
    const blocked = signBlockers(visit);
    if (blocked.length) {
      const conflictsOnly = rxSafetyBlockers(visit).length === 0;
      notify(conflictsOnly ? "Choose between the two versions first" : "Finish the prescription before signing", blocked.join(" "), "warning");
      if (!conflictsOnly) setTab("rx");
      return;
    }
    const w = signWarnings(visit);
    const msg = w.length ? `${w.join("\n")}\n\nSign anyway? A signed visit can no longer be edited.` : "Sign this visit? A signed visit can no longer be edited.";
    if (!window.confirm(msg)) return;
    try {
      await saveChain.current; // let pending edits land first
      const r = await signVisit(baseRef.current, visit);
      baseRef.current = r.saved;
      setVisit(r.saved);
      if (r.conflicts.length) reportConflicts(r.conflicts, r.saved);
      notify("Visit signed", label, "success");
    } catch (e: any) {
      notify("Could not sign", e?.message || "Please try again.", "warning");
    }
  };

  const handlePrint = async () => {
    const blockers = printRxSlip(visit, { ...doctor, hospital: profile?.hospitalLabel || profile?.hospital || null });
    if (blockers.length) { notify("Rx slip not printed", blockers.join(" "), "warning"); return; }
    try { await markPrinted(visit); } catch { /* print already happened; timestamp is a convenience */ }
  };

  const chatContext: ChatContext | null = useMemo(() => {
    if (!chatOpen) return null;
    const rec = buildOpdDiscussRecord(visit, history);
    return {
      type: "opd",
      id: visit.id,
      canEdit: false,
      data: {
        opdRecord: rec.text,
        clinicLabel: `${specLabel} OPD`,
        token: visit.token,
        visitCount: rec.visitCount,
        patient: { age: visit.ageYears, gender: visit.sex === "M" ? "Male" : visit.sex === "F" ? "Female" : visit.sex === "Other" ? "Other" : null },
      },
    };
  }, [chatOpen, visit, history, specLabel]);

  return (
    <div className="max-w-3xl mx-auto pb-40">
      <div className="sticky top-0 z-20 bg-white/95 dark:bg-slate-950/95 backdrop-blur border-b border-slate-200 dark:border-slate-800 px-4 pt-3 pb-2 space-y-2">
        <div className="flex items-center justify-between">
          <button type="button" onClick={onBack} className="min-h-[44px] flex items-center gap-1 text-sm font-medium text-purple-700 dark:text-purple-300">
            <ArrowLeft className="w-4 h-4" aria-hidden="true" /> OPD
          </button>
          <span className={`text-[11px] font-semibold px-2 py-1 rounded-lg ${visit.status === "signed"
            ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200"
            : "bg-amber-100 text-amber-900 dark:bg-amber-950/50 dark:text-amber-200"}`}>
            {visit.status === "signed" ? "Signed" : "Draft · not signed"}
          </span>
        </div>
        <div>
          <p className="text-lg font-bold text-slate-900 dark:text-white">{label}</p>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            {visit.visitType === "NEW" ? "New patient" : visit.visitType === "FOLLOW_UP" ? "Follow-up" : "Report review"}
            {" · "}Code <span className="font-mono font-semibold">{formatFollowUpCode(visit.patientId)}</span>
            {visit.ageYears !== null || visit.sex ? ` · ${[visit.ageYears !== null ? `${visit.ageYears} y` : null, visit.sex].filter(Boolean).join(" / ")}` : ""}
            {history.length > 1 ? ` · visit ${history.length}` : ""}
          </p>
        </div>
        <div className="flex gap-2 overflow-x-auto">
          <button type="button" onClick={() => setChatOpen(true)}
            className="shrink-0 min-h-[34px] px-3 rounded-full border border-purple-200 dark:border-purple-900 bg-white dark:bg-slate-900 text-xs font-semibold text-purple-700 dark:text-purple-300 flex items-center gap-1.5">
            <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" /> Discuss
          </button>
          <button type="button" onClick={() => setShowTrends(true)}
            className="shrink-0 min-h-[34px] px-3 rounded-full border border-purple-200 dark:border-purple-900 bg-white dark:bg-slate-900 text-xs font-semibold text-purple-700 dark:text-purple-300 flex items-center gap-1.5">
            <TrendingUp className="w-3.5 h-3.5" aria-hidden="true" /> Trends
          </button>
        </div>
        <div className="flex bg-slate-100 dark:bg-slate-900 rounded-xl p-0.5" role="tablist">
          {([["note", "Note"], ["specialty", "Specialty"], ["rx", "Rx"], ["preview", "Preview"]] as [Tab, string][]).map(([id, text]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
              className={`flex-1 min-h-[36px] rounded-lg text-xs font-semibold ${tab === id ? "bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm" : "text-slate-600 dark:text-slate-400"}`}>
              {text}{id === "rx" && gaps.unconfirmedRx ? ` · ${gaps.unconfirmedRx}` : ""}
            </button>
          ))}
        </div>
      </div>

      <div className="px-4 pt-3 space-y-4">
        {unsaved && !readOnly && (
          <div className="rounded-2xl border border-amber-300 bg-amber-50 dark:bg-amber-950/30 p-3 flex items-center gap-2" role="alert">
            <p className="flex-1 text-xs font-semibold text-amber-900 dark:text-amber-100">Your latest changes are not saved yet. They are kept on this screen.</p>
            <button type="button" onClick={() => void persist(visit)} className="min-h-[40px] px-3 rounded-xl bg-amber-600 text-white text-xs font-semibold">Retry save</button>
          </div>
        )}
        {(visit.mergeConflicts || []).length > 0 && (
          <MergeConflictsCard records={visit.mergeConflicts || []} readOnly={readOnly}
            onResolve={(id, keep) => update((v) => { Object.assign(v, resolveConflictRecord(v, id, keep)); })} />
        )}
        {gaps.openFlags > 0 && <FlagsCard visit={visit} readOnly={readOnly} update={update} />}
        {tab === "note" && <NoteTab visit={visit} readOnly={readOnly} update={update} />}
        {tab === "specialty" && <SpecialtyTab visit={visit} readOnly={readOnly} update={update} />}
        {tab === "rx" && <RxTab visit={visit} readOnly={readOnly} update={update} onPrint={handlePrint} />}
        {tab === "preview" && (
          <PreviewTab visit={visit} doctor={doctor} notify={notify} onSign={handleSign} onPrint={handlePrint}
            onEditSections={(changes) => update((v) => { const m = { ...(v.emrEdits || {}) }; for (const [k, t] of Object.entries(changes)) { if (t === null) delete m[k]; else m[k] = t; } v.emrEdits = m; })} />
        )}
      </div>

      {showTrends && (
        <React.Suspense fallback={null}>
          <OpdTrendsView current={visit} visits={history} onClose={() => setShowTrends(false)} />
        </React.Suspense>
      )}

      {chatOpen && chatContext && (
        <React.Suspense fallback={null}>
          <CaseChatWorkspace key={`${chatContext.id}_discuss`} context={chatContext} isOpen initialMode="discuss" onClose={() => setChatOpen(false)} />
        </React.Suspense>
      )}

      {!readOnly && (
        <div className="fixed left-0 right-0 bottom-16 md:bottom-0 z-30 bg-white/95 dark:bg-slate-950/95 backdrop-blur border-t border-slate-200 dark:border-slate-800 px-4 py-3">
          <div className="max-w-3xl mx-auto flex items-center gap-3">
            <VoiceRecorder renderMode="compact-button" disabled={extracting} buttonLabel="Dictate"
              onTranscript={(t) => void runExtract(t)} onError={(err) => notify("Recording problem", err, "warning")} />
            <p className="flex-1 text-xs text-slate-600 dark:text-slate-400">{extracting ? "Reading your dictation…" : `Dictate for ${label}`}</p>
            <button type="button" onClick={() => setEntry({ mode: "paste", text: "" })} aria-label="Type or paste a note"
              className="min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-xs font-semibold flex items-center gap-1.5">
              <Keyboard className="w-4 h-4" aria-hidden="true" /> Type
            </button>
            <button type="button" onClick={() => setTab("preview")}
              className="min-h-[44px] px-3 rounded-xl bg-emerald-600 text-white text-xs font-semibold flex items-center gap-1.5">
              <FileSignature className="w-4 h-4" aria-hidden="true" /> Review & sign
            </button>
          </div>
        </div>
      )}

      {entry && (
        <OpdEntryChoice label={label} initialMode={entry.mode} initialText={entry.text} busy={extracting}
          onSubmitText={(t) => void runExtract(t)} onManual={() => { setEntry(null); setTab("note"); }}
          onClose={() => setEntry(null)} onVoiceError={(err) => notify("Recording problem", err, "warning")} />
      )}

      {review && !entry && (
        <OpdScribePreview draft={review.draft} lastExtraction={review.lastExt} spoken={review.spoken}
          dictationConflicts={review.conflicts} concurrent={review.concurrent ? { paths: review.concurrent.details.map((d) => d.path) } as ConcurrentChange : null}
          editedCount={review.edited.size} saving={review.saving} saveError={review.saveError}
          onEdit={editReviewField} onResolveConflict={resolveReviewConflict} onResolveConcurrent={resolveConcurrent}
          onApply={applyReview} onDiscard={discardReview}
          onAddMore={() => setEntry({ mode: "speak", text: "" })} />
      )}
    </div>
  );
}

// ── Flags ─────────────────────────────────────────────────────
function FlagsCard({ visit, readOnly, update }: { visit: OpdVisit; readOnly: boolean; update: Update }) {
  const open = visit.flags.filter((f) => !f.resolved);
  return (
    <div className="rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 space-y-2">
      <p className="text-sm font-bold text-amber-900 dark:text-amber-100 flex items-center gap-1.5"><AlertTriangle className="w-4 h-4" aria-hidden="true" /> Needs clarification</p>
      {open.map((f) => (
        <div key={f.id} className="flex items-start gap-2">
          <p className="flex-1 text-xs text-amber-900 dark:text-amber-200"><span className="font-semibold">{f.order}</span> — {f.issue}</p>
          {!readOnly && (
            <button type="button" onClick={() => update((v) => { const x = v.flags.find((q) => q.id === f.id); if (x) x.resolved = true; })}
              className="min-h-[32px] px-2 rounded-lg border border-amber-300 dark:border-amber-700 text-[11px] font-semibold text-amber-900 dark:text-amber-100">Resolved</button>
          )}
        </div>
      ))}
    </div>
  );
}

// ── Note tab ──────────────────────────────────────────────────
function NoteTab({ visit, readOnly, update }: { visit: OpdVisit; readOnly: boolean; update: Update }) {
  const c = visit.core;
  return (
    <div className="space-y-4">
      <TextBlock title="Chief complaint" value={c.chiefComplaint} readOnly={readOnly} onSave={(t) => update((v) => { v.core.chiefComplaint = t; })} />
      <TextBlock title="History of present illness" value={c.hpi} readOnly={readOnly} onSave={(t) => update((v) => { v.core.hpi = t; })} />
      {visit.visitType !== "NEW" && (
        <TextBlock title="Since last visit" value={c.sinceLastVisit} readOnly={readOnly} onSave={(t) => update((v) => { v.core.sinceLastVisit = t; })} />
      )}
      <TextBlock title="Past history" value={c.pastHistory} readOnly={readOnly} onSave={(t) => update((v) => { v.core.pastHistory = t; })} />

      <section className="space-y-1.5">
        <h2 className={sectionTitle}>Current medications</h2>
        <div className={`${card} divide-y divide-slate-100 dark:divide-slate-800`}>
          {c.currentMeds.length === 0 && <p className="p-3 text-sm text-slate-500">{ND}</p>}
          {c.currentMeds.map((m) => (
            <div key={m.id} className={`p-3 flex items-center gap-2 ${m.carried ? "opacity-70" : ""}`}>
              <p className="flex-1 text-sm text-slate-900 dark:text-white">{m.text}</p>
              {m.carried && <Tag tone="amber">Carried · confirm</Tag>}
              {!readOnly && m.carried && <IconBtn label="Confirm" onClick={() => update((v) => { const x = v.core.currentMeds.find((q) => q.id === m.id); if (x) x.carried = false; })}><Check className="w-4 h-4" /></IconBtn>}
              {!readOnly && <IconBtn label="Stopped" onClick={() => update((v) => { v.core.currentMeds = v.core.currentMeds.filter((q) => q.id !== m.id); if (!v.core.stoppedMeds.includes(m.text)) v.core.stoppedMeds.push(m.text); })}><Trash2 className="w-4 h-4" /></IconBtn>}
            </div>
          ))}
          {!readOnly && <AddRow placeholder="Add current medicine as the patient takes it" onAdd={(t) => update((v) => { v.core.currentMeds.push({ id: newId("med"), text: t, carried: false }); })} />}
        </div>
        {c.stoppedMeds.length > 0 && <p className="text-xs text-slate-600 dark:text-slate-400 px-1">Stopped: {c.stoppedMeds.join(", ")}</p>}
      </section>

      <AllergyCard visit={visit} readOnly={readOnly} update={update} />

      <ObsCard title="Vitals" items={c.vitals} readOnly={readOnly} missing={visitGapSummary(visit).missingVitals}
        onAdd={(o) => update((v) => { v.core.vitals.push(o); })}
        onRemove={(id) => update((v) => { v.core.vitals = v.core.vitals.filter((x) => x.id !== id); })} />

      <section className="space-y-1.5">
        <h2 className={sectionTitle}>Examination</h2>
        <div className="space-y-2">
          {EXAM_SYSTEMS.map(({ id, label }) => <ExamCard key={id} system={id} label={label} visit={visit} readOnly={readOnly} update={update} />)}
        </div>
      </section>

      <ObsCard title="Reports reviewed" items={c.reports} readOnly={readOnly}
        onAdd={(o) => update((v) => { v.core.reports.push(o); })}
        onRemove={(id) => update((v) => { v.core.reports = v.core.reports.filter((x) => x.id !== id); })} />

      <section className="space-y-1.5">
        <h2 className={sectionTitle}>Assessment</h2>
        <div className={`${card} divide-y divide-slate-100 dark:divide-slate-800`}>
          {c.diagnoses.length === 0 && <p className="p-3 text-sm text-slate-500">{ND}</p>}
          {c.diagnoses.map((d, i) => (
            <div key={d.id} className={`p-3 space-y-1.5 ${d.carried ? "opacity-70" : ""}`}>
              <div className="flex items-start gap-2">
                <span className="text-xs font-bold text-purple-700 dark:text-purple-300 w-5">{i + 1}</span>
                <p className={`flex-1 text-sm text-slate-900 dark:text-white ${d.status === "resolved" ? "line-through text-slate-500" : ""}`}>{d.text}</p>
                {!readOnly && d.carried && <IconBtn label="Confirm" onClick={() => update((v) => { const x = v.core.diagnoses.find((q) => q.id === d.id); if (x) x.carried = false; })}><Check className="w-4 h-4" /></IconBtn>}
                {!readOnly && <IconBtn label={d.status === "active" ? "Mark resolved" : "Mark active"} onClick={() => update((v) => { const x = v.core.diagnoses.find((q) => q.id === d.id); if (x) { x.status = x.status === "active" ? "resolved" : "active"; x.carried = false; } })}><span className="text-[10px] font-bold">{d.status === "active" ? "RES" : "ACT"}</span></IconBtn>}
                {!readOnly && <IconBtn label="Remove" onClick={() => update((v) => { v.core.diagnoses = v.core.diagnoses.filter((q) => q.id !== d.id); })}><Trash2 className="w-4 h-4" /></IconBtn>}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 pl-7">
                {d.suspected && <Tag tone="slate">Suspected</Tag>}
                {d.carried && <Tag tone="amber">Carried · confirm</Tag>}
                {d.icd10 && <Tag tone="purple">ICD-10 {d.icd10}</Tag>}
                {!readOnly && (
                  <select aria-label="Trend" value={d.trend || ""} className="text-[11px] rounded-md border border-slate-200 dark:border-slate-700 bg-transparent px-1 py-0.5 text-slate-700 dark:text-slate-300"
                    onChange={(e) => update((v) => { const x = v.core.diagnoses.find((q) => q.id === d.id); if (x) { x.trend = (e.target.value || null) as DxTrend | null; x.carried = false; } })}>
                    <option value="">Status not stated</option><option value="improving">Improving</option><option value="static">Static</option><option value="worse">Worse</option>
                  </select>
                )}
                {readOnly && d.trend && <Tag tone="slate">{d.trend}</Tag>}
              </div>
            </div>
          ))}
          {!readOnly && <AddRow placeholder="Add diagnosis" onAdd={(t) => update((v) => { v.core.diagnoses.push({ id: newId("dx"), text: t, icd10: null, trend: null, suspected: false, status: "active", carried: false }); })} />}
        </div>
      </section>

      <ListCard title="Differential considerations" items={c.differentials} readOnly={readOnly} onChange={(l) => update((v) => { v.core.differentials = l; })} />
    </div>
  );
}

function AllergyCard({ visit, readOnly, update }: { visit: OpdVisit; readOnly: boolean; update: Update }) {
  const a = visit.core.allergies;
  return (
    <section className="space-y-1.5">
      <h2 className={sectionTitle}>Allergies</h2>
      <div className={`${card} p-3 space-y-2 ${a.status === "documented" ? "border-rose-300 dark:border-rose-800" : ""}`}>
        <p className="text-sm text-slate-900 dark:text-white">
          {a.status === "documented" ? a.items.join(", ") : a.status === "nkda" ? "No known drug allergies (as stated)" : ND}
        </p>
        {a.carried && (
          <div className="flex items-center gap-2">
            <Tag tone="amber">Carried from last visit · confirm</Tag>
            {!readOnly && <button type="button" onClick={() => update((v) => { v.core.allergies.carried = false; })} className="min-h-[32px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold">Confirm</button>}
          </div>
        )}
        {!readOnly && (
          <div className="flex flex-wrap gap-2">
            <AddRow inline placeholder="Add allergy (drug / class)" onAdd={(t) => update((v) => {
              const items = v.core.allergies.status === "documented" ? v.core.allergies.items : [];
              v.core.allergies = { status: "documented", items: [...items, t], carried: false };
            })} />
            {a.status !== "documented" && (
              <button type="button" onClick={() => update((v) => { v.core.allergies = { status: "nkda", items: [], carried: false }; })}
                className="min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300">Patient states no known allergies</button>
            )}
            {a.status === "documented" && (
              <button type="button" onClick={() => { if (window.confirm("Clear the allergy list?")) update((v) => { v.core.allergies = { status: "not_documented", items: [], carried: false }; }); }}
                className="min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-400">Clear</button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function ExamCard({ system, label, visit, readOnly, update }: { system: OpdExamSystem; label: string; visit: OpdVisit; readOnly: boolean; update: Update }) {
  const e = visit.core.exam[system];
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(e.text || "");
  const [confirmNormal, setConfirmNormal] = useState(false);
  const normal = ATTESTABLE_SYSTEMS.includes(system) ? OPD_NORMAL_PHRASES[system] : undefined;
  const statusText = e.status === "documented" ? e.text : e.status === "not_assessed" ? `Not assessed${e.reason ? ` (${e.reason})` : ""}` : e.status === "unable" ? `Unable to assess${e.reason ? ` (${e.reason})` : ""}` : ND;
  return (
    <div className={`${card} p-3 space-y-1.5`}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-bold text-slate-700 dark:text-slate-300">{label}</p>
        {e.source === "attested-normal" && <Tag tone="purple">Attested normal</Tag>}
      </div>
      {!editing && <p className={`text-sm ${e.status === "not_documented" ? "text-slate-500" : "text-slate-900 dark:text-white"}`}>{statusText}</p>}
      {editing && (
        <div className="space-y-2">
          <textarea className={input} rows={2} value={draft} onChange={(ev) => setDraft(ev.target.value)} />
          <div className="flex gap-2">
            <button type="button" className="min-h-[36px] px-3 rounded-lg bg-purple-600 text-white text-xs font-semibold"
              onClick={() => { const t = clean(draft); update((v) => { v.core.exam[system] = t ? { status: "documented", text: t, source: "manual", reason: null, confirmedAt: new Date().toISOString() } : { status: "not_documented", text: null, source: null, reason: null, confirmedAt: null }; }); setEditing(false); }}>Save</button>
            <button type="button" className="min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs" onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </div>
      )}
      {!readOnly && !editing && (
        <div className="flex flex-wrap gap-1.5">
          <SmallBtn onClick={() => { setDraft(e.text || ""); setEditing(true); }}>{e.status === "documented" ? "Edit" : "Write finding"}</SmallBtn>
          {normal && e.status !== "documented" && <SmallBtn onClick={() => setConfirmNormal(true)}>Review normal findings</SmallBtn>}
          {e.status === "not_documented" && <SmallBtn onClick={() => update((v) => { v.core.exam[system] = { status: "not_assessed", text: null, source: null, reason: null, confirmedAt: null }; })}>Not assessed</SmallBtn>}
          {e.status !== "not_documented" && <SmallBtn onClick={() => update((v) => { v.core.exam[system] = { status: "not_documented", text: null, source: null, reason: null, confirmedAt: null }; })}>Clear</SmallBtn>}
        </div>
      )}
      {confirmNormal && normal && (
        <div className="rounded-xl border border-purple-200 dark:border-purple-800 bg-purple-50 dark:bg-purple-950/30 p-2 space-y-2">
          <p className="text-xs text-purple-900 dark:text-purple-100">“{normal}”</p>
          <label className="flex items-center gap-2 text-xs text-purple-900 dark:text-purple-100">
            <input type="checkbox" onChange={(ev) => {
              if (ev.target.checked) {
                update((v) => { v.core.exam[system] = { status: "documented", text: normal, source: "attested-normal", reason: null, confirmedAt: new Date().toISOString() }; });
                setConfirmNormal(false);
              }
            }} /> I examined this system today and these findings are correct
          </label>
          <SmallBtn onClick={() => setConfirmNormal(false)}>Cancel</SmallBtn>
        </div>
      )}
    </div>
  );
}

// ── Specialty tab ─────────────────────────────────────────────
function SpecialtyTab({ visit, readOnly, update }: { visit: OpdVisit; readOnly: boolean; update: Update }) {
  const block = activeBlockFor(visit.specialty);
  if (visit.specialtyData.blockId !== MEDICINE_BLOCK_ID || !visit.specialtyData.medicine) {
    const planned = plannedBlockFor(visit.specialty);
    return (
      <div className={`${card} p-4 space-y-2`}>
        <p className="text-sm font-semibold text-slate-900 dark:text-white">{OPD_SPECIALTIES.find((s) => s.id === visit.specialty)?.label}</p>
        <p className="text-sm text-slate-600 dark:text-slate-400">This clinic uses the common OPD note for now. {planned ? "The specialty panel is planned:" : ""}</p>
        {planned && <ul className="list-disc pl-5 text-xs text-slate-600 dark:text-slate-400 space-y-0.5">{planned.fields.map((f) => <li key={f}>{f}</li>)}</ul>}
      </div>
    );
  }
  const med = visit.specialtyData.medicine;
  return (
    <div className="space-y-4">
      <p className="text-xs text-slate-600 dark:text-slate-400 px-1">{block?.label} panel. Only what you dictate or select is recorded.</p>
      <section className="space-y-1.5">
        <h2 className={sectionTitle}>Chronic disease panel</h2>
        <div className={`${card} divide-y divide-slate-100 dark:divide-slate-800`}>
          {CHRONIC_ITEMS.map((it) => {
            const e = med.chronic[it.key];
            return (
              <div key={it.key} className={`p-3 space-y-1.5 ${e.carried ? "opacity-80" : ""}`}>
                <div className="flex items-center gap-2">
                  <p className="flex-1 text-sm font-medium text-slate-900 dark:text-white">{it.label}</p>
                  {e.carried && <Tag tone="amber">Carried · confirm</Tag>}
                  <select aria-label={`${it.label} status`} disabled={readOnly} value={e.status}
                    className="text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1 text-slate-800 dark:text-slate-200"
                    onChange={(ev) => update((v) => { const x = v.specialtyData.medicine!.chronic[it.key]; x.status = ev.target.value as ChronicStatus; x.carried = false; })}>
                    <option value="not_documented">Not documented</option><option value="known">Known</option><option value="new">New today</option><option value="absent">Absent (stated)</option>
                  </select>
                </div>
                {e.status !== "not_documented" && e.status !== "absent" && (
                  <InlineText value={e.control} placeholder="Control as you assess it today" readOnly={readOnly}
                    onSave={(t) => update((v) => { const x = v.specialtyData.medicine!.chronic[it.key]; x.control = t; x.carried = false; })} />
                )}
              </div>
            );
          })}
        </div>
      </section>
      <section className="space-y-1.5">
        <h2 className={sectionTitle}>Targets</h2>
        <div className={`${card} p-3 grid grid-cols-3 gap-2`}>
          {(["bp", "hba1c", "ldl"] as const).map((k) => (
            <label key={k} className="space-y-1 block">
              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">{k === "bp" ? "BP" : k === "hba1c" ? "HbA1c" : "LDL"}</span>
              <InlineText value={med.targets[k]} placeholder="—" readOnly={readOnly} onSave={(t) => update((v) => { v.specialtyData.medicine!.targets[k] = t; })} />
            </label>
          ))}
        </div>
      </section>
      <section className="space-y-1.5">
        <h2 className={sectionTitle}>Screening</h2>
        <div className={`${card} divide-y divide-slate-100 dark:divide-slate-800`}>
          {SCREEN_ITEMS.map((it) => {
            const e = med.screening[it.key];
            return (
              <div key={it.key} className="p-3 space-y-1.5">
                <div className="flex items-center gap-2">
                  <p className="flex-1 text-sm text-slate-900 dark:text-white">{it.label}</p>
                  <select aria-label={`${it.label} status`} disabled={readOnly} value={e.status}
                    className="text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1 text-slate-800 dark:text-slate-200"
                    onChange={(ev) => update((v) => { v.specialtyData.medicine!.screening[it.key].status = ev.target.value as ScreenStatus; })}>
                    <option value="not_documented">Not documented</option><option value="done">Done</option><option value="not_done">Not done</option><option value="due">Due</option>
                  </select>
                </div>
                {e.status !== "not_documented" && (
                  <InlineText value={e.detail} placeholder="Finding / due date" readOnly={readOnly} onSave={(t) => update((v) => { v.specialtyData.medicine!.screening[it.key].detail = t; })} />
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

// ── Rx tab ────────────────────────────────────────────────────
function RxTab({ visit, readOnly, update, onPrint }: { visit: OpdVisit; readOnly: boolean; update: Update; onPrint: () => void }) {
  const c = visit.core;
  const paedsNoWeight = isPaediatric(visit.ageYears) && !c.vitals.some((o) => /^weight$/i.test(o.name) && /\d/.test(o.value));
  const blockers = printBlockers(visit);
  return (
    <div className="space-y-4">
      {c.allergies.status === "documented" && (
        <div className="rounded-2xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-3 text-sm text-rose-900 dark:text-rose-100 flex gap-2">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>Allergies: {c.allergies.items.map((a) => { const cls = allergyClassLabel(a); return cls ? `${a} (${cls})` : a; }).join(", ")}. The allergy check is not exhaustive — check brand compositions.</span>
        </div>
      )}
      {c.allergies.status === "not_documented" && visit.rx.length > 0 && (
        <p className="text-xs text-amber-800 dark:text-amber-300 px-1">Allergies not documented — no allergy check possible.</p>
      )}
      {paedsNoWeight && visit.rx.length > 0 && (
        <div className="rounded-2xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-3 text-sm font-semibold text-rose-900 dark:text-rose-100">
          Paediatric patient: weight not documented. Add weight before the slip can print.
        </div>
      )}

      <section className="space-y-2">
        <h2 className={sectionTitle}>Prescription</h2>
        {visit.rx.length === 0 && <p className={`${card} p-3 text-sm text-slate-500`}>No medicines prescribed.</p>}
        {visit.rx.map((r, i) => <RxLineCard key={r.id} index={i} line={r} visit={visit} readOnly={readOnly} update={update} />)}
        {!readOnly && (
          <button type="button" onClick={() => update((v) => { v.rx.push({ id: newId("rx"), drug: "", dose: null, route: null, frequency: null, duration: null, foodTiming: null, instructions: null, asDictated: null, confirmed: false, confirmedAt: null, allergyOverride: null }); })}
            className="w-full min-h-[44px] rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-300 flex items-center justify-center gap-1.5">
            <Plus className="w-4 h-4" aria-hidden="true" /> Add medicine
          </button>
        )}
      </section>

      <ListCard title="Investigations ordered" items={c.investigationsOrdered} readOnly={readOnly} onChange={(l) => update((v) => { v.core.investigationsOrdered = l; })} />
      <ListCard title="Advice" items={c.advice} readOnly={readOnly} onChange={(l) => update((v) => { v.core.advice = l; })} />
      <ListCard title="Return immediately if (red flags)" items={c.redFlags} readOnly={readOnly} onChange={(l) => update((v) => { v.core.redFlags = l; })} />
      <TextBlock title="Referral" value={c.referral} readOnly={readOnly} onSave={(t) => update((v) => { v.core.referral = t; })} />
      <section className="space-y-1.5">
        <h2 className={sectionTitle}>Review</h2>
        <div className={`${card} p-3 space-y-1`}>
          <InlineText value={c.review.text} placeholder="e.g. after 4 weeks with HbA1c" readOnly={readOnly}
            onSave={(t) => update((v) => { v.core.review = { text: t, date: computeReviewDate(t, v.visitDate) }; })} />
          <p className="text-xs text-slate-600 dark:text-slate-400">{c.review.date ? `Review date: ${c.review.date}` : c.review.text ? "No date calculated (kept as written)." : ND}</p>
        </div>
      </section>

      <div className="space-y-2">
        {blockers.length > 0 && (
          <ul className="text-xs text-slate-600 dark:text-slate-400 list-disc pl-5 space-y-0.5">{blockers.map((b) => <li key={b}>{b}</li>)}</ul>
        )}
        <button type="button" onClick={onPrint} disabled={blockers.length > 0}
          className="w-full min-h-[48px] rounded-xl bg-purple-600 text-white text-sm font-semibold disabled:opacity-50 flex items-center justify-center gap-2">
          <Printer className="w-4 h-4" aria-hidden="true" /> Print Rx slip{visit.printedAt ? " again" : ""}
        </button>
      </div>
    </div>
  );
}

function RxLineCard({ index, line, visit, readOnly, update }: { index: number; line: OpdRxLine; visit: OpdVisit; readOnly: boolean; update: Update }) {
  const missing = rxMissing(line);
  const hits = allergyHits(line, visit.core.allergies);
  const set = (k: keyof OpdRxLine, val: string | null) => update((v) => {
    const i = v.rx.findIndex((q) => q.id === line.id);
    if (i < 0) return;
    // Same rule as the editable preview: any change needs a fresh tick; a new drug drops the old allergy override.
    if ((RX_FIELDS as readonly string[]).includes(k as string)) v.rx[i] = editRxField(v.rx[i], k as RxField, val ?? "");
    else (v.rx[i] as any)[k] = val;
  });
  const fields: { k: keyof OpdRxLine; label: string; ph: string }[] = [
    { k: "dose", label: "Dose", ph: "500 mg" }, { k: "route", label: "Route", ph: "oral / IV / IM / SC" },
    { k: "frequency", label: "Frequency", ph: "BD / 1-0-1" }, { k: "duration", label: "Duration", ph: "5 days" },
    { k: "foodTiming", label: "Food", ph: "after food" }, { k: "instructions", label: "Instructions", ph: "" },
  ];
  return (
    <div className={`${card} p-3 space-y-2 ${hits.length ? "border-rose-400 dark:border-rose-700" : line.confirmed ? "border-emerald-300 dark:border-emerald-800" : ""}`}>
      <div className="flex items-center gap-2">
        <span className="text-xs font-bold text-purple-700 dark:text-purple-300 w-5">{index + 1}</span>
        <div className="flex-1"><InlineText value={line.drug || null} placeholder="Drug (as you name it)" readOnly={readOnly} onSave={(t) => set("drug", t || "")} /></div>
        {!readOnly && <IconBtn label="Remove line" onClick={() => update((v) => { v.rx = v.rx.filter((q) => q.id !== line.id); })}><Trash2 className="w-4 h-4" /></IconBtn>}
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
        {fields.map((f) => (
          <label key={f.k} className="block space-y-0.5">
            <span className={`text-[10px] font-semibold uppercase ${missing.includes(f.k as string) ? "text-amber-700 dark:text-amber-300" : "text-slate-500"}`}>{f.label}{missing.includes(f.k as string) ? " · not stated" : ""}</span>
            <InlineText value={(line[f.k] as string | null) ?? null} placeholder={f.ph} readOnly={readOnly} onSave={(t) => set(f.k, t)} />
          </label>
        ))}
      </div>
      {line.asDictated && <p className="text-[11px] text-slate-500">As dictated: “{line.asDictated}”</p>}
      {hits.length > 0 && (
        <div className="rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-300 dark:border-rose-800 p-2 space-y-1">
          <p className="text-xs font-bold text-rose-900 dark:text-rose-100">Possible allergy: {hits.join(", ")}</p>
          <InlineText value={line.allergyOverride} placeholder="Reason to prescribe anyway (required to print)" readOnly={readOnly} onSave={(t) => set("allergyOverride", t)} />
        </div>
      )}
      {!readOnly && (
        <label className={`flex items-center gap-2 text-sm ${canConfirmRxLine(line) && line.drug ? "text-slate-900 dark:text-white" : "text-slate-400"}`}>
          <input type="checkbox" checked={line.confirmed} disabled={!line.drug || (!line.confirmed && !canConfirmRxLine(line))}
            onChange={(e) => update((v) => { const x = v.rx.find((q) => q.id === line.id); if (x) { x.confirmed = e.target.checked; x.confirmedAt = e.target.checked ? new Date().toISOString() : null; } })} />
          {line.confirmed ? "Confirmed by you" : missing.length ? `Add ${missing.join(", ")} to confirm` : "I confirm this line"}
        </label>
      )}
      {readOnly && <p className="text-xs text-slate-600 dark:text-slate-400">{line.confirmed ? "Confirmed" : "Not confirmed"}</p>}
    </div>
  );
}

// ── Preview tab ───────────────────────────────────────────────
function PreviewTab({ visit, doctor, notify, onSign, onPrint, onEditSections }: {
  visit: OpdVisit; doctor: { name: string | null; designation: string | null; regNo: string | null };
  notify: Notify; onSign: () => void; onPrint: () => void; onEditSections: (changes: Record<string, string | null>) => void;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  const [editKey, setEditKey] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const sections = useMemo(() => buildOpdEmrSections(visit), [visit]);
  const generated = useMemo(() => Object.fromEntries(buildOpdEmrSections({ ...visit, emrEdits: undefined }).map((x) => [x.key, x.text])), [visit]);
  const full = useMemo(() => buildOpdNoteText(visit, doctor), [visit, doctor]);
  const blockers = printBlockers(visit);

  const copy = async (key: string, text: string) => {
    if (visit.status !== "signed" && key === "__full" && !window.confirm("This visit is not signed. Copy it as a DRAFT?")) return;
    const ok = await copyTextToClipboard(text);
    if (ok) { setCopied(key); setTimeout(() => setCopied((k) => (k === key ? null : k)), 1800); }
    else notify("Copy failed", "Your browser blocked the clipboard. Select the text and copy manually.", "warning");
  };

  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-600 dark:text-slate-400 px-1">Only dictated, entered or confirmed findings appear. Empty sections say “Not documented”.</p>
      <button type="button" onClick={() => copy("__full", full)}
        className="w-full min-h-[48px] rounded-xl border border-purple-200 dark:border-purple-800 bg-purple-50 dark:bg-purple-950/30 text-purple-800 dark:text-purple-200 text-sm font-semibold flex items-center justify-center gap-2">
        {copied === "__full" ? <Check className="w-4 h-4" /> : <ClipboardCopy className="w-4 h-4" aria-hidden="true" />}
        {copied === "__full" ? "Copied" : "Copy full note to EMR"}
      </button>
      {sections.map((sec) => (
        <div key={sec.key} className={`${card} p-3 space-y-1`}>
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-bold text-slate-700 dark:text-slate-300">{sec.title}</p>
            <div className="flex gap-1">
              {visit.status !== "signed" && editKey !== sec.key && (
                <button type="button" onClick={() => { setEditKey(sec.key); setDraft(sec.text); }}
                  className="min-h-[36px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-300">Edit</button>
              )}
              <button type="button" onClick={() => copy(sec.key, sec.text)} aria-label={`Copy ${sec.title}`}
                className="min-h-[36px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-300 flex items-center gap-1">
                {copied === sec.key ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
                {copied === sec.key ? "Copied" : "Copy"}
              </button>
            </div>
          </div>
          {editKey === sec.key ? (
            <div className="space-y-2">
              <textarea className={input} rows={Math.min(12, Math.max(3, draft.split("\n").length + 1))} value={draft} onChange={(e) => setDraft(e.target.value)} />
              <div className="flex gap-2">
                <button type="button" className="min-h-[36px] px-3 rounded-lg bg-emerald-600 text-white text-xs font-semibold"
                  onClick={() => { const t = draft.trim(); onEditSections({ [sec.key]: !t || t === (generated[sec.key] || "").trim() ? null : t }); setEditKey(null); }}>Save</button>
                <button type="button" className="min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs" onClick={() => setEditKey(null)}>Cancel</button>
                {sec.edited && <button type="button" className="min-h-[36px] px-3 text-xs text-purple-700 dark:text-purple-300" onClick={() => { onEditSections({ [sec.key]: null }); setEditKey(null); }}>Back to generated</button>}
              </div>
            </div>
          ) : (
            <p className="text-sm text-slate-800 dark:text-slate-200 whitespace-pre-wrap">{sec.text}</p>
          )}
          {sec.edited && editKey !== sec.key && <p className="text-[10px] font-semibold text-purple-700 dark:text-purple-300">Edited by you</p>}
        </div>
      ))}
      {visit.status !== "signed" ? (
        <div className="space-y-2">
          {signBlockers(visit).length > 0 && (
            <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3">
              <p className="text-xs font-bold text-amber-900 dark:text-amber-100">Finish these on the Rx tab before signing:</p>
              <ul className="text-xs text-amber-900 dark:text-amber-200 list-disc pl-5 mt-1">{signBlockers(visit).map((b) => <li key={b}>{b}</li>)}</ul>
            </div>
          )}
          <button type="button" onClick={onSign} disabled={signBlockers(visit).length > 0}
            className="w-full min-h-[48px] rounded-xl bg-emerald-600 text-white text-sm font-semibold disabled:opacity-50 flex items-center justify-center gap-2">
            <FileSignature className="w-4 h-4" aria-hidden="true" /> Sign visit
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          {blockers.length > 0 && <ul className="text-xs text-slate-600 dark:text-slate-400 list-disc pl-5">{blockers.map((b) => <li key={b}>{b}</li>)}</ul>}
          <button type="button" onClick={onPrint} disabled={blockers.length > 0}
            className="w-full min-h-[48px] rounded-xl bg-purple-600 text-white text-sm font-semibold disabled:opacity-50 flex items-center justify-center gap-2">
            <Printer className="w-4 h-4" aria-hidden="true" /> Print Rx slip
          </button>
        </div>
      )}
    </div>
  );
}

// ── Small shared pieces ───────────────────────────────────────
function Tag({ children, tone }: { children: React.ReactNode; tone: "amber" | "slate" | "purple" }) {
  const cls = tone === "amber" ? "bg-amber-100 text-amber-900 dark:bg-amber-950/50 dark:text-amber-200"
    : tone === "purple" ? "bg-purple-100 text-purple-900 dark:bg-purple-950/50 dark:text-purple-200"
      : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300";
  return <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-md ${cls}`}>{children}</span>;
}

function IconBtn({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick}
      className="min-w-[36px] min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 flex items-center justify-center">
      {children}
    </button>
  );
}

function SmallBtn({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return <button type="button" onClick={onClick} className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-300">{children}</button>;
}

function InlineText({ value, placeholder, readOnly, onSave }: { value: string | null; placeholder: string; readOnly: boolean; onSave: (v: string | null) => void }) {
  const [v, setV] = useState(value || "");
  useEffect(() => { setV(value || ""); }, [value]);
  if (readOnly) return <p className="text-sm text-slate-900 dark:text-white">{value || <span className="text-slate-500">{ND}</span>}</p>;
  return (
    <input className={input} value={v} placeholder={placeholder}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => { const t = clean(v); if ((t || null) !== (value || null)) onSave(t); }} />
  );
}

function TextBlock({ title, value, readOnly, onSave }: { title: string; value: string | null; readOnly: boolean; onSave: (v: string | null) => void }) {
  const [v, setV] = useState(value || "");
  useEffect(() => { setV(value || ""); }, [value]);
  return (
    <section className="space-y-1.5">
      <h2 className={sectionTitle}>{title}</h2>
      {readOnly ? (
        <p className={`${card} p-3 text-sm whitespace-pre-wrap ${value ? "text-slate-900 dark:text-white" : "text-slate-500"}`}>{value || ND}</p>
      ) : (
        <textarea className={input} rows={2} value={v} placeholder={ND}
          onChange={(e) => setV(e.target.value)}
          onBlur={() => { const t = clean(v); if ((t || null) !== (value || null)) onSave(t); }} />
      )}
    </section>
  );
}

function AddRow({ placeholder, onAdd, inline }: { placeholder: string; onAdd: (t: string) => void; inline?: boolean }) {
  const [v, setV] = useState("");
  const submit = () => { const t = clean(v); if (t) { onAdd(t); setV(""); } };
  return (
    <div className={`${inline ? "flex-1 min-w-[200px]" : "p-2"} flex gap-2`}>
      <input className={input} value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } }} />
      <button type="button" onClick={submit} aria-label="Add" className="min-w-[40px] rounded-xl bg-purple-600 text-white flex items-center justify-center"><Plus className="w-4 h-4" /></button>
    </div>
  );
}

function ListCard({ title, items, readOnly, onChange }: { title: string; items: string[]; readOnly: boolean; onChange: (l: string[]) => void }) {
  return (
    <section className="space-y-1.5">
      <h2 className={sectionTitle}>{title}</h2>
      <div className={`${card} divide-y divide-slate-100 dark:divide-slate-800`}>
        {items.length === 0 && <p className="p-3 text-sm text-slate-500">{ND}</p>}
        {items.map((x, i) => (
          <div key={`${i}-${x}`} className="p-3 flex items-center gap-2">
            <p className="flex-1 text-sm text-slate-900 dark:text-white">{x}</p>
            {!readOnly && <IconBtn label="Remove" onClick={() => onChange(items.filter((_, j) => j !== i))}><X className="w-4 h-4" /></IconBtn>}
          </div>
        ))}
        {!readOnly && <AddRow placeholder={`Add to ${title.toLowerCase()}`} onAdd={(t) => onChange([...items, t])} />}
      </div>
    </section>
  );
}

function ObsCard({ title, items, readOnly, missing, onAdd, onRemove }: {
  title: string; items: OpdObservation[]; readOnly: boolean; missing?: string[];
  onAdd: (o: OpdObservation) => void; onRemove: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [unit, setUnit] = useState("");
  const add = () => {
    const n = clean(name); const v = clean(value);
    if (!n || !v) return;
    onAdd({ id: newId("ob"), name: n, value: v, unit: clean(unit), time: null });
    setName(""); setValue(""); setUnit("");
  };
  return (
    <section className="space-y-1.5">
      <h2 className={sectionTitle}>{title}</h2>
      <div className={`${card} p-3 space-y-2`}>
        {items.length === 0 && <p className="text-sm text-slate-500">{ND}</p>}
        <div className="flex flex-wrap gap-1.5">
          {items.map((o) => (
            <span key={o.id} className="text-xs px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 flex items-center gap-1">
              {formatObservation(o)}
              {!readOnly && <button type="button" aria-label={`Remove ${o.name}`} onClick={() => onRemove(o.id)} className="text-slate-500"><X className="w-3 h-3" /></button>}
            </span>
          ))}
        </div>
        {missing && missing.length > 0 && <p className="text-[11px] text-amber-800 dark:text-amber-300">Not documented: {missing.join(", ")}</p>}
        {!readOnly && (
          <div className="grid grid-cols-[1fr_1fr_80px_40px] gap-1.5">
            <input className={input} placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
            <input className={input} placeholder="Value" value={value} onChange={(e) => setValue(e.target.value)} />
            <input className={input} placeholder="Unit" value={unit} onChange={(e) => setUnit(e.target.value)} />
            <button type="button" onClick={add} aria-label={`Add to ${title}`} className="rounded-xl bg-purple-600 text-white flex items-center justify-center"><Plus className="w-4 h-4" /></button>
          </div>
        )}
      </div>
    </section>
  );
}

// ── Editable preview state + path helpers ─────────────────────
interface ReviewState {
  base: OpdVisit;
  draft: OpdVisit;
  edited: Set<string>;
  spoken: string[];
  lastExt: OpdExtraction;
  conflicts: PreviewConflict[];
  concurrent: ConcurrentState | null;
  saving: boolean;
  saveError: string | null;
}