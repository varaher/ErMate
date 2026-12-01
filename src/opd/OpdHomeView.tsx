// FILE: src/opd/OpdHomeView.tsx   (REPLACE WHOLE FILE — copy everything)
import React, { Suspense, useEffect, useMemo, useState } from "react";
import { Stethoscope, Plus, X, AlertTriangle, RotateCcw, CheckCircle2, HelpCircle } from "lucide-react";
import type { UserProfile, WorkArea } from "../types";
import ModeSwitcher from "../components/shared/ModeSwitcher";
import { OPD_SPECIALTIES, type OpdClinic, type OpdSpecialty, type OpdVisit } from "./opdTypes";
import { createClinic, nextToken, startFollowUpVisit, startNewPatientVisit, subscribeClinics, subscribeVisitsForDate, todayKey } from "./opdStore";
import { SPECIALTY_SHORT_CODES, clinicCodeFor, formatFollowUpCode, normalizeClinicCode } from "./opdLogic";
import { activeBlockFor } from "./opdSpecialty";
import { guardPro } from "../lib/entitlements";
import VoiceManualTiles from "../components/shared/VoiceManualTiles";
import ClinicalQuickTools from "../components/shared/ClinicalQuickTools";

const OpdVisitView = React.lazy(() => import("./OpdVisitView"));

type Notify = (title: string, message: string, type?: "info" | "success" | "warning") => void;

interface Props {
  profile: UserProfile | null;
  onSwitchMode: (mode: WorkArea) => void;
  notify: Notify;
  /** Quick tools (same as ER home): ER Guide and Pediatric dosing open app-level screens. */
  onOpenErGuide?: () => void;
  onOpenPediatricCalculator?: () => void;
}

const card = "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl";
const input = "w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-purple-500/30";
const label = "text-[11px] font-bold text-slate-600 dark:text-slate-400 uppercase tracking-wide";

