// FILE: src/components/DischargeSummaryView.tsx   (REPLACE WHOLE FILE — copy everything)
import { missingDischargeItems, mayAiFillDischargeField, type AiDischargeField } from "../mate/mateDischargeIntent";
import React, { useState, useEffect, useRef } from "react";
import { formatAgeLong } from "../utils/ageLabel";
import { IDENTITY_BLANK_LINE } from "../lib/patientIdentity";
import { InlineEditCtx, EdText, EdBlock, INLINE_EDIT_CSS } from "./InlineEdit";
import { ConfirmModal } from "./shared/ConfirmModal";
import { Pencil, ArrowLeft, Sparkles, CheckCircle, Save, RefreshCw, AlertCircle, Printer, ShieldAlert, FileText, Check, AlertTriangle, ListFilter, Copy, Download, ChevronDown, FileCheck, MessageSquare, Trash2 } from "lucide-react";
import { ClinicalCase, DischargeInfo, DischargeSummaryStatus, UserProfile } from "../types";
import VoiceRecorder from "./shared/VoiceRecorder";
import { triggerPrintWithTip } from "../utils/printWithTip";
import { BoundChatModal } from "./BoundChatModal";
import { captureFeedbackCorrection } from "../services/learningClient";
import { formatDischargeSummaryText, formatDischargeSummaryHtml, dischargeSummaryPlainForEmr, DischargeSummaryData, STATUTORY_FOOTER } from "../utils/dischargeSummaryFormat";
import { isPediatricPatient } from "../utils/pediatricRanges";
import { resolveDocumentedPrimarySurvey } from "../utils/primarysurveyresolve";
import { isLmpApplicable, resolveHpi, resolvePastMedicalSurgical } from "../utils/historyFields";
import {
  deriveInitialCourseInHospital,
  courseHasSourceDump,
  courseLooksOldFormat,
  endCourseWithOutcome,
  classifyDisposition,
  outcomeChecklist,
  type OutcomeDetails,
  mergeAutoCoursePreservingManualEdits,
  formatInvestigationsText,
  formatDischargeMedicationsText,
  mergeCourseInHospital,
  mergeInvestigations,
  mergeDischargeMedications
} from "../utils/dischargeSyncEngine";
import { authenticatedFetch } from "../services/authenticatedFetch";
import { clearClientOperationId, createIdempotentHeaders, handleAlreadyCompletedOperation } from "../utils/operationId";
import DischargeOutcomeFields, { OutcomeChecklistNote } from "./DischargeOutcomeFields";
import { copyTextToClipboard } from "../utils/copyToClipboard";
import { withVitalUnit, type VitalKind } from "../utils/vitalUnits";
import ShareWhatsAppDialog from "./ShareWhatsAppDialog";
import { dischargeToWhatsApp } from "../utils/whatsappShare";
import { restyleFields } from "../lib/writingStyle";
import { useWritingStyle } from "../lib/writingStyleBackend";

interface DischargeSummaryViewProps {
  currentCase: ClinicalCase;
  onBack: () => void;
  /** Resolve to false when the save failed — the view then stays in edit mode and shows no "saved" banner. */
  onSaveDischarge: (dischargeInfo: DischargeInfo) => void | boolean | Promise<boolean | void>;
  profile?: UserProfile;
  onDeleteCase?: (caseId: string) => void;
  previewMode?: boolean;
  /** Draft prepared from a pasted case sheet: not attached to any patient record. */
  standaloneDraft?: boolean;
  onApplyPreviewDischarge?: (info: DischargeInfo) => Promise<void> | void;
  /** Open straight in the edit form (Edit Card). Default: read-only view (View Card). */
  startInEdit?: boolean;
}

type TabType = "admin-vitals" | "clinical-hx" | "primary-assessment" | "secondary-assessment" | "course-plans";

/** One typeable value on the discharge sheet (module level so it keeps focus while typing). */
function DF({ k, v, hint }: { k: string; v: string; hint?: string }) {
  return <EdText s="discharge" k={k} text={v || ""} shown={v || "Not documented"} hint={hint} />;
}
/** A vital on the discharge sheet: typed as a bare value, always shown and printed with its unit. */
function DV({ k, v, kind }: { k: string; v: string; kind: VitalKind }) {
  return <EdText s="discharge" k={k} text={v || ""} shown={withVitalUnit(kind, v) || "Not documented"} />;
}
/** A paragraph / list field on the discharge sheet. */
function DB({ k, v }: { k: string; v: string }) {
  return <EdBlock s="discharge" k={k} lines={v ? v.split("\n") : []} keepMarks shown={v || "Not documented"} />;
}

