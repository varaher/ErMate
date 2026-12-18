/**
 * server/aiEngine/privacy.ts
 *
 * AI-15 Privacy & PHI Safeguards:
 * 1. Post-construction outbound payload validation on BOTH systemPrompt and userPrompt
 *    so prompt builders or metadata can NEVER reintroduce PHI.
 * 2. Bounded, explicit allowlists for nested clinical context and MATE context —
 *    never trusting arbitrary client-supplied keys.
 * 3. Safe redaction for error messages and diagnostic telemetry so raw clinical data,
 *    PHI, provider outputs, and secrets never leak into logs or client responses.
 */

import { deidentifyText } from "../deidentify.ts";
import type { ClinicalAiContext, HandoverSourcePatient } from "./types.ts";

const MAX_STR_LEN = 2000;
const MAX_SHORT_LEN = 120;
const MAX_ARRAY_LEN = 50;

/**
 * Residual PHI detection patterns applied AFTER prompt construction on the final
 * outbound systemPrompt and userPrompt. Must fail closed if ANY match occurs.
 */
const OUTBOUND_PHI_CHECKS: Array<{ label: string; pattern: RegExp }> = [
  { label: "aadhaar", pattern: /\b\d{4}[\s-]\d{4}[\s-]\d{4}\b/ },
  { label: "email", pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/ },
  { label: "phone", pattern: /(?:\+91[\s-]?)?(?:0)?[6-9]\d{9}\b|\b[6-9]\d{4}[\s-]\d{5}\b/ },
  {
    label: "hospital_id",
    pattern: /\b(?:UHID|MRN|UR|CR|IP(?:[NO.\s#]*)|OP(?:[NO.\s#]*)|ER(?:[NO.\s#]*)|REG(?:[NO.\s#]*))[:\s#-]*(?=[A-Z0-9/-]*\d)[A-Z0-9/-]{4,20}\b/i,
  },
  {
    label: "patient_name_header",
    pattern: /\b(?:Patient\s*Name|Name\s*of\s*Patient|Pt\s*Name)\s*[:=-]\s*(?!\[PATIENT\]|\[REDACTED\]|unknown\b|anonymous\b|none\b|n\/a\b)[A-Za-z][A-Za-z\s]{2,30}/i,
  },
  {
    label: "salutation_name",
    pattern: /\b(?:Mr\.?|Mrs\.?|Ms\.?|Mast\.?|Baby\s+of|B\/O)\s+(?!\[PATIENT\])[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2}\b/,
  },
  {
    label: "doctor_name",
    pattern: /\b(?:Dr\.?|Doctor|Prof\.?)\s+(?!\[DOCTOR\])[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2}\b/,
  },
  {
    label: "calendar_date",
    pattern: /\b(?<!\d)(?:(?:0?[1-9]|[12]\d|3[01])[\/.-](?:0?[1-9]|1[012])[\/.-](?:19|20)\d\d|(?:19|20)\d\d[\/.-](?:0?[1-9]|1[012])[\/.-](?:0?[1-9]|[12]\d|3[01]))(?!\d)\b/,
  },
  {
    label: "hospital_facility",
    pattern: /\b[A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+){0,3}\s+(?:Hospital|Medical\s+Center|Nursing\s+Home|Super\s+Speciality)\b/,
  },
];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Validates final outbound systemPrompt and userPrompt AFTER prompt construction.
 * Returns { clean: true, findings: [] } or { clean: false, findings: [...] }.
 * Finding labels NEVER include the leaked PHI values themselves.
 */
export function validateOutboundPayloadNoPhi(params: {
  systemPrompt?: string;
  userPrompt: string;
  patientName?: string | null;
  clinicianName?: string | null;
}): { clean: boolean; findings: string[] } {
  const findings: string[] = [];
  const targets: Array<{ field: "systemPrompt" | "userPrompt"; text: string }> = [
    ...(params.systemPrompt ? [{ field: "systemPrompt" as const, text: params.systemPrompt }] : []),
    { field: "userPrompt" as const, text: String(params.userPrompt || "") },
  ];

  // 1. Check explicit known name tokens (patientName & clinicianName)
  const sensitiveNames: Array<{ label: string; name?: string | null }> = [
    { label: "known_patient_name", name: params.patientName },
    { label: "known_clinician_name", name: params.clinicianName },
  ];
  for (const { label, name } of sensitiveNames) {
    if (!name || typeof name !== "string") continue;
    const tokens = name
      .trim()
      .replace(/^(?:dr\.?|mr\.?|mrs\.?|ms\.?)\s+/i, "")
      .split(/\s+/)
      .filter((t) => t.length >= 3);
    for (const tok of tokens) {
      const re = new RegExp(`\\b${escapeRegExp(tok)}\\b`, "i");
      for (const t of targets) {
        if (re.test(t.text)) {
          findings.push(`${t.field}:${label}`);
          break;
        }
      }
    }
  }

  // 2. Check structured PHI patterns across both systemPrompt and userPrompt
  for (const t of targets) {
    for (const check of OUTBOUND_PHI_CHECKS) {
      if (check.pattern.test(t.text)) {
        findings.push(`${t.field}:${check.label}`);
      }
    }
  }

  return { clean: findings.length === 0, findings: Array.from(new Set(findings)) };
}

function boundedScrubbedString(v: unknown, maxLen: number = MAX_STR_LEN): string | undefined {
  if (typeof v !== "string") return undefined;
  const trimmed = v.trim();
  if (!trimmed) return undefined;
  return deidentifyText(trimmed.slice(0, maxLen)).deidentified;
}

function boundedRawToken(v: unknown, maxLen: number = MAX_SHORT_LEN): string | null | undefined {
  if (v === null) return null;
  if (typeof v !== "string") return undefined;
  const trimmed = v.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

function boundedScrubbedStringArray(v: unknown, maxItems: number = MAX_ARRAY_LEN, itemLen: number = 200): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: string[] = [];
  for (const item of v.slice(0, maxItems)) {
    const s = boundedScrubbedString(item, itemLen);
    if (s) out.push(s);
  }
  return out;
}

/**
 * Bounded, explicit allowlist for ClinicalAiContext.
 * Drops all arbitrary client-supplied fields and scrubs nested clinical metadata.
 */
export function sanitizeClinicalAiContext(raw?: ClinicalAiContext | Record<string, any>): ClinicalAiContext | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const ctx: ClinicalAiContext = {};

  if (typeof raw.requestId === "string" && raw.requestId.trim()) {
    ctx.requestId = raw.requestId.trim().slice(0, 128);
  }
  if (raw.uid !== undefined) ctx.uid = boundedRawToken(raw.uid, 128);
  if (raw.workspaceId !== undefined) ctx.workspaceId = boundedRawToken(raw.workspaceId, 128);
  if (raw.caseWorkspaceId !== undefined) ctx.caseWorkspaceId = boundedRawToken(raw.caseWorkspaceId, 128);

  if (typeof raw.patientAgeYears === "number" && Number.isFinite(raw.patientAgeYears) && raw.patientAgeYears >= 0 && raw.patientAgeYears <= 130) {
    ctx.patientAgeYears = raw.patientAgeYears;
  } else if (raw.patientAgeYears === null) {
    ctx.patientAgeYears = null;
  }
  if (typeof raw.patientAgeMonths === "number" && Number.isFinite(raw.patientAgeMonths) && raw.patientAgeMonths >= 0 && raw.patientAgeMonths <= 1560) {
    ctx.patientAgeMonths = raw.patientAgeMonths;
  } else if (raw.patientAgeMonths === null) {
    ctx.patientAgeMonths = null;
  }
  if (typeof raw.patientAgeDays === "number" && Number.isFinite(raw.patientAgeDays) && raw.patientAgeDays >= 0 && raw.patientAgeDays <= 47450) {
    ctx.patientAgeDays = raw.patientAgeDays;
  } else if (raw.patientAgeDays === null) {
    ctx.patientAgeDays = null;
  }

  if (raw.patientAgeUnit && ["years", "months", "days", "weeks"].includes(String(raw.patientAgeUnit))) {
    ctx.patientAgeUnit = raw.patientAgeUnit;
  }

  if (raw.establishedDemographics && typeof raw.establishedDemographics === "object") {
    const ed = raw.establishedDemographics;
    ctx.establishedDemographics = {
      age: typeof ed.age === "number" && Number.isFinite(ed.age) && ed.age >= 0 && ed.age <= 130 ? ed.age : ed.age === null ? null : undefined,
      ageMonths: typeof ed.ageMonths === "number" && Number.isFinite(ed.ageMonths) && ed.ageMonths >= 0 && ed.ageMonths <= 1560 ? ed.ageMonths : ed.ageMonths === null ? null : undefined,
      ageDays: typeof ed.ageDays === "number" && Number.isFinite(ed.ageDays) && ed.ageDays >= 0 && ed.ageDays <= 47450 ? ed.ageDays : ed.ageDays === null ? null : undefined,
      ageUnit: ed.ageUnit && ["years", "months", "days", "weeks"].includes(String(ed.ageUnit)) ? ed.ageUnit : undefined,
      sex: ed.sex !== undefined ? boundedRawToken(ed.sex, 24) : undefined,
      weightKg: typeof ed.weightKg === "number" && Number.isFinite(ed.weightKg) && ed.weightKg > 0 && ed.weightKg <= 400 ? ed.weightKg : ed.weightKg === null ? null : undefined,
    };
  }

  if (typeof raw.isPediatric === "boolean") ctx.isPediatric = raw.isPediatric;
  if (raw.currentBed !== undefined) ctx.currentBed = boundedRawToken(raw.currentBed, 24);
  if (raw.currentDisplayId !== undefined) ctx.currentDisplayId = boundedRawToken(raw.currentDisplayId, 32);
  if (raw.focusCaseId !== undefined) ctx.focusCaseId = boundedRawToken(raw.focusCaseId, 128);
  if (raw.inUseCaseId !== undefined) ctx.inUseCaseId = boundedRawToken(raw.inUseCaseId, 128);
  if (typeof raw.focusAuthorized === "boolean") ctx.focusAuthorized = raw.focusAuthorized;
  if (typeof raw.hasExplicitConfirmation === "boolean") ctx.hasExplicitConfirmation = raw.hasExplicitConfirmation;
  if (typeof raw.allowVisionImage === "boolean") ctx.allowVisionImage = raw.allowVisionImage;
  if (typeof raw.imageApprovedForTransmission === "boolean") ctx.imageApprovedForTransmission = raw.imageApprovedForTransmission;
  // Server-controlled model gates (geminiNeonQuotaConfirmed, benchmarkGateApproved) are deliberately NEVER accepted from request context.

  // Kept locally ONLY for scrubbing and outbound leak checks — never forwarded externally
  if (raw.patientName !== undefined) ctx.patientName = boundedRawToken(raw.patientName, 120);
  if (raw.clinicianName !== undefined) ctx.clinicianName = boundedRawToken(raw.clinicianName, 120);

  // Per-patient handover sources (bounded & de-identified)
  if (Array.isArray(raw.sourcePatients)) {
    const list: HandoverSourcePatient[] = [];
    for (const sp of raw.sourcePatients.slice(0, MAX_ARRAY_LEN)) {
      if (!sp || typeof sp !== "object" || typeof sp.sourceText !== "string") continue;
      list.push({
        id: typeof sp.id === "string" ? sp.id.trim().slice(0, 64) : undefined,
        caseId: typeof sp.caseId === "string" ? sp.caseId.trim().slice(0, 64) : undefined,
        bedNo: typeof sp.bedNo === "string" ? sp.bedNo.trim().slice(0, 24) : undefined,
        eligible: typeof sp.eligible === "boolean" ? sp.eligible : true,
        sourceText: deidentifyText(sp.sourceText.slice(0, 8000)).deidentified,
      });
    }
    ctx.sourcePatients = list;
  }

  // Census cases for local MATE disambiguation only (bounded, non-PHI fields only)
  if (Array.isArray(raw.censusCases)) {
    ctx.censusCases = raw.censusCases.slice(0, 100).map((c: any) => ({
      id: typeof c?.id === "string" ? c.id.slice(0, 64) : "",
      bedNo: typeof c?.bedNo === "string" ? c.bedNo.slice(0, 24) : undefined,
      displayId: typeof c?.displayId === "string" ? c.displayId.slice(0, 32) : undefined,
      status: typeof c?.status === "string" ? c.status.slice(0, 32) : undefined,
      workspaceId: typeof c?.workspaceId === "string" ? c.workspaceId.slice(0, 64) : undefined,
    }));
  }

  // Allowlisted sourceMetadata ONLY — never pass arbitrary client properties
  if (raw.sourceMetadata && typeof raw.sourceMetadata === "object" && !Array.isArray(raw.sourceMetadata)) {
    const sm = raw.sourceMetadata;
    const cleanMeta: Record<string, any> = {};
    const diag = boundedScrubbedString(sm.diagnosis, 300);
    if (diag) cleanMeta.diagnosis = diag;
    const provDiag = boundedScrubbedString(sm.provisionalPrimaryDiagnosis, 300);
    if (provDiag) cleanMeta.provisionalPrimaryDiagnosis = provDiag;
    const prog = boundedScrubbedString(sm.progressNotes, 4000);
    if (prog) cleanMeta.progressNotes = prog;
    const otherProc = boundedScrubbedString(sm.otherProcedures, 1000);
    if (otherProc) cleanMeta.otherProcedures = otherProc;
    const consults = boundedScrubbedStringArray(sm.consultations, 20, 120);
    if (consults) cleanMeta.consultations = consults;
    const cond = boundedScrubbedString(sm.conditionAtDischarge, 200);
    if (cond) cleanMeta.conditionAtDischarge = cond;

    if (sm.dischargeInfo && typeof sm.dischargeInfo === "object") {
      const di: Record<string, any> = {};
      const diCond = boundedScrubbedString(sm.dischargeInfo.conditionAtDischarge, 200);
      if (diCond) di.conditionAtDischarge = diCond;
      const diMeds = boundedScrubbedString(sm.dischargeInfo.dischargeMedications, 2000);
      if (diMeds) di.dischargeMedications = diMeds;
      const diDisp = boundedScrubbedString(sm.dischargeInfo.dispositionStatus, 120);
      if (diDisp) di.dispositionStatus = diDisp;
      if (Object.keys(di).length > 0) cleanMeta.dischargeInfo = di;
    }

    if (sm.dispositionDetails && typeof sm.dispositionDetails === "object") {
      const dd: Record<string, any> = {};
      const dt = boundedScrubbedString(sm.dispositionDetails.dispositionType, 120);
      if (dt) dd.dispositionType = dt;
      const obs = boundedScrubbedString(sm.dispositionDetails.observationNotes, 1500);
      if (obs) dd.observationNotes = obs;
      if (Object.keys(dd).length > 0) cleanMeta.dispositionDetails = dd;
    }

    if (sm.dispositionAndPlan && typeof sm.dispositionAndPlan === "object") {
      const dp: Record<string, any> = {};
      const cr = boundedScrubbedStringArray(sm.dispositionAndPlan.consultsRequested, 20, 120);
      if (cr) dp.consultsRequested = cr;
      if (Object.keys(dp).length > 0) cleanMeta.dispositionAndPlan = dp;
    }

    if (Object.keys(cleanMeta).length > 0) {
      ctx.sourceMetadata = cleanMeta;
    }
  }

  return ctx;
}

/**
 * Bounded, explicit allowlist for MATE request context sent to external AI models.
 * Reused by both server/routes/mate.routes.ts and the shared AI engine.
 */
export function sanitizeMateOutboundContext(body: {
  utterance?: unknown;
  conversationContext?: any;
  runtimeContext?: any;
  censusSummary?: any;
}): {
  utterance: string;
  conversationContext: {
    currentPatient: { bed: string | null; displayId: string | null; status: string | null } | null;
    recentTurns: Array<{ role: "mate" | "doctor"; text: string }>;
    lastReferencedBed: string | null;
    lastPresentedCount: number | null;
  };
  runtimeContext: {
    activeTab: string | null;
    activeSection: string | null;
    hasOpenCase: boolean;
    mode: string | null;
  };
  censusSummary: {
    totalActive: number | null;
    occupiedBeds: string[];
    pendingDischarges: number | null;
    p1Count: number | null;
    p2Count: number | null;
    p3Count: number | null;
  };
} {
  const utterance = deidentifyText(String(body?.utterance || "").slice(0, 2000)).deidentified;
  const rawConv = body?.conversationContext && typeof body.conversationContext === "object" ? body.conversationContext : {};
  const rawCp = rawConv.currentPatient && typeof rawConv.currentPatient === "object" ? rawConv.currentPatient : null;
  const currentPatient = rawCp
    ? {
        bed: typeof rawCp.bed === "string" && rawCp.bed.trim() ? rawCp.bed.trim().slice(0, 12) : null,
        displayId: typeof rawCp.displayId === "string" && rawCp.displayId.trim() ? rawCp.displayId.trim().slice(0, 24) : null,
        status: typeof rawCp.status === "string" && rawCp.status.trim() ? rawCp.status.trim().slice(0, 24) : null,
      }
    : null;

  const recentTurns = Array.isArray(rawConv.recentTurns)
    ? rawConv.recentTurns.slice(-6).map((t: any) => ({
        role: (t?.role === "mate" ? "mate" : "doctor") as "mate" | "doctor",
        text: deidentifyText(String(t?.text || "").slice(0, 300)).deidentified,
      }))
    : [];

  const rawRt = body?.runtimeContext && typeof body.runtimeContext === "object" ? body.runtimeContext : {};
  const rawCensus = body?.censusSummary && typeof body.censusSummary === "object" ? body.censusSummary : {};

  const safeNum = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 10000 ? Math.trunc(v) : null;

  const occupiedBeds = Array.isArray(rawCensus.occupiedBeds)
    ? rawCensus.occupiedBeds
        .slice(0, 80)
        .filter((b: unknown) => typeof b === "string" && b.trim().length > 0)
        .map((b: string) => b.trim().slice(0, 16))
    : [];

  return {
    utterance,
    conversationContext: {
      currentPatient,
      recentTurns,
      lastReferencedBed:
        typeof rawConv.lastReferencedBed === "string" && rawConv.lastReferencedBed.trim()
          ? rawConv.lastReferencedBed.trim().slice(0, 16)
          : null,
      lastPresentedCount: safeNum(rawConv.lastPresentedCount),
    },
    runtimeContext: {
      activeTab: typeof rawRt.activeTab === "string" && rawRt.activeTab.trim() ? rawRt.activeTab.trim().slice(0, 32) : null,
      activeSection:
        typeof rawRt.activeSection === "string" && rawRt.activeSection.trim() ? rawRt.activeSection.trim().slice(0, 32) : null,
      hasOpenCase: Boolean(rawRt.hasOpenCase),
      mode: typeof rawRt.mode === "string" && rawRt.mode.trim() ? rawRt.mode.trim().slice(0, 32) : null,
    },
    censusSummary: {
      totalActive: safeNum(rawCensus.totalActive),
      occupiedBeds,
      pendingDischarges: safeNum(rawCensus.pendingDischarges),
      p1Count: safeNum(rawCensus.p1Count),
      p2Count: safeNum(rawCensus.p2Count),
      p3Count: safeNum(rawCensus.p3Count),
    },
  };
}

/**
 * Strips any raw secrets, API keys, or potential PHI tokens before text enters
 * logs, telemetry, or public safeError fields.
 */
export function sanitizeDiagnosticMessage(msg: string): string {
  if (!msg || typeof msg !== "string") return "Clinical AI request could not be completed.";
  let s = msg
    .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]{8,})\b/gi, "[REDACTED_SECRET]")
    .replace(/\b\d{4}[\s-]\d{4}[\s-]\d{4}\b/g, "[REDACTED_ID]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, "[REDACTED_EMAIL]")
    .replace(/(?:\+91[\s-]?)?(?:0)?[6-9]\d{9}\b/g, "[REDACTED_PHONE]");
  s = deidentifyText(s).deidentified;
  return s.slice(0, 320);
}

