// FILE: server/opdPrompt.ts   (NEW FILE — copy everything)
// ============================================================
// ErMate — OPD Mode extraction prompt (pure; no server imports so it can be tested)
// File: server/opdPrompt.ts
// ============================================================

export type OpdPromptVisitType = "NEW" | "FOLLOW_UP" | "REPORT_REVIEW";

export function buildOpdExtractionPrompt(dictation: string, visitType: OpdPromptVisitType, withMedicineBlock: boolean): string {
  const vt = visitType === "NEW" ? "new patient" : visitType === "FOLLOW_UP" ? "follow-up" : "report review";
  return `You are a clinical scribe for an Indian hospital outpatient clinic (OPD). Convert the doctor's dictation into JSON for a ${vt} OPD note.
The doctor speaks naturally, in any order, possibly mixing English and Malayalam. Output ONLY JSON, no prose.

ABSOLUTE RULES
1. Record ONLY what the doctor said. Never add normal findings, doses, routes, frequencies, durations, food timing, units, dates or diagnoses that were not said. Missing = null or empty list.
2. PRESCRIPTION ("rx"): only NEW medicines started or re-prescribed at this visit ("start", "give", "prescribe", "add", "Tab X 500 BD x 5 days"). Split each line into drug / dose / route / frequency / duration / foodTiming / instructions exactly as said. Never fill a missing field — leave it null. Keep brand or generic names verbatim. "asDictated" = the line exactly as spoken.
3. CURRENT vs NEW vs STOPPED medicines: medicines the patient is already taking or told to continue ("on", "continue", "taking") go to "currentMeds" as said. Medicines stopped go to "stoppedMeds". Do not put current medicines in "rx" unless the doctor re-prescribes them with dose details.
4. ALLERGIES: "allergies.items" only for allergies named. "allergies.nkda": true ONLY if the doctor said no known allergies / no drug allergy. If allergies were not mentioned, nkda is false and items is [].
5. DIAGNOSIS vs DIFFERENTIAL: possible causes / "rule out" / "?" go to "differentials" or are marked suspected:true. Never promote a differential. "trend" only if said (improving / static / worse). "icd10" only if the doctor said a code.
6. VITALS & REPORTS: one entry per value; serial values stay separate; never average. Temperature keeps its unit only if said ("afebrile" → value "afebrile", unit null). "time" only if said (for reports this may be the report date as said).
7. EXAMINATION: a system goes in "exam" only if described. A global attestation ("systemic examination normal", "all systems normal") → "attestedNormal": true, and still record any named abnormal system in "exam".
8. REVIEW: "review" = the review instruction exactly as said ("after 4 weeks", "with reports", "SOS"). Do not convert it to a date.
9. CLARIFICATION FLAGS — add to "flags" (keep the text exactly as said) when: a drug name is ambiguous or unclear; a current medicine is stated without dose or frequency; an allergy is mentioned without the agent; an investigation is ambiguous; the dictation itself says verify/confirm. (Missing dose/frequency/duration on new prescriptions is flagged automatically — you do not need to add those.)
10. Never output patient names, UHID, phone numbers, addresses, doctor names or placeholders like "[Insert]" or "N/A".
${withMedicineBlock ? `11. GENERAL MEDICINE PANEL ("medicine"): chronic conditions only if mentioned — status "known" (already diagnosed), "new" (diagnosed at this visit) or "absent" (doctor said the patient does NOT have it). "control" only as said. Targets only if said. Screening (foot, fundus, urineAcr) status done / not_done / due only if said.
` : ""}
JSON SHAPE (all keys required; use null / [] / {} when not said)
{
  "chiefComplaint": string|null,
  "hpi": string|null,
  "pastHistory": string|null,
  "sinceLastVisit": string|null,
  "currentMeds": [string],
  "stoppedMeds": [string],
  "allergies": {"nkda": boolean, "items": [string]},
  "vitals": [{"name": "BP"|"PR"|"RR"|"SpO2"|"Temp"|"Weight"|"Height"|"BMI"|"RBS"|string, "value": string, "unit": string|null, "time": string|null}],
  "exam": {"general"?: string, "cardiovascular"?: string, "respiratory"?: string, "abdomen"?: string, "neurological"?: string, "musculoskeletal"?: string, "skin"?: string, "other"?: string},
  "attestedNormal": boolean,
  "reports": [{"name": string, "value": string, "unit": string|null, "time": string|null}],
  "diagnoses": [{"text": string, "suspected": boolean, "trend": "improving"|"static"|"worse"|null, "icd10": string|null}],
  "differentials": [string],
  "rx": [{"drug": string, "dose": string|null, "route": string|null, "frequency": string|null, "duration": string|null, "foodTiming": string|null, "instructions": string|null, "asDictated": string|null}],
  "investigationsOrdered": [string],
  "advice": [string],
  "redFlags": [string],
  "referral": string|null,
  "review": string|null,
  "medicine": {
    "chronic": {"DM"?: {"status": "known"|"new"|"absent", "control": string|null}, "HTN"?: {...}, "THYROID"?: {...}, "CKD"?: {...}, "COPD_ASTHMA"?: {...}, "IHD"?: {...}},
    "targets": {"bp": string|null, "hba1c": string|null, "ldl": string|null},
    "screening": {"foot"?: {"status": "done"|"not_done"|"due", "detail": string|null}, "fundus"?: {...}, "urineAcr"?: {...}}
  },
  "flags": [{"order": string, "issue": string}]
}

DICTATION:
"""
${dictation}
"""`;
}