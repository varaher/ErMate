import React, { useEffect, useMemo, useRef, useState } from "react";
import { onAuthStateChanged } from "firebase/auth";
import { collection, doc, onSnapshot, runTransaction } from "firebase/firestore";
import { Activity, BookOpen, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, ClipboardList, Download, FileText, Filter, GraduationCap, HeartPulse, Hospital, Lock, RefreshCw, Search, Stethoscope, Syringe, Target, Users } from "lucide-react";
import { auth, db } from "../firebase";
import type { ClinicalCase, LogbookEntry, LogbookParticipation, LogbookSupervision } from "../types";
import { guardPro } from "../lib/entitlements";
import { csvCell, findIdentifierRisk, hasLogbookConfirmation, logbookTriageLabel, LOGBOOK_SCHEMA } from "../utils/logbookModel";
import { pendingLogbookIds, syncCaseToLogbookDirect } from "../utils/logbookSync";

const panel = "rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4 shadow-sm";
const input = "w-full min-w-0 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2.5 text-sm text-slate-800 dark:text-slate-100";
const primary = "rounded-xl bg-indigo-700 hover:bg-indigo-600 text-white font-semibold text-sm px-4 py-2.5 disabled:opacity-50";
const secondary = "rounded-xl border border-indigo-200 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 font-semibold text-sm px-3 py-2.5 disabled:opacity-50";
const systems = ["Not classified", "Cardiovascular", "Respiratory", "Neurology", "Gastrointestinal", "Renal / urology", "Endocrine / metabolic", "Infectious disease", "Trauma / orthopaedics", "Toxicology", "Obstetrics / gynaecology", "Psychiatry", "ENT / ophthalmology", "Other"];
const roles = ["Not confirmed", "Primary clinician", "Shared care", "Consultation", "Assisted", "Observed"];
const participation: LogbookParticipation[] = ["Not confirmed", "Observed", "Assisted", "Performed"];
const supervision: LogbookSupervision[] = ["Not documented", "Directly supervised", "Indirectly supervised", "Independent"];
const titleOf = (e: LogbookEntry) => e.finalDiagnosis || e.provisionalDiagnosis || e.caseCategory || "Case — diagnosis not documented";
const ageOf = (e: LogbookEntry) => e.ageBand || e.ageGroup || "Unknown";
const dateOf = (e: LogbookEntry) => /^\d{4}-\d{2}-\d{2}$/.test(e.dateSeen || "") ? e.dateSeen! : "Not documented";
const triageCode = (e: LogbookEntry) => e.triageLevel ? `P${e.triageLevel}` : (/^P[123]\b/.test(e.triageCategory || "") ? `${e.triageCategory!.slice(0,2)} legacy` : "Unknown");
const tone = (e: LogbookEntry) => triageCode(e).startsWith("P1") ? "bg-rose-100 text-rose-700" : triageCode(e) === "Unknown" ? "bg-slate-100 text-slate-600" : /^P[23]/.test(triageCode(e)) ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-700";
function monthKey(d: Date) { const p = new Intl.DateTimeFormat("en-CA", {timeZone:"Asia/Kolkata", year:"numeric", month:"2-digit"}).formatToParts(d); return `${p.find(x=>x.type==="year")?.value}-${p.find(x=>x.type==="month")?.value}`; }
function monthBefore(key: string) { const [y,m] = key.split("-").map(Number); return `${m===1?y-1:y}-${String(m===1?12:m-1).padStart(2,"0")}`; }
const html = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
const allowedSupervision=(p:LogbookParticipation):LogbookSupervision[]=>p==="Performed"?supervision:p==="Assisted"?["Not documented","Directly supervised","Indirectly supervised"]:["Not documented"];
const safeNote=(s?:string)=>findIdentifierRisk(s)?"[withheld - review for patient identifiers]":(s||"");
function participationFor(e: LogbookEntry, eventId: string) { return e.procedureParticipation?.[eventId]?.participation || "Not confirmed"; }