/**
 * Recursively strips known PHI keys and de-identifies strings from a legacy caseData object
 * before constructing external AI prompts (used to close legacy discharge-summary & differentials PHI gaps).
 */
const LEGACY_PHI_KEYS = new Set([
  "name",
  "patientname",
  "uhid",
  "mrn",
  "phone",
  "mobile",
  "phonenumber",
  "email",
  "aadhaar",
  "address",
  "doctorname",
  "treatingphysician",
  "treatingerphysician",
  "edresident",
  "edconsultant",
  "hospital",
  "hospitalname",
  "facilityname",
  "attendantname",
  "attendantphone",
  "relativephone",
]);

export function deidentifyCaseDataForPrompt(data: unknown, depth: number = 0): any {
  if (depth > 8 || data == null) return data;
  if (typeof data === "string") {
    return deidentifyText(data).deidentified;
  }
  if (typeof data === "number" || typeof data === "boolean") {
    return data;
  }
  if (Array.isArray(data)) {
    return data.slice(0, 100).map((item) => deidentifyCaseDataForPrompt(item, depth + 1));
  }
  if (typeof data === "object") {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
      const kl = k.toLowerCase();
      if (LEGACY_PHI_KEYS.has(kl)) continue;
      out[k] = deidentifyCaseDataForPrompt(v, depth + 1);
    }
    return out;
  }
  return undefined;
}
