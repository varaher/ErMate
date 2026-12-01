import React, { useMemo, useState } from "react";
import { AlertTriangle, ArrowLeft, Check, Loader2, Mic, Pencil, ShieldAlert } from "lucide-react";
import type { OpdExtraction, OpdObservation, OpdVisit } from "./opdTypes";
import { OPD_VISIT_TYPES } from "./opdTypes";
import {
  EXAM_SYSTEMS, allergyHits, extractionCounts, formatFollowUpCode, formatObservation, missingCoreVitals, rxMissing, visitGapSummary,
} from "./opdLogic";
import { CHRONIC_ITEMS, MEDICINE_BLOCK_ID, SCREEN_ITEMS } from "./opdSpecialty";
import { EdBlock, EdText, INLINE_EDIT_CSS, InlineEditCtx } from "../components/InlineEdit";
import { RX_FIELDS, RX_FIELD_LABEL, dxToLine, getOpdField, obsToLine, type PreviewConflict } from "./opdPreviewEdit";

/**
 * Full-screen editable OPD scribe preview (OPD Phase 1, 1 Dec 2026).
 *
 * Shows the consolidated, reviewed draft of the visit. "Edit" turns every section into a typeable place
 * (the same InlineEdit primitives as the ER case sheet). Each edit goes to the parent, which writes it into
 * the STRUCTURED OPD field (opdPreviewEdit.setOpdField) — never into export-text overrides.
 * Nothing is saved, signed or confirmed here until the doctor presses Apply.
 */
export interface ConcurrentChange { paths: string[] }

interface Props {
  draft: OpdVisit;
  lastExtraction: OpdExtraction;
  spoken: string[];
  dictationConflicts: PreviewConflict[];
  concurrent: ConcurrentChange | null;
  editedCount: number;
  saving: boolean;
  saveError: string | null;
  onEdit: (key: string, value: string) => void;
  onResolveConflict: (c: PreviewConflict, use: "mine" | "new") => void;
  onResolveConcurrent: (use: "mine" | "theirs") => void;
  onApply: () => Promise<boolean>;
  onDiscard: () => void;
  onAddMore: () => void;
}

const S = "opd"; // section id passed to the shared InlineEdit primitives; the key carries the OPD field
const ND = "Not documented";
const box = "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3 space-y-1";
const head = "text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wide";
const body = "text-sm text-slate-800 dark:text-slate-200";
const CARRIED = " [carried forward — not yet confirmed]";
const PATH_LABEL: Record<string, string> = {
  chiefComplaint: "chief complaint", hpi: "history", sinceLastVisit: "since last visit", pastHistory: "past history",
  currentMeds: "current medications", stoppedMeds: "stopped medicines", allergies: "allergies", vitals: "vitals",
  exam: "examination", reports: "reports", diagnoses: "diagnosis", differentials: "differentials",
  investigationsOrdered: "investigations", advice: "advice", redFlags: "red flags", referral: "referral", review: "review",
  rx: "prescription", flags: "clarifications", specialtyData: "specialty section", emrEdits: "edited EMR wording",
};
const pathLabel = (p: string) => {
  const parts = p.split(".");
  return PATH_LABEL[parts[1]] || PATH_LABEL[parts[0]] || parts[parts.length - 1];
};

function Section({ title, children, tag }: { title: string; children: React.ReactNode; tag?: string }) {
  return (
    <div className={box}>
      <p className={head}>{title}{tag ? <span className="ml-2 normal-case font-semibold text-amber-700 dark:text-amber-300">{tag}</span> : null}</p>
      <div className={`${body} space-y-1`}>{children}</div>
    </div>
  );
}