export default function DischargeSummaryView({
  currentCase,
  onBack,
  onSaveDischarge,
  profile,
  onDeleteCase,
  previewMode = false,
  standaloneDraft = false,
  onApplyPreviewDischarge,
  startInEdit = false
}: DischargeSummaryViewProps) {
  // "My Writing Style": applies to the copied / shared summary only (free-text fields). Facts, vitals,
  // medications and investigation results are never touched. Default style = unchanged text.
  const wstyle = useWritingStyle();
  // Prepopulate from case records or existing dischargeInfo
  // The same documented primary survey the case sheet shows (adult and paediatric), so nothing dictated is lost here.
  const documentedPs = resolveDocumentedPrimarySurvey(currentCase);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [activeTab, setActiveTab] = useState<TabType>("admin-vitals");
  // VIEW (read-only, just the captured summary) vs EDIT (form). Opens in VIEW when a summary already
  // exists, in EDIT when there is nothing yet to view. Preview mode (Scribe review) keeps its own layout.
  const hasExistingSummary = Boolean(
    currentCase.dischargeInfo &&
      (currentCase.dischargeInfo.summaryStatus ||
        currentCase.dischargeInfo.primaryDiagnosis ||
        currentCase.dischargeInfo.courseInHospital)
  );
  // Opens in VIEW (read-only) unless Edit Card was used. The form otherwise appears only after "Edit Summary".
  const [isEditing, setIsEditing] = useState<boolean>(startInEdit);
  useEffect(() => {
    if (!previewMode) { setIsEditing(startInEdit); setEditedNotSaved(false); }
  }, [currentCase.id, startInEdit]);
  const [editedNotSaved, setEditedNotSaved] = useState<boolean>(false);
  const showEditor = previewMode || isEditing;
  const [inlineOn, setInlineOn] = useState(false); // Edit switch: the sheet itself becomes typeable
  const [downloadMenuOpen, setDownloadMenuOpen] = useState(false);
  const [isDiscussModalOpen, setIsDiscussModalOpen] = useState(false);

  // --- Administrative & Demographics ---
  const [uhid, setUhid] = useState(
    currentCase.dischargeInfo?.uhid || currentCase.patient.uhid || ""
  );
  const [broughtBy, setBroughtBy] = useState(
    currentCase.dischargeInfo?.broughtBy || currentCase.pediatricDetails?.broughtBy || (currentCase.patient as any)?.broughtBy || ""
  );
  const [dischargeDateTime, setDischargeDateTime] = useState(
    currentCase.dischargeInfo?.dischargeDateTime || new Date().toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
  );
  const [dispositionStatus, setDispositionStatus] = useState<string>(
    currentCase.dischargeInfo?.dispositionStatus || 
    (currentCase.dispositionDetails?.dispositionType ? (
      currentCase.dispositionDetails.dispositionType === "Discharge" ? "Normal Discharge" : currentCase.dispositionDetails.dispositionType
    ) : "")
  );
  // Referral / LAMA / death details (25 Nov 2026): feed the closing paragraph of the course and the Finalise check.
  const [outcome, setOutcome] = useState<OutcomeDetails>(() => ({ ...((currentCase.dischargeInfo as any)?.outcome || {}) }));
  const setOutcomeField = (k: keyof OutcomeDetails, v: string) => {
    setOutcome((prev) => ({ ...prev, [k]: v }));
    setIsManuallyEdited(true);
    if (summaryStatus !== "FINALIZED") setSummaryStatus("MANUALLY_EDITED");
  };
  const [isMlc, setIsMlc] = useState(
    currentCase.dischargeInfo?.isMlc || (currentCase.patient.isMlc ? "Yes" : "No")
  );
  const [mlcNo, setMlcNo] = useState(
    currentCase.dischargeInfo?.mlcNo || currentCase.patient.mlcDetails?.ddEntryNo || ""
  );
  // Pediatric supplemental notes: typeable on the sheet and saved with the summary (24 Nov 2026).
  const pedSrc = (currentCase.pediatricDetails || {}) as any;
  const [pedWeight, setPedWeight] = useState<string>(
    currentCase.dischargeInfo?.pedWeight ?? String(pedSrc.patientWeight || pedSrc.weight || "")
  );
  const [pedWorkOfBreathing, setPedWorkOfBreathing] = useState<string>(
    currentCase.dischargeInfo?.pedWorkOfBreathing ?? String(pedSrc.patWorkOfBreathing || pedSrc.workOfBreathing || pedSrc.breathingWob || "")
  );
  const [pedCirculation, setPedCirculation] = useState<string>(
    currentCase.dischargeInfo?.pedCirculation ?? String(pedSrc.patCirculation || pedSrc.circulation || pedSrc.circulationSkinColorTemp || "")
  );
  const [pedImmunization, setPedImmunization] = useState<string>(
    currentCase.dischargeInfo?.pedImmunization ?? String(pedSrc.immunizationHistory || pedSrc.immunization || "")
  );
  const [allergies, setAllergies] = useState(
    currentCase.dischargeInfo?.allergies || currentCase.sampleHistory?.allergies || ""
  );

  // --- Arrival Vitals ---
  const [arrivalHr, setArrivalHr] = useState(currentCase.dischargeInfo?.arrivalHr || currentCase.vitals.hr || "");
  const [arrivalBp, setArrivalBp] = useState(currentCase.dischargeInfo?.arrivalBp || currentCase.vitals.bp || "");
  const [arrivalRr, setArrivalRr] = useState(currentCase.dischargeInfo?.arrivalRr || currentCase.vitals.rr || "");
  const [arrivalSpo2, setArrivalSpo2] = useState(currentCase.dischargeInfo?.arrivalSpo2 || currentCase.vitals.spo2 || "");
  const [arrivalGcs, setArrivalGcs] = useState(currentCase.dischargeInfo?.arrivalGcs || currentCase.vitals.gcs || documentedPs.gcsParts || "");
  const [arrivalPainScore, setArrivalPainScore] = useState(currentCase.dischargeInfo?.arrivalPainScore || currentCase.vitals.painScore || "");
  const [arrivalGrbs, setArrivalGrbs] = useState(currentCase.dischargeInfo?.arrivalGrbs || currentCase.vitals.grbs || "");
  const [arrivalTemp, setArrivalTemp] = useState(currentCase.dischargeInfo?.arrivalTemp || currentCase.vitals.temp || "");

  // --- Clinical Complaints & Illness ---
  const [presentingComplaints, setPresentingComplaints] = useState(
    currentCase.dischargeInfo?.presentingComplaints || currentCase.patient.presentingComplaint || ""
  );
  const [historyOfPresentIllness, setHistoryOfPresentIllness] = useState(
    currentCase.dischargeInfo?.historyOfPresentIllness || resolveHpi(currentCase.sampleHistory)
  );
  const [pastMedicalHistory, setPastMedicalHistory] = useState(
    currentCase.dischargeInfo?.pastMedicalHistory || resolvePastMedicalSurgical(currentCase.sampleHistory)
  );
  const [familyGynaeHistory, setFamilyGynaeHistory] = useState(
    currentCase.dischargeInfo?.familyGynaeHistory || currentCase.sampleHistory?.familyHistory || ""
  );
  const [lmp, setLmp] = useState(
    currentCase.dischargeInfo?.lmp || currentCase.sampleHistory?.lmp || ""
  );
  const [generalExamination, setGeneralExamination] = useState(
    currentCase.dischargeInfo?.generalExamination || ""
  );

  // --- Primary Assessment (Arrival) ---
  const [primaryAirway, setPrimaryAirway] = useState(
    currentCase.dischargeInfo?.primaryAirway || documentedPs.airway
  );
  const [primaryAirwayIntervention, setPrimaryAirwayIntervention] = useState(
    currentCase.dischargeInfo?.primaryAirwayIntervention || documentedPs.airwayIntervention
  );

  const [primaryBreathing, setPrimaryBreathing] = useState(
    currentCase.dischargeInfo?.primaryBreathing || documentedPs.breathingFindings
  );
  const [primaryBreathingWork, setPrimaryBreathingWork] = useState(
    currentCase.dischargeInfo?.primaryBreathingWork || documentedPs.breathingWork
  );
  const [primaryBreathingAirEntry, setPrimaryBreathingAirEntry] = useState(
    currentCase.dischargeInfo?.primaryBreathingAirEntry || documentedPs.breathingAirEntry
  );
  const [primaryBreathingCct, setPrimaryBreathingCct] = useState(
    currentCase.dischargeInfo?.primaryBreathingCct || documentedPs.breathingCct
  );
  const [primaryBreathingSubcut, setPrimaryBreathingSubcut] = useState(
    currentCase.dischargeInfo?.primaryBreathingSubcut || documentedPs.breathingSubcut
  );
  const [primaryBreathingEfast, setPrimaryBreathingEfast] = useState(
    currentCase.dischargeInfo?.primaryBreathingEfast || ""
  );
  const [primaryBreathingIntervention, setPrimaryBreathingIntervention] = useState(
    currentCase.dischargeInfo?.primaryBreathingIntervention || documentedPs.breathingIntervention
  );

  const [primaryCirculation, setPrimaryCirculation] = useState(
    currentCase.dischargeInfo?.primaryCirculation || documentedPs.circulationFindings
  );
  const [primaryCirculationCrt, setPrimaryCirculationCrt] = useState(
    currentCase.dischargeInfo?.primaryCirculationCrt || documentedPs.circulationCrt
  );
  const [primaryCirculationDnv, setPrimaryCirculationDnv] = useState(
    currentCase.dischargeInfo?.primaryCirculationDnv || documentedPs.circulationDnv
  );
  const [primaryCirculationPct, setPrimaryCirculationPct] = useState(
    currentCase.dischargeInfo?.primaryCirculationPct || documentedPs.circulationPct
  );
  const [primaryCirculationDeformity, setPrimaryCirculationDeformity] = useState(
    currentCase.dischargeInfo?.primaryCirculationDeformity || documentedPs.circulationDeformity
  );
  const [primaryCirculationFast, setPrimaryCirculationFast] = useState(
    currentCase.dischargeInfo?.primaryCirculationFast || ""
  );
  const [primaryCirculationInterventions, setPrimaryCirculationInterventions] = useState(
    currentCase.dischargeInfo?.primaryCirculationInterventions || documentedPs.circulationIntervention
  );

  const [primaryDisabilityAvpuGcs, setPrimaryDisabilityAvpuGcs] = useState(
    currentCase.dischargeInfo?.primaryDisabilityAvpuGcs || documentedPs.avpuGcs
  );
  const [primaryDisabilityPupils, setPrimaryDisabilityPupils] = useState(
    currentCase.dischargeInfo?.primaryDisabilityPupils || documentedPs.pupils
  );
  const [primaryDisabilityGrbs, setPrimaryDisabilityGrbs] = useState(
    currentCase.dischargeInfo?.primaryDisabilityGrbs || documentedPs.grbs
  );

  const [primaryExposureTemp, setPrimaryExposureTemp] = useState(
    currentCase.dischargeInfo?.primaryExposureTemp || documentedPs.temp
  );
  const [primaryExposureTrauma, setPrimaryExposureTrauma] = useState(
    currentCase.dischargeInfo?.primaryExposureTrauma || documentedPs.trauma
  );

  // --- Parse Secondary Assessment ---
  let parsedGeneral = "";
  let parsedCvs = "";
  let parsedRs = "";
  let parsedPa = "";
  let parsedCns = "";
  let parsedExtremities = "";
  if (typeof currentCase.secondaryAssessment === "string") {
    const text = currentCase.secondaryAssessment;
    const regex = /(General|CVS|RS|Respiratory|Chest \/ RS|Respiratory System|Abdomen|PA|Per Abdomen \(PA\)|PA \/ Abdomen|Per Abdomen|CNS|Psych|Extremities|Local Examination|Head-to-Toe Trauma Exam)\s*:\s*(.*?)(?=(General|CVS|RS|Respiratory|Chest \/ RS|Respiratory System|Abdomen|PA|Per Abdomen \(PA\)|PA \/ Abdomen|Per Abdomen|CNS|Psych|Extremities|Local Examination|Head-to-Toe Trauma Exam)\s*:|$)/igs;
    let match;
    let foundAny = false;
    while ((match = regex.exec(text)) !== null) {
      foundAny = true;
      const key = match[1].toLowerCase();
      const val = match[2].trim();
      if (key.includes('general')) parsedGeneral = val;
      else if (key.includes('cvs')) parsedCvs = val;
      else if (key.includes('rs') || key.includes('respiratory')) parsedRs = val;
      else if (key.includes('abdomen') || key.includes('pa')) parsedPa = val;
      else if (key.includes('cns')) parsedCns = val;
      else if (key.includes('extremities') || key.includes('local') || key.includes('trauma')) parsedExtremities = val;
    }
    if (!foundAny) {
      parsedGeneral = text;
    }
  }

  // --- Secondary Assessment ---
  const [secondaryPicle, setSecondaryPicle] = useState(
    currentCase.dischargeInfo?.secondaryPicle || parsedGeneral
  );
  const [secondaryChest, setSecondaryChest] = useState(
    currentCase.dischargeInfo?.secondaryChest || parsedRs
  );
  const [secondaryCvs, setSecondaryCvs] = useState(
    currentCase.dischargeInfo?.secondaryCvs || parsedCvs
  );
  const [secondaryPa, setSecondaryPa] = useState(
    currentCase.dischargeInfo?.secondaryPa || parsedPa
  );
  const [secondaryCns, setSecondaryCns] = useState(
    currentCase.dischargeInfo?.secondaryCns || parsedCns
  );
  const [secondaryExtremities, setSecondaryExtremities] = useState(
    currentCase.dischargeInfo?.secondaryExtremities || parsedExtremities
  );

  // --- Course, Investigations, Diagnosis, Medications ---
  const _safeCourseInHospital = (course: any) => {
    if (!course) return "";
    if (typeof course === 'string') return course;
    if (typeof course === 'object') return Object.values(course).filter(v => typeof v === 'string').join("\n\n");
    return String(course);
  };

  // A course saved before 25 Nov 2026 may quote the whole pasted case sheet; rebuild it from the case instead.
  const _savedCourse = _safeCourseInHospital(currentCase.dischargeInfo?.courseInHospital);
  // A course in the old wording (before 25 Nov 2026) that the doctor never edited is rebuilt in the current
  // format; a finalised or hand-edited course is kept and can be rebuilt with "Rebuild course".
  const _savedStatus = currentCase.dischargeInfo?.summaryStatus;
  const _rebuildOld = Boolean(_savedCourse) && courseLooksOldFormat(_savedCourse) && _savedStatus !== "FINALIZED" && _savedStatus !== "MANUALLY_EDITED";
  const [courseInHospital, setCourseInHospital] = useState(
    (_savedCourse && !courseHasSourceDump(_savedCourse) && !_rebuildOld ? _savedCourse : "") || deriveInitialCourseInHospital(currentCase)
  );
  const [investigationsResults, setInvestigationsResults] = useState(
    currentCase.dischargeInfo?.investigationsResults || formatInvestigationsText(currentCase)
  );
  const [primaryDiagnosis, setPrimaryDiagnosis] = useState(
    currentCase.dischargeInfo?.primaryDiagnosis || currentCase.provisionalPrimaryDiagnosis || ""
  );
  const [secondaryDiagnosis, setSecondaryDiagnosis] = useState(
    currentCase.dischargeInfo?.secondaryDiagnosis || ""
  );
  const _safeStringFromMixed = (val: any) => {
    if (!val) return "";
    if (typeof val === 'string') return val;
    if (Array.isArray(val)) return val.join("\n");
    if (typeof val === 'object') return Object.values(val).filter(v => typeof v === 'string').join("\n");
    return String(val);
  };

  const [dischargeMedications, setDischargeMedications] = useState(
    _safeStringFromMixed(currentCase.dischargeInfo?.dischargeMedications) || ""
  );

  // --- Discharge Summary Status Lifecycle State ---
  const [summaryStatus, setSummaryStatus] = useState<DischargeSummaryStatus>(
    currentCase.dischargeInfo?.summaryStatus || (currentCase.dischargeInfo?.primaryDiagnosis ? "PREPARED" : "DRAFT")
  );
  const [isManuallyEdited, setIsManuallyEdited] = useState<boolean>(
    currentCase.dischargeInfo?.summaryStatus === "MANUALLY_EDITED"
  );

  // --- Discharge Vitals & Follow-Up ---
  const [dischargeHr, setDischargeHr] = useState(currentCase.dischargeInfo?.dischargeHr || currentCase.dispositionDetails?.dischargeVitals?.hr || "");
  const [dischargeBp, setDischargeBp] = useState(currentCase.dischargeInfo?.dischargeBp || currentCase.dispositionDetails?.dischargeVitals?.bp || "");
  const [dischargeRr, setDischargeRr] = useState(currentCase.dischargeInfo?.dischargeRr || currentCase.dispositionDetails?.dischargeVitals?.rr || "");
  const [dischargeSpo2, setDischargeSpo2] = useState(currentCase.dischargeInfo?.dischargeSpo2 || currentCase.dispositionDetails?.dischargeVitals?.spo2 || "");
  const [dischargeGcs, setDischargeGcs] = useState(currentCase.dischargeInfo?.dischargeGcs || currentCase.dispositionDetails?.dischargeVitals?.gcs || "");
  const [dischargePainScore, setDischargePainScore] = useState(currentCase.dischargeInfo?.dischargePainScore || currentCase.dispositionDetails?.dischargeVitals?.painScore || "");
  const [dischargeGrbs, setDischargeGrbs] = useState(currentCase.dischargeInfo?.dischargeGrbs || currentCase.dispositionDetails?.dischargeVitals?.grbs || "");
  const [dischargeTemp, setDischargeTemp] = useState(currentCase.dischargeInfo?.dischargeTemp || currentCase.dispositionDetails?.dischargeVitals?.temp || "");

  const [dischargeCondition, setDischargeCondition] = useState(
    currentCase.dischargeInfo?.dischargeCondition || currentCase.dischargeInfo?.conditionAtDischarge || ""
  );
  const [followUpPlan, setFollowUpPlan] = useState(
    currentCase.dischargeInfo?.followUpPlan || ""
  );
  // --- Live Course-in-Hospital Synchronization (Patch C4B) ---
  // The course follows the outcome as it is chosen on this screen (disposition, condition, follow-up, outcome details).
  const autoCourseSnapshot = deriveInitialCourseInHospital({
    ...currentCase,
    dischargeInfo: { ...(currentCase.dischargeInfo || {}), dispositionStatus, dischargeCondition, followUpPlan, outcome } as any,
  });
  const lastAutoCourseRef = useRef<string>(autoCourseSnapshot);
  const [courseBeforeRebuild, setCourseBeforeRebuild] = useState<string | null>(null);
  const courseTextRef = useRef<string>(courseInHospital);

  useEffect(() => {
    courseTextRef.current = courseInHospital;
  }, [courseInHospital]);

  useEffect(() => {
    if (summaryStatus === "FINALIZED") {
      return;
    }

    const previousAuto = lastAutoCourseRef.current;
    const nextAuto = autoCourseSnapshot;

    if (nextAuto === previousAuto) {
      return;
    }

    try {
      const merged = mergeAutoCoursePreservingManualEdits(
        previousAuto,
        courseTextRef.current,
        nextAuto
      );

      if (merged !== courseTextRef.current) {
        courseTextRef.current = merged;
        setCourseInHospital(merged);
      }
    } finally {
      lastAutoCourseRef.current = nextAuto;
    }
  }, [autoCourseSnapshot, summaryStatus]);

  const [patientInstructions, setPatientInstructions] = useState(
    currentCase.dischargeInfo?.patientInstructions || "Emergency warnings: return immediately if you experience breathing difficulty, high fever, chest tightness or severe pain."
  );

  // Consultant / Resident Names
  const [emResidentName, setEmResidentName] = useState(
    currentCase.dischargeInfo?.emResidentName || currentCase.dispositionDetails?.residentName || profile?.name || profile?.name || ""
  );
  const [emConsultantName, setEmConsultantName] = useState(
    currentCase.dischargeInfo?.emConsultantName || currentCase.dispositionDetails?.consultantName || ""
  );

  // States for actions
  const [aiDrafted, setAiDrafted] = useState(currentCase.dischargeInfo?.aiDrafted || false);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [saveBanner, setSaveBanner] = useState(false);

  // Safety standards
  const [warfarinCheck, setWarfarinCheck] = useState<"Yes" | "No">("No");
  const [readbackConfirmed, setReadbackConfirmed] = useState(true);
  const [doseDoubleChecked, setDoseDoubleChecked] = useState(true);
  const [redFlagsInstructed, setRedFlagsInstructed] = useState(true);

    const [copiedDischargeText, setCopiedDischargeText] = useState(false);
    const [showWaShare, setShowWaShare] = useState(false);

  const [copyDischargeFailed, setCopyDischargeFailed] = useState(false);

  // Same hospital-name resolution as the case sheet view: case hospital, then the
  // case's workplace label, then the doctor's workplace.
  const resolvedHospitalName = (
    currentCase.hospital || currentCase.hospitalLabel || currentCase.workplaceName ||
    profile?.workplaceName || profile?.hospitalLabel || profile?.hospital || ""
  ).trim();
  // Same pediatric rule as the case sheet view: flag OR age <= 16.
  const isPediatricCase = !!currentCase.isPediatric || isPediatricPatient(currentCase.patient?.age);
  const displayHospitalName = resolvedHospitalName.toUpperCase() || "[HOSPITAL NAME NOT SET]";
  const displayHospitalAddress = profile?.hospitalAddress 
    ? `${profile.hospitalAddress}${profile?.state ? `, ${profile.state}` : ''}`
    : "Hospital address not set in profile";
   

  // --- Canonical discharge summary formatter (shared with HandoverView's paste-from-EMR path) ---
  const buildDischargeSummaryData = (): DischargeSummaryData => ({
    patientName: currentCase.patient.name,
    // Months/days for infants, years for adults (the preview already showed this; the copy said "N Years").
    patientAge: (currentCase.patient.age && currentCase.patient.age >= 1 && !currentCase.patient.ageMonths) ? currentCase.patient.age : formatAgeLong(currentCase.patient.age, currentCase.patient.ageMonths, (currentCase.patient as any).ageDays),
    patientGender: currentCase.patient.gender,
    uhid,
    isMlc,
    mlcNo,
    allergies,
    arrivalHr, arrivalBp, arrivalRr, arrivalSpo2, arrivalGcs, arrivalPainScore, arrivalGrbs, arrivalTemp,
    presentingComplaints, historyOfPresentIllness, pastMedicalHistory, familyGynaeHistory, lmp, generalExamination,
    primaryAirway, primaryAirwayIntervention,
    primaryBreathing, primaryBreathingWork, primaryBreathingAirEntry, primaryBreathingCct, primaryBreathingSubcut, primaryBreathingEfast, primaryBreathingIntervention,
    primaryCirculation, primaryCirculationCrt, primaryCirculationDnv, primaryCirculationPct, primaryCirculationDeformity, primaryCirculationFast, primaryCirculationInterventions,
    primaryDisabilityAvpuGcs, primaryDisabilityPupils, primaryDisabilityGrbs,
    primaryExposureTemp, primaryExposureTrauma,
    secondaryPicle, secondaryChest, secondaryCvs, secondaryPa, secondaryCns, secondaryExtremities,
    courseInHospital, investigationsResults,
    primaryDiagnosis, secondaryDiagnosis,
    dischargeMedications,
    dispositionStatus,
    dischargeCondition,
    dischargeHr, dischargeBp, dischargeRr, dischargeSpo2, dischargeGcs, dischargePainScore, dischargeGrbs, dischargeTemp,
    followUpPlan,
    emResidentName, emConsultantName,
    dischargeDateTime,
        hospitalName: resolvedHospitalName || undefined,
    hospitalPhone: profile?.hospitalPhone,
    hospitalAddressLine: profile?.hospitalAddress
      ? `${profile.hospitalAddress}${profile?.state ? `, ${profile.state}` : ''}`
      : undefined,
    pediatric: isPediatricCase && currentCase.pediatricDetails ? {
      weight: currentCase.pediatricDetails.patientWeight || (currentCase.pediatricDetails as any).weight,
      workOfBreathing: currentCase.pediatricDetails.patWorkOfBreathing || (currentCase.pediatricDetails as any).breathingWob || (currentCase.pediatricDetails as any).workOfBreathing,
      circulation: currentCase.pediatricDetails.patCirculation || (currentCase.pediatricDetails as any).circulationSkinColorTemp || (currentCase.pediatricDetails as any).circulation,
      immunization: currentCase.pediatricDetails.immunizationHistory || (currentCase.pediatricDetails as any).immunization
    } : null
  });

  const styledDischargeData = (): DischargeSummaryData =>
    restyleFields(
      buildDischargeSummaryData(),
      ["presentingComplaints", "historyOfPresentIllness", "pastMedicalHistory", "familyGynaeHistory", "generalExamination", "courseInHospital", "primaryDiagnosis", "secondaryDiagnosis"],
      wstyle,
      ["historyOfPresentIllness", "pastMedicalHistory", "courseInHospital", "generalExamination"],
    );
  const getFormattedDischargeSummaryText = () => formatDischargeSummaryText(styledDischargeData());
  const getFormattedDischargeSummaryHtml = () => formatDischargeSummaryHtml(styledDischargeData());

  const handleCopyDischargeSummary = async () => {
    // Plain-text flavour must paste cleanly into EMR text boxes: strip markdown bold markers.
    // (Rich editors still receive the HTML flavour with real formatting.)
    // Headings on their own line become CAPITALS so they still stand out where bold is lost.
    const plainText = dischargeSummaryPlainForEmr(getFormattedDischargeSummaryText());
    const htmlText = getFormattedDischargeSummaryHtml();
    const ok = await copyTextToClipboard(plainText, htmlText);
    if (ok) {
      setCopyDischargeFailed(false);
      setCopiedDischargeText(true);
      setTimeout(() => setCopiedDischargeText(false), 2000);
    } else {
      setCopyDischargeFailed(true);
      setTimeout(() => setCopyDischargeFailed(false), 4000);
    }
  };

  const handleDownloadDischargeSummary = () => {
    const text = getFormattedDischargeSummaryText();
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `Discharge_Summary_${currentCase.patient.name.replace(/\s+/g, "_")}_${currentCase.id}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleDownloadDischargeSummaryWord = () => {
    // Triggers triggerPrintWithTip() using the print-specific CSS media query,
    // ensuring the downloaded output (Save as PDF) exactly matches the live on-screen preview.
    triggerPrintWithTip();
  };

  // Auto-Draft API integration
  const handleAiDraft = async (keepExisting: boolean = false) => {
    setAiLoading(true);
    setAiError(null);
    const opScope = `discharge_ai_draft_${currentCase.id || "standalone"}`;
    const payloadSummary = {
      caseId: currentCase.id,
      updatedAt: (currentCase as any).updatedAt || null,
      dispositionStatus,
      keepExisting,
    };
    const { headers: idemHeaders, operationId } = createIdempotentHeaders(opScope, payloadSummary, {
      "Content-Type": "application/json",
    });
    try {
      const response = await authenticatedFetch("/api/ai-discharge", {
        method: "POST",
        headers: idemHeaders,
        body: JSON.stringify({
          requestId: operationId,
          profileState: profile?.state,
          hospitalName: resolvedHospitalName || undefined,
          caseData: {
            ...currentCase,
            dispositionDetails: {
              ...currentCase.dispositionDetails,
              dispositionType: dispositionStatus,
              residentName: emResidentName,
              consultantName: emConsultantName
            }
          }
        })
      });
      const resData = await response.json();
      if (response.ok && resData.success && resData.data) {
        clearClientOperationId(opScope);
        // Automatic first draft: fill only fields that are blank in the EDITOR at the moment this
        // response arrives (functional updates read live state), so delayed AI output can never
        // overwrite anything the clinician typed or pasted. The one exception is a primary
        // diagnosis that is still just the untouched provisional pre-fill. The manual
        // "AI draft" button still replaces everything, as before.
        const blankNow = (prev: any) => !(typeof prev === "string" && prev.trim().length > 0);
        const provisionalPrefill = (currentCase.provisionalPrimaryDiagnosis || "").trim();
        const apply = (prev: string, incoming: string, allowPrefillReplace = false) => {
          if (!keepExisting) return incoming;
          if (blankNow(prev)) return incoming;
          if (allowPrefillReplace && provisionalPrefill && prev.trim() === provisionalPrefill) return incoming;
          return prev;
        };
        const mayFill = (f: AiDischargeField) => mayAiFillDischargeField(f, { keepExisting, standaloneDraft });
        if (resData.data.primaryDiagnosis && mayFill("primaryDiagnosis")) setPrimaryDiagnosis((p) => apply(p, resData.data.primaryDiagnosis, true));
        if (resData.data.secondaryDiagnosis && mayFill("secondaryDiagnosis")) setSecondaryDiagnosis((p) => apply(p, resData.data.secondaryDiagnosis));
        if (resData.data.conditionAtDischarge && mayFill("conditionAtDischarge")) setDischargeCondition((p) => apply(p, resData.data.conditionAtDischarge));
        if (resData.data.dischargeMedications && mayFill("dischargeMedications")) setDischargeMedications((p) => apply(p, _safeStringFromMixed(resData.data.dischargeMedications)));
        if (resData.data.followUpPlan && mayFill("followUpPlan")) setFollowUpPlan((p) => apply(p, resData.data.followUpPlan));
        // Instructions were overwritten unconditionally, even by the automatic draft; it now fills blanks only.
        if (resData.data.patientInstructions && mayFill("patientInstructions")) setPatientInstructions((p) => apply(p, resData.data.patientInstructions));
        if (resData.data.courseInHospital) {
          // The AI's story, ending with ErMate's own outcome paragraph (disposition + recorded details).
          const liveCase: any = { ...currentCase, dischargeInfo: { ...(currentCase.dischargeInfo || {}), dispositionStatus, dischargeCondition, followUpPlan, outcome } };
          setCourseInHospital((p) => apply(p, endCourseWithOutcome(_safeCourseInHospital(resData.data.courseInHospital), liveCase)));
        }
        setAiDrafted(true);

        if (resData.simulated) {
          setAiError("⚠️ AI models were unavailable — this draft was generated from case data using a deterministic template, not AI reasoning. Please review carefully before finalizing.");
        }
      } else {
        const alreadyDone = handleAlreadyCompletedOperation(opScope, response.status, resData);
        if (alreadyDone.isAlreadyCompleted) {
          setAiError(alreadyDone.message || "This request already completed earlier.");
        } else {
          setAiError(resData?.error || "Failed to generate AI draft. Please try again.");
        }
      }
    } catch (err) {
      console.error("AI Discharge Draft error:", err);
      setAiError("Network error generating AI draft.");
    } finally {
      setAiLoading(false);
    }
  };

  // Automatically trigger AI Draft / Course Generation on mount if not already done
  useEffect(() => {
    if (showEditor && !currentCase.dischargeInfo?.courseInHospital && !aiDrafted && !aiLoading) {
      handleAiDraft(true);
    }
  }, [showEditor]);
  const handleMarkDischargeRoutine = () => {
    setDischargeCondition("STABLE");
    setDischargeHr(arrivalHr);
    setDischargeBp(arrivalBp);
    setDischargeRr(arrivalRr);
    setDischargeSpo2(arrivalSpo2);
    setDischargeGcs(arrivalGcs);
    setDischargePainScore(arrivalPainScore);
    setDischargeGrbs(arrivalGrbs);
    setDischargeTemp(arrivalTemp);
    setDispositionStatus("Normal Discharge");
    if (!followUpPlan.trim()) {
      setFollowUpPlan("Follow up with General OPD / Primary care physician within 3 to 5 days, or sooner if symptoms persist or deteriorate.");
    }
  };

  const handleRefreshSummaryFromCase = () => {
    // 1. Intelligent non-destructive merge of investigations
    const updatedInvestigations = mergeInvestigations(investigationsResults, currentCase);
    setInvestigationsResults(updatedInvestigations);

    // 2. Intelligent non-destructive merge of discharge medications
    const updatedMedications = mergeDischargeMedications(dischargeMedications, currentCase);
    setDischargeMedications(updatedMedications);

    // 3. Intelligent non-destructive merge of clinical course & hospital notes
    const updatedCourse = mergeCourseInHospital(courseInHospital, currentCase);
    setCourseInHospital(updatedCourse);

    // 4. Diagnoses (fill if blank or update if empty)
    if (currentCase.provisionalPrimaryDiagnosis && !primaryDiagnosis.trim()) {
      setPrimaryDiagnosis(currentCase.provisionalPrimaryDiagnosis);
    }
    if (currentCase.dischargeInfo?.secondaryDiagnosis && !secondaryDiagnosis.trim()) {
      setSecondaryDiagnosis(currentCase.dischargeInfo.secondaryDiagnosis);
    }

    // 5. History & examination findings synchronization (fill if blank or empty)
    if (!historyOfPresentIllness.trim() && resolveHpi(currentCase.sampleHistory)) {
      setHistoryOfPresentIllness(resolveHpi(currentCase.sampleHistory));
    }
    if (!presentingComplaints.trim() && currentCase.patient?.presentingComplaint) {
      setPresentingComplaints(currentCase.patient.presentingComplaint);
    }
    if (!pastMedicalHistory.trim() && resolvePastMedicalSurgical(currentCase.sampleHistory)) {
      setPastMedicalHistory(resolvePastMedicalSurgical(currentCase.sampleHistory));
    }
    if (!familyGynaeHistory.trim() && currentCase.sampleHistory?.familyHistory) {
      setFamilyGynaeHistory(currentCase.sampleHistory.familyHistory);
    }
    if (!lmp.trim() && currentCase.sampleHistory?.lmp) {
      setLmp(currentCase.sampleHistory.lmp);
    }
    if (currentCase.sampleHistory?.allergies && (!allergies || allergies.length === 0)) {
      setAllergies(currentCase.sampleHistory.allergies);
    }
    if (currentCase.secondarySurvey?.general && !secondaryPicle.trim()) {
      setSecondaryPicle(currentCase.secondarySurvey.general);
    }
    if (currentCase.secondarySurvey?.cvs && !secondaryCvs.trim()) setSecondaryCvs(currentCase.secondarySurvey.cvs);
    if (currentCase.secondarySurvey?.respiratory && !secondaryChest.trim()) setSecondaryChest(currentCase.secondarySurvey.respiratory);
    if (currentCase.secondarySurvey?.abdomen && !secondaryPa.trim()) setSecondaryPa(currentCase.secondarySurvey.abdomen);
    if (currentCase.secondarySurvey?.cns && !secondaryCns.trim()) setSecondaryCns(currentCase.secondarySurvey.cns);
    if (currentCase.secondarySurvey?.extremities && !secondaryExtremities.trim()) setSecondaryExtremities(currentCase.secondarySurvey.extremities);
    
    // 6. Adjuncts / eFAST findings
    if (currentCase.adjuncts?.efastNotes) {
      if (!primaryBreathingEfast.trim()) setPrimaryBreathingEfast(currentCase.adjuncts.efastNotes);
      if (!primaryCirculationFast.trim()) setPrimaryCirculationFast(currentCase.adjuncts.efastNotes);
    }

    // 7. Clear the out-of-date alert banner
    if (currentCase.dischargeInfo) {
      currentCase.dischargeInfo.caseUpdatedAfterPreparation = false;
    }
  };

  const [isApplyingDischarge, setIsApplyingDischarge] = useState(false);

  const buildCurrentDischargeInfo = (statusToUse?: DischargeSummaryStatus): DischargeInfo => {
    const effectiveStatus: DischargeSummaryStatus = statusToUse || (isManuallyEdited ? "MANUALLY_EDITED" : (summaryStatus === "FINALIZED" ? "FINALIZED" : "PREPARED"));
    const nowIso = new Date().toISOString();
    return {
      primaryDiagnosis,
      secondaryDiagnosis,
      conditionAtDischarge: dischargeCondition,
      dischargeMedications,
      followUpPlan,
      patientInstructions,
      aiDrafted,
      dischargeDateTime,
      dispositionType: dispositionStatus,
      emResidentName,
      emConsultantName,
      uhid,
      broughtBy,
      pedWeight,
      pedWorkOfBreathing,
      pedCirculation,
      pedImmunization,

      // Lifecycle status tracking
      summaryStatus: effectiveStatus,
      preparedAt: currentCase.dischargeInfo?.preparedAt || nowIso,
      savedAt: nowIso,
      finalizedAt: effectiveStatus === "FINALIZED" ? (currentCase.dischargeInfo?.finalizedAt || nowIso) : currentCase.dischargeInfo?.finalizedAt,
      caseUpdatedAfterPreparation: false,

      // Extra fields mapped to type
      isMlc,
      mlcNo,
      allergies,
      arrivalHr,
      arrivalBp,
      arrivalRr,
      arrivalSpo2,
      arrivalGcs,
      arrivalPainScore,
      arrivalGrbs,
      arrivalTemp,

      presentingComplaints,
      historyOfPresentIllness,
      pastMedicalHistory,
      familyGynaeHistory,
      lmp,
      generalExamination,

      primaryAirway,
      primaryAirwayIntervention,
      primaryBreathing,
      primaryBreathingWork,
      primaryBreathingAirEntry,
      primaryBreathingCct,
      primaryBreathingSubcut,
      primaryBreathingEfast,
      primaryBreathingIntervention,

      primaryCirculation,
      primaryCirculationCrt,
      primaryCirculationDnv,
      primaryCirculationPct,
      primaryCirculationDeformity,
      primaryCirculationFast,
      primaryCirculationInterventions,

      primaryDisabilityAvpuGcs,
      primaryDisabilityPupils,
      primaryDisabilityGrbs,

      primaryExposureTemp,
      primaryExposureTrauma,

      secondaryPicle,
      secondaryChest,
      secondaryCvs,
      secondaryPa,
      secondaryCns,
      secondaryExtremities,

      courseInHospital,
      investigationsResults,

      dischargeHr,
      dischargeBp,
      dischargeRr,
      dischargeSpo2,
      dischargeGcs,
      dischargePainScore,
      dischargeGrbs,
      dischargeTemp,
      dischargeCondition,
      dispositionStatus,
      outcome,
    };
  };

  // Edit on the sheet: every typeable place names its field; the value goes through the same setters the form uses.
  const setIsMlcTyped = (v: string) => setIsMlc(/^y/i.test(v.trim()) ? "Yes" : "No"); // "yes"/"y" → Yes, anything else → No
  const setPedWeightTyped = (v: string) => setPedWeight(v.replace(/\s*kg\s*$/i, "").trim());
  const applyInline = (_section: string, key: string, value: string) => {
    const setters: Record<string, (v: string) => void> = {
      uhid: setUhid, allergies: setAllergies,
      arrivalHr: setArrivalHr, arrivalBp: setArrivalBp, arrivalRr: setArrivalRr, arrivalSpo2: setArrivalSpo2, arrivalGcs: setArrivalGcs, arrivalPainScore: setArrivalPainScore, arrivalGrbs: setArrivalGrbs, arrivalTemp: setArrivalTemp,
      dischargeHr: setDischargeHr, dischargeBp: setDischargeBp, dischargeRr: setDischargeRr, dischargeSpo2: setDischargeSpo2, dischargeGcs: setDischargeGcs, dischargePainScore: setDischargePainScore, dischargeGrbs: setDischargeGrbs, dischargeTemp: setDischargeTemp,
      presentingComplaints: setPresentingComplaints, historyOfPresentIllness: setHistoryOfPresentIllness, pastMedicalHistory: setPastMedicalHistory, familyGynaeHistory: setFamilyGynaeHistory, lmp: setLmp, generalExamination: setGeneralExamination,
      primaryAirway: setPrimaryAirway, primaryAirwayIntervention: setPrimaryAirwayIntervention,
      primaryBreathing: setPrimaryBreathing, primaryBreathingWork: setPrimaryBreathingWork, primaryBreathingAirEntry: setPrimaryBreathingAirEntry, primaryBreathingCct: setPrimaryBreathingCct, primaryBreathingSubcut: setPrimaryBreathingSubcut, primaryBreathingEfast: setPrimaryBreathingEfast, primaryBreathingIntervention: setPrimaryBreathingIntervention,
      primaryCirculation: setPrimaryCirculation, primaryCirculationCrt: setPrimaryCirculationCrt, primaryCirculationDnv: setPrimaryCirculationDnv, primaryCirculationPct: setPrimaryCirculationPct, primaryCirculationDeformity: setPrimaryCirculationDeformity, primaryCirculationFast: setPrimaryCirculationFast, primaryCirculationInterventions: setPrimaryCirculationInterventions,
      primaryDisabilityAvpuGcs: setPrimaryDisabilityAvpuGcs, primaryDisabilityPupils: setPrimaryDisabilityPupils, primaryDisabilityGrbs: setPrimaryDisabilityGrbs,
      primaryExposureTemp: setPrimaryExposureTemp, primaryExposureTrauma: setPrimaryExposureTrauma,
      secondaryPicle: setSecondaryPicle, secondaryChest: setSecondaryChest, secondaryCvs: setSecondaryCvs, secondaryPa: setSecondaryPa, secondaryCns: setSecondaryCns, secondaryExtremities: setSecondaryExtremities,
      courseInHospital: setCourseInHospital, investigationsResults: setInvestigationsResults,
      primaryDiagnosis: setPrimaryDiagnosis, secondaryDiagnosis: setSecondaryDiagnosis,
      dischargeMedications: setDischargeMedications, dischargeCondition: setDischargeCondition, followUpPlan: setFollowUpPlan,
      emResidentName: setEmResidentName, emConsultantName: setEmConsultantName,
      // 24 Nov 2026: the rest of the sheet is typeable too (MLC, disposition, date).
      isMlc: setIsMlcTyped, mlcNo: setMlcNo,
      dispositionStatus: setDispositionStatus, dischargeDateTime: setDischargeDateTime,
      pedWeight: setPedWeightTyped, pedWorkOfBreathing: setPedWorkOfBreathing, pedCirculation: setPedCirculation, pedImmunization: setPedImmunization,
    };
    const set = setters[key];
    if (!set) return;
    if (key === "courseInHospital") courseTextRef.current = value; // keep the live-course merge from overwriting a typed course
    set(value);
    setIsManuallyEdited(true);
    if (summaryStatus !== "FINALIZED") setSummaryStatus("MANUALLY_EDITED");
    setEditedNotSaved(true);
  };

  const handleApplyPreviewDischargeAction = async () => {
    if (!onApplyPreviewDischarge || isApplyingDischarge) return;
    setIsApplyingDischarge(true);
    try {
      const targetStatus: DischargeSummaryStatus = isManuallyEdited ? "MANUALLY_EDITED" : "PREPARED";
      const infoToApply = buildCurrentDischargeInfo(targetStatus);
      await onApplyPreviewDischarge(infoToApply);
    } catch (err) {
      console.error("Failed to apply preview discharge summary:", err);
      setIsApplyingDischarge(false);
    }
  };

  const handleSave = async (statusToSave?: DischargeSummaryStatus) => {
    // Defensive safety guard: true preview mode MUST NOT write or persist anything
    if (previewMode) {
      console.warn("[DischargeSummaryView] Save action blocked: Discharge Summary is in Preview Mode.");
      return;
    }

    // LAMA / death / referral details must be recorded before finalising (kept as a draft otherwise).
    if (statusToSave === "FINALIZED") {
      const k = classifyDisposition(dispositionStatus);
      const chk = outcomeChecklist(k, outcome, { condition: dischargeCondition, vitalsAtExit: Boolean(String(dischargeHr || "").trim() || String(dischargeBp || "").trim()), isMlc: isMlc === "Yes", followUp: followUpPlan });
      if (chk.required.length) { setIsEditing(true); window.scrollTo({ top: 0, behavior: "smooth" }); return; }
    }

    // Determine the lifecycle status
    const effectiveStatus: DischargeSummaryStatus = statusToSave || (isManuallyEdited ? "MANUALLY_EDITED" : (summaryStatus === "FINALIZED" ? "FINALIZED" : "PREPARED"));

    if (aiDrafted && currentCase?.dischargeInfo) {
      const caseAny = currentCase as any;
      if (currentCase.dischargeInfo.primaryDiagnosis !== primaryDiagnosis) {
        captureFeedbackCorrection("primary_diagnosis", currentCase.dischargeInfo.primaryDiagnosis || "", primaryDiagnosis, caseAny.historyOfPresentIllness || caseAny.presentingComplaint || "", "discharge_summary", profile?.name || "Doctor");
      }
      if (currentCase.dischargeInfo.dischargeMedications !== dischargeMedications) {
        captureFeedbackCorrection("discharge_medications", currentCase.dischargeInfo.dischargeMedications || "", dischargeMedications, caseAny.treatmentInEr || caseAny.treatments || "", "discharge_summary", profile?.name || "Doctor");
      }
    }

    const info = buildCurrentDischargeInfo(effectiveStatus);
    // Audit P1-01 (1 Dec 2026): wait for the confirmed save before showing "saved" or leaving edit mode.
    let ok: boolean | void;
    try {
      ok = await onSaveDischarge(info);
    } catch {
      ok = false;
    }
    if (ok === false) {
      setIsEditing(true); // keep the doctor's text on screen; the app already showed "Not saved"
      return;
    }
    setSummaryStatus(effectiveStatus);
    setIsEditing(false);
    setEditedNotSaved(false);
    setSaveBanner(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    setTimeout(() => {
      setSaveBanner(false);
    }, 5000);
  };

  // Referral / LAMA / death: what must be recorded before the summary can be finalised.
  const outcomeKind = classifyDisposition(dispositionStatus);
  const outcomeCheck = outcomeChecklist(outcomeKind, outcome, {
    condition: dischargeCondition,
    vitalsAtExit: Boolean(String(dischargeHr || "").trim() || String(dischargeBp || "").trim()),
    isMlc: isMlc === "Yes",
    followUp: followUpPlan,
  });
  const finaliseBlocked = !previewMode && outcomeCheck.required.length > 0;
  const outcomeLabel = outcomeKind === "lama" ? "LAMA" : outcomeKind === "death" ? "Death" : outcomeKind === "referral" ? "Referral" : "Discharge";

  return (
    <InlineEditCtx.Provider value={{ editing: inlineOn, onEdit: inlineOn ? applyInline : undefined }}>
    <div className="max-w-7xl mx-auto space-y-6" id="discharge-summary-container">
      <style>{INLINE_EDIT_CSS}</style>
      {/* Header */}
      <div className="sticky top-[var(--ermate-header-height,50px)] z-20 bg-white/95 dark:bg-slate-950/95 backdrop-blur-md -mx-4 px-4 py-2.5 sm:py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 mb-4 shadow-2xs no-print">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={onBack}
            aria-label="Go back"
            className="min-w-[44px] min-h-[44px] -ml-1 p-2.5 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl text-slate-700 dark:text-slate-200 transition-all flex items-center justify-center active:scale-95 cursor-pointer shrink-0"
            id="back-btn-discharge"
          >
            <ArrowLeft className="w-5 h-5 text-slate-600 dark:text-slate-300" />
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-base sm:text-lg md:text-xl font-bold font-display text-slate-900 dark:text-white flex items-center gap-2 truncate">
                <FileText className="w-4 h-4 sm:w-5 sm:h-5 text-blue-600 shrink-0" />
                <span>{showEditor ? "Discharge Card Scribe" : "Discharge Summary"}</span>
              </h1>
              {/* Status Badge */}
              <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider ${
                previewMode
                  ? "bg-purple-100 text-purple-800 dark:bg-purple-950/40 dark:text-purple-300 border border-purple-300 dark:border-purple-800"
                  : summaryStatus === "FINALIZED"
                  ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800"
                  : summaryStatus === "MANUALLY_EDITED"
                  ? "bg-purple-100 text-purple-800 dark:bg-purple-950/40 dark:text-purple-300 border border-purple-300 dark:border-purple-800"
                  : summaryStatus === "PREPARED"
                  ? "bg-blue-100 text-blue-800 dark:bg-blue-950/40 dark:text-blue-300 border border-blue-300 dark:border-blue-800"
                  : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border border-slate-300 dark:border-slate-700"
              }`}>
                {previewMode ? "Preview Mode" : summaryStatus === "MANUALLY_EDITED" ? "Edited" : summaryStatus}
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Generate, audit and print JCI/NABH-compliant emergency discharge summary cards.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 w-full sm:w-auto">
          <button
            type="button"
            onClick={handleCopyDischargeSummary}
            id="copy-to-emr-discharge"
            className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-bold rounded-lg transition-all border whitespace-nowrap min-h-[40px] cursor-pointer ${
              copiedDischargeText
                ? "bg-emerald-600 border-emerald-600 text-white"
                : copyDischargeFailed
                ? "bg-rose-600 border-rose-600 text-white"
                : "bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800"
            }`}
            title="Copy formatted discharge summary to paste directly into any hospital EMR"
          >
            {copiedDischargeText ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedDischargeText ? "Copied to EMR!" : copyDischargeFailed ? "Copy failed — try again" : "Copy to EMR"}
          </button>

          <button
            type="button"
            onClick={() => setShowWaShare(true)}
            data-testid="share-whatsapp-discharge"
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-bold rounded-lg transition-all border whitespace-nowrap min-h-[40px] border-emerald-600 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
            title="Share this discharge summary through your own WhatsApp"
          >
            Share on WhatsApp
          </button>
          {showWaShare && (
            <ShareWhatsAppDialog
              title="Share discharge summary"
              reminder="Send only to the patient or the treating team. This summary has the patient's name and diagnosis."
              text={dischargeToWhatsApp(getFormattedDischargeSummaryText())}
              onClose={() => setShowWaShare(false)}
            />
          )}

          {onDeleteCase && (
            <button
              type="button"
              onClick={() => {
                setShowDeleteConfirm(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/20 dark:hover:bg-rose-900/40 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-900/30 text-xs font-bold rounded-lg transition-all cursor-pointer"
              title="Delete Case"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setIsDiscussModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-lg transition-all shadow-xs cursor-pointer"
            title="Discuss this discharge summary with ErMate AI"
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Discuss Discharge</span>
          </button>

          <div className="relative inline-block text-left" id="download-dropdown-discharge-container">
            <div className="inline-flex rounded-lg shadow-xs">
              <button
                type="button"
                onClick={() => triggerPrintWithTip()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-l-lg transition-all"
                title="Download / Save as PDF (Matches on-screen preview exactly)"
              >
                <Download className="w-3.5 h-3.5" />
                Download / Export
              </button>
              <button
                type="button"
                onClick={() => setDownloadMenuOpen(!downloadMenuOpen)}
                className="px-2 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold rounded-r-lg transition-all border-l border-blue-500"
                title="More export options"
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
            </div>
            {downloadMenuOpen && (
              <div className="absolute right-0 mt-1 w-56 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg shadow-xl z-50 text-xs py-1">
                <button
                  onClick={() => {
                    triggerPrintWithTip();
                    setDownloadMenuOpen(false);
                  }}
                  className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-850 text-slate-700 dark:text-slate-200 flex items-center gap-2 font-bold"
                >
                  <FileCheck className="w-3.5 h-3.5 text-emerald-500" />
                  Download PDF (1:1 Preview)
                </button>
                <button
                  onClick={() => {
                    handleDownloadDischargeSummaryWord();
                    setDownloadMenuOpen(false);
                  }}
                  className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-850 text-slate-700 dark:text-slate-200 flex items-center gap-2"
                >
                  <Printer className="w-3.5 h-3.5 text-blue-500" />
                  Print / Save Card
                </button>
                <button
                  onClick={() => {
                    handleDownloadDischargeSummary();
                    setDownloadMenuOpen(false);
                  }}
                  className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-850 text-slate-700 dark:text-slate-200 flex items-center gap-2"
                >
                  <Download className="w-3.5 h-3.5 text-slate-500" />
                  Download Plain Text (.txt)
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setInlineOn((v) => !v)}
            aria-pressed={inlineOn}
            id="discharge-inline-edit-toggle"
            title={inlineOn ? "Finish editing the sheet" : "Edit on the sheet: every highlighted line becomes typeable"}
            className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-lg transition-all border cursor-pointer ${inlineOn ? "bg-purple-600 hover:bg-purple-700 text-white border-purple-600" : "bg-purple-50 hover:bg-purple-100 text-purple-700 border-purple-300 dark:bg-purple-950/40 dark:text-purple-300 dark:border-purple-800"}`}
          >
            {inlineOn ? <Check className="w-4 h-4" /> : <Pencil className="w-4 h-4" />}
            {inlineOn ? "Done editing" : "Edit on sheet"}
          </button>
          <button
            onClick={() => triggerPrintWithTip()}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-lg transition-all dark:bg-slate-800 dark:text-slate-300"
            id="print-btn-discharge"
          >
            <Printer className="w-4 h-4" />
            Print Case Card
          </button>
          {previewMode ? (
            <button
              type="button"
              disabled={isApplyingDischarge}
              onClick={handleApplyPreviewDischargeAction}
              className="px-4 py-2 bg-purple-600 hover:bg-purple-700 disabled:bg-purple-400 text-white text-xs font-bold rounded-lg transition-all flex items-center gap-1.5 shadow-xs cursor-pointer"
              id="apply-discharge-btn"
            >
              {isApplyingDischarge ? (
                <>
                  <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  <span>Applying…</span>
                </>
              ) : (
                <>
                  <CheckCircle className="w-4 h-4" />
                  <span>Apply to Discharge Summary</span>
                </>
              )}
            </button>
          ) : !isEditing ? (
            <button
              type="button"
              onClick={() => { setIsEditing(true); setEditedNotSaved(true); }}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-lg transition-all flex items-center gap-1.5 shadow-sm cursor-pointer"
              id="edit-discharge-btn"
              title="Edit this discharge summary"
            >
              <FileText className="w-4 h-4" />
              Edit Summary
            </button>
          ) : (
            <>
              {true && (
                <button
                  type="button"
                  onClick={() => setIsEditing(false)}
                  className="px-3 py-2 bg-white hover:bg-slate-100 dark:bg-slate-900 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold rounded-lg transition-all cursor-pointer"
                  title="Back to the read-only view (edits are kept until you leave this screen, but not saved)"
                >
                  View
                </button>
              )}
              <button
                onClick={() => handleSave(isManuallyEdited ? "MANUALLY_EDITED" : "PREPARED")}
                className="px-3 py-2 bg-slate-200 hover:bg-slate-300 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold rounded-lg transition-all flex items-center gap-1.5 shadow-xs"
                id="save-draft-btn-discharge"
                title="Save draft and preserve edits"
              >
                <Save className="w-3.5 h-3.5" />
                Save Draft
              </button>
              <button
                onClick={() => handleSave("FINALIZED")}
                disabled={finaliseBlocked}
                title={finaliseBlocked ? `${outcomeLabel} details needed: ${outcomeCheck.required.join(", ")}` : undefined}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold rounded-lg transition-all flex items-center gap-1.5 shadow-xs"
                id="save-btn-discharge"
              >
                <CheckCircle className="w-4 h-4" />
                Finalize & Save Summary
              </button>
            </>
          )}
        </div>
      </div>

      {/* Save Confirmed Banner */}
      {saveBanner && (
        <div className="bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-300 p-4 rounded-xl flex items-center gap-2 text-sm font-semibold no-print">
          <CheckCircle className="w-5 h-5 text-emerald-500 shrink-0" />
          <span>
            {summaryStatus === "FINALIZED" ? "Discharge summary finalised and saved. Record the disposition to take the patient off the active list." : "Discharge summary saved as a draft."}
            {" "}Find it under <strong>Discharge summaries</strong> on the Dashboard and in Cases — listed there for 24 hours, and always in the case record.
          </span>
        </div>
      )}

      {/* Referral / LAMA / death details still to record (not printed) */}
      {!previewMode && summaryStatus !== "FINALIZED" && (outcomeCheck.required.length > 0 || (outcomeKind !== "discharge" && outcomeCheck.advised.length > 0)) && (
        <div className="bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 text-slate-800 dark:text-slate-200 p-3 rounded-xl no-print" data-testid="discharge-outcome-banner">
          <OutcomeChecklistNote title={`${outcomeLabel}: details to record`} required={outcomeCheck.required} advised={outcomeCheck.advised} />
          {!isEditing && (
            <button type="button" onClick={() => setIsEditing(true)} className="mt-2 px-3 py-1 rounded-lg bg-white dark:bg-slate-900 border border-red-300 dark:border-red-800 text-xs font-bold cursor-pointer">Add details</button>
          )}
        </div>
      )}

      {/* Unsaved edits notice (view mode only) */}
      {!previewMode && !isEditing && editedNotSaved && (
        <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 p-3 rounded-xl flex flex-wrap items-center justify-between gap-2 text-xs font-medium no-print">
          <span>This view includes edits that are not saved yet.</span>
          <span className="flex gap-2">
            <button type="button" onClick={() => setIsEditing(true)} className="px-3 py-1 rounded-lg bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 font-bold cursor-pointer">Keep editing</button>
            <button type="button" onClick={() => handleSave(isManuallyEdited ? "MANUALLY_EDITED" : "PREPARED")} className="px-3 py-1 rounded-lg bg-amber-600 text-white font-bold cursor-pointer">Save draft</button>
          </span>
        </div>
      )}

      {/* Standalone draft banner: prepared from a pasted case sheet, attached to no patient */}
      {standaloneDraft && (
        <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200 p-4 rounded-xl text-xs font-semibold no-print space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2 py-0.5 bg-amber-200 dark:bg-amber-900/60 rounded-md font-bold">Draft prepared</span>
            <span className="px-2 py-0.5 bg-amber-200 dark:bg-amber-900/60 rounded-md font-bold">Not saved to any patient record</span>
            <span className="px-2 py-0.5 bg-amber-200 dark:bg-amber-900/60 rounded-md font-bold">Review required</span>
          </div>
          <p>
            Built only from the case sheet you pasted. Verify the final diagnosis, treatment given, discharge medications, condition at discharge and follow-up before using it.
            {missingDischargeItems(currentCase.dischargeInfo).length > 0 && (
              <> Not found in the sheet: <strong>{missingDischargeItems(currentCase.dischargeInfo).join(", ")}</strong>.</>
            )}
            {" "}To save it, open the patient's case first.
          </p>
        </div>
      )}

      {/* Preview Mode Banner */}
      {previewMode && (
        <div className="bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800 text-purple-800 dark:text-purple-300 p-4 rounded-xl flex items-center justify-between gap-3 text-xs font-semibold no-print">
          <div className="flex items-center gap-2">
            <FileText className="w-5 h-5 text-purple-600 dark:text-purple-400 shrink-0" />
            <span>
              <strong>PREVIEW MODE</strong> — In-memory draft generated from current Scribe dictations. Not yet applied to the patient record.
            </span>
          </div>
          <span className="px-2.5 py-1 bg-purple-100 dark:bg-purple-900/50 text-purple-700 dark:text-purple-300 rounded-md text-[11px] font-bold shrink-0">
            Read-Only Review
          </span>
        </div>
      )}

      {/* AI Error / Simulated Warning Banner */}
      {aiError && (
        <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-200 p-4 rounded-xl flex items-center justify-between gap-2 text-xs font-semibold no-print">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0" />
            <span>{aiError}</span>
          </div>
          <button
            type="button"
            onClick={() => setAiError(null)}
            className="text-amber-600 hover:text-amber-800 dark:text-amber-400 font-bold px-2 py-0.5 rounded cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* Case Updated After Preparation Banner */}
      {currentCase.dischargeInfo?.caseUpdatedAfterPreparation && (
        <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800/80 p-4 rounded-xl flex flex-wrap items-center justify-between gap-3 text-amber-900 dark:text-amber-200 text-xs font-semibold no-print shadow-xs">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />
            <div>
              <p className="font-bold text-sm">
                Case updated after discharge summary {summaryStatus === "FINALIZED" ? "finalization" : "preparation"}
              </p>
              <p className="text-amber-700 dark:text-amber-300 text-[11px]">
                New clinical entries, medications, or investigations were added to the Case Sheet. Click below to review and merge new findings into this summary.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRefreshSummaryFromCase}
              className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-lg transition-all flex items-center gap-1.5 cursor-pointer shadow-xs"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Review Updates / Refresh Summary</span>
            </button>
          </div>
        </div>
      )}

      {/* Main Grid Layout: left inputs, right print sheet */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        
        {/* Left Hand Editor Section (5 Cols) — only while editing */}
        {showEditor && (
        <div className="lg:col-span-5 space-y-4 no-print">
          
          {/* Safety standards checks */}
          <div className="bg-rose-50/40 dark:bg-rose-950/10 border border-rose-200 dark:border-rose-900/60 rounded-xl p-4 space-y-3">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-rose-700 dark:text-rose-400 flex items-center gap-1">
              <ShieldAlert className="w-4 h-4 text-rose-500" />
              Safety Standards Compliance Audits
            </h3>
            
            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between bg-white dark:bg-slate-950 p-2 rounded-lg border border-slate-100 dark:border-slate-800">
                <div className="flex flex-col">
                  <span className="font-bold text-slate-700 dark:text-slate-200">Anti-coagulants Precaution Check</span>
                  <span className="text-[10px] text-slate-400">INR / bleeding warnings needed?</span>
                </div>
                <div className="flex gap-1 shrink-0">
                  {["Yes", "No"].map(opt => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => setWarfarinCheck(opt as any)}
                      className={`text-[10px] px-2 py-1 rounded font-bold uppercase ${
                        warfarinCheck === opt 
                          ? "bg-rose-600 text-white" 
                          : "bg-slate-100 text-slate-500 dark:bg-slate-900"
                      }`}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex items-start gap-2.5 bg-white dark:bg-slate-950 p-2.5 rounded-lg border border-slate-100 dark:border-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={readbackConfirmed}
                  onChange={(e) => setReadbackConfirmed(e.target.checked)}
                  className="mt-0.5 rounded text-rose-600 focus:ring-rose-500"
                />
                <div>
                  <span className="font-bold block text-slate-700 dark:text-slate-200">Prescription Orders Read-Back Performed</span>
                  <span className="text-[10px] text-slate-400">Prescriptions read-back and reconciled with the patient.</span>
                </div>
              </label>

              <label className="flex items-start gap-2.5 bg-white dark:bg-slate-950 p-2.5 rounded-lg border border-slate-100 dark:border-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={doseDoubleChecked}
                  onChange={(e) => setDoseDoubleChecked(e.target.checked)}
                  className="mt-0.5 rounded text-rose-600 focus:ring-rose-500"
                />
                <div>
                  <span className="font-bold block text-slate-700 dark:text-slate-200">Dosages Double Checked & Metric Standards</span>
                  <span className="text-[10px] text-slate-400">Strict dosage limits and no abbreviations used.</span>
                </div>
              </label>
            </div>
          </div>

          {/* Tab Selection Row */}
          <div className="flex bg-slate-100 dark:bg-slate-900 p-1 rounded-xl text-xs overflow-x-auto gap-1">
            <button
              onClick={() => setActiveTab("admin-vitals")}
              className={`px-2.5 py-1.5 rounded-lg font-bold whitespace-nowrap transition-all flex-1 ${
                activeTab === "admin-vitals" 
                  ? "bg-white dark:bg-slate-800 shadow-xs text-blue-600 dark:text-blue-400" 
                  : "text-slate-600 hover:bg-slate-50 dark:text-slate-400"
              }`}
            >
              Admin & Vitals
            </button>
            <button
              onClick={() => setActiveTab("clinical-hx")}
              className={`px-2.5 py-1.5 rounded-lg font-bold whitespace-nowrap transition-all flex-1 ${
                activeTab === "clinical-hx" 
                  ? "bg-white dark:bg-slate-800 shadow-xs text-blue-600 dark:text-blue-400" 
                  : "text-slate-600 hover:bg-slate-50 dark:text-slate-400"
              }`}
            >
              Clinical Hx
            </button>
            <button
              onClick={() => setActiveTab("primary-assessment")}
              className={`px-2.5 py-1.5 rounded-lg font-bold whitespace-nowrap transition-all flex-1 ${
                activeTab === "primary-assessment" 
                  ? "bg-white dark:bg-slate-800 shadow-xs text-blue-600 dark:text-blue-400" 
                  : "text-slate-600 hover:bg-slate-50 dark:text-slate-400"
              }`}
            >
              Primary
            </button>
            <button
              onClick={() => setActiveTab("secondary-assessment")}
              className={`px-2.5 py-1.5 rounded-lg font-bold whitespace-nowrap transition-all flex-1 ${
                activeTab === "secondary-assessment" 
                  ? "bg-white dark:bg-slate-800 shadow-xs text-blue-600 dark:text-blue-400" 
                  : "text-slate-600 hover:bg-slate-50 dark:text-slate-400"
              }`}
            >
              Secondary
            </button>
            <button
              onClick={() => setActiveTab("course-plans")}
              className={`px-2.5 py-1.5 rounded-lg font-bold whitespace-nowrap transition-all flex-1 ${
                activeTab === "course-plans" 
                  ? "bg-white dark:bg-slate-800 shadow-xs text-blue-600 dark:text-blue-400" 
                  : "text-slate-600 hover:bg-slate-50 dark:text-slate-400"
              }`}
            >
              Course & Rx
            </button>
          </div>

          {/* Dynamic Tab Body */}
          <div className="bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-4">
            
            {activeTab === "admin-vitals" && (
              <div className="space-y-3 text-xs">
                <h4 className="font-bold text-indigo-600 dark:text-indigo-400 border-b pb-1">Administrative & Demographics</h4>
                
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-bold text-slate-500 uppercase text-[9px]">Brought By / Informant</label>
                    <input
                      type="text"
                      value={broughtBy}
                      onChange={(e) => setBroughtBy(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-bold text-slate-500 uppercase text-[9px]">Is MLC Case?</label>
                    <select
                      value={isMlc}
                      onChange={(e) => setIsMlc(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg"
                    >
                      <option value="No">No</option>
                      <option value="Yes">Yes</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="font-bold text-slate-500 uppercase text-[9px]">MLC Record / DD Entry No.</label>
                    <input
                      type="text"
                      value={mlcNo}
                      onChange={(e) => setMlcNo(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg"
                      placeholder="e.g. DD No 45B / Police Stn"
                      disabled={isMlc === "No"}
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-slate-500 uppercase text-[9px]">Allergies & Drug Reactions</label>
                  <input
                    type="text"
                    value={allergies}
                    onChange={(e) => setAllergies(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-900 border border-rose-200 dark:border-rose-900 rounded-lg text-rose-700 dark:text-rose-400 font-bold"
                  />
                </div>

                <h4 className="font-bold text-indigo-600 dark:text-indigo-400 border-b pb-1 pt-2">Admission Arrival Vitals</h4>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                  <div className="space-y-1">
                    <label className="text-[9px] text-slate-400 font-bold uppercase">HR</label>
                    <input type="text" value={arrivalHr} onChange={(e) => setArrivalHr(e.target.value)} className="w-full p-1 bg-slate-50 border rounded font-mono" />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[9px] text-slate-400 font-bold uppercase">BP</label>
                    <input type="text" value={arrivalBp} onChange={(e) => setArrivalBp(e.target.value)} className="w-full p-1 bg-slate-50 border rounded font-mono" />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[9px] text-slate-400 font-bold uppercase">RR</label>
                    <input type="text" value={arrivalRr} onChange={(e) => setArrivalRr(e.target.value)} className="w-full p-1 bg-slate-50 border rounded font-mono" />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[9px] text-slate-400 font-bold uppercase">SpO2</label>
                    <input type="text" value={arrivalSpo2} onChange={(e) => setArrivalSpo2(e.target.value)} className="w-full p-1 bg-slate-50 border rounded font-mono" />
                  </div>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                  <div className="space-y-1">
                    <label className="text-[9px] text-slate-400 font-bold uppercase">GCS</label>
                    <input type="text" value={arrivalGcs} onChange={(e) => setArrivalGcs(e.target.value)} className="w-full p-1 bg-slate-50 border rounded font-mono" />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[9px] text-slate-400 font-bold uppercase">Pain Score</label>
                    <input type="text" value={arrivalPainScore} onChange={(e) => setArrivalPainScore(e.target.value)} className="w-full p-1 bg-slate-50 border rounded font-mono" />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[9px] text-slate-400 font-bold uppercase">GRBS</label>
                    <input type="text" value={arrivalGrbs} onChange={(e) => setArrivalGrbs(e.target.value)} className="w-full p-1 bg-slate-50 border rounded font-mono" />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[9px] text-slate-400 font-bold uppercase">Temp (°F)</label>
                    <input type="text" value={arrivalTemp} onChange={(e) => setArrivalTemp(e.target.value)} className="w-full p-1 bg-slate-50 border rounded font-mono" />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleMarkDischargeRoutine}
                  className="w-full py-2 bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/30 dark:hover:bg-emerald-900/40 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5"
                >
                  <CheckCircle className="w-3.5 h-3.5" />
                  Mark Discharge as Routine (fills stable vitals & standard follow-up)
                </button>
                <h4 className="font-bold text-indigo-600 dark:text-indigo-400 border-b pb-1 pt-2">Discharge Vitals & Status</h4>
                
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-bold text-slate-500 uppercase text-[9px]">Discharge Condition</label>
                    <select
                      value={dischargeCondition}
                      onChange={(e) => setDischargeCondition(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg font-bold"
                    >
                      <option value="">Not documented</option>
                      <option value="STABLE">STABLE</option>
                      <option value="UNSTABLE">UNSTABLE</option>
                      <option value="CRITICAL">CRITICAL</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="font-bold text-slate-500 uppercase text-[9px]">Disposition Decision</label>
                    <select
                      value={dispositionStatus}
                      onChange={(e) => {
                        if (summaryStatus !== "FINALIZED") setSummaryStatus("MANUALLY_EDITED");
                        setIsManuallyEdited(true);
                        setDispositionStatus(e.target.value);
                      }}
                      className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg font-bold"
                    >
                      <option value="">Pending / Not Documented</option>
                      <option value="Normal Discharge">Normal Discharge</option>
                      <option value="Discharge at Request">Discharge at Request</option>
                      <option value="Discharge Against Medical Advice">Discharge Against Medical Advice (DAMA)</option>
                      <option value="Referred">Referred to another hospital</option>
                      <option value="Admitted">Admitted</option>
                      <option value="Expired">Expired (Death)</option>
                      {dispositionStatus && !["", "Normal Discharge", "Discharge at Request", "Discharge Against Medical Advice", "Referred", "Admitted", "Expired"].includes(dispositionStatus) && (
                        <option value={dispositionStatus}>{dispositionStatus}</option>
                      )}
                    </select>
                  </div>
                </div>

                <DischargeOutcomeFields
                  kind={outcomeKind}
                  outcome={outcome}
                  onChange={setOutcomeField}
                  isMlc={isMlc === "Yes"}
                  required={outcomeCheck.required}
                  advised={outcomeCheck.advised}
                />

                <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                  <div className="space-y-1">
                    <label className="text-[9px] text-slate-400 font-bold uppercase">HR</label>
                    <input type="text" value={dischargeHr} onChange={(e) => setDischargeHr(e.target.value)} className="w-full p-1 bg-slate-50 border rounded font-mono" />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[9px] text-slate-400 font-bold uppercase">BP</label>
                    <input type="text" value={dischargeBp} onChange={(e) => setDischargeBp(e.target.value)} className="w-full p-1 bg-slate-50 border rounded font-mono" />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[9px] text-slate-400 font-bold uppercase">RR</label>
                    <input type="text" value={dischargeRr} onChange={(e) => setDischargeRr(e.target.value)} className="w-full p-1 bg-slate-50 border rounded font-mono" />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[9px] text-slate-400 font-bold uppercase">SpO2</label>
                    <input type="text" value={dischargeSpo2} onChange={(e) => setDischargeSpo2(e.target.value)} className="w-full p-1 bg-slate-50 border rounded font-mono" />
                  </div>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                  <div className="space-y-1">
                    <label className="text-[9px] text-slate-400 font-bold uppercase">GCS</label>
                    <input type="text" value={dischargeGcs} onChange={(e) => setDischargeGcs(e.target.value)} className="w-full p-1 bg-slate-50 border rounded font-mono" />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[9px] text-slate-400 font-bold uppercase">Pain Score</label>
                    <input type="text" value={dischargePainScore} onChange={(e) => setDischargePainScore(e.target.value)} className="w-full p-1 bg-slate-50 border rounded font-mono" />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[9px] text-slate-400 font-bold uppercase">GRBS</label>
                    <input type="text" value={dischargeGrbs} onChange={(e) => setDischargeGrbs(e.target.value)} className="w-full p-1 bg-slate-50 border rounded font-mono" />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[9px] text-slate-400 font-bold uppercase">Temp (°F)</label>
                    <input type="text" value={dischargeTemp} onChange={(e) => setDischargeTemp(e.target.value)} className="w-full p-1 bg-slate-50 border rounded font-mono" />
                  </div>
                </div>
              </div>
            )}

            {activeTab === "clinical-hx" && (
              <div className="space-y-3 text-xs">
                <h4 className="font-bold text-indigo-600 dark:text-indigo-400 border-b pb-1">Presenting Complaints & History</h4>
                
                <div className="space-y-1">
                  <div className="flex justify-between items-center">
                    <label className="font-bold text-slate-500 uppercase text-[9px]">Presenting Complaints</label>
                    <VoiceRecorder renderMode="compact-button" onTranscript={(txt) => setPresentingComplaints(prev => prev ? `${prev} ${txt}` : txt)} />
                  </div>
                  <textarea
                    rows={2}
                    value={presentingComplaints}
                    onChange={(e) => setPresentingComplaints(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between items-center">
                    <label className="font-bold text-slate-500 uppercase text-[9px]">History of Present Illness (HPI)</label>
                    <VoiceRecorder renderMode="compact-button" onTranscript={(txt) => setHistoryOfPresentIllness(prev => prev ? `${prev} ${txt}` : txt)} />
                  </div>
                  <textarea
                    rows={3}
                    value={historyOfPresentIllness}
                    onChange={(e) => setHistoryOfPresentIllness(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between items-center">
                    <label className="font-bold text-slate-500 uppercase text-[9px]">Past Medical / Surgical History</label>
                    <VoiceRecorder renderMode="compact-button" onTranscript={(txt) => setPastMedicalHistory(prev => prev ? `${prev} ${txt}` : txt)} />
                  </div>
                  <textarea
                    rows={2}
                    value={pastMedicalHistory}
                    onChange={(e) => setPastMedicalHistory(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg"
                  />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-bold text-slate-500 uppercase text-[9px]">Family / Gynae History</label>
                    <input
                      type="text"
                      value={familyGynaeHistory}
                      onChange={(e) => setFamilyGynaeHistory(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg"
                    />
                  </div>
                  {(isLmpApplicable(currentCase.patient) || lmp) && (
                  <div className="space-y-1">
                    <label className="font-bold text-slate-500 uppercase text-[9px]">Last Menstrual Period (LMP)</label>
                    <input
                      type="text"
                      value={lmp}
                      onChange={(e) => setLmp(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg"
                    />
                  </div>
                  )}
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between items-center">
                    <label className="font-bold text-slate-500 uppercase text-[9px]">General / Systemic Examination Narrative</label>
                    <VoiceRecorder renderMode="compact-button" onTranscript={(txt) => setGeneralExamination(prev => prev ? `${prev} ${txt}` : txt)} />
                  </div>
                  <textarea
                    rows={3}
                    value={generalExamination}
                    onChange={(e) => setGeneralExamination(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg"
                  />
                </div>
              </div>
            )}

            {activeTab === "primary-assessment" && (
              <div className="space-y-3 text-xs">
                <h4 className="font-bold text-indigo-600 dark:text-indigo-400 border-b pb-1">Primary Assessment (Arrival Stabilization)</h4>
                
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 bg-slate-50 dark:bg-slate-900 p-2.5 rounded-lg border">
                  <div className="space-y-1">
                    <label className="font-bold text-slate-500 uppercase text-[9px]">Airway Status</label>
                    <input
                      type="text"
                      value={primaryAirway}
                      onChange={(e) => setPrimaryAirway(e.target.value)}
                      className="w-full p-1 bg-white border rounded font-semibold"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="font-bold text-slate-500 uppercase text-[9px]">Airway Intervention</label>
                    <input
                      type="text"
                      value={primaryAirwayIntervention}
                      onChange={(e) => setPrimaryAirwayIntervention(e.target.value)}
                      className="w-full p-1 bg-white border rounded"
                    />
                  </div>
                </div>

                <div className="bg-slate-50 dark:bg-slate-900 p-2.5 rounded-lg border space-y-2">
                  <span className="font-extrabold text-[9px] text-slate-500 uppercase block">Breathing Assessment</span>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <label className="text-[8px] font-bold text-slate-400 uppercase">Rate/Pattern</label>
                      <input type="text" value={primaryBreathing} onChange={(e) => setPrimaryBreathing(e.target.value)} className="w-full p-1 bg-white border rounded" />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[8px] font-bold text-slate-400 uppercase">Work of Breathing</label>
                      <input type="text" value={primaryBreathingWork} onChange={(e) => setPrimaryBreathingWork(e.target.value)} className="w-full p-1 bg-white border rounded" />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[8px] font-bold text-slate-400 uppercase">Air Entry</label>
                      <input type="text" value={primaryBreathingAirEntry} onChange={(e) => setPrimaryBreathingAirEntry(e.target.value)} className="w-full p-1 bg-white border rounded" />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[8px] font-bold text-slate-400 uppercase">CCT (Chest Compression)</label>
                      <input type="text" value={primaryBreathingCct} onChange={(e) => setPrimaryBreathingCct(e.target.value)} className="w-full p-1 bg-white border rounded" />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[8px] font-bold text-slate-400 uppercase">Subcutaneous Emphysema</label>
                      <input type="text" value={primaryBreathingSubcut} onChange={(e) => setPrimaryBreathingSubcut(e.target.value)} className="w-full p-1 bg-white border rounded" />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[8px] font-bold text-slate-400 uppercase">EFAST (Lungs)</label>
                      <input type="text" value={primaryBreathingEfast} onChange={(e) => setPrimaryBreathingEfast(e.target.value)} className="w-full p-1 bg-white border rounded" />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[8px] font-bold text-slate-400 uppercase">Breathing Intervention</label>
                    <input type="text" value={primaryBreathingIntervention} onChange={(e) => setPrimaryBreathingIntervention(e.target.value)} className="w-full p-1 bg-white border rounded" />
                  </div>
                </div>

                <div className="bg-slate-50 dark:bg-slate-900 p-2.5 rounded-lg border space-y-2">
                  <span className="font-extrabold text-[9px] text-slate-500 uppercase block">Circulation Assessment</span>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <label className="text-[8px] font-bold text-slate-400 uppercase">Circulation findings</label>
                      <input type="text" value={primaryCirculation} onChange={(e) => setPrimaryCirculation(e.target.value)} className="w-full p-1 bg-white border rounded" />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[8px] font-bold text-slate-400 uppercase">Capillary Refill (CRT)</label>
                      <input type="text" value={primaryCirculationCrt} onChange={(e) => setPrimaryCirculationCrt(e.target.value)} className="w-full p-1 bg-white border rounded" />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[8px] font-bold text-slate-400 uppercase">Distended Neck Veins</label>
                      <input type="text" value={primaryCirculationDnv} onChange={(e) => setPrimaryCirculationDnv(e.target.value)} className="w-full p-1 bg-white border rounded" />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[8px] font-bold text-slate-400 uppercase">PCT / Skin perfusion</label>
                      <input type="text" value={primaryCirculationPct} onChange={(e) => setPrimaryCirculationPct(e.target.value)} className="w-full p-1 bg-white border rounded" />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[8px] font-bold text-slate-400 uppercase">Long bone Deformity</label>
                      <input type="text" value={primaryCirculationDeformity} onChange={(e) => setPrimaryCirculationDeformity(e.target.value)} className="w-full p-1 bg-white border rounded" />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[8px] font-bold text-slate-400 uppercase">FAST (Abdomen)</label>
                      <input type="text" value={primaryCirculationFast} onChange={(e) => setPrimaryCirculationFast(e.target.value)} className="w-full p-1 bg-white border rounded" />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[8px] font-bold text-slate-400 uppercase">Circulation Interventions</label>
                      <input type="text" value={primaryCirculationInterventions} onChange={(e) => setPrimaryCirculationInterventions(e.target.value)} className="w-full p-1 bg-white border rounded" />
                    </div>
                  </div>
                </div>

                <div className="bg-slate-50 dark:bg-slate-900 p-2.5 rounded-lg border grid grid-cols-1 md:grid-cols-3 gap-2">
                  <div className="space-y-1">
                    <label className="text-[8px] font-bold text-slate-400 uppercase">Disability GCS</label>
                    <input type="text" value={primaryDisabilityAvpuGcs} onChange={(e) => setPrimaryDisabilityAvpuGcs(e.target.value)} className="w-full p-1 bg-white border rounded" />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[8px] font-bold text-slate-400 uppercase">Pupils Response</label>
                    <input type="text" value={primaryDisabilityPupils} onChange={(e) => setPrimaryDisabilityPupils(e.target.value)} className="w-full p-1 bg-white border rounded" />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[8px] font-bold text-slate-400 uppercase">Exposure GRBS</label>
                    <input type="text" value={primaryDisabilityGrbs} onChange={(e) => setPrimaryDisabilityGrbs(e.target.value)} className="w-full p-1 bg-white border rounded" />
                  </div>
                </div>

                <div className="bg-slate-50 dark:bg-slate-900 p-2.5 rounded-lg border grid grid-cols-1 md:grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-[8px] font-bold text-slate-400 uppercase">Exposure Temp (°F)</label>
                    <input type="text" value={primaryExposureTemp} onChange={(e) => setPrimaryExposureTemp(e.target.value)} className="w-full p-1 bg-white border rounded" />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[8px] font-bold text-slate-400 uppercase">Trauma Logroll</label>
                    <input type="text" value={primaryExposureTrauma} onChange={(e) => setPrimaryExposureTrauma(e.target.value)} className="w-full p-1 bg-white border rounded" />
                  </div>
                </div>
              </div>
            )}

            {activeTab === "secondary-assessment" && (
              <div className="space-y-3 text-xs">
                <h4 className="font-bold text-indigo-600 dark:text-indigo-400 border-b pb-1">Secondary Systemic Assessment</h4>
                
                <div className="space-y-1">
                  <label className="font-bold text-slate-500 uppercase text-[9px]">P/I/C/C/L/E (Pallor, Icterus, Cyanosis, Clubbing, Lymph, Edema)</label>
                  <input
                    type="text"
                    value={secondaryPicle}
                    onChange={(e) => setSecondaryPicle(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg"
                  />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-bold text-slate-500 uppercase text-[9px]">Respiratory (CHEST)</label>
                    <input
                      type="text"
                      value={secondaryChest}
                      onChange={(e) => setSecondaryChest(e.target.value)}
                      className="w-full p-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="font-bold text-slate-500 uppercase text-[9px]">Cardiovascular (CVS)</label>
                    <input
                      type="text"
                      value={secondaryCvs}
                      onChange={(e) => setSecondaryCvs(e.target.value)}
                      className="w-full p-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-bold text-slate-500 uppercase text-[9px]">Gastrointestinal (P/A)</label>
                    <input
                      type="text"
                      value={secondaryPa}
                      onChange={(e) => setSecondaryPa(e.target.value)}
                      className="w-full p-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="font-bold text-slate-500 uppercase text-[9px]">Neurology (CNS)</label>
                    <input
                      type="text"
                      value={secondaryCns}
                      onChange={(e) => setSecondaryCns(e.target.value)}
                      className="w-full p-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg text-xs"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-slate-500 uppercase text-[9px]">Musculoskeletal / Extremities</label>
                  <input
                    type="text"
                    value={secondaryExtremities}
                    onChange={(e) => setSecondaryExtremities(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg"
                  />
                </div>
              </div>
            )}

            {activeTab === "course-plans" && (
              <div className="space-y-3 text-xs">
                <div className="flex items-center justify-between border-b pb-1">
                  <h4 className="font-bold text-indigo-600 dark:text-indigo-400">Course, Prescriptions & Follow-up</h4>
                  <button
                    type="button"
                    disabled={aiLoading}
                    onClick={() => handleAiDraft(false)}
                    className="px-2 py-0.5 bg-purple-50 hover:bg-purple-100 disabled:bg-slate-100 text-purple-700 text-[10px] font-extrabold rounded border border-purple-200 transition-all flex items-center gap-1 dark:bg-purple-950/20 dark:text-purple-300 dark:border-purple-900"
                  >
                    {aiLoading ? (
                      <RefreshCw className="w-2.5 h-2.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-2.5 h-2.5 text-amber-500 animate-pulse" />
                    )}
                    ErMate Auto-Draft
                  </button>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <label className="font-bold text-slate-500 uppercase text-[9px]">Clinical Course in Hospital</label>
                    <span className="flex items-center gap-2">
                      {courseBeforeRebuild !== null && (
                        <button type="button" onClick={() => { const prev = courseBeforeRebuild; setCourseBeforeRebuild(null); courseTextRef.current = prev; setCourseInHospital(prev); }} className="text-[10px] font-bold text-slate-500 hover:text-slate-700 cursor-pointer">Undo</button>
                      )}
                      <button
                        type="button"
                        id="discharge-rebuild-course"
                        title="Write the course again from the case in the ErMate format (replaces the text below)"
                        onClick={() => {
                          setCourseBeforeRebuild(courseInHospital);
                          courseTextRef.current = autoCourseSnapshot;
                          lastAutoCourseRef.current = autoCourseSnapshot;
                          setCourseInHospital(autoCourseSnapshot);
                          setIsManuallyEdited(true);
                          if (summaryStatus !== "FINALIZED") setSummaryStatus("MANUALLY_EDITED");
                        }}
                        className="text-[10px] font-bold px-2 py-1 rounded-md border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 cursor-pointer"
                      >
                        Rebuild course
                      </button>
                    </span>
                  </div>
                  <textarea
                    rows={3}
                    value={courseInHospital}
                    onChange={(e) => {
                      courseTextRef.current = e.target.value;
                      setCourseInHospital(e.target.value);
                      setIsManuallyEdited(true);
                      if (summaryStatus !== "FINALIZED") setSummaryStatus("MANUALLY_EDITED");
                    }}
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg font-mono text-[11px]"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-slate-500 uppercase text-[9px]">Diagnostic investigations done & results</label>
                  <textarea
                    rows={3}
                    value={investigationsResults}
                    onChange={(e) => {
                      setInvestigationsResults(e.target.value);
                      setIsManuallyEdited(true);
                      if (summaryStatus !== "FINALIZED") setSummaryStatus("MANUALLY_EDITED");
                    }}
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg font-mono text-[11px]"
                  />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-bold text-slate-500 uppercase text-[9px]">Discharge Diagnosis</label>
                    <input
                      type="text"
                      value={primaryDiagnosis}
                      onChange={(e) => {
                        setPrimaryDiagnosis(e.target.value);
                        setIsManuallyEdited(true);
                        if (summaryStatus !== "FINALIZED") setSummaryStatus("MANUALLY_EDITED");
                      }}
                      className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg font-bold text-blue-600 dark:text-blue-400"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="font-bold text-slate-500 uppercase text-[9px]">Secondary Diagnoses / Comorbidities</label>
                    <input
                      type="text"
                      value={secondaryDiagnosis}
                      onChange={(e) => {
                        setSecondaryDiagnosis(e.target.value);
                        setIsManuallyEdited(true);
                        if (summaryStatus !== "FINALIZED") setSummaryStatus("MANUALLY_EDITED");
                      }}
                      className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg"
                      placeholder="Hypertension, DM2, etc."
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-slate-500 uppercase text-[9px]">Discharge Prescriptions (Outpatient Medications)</label>
                  <textarea
                    rows={4}
                    value={dischargeMedications}
                    onChange={(e) => {
                      setDischargeMedications(e.target.value);
                      setIsManuallyEdited(true);
                      if (summaryStatus !== "FINALIZED") setSummaryStatus("MANUALLY_EDITED");
                    }}
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-900 border border-emerald-200 rounded-lg font-mono font-bold text-emerald-700 dark:text-emerald-400"
                    placeholder="1. Tab. Drug Name 10mg OD x 5 days"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-slate-500 uppercase text-[9px]">Follow-Up advice & emergency criteria</label>
                  <textarea
                    rows={2}
                    value={followUpPlan}
                    onChange={(e) => setFollowUpPlan(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg leading-relaxed text-slate-800 dark:text-slate-200"
                  />
                </div>
                
                <div className="space-y-1">
                  <label className="font-bold text-slate-500 uppercase text-[9px]">General Instructions / Safe-Return Warnings</label>
                  <textarea
                    rows={2}
                    value={patientInstructions}
                    onChange={(e) => setPatientInstructions(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-900 border rounded-lg leading-relaxed text-slate-800 dark:text-slate-200"
                  />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-bold text-slate-500 uppercase text-[9px]">Duty ER Resident</label>
                    <input
                      type="text"
                      value={emResidentName}
                      onChange={(e) => setEmResidentName(e.target.value)}
                      className="w-full p-1.5 bg-slate-50 border rounded-lg"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="font-bold text-slate-500 uppercase text-[9px]">Attending ER Consultant</label>
                    <input
                      type="text"
                      value={emConsultantName}
                      onChange={(e) => setEmConsultantName(e.target.value)}
                      className="w-full p-1.5 bg-slate-50 border rounded-lg font-medium"
                    />
                  </div>
                </div>
              </div>
            )}

          </div>

        </div>
        )}

        {/* Live Printable Paper Preview Sheet (7 Cols) */}
        <div className={`${showEditor ? "lg:col-span-7" : "lg:col-span-12 max-w-4xl mx-auto w-full"} bg-white text-slate-900 border border-slate-300 rounded-2xl shadow-lg overflow-hidden print:overflow-visible h-[calc(100dvh-130px)] print:h-auto flex flex-col print:border-0 print:shadow-none print:rounded-none print:col-span-12 print:w-full print:p-0 print:m-0`}>
          
          {/* Top Banner (No Print) */}
          <div className="bg-slate-100 dark:bg-slate-900 border-b p-3 px-4 flex items-center justify-between text-xs text-slate-600 dark:text-slate-400 no-print">
            <span className="font-extrabold flex items-center gap-1.5 text-indigo-600 dark:text-indigo-400">
              <Printer className="w-4 h-4" /> {showEditor ? "LIVE PRINTABLE SHIELDED PREVIEW" : "DISCHARGE SUMMARY"}
            </span>
            <span className="font-mono text-[10px]">A4 Clinical Card Formats</span>
          </div>

          {/* Actual Printable Page Wrapper */}
          <div className={`flex-1 overflow-y-auto p-8 md:p-10 font-sans leading-relaxed text-[12px] text-slate-900 bg-white space-y-4 select-text max-w-full print:p-0 print:m-0 print:w-full print:max-w-full print:text-[12px] whitespace-pre-wrap${inlineOn ? " ie-on" : ""}`} id="print-sheet-content">
            <div className="flex items-center justify-between border-b pb-3 mb-3">
              <div className="flex items-center gap-3">
                <img src="/icon-192.png" alt="ErMate" className="w-10 h-10 object-contain rounded-lg shrink-0" />
                <div>
                  <div className="font-bold text-[13px]">{displayHospitalName}</div>
                  <div className="text-[11px] text-slate-600">{displayHospitalAddress}</div>
                  <div className="font-bold text-[14px]">Discharge Summary</div>
                </div>
              </div>
            </div>

  <div><span className="font-bold">PATIENT NAME:</span> {IDENTITY_BLANK_LINE}</div>
  <div><span className="font-bold">AGE / GENDER:</span> {formatAgeLong(currentCase.patient.age, currentCase.patient.ageMonths)} / {currentCase.patient.gender || "Not documented"}</div>
  <div><span className="font-bold">UHID / CR NUMBER:</span> {IDENTITY_BLANK_LINE}</div>

  {inlineOn ? (
    <div className="mt-4"><span className="font-bold">MLC:</span> <DF k="isMlc" v={isMlc} hint="Yes / No" /> , MLC No- <DF k="mlcNo" v={mlcNo} /></div>
  ) : (
    <div className="mt-4"><span className="font-bold">MLC:</span> {isMlc === "Yes" ? `Yes (${mlcNo || "Not documented"})` : "No"}</div>
  )}

  <div><span className="font-bold">Allergy :</span> <DF k="allergies" v={allergies} /></div>

  <div className="ds-h font-bold mt-5 text-[13.5px] print:text-[13px] text-black">Vitals at the time of arrival:</div>
  <div>HR- <DV k="arrivalHr" v={arrivalHr} kind="hr" /></div>
  <div>BP- <DV k="arrivalBp" v={arrivalBp} kind="bp" /></div>
  <div>RR- <DV k="arrivalRr" v={arrivalRr} kind="rr" /></div>
  <div>SpO2- <DV k="arrivalSpo2" v={arrivalSpo2} kind="spo2" /></div>
  <div>GCS- <DV k="arrivalGcs" v={arrivalGcs} kind="gcs" /></div>
  <div>Pain Score- <DV k="arrivalPainScore" v={arrivalPainScore} kind="pain" /></div>
  <div>GRBS- <DV k="arrivalGrbs" v={arrivalGrbs} kind="grbs" /></div>
  <div>Temp- <DV k="arrivalTemp" v={arrivalTemp} kind="temp" /></div>

  <div className="ds-h font-bold mt-5 text-[13.5px] print:text-[13px] text-black">Presenting Complaints:</div>
  <div><DB k="presentingComplaints" v={presentingComplaints} /></div>

  <div className="ds-h font-bold mt-5 text-[13.5px] print:text-[13px] text-black">History of Present Illness:</div>
  <div><DB k="historyOfPresentIllness" v={historyOfPresentIllness} /></div>

  <div className="ds-h font-bold mt-5 text-[13.5px] print:text-[13px] text-black">Past Medical/Surgical Histories:</div>
  <div><DB k="pastMedicalHistory" v={pastMedicalHistory} /></div>

  <div className="mt-2"><span className="font-bold">Family / Gynae History :</span> <DF k="familyGynaeHistory" v={familyGynaeHistory} /></div>
  {(lmp || inlineOn || isLmpApplicable(currentCase.patient)) && (
    <div><span className="font-bold">LMP :</span> <DF k="lmp" v={lmp} /></div>
  )}

  {isPediatricCase && (currentCase.pediatricDetails || inlineOn) && (
      <div className="mt-2 text-slate-600">
        <div className="font-bold">Pediatric Notes (supplemental):</div>
        <div>Weight: {inlineOn ? <><DF k="pedWeight" v={pedWeight} /> kg</> : pedWeight ? `${pedWeight} kg` : "Not recorded"}</div>
        <div>Work of Breathing: {inlineOn ? <DF k="pedWorkOfBreathing" v={pedWorkOfBreathing} /> : pedWorkOfBreathing || "Not recorded"}</div>
        <div>Circulation: {inlineOn ? <DF k="pedCirculation" v={pedCirculation} /> : pedCirculation || "Not recorded"}</div>
        <div>Immunization Status: {inlineOn ? <DF k="pedImmunization" v={pedImmunization} /> : pedImmunization || "Not recorded"}</div>
      </div>
  )}

  <div className="ds-h font-bold mt-5 text-[13.5px] print:text-[13px] text-black">General Examination / Systemic examination:</div>
  <div><DB k="generalExamination" v={generalExamination} /></div>

  <div className="ds-h font-bold mt-5 text-[13.5px] print:text-[13px] text-black">Primary Assessment:</div>
  <div><span className="font-bold">Airway &rarr;</span> <DF k="primaryAirway" v={primaryAirway} /> ,Intervention- <DF k="primaryAirwayIntervention" v={primaryAirwayIntervention} /></div>
  <div><span className="font-bold">Breathing &rarr;</span> {(primaryBreathing || inlineOn) ? <>Findings- <DF k="primaryBreathing" v={primaryBreathing} hint="Add findings" /> ,</> : null}Work of breathing- <DF k="primaryBreathingWork" v={primaryBreathingWork} /> ,Air entry- <DF k="primaryBreathingAirEntry" v={primaryBreathingAirEntry} /> ,CCT- <DF k="primaryBreathingCct" v={primaryBreathingCct} /> ,Subcutaneous emphysema- <DF k="primaryBreathingSubcut" v={primaryBreathingSubcut} /> ,EFAST- <DF k="primaryBreathingEfast" v={primaryBreathingEfast} /> ,Intervention- <DF k="primaryBreathingIntervention" v={primaryBreathingIntervention} />.</div>
  <div><span className="font-bold">Circulation &rarr;</span> {(primaryCirculation || inlineOn) ? <>Findings- <DF k="primaryCirculation" v={primaryCirculation} hint="Add findings" /> ,</> : null}CRT- <DF k="primaryCirculationCrt" v={primaryCirculationCrt} /> , Distended Neck Veins- <DF k="primaryCirculationDnv" v={primaryCirculationDnv} /> , PCT- <DF k="primaryCirculationPct" v={primaryCirculationPct} /> ,Long bone deformity- <DF k="primaryCirculationDeformity" v={primaryCirculationDeformity} /> ,FAST- <DF k="primaryCirculationFast" v={primaryCirculationFast} /> ,Interventions- <DF k="primaryCirculationInterventions" v={primaryCirculationInterventions} />.</div>
  <div><span className="font-bold">Disability &rarr;</span> AVPU/GCS- <DF k="primaryDisabilityAvpuGcs" v={primaryDisabilityAvpuGcs} /> ,Pupils- <DF k="primaryDisabilityPupils" v={primaryDisabilityPupils} /> ,GRBS- <DV k="primaryDisabilityGrbs" v={primaryDisabilityGrbs} kind="grbs" /></div>
  <div><span className="font-bold">Exposure &rarr;</span> Temp- <DV k="primaryExposureTemp" v={primaryExposureTemp} kind="temp" /> | Trauma-Logroll- <DF k="primaryExposureTrauma" v={primaryExposureTrauma} /></div>

  <div className="ds-h font-bold mt-5 text-[13.5px] print:text-[13px] text-black">Secondary Assesment:</div>
  <div>Pallor Icterus Cyanosis Clubbing Lymphadenopathy Edema- <DF k="secondaryPicle" v={secondaryPicle} /></div>
  <div><span className="font-bold">CHEST-</span> <DF k="secondaryChest" v={secondaryChest} /></div>
  <div><span className="font-bold">CVS-</span> <DF k="secondaryCvs" v={secondaryCvs} /></div>
  <div><span className="font-bold">P/A-</span> <DF k="secondaryPa" v={secondaryPa} /></div>
  <div><span className="font-bold">CNS-</span> <DF k="secondaryCns" v={secondaryCns} /></div>
  <div><span className="font-bold">EXTREMITIES-</span> <DF k="secondaryExtremities" v={secondaryExtremities} /></div>

  <div className="ds-h font-bold mt-5 text-[13.5px] print:text-[13px] text-black">Course in Hospital with Medications and Procedure:</div>
  <div><DB k="courseInHospital" v={courseInHospital} /></div>

  <div className="ds-h font-bold mt-5 text-[13.5px] print:text-[13px] text-black">Investigations:</div>
  <div><DB k="investigationsResults" v={investigationsResults} /></div>

  <div className="ds-h font-bold mt-5 text-[13.5px] print:text-[13px] text-black">Diagnosis at the time of discharge:</div>
  <div><DF k="primaryDiagnosis" v={primaryDiagnosis} hint="Primary diagnosis" /></div>
  {(secondaryDiagnosis || inlineOn) && <div><DF k="secondaryDiagnosis" v={secondaryDiagnosis} hint="Add secondary diagnosis" /></div>}

  <div className="ds-h font-bold mt-5 text-[13.5px] print:text-[13px] text-black">Discharge Medications:</div>
  <div><DB k="dischargeMedications" v={dischargeMedications} /></div>

  <div className="ds-h font-bold mt-5 text-[13.5px] print:text-[13px] text-black">Disposition:</div>
  {inlineOn ? (
    <div><DF k="dispositionStatus" v={dispositionStatus === "Pending / Not Documented" ? "" : dispositionStatus} hint="Normal Discharge / Discharge at Request / Discharge Against Medical Advice / Referred / Admitted / Expired" /></div>
  ) : (!dispositionStatus || dispositionStatus === "Pending / Not Documented") ? (
    <div className="text-slate-500 italic">Pending / Not Documented</div>
  ) : (
    <>
      <div>[{dispositionStatus === "Normal Discharge" ? "x" : " "}] Normal Discharge</div>
      <div>[{dispositionStatus === "Discharge at Request" ? "x" : " "}] Discharge at Request</div>
      <div>[{dispositionStatus === "Discharge Against Medical Advice" ? "x" : " "}] Discharge Against Medical Advice</div>
      <div>[{dispositionStatus === "Referred" ? "x" : " "}] Referred</div>
      <div>[{dispositionStatus === "Admitted" ? "x" : " "}] Admitted</div>
      <div>[{dispositionStatus === "Expired" ? "x" : " "}] Expired</div>
      {!["Normal Discharge", "Discharge at Request", "Discharge Against Medical Advice", "Referred", "Admitted", "Expired"].includes(dispositionStatus) && (
        <div>[x] {dispositionStatus}</div>
      )}
    </>
  )}

  <div className="ds-h font-bold mt-5 text-[13.5px] print:text-[13px] text-black">Condition at time of discharge:(STABLE/UNSTABLE)</div>
  <div><DF k="dischargeCondition" v={dischargeCondition} /></div>

  <div className="ds-h font-bold mt-5 text-[13.5px] print:text-[13px] text-black">Vitals at the time of Discharge:</div>
  <div>HR- <DV k="dischargeHr" v={dischargeHr} kind="hr" /></div>
  <div>BP- <DV k="dischargeBp" v={dischargeBp} kind="bp" /></div>
  <div>RR- <DV k="dischargeRr" v={dischargeRr} kind="rr" /></div>
  <div>SpO2- <DV k="dischargeSpo2" v={dischargeSpo2} kind="spo2" /></div>
  <div>GCS- <DV k="dischargeGcs" v={dischargeGcs} kind="gcs" /></div>
  <div>Pain Score- <DV k="dischargePainScore" v={dischargePainScore} kind="pain" /></div>
  <div>GRBS- <DV k="dischargeGrbs" v={dischargeGrbs} kind="grbs" /></div>
  <div>Temp- <DV k="dischargeTemp" v={dischargeTemp} kind="temp" /></div>

  <div className="ds-h font-bold mt-5 text-[13.5px] print:text-[13px] text-black">Follow-Up Advice:</div>
  <div><DB k="followUpPlan" v={followUpPlan} /></div>

  <div className="mt-8 flex gap-8">
    <div><span className="font-bold">ED Resident:</span> <DF k="emResidentName" v={emResidentName} /></div>
    <div><span className="font-bold">ED Consultant:</span> <DF k="emConsultantName" v={emConsultantName} /></div>
  </div>

  <div className="flex gap-8 mt-2">
    <div><span className="font-bold">Sign and Time:</span> ___________________</div>
    <div><span className="font-bold">Sign and Time:</span> ___________________</div>
  </div>

  <div className="mt-2"><span className="font-bold">Date:</span> {inlineOn ? <DF k="dischargeDateTime" v={dischargeDateTime} /> : dischargeDateTime}</div>

    <div className="ds-h mt-8 font-bold text-[13.5px] print:text-[13px] text-black">Hospital Address and Contact Information:</div>
  <div>{displayHospitalName}</div>
  <div>{displayHospitalAddress}</div>
  <div>{profile?.hospitalPhone ? `Phone: ${profile.hospitalPhone}` : "Hospital contact number not set in profile"}</div>

    <div className="mt-8 text-[11px] leading-snug">{STATUTORY_FOOTER}</div>

</div>

          {/* Bottom Advice Area (No Print) — editor only */}
          {showEditor && (
          <div className="bg-slate-50 dark:bg-slate-900 p-4 border-t text-xs text-slate-500 leading-relaxed flex items-start gap-1.5 no-print">
            <AlertCircle className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold text-slate-700 dark:text-slate-300">Clinician Advice:</span> Use the tabs in the left-hand panel to compile the clinical variables. The live preview automatically formats for printing. Click <strong>Print Case Card</strong> or press <strong>Cmd/Ctrl + P</strong> to launch the printer driver.
            </div>
          </div>
          )}

        </div>

      </div>

      {/* Bound Chat Modal */}
      <BoundChatModal
        context={{
          type: 'discharge',
          id: currentCase.id,
          data: {
            patient: currentCase.patient,
            primaryDiagnosis,
            secondaryDiagnosis,
            dischargeMedications,
            followUpPlan,
            courseInHospital,
            investigationsResults,
            dischargeCondition,
            dispositionStatus
          },
          canEdit: true,
          onRecordUpdated: (updatedFields) => {
            if (updatedFields.primaryDiagnosis) setPrimaryDiagnosis(updatedFields.primaryDiagnosis);
            if (updatedFields.dischargeMedications) setDischargeMedications(updatedFields.dischargeMedications);
            if (updatedFields.followUpPlan) setFollowUpPlan(updatedFields.followUpPlan);
            if (updatedFields.courseInHospital) setCourseInHospital(updatedFields.courseInHospital);
          }
        }}
        isOpen={isDiscussModalOpen}
        onClose={() => setIsDiscussModalOpen(false)}
      />
      <ConfirmModal
        isOpen={showDeleteConfirm}
        title="Delete Case"
        message={
          <>
            Are you sure you want to delete the case for <strong className="text-slate-900 dark:text-white">{currentCase.patient.name}</strong>? This action cannot be undone.
          </>
        }
        confirmText="Delete Case"
        onConfirm={() => {
          onDeleteCase(currentCase.id);
          setShowDeleteConfirm(false);
          onBack();
        }}
        onCancel={() => setShowDeleteConfirm(false)}
      />
    </div>
    </InlineEditCtx.Provider>
  );
}