export default function OpdHomeView({ profile, onSwitchMode, notify, onOpenErGuide, onOpenPediatricCalculator }: Props) {
  const [clinics, setClinics] = useState<OpdClinic[] | null>(null);
  const [visits, setVisits] = useState<OpdVisit[]>([]);
  const [clinicId, setClinicId] = useState<string | null>(null);
  const [openVisitId, setOpenVisitId] = useState<string | null>(null);
  const [openVisitFallback, setOpenVisitFallback] = useState<OpdVisit | null>(null);
  const [showClinicSetup, setShowClinicSetup] = useState(false);
  const [sheet, setSheet] = useState<null | "new" | "followup">(null);
  // Which home tile started this visit: Voice scribe or Manual entry. null = follow-up (code) route.
  const [intent, setIntent] = useState<"voice" | "manual" | null>(null);
  const [visitIntent, setVisitIntent] = useState<"voice" | "manual" | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showHelp, setShowHelp] = useState<boolean>(() => {
    try { return localStorage.getItem(HELP_KEY) !== "hidden"; } catch { return true; }
  });
  const hideHelp = () => { setShowHelp(false); try { localStorage.setItem(HELP_KEY, "hidden"); } catch { /* ignore */ } };
  const [dateKey, setDateKey] = useState(todayKey());

  // Roll over at midnight while the screen stays open.
  useEffect(() => {
    const t = setInterval(() => { const k = todayKey(); setDateKey((cur) => (cur === k ? cur : k)); }, 60_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let u1 = () => {};
    let u2 = () => {};
    try {
      u1 = subscribeClinics(setClinics, (e) => setLoadError(e.message));
      u2 = subscribeVisitsForDate(dateKey, setVisits, (e) => setLoadError(e.message));
    } catch (e: any) {
      setLoadError(e?.message || "Could not load OPD.");
    }
    return () => { u1(); u2(); };
  }, [dateKey]);

  useEffect(() => {
    if (clinics && clinics.length && (!clinicId || !clinics.some((c) => c.id === clinicId))) setClinicId(clinics[0].id);
  }, [clinics, clinicId]);

  const clinic = clinics?.find((c) => c.id === clinicId) || null;
  const clinicVisits = useMemo(() => visits.filter((v) => v.clinicId === clinicId), [visits, clinicId]);
  const openVisit = visits.find((v) => v.id === openVisitId) || (openVisitFallback?.id === openVisitId ? openVisitFallback : null);

  if (openVisit) {
    return (
      <Suspense fallback={<div className="p-6 text-sm text-slate-500">Opening visit…</div>}>
        <OpdVisitView
          key={openVisit.id}
          initialVisit={openVisit}
          profile={profile}
          notify={notify}
          entryIntent={visitIntent}
          onBack={() => { setOpenVisitId(null); setOpenVisitFallback(null); setVisitIntent(null); }}
        />
      </Suspense>
    );
  }

  const signed = clinicVisits.filter((v) => v.status === "signed").length;
  const toClarify = clinicVisits.reduce((n, v) => n + (v.openFlagCount || 0), 0);
  const authorName = profile?.name || null;

  return (
    <div className="max-w-3xl mx-auto px-4 pt-4 pb-28 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-bold text-purple-700 dark:text-purple-300 tracking-wide">OTHER MODES</p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Stethoscope className="w-6 h-6 text-purple-600" aria-hidden="true" /> OPD
          </h1>
        </div>
        <ModeSwitcher value="OPD" onChange={onSwitchMode} />
      </div>

      {loadError && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 dark:bg-rose-950/30 dark:border-rose-900 p-3 text-sm text-rose-800 dark:text-rose-200">{loadError}</div>
      )}

      {clinics === null && !loadError && <p className="text-sm text-slate-500">Loading OPD…</p>}

      {clinics && clinics.length === 0 && !showClinicSetup && (
        <div className={`${card} p-5 space-y-3`}>
          <h2 className="text-base font-bold text-slate-900 dark:text-white">Set up your OPD</h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">Add each OPD you run, for example Medicine OPD 2 or Nephrology OPD.</p>
          <button type="button" onClick={() => { if (guardPro("opd")) setShowClinicSetup(true); }}
            className="min-h-[44px] px-4 rounded-xl bg-purple-600 text-white text-sm font-semibold flex items-center gap-2">
            <Plus className="w-4 h-4" aria-hidden="true" /> Add OPD clinic
          </button>
        </div>
      )}

      {showClinicSetup && (
        <ClinicSetup
          onCancel={() => setShowClinicSetup(false)}
          onCreate={async (name, specialty, code) => {
            try {
              const c = await createClinic({ name, specialty, code });
              setClinicId(c.id);
              setShowClinicSetup(false);
              notify("OPD added", `${c.name} is ready.`, "success");
            } catch (e: any) {
              notify("Could not add OPD", e?.message || "Please try again.", "warning");
            }
          }}
        />
      )}

      {clinics && clinics.length > 0 && (
        <>
          <div className="flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="OPD clinics">
            {clinics.map((c) => (
              <button key={c.id} type="button" role="tab" aria-selected={c.id === clinicId} onClick={() => setClinicId(c.id)}
                className={`shrink-0 min-h-[40px] px-4 rounded-full text-sm font-semibold border ${c.id === clinicId
                  ? "bg-purple-600 text-white border-purple-600"
                  : "bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800"}`}>
                {c.name}
              </button>
            ))}
            <button type="button" onClick={() => { if (guardPro("opd")) setShowClinicSetup(true); }} aria-label="Add OPD clinic"
              className="shrink-0 min-h-[40px] px-3 rounded-full border border-dashed border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400">
              <Plus className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          {clinic && !activeBlockFor(clinic.specialty) && (
            <p className="text-xs text-slate-600 dark:text-slate-400 px-1">
              {OPD_SPECIALTIES.find((s) => s.id === clinic.specialty)?.label}: the common OPD note is ready. The specialty panel comes in a later update.
            </p>
          )}

          <div className="grid grid-cols-3 gap-2">
            <Stat value={clinicVisits.length} label="Patients today" />
            <Stat value={signed} label="Signed" />
            <Stat value={toClarify} label="To clarify" tone={toClarify ? "amber" : undefined} />
          </div>

          {showHelp ? <HowOpdWorks onHide={hideHelp} /> : (
            <button type="button" onClick={() => setShowHelp(true)}
              className="text-xs font-semibold text-purple-700 dark:text-purple-300 flex items-center gap-1 px-1">
              <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" /> How OPD works
            </button>
          )}

          <VoiceManualTiles coachPrefix="opd"
            voiceHint="Dictate the visit"
            manualHint="Type the note yourself"
            onVoice={() => { if (guardPro("opd")) { setIntent("voice"); setSheet("new"); } }}
            onManual={() => { if (guardPro("opd")) { setIntent("manual"); setSheet("new"); } }} />
          <button type="button" onClick={() => { if (guardPro("opd")) { setIntent(null); setSheet("followup"); } }}
            className="w-full min-h-[48px] rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200 text-sm font-semibold flex items-center justify-center gap-2">
            <RotateCcw className="w-4 h-4" aria-hidden="true" /> Returning patient? Enter patient code
          </button>

          <div className="space-y-2">
            {clinicVisits.length === 0 && <p className="text-sm text-slate-500 px-1">No patients yet today in {clinic?.name}.</p>}
            {clinicVisits.map((v) => (
              <button key={v.id} type="button" onClick={() => setOpenVisitId(v.id)}
                className={`${card} w-full text-left p-3 space-y-1.5 hover:border-purple-300 dark:hover:border-purple-700`}>
                <div className="flex items-center gap-3">
                  <span className="w-11 h-11 rounded-xl bg-purple-600 text-white font-bold flex items-center justify-center">{v.token}</span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                      Token {v.token} · {v.visitType === "NEW" ? "New" : v.visitType === "FOLLOW_UP" ? "Follow-up" : "Report review"}
                      {(v.ageYears !== null || v.sex) && <span className="font-normal text-slate-600 dark:text-slate-400"> · {[v.ageYears !== null ? `${v.ageYears} y` : null, v.sex].filter(Boolean).join(" / ")}</span>}
                    </p>
                    <p className="text-xs text-slate-600 dark:text-slate-400 truncate">{v.ccPreview || "Not documented yet"}</p>
                  </div>
                  {v.status === "signed"
                    ? <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" aria-label="Signed" />
                    : <span className="text-[11px] px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200 shrink-0">Draft</span>}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <span className="text-[11px] px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-mono">{formatFollowUpCode(v.patientId)}</span>
                  {v.unconfirmedRxCount > 0 && (
                    <span className="text-[11px] px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200">{v.unconfirmedRxCount} Rx not confirmed</span>
                  )}
                  {v.openFlagCount > 0 && (
                    <span className="text-[11px] px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200 flex items-center gap-1">
                      <AlertTriangle className="w-3 h-3" aria-hidden="true" /> {v.openFlagCount} to clarify
                    </span>
                  )}
                </div>
              </button>
            ))}
          </div>
        </>
      )}

      <ClinicalQuickTools coachPrefix="opd"
        onOpenErGuide={() => onOpenErGuide?.()}
        onOpenPediatricCalculator={() => onOpenPediatricCalculator?.()} />


      {sheet && clinic && (
        <StartVisitSheet
          mode={sheet}
          clinic={clinic}
          suggestedToken={nextToken(clinic.id, visits)}
          intent={intent}
          onCancel={() => { setSheet(null); setIntent(null); }}
          onStart={async (form) => {
            try {
              const v = form.mode === "new"
                ? await startNewPatientVisit({ clinic, token: form.token, ageYears: form.ageYears, sex: form.sex, todaysVisits: visits, authorName })
                : await startFollowUpVisit({ clinic, token: form.token, code: form.code, visitType: form.visitType, todaysVisits: visits, authorName });
              setSheet(null);
              setVisitIntent(intent);
              setIntent(null);
              setOpenVisitFallback(v);
              setOpenVisitId(v.id);
              if (form.mode === "new") notify("Patient code created", `${formatFollowUpCode(v.patientId)} — it prints on the Rx slip. Ask the patient to bring it next time.`, "success");
            } catch (e: any) {
              notify("Could not start visit", e?.message || "Please try again.", "warning");
            }
          }}
        />
      )}
    </div>
  );
}