function Field({label,children}: {label:string;children:React.ReactNode}) { return <label className="block min-w-0 space-y-1"><span className="block text-xs font-semibold text-slate-600 dark:text-slate-300">{label}</span>{children}</label>; }
function Metric({label,value,detail,icon:Icon,color}: {label:string;value:number|string;detail:string;icon:React.ElementType;color:string}) { return <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 bg-slate-50/80 dark:bg-slate-800/60 flex gap-2 items-start"><span className={`rounded-lg p-2 ${color}`}><Icon className="w-5 h-5"/></span><div className="min-w-0"><div className="text-xs font-semibold">{label}</div><div className="text-2xl font-bold tabular-nums leading-tight">{value}</div><div className="text-xs text-slate-500 break-words">{detail}</div></div></div>; }
function EntryList({entries,onOpen}: {entries:LogbookEntry[];onOpen:(id:string)=>void}) { return entries.length ? <div className="divide-y divide-slate-200 dark:divide-slate-700">{entries.map(e => <button type="button" key={e.entryId} onClick={()=>onOpen(e.entryId)} className="w-full text-left flex items-center gap-3 py-3 hover:bg-slate-50 dark:hover:bg-slate-800"><span className={`text-xs font-bold rounded-lg px-2 py-2 shrink-0 ${tone(e)}`}>{triageCode(e)}</span><span className="flex-1 min-w-0"><span className="block font-bold text-sm break-words">{titleOf(e)}</span><span className="block text-xs text-slate-500 mt-1">{dateOf(e)} · {ageOf(e)} · {e.gender || "Unknown"} · {e.caseCategory || "Unclassified"}</span><span className="block text-xs text-slate-500 mt-1">{e.disposition || "Disposition not documented"}</span></span><ChevronRight className="w-4 h-4 shrink-0 text-slate-400"/></button>)}</div> : <div className="text-center py-8 text-sm text-slate-500">No cases match this selection.</div>; }

function annotations(e: LogbookEntry) { return {clinicalRole:e.clinicalRole || roles[0],clinicalSystem:e.clinicalSystem || systems[0],supervisorLabel:e.supervisorLabel || "",learningPoints:e.learningPoints || "",skills:e.skills || [],procedureParticipation:e.procedureParticipation || {}}; }
function CaseDetail({entry,uid,onBack}: {entry:LogbookEntry;uid:string;onBack:()=>void}) {
  const [base,setBase] = useState(()=>annotations(entry));
  const [form,setForm] = useState(()=>annotations(entry));
  const [skills,setSkills] = useState(()=>entry.skills?.join(", ") || "");
  const [busy,setBusy] = useState(false); const [message,setMessage]=useState("");
  const dirty = JSON.stringify(base)!==JSON.stringify(form) || skills!==base.skills.join(", ");
  const set = (k: keyof typeof form, v: any) => setForm(f=>({...f,[k]:v}));
  // Participation and supervision must agree: "Independent" only means something for a procedure you performed.
  const setPart = (id:string,patch:{participation?:string;supervision?:string}) => {
    const cur=form.procedureParticipation[id]||{participation:"Not confirmed" as LogbookParticipation,supervision:"Not documented" as LogbookSupervision};
    const part=(patch.participation||cur.participation) as LogbookParticipation;
    let sup=(patch.supervision||cur.supervision) as LogbookSupervision;
    if(!allowedSupervision(part).includes(sup)) sup="Not documented";
    set("procedureParticipation",{...form.procedureParticipation,[id]:{participation:part,supervision:sup}});
  };
  const readField = (label:string,value:unknown) => <Field label={label}><div className={input+" bg-slate-50 dark:bg-slate-800/70"}>{String(value || "Not documented")}</div></Field>;
  async function save() {
    if (busy || auth.currentUser?.uid!==uid) return;
    setBusy(true);setMessage("");
    try {
      const next = {...form, skills:skills.split(",").map(x=>x.trim()).filter(Boolean).slice(0,30), learningPoints:form.learningPoints.trim().slice(0,1000), supervisorLabel:form.supervisorLabel.trim().slice(0,100)};
      const risk=findIdentifierRisk(next.learningPoints)||findIdentifierRisk(next.skills.join(" "))||findIdentifierRisk(next.supervisorLabel);
      if(risk){setMessage(`Not saved: your notes appear to contain ${risk}. Remove patient identifiers, then save again.`);setBusy(false);return;}
      // A source refresh must not overwrite personal edits; concurrent edits of the same personal fields require review.
      await runTransaction(db, async tx=>{
        const ref=doc(db,"users",uid,"logbook",entry.entryId);const snap=await tx.get(ref);
        if (!snap.exists() || auth.currentUser?.uid!==uid || snap.data().ownerUid!==uid) throw new Error("Record unavailable");
        if (JSON.stringify(annotations(snap.data() as LogbookEntry))!==JSON.stringify(base)) throw new Error("Personal details changed on another device. Reopen this entry before saving.");
        tx.update(ref,{...next,updatedAt:new Date().toISOString()});
      });
      setBase(next);setForm(next);setSkills(next.skills.join(", "));setMessage("Portfolio details saved.");
    }catch(e:any){setMessage(e?.message?.includes("another device")?e.message:"Could not save portfolio details. Please retry.");}finally{setBusy(false);}
  }
  async function refresh() {
    if (!entry.sourceCaseId || dirty || busy) return;
    setBusy(true);const s=await syncCaseToLogbookDirect({id:entry.sourceCaseId},uid);setMessage(s==="saved"?"Updated from the saved case.":"Could not refresh this source case. Your portfolio remains available.");setBusy(false);
  }
  return <div className="space-y-4">
    <div className="flex items-center justify-between gap-2"><button type="button" onClick={()=>{if(!dirty || window.confirm("Discard unsaved portfolio edits?"))onBack();}} className="flex items-center gap-1 text-indigo-700 dark:text-indigo-300 text-sm font-semibold"><ChevronLeft className="w-4 h-4"/> My Logbook</button><button type="button" className={primary} disabled={!dirty||busy} onClick={()=>void save()}>{busy?"Saving…":"Save"}</button></div>
    <div><h2 className="text-2xl font-bold">Case Entry</h2><p className="text-sm text-slate-500">Linked to a saved clinical case · add your training details</p></div>
    <div className="flex flex-wrap gap-2 text-xs font-semibold"><span className="bg-indigo-100 text-indigo-800 rounded-lg px-3 py-1.5">{entry.caseCategory||"Unclassified"}</span><span className={`${tone(entry)} rounded-lg px-3 py-1.5`}>{logbookTriageLabel(entry)}</span><span className="bg-slate-100 text-slate-700 rounded-lg px-3 py-1.5">Case-linked</span></div>
    <section className={panel+" space-y-3"}><h3 className="flex gap-2 items-center text-sm font-bold"><ClipboardList className="w-4 h-4 text-indigo-700"/> Case Details</h3><div className="grid grid-cols-2 gap-3">{readField("Date",dateOf(entry))}{readField("Location / hospital",entry.hospitalNameAtTime||"Not documented")}{readField("Age group",ageOf(entry))}{readField("Gender",entry.gender)}{readField("Triage",logbookTriageLabel(entry))}{readField("Case type",entry.caseCategory)}</div><p className="text-xs text-slate-500">Clinical fields are read-only here. Correct the original case sheet and save to update them.</p><button type="button" onClick={()=>void refresh()} disabled={busy||dirty||!entry.sourceCaseId} className={secondary+" flex gap-2 items-center"}><RefreshCw className="w-4 h-4"/> Refresh from saved case</button></section>
    <section className={panel+" space-y-3"}><h3 className="flex gap-2 items-center text-sm font-bold"><HeartPulse className="w-4 h-4 text-indigo-700"/> Diagnosis &amp; Disposition</h3>{readField("Provisional diagnosis",entry.provisionalDiagnosis)}{readField("Documented differential diagnoses",entry.documentedDifferentials)}{readField("Final diagnosis (finalized summary)",entry.finalDiagnosis)}{readField("Recorded disposition",entry.disposition)}</section>
    <section className={panel+" space-y-3"}><h3 className="flex items-center gap-2 text-sm font-bold"><Users className="w-4 h-4 text-indigo-700"/> Clinical &amp; Training Information</h3><div className="grid grid-cols-1 sm:grid-cols-2 gap-3"><Field label="Clinical role"><select className={input} value={form.clinicalRole} onChange={e=>set("clinicalRole",e.target.value)}>{roles.map(x=><option key={x}>{x}</option>)}</select></Field><Field label="Clinical system"><select className={input} value={form.clinicalSystem} onChange={e=>set("clinicalSystem",e.target.value)}>{systems.map(x=><option key={x}>{x}</option>)}</select></Field></div><Field label="Supervisor (self-reported, optional)"><input className={input} maxLength={100} value={form.supervisorLabel} onChange={e=>set("supervisorLabel",e.target.value)} placeholder="Name / designation"/></Field>
    <h4 className="text-sm font-semibold pt-2">Procedural exposure</h4>{!(entry.procedureEvents||[]).length && <p className="text-sm text-slate-500">No recognized procedure documented in the source case.</p>}{(entry.procedureEvents||[]).map(p=><div key={p.id} className="border border-slate-200 dark:border-slate-700 rounded-xl p-3 space-y-2"><div className="text-sm font-semibold">{p.name}</div><div className="text-xs text-slate-500">{p.source==="note"?"Procedure note":p.source==="other"?"Other procedures":"Case checklist"}{p.date?` · ${p.date}`:""}</div><div className="grid grid-cols-2 gap-2"><Field label="Your participation"><select className={input} value={form.procedureParticipation[p.id]?.participation||"Not confirmed"} onChange={e=>setPart(p.id,{participation:e.target.value})}>{participation.map(x=><option key={x}>{x}</option>)}</select></Field><Field label="Supervision"><select className={input} value={form.procedureParticipation[p.id]?.supervision||"Not documented"} disabled={allowedSupervision(form.procedureParticipation[p.id]?.participation||"Not confirmed").length<2} onChange={e=>setPart(p.id,{supervision:e.target.value})}>{allowedSupervision(form.procedureParticipation[p.id]?.participation||"Not confirmed").map(x=><option key={x}>{x}</option>)}</select></Field></div></div>)}{entry.otherProceduresNeedReview&&<p className="text-xs text-amber-700 dark:text-amber-300">Additional procedure text may need review in the original case. Unrecognized free text is not copied automatically.</p>}<p className="text-xs text-slate-500">Participation is self-reported, not supervisor sign-off. A checklist is not proof of independent performance.</p></section>
    <section className={panel+" space-y-3"}><h3 className="flex items-center gap-2 text-sm font-bold"><BookOpen className="w-4 h-4 text-indigo-700"/> Learning Points / Reflection</h3><Field label="Learning reflection — no patient identifiers"><textarea rows={4} className={input} maxLength={1000} value={form.learningPoints} onChange={e=>set("learningPoints",e.target.value)}/></Field><div className="text-right text-xs text-slate-500">{form.learningPoints.length}/1000</div><Field label="Skills / learning tags (comma separated)"><input className={input} maxLength={400} value={skills} onChange={e=>setSkills(e.target.value)}/></Field></section>
    {message&&<p role="status" className="text-sm text-indigo-700 dark:text-indigo-300">{message}</p>}
    <button type="button" className={primary+" w-full"} onClick={()=>void save()} disabled={!dirty||busy}>Save portfolio details</button>
  </div>;
}

function Portfolio({uid,cases,clinicianName,userEmail}: {uid:string;cases:ClinicalCase[];clinicianName:string;userEmail?:string}) {
  const [entries,setEntries]=useState<LogbookEntry[]>([]);const [state,setState]=useState<"loading"|"ready"|"offline"|"error">("loading");
  const [reload,setReload]=useState(0);const [showFilters,setShowFilters]=useState(false);const [syncMessage,setSyncMessage]=useState("");const [pending,setPending]=useState(()=>pendingLogbookIds(uid));
  const [tab,setTab]=useState<"overview"|"cases"|"procedures"|"reports">("overview");const [selected,setSelected]=useState("");
  const [period,setPeriod]=useState("month");const [from,setFrom]=useState("");const [to,setTo]=useState("");const [triage,setTriage]=useState("all");const [hospital,setHospital]=useState("all");const [system,setSystem]=useState("all");const [age,setAge]=useState("all");const [type,setType]=useState("all");const [search,setSearch]=useState("");
  const [target,setTarget]=useState(()=>{try{return Number(localStorage.getItem(`ermate:logbook-target:${uid}`)||0);}catch{return 0;}});
  const tried=useRef(new Set<string>());const running=useRef(false);
  useEffect(()=>{let active=true;setState("loading");const unsubscribe=onSnapshot(collection(db,"users",uid,"logbook"),{includeMetadataChanges:true},s=>{if(!active||auth.currentUser?.uid!==uid)return;setEntries(s.docs.map(d=>({...d.data(),entryId:d.id}) as LogbookEntry).filter(e=>e.ownerUid===uid));setState(s.metadata.fromCache||s.metadata.hasPendingWrites?"offline":"ready");},()=>{if(active){setState("error");}});return()=>{active=false;unsubscribe();};},[uid,reload]);
  useEffect(()=>{const refresh=()=>setPending(pendingLogbookIds(uid));const online=()=>{tried.current.clear();refresh();};window.addEventListener("ermate:logbook-sync",refresh);window.addEventListener("online",online);return()=>{window.removeEventListener("ermate:logbook-sync",refresh);window.removeEventListener("online",online);};},[uid]);
  const records=useMemo(()=>entries.filter(e=>e.schemaVersion===LOGBOOK_SCHEMA&&!!e.sourceCaseId).sort((a,b)=>(b.dateSeen||"").localeCompare(a.dateSeen||"")),[entries]);
  const legacy=entries.filter(e=>e.schemaVersion!==LOGBOOK_SCHEMA);
  const confirmedCases=useMemo(()=>cases.filter(c=>hasLogbookConfirmation(c,uid)),[cases,uid]);
  const missing=useMemo(()=>confirmedCases.filter(c=>!records.some(e=>e.sourceCaseId===c.id)).map(c=>c.id),[confirmedCases,records]);
  async function recover(ids:string[]) { if(running.current||auth.currentUser?.uid!==uid)return;running.current=true;let failures=0;try{for(const id of [...new Set(ids)].slice(0,25)){if(auth.currentUser?.uid!==uid)break;tried.current.add(id);const r=await syncCaseToLogbookDirect({id},uid);if(r==="pending")failures++;}if(auth.currentUser?.uid===uid)setSyncMessage(failures?`${failures} record(s) still need synchronization. Retry when connected.`:ids.length>25?"Batch synchronized. Retry remaining records if needed.":"Synchronization check complete.");}finally{running.current=false;} }
  useEffect(()=>{if(state!=="ready"||running.current)return;const ids=[...new Set([...missing,...pending])].filter(id=>!tried.current.has(id));if(ids.length)void recover(ids);},[state,missing,pending]);
  const thisMonth=monthKey(new Date());
  const filtered=useMemo(()=>records.filter(e=>{const d=e.dateSeen||"";const known=/^\d{4}-\d{2}-\d{2}$/.test(d);const dateOK=period==="all"||(known&&(period==="month"?d.startsWith(thisMonth):period==="last"?d.startsWith(monthBefore(thisMonth)):(!from||d>=from)&&(!to||d<=to)));return dateOK&&(triage==="all"||triageCode(e)===triage)&&(hospital==="all"||(e.hospitalNameAtTime||"Not documented")===hospital)&&(system==="all"||(e.clinicalSystem||systems[0])===system)&&(age==="all"||(e.ageGroup||"unknown")===age)&&(type==="all"||(e.caseCategory||"Not documented")===type)&&[titleOf(e),e.provisionalDiagnosis,e.finalDiagnosis,e.documentedDifferentials,e.caseCategory,e.hospitalNameAtTime,e.learningPoints,...(e.procedureEvents||[]).map(p=>p.name)].join(" ").toLowerCase().includes(search.trim().toLowerCase());}),[records,period,from,to,thisMonth,triage,hospital,system,age,type,search]);
  const stats={cases:filtered.length,p1:filtered.filter(e=>triageCode(e).startsWith("P1")).length,peds:filtered.filter(e=>e.ageGroup==="pediatric").length,events:filtered.reduce((n,e)=>n+(e.procedureEvents||[]).length,0)};
  const procRows=useMemo(()=>{const m=new Map<string,{name:string;observed:number;assisted:number;performed:number;unknown:number;supervised:number;independent:number}>();for(const e of filtered)for(const p of e.procedureEvents||[]){const r=m.get(p.name)||{name:p.name,observed:0,assisted:0,performed:0,unknown:0,supervised:0,independent:0};const v=participationFor(e,p.id);if(v==="Performed") {r.performed++;const s=e.procedureParticipation?.[p.id]?.supervision;if(s==="Directly supervised"||s==="Indirectly supervised")r.supervised++;if(s==="Independent")r.independent++;}else if(v==="Observed")r.observed++;else if(v==="Assisted")r.assisted++;else r.unknown++;m.set(p.name,r);}return [...m.values()].sort((a,b)=>a.name.localeCompare(b.name));},[filtered]);
  const monthly=records.filter(e=>e.dateSeen?.startsWith(thisMonth)).length;
  const perConfirmed=procRows.reduce((n,p)=>n+p.observed+p.assisted+p.performed,0);
  const chosen=records.find(e=>e.entryId===selected);
  // Cases of mine saved before the new format and never snapshotted: still shown (read-only), never migrated in bulk.
  const unsynced=useMemo(()=>{const em=(userEmail||"").toLowerCase().trim();const known=new Set(entries.map(e=>e.sourceCaseId).filter(Boolean));return cases.filter(c=>!!c.id&&!c.id.startsWith("trial-")&&!known.has(c.id)&&!hasLogbookConfirmation(c,uid)&&(c.ownerUid===uid||(c as any).createdByUid===uid||(em&&String(c.doctorEmail||"").toLowerCase().trim()===em))).sort((a,b)=>String(b.patient?.dateOpened||"").localeCompare(String(a.patient?.dateOpened||"")));},[cases,entries,uid,userEmail]);
  const hospitals=useMemo(()=>[...new Set(records.map(e=>e.hospitalNameAtTime||"Not documented"))].sort(),[records]);
  const types=useMemo(()=>[...new Set(records.map(e=>e.caseCategory||"Not documented"))].sort(),[records]);
  const triageCodes=useMemo(()=>[...new Set(records.map(triageCode))].sort(),[records]);
  const activeFilters=[period!=="month",triage!=="all",hospital!=="all",system!=="all",age!=="all",type!=="all",!!search.trim()].filter(Boolean).length;
  const target_pct=target>0?Math.min(100,Math.round((monthly/target)*100)):0;
  function changeTarget(v:string){const n=Math.max(0,Math.min(999,Math.floor(Number(v)||0)));setTarget(n);try{localStorage.setItem(`ermate:logbook-target:${uid}`,String(n));}catch{/* optional convenience */}}

  function exportCsv(){
    if(!guardPro("logbook-export"))return;
    const head=["Date","Hospital","Age group","Age band","Gender","Triage","Case type","Clinical system","Provisional diagnosis","Final diagnosis","Disposition","Clinical role","Procedures (participation / supervision)","Learning points"];
    const rows=filtered.map(e=>[dateOf(e),e.hospitalNameAtTime||"",e.ageGroup||"",e.ageBand||"",e.gender||"",logbookTriageLabel(e),e.caseCategory||"",e.clinicalSystem||"",e.provisionalDiagnosis||"",e.finalDiagnosis||"",e.disposition||"",e.clinicalRole||"",(e.procedureEvents||[]).map(p=>`${p.name} (${participationFor(e,p.id)} / ${e.procedureParticipation?.[p.id]?.supervision||"Not documented"})`).join("; "),safeNote(e.learningPoints)]);
    const csv="﻿"+[head,...rows].map(r=>r.map(csvCell).join(",")).join("\r\n");
    const url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
    const a=document.createElement("a");a.href=url;a.download=`ermate-logbook-${new Date().toISOString().slice(0,10)}.csv`;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),2000);
  }
  function printPortfolio(){
    if(!guardPro("logbook-export"))return;
    const w=window.open("","_blank");
    if(!w){setSyncMessage("Allow pop-ups to print the portfolio, or use the CSV export.");return;}
    const caseRows=filtered.map(e=>`<tr><td>${html(dateOf(e))}</td><td>${html(titleOf(e))}</td><td>${html(ageOf(e))} · ${html(e.gender||"Unknown")}</td><td>${html(logbookTriageLabel(e))}</td><td>${html(e.hospitalNameAtTime||"Not documented")}</td><td>${html(e.disposition||"Not documented")}</td></tr>`).join("");
    const procTable=procRows.map(p=>`<tr><td>${html(p.name)}</td><td>${p.observed}</td><td>${p.assisted}</td><td>${p.performed}</td><td>${p.supervised}</td><td>${p.independent}</td><td>${p.unknown}</td></tr>`).join("");
    const reflections=filtered.filter(e=>e.learningPoints).map(e=>`<li><b>${html(dateOf(e))} · ${html(titleOf(e))}</b><br>${html(safeNote(e.learningPoints))}</li>`).join("");
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Clinical portfolio</title><style>body{font:13px system-ui,sans-serif;color:#0f172a;margin:24px}h1{font-size:20px;margin:0}h2{font-size:15px;margin:22px 0 6px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #cbd5e1;padding:4px 6px;text-align:left;vertical-align:top}th{background:#eef2ff}.m{color:#475569;font-size:12px}li{margin-bottom:8px}</style></head><body><h1>Clinical portfolio — ${html(clinicianName||"Clinician")}</h1><p class="m">Generated ${html(new Date().toLocaleDateString("en-GB"))} · ${stats.cases} case(s) in this selection · self-reported training record. Participation is not supervisor-verified and this is not an accredited portfolio.</p><h2>Cases</h2><table><tr><th>Date</th><th>Diagnosis / category</th><th>Age · sex</th><th>Triage</th><th>Hospital</th><th>Disposition</th></tr>${caseRows||"<tr><td colspan=6>No cases in this selection.</td></tr>"}</table><h2>Procedural exposure</h2><table><tr><th>Procedure</th><th>Observed</th><th>Assisted</th><th>Performed</th><th>Supervised</th><th>Independent</th><th>Not confirmed</th></tr>${procTable||"<tr><td colspan=7>No procedures documented.</td></tr>"}</table><h2>Learning reflections</h2><ul>${reflections||"<li>None recorded.</li>"}</ul></body></html>`);
    w.document.close();w.focus();setTimeout(()=>{try{w.print();}catch{/* user can print manually */}},300);
  }

  if(chosen) return <CaseDetail key={chosen.entryId} entry={chosen} uid={uid} onBack={()=>setSelected("")}/>;
  const tabBtn=(id:typeof tab,label:string,Icon:React.ElementType)=><button type="button" key={id} onClick={()=>setTab(id)} className={`flex-1 min-w-0 flex flex-col items-center gap-1 py-2 text-[11px] font-semibold rounded-xl ${tab===id?"bg-indigo-700 text-white":"text-slate-600 dark:text-slate-300"}`}><Icon className="w-4 h-4"/>{label}</button>;
  return <div className="space-y-4">
    <div className="flex items-start justify-between gap-3"><div><h2 className="text-2xl font-bold">My Logbook</h2><p className="text-xs text-slate-500 flex items-center gap-1"><Lock className="w-3 h-3"/> Private to you · built from your saved case sheets</p></div><button type="button" className={secondary} onClick={()=>{tried.current.clear();setReload(x=>x+1);setPending(pendingLogbookIds(uid));}} aria-label="Refresh logbook"><RefreshCw className="w-4 h-4"/></button></div>
    {state==="loading"&&<p className="text-sm text-slate-500">Loading your logbook…</p>}
    {state==="offline"&&<p role="status" className="text-xs rounded-xl bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-200 p-3">Showing saved data. New entries will update when you are back online.</p>}
    {state==="error"&&<p role="alert" className="text-xs rounded-xl bg-rose-50 dark:bg-rose-900/20 text-rose-700 dark:text-rose-200 p-3">Could not load the logbook. Your case sheets are unaffected. Tap refresh to retry.</p>}
    {(syncMessage||pending.length>0)&&<p role="status" className="text-xs text-slate-500">{syncMessage||`${pending.length} case(s) waiting to synchronize.`}</p>}
    <div className="flex gap-1 rounded-2xl bg-slate-100 dark:bg-slate-800 p-1">{tabBtn("overview","Overview",Activity)}{tabBtn("cases","Cases",ClipboardList)}{tabBtn("procedures","Procedures",Syringe)}{tabBtn("reports","Reports",FileText)}</div>
    <section className={panel+" space-y-3"}>
      <button type="button" onClick={()=>setShowFilters(v=>!v)} aria-expanded={showFilters} className="w-full flex gap-2 items-center text-sm font-bold text-left"><Filter className="w-4 h-4 text-indigo-700"/> Filters{activeFilters>0?` (${activeFilters} active)`:""}<ChevronRight className={`w-4 h-4 ml-auto transition-transform ${showFilters?"rotate-90":""}`}/></button>
      {showFilters&&<><div className="grid grid-cols-2 gap-2">
        <Field label="Period"><select className={input} value={period} onChange={e=>setPeriod(e.target.value)}><option value="month">This month</option><option value="last">Last month</option><option value="custom">Custom dates</option><option value="all">All time</option></select></Field>
        <Field label="Triage"><select className={input} value={triage} onChange={e=>setTriage(e.target.value)}><option value="all">All</option>{triageCodes.map(x=><option key={x}>{x}</option>)}</select></Field>
        {period==="custom"&&<><Field label="From"><input type="date" className={input} value={from} onChange={e=>setFrom(e.target.value)}/></Field><Field label="To"><input type="date" className={input} value={to} onChange={e=>setTo(e.target.value)}/></Field></>}
        <Field label="Hospital"><select className={input} value={hospital} onChange={e=>setHospital(e.target.value)}><option value="all">All</option>{hospitals.map(x=><option key={x}>{x}</option>)}</select></Field>
        <Field label="Age group"><select className={input} value={age} onChange={e=>setAge(e.target.value)}><option value="all">All</option><option value="adult">Adult</option><option value="pediatric">Pediatric</option><option value="unknown">Unknown</option></select></Field>
        <Field label="Case type"><select className={input} value={type} onChange={e=>setType(e.target.value)}><option value="all">All</option>{types.map(x=><option key={x}>{x}</option>)}</select></Field>
        <Field label="Clinical system"><select className={input} value={system} onChange={e=>setSystem(e.target.value)}><option value="all">All</option>{systems.map(x=><option key={x}>{x}</option>)}</select></Field>
      </div>
      <div className="relative"><Search className="w-4 h-4 text-slate-400 absolute left-3 top-3"/><input className={input+" pl-9"} placeholder="Search diagnosis, procedure, reflection" value={search} onChange={e=>setSearch(e.target.value)}/></div></>}
    </section>

    {tab==="overview"&&<>
      <div className="grid grid-cols-2 gap-3">
        <Metric label="Cases" value={stats.cases} detail="in this selection" icon={Stethoscope} color="bg-indigo-100 text-indigo-700"/>
        <Metric label="P1 cases" value={stats.p1} detail="highest triage" icon={HeartPulse} color="bg-rose-100 text-rose-700"/>
        <Metric label="Pediatric" value={stats.peds} detail="age 16 or under" icon={Users} color="bg-sky-100 text-sky-700"/>
        <Metric label="Procedure exposures" value={stats.events} detail={`${perConfirmed} confirmed by you`} icon={Syringe} color="bg-emerald-100 text-emerald-700"/>
      </div>
      <section className={panel+" space-y-2"}><h3 className="flex gap-2 items-center text-sm font-bold"><Target className="w-4 h-4 text-indigo-700"/> Monthly target (personal)</h3>
        <div className="flex items-center gap-3"><input type="number" min={0} max={999} className={input+" max-w-[6rem]"} value={target||""} placeholder="0" onChange={e=>changeTarget(e.target.value)} aria-label="Monthly case target"/><div className="flex-1 min-w-0"><div className="h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden"><div className="h-2 bg-indigo-700" style={{width:`${target_pct}%`}}/></div><p className="text-xs text-slate-500 mt-1">{monthly} case(s) this month{target>0?` of ${target}`:""}</p></div></div></section>
      <section className={panel}><h3 className="flex gap-2 items-center text-sm font-bold mb-1"><CalendarDays className="w-4 h-4 text-indigo-700"/> Recent cases</h3><EntryList entries={filtered.slice(0,5)} onOpen={setSelected}/></section>
    </>}

    {tab==="cases"&&<>
      <section className={panel}><h3 className="text-sm font-bold mb-1">{filtered.length} case(s)</h3><EntryList entries={filtered} onOpen={setSelected}/></section>
      {(legacy.length>0||unsynced.length>0)&&<section className={panel+" space-y-2"}><h3 className="flex gap-2 items-center text-sm font-bold"><GraduationCap className="w-4 h-4 text-indigo-700"/> Earlier records ({legacy.length+unsynced.length})</h3><p className="text-xs text-slate-500">Entries are old logbook snapshots saved before this format. Cases marked "not yet in your logbook" are cases linked to you that were never confirmed here. Open the case sheet and save it to add it. Neither is counted in the statistics above.</p>
        <div className="divide-y divide-slate-200 dark:divide-slate-700">{[...legacy].sort((a,b)=>(b.dateSeen||"").localeCompare(a.dateSeen||"")).map(e=><div key={e.entryId} className="py-2 text-xs"><div className="font-semibold">{e.caseCategory||"Case"} · {e.dateSeen||"Date not documented"}</div><div className="text-slate-500">{[e.ageGroup,e.gender,e.triageCategory,e.hospitalNameAtTime].filter(Boolean).join(" · ")||"Details not documented"}</div>{(e.proceduresPerformed||[]).length>0&&<div className="text-slate-500">Procedures recorded: {(e.proceduresPerformed||[]).join(", ")}</div>}{e.learningPoints&&<div className="text-slate-600 dark:text-slate-300">Reflection: {e.learningPoints}</div>}</div>)}{unsynced.map(c=><div key={c.id} className="py-2 text-xs"><div className="font-semibold">{c.patient?.caseType||c.provisionalPrimaryDiagnosis||"Case"} · {c.patient?.dateOpened||"Date not documented"}</div><div className="text-slate-500">{[c.patient?.gender,c.patient?.triageCategory,(c as any).hospital].filter(Boolean).join(" · ")||"Details not documented"}</div><div className="text-amber-700 dark:text-amber-300">Not yet in your logbook</div></div>)}</div></section>}
    </>}

    {tab==="procedures"&&<section className={panel+" space-y-3"}><h3 className="flex gap-2 items-center text-sm font-bold"><Syringe className="w-4 h-4 text-indigo-700"/> Procedural competency</h3>
      {procRows.length===0?<p className="text-sm text-slate-500">No recognized procedures in this selection.</p>:<div className="overflow-x-auto"><table className="w-full text-xs"><thead><tr className="text-left text-slate-500"><th className="py-1 pr-2">Procedure</th><th className="px-1">Obs</th><th className="px-1">Asst</th><th className="px-1">Perf</th><th className="px-1">Sup</th><th className="px-1">Ind</th><th className="px-1">Unconf</th></tr></thead><tbody>{procRows.map(p=><tr key={p.name} className="border-t border-slate-200 dark:border-slate-700"><td className="py-1.5 pr-2 font-semibold">{p.name}</td><td className="px-1 tabular-nums">{p.observed}</td><td className="px-1 tabular-nums">{p.assisted}</td><td className="px-1 tabular-nums">{p.performed}</td><td className="px-1 tabular-nums">{p.supervised}</td><td className="px-1 tabular-nums">{p.independent}</td><td className="px-1 tabular-nums">{p.unknown}</td></tr>)}</tbody></table></div>}
      <p className="text-xs text-slate-500 flex gap-1 items-start"><CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5"/> A procedure documented in a case sheet counts as exposure only. Open a case and set your own participation. This is self-reported, not supervisor sign-off, and not formal accreditation.</p></section>}

    {tab==="reports"&&<section className={panel+" space-y-3"}><h3 className="flex gap-2 items-center text-sm font-bold"><FileText className="w-4 h-4 text-indigo-700"/> Reports</h3><p className="text-xs text-slate-500">Exports use the filters above ({filtered.length} case(s)). Patient names and hospital numbers are not copied from case sheets, but free-text notes you write are yours: review them before sharing. Notes that look like they contain identifiers are withheld from exports.</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2"><button type="button" className={primary+" flex items-center justify-center gap-2"} onClick={exportCsv} disabled={!filtered.length}><Download className="w-4 h-4"/> Export CSV</button><button type="button" className={secondary+" flex items-center justify-center gap-2"} onClick={printPortfolio} disabled={!filtered.length}><Hospital className="w-4 h-4"/> Print portfolio</button></div></section>}
  </div>;
}

export default function UniversalLogbook({cases,clinicianName,userEmail}: {cases:ClinicalCase[];clinicianName:string;userEmail?:string}) {
  const [uid,setUid]=useState(()=>auth.currentUser?.uid||"");
  useEffect(()=>onAuthStateChanged(auth,u=>setUid(u?.uid||"")),[]);
  if(!uid) return <p className="text-sm text-slate-500">Sign in to view your logbook.</p>;
  return <Portfolio key={uid} uid={uid} cases={cases} clinicianName={clinicianName} userEmail={userEmail}/>;
}