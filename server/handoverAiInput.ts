// ============================================================
// ErMate — Handover AI input whitelist
// File: server/handoverAiInput.ts
// ============================================================
// Builds the ONLY patient payload that may be sent to an external AI
// provider for handover-sheet compilation. Whitelist, not blacklist:
// identity fields (name, UHID, phone, ID numbers, emails, creator
// identity) are never copied. Clinical free text is passed through
// deidentifyText() and the patient's own known name tokens are masked.
// Identity is re-attached afterwards ONLY from the original request
// record (see getOriginalHandoverIdentity).

import { deidentifyText } from "./deidentify.ts";

const GENERIC_NAME = /^(bed patient|anonymous|patient|unknown|n\/a|\[patient\])$/i;

function str(v: any): string {
  return typeof v === "string" ? v : (typeof v === "number" ? String(v) : "");
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function getOriginalHandoverIdentity(p: any): { name: string; bed: string } {
  const candidates = [
    p?.patient?.name,
    p?.handoverCardData?.patientLabel?.name,
    p?.name,
    p?.patientName,
  ].map(str).map(s => s.trim()).filter(s => s && !GENERIC_NAME.test(s));
  const bed = str(p?.bedNo || p?.bed || p?.handoverCardData?.patientLabel?.bed).trim();
  return { name: candidates[0] || "", bed };
}

export function toSafeHandoverAiInput(p: any): Record<string, string> {
  const card = p?.handoverCardData || {};
  const sbar = p?.structuredSBAR || {};

  const nameTokens = Array.from(new Set(
    [p?.patient?.name, card?.patientLabel?.name, p?.name, p?.patientName]
      .map(str).map(s => s.trim()).filter(s => s && !GENERIC_NAME.test(s))
      .flatMap(n => n.split(/\s+/)).filter(t => t.length > 2)
  ));
  const scrub = (v: any): string => {
    const s = str(v);
    if (!s.trim()) return "";
    let t = deidentifyText(s).deidentified;
    for (const tok of nameTokens) {
      t = t.replace(new RegExp(`\\b${escapeRegex(tok)}\\b`, "gi"), "[PATIENT]");
    }
    return t;
  };

  const joinLines = (arr: any): string =>
    Array.isArray(arr) ? arr.map(str).filter(Boolean).join("\n") : str(arr);

  const vitals = typeof p?.vitals === "string"
    ? p.vitals
    : (p?.vitals && typeof p.vitals === "object"
        ? Object.entries(p.vitals).filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) => `${k} ${v}`).join(", ")
        : "");

  const vitalsHistory = Array.isArray(p?.vitalsHistory)
    ? p.vitalsHistory.map((h: any) => {
        if (!h || typeof h !== "object") return "";
        const ts = str(h.timestamp).trim();
        const parts = Object.entries(h)
          .filter(([k, v]) => k !== "id" && k !== "timestamp" && v !== null && v !== undefined && v !== "")
          .map(([k, v]) => `${k} ${v}`);
        return parts.length ? `${ts ? `[${ts}] ` : ""}${parts.join(", ")}` : "";
      }).filter(Boolean).join("\n")
    : "";

  const o2Delivery = str(p?.primaryAssessment?.survey?.breathing?.o2Delivery).trim() ||
    str(p?.adjuncts?.oxygenDelivery).trim() ||
    str(p?.o2Delivery).trim();

  const investigations = Array.isArray(p?.investigations)
    // 14 Dec 2026 (HOV-03): a missing result is NOT "pending" — say what is documented, nothing more.
    ? p.investigations.map((i: any) => {
        const res = str(i?.result).trim();
        const st = str(i?.status).trim();
        const time = str(i?.resultTime || i?.orderTime).trim();
        return `${str(i?.testName)}: ${res || (st ? `status ${st}, result not documented` : "result not documented")}${time ? ` [${time}]` : ""}`;
      }).join("\n")
    : str(p?.investigationResultsSummary);

  const treatments = Array.isArray(p?.treatments)
    ? p.treatments.map((t: any) => {
        const d = [str(t?.drugName), str(t?.dose), str(t?.route)].filter(Boolean).join(" ");
        if (!d) return "";
        const st = str(t?.status).trim();
        const tm = str(t?.timeGiven).trim();
        return `${d} (${st ? st : "given/ordered status not documented"}${tm ? ` ${tm}` : ""})`;
      }).filter(Boolean).join("; ")
    : "";

  // 16 Dec 2026 (HOV-R19): arrays and nested structures are converted explicitly (str(array) used to give "").
  const medsList = (v: any): string => Array.isArray(v)
    ? v.map((m: any) => typeof m === "string" ? m : [str(m?.drugName), str(m?.dose), str(m?.route), str(m?.frequency)].filter(Boolean).join(" ")).filter((x: string) => x.trim()).join("; ")
    : str(v);
  const erMedsStr = medsList(p?.medications);
  const homeMedsStr = medsList(p?.sampleHistory?.medications);
  const combinedMedsStr = [erMedsStr, homeMedsStr && !erMedsStr.toLowerCase().includes(homeMedsStr.toLowerCase()) ? `Home meds: ${homeMedsStr}` : ""].filter(Boolean).join("; ");

  const investigationResults = Array.isArray(p?.investigationResults)
    ? p.investigationResults.map((r: any) => {
        const n = str(r?.name).trim(); if (!n) return "";
        const v = str(r?.value).trim();
        const flag = str(r?.flag).trim() || (r?.isAbnormal ? "ABNORMAL" : "");
        return `${n}: ${v ? `${v}${str(r?.unit) ? ` ${str(r.unit)}` : ""}` : "value not documented"}${flag ? ` [${flag}]` : ""}${str(r?.referenceRange) ? ` (ref ${str(r.referenceRange)})` : ""}${str(r?.timestamp) ? ` [${str(r.timestamp)}]` : ""}`;
      }).filter(Boolean).join("\n")
    : "";
  const investigationsOrdered = Array.isArray(p?.investigationsOrdered)
    ? p.investigationsOrdered.map((o: any) => {
        const n = str(o?.name).trim(); if (!n) return "";
        return `${n} (${str(o?.status).trim() || "status not documented"}${str(o?.orderedAt) ? `, ordered ${str(o.orderedAt)}` : ""})`;
      }).filter(Boolean).join("\n")
    : "";
  const primarySurveyFull = (["airway", "breathing", "circulation", "disability", "exposure"] as const).map((k) => {
    const pa = p?.primaryAssessment || {};
    const txt = str(pa?.[k]).trim();
    const status = str(pa?.[`${k}Status`]).trim();
    const nested = pa?.survey?.[k] && typeof pa.survey[k] === "object"
      ? Object.entries(pa.survey[k]).map(([kk, vv]) => (vv === null || vv === undefined || vv === "" ? "" : `${kk} ${typeof vv === "object" ? JSON.stringify(vv) : String(vv)}`)).filter(Boolean).join(", ")
      : "";
    const body = [status && `status ${status}`, txt, nested && `(${nested})`].filter(Boolean).join("; ");
    return body ? `${k.toUpperCase()}: ${body}` : "";
  }).filter(Boolean).join("\n");

  const proceduresFull = [
    str(p?.otherProcedures),
    joinLines((Array.isArray(p?.procedureNotes) ? p.procedureNotes : []).map((x: any) => {
      const n = str(x?.procedureName).trim();
      if (!n) return "";
      const details = [
        str(x?.site || x?.anatomicalSite).trim() && `site ${str(x?.site || x?.anatomicalSite).trim()}`,
        str(x?.performedAt || x?.time || x?.timestamp).trim() && `time ${str(x?.performedAt || x?.time || x?.timestamp).trim()}`,
        str(x?.outcome || x?.findings || x?.result).trim() && `outcome ${str(x?.outcome || x?.findings || x?.result).trim()}`,
        str(x?.complications).trim() && `complications ${str(x?.complications).trim()}`,
        str(x?.followUp || x?.postProcedurePlan).trim() && `follow-up ${str(x?.followUp || x?.postProcedurePlan).trim()}`,
      ].filter(Boolean);
      return details.length ? `${n} (${details.join("; ")})` : n;
    })),
  ].filter(Boolean).join("\n");

  const infusionsFull = joinLines((Array.isArray(p?.infusions) ? p.infusions : []).map((i: any) => {
    const parts = [
      str(i?.fluidName || i?.drugName),
      str(i?.dose),
      str(i?.dilution) && `in ${str(i?.dilution)}`,
      str(i?.rate) && `@ ${str(i?.rate)}`,
      str(i?.startTime || i?.startedAt) && `start ${str(i?.startTime || i?.startedAt)}`,
      str(i?.stopTime || i?.stoppedAt) && `stop ${str(i?.stopTime || i?.stoppedAt)}`,
      str(i?.status) && `status ${str(i?.status)}`,
    ].filter(Boolean);
    return parts.join(" ");
  }));

  const notes = str(p?.rawNotes) || str(p?.chronologicalNotes) ||
    (Array.isArray(p?.notes) ? p.notes.map((n: any) => str(n?.content)).filter(Boolean).join("\n") : "");

  const age = str(p?.patient?.age);
  const gender = str(p?.patient?.gender);

  return {
    id: str(p?.id),
    bed: str(p?.bedNo || p?.bed || card?.patientLabel?.bed),
    ageGender: str(p?.ageGender) || str(card?.patientLabel?.ageSex) || [age, gender].filter(Boolean).join(" "),
    complaints: scrub(p?.complaints || p?.presentingComplaint || p?.patient?.presentingComplaint || card?.presentingComplaint),
    history: scrub(p?.history || p?.pmh || p?.sampleHistory?.pastHistory || card?.pmh),
    allergies: scrub(p?.allergies || p?.sampleHistory?.allergies),
    medications: scrub(combinedMedsStr),
    homeMedications: scrub(homeMedsStr),
    sampleLastMeal: scrub(str(p?.sampleHistory?.lastMeal)),
    sampleSymptoms: scrub(str(p?.sampleHistory?.symptoms || p?.sampleHistory?.signsSymptoms)),
    investigationResults: scrub(investigationResults),
    investigationsOrdered: scrub(investigationsOrdered),
    diagnosis: scrub(p?.provisionalPrimaryDiagnosis || p?.diagnosis || card?.diagnosis),
    vitals: scrub(vitals || card?.vitalsNow),
    vitalsHistory: scrub(vitalsHistory),
    o2Delivery: scrub(o2Delivery),
    investigations: scrub(investigations),
    treatments: scrub(treatments),
    done: scrub(joinLines(card?.done)),
    toBeDone: scrub(joinLines(card?.toBeDone) || p?.dispositionDetails?.observationNotes),
    sbar: scrub([sbar.situation, sbar.background, sbar.assessment, sbar.recommendation].map(str).filter(Boolean).join("\n")),
    // 14 Dec 2026 (HOV-05): structured fields the AI used to be blind to. Copied as documented.
    differentials: scrub([joinLines((Array.isArray(p?.differentials) ? p.differentials : []).map((d: any) => str(d?.diagnosis))), str(p?.provisionalDifferentialDiagnoses)].filter(Boolean).join("\n")),
    procedures: scrub(proceduresFull),
    infusions: scrub(infusionsFull),
    consultsRequested: scrub(joinLines(p?.dispositionAndPlan?.consultsRequested)),
    pendingInvestigations: scrub(joinLines(p?.dispositionAndPlan?.pendingInvestigations)),
    plannedDisposition: scrub([str(p?.dispositionDetails?.dispositionType), str(p?.dispositionAndPlan?.destinationUnit)].filter(Boolean).join(" ")),
    managementPlan: scrub(str(p?.dispositionAndPlan?.managementPlan)),
    followUpAdvice: scrub(str(p?.dispositionAndPlan?.followUpAdvice)),
    secondaryAssessment: scrub(str(p?.secondaryAssessment)),
    // 15 Dec 2026: each stays under its own label. SAMPLE "E" is never HOPI and never the presenting complaint.
    hopi: scrub(str(p?.sampleHistory?.hpi) || str(p?.historyOfPresentIllness)),
    sampleEvents: scrub(str(p?.sampleHistory?.events)),
    primarySurvey: scrub(primarySurveyFull),
    consultantReview: scrub(str(p?.consultantReview?.reviewText)),
    progressNotes: scrub(str(p?.progressNotes)),
    treatmentNotes: scrub(str(p?.treatmentNotes)),
    // 16 Dec 2026: structured secondary survey, lines/devices, condition at shift and addendum, each under its own name.
    secondarySurvey: scrub(Object.keys(p?.secondarySurvey || {}).map((k) => { const v = str((p.secondarySurvey as any)[k]); return v ? `${k}: ${v}` : ""; }).filter(Boolean).join("\n")),
    devices: scrub(Object.keys(p?.adjuncts || {}).map((k) => { const v = str((p.adjuncts as any)[k]); return v ? `${k}: ${v}` : ""; }).filter(Boolean).join("\n")),
    conditionAtShift: scrub(str(p?.conditionAtShift)),
    addendumNotes: scrub(str(p?.addendumNotes)),
    outsideHospitalTreatment: scrub(joinLines(card?.outsideHospitalTreatment)),
    rawNotes: scrub(notes),
  };
}