/** A text field shown as paragraphs; typeable in edit mode. */
function Para({ k, text, hint }: { k: string; text: string | null; hint?: string }) {
  const ls = (text || "").split("\n").filter((l) => l.trim());
  return <EdBlock s={S} k={k} lines={ls} hint={hint} shown={ls.length ? ls.map((l, i) => <p key={i} className="whitespace-pre-line">{l}</p>) : <p className="text-slate-500 italic">{ND}</p>} />;
}
/** A list field (one item per line). */
function List({ k, items, hint }: { k: string; items: string[]; hint?: string }) {
  return <EdBlock s={S} k={k} kind="dash" lines={items} hint={hint}
    shown={items.length ? items.map((l, i) => <p key={i} className="pl-2">- {l}</p>) : <p className="text-slate-500 italic">{ND}</p>} />;
}
function Obs({ k, list, hint, extra }: { k: string; list: OpdObservation[]; hint: string; extra?: string[] }) {
  const shownLines = [...list.map(formatObservation), ...(extra || [])];
  return <EdBlock s={S} k={k} lines={list.map(obsToLine)} hint={hint}
    shown={shownLines.length ? <p>{shownLines.join(", ")}</p> : <p className="text-slate-500 italic">{ND}</p>} />;
}

export default function OpdScribePreview(p: Props) {
  const { draft: v } = p;
  const c = v.core;
  const [editing, setEditing] = useState(false);
  const gaps = visitGapSummary(v);
  const counts = extractionCounts(p.lastExtraction);
  const found = [
    counts.history && `${counts.history} history items`, counts.meds && `${counts.meds} medicines`, counts.allergies && "allergies",
    counts.vitals && `${counts.vitals} vitals`, counts.exam && `${counts.exam} exam`, counts.reports && `${counts.reports} results`,
    counts.diagnoses && `${counts.diagnoses} diagnoses`, counts.rx && `${counts.rx} Rx lines`, counts.orders && `${counts.orders} orders/advice`,
  ].filter(Boolean) as string[];
  const nothingInLast = found.length === 0 && counts.flags === 0;
  const blocked = p.saving || p.dictationConflicts.length > 0 || !!p.concurrent;
  const visitTypeLabel = OPD_VISIT_TYPES.find((t) => t.id === v.visitType)?.label || v.visitType;
  const med = v.specialtyData.blockId === MEDICINE_BLOCK_ID ? v.specialtyData.medicine : undefined;
  const openFlags = v.flags.filter((f) => !f.resolved);
  const ctx = useMemo(() => ({ editing, onEdit: (_s: string, k: string, val: string) => p.onEdit(k, val) }), [editing, p.onEdit]);

  return (
    <div className="fixed inset-0 z-50 bg-slate-50 dark:bg-slate-950 flex flex-col" role="dialog" aria-modal="true" aria-label="Preview OPD note">
      <style>{INLINE_EDIT_CSS}</style>
      <div className="bg-white/95 dark:bg-slate-950/95 border-b border-slate-200 dark:border-slate-800 px-4 pt-3 pb-3">
        <div className="max-w-3xl mx-auto space-y-1">
          <div className="flex items-center justify-between gap-2">
            <button type="button" onClick={p.onDiscard} disabled={p.saving} className="min-h-[40px] flex items-center gap-1 text-sm text-purple-700 dark:text-purple-300">
              <ArrowLeft className="w-4 h-4" aria-hidden="true" /> Back
            </button>
            <button
              type="button"
              id="opd-preview-edit-toggle"
              aria-pressed={editing}
              disabled={p.saving}
              onClick={() => { if (editing) (document.activeElement as HTMLElement | null)?.blur?.(); setEditing((x) => !x); }}
              className={`min-h-[44px] px-4 rounded-xl text-xs font-bold border inline-flex items-center gap-2 ${editing
                ? "bg-purple-600 hover:bg-purple-700 text-white border-purple-600"
                : "bg-purple-50 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300 border-purple-300 dark:border-purple-800"}`}
            >
              {editing ? <Check className="w-3.5 h-3.5" /> : <Pencil className="w-3.5 h-3.5" />}
              {editing ? "Done editing" : "Edit"}
            </button>
          </div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">Preview OPD note</h2>
          <p className="text-xs text-amber-800 dark:text-amber-300 font-semibold">
            Not saved yet · {v.clinicName} · Token {v.token} · {visitTypeLabel} · {formatFollowUpCode(v.patientId)}
            {p.editedCount > 0 ? ` · ${p.editedCount} field${p.editedCount === 1 ? "" : "s"} corrected` : ""}
          </p>
          {editing && <p className="text-xs text-purple-800 dark:text-purple-200">Tap any highlighted place to correct it. Leave a place empty if it was not examined — empty stays “Not documented”.</p>}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3">
        <InlineEditCtx.Provider value={ctx}>
          <div className={`max-w-3xl mx-auto space-y-3 pb-32 ${editing ? "ie-on" : ""}`}>
            <div className="rounded-2xl border border-purple-200 dark:border-purple-800 bg-purple-50 dark:bg-purple-950/30 p-3 space-y-1">
              <p className="text-sm font-semibold text-purple-900 dark:text-purple-100">
                {nothingInLast ? "Nothing clinical was found in the last dictation." : `${p.spoken.length > 1 ? "Added" : "Found"}: ${found.join(" · ")}`}
              </p>
              {p.lastExtraction.attestedNormal && (
                <p className="text-xs text-purple-800 dark:text-purple-200">You attested a normal examination: CVS, respiratory and abdomen get normal findings (tagged). Other systems are never auto-filled.</p>
              )}
              <details className="text-xs text-purple-900 dark:text-purple-200">
                <summary className="cursor-pointer">What you said{p.spoken.length > 1 ? ` (${p.spoken.length} dictations)` : ""}</summary>
                {p.spoken.map((t, i) => <p key={i} className="mt-1 whitespace-pre-wrap">{p.spoken.length > 1 ? `${i + 1}. ` : ""}{t}</p>)}
              </details>
            </div>

            {p.concurrent && (
              <div className="rounded-2xl border-2 border-rose-400 dark:border-rose-700 bg-rose-50 dark:bg-rose-950/30 p-3 space-y-2" role="alert">
                <p className="text-sm font-bold text-rose-900 dark:text-rose-100 flex items-center gap-1.5"><ShieldAlert className="w-4 h-4" aria-hidden="true" /> Changed on another device</p>
                <p className="text-xs text-rose-900 dark:text-rose-200">While you were reviewing, this visit was saved elsewhere with different {Array.from(new Set(p.concurrent.paths.map(pathLabel))).join(", ")}. Other changes were combined. Choose which version to keep for these:</p>
                <div className="flex gap-2">
                  <button type="button" onClick={() => p.onResolveConcurrent("mine")} className="min-h-[44px] flex-1 rounded-xl bg-rose-600 text-white text-xs font-semibold">Keep my reviewed version</button>
                  <button type="button" onClick={() => p.onResolveConcurrent("theirs")} className="min-h-[44px] flex-1 rounded-xl border border-rose-300 text-rose-800 dark:text-rose-200 text-xs font-semibold">Keep the other device's</button>
                </div>
              </div>
            )}

            {p.dictationConflicts.map((cf) => (
              <div key={cf.key} className="rounded-2xl border-2 border-amber-400 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 p-3 space-y-2" role="alert">
                <p className="text-sm font-bold text-amber-900 dark:text-amber-100">New dictation differs from your correction — {cf.label}</p>
                <div className="grid sm:grid-cols-2 gap-2 text-xs">
                  <div><p className="font-semibold text-amber-900 dark:text-amber-200">Your correction (kept for now)</p><p className="whitespace-pre-wrap">{cf.mine || ND}</p></div>
                  <div><p className="font-semibold text-amber-900 dark:text-amber-200">From the new dictation</p><p className="whitespace-pre-wrap">{cf.proposed || ND}</p></div>
                </div>
                <div className="flex gap-2">
                  <button type="button" onClick={() => p.onResolveConflict(cf, "mine")} className="min-h-[40px] flex-1 rounded-xl border border-amber-400 text-amber-900 dark:text-amber-100 text-xs font-semibold">Keep mine</button>
                  <button type="button" onClick={() => p.onResolveConflict(cf, "new")} className="min-h-[40px] flex-1 rounded-xl bg-amber-600 text-white text-xs font-semibold">Use new</button>
                </div>
              </div>
            ))}

            {(gaps.openFlags > 0 || gaps.unconfirmedRx > 0) && (
              <div className="rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 space-y-1">
                <p className="text-sm font-bold text-amber-900 dark:text-amber-100 flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4" aria-hidden="true" /> Check before signing
                </p>
                {gaps.openFlags > 0 && <p className="text-xs text-amber-900 dark:text-amber-200">{gaps.openFlags} items need clarification (shown as [CLARIFY]). Nothing was filled in for you.</p>}
                {gaps.unconfirmedRx > 0 && <p className="text-xs text-amber-900 dark:text-amber-200">{gaps.unconfirmedRx} prescription lines need your tick on the Rx tab before the slip can print. Applying does not confirm them.</p>}
              </div>
            )}

            <Section title="Chief complaint"><Para k="cc" text={c.chiefComplaint} /></Section>
            <Section title="History of presenting illness"><Para k="hpi" text={c.hpi} /></Section>
            {(v.visitType !== "NEW" || c.sinceLastVisit || editing) && <Section title="Since last visit"><Para k="since" text={c.sinceLastVisit} /></Section>}
            <Section title="Past medical history"><Para k="past" text={c.pastHistory} /></Section>

            <Section title="Current medications" tag={c.currentMeds.some((m) => m.carried) ? "some carried forward" : undefined}>
              <EdBlock s={S} k="meds" kind="dash" lines={c.currentMeds.map((m) => m.text)} hint="One medicine per line"
                shown={c.currentMeds.length ? c.currentMeds.map((m) => <p key={m.id} className="pl-2">- {m.text}{m.carried ? <span className="text-amber-700 dark:text-amber-300 text-xs">{CARRIED}</span> : null}</p>) : <p className="text-slate-500 italic">{ND}</p>} />
              {(c.stoppedMeds.length > 0 || editing) && (
                <div className="pt-1"><p className="text-xs font-semibold text-slate-500">Stopped</p><List k="stopped" items={c.stoppedMeds} hint="Stopped medicines, one per line" /></div>
              )}
            </Section>

            <Section title="Allergies" tag={c.allergies.carried ? "carried forward — confirm" : undefined}>
              <EdBlock s={S} k="allergies" lines={getOpdField(v, "allergies").split("\n").filter(Boolean)}
                hint="Not documented — type allergies one per line, or “No known drug allergies”"
                shown={<p>{c.allergies.status === "documented" ? c.allergies.items.join(", ") : c.allergies.status === "nkda" ? "No known drug allergies (as stated)" : <span className="text-slate-500 italic">{ND}</span>}</p>} />
            </Section>

            <Section title="Vitals">
              <Obs k="vitals" list={c.vitals} hint="One per line, e.g. BP: 130/80 mmHg"
                extra={editing ? [] : missingCoreVitals(v).map((n) => `${n} ${ND.toLowerCase()}`)} />
            </Section>

            <Section title="Examination">
              {EXAM_SYSTEMS.map(({ id, label }) => {
                const e = c.exam[id];
                const shown = e.status === "documented" && e.text ? e.text
                  : e.status === "not_assessed" ? `Not assessed${e.reason ? ` (${e.reason})` : ""}`
                  : e.status === "unable" ? `Unable to assess${e.reason ? ` (${e.reason})` : ""}` : null;
                if (!shown && !editing) return null;
                return (
                  <p key={id}>
                    <span className="font-semibold">{label}: </span>
                    <EdText s={S} k={`exam:${id}`} text={getOpdField(v, `exam:${id}`)} hint={shown || ND} shown={shown} />
                    {e.source === "attested-normal" && <span className="ml-1 text-[10px] text-purple-700 dark:text-purple-300">[attested normal]</span>}
                  </p>
                );
              })}
              {!editing && EXAM_SYSTEMS.every(({ id }) => c.exam[id].status === "not_documented") && <p className="text-slate-500 italic">{ND}</p>}
            </Section>

            <Section title="Investigations / reports reviewed">
              <Obs k="reports" list={c.reports} hint="One per line, e.g. HbA1c: 8.2 % (12 Nov)" />
            </Section>

            {med && (
              <Section title="Chronic disease review">
                {CHRONIC_ITEMS.map((it) => {
                  const t = getOpdField(v, `chronic:${it.key}`);
                  const e = med.chronic[it.key];
                  if (!t && !editing) return null;
                  return <p key={it.key}><span className="font-semibold">{it.label}: </span><EdText s={S} k={`chronic:${it.key}`} text={t} hint="Known / New today / Absent — control" />{e.carried ? <span className="text-amber-700 dark:text-amber-300 text-xs">{CARRIED}</span> : null}</p>;
                })}
                {(["bp", "hba1c", "ldl"] as const).map((k) => {
                  const t = getOpdField(v, `target:${k}`);
                  if (!t && !editing) return null;
                  return <p key={k}><span className="font-semibold">Target {k === "bp" ? "BP" : k === "hba1c" ? "HbA1c" : "LDL"}: </span><EdText s={S} k={`target:${k}`} text={t} /></p>;
                })}
                {SCREEN_ITEMS.map((it) => {
                  const t = getOpdField(v, `screen:${it.key}`);
                  if (!t && !editing) return null;
                  return <p key={it.key}><span className="font-semibold">{it.label}: </span><EdText s={S} k={`screen:${it.key}`} text={t} hint="Done / Not done / Due — detail" /></p>;
                })}
                {!editing && !CHRONIC_ITEMS.some((it) => getOpdField(v, `chronic:${it.key}`)) && !getOpdField(v, "target:bp") && !getOpdField(v, "target:hba1c") && !getOpdField(v, "target:ldl")
                  && !SCREEN_ITEMS.some((it) => getOpdField(v, `screen:${it.key}`)) && <p className="text-slate-500 italic">{ND}</p>}
              </Section>
            )}

            <Section title="Diagnosis">
              <EdBlock s={S} k="dx" lines={c.diagnoses.filter((d) => d.status === "active").map(dxToLine)} hint="One per line; add “(suspected)” if provisional"
                shown={c.diagnoses.some((d) => d.status === "active")
                  ? c.diagnoses.filter((d) => d.status === "active").map((d, i) => <p key={d.id}>{i + 1}. {dxToLine(d)}{d.icd10 ? ` (ICD-10 ${d.icd10})` : ""}{d.carried ? <span className="text-amber-700 dark:text-amber-300 text-xs">{CARRIED}</span> : null}</p>)
                  : <p className="text-slate-500 italic">{ND}</p>} />
            </Section>
            <Section title="Differential diagnosis"><List k="ddx" items={c.differentials} /></Section>

            <Section title="Prescription">
              {v.rx.length === 0 && !editing && <p className="text-slate-500 italic">{ND}</p>}
              {v.rx.map((r, i) => {
                const hits = allergyHits(r, c.allergies);
                const miss = rxMissing(r);
                return (
                  <div key={r.id} className={`rounded-xl border p-2 space-y-0.5 ${hits.length ? "border-rose-400 dark:border-rose-700" : "border-slate-200 dark:border-slate-800"}`}>
                    <p className="font-semibold">{i + 1}. <EdText s={S} k={`rx:${r.id}:drug`} text={r.drug} hint="Drug (clear to remove the line)" /></p>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-3 text-xs">
                      {RX_FIELDS.filter((f) => f !== "drug").map((f) => {
                        const val = ((r as any)[f] as string | null) || "";
                        if (!val && !editing && f !== "dose" && f !== "route" && f !== "frequency" && f !== "duration") return null;
                        return (
                          <p key={f}>
                            <span className={`font-semibold ${miss.includes(f) ? "text-amber-700 dark:text-amber-300" : "text-slate-500"}`}>{RX_FIELD_LABEL[f]}: </span>
                            <EdText s={S} k={`rx:${r.id}:${f}`} text={val} hint={miss.includes(f) ? "not stated" : "—"} shown={val || (miss.includes(f) ? <span className="text-amber-700 dark:text-amber-300">not stated</span> : "—")} />
                          </p>
                        );
                      })}
                    </div>
                    <p className="text-[11px]">
                      {r.confirmed ? <span className="text-emerald-700 dark:text-emerald-300">Confirmed</span> : <span className="text-amber-700 dark:text-amber-300">Not confirmed — tick on the Rx tab after Apply</span>}
                      {hits.length > 0 && <span className="ml-2 font-bold text-rose-700 dark:text-rose-300">Possible allergy: {hits.join(", ")}{r.allergyOverride ? ` — override: ${r.allergyOverride}` : " — reason needed to print"}</span>}
                    </p>
                  </div>
                );
              })}
              {editing && <p className="text-xs"><span className="font-semibold">Add a medicine: </span><EdText key={`rxnew-${v.rx.length}`} s={S} k="rxNew" text="" hint="Type the drug, then fill its dose, route, frequency and duration" /></p>}
            </Section>

            <Section title="Investigations ordered"><List k="inv" items={c.investigationsOrdered} /></Section>
            <Section title="Advice"><List k="advice" items={c.advice} /></Section>
            <Section title="Return immediately if (red flags)"><List k="redflags" items={c.redFlags} /></Section>
            <Section title="Referral"><Para k="referral" text={c.referral} /></Section>
            <Section title="Review / follow-up">
              <EdText s={S} k="review" text={c.review.text || ""} hint="e.g. after 4 weeks with reports"
                shown={c.review.text ? `${c.review.text}${c.review.date ? ` (on ${c.review.date})` : ""}` : <span className="text-slate-500 italic">{ND}</span>} />
            </Section>

            {openFlags.length > 0 && (
              <Section title="To clarify">
                {openFlags.map((f) => <p key={f.id} className="text-amber-800 dark:text-amber-200">[CLARIFY: {f.order} — {f.issue}]</p>)}
              </Section>
            )}
          </div>
        </InlineEditCtx.Provider>
      </div>

      <div className="fixed left-0 right-0 bottom-0 bg-white/95 dark:bg-slate-950/95 border-t border-slate-200 dark:border-slate-800 px-4 py-3">
        <div className="max-w-3xl mx-auto space-y-2">
          {p.saveError && <p className="text-xs font-semibold text-rose-700 dark:text-rose-300" role="alert">{p.saveError}</p>}
          <div className="flex gap-2">
            <button type="button" onClick={p.onDiscard} disabled={p.saving}
              className="min-h-[48px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-300 disabled:opacity-50">Discard</button>
            <button type="button" onClick={() => { (document.activeElement as HTMLElement | null)?.blur?.(); p.onAddMore(); }} disabled={p.saving}
              className="min-h-[48px] px-4 rounded-xl border border-purple-200 dark:border-purple-800 text-sm font-semibold text-purple-800 dark:text-purple-200 flex items-center gap-1.5 disabled:opacity-50">
              <Mic className="w-4 h-4" aria-hidden="true" /> Add more
            </button>
            <button type="button" onClick={() => void p.onApply()} disabled={blocked}
              className="flex-1 min-h-[48px] rounded-xl bg-emerald-600 text-white text-sm font-semibold disabled:opacity-50 flex items-center justify-center gap-1.5">
              {p.saving ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Check className="w-4 h-4" aria-hidden="true" />}
              {p.saving ? "Saving…" : "Apply to note"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}