const HELP_KEY = "ermate.opd.howItWorks";

function HowOpdWorks({ onHide }: { onHide: () => void }) {
  const steps: [string, string][] = [
    ["Start", "Tap Voice scribe or Manual entry, then New patient. Returning patient with a slip? Use Enter patient code."],
    ["Document", "Speak or type the visit. Review the preview and tap Apply — nothing is saved before that."],
    ["Prescribe", "On the Rx tab, tick each medicine line. Missing dose, frequency or duration is never filled in for you."],
    ["Sign & print", "Sign the visit, then print the Rx slip. Copy to EMR from Preview if your hospital needs it."],
    ["Patient code", "The slip carries a code like MED-011226-K7Q (clinic · date · 3 letters). If the patient brings it back, their last diagnoses, medicines and trends come up for you to confirm. No name or UHID is ever stored."],
  ];
  return (
    <div className={`${card} p-4 space-y-2`} role="note" aria-label="How OPD works">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
          <HelpCircle className="w-4 h-4 text-purple-600" aria-hidden="true" /> How OPD works
        </h2>
        <button type="button" onClick={onHide} className="min-h-[32px] px-2 text-xs font-semibold text-slate-600 dark:text-slate-400">Got it, hide</button>
      </div>
      <ol className="space-y-1.5">
        {steps.map(([t, d], i) => (
          <li key={t} className="flex gap-2.5">
            <span className="w-5 h-5 shrink-0 rounded-full bg-purple-100 dark:bg-purple-950/50 text-purple-700 dark:text-purple-300 text-[11px] font-bold flex items-center justify-center">{i + 1}</span>
            <p className="text-[12.5px] text-slate-700 dark:text-slate-300"><span className="font-semibold text-slate-900 dark:text-white">{t}.</span> {d}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Stat({ value, label: text, tone }: { value: number; label: string; tone?: "amber" }) {
  return (
    <div className={`${card} p-3`}>
      <p className={`text-xl font-bold ${tone === "amber" ? "text-amber-700 dark:text-amber-300" : "text-slate-900 dark:text-white"}`}>{value}</p>
      <p className="text-[11px] text-slate-600 dark:text-slate-400">{text}</p>
    </div>
  );
}

function ClinicSetup({ onCreate, onCancel }: { onCreate: (n: string, s: OpdSpecialty, code: string) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [specialty, setSpecialty] = useState<OpdSpecialty>("GEN_MED");
  const [code, setCode] = useState(SPECIALTY_SHORT_CODES.GEN_MED);
  const [codeTouched, setCodeTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const validCode = normalizeClinicCode(code);
  return (
    <form className={`${card} p-4 space-y-3`} onSubmit={async (e) => {
      e.preventDefault();
      if (!validCode) return;
      setBusy(true); await onCreate(name, specialty, validCode); setBusy(false);
    }}>
      <div className="flex items-center justify-between">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">Add OPD clinic</h2>
        <button type="button" onClick={onCancel} aria-label="Close" className="p-2 text-slate-500"><X className="w-4 h-4" /></button>
      </div>
      <label className="block space-y-1"><span className={label}>Clinic name</span>
        <input className={input} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Medicine OPD 2" maxLength={40} required />
      </label>
      <label className="block space-y-1"><span className={label}>Specialty</span>
        <select className={input} value={specialty} onChange={(e) => {
          const sp = e.target.value as OpdSpecialty;
          setSpecialty(sp);
          if (!codeTouched) setCode(SPECIALTY_SHORT_CODES[sp]);
        }}>
          {OPD_SPECIALTIES.map((s) => <option key={s.id} value={s.id}>{s.label}{activeBlockFor(s.id) ? "" : " (common note)"}</option>)}
        </select>
      </label>
      <label className="block space-y-1"><span className={label}>Short code (2–4 letters)</span>
        <input className={`${input} font-mono uppercase tracking-widest`} value={code} maxLength={4} autoCapitalize="characters"
          onChange={(e) => { setCodeTouched(true); setCode(e.target.value.toUpperCase().replace(/[^A-Z]/g, "")); }} />
        <span className="block text-[11px] text-slate-600 dark:text-slate-400">
          Starts every patient code from this clinic, e.g. <span className="font-mono">{validCode || "MED"}-011226-K7Q</span>.
        </span>
      </label>
      <button type="submit" disabled={busy || !validCode} className="w-full min-h-[44px] rounded-xl bg-purple-600 text-white text-sm font-semibold disabled:opacity-60">
        {busy ? "Saving…" : "Add clinic"}
      </button>
    </form>
  );
}

type StartForm =
  | { mode: "new"; token: number; ageYears: number | null; sex: "M" | "F" | "Other" | null }
  | { mode: "followup"; token: number; code: string; visitType: "FOLLOW_UP" | "REPORT_REVIEW" };

function StartVisitSheet({ mode, clinic, suggestedToken, intent, onStart, onCancel }: {
  mode: "new" | "followup"; clinic: OpdClinic; suggestedToken: number; intent: "voice" | "manual" | null;
  onStart: (f: StartForm) => Promise<void>; onCancel: () => void;
}) {
  const [token, setToken] = useState(String(suggestedToken));
  const [age, setAge] = useState("");
  const [sex, setSex] = useState<"" | "M" | "F" | "Other">("");
  const [code, setCode] = useState("");
  const [visitType, setVisitType] = useState<"FOLLOW_UP" | "REPORT_REVIEW">("FOLLOW_UP");
  const [busy, setBusy] = useState(false);
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-end md:items-center justify-center" role="dialog" aria-modal="true"
      aria-label={mode === "new" ? "New OPD patient" : "Returning patient"}>
      <form className="w-full md:max-w-md bg-white dark:bg-slate-900 rounded-t-3xl md:rounded-3xl p-5 space-y-3 max-h-[90vh] overflow-y-auto"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          const t = Number(token);
          if (mode === "new") {
            const a = age.trim() === "" ? null : Number(age);
            await onStart({ mode: "new", token: t, ageYears: a !== null && Number.isFinite(a) ? a : null, sex: sex || null });
          } else {
            await onStart({ mode: "followup", token: t, code, visitType });
          }
          setBusy(false);
        }}>
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-900 dark:text-white">{mode === "new" ? "New patient" : "Returning patient"} · {clinic.name}</h2>
          <button type="button" onClick={onCancel} aria-label="Close" className="p-2 text-slate-500"><X className="w-4 h-4" /></button>
        </div>
        <label className="block space-y-1"><span className={label}>OPD token</span>
          <input className={input} type="number" min={1} max={9999} value={token} onChange={(e) => setToken(e.target.value)} required />
        </label>
        {mode === "new" ? (
          <>
            <div className="grid grid-cols-3 gap-2">
              <label className="block space-y-1 col-span-1"><span className={label}>Age</span>
                <input className={input} type="number" min={0} max={129} value={age} onChange={(e) => setAge(e.target.value)} />
              </label>
              <label className="block space-y-1 col-span-2"><span className={label}>Sex</span>
                <select className={input} value={sex} onChange={(e) => setSex(e.target.value as any)}>
                  <option value="">Not stated</option><option value="M">Male</option><option value="F">Female</option><option value="Other">Other</option>
                </select>
              </label>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              No name or UHID is stored. ErMate gives this patient a code like <span className="font-mono">{clinicCodeFor(clinic)}-DDMMYY-XXX</span> (clinic · today's date · 3 letters). It prints on the Rx slip — ask the patient to bring the slip next time.
            </p>
          </>
        ) : (
          <>
            <label className="block space-y-1"><span className={label}>Patient code (on the Rx slip)</span>
              <input className={`${input} font-mono uppercase tracking-widest`} value={code} onChange={(e) => setCode(e.target.value)}
                placeholder="MED-011226-K7Q" maxLength={20} autoCapitalize="characters" autoComplete="off" required />
              <span className="block text-[11px] text-slate-600 dark:text-slate-400">Printed next to “Patient code” on their last slip. Dashes and capitals don't matter.</span>
            </label>
            <label className="block space-y-1"><span className={label}>Visit type</span>
              <select className={input} value={visitType} onChange={(e) => setVisitType(e.target.value as any)}>
                <option value="FOLLOW_UP">Follow-up</option><option value="REPORT_REVIEW">Report review</option>
              </select>
            </label>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              No slip? Close this and start as a new patient — the visit just won't link to earlier ones. ErMate never guesses which patient it is.
            </p>
          </>
        )}
        <button type="submit" disabled={busy} className="w-full min-h-[48px] rounded-xl bg-emerald-600 text-white text-sm font-semibold disabled:opacity-60">
          {busy ? "Starting…" : intent === "voice" ? "Start voice scribe" : intent === "manual" ? "Start manual entry" : "Start visit"}
        </button>
      </form>
    </div>
  );
}