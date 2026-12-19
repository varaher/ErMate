// FILE: src/App.tsx   (REPLACE WHOLE FILE — copy everything)
// FILE: src/App.tsx   (REPLACE WHOLE FILE — copy everything)
// FILE: src/App.tsx   (REPLACE WHOLE FILE — copy everything)
import { displayTimeForUpdate } from "./mate/clinicianUpdateStamp";
import { resolveWorkspaceForUser } from "./utils/workspaceResolver";
import { resolveDraftHpi } from "./utils/historyFields";
import { withCaseSummaryHpi } from "./utils/caseSummaryHpi";
import { syncCaseToLogbookDirect } from "./utils/logbookSync";
import React, { useState, useEffect, useRef, useCallback, Suspense } from "react";
import { 
  Activity, Sparkles, BookOpen, User, Clock, ShieldAlert, 
  Settings, HelpCircle, FileWarning,  Trophy, ClipboardList, Zap, Moon, Sun, Users,
  Search, X, TrendingUp, Bell, BellRing, Trash2, Check, Mic, ShieldCheck, RefreshCw,
  Download, Smartphone, Building2, UserCheck, CheckCircle2, Terminal, MessageSquare,
   MoreHorizontal, Wrench, Award, AlertCircle, HeartPulse, Stethoscope
} from "lucide-react";

import { 
  ClinicalCase, UserProfile, PatientDemographics, PatientVitals, 
  DischargeInfo, TriageCategory, ArrivalMode, HandoverRecord, TeamMember, QuickPastePatient, HandoverPatient,
  VitalsRecord, PrimarySurvey, getInitialPrimarySurvey, isPendingApprovalStatus, isActiveMembershipStatus
} from "./types";
import { isCaseEligibleFor24hArchive, filterActiveNonArchivedCases, isCaseArchived, isCaseOperationallyActive } from "./utils/caseLifecycle";
import {
  caseQueryPlan, filterAuthorizedCases, mergeCaseParts, EMPTY_SYNC_STATUS, syncLevel,
  type CaseAccessContext, type CaseQueryKey, type CaseQuerySpec, type CaseSyncStatus,
} from "./utils/caseRetrieval";
import { archiveIfStillEligible, planRestore } from "./utils/caseArchive";
import { saveHandoverPatient } from "./utils/handoverUtils";
import { clearHandoverLocalCache, enforceHandoverCacheOwner } from "./utils/handoverLocalCache";
import { triggerPrintWithTip } from "./utils/printWithTip";
import { getNormalizedRole } from "./utils/roleUtils";
import { isClinicalProfileComplete, hasHospitalLocation, canPersistClinicalData } from "./utils/profileCompleteness";
import { newObservationMeta } from "./utils/observationId"; // ← NEW
import { useMateEvents } from "./hooks/useMateEvents"; // ← NEW
import { diffForWrite } from "./utils/changedFields";
import { checkCaseRevisionFreshness } from "./mate/mateWriteTargetGate";
import OnboardingProfileView from "./components/OnboardingProfileView";
import { authenticatedFetch } from "./services/authenticatedFetch";

import DashboardView from "./components/DashboardView";
const CasesListView = React.lazy(() => import("./components/CasesListView"));
const CaseSheetView = React.lazy(() => import("./components/CaseSheetView"));
const IcuHomeView = React.lazy(() => import("./icu/IcuHomeView"));
const IcuCasesView = React.lazy(() => import("./icu/IcuCasesView"));
const IcuHandoverView = React.lazy(() => import("./icu/IcuHandoverView"));
const OpdHomeView = React.lazy(() => import("./opd/OpdHomeView"));
import ModeSwitcher from "./components/shared/ModeSwitcher";
import type { WorkArea } from "./types";
const CaseSheetPrintView = React.lazy(() => import("./components/CaseSheetPrintView"));
const DischargeSummaryView = React.lazy(() => import("./components/DischargeSummaryView"));
const TriageForm = React.lazy(() => import("./components/TriageForm"));
const LearnView = React.lazy(() => import("./components/LearnView"));
const ProfileSettingsView = React.lazy(() => import("./components/ProfileSettingsView"));
const MockLoginView = React.lazy(() => import("./components/MockLoginView"));
const VoiceScribeChatView = React.lazy(() => import("./components/VoiceScribeChatView"));
const SignUpView = React.lazy(() => import("./components/SignUpView"));
const ForgotPasswordView = React.lazy(() => import("./components/ForgotPasswordView"));
const PediatricDrugCalculatorView = React.lazy(() => import("./components/PediatricDrugCalculatorView"));
const ErGuideView = React.lazy(() => import("./components/ErGuideView"));
const AnalyticsView = React.lazy(() => import("./components/AnalyticsView"));
const HandoverView = React.lazy(() => import("./components/HandoverView"));
const PocketMirrorView = React.lazy(() => import("./components/PocketMirrorView"));
const QuickDischargeIntake = React.lazy(() => import("./components/QuickDischargeIntake"));
const AdminPanelView = React.lazy(() => import("./components/AdminPanelView"));
const DoctorsDirectoryView = React.lazy(() => import("./components/DoctorsDirectoryView"));
const ToolsView = React.lazy(() => import("./components/ToolsView"));
const MoreView = React.lazy(() => import("./components/MoreView"));
import { computeAccess, trialMilestone, shouldShowTrialPopup, markTrialPopup, trialPopupText } from "./lib/access";
import { AccessBanner, PaywallModal, TrialReminderModal, ProUpgradeHost } from "./components/AccessBanner";
import { publishAccess } from "./lib/entitlements";
import CoachMarks from "./components/CoachMarks";
import NewPatientEntryMenu, { type EntryMethod, isTriageCategoryPending } from "./components/NewPatientEntryMenu";
import {
  validateTeamInvite,
  previewInvite,
  getMyTeam
} from "./services/teamInviteService";
import JoinTeamSheet from "./components/JoinTeamSheet";
import { savePendingInvite, loadPendingInvite, clearPendingInvite } from "./lib/pendingInvite";
import { createQuickDischargeCase } from "./components/QuickDischargeIntake";
import ConsentModal from "./components/ConsentModal";
import { BoundChatModal } from "./components/BoundChatModal";
import { getMergedUnappliedExtraction } from "./components/VoiceScribeChatView";
import { ROTA_SHIFTS } from "./components/TeamRosterBoard";
import { dutyTeamIdFrom } from "./lib/dutyTeamId";
import { MlcCertificatesView } from "./components/MlcCertificatesView";
import { parseSecondaryAssessmentToSurvey } from "./components/SecondarySurveySection";
import PWABadge from "./components/PWABadge";
import { APP_VERSION, CHANGELOG } from "./changelog";
import { HeaderUpdateButton } from "./hooks/useAppUpdate";
import { useRotaShiftAlerts } from "./hooks/userotashiftalerts";
import { useTeamNotifications } from "./hooks/useTeamNotifications";
import { GlobalRefreshButton } from "./components/shared/GlobalRefreshButton";
import { GlobalHeader } from "./components/GlobalHeader";
import { updateChatMessage, appendChatMessage, linkScribeSessionAndCase, verifyTwoSidedLink } from "./services/scribeChatStorage";
import { deduplicateConsultations } from "./utils/consultationNormalization";
import { isEstablishedCaseSheet } from "./utils/establishedCaseCheck";
import { resolveDutyWindow } from "./utils/dutyWindow";
import { isGlobalVoiceRecordingActive } from "./components/shared/VoiceRecorder";
import { allocateOrValidateBed } from "./utils/bedAllocation";
import { shouldAttachToOpenCase } from "./mate/ensureDraftPolicy";
import { generateInternalCaseId, reserveNextDisplaySequence, getDisplayCaseId } from "./utils/caseIdentity";
import {
  startDutySession,
  endDutySession,
  subscribeActiveDutySession,
  isActiveDutySessionNow,
  type DutySessionRecord,
} from "./services/dutySessionService";

import { auth, db, handleFirestoreError, OperationType } from "./firebase";
import { sanitizeForFirestore } from "./utils/firestoreSanitizer";
import { getPublicAppUrl } from "./utils/publicUrl";
import { listenerDiagnostics } from "./utils/listenerDiagnostics";
import { onAuthStateChanged, signOut } from "firebase/auth";
import { FEATURES } from "./config/features";
import { withoutIdentity } from "./lib/patientIdentity";
import {
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  addDoc,
  onSnapshot,
  query,
  where,
  runTransaction,
  deleteField,
  getDocsFromServer,
  arrayUnion
} from "firebase/firestore";
interface StaticReference {
  id: string;
  title: string;
  category: string;
  summary: string;
  keyPoints: string[];
}

const DEFAULT_QUICK_PASTE_PATIENTS: QuickPastePatient[] = [];

const LOCAL_REFERENCES: StaticReference[] = [
  {
    id: "ref-anaphylaxis",
    title: "Anaphylaxis Emergency Protocol",
    category: "Resuscitation / Immunology",
    summary: "Immediate intramuscular epinephrine is life-saving. Secure airway early, administer high-flow oxygen, and support blood pressure with aggressive IV fluid resuscitation.",
    keyPoints: [
      "Epinephrine: 0.3-0.5 mg IM (1:1000) in anterolateral thigh. Repeat every 5-15 mins.",
      "IV Resuscitation: 1-2 Litres Normal Saline bolus for hypotension.",
      "Bronchospasm: Nebulized Salbutamol 2.5-5 mg for refractory wheezing.",
      "Antihistamines: Diphenhydramine 25-50 mg IV plus Famotidine 20 mg IV.",
      "Steroids: Methylprednisolone 125 mg IV or Hydrocortisone 200 mg IV."
    ]
  },
  {
    id: "ref-stemi",
    title: "Acute STEMI Reperfusion Algorithm",
    category: "Cardiology",
    summary: "Time-critical myocardial salvage. Perform 12-lead ECG within 10 minutes of arrival. Select reperfusion strategy based on PCI availability.",
    keyPoints: [
      "ECG: 12-lead ECG read by physician within 10 minutes of presentation.",
      "Antiplatelets: Aspirin 325 mg chewed and swallowed, Clopidogrel 300-600 mg loading dose.",
      "Anticoagulation: Unfractionated Heparin 60 U/kg bolus (max 4000U), then 12 U/kg/hr infusion.",
      "PCI: Primary PCI door-to-balloon time target of < 90 minutes.",
      "Fibrinolysis: If PCI is unavailable within 120 minutes, deliver thrombolytics within 30 minutes."
    ]
  },
  {
    id: "ref-stroke",
    title: "Acute Ischemic Stroke (tPA Protocol)",
    category: "Neurology",
    summary: "Brain-saving time window. Establish Last Known Normal (LKN) time, check blood glucose, and perform non-contrast head CT to rule out hemorrhage.",
    keyPoints: [
      "LKN: Confirm onset of focal neurological deficits is within 4.5 hours.",
      "CT Brain: Emergency non-contrast CT head to exclude intracranial hemorrhage.",
      "Blood Pressure: Keep BP < 185/110 mmHg before thrombolysis, maintain < 180/105 mmHg after.",
      "tPA: Alteplase 0.9 mg/kg (max 90 mg) or Tenecteplase 0.25 mg/kg (max 25 mg) over 1 min.",
      "Avoid Anticoagulants: Do not give heparin, aspirin, or clopidogrel for 24 hours post-tPA."
    ]
  },
  {
    id: "ref-dka",
    title: "Diabetic Ketoacidosis (DKA) Protocol",
    category: "Endocrinology",
    summary: "Manage dehydration, correct electrolyte disturbances, and shut down ketone production with continuous insulin infusion.",
    keyPoints: [
      "Fluid Bolus: 1-1.5 Litres Normal Saline (0.9% NaCl) in the first hour.",
      "Insulin: Continuous regular insulin infusion at 0.1 U/kg/hour (delay if K < 3.3 mEq/L).",
      "Potassium: Add 20-30 mEq K per litre of fluid when serum K falls below 5.2 mEq/L.",
      "Glucose Target: When glucose drops to 250 mg/dL, add 5% dextrose (D5 1/2NS) and reduce insulin rate to 0.02-0.05 U/kg/hour.",
      "Anion Gap: Continue insulin infusion until anion gap is closed (< 12) and bicarbonate >= 18."
    ]
  },
  {
    id: "ref-pals",
    title: "Pediatric PALS Cardiac Arrest",
    category: "Pediatric Resuscitation",
    summary: "Ensure high-quality CPR, correct reversible causes, and administer epinephrine early in non-shockable rhythms.",
    keyPoints: [
      "CPR Quality: Push hard (1/3 chest depth) and fast (100-120 bpm). Allow full chest recoil.",
      "Defibrillation: First shock 2 J/kg, second shock 4 J/kg, subsequent shocks >= 4 J/kg.",
      "Epinephrine: 0.01 mg/kg (1:10,000) IV/IO every 3-5 minutes.",
      "Amiodarone: 5 mg/kg IV/IO bolus (up to 3 times) for refractory VF/pVT.",
      "Reversible Causes: Search for Hypovolemia, Hypoxia, Hydrogen ion (acidosis), Hypoglycemia, Hypo/Hyperkalemia, Hypothermia, Tension pneumothorax."
    ]
  },
  {
    id: "ref-atls",
    title: "ATLS Trauma Primary Survey",
    category: "Trauma / Surgery",
    summary: "A systematic approach to identifying and managing life-threatening injuries sequentially.",
    keyPoints: [
      "A - Airway: Assess patency, chin-lift/jaw-thrust, secure airway with in-line cervical spine stabilization.",
      "B - Breathing: Auscultate lungs, check chest wall expansion, treat tension pneumothorax with needle decompression.",
      "C - Circulation: Identify external hemorrhage, apply pressure, insert 2 large-bore IVs, administer warm crystalloid.",
      "D - Disability: Check pupil size and responsiveness, calculate GCS, assess lateralizing neuro signs.",
      "E - Exposure: Completely undress patient, inspect for occult injuries, prevent hypothermia with warm blankets."
    ]
  }
];

export interface AppNotification {
  id: string;
  title: string;
  message: string;
  type: "info" | "success" | "warning";
  timestamp: string;
  read: boolean;
  resolved?: boolean;
  resolvedAt?: string;
  linkView?: string;
  actionKey?: string;
}

export default function App() {
  // Real-time Notification States
  const [notifications, setNotifications] = useState<AppNotification[]>(() => {
    try {
      const saved = localStorage.getItem("ermate_notifications");
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [showNotificationsDropdown, setShowNotificationsDropdown] = useState<boolean>(false);
  const [toasts, setToasts] = useState<Array<{ id: string; title: string; message: string; type: "info" | "success" | "warning" }>>([]);
  const [pendingContributionsCount, setPendingContributionsCount] = useState<number>(0);

  const isInitialCases = React.useRef(true);
  const isInitialHandovers = React.useRef(true);
  const isInitialContributions = React.useRef(true);
  const processedArchiveIdsRef = useRef<Set<string>>(new Set());
  // Cross-device case sync (3 Dec 2026): shared by the live listener and manual refresh.
  const caseStreamEpochRef = useRef(0);
  const caseCtxRef = useRef<CaseAccessContext | null>(null);
  const casePartsRef = useRef<Partial<Record<CaseQueryKey, ClinicalCase[]>>>({});
  const [caseSync, setCaseSync] = useState<CaseSyncStatus>(EMPTY_SYNC_STATUS);

  useEffect(() => {
    try {
      localStorage.setItem("ermate_notifications", JSON.stringify(notifications));
    } catch (err) {
      console.error("Failed to save notifications to localStorage", err);
    }
  }, [notifications]);

  // Confirms an update actually landed after a reload triggered by
// handleUpdateApp. Relies on APP_VERSION being bumped on every deploy —
// see the standing deploy rule in AGENTS.md. If APP_VERSION isn't
// bumped, this will incorrectly report "Update Didn't Apply" even on a
// successful deploy — that's a signal to check the version bump, not a
// bug in this check itself.
useEffect(() => {
  const pendingVer = sessionStorage.getItem("ermate_update_confirm_pending");
  if (pendingVer) {
    sessionStorage.removeItem("ermate_update_confirm_pending");
    if (pendingVer === APP_VERSION) {
      triggerNotification("Updated ✓", `ErMate is now running v${APP_VERSION}.`, "success");
      // Auto-resolve pending update notifications
      setNotifications(prev => prev.map(n =>
        (n.title.toLowerCase().includes("update") || n.message.toLowerCase().includes("update"))
          ? { ...n, resolved: true, resolvedAt: new Date().toISOString() }
          : n
      ));
    } else {
      triggerNotification("Update Didn't Apply", `Still on v${APP_VERSION}. Please try again or refresh manually.`, "warning");
    }
  }
}, []);

  const triggerNotification = (title: string, message: string, type: "info" | "success" | "warning" = "info", linkView?: string, actionKey?: string) => {
    const id = "notif-" + Date.now() + "-" + Math.random().toString(36).substring(2, 6);
    const timestamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + " | " + new Date().toLocaleDateString([], { month: "short", day: "numeric" });
    
    // Add to persistent notification list
    const newNotif: AppNotification = {
      id,
      title,
      message,
      type,
      timestamp,
      read: false,
      resolved: false,
      linkView,
      actionKey
    };
    setNotifications(prev => [newNotif, ...prev].slice(0, 50)); // keep last 50

    // Add to active floating toasts list
    const toastId = "toast-" + Date.now() + "-" + Math.random().toString(36).substring(2, 6);
    setToasts(prev => [...prev, { id: toastId, title, message, type }]);

      // Auto-remove toast after 5 seconds
    setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== toastId));
    }, 5000);
  };

  // MATE Events (Phase 1): alerts + reminders, in-app toast + voice. // ← NEW
  const { mateEvents, queueCaseSync, onSeen: onMateSeen, onReviewed: onMateReviewed, onSnooze: onMateSnooze } = useMateEvents(triggerNotification); // ← NEW

  // Session authentication state
  const [isLoggedIn, setIsLoggedIn] = useState<boolean>(false);
  const [authLoading, setAuthLoading] = useState<boolean>(true);
  const [loginScreenMode, setLoginScreenMode] = useState<"login" | "signup" | "forgot_password">("login");
  const [initialHospital, setInitialHospital] = useState<string>("");
  const [initialRole, setInitialRole] = useState<"Resident" | "Consultant" | "HOD">("Resident");
  const [activeInviteToken, setActiveInviteToken] = useState<string>("");
  const [inviteValidationError, setInviteValidationError] = useState<string>("");

  // Parse and validate invite links on page load
  useEffect(() => {
    if (typeof window === "undefined") return;
    const path = window.location.pathname;
    
    if (path.includes("/join/") || path.includes("/invite/")) {
      const token = (path.includes("/join/") ? path.split("/join/")[1] : path.split("/invite/")[1])?.split("?")[0]?.replace(/\/+$/, "");
      if (token) {
        // JOIN fix (4 Dec 2026): keep the link for 7 days (survives WhatsApp's browser → app, email
        // verification in another tab). Forget it only when the server says it is no good.
        previewInvite(token).then(result => {
          if (result.ok) {
            setInitialHospital(result.card.hospitalName || result.card.teamName);
            setActiveInviteToken(token);
            setInviteValidationError("");
            savePendingInvite(token, result.card.hospitalName || result.card.teamName);
          } else if (result.ok === false && result.kind === "invalid") {
            clearPendingInvite();
            setInviteValidationError((result as any).error || "Invalid or expired invitation link.");
          } else {
            setActiveInviteToken(token); // offline: keep it, the join screen offers Try again
            savePendingInvite(token);
          }
          if (!auth.currentUser) setLoginScreenMode("signup");
        });
      }
    } else if (path.endsWith("/join") || path.endsWith("/invite")) {
      setLoginScreenMode("signup");
    }
  }, []);

  // Helper to compare semver strings (e.g. "2.10.0" vs "2.9.0")
  const isHigherVersion = (vNew: string, vCurrent: string): boolean => {
    if (!vNew || !vCurrent) return false;
    const cleanNew = vNew.replace(/^v/, '');
    const cleanCurrent = vCurrent.replace(/^v/, '');
    if (cleanNew === cleanCurrent) return false;
    const partsNew = cleanNew.split('.').map(n => parseInt(n, 10) || 0);
    const partsCurr = cleanCurrent.split('.').map(n => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(partsNew.length, partsCurr.length); i++) {
      const n = partsNew[i] || 0;
      const c = partsCurr[i] || 0;
      if (n > c) return true;
      if (n < c) return false;
    }
    return false;
  };

  // Updates and Announcements Modal state & Version Tracking
  const [showUpdatesModal, setShowUpdatesModal] = useState<boolean>(false);
  const [currentVersion, setCurrentVersion] = useState<string>(APP_VERSION);
  const [remoteVersion, setRemoteVersion] = useState<string>(APP_VERSION);
  const [appUpdateBanner, setAppUpdateBanner] = useState<boolean>(false);
  const [isForceUpdate, setIsForceUpdate] = useState<boolean>(false);
  const [isUpdatingApp, setIsUpdatingApp] = useState<boolean>(false);

  // Auto-dismiss update banner after 10 seconds (unless force update)
  useEffect(() => {
    if (appUpdateBanner && !isForceUpdate) {
      const timer = setTimeout(() => {
        setAppUpdateBanner(false);
      }, 10000);
      return () => clearTimeout(timer);
    }
  }, [appUpdateBanner, isForceUpdate]);

  // Version check logic: compares server version to installed APP_VERSION
  useEffect(() => {
    let isMounted = true;
    // A second device opened on an old version: for the first 45 s after launch the quiet auto-update (PWABadge) gets
    // the chance to apply the new version before anyone sees an "Update Available" card. A forced update shows at once.
    const COLD_START_QUIET_MS = 45000;
    let forceNow = false;
    let latestRemote = APP_VERSION;
    let quietTimer: number | undefined;
    const raiseUpdateBanner = (ver: string) => {
      latestRemote = ver;
      const wait = COLD_START_QUIET_MS - performance.now();
      if (forceNow || wait <= 0) { setAppUpdateBanner(true); return; }
      if (quietTimer !== undefined) return;
      quietTimer = window.setTimeout(() => {
        quietTimer = undefined;
        if (isMounted && isHigherVersion(latestRemote, APP_VERSION) && sessionStorage.getItem("ermate_dismissed_update_version") !== latestRemote) {
          setAppUpdateBanner(true);
        }
      }, wait);
    };

    const checkVersion = async () => {
      try {
        const res = await fetch("/api/version");
        if (res.ok) {
          const data = await res.json();
          if (!isMounted) return;
          const serverVersion = data.version || APP_VERSION;
          setCurrentVersion(serverVersion);
          setRemoteVersion(serverVersion);

          // Mark current APP_VERSION as seen
          localStorage.setItem("ermate_last_seen_version", APP_VERSION);
          localStorage.setItem("ermate_app_known_version", APP_VERSION);

          if (isHigherVersion(serverVersion, APP_VERSION)) {
            const dismissedSession = sessionStorage.getItem("ermate_dismissed_update_version");
            if (dismissedSession !== serverVersion) {
              raiseUpdateBanner(serverVersion);
            }
          } else {
            setAppUpdateBanner(false);
          }
        }
      } catch (err) {
        localStorage.setItem("ermate_last_seen_version", APP_VERSION);
        localStorage.setItem("ermate_app_known_version", APP_VERSION);
        setAppUpdateBanner(false);
      }
    };

    checkVersion();
    const interval = setInterval(checkVersion, 60000);

    // Optional Firestore real-time version check for team / HOD pushed updates
    listenerDiagnostics.trackSubscribe("app_config_version");
    const unsubFirestoreVersion = onSnapshot(
      doc(db, "app_config", "version"),
      (docSnap) => {
        if (docSnap.exists() && isMounted) {
          const data = docSnap.data();
          const remoteVer = data.current || APP_VERSION;
          const force = !!data.forceUpdate;
          setCurrentVersion(remoteVer);
          setRemoteVersion(remoteVer);
          setIsForceUpdate(force);
          forceNow = force;

          if (isHigherVersion(remoteVer, APP_VERSION)) {
            const dismissedSession = sessionStorage.getItem("ermate_dismissed_update_version");
            if (dismissedSession !== remoteVer) {
              raiseUpdateBanner(remoteVer);
            }
          } else {
            setAppUpdateBanner(false);
          }
        }
      },
      () => {}
    );

    return () => {
      isMounted = false;
      clearInterval(interval);
      if (quietTimer !== undefined) window.clearTimeout(quietTimer);
      listenerDiagnostics.trackUnsubscribe("app_config_version");
      unsubFirestoreVersion();
    };
  }, []);

  // Update handlers
  const handleUpdateApp = () => {
    if (isUpdatingApp) return;
    setIsUpdatingApp(true);
    
    const targetVer = remoteVersion || currentVersion || APP_VERSION;
    localStorage.setItem("ermate_last_seen_version", targetVer);
    localStorage.setItem("ermate_app_known_version", targetVer);
    localStorage.setItem(`ermate_seen_version_${APP_VERSION}`, "true");
    sessionStorage.removeItem("ermate_dismissed_update_version");
    sessionStorage.setItem("ermate_update_confirm_pending", targetVer);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistrations().then(async (registrations) => {
        if (registrations.length === 0) {
          window.location.reload();
          return;
        }
        for (const registration of registrations) {
          if (registration.waiting) {
            registration.waiting.postMessage({ type: 'SKIP_WAITING' });
          }
          await registration.update();
        }
        // The reload will happen naturally via 'controllerchange' listener in useAppUpdate.tsx
      }).catch(() => {
        setIsUpdatingApp(false);
        window.location.reload();
      });
    } else {
      window.location.reload();
    }
  };

  const handleLaterApp = () => {
    localStorage.setItem(`ermate_seen_version_${APP_VERSION}`, "true");
    localStorage.setItem("ermate_last_seen_version", APP_VERSION);
    localStorage.setItem("ermate_app_known_version", APP_VERSION);
    sessionStorage.setItem("ermate_dismissed_update_version", remoteVersion || APP_VERSION);
    setAppUpdateBanner(false);
    setShowUpdatesModal(false);
  };

  // Consent Modal state
  const [showConsentModal, setShowConsentModal] = useState<boolean>(false);
  const [consentFirstCaseTrigger, setConsentFirstCaseTrigger] = useState<boolean>(false);

  // Join Flow and Modals states
  const [showAffiliationConflictModal, setShowAffiliationConflictModal] = useState<boolean>(false);
  const [showRoleSelectionModal, setShowRoleSelectionModal] = useState<boolean>(false);
  const [pendingJoinRole, setPendingJoinRole] = useState<"EM Resident" | "Senior Consultant">("EM Resident");

  // Automatically trigger release popup ONCE per release version on login
  // Once per release per ACCOUNT: the version the doctor has already seen is kept on users/{uid}.lastSeenRelease, so a
  // second device (or a reinstall) does not show the same release notes again. Offline: falls back to this device's memory.
  useEffect(() => {
    if (!isLoggedIn) return;
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    let cancelled = false;
    (async () => {
      let accountSeen: string | null = null;
      let readOk = false;
      try {
        const snap = await getDoc(doc(db, "users", uid));
        readOk = true;
        const v = snap.exists() ? snap.data()?.lastSeenRelease : null;
        accountSeen = typeof v === "string" && v ? v : null;
      } catch { /* offline: use the device memory below */ }
      if (cancelled) return;
      const seenKey = `ermate_seen_version_${APP_VERSION}`;
      const seenOnDevice = !!localStorage.getItem(seenKey);
      // Seen on the account at this version or a newer one (e.g. this device is behind): never show it again.
      const seenOnAccount = !!accountSeen && !isHigherVersion(APP_VERSION, accountSeen);
      if (!seenOnDevice && !seenOnAccount) setShowUpdatesModal(true);
      localStorage.setItem(seenKey, "true");
      localStorage.setItem("ermate_seen_version_2_5_0", "true");
      if (readOk && !seenOnAccount) {
        updateDoc(doc(db, "users", uid), { lastSeenRelease: APP_VERSION }).catch(() => {});
      }
    })();
    return () => { cancelled = true; };
  }, [isLoggedIn]);

  // Navigation
  const [activeTab, setActiveTab] = useState<
     "dashboard" | "analytics" | "admin" | "handover" | "cases" | "learn" | "profile" | "emdrugs" | "directory" | "mlc" | "tools" | "more" | "team" | "logbook" | "icu" | "opd"
  >("dashboard");
  const [discussionModalCase, setDiscussionModalCase] = useState<ClinicalCase | null>(null);
  const [caseChatInitialMode, setCaseChatInitialMode] = useState<"discuss" | "rounds">("discuss");

  const handleOpenCaseChat = (c: ClinicalCase, mode: "discuss" | "rounds" = "discuss") => {
    setCaseChatInitialMode(mode);
    setDiscussionModalCase(c);
  };

  const handleSaveDiscussionHistory = (caseId: string, messages: any[]) => {
    setCases(prev => prev.map(c => c.id === caseId ? { ...c, discussionMessages: messages } : c));
    setDiscussionModalCase(prev => prev && prev.id === caseId ? { ...prev, discussionMessages: messages } : prev);
  };
  const [showVoiceScribeChat, setShowVoiceScribeChat] = useState<boolean>(false);
  const [isMateExpanded, setIsMateExpanded] = useState<boolean>(false);
  const [voiceScribeCaseId, setVoiceScribeCaseId] = useState<string | null>(null);
  // MATE Stage 0: the case the clinician deliberately opened for documentation (Patient Focus).
  // Null in the general MATE conversation: unreferenced clinical updates then ask "which patient?".
  const [voiceScribeFocusCaseId, setVoiceScribeFocusCaseId] = useState<string | null>(null);
  const [voiceScribeSessionId, setVoiceScribeSessionId] = useState<string | null>(null);
  // NEW — entry-choice popup and discussion-mode flag for the merged
  // ErMate Assistant. See handleVoiceScribeEntryClick / handleStartFreeDiscussion.
  const [showVoiceScribeEntryChoice, setShowVoiceScribeEntryChoice] = useState<boolean>(false);
  const [voiceScribeDiscussionMode, setVoiceScribeDiscussionMode] = useState<boolean>(false);
  const [scribeMessages, setScribeMessages] = useState<any[]>([
    {
      id: "msg-1",
      sender: "ai",
      text: "ErMate is ready.\n\n🎙️ Dictate your case in your native language\n📄 Scan a referral letter\n💬 Ask a clinical question\n\nEvidence-based. Built for Indian ERs.",
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    }
  ]);
  const [showPediatricCalculator, setShowPediatricCalculator] = useState<boolean>(false);
  const [showPocketMirror, setShowPocketMirror] = useState<boolean>(false);
  const [showQuickDischarge, setShowQuickDischarge] = useState<boolean>(false);
  const [quickDischargeCase, setQuickDischargeCase] = useState<ClinicalCase | null>(null);
  // Case sheet pasted on the Home or ICU screen, waiting to be read into a discharge summary.
  const [quickDischargeText, setQuickDischargeText] = useState<string>("");
  
  // Preview Case Sheet State (in-memory review before Firestore write)
  const [previewCase, setPreviewCase] = useState<ClinicalCase | null>(null);
  const [isPreviewMode, setIsPreviewMode] = useState<boolean>(false);
  // True while the case sheet preview is being prepared (HPI written from the whole case).
  const [preparingPreview, setPreparingPreview] = useState(false);
  const preparingPreviewRef = useRef(false);
  const [pendingPreviewContext, setPendingPreviewContext] = useState<{
    msgId?: string;
    caseId: string;
    contributingMsgIds: string[];
    scribeSessionId?: string | null;
  } | null>(null);

  // Preview Discharge Summary State (in-memory review before Firestore write)
  const [previewDischargeCase, setPreviewDischargeCase] = useState<ClinicalCase | null>(null);
  const [isDischargePreviewMode, setIsDischargePreviewMode] = useState<boolean>(false);
  const [pendingDischargePreviewContext, setPendingDischargePreviewContext] = useState<{
    msgId?: string;
    caseId: string;
    contributingMsgIds: string[];
    scribeSessionId?: string | null;
    /** Draft prepared from a pasted case sheet with no patient record: view/edit only, cannot be saved to a patient. */
    standalone?: boolean;
  } | null>(null);
  
  // Manual Data Refresh & Dirty Tracking State
  const [isCaseSheetDirty, setIsCaseSheetDirty] = useState<boolean>(false);
  const [isScribeBusy, setIsScribeBusy] = useState<boolean>(false);
  const [caseRefreshTimestamp, setCaseRefreshTimestamp] = useState<number>(0);
  const [scribeRefreshTrigger, setScribeRefreshTrigger] = useState<number>(0);
  const caseSheetActionsRef = useRef<{ save: () => Promise<void>; discard: () => void } | null>(null);

  // Theme state
  const [isDarkMode, setIsDarkMode] = useState<boolean>(() => {
    return localStorage.getItem("ermate_theme") === "dark";
  });

  // PWA Install States & Event Listeners
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [isInstallable, setIsInstallable] = useState<boolean>(false);
  const [isInstalled, setIsInstalled] = useState<boolean>(false);
  const [showInstallModal, setShowInstallModal] = useState<boolean>(false);

  useEffect(() => {
    // Check if app is running in standalone (installed) mode
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || 
                          (window.navigator as any).standalone === true;
    if (isStandalone) {
      setIsInstalled(true);
    }

    const handleBeforeInstallPrompt = (e: any) => {
      // Prevent browser's automatic mini-infobar on mobile
      e.preventDefault();
      // Store the event so we can trigger it upon clicking
      setDeferredPrompt(e);
      setIsInstallable(true);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setIsInstallable(false);
      setDeferredPrompt(null);
      triggerNotification(
        "Application Installed",
        "ErMate has been downloaded and installed on your device successfully!",
        "success"
      );
    };

    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  // Popstate / System Back Interceptor for MATE Drawer & Overlays
  // Ensures Android system Back, browser Back, and PWA navigation close MATE before navigating out of ErMate
  const mateOverlayIdRef = useRef<string | null>(null);
  const closedViaPopstateRef = useRef<boolean>(false);

  const handleSafeCloseMate = useCallback((): boolean => {
    if (isGlobalVoiceRecordingActive()) {
      if (!window.confirm("Dictation is still recording. Discard it and leave?")) {
        return false;
      }
    }
    setShowVoiceScribeChat(false);
    return true;
  }, []);

  useEffect(() => {
    if (!showVoiceScribeChat) return;

    const overlayId = `mate-${Date.now()}`;
    mateOverlayIdRef.current = overlayId;
    closedViaPopstateRef.current = false;

    // Push a mate state anchor with unique ID so the browser/system back button consumes this state first
    const mateHistoryState = { ermateOverlay: "mate", id: overlayId };
    window.history.pushState(mateHistoryState, "");

    const handlePopState = (event: PopStateEvent) => {
      // Check if voice recording is active before closing
      if (isGlobalVoiceRecordingActive()) {
        if (!window.confirm("Dictation is still recording. Discard it and leave?")) {
          // Re-push state so back didn't navigate away; preserve same overlayId
          window.history.pushState({ ermateOverlay: "mate", id: overlayId }, "");
          closedViaPopstateRef.current = false;
          return;
        }
      }
      closedViaPopstateRef.current = true;
      setShowVoiceScribeChat(false);
    };

    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
      // Clean up the history state ONLY if MATE was closed via in-app UI (not already popped by browser/popstate)
      if (!closedViaPopstateRef.current) {
        if (window.history.state?.id === overlayId || window.history.state?.ermateOverlay === "mate") {
          window.history.back();
        }
      }
      closedViaPopstateRef.current = false;
    };
  }, [showVoiceScribeChat]);

  const handleInstallApp = async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        setIsInstalled(true);
        setIsInstallable(false);
        setDeferredPrompt(null);
      }
    } else {
      // Show custom user manual install info (especially for iOS Safari and other systems)
      setShowInstallModal(true);
    }
  };

  // App data states
  const [profile, setProfile] = useState<UserProfile>({
    name: "Emergency Physician",
    email: "",
    role: "EM Resident",
    hospital: "",
    aiCredits: 100,
    streak: 1,
    subscriptionTier: "Free Standard"
  });

  const profileRef = useRef(profile);
  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  // Individual (non-team) ER bed capacity, read from the clinician's own profile.
  // Returns null when not set; the UI then falls back to its 30-bed default.
  const getIndividualBedCapacity = (): number | null => {
    const cap = Number((profileRef.current as any)?.erPhysicalBedCapacity);
    return Number.isInteger(cap) && cap >= 1 && cap <= 1000 ? cap : null;
  };

  // Shift & Team states
  const [activeDutySession, setActiveDutySession] = useState<DutySessionRecord | null>(() => {
    try {
      const saved = localStorage.getItem("ermate_activeDutySession");
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && isActiveDutySessionNow(parsed, new Date())) return parsed;
      }
    } catch (e) {}
    return null;
  });

  const activeDutySessionIdRef = useRef<string | null>(
    activeDutySession?.id ?? null
  );

  const [isOnShift, setIsOnShift] = useState<boolean>(() => {
    try {
      const savedSession = localStorage.getItem("ermate_activeDutySession");
      if (savedSession) {
        const parsed = JSON.parse(savedSession);
        if (parsed && isActiveDutySessionNow(parsed, new Date())) {
          return true;
        }
      }
    } catch(e) {}
    return false;
  });

  // Real-time cross-device synchronization for active duty session
  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;

    const unsubscribe = subscribeActiveDutySession(uid, (session) => {
      activeDutySessionIdRef.current = session?.id ?? null;
      setActiveDutySession(session);
      if (session && isActiveDutySessionNow(session, new Date())) {
        setIsOnShift(true);
      } else {
        setIsOnShift(false);
      }
    });

    return () => unsubscribe();
  }, [auth.currentUser?.uid]);

  // Authoritative clock-based automatic expiry & visibility/focus listener
  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!activeDutySession) {
      setIsOnShift(false);
      return;
    }

    const sessionId = activeDutySession.id;

    const recheckValidity = () => {
      const now = new Date();
      if (!isActiveDutySessionNow(activeDutySession, now)) {
        if (activeDutySessionIdRef.current === sessionId) {
          setIsOnShift(false);
        }

        if (uid && activeDutySession.status === "active") {
          endDutySession(uid, sessionId).catch(() => {});
        }

        return false;
      }

      if (activeDutySessionIdRef.current === sessionId) {
        setIsOnShift(true);
      }
      return true;
    };

    // Immediate check on mount/session update
    const isValid = recheckValidity();
    if (!isValid) return;

    // Schedule exact timeout for duty end
    const endMs = new Date(activeDutySession.end).getTime();
    const remainingMs = endMs - Date.now();
    let timerId: any = null;

    if (remainingMs > 0) {
      timerId = setTimeout(() => {
        if (activeDutySessionIdRef.current === sessionId) {
          setIsOnShift(false);
        }

        if (uid) {
          endDutySession(uid, sessionId).catch(() => {});
        }
      }, remainingMs);
    } else {
      if (activeDutySessionIdRef.current === sessionId) {
        setIsOnShift(false);
      }

      if (uid) {
        endDutySession(uid, sessionId).catch(() => {});
      }
    }

    // Re-evaluate on window focus & document visibility change (mobile background / laptop lid sleep)
    const handleActivity = () => {
      recheckValidity();
    };

    window.addEventListener("focus", handleActivity);
    document.addEventListener("visibilitychange", handleActivity);

    return () => {
      if (timerId) clearTimeout(timerId);
      window.removeEventListener("focus", handleActivity);
      document.removeEventListener("visibilitychange", handleActivity);
    };
  }, [activeDutySession, auth.currentUser?.uid]);

  const handleStartDutySession = async (shift: any) => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;

    // TEAM-A11 step 1 (15 Dec 2026): tag the check-in with the doctor's CURRENT approved team
    // (team_members, the root of trust) — not the profile copy, which can be missing or stale.
    // Individual mode (no approved team) → "" so it is never counted as hospital attendance.
    const dutyTeamId = dutyTeamIdFrom(selfMembership);
    const session = await startDutySession(uid, shift, {
      hospital: profile.hospital,
      hospitalId: dutyTeamId,
    });
    if (!session) {
      triggerNotification(
        "Shift Inactive",
        `The ${shift?.name || "selected"} shift (${shift?.time || ""}) is not active at the current time.`,
        "warning"
      );
      return;
    }
    // Set authoritative session without optimistic forcing
    activeDutySessionIdRef.current = session.id;
    setActiveDutySession(session);
  };

  const handleEndDutySession = async () => {
    const uid = auth.currentUser?.uid;
    const sessionId = activeDutySession?.id;

    if (!uid || !sessionId) return;

    const didEnd = await endDutySession(uid, sessionId);

    // Clear local state only if THIS exact session was actually ended
    // and has not meanwhile been replaced by another device/session.
    if (
      didEnd &&
      activeDutySessionIdRef.current === sessionId
    ) {
      activeDutySessionIdRef.current = null;
      setActiveDutySession(null);
      setIsOnShift(false);
    }
  };

  /**
   * Canonical Case-Creation Duty Provenance Resolver (ErMate — Patch D3A)
   *
   * ClinicalCase shift provenance must describe a REAL confirmed Actual Duty Session.
   * If there is no valid Actual Duty Session:
   *   - DO NOT infer from team rota
   *   - DO NOT invent Morning
   *   - DO NOT create fake shift provenance
   *
   * Only two semantic outcomes:
   * A. Valid Actual Duty: return real metadata
   * B. No Valid Actual Duty: return null
   */
  const getCaseCreationDutyMetadata = (
    sessionOverride?: DutySessionRecord | null
  ): {
    shiftId: string;
    shiftDate: string;
    shiftName: string;
    baseShiftId: string;
  } | null => {
    const sessionToUse =
      sessionOverride !== undefined
        ? sessionOverride
        : activeDutySession;

    if (
      !sessionToUse ||
      !isActiveDutySessionNow(sessionToUse, new Date())
    ) {
      return null;
    }

    const baseShiftId = sessionToUse.shiftId || "custom";
    const cleanBase = baseShiftId.startsWith("shift_") ? baseShiftId.replace(/^shift_/, "") : baseShiftId;
    const shiftDate = sessionToUse.dutyDateKey;
    const compactDate = shiftDate.replace(/-/g, "");
    const shiftId = `shift_${cleanBase}_${compactDate}`;
    const shiftName = sessionToUse.shiftName || (cleanBase.charAt(0).toUpperCase() + cleanBase.slice(1));

    return {
      shiftId,
      shiftDate,
      shiftName,
      baseShiftId: cleanBase,
    };
  };

  /**
   * Canonical Duty-Bound Current Clinician Assignment Resolver (ErMate — Patch D4A)
   *
   * Resolves the operational current clinician assignment and duty session:
   * - currentAssigneeUid: Auth UID of clinician currently responsible
   * - currentAssigneeEmail: current clinician email
   * - currentAssigneeName: current clinician display name
   * - currentAssignmentDutySessionId: exact Actual Duty Session during which responsibility was accepted
   * - currentAssignmentDutyDateKey: that session's canonical dutyDateKey
   * - currentAssignmentShiftId: raw Actual Duty Session shift ID (e.g. "morning", "evening", "night", "d1")
   * - currentAssignmentAt: ISO timestamp when this assignment/takeover occurred
   *
   * If there is no valid Actual Duty Session active right now:
   * - The clinician assignment fields (uid, email, name, at) are still recorded
   * - The duty session fields (dutySessionId, dutyDateKey, shiftId) are omitted (never fabricated)
   */
  const getCurrentAssignmentMetadata = (
    clinicianOverride?: { uid?: string; email?: string; name?: string },
    sessionOverride?: DutySessionRecord | null,
    assignmentTimestamp?: string
  ): {
    currentAssigneeUid: string;
    currentAssigneeEmail: string;
    currentAssigneeName: string;
    currentAssignmentAt: string;
    currentAssignmentDutySessionId?: string;
    currentAssignmentDutyDateKey?: string;
    currentAssignmentShiftId?: string;
  } => {
    const sessionToUse =
      sessionOverride !== undefined
        ? sessionOverride
        : activeDutySession;

    const isSessionActive =
      sessionToUse && isActiveDutySessionNow(sessionToUse, new Date());

    const rawShiftId = isSessionActive
      ? (sessionToUse.shiftId || "custom").trim().toLowerCase().replace(/^shift_/, "")
      : undefined;

    const editName = (profile?.name || "").startsWith("Dr. ")
      ? profile.name
      : "Dr. " + (profile?.name || "Doctor");

    return {
      currentAssigneeUid: clinicianOverride?.uid || auth.currentUser?.uid || "uid_priya",
      currentAssigneeEmail: clinicianOverride?.email || profile?.email || auth.currentUser?.email || "",
      currentAssigneeName: clinicianOverride?.name || editName,
      currentAssignmentAt: assignmentTimestamp || new Date().toISOString(),
      ...(isSessionActive && rawShiftId && sessionToUse
        ? {
            currentAssignmentDutySessionId: sessionToUse.id,
            currentAssignmentDutyDateKey: sessionToUse.dutyDateKey,
            currentAssignmentShiftId: rawShiftId,
          }
        : {}),
    };
  };
  const [showShiftCheckIn, setShowShiftCheckIn] = useState<boolean>(() => {
    try {
      const savedDismissed = localStorage.getItem('ermate_shiftDismissed');
      const savedDate = localStorage.getItem('ermate_shiftDate');
      if (savedDismissed === 'true' && savedDate === new Date().toDateString()) {
        return false; // already dismissed today
      }
    } catch(e) {}
    return true; // show by default
  });

  useEffect(() => {
    try {
      localStorage.setItem('ermate_isOnShift', isOnShift ? 'true' : 'false');
      localStorage.setItem('ermate_shiftDate', new Date().toDateString());
    } catch(e) {}
  }, [isOnShift]);

  useEffect(() => {
    try {
      if (!showShiftCheckIn) {
        localStorage.setItem('ermate_shiftDismissed', 'true');
        localStorage.setItem('ermate_shiftDate', new Date().toDateString());
      }
    } catch(e) {}
  }, [showShiftCheckIn]);
  const [handovers, setHandovers] = useState<HandoverRecord[]>([]);
  const [quickPasteList, setQuickPasteList] = useState<QuickPastePatient[]>(() => {
    const saved = localStorage.getItem("ermate_quick_paste_list");
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      } catch (e) {
        console.error("Error parsing saved quick paste list:", e);
      }
    }
    return DEFAULT_QUICK_PASTE_PATIENTS;
  });
  const quickPasteListRef = useRef<QuickPastePatient[]>([]);
  useEffect(() => {
    quickPasteListRef.current = quickPasteList;
  }, [quickPasteList]);

  const [rotaAssignments, setRotaAssignments] = useState<Array<{
    day: number;
    shift: "Morning" | "Evening" | "Night";
    doctorName?: string;
    doctorEmail?: string;
    status?: "planned" | "actual" | "gap";
  }>>([]);

  const [activeShiftDoctors, setActiveShiftDoctors] = useState<Array<{
    id: string;
    name: string;
    role: string;
    caseCount: number;
    timeOnShift: string;
  }>>([]);

  const [cases, setCases] = useState<ClinicalCase[]>([]);
  // Always-current view of cases for handleSaveCase. Autosave can call an older copy of
  // handleSaveCase (from an earlier render); reading this ref keeps a just-saved new case
  // recognised as EXISTING, so it never gets a second case number.
  const latestCasesRef = useRef<ClinicalCase[]>([]);
  latestCasesRef.current = cases;
  const [savedBanner, setSavedBanner] = useState<{
    visible: boolean;
    patientName: string;
    caseId: string;
  }>({
    visible: false,
    patientName: "",
    caseId: ""
  });

  useEffect(() => {
    if (savedBanner.visible) {
      const timer = setTimeout(() => {
        setSavedBanner(prev => ({ ...prev, visible: false }));
      }, 6000);
      return () => clearTimeout(timer);
    }
  }, [savedBanner.visible]);
 const [teamMembers, setTeamMembers] =
  useState<TeamMember[]>([]);

const [teamRosterSyncMessage, setTeamRosterSyncMessage] =
  useState<string | null>(null);

const [shifts, setShifts] = useState<any[]>([]);

  // Hospital ER physical numbered-bed capacity.
  // Example: 30 means base locations 1..30.
  // MATE derives 1/1A/1B ... 30/30A/30B from this value.
  const [erPhysicalBedCapacity, setErPhysicalBedCapacity] =
    useState<number | null>(null);
  const [hospitalSubscription, setHospitalSubscription] = useState<{ active: boolean; subscriptionTier: string } | null>(null);

  // Canonical verified team membership state for the current user
  const [selfMembership, setSelfMembership] = useState<any | null>(null);
  // Teams audit M2: this doctor's own join request while it waits for approval. The team list
  // only streams for active members, so the "waiting for approval" banner read from it never showed.
  const [myJoinRequest, setMyJoinRequest] = useState<{ teamName: string } | null>(null);

  // Normalized clinical role for role-based navigation and permissions
  // CORE PRODUCT RULE:
  // Professional role != Team membership.
  // A user is 'independent' workspace unless canonical team_members/{uid} is active and verified.
  const userNormalizedRole = React.useMemo(() => {
    const isPlatformAdmin = (profile?.email || auth.currentUser?.email || "").toLowerCase().trim() === "varahgrp@gmail.com";
    if (isPlatformAdmin) return "hod";

    const hasActiveMembership = Boolean(
      selfMembership &&
      isActiveMembershipStatus(String(selfMembership.status || "")) &&
      selfMembership.membershipVerified === true &&
      (selfMembership.hospitalId || selfMembership.hospital)
    );

    return getNormalizedRole({
      email: profile?.email || auth.currentUser?.email,
      role: profile?.role,
      hospital: profile?.hospital,
      hasActiveHospitalMembership: hasActiveMembership,
      membershipRole: hasActiveMembership ? selfMembership?.role : null
    });
  }, [profile?.email, profile?.role, profile?.hospital, selfMembership]);

  // Verified hospital-team membership (team_members/{uid}); never profile text alone.
  const hasVerifiedHospitalTeam = Boolean(
    selfMembership &&
    isActiveMembershipStatus(String(selfMembership.status || "")) &&
    selfMembership.membershipVerified === true &&
    (selfMembership.hospitalId || selfMembership.hospital)
  );
  const handoverSyncWarnedRef = React.useRef(false);
  const warnHandoverNotSynced = (what: string) => {
    if (handoverSyncWarnedRef.current) return;
    handoverSyncWarnedRef.current = true;
    triggerNotification(
      "Not saved to your account",
      `${what} could not be saved online. It is kept on this device only until it saves successfully.`,
      "warning"
    );
  };

  // Onboarding & Trial Mode states
 
  const [showOnboardingProfile, setShowOnboardingProfile] = useState<boolean>(false);
  const [showTrialSaveModal, setShowTrialSaveModal] = useState<boolean>(false);
  const [activeTrialCase, setActiveTrialCase] = useState<ClinicalCase | null>(null);
  const isSavingTrialCaseRef = useRef<boolean>(false);
  // Last authenticated UID seen by onAuthStateChanged (detects direct A -> B switches).
  const lastAuthUidRef = useRef<string | null>(null);

  // Single entry point for creating/updating the in-memory trial case.
  // Stamps the CURRENT authenticated UID on the case at creation time.
  // Refuses (never reassigns) a case already owned by a different account,
  // and refuses to create a trial case when nobody is signed in.
  const assignActiveTrialCase = (trialCase: ClinicalCase): boolean => {
    const uid = auth.currentUser?.uid || null;
    const existingOwner = (trialCase as any).trialOwnerUid || null;
    if (!uid) {
      console.warn("assignActiveTrialCase: no authenticated user; trial case not kept.");
      return false;
    }
    if (existingOwner && existingOwner !== uid) {
      console.warn("assignActiveTrialCase: trial case belongs to another account; refused.");
      return false;
    }
    (trialCase as any).trialOwnerUid = uid;
    setActiveTrialCase(trialCase);
    return true;
  };

  const isVerifiedTeamUser = Boolean(
    selfMembership &&
    isActiveMembershipStatus(String(selfMembership.status || "")) &&
    selfMembership.membershipVerified === true &&
    (selfMembership.hospitalId || selfMembership.hospital)
  );

  const isProfileComplete = isClinicalProfileComplete(profile, erPhysicalBedCapacity);
  // Once a profile has been saved it stays done. New required fields added in later
  // updates never lock existing doctors out again (they are asked softly, not blocked).
  const isProfileGateCleared = isProfileComplete || (profile as any)?.onboardingComplete === true;
    // Trial / paywall: only decides whether NEW cases and log book entries may be started.
  const [showPaywall, setShowPaywall] = useState<boolean>(false);
  // Rota: "rota updated" notice and a ping 30 minutes before each of this doctor's shifts (while ErMate is open).
  useRotaShiftAlerts(!!auth.currentUser && !!profile, triggerNotification);
    useTeamNotifications(!!auth.currentUser && !!profile, triggerNotification);
  const access = computeAccess({
    accountCreatedAt: auth.currentUser?.metadata?.creationTime,
    email: profile?.email || auth.currentUser?.email,
    subscriptionTier: profile?.subscriptionTier,
    tierExpiresAt: profile?.tierExpiresAt,
   coveredByTeam: isVerifiedTeamUser && hospitalSubscription?.active === true,
    // ₹300 Team plan seat (server-written on team_members/{uid}); only while the membership is active and verified.
    teamPlanUntil: isVerifiedTeamUser ? selfMembership?.teamPlanUntil : undefined,
    // The doctor's own ₹300 seat — kept even after leaving or changing team.
    selfSeatUntil: (profile as any)?.selfSeatUntil,
  });
  // Free/Pro (26 Nov 2026): share access with every screen (ER Guide, Handover, ICU, Learn, Analytics).
  useEffect(() => { publishAccess(access); }, [access.state, access.isPro, access.daysLeft]);
 // Trial reminder pop-up (14, 7, 3, 1 days left and when it ends). Once per milestone per device.
  const [trialPopupOpen, setTrialPopupOpen] = useState<boolean>(false);
  const trialMs = trialMilestone(access);
  const trialUid = auth.currentUser?.uid || "";
  const trialToday = new Date().toISOString().slice(0, 10);
  useEffect(() => {
    if (!profile || !trialUid || trialMs === null) return;
    try {
      if (shouldShowTrialPopup(localStorage, trialUid, trialMs, trialToday)) {
        setTrialPopupOpen(true);
        triggerNotification(trialPopupText(trialMs, access.daysLeft, access.endsAt).title + (trialMs === 0 ? "" : `: ${access.daysLeft} day${access.daysLeft === 1 ? "" : "s"} left`), "Tap to see plans.", trialMs === 0 ? "warning" : "info", "more");
      }
    } catch { /* storage blocked */ }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!profile, trialUid, trialMs]);
  const closeTrialPopup = (how: "seen" | "snooze") => {
    if (trialMs !== null && trialUid) { try { markTrialPopup(localStorage, trialUid, trialMs, how, trialToday); } catch { /* ignore */ } }
    setTrialPopupOpen(false);
  };
  /** Returns true when a new case may start; otherwise opens the paywall. */
  const guardNewCase = (): boolean => {
    if (access.canCreate) return true;
    setShowPaywall(true);
    return false;
  };

// Auth state listener with real-time UserProfile sync.
//
// SECURITY:
// - Firebase Auth establishes identity.
// - users/{uid} is profile/display state, not membership authority.
// - Hospital/team authority comes from trusted team_members/backend flows.
// - Missing profiles are created atomically so signup and auth bootstrap
//   cannot overwrite each other.
useEffect(() => {
  let unsubscribeProfile:
    (() => void) | null = null;

  /*
   * Prevent an older asynchronous auth callback
   * from changing state after Firebase identity
   * has already changed.
   */
  let authGeneration = 0;

  const unsubscribeAuth =
    onAuthStateChanged(
      auth,
      async (user) => {
        const generation =
          ++authGeneration;

        /*
         * Remove any listener belonging to the
         * previously authenticated user.
         */
        if (unsubscribeProfile) {
          listenerDiagnostics.trackUnsubscribe("user_profile");
          unsubscribeProfile();
          unsubscribeProfile = null;
        }

        setAuthLoading(true);

        /*
         * Firebase says there is no signed-in user.
         */
        if (!user) {
          const previousUid = lastAuthUidRef.current;
          lastAuthUidRef.current = null;
          setIsLoggedIn(false);
          clearAccountScopedState(previousUid);

          setAuthLoading(false);
          return;
        }

        /*
         * Direct identity switch (A -> B without a sign-out event):
         * drop every account-specific in-memory state from the previous user.
         */
        if (lastAuthUidRef.current && lastAuthUidRef.current !== user.uid) {
          clearAccountScopedState(lastAuthUidRef.current);
        }
        lastAuthUidRef.current = user.uid;
        // Handover cache must never be shown to a different account.
        try {
          if (enforceHandoverCacheOwner(localStorage, user.uid).clearedQuickPaste) {
            setQuickPasteList([]);
          }
        } catch (storageErr) {
          console.warn("Unable to verify handover cache owner:", storageErr);
        }

        const authenticatedEmail =
          String(user.email || "")
            .trim()
            .toLowerCase();

        /*
         * ErMate requires an authenticated email
         * identity.
         *
         * Never fabricate doctor@ermate.in or another
         * identity if Firebase supplies no email.
         */
        if (!authenticatedEmail) {
          console.warn(
            "Authenticated Firebase user has no email address."
          );

          /*
           * Do not leave Firebase authenticated while
           * showing the ErMate login screen.
           */
          await signOut(auth).catch(
            () => undefined
          );

          setIsLoggedIn(false);
          setProfile(null as any);
          setAuthLoading(false);

          return;
        }

        const profileDocRef =
          doc(
            db,
            "users",
            user.uid
          );

        const rawName =
          String(
            user.displayName ||
            authenticatedEmail.split("@")[0] ||
            "Doctor"
          ).trim();

        const formattedName =
          rawName.startsWith("Dr.")
            ? rawName
            : `Dr. ${rawName}`;

        /*
         * Safe standalone defaults only.
         *
         * These values grant:
         * - no hospital membership
         * - no HOD/leadership authority
         * - no paid entitlement
         */
        const safeInitialProfile:
          UserProfile = {
          name: formattedName,
          email: authenticatedEmail,

          role: "EM Resident",
          hospital: "",

          aiCredits: 100,
          streak: 1,

          subscriptionTier:
            "Free Standard"
        };

        let currentProfile:
          UserProfile;

        try {
          /*
           * Atomic CREATE-IF-MISSING.
           *
           * Signup may be writing users/{uid} at
           * almost exactly the same time that
           * onAuthStateChanged runs.
           *
           * The transaction re-checks the document
           * before writing, so App.tsx cannot overwrite
           * a profile SignUpView just created.
           */
          currentProfile =
            await runTransaction(
              db,
              async (transaction) => {
                const latestSnap =
                  await transaction.get(
                    profileDocRef
                  );

                if (
                  latestSnap.exists()
                ) {
                  return latestSnap.data() as UserProfile;
                }

                transaction.set(
                  profileDocRef,
                  safeInitialProfile,
                  {
                    merge: true
                  }
                );

                return safeInitialProfile;
              }
            );

          /*
           * Ignore stale asynchronous results if the
           * Firebase identity changed meanwhile.
           */
          if (
            generation !== authGeneration
          ) {
            return;
          }

          setProfile(
            currentProfile
          );

          setIsLoggedIn(true);
        } catch (err) {
          console.warn(
            "Profile bootstrap unavailable; using safe local fallback:",
            err
          );

          if (
            generation !== authGeneration
          ) {
            return;
          }

          /*
           * Local fallback only.
           *
           * It does not grant hospital membership
           * or backend permissions.
           */
          currentProfile =
            safeInitialProfile;

          setProfile(
            currentProfile
          );

          setIsLoggedIn(true);
        }

        if (
          generation !== authGeneration
        ) {
          return;
        }

        /*
         * Real-time UserProfile listener.
         */
        listenerDiagnostics.trackSubscribe("user_profile");
        unsubscribeProfile =
          onSnapshot(
            profileDocRef,

            (snapshot) => {
              if (
                generation !==
                authGeneration
              ) {
                return;
              }

              if (
                !snapshot.exists()
              ) {
                return;
              }

              const data = snapshot.data() as (UserProfile & {
                teamAddedNotification?: {
                  title: string;
                  message: string;
                  timestamp: string;
                  acknowledged: boolean;
                };
              });

              if (
                data.teamAddedNotification &&
                !data.teamAddedNotification
                  .acknowledged
              ) {
                triggerNotification(
                  data.teamAddedNotification
                    .title,

                  data.teamAddedNotification
                    .message,

                  "success"
                );

                /*
                 * Notification acknowledgement changes
                 * no membership/authority fields.
                 */
                updateDoc(
                  profileDocRef,
                  {
                    "teamAddedNotification.acknowledged":
                      true
                  }
                ).catch((error) => {
                  console.warn(
                    "Error acknowledging team notification:",
                    error
                  );
                });
              }

              setProfile(data);
              if (
                typeof (data as any)?.erPhysicalBedCapacity === "number" &&
                (data as any).erPhysicalBedCapacity > 0
              ) {
                setErPhysicalBedCapacity(prev => prev ?? (data as any).erPhysicalBedCapacity);
              }
            },

            (error) => {
              if (
                generation !==
                authGeneration
              ) {
                return;
              }

              console.warn(
                "Profile onSnapshot unavailable:",
                error?.message ||
                error
              );
            }
          );

        setAuthLoading(false);
      }
    );

  return () => {
    authGeneration++;

    unsubscribeAuth();

    if (unsubscribeProfile) {
      listenerDiagnostics.trackUnsubscribe("user_profile");
      unsubscribeProfile();
      unsubscribeProfile = null;
    }
  };
}, []);

  // A2: Restore invitation after email verification / login on the same device
  useEffect(() => {
    if (!isLoggedIn || !auth.currentUser) return;
    if (typeof sessionStorage === "undefined") return;
const stored = loadPendingInvite();
 
    if (stored && stored.token.trim()) {
      const cleanToken = stored.token.trim();
      previewInvite(cleanToken)
        .then((result) => {
          if (result.ok) {
            setActiveInviteToken(cleanToken);
            setInitialHospital(result.card.hospitalName || result.card.teamName);
          } else if (result.ok === false && result.kind === "invalid") {
            // Invalid, expired, revoked, or used up — the server said so
            clearPendingInvite();
            setActiveInviteToken("");
            setInitialHospital("");
          } else {
            setActiveInviteToken(cleanToken); // network trouble: keep the link; the join screen retries
          }
        })
        .catch((err) => {
          console.warn("Could not revalidate pending invite on login:", err?.message || err);
        });
    }
  }, [isLoggedIn]);
  // ErMate Teams launch: one in-app notification per doctor (kept in the bell list, shown once per device)
  useEffect(() => {
    if (!isLoggedIn || !profile?.email) return;
    const key = `ermate_teams_launch_notice_v1_${String(profile.email).trim().toLowerCase()}`;
    try {
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, "1");
    } catch {
      return;
    }
    triggerNotification(
      "ErMate Teams are here",
      "Create your hospital team or join one with an invite link. Share your rota and work together. Open More, then Open Team Roster.",
      "info",
      "team"
    );
  }, [isLoggedIn, profile?.email]);
  // B3 & B6: 24-Hour Incomplete Case Soft-Archive Engine (Never Hard-Delete)
  useEffect(() => {
    if (!isLoggedIn || !cases || cases.length === 0) return;

    const runArchiveAudit = async () => {
      const now = new Date();
      const eligibleCases = cases.filter((c) => isCaseEligibleFor24hArchive(c, now));
      if (eligibleCases.length === 0) return;

      for (const c of eligibleCases) {
        if (processedArchiveIdsRef.current.has(c.id)) continue;
        processedArchiveIdsRef.current.add(c.id);

        try {
          // Residual R2: re-read the case inside a transaction and archive only if it is STILL eligible
          // (someone may have documented on it, set a disposition or archived it since this copy was loaded).
          const r = await archiveIfStillEligible((fn) => runTransaction(db, fn as any), doc(db, "cases", c.id), c.id, now);
          if (!r.archived) { processedArchiveIdsRef.current.delete(c.id); continue; } // re-checked on a later pass
          setCases((prev) =>
            prev.map((existing) => (existing.id === c.id ? { ...existing, ...r.fields } : existing))
          );
        } catch (err) {
          console.error("Failed to soft-archive case:", c.id, err);
          processedArchiveIdsRef.current.delete(c.id);
        }
      }
    };

    runArchiveAudit();
    const interval = setInterval(runArchiveAudit, 60000);
    return () => clearInterval(interval);
  }, [isLoggedIn, cases]);

  // Real-time Firestore sync for cases & handovers when logged in
  useEffect(() => {
    if (!isLoggedIn || !profile) return;

    isInitialCases.current = true;
    isInitialHandovers.current = true;

    const isPlatformAdmin = (profile?.email || auth.currentUser?.email || "").toLowerCase().trim() === "varahgrp@gmail.com";
    const hasActiveHospitalTeam = Boolean(
      selfMembership &&
      isActiveMembershipStatus(String(selfMembership.status || "")) &&
      selfMembership.membershipVerified === true &&
      (selfMembership.hospitalId || selfMembership.hospital)
    );

    const userHospital = hasActiveHospitalTeam
      ? String(selfMembership.hospitalId || selfMembership.hospital || "").trim()
      : (isPlatformAdmin ? (profile.hospital || "").trim() : "");
    const userHospitalLower = userHospital.toLowerCase();
    const docName = (profile.name || "").startsWith("Dr. ") ? profile.name : `Dr. ${profile.name || "Physician"}`;

    // Stream Cases:
    // Hospital team members stream hospital cases.
    // Individual users stream strictly their own personal cases (where ownerUid == currentUser.uid).
    // Firestore only allows a query when the rules can be proven from the query's
    // own constraints. canAccessCase() branches on workspaceType, so every case query
    // must constrain workspaceType + the owning key (ownerUid / hospitalId).
    const teamHospitalId = hasActiveHospitalTeam ? String(selfMembership?.hospitalId || "").trim() : "";
    // 3 Dec 2026 — cross-device sync package: ONE authorised query plan (src/utils/caseRetrieval.ts) shared by
    // this live listener and manual refresh. A team account ALSO streams its own personal cases, so cases saved
    // before joining the team (workspaceType "individual" + ownerUid) never vanish. Each query keeps its own last
    // good result: a failing query never empties the registry. De-duplicated by Firestore document id only.
    const caseCtx: CaseAccessContext = {
      uid: auth.currentUser?.uid || null,
      email: (profile.email || auth.currentUser?.email || "").trim().toLowerCase(),
      hasActiveHospitalTeam,
      teamHospitalId,
      teamHospitalName: hasActiveHospitalTeam ? userHospital : "",
      isPlatformAdmin,
    };
    const plan = caseQueryPlan(caseCtx);
    const epoch = ++caseStreamEpochRef.current;          // stale callbacks from a previous account/workspace are ignored
    const previousUid = caseCtxRef.current?.uid ?? null;
    caseCtxRef.current = caseCtx;
    casePartsRef.current = {};
    setCaseSync({ ...EMPTY_SYNC_STATUS });
    if (previousUid !== caseCtx.uid) setCases([]); // another account: never show its cases here
    const publishCases = () => {
      if (epoch !== caseStreamEpochRef.current) return;
      setCases(mergeCaseParts(casePartsRef.current));
    };
    const noteMeta = (key: CaseQueryKey, fromCache: boolean, pending: boolean) => {
      if (epoch !== caseStreamEpochRef.current) return;
      setCaseSync((prev) => {
        const fc = { ...prev.fromCache, [key]: fromCache };
        const errors = { ...prev.errors };
        delete errors[key];
        const allServer = plan.every((p) => fc[p.key] === false);
        return { fromCache: fc, errors, pendingWrites: pending, lastServerConfirmedAt: allServer ? new Date().toISOString() : prev.lastServerConfirmedAt };
      });
    };
    const noteError = (key: CaseQueryKey, error: any) => {
      if (epoch !== caseStreamEpochRef.current) return;
      setCaseSync((prev) => ({ ...prev, errors: { ...prev.errors, [key]: String(error?.code || error?.message || "unavailable") } }));
    };
    const toQuery = (spec: CaseQuerySpec) => query(collection(db, "cases"), ...spec.where.map(([f, op, v]) => where(f, op, v)));

    // Extra queries (a team account's own personal cases)
    const extraUnsubs = plan.slice(1).map((spec) => {
      listenerDiagnostics.trackSubscribe(`cases_${spec.key}`);
      return onSnapshot(toQuery(spec), { includeMetadataChanges: true }, (snap) => {
        if (epoch !== caseStreamEpochRef.current) return;
        const loaded = snap.docs.map((d) => withoutIdentity(d.data() as ClinicalCase));
        casePartsRef.current = { ...casePartsRef.current, [spec.key]: filterAuthorizedCases(loaded, spec.key, caseCtx) };
        noteMeta(spec.key, snap.metadata.fromCache, snap.metadata.hasPendingWrites);
        publishCases();
      }, (error) => noteError(spec.key, error));
    });
    const unsubscribePersonalCases = () => extraUnsubs.forEach((u) => u());
    const mainSpec = plan[0];

    listenerDiagnostics.trackSubscribe("cases");
    const unsubscribeCases = !mainSpec ? () => {} : onSnapshot(toQuery(mainSpec), { includeMetadataChanges: true }, async (snapshot) => {
      if (epoch !== caseStreamEpochRef.current) return;
      const loadedCases: ClinicalCase[] = [];
      snapshot.forEach((doc) => {
        // No patient name / UHID is kept: the bed label stands in (see lib/patientIdentity.ts)
        loadedCases.push(withoutIdentity(doc.data() as ClinicalCase));
      });
      noteMeta(mainSpec.key, snapshot.metadata.fromCache, snapshot.metadata.hasPendingWrites);
      const filteredCases = filterAuthorizedCases(loadedCases, mainSpec.key, caseCtx);

        const uniqueMap = new Map<string, ClinicalCase>();
        filteredCases.forEach(c => {
          if (c && c.id && !uniqueMap.has(c.id)) {
            uniqueMap.set(c.id, c);
          }
        });
        casePartsRef.current = { ...casePartsRef.current, [mainSpec.key]: Array.from(uniqueMap.values()) };
        publishCases();

        // MATE Events: re-check alerts for cases that were added or changed (ids only). // ← NEW
        // Initial load: active cases only. Later: any changed case (so discharge/normal readings close alerts). // ← NEW
        try { // ← NEW
          const mateIds = snapshot.docChanges() // ← NEW
            .filter((ch) => ch.type !== "removed") // ← NEW
            .map((ch) => ch.doc.data() as ClinicalCase) // ← NEW
            .filter((c) => c && c.id && uniqueMap.has(c.id)) // ← NEW
            .filter((c) => !isInitialCases.current || (c.status !== "Discharged" && !(c as any).archivedAt)) // ← NEW
            .map((c) => c.id); // ← NEW
          if (mateIds.length) queueCaseSync(mateIds); // ← NEW
        } catch { /* MATE must never break the cases list */ } // ← NEW

        // Real-time alert for updates made by other users
        if (!isInitialCases.current) {
          snapshot.docChanges().forEach((change) => {
            const data = change.doc.data() as ClinicalCase;
            const caseHospital = (data.hospital || "").trim().toLowerCase();
            const isOurHospital = caseHospital === userHospitalLower;
            const isByOtherDoctor = data.doctorEmail !== profile.email;

            if (isOurHospital && isByOtherDoctor) {
              if (change.type === "added") {
                triggerNotification(
                  "New ER Patient Admitted",
                  `Patient ${data.patient.name} (${data.id}) was admitted by ${data.doctorName || "another clinician"}.`,
                  "success"
                );
              } else if (change.type === "modified") {
                triggerNotification(
                  "Patient Case Updated",
                  `Patient file for ${data.patient.name} (${data.id}) was updated by ${data.doctorName || "another clinician"}.`,
                  "info"
                );
              } else if (change.type === "removed") {
                triggerNotification(
                  "Patient Case Removed",
                  `Patient file for ${data.patient.name} (${data.id}) was removed.`,
                  "warning"
                );
              }
            }
          });
        }
        isInitialCases.current = false;
    }, (error) => {
      noteError(mainSpec.key, error); // the other queries' cases stay on screen
      handleFirestoreError(error, OperationType.LIST, "cases");
    });

    // Stream Handovers
    const handoversQuery = (hasActiveHospitalTeam && userHospital)
      ? query(collection(db, "handovers"), where("hospital", "==", userHospital))
      : (profile.email ? query(collection(db, "handovers"), where("senderEmail", "==", profile.email)) : collection(db, "handovers"));
    listenerDiagnostics.trackSubscribe("handovers");
    const unsubscribeHandovers = onSnapshot(handoversQuery, async (snapshot) => {
      const loadedHandovers: HandoverRecord[] = [];
      snapshot.forEach((doc) => {
        loadedHandovers.push(doc.data() as HandoverRecord);
      });
      
      const filteredHandovers = loadedHandovers.filter(h => {
        const handoverHospital = (h.hospital || "").trim().toLowerCase();
        const currentEmail = (profile.email || auth.currentUser?.email || "").trim().toLowerCase();
        const senderEmail = (h.senderEmail || "").trim().toLowerCase();
        return (userHospitalLower && handoverHospital === userHospitalLower) || (currentEmail && senderEmail === currentEmail);
      });

      setHandovers(filteredHandovers.sort((a, b) => b.id.localeCompare(a.id)));

        // Real-time alert for updates made by other users
        if (!isInitialHandovers.current) {
          snapshot.docChanges().forEach((change) => {
            const data = change.doc.data() as HandoverRecord;
            const handoverHospital = (data.hospital || "").trim().toLowerCase();
            const isOurHospital = handoverHospital === userHospitalLower;

            if (isOurHospital) {
              if (change.type === "added" && data.senderEmail !== profile.email) {
                triggerNotification(
                  "New Shift Handover Received",
                  `A new shift handover (${data.id}) was sent by ${data.senderName}.`,
                  "success"
                );
              } else if (change.type === "modified") {
                if (data.acknowledgedBy && data.acknowledgedBy !== profile.name) {
                  triggerNotification(
                    "Handover Acknowledged",
                    `Shift handover ${data.id} was acknowledged by ${data.acknowledgedBy}.`,
                    "info"
                  );
                  // Auto-resolve notifications relating to this shift handover
                  setNotifications(prev => prev.map(n =>
                    (n.title.toLowerCase().includes("handover") && n.message.includes(data.id))
                      ? { ...n, resolved: true, resolvedAt: new Date().toISOString() }
                      : n
                  ));
                }
              }
            }
          });
        }
        isInitialHandovers.current = false;
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, "handovers");
    });

    // Stream Quick Paste Patients (Synced Handover Roster across Desktop and Mobile)
    const quickPasteQuery = userHospital ? query(collection(db, "quick_paste_patients"), where("hospital", "==", userHospital)) : (profile.email ? query(collection(db, "quick_paste_patients"), where("createdByEmail", "==", profile.email)) : collection(db, "quick_paste_patients"));
    listenerDiagnostics.trackSubscribe("quick_paste_patients");
    const unsubscribeQuickPaste = onSnapshot(quickPasteQuery, async (snapshot) => {
      const loadedQuickPaste: QuickPastePatient[] = [];
      snapshot.forEach((docSnap) => {
        const data = docSnap.data() as QuickPastePatient;
        loadedQuickPaste.push({
          ...data,
          id: data.id || docSnap.id
        });
      });

      const filteredQuickPaste = loadedQuickPaste.filter(item => {
        const itemHospital = (item.hospital || "").trim().toLowerCase();
        const itemEmail = (item.createdByEmail || "").trim().toLowerCase();
        const currentEmail = (profile.email || auth.currentUser?.email || "").trim().toLowerCase();
        return (userHospitalLower && itemHospital === userHospitalLower) || (currentEmail && itemEmail === currentEmail) || (!item.hospital && !item.createdByEmail);
      });

      filteredQuickPaste.sort((a, b) => (b.updatedAt || b.id || "").localeCompare(a.updatedAt || a.id || ""));
      setQuickPasteList(filteredQuickPaste);
      localStorage.setItem("ermate_quick_paste_list", JSON.stringify(filteredQuickPaste));

      if (filteredQuickPaste.length === 0 && !profileRef.current?.hospital) {
        // Seed initial or local items to Firestore if first time
        const currentItems = quickPasteListRef.current.length > 0 ? quickPasteListRef.current : DEFAULT_QUICK_PASTE_PATIENTS;
        for (const item of currentItems) {
         const itemToSave = {
  ...item,

  // Independent-workspace seed.
  // Creator identity must come from Firebase Auth.
  hospital: profile.hospital || "",

  createdByUid:
    auth.currentUser?.uid || "",

  createdByEmail:
    auth.currentUser?.email ||
    profile.email ||
    "",

  updatedAt:
    new Date().toISOString()
};
          try {
            await setDoc(doc(db, "quick_paste_patients", itemToSave.id), itemToSave);
          } catch (err) {
            console.error("Error seeding quick paste patient to Firestore:", err);
          }
        }
        if (auth.currentUser) {
          try {
            await updateDoc(doc(db, "users", auth.currentUser.uid), { seededQuickPaste: true });
          } catch (e) {
            console.warn("Error updating seededQuickPaste:", e);
          }
        }
      }
    }, (error) => {
      console.error("Error streaming quick paste patients:", error);
    });

    /// Stream Team Members
// Canonical verified membership only.
// Firestore live stream + authenticated backend recovery.

let unsubscribeTeam: () => void = () => {};

const rosterUid = auth.currentUser?.uid || "";

const rosterTeamId = String(
  selfMembership?.hospitalId ||
  selfMembership?.teamId ||
  ""
).trim();

if (
  hasActiveHospitalTeam &&
  rosterUid &&
  rosterTeamId
) {
  let disposed = false;
  let recoveryRunning = false;
  let revision = 0;

  let recoveryTimer:
    ReturnType<typeof setInterval> | null = null;

  const stillCurrent = () =>
    !disposed &&
    auth.currentUser?.uid === rosterUid;

  const stopRecovery = () => {
    if (recoveryTimer !== null) {
      clearInterval(recoveryTimer);
      recoveryTimer = null;
    }
  };

  const recoverRoster = async () => {
    if (!stillCurrent() || recoveryRunning) return;

    recoveryRunning = true;
    const requestRevision = revision;

    try {
      const result = await getMyTeam();

      if (
        !stillCurrent() ||
        requestRevision !== revision
      ) {
        return;
      }

      if (result.loadError) {
        throw new Error(
          "Could not synchronize team membership."
        );
      }

      if (
        result.hasTeam !== true ||
        String(result.team?.id || "") !== rosterTeamId
      ) {
        throw new Error(
          "Your current team membership could not be confirmed."
        );
      }

      const members = Array.isArray(result.members)
        ? result.members
        : [];

      const pending =
        result.isTeamAdmin === true &&
        Array.isArray(result.pendingRequests)
          ? result.pendingRequests
          : [];

      const rows = [...members, ...pending];

      const safeRows = rows.filter((m: any) => {
        if (
          String(m.hospitalId || m.teamId || "") !==
          rosterTeamId
        ) {
          return false;
        }

        if (isActiveMembershipStatus(m.status)) {
          return m.membershipVerified === true;
        }

        return (
          result.isTeamAdmin === true &&
          isPendingApprovalStatus(m.status)
        );
      });

      const uniqueRows = Array.from(
        new Map(
          safeRows.map((m: any) => [m.id, m])
        ).values()
      ) as TeamMember[];

      setTeamMembers(uniqueRows);
      setTeamRosterSyncMessage(null);

    } catch (error) {
      if (
        !stillCurrent() ||
        requestRevision !== revision
      ) {
        return;
      }

      // Do not retain potentially unauthorized roster data.
      // Do not present this as a confirmed empty team.
      setTeamMembers([]);

      setTeamRosterSyncMessage(
        "Unable to synchronize your team. Retrying automatically."
      );

      console.warn(
        "Team roster recovery failed:",
        error instanceof Error
          ? error.message
          : "Unknown error"
      );

    } finally {
      recoveryRunning = false;
    }
  };

  const startRecovery = () => {
    if (!stillCurrent()) return;

    void recoverRoster();

    if (recoveryTimer === null) {
      recoveryTimer = setInterval(() => {
        void recoverRoster();
      }, 30000);
    }
  };

  const canReviewPending =
    selfMembership?.isTeamAdmin === true ||
    selfMembership?.isAdmin === true ||
    selfMembership?.teamRole === "admin" ||
    [
      "hod",
      "hod / department lead",
      "hod / shift lead"
    ].includes(
      String(selfMembership?.role || "")
        .trim()
        .toLowerCase()
    );

  setTeamMembers([]);
  setTeamRosterSyncMessage(
    "Synchronizing your team…"
  );

  const teamQuery = query(
    collection(db, "team_members"),
    where("hospitalId", "==", rosterTeamId)
  );

  listenerDiagnostics.trackSubscribe(
    "team_members"
  );

  const unsub = onSnapshot(
    teamQuery,

    { includeMetadataChanges: true },

    (snapshot) => {
      if (!stillCurrent()) return;

      // Cached data cannot establish current membership.
      if (snapshot.metadata.fromCache) {
        setTeamRosterSyncMessage(
          "Checking the latest team membership…"
        );

        startRecovery();
        return;
      }

      // Invalidate any older recovery response.
      revision++;
      stopRecovery();

      const loadedTeam: TeamMember[] = [];

      snapshot.forEach((docSnap) => {
        const data = docSnap.data() as TeamMember;

        if (
          String(data.hospitalId || "") !==
          rosterTeamId
        ) {
          return;
        }

        const active =
          isActiveMembershipStatus(data.status) &&
          data.membershipVerified === true;

        const pending =
          canReviewPending &&
          isPendingApprovalStatus(data.status);

        if (!active && !pending) return;

        loadedTeam.push({
          ...data,
          id: docSnap.id
        });
      });

      // The current verified member must exist
      // in their own authoritative roster.
      const selfPresent = loadedTeam.some(
        (m) =>
          m.id === rosterUid &&
          m.membershipVerified === true &&
          isActiveMembershipStatus(m.status)
      );

      if (!selfPresent) {
        setTeamMembers([]);
        setTeamRosterSyncMessage(
          "Confirming team membership…"
        );

        startRecovery();
        return;
      }

      setTeamMembers(loadedTeam);
      setTeamRosterSyncMessage(null);
    },

    (error) => {
      if (!stillCurrent()) return;

      revision++;

      console.warn(
        "Team members listener unavailable:",
        error?.message || error
      );

      // Fail closed until backend revalidates membership.
      setTeamMembers([]);

      setTeamRosterSyncMessage(
        "Reconnecting to your team…"
      );

      startRecovery();
    }
  );

  unsubscribeTeam = () => {
    disposed = true;
    revision++;

    stopRecovery();

    listenerDiagnostics.trackUnsubscribe(
      "team_members"
    );

    unsub();
  };

} else {
  setTeamMembers([]);

  setTeamRosterSyncMessage(
    hasActiveHospitalTeam
      ? "Canonical team identity is missing. Contact ErMate support."
      : null
  );
}

    // Stream Hospital Subscription & Shifts Configuration
    let unsubscribeSub: () => void = () => {};
    let unsubscribeShifts: () => void = () => {};
    let unsubscribeShiftMembership: () => void = () => {};
    let activeShiftsHospitalId: string | null = null;

    const hospitalSlug = userHospitalLower.replace(/[^a-z0-9]/g, "-").replace(/^-+|-+$/g, "");
    if (hospitalSlug && hospitalSlug.trim().length > 0) {
      const subDocRef = doc(db, "hospital_subscriptions", hospitalSlug);
      listenerDiagnostics.trackSubscribe("hospital_subscriptions");
      const unsub = onSnapshot(
        subDocRef,
        (snapshot) => {
          if (snapshot.exists()) {
            const data = snapshot.data();

            setHospitalSubscription({
              active: data.active === true,
              subscriptionTier:
                data.subscriptionTier || "Free Standard"
            });
          } else {
            // READ-ONLY client:
            // Hospital subscriptions are created/activated only by trusted
            // backend/admin workflows. The browser must never self-create one.
            setHospitalSubscription(null);
          }
        },
        (error) => {
          console.warn(
            "Subscription onSnapshot unavailable:",
            error?.message || error
          );

          setHospitalSubscription(null);
        }
      );
      unsubscribeSub = () => {
        listenerDiagnostics.trackUnsubscribe("hospital_subscriptions");
        unsub();
      };
    } else {
      setHospitalSubscription(null);
    }

    // Hospital shift configuration must follow the canonical
    // team_members/{uid} membership, never users/{uid}.hospital.
    if (auth.currentUser) {
      const selfMembershipRef = doc(
        db,
        "team_members",
        auth.currentUser.uid
      );

      listenerDiagnostics.trackSubscribe("team_members_self");
      const unsubShiftMembership = onSnapshot(
        selfMembershipRef,
        (memberSnapshot) => {
          if (!memberSnapshot.exists()) {
            setMyJoinRequest(null);
            activeShiftsHospitalId = null;
            unsubscribeShifts();
            unsubscribeShifts = () => {};
            setSelfMembership((prev: any) => (prev === null ? prev : null));
            setShifts(ROTA_SHIFTS);
            // No verified team: individual capacity comes from users/{uid}, never wiped here.
            setErPhysicalBedCapacity(getIndividualBedCapacity());
            return;
          }

          const membership = memberSnapshot.data() as any;

          const membershipStatus =
            String(membership.status || "");

          const isActiveMembership =
            isActiveMembershipStatus(membershipStatus);

          const isVerifiedMembership =
            membership.membershipVerified === true;

          if (isPendingApprovalStatus(membershipStatus)) {
            const teamName = String(membership.teamName || membership.hospitalName || membership.hospital || "").trim();
            setMyJoinRequest((prev) => (prev && prev.teamName === teamName ? prev : { teamName }));
          } else {
            setMyJoinRequest((prev) => (prev === null ? prev : null));
          }

          const trustedHospitalId =
            typeof membership.hospitalId === "string" &&
            membership.hospitalId.trim()
              ? membership.hospitalId.trim()
              : (
                  typeof membership.hospital === "string"
                    ? membership.hospital.trim()
                    : ""
                );

          if (
            !isActiveMembership ||
            !trustedHospitalId
          ) {
            activeShiftsHospitalId = null;
            unsubscribeShifts();
            unsubscribeShifts = () => {};
            setSelfMembership((prev: any) => (prev === null ? prev : null));
            setShifts(ROTA_SHIFTS);
            // No verified team: individual capacity comes from users/{uid}, never wiped here.
            setErPhysicalBedCapacity(getIndividualBedCapacity());
            return;
          }

          setSelfMembership((prev: any) => {
            if (!prev) return membership;
            const prevHospitalId = typeof prev.hospitalId === "string" ? prev.hospitalId.trim() : "";
            const nextHospitalId = typeof membership.hospitalId === "string" ? membership.hospitalId.trim() : "";
            const prevHospital = typeof prev.hospital === "string" ? prev.hospital.trim() : "";
            const nextHospital = typeof membership.hospital === "string" ? membership.hospital.trim() : "";
            const prevStatus = String(prev.status || "");
            const nextStatus = String(membership.status || "");
            const prevVerified = prev.membershipVerified === true;
            const nextVerified = membership.membershipVerified === true;
            const prevRole = prev.role || null;
            const nextRole = membership.role || null;
            const prevIsAdmin = prev.isTeamAdmin === true;
            const nextIsAdmin = membership.isTeamAdmin === true;
            const prevDept = prev.department || "";
            const nextDept = membership.department || "";

            if (
              prevHospitalId === nextHospitalId &&
              prevHospital === nextHospital &&
              prevStatus === nextStatus &&
              prevVerified === nextVerified &&
              prevRole === nextRole &&
             prevIsAdmin === nextIsAdmin &&
prevDept === nextDept &&
String(prev.teamId || "") ===
  String(membership.teamId || "") &&
String(prev.teamRole || "") ===
  String(membership.teamRole || "") &&
(prev.isAdmin === true) ===
  (membership.isAdmin === true) &&
(prev.isRotaManager === true) ===
  (membership.isRotaManager === true) &&
(prev.rotaManager === true) ===
  (membership.rotaManager === true) &&
              // ₹300 Team plan: a new payment must reach the screen without a reload.
              String(prev.teamPlanUntil || "") === String(membership.teamPlanUntil || "")
            ) {
              return prev;
            }
            return membership;
          });

          // Only unsubscribe and resubscribe if effective trusted hospital ID changed
          if (activeShiftsHospitalId !== trustedHospitalId) {
            activeShiftsHospitalId = trustedHospitalId;
            unsubscribeShifts();
            unsubscribeShifts = () => {};

            const shiftDocRef = doc(
              db,
              "hospital_shifts",
              trustedHospitalId
            );

            listenerDiagnostics.trackSubscribe("hospital_shifts");
            const unsubShiftsInner = onSnapshot(
              shiftDocRef,
              (snapshot) => {
                if (!snapshot.exists()) {
                  setShifts(ROTA_SHIFTS);
                  setErPhysicalBedCapacity(null);
                  return;
                }

                const data = snapshot.data();

                if (Array.isArray(data.shifts)) {
                  setShifts(data.shifts);
                } else {
                  setShifts(ROTA_SHIFTS);
                }

                const storedCapacity = Number(data.erPhysicalBedCapacity);
                if (
                  Number.isInteger(storedCapacity) &&
                  storedCapacity > 0
                ) {
                  setErPhysicalBedCapacity(storedCapacity);
                } else {
                  setErPhysicalBedCapacity(null);
                }
              },
              (error) => {
                console.error(
                  "Error fetching hospital shifts:",
                  error
                );

                setShifts(ROTA_SHIFTS);
                setErPhysicalBedCapacity(null);
              }
            );
            unsubscribeShifts = () => {
              activeShiftsHospitalId = null;
              listenerDiagnostics.trackUnsubscribe("hospital_shifts");
              unsubShiftsInner();
            };
          }
        },
        (error) => {
          console.warn(
            "Trusted membership unavailable for shifts:",
            error?.message || error
          );

          activeShiftsHospitalId = null;
          unsubscribeShifts();
          unsubscribeShifts = () => {};
          setSelfMembership((prev: any) => (prev === null ? prev : null));
          setMyJoinRequest(null);
          setShifts(ROTA_SHIFTS);
          // No verified team: individual capacity comes from users/{uid}, never wiped here.
          setErPhysicalBedCapacity(getIndividualBedCapacity());
        }
      );
      unsubscribeShiftMembership = () => {
        listenerDiagnostics.trackUnsubscribe("team_members_self");
        unsubShiftMembership();
        activeShiftsHospitalId = null;
        unsubscribeShifts();
        unsubscribeShifts = () => {};
      };
    } else {
      activeShiftsHospitalId = null;
      unsubscribeShifts();
      unsubscribeShifts = () => {};
      setSelfMembership((prev: any) => (prev === null ? prev : null));
      setShifts(ROTA_SHIFTS);
      // No verified team: individual capacity comes from users/{uid}, never wiped here.
      setErPhysicalBedCapacity(getIndividualBedCapacity());
    }

    // Stream Clinical Contributions for Peer Review Notifications
    const contributionsQuery = userHospital ? query(collection(db, "contributions"), where("hospital", "==", userHospital)) : collection(db, "contributions");
    listenerDiagnostics.trackSubscribe("contributions");
    const unsubscribeContributions = onSnapshot(contributionsQuery, (snapshot) => {
      const loadedContributions: any[] = [];
      snapshot.forEach((docSnap) => {
        loadedContributions.push({ ...docSnap.data(), firestoreDocId: docSnap.id });
      });

      const pendingCount = loadedContributions.filter(c => c.status === "pending").length;
      setPendingContributionsCount(pendingCount);

      if (!isInitialContributions.current) {
        snapshot.docChanges().forEach((change) => {
          const data = change.doc.data();
          if (change.type === "added" && data.status === "pending") {
            const submitter = data.submittedBy || "A clinician";
            const title = data.title || "Clinical Mnemonic";
            triggerNotification(
              "💡 New Mnemonic Awaiting Peer Review",
              `"${title}" was submitted by ${submitter}. Tap to review & approve.`,
              "info",
              "learn"
            );
          } else if (change.type === "modified" && data.status === "approved") {
            const isSelf = (data.submitterEmail || "").toLowerCase().trim() === (profile.email || "").toLowerCase().trim();
            if (isSelf) {
              triggerNotification(
                "🎉 Contribution Approved & Published!",
                `Your clinical mnemonic "${data.title}" has been reviewed and published to the global directory!`,
                "success",
                "learn"
              );
            }
          }
        });
      } else {
        isInitialContributions.current = false;
      }
    }, (error) => {
      console.error("Error listening to contributions:", error);
    });

    return () => {
      listenerDiagnostics.trackUnsubscribe("cases");
      unsubscribeCases();
      plan.slice(1).forEach((spec) => listenerDiagnostics.trackUnsubscribe(`cases_${spec.key}`));
      unsubscribePersonalCases();
      listenerDiagnostics.trackUnsubscribe("handovers");
      unsubscribeHandovers();
      listenerDiagnostics.trackUnsubscribe("quick_paste_patients");
      unsubscribeQuickPaste();
      unsubscribeTeam();
      unsubscribeSub();
      unsubscribeShiftMembership();
      unsubscribeShifts();
      listenerDiagnostics.trackUnsubscribe("contributions");
      unsubscribeContributions();
    };
  }, [
    isLoggedIn,
    profile?.hospital,
    profile?.email,
    profile?.subscriptionTier,
    selfMembership?.hospitalId,
    selfMembership?.hospital,
    selfMembership?.status,
selfMembership?.membershipVerified,
selfMembership?.teamId,
selfMembership?.role,
selfMembership?.isTeamAdmin,
selfMembership?.isAdmin,
selfMembership?.teamRole
  ]);

  // View controllers
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);
  const [caseSheetInitialTab, setCaseSheetInitialTab] = useState<string | null>(null);
  const [pendingNewCase, setPendingNewCase] = useState<ClinicalCase | null>(null);
  const [viewCaseSheetPrintId, setViewCaseSheetPrintId] = useState<string | null>(null);
  const [viewCaseSheetPrintCase, setViewCaseSheetPrintCase] = useState<ClinicalCase | null>(null);
  const [activeFormMode, setActiveFormMode] = useState<"full" | "quick" | null>(null);
  const [showEntryMenu, setShowEntryMenu] = useState<boolean>(false);
  const [showDischargeSummaryId, setShowDischargeSummaryId] = useState<string | null>(null);
  const [handoverSubTab, setHandoverSubTab] = useState<"registry" | "quickpaste">("registry");

  // Global Search & Reference Lookup States
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [searchResultsOpen, setSearchResultsOpen] = useState<boolean>(false);
  const [selectedReferenceDetail, setSelectedReferenceDetail] = useState<any | null>(null);
  const [customReferenceQuery, setCustomReferenceQuery] = useState<string>("");
  const [customReferenceLoading, setCustomReferenceLoading] = useState<boolean>(false);
  const [customReferenceResult, setCustomReferenceResult] = useState<any | null>(null);
  const [customReferenceError, setCustomReferenceError] = useState<string>("");

  const handleQueryAIReference = async (queryText: string) => {
    if (!queryText.trim()) return;
    setCustomReferenceQuery(queryText);
    setSelectedReferenceDetail({ id: "custom", title: `Clinical Query: "${queryText}"`, category: "AI Direct Consult" });
    setCustomReferenceLoading(true);
    setCustomReferenceError("");
    setCustomReferenceResult(null);

    try {
      const response = await authenticatedFetch("/api/em-reference", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: queryText })
      });
      const data = await response.json();
      if (data.success && data.data) {
        setCustomReferenceResult(data.data);
      } else if (data.data) {
        setCustomReferenceResult(data.data);
      } else {
        setCustomReferenceError("Could not retrieve guidelines. Please try again.");
      }
    } catch (err) {
      setCustomReferenceError("Failed to connect to clinical library system.");
    } finally {
      setCustomReferenceLoading(false);
    }
  };

  // Real-time Clock Simulator
  const [currentTime, setCurrentTime] = useState<string>("");

  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      setCurrentTime(now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) + " UTC");
    };
    updateTime();
    const interval = setInterval(updateTime, 1000);
    return () => clearInterval(interval);
  }, []);

  // Theme application
  useEffect(() => {
    const root = document.documentElement;
    if (isDarkMode) {
      root.classList.add("dark");
      localStorage.setItem("ermate_theme", "dark");
    } else {
      root.classList.remove("dark");
      localStorage.setItem("ermate_theme", "light");
    }
  }, [isDarkMode]);

  // Select a case for the Case Sheet view (Editable Form)
  const handleSelectCase = (caseId: string) => {
    if (isGlobalVoiceRecordingActive()) {
      if (!window.confirm("Dictation is still recording. Discard it and leave?")) {
        return;
      }
    }
    setSelectedCaseId(caseId);
    setViewCaseSheetPrintId(null);
    setActiveFormMode(null);
    setShowDischargeSummaryId(null);
  };

  // Open read-only, print-styled Case Sheet view
  const handleViewPrintSheet = (caseId: string, unsavedCase?: ClinicalCase) => {
    if (isGlobalVoiceRecordingActive()) {
      if (!window.confirm("Dictation is still recording. Discard it and leave?")) {
        return;
      }
    }
    setViewCaseSheetPrintId(caseId);
    setViewCaseSheetPrintCase(unsavedCase || null);
    setSelectedCaseId(null);
    setActiveFormMode(null);
    setShowDischargeSummaryId(null);
  };

  // Restore an archived case (3 Dec 2026) — rules in src/utils/caseArchive.ts planRestore():
  // closed cases come back as records (status/disposition unchanged); open cases return to the active ER only
  // after their bed is re-validated; an occupied bed is never taken (the doctor may restore without a bed).
  const handleRestoreCase = async (caseId: string): Promise<boolean> => {
    const c = cases.find((x) => x.id === caseId);
    if (!c || !isCaseArchived(c)) return true;
    const bedCheck = (bed: string, active: ClinicalCase[], selfId: string) => {
      const r = allocateOrValidateBed(bed, active, erPhysicalBedCapacity || 30, selfId);
      return { ok: r.success, canonical: r.canonicalBed, occupantId: r.existingOccupant?.id };
    };
    const activeNow = cases.filter(isCaseOperationallyActive);
    const now = new Date();
    let plan = planRestore({ c, activeCases: activeNow, bedCheck, uid: auth.currentUser?.uid || null, now, remove: deleteField() });
    if (plan.kind === "bedOccupied") {
      if (!window.confirm(plan.message)) return false;
      plan = planRestore({ c, activeCases: activeNow, bedCheck, uid: auth.currentUser?.uid || null, now, remove: deleteField(), withoutBed: true });
    }
    if (plan.kind !== "ok") return false;
    try {
      await updateDoc(doc(db, "cases", caseId), { ...plan.patch, archiveHistory: arrayUnion(plan.history) });
      processedArchiveIdsRef.current.add(caseId); // this session's archive engine leaves it alone
      triggerNotification("Case restored",
        plan.returnsToEr ? "The case is back on the active ER list." : "The case is back in the records (its discharge/disposition is unchanged).",
        "success");
      return true;
    } catch (err: any) {
      console.error("Restore failed:", err);
      triggerNotification("Could not restore", err?.code === "permission-denied"
        ? "This account cannot change this case (it belongs to another workspace)."
        : "Please check your connection and try again. Nothing was changed.", "warning");
      return false;
    }
  };

  // Delete a case
// P0 rule: hard deletion is reserved for the platform admin.
// Normal clinicians must never remove the case locally if Firestore denies it.
const handleDeleteCase = async (caseId: string) => {
  const currentEmail = (auth.currentUser?.email || "")
    .trim()
    .toLowerCase();

  const isPlatformAdminUser =
    currentEmail === "varahgrp@gmail.com";

  if (!isPlatformAdminUser) {
    triggerNotification(
      "Deletion Restricted",
      "Clinical cases cannot be permanently deleted by normal users.",
      "warning"
    );
    return;
  }

  try {
    const targetCase = cases.find(c => c.id === caseId);

    console.log("[Delete] Path: cases/" + caseId);

    await deleteDoc(doc(db, "cases", caseId));

    // Platform-admin cleanup of legacy department mirror if present.
    const deptId =
      targetCase?.departmentId ||
      profile.hospital ||
      "er";

    try {
      await deleteDoc(
        doc(db, "departments", deptId, "cases", caseId)
      );
    } catch (subErr) {
      console.warn(
        "Department mirror delete skipped or unavailable:",
        subErr
      );
    }

    // Update UI only AFTER Firestore deletion succeeded.
    setCases(prev =>
      prev.filter(c => c.id !== caseId)
    );

    if (selectedCaseId === caseId) {
      setSelectedCaseId(null);
    }

    triggerNotification(
      "Case Deleted",
      "The case was permanently deleted by the platform administrator.",
      "info"
    );
  } catch (err: any) {
    console.error("[Delete Case Error]", err);

    // IMPORTANT:
    // Do NOT remove the case from local state when deletion fails.
    triggerNotification(
      "Delete Failed",
      "The case was not deleted. Your clinical record remains unchanged.",
      "warning"
    );
  }
};


// Delete all cases
// P0 rule: bulk hard deletion is platform-admin only.
const handleDeleteAllCases = async () => {
  const currentEmail = (auth.currentUser?.email || "")
    .trim()
    .toLowerCase();

  const isPlatformAdminUser =
    currentEmail === "varahgrp@gmail.com";

  if (!isPlatformAdminUser) {
    triggerNotification(
      "Deletion Restricted",
      "Bulk permanent deletion of clinical cases is not permitted.",
      "warning"
    );
    return;
  }

  try {
    const currentCases = [...cases];

    for (const c of currentCases) {
      console.log("[Delete All] Path: cases/" + c.id);

      await deleteDoc(doc(db, "cases", c.id));

      const deptId =
        c.departmentId ||
        profile.hospital ||
        "er";

      try {
        await deleteDoc(
          doc(db, "departments", deptId, "cases", c.id)
        );
      } catch (subErr) {
        console.warn(
          "Department mirror delete skipped:",
          subErr
        );
      }
    }

    // Clear UI only after all primary deletions succeeded.
    setCases([]);
    setSelectedCaseId(null);

    triggerNotification(
      "Cases Deleted",
      "All selected cases were permanently deleted by the platform administrator.",
      "info"
    );
  } catch (err: any) {
    console.error("[Delete All Cases Error]", err);

    // Never falsely clear the UI when deletion failed.
    triggerNotification(
      "Delete Failed",
      "One or more cases could not be deleted. Reload to confirm the current records.",
      "warning"
    );
  }
};
  // Helper to trigger learning consent flow if user hasn't made a decision yet
  const checkConsentOnCaseSaved = () => {
    if (profile && profile.hasConsentedToLearning === undefined) {
      setConsentFirstCaseTrigger(true);
      setShowConsentModal(true);
    }
  };

  // Submit triage / registration form
  const handleTriageSubmit = async (
    demographics: PatientDemographics, 
    vitals: PatientVitals,
    bedNo?: string,
    options?: { queueForDoctor?: boolean }
  ) => {
    const isPeds = demographics.age !== null && demographics.age <= 16;
    
    // Phase 2: Resolve workspace ownership securely
    if (!auth.currentUser) throw new Error("Not authenticated");
    const workspace = await resolveWorkspaceForUser(auth.currentUser.uid);
    
    // Resolve case creation duty provenance dynamically (ErMate — Patch D3A)
    const creationDuty = getCaseCreationDutyMetadata();
    
    const consultantOnShift = creationDuty
      ? teamMembers.find(
          m => ((m.role || "").toLowerCase().includes("consultant") || (m.role || "").toLowerCase().includes("hod") || (m.role || "").toLowerCase().includes("lead")) && m.shift === creationDuty.baseShiftId
        )
      : null;
    const consultantId = consultantOnShift ? consultantOnShift.id : undefined;
    const consultantName = consultantOnShift ? (consultantOnShift.name || undefined) : undefined;
    const createdByUid = auth.currentUser?.uid || "uid_priya";
    const createdByRoleVal = (profile.role || "").toLowerCase().includes("hod") ? "hod" : ((profile.role || "").toLowerCase().includes("consultant") ? "consultant" : "resident");
    const hospitalSlug = (profile.hospital || "general-er").trim().toLowerCase().replace(/[^a-z0-9]/g, "-");
    // Triage-desk hand-off is only valid inside a hospital workspace (queue is shared by team members).
    const queueForDoctor = Boolean(options?.queueForDoctor) && workspace.workspaceType === "hospital";

    const parseNullableInt = (value: string | undefined | null): number | null => {
      const parsed = parseInt(value ?? "", 10);
      return Number.isFinite(parsed) ? parsed : null;
    };

    const parseNullableFloat = (value: string | undefined | null): number | null => {
      const parsed = parseFloat(value ?? "");
      return Number.isFinite(parsed) ? parsed : null;
    };

    const hasInitialVitals = [
      vitals.bp,
      vitals.hr,
      vitals.spo2,
      vitals.rr,
      vitals.temp,
    ].some(value => typeof value === "string" && value.trim() !== "");

    const internalCaseId = generateInternalCaseId();
    let displayCaseId: string | undefined = undefined;
    try {
      const reserved = await reserveNextDisplaySequence(db);
      displayCaseId = reserved.displayId;
    } catch (seqErr: any) {
      console.error("[handleTriageSubmit] Failed to reserve displayId sequence:", seqErr);
      triggerNotification("Registration Error", seqErr?.message || "Could not reserve daily case ID.", "warning");
      return;
    }

    const newCase: ClinicalCase = {
      id: internalCaseId,
      ...(displayCaseId ? { displayId: displayCaseId } : {}),
      ...(bedNo ? { bedNo } : {}),
      workspaceType: workspace.workspaceType,
      ownerUid: workspace.ownerUid,
      hospitalId: workspace.hospitalId,
      createdBy: createdByUid,
      createdByUid: auth.currentUser?.uid || createdByUid,
      createdByName: queueForDoctor
        ? (profile.name || "Triage desk")
        : ((profile.name || "").startsWith("Dr. ") ? profile.name : "Dr. " + (profile.name || "Doctor")),
      createdByRole: queueForDoctor ? "triage" : createdByRoleVal,
      ...(queueForDoctor
        ? { awaitingDoctor: true, triagedAt: new Date().toISOString(), triagedByUid: auth.currentUser?.uid, triagedByName: profile.name || "" }
        : {}),
      ...(creationDuty
        ? {
            shiftId: creationDuty.shiftId,
            shiftDate: creationDuty.shiftDate,
            shiftName: creationDuty.shiftName,
          }
        : {}),
      ...(consultantId ? { consultantId } : {}),
      ...(consultantName ? { consultantName } : {}),
      departmentId: hospitalSlug,
      createdAt: new Date().toISOString(),
      ...(queueForDoctor
        ? {}
        : {
            currentAssigneeUid: auth.currentUser?.uid || createdByUid,
            currentAssigneeEmail: profile.email,
            currentAssigneeName: (profile.name || "").startsWith("Dr. ") ? profile.name : "Dr. " + (profile.name || "Doctor"),
            currentAssignmentAt: new Date().toISOString(),
          }),
      ...(!queueForDoctor && creationDuty && activeDutySession
        ? {
            currentAssignmentDutySessionId: activeDutySession.id,
            currentAssignmentDutyDateKey: activeDutySession.dutyDateKey,
            currentAssignmentShiftId: creationDuty.baseShiftId,
          }
        : {}),
      patient: {
        ...demographics,
        ...(bedNo ? { bed: bedNo } : {}),
      },
      vitals,
      sampleHistory: {
        symptoms: demographics.presentingComplaint,
        allergies: "",
        medications: "",
        pastHistory: "",
        lastMeal: "",
        events: "",
        socialHistory: "",
        familyHistory: "",
        psychiatricFlags: ""
      },
      primaryAssessment: {
        airway: "",
        airwayStatus: "Normal",
        breathing: "",
        breathingStatus: "Normal",
        circulation: "",
        circulationStatus: "Normal",
        disability: "",
        disabilityStatus: "Normal",
        exposure: "",
        exposureStatus: "Normal"
      },
      secondaryAssessment: "",
      investigations: [],
      treatments: [],
      progressNotes: "",
      dischargeInfo: null,
      differentials: [],
      isPediatric: isPeds,
      status: activeFormMode === "quick" ? "Active" : "Triage",
      savedTime: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      timeSpentMin: 1, // Start timer
      doctorEmail: queueForDoctor ? "" : profile.email,
      doctorName: queueForDoctor ? "" : "Dr. " + profile.name,
      hospital: profile.hospital,
      ipsgChecklist: {
        ipsg1IdentifiersVerified: null,
        ipsg2ReadBackPerformed: null,
        ipsg3HighAlertDoubleChecked: null,
        ipsg4TimeOutPerformed: null,
        ipsg5HandHygieneComplied: null,
        ipsg6FallRiskAssessed: null
      },
      vulnerableAssessment: {
        isVulnerable: isPeds,
        vulnerableType: isPeds ? "Pediatric" : "",
        nutritionalScreenPassed: true,
        functionalAssessmentScore: isPeds ? "Assisted" : "Independent",
        abuseScreenNegative: true
      },
      consentTimeOut: {
        procedureConsentObtained: false,
        procedureTimeOutPerformed: false
      },
      dispositionDetails: {
        durationInEr: "",
        residentName: queueForDoctor ? "" : "Dr. " + profile.name,
        consultantName: queueForDoctor ? "" : "Dr. " + profile.name,
        observationNotes: ""
      } as any,
           vitalsHistory: hasInitialVitals
        ? [
            {
              ...newObservationMeta(), // ← NEW
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              bp: vitals.bp || "",
              systolic: parseNullableInt(vitals.bp?.split("/")[0]),
              diastolic: parseNullableInt(vitals.bp?.split("/")[1]),
              hr: parseNullableInt(vitals.hr),
              spo2: parseNullableInt(vitals.spo2),
              rr: parseNullableInt(vitals.rr),
              temp: parseNullableFloat(vitals.temp)
            }
          ]
        : []
    };

    try {
      const gate = canPersistClinicalData({
        user: auth.currentUser,
        profile,
        canonicalMembership: selfMembership,
        erPhysicalBedCapacity,
        hasExistingCase: false,
      });

      if (!gate.canSave) {
        newCase.id = "trial-" + Date.now();
        newCase.displayId = "TRIAL-" + (newCase.bedNo ? "B" + newCase.bedNo : "1");
        if (!assignActiveTrialCase(newCase)) return;
        setCases(prev => [newCase, ...prev.filter(c => c.id !== newCase.id)]);
        setSelectedCaseId(newCase.id);
        setActiveFormMode(null);
        setShowTrialSaveModal(true);
        return;
      }

      await setDoc(doc(db, "cases", newCase.id), sanitizeForFirestore(newCase), { merge: true });
    } catch (err: any) {
      console.error("Error saving triaged case:", err);
      handleFirestoreError(err, OperationType.WRITE, "cases");
      triggerNotification("Save Failed", "Unable to save this case. Please try again.", "warning");
      return;
    }

    setCases(prev => [newCase, ...prev.filter(c => c.id !== newCase.id)]);
    if (queueForDoctor) {
      // Desk is done: back to the dashboard; the patient waits in the queue for a doctor.
      setActiveFormMode(null);
      triggerNotification("Sent to waiting queue", `${demographics.name || "Patient"} is waiting for a doctor.`, "success");
      return;
    }
    setSelectedCaseId(newCase.id);
    setActiveFormMode(null);
    checkConsentOnCaseSaved();
  };

  // Doctor takes a patient from the waiting queue. Transactional so two doctors cannot both take the same patient.
  const handleTakeQueuedCase = async (caseId: string) => {
    if (!auth.currentUser) return;
        if (!guardNewCase()) return;
    const dutyOk = Boolean(activeDutySession && isActiveDutySessionNow(activeDutySession, new Date()));
    if (!dutyOk) {
      triggerNotification("Duty Session Required", "Start your current duty before taking a patient.", "warning");
      return;
    }
    const rawName = profile.name || auth.currentUser.displayName || "Doctor";
    const myName = rawName.startsWith("Dr. ") ? rawName : "Dr. " + rawName;
    const myEmail = profile.email || auth.currentUser.email || "";
    const now = new Date().toISOString();
    const rawShiftId = activeDutySession ? (activeDutySession.shiftId || "custom").trim().toLowerCase().replace(/^shift_/, "") : "";
    const ref = doc(db, "cases", caseId);
    try {
      const taken = await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        const current = snap.exists() ? (snap.data() as ClinicalCase) : null;
        if (!current || current.awaitingDoctor !== true) return null;
        const patch = sanitizeForFirestore({
          awaitingDoctor: false,
          claimedAt: now,
          doctorEmail: myEmail,
          doctorName: myName,
          currentAssigneeUid: auth.currentUser!.uid,
          currentAssigneeEmail: myEmail,
          currentAssigneeName: myName,
          currentAssignmentAt: now,
          ...(activeDutySession ? { currentAssignmentDutySessionId: activeDutySession.id, currentAssignmentDutyDateKey: activeDutySession.dutyDateKey, currentAssignmentShiftId: rawShiftId } : {}),
        });
        tx.update(ref, { ...patch, "dispositionDetails.residentName": myName, "dispositionDetails.consultantName": myName });
        return { ...current, ...patch, dispositionDetails: { ...(current.dispositionDetails as any), residentName: myName, consultantName: myName } } as ClinicalCase;
      });
      if (!taken) {
        triggerNotification("Already taken", "Another doctor has just taken this patient.", "info");
        return;
      }
      setCases(prev => prev.map(c => (c.id === caseId ? taken : c)));
      setSelectedCaseId(caseId);
    } catch (err: any) {
      console.error("Error taking queued case:", err);
      handleFirestoreError(err, OperationType.WRITE, "cases");
      triggerNotification("Could not take patient", "Please try again.", "warning");
    }
  };

  // Save active trial case permanently to Firestore once profile is complete
  // Guarantees stable internal case ID, single display sequence allocation across retries,
  // fresh profile attribution, and concurrent double-tap protection.
  const handleSaveActiveTrialCase = async (freshProfile?: UserProfile) => {
    if (!activeTrialCase || !auth.currentUser) return;
    if (isSavingTrialCaseRef.current) {
      console.warn("handleSaveActiveTrialCase: Save already in progress, ignoring duplicate call.");
      return;
    }
    const currentTrial = activeTrialCase;
    const savingUid = auth.currentUser.uid;
    const trialOwnerUid = (currentTrial as any).trialOwnerUid || null;
    if (!trialOwnerUid || trialOwnerUid !== savingUid) {
      // Started under a different (or unknown) account: never persist it here.
      console.warn("handleSaveActiveTrialCase: trial case belongs to another account; discarding.");
      setActiveTrialCase(null);
      throw new Error("This trial case was started under a different account and has been discarded. Please dictate the case again.");
    }
    // True only while the same clinician is still signed in.
    const stillSameUser = () => auth.currentUser?.uid === savingUid;
    isSavingTrialCaseRef.current = true;
    try {
      const user = auth.currentUser;
      const workspace = await resolveWorkspaceForUser(user.uid);
      const effectiveProfile = freshProfile || profile;

      // 1. Stable internal ClinicalCase ID allocated once per trial case
      let realCaseId = (currentTrial as any).allocatedCaseId;
      if (!realCaseId) {
        realCaseId = generateInternalCaseId();
        (currentTrial as any).allocatedCaseId = realCaseId;
      }

      // 2. Stable display sequence reserved once per trial case
      let displayCaseId = (currentTrial as any).allocatedDisplayId;
      if (!displayCaseId) {
        const reserved = await reserveNextDisplaySequence(db);
        displayCaseId = reserved.displayId;
        (currentTrial as any).allocatedDisplayId = displayCaseId;
      }

      const oldTrialId = currentTrial.id;

      const caseToSave: ClinicalCase = {
        ...currentTrial,
        id: realCaseId,
        displayId: displayCaseId || currentTrial.displayId,
        workspaceType: workspace.workspaceType,
        ownerUid: workspace.ownerUid,
        // hospitalId is REQUIRED by firestore.rules for hospital cases and must be null for individual cases.
        hospitalId: workspace.hospitalId,
        // `hospital` is the team access/query key: only set for hospital cases. Individual
        // cases carry the doctor's workplace only as display text (hospitalLabel / workplaceName).
        hospital: workspace.workspaceType === "hospital"
          ? (selfMembership?.hospitalId || workspace.hospitalId || "")
          : "",
        hospitalLabel: effectiveProfile?.workplaceName || effectiveProfile?.hospitalLabel || effectiveProfile?.hospital || "",
        workplaceName: effectiveProfile?.workplaceName || effectiveProfile?.hospitalLabel || effectiveProfile?.hospital || "",
        doctorEmail: user.email || effectiveProfile?.email || "",
        doctorName: effectiveProfile?.name || user.displayName || "Emergency Doctor",
        createdBy: user.uid,
        createdByUid: user.uid,
        lastEditedBy: user.uid,
        lastEditedAt: new Date().toISOString(),
        // Saving a trial case permanently is an explicit, clinician-initiated save: it activates this clinician's Logbook.
        logbookConfirmedBy: { ...((currentTrial as any).logbookConfirmedBy || {}), [user.uid]: true as const },
      };

      // Remove trial and local-only markers so it becomes a canonical persisted case
      delete (caseToSave as any).isTrial;
      delete (caseToSave as any).syncStatus;
      delete (caseToSave as any).persistenceStatus;
      delete (caseToSave as any).allocatedCaseId;
      delete (caseToSave as any).allocatedDisplayId;
      delete (caseToSave as any).trialOwnerUid;

      // Re-verify identity immediately before the write (async steps above may
      // have spanned a sign-out / account switch).
      if (!stillSameUser()) {
        throw new Error("You were signed out before the trial case could be saved. It was not saved.");
      }

      const clean = sanitizeForFirestore(caseToSave);
      await setDoc(doc(db, "cases", realCaseId), clean, { merge: true });

      // If the clinician changed while the write was in flight, the case is in the
      // ORIGINAL clinician's account. Do not put it into the new session's screen.
      if (!stillSameUser()) {
        return;
      }

      if (caseToSave.scribeSessionId) {
        await linkScribeSessionAndCase(caseToSave.scribeSessionId, realCaseId).catch((linkErr) => {
          console.warn("Could not link scribe session with case:", linkErr);
        });
      }

      if (!stillSameUser()) {
        return;
      }

      setCases(prev => [caseToSave, ...prev.filter(c => c.id !== oldTrialId && c.id !== realCaseId)]);
      setSelectedCaseId(realCaseId);
      setVoiceScribeCaseId(realCaseId);
      setActiveTrialCase(null);
      void syncCaseToLogbookDirect({ id: realCaseId }, user.uid, user.email);
      triggerNotification("Case Saved", "Your trial case has been permanently saved.", "success");
    } catch (err: any) {
      console.error("Error saving active trial case to Firestore:", err);
      throw err;
    } finally {
      isSavingTrialCaseRef.current = false;
    }
  };

  // Save changes inside Case Sheet View
  /**
   * Save contract (Batch 1):
   *  - resolves "persisted"  ONLY after the Firestore write of cases/{id} succeeded
   *  - resolves "trial_only" when the case is kept on this device only (save gate)
   *  - THROWS on any failure (denied, ID reservation, Firestore error)
   * options.autosave: background autosave — no trial modal, no logbook sync.
   */
  const saveCaseNow = async (
    updatedCase: ClinicalCase,
    options?: { autosave?: boolean; baseCase?: ClinicalCase; logbookCommit?: boolean }
  ): Promise<"persisted" | "trial_only"> => {
    const isAutosave = Boolean(options?.autosave);
    const previousCase = latestCasesRef.current.find(c => c.id === updatedCase.id);
    const isExistingPersistentCase = Boolean(previousCase && !previousCase.id.startsWith("trial-"));
    
    // Trial ended and no active plan: a brand-new case cannot be saved. Patients already in the system stay editable.
    if (!isExistingPersistentCase && !access.canCreate) {
      setShowPaywall(true);
      throw new Error("Free trial ended: activate a plan to save new cases.");
    }

    const gate = canPersistClinicalData({
      user: auth.currentUser,
      profile,
      canonicalMembership: selfMembership,
      erPhysicalBedCapacity,
      hasExistingCase: isExistingPersistentCase,
    });

    if (!gate.canSave) {
      if (!assignActiveTrialCase(updatedCase)) {
        triggerNotification("Not Saved", "This trial case belongs to a different account.", "warning");
        throw new Error("Not saved: this trial case belongs to a different account.");
      }
      setCases(prev => {
        const idx = prev.findIndex(c => c.id === updatedCase.id);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = updatedCase;
          return next;
        }
        return [updatedCase, ...prev];
      });
      if (!isAutosave) setShowTrialSaveModal(true);
      return "trial_only";
    }
    
    // Phase 2: If this is a brand new case (like from Quick Discharge), resolve workspace securely.
    // If it's an existing case, preserve its existing ownership metadata.
    let workspaceMetadata = {
      workspaceType: updatedCase.workspaceType,
      ownerUid: updatedCase.ownerUid,
      hospitalId: updatedCase.hospitalId
    };

    if (!previousCase && !updatedCase.workspaceType) {
      if (!auth.currentUser) throw new Error("Not authenticated");
      const workspace = await resolveWorkspaceForUser(auth.currentUser.uid);
      workspaceMetadata = {
        workspaceType: workspace.workspaceType,
        ownerUid: workspace.ownerUid,
        hospitalId: workspace.hospitalId
      };
    } else if (previousCase) {
      workspaceMetadata = {
        workspaceType: previousCase.workspaceType || updatedCase.workspaceType,
        ownerUid: previousCase.ownerUid || updatedCase.ownerUid || null,
        hospitalId: previousCase.hospitalId || updatedCase.hospitalId || null
      };
    }

    const editRole = (profile.role || "").toLowerCase().includes("hod") ? "hod" : ((profile.role || "").toLowerCase().includes("consultant") ? "consultant" : "resident");
    const editUid = auth.currentUser?.uid || "uid_priya";
    const editName = (profile.name || "").startsWith("Dr. ") ? profile.name : "Dr. " + (profile.name || "Doctor");

    const isBrandNewCase = !previousCase;
    const creationDuty = isBrandNewCase ? getCaseCreationDutyMetadata() : null;

    // Resolve shift provenance (Patch D3A):
    // 1. Existing case: preserve previousCase provenance exactly (even if undefined/absent)
    // 2. New case with pre-assigned provenance: preserve updatedCase provenance
    // 3. New case without provenance: stamp creationDuty ONLY if a valid Actual Duty Session exists
    // 4. Otherwise: leave fields absent (never infer or fabricate)
    const resolvedShiftProvenance = previousCase
      ? {
          ...(previousCase.shiftId !== undefined ? { shiftId: previousCase.shiftId } : {}),
          ...(previousCase.shiftDate !== undefined ? { shiftDate: previousCase.shiftDate } : {}),
          ...(previousCase.shiftName !== undefined ? { shiftName: previousCase.shiftName } : {}),
        }
      : {
          ...(updatedCase.shiftId !== undefined
            ? { shiftId: updatedCase.shiftId }
            : creationDuty ? { shiftId: creationDuty.shiftId } : {}),
          ...(updatedCase.shiftDate !== undefined
            ? { shiftDate: updatedCase.shiftDate }
            : creationDuty ? { shiftDate: creationDuty.shiftDate } : {}),
          ...(updatedCase.shiftName !== undefined
            ? { shiftName: updatedCase.shiftName }
            : creationDuty ? { shiftName: creationDuty.shiftName } : {}),
        };

    // Resolve current clinician assignment & duty session (ErMate — Patch D4A):
    // 1. Is it a takeover / transfer to a different clinician?
    //    Detected if updatedCase explicitly specifies a new currentAssigneeUid/Email,
    //    or if updatedCase.doctorEmail differs from previousCase.doctorEmail.
    // 2. Is it a brand new case?
    //    Stamp the creator as current assignee with their active duty session (if active).
    // 3. Is it an existing case being edited by the same clinician?
    //    Preserve the existing currentAssignee* and currentAssignment* fields strictly without mutation.
    const isClinicianTakeover = Boolean(
      previousCase && (
        (updatedCase.currentAssigneeUid && previousCase.currentAssigneeUid && updatedCase.currentAssigneeUid !== previousCase.currentAssigneeUid) ||
        (updatedCase.doctorEmail && previousCase.doctorEmail && updatedCase.doctorEmail.toLowerCase().trim() !== previousCase.doctorEmail.toLowerCase().trim()) ||
        (updatedCase.currentAssigneeEmail && previousCase.currentAssigneeEmail && updatedCase.currentAssigneeEmail.toLowerCase().trim() !== previousCase.currentAssigneeEmail.toLowerCase().trim())
      )
    );

    const activeDutySessionValid = activeDutySession && isActiveDutySessionNow(activeDutySession, new Date());
    const rawShiftId = activeDutySessionValid
      ? (activeDutySession.shiftId || "custom").trim().toLowerCase().replace(/^shift_/, "")
      : null;

    // Hospital Takeover Gate (ErMate — Patch D4B):
    // An explicit takeover/reassignment of an existing hospital patient to the logged-in clinician
    // must succeed ONLY when that clinician has a valid Actual Duty Session active right now.
    // Off-duty or expired-duty takeover attempts are aborted before any Firestore write.
    const isHospitalScopedCase = Boolean(
      previousCase && (
        previousCase.workspaceType === "hospital" ||
        (previousCase.workspaceType !== "individual" && Boolean(previousCase.hospitalId || previousCase.hospital || workspaceMetadata.hospitalId || workspaceMetadata.workspaceType === "hospital"))
      )
    );

    if (previousCase && isHospitalScopedCase && isClinicianTakeover && !activeDutySessionValid) {
      triggerNotification("Duty Session Required", "Start your current duty before taking handover.", "warning");
      // Throw so the case sheet shows NOT SAVED instead of a false success.
      throw new Error("Not saved: start your current duty before taking handover.");
    }

    let resolvedCurrentAssignment: Partial<ClinicalCase> = {};

    if (isBrandNewCase) {
      const assigneeUid = updatedCase.currentAssigneeUid || auth.currentUser?.uid || editUid;
      const assigneeEmail = updatedCase.currentAssigneeEmail || updatedCase.doctorEmail || profile.email;
      const assigneeName = updatedCase.currentAssigneeName || updatedCase.doctorName || editName;
      const assignedAt = updatedCase.currentAssignmentAt || new Date().toISOString();

      resolvedCurrentAssignment = {
        currentAssigneeUid: assigneeUid,
        currentAssigneeEmail: assigneeEmail,
        currentAssigneeName: assigneeName,
        currentAssignmentAt: assignedAt,
        ...(activeDutySessionValid && rawShiftId && activeDutySession
          ? {
              currentAssignmentDutySessionId: activeDutySession.id,
              currentAssignmentDutyDateKey: activeDutySession.dutyDateKey,
              currentAssignmentShiftId: rawShiftId,
            }
          : (updatedCase.currentAssignmentDutySessionId
              ? {
                  currentAssignmentDutySessionId: updatedCase.currentAssignmentDutySessionId,
                  currentAssignmentDutyDateKey: updatedCase.currentAssignmentDutyDateKey,
                  currentAssignmentShiftId: updatedCase.currentAssignmentShiftId,
                }
              : {})),
      };
    } else if (isClinicianTakeover) {
      const assigneeUid = auth.currentUser?.uid || updatedCase.currentAssigneeUid || editUid;
      const assigneeEmail = updatedCase.doctorEmail || profile.email || updatedCase.currentAssigneeEmail;
      const assigneeName = updatedCase.doctorName || editName || updatedCase.currentAssigneeName;
      const assignedAt = new Date().toISOString();

      resolvedCurrentAssignment = {
        currentAssigneeUid: assigneeUid,
        currentAssigneeEmail: assigneeEmail,
        currentAssigneeName: assigneeName,
        currentAssignmentAt: assignedAt,
        ...(activeDutySessionValid && rawShiftId && activeDutySession
          ? {
              currentAssignmentDutySessionId: activeDutySession.id,
              currentAssignmentDutyDateKey: activeDutySession.dutyDateKey,
              currentAssignmentShiftId: rawShiftId,
            }
          : {}),
      };
    } else {
      resolvedCurrentAssignment = {
        ...(previousCase.currentAssigneeUid !== undefined ? { currentAssigneeUid: previousCase.currentAssigneeUid } : (updatedCase.currentAssigneeUid !== undefined ? { currentAssigneeUid: updatedCase.currentAssigneeUid } : {})),
        ...(previousCase.currentAssigneeEmail !== undefined ? { currentAssigneeEmail: previousCase.currentAssigneeEmail } : (updatedCase.currentAssigneeEmail !== undefined ? { currentAssigneeEmail: updatedCase.currentAssigneeEmail } : {})),
        ...(previousCase.currentAssigneeName !== undefined ? { currentAssigneeName: previousCase.currentAssigneeName } : (updatedCase.currentAssigneeName !== undefined ? { currentAssigneeName: updatedCase.currentAssigneeName } : {})),
        ...(previousCase.currentAssignmentDutySessionId !== undefined ? { currentAssignmentDutySessionId: previousCase.currentAssignmentDutySessionId } : (updatedCase.currentAssignmentDutySessionId !== undefined ? { currentAssignmentDutySessionId: updatedCase.currentAssignmentDutySessionId } : {})),
        ...(previousCase.currentAssignmentDutyDateKey !== undefined ? { currentAssignmentDutyDateKey: previousCase.currentAssignmentDutyDateKey } : (updatedCase.currentAssignmentDutyDateKey !== undefined ? { currentAssignmentDutyDateKey: updatedCase.currentAssignmentDutyDateKey } : {})),
        ...(previousCase.currentAssignmentShiftId !== undefined ? { currentAssignmentShiftId: previousCase.currentAssignmentShiftId } : (updatedCase.currentAssignmentShiftId !== undefined ? { currentAssignmentShiftId: updatedCase.currentAssignmentShiftId } : {})),
        ...(previousCase.currentAssignmentAt !== undefined ? { currentAssignmentAt: previousCase.currentAssignmentAt } : (updatedCase.currentAssignmentAt !== undefined ? { currentAssignmentAt: updatedCase.currentAssignmentAt } : {})),
      };
    }

    let displayIdToUse = previousCase?.displayId || updatedCase.displayId;
    if (isBrandNewCase && (!displayIdToUse || !/^[0-9]{9}$/.test(displayIdToUse))) {
      try {
        const reserved = await reserveNextDisplaySequence(db);
        displayIdToUse = reserved.displayId;
      } catch (err: any) {
        console.error("[handleSaveCase] Failed to reserve displayId sequence:", err);
        triggerNotification("Registration Error", err?.message || "Could not reserve daily case ID.", "warning");
        throw new Error("Not saved: could not reserve a case ID.");
      }
    }

    const caseToSave: ClinicalCase = {
      ...(previousCase || {}),
      ...updatedCase,
      id: previousCase?.id || updatedCase.id || generateInternalCaseId(),
      ...(displayIdToUse ? { displayId: displayIdToUse } : {}),
      ...resolvedShiftProvenance,
      ...resolvedCurrentAssignment,
      patient: {
        ...(previousCase?.patient || {}),
        ...updatedCase.patient,
        triageCategory: (updatedCase.patient?.triageCategory && !isTriageCategoryPending(updatedCase.patient.triageCategory))
          ? updatedCase.patient.triageCategory
          : (previousCase?.patient?.triageCategory || updatedCase.patient?.triageCategory || undefined),
      },
      vitals: {
        ...(previousCase?.vitals || {}),
        ...updatedCase.vitals,
      },
      sampleHistory: {
        ...(previousCase?.sampleHistory || {}),
        ...updatedCase.sampleHistory,
      },
      primaryAssessment: {
        ...(previousCase?.primaryAssessment || {}),
        ...updatedCase.primaryAssessment,
      },
      adjuncts: {
        ...(previousCase?.adjuncts || {}),
        ...updatedCase.adjuncts,
      },
      dischargeInfo: (() => {
        const di = updatedCase.dischargeInfo !== undefined ? updatedCase.dischargeInfo : previousCase?.dischargeInfo;
        if (!di) return null;
        // If discharge summary is prepared or finalized, mark as updated after preparation so clinician can review
        return {
          ...di,
          caseUpdatedAfterPreparation: true
        };
      })(),
      workspaceType: workspaceMetadata.workspaceType,
      ownerUid: workspaceMetadata.ownerUid,
      // hospitalId is REQUIRED by firestore.rules for hospital cases and must be null for individual cases.
      hospitalId: workspaceMetadata.hospitalId,
      // `hospital` is the team access/query key. Hospital cases MUST carry the verified
      // team id (never the hospital's display name), or the case vanishes from the list.
      hospital: workspaceMetadata.workspaceType === "hospital"
        ? (workspaceMetadata.hospitalId || selfMembership?.hospitalId || updatedCase.hospital || "")
        : (updatedCase.hospital || ""),
      hospitalLabel: updatedCase.hospitalLabel || (profile.workplaceName || profile.hospitalLabel || profile.hospital || ""),
      workplaceName: updatedCase.workplaceName || (profile.workplaceName || profile.hospitalLabel || profile.hospital || ""),
      doctorEmail: updatedCase.doctorEmail || profile.email,
      doctorName: updatedCase.doctorName || profile.name || "Emergency Doctor",
      createdBy: (updatedCase as any).createdBy || auth.currentUser?.uid,
      createdByUid: previousCase ? previousCase.createdByUid : (auth.currentUser?.uid || undefined),
      lastEditedBy: editUid,
      lastEditedByName: editName,
      lastEditedByRole: editRole,
          lastEditedAt: new Date().toISOString(),
      // Logbook: only a clinician-initiated save of a persisted case marks it for this clinician. Autosave never does.
      ...(options?.logbookCommit && !isAutosave && editUid
        ? { logbookConfirmedBy: { ...((previousCase as any)?.logbookConfirmedBy || {}), [editUid]: true as const } }
        : {}),
    };

    const canDeltaWrite = Boolean(isAutosave && previousCase && options?.baseCase && options.baseCase.id === updatedCase.id);
    try {
      // Autosave of an EXISTING case writes only the leaves this device changed (merge:true deep-merges),
      // so stale untouched fields never overwrite another device's newer edit. Explicit saves,
      // new cases and anything without a base copy still write the whole case as before.
      const writePayload: any = canDeltaWrite
        ? {
            ...diffForWrite(options.baseCase, updatedCase),
            id: caseToSave.id,
            lastEditedBy: caseToSave.lastEditedBy,
            lastEditedByName: caseToSave.lastEditedByName,
            lastEditedByRole: caseToSave.lastEditedByRole,
            lastEditedAt: caseToSave.lastEditedAt,
            ...(caseToSave.dischargeInfo
              ? { dischargeInfo: { ...((diffForWrite(options.baseCase, updatedCase) as any).dischargeInfo || {}), caseUpdatedAfterPreparation: true } }
              : {}),
          }
        : caseToSave;
      await setDoc(doc(db, "cases", caseToSave.id), sanitizeForFirestore(writePayload), { merge: true });
      
      // Determine changed fields across all patient sections (Demographics, Vitals, Primary Survey, SAMPLE history, Treatments, Labs, Differentials, Notes, Disposition, Pediatric)
      const previousCase = latestCasesRef.current.find(c => c.id === updatedCase.id);
      const changedKeys: string[] = [];
      const prevVals: any = {};
      const newValData: any = {};
      
      if (previousCase) {
        if (JSON.stringify(previousCase.patient) !== JSON.stringify(updatedCase.patient)) {
          changedKeys.push("patient");
          prevVals.patient = previousCase.patient;
          newValData.patient = updatedCase.patient;
        }
        if (JSON.stringify(previousCase.vitals) !== JSON.stringify(updatedCase.vitals)) {
          changedKeys.push("vitals");
          prevVals.vitals = previousCase.vitals || {};
          newValData.vitals = updatedCase.vitals || {};
        }
        if (JSON.stringify(previousCase.primaryAssessment) !== JSON.stringify(updatedCase.primaryAssessment)) {
          changedKeys.push("primaryAssessment");
          prevVals.primaryAssessment = previousCase.primaryAssessment || {};
          newValData.primaryAssessment = updatedCase.primaryAssessment || {};
        }
        if (JSON.stringify(previousCase.sampleHistory) !== JSON.stringify(updatedCase.sampleHistory)) {
          changedKeys.push("sampleHistory");
          prevVals.sampleHistory = previousCase.sampleHistory || {};
          newValData.sampleHistory = updatedCase.sampleHistory || {};
        }
        if (JSON.stringify(previousCase.treatments) !== JSON.stringify(updatedCase.treatments)) {
          changedKeys.push("treatments");
          prevVals.treatments = previousCase.treatments || [];
          newValData.treatments = updatedCase.treatments || [];
        }
        if (JSON.stringify(previousCase.investigations) !== JSON.stringify(updatedCase.investigations)) {
          changedKeys.push("investigations");
          prevVals.investigations = previousCase.investigations || [];
          newValData.investigations = updatedCase.investigations || [];
        }
        if (JSON.stringify(previousCase.differentials) !== JSON.stringify(updatedCase.differentials)) {
          changedKeys.push("differentials");
          prevVals.differentials = previousCase.differentials || [];
          newValData.differentials = updatedCase.differentials || [];
        }
        if (previousCase.progressNotes !== updatedCase.progressNotes) {
          changedKeys.push("progressNotes");
          prevVals.progressNotes = previousCase.progressNotes || "";
          newValData.progressNotes = updatedCase.progressNotes || "";
        }
        if (JSON.stringify(previousCase.dispositionDetails) !== JSON.stringify(updatedCase.dispositionDetails)) {
          changedKeys.push("dispositionDetails");
          prevVals.dispositionDetails = previousCase.dispositionDetails || {};
          newValData.dispositionDetails = updatedCase.dispositionDetails || {};
        }
        if (JSON.stringify(previousCase.pediatricDetails) !== JSON.stringify(updatedCase.pediatricDetails)) {
          changedKeys.push("pediatricDetails");
          prevVals.pediatricDetails = previousCase.pediatricDetails || {};
          newValData.pediatricDetails = updatedCase.pediatricDetails || {};
        }
      }

      
      // Add audit log to addenda subcollection
      const addendumId = "add-" + Math.floor(100000 + Math.random() * 900000);
      const addendumRef = doc(db, "cases", caseToSave.id, "addenda", addendumId);
      const auditLog = {
        id: addendumId,
        type: "edit",
        editedBy: editUid,
        editedByName: editName,
        editedByRole: editRole,
        fieldsChanged: changedKeys.length > 0 ? changedKeys : ["caseData"],
        previousValues: prevVals,
        newValues: newValData,
            addedAt: new Date().toISOString(),
        addedBy: editUid // for rules create constraint
      };
      // The case itself is already saved above. The audit entry must be cleaned of `undefined`
      // values (Firestore rejects them) and must never turn a saved case into "NOT SAVED".
      try {
        await setDoc(addendumRef, sanitizeForFirestore(auditLog));
      } catch (auditErr) {
        console.error("[handleSaveCase] Case saved, but the edit audit entry failed:", auditErr);
      }

      // Trusted Logbook Snapshot Service
      // Direct client-side Firestore sync (UID-owned portfolio)
      if (options?.logbookCommit && !isAutosave && auth.currentUser) {
        void syncCaseToLogbookDirect(caseToSave, auth.currentUser.uid, auth.currentUser.email);
      }

    } catch (err: any) {
      console.error("Error saving case or audit trail:", err);
      handleFirestoreError(err, OperationType.WRITE, "cases");
      throw err;
    }
    // Update the ref immediately (before React re-renders) so the next save of this
    // case — even one already queued — sees it as existing and keeps its case number.
    {
      const prevList = latestCasesRef.current;
      latestCasesRef.current = prevList.some(c => c.id === caseToSave.id)
        ? prevList.map(c => c.id === caseToSave.id ? caseToSave : c)
        : [caseToSave, ...prevList];
    }
    setCases(prev => {
      const exists = prev.some(c => c.id === caseToSave.id);
      if (exists) return prev.map(c => c.id === caseToSave.id ? caseToSave : c);
      return [caseToSave, ...prev];
    });
    if (!isAutosave) checkConsentOnCaseSaved();
    return "persisted";
  };

  // One save at a time PER CASE, in the order requested — from every path (autosave,
  // Save button, scribe, bed assignment…). A later save therefore always sees the
  // earlier one as done: no second case number, no older write landing last.
   const caseSaveQueuesRef = useRef<Map<string, Promise<unknown>>>(new Map());
  const handleSaveCase = (
    updatedCase: ClinicalCase,
    options?: { autosave?: boolean; baseCase?: ClinicalCase; logbookCommit?: boolean }
  ): Promise<"persisted" | "trial_only"> => {
    const queues = caseSaveQueuesRef.current;
    const previous = queues.get(updatedCase.id) || Promise.resolve();
    const run = previous.then(() => saveCaseNow(updatedCase, options));
    const tail = run.catch(() => undefined);
    queues.set(updatedCase.id, tail);
    void tail.then(() => { if (queues.get(updatedCase.id) === tail) queues.delete(updatedCase.id); });
    return run;
  };

  /**
   * Canonical low-level discharge persistence helper.
   * Receives explicit target ClinicalCase and dischargeInfo.
   * Persists dischargeInfo to cases/{caseId} and creates addendum audit log.
   * Returns updated ClinicalCase only after primary case write succeeds.
   * Throws on primary persistence failure so callers know definitively whether it succeeded.
   */
  const persistDischargeInfo = async (
    targetCase: ClinicalCase,
    dischargeInfo: DischargeInfo
  ): Promise<ClinicalCase> => {
    const editRole = (profile.role || "").toLowerCase().includes("hod") ? "hod" : ((profile.role || "").toLowerCase().includes("consultant") ? "consultant" : "resident");
    const editUid = auth.currentUser?.uid;
    if (!editUid) throw new Error("You are signed out. Please sign in again to save this discharge summary.");
    const editName = (profile.name || "").startsWith("Dr. ") ? profile.name : "Dr. " + (profile.name || "Doctor");

    // Audit P0-06 (1 Dec 2026): the DOCUMENT lifecycle (draft → prepared → finalized) is separate from the
    // PATIENT lifecycle. Finalizing a discharge summary no longer marks the patient "Discharged" — the patient
    // leaves the active list only through the clinician's recorded disposition (discharge / admit / refer /
    // LAMA / death), which isCaseOperationallyActive() and the Cases filters already read.
    const editedAt = new Date().toISOString();
    const updated: ClinicalCase = {
      ...targetCase,
      dischargeInfo,
      hospital: targetCase.hospital || profile.hospital,
      lastEditedBy: editUid,
      lastEditedByName: editName,
      lastEditedByRole: editRole,
      lastEditedAt: editedAt
    };

    // 1. Primary write — ONLY the discharge fields, so a stale copy of the case can never overwrite
    //    clinical updates another clinician saved meanwhile (Audit P0-06 / concurrency). MUST throw on failure.
    const dischargePatch: Record<string, any> = {
      dischargeInfo,
      lastEditedBy: editUid,
      lastEditedByName: editName,
      lastEditedByRole: editRole,
      lastEditedAt: editedAt,
    };
    if (!targetCase.hospital && profile.hospital) dischargePatch.hospital = profile.hospital;
    try {
      await updateDoc(doc(db, "cases", updated.id), sanitizeForFirestore(dischargePatch) as any);
    } catch (patchErr: any) {
      // A brand-new quick-discharge case is not in Firestore yet: create it in full (nothing to overwrite).
      if (patchErr?.code === "not-found") {
        await setDoc(doc(db, "cases", updated.id), sanitizeForFirestore(updated), { merge: true });
      } else {
        throw patchErr;
      }
    }

    // 2. Secondary department index write if applicable
    if (updated.departmentId) {
      try {
        await setDoc(doc(db, "departments", updated.departmentId, "cases", updated.id), sanitizeForFirestore(updated), { merge: true });
      } catch (deptErr) {
        console.warn("Secondary department index write for discharge failed (primary case persisted):", deptErr);
      }
    }

    // 3. Add audit log to addenda subcollection
    try {
      const addendumId = "add-" + Math.floor(100000 + Math.random() * 900000);
      const addendumRef = doc(db, "cases", updated.id, "addenda", addendumId);
      const auditLog = {
        id: addendumId,
        type: "discharge",
        editedBy: editUid,
        editedByName: editName,
        editedByRole: editRole,
        fieldsChanged: ["dischargeInfo"],
        previousValues: { summaryStatus: targetCase.dischargeInfo?.summaryStatus || "DRAFT" },
        newValues: { summaryStatus: dischargeInfo.summaryStatus },
        addedAt: new Date().toISOString(),
        addedBy: editUid // for rules create constraint
      };
      await setDoc(addendumRef, auditLog);
    } catch (auditErr) {
      console.warn("Discharge addendum audit write failed (primary case was persisted):", auditErr);
    }

    // 4. Update in-memory cases state
    setCases(prev => prev.map(c => c.id === updated.id ? updated : c));
    checkConsentOnCaseSaved();

    // A finalized summary updates the final diagnosis of an EXISTING, confirmed Logbook entry. Not eligible = no-op.
    void syncCaseToLogbookDirect({ id: updated.id }, editUid);

    return updated;
  };

  // Finalize discharge summary
  // Returns true only after the case write is confirmed (Audit P1-01: no "saved" banner before that).
 const handleSaveDischarge = async (dischargeInfo: DischargeInfo): Promise<boolean> => {
    if (!showDischargeSummaryId) return false;
    // A quick-discharge case may not be in the synced list yet: save it from the copy on screen (25 Nov 2026).
    const targetCase = cases.find(c => c.id === showDischargeSummaryId)
      || (quickDischargeCase?.id === showDischargeSummaryId ? quickDischargeCase : null);
    if (!targetCase) {
      triggerNotification("Save Failed", "This discharge summary could not be saved: its case was not found. Please try again.", "warning");
      return false;
    }
    try {
      const saved = await persistDischargeInfo(targetCase, dischargeInfo);
      if (quickDischargeCase?.id === saved.id) setQuickDischargeCase(saved);
      if (!cases.some(c => c.id === saved.id)) setCases(prev => [saved, ...prev.filter(c => c.id !== saved.id)]);
      return true;
    } catch (err: any) {
      console.error("Error updating discharge summary in Firestore:", err);
      triggerNotification("Not saved", err?.message || "The discharge summary was NOT saved. Check your connection and try again.", "warning");
      try { handleFirestoreError(err, OperationType.WRITE, "cases"); } catch { /* already reported above */ }
      return false;
    }
  };
 
 
  // Trigger discharge flow for active case
  const [dischargeStartInEdit, setDischargeStartInEdit] = useState<boolean>(false);
  const handleNavigateToDischarge = (caseId: string, startInEdit: boolean = false) => {
    setDischargeStartInEdit(startInEdit);
    setShowDischargeSummaryId(caseId);
    setSelectedCaseId(null);
    setViewCaseSheetPrintId(null);
    setActiveFormMode(null);
    setShowVoiceScribeChat(false);
  };

  /**
   * Assign or update physical ER bed for a ClinicalCase.
   * Validates occupancy, normalizes bed, and saves to Firestore with merge: true.
   * Does NOT modify case ID or create new cases/sessions.
   */
  const handleAssignBedToCase = async (
    caseId: string,
    bedInput: string
  ): Promise<{ success: boolean; error?: string; assignedBed?: string }> => {
    const targetCase = cases.find(c => c.id === caseId);
    if (!targetCase) {
      return { success: false, error: "Case not found." };
    }

    const allocation = allocateOrValidateBed(
      bedInput,
      filterActiveNonArchivedCases(cases),
      erPhysicalBedCapacity || 30,
      caseId
    );

    if (!allocation.success || !allocation.canonicalBed) {
      return {
        success: false,
        error: allocation.error || "Unable to allocate requested bed.",
      };
    }

    const canonicalBed = allocation.canonicalBed;

    try {
      const user = auth.currentUser;
      await setDoc(
        doc(db, "cases", caseId),
        sanitizeForFirestore({
          bedNo: canonicalBed,
          ...(targetCase.patient ? { patient: { ...targetCase.patient, bed: canonicalBed } } : {}),
          lastEditedBy: user?.uid || "system",
          lastEditedAt: new Date().toISOString(),
        }),
        { merge: true }
      );

      // Update local state immediately
      setCases(prev =>
        prev.map(c => (c.id === caseId ? {
          ...c,
          bedNo: canonicalBed,
          patient: c.patient ? { ...c.patient, bed: canonicalBed } : c.patient
        } : c))
      );

      triggerNotification(
        "Bed Assigned",
        `Patient ${targetCase.patient?.name || targetCase.id} assigned to Bed ${canonicalBed}.`,
        "success"
      );

      return { success: true, assignedBed: canonicalBed };
    } catch (err: any) {
      console.error("[handleAssignBedToCase] Error saving bed:", err);
      handleFirestoreError(err, OperationType.WRITE, "cases");
      return { success: false, error: "Failed to persist bed assignment to Firestore." };
    }
  };

  const handleStartVoiceScribe = (caseId?: string) => {
    setVoiceScribeCaseId(caseId || null);
    setVoiceScribeFocusCaseId(caseId || null);
    if (caseId) {
      const match = cases.find(c => c.id === caseId);
      setVoiceScribeSessionId(match?.scribeSessionId || null);
    } else {
      setVoiceScribeSessionId(null);
    }
    setVoiceScribeDiscussionMode(false);
    setShowVoiceScribeChat(true);
  };

  const handleOpenMateBadge = () => {
    // If clinician is currently viewing an active Case Sheet, bind MATE to that patient context safely
    if (selectedCaseId) {
      setVoiceScribeCaseId(selectedCaseId);
      setVoiceScribeFocusCaseId(selectedCaseId);
      const match = cases.find(c => c.id === selectedCaseId);
      setVoiceScribeSessionId(match?.scribeSessionId || null);
    } else {
      // Dashboard with no specific patient selected: open conversationally with no forced case context
      setVoiceScribeCaseId(null);
      setVoiceScribeFocusCaseId(null);
      setVoiceScribeSessionId(null);
    }
    setVoiceScribeDiscussionMode(false);
    setShowVoiceScribeChat(true);
  };

  // NEW — invoked when the doctor taps the Voice Scribe entry point with
  // no case already selected (i.e. from the Dashboard card). Shows a
  // small choice instead of immediately starting a new-patient dictation,
  // per the doctor's explicit request that the discussion-only mode live
  // inside the existing Voice Scribe entry point.
  const handleVoiceScribeEntryClick = () => {
        if (!guardNewCase()) return;
    setShowVoiceScribeEntryChoice(true);
  };

  const handleStartNewPatientDictation = () => {
    setShowVoiceScribeEntryChoice(false);
    setVoiceScribeSessionId(null);
    handleStartVoiceScribe();
  };

  const handleStartFreeDiscussion = () => {
    setShowVoiceScribeEntryChoice(false);
    setVoiceScribeDiscussionMode(true);
    setVoiceScribeCaseId(null);
    setVoiceScribeFocusCaseId(null);
    setVoiceScribeSessionId(null);
    setShowVoiceScribeChat(true);
  };

  /**
   * Pure in-memory helper to merge extracted clinical data into a ClinicalCase draft.
   * Performs ZERO Firestore writes or external mutations.
   */
  const buildExtractedCaseDraft = (
    existingMatch: ClinicalCase | null,
    extracted: any,
    context?: {
      caseId?: string;
      displayId?: string;
      workspaceMetadata?: any;
      profile?: any;
      currentUser?: any;
      teamMembers?: any[];
      activeDutySession?: DutySessionRecord | null;
    }
  ): ClinicalCase => {
    const newCaseId = context?.caseId || existingMatch?.id || generateInternalCaseId();
    const resolvedDisplayId = existingMatch?.displayId || (context as any)?.displayId || extracted.displayId || undefined;
    const workspaceMetadata = context?.workspaceMetadata || {};
    const prof = context?.profile || profile || {};
    const user = context?.currentUser || auth.currentUser;
    const members = context?.teamMembers || teamMembers || [];

    // Resolve case creation duty provenance dynamically (ErMate — Patch D3)
    const creationDuty = getCaseCreationDutyMetadata(
      context?.activeDutySession !== undefined ? context.activeDutySession : activeDutySession
    );
    
    const consultantOnShift = (!existingMatch && creationDuty)
      ? members.find(
          (m: any) => ((m.role || "").toLowerCase().includes("consultant") || (m.role || "").toLowerCase().includes("hod") || (m.role || "").toLowerCase().includes("lead")) && m.shift === creationDuty.baseShiftId
        )
      : null;
    const resolvedConsultantId = existingMatch?.consultantId || consultantOnShift?.id || undefined;
    const resolvedConsultantName = extracted.emConsultant || existingMatch?.consultantName || (consultantOnShift ? consultantOnShift.name : undefined);
    const createdByUid = user?.uid || "uid_priya";
    const createdByRoleVal = (prof.role || "").toLowerCase().includes("hod") ? "hod" : ((prof.role || "").toLowerCase().includes("consultant") ? "consultant" : "resident");
    const hospitalSlug = (prof.hospital || "general-er").trim().toLowerCase().replace(/[^a-z0-9]/g, "-");

    // Robust parsing helpers to completely prevent NaN values in Firestore
    const parsedAge = (extracted.age !== null && extracted.age !== undefined && String(extracted.age).trim() !== "") ? Number(extracted.age) : null;
    const isAgeValid = parsedAge !== null && !isNaN(parsedAge);
    const finalAge = isAgeValid ? parsedAge : null;
    
    let resolvedAge = existingMatch?.patient.age || null;
    let resolvedIsPediatric = existingMatch ? Boolean(existingMatch.isPediatric) : false;

    if (finalAge !== null) {
      resolvedAge = finalAge;
      resolvedIsPediatric = finalAge <= 16;
    }

    const safeParseInt = (val: any, fallback: number): number => {
      if (val === undefined || val === null || val === "") return fallback;
      const parsed = parseInt(val, 10);
      return isNaN(parsed) ? fallback : parsed;
    };

    const safeParseFloat = (val: any, fallback: number): number => {
      if (val === undefined || val === null || val === "") return fallback;
      const parsed = parseFloat(val);
      return isNaN(parsed) ? fallback : parsed;
    };

    const rawDocName = prof.name || user?.displayName || (prof.email ? prof.email.split("@")[0] : "Doctor");
    const docFormattedName = rawDocName.startsWith("Dr. ") ? rawDocName : "Dr. " + rawDocName;

    // Resolve shift provenance (Patch D3A):
    // 1. Existing case: preserve existingMatch provenance (even if undefined/absent)
    // 2. New case: stamp creationDuty ONLY if a valid Actual Duty Session exists
    // 3. Otherwise: leave fields absent
    const provenanceFields = existingMatch
      ? {
          ...(existingMatch.shiftId !== undefined ? { shiftId: existingMatch.shiftId } : {}),
          ...(existingMatch.shiftDate !== undefined ? { shiftDate: existingMatch.shiftDate } : {}),
          ...(existingMatch.shiftName !== undefined ? { shiftName: existingMatch.shiftName } : {}),
        }
      : creationDuty
      ? {
          shiftId: creationDuty.shiftId,
          shiftDate: creationDuty.shiftDate,
          shiftName: creationDuty.shiftName,
        }
      : {};

    // Resolve current clinician assignment & duty session (Patch D4A):
    const dutySessionToUse = context?.activeDutySession !== undefined ? context.activeDutySession : activeDutySession;
    const isSessionActive = dutySessionToUse && isActiveDutySessionNow(dutySessionToUse, new Date());
    const rawAssignmentShiftId = isSessionActive
      ? (dutySessionToUse.shiftId || "custom").trim().toLowerCase().replace(/^shift_/, "")
      : undefined;

    const assignmentFields = existingMatch
      ? {
          ...(existingMatch.currentAssigneeUid !== undefined ? { currentAssigneeUid: existingMatch.currentAssigneeUid } : {}),
          ...(existingMatch.currentAssigneeEmail !== undefined ? { currentAssigneeEmail: existingMatch.currentAssigneeEmail } : {}),
          ...(existingMatch.currentAssigneeName !== undefined ? { currentAssigneeName: existingMatch.currentAssigneeName } : {}),
          ...(existingMatch.currentAssignmentDutySessionId !== undefined ? { currentAssignmentDutySessionId: existingMatch.currentAssignmentDutySessionId } : {}),
          ...(existingMatch.currentAssignmentDutyDateKey !== undefined ? { currentAssignmentDutyDateKey: existingMatch.currentAssignmentDutyDateKey } : {}),
          ...(existingMatch.currentAssignmentShiftId !== undefined ? { currentAssignmentShiftId: existingMatch.currentAssignmentShiftId } : {}),
          ...(existingMatch.currentAssignmentAt !== undefined ? { currentAssignmentAt: existingMatch.currentAssignmentAt } : {}),
        }
      : {
          currentAssigneeUid: user?.uid,
          currentAssigneeEmail: prof.email || user?.email || "",
          currentAssigneeName: docFormattedName,
          currentAssignmentAt: new Date().toISOString(),
          ...(isSessionActive && rawAssignmentShiftId && dutySessionToUse
            ? {
                currentAssignmentDutySessionId: dutySessionToUse.id,
                currentAssignmentDutyDateKey: dutySessionToUse.dutyDateKey,
                currentAssignmentShiftId: rawAssignmentShiftId,
              }
            : {}),
        };

    const newCase: ClinicalCase = {
      ...(existingMatch || {}),
      id: newCaseId,
      ...(resolvedDisplayId ? { displayId: resolvedDisplayId } : {}),
      ...(extracted.bedNo || existingMatch?.bedNo ? { bedNo: extracted.bedNo || existingMatch?.bedNo } : {}),
      workspaceType: existingMatch?.workspaceType || workspaceMetadata.workspaceType,
      ownerUid: existingMatch?.ownerUid || workspaceMetadata.ownerUid || null,
      hospitalId: existingMatch?.hospitalId || workspaceMetadata.hospitalId || null,
      createdBy: existingMatch?.createdBy || createdByUid,
      createdByUid: existingMatch ? existingMatch.createdByUid : user?.uid,
      createdByName: existingMatch?.createdByName || docFormattedName,
      createdByRole: existingMatch?.createdByRole || createdByRoleVal,
      ...provenanceFields,
      ...assignmentFields,
      ...(resolvedConsultantId ? { consultantId: resolvedConsultantId } : {}),
      ...(resolvedConsultantName ? { consultantName: resolvedConsultantName } : {}),
      departmentId: existingMatch?.departmentId || hospitalSlug,
      createdAt: existingMatch?.createdAt || new Date().toISOString(),
      patient: {
        ...(existingMatch?.patient || {}),
        ...(extracted.bedNo || existingMatch?.bedNo || existingMatch?.patient?.bed ? { bed: extracted.bedNo || existingMatch?.bedNo || existingMatch?.patient?.bed } : {}),
        name: "", // no patient name is kept (bed number only)
        age: resolvedAge,
        gender: extracted.gender || existingMatch?.patient.gender || "",
        presentingComplaint: extracted.presentingComplaint || existingMatch?.patient.presentingComplaint || "Not documented",
        triageCategory: (extracted.triageCategory && !isTriageCategoryPending(extracted.triageCategory))
          ? extracted.triageCategory
          : (existingMatch?.patient.triageCategory || extracted.triageCategory || undefined),
        arrivalMode: extracted.arrivalMode || existingMatch?.patient.arrivalMode || undefined,
        dateOpened: existingMatch?.patient.dateOpened || (new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + " | " + new Date().toLocaleDateString([], { month: 'short', day: 'numeric' })),
        uhid: "",
        caseType: extracted.caseType || existingMatch?.patient.caseType || undefined,
        isMlc: (extracted.mlcDetails && extracted.mlcDetails.mlcConfirmedByClinician && typeof extracted.mlcDetails.isMlc === 'boolean') ? extracted.mlcDetails.isMlc : (existingMatch?.patient.isMlc ?? false),
        mlcDetails: extracted.mlcDetails ? {
          ...(existingMatch?.patient.mlcDetails || {}),
          natureOfIncident: extracted.mlcDetails.natureOfIncident || existingMatch?.patient.mlcDetails?.natureOfIncident,
          placeOfIncident: extracted.mlcDetails.placeOfIncident || existingMatch?.patient.mlcDetails?.placeOfIncident,
          dateTimeOfIncident: extracted.mlcDetails.dateTimeOfIncident || existingMatch?.patient.mlcDetails?.dateTimeOfIncident,
          identificationMark: extracted.mlcDetails.identificationMark || existingMatch?.patient.mlcDetails?.identificationMark,
          informantBroughtBy: [extracted.mlcDetails.broughtBy, extracted.mlcDetails.informant].filter(Boolean).join(" / ") || existingMatch?.patient.mlcDetails?.informantBroughtBy,
        } : existingMatch?.patient.mlcDetails
      },
      vitals: {
        ...(existingMatch?.vitals || {}),
        bp: extracted.vitals?.bp || existingMatch?.vitals.bp || "",
        hr: extracted.vitals?.hr || existingMatch?.vitals.hr || "",
        spo2: extracted.vitals?.spo2 || existingMatch?.vitals.spo2 || "",
        rr: extracted.vitals?.rr || existingMatch?.vitals.rr || "",
        temp: extracted.vitals?.temp || existingMatch?.vitals.temp || "",
        gcs: extracted.vitals?.gcs || existingMatch?.vitals.gcs || "",
        gcs_e: extracted.vitals?.gcs_e || existingMatch?.vitals.gcs_e || "",
        gcs_v: extracted.vitals?.gcs_v || existingMatch?.vitals.gcs_v || "",
        gcs_m: extracted.vitals?.gcs_m || existingMatch?.vitals.gcs_m || "",
        grbs: extracted.vitals?.grbs || existingMatch?.vitals.grbs || "",
        avpu: extracted.vitals?.avpu || existingMatch?.vitals.avpu || "",
        painScore: extracted.vitals?.painScore || existingMatch?.vitals.painScore || ""
      },
      sampleHistory: {
        ...(existingMatch?.sampleHistory || {}),
        symptoms: extracted.sampleHistory?.symptoms || (Array.isArray(extracted.symptoms) ? extracted.symptoms.join(", ") : extracted.symptoms) || existingMatch?.sampleHistory.symptoms || "",
        allergies: extracted.sampleHistory?.allergies || extracted.allergies || existingMatch?.sampleHistory.allergies || "",
        medications: (() => {
          const rawM = extracted.sampleHistory?.medications ?? extracted.currentMedications ?? extracted.medications ?? existingMatch?.sampleHistory.medications;
          if (Array.isArray(rawM)) return rawM.map((m: any) => typeof m === 'string' ? m : (m?.drugName || m?.name || "")).filter(Boolean).join(", ");
          if (typeof rawM === 'string') return rawM;
          return "";
        })(),
        pastHistory: extracted.sampleHistory?.pastHistory || extracted.pastMedicalHistory || extracted.pastHistory || existingMatch?.sampleHistory.pastHistory || "",
        lastMeal: extracted.sampleHistory?.lastMeal || extracted.lastMeal || existingMatch?.sampleHistory.lastMeal || "",
        events: existingMatch?.sampleHistory.events || extracted.sampleHistory?.events || extracted.events || "",
        socialHistory: extracted.sampleHistory?.socialHistory || extracted.socialHistory || existingMatch?.sampleHistory?.socialHistory || "",
        familyHistory: extracted.sampleHistory?.familyHistory || extracted.familyHistory || existingMatch?.sampleHistory?.familyHistory || "",
        // The extraction and the pasted-sheet reader name this field "psychologicalAssessment" (text, or an object with notes).
        // Read it here too, otherwise a captured psychological assessment never reaches the saved case or its preview.
        psychiatricFlags: extracted.sampleHistory?.psychiatricFlags || extracted.psychiatricFlags || (() => {
          const p = extracted.psychologicalAssessment;
          const t = typeof p === "string" ? p : (p && typeof p === "object" ? p.notes : "");
          return typeof t === "string" && t.trim() && !/^(?:not documented|unknown|none|n\/a)\.?$/i.test(t.trim()) ? t.trim() : "";
        })() || existingMatch?.sampleHistory?.psychiatricFlags || "",
                // Same rule as the server: composed from stated symptoms + events when no HPI exists, so the preview shows it.
        hpi: resolveDraftHpi({
          existingHpi: existingMatch?.sampleHistory?.hpi,
          extractedHpi: extracted.sampleHistory?.hpi || extracted.hpi,
          symptoms: extracted.sampleHistory?.symptoms || (Array.isArray(extracted.symptoms) ? extracted.symptoms.join(", ") : extracted.symptoms) || existingMatch?.sampleHistory?.symptoms,
          events: existingMatch?.sampleHistory?.events || extracted.sampleHistory?.events || extracted.events,
        }),
        // Keep who wrote the HPI, so a doctor-written HPI is never replaced by the case-summary writer.
        ...((existingMatch?.sampleHistory as any)?.hpiSource ? { hpiSource: (existingMatch!.sampleHistory as any).hpiSource } : {}),
        surgicalHistory: extracted.sampleHistory?.surgicalHistory || extracted.surgicalHistory || existingMatch?.sampleHistory?.surgicalHistory || "",
        lmp: extracted.sampleHistory?.lmp || extracted.lmp || existingMatch?.sampleHistory?.lmp || ""
      },
      primaryAssessment: (() => {
        const existingPA: any = existingMatch?.primaryAssessment || {};
        const extractedPA: any = extracted.primaryAssessment || {};
        const existingSurvey: PrimarySurvey = existingPA.survey || getInitialPrimarySurvey(extracted.caseType || existingMatch?.patient?.caseType);
        
        // Resolve ABG / VBG
        const rawVbgValues: any[] = extracted.vbgAbg?.values || [];
        const findVal = (p: string) => {
          const item = rawVbgValues.find((v: any) => v.param === p);
          return item !== undefined && item.value !== null && item.value !== undefined ? String(item.value) : undefined;
        };

        const existingAbg = existingSurvey.adjuncts?.abg || {};
        const incomingAbg = extracted.adjuncts?.abg || extracted.abg || {};
        const newPh = findVal("ph") ?? (extracted.abgPh ? String(extracted.abgPh) : (incomingAbg.ph ? String(incomingAbg.ph) : undefined));
        const newPco2 = findVal("pco2") ?? (extracted.abgPco2 ? String(extracted.abgPco2) : (incomingAbg.pco2 ? String(incomingAbg.pco2) : undefined));
        const newPo2 = findVal("po2") ?? (extracted.abgPo2 ? String(extracted.abgPo2) : (incomingAbg.po2 ? String(incomingAbg.po2) : undefined));
        const newHco3 = findVal("hco3") ?? (extracted.abgHco3 ? String(extracted.abgHco3) : (incomingAbg.hco3 ? String(incomingAbg.hco3) : undefined));
        const newBe = findVal("be") ?? (extracted.abgBe ? String(extracted.abgBe) : (incomingAbg.be ? String(incomingAbg.be) : undefined));
        const newLactate = findVal("lactate") ?? (extracted.abgLactate ? String(extracted.abgLactate) : (incomingAbg.lactate ? String(incomingAbg.lactate) : undefined));
        const newSao2 = findVal("sao2") ?? (extracted.abgSao2 ? String(extracted.abgSao2) : (incomingAbg.sao2 ? String(incomingAbg.sao2) : undefined));
        const newFio2 = findVal("fio2") ?? (extracted.abgFio2 ? String(extracted.abgFio2) : (incomingAbg.fio2 ? String(incomingAbg.fio2) : undefined));
        const newNa = findVal("na") ?? (extracted.abgNa ? String(extracted.abgNa) : (incomingAbg.na ? String(incomingAbg.na) : undefined));
        const newK = findVal("k") ?? (extracted.abgK ? String(extracted.abgK) : (incomingAbg.k ? String(incomingAbg.k) : undefined));
        const newCl = findVal("cl") ?? (extracted.abgCl ? String(extracted.abgCl) : (incomingAbg.cl ? String(incomingAbg.cl) : undefined));
        const newHb = findVal("hb") ?? (extracted.abgHb ? String(extracted.abgHb) : (incomingAbg.hb ? String(incomingAbg.hb) : undefined));
        const newAnionGap = findVal("anionGap") ?? (extracted.abgAnionGap ? String(extracted.abgAnionGap) : (incomingAbg.ag || incomingAbg.anionGap ? String(incomingAbg.ag || incomingAbg.anionGap) : undefined));
        const newGlucose = findVal("glucose") ?? (extracted.abgGlucose ? String(extracted.abgGlucose) : (incomingAbg.glucose ? String(incomingAbg.glucose) : undefined));
        const newAa = findVal("aa") ?? (extracted.abgAa ? String(extracted.abgAa) : (incomingAbg.aa || incomingAbg.aaGradient ? String(incomingAbg.aa || incomingAbg.aaGradient) : undefined));

        const resolvedSampleType = extracted.vbgAbg?.type
          ? (extracted.vbgAbg.type === "VBG" ? "Venous (VBG)" : "Arterial (ABG)")
          : (incomingAbg.sampleType || existingAbg.sampleType || undefined);

        const mergedAbg = {
          ...existingAbg,
          ...(resolvedSampleType ? { sampleType: resolvedSampleType } : {}),
          ph: newPh ?? existingAbg.ph,
          pco2: newPco2 ?? existingAbg.pco2,
          po2: newPo2 ?? existingAbg.po2,
          hco3: newHco3 ?? existingAbg.hco3,
          be: newBe ?? existingAbg.be,
          lactate: newLactate ?? existingAbg.lactate,
          sao2: newSao2 ?? existingAbg.sao2,
          fio2: newFio2 ?? existingAbg.fio2,
          na: newNa ?? existingAbg.na,
          k: newK ?? existingAbg.k,
          cl: newCl ?? existingAbg.cl,
          hb: newHb ?? existingAbg.hb,
          ag: newAnionGap ?? existingAbg.ag ?? (existingAbg as any).anionGap,
          glucose: newGlucose ?? existingAbg.glucose,
          aa: newAa ?? existingAbg.aa,
          finalDiagnosis: extracted.abgDiagnosis || incomingAbg.finalDiagnosis || existingAbg.finalDiagnosis,
          clinicalInterpretation: extracted.abgInterpretation || incomingAbg.clinicalInterpretation || existingAbg.clinicalInterpretation,
          ...(incomingAbg.interpretation ? { interpretation: incomingAbg.interpretation } : {}),
        };

        // Resolve ECG
        const existingEcgNotes = existingSurvey.adjuncts?.ecgNotes || existingMatch?.adjuncts?.ecgNotes || existingMatch?.adjuncts?.ecgFindings || "";
        const incomingEcg = extracted.ecg || extracted.ecgNotes || extracted.ecgFindings || "";
        const mergedEcgNotes = (() => {
          if (!incomingEcg) return existingEcgNotes;
          if (!existingEcgNotes) return incomingEcg;
          if (existingEcgNotes.toLowerCase().includes(incomingEcg.toLowerCase())) return existingEcgNotes;
          return `${existingEcgNotes} | ${incomingEcg}`;
        })();

        // Resolve EFAST
        const existingEfastNotes = existingSurvey.adjuncts?.efastNotes || existingMatch?.adjuncts?.efastNotes || "";
        const incomingEfastParts = extracted.fastFindings ? [
          extracted.fastFindings.heart ? `Heart: ${extracted.fastFindings.heart}` : null,
          extracted.fastFindings.abdomen ? `Abdomen: ${extracted.fastFindings.abdomen}` : null,
          extracted.fastFindings.pelvis ? `Pelvis: ${extracted.fastFindings.pelvis}` : null,
          extracted.fastFindings.bladder ? `Bladder: ${extracted.fastFindings.bladder}` : null,
          extracted.fastFindings.suprapubic ? `Suprapubic: ${extracted.fastFindings.suprapubic}` : null,
          extracted.fastFindings.lungs ? `Lungs: ${extracted.fastFindings.lungs}` : null,
        ].filter(Boolean) : [];
        const incomingEfast = incomingEfastParts.length > 0 ? incomingEfastParts.join(", ") : (extracted.efastNotes || "");
        const mergedEfastNotes = (() => {
          if (!incomingEfast) return existingEfastNotes;
          if (!existingEfastNotes) return incomingEfast;
          if (existingEfastNotes.toLowerCase().includes(incomingEfast.toLowerCase())) return existingEfastNotes;
          return `${existingEfastNotes} | ${incomingEfast}`;
        })();

        // Resolve Echo
        const existingEchoNotes = existingSurvey.adjuncts?.echoNotes || existingSurvey.adjuncts?.echoFindings || existingMatch?.adjuncts?.echoNotes || existingMatch?.adjuncts?.echoFindings || "";
        const incomingEcho = extracted.echo || extracted.echoNotes || extracted.echoFindings || "";
        const mergedEchoNotes = (() => {
          if (!incomingEcho) return existingEchoNotes;
          if (!existingEchoNotes) return incomingEcho;
          if (existingEchoNotes.toLowerCase().includes(incomingEcho.toLowerCase())) return existingEchoNotes;
          return `${existingEchoNotes} | ${incomingEcho}`;
        })();

        // Build updated survey
        const updatedSurvey: PrimarySurvey = {
          ...existingSurvey,
          ...(extractedPA.survey || {}),
          adjuncts: {
            ...(existingSurvey.adjuncts || {}),
            abg: mergedAbg,
            // Preserve manual dropdowns (ecgStatus, efastStatus, echoStatus) - NEVER overwrite!
            ecgStatus: existingSurvey.adjuncts?.ecgStatus,
            ecgNotes: mergedEcgNotes,
            efastStatus: existingSurvey.adjuncts?.efastStatus,
            efastNotes: mergedEfastNotes,
            echoStatus: existingSurvey.adjuncts?.echoStatus,
            echoNotes: mergedEchoNotes,
            echoFindings: mergedEchoNotes,
          }
        };

        return {
          ...existingPA,
          ...extractedPA,
          survey: updatedSurvey,
          airway: extractedPA.airway || extracted.airway || existingPA.airway || "",
          airwayStatus: extractedPA.airwayStatus || extracted.airwayStatus || existingPA.airwayStatus || "",
          breathing: extractedPA.breathing || extracted.breathing || existingPA.breathing || "",
          breathingStatus: extractedPA.breathingStatus || extracted.breathingStatus || existingPA.breathingStatus || "",
          circulation: extractedPA.circulation || extracted.circulation || existingPA.circulation || "",
          circulationStatus: extractedPA.circulationStatus || extracted.circulationStatus || existingPA.circulationStatus || "",
          disability: extractedPA.disability || extracted.disability || existingPA.disability || "",
          disabilityStatus: extractedPA.disabilityStatus || extracted.disabilityStatus || existingPA.disabilityStatus || "",
          exposure: extractedPA.exposure || extracted.exposure || existingPA.exposure || "",
          exposureStatus: extractedPA.exposureStatus || extracted.exposureStatus || existingPA.exposureStatus || ""
        };
      })(),
      secondarySurvey: (() => {
        const baseSurvey: Record<string, string> = { ...(existingMatch?.secondarySurvey || {}) };
        if (extracted.secondarySurvey && typeof extracted.secondarySurvey === 'object') {
          for (const [k, v] of Object.entries(extracted.secondarySurvey)) {
            if (v && typeof v === 'string' && v.trim()) {
              baseSurvey[k.toLowerCase()] = v.trim();
            }
          }
        }
        if (extracted.secondaryAssessment && typeof extracted.secondaryAssessment === 'string') {
          const parsed = parseSecondaryAssessmentToSurvey(extracted.secondaryAssessment);
          for (const [k, v] of Object.entries(parsed)) {
            if (v && typeof v === 'string' && v.trim()) {
              baseSurvey[k.toLowerCase()] = v.trim();
            }
          }
        }
        return Object.keys(baseSurvey).length > 0 ? baseSurvey : undefined;
      })(),
      secondaryAssessment: (() => {
        const baseSurvey: Record<string, string> = { ...(existingMatch?.secondarySurvey || {}) };
        if (extracted.secondarySurvey && typeof extracted.secondarySurvey === 'object') {
          for (const [k, v] of Object.entries(extracted.secondarySurvey)) {
            if (v && typeof v === 'string' && v.trim()) {
              baseSurvey[k.toLowerCase()] = v.trim();
            }
          }
        }
        if (extracted.secondaryAssessment && typeof extracted.secondaryAssessment === 'string') {
          const parsed = parseSecondaryAssessmentToSurvey(extracted.secondaryAssessment);
          for (const [k, v] of Object.entries(parsed)) {
            if (v && typeof v === 'string' && v.trim()) {
              baseSurvey[k.toLowerCase()] = v.trim();
            }
          }
        } else if (existingMatch?.secondaryAssessment) {
          const parsed = parseSecondaryAssessmentToSurvey(existingMatch.secondaryAssessment);
          for (const [k, v] of Object.entries(parsed)) {
            if (v && typeof v === 'string' && v.trim() && !baseSurvey[k.toLowerCase()]) {
              baseSurvey[k.toLowerCase()] = v.trim();
            }
          }
        }
        const parts: string[] = [];
        if (baseSurvey.general) parts.push(`General: ${baseSurvey.general}`);
        if (baseSurvey.cvs) parts.push(`CVS: ${baseSurvey.cvs}`);
        if (baseSurvey.respiratory) parts.push(`RS: ${baseSurvey.respiratory}`);
        if (baseSurvey.abdomen) parts.push(`PA: ${baseSurvey.abdomen}`);
        if (baseSurvey.cns) parts.push(`CNS: ${baseSurvey.cns}`);
        if (baseSurvey.extremities) parts.push(`Extremities: ${baseSurvey.extremities}`);
        if (parts.length > 0) return parts.join("\n");
        return extracted.secondaryAssessment || existingMatch?.secondaryAssessment || "";
      })(),
      investigations: (() => {
        const existingInv = existingMatch?.investigations || [];
        const newInv = extracted.investigations || (extracted.labs ? extracted.labs.map((l: any, i: number) => ({ id: `inv-${Date.now()}-${i}`, testName: l.name || l, result: l.value || "Ordered", orderTime: new Date().toLocaleTimeString(), resultTime: "Pending", isAbnormal: false })) : []);
        if (!newInv || newInv.length === 0) return existingInv;
        const merged = [...existingInv];
        for (const item of newInv) {
          const exists = merged.some(m => m.testName.toLowerCase() === (item.testName || "").toLowerCase());
          if (!exists) {
            merged.push(item);
          }
        }
        return merged;
      })(),
      investigationImaging: (() => {
        const existingImg = existingMatch?.investigationImaging || "";
        const newImg = extracted.investigationImaging || (extracted.imaging ? (Array.isArray(extracted.imaging) ? extracted.imaging.map((i: any) => typeof i === 'string' ? i : (i.value ? `${i.name}: ${i.value}` : i.name)).join(", ") : extracted.imaging) : "");
        if (!newImg) return existingImg;
        if (!existingImg) return newImg;
        if (existingImg.includes(newImg)) return existingImg;
        return `${existingImg}, ${newImg}`;
      })(),
      investigationLabsOrdered: (() => {
        const existingLabs = existingMatch?.investigationLabsOrdered || "";
        const newLabs = extracted.investigationLabsOrdered || (extracted.labs ? (Array.isArray(extracted.labs) ? extracted.labs.map((l: any) => typeof l === 'string' ? l : (l.value ? `${l.name}: ${l.value}` : l.name)).join(", ") : extracted.labs) : "");
        if (!newLabs) return existingLabs;
        if (!existingLabs) return newLabs;
        if (existingLabs.includes(newLabs)) return existingLabs;
        return `${existingLabs}, ${newLabs}`;
      })(),
      treatments: (() => {
        const existingTrt = existingMatch?.treatments || [];
        const newTrt = (extracted.treatments ? extracted.treatments.map((t: any) => ({ ...t, provenance: t.provenance || "scribe" })) : null) || (extracted.treatmentGiven ? extracted.treatmentGiven.map((t: any, i: number) => ({ id: `trt-${Date.now()}-${i}`, drugName: typeof t === 'string' ? t : (t.drugName || t.name || ""), dose: typeof t === 'string' ? "" : (t.dose || ""), route: typeof t === 'string' ? "" : (t.route || ""), instruction: typeof t === 'string' ? "" : (t.instruction || ""), timeGiven: typeof t === 'string' ? "" : (t.timeGiven || ""), ipsgVerified: false, provenance: "scribe" as const })) : []);
        if (!newTrt || newTrt.length === 0) return existingTrt;
        const merged = [...existingTrt];
        for (const item of newTrt) {
          const exists = merged.some(m => m.drugName.toLowerCase() === (item.drugName || "").toLowerCase() && (!item.dose || m.dose === item.dose));
          if (!exists) {
            merged.push(item);
          }
        }
        return merged;
      })(),
      treatmentNotes: extracted.treatmentNotes || existingMatch?.treatmentNotes || undefined,
      proceduresChecked: existingMatch?.proceduresChecked || undefined,
      otherProcedures: existingMatch?.otherProcedures || undefined,
      procedureNotes: Array.isArray(existingMatch?.procedureNotes) ? existingMatch.procedureNotes : [],
      provisionalPrimaryDiagnosis: extracted.diagnosis || existingMatch?.provisionalPrimaryDiagnosis || undefined,
      progressNotes: (() => {
        const existingNotes = (existingMatch?.progressNotes || "").trim();
        const cleanExisting = (existingNotes === "Case created via ErMate Voice Scribe dictation.") ? "" : existingNotes;

        // If there is NO existing established case sheet / no existingMatch:
        // Initial Scribe dictation maps strictly into structured initial Case Sheet.
        // It must NOT enter progressNotes / Clinical Notes / Addendum.
        if (!existingMatch || !isEstablishedCaseSheet(existingMatch)) {
          return cleanExisting;
        }

        // Collect new updates to append
        const updatesToAppend: string[] = [];

        // 1. Check extracted.clinicianUpdates
        if (Array.isArray(extracted.clinicianUpdates) && extracted.clinicianUpdates.length > 0) {
          for (const item of extracted.clinicianUpdates) {
            const text = (typeof item === 'string' ? item : item?.text || "").trim();
            if (!text) continue;
            if (/^(?:hi|hello|hey|good\s+morning|good\s+evening|good\s+afternoon)[\s!.]*$/i.test(text)) continue;
            if (cleanExisting.includes(text) || updatesToAppend.some(u => u.includes(text))) continue;
            const time = displayTimeForUpdate(item);
            updatesToAppend.push(`[${time}] — ${text}`);
          }
        } else if (extracted.clinicianUpdateText && typeof extracted.clinicianUpdateText === "string") {
          const text = extracted.clinicianUpdateText.trim();
          if (text && !cleanExisting.includes(text) && !/^(?:hi|hello|hey|good\s+morning|good\s+evening|good\s+afternoon)[\s!.]*$/i.test(text)) {
            const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            updatesToAppend.push(`[${time}] — ${text}`);
          }
        }

        // 2. Check extracted.chronologicalNotes
        if (Array.isArray(extracted.chronologicalNotes) && extracted.chronologicalNotes.length > 0) {
          for (const note of extracted.chronologicalNotes) {
            const entry = (typeof note === 'string' ? note : (note?.entry || note?.text || "")).trim();
            if (!entry) continue;
            if (cleanExisting.includes(entry) || updatesToAppend.some(u => u.includes(entry))) continue;
            const time = (typeof note === 'object' && note.timestamp) ? note.timestamp : new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            updatesToAppend.push(`[${time}] — ${entry}`);
          }
        }

        // 3. Check direct extracted.progressNotes
        if (extracted.progressNotes && typeof extracted.progressNotes === "string") {
          const directNote = extracted.progressNotes.trim();
          if (directNote && directNote !== "Case created via ErMate Voice Scribe dictation." && !cleanExisting.includes(directNote) && !updatesToAppend.some(u => u.includes(directNote))) {
            const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            updatesToAppend.push(`[${time}] — ${directNote}`);
          }
        }

        if (updatesToAppend.length > 0) {
          return cleanExisting ? `${cleanExisting}\n\n${updatesToAppend.join("\n")}` : updatesToAppend.join("\n");
        }

        return cleanExisting;
      })(),
      dispositionAndPlan: {
        ...(existingMatch?.dispositionAndPlan || {}),
        consultsRequested: deduplicateConsultations([
          ...(existingMatch?.dispositionAndPlan?.consultsRequested || []),
          ...((existingMatch as any)?.consultsRequested || []),
          ...(extracted.consultations || []),
          ...(extracted.consultsRequested || []),
          ...(extracted.dispositionAndPlan?.consultsRequested || [])
        ]),
        managementPlan: (() => {
          const existingPlan = existingMatch?.dispositionAndPlan?.managementPlan || "";
          const newPlan = extracted.managementPlan || (Array.isArray(extracted.plan) ? extracted.plan.join("; ") : (extracted.plan || ""));
          if (!newPlan) return existingPlan;
          if (!existingPlan) return newPlan;
          if (existingPlan.includes(newPlan)) return existingPlan;
          return `${existingPlan}; ${newPlan}`;
        })(),
        followUpAdvice: extracted.followUpAdvice || existingMatch?.dispositionAndPlan?.followUpAdvice || undefined,
        dispositionStatus: extracted.dispositionType || existingMatch?.dispositionAndPlan?.dispositionStatus || undefined,
        // A short stated destination ("SICU / OT shift") shows under Destination on the case sheet, not only in notes.
        destinationUnit: existingMatch?.dispositionAndPlan?.destinationUnit
          || (typeof extracted.disposition === "string" && extracted.disposition.trim().length > 0 && extracted.disposition.trim().length <= 80
            ? extracted.disposition.trim()
            : undefined),
      },
      conditionAtShift: (extracted.conditionAtShift || existingMatch?.conditionAtShift || undefined) as any,
      dischargeInfo: existingMatch?.dischargeInfo ? {
        ...existingMatch.dischargeInfo,
        caseUpdatedAfterPreparation: true
      } : null,
      differentials: (() => {
        const existingDiffs = existingMatch?.differentials || [];
        if (!extracted.differentialDiagnosis) return existingDiffs;
        const newDiff = { diagnosis: extracted.differentialDiagnosis, status: "POSSIBLE" as const, reasoning: "", citations: [], nextSteps: [] };
        if (existingDiffs.some(d => d.diagnosis.toLowerCase() === newDiff.diagnosis.toLowerCase())) {
          return existingDiffs;
        }
        return [...existingDiffs, newDiff];
      })(),
      isPediatric: resolvedIsPediatric,
      pediatricDetails: (() => {
        const existingPed = existingMatch?.pediatricDetails || {};
        const incomingPed = extracted.pediatricDetails || {};
        const hasIncoming = Boolean(extracted.pediatricDetails || extracted.patientWeight || extracted.weight);
        if (!hasIncoming && !existingMatch?.pediatricDetails) {
          return undefined;
        }
        const mergedPed = { ...existingPed, ...incomingPed };
        const rawWeight = incomingPed.patientWeight ?? incomingPed.weight ?? extracted.patientWeight ?? extracted.weight ?? existingPed.patientWeight ?? existingPed.weight;
        if (rawWeight !== undefined && rawWeight !== null && String(rawWeight).trim() !== "") {
          mergedPed.patientWeight = String(rawWeight).trim();
          mergedPed.weight = String(rawWeight).trim();
        }
        return Object.keys(mergedPed).length > 0 ? mergedPed : undefined;
      })(),
      status: "Active",
      savedTime: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      timeSpentMin: 1,
      doctorEmail: prof.email || user?.email || "",
      doctorName: docFormattedName,
      hospital: prof.hospital,
      ipsgChecklist: existingMatch?.ipsgChecklist || {
        ipsg1IdentifiersVerified: null,
        ipsg2ReadBackPerformed: null,
        ipsg3HighAlertDoubleChecked: null,
        ipsg4TimeOutPerformed: null,
        ipsg5HandHygieneComplied: null,
        ipsg6FallRiskAssessed: null
      },
      vulnerableAssessment: existingMatch?.vulnerableAssessment || {
        isVulnerable: finalAge !== null && (finalAge < 16 || finalAge > 65),
        vulnerableType: finalAge !== null && finalAge < 16 ? "Pediatric" : finalAge !== null && finalAge > 65 ? "Geriatric" : "",
        nutritionalScreenPassed: true,
        functionalAssessmentScore: "Independent",
        abuseScreenNegative: true
      },
      consentTimeOut: existingMatch?.consentTimeOut || {
        procedureConsentObtained: false,
        procedureTimeOutPerformed: false
      },
      dispositionDetails: (() => {
        const existingDisp = existingMatch?.dispositionDetails;
        const incomingObs = (typeof extracted.disposition === "string" ? extracted.disposition.trim() : "");
        const existingObs = (existingDisp?.observationNotes || "").trim();
        const mergedObs = (() => {
          if (!incomingObs) return existingObs;
          if (!existingObs) return incomingObs;
          if (existingObs.toLowerCase().includes(incomingObs.toLowerCase())) return existingObs;
          return `${existingObs} | ${incomingObs}`;
        })();

        const resolvedResident = extracted.emResident || existingDisp?.residentName || docFormattedName;
        const resolvedConsultant = extracted.emConsultant || existingDisp?.consultantName || resolvedConsultantName;

        return {
          ...(existingDisp || {}),
          ...(extracted.dispositionType ? { dispositionType: extracted.dispositionType } : {}),
          durationInEr: existingDisp?.durationInEr || "",
          residentName: resolvedResident,
          consultantName: resolvedConsultant,
          observationNotes: mergedObs
        } as any;
      })(),
      adjuncts: {
        ...(existingMatch?.adjuncts || {}),
        ecgDone: (extracted.ecg ? "true" : undefined) || existingMatch?.adjuncts?.ecgDone,
        ecgNotes: (() => {
          const existingEcgNotes = existingMatch?.adjuncts?.ecgNotes || existingMatch?.adjuncts?.ecgFindings || "";
          const incomingEcg = extracted.ecg || extracted.ecgNotes || extracted.ecgFindings || "";
          if (!incomingEcg) return existingEcgNotes;
          if (!existingEcgNotes) return incomingEcg;
          if (existingEcgNotes.toLowerCase().includes(incomingEcg.toLowerCase())) return existingEcgNotes;
          return `${existingEcgNotes} | ${incomingEcg}`;
        })(),
        echoDone: (extracted.echo ? "true" : undefined) || existingMatch?.adjuncts?.echoDone,
        echoFindings: (() => {
          const existingEchoNotes = existingMatch?.adjuncts?.echoNotes || existingMatch?.adjuncts?.echoFindings || "";
          const incomingEcho = extracted.echo || extracted.echoNotes || extracted.echoFindings || "";
          if (!incomingEcho) return existingEchoNotes;
          if (!existingEchoNotes) return incomingEcho;
          if (existingEchoNotes.toLowerCase().includes(incomingEcho.toLowerCase())) return existingEchoNotes;
          return `${existingEchoNotes} | ${incomingEcho}`;
        })(),
        echoNotes: (() => {
          const existingEchoNotes = existingMatch?.adjuncts?.echoNotes || existingMatch?.adjuncts?.echoFindings || "";
          const incomingEcho = extracted.echo || extracted.echoNotes || extracted.echoFindings || "";
          if (!incomingEcho) return existingEchoNotes;
          if (!existingEchoNotes) return incomingEcho;
          if (existingEchoNotes.toLowerCase().includes(incomingEcho.toLowerCase())) return existingEchoNotes;
          return `${existingEchoNotes} | ${incomingEcho}`;
        })(),
        ...(extracted.fastFindings ? (() => {
          const f = extracted.fastFindings;
          const parts = [
            f.heart ? `Heart: ${f.heart}` : null,
            f.abdomen ? `Abdomen: ${f.abdomen}` : null,
            f.pelvis ? `Pelvis: ${f.pelvis}` : null,
            f.bladder ? `Bladder: ${f.bladder}` : null,
            f.suprapubic ? `Suprapubic: ${f.suprapubic}` : null,
            f.lungs ? `Lungs: ${f.lungs}` : null,
          ].filter(Boolean);
          const notes = parts.length > 0 ? parts.join(", ") : (extracted.efastNotes || "");
          return notes ? {
            efastNotes: [existingMatch?.adjuncts?.efastNotes, notes].filter(Boolean).join(" | "),
          } : {};
        })() : (extracted.efastNotes ? {
          efastNotes: [existingMatch?.adjuncts?.efastNotes, extracted.efastNotes].filter(Boolean).join(" | "),
        } : {})),
        ...(extracted.vbgAbg?.values?.length > 0 ? {
          abgStatus: "done",
          abgSampleType: extracted.vbgAbg.type === "VBG" ? "Venous (VBG)" : (extracted.vbgAbg.type === "ABG" ? "Arterial (ABG)" : existingMatch?.adjuncts?.abgSampleType),
          abgPh: extracted.vbgAbg.values.find((v: any) => v.param === "ph")?.value ?? existingMatch?.adjuncts?.abgPh,
          abgPco2: extracted.vbgAbg.values.find((v: any) => v.param === "pco2")?.value ?? existingMatch?.adjuncts?.abgPco2,
          abgHco3: extracted.vbgAbg.values.find((v: any) => v.param === "hco3")?.value ?? existingMatch?.adjuncts?.abgHco3,
          abgLactate: extracted.vbgAbg.values.find((v: any) => v.param === "lactate")?.value ?? existingMatch?.adjuncts?.abgLactate,
          abgNa: extracted.vbgAbg.values.find((v: any) => v.param === "na")?.value ?? existingMatch?.adjuncts?.abgNa,
          abgK: extracted.vbgAbg.values.find((v: any) => v.param === "k")?.value ?? existingMatch?.adjuncts?.abgK,
          abgCl: extracted.vbgAbg.values.find((v: any) => v.param === "cl")?.value ?? existingMatch?.adjuncts?.abgCl,
          abgPo2: extracted.vbgAbg.values.find((v: any) => v.param === "po2")?.value ?? existingMatch?.adjuncts?.abgPo2,
          abgHb: extracted.vbgAbg.values.find((v: any) => v.param === "hb")?.value ?? existingMatch?.adjuncts?.abgHb,
          abgBe: extracted.vbgAbg.values.find((v: any) => v.param === "be")?.value ?? existingMatch?.adjuncts?.abgBe,
          abgAnionGap: extracted.vbgAbg.values.find((v: any) => v.param === "anionGap")?.value ?? existingMatch?.adjuncts?.abgAnionGap,
          abgGlucose: extracted.vbgAbg.values.find((v: any) => v.param === "glucose")?.value ?? existingMatch?.adjuncts?.abgGlucose,
          abgSao2: extracted.vbgAbg.values.find((v: any) => v.param === "sao2")?.value ?? existingMatch?.adjuncts?.abgSao2,
          abgFio2: extracted.vbgAbg.values.find((v: any) => v.param === "fio2")?.value ?? existingMatch?.adjuncts?.abgFio2,
          abgAa: extracted.vbgAbg.values.find((v: any) => v.param === "aa")?.value ?? existingMatch?.adjuncts?.abgAa,
        } : {}),
      },
      vitalsHistory: (() => {
        const existingHist = existingMatch?.vitalsHistory || [];
        const hasNewVitals = Boolean(
          extracted.vitals &&
          (extracted.vitals.bp || extracted.vitals.hr || extracted.vitals.spo2 || extracted.vitals.rr || extracted.vitals.temp)
        );
        // LOCKED RULE: If no new vitals are dictated, do not create a new vitalsHistory entry.
        // Return existing history as-is (empty array if none exists).
        if (!hasNewVitals) {
          return existingHist;
        }

        const rawBp = extracted.vitals?.bp ? String(extracted.vitals.bp).trim() : "";
        const bpParts = rawBp ? rawBp.split("/") : [];
        const sysVal = bpParts[0] && !isNaN(parseInt(bpParts[0], 10)) ? parseInt(bpParts[0], 10) : null;
        const diaVal = bpParts[1] && !isNaN(parseInt(bpParts[1], 10)) ? parseInt(bpParts[1], 10) : null;
        const hrVal = extracted.vitals?.hr && !isNaN(parseInt(extracted.vitals.hr, 10)) ? parseInt(extracted.vitals.hr, 10) : null;
        const spo2Val = extracted.vitals?.spo2 && !isNaN(parseInt(extracted.vitals.spo2, 10)) ? parseInt(extracted.vitals.spo2, 10) : null;
        const rrVal = extracted.vitals?.rr && !isNaN(parseInt(extracted.vitals.rr, 10)) ? parseInt(extracted.vitals.rr, 10) : null;
        const tempVal = extracted.vitals?.temp && !isNaN(parseFloat(extracted.vitals.temp)) ? parseFloat(extracted.vitals.temp) : null;

                const newRecord: VitalsRecord = {
          ...newObservationMeta(), // ← NEW
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          bp: rawBp,
          systolic: sysVal,
          diastolic: diaVal,
          hr: hrVal,
          spo2: spo2Val,
          rr: rrVal,
          temp: tempVal
        };

        return existingHist.length > 0 ? [...existingHist, newRecord] : [newRecord];
      })(),
    };

    return newCase;
  };

  const handleSaveExtractedVoiceCase = async (
    extracted: any, 
    options?: { autoNavigate?: boolean; existingCaseId?: string | null; expectedCaseRevision?: number | null; expectedUpdatedAt?: string | null }
  ): Promise<string> => {
    const shouldNavigate = options?.autoNavigate !== false;
    const existingId = options?.existingCaseId;
    let newCaseId = existingId;
    let reservedDisplayId: string | undefined = undefined;

    if (!newCaseId) {
      newCaseId = generateInternalCaseId();
      try {
        const reserved = await reserveNextDisplaySequence(db);
        reservedDisplayId = reserved.displayId;
      } catch (err: any) {
        console.error("[handleSaveExtractedVoiceCase] Failed to reserve displayId sequence:", err);
        triggerNotification("Registration Error", err?.message || "Could not reserve daily case ID.", "warning");
        throw err;
      }
    }
    let existingMatch = cases.find(c => c.id === newCaseId) || null;
    if (!existingMatch && existingId) {
      try {
        const snap = await getDoc(doc(db, "cases", existingId));
        if (snap.exists()) {
          existingMatch = snap.data() as ClinicalCase;
        }
      } catch (e) {
        console.warn("Could not load existing case for voice extraction:", e);
      }
    }
    
    let workspaceMetadata: any = {};
    if (!existingMatch) {
      if (!auth.currentUser) throw new Error("Not authenticated");
      const workspace = await resolveWorkspaceForUser(auth.currentUser.uid);
      workspaceMetadata = {
        workspaceType: workspace.workspaceType,
        ownerUid: workspace.ownerUid,
        hospitalId: workspace.hospitalId,
      };
    }

    const newCase = buildExtractedCaseDraft(existingMatch || null, extracted, {
      caseId: newCaseId,
      ...(reservedDisplayId ? { displayId: reservedDisplayId } : {}),
      workspaceMetadata,
      profile,
      currentUser: auth.currentUser,
      teamMembers,
    });

    const isExistingPersistent = Boolean(existingMatch && !existingMatch.id.startsWith("trial-"));
    const gate = canPersistClinicalData({
      user: auth.currentUser,
      profile,
      canonicalMembership: selfMembership,
      erPhysicalBedCapacity,
      hasExistingCase: isExistingPersistent,
    });

    if (!gate.canSave) {
      newCase.id = newCase.id || "trial-" + Date.now();
      newCase.displayId = newCase.displayId || "TRIAL-1";
      (newCase as any).isTrial = true;
      (newCase as any).syncStatus = "local-only";
      (newCase as any).persistenceStatus = "unpersisted-trial";
      if (!assignActiveTrialCase(newCase)) throw new Error("Your sign-in could not be confirmed. Please sign in again; the case was not kept.");
      setCases(prev => [newCase, ...prev.filter(c => c.id !== newCase.id)]);
      setSelectedCaseId(newCase.id);
      setVoiceScribeCaseId(newCase.id);
      setShowVoiceScribeChat(false);
      setShowTrialSaveModal(true);
      triggerNotification(
        "Trial Mode (Local Only)",
        "Complete your profile to save permanently. Case is stored in local memory only.",
        "warning"
      );
      return newCase.id;
    }

    try {
      const cleanCase = sanitizeForFirestore(newCase);
      if (isExistingPersistent) {
        const caseRef = doc(db, "cases", newCase.id);
        await runTransaction(db, async (tx) => {
          const liveSnap = await tx.get(caseRef);
          if (!liveSnap.exists()) {
            const deletedErr: any = new Error(
              "This patient chart was deleted on another screen. Please refresh your patient list."
            );
            deletedErr.code = "CASE_DELETED";
            throw deletedErr;
          }
          const existingAny = existingMatch as any;
          const expectedRev =
            options?.expectedCaseRevision !== undefined && options?.expectedCaseRevision !== null
              ? options.expectedCaseRevision
              : typeof existingAny?.revision === "number"
              ? existingAny.revision
              : null;
          const expectedUpdated =
            typeof options?.expectedUpdatedAt === "string" && options.expectedUpdatedAt.trim().length > 0
              ? options.expectedUpdatedAt
              : typeof existingAny?.updatedAt === "string" && existingAny.updatedAt.trim().length > 0
              ? existingAny.updatedAt
              : null;
          const freshness = checkCaseRevisionFreshness(
            {
              expectedRevision: expectedRev,
              expectedUpdatedAt: expectedUpdated,
            },
            liveSnap.data(),
            { requireMetadataOnPersistent: true }
          );
          if (!freshness.fresh) {
            const staleErr: any = new Error(
              freshness.reason || "This patient chart changed on another screen. Please refresh before saving."
            );
            staleErr.code = "STALE_CONTEXT";
            throw staleErr;
          }
          tx.set(caseRef, cleanCase, { merge: true });
        });
      } else {
        await setDoc(doc(db, "cases", newCase.id), cleanCase, { merge: true });
      }
      if (newCase.workspaceType === "hospital" && newCase.departmentId) {
        try {
          await setDoc(doc(db, "departments", newCase.departmentId, "cases", newCase.id), cleanCase, { merge: true });
        } catch (deptErr) {
          console.warn("Secondary department index write failed (primary case was persisted):", deptErr);
        }
      }
    } catch (err: any) {
      console.error("Error saving extracted voice case:", err);
      if (err?.code === "STALE_CONTEXT" || err?.code === "CASE_DELETED") {
        triggerNotification(
          err?.code === "CASE_DELETED" ? "Chart Removed Elsewhere" : "Chart Updated Elsewhere",
          err.message,
          "warning"
        );
        throw err;
      }
      if (!err?.message?.includes("offline") && !err?.message?.includes("unavailable")) {
        handleFirestoreError(err, OperationType.WRITE, "cases");
      }
      triggerNotification("Save Failed", "Unable to save this case. Please try again.", "warning");
      throw err;
    }

    setCases(prev => {
      const idx = prev.findIndex(c => c.id === newCase.id);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = newCase;
        return copy;
      }
      return [newCase, ...prev];
    });

    setSavedBanner({
      visible: true,
      patientName: newCase.patient.name,
      caseId: newCase.id
    });

    if (shouldNavigate) {
      setSelectedCaseId(newCaseId);
      setShowVoiceScribeChat(false);
      setActiveFormMode(null);
      setShowDischargeSummaryId(null);
      triggerNotification("Case Sheet Ready", "Case Sheet prepared successfully.", "success");
    } else {
      triggerNotification("Case Sheet Extracted", `Case sheet extracted and saved. Voice case (${newCase.patient.name}) updated in Emergency Dashboard.`, "info");
    }

    checkConsentOnCaseSaved();
    return newCaseId;
  };

  /**
   * MATE / Voice Scribe ensure draft case:
   * Establishes a draft ClinicalCase shell linked to a Scribe session on explicit new-patient intent.
   */
  const handleEnsureDraftCase = async (
    sessionId: string,
    options?: { bedNo?: string; forceNew?: boolean }
  ): Promise<string> => {
    const user = auth.currentUser;
    if (!user) throw new Error("Not authenticated");

    if (!sessionId) {
      throw new Error("Missing Scribe session ID");
    }

    const requestedBedNo =
      typeof options?.bedNo === "string" && options.bedNo.trim()
        ? options.bedNo.trim()
        : null;

    const upsertCaseLocally = (caseItem: ClinicalCase) => {
      setCases(prev => {
        const idx = prev.findIndex(c => c.id === caseItem.id);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = caseItem;
          return next;
        }
        return [caseItem, ...prev];
      });
    };

    const linkAndVerify = async (caseId: string): Promise<boolean> => {
      try {
        const linkResult = await linkScribeSessionAndCase(sessionId, caseId);
        const verified =
          linkResult.success && (await verifyTwoSidedLink(sessionId, caseId));

        if (!verified) {
          console.warn(
            "[handleEnsureDraftCase] Two-sided Scribe link pending:",
            linkResult.error || "verification incomplete"
          );
          triggerNotification(
            "Scribe Link Pending",
            "Draft case was saved, but Scribe history linkage is still pending.",
            "warning"
          );
        }

        return verified;
      } catch (linkErr: any) {
        console.error(
          "[handleEnsureDraftCase] Failed to establish two-sided Scribe link:",
          linkErr
        );
        triggerNotification(
          "Scribe Link Pending",
          "Draft case was saved, but Scribe history linkage is still pending.",
          "warning"
        );
        return false;
      }
    };

    /*
     * 1. Read current session from Firestore first.
     * The session is authoritative for an already-established link.
     * If parent case context and session linkage disagree, fail closed.
     */
    const sessionSnap = await getDoc(doc(db, "scribeSessions", sessionId));
    if (!sessionSnap.exists()) {
      throw new Error("Scribe session not found");
    }

    const sessionData = sessionSnap.data();
    const linkedCaseId =
      typeof sessionData?.linkedCaseId === "string" && sessionData.linkedCaseId.trim()
        ? sessionData.linkedCaseId.trim()
        : null;

    if (voiceScribeCaseId && linkedCaseId && voiceScribeCaseId !== linkedCaseId) {
      throw new Error(
        "Scribe session/case mismatch detected. Draft creation stopped."
      );
    }

    /*
     * 2. Idempotent recovery / existing linked case:
     * If this session is already linked to a case, reuse that ClinicalCase.
     */
    if (linkedCaseId) {
      let linkedCase = cases.find(c => c.id === linkedCaseId) || null;
      if (!linkedCase) {
        const linkedCaseSnap = await getDoc(doc(db, "cases", linkedCaseId));
        if (!linkedCaseSnap.exists()) {
          throw new Error("Scribe session points to a ClinicalCase that does not exist.");
        }
        linkedCase = {
          ...(linkedCaseSnap.data() as ClinicalCase),
          id: linkedCaseId,
        };
      }

      if (requestedBedNo) {
        const existingBedNo =
          typeof linkedCase.bedNo === "string" && linkedCase.bedNo.trim()
            ? linkedCase.bedNo.trim()
            : null;

        if (existingBedNo && existingBedNo !== requestedBedNo) {
          throw new Error(
            `Existing case is already assigned to Bed ${existingBedNo}; refusing to reassign it automatically to Bed ${requestedBedNo}.`
          );
        }

        if (!existingBedNo) {
          await setDoc(
            doc(db, "cases", linkedCaseId),
            sanitizeForFirestore({
              bedNo: requestedBedNo,
              lastEditedBy: user.uid,
              lastEditedAt: new Date().toISOString(),
            }),
            { merge: true }
          );

          linkedCase = {
            ...linkedCase,
            bedNo: requestedBedNo,
            lastEditedBy: user.uid,
            lastEditedAt: new Date().toISOString(),
          };
        }
      }

      upsertCaseLocally(linkedCase);
      await linkAndVerify(linkedCaseId);
      setVoiceScribeCaseId(linkedCaseId);
      return linkedCaseId;
    }

    /*
     * 3. Existing case context in App:
     * If App already has a case context but session is not yet linked,
     * attach this session to that exact existing case. Never create duplicate.
     */
    // forceNew: MATE is starting a DIFFERENT patient (vetted vacant bed) while another case is open.
    // The open case must not be reused or re-bedded, so skip the "attach to current case" branch.
    if (voiceScribeCaseId && shouldAttachToOpenCase(voiceScribeCaseId, options?.forceNew)) {
      let existingCase = cases.find(c => c.id === voiceScribeCaseId) || null;
      if (!existingCase) {
        const existingCaseSnap = await getDoc(doc(db, "cases", voiceScribeCaseId));
        if (!existingCaseSnap.exists()) {
          throw new Error("Current Scribe case context does not exist in Firestore.");
        }
        existingCase = {
          ...(existingCaseSnap.data() as ClinicalCase),
          id: voiceScribeCaseId,
        };
      }

      if (requestedBedNo) {
        const existingBedNo =
          typeof existingCase.bedNo === "string" && existingCase.bedNo.trim()
            ? existingCase.bedNo.trim()
            : null;

        if (existingBedNo && existingBedNo !== requestedBedNo) {
          throw new Error(
            `Current case is already assigned to Bed ${existingBedNo}; refusing to reassign it automatically to Bed ${requestedBedNo}.`
          );
        }

        if (!existingBedNo) {
          await setDoc(
            doc(db, "cases", voiceScribeCaseId),
            sanitizeForFirestore({
              bedNo: requestedBedNo,
              lastEditedBy: user.uid,
              lastEditedAt: new Date().toISOString(),
            }),
            { merge: true }
          );

          existingCase = {
            ...existingCase,
            bedNo: requestedBedNo,
            lastEditedBy: user.uid,
            lastEditedAt: new Date().toISOString(),
          };
        }
      }

      upsertCaseLocally(existingCase);
      await linkAndVerify(voiceScribeCaseId);
      setVoiceScribeCaseId(voiceScribeCaseId);
      return voiceScribeCaseId;
    }

    /*
     * 4. Check if cases array already has a case linked via scribeSessionId
     */
    const existingBySession = cases.find(c => c.scribeSessionId === sessionId);
    if (existingBySession) {
      if (requestedBedNo) {
        const existingBedNo =
          typeof existingBySession.bedNo === "string" && existingBySession.bedNo.trim()
            ? existingBySession.bedNo.trim()
            : null;

        if (existingBedNo && existingBedNo !== requestedBedNo) {
          throw new Error(
            `Existing case is already assigned to Bed ${existingBedNo}; refusing to reassign it automatically to Bed ${requestedBedNo}.`
          );
        }

        if (!existingBedNo) {
          existingBySession.bedNo = requestedBedNo;
          await setDoc(
            doc(db, "cases", existingBySession.id),
            sanitizeForFirestore({
              bedNo: requestedBedNo,
              lastEditedBy: user.uid,
              lastEditedAt: new Date().toISOString(),
            }),
            { merge: true }
          );
        }
      }
      upsertCaseLocally(existingBySession);
      await linkAndVerify(existingBySession.id);
      setVoiceScribeCaseId(existingBySession.id);
      return existingBySession.id;
    }

    /*
     * 5. Brand new intake: create minimal ClinicalCase shell using buildExtractedCaseDraft
     */
    const gate = canPersistClinicalData({
      user,
      profile,
      canonicalMembership: selfMembership,
      erPhysicalBedCapacity,
      hasExistingCase: false,
    });

    if (!gate.canSave) {
      const trialId = "trial-" + Date.now();
      const trialDisplayId = "TRIAL-" + (requestedBedNo ? "B" + requestedBedNo : "1");
      const draftCase = buildExtractedCaseDraft(null, {
        bedNo: requestedBedNo || "",
        displayId: trialDisplayId,
      }, {
        caseId: trialId,
        displayId: trialDisplayId,
        workspaceMetadata: {
          workspaceType: "individual",
          ownerUid: user.uid,
          hospitalId: null,
        },
        profile,
        currentUser: user,
        teamMembers,
      });

      draftCase.id = trialId;
      draftCase.scribeSessionId = sessionId;
      draftCase.bedNo = requestedBedNo || draftCase.bedNo || "";
      draftCase.displayId = trialDisplayId;
      (draftCase as any).isTrial = true;
      (draftCase as any).syncStatus = "local-only";
      (draftCase as any).persistenceStatus = "unpersisted-trial";

      if (!assignActiveTrialCase(draftCase)) throw new Error("Your sign-in could not be confirmed. Please sign in again; the case was not kept.");
      upsertCaseLocally(draftCase);
      setVoiceScribeCaseId(trialId);
      triggerNotification(
        "Trial Mode Active",
        "Case created in local memory only. Complete your profile to enable cloud synchronization across devices.",
        "warning"
      );
      return trialId;
    }

    const workspace = await resolveWorkspaceForUser(user.uid);
    const newCaseId = generateInternalCaseId();
    let displayCaseId: string | undefined = undefined;
    try {
      const reserved = await reserveNextDisplaySequence(db);
      displayCaseId = reserved.displayId;
    } catch (seqErr: any) {
      console.error("[handleEnsureDraftCase] Failed to reserve displayId sequence:", seqErr);
      triggerNotification("Registration Error", seqErr?.message || "Could not reserve daily case ID.", "warning");
      throw seqErr;
    }

    const draftCase = buildExtractedCaseDraft(null, {
      bedNo: requestedBedNo || "",
      displayId: displayCaseId,
    }, {
      caseId: newCaseId,
      displayId: displayCaseId,
      workspaceMetadata: {
        workspaceType: workspace.workspaceType,
        ownerUid: workspace.ownerUid,
        hospitalId: workspace.hospitalId,
      },
      profile,
      currentUser: user,
      teamMembers,
    });

    draftCase.scribeSessionId = sessionId;
    draftCase.bedNo = requestedBedNo || draftCase.bedNo || "";
    if (displayCaseId) {
      draftCase.displayId = displayCaseId;
    }

    const cleanCase = sanitizeForFirestore(draftCase);
    await setDoc(doc(db, "cases", draftCase.id), cleanCase, { merge: true });

    upsertCaseLocally(draftCase);

    await linkAndVerify(draftCase.id);

    setVoiceScribeCaseId(draftCase.id);
    return newCaseId;
  };

  /**
   * Preview Case Sheet handler:
   * Merges extracted clinical data into an in-memory draft with ZERO Firestore writes.
   * Directs clinician into CaseSheetView in preview mode.
   */
  const handlePreviewCaseSheet = async (
    extracted: any, 
    options?: {
      existingCaseId?: string | null;
      msgId?: string;
      contributingMsgIds?: string[];
      scribeSessionId?: string | null;
    }
  ) => {
    const existingId = options?.existingCaseId || voiceScribeCaseId || generateInternalCaseId();
    let existingMatch = cases.find(c => c.id === existingId) || null;
    if (!existingMatch && existingId) {
      try {
        const snap = await getDoc(doc(db, "cases", existingId));
        if (snap.exists()) {
          existingMatch = snap.data() as ClinicalCase;
        }
      } catch (e) {
        console.warn("Could not load existing case for preview:", e);
      }
    }

    let workspaceMetadata: any = {};
    if (!existingMatch && auth.currentUser) {
      try {
        const workspace = await resolveWorkspaceForUser(auth.currentUser.uid);
        workspaceMetadata = {
          workspaceType: workspace.workspaceType,
          ownerUid: workspace.ownerUid,
          hospitalId: workspace.hospitalId,
        };
      } catch (e) {
        console.warn("Could not resolve workspace for preview:", e);
      }
    } else if (existingMatch) {
      workspaceMetadata = {
        workspaceType: existingMatch.workspaceType,
        ownerUid: existingMatch.ownerUid,
        hospitalId: existingMatch.hospitalId,
      };
    }

    const builtDraft = buildExtractedCaseDraft(existingMatch, extracted, {
      caseId: existingId,
      workspaceMetadata,
      profile,
      currentUser: auth.currentUser,
      teamMembers,
    });
    // HPI written from the whole case in the hospital's style (Neeraj, 21 Nov 2026).
    // Skipped when the doctor wrote the HPI; on any failure the draft keeps its HPI (nothing invented).
    if (preparingPreviewRef.current) return; // a second tap while the first is still preparing
    preparingPreviewRef.current = true;
    setPreparingPreview(true);
    let draftCase = builtDraft;
    try {
      draftCase = (await withCaseSummaryHpi(builtDraft)).case;
    } finally {
      preparingPreviewRef.current = false;
      setPreparingPreview(false);
    }

    if (options?.msgId) {
      setPendingPreviewContext({
        msgId: options.msgId,
        caseId: existingId,
        contributingMsgIds: options.contributingMsgIds || (options.msgId ? [options.msgId] : []),
        scribeSessionId: options.scribeSessionId || null,
      });
    } else {
      setPendingPreviewContext(null);
    }

    setPreviewCase(draftCase);
    setIsPreviewMode(true);
    setSelectedCaseId(existingId);
    setShowVoiceScribeChat(false);
  };

  /**
   * Preview Discharge Summary handler:
   * Merges extracted clinical data into an in-memory draft with ZERO Firestore writes.
   * Directs clinician into DischargeSummaryView in preview mode.
   */
  const handlePreviewDischargeSummary = async (
    extracted: any,
    options?: {
      existingCaseId?: string | null;
      msgId?: string;
      contributingMsgIds?: string[];
      scribeSessionId?: string | null;
      standalone?: boolean;
    }
  ) => {
    // Standalone draft (pasted case sheet): a throwaway ID, never the open / displayed case.
    const existingId = options?.standalone
      ? generateInternalCaseId()
      : (options?.existingCaseId || voiceScribeCaseId || generateInternalCaseId());
    let existingMatch = options?.standalone ? null : (cases.find(c => c.id === existingId) || null);
    if (!existingMatch && existingId && !options?.standalone) {
      try {
        const snap = await getDoc(doc(db, "cases", existingId));
        if (snap.exists()) {
          existingMatch = snap.data() as ClinicalCase;
        }
      } catch (e) {
        console.warn("Could not load existing case for discharge preview:", e);
      }
    }

    let workspaceMetadata: any = {};
    if (!existingMatch && auth.currentUser) {
      try {
        const workspace = await resolveWorkspaceForUser(auth.currentUser.uid);
        workspaceMetadata = {
          workspaceType: workspace.workspaceType,
          ownerUid: workspace.ownerUid,
          hospitalId: workspace.hospitalId,
        };
      } catch (e) {
        console.warn("Could not resolve workspace for discharge preview:", e);
      }
    } else if (existingMatch) {
      workspaceMetadata = {
        workspaceType: existingMatch.workspaceType,
        ownerUid: existingMatch.ownerUid,
        hospitalId: existingMatch.hospitalId,
      };
    }

    const draftCase = buildExtractedCaseDraft(existingMatch, extracted, {
      caseId: existingId,
      workspaceMetadata,
      profile,
      currentUser: auth.currentUser,
      teamMembers,
    });

    // Case sheet -> discharge format: carry discharge lines read from a pasted sheet into the
    // discharge record (fill blanks only; nothing is saved until the doctor saves the summary).
    const pastedDischarge = extracted?.dischargeInfoDraft;
    if (pastedDischarge && typeof pastedDischarge === "object") {
      const base: any = draftCase.dischargeInfo || {
        summaryStatus: "DRAFT",
        primaryDiagnosis: "",
        secondaryDiagnosis: "",
        conditionAtDischarge: "",
        dischargeMedications: "",
        followUpPlan: "",
        patientInstructions: "",
      };
      const fill = (cur: any, incoming: any) => (typeof cur === "string" && cur.trim()) ? cur : (incoming || cur || "");
      draftCase.dischargeInfo = {
        ...base,
        primaryDiagnosis: fill(base.primaryDiagnosis, pastedDischarge.primaryDiagnosis),
        conditionAtDischarge: fill(base.conditionAtDischarge, pastedDischarge.conditionAtDischarge),
        dischargeMedications: fill(base.dischargeMedications, pastedDischarge.dischargeMedications),
        followUpPlan: fill(base.followUpPlan, pastedDischarge.followUpPlan),
      };
    }

    // Discharge-only fields the doctor typed in "Edit before preview": what they typed wins, blanks leave the saved value alone.
    const typedDischarge = extracted?.dischargeInfoEdit;
    if (typedDischarge && typeof typedDischarge === "object") {
      const base: any = draftCase.dischargeInfo || {
        summaryStatus: "DRAFT",
        primaryDiagnosis: "",
        secondaryDiagnosis: "",
        conditionAtDischarge: "",
        dischargeMedications: "",
        followUpPlan: "",
        patientInstructions: "",
      };
      const typed = (k: string) => (typeof typedDischarge[k] === "string" && typedDischarge[k].trim() ? typedDischarge[k].trim() : base[k] || "");
      draftCase.dischargeInfo = {
        ...base,
        courseInHospital: typed("courseInHospital"),
        conditionAtDischarge: typed("conditionAtDischarge"),
        dischargeMedications: typed("dischargeMedications"),
        followUpPlan: typed("followUpPlan"),
        patientInstructions: typed("patientInstructions"),
      };
    }

    // Leave any case-sheet view/preview state so the discharge view can mount.
    setIsPreviewMode(false);
    setPreviewCase(null);
    setSelectedCaseId(null);
    setPreviewDischargeCase(draftCase);
    setIsDischargePreviewMode(true);
    setShowDischargeSummaryId(existingId);
    setShowVoiceScribeChat(false);

    setPendingDischargePreviewContext({
      caseId: existingId,
      msgId: options?.msgId,
      contributingMsgIds: options?.contributingMsgIds || (options?.msgId ? [options.msgId] : []),
      scribeSessionId: options?.scribeSessionId || null,
      standalone: Boolean(options?.standalone),
    });
  };

  /**
   * Apply Preview Discharge Summary handler:
   * Clinician reviewed the preview (and optionally made in-memory modifications).
   * Persists reviewed dischargeInfo using canonical persistDischargeInfo helper.
   * If there is no persisted ClinicalCase yet: fails closed with "Apply the Case Sheet first...".
   * On success: marks all contributing messages dischargeApplied: true.
   * Handles partial message flag sync failure honestly without false claims of full success.
   * Returns clinician to the exact same Scribe session without losing state.
   */
  const handleApplyPreviewDischarge = async (reviewedDischargeInfo: DischargeInfo): Promise<void> => {
    if (!auth.currentUser) {
      triggerNotification("Authentication Required", "Please sign in to save this discharge summary.", "warning");
      throw new Error("Not authenticated");
    }

    const targetCaseId = pendingDischargePreviewContext?.caseId || showDischargeSummaryId;
    if (!targetCaseId) {
      triggerNotification("Error", "Missing target case for discharge summary.", "warning");
      return;
    }

    // Check for existing persisted ClinicalCase
    let persistedCase = cases.find(c => c.id === targetCaseId) || null;
    if (!persistedCase && targetCaseId) {
      try {
        const snap = await getDoc(doc(db, "cases", targetCaseId));
        if (snap.exists()) {
          persistedCase = snap.data() as ClinicalCase;
        }
      } catch (e) {
        console.warn("Could not check Firestore for persisted case:", e);
      }
    }

    // Fail closed if case record is not yet established
    if (!persistedCase) {
      triggerNotification(
        "Apply Case Sheet First",
        "Apply the Case Sheet first to establish the patient record.",
        "warning"
      );
      throw new Error("Apply the Case Sheet first to establish the patient record.");
    }

    try {
      // 1. Persist dischargeInfo using canonical persistence helper (throws if primary write fails)
      await persistDischargeInfo(persistedCase, reviewedDischargeInfo);

      // 2. Mark all contributing messages as dischargeApplied in the authoritative Scribe session
      const targetSessionId = pendingDischargePreviewContext?.scribeSessionId;
      const contributingIds = pendingDischargePreviewContext?.contributingMsgIds || [];

      const successfulMsgIds: string[] = [];
      const failedMsgIds: string[] = [];

      if (targetSessionId && contributingIds.length > 0) {
        for (const mId of contributingIds) {
          try {
            await updateChatMessage(targetSessionId, mId, { dischargeApplied: true }, { isSession: true });
            successfulMsgIds.push(mId);
          } catch (chatErr) {
            console.warn(`Could not update dischargeApplied state for message ${mId}:`, chatErr);
            failedMsgIds.push(mId);
          }
        }
      }

      // 3. Update local scribeMessages state ONLY for successfully updated messages
      // Failed message IDs remain unapplied so they are recoverable and retryable
      setScribeMessages(prev => {
        return prev.map(m => {
          if (successfulMsgIds.includes(m.id)) {
            return { ...m, dischargeApplied: true };
          }
          return m;
        });
      });

      // 4. Honest reporting of sync outcome
      const syncComplete = contributingIds.length === 0 || (
        Boolean(targetSessionId) &&
        failedMsgIds.length === 0 &&
        successfulMsgIds.length === contributingIds.length
      );
      const statusText = syncComplete
        ? "✓ Discharge Summary updated successfully."
        : "Discharge Summary saved — Scribe status sync pending.";

      const confMsgId = `conf-discharge-applied-${Date.now()}`;
      const confMsg = {
        id: confMsgId,
        role: "assistant" as const,
        type: "text" as const,
        content: statusText,
        timestamp: new Date().toISOString(),
      };

      setScribeMessages(prev => {
        if (prev.some(m => m.id === confMsgId)) return prev;
        return [
          ...prev,
          {
            id: confMsgId,
            sender: "ai",
            text: statusText,
            timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            mode: "dictation",
          }
        ];
      });

      if (targetSessionId) {
        appendChatMessage(targetSessionId, confMsg, { isSession: true }).catch(err => {
          console.warn("Could not persist discharge confirmation message to chat session:", err);
        });
      }

      triggerNotification(
        syncComplete ? "Discharge Summary Updated" : "Discharge Summary Saved",
        statusText,
        syncComplete ? "success" : "info"
      );

      // 5. Clean up discharge preview states and return to same Scribe session
      setIsDischargePreviewMode(false);
      setPreviewDischargeCase(null);
      setPendingDischargePreviewContext(null);
      setShowDischargeSummaryId(null);
      setShowVoiceScribeChat(true);
    } catch (err: any) {
      console.error("Failed to apply discharge summary preview:", err);
      if (!err?.message?.includes("Apply the Case Sheet first to establish the patient record")) {
        triggerNotification("Save Failed", "Unable to update discharge summary. Please try again.", "warning");
      }
      throw err;
    }
  };

  /**
   * Apply Preview Case Sheet handler:
   * Clinician reviewed the preview (and optionally made in-memory modifications).
   * Persists reviewed draft using the canonical authenticated Firestore path.
   * Updates authoritative scribe session chat status only upon successful persistence.
   * Handles multiple contributing messages and reports partial sync results honestly.
   */
  const handleApplyPreviewCase = async (reviewedCase: ClinicalCase): Promise<void> => {
    if (!auth.currentUser) {
      triggerNotification("Authentication Required", "Please sign in to save this case.", "warning");
      throw new Error("Not authenticated");
    }

    // Ensure caseUpdatedAfterPreparation is maintained if the case already had a prepared or drafted dischargeInfo
    const existingCase = cases.find(c => c.id === reviewedCase.id);
    const creationDuty = !existingCase && !reviewedCase.shiftId ? getCaseCreationDutyMetadata() : null;

    const resolvedProvenance = existingCase
      ? {
          ...(existingCase.shiftId !== undefined ? { shiftId: existingCase.shiftId } : {}),
          ...(existingCase.shiftDate !== undefined ? { shiftDate: existingCase.shiftDate } : {}),
          ...(existingCase.shiftName !== undefined ? { shiftName: existingCase.shiftName } : {}),
        }
      : {
          ...(reviewedCase.shiftId !== undefined
            ? { shiftId: reviewedCase.shiftId }
            : creationDuty ? { shiftId: creationDuty.shiftId } : {}),
          ...(reviewedCase.shiftDate !== undefined
            ? { shiftDate: reviewedCase.shiftDate }
            : creationDuty ? { shiftDate: creationDuty.shiftDate } : {}),
          ...(reviewedCase.shiftName !== undefined
            ? { shiftName: reviewedCase.shiftName }
            : creationDuty ? { shiftName: creationDuty.shiftName } : {}),
        };

    // Resolve current clinician assignment & duty session (Patch D4A):
    const resolvedAssignment = existingCase
      ? {
          ...(existingCase.currentAssigneeUid !== undefined ? { currentAssigneeUid: existingCase.currentAssigneeUid } : {}),
          ...(existingCase.currentAssigneeEmail !== undefined ? { currentAssigneeEmail: existingCase.currentAssigneeEmail } : {}),
          ...(existingCase.currentAssigneeName !== undefined ? { currentAssigneeName: existingCase.currentAssigneeName } : {}),
          ...(existingCase.currentAssignmentDutySessionId !== undefined ? { currentAssignmentDutySessionId: existingCase.currentAssignmentDutySessionId } : {}),
          ...(existingCase.currentAssignmentDutyDateKey !== undefined ? { currentAssignmentDutyDateKey: existingCase.currentAssignmentDutyDateKey } : {}),
          ...(existingCase.currentAssignmentShiftId !== undefined ? { currentAssignmentShiftId: existingCase.currentAssignmentShiftId } : {}),
          ...(existingCase.currentAssignmentAt !== undefined ? { currentAssignmentAt: existingCase.currentAssignmentAt } : {}),
        }
      : {
          currentAssigneeUid: reviewedCase.currentAssigneeUid || auth.currentUser?.uid,
          currentAssigneeEmail: reviewedCase.currentAssigneeEmail || reviewedCase.doctorEmail || profile.email,
          currentAssigneeName: reviewedCase.currentAssigneeName || reviewedCase.doctorName || profile.name || "Doctor",
          currentAssignmentAt: reviewedCase.currentAssignmentAt || new Date().toISOString(),
          ...(reviewedCase.currentAssignmentDutySessionId
            ? {
                currentAssignmentDutySessionId: reviewedCase.currentAssignmentDutySessionId,
                currentAssignmentDutyDateKey: reviewedCase.currentAssignmentDutyDateKey,
                currentAssignmentShiftId: reviewedCase.currentAssignmentShiftId,
              }
            : (creationDuty && activeDutySession ? {
                currentAssignmentDutySessionId: activeDutySession.id,
                currentAssignmentDutyDateKey: activeDutySession.dutyDateKey,
                currentAssignmentShiftId: creationDuty.baseShiftId,
              } : {})),
        };

    const caseToPersist: ClinicalCase = {
      ...reviewedCase,
      ...resolvedProvenance,
      ...resolvedAssignment,
      dischargeInfo: reviewedCase.dischargeInfo ? {
        ...reviewedCase.dischargeInfo,
        caseUpdatedAfterPreparation: true
      } : null,
      // The doctor reviewed this preview and applied it: an explicit save, so the Logbook may activate.
      ...(auth.currentUser?.uid
        ? { logbookConfirmedBy: { ...((existingCase as any)?.logbookConfirmedBy || {}), [auth.currentUser.uid]: true as const } }
        : {}),
    };

    const isExistingPersistentCase = Boolean(existingCase && !existingCase.id.startsWith("trial-"));

    const gate = canPersistClinicalData({
      user: auth.currentUser,
      profile,
      canonicalMembership: selfMembership,
      erPhysicalBedCapacity,
      hasExistingCase: isExistingPersistentCase,
    });

    if (!gate.canSave) {
      if (!caseToPersist.id || caseToPersist.id.startsWith("trial-")) {
        caseToPersist.id = caseToPersist.id || "trial-" + Date.now();
        caseToPersist.displayId = caseToPersist.displayId || "TRIAL-1";
      }
      if (!assignActiveTrialCase(caseToPersist)) return;
      setCases(prev => {
        const idx = prev.findIndex(c => c.id === caseToPersist.id);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = caseToPersist;
          return next;
        }
        return [caseToPersist, ...prev];
      });
      setSelectedCaseId(caseToPersist.id);
      setVoiceScribeCaseId(caseToPersist.id);
      setShowVoiceScribeChat(false);
      setShowTrialSaveModal(true);
      return;
    }

    if (!existingCase && (!caseToPersist.displayId || !/^[0-9]{9}$/.test(caseToPersist.displayId))) {
      try {
        const reserved = await reserveNextDisplaySequence(db);
        caseToPersist.displayId = reserved.displayId;
      } catch (seqErr: any) {
        console.error("[handleApplyPreviewCase] Failed to reserve displayId sequence:", seqErr);
        triggerNotification("Registration Error", seqErr?.message || "Could not reserve daily case ID.", "warning");
        throw seqErr;
      }
    }

    try {
      const cleanCase = sanitizeForFirestore(caseToPersist);
      await setDoc(doc(db, "cases", caseToPersist.id), cleanCase, { merge: true });
      if (caseToPersist.departmentId) {
        try {
          await setDoc(doc(db, "departments", caseToPersist.departmentId, "cases", caseToPersist.id), cleanCase, { merge: true });
        } catch (deptErr) {
          console.warn("Secondary department index write failed (primary case was persisted):", deptErr);
        }
      }
    } catch (err: any) {
      console.error("Error saving preview case:", err);
      if (!err?.message?.includes("offline") && !err?.message?.includes("unavailable")) {
        handleFirestoreError(err, OperationType.WRITE, "cases");
      }
      triggerNotification("Save Failed", "Unable to save this case. Please try again.", "warning");
      throw err;
    }

    // Attempt two-sided linkage between Scribe session and the newly created/persisted ClinicalCase
    let linkSuccess = false;
    const sourceSessionId = pendingPreviewContext?.scribeSessionId;
    if (sourceSessionId) {
      try {
        const linkResult = await linkScribeSessionAndCase(sourceSessionId, caseToPersist.id);
        if (linkResult.success) {
          linkSuccess = await verifyTwoSidedLink(sourceSessionId, caseToPersist.id);
        } else {
          console.warn("[handleApplyPreviewCase] linkScribeSessionAndCase returned unsuccessful:", linkResult.error);
        }
      } catch (linkErr) {
        console.warn("[handleApplyPreviewCase] Scribe session linking failed:", linkErr);
        linkSuccess = false;
      }
    }

    // Attach scribeSessionId to local case object if link succeeded
    const finalSavedCase: ClinicalCase = (sourceSessionId && linkSuccess)
      ? { ...caseToPersist, scribeSessionId: sourceSessionId }
      : caseToPersist;

    // Update in-memory cases list
    setCases(prev => {
      const idx = prev.findIndex(c => c.id === finalSavedCase.id);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = finalSavedCase;
        return copy;
      }
      return [finalSavedCase, ...prev];
    });

    // Update scribe chat messages in authoritative Scribe session
    const targetSessionId = sourceSessionId;
    const contributingIds = pendingPreviewContext?.contributingMsgIds || (pendingPreviewContext?.msgId ? [pendingPreviewContext.msgId] : []);

    const successfulMsgIds: string[] = [];
    const failedMsgIds: string[] = [];

    if (targetSessionId && contributingIds.length > 0) {
      for (const mId of contributingIds) {
        try {
          await updateChatMessage(targetSessionId, mId, { extractionApplied: true }, { isSession: true });
          successfulMsgIds.push(mId);
        } catch (chatErr) {
          console.warn(`Could not update extractionApplied state for message ${mId}:`, chatErr);
          failedMsgIds.push(mId);
        }
      }
    }

    const syncComplete = contributingIds.length === 0 || (
      Boolean(targetSessionId) &&
      failedMsgIds.length === 0 &&
      successfulMsgIds.length === contributingIds.length
    );

    const isWorkflowSuccess = (sourceSessionId ? linkSuccess : true) && syncComplete;
    const statusText = !isWorkflowSuccess
      ? (sourceSessionId && !linkSuccess
          ? "Case Sheet saved — Scribe link pending."
          : "Case Sheet saved — Scribe status sync pending.")
      : "✓ Case Sheet prepared successfully.";

    // Generate ONE single confirmation ID for both Firestore chat append and local scribeMessages
    const confId = `conf-case-sheet-${Date.now()}`;

    if (targetSessionId) {
      const confirmationMsg = {
        id: confId,
        role: "assistant" as const,
        type: "text" as const,
        content: statusText,
        timestamp: new Date().toISOString(),
      };
      await appendChatMessage(targetSessionId, confirmationMsg, { isSession: true }).catch(err => {
        console.warn("Could not persist case sheet confirmation message to chat session:", err);
      });
    }

    // Update local scribeMessages state ONLY for successfully updated messages
    setScribeMessages(prev => {
      const updated = prev.map(m => {
        if (successfulMsgIds.includes(m.id)) {
          return { ...m, extractionApplied: true };
        }
        return m;
      });
      if (!updated.some(m => m.id === confId)) {
        updated.push({
          id: confId,
          sender: "ai",
          text: statusText,
          timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          mode: "dictation",
        });
      }
      return updated;
    });

    setSavedBanner({
      visible: true,
      patientName: reviewedCase.patient.name,
      caseId: reviewedCase.id
    });

    // Direct client logbook sync (UID-owned portfolio)
    if (auth.currentUser) {
      void syncCaseToLogbookDirect(finalSavedCase, auth.currentUser.uid, auth.currentUser.email);
    }

    triggerNotification(
      isWorkflowSuccess ? "Case Sheet Ready" : "Case Sheet Saved",
      statusText,
      isWorkflowSuccess ? "success" : "info"
    );
    checkConsentOnCaseSaved();

    // Auto-resolve pending notifications related to this case draft
    setNotifications(prev => prev.map(n =>
      ((n.title.toLowerCase().includes("draft") || n.title.toLowerCase().includes("case")) &&
       (n.message.includes(reviewedCase.id) || (reviewedCase.displayId && n.message.includes(reviewedCase.displayId))))
        ? { ...n, resolved: true, resolvedAt: new Date().toISOString() }
        : n
    ));

    // Reset preview states and transition to standard case sheet view
    setIsPreviewMode(false);
    setPreviewCase(null);
    setPendingPreviewContext(null);
    setSelectedCaseId(reviewedCase.id);
    setVoiceScribeCaseId(reviewedCase.id);
    if (sourceSessionId && linkSuccess) {
      setVoiceScribeSessionId(sourceSessionId);
    }
  };

  // Accepting Joining Offers (e.g., from share links)
  const handleAcceptJoinOffer = async () => {
    if (!auth.currentUser || !initialHospital) return;
    try {
      // Enforce: one user id or email id valid for one team, but allow switching with confirmation
      if (profile.hospital && profile.hospital.trim() !== "" && profile.hospital.toLowerCase().trim() !== initialHospital.toLowerCase().trim()) {
        setShowAffiliationConflictModal(true);
      } else {
        setShowRoleSelectionModal(true);
      }
    } catch (err) {
      console.error("Error accepting join offer:", err);
    }
  };

  const handleConfirmLeaveAndJoin = async () => {
    if (!auth.currentUser || !initialHospital) return;
    try {
      const idToken = await auth.currentUser.getIdToken();
      const res = await fetch("/api/team/leave", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${idToken}`
        }
      });
      
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || "Failed to leave previous hospital team");
      }
      
      setShowAffiliationConflictModal(false);
      setShowRoleSelectionModal(true);
    } catch (err: any) {
      console.error("Error leaving old hospital:", err);
      alert(err.message || "Failed to leave previous hospital team. Please try again.");
    }
  };
const handleRoleSelectionSubmit = async () => {
  if (!auth.currentUser || !initialHospital) return;

  try {
    const activeInviteToken =
      typeof sessionStorage !== "undefined"
        ? sessionStorage.getItem(
            "ermate_pending_invite_token"
          )
        : "";

    if (!activeInviteToken) {
      throw new Error(
        "You must have a valid invitation link to join a department."
      );
    }

    const idToken =
      await auth.currentUser.getIdToken(true);

    const res = await fetch(
      "/api/team/accept-invite",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${idToken}`
        },
        body: JSON.stringify({
          token: activeInviteToken
        })
      }
    );

    if (!res.ok) {
      const errorData =
        await res.json().catch(() => ({}));

      throw new Error(
        errorData.error ||
        "Failed to accept invite"
      );
    }

    if (
  typeof sessionStorage !==
  "undefined"
) {
  sessionStorage.removeItem(
    "ermate_pending_invite_token"
  );

  sessionStorage.removeItem(
    "ermate_pending_invite_hospital"
  );
}
    // IMPORTANT:
    // Do not invent hospital, role or subscription state
    // in the browser. Re-read the server-written profile.
    const profileDocRef = doc(
      db,
      "users",
      auth.currentUser.uid
    );

    const refreshedProfile =
      await getDoc(profileDocRef);

    if (refreshedProfile.exists()) {
      setProfile(
        refreshedProfile.data() as UserProfile
      );
    }

    setShowRoleSelectionModal(false);

    triggerNotification(
      "Join Request Sent",
      "Join request sent. Waiting for Admin approval.",
      "info"
    );
  } catch (err: any) {
    console.error(
      "Error updating hospital affiliation:",
      err
    );

    alert(
      err?.message ||
      "Failed to update affiliation. Please try again."
    );
  }
};

 const handleApproveTeamMember = async (memberId: string, role?: string, isTeamAdmin?: boolean) => {
  try {
    if (!auth.currentUser) {
      throw new Error("Not authenticated");
    }

    const currentEmail =
      (auth.currentUser.email || "")
        .trim()
        .toLowerCase();

    const isPlatformAdminUser =
      currentEmail === "varahgrp@gmail.com";

    const approvalPayload: {
      memberId: string;
      hospitalId?: string;
      hospitalName?: string;
      role?: string;
      isTeamAdmin?: boolean;
    } = {
      memberId,
      ...(role ? { role } : {}),
      ...(typeof isTeamAdmin === "boolean" ? { isTeamAdmin } : {})
    };

    /*
     * Normal HOD:
     *   Send only memberId.
     *   Backend derives hospital authority from the HOD's
     *   verified team_members/{uid} record.
     *
     * Platform admin:
     *   Must explicitly confirm which hospital receives
     *   this clinician. Never silently trust the applicant.
     */
    if (isPlatformAdminUser) {
      const targetSnap = await getDoc(
        doc(db, "team_members", memberId)
      );

      if (!targetSnap.exists()) {
        throw new Error(
          "Pending clinician membership record was not found."
        );
      }

      const targetData = targetSnap.data();

      const requestedHospitalId =
        typeof targetData.hospitalId === "string"
          ? targetData.hospitalId.trim()
          : "";

      const requestedHospitalName =
        typeof targetData.hospitalName === "string" &&
        targetData.hospitalName.trim()
          ? targetData.hospitalName.trim()
          : (
              typeof targetData.hospital === "string"
                ? targetData.hospital.trim()
                : ""
            );

      const selectedHospitalId =
        window.prompt(
          "Platform Admin Approval\n\n" +
          "Confirm the canonical hospital ID for this clinician:",
          requestedHospitalId
        )?.trim() || "";

      if (!selectedHospitalId) {
        triggerNotification(
          "Approval Cancelled",
          "No hospital ID was confirmed.",
          "info"
        );
        return;
      }

      const selectedHospitalName =
        window.prompt(
          "Platform Admin Approval\n\n" +
          "Confirm the hospital display name:",
          requestedHospitalName
        )?.trim() || "";

      if (!selectedHospitalName) {
        triggerNotification(
          "Approval Cancelled",
          "No hospital name was confirmed.",
          "info"
        );
        return;
      }

      const confirmed = window.confirm(
        "Approve this clinician into:\n\n" +
        selectedHospitalName +
        "\nHospital ID: " +
        selectedHospitalId +
        "\n\nContinue?"
      );

      if (!confirmed) {
        triggerNotification(
          "Approval Cancelled",
          "Clinician approval was not submitted.",
          "info"
        );
        return;
      }

      approvalPayload.hospitalId =
        selectedHospitalId;

      approvalPayload.hospitalName =
        selectedHospitalName;
    }

    // Refresh token immediately before the privileged request.
    const idToken =
      await auth.currentUser.getIdToken(true);

    const res = await fetch(
      "/api/team/approve-member",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${idToken}`
        },
        body: JSON.stringify(
          approvalPayload
        )
      }
    );

    if (!res.ok) {
      const errorData =
        await res.json().catch(() => ({}));

      throw new Error(
        errorData.error ||
        "Failed to approve member"
      );
    }

    triggerNotification(
      "Clinician Approved",
      "The clinician registration has been approved. They are now active on the team.",
      "success"
    );
    // Auto-resolve pending team registration/approval alerts
    setNotifications(prev => prev.map(n =>
      (n.title.toLowerCase().includes("join") || n.title.toLowerCase().includes("approval") || n.title.toLowerCase().includes("registration"))
        ? { ...n, resolved: true, resolvedAt: new Date().toISOString() }
        : n
    ));
  } catch (err: any) {
    console.error(
      "Error approving member:",
      err
    );

    triggerNotification(
      "Approval Failed",
      err?.message ||
        "Failed to approve clinician.",
      "warning"
    );
  }
};
const handleDeclineTeamMember = async (memberId: string) => {
  try {
    if (!auth.currentUser) {
      throw new Error("Not authenticated");
    }

    const idToken = await auth.currentUser.getIdToken();

    const res = await fetch("/api/team/decline-member", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${idToken}`
      },
      body: JSON.stringify({ memberId })
    });

    if (!res.ok) {
      const errorData = await res.json().catch(() => ({}));

      throw new Error(
        errorData.error || "Failed to decline member"
      );
    }

    triggerNotification(
      "Request Declined",
      "The registration request was successfully declined.",
      "info"
    );
    // Auto-resolve pending team registration/approval alerts
    setNotifications(prev => prev.map(n =>
      (n.title.toLowerCase().includes("join") || n.title.toLowerCase().includes("approval") || n.title.toLowerCase().includes("registration"))
        ? { ...n, resolved: true, resolvedAt: new Date().toISOString() }
        : n
    ));
  } catch (err: any) {
    console.error("Error declining member:", err);

    triggerNotification(
      "Decline Failed",
      err?.message || "Failed to decline request.",
      "warning"
    );
  }
};
 const handleLeaveTeam = async () => {
  if (!auth.currentUser) return;

  try {
    const idToken = await auth.currentUser.getIdToken();

    const res = await fetch("/api/team/leave", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${idToken}`
      }
    });

    if (!res.ok) {
      const errorData = await res.json().catch(() => ({}));

      throw new Error(
        errorData.error || "Failed to leave team."
      );
    }

    triggerNotification(
      "Left Department",
      "You have left the hospital team. Your own plan and your own cases are unchanged.",
      "info"
    );
  } catch (err: any) {
    console.error("Error leaving team:", err);

    // P1-10 / P2-2 (15 Dec 2026): in-app message, no browser pop-up. The server explains what to do
    // (e.g. appoint another Team Admin first).
    triggerNotification(
      "Could not leave the team",
      err?.message || "Failed to leave team.",
      "warning"
    );
  }
};

const handleCancelJoinRequest = async () => {
  if (!auth.currentUser) return;

  try {
    const idToken = await auth.currentUser.getIdToken();

   const res = await fetch("/api/team/cancel-request", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${idToken}`
      }
    });

    if (!res.ok) {
      const errorData = await res.json().catch(() => ({}));

      throw new Error(
        errorData.error || "Failed to cancel request."
      );
    }

    triggerNotification(
      "Request Cancelled",
      "Your request to join the hospital team has been cancelled.",
      "info"
    );
  } catch (err: any) {
    console.error("Error cancelling request:", err);

    triggerNotification(
      "Cancellation Failed",
      err?.message || "Failed to cancel join request.",
      "warning"
    );
  }
};

  // Roster Management Handlers
  const handleAddTeamMember = async (
  name: string,
  email: string,
  role: string,
  shift: string
) => {
  try {
    if (!auth.currentUser) {
      throw new Error("Not authenticated");
    }

    const currentEmail =
      (auth.currentUser.email || "")
        .trim()
        .toLowerCase();

    const isPlatformAdmin =
      currentEmail === "varahgrp@gmail.com";

    const requestBody: any = {
      invitedEmail: email.trim().toLowerCase(),
      role,
      maxUses: 1
    };

    /*
     * Normal HOD:
     * Hospital authority is derived by the backend
     * from team_members/{uid}.
     *
     * Platform admin:
     * Backend intentionally requires an explicit
     * hospitalId + hospitalName.
     */
    if (isPlatformAdmin) {
      const adminProfileSnap =
        await getDoc(
          doc(
            db,
            "users",
            auth.currentUser.uid
          )
        );

      if (!adminProfileSnap.exists()) {
        throw new Error(
          "Platform administrator profile could not be loaded."
        );
      }

      const adminProfile =
        adminProfileSnap.data() as any;

      const hospitalId =
        String(
          adminProfile.hospitalId || ""
        ).trim();

      const hospitalName =
        String(
          adminProfile.hospital ||
          adminProfile.hospitalName ||
          ""
        ).trim();

      /*
       * Never manufacture hospitalId from the
       * display hospital name.
       */
      if (!hospitalId || !hospitalName) {
        throw new Error(
          "The current platform-admin profile does not have a canonical hospitalId and hospitalName."
        );
      }

      requestBody.hospitalId =
        hospitalId;

      requestBody.hospitalName =
        hospitalName;
    }

    const idToken =
      await auth.currentUser.getIdToken(true);

    const res = await fetch(
      "/api/team/create-invite",
      {
        method: "POST",

        headers: {
          "Content-Type":
            "application/json",

          Authorization:
            `Bearer ${idToken}`
        },

        body: JSON.stringify(
          requestBody
        )
      }
    );

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(
        errData.error ||
        "Failed to generate invite. Please check permissions."
      );
    }

    const data =
      await res.json();

    const origin = getPublicAppUrl();

    const link =
      `${origin}/join/${data.token}`;

    // Teams audit H5: hand the personal link back to the Team page, which shows it with
    // Copy / WhatsApp buttons. (It used to be copied silently to the clipboard, so a bulk add
    // kept only the last link, and the page claimed the doctor was "added".)
    return link;
  } catch (err: any) {
    console.error(
      "Error creating invite:",
      err
    );
    // Let the Team page show the real error instead of a false "added" message.
    throw new Error(err?.message || "Failed to create invite.");
  }
};

  const handleRemoveTeamMember = async (id: string) => {
    try {
      if (!auth.currentUser) throw new Error("Not authenticated");
      const idToken = await auth.currentUser.getIdToken();
      const res = await fetch("/api/team/remove-member", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${idToken}`
        },
        body: JSON.stringify({ memberId: id })
      });
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || "Failed to remove member");
      }
      triggerNotification("Roster Updated", "Removed clinician from the team roster.", "info");
    } catch (err: any) {
      console.error("Error removing team member:", err);
      alert(err.message || "Could not remove member.");
      throw err;
    }
  };

 const handleUpdateTeamMemberShift = async (
  id: string,
  shift: string
) => {
  try {
    if (!auth.currentUser) {
      throw new Error("Not authenticated");
    }

    await updateDoc(
      doc(db, "team_members", id),
      {
        shift,
        updatedAt: new Date().toISOString()
      }
    );

    triggerNotification(
      "Shift Updated",
      "Updated assigned clinician shift.",
      "info"
    );
  } catch (err: any) {
    console.error(
      "Error updating team member shift:",
      err
    );

    handleFirestoreError(
      err,
      OperationType.WRITE,
      "team_members"
    );

    throw err;
  }
};
 const handleUpdateTeamMemberRole = async (
  id: string,
  role: string
) => {
  try {
    if (!auth.currentUser) {
      throw new Error("Not authenticated");
    }

    const idToken = await auth.currentUser.getIdToken();

    const res = await fetch("/api/team/update-role", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${idToken}`
      },
      body: JSON.stringify({
        memberId: id,
        role
      })
    });

    if (!res.ok) {
      const errorData = await res.json().catch(() => ({}));

      throw new Error(
        errorData.error || "Failed to update role"
      );
    }

    triggerNotification(
      "Role Updated ✓",
      `Clinical role updated to "${role}".`,
      "success"
    );
  } catch (err: any) {
    console.error(
      "Error updating team member role:",
      err
    );

    triggerNotification(
      "Action Restricted 🔒",
      err?.message || "Failed to update role.",
      "warning"
    );

    throw err;
  }
};
 const handleUpdateHospitalShifts = async (
  newShifts: any[],
  baseShifts?: any[]
) => {
  try {
    if (!auth.currentUser) {
      throw new Error("Not authenticated");
    }
 
    const uid = auth.currentUser.uid;
 
    // Hospital authority comes only from canonical membership.
    const memberRef = doc(
      db,
      "team_members",
      uid
    );
 
    const memberSnap =
      await getDoc(memberRef);
 
    if (!memberSnap.exists()) {
      throw new Error(
        "No verified hospital membership found."
      );
    }
 
    const membership =
      memberSnap.data() as any;
 
    const membershipStatus =
      String(membership.status || "");
 
    const isActive =
      isActiveMembershipStatus(membershipStatus);
 
    const isVerified =
      membership.membershipVerified === true;
 
    if (!isActive || !isVerified) {
      throw new Error(
        "Your hospital membership is not active and verified."
      );
    }
 
    const normalizedRole =
      String(membership.role || "")
        .trim()
        .toLowerCase();
 
    const isHospitalHod = [
      "hod",
      "hod / department lead",
      "hod / shift lead"
    ].includes(normalizedRole);
 
    const isPlatformAdmin =
      (auth.currentUser.email || "")
        .trim()
        .toLowerCase() ===
      "varahgrp@gmail.com";
 
    // ROTA-01 (3 Dec 2026): same people as firestore.rules isRotaManagerFor() — HOD, Team Admin
    // (any designation) or Rota Manager — not HOD only.
    const isShiftEditor =
      isHospitalHod ||
      membership.isTeamAdmin === true ||
      membership.teamRole === "admin" ||
      membership.isRotaManager === true ||
      membership.rotaManager === true;
 
    if (!isShiftEditor && !isPlatformAdmin) {
      throw new Error(
        "Only the Team Admin, HOD or a Rota Manager can change shift timings."
      );
    }
 
    const trustedHospitalId =
      typeof membership.hospitalId === "string" &&
      membership.hospitalId.trim()
        ? membership.hospitalId.trim()
        : (
            typeof membership.hospital === "string"
              ? membership.hospital.trim()
              : ""
          );
 
    if (!trustedHospitalId) {
      throw new Error(
        "No trusted hospital identifier is available."
      );
    }
 
    const hospitalLabel =
      (
        typeof membership.hospitalName === "string" &&
        membership.hospitalName.trim()
      )
        ? membership.hospitalName.trim()
        : (
            typeof membership.hospital === "string" &&
            membership.hospital.trim()
              ? membership.hospital.trim()
              : trustedHospitalId
          );
 
    // ROTA-08: one transaction — if another admin saved in the meantime, refuse instead of overwriting.
    const shiftsRef = doc(db, "hospital_shifts", trustedHospitalId);
    const userEmailForShifts = auth.currentUser.email || "";
    await runTransaction(db, async (tx) => {
      const current = await tx.get(shiftsRef);
      if (baseShifts && current.exists()) {
        const stored = (current.data() as any)?.shifts;
        // Compare values, not object key order (Firestore does not keep key order).
        const sig = (list: any[]) => list.map((x: any) => [x?.id, x?.name, x?.time, x?.color, x?.start, x?.end, x?.overnight === true, x?.offDuty === true].map((v) => String(v ?? "")).join("|")).join("~");
        if (Array.isArray(stored) && sig(stored) !== sig(baseShifts)) {
          throw new Error("Someone else changed the shift timings while you were editing. Nothing was saved.");
        }
      }
      tx.set(
        shiftsRef,
        sanitizeForFirestore({
          id: trustedHospitalId,
          hospitalId: trustedHospitalId,
          hospital: hospitalLabel,
          shifts: newShifts,
          updatedAt: new Date().toISOString(),
          updatedByUid: uid,
          updatedByEmail: userEmailForShifts
        }),
        { merge: true }
      );
    });
 
    triggerNotification(
      "Roster Configured",
      "Shift rota times updated successfully.",
      "success"
    );
  } catch (err: any) {
    console.error(
      "Error updating hospital shifts:",
      err
    );
 
    triggerNotification(
      "Shift Update Failed",
      err?.message ||
        "Failed to update shift times.",
      "warning"
    );
    // ROTA-08: tell the editor it failed, so it never shows "saved".
    throw err instanceof Error ? err : new Error("Failed to update shift times.");
  }
};

const handleUpdateErPhysicalBedCapacity = async (newCapacity: number) => {
  // TEAM-A10 (15 Dec 2026, Batch 3): ONE way to change a team's bed capacity — the server checks the
  // caller (Team Admin / HOD / Rota Manager), refuses to go below a bed that a patient is in, and saves
  // the shift settings (what MATE reads), the team copy and the audit entry together.
  try {
    if (!auth.currentUser) {
      throw new Error("Not authenticated");
    }
    if (!Number.isInteger(newCapacity) || newCapacity < 1 || newCapacity > 1000) {
      throw new Error("ER physical bed capacity must be a whole number from 1 to 1000.");
    }
    const res = await authenticatedFetch("/api/team/bed-capacity", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ capacity: newCapacity }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || "Could not save the bed capacity. Please try again.");
    }
    const saved = Number(data?.capacity);
    setErPhysicalBedCapacity(Number.isInteger(saved) && saved > 0 ? saved : newCapacity);

    triggerNotification(
      "ER Capacity Configured",
      `ER physical numbered-bed capacity set to ${Number.isInteger(saved) && saved > 0 ? saved : newCapacity}.`,
      "success"
    );
  } catch (err: any) {
    console.error("Error updating ER physical bed capacity:", err);
    triggerNotification(
      "Capacity Update Failed",
      err?.message || "Failed to update ER physical bed capacity.",
      "warning"
    );
    throw err;
  }
};

  // Handle user profile save to Firestore
// Protected authority/billing fields cannot be changed from profile editing.
// Personal workplace metadata & professional role are informational and stored cleanly.
// Protected system authority fields (role, hospital, aiCredits, subscriptionTier, streak) are strictly preserved.
const handleSaveProfile = async (newProfile: UserProfile, explicitCapacity?: number | null) => {
  if (!auth.currentUser) {
    triggerNotification(
      "Save Failed",
      "You must be signed in to update your profile.",
      "warning"
    );
    throw new Error("You must be signed in to update your profile.");
  }

  const cleanName = (newProfile.name || "").trim();
  const cleanDisplayRole = (newProfile.displayRole || newProfile.role || "").trim();
  const cleanHospital = (newProfile.workplaceName || newProfile.hospitalLabel || newProfile.hospital || "").trim();
  const cleanDept = (newProfile.department || "").trim();

  // Bed capacity is optional. If provided, it must be a whole number between 1 and 1000.
  let validCapacity: number | undefined = undefined;
  if (explicitCapacity !== undefined) {
    if (explicitCapacity !== null && explicitCapacity > 0) {
      const numExp = Number(explicitCapacity);
      if (isNaN(numExp) || !Number.isInteger(numExp) || numExp < 1 || numExp > 1000) {
        throw new Error("Bed capacity must be a whole number between 1 and 1000.");
      }
      validCapacity = numExp;
    }
  } else if (newProfile.erPhysicalBedCapacity !== undefined) {
    if (newProfile.erPhysicalBedCapacity !== null && newProfile.erPhysicalBedCapacity > 0) {
      const numProf = Number(newProfile.erPhysicalBedCapacity);
      if (isNaN(numProf) || !Number.isInteger(numProf) || numProf < 1 || numProf > 1000) {
        throw new Error("Bed capacity must be a whole number between 1 and 1000.");
      }
      validCapacity = numProf;
    }
  } else if (typeof (profile as any)?.erPhysicalBedCapacity === "number" && (profile as any).erPhysicalBedCapacity > 0) {
    validCapacity = (profile as any).erPhysicalBedCapacity;
  } else if (typeof erPhysicalBedCapacity === "number" && erPhysicalBedCapacity > 0) {
    validCapacity = erPhysicalBedCapacity;
  }

  // TEAM-A10 (15 Dec 2026, Batch 3): in a team, the bed capacity belongs to the TEAM (hospital_shifts,
  // changed only through /api/team/bed-capacity). Saving a doctor's profile must never write a different
  // number into their own record or into the app's current capacity — that is how one doctor's MATE ended
  // up using a capacity different from the rest of the team. Individual (no team) doctors keep theirs.
  const teamOwnsBedCapacity = dutyTeamIdFrom(selfMembership) !== "";

  if (!cleanName || cleanName.length < 2) {
    throw new Error("Doctor name must be at least 2 characters.");
  }
  if (!cleanDisplayRole) {
    throw new Error("Professional role is required.");
  }
  if (!cleanHospital || cleanHospital.length < 2) {
    throw new Error("Hospital or workplace name must be at least 2 characters.");
  }
  if (!cleanDept || cleanDept.length < 2) {
    throw new Error("Department must be at least 2 characters.");
  }

  // Safe string length capping to respect firestore.rules size bounds (<= 100)
  const cappedName = cleanName.slice(0, 100);
  const cappedWorkplace = cleanHospital.slice(0, 100);
  const cappedDisplayRole = cleanDisplayRole.slice(0, 100);
  const cappedDept = cleanDept.slice(0, 100);

  const userDocRef = doc(db, "users", auth.currentUser.uid);
  let updatedProfileState: UserProfile;

  try {
    const userDocSnap = await getDoc(userDocRef);

    if (userDocSnap.exists()) {
      const existingData = userDocSnap.data() || {};

      // EXPLICIT ALLOWLISTED UPDATE FOR EXISTING USERS:
      // Only write clinician-editable profile fields.
      // NEVER rewrite protected authorization or entitlement fields:
      // role, hospital, aiCredits, streak, subscriptionTier
      const updatePayload: Record<string, any> = {
        name: cappedName,
        displayRole: cappedDisplayRole,
        workplaceName: cappedWorkplace,
        hospitalLabel: cappedWorkplace,
        department: cappedDept,
             onboardingComplete: true,
      };

      if (newProfile.workArea && ["ER", "ICU", "OPD"].includes(newProfile.workArea)) {
        updatePayload.workArea = newProfile.workArea;
      }

      if (validCapacity !== undefined && !teamOwnsBedCapacity) {
        updatePayload.erPhysicalBedCapacity = validCapacity;
      }

      if (newProfile.hasConsentedToLearning !== undefined) {
        updatePayload.hasConsentedToLearning = newProfile.hasConsentedToLearning;
      }

      if (newProfile.phone !== undefined) updatePayload.phone = (newProfile.phone || "").slice(0, 50);
      if (newProfile.regNo !== undefined) updatePayload.regNo = (newProfile.regNo || "").slice(0, 50);
      if (newProfile.qualifications !== undefined) updatePayload.qualifications = (newProfile.qualifications || "").slice(0, 100);
      if (newProfile.place !== undefined) updatePayload.place = (newProfile.place || "").slice(0, 100);
      if (newProfile.state !== undefined) updatePayload.state = (newProfile.state || "").slice(0, 100);
      if (newProfile.district !== undefined) updatePayload.district = (newProfile.district || "").slice(0, 60);
      if (newProfile.hospitalDirectoryId !== undefined) updatePayload.hospitalDirectoryId = (newProfile.hospitalDirectoryId || "").slice(0, 300);
      if (newProfile.pincode !== undefined) updatePayload.pincode = (newProfile.pincode || "").slice(0, 20);

      await updateDoc(userDocRef, sanitizeForFirestore(updatePayload));

      updatedProfileState = {
        ...(profile || {}),
        ...existingData,
        ...updatePayload,
      } as UserProfile;
    } else {
      // Missing document: construct compliant initial document conforming to create rules in firestore.rules
      const email = (auth.currentUser.email || newProfile.email || "").slice(0, 100);

      const initialPayload: Record<string, any> = {
        name: cappedName,
        email: email,
        role: "EM Resident",
        hospital: "",
        hospitalLabel: cappedWorkplace,
        workplaceName: cappedWorkplace,
        displayRole: cappedDisplayRole,
        department: cappedDept,
        onboardingComplete: true,
        aiCredits: 100,
        streak: 1,
        subscriptionTier: "Free Standard",
      };

      if (validCapacity !== undefined) {
        initialPayload.erPhysicalBedCapacity = validCapacity;
      }

           if (newProfile.hasConsentedToLearning !== undefined) {
        initialPayload.hasConsentedToLearning = newProfile.hasConsentedToLearning;
      }
      if (newProfile.workArea && ["ER", "ICU", "OPD"].includes(newProfile.workArea)) {
        initialPayload.workArea = newProfile.workArea;
      }
      if (newProfile.phone) initialPayload.phone = newProfile.phone.slice(0, 50);
      if (newProfile.regNo) initialPayload.regNo = newProfile.regNo.slice(0, 50);
      if (newProfile.qualifications) initialPayload.qualifications = newProfile.qualifications.slice(0, 100);
      if (newProfile.place) initialPayload.place = newProfile.place.slice(0, 100);
      if (newProfile.state) initialPayload.state = newProfile.state.slice(0, 100);
      if (newProfile.district) initialPayload.district = newProfile.district.slice(0, 60);
      if (newProfile.hospitalDirectoryId) initialPayload.hospitalDirectoryId = newProfile.hospitalDirectoryId.slice(0, 300);
      if (newProfile.pincode) initialPayload.pincode = newProfile.pincode.slice(0, 20);

      await setDoc(userDocRef, sanitizeForFirestore(initialPayload));

      updatedProfileState = {
        ...(profile || {}),
        ...initialPayload,
      } as UserProfile;
    }

    // Update local UI only after Firestore save succeeds
    setProfile(updatedProfileState);
    if (!teamOwnsBedCapacity) {
      if (validCapacity !== undefined && Number.isInteger(validCapacity) && validCapacity > 0) {
        setErPhysicalBedCapacity(validCapacity);
      } else if (explicitCapacity === null) {
        setErPhysicalBedCapacity(null);
      }
    }

    // Optional Cloud SQL mirror (failure does not block or invalidate Firestore write)
    try {
      const idToken = await auth.currentUser.getIdToken(true);
      const res = await fetch("/api/sql/sync-user", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${idToken}`
        },
        body: JSON.stringify({
          uid: auth.currentUser.uid,
          email: updatedProfileState.email,
          name: updatedProfileState.name,
          role: updatedProfileState.role,
          hospital: updatedProfileState.hospital,
          aiCredits: updatedProfileState.aiCredits,
          streak: updatedProfileState.streak,
          subscriptionTier: updatedProfileState.subscriptionTier,
          hasConsentedToLearning: updatedProfileState.hasConsentedToLearning
        })
      });

      if (!res.ok) {
        console.warn("Cloud SQL profile mirror returned:", res.status);
      }
    } catch (syncErr) {
      console.warn("Failed to sync profile change with Cloud SQL:", syncErr);
    }
  } catch (err: any) {
    console.error("Error saving profile to Firestore:", err);
    triggerNotification(
      "Save Failed",
      err?.message || "Your profile changes could not be saved.",
      "warning"
    );
    throw err;
  }
};

  // Process user's consent choice (Yes or Not right now)
  // Persists ONLY hasConsentedToLearning without calling handleSaveProfile or rewriting protected fields
  const handleConsentChoice = async (consented: boolean) => {
    if (!auth.currentUser) return;
    const userDocRef = doc(db, "users", auth.currentUser.uid);
    try {
      const userDocSnap = await getDoc(userDocRef);
      if (userDocSnap.exists()) {
        // Narrow update: strictly hasConsentedToLearning
        await updateDoc(userDocRef, {
          hasConsentedToLearning: consented
        });
      } else {
        // Missing user doc: CREATE-rule compliant initial doc without marking onboarding complete
        const email = (auth.currentUser.email || "").slice(0, 100);
        const initialPayload: Record<string, any> = {
          name: auth.currentUser.displayName || "Dr. Clinician",
          email: email,
          role: "EM Resident",
          hospital: "",
          hospitalLabel: "",
          workplaceName: "",
          displayRole: "EM Resident",
          department: "Emergency & Trauma Medicine",
          erPhysicalBedCapacity: 30,
          onboardingComplete: false,
          aiCredits: 100,
          streak: 1,
          subscriptionTier: "Free Standard",
          hasConsentedToLearning: consented
        };
        await setDoc(userDocRef, sanitizeForFirestore(initialPayload));
      }
      setProfile(prev => prev ? { ...prev, hasConsentedToLearning: consented } : prev);
      setShowConsentModal(false);
    } catch (err: any) {
      console.error("Failed to persist consent choice:", err);
      triggerNotification("Consent Save Failed", err?.message || "Could not save your learning preference.", "warning");
      throw err;
    }
  };

  // Intercept and persist handovers to Firestore
  const customSetHandovers = async (value: React.SetStateAction<HandoverRecord[]>) => {
    let newHandovers: HandoverRecord[] = [];
    if (typeof value === "function") {
      newHandovers = (value as Function)(handovers);
    } else {
      newHandovers = value;
    }

    for (const record of newHandovers) {
      const existing = handovers.find(h => h.id === record.id);
      const recordToSave = {
        ...record,
        hospital: record.hospital || profile.hospital
      };
      if (!existing) {
        try {
          await setDoc(doc(db, "handovers", recordToSave.id), recordToSave);
        } catch (err) {
          console.error("Error adding handover to Firestore:", err);
          warnHandoverNotSynced("A handover record");
        }
      } else if (existing.acknowledgedBy !== record.acknowledgedBy || existing.acknowledgedTime !== record.acknowledgedTime) {
        try {
          await setDoc(doc(db, "handovers", recordToSave.id), recordToSave);
        } catch (err) {
          console.error("Error updating handover in Firestore:", err);
        }
      }
    }

    for (const record of handovers) {
      const stillExists = newHandovers.find(h => h.id === record.id);
      if (!stillExists) {
        try {
          await deleteDoc(doc(db, "handovers", record.id));
        } catch (err) {
          console.error("Error deleting handover from Firestore:", err);
        }
      }
    }

    setHandovers(newHandovers);
  };

  // Intercept and persist quick paste list (handover roster) to Firestore so desktop & mobile stay synced
  const customSetQuickPasteList = async (value: React.SetStateAction<QuickPastePatient[]>) => {
    const previousList = quickPasteListRef.current;
    let newList: QuickPastePatient[] = [];
    if (typeof value === "function") {
      newList = (value as Function)(previousList);
    } else {
      newList = value;
    }

    const processedList: QuickPastePatient[] = newList.map(item => {
      const existingItem = previousList.find(p => p.id === item.id);
      if (item.handoverCardData) {
        const updatedCardData = saveHandoverPatient(existingItem?.handoverCardData, item.handoverCardData);
        return {
          ...item,
          handoverCardData: updatedCardData
        };
      }
      return item;
    });

    setQuickPasteList(processedList);
    localStorage.setItem("ermate_quick_paste_list", JSON.stringify(processedList));

    // Save or update items in Firestore
    for (const item of processedList) {
      const existingItem =
  previousList.find(p => p.id === item.id);

const existingCreatedByUid =
  (existingItem as any)?.createdByUid;

const itemToSave = {
  ...item,

  // Existing Quick Paste records keep their original tenant.
  // A newly-created item is assigned only to the current workspace.
  hospital:
    existingItem
      ? (existingItem.hospital || "")
      : (hasVerifiedHospitalTeam ? (profile.hospital || "") : ""),

  // Creator identity is immutable.
  // Do not claim ownership of an old legacy record that had no UID.
  ...(existingItem
    ? (
        existingCreatedByUid
          ? { createdByUid: existingCreatedByUid }
          : {}
      )
    : {
        createdByUid:
          auth.currentUser?.uid || ""
      }),

  ...(existingItem
    ? (
        existingItem.createdByEmail
          ? {
              createdByEmail:
                existingItem.createdByEmail
            }
          : {}
      )
    : {
        createdByEmail:
          auth.currentUser?.email ||
          profile.email ||
          ""
      }),

  updatedAt:
    new Date().toISOString()
};
      try {
        await setDoc(doc(db, "quick_paste_patients", itemToSave.id), itemToSave);
      } catch (err) {
        console.error("Error saving quick paste patient to Firestore:", err);
        warnHandoverNotSynced("A Quick Paste handover patient");
      }
    }

    // Delete items removed from newList
    for (const item of previousList) {
      const stillExists = newList.some(p => p.id === item.id);
      if (!stillExists) {
        try {
          await deleteDoc(doc(db, "quick_paste_patients", item.id));
        } catch (err) {
          console.error("Error deleting quick paste patient from Firestore:", err);
        }
      }
    }
  };

// Secure sign out
// Single place that wipes every account-specific / patient-bearing piece of
// in-memory and browser state. Used by sign-out, Firebase auth loss, and a
// direct identity switch (A -> B) so the next clinician on a shared ER device
// never sees or saves the previous clinician's patients.
const clearAccountScopedState = (previousUid?: string | null) => {
    // 1. Unmount logged-in / patient-facing views first.
    setSelectedCaseId(null);
    setViewCaseSheetPrintId(null);
    setViewCaseSheetPrintCase(null);
    setActiveFormMode(null);
    setShowDischargeSummaryId(null);

    // 2. Clear Scribe / discussion state containing case context.
    setShowVoiceScribeChat(false);
    setVoiceScribeCaseId(null);
    setShowVoiceScribeEntryChoice(false);
    setVoiceScribeDiscussionMode(false);
    setDiscussionModalCase(null);
    setIsScribeBusy(false);

    setScribeMessages([
      {
        id: "msg-1",
        sender: "ai",
        text:
          "ErMate is ready.\n\n🎙️ Dictate your case in your native language\n📄 Scan a referral letter\n💬 Ask a clinical question\n\nEvidence-based. Built for Indian ERs.",
        timestamp: new Date().toLocaleTimeString(
          [],
          {
            hour: "2-digit",
            minute: "2-digit"
          }
        )
      }
    ]);

    // 3. Clear unsaved / preview patient-specific state.
    setPendingNewCase(null);
    setPreviewCase(null);
    setIsPreviewMode(false);
    setPendingPreviewContext(null);
    setPreviewDischargeCase(null);
    setPendingDischargePreviewContext(null);
    setVoiceScribeSessionId(null);
    setQuickDischargeCase(null);
    setShowQuickDischarge(false);
    setIsCaseSheetDirty(false);

    setSavedBanner({
      visible: false,
      patientName: "",
      caseId: ""
    });

    // 4. Clear authenticated application data.
    setProfile(null as any);
    setCases([]);
    setHandovers([]);
    setQuickPasteList([]);
    setTeamMembers([]);
    setShifts([]);
    setHospitalSubscription(null);
    // Account-specific trial/onboarding state must not leak to the next
    // clinician on a shared ER device (trial case may contain patient data).
    setActiveTrialCase(null);
    setSelfMembership(null);
    setErPhysicalBedCapacity(null);
   
    setShowOnboardingProfile(false);
    setNotifications([]);

    // Shift state is account-specific on a shared device.
    setIsOnShift(false);
    setShowShiftCheckIn(true);

    // Locally cached patient/account-specific data.
    try {
      localStorage.removeItem("ermate_quick_paste_list");
      clearHandoverLocalCache(localStorage);
      localStorage.removeItem("ermate_notifications");
      localStorage.removeItem("ermate_isOnShift");
      localStorage.removeItem("ermate_shiftDate");
      localStorage.removeItem("ermate_shiftDismissed");
      localStorage.removeItem("ermate_activeDutySession");
      localStorage.removeItem("clinical_memory_log");
      if (previousUid) {
        localStorage.removeItem(`ermate:scribeSession:${previousUid}`);
      }
    } catch (storageErr) {
      console.warn("Unable to clear local account state:", storageErr);
    }
};

const handleSignOut = async () => {
  try {
    const signingOutUid =
      auth.currentUser?.uid || "";

    setIsLoggedIn(false);
    setLoginScreenMode("login");

    // 1-5. Clear all account-specific and patient-bearing state.
    clearAccountScopedState(signingOutUid);

    // Clear both old session storage and new local storage.
// Never retain the previous doctor's invite after explicit sign-out.

clearPendingInvite();

setActiveInviteToken("");
setInitialHospital("");
setInviteValidationError("");
setTeamRosterSyncMessage(null);

    // 6. Finally terminate Firebase authentication.
    await signOut(auth);
  } catch (err) {
    console.error(
      "Error signing out:",
      err
    );
  }
};
    // Work area chosen at registration: open the doctor's own panel once per sign-in.
  const workAreaRoutedRef = useRef<string | null>(null);
  const isIcuUser = profile?.workArea === "ICU";
  const isOpdUser = profile?.workArea === "OPD";
  // ONE list of primary destinations for desktop and mobile (9 Dec 2026): both show the same tabs in the same order.
  const primaryNavTabs: Array<{ id: string; label: string; icon: any }> = (() => {
    const isAdminUser = profile?.email?.toLowerCase().trim() === "varahgrp@gmail.com" || auth.currentUser?.email?.toLowerCase().trim() === "varahgrp@gmail.com";
    const roleTabs = (() => {
      switch (userNormalizedRole) {
        case "resident":
          return [
            { id: "dashboard", label: "Dashboard", icon: Activity },
            { id: "handover", label: "Handover", icon: Users },
            { id: "logbook", label: "Log Book", icon: Award },
            { id: "learn", label: "Learn", icon: BookOpen },
            { id: "tools", label: "Tools", icon: Wrench },
            { id: "more", label: "More", icon: MoreHorizontal },
          ];
        case "consultant":
          return [
            { id: "dashboard", label: "Dashboard", icon: Activity },
            { id: "cases", label: "Cases", icon: ClipboardList },
            { id: "handover", label: "Handover", icon: Users },
            { id: "logbook", label: "Log Book", icon: Award },
            { id: "learn", label: "Learn", icon: BookOpen },
            { id: "tools", label: "Tools", icon: Wrench },
            { id: "more", label: "More", icon: MoreHorizontal },
          ];
        case "hod":
          return [
            { id: "dashboard", label: "Dashboard", icon: Activity },
            { id: "cases", label: "Cases", icon: ClipboardList },
            { id: "handover", label: "Handover", icon: Users },
            { id: "team", label: "Team", icon: Building2 },
            { id: "analytics", label: "Analytics", icon: TrendingUp },
            { id: "logbook", label: "Log Book", icon: Award },
            { id: "learn", label: "Learn", icon: BookOpen },
            { id: "more", label: "More", icon: MoreHorizontal },
          ];
        case "independent":
        default:
          return [
            { id: "dashboard", label: "Dashboard", icon: Activity },
            { id: "cases", label: "My Cases", icon: ClipboardList },
            { id: "logbook", label: "Log Book", icon: Award },
            { id: "learn", label: "Learn", icon: BookOpen },
            { id: "tools", label: "Tools", icon: Wrench },
            { id: "more", label: "More", icon: MoreHorizontal },
          ];
      }
    })();
    const base = isIcuUser
      ? [{ id: "icu", label: "ICU", icon: HeartPulse }, ...roleTabs]
      : isOpdUser
      ? [{ id: "opd", label: "OPD", icon: Stethoscope }, ...roleTabs]
      : roleTabs;
    return isAdminUser ? [...base, { id: "admin", label: "Admin Panel", icon: ShieldCheck }] : base;
  })();
  useEffect(() => {
    if (!isLoggedIn) {
      workAreaRoutedRef.current = null;
      return;
    }
    const uid = auth.currentUser?.uid || null;
    if (!uid || workAreaRoutedRef.current === uid) return;
    if (!profile?.onboardingComplete) return;
    workAreaRoutedRef.current = uid;
    if (profile.workArea === "ICU") setActiveTab("icu");
    if (profile.workArea === "OPD") setActiveTab("opd");
  }, [isLoggedIn, profile?.onboardingComplete, profile?.workArea]);

  // ER · ICU · OPD switch (Home, ICU and OPD screens): open the mode now and remember it.
  const handleSwitchMode = async (mode: WorkArea) => {
    setActiveTab(mode === "ICU" ? "icu" : mode === "OPD" ? "opd" : "dashboard");
    setProfile((p) => ({ ...p, workArea: mode }));
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    try {
      await updateDoc(doc(db, "users", uid), { workArea: mode });
    } catch (e) {
      console.warn("[mode] could not save work area", e);
      triggerNotification("Mode not saved", "Switched for now, but ErMate could not remember it. Check your connection.", "warning");
    }
  };

  // Direct tab navigating
  const navigateToTab = (tabId: string) => {
    // Individual V1: team screens hidden for non-team clinicians; directory hidden for all.
    if (!FEATURES.teamsForIndividuals) {
      const blockedTeam = (tabId === "team" || tabId === "roster") && !isVerifiedTeamUser && !FEATURES.teamsLaunch;
      const blockedDirectory = tabId === "directory";
      if (blockedTeam || blockedDirectory) {
        triggerNotification("Coming soon", "Team features will be available soon. ErMate currently works as your personal workspace.", "info");
        return;
      }
    }
    if (isGlobalVoiceRecordingActive()) {
      if (!window.confirm("Dictation is still recording. Discard it and leave?")) {
        return;
      }
    }
    setActiveTab(tabId as any);
    setSelectedCaseId(null);
    setCaseSheetInitialTab(null);
    setViewCaseSheetPrintId(null);
    setActiveFormMode(null);
    setShowDischargeSummaryId(null);
    setShowVoiceScribeChat(false);
    // Tool overlays sit above the tab views; without closing them a tab tap changed the
    // tab underneath while the calculator / pocket mirror stayed on screen.
    setShowPediatricCalculator(false);
    setShowPocketMirror(false);
  };

  if (authLoading) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-slate-950 text-white font-sans">
        <div className="flex flex-col items-center gap-3">
          <div className="w-9 h-9 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin" />
          <div className="flex items-center gap-2 text-xs font-mono text-slate-400">
            <Activity className="w-4 h-4 text-emerald-400 animate-pulse" />
            <span>Loading clinical session...</span>
          </div>
        </div>
      </div>
    );
  }

  if (!isLoggedIn) {
    const currentTheme = isDarkMode ? "dark" : "emerald";
    return (
      <div className={`min-h-screen ${isDarkMode ? 'bg-slate-50 dark:bg-slate-900' : 'bg-emerald-50/20'} flex flex-col justify-center relative overflow-hidden transition-colors duration-200`}>
        <Suspense
          fallback={
            <div className="min-h-screen flex flex-col items-center justify-center bg-slate-950 text-white font-sans">
              <div className="flex flex-col items-center gap-3">
                <div className="w-9 h-9 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin" />
                <div className="flex items-center gap-2 text-xs font-mono text-slate-400">
                  <Activity className="w-4 h-4 text-emerald-400 animate-pulse" />
                  <span>Loading sign-in screen...</span>
                </div>
              </div>
            </div>
          }
        >
          {loginScreenMode === "signup" ? (
            <SignUpView
              theme={currentTheme}
              initialHospital={initialHospital}
              initialRole={initialRole}
              inviteToken={activeInviteToken}
             onSignUp={() => {
  // Firebase Auth/onAuthStateChanged is the
  // only source of truth for session state.
  //
  // Do NOT set isLoggedIn true or false here.
  setActiveTab("dashboard");
  setLoginScreenMode("login");
}}
              onBackToLogin={() => setLoginScreenMode("login")}
            />
          ) : loginScreenMode === "forgot_password" ? (
            <ForgotPasswordView
              theme={currentTheme}
              onBackToLogin={() => setLoginScreenMode("login")}
            />
          ) : (
            <MockLoginView
              theme={currentTheme}
              onLogin={(loggedInProfile) => {
                setProfile(loggedInProfile);
                setIsLoggedIn(true);
                setActiveTab("dashboard");
              }}
              onSignUpClick={() => setLoginScreenMode("signup")}
              onForgotPasswordClick={() => setLoginScreenMode("forgot_password")}
            />
          )}
        </Suspense>
      </div>
    );
  }

  // Dedicated "Complete Your ErMate Profile" screen on first login / new registration
  if (
    isLoggedIn &&
   ((!isVerifiedTeamUser && !isProfileGateCleared) || showOnboardingProfile)
  ) {
    return (
      <OnboardingProfileView
        profile={profile}
        coveredByTeam={isVerifiedTeamUser && hospitalSubscription?.active === true}
        teamName={profile?.hospitalLabel || profile?.hospital || undefined}
        erPhysicalBedCapacity={erPhysicalBedCapacity}
       onSaveProfile={async (updatedProfile, capacity) => {
            // Was the profile already complete before this save? Then it is a plain edit.
       const wasAlreadyComplete = isProfileGateCleared;
      await handleSaveProfile(updatedProfile, capacity);
      if (wasAlreadyComplete) {
        // Edit of an existing complete profile: save, close, never ask again.
        setShowOnboardingProfile(false);
      } else {
        // First-time completion: stay so the doctor sees SAVED and the team step
        setShowOnboardingProfile(true);
      }
      if (activeTrialCase) {
        await handleSaveActiveTrialCase(updatedProfile);
      }
    }}
    onContinueToDashboard={() => {
      setShowOnboardingProfile(false);
    }}
    onOpenTeam={() => {
      try { sessionStorage.setItem("ermate_open_rota", "1"); } catch { /* ignore */ }
      setShowOnboardingProfile(false);
      setTimeout(() => navigateToTab("team"), 0);
    }}
    onTeamCreated={(hospitalId, hospitalName) => {
      // Keep this screen up so the doctor sees the invite link and "Set up your rota".
      setShowOnboardingProfile(true);
      triggerNotification(
        "Team Created",
        `Created ${hospitalName} workspace as Department Lead (HOD).`,
        "success"
      );
    }}
        hasActiveTrialCase={Boolean(activeTrialCase)}
        onSaveActiveTrialCase={handleSaveActiveTrialCase}
      />
    );
  }

  // Manual View-Specific Data Refresh handler
  const handleManualRefresh = async () => {
    // Deterministic 6-second timeout safety guard
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("Refresh request timed out. Please try again.")), 6000)
    );

    const performFetch = async () => {
      // 1. Voice Scribe Chat / ErMate Assistant View
      if (showVoiceScribeChat) {
        setScribeRefreshTrigger(Date.now());
      }

      // 2. Editable Case Sheet View
      if (selectedCaseId && !activeFormMode && !showDischargeSummaryId) {
        try {
          const caseDocRef = doc(db, "cases", selectedCaseId);
          const snap = await getDoc(caseDocRef);
          if (snap.exists()) {
            const freshCase = snap.data() as ClinicalCase;
            setCases(prev => prev.map(c => c.id === selectedCaseId ? freshCase : c));
          }
          setCaseRefreshTimestamp(Date.now());
        } catch (err) {
          console.error("Failed to refresh active case:", err);
          throw err;
        }
        return;
      }

      // 3. Read-Only Printable Case Sheet View
      if (viewCaseSheetPrintId) {
        try {
          const caseDocRef = doc(db, "cases", viewCaseSheetPrintId);
          const snap = await getDoc(caseDocRef);
          if (snap.exists()) {
            const freshCase = snap.data() as ClinicalCase;
            setCases(prev => prev.map(c => c.id === viewCaseSheetPrintId ? freshCase : c));
          }
        } catch (err) {
          console.error("Failed to refresh print case view:", err);
          throw err;
        }
        return;
      }

      // 4. Discharge Summary View
      if (showDischargeSummaryId) {
        try {
          const caseDocRef = doc(db, "cases", showDischargeSummaryId);
          const snap = await getDoc(caseDocRef);
          if (snap.exists()) {
            const freshCase = snap.data() as ClinicalCase;
            setCases(prev => prev.map(c => c.id === showDischargeSummaryId ? freshCase : c));
          }
        } catch (err) {
          console.error("Failed to refresh discharge case:", err);
          throw err;
        }
        return;
      }

      // 5. Shift Handover View
      if (activeTab === "handover") {
        try {
          const hasActiveHospitalTeam = Boolean(
            selfMembership &&
            isActiveMembershipStatus(String(selfMembership.status || "")) &&
            selfMembership.membershipVerified === true &&
            (selfMembership.hospitalId || selfMembership.hospital)
          );
          const isPlatformAdmin = (profile?.email || auth.currentUser?.email || "").toLowerCase().trim() === "varahgrp@gmail.com";
          const userHospital = hasActiveHospitalTeam
            ? String(selfMembership.hospitalId || selfMembership.hospital || "").trim()
            : (isPlatformAdmin ? (profile?.hospital || "").trim() : "");
          const userHospitalLower = userHospital.trim().toLowerCase();
          const handoversQuery = userHospital
            ? query(collection(db, "handovers"), where("hospital", "==", userHospital))
            : (profile?.email ? query(collection(db, "handovers"), where("senderEmail", "==", profile.email)) : collection(db, "handovers"));
          const snapshot = await getDocs(handoversQuery);
          const loadedHandovers: HandoverRecord[] = [];
          snapshot.forEach((d) => {
            loadedHandovers.push(d.data() as HandoverRecord);
          });
          const filtered = loadedHandovers.filter(h => {
            const hHosp = (h.hospital || "").trim().toLowerCase();
            const curEmail = (profile?.email || auth.currentUser?.email || "").trim().toLowerCase();
            const sEmail = (h.senderEmail || "").trim().toLowerCase();
            return (userHospitalLower && hHosp === userHospitalLower) || (curEmail && sEmail === curEmail);
          });
          setHandovers(filtered.sort((a, b) => b.id.localeCompare(a.id)));
        } catch (err) {
          console.error("Failed to refresh handovers:", err);
          throw err;
        }
        return;
      }

      // 6. Default: All other views (Dashboard, Cases, Logbook, Analytics, Tools, Team, etc.)
      try {
        const hasActiveHospitalTeam = Boolean(
          selfMembership &&
          isActiveMembershipStatus(String(selfMembership.status || "")) &&
          selfMembership.membershipVerified === true &&
          (selfMembership.hospitalId || selfMembership.hospital)
        );
        const isPlatformAdmin = (profile?.email || auth.currentUser?.email || "").toLowerCase().trim() === "varahgrp@gmail.com";
        const userHospital = hasActiveHospitalTeam
          ? String(selfMembership.hospitalId || selfMembership.hospital || "").trim()
          : (isPlatformAdmin ? (profile?.hospital || "").trim() : "");
        const userHospitalLower = userHospital.trim().toLowerCase();
        const teamHospitalId = hasActiveHospitalTeam ? String(selfMembership?.hospitalId || "").trim() : "";
        // Same authorised plan as the live listener (src/utils/caseRetrieval.ts), read FROM THE SERVER so a
        // refresh never reports success from the device cache. Each query is independent: one failure keeps the
        // other results and that query's previous cases.
        const caseCtx: CaseAccessContext = {
          uid: auth.currentUser?.uid || null,
          email: (profile?.email || auth.currentUser?.email || "").trim().toLowerCase(),
          hasActiveHospitalTeam,
          teamHospitalId,
          teamHospitalName: hasActiveHospitalTeam ? userHospital : "",
          isPlatformAdmin,
        };
        void userHospitalLower;
        const epoch = caseStreamEpochRef.current;
        const plan = caseQueryPlan(caseCtx);
        const results = await Promise.all(plan.map(async (spec) => {
          try {
            const snap = await getDocsFromServer(query(collection(db, "cases"), ...spec.where.map(([f, op, v]) => where(f, op, v))));
            const loaded = snap.docs.map((d) => withoutIdentity(d.data() as ClinicalCase));
            return { key: spec.key, ok: true as const, cases: filterAuthorizedCases(loaded, spec.key, caseCtx) };
          } catch (e: any) {
            return { key: spec.key, ok: false as const, error: String(e?.code || e?.message || "unavailable") };
          }
        }));
        if (epoch !== caseStreamEpochRef.current) return; // account/workspace changed meanwhile
        const parts = { ...casePartsRef.current };
        for (const r of results) if (r.ok) parts[r.key] = r.cases;
        casePartsRef.current = parts;
        setCases(mergeCaseParts(parts));
        const failedKeys = results.filter((r) => !r.ok);
        setCaseSync((prev) => {
          const errors: CaseSyncStatus["errors"] = {};
          for (const r of failedKeys) errors[r.key] = (r as any).error;
          const fromCache = { ...prev.fromCache };
          for (const r of results) if (r.ok) fromCache[r.key] = false;
          return { ...prev, fromCache, errors, lastServerConfirmedAt: failedKeys.length ? prev.lastServerConfirmedAt : new Date().toISOString() };
        });
        if (plan.length && failedKeys.length === plan.length) throw new Error("Could not reach the server to refresh cases.");

        // If on profile tab, also refresh user profile doc
        if (activeTab === "profile" && auth.currentUser) {
          const userDocRef = doc(db, "users", auth.currentUser.uid);
          const userSnap = await getDoc(userDocRef);
          if (userSnap.exists()) {
            setProfile(userSnap.data() as UserProfile);
          }
        }
      } catch (err) {
        console.error("Failed to refresh cases data:", err);
        throw err;
      }
    };

    try {
      await Promise.race([performFetch(), timeoutPromise]);
    } catch (err) {
      console.warn("[handleManualRefresh] Error during manual refresh:", err);
      throw err;
    }
  };

  // Compute global search matches
  const searchTerm = searchQuery.trim().toLowerCase();
  const matchedCases = searchTerm
    ? cases.filter(c => 
        c.patient.name.toLowerCase().includes(searchTerm) ||
        (c.displayId && c.displayId.toLowerCase().includes(searchTerm)) ||
        c.id.toLowerCase().includes(searchTerm) ||
        (c.patient.uhid && c.patient.uhid.toLowerCase().includes(searchTerm)) ||
        c.patient.presentingComplaint.toLowerCase().includes(searchTerm)
      )
    : [];

  const matchedReferences = searchTerm
    ? LOCAL_REFERENCES.filter(r => 
        r.title.toLowerCase().includes(searchTerm) ||
        r.category.toLowerCase().includes(searchTerm) ||
        r.summary.toLowerCase().includes(searchTerm) ||
        r.keyPoints.some(pt => pt.toLowerCase().includes(searchTerm))
      )
    : [];

  return (
    <div className="min-h-screen min-h-dvh bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 flex flex-col font-sans transition-colors duration-200">
      <PWABadge />
      {preparingPreview && (
        <div role="status" aria-live="polite" data-testid="preparing-preview" className="fixed bottom-24 left-1/2 -translate-x-1/2 z-[70] px-4 py-2.5 rounded-2xl bg-slate-900/90 text-white text-xs font-bold shadow-lg flex items-center gap-2">
          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
          <span>Preparing case sheet — writing HPI…</span>
        </div>
      )}
      
      {/* Upper Navigation & Branding Header */}
      <GlobalHeader
        profile={profile}
        hospitalSubscription={hospitalSubscription}
        isDarkMode={isDarkMode}
        onToggleDarkMode={() => setIsDarkMode(!isDarkMode)}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        searchResultsOpen={searchResultsOpen}
        onSearchResultsOpenChange={setSearchResultsOpen}
        matchedCases={matchedCases}
        matchedReferences={matchedReferences}
        onSelectCase={handleSelectCase}
        onSelectReference={setSelectedReferenceDetail}
        onQueryAIReference={handleQueryAIReference}
        onManualRefresh={handleManualRefresh}
        isCaseSheetDirty={isCaseSheetDirty}
        selectedCaseId={selectedCaseId}
        activeFormMode={activeFormMode}
        showDischargeSummaryId={showDischargeSummaryId}
        isScribeBusy={isScribeBusy}
        caseSheetActionsRef={caseSheetActionsRef}
        notifications={notifications}
        onUpdateNotifications={setNotifications}
        appUpdateBanner={appUpdateBanner}
        onShowUpdatesModal={() => setShowUpdatesModal(true)}
        currentVersion={currentVersion}
        isInstalled={isInstalled}
        onInstallApp={handleInstallApp}
        onNavigateToTab={navigateToTab}
        onSignOut={handleSignOut}
        onOpenProfile={() => setShowOnboardingProfile(true)}
        coveredByTeam={isVerifiedTeamUser}
      />

      {/* Persistent non-obnoxious banner when profile is incomplete */}
      {!isVerifiedTeamUser && !isProfileComplete && (
        <div className="bg-amber-500/10 dark:bg-amber-950/40 border-b border-amber-500/20 px-4 py-2 flex items-center justify-between text-xs font-medium text-amber-800 dark:text-amber-300 z-30">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-amber-500 shrink-0" />
            <span>Complete your profile to enable permanent case saving.</span>
          </div>
          <button
            type="button"
            onClick={() => setShowOnboardingProfile(true)}
            className="px-3 py-1 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-lg text-[11px] transition-all shadow-xs cursor-pointer shrink-0"
          >
            Complete Profile
          </button>
        </div>
      )}

      {/* Primary Tab Navigation bar (Desktop & Tablet) */}
      <nav className="hidden md:block bg-white dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 py-1.5 px-4 overflow-x-auto scrollbar-none no-print">
        <div className="max-w-7xl mx-auto flex items-center gap-1.5">
          {primaryNavTabs.map((tab) => {
            const Icon = tab.icon;
            const isAnyModalActive = Boolean(selectedCaseId || viewCaseSheetPrintId || activeFormMode || showDischargeSummaryId || showPediatricCalculator || showPocketMirror || showQuickDischarge);
            const active = !isAnyModalActive && (
              activeTab === tab.id ||
              (tab.id === "tools" && ["tools", "emdrugs"].includes(activeTab)) ||
              (tab.id === "more" && ["more", "profile", "directory", "mlc"].includes(activeTab))
            );
            return (
              <button
                key={tab.id}
                data-coach={"nav-" + tab.id} onClick={() => navigateToTab(tab.id)}
                className={`text-xs px-3.5 py-2 rounded-xl transition-all flex items-center gap-2 shrink-0 cursor-pointer min-h-[38px] active:scale-95 ${
                  active
                    ? "bg-indigo-50/90 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800/80 font-bold shadow-2xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-100/70 dark:hover:bg-slate-800/50 border border-transparent font-medium"
                }`}
              >
                <Icon className={`w-4 h-4 ${active ? "text-indigo-600 dark:text-indigo-400" : "text-slate-500 dark:text-slate-400"}`} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Mobile-Optimized Bottom Navigation Bar (5 Primary Clinical Destinations) */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 bg-white/95 dark:bg-slate-950/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800/80 pb-safe z-40 no-print shadow-lg">
        <div className="flex items-stretch h-16 w-full overflow-x-auto scrollbar-none px-1 gap-0.5">
          {(() => {
            // Same destinations as desktop (primaryNavTabs), plus Scribe right after the first tabs.
            const list = primaryNavTabs.filter((x) => x.id !== "admin");
            const adminTab = primaryNavTabs.filter((x) => x.id === "admin");
            const scribe = { id: "scribe", label: "Scribe", icon: Sparkles };
            const at = Math.min(list.findIndex((x) => x.id === "handover"), list.length);
            const withScribe = at >= 0 ? [...list.slice(0, at), scribe, ...list.slice(at)] : [scribe, ...list];
            return [...withScribe, ...adminTab];
          })().map((tab) => {
            const Icon = tab.icon;
            const isAnyModalActive = Boolean(selectedCaseId || viewCaseSheetPrintId || activeFormMode || showDischargeSummaryId || showPediatricCalculator || showPocketMirror || showQuickDischarge);
            const isScribeActive = showVoiceScribeChat;
            const active = (() => {
              if (isAnyModalActive) return false;
              if (tab.id === "scribe") return isScribeActive;
              if (isScribeActive) return false;
                            if (tab.id === "tools") return ["tools", "emdrugs"].includes(activeTab);
              if (tab.id === "more") {
                const listed = primaryNavTabs.map((x) => x.id);
                return activeTab === "more" || ["profile", "directory", "mlc", "team", "analytics", "logbook", "learn", "tools", "emdrugs", "admin"].some((id) => id === activeTab && !listed.includes(id) );
              }
              return activeTab === tab.id;
            })();

            return (
              <button
                key={tab.id}
                type="button"
               data-coach={"nav-" + tab.id} aria-label={tab.label}
                onClick={() => {
                  if (tab.id === "scribe") {
                    // Opening MATE from the tab bar is the general conversation, not a patient focus.
                    setVoiceScribeFocusCaseId(null);
                    setShowVoiceScribeChat(true);
                  } else {
                    if (showVoiceScribeChat) {
                      if (!handleSafeCloseMate()) return;
                    }
                    navigateToTab(tab.id);
                  }
                }}
                className={`flex flex-col items-center justify-center shrink-0 w-[20%] min-w-[48px] min-h-[48px] py-1 px-0.5 rounded-xl transition-all relative select-none cursor-pointer active:scale-95 ${
                  active 
                    ? "text-indigo-600 dark:text-indigo-400 font-bold" 
                    : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 font-medium"
                }`}
              >
                <div className={`p-1 rounded-lg transition-colors flex items-center justify-center ${
                  active 
                    ? "bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400" 
                    : "text-slate-500 dark:text-slate-400"
                }`}>
                  <Icon className={`w-4.5 h-4.5 ${active ? "scale-105" : ""} transition-transform`} />
                </div>
                <span className={`text-[10px] mt-0.5 tracking-tight truncate max-w-full text-center leading-tight font-sans ${
                  active ? "font-bold text-indigo-600 dark:text-indigo-400" : "font-medium text-slate-500 dark:text-slate-400"
                }`}>
                  {tab.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Main Content Render Space */}
      <main className={`flex-1 p-4 md:p-6 pb-24 md:pb-6 transition-all duration-200 ${showVoiceScribeChat ? "xl:mr-[420px] 2xl:mr-[440px]" : ""}`}>
        <div className="max-w-7xl mx-auto">

        <Suspense fallback={
          <div className="flex flex-col items-center justify-center min-h-[50vh] text-slate-500">
            <div className="w-8 h-8 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin mb-3"></div>
            <span className="text-xs font-mono font-bold uppercase tracking-widest animate-pulse">Loading Module...</span>
          </div>
        }>
          
          {/* Non-blocking Join Request Pending Alert Banner */}
          {(() => {
            // Read from this doctor's own membership record (Teams audit M2).
            if (myJoinRequest) {
              return (
                <div className="mb-4 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/80 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-amber-800 dark:text-amber-200 animate-fade-in" id="pending-approval-banner">
                  <div className="flex items-center gap-3">
                    <Clock className="w-5 h-5 shrink-0 text-amber-600 dark:text-amber-400" />
                    <div>
                      <strong className="text-xs font-bold block">Join request sent. Waiting for Admin approval.</strong>
                      <span className="text-xs opacity-90">
                        Your request to join {myJoinRequest.teamName || profile?.hospital || "the department team"} is pending review by the Team Admin. You can continue using your Individual Workspace in the meantime.
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
                    <button
                      type="button"
                      onClick={handleCancelJoinRequest}
                      className="px-3 py-1.5 border border-amber-300 dark:border-amber-700 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-amber-800 dark:text-amber-200 text-xs font-bold rounded-xl transition-all cursor-pointer"
                    >
                      Cancel Request
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateToTab("team")}
                      className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded-xl transition-all shadow-xs cursor-pointer"
                    >
                      View Team Status
                    </button>
                  </div>
                </div>
              );
            }
            return null;
          })()}

          {/* Render Normal Workspace Views */}
          {(() => {
            return (
              <>
                {/* JOIN fix (4 Dec 2026): an invite link opens the join screen (by TEAM ID). The old banner
                    compared hospital NAMES and stayed hidden when the doctor's profile already named the same
                    hospital — so the doctor never got to "Request to join". */}
          {isLoggedIn && activeInviteToken && (
            <JoinTeamSheet
              token={activeInviteToken}
              defaultRole={String((profile as any)?.displayRole || "")}
              onClose={(forget) => {
                if (forget) clearPendingInvite();
                setActiveInviteToken("");
                setInitialHospital("");
              }}
              onOpenTeam={() => navigateToTab("team")}
              onChanged={async () => {
                if (!auth.currentUser) return;
                try {
                  const fresh = await getDoc(doc(db, "users", auth.currentUser.uid));
                  if (fresh.exists()) setProfile(fresh.data() as UserProfile);
                } catch { /* the live listener catches up */ }
              }}
            />
          )}
          {false && initialHospital && (
            <div className="mb-6 bg-gradient-to-r from-indigo-50 to-blue-50 dark:from-indigo-950/20 dark:to-blue-950/20 border border-indigo-200 dark:border-indigo-900 rounded-2xl p-4 md:p-6 flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-sm animate-fade-in no-print">
              <div className="space-y-1.5 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-xs bg-indigo-600 text-white px-2.5 py-0.5 rounded-full font-bold font-mono tracking-wider">
                    TEAM INVITATION
                  </span>
                </div>
                <h3 className="text-sm font-black text-slate-800 dark:text-slate-100 font-display">
                  You've been invited to join the team at {initialHospital}
                </h3>
                <p className="text-xs leading-relaxed text-slate-550 dark:text-slate-400 font-medium max-w-3xl">
                  Submit a request to join this department workspace. Once approved by the Team Admin, you will become a team member.
                </p>
              </div>
              <div className="flex items-center gap-2.5 self-end md:self-center">
                <button
                  onClick={() => {
                    setInitialHospital("");
                    setActiveInviteToken("");
                    if (typeof sessionStorage !== "undefined") {
                      sessionStorage.removeItem("ermate_pending_invite_token");
                      sessionStorage.removeItem("ermate_pending_invite_hospital");
                    }
                  }}
                  className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold rounded-xl transition-all cursor-pointer"
                >
                  Decline
                </button>
                <button
                  onClick={handleAcceptJoinOffer}
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black rounded-xl transition-all shadow-md shadow-indigo-600/10 cursor-pointer flex items-center gap-1.5"
                >
                  Request to Join
                </button>
              </div>
            </div>
          )}

          {/* 1. Triage Form View */}
          {activeFormMode && (
            <TriageForm
              onBack={() => setActiveFormMode(null)}
              onSubmit={handleTriageSubmit}
              canQueueForDoctor={Boolean(
                selfMembership &&
                isActiveMembershipStatus(String(selfMembership.status || "")) &&
                selfMembership.membershipVerified === true &&
                (selfMembership.hospitalId || selfMembership.hospital)
              )}
              initialMode={activeFormMode}
              activeCases={filterActiveNonArchivedCases(cases)}
              physicalBedCapacity={erPhysicalBedCapacity || 30}
            />
          )}

          {/* 1.5. Read-Only Printable Case Sheet View */}
          {viewCaseSheetPrintId && !selectedCaseId && !activeFormMode && !showDischargeSummaryId && (
            (() => {
              const matched = (viewCaseSheetPrintCase && viewCaseSheetPrintCase.id === viewCaseSheetPrintId)
                ? viewCaseSheetPrintCase
                : cases.find(c => c.id === viewCaseSheetPrintId);
              if (!matched) return <p className="p-8 text-center text-slate-500 font-sans font-bold">Case record not found</p>;
              return (
                <CaseSheetPrintView
                  clinicalCase={matched}
                  defaultHospital={profile?.workplaceName || profile?.hospitalLabel || profile?.hospital || undefined}
                  onBack={() => {
                    setViewCaseSheetPrintId(null);
                    setViewCaseSheetPrintCase(null);
                  }}
                  onEdit={() => {
                    handleSelectCase(matched.id);
                    setViewCaseSheetPrintCase(null);
                  }}
                  onPrint={() => triggerPrintWithTip()}
                />
              );
            })()
          )}

          {/* 2. Full Case Sheet View (Editable Form) */}
          {selectedCaseId && !activeFormMode && !showDischargeSummaryId && (
            (() => {
              const matched = (isPreviewMode && previewCase && previewCase.id === selectedCaseId)
                ? previewCase
                : (cases.find(c => c.id === selectedCaseId) || (pendingNewCase?.id === selectedCaseId ? pendingNewCase : null));
              if (!matched) return <p>Case not found</p>;
              return (
                <CaseSheetView
                  initialCase={matched}
                  initialTab={caseSheetInitialTab as any}
                  allCases={cases}
                  onSelectCase={handleSelectCase}
                  onViewPrintSheet={handleViewPrintSheet}
                  onBack={() => {
                    if (isPreviewMode) {
                      setIsPreviewMode(false);
                      setPreviewCase(null);
                      setPendingPreviewContext(null);
                      setSelectedCaseId(null);
                      setShowVoiceScribeChat(true);
                      return;
                    }
                    setPendingNewCase(null);
                    setSelectedCaseId(null);
                  }}
                  onSaveCase={handleSaveCase}
                  onNavigateToDischarge={handleNavigateToDischarge}
                                    onStartNewTriage={() => {
                    if (!guardNewCase()) return;
                    if (isPreviewMode) {
                      setIsPreviewMode(false);
                      setPreviewCase(null);
                      setPendingPreviewContext(null);
                    }
                    setActiveFormMode("quick");
                    setSelectedCaseId(null);
                  }}
                  profile={profile}
                  onSaveProfile={handleSaveProfile}
                  onReturnToScribe={(caseId?: string) => {
                    if (isPreviewMode) {
                      setIsPreviewMode(false);
                      setPreviewCase(null);
                      setPendingPreviewContext(null);
                      setSelectedCaseId(null);
                    }
                    const targetCaseId = caseId || selectedCaseId;
                    setVoiceScribeFocusCaseId(targetCaseId || null);
                    if (targetCaseId) {
                      setVoiceScribeCaseId(targetCaseId);
                      const match = cases.find(c => c.id === targetCaseId);
                      setVoiceScribeSessionId(match?.scribeSessionId || null);
                    } else {
                      setVoiceScribeCaseId(null);
                      setVoiceScribeSessionId(null);
                    }
                    setShowVoiceScribeChat(true);
                  }}
                  hasActiveScribeSession={Boolean((selectedCaseId && voiceScribeCaseId === selectedCaseId) || scribeMessages.length > 1)}
                  onDiscussCase={(c, mode) => handleOpenCaseChat(c, mode || "discuss")}
                  isPreview={isPreviewMode}
                  onApplyPreview={handleApplyPreviewCase}
                  onDirtyChange={setIsCaseSheetDirty}
                  caseRefreshTimestamp={caseRefreshTimestamp}
                  onRegisterActions={(actions) => {
                    caseSheetActionsRef.current = actions;
                  }}
                />
              );
            })()
          )}

          {/* 3. Discharge Summary View */}
          {showDischargeSummaryId && !selectedCaseId && !activeFormMode && !showQuickDischarge && (
            (() => {
              const matched = isDischargePreviewMode && previewDischargeCase
                ? previewDischargeCase
                : (cases.find(c => c.id === showDischargeSummaryId) || (quickDischargeCase?.id === showDischargeSummaryId ? quickDischargeCase : null));
              if (!matched) return <p className="p-6 text-slate-400">Case not found</p>;
              return (
                <DischargeSummaryView
                  currentCase={matched}
                  startInEdit={dischargeStartInEdit}
                  previewMode={isDischargePreviewMode}
                  standaloneDraft={isDischargePreviewMode && Boolean(pendingDischargePreviewContext?.standalone)}
                  onApplyPreviewDischarge={handleApplyPreviewDischarge}
                  onBack={() => {
                    if (isDischargePreviewMode) {
                      setIsDischargePreviewMode(false);
                      setPreviewDischargeCase(null);
                      setShowDischargeSummaryId(null);
                      setShowVoiceScribeChat(true);
                      return;
                    }
                    setShowDischargeSummaryId(null);
                    setQuickDischargeCase(null);
                  }}
                  onSaveDischarge={handleSaveDischarge}
                  profile={profile}
                />
              );
            })()
          )}

          {/* Quick Discharge Intake View */}
          {showQuickDischarge && !selectedCaseId && !activeFormMode && (
            <QuickDischargeIntake
              initialText={quickDischargeText || undefined}
              currentUserEmail={profile?.email || auth.currentUser?.email || "doctor@ermate.ai"}
              currentUserName={profile?.name || "Emergency Physician"}
              hospitalName={profile?.hospital || "General Hospital"}
              onCaseReady={async (minimalCase) => {
                try {
                  const creationDuty = getCaseCreationDutyMetadata();
                  const caseToSave = {
                    ...minimalCase,
                    ...(creationDuty ? {
                      shiftId: minimalCase.shiftId || creationDuty.shiftId,
                      shiftDate: minimalCase.shiftDate || creationDuty.shiftDate,
                      shiftName: minimalCase.shiftName || creationDuty.shiftName,
                    } : {}),
                  };
                  await handleSaveCase(caseToSave);
                  // A pasted case sheet opens straight in the editor, so the draft is prepared for review.
                  if (quickDischargeText) setDischargeStartInEdit(true);
                  setQuickDischargeText("");
                  setShowQuickDischarge(false);
                  setQuickDischargeCase(caseToSave);
                  setShowDischargeSummaryId(caseToSave.id);
                } catch (err) {
                  console.error("Failed to persist quick discharge case:", err);
                  triggerNotification("Save Failed", "Unable to save this case. Please try again.", "warning");
                }
              }}
              onCancel={() => { setQuickDischargeText(""); setShowQuickDischarge(false); }}
            />
          )}

          {/* Pediatric Drug Calculator View */}
          {showPediatricCalculator && !selectedCaseId && !activeFormMode && !showDischargeSummaryId && (
            <PediatricDrugCalculatorView
              onBack={() => setShowPediatricCalculator(false)}
            />
          )}

          {/* Pocket Mirror & Pupil Inspector View */}
          {showPocketMirror && !selectedCaseId && !activeFormMode && !showDischargeSummaryId && (
            <PocketMirrorView
              onBack={() => setShowPocketMirror(false)}
            />
          )}

          {/* 6. Main Tab Views */}
          {!selectedCaseId && !viewCaseSheetPrintId && !activeFormMode && !showDischargeSummaryId && !showPediatricCalculator && !showPocketMirror && !showQuickDischarge && (
            <>
                                        {activeTab === "dashboard" && (<>
                <div className="flex justify-end px-4 md:px-0 pt-3">
                  <ModeSwitcher value="ER" onChange={handleSwitchMode} />
                </div>
                <AccessBanner access={access} onActivate={() => navigateToTab("more")} />
                <DashboardView
                  profile={profile}
                  cases={cases}
                  pendingContributionsCount={pendingContributionsCount}
                  onDiscussCase={(c, mode) => handleOpenCaseChat(c, mode || "discuss")}
                  onStartFullFlow={() => { if (guardNewCase()) setShowEntryMenu(true); }}
                 onStartQuickCase={() => { if (guardNewCase()) setActiveFormMode("quick"); }}
                  onSelectCase={handleSelectCase}
                  onTakeQueuedCase={handleTakeQueuedCase}
                  onViewSheet={handleViewPrintSheet}
                  onNavigateToDischarge={handleNavigateToDischarge}
                  onNavigateToTab={navigateToTab}
                  onDeleteAllCases={handleDeleteAllCases}
                  onStartHandoverChat={() => {
                    setHandoverSubTab("quickpaste");
                    setActiveTab("handover");
                  }}
                  onStartHandoverSheet={() => {
                    setHandoverSubTab("registry");
                    setActiveTab("handover");
                  }}
                  onStartDischargeSummary={() => {
                    setQuickDischargeText("");
                    setShowQuickDischarge(true);
                  }}
                  onPrepareDischargeFromText={(text: string) => {
                    setQuickDischargeText(text);
                    setShowQuickDischarge(true);
                  }}
                  onStartVoiceScribe={handleVoiceScribeEntryClick}
                  onOpenPediatricCalculator={() => setShowPediatricCalculator(true)}
                  onOpenPocketMirror={() => setShowPocketMirror(true)}
                  isOnShift={isOnShift}
                  setIsOnShift={setIsOnShift}
                  showShiftCheckIn={showShiftCheckIn}
                  setShowShiftCheckIn={setShowShiftCheckIn}
                  handovers={handovers}
                  setHandovers={customSetHandovers}
                  rotaAssignments={rotaAssignments}
                  setRotaAssignments={setRotaAssignments}
                  activeShiftDoctors={activeShiftDoctors}
                  setActiveShiftDoctors={setActiveShiftDoctors}
                  onSaveCase={handleSaveCase}
                  onAssignBed={handleAssignBedToCase}
                  physicalBedCapacity={erPhysicalBedCapacity || 30}
                  isDarkMode={isDarkMode}
                  teamMembers={teamMembers}
                  onAddMember={handleAddTeamMember}
                  onRemoveMember={handleRemoveTeamMember}
                  onUpdateShift={handleUpdateTeamMemberShift}
                  onApproveMember={handleApproveTeamMember}
                  onDeclineMember={handleDeclineTeamMember}
                  onUpdateRole={handleUpdateTeamMemberRole}
                  shifts={shifts}
                  activeDutySession={activeDutySession}
                  onStartDutySession={handleStartDutySession}
                  onEndDutySession={handleEndDutySession}
                />
              </>)}

                          {activeTab === "icu" && (
                <IcuHomeView
                  profile={profile}
                  onSwitchMode={handleSwitchMode}
                  onPrepareDischargeFromText={(text: string) => {
                    setQuickDischargeText(text);
                    setShowQuickDischarge(true);
                  }}
                  onOpenDischargeIntake={() => {
                    setQuickDischargeText("");
                    setShowQuickDischarge(true);
                  }}
                  onOpenErGuide={() => navigateToTab("emdrugs")}
                  onOpenPediatricCalculator={() => setShowPediatricCalculator(true)}
                  notify={(title, message, type) => triggerNotification(title, message, type)}
                />
              )}

              {activeTab === "opd" && (
                <OpdHomeView
                  profile={profile}
                  onSwitchMode={handleSwitchMode}
                  onOpenErGuide={() => navigateToTab("emdrugs")}
                  onOpenPediatricCalculator={() => setShowPediatricCalculator(true)}
                  notify={(title, message, type) => triggerNotification(title, message, type)}
                />
              )}

              {activeTab === "analytics" && (
                <AnalyticsView
                  cases={cases}
                  profile={profile}
                  onNavigateToTab={navigateToTab}
                  isDarkMode={isDarkMode}
                />
              )}
{activeTab === "admin" && (profile?.email?.toLowerCase().trim() === "varahgrp@gmail.com" || auth.currentUser?.email?.toLowerCase().trim() === "varahgrp@gmail.com") && (
                <AdminPanelView
                  currentProfile={profile}
                  cases={cases}
                  onNavigateToTab={navigateToTab}
                />
              )}

                            {activeTab === "handover" && isIcuUser && (
                <IcuHandoverView
                  profile={profile}
                  onSwitchMode={handleSwitchMode}
                  notify={(title, message, type) => triggerNotification(title, message, type)}
                />
              )}

              {activeTab === "handover" && !isIcuUser && (
                <HandoverView
                  key={auth.currentUser?.uid || "signed-out"}
                  cases={cases}
                  profile={profile}
                  handovers={handovers}
                  setHandovers={customSetHandovers}
                  onNavigateToTab={navigateToTab}
                  isDarkMode={isDarkMode}
                  activeSubTab={handoverSubTab}
                  setActiveSubTab={setHandoverSubTab}
                  quickPasteList={quickPasteList}
                  setQuickPasteList={customSetQuickPasteList}
                />
              )}

              {activeTab === "directory" && FEATURES.teamsForIndividuals && (
                <DoctorsDirectoryView
                  currentProfile={profile}
                  onNavigateToTab={navigateToTab}
                />
              )}

                            {activeTab === "cases" && isIcuUser && (
                <IcuCasesView
                  profile={profile}
                  onSwitchMode={handleSwitchMode}
                  notify={(title, message, type) => triggerNotification(title, message, type)}
                />
              )}

              {activeTab === "cases" && !isIcuUser && (
                <CasesListView
                  cases={cases}
                  onRestoreCase={handleRestoreCase}
                  scopeLabel={(() => {
                    // Shown so devices sharing one login can be compared: same account ID + workspace = same list.
                    const email = profile?.email || auth.currentUser?.email || "";
                    const uidTail = (auth.currentUser?.uid || "").slice(-6);
                    const team = selfMembership && isActiveMembershipStatus(String(selfMembership.status || "")) && selfMembership.membershipVerified === true
                      ? `Team: ${String(selfMembership.teamName || selfMembership.hospitalName || selfMembership.hospital || selfMembership.hospitalId || "").trim()}`
                      : "Personal workspace";
                    return `Signed in as ${email} · account …${uidTail} · ${team}`;
                  })()}
                  syncLevel={syncLevel(caseSync, caseQueryPlan(caseCtxRef.current || { uid: null, email: "", hasActiveHospitalTeam: false, teamHospitalId: "", teamHospitalName: "", isPlatformAdmin: false }).map((p) => p.key))}
                  lastServerConfirmedAt={caseSync.lastServerConfirmedAt}
                  syncErrors={Object.values(caseSync.errors).filter(Boolean) as string[]}
                  onSelectCase={handleSelectCase}
                  onViewSheet={handleViewPrintSheet}
                  onNavigateToDischarge={handleNavigateToDischarge}
                  onStartFullFlow={() => { if (guardNewCase()) setShowEntryMenu(true); }}
                 onStartQuickCase={() => { if (guardNewCase()) setActiveFormMode("quick"); }}
                  onNavigateToTab={navigateToTab}
                  onDeleteCase={handleDeleteCase}
                  onDeleteAllCases={handleDeleteAllCases}
                  onDiscussCase={(c, mode) => handleOpenCaseChat(c, mode || "discuss")}
                  onAssignBed={handleAssignBedToCase}
                  physicalBedCapacity={erPhysicalBedCapacity || 30}
                  isIndependent={userNormalizedRole === "independent"}
                />
              )}

              {activeTab === "mlc" && (
                <MlcCertificatesView
                  cases={cases.filter(c => c.patient?.isMlc)}
                  profile={profile}
                  onSelectCase={handleSelectCase}
                />
              )}
              {activeTab === "emdrugs" && (
                <ErGuideView
                  onBack={() => navigateToTab("dashboard")}
                  isDarkMode={isDarkMode}
                />
              )}

              {activeTab === "tools" && (
                <ToolsView
                  onNavigateToTab={navigateToTab}
                  isDarkMode={isDarkMode}
                />
              )}

              {activeTab === "more" && (
                <MoreView
                  profile={profile}
                  normalizedRole={userNormalizedRole}
                  onNavigateToTab={navigateToTab}
                  isDarkMode={isDarkMode}
                  onOpenUpdatesModal={() => setShowUpdatesModal(true)}
                  teamMembers={teamMembers}
                  erPhysicalBedCapacity={erPhysicalBedCapacity}
                  onUpdateBedCapacity={handleUpdateErPhysicalBedCapacity}
                  onSaveProfile={handleSaveProfile}
                  onSignOut={handleSignOut}
                  onDeleteAllCases={handleDeleteAllCases}
                  cases={cases}
                  hospitalSubscription={hospitalSubscription}
                  handovers={handovers}
                  onProfileRefreshed={(f) => setProfile((prev) => (prev ? { ...prev, ...(typeof f.aiCredits === "number" ? { aiCredits: f.aiCredits } : {}), ...(f.subscriptionTier ? { subscriptionTier: f.subscriptionTier } : {}), ...(f.tierExpiresAt ? { tierExpiresAt: f.tierExpiresAt } : {}) } : prev))}
                />
              )}

              {activeTab === "learn" && <LearnView onNavigateToTab={navigateToTab} isDarkMode={isDarkMode} />}

{activeTab === "team" &&
  (FEATURES.teamsLaunch ||
    FEATURES.teamsForIndividuals ||
    isVerifiedTeamUser) && (

  teamRosterSyncMessage ? (

    <div className="mx-auto max-w-lg p-5">
      <div className="rounded-2xl border border-amber-200
                      bg-white dark:bg-slate-900 p-5
                      space-y-3">

        <h3 className="font-bold text-slate-900 dark:text-white">
          Team synchronization
        </h3>

        <p className="text-sm text-slate-600 dark:text-slate-300">
          {teamRosterSyncMessage}
        </p>

        <p className="text-xs text-slate-500">
          Your membership and join requests have not
          been deleted.
        </p>

        <button
          type="button"
          onClick={() => window.location.reload()}
          className="px-4 py-2 rounded-xl bg-indigo-600
                     text-white text-sm font-bold"
        >
          Try again
        </button>

      </div>
    </div>

  ) : (

    <ProfileSettingsView
                  initialSubSection="team"
                  profile={profile}
                  cases={cases}
                  onSaveProfile={handleSaveProfile}
                  onSignOut={handleSignOut}
                  rotaAssignments={rotaAssignments}
                  setRotaAssignments={setRotaAssignments}
                  isDarkMode={isDarkMode}
                  setIsDarkMode={setIsDarkMode}
                  onDeleteAllCases={handleDeleteAllCases}
                  isOnShift={isOnShift}
                  setIsOnShift={setIsOnShift}
                  handovers={handovers}
                  setHandovers={customSetHandovers}
                  onNavigateToTab={navigateToTab}
                  teamMembers={teamMembers}
                  onAddMember={handleAddTeamMember}
                  onRemoveMember={handleRemoveTeamMember}
                  onUpdateShift={handleUpdateTeamMemberShift}
                  onApproveMember={handleApproveTeamMember}
                  onDeclineMember={handleDeclineTeamMember}
                  onUpdateRole={handleUpdateTeamMemberRole}
                  onLeaveTeam={handleLeaveTeam}
                  hospitalSubscription={hospitalSubscription}
                  shifts={shifts}
                  onUpdateShifts={handleUpdateHospitalShifts}
                  onStartDutySession={handleStartDutySession}
                  onEndDutySession={handleEndDutySession}
                  erPhysicalBedCapacity={erPhysicalBedCapacity}
                 onUpdateBedCapacity={handleUpdateErPhysicalBedCapacity}
/>
  )
)}

{activeTab === "logbook" && (
                <ProfileSettingsView
                  initialSubSection="logbook"
                  profile={profile}
                  cases={cases}
                  onSaveProfile={handleSaveProfile}
                  onSignOut={handleSignOut}
                  rotaAssignments={rotaAssignments}
                  setRotaAssignments={setRotaAssignments}
                  isDarkMode={isDarkMode}
                  setIsDarkMode={setIsDarkMode}
                  onDeleteAllCases={handleDeleteAllCases}
                  isOnShift={isOnShift}
                  setIsOnShift={setIsOnShift}
                  handovers={handovers}
                  setHandovers={customSetHandovers}
                  onNavigateToTab={navigateToTab}
                  teamMembers={teamMembers}
                  onAddMember={handleAddTeamMember}
                  onRemoveMember={handleRemoveTeamMember}
                  onUpdateShift={handleUpdateTeamMemberShift}
                  onApproveMember={handleApproveTeamMember}
                  onDeclineMember={handleDeclineTeamMember}
                  onUpdateRole={handleUpdateTeamMemberRole}
                  onLeaveTeam={handleLeaveTeam}
                  hospitalSubscription={hospitalSubscription}
                  shifts={shifts}
                  onUpdateShifts={handleUpdateHospitalShifts}
                  onStartDutySession={handleStartDutySession}
                  onEndDutySession={handleEndDutySession}
                  erPhysicalBedCapacity={erPhysicalBedCapacity}
                  onUpdateBedCapacity={handleUpdateErPhysicalBedCapacity}
                />
              )}

              {activeTab === "profile" && (
                <MoreView
                  profile={profile}
                  normalizedRole={userNormalizedRole}
                  onNavigateToTab={navigateToTab}
                  isDarkMode={isDarkMode}
                  onOpenUpdatesModal={() => setShowUpdatesModal(true)}
                  teamMembers={teamMembers}
                  erPhysicalBedCapacity={erPhysicalBedCapacity}
                  onUpdateBedCapacity={handleUpdateErPhysicalBedCapacity}
                  onSaveProfile={handleSaveProfile}
                  onSignOut={handleSignOut}
                  onDeleteAllCases={handleDeleteAllCases}
                  cases={cases}
                  hospitalSubscription={hospitalSubscription}
                  handovers={handovers}
                  onProfileRefreshed={(f) => setProfile((prev) => (prev ? { ...prev, ...(typeof f.aiCredits === "number" ? { aiCredits: f.aiCredits } : {}), ...(f.subscriptionTier ? { subscriptionTier: f.subscriptionTier } : {}), ...(f.tierExpiresAt ? { tierExpiresAt: f.tierExpiresAt } : {}) } : prev))}
                  onOpenProfile={() => setShowOnboardingProfile(true)}
                />
              )}
            </>
          )}
              </>
            );
          })()}

        </Suspense>
        </div>
      </main>

      {/* Floating MATE Badge */}
      {isLoggedIn && !showVoiceScribeChat && !viewCaseSheetPrintId && (
        <button
          type="button"
          onClick={handleOpenMateBadge}
          className="fixed bottom-20 md:bottom-6 right-4 md:right-6 z-40 flex items-center gap-2 px-3.5 py-2.5 bg-gradient-to-r from-indigo-600 to-indigo-700 hover:from-indigo-500 hover:to-indigo-600 text-white font-mono text-xs font-black rounded-full shadow-lg shadow-indigo-600/30 hover:shadow-indigo-600/50 hover:scale-105 active:scale-95 transition-all cursor-pointer border border-indigo-400/30 group no-print select-none"
          title="Open MATE Assistant"
          aria-label="Open MATE Assistant"
        >
          <span className="relative flex h-2.5 w-2.5">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-400"></span>
          </span>
          <Sparkles className="w-4 h-4 text-indigo-200 group-hover:rotate-12 transition-transform" />
          <span className="tracking-wider">MATE</span>
        </button>
      )}

      {/* Tablet & Mobile Slide-over Overlay Backdrop */}
      {showVoiceScribeChat && (
        <div
          className="fixed inset-0 bg-slate-950/40 backdrop-blur-xs z-45 xl:hidden no-print"
          onClick={handleSafeCloseMate}
          aria-label="Close MATE assistant"
        />
      )}

      {/* Persistent Floating MATE Sidecar Drawer */}
      {showVoiceScribeChat && (
        <aside
          aria-label="MATE Assistant Drawer"
          className="fixed inset-0 md:inset-y-0 md:left-auto md:right-0 md:w-[420px] lg:w-[440px] xl:w-[420px] 2xl:w-[440px] z-50 xl:z-40 bg-white dark:bg-slate-950 border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden animate-in slide-in-from-right duration-200 no-print"
        >
          <VoiceScribeChatView
            isSidecar={true}
            caseId={voiceScribeCaseId}
            patientFocusCaseId={voiceScribeFocusCaseId}
            caseData={voiceScribeCaseId ? (cases.find(c => c.id === voiceScribeCaseId) || null) : null}
            sessionId={voiceScribeSessionId}
            onSessionIdChange={setVoiceScribeSessionId}
            allCases={filterActiveNonArchivedCases(cases)}
            physicalBedCapacity={erPhysicalBedCapacity || 30}
            onSwitchCase={(newCaseId) => {
              setVoiceScribeCaseId(newCaseId);
              const match = cases.find(c => c.id === newCaseId);
              if (match?.scribeSessionId) {
                setVoiceScribeSessionId(match.scribeSessionId);
              }
            }}
            onNewChat={() => {
              // Hard patient-context boundary:
              // a new Scribe session must not inherit the previous patient's case.
              setVoiceScribeCaseId(null);
              setVoiceScribeFocusCaseId(null);
              setVoiceScribeSessionId(null);
              setPendingPreviewContext(null);
              setPreviewCase(null);
              setIsPreviewMode(false);
            }}
            initialEntryMode={voiceScribeDiscussionMode ? "discussion" : "case"}
            refreshTrigger={scribeRefreshTrigger}
            onBusyChange={setIsScribeBusy}
            onBack={handleSafeCloseMate}
            onOpenCaseSheet={(cId) => {
              setVoiceScribeDiscussionMode(false);
              setIsPreviewMode(false);
              setPreviewCase(null);
              setPendingPreviewContext(null);
              setSelectedCaseId(cId);
              setVoiceScribeCaseId(cId);
              setCaseSheetInitialTab(null);
            }}
            onOpenCaseSection={(cId, sectionId) => {
              setVoiceScribeDiscussionMode(false);
              setIsPreviewMode(false);
              setPreviewCase(null);
              setPendingPreviewContext(null);
              setSelectedCaseId(cId);
              setVoiceScribeCaseId(cId);
              setCaseSheetInitialTab(sectionId);
            }}
            onNavigateToTab={navigateToTab}
            onPreviewCaseSheet={handlePreviewCaseSheet}
            onPreviewDischargeSummary={handlePreviewDischargeSummary}
            onRequestRoundsCase={(unappliedExtraction) => {
              const targetId = voiceScribeCaseId || selectedCaseId;
              const existingCase = targetId ? cases.find(c => c.id === targetId) : null;
              const hasExtraction = unappliedExtraction && Object.keys(unappliedExtraction).length > 0;
              if (!existingCase && !hasExtraction) {
                return null;
              }
              return buildExtractedCaseDraft(existingCase, unappliedExtraction || {}, {
                caseId: existingCase?.id || targetId || ("draft-rounds-" + Date.now()),
                profile,
                currentUser: auth.currentUser,
                teamMembers,
              });
            }}
            onEnsureDraftCase={handleEnsureDraftCase}
                        onAssignBed={handleAssignBedToCase}
            onSaveExtractedCase={handleSaveExtractedVoiceCase}
            onPrepareDischarge={async (extraction, msgId, chatCaseId, revisionMeta) => {
              const targetCaseId = chatCaseId || voiceScribeCaseId || selectedCaseId;
              if (!targetCaseId) return;
              
              const existingCase = cases.find(c => c.id === targetCaseId);

              try {
                if (existingCase) {
                  // Ensure any new details are persisted to the existing case before opening discharge summary
                  const existingCaseAny = existingCase as any;
                  await handleSaveExtractedVoiceCase(extraction, {
                    existingCaseId: targetCaseId,
                    autoNavigate: false,
                    expectedCaseRevision:
                      revisionMeta?.expectedCaseRevision ??
                      (typeof existingCaseAny.revision === "number" ? existingCaseAny.revision : null),
                    expectedUpdatedAt:
                      revisionMeta?.expectedUpdatedAt ??
                      (typeof existingCaseAny.updatedAt === "string" ? existingCaseAny.updatedAt : null),
                  });
                } else {
                  // No case saved yet, create the minimal quick discharge case
                  const minimalCase = createQuickDischargeCase(
                    extraction,
                    profile?.email || auth?.currentUser?.email || "doctor@ermate.ai",
                    profile?.hospital || "General Hospital"
                  );
                  // Override generic CASE-XXXX id to preserve the active link with the chat session
                  minimalCase.id = targetCaseId;
                  const creationDuty = getCaseCreationDutyMetadata();
                  if (creationDuty) {
                    minimalCase.shiftId = minimalCase.shiftId || creationDuty.shiftId;
                    minimalCase.shiftDate = minimalCase.shiftDate || creationDuty.shiftDate;
                    minimalCase.shiftName = minimalCase.shiftName || creationDuty.shiftName;
                  }
                  
                  await handleSaveCase(minimalCase);
                  setQuickDischargeCase(minimalCase);
                }
              } catch (err) {
                console.error("Failed to prepare discharge:", err);
                throw err; // Propagate the error so the UI can show failure
              }
              
              setShowVoiceScribeChat(false);
              setSelectedCaseId(targetCaseId);
              setShowDischargeSummaryId(targetCaseId);
              triggerNotification("Discharge Summary Ready", "Discharge Summary prepared successfully.", "success");
            }}
            profile={profile}
            onSaveProfile={handleSaveProfile}
            messages={scribeMessages}
            onUpdateMessages={setScribeMessages}
          />
        </aside>
      )}

      {/* New Patient Entry Method Selection Menu */}
                        <CoachMarks
        activeTab={isIcuUser && (activeTab === "cases" || activeTab === "handover") ? `icu${activeTab}` : activeTab}
        email={profile?.email || auth.currentUser?.email}
        blocked={Boolean(selectedCaseId || viewCaseSheetPrintId || activeFormMode || showDischargeSummaryId || showPediatricCalculator || showPocketMirror || showVoiceScribeChat || showVoiceScribeEntryChoice || showEntryMenu || showShiftCheckIn || showOnboardingProfile || showPaywall)}
      />
           {trialMs !== null && (() => { const t = trialPopupText(trialMs, access.daysLeft, access.endsAt); return <TrialReminderModal open={trialPopupOpen} title={t.title} big={t.big} body={t.body} onLater={() => closeTrialPopup("snooze")} onPlans={() => { closeTrialPopup("seen"); navigateToTab("more"); }} />; })()}
            <PaywallModal open={showPaywall} onClose={() => setShowPaywall(false)} onActivate={() => { setShowPaywall(false); navigateToTab("more"); }} />
            <ProUpgradeHost onPlans={() => navigateToTab("more")} />
             {showEntryMenu && (
        <NewPatientEntryMenu
          currentUserName={profile?.name || "Duty Doctor"}
          hospitalName={profile?.hospital || "Emergency Dept"}
          onClose={() => setShowEntryMenu(false)}
          onSelect={async (method: EntryMethod, newCase: ClinicalCase) => {
            setShowEntryMenu(false);
            
            if (method === "triage") {
              setActiveFormMode("full");
              return;
            }

            const creationDuty = getCaseCreationDutyMetadata();
            const caseToSave = {
              ...newCase,
              ...(creationDuty ? {
                shiftId: newCase.shiftId || creationDuty.shiftId,
                shiftDate: newCase.shiftDate || creationDuty.shiftDate,
                shiftName: newCase.shiftName || creationDuty.shiftName,
              } : (newCase.shiftId ? {
                shiftId: newCase.shiftId,
                shiftDate: newCase.shiftDate,
                shiftName: newCase.shiftName,
              } : {})),
              hospital: newCase.hospital || profile.hospital,
              doctorEmail: newCase.doctorEmail || profile.email,
              doctorName: newCase.doctorName || profile.name || "Emergency Doctor",
            };

            try {
              await handleSaveCase(caseToSave);

              switch (method) {
                case "speak":
                  handleStartVoiceScribe(caseToSave.id);
                  break;
                case "type":
                case "adult-direct":
                case "pediatric-direct":
                  setPendingNewCase(caseToSave);
                  setSelectedCaseId(caseToSave.id);
                  break;
              }
            } catch (err) {
              console.error("Failed to persist new case:", err);
              triggerNotification("Save Failed", "Unable to save this case. Please try again.", "warning");
            }
          }}
        />
      )}

      {/* NEW — Voice Scribe entry-choice popup: shown when the doctor taps
          the Voice Scribe card with no case already selected. Lets them
          choose between the existing "dictate a new patient" flow and the
          new no-case "discuss a case" flow, per explicit request that this
          choice live inside the existing Voice Scribe entry point. */}
      {showVoiceScribeEntryChoice && (
        <div
          className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-fade-in"
          onClick={() => setShowVoiceScribeEntryChoice(false)}
        >
          <div
            className="bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-sm w-full p-5 shadow-2xl space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-center space-y-1 mb-2">
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">ErMate Assistant</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">What would you like to do?</p>
            </div>

            <button
              type="button"
              onClick={handleStartNewPatientDictation}
              className="w-full p-4 bg-indigo-50 dark:bg-indigo-950/30 hover:bg-indigo-100 dark:hover:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 rounded-xl text-left transition-all flex items-start gap-3"
            >
              <div className="p-2 bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 rounded-lg shrink-0">
                <Mic className="w-4.5 h-4.5" />
              </div>
              <div>
                <span className="block text-xs font-extrabold text-slate-900 dark:text-white">Dictate a New Patient</span>
                <span className="block text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">Speak the case — ErMate extracts and saves it to a case sheet.</span>
              </div>
            </button>

            <button
              type="button"
              onClick={handleStartFreeDiscussion}
              className="w-full p-4 bg-purple-50 dark:bg-purple-950/30 hover:bg-purple-100 dark:hover:bg-purple-950/50 border border-purple-200 dark:border-purple-800 rounded-xl text-left transition-all flex items-start gap-3"
            >
              <div className="p-2 bg-purple-500/15 text-purple-600 dark:text-purple-400 rounded-lg shrink-0">
                <MessageSquare className="w-4.5 h-4.5" />
              </div>
              <div>
                <span className="block text-xs font-extrabold text-slate-900 dark:text-white">Discuss a Case</span>
                <span className="block text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">Paste or describe any case to discuss — nothing is saved as a patient record.</span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setShowVoiceScribeEntryChoice(false)}
              className="w-full py-2 text-xs font-bold text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-all"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Simple Footer details */}
      <footer className="bg-white dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 py-4 px-4 text-center text-[11px] text-slate-400 no-print mt-auto">
        <p>© 2026 ErMate Clinical Systems. All Rights Reserved. Complies with ATLS & PALS Clinical Guidelines.</p>
      </footer>

      {/* Global Search Protocol & Reference Overlay Modal */}
      {selectedReferenceDetail && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-50 p-4 animate-fade-in no-print">
          <div 
            className="fixed inset-0" 
            onClick={() => {
              setSelectedReferenceDetail(null);
              setCustomReferenceResult(null);
              setCustomReferenceError("");
            }}
          />
          <div className="bg-white dark:bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-hidden flex flex-col shadow-2xl relative z-10">
            
            {/* Modal Header */}
            <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-slate-50/50 dark:bg-slate-950/20">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-purple-50 dark:bg-purple-950/50 text-purple-700 dark:text-purple-300 rounded-lg">
                  <BookOpen className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white leading-tight">
                    {selectedReferenceDetail.title}
                  </h3>
                  <span className="text-[10px] bg-purple-100/70 text-purple-800 dark:bg-purple-950/40 dark:text-purple-300 px-2 py-0.5 rounded font-mono font-bold uppercase tracking-wider mt-1 inline-block">
                    {selectedReferenceDetail.category}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedReferenceDetail(null);
                  setCustomReferenceResult(null);
                  setCustomReferenceError("");
                }}
                className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-all"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Content */}
            <div className="p-6 overflow-y-auto space-y-5 flex-1">
              {selectedReferenceDetail.id !== "custom" ? (
                // Local Preloaded Protocols
                <>
                  <div className="space-y-1.5">
                    <span className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider font-mono">
                      Clinical Overview Summary
                    </span>
                    <p className="text-xs md:text-sm text-slate-700 dark:text-slate-300 leading-relaxed font-medium">
                      {selectedReferenceDetail.summary}
                    </p>
                  </div>

                  <div className="border-t border-slate-100 dark:border-slate-800 pt-4 space-y-3">
                    <span className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider font-mono block mb-1">
                      Protocol Action Checklist & Dosages
                    </span>
                    <div className="space-y-2.5">
                      {selectedReferenceDetail.keyPoints.map((pt: string, idx: number) => (
                        <div 
                          key={idx} 
                          className="flex items-start gap-3 p-3 bg-slate-50 dark:bg-slate-950/40 border border-slate-150 dark:border-slate-850 rounded-xl hover:border-slate-250 dark:hover:border-slate-750 transition-all"
                        >
                          <span className="w-5 h-5 rounded-full bg-purple-100 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 text-[10px] font-black flex items-center justify-center font-mono shrink-0 mt-0.5">
                            {idx + 1}
                          </span>
                          <p className="text-xs font-semibold font-mono text-slate-800 dark:text-slate-200 leading-relaxed pt-0.5">
                            {pt}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                // Dynamic AI Consulting Reference
                <div className="space-y-4">
                  {customReferenceLoading && (
                    <div className="py-12 text-center space-y-4">
                      <Sparkles className="w-10 h-10 text-blue-600 dark:text-blue-400 animate-spin-slow mx-auto" />
                      <div className="space-y-1.5">
                        <p className="text-xs font-bold text-slate-700 dark:text-slate-200">
                          Consulting Clinical Reference Registries...
                        </p>
                        <p className="text-[10px] font-mono text-slate-400 max-w-sm mx-auto leading-relaxed">
                          ErMate is indexing standard ATLS, PALS, and AHA resuscitation guidelines for: "{customReferenceQuery}"
                        </p>
                      </div>
                    </div>
                  )}

                  {customReferenceError && (
                    <div className="p-4 bg-rose-50 border border-rose-150 text-rose-700 rounded-xl text-xs font-medium">
                      {customReferenceError}
                    </div>
                  )}

                  {customReferenceResult && (
                    <div className="space-y-4 animate-fade-in">
                      {/* Answer markdown prose */}
                      <div className="prose prose-slate dark:prose-invert max-w-none text-xs leading-relaxed font-mono whitespace-pre-wrap text-slate-700 dark:text-slate-350 bg-slate-50 dark:bg-slate-50 dark:bg-slate-900/40 p-4 rounded-xl border border-slate-150 dark:border-slate-850">
                        {customReferenceResult.answer}
                      </div>

                      {/* Teaching Point Callout */}
                      {customReferenceResult.keyTeachingPoint && (
                        <div className="bg-amber-50/50 dark:bg-amber-950/15 border border-amber-200/50 p-4 rounded-xl space-y-1">
                          <span className="text-[10px] font-extrabold text-amber-700 dark:text-amber-400 font-mono uppercase tracking-wider">
                            High-Yield Clinical Pearl
                          </span>
                          <p className="text-xs font-semibold text-slate-800 dark:text-slate-200 leading-relaxed">
                            {customReferenceResult.keyTeachingPoint}
                          </p>
                        </div>
                      )}

                      {/* Citations */}
                      {customReferenceResult.citations && customReferenceResult.citations.length > 0 && (
                        <div>
                          <span className="text-[9px] font-bold text-slate-400 uppercase font-mono block mb-1.5">
                            Standard Sources & Guidelines:
                          </span>
                          <div className="flex flex-wrap gap-1.5">
                            {customReferenceResult.citations.map((cite: string, index: number) => (
                              <span 
                                key={index} 
                                className="bg-slate-50 dark:bg-slate-950 text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-800 text-[9px] font-mono px-2 py-0.5 rounded"
                              >
                                {cite}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="p-4 border-t border-slate-100 dark:border-slate-850 bg-slate-50/50 dark:bg-slate-950/20 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setSelectedReferenceDetail(null);
                  setCustomReferenceResult(null);
                  setCustomReferenceError("");
                }}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-750 text-slate-700 dark:text-slate-250 text-xs font-bold rounded-xl transition-all"
              >
                Dismiss Sheet
              </button>
              {selectedReferenceDetail.id !== "custom" && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedReferenceDetail(null);
                    navigateToTab("learn");
                  }}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl transition-all shadow-xs"
                >
                  Explore in Reference Suite
                </button>
              )}
            </div>

          </div>
        </div>
      )}

      {/* System-wide Updates & Announcements Modal */}
      {showUpdatesModal && (
        <div 
          className="fixed inset-0 bg-slate-50 dark:bg-slate-900/60 backdrop-blur-xs z-50 flex items-center justify-center p-4"
          id="system-updates-modal"
        >
          <div className="bg-white dark:bg-slate-950 rounded-2xl max-w-sm w-full overflow-hidden shadow-2xl border border-slate-200 dark:border-slate-800 animate-in fade-in zoom-in-95 duration-250 flex flex-col">
            {/* Header Banner */}
            <div className="p-5 bg-slate-50 dark:bg-slate-900 text-white relative border-b border-emerald-500/30">
              <button 
                onClick={handleLaterApp}
                className="absolute top-4 right-4 text-white/70 hover:text-white transition-all bg-white/10 hover:bg-white/20 p-1.5 rounded-lg cursor-pointer"
                title="Dismiss (X)"
              >
                <X className="w-4 h-4" />
              </button>
              <div className="flex items-center gap-3 mb-2">
                <img src="/icon-192.png" alt="ErMate" className="w-10 h-10 object-contain rounded-xl bg-white p-0.5 shadow-sm shrink-0" />
                <div>
                  <div className="flex items-center gap-1.5 mb-1">
                    <Sparkles className="w-3.5 h-3.5 text-emerald-400 animate-pulse" />
                    <span className="text-[10px] font-mono tracking-widest font-extrabold uppercase bg-emerald-500/20 text-emerald-300 px-2 py-0.5 rounded-full border border-emerald-500/30">
                      {isHigherVersion(remoteVersion, APP_VERSION) ? "Update Available" : `Release Notes v${APP_VERSION}`}
                    </span>
                  </div>
                  <h2 className="text-sm font-extrabold tracking-tight text-white font-sans">
                    {isHigherVersion(remoteVersion, APP_VERSION) ? (
                      <span>⚡ ErMate v{remoteVersion} Update</span>
                    ) : (
                      <span>⚡ What's New in ErMate v{APP_VERSION}</span>
                    )}
                  </h2>
                </div>
              </div>
            </div>

            {/* Updates Body */}
            <div className="p-5 space-y-3 text-slate-700 dark:text-slate-300">
              <ul className="space-y-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
                {(CHANGELOG[remoteVersion] || CHANGELOG[APP_VERSION] || [
                  "Voice dictation is faster",
                  "Handover extraction improved",
                  "Normal exam fields auto-fill",
                  "Works offline seamlessly"
                ]).slice(0, 4).map((bullet, idx) => (
                  <li key={idx} className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0"></span>
                    <span>{bullet}</span>
                  </li>
                ))}
              </ul>
            </div>

            {/* Footer */}
            <div className="p-4 bg-slate-50 dark:bg-slate-50 dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
              {isHigherVersion(remoteVersion, APP_VERSION) ? (
                <>
                  <button
                    type="button"
                    onClick={handleLaterApp}
                    className="px-3.5 py-2 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white text-xs font-semibold rounded-xl transition-all cursor-pointer"
                  >
                    Later
                  </button>
                  <button
                    type="button"
                    onClick={handleUpdateApp}
                    disabled={isUpdatingApp}
                    className={`px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl transition-all shadow-xs flex items-center gap-1.5 cursor-pointer active:scale-95 ${isUpdatingApp ? 'opacity-50 cursor-not-allowed' : ''}`}
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isUpdatingApp ? 'animate-spin' : ''}`} />
                    <span>{isUpdatingApp ? 'Updating...' : 'Update now'}</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={handleLaterApp}
                  className="w-full py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl transition-all shadow-xs cursor-pointer text-center font-bold"
                >
                  Got it!
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Learning & Privacy Consent Modal */}
      {showConsentModal && profile && (
        <ConsentModal
          isOpen={showConsentModal}
          profile={profile}
          isFirstCaseTrigger={consentFirstCaseTrigger}
          onConsent={handleConsentChoice}
          onClose={() => setShowConsentModal(false)}
        />
      )}

      {/* 1. Affiliation Conflict Modal */}
      {showAffiliationConflictModal && (
        <div 
          className="fixed inset-0 bg-slate-50 dark:bg-slate-900/60 backdrop-blur-xs z-50 flex items-center justify-center p-4"
          id="affiliation-conflict-modal"
        >
          <div className="bg-white dark:bg-slate-950 rounded-2xl max-w-md w-full overflow-hidden shadow-2xl border border-slate-200 dark:border-slate-800 animate-in fade-in zoom-in-95 duration-200 flex flex-col">
            <div className="p-6 bg-rose-50 dark:bg-rose-950/20 border-b border-rose-100 dark:border-rose-900/40 relative">
              <button 
                onClick={() => setShowAffiliationConflictModal(false)}
                className="absolute top-4 right-4 text-rose-850/65 dark:text-rose-400/80 hover:text-rose-900 dark:hover:text-rose-200 transition-all bg-rose-200/20 hover:bg-rose-200/45 p-1.5 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
              <div className="flex items-center gap-2 mb-1 text-rose-700 dark:text-rose-450">
                <ShieldAlert className="w-5 h-5 animate-bounce" />
                <span className="text-[9px] font-mono tracking-widest font-extrabold uppercase bg-rose-500/15 px-2 py-0.5 rounded-full">Affiliation Conflict</span>
              </div>
              <h2 className="text-sm font-extrabold tracking-tight text-slate-900 dark:text-white mt-1.5">Hospital Affiliation Warning</h2>
            </div>
            
            <div className="p-6 space-y-4 text-slate-700 dark:text-slate-300">
              <p className="text-xs font-semibold leading-normal">
                You are currently active on the roster for <span className="text-indigo-600 dark:text-indigo-400 font-bold">"{profile?.hospital || ""}"</span>. A clinician can only belong to one hospital team at a time.
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-normal font-medium">
                Joining <span className="font-extrabold text-slate-800 dark:text-slate-200">"{initialHospital}"</span> will safely archive your membership at <span className="font-semibold">"{profile?.hospital || ""}"</span>. Your local medical cases, rounds history, and personal scribe notes will remain perfectly intact.
              </p>
            </div>

            <div className="p-6 bg-slate-50 dark:bg-slate-50 dark:bg-slate-900/40 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-3">
              <button
                onClick={() => setShowAffiliationConflictModal(false)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-extrabold rounded-xl transition-all cursor-pointer bg-transparent border-0"
              >
                Keep "{profile?.hospital || "Current Hospital"}"
              </button>
              <button
                onClick={handleConfirmLeaveAndJoin}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white text-xs font-black rounded-xl transition-all shadow-md shadow-rose-600/15 cursor-pointer flex items-center gap-1.5"
              >
                Leave & Join New Team
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2. Role Selection / Onboarding Modal */}
      {showRoleSelectionModal && (
        <div 
          className="fixed inset-0 bg-slate-50 dark:bg-slate-900/60 backdrop-blur-xs z-50 flex items-center justify-center p-4"
          id="role-selection-modal"
        >
          <div className="bg-white dark:bg-slate-950 rounded-2xl max-w-md w-full overflow-hidden shadow-2xl border border-slate-200 dark:border-slate-800 animate-in fade-in zoom-in-95 duration-200 flex flex-col">
            <div className="p-6 bg-gradient-to-r from-indigo-600 to-indigo-700 text-white relative">
              <button 
                onClick={() => setShowRoleSelectionModal(false)}
                className="absolute top-4 right-4 text-white/80 hover:text-white transition-all bg-white/10 hover:bg-white/25 p-1.5 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
              <div className="flex items-center gap-2 mb-1 text-indigo-200">
                <UserCheck className="w-5 h-5" />
                <span className="text-[9px] font-mono tracking-widest font-extrabold uppercase bg-indigo-500/30 px-2 py-0.5 rounded-full">Roster Credentials</span>
              </div>
              <h2 className="text-base font-extrabold tracking-tight mt-1.5">Select Department Position</h2>
              <p className="text-indigo-100 text-xs font-medium mt-0.5">Please specify your clinical designation at {initialHospital}.</p>
            </div>
            
            <div className="p-6 space-y-4 text-slate-700 dark:text-slate-300">
              <label className="text-[10px] font-black tracking-wider text-slate-400 uppercase font-mono block mb-1">Select Designation</label>
              <div className="grid grid-cols-1 gap-3">
                {[
                  {
                    role: "EM Resident" as const,
                    title: "Emergency Medicine Resident",
                    desc: "Full roster synchronization, shifts rota assignments, and team case handovers."
                  },
                  {
                    role: "Senior Consultant" as const,
                    title: "Senior Consultant",
                    desc: "All clinical features covered, with option to manage shifts or coordinate department teams."
                  }
                ].map((item) => (
                  <div
                    key={item.role}
                    onClick={() => setPendingJoinRole(item.role)}
                    className={`p-4 border-2 rounded-xl cursor-pointer transition-all text-left space-y-1.5 ${
                      pendingJoinRole === item.role
                        ? "border-indigo-600 bg-indigo-50/20 dark:bg-indigo-950/20"
                        : "border-slate-200 hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <strong className="text-xs font-bold text-slate-900 dark:text-white">{item.title}</strong>
                      <div className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${
                        pendingJoinRole === item.role ? "border-indigo-600" : "border-slate-300"
                      }`}>
                        {pendingJoinRole === item.role && (
                          <div className="w-2 h-2 rounded-full bg-indigo-600" />
                        )}
                      </div>
                    </div>
                    <p className="text-[10px] text-slate-500 dark:text-slate-450 leading-normal">{item.desc}</p>
                  </div>
                ))}
              </div>
            </div>

            <div className="p-6 bg-slate-50 dark:bg-slate-50 dark:bg-slate-900/40 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-3">
              <button
                onClick={() => setShowRoleSelectionModal(false)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-extrabold rounded-xl transition-all cursor-pointer bg-transparent border-0"
              >
                Cancel
              </button>
              <button
                onClick={handleRoleSelectionSubmit}
                className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black rounded-xl transition-all shadow-md shadow-indigo-600/15 cursor-pointer flex items-center gap-1.5"
              >
                Submit Join Request
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PWA Universal Download / Installation Guide Modal */}
      {showInstallModal && (
        <div 
          className="fixed inset-0 bg-slate-50 dark:bg-slate-900/70 backdrop-blur-xs z-55 flex items-center justify-center p-4 no-print"
          id="pwa-install-modal"
        >
          <div className="bg-white dark:bg-slate-950 rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl border border-slate-200 dark:border-slate-800 animate-in fade-in zoom-in-95 duration-250 flex flex-col max-h-[90vh]">
            
            {/* Header Banner */}
            <div className="p-6 bg-gradient-to-r from-indigo-600 via-indigo-700 to-purple-800 text-white relative">
              <button 
                onClick={() => setShowInstallModal(false)}
                className="absolute top-4 right-4 text-white/80 hover:text-white transition-all bg-white/10 hover:bg-white/25 p-1.5 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
              <div className="flex items-center gap-2 mb-1">
                <Smartphone className="w-5 h-5 text-indigo-300 animate-bounce" />
                <span className="text-[10px] font-mono tracking-widest font-extrabold uppercase bg-indigo-500/30 px-2.5 py-0.5 rounded-full">Device Download</span>
              </div>
              <h2 className="text-base font-black font-display tracking-tight">Download ErMate App</h2>
              <p className="text-indigo-100 text-xs mt-1 font-medium">Install ErMate Clinical Scribe on your smartphone, tablet, or desktop computer to run it full-screen with offline capabilities.</p>
            </div>

            {/* Modal Body with Guides */}
            <div className="p-6 overflow-y-auto space-y-5 flex-1 text-slate-700 dark:text-slate-300 scrollbar-thin">
              
              {/* Direct Native Installer Option (if supported) */}
              {isInstallable && deferredPrompt ? (
                <div className="p-4 bg-indigo-50/50 dark:bg-indigo-950/15 border border-indigo-200/50 dark:border-indigo-800/30 rounded-xl space-y-3">
                  <div className="flex items-start gap-3">
                    <div className="p-2 rounded-lg bg-indigo-500 text-white shrink-0">
                      <Download className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-xs font-extrabold text-indigo-800 dark:text-indigo-300">Instant Installation Available</h4>
                      <p className="text-[11px] text-indigo-600 dark:text-indigo-400 mt-0.5 font-medium">Your current browser fully supports instant installation. Press the button below to download now.</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      handleInstallApp();
                      setShowInstallModal(false);
                    }}
                    className="w-full py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-lg transition-all shadow-sm"
                  >
                    Click to Install Instantly
                  </button>
                </div>
              ) : (
                <div className="p-3 bg-emerald-50/50 dark:bg-emerald-950/10 border border-emerald-200/40 dark:border-emerald-800/20 rounded-xl flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" />
                  <span className="text-[10.5px] text-emerald-700 dark:text-emerald-400 font-bold font-sans">Full Offline Caching & PWA Manifest are fully active on this domain!</span>
                </div>
              )}

              {/* Guide Tabs */}
              <div className="space-y-4">
                <span className="block text-[10px] font-extrabold text-slate-400 uppercase tracking-wider font-mono">Platform Installation Manuals</span>
                
                {/* 1. iOS Safari (iPhone / iPad) */}
                <div className="p-4 bg-slate-50 dark:bg-slate-50 dark:bg-slate-900 rounded-xl border border-slate-100 dark:border-slate-850 space-y-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-black text-slate-800 dark:text-white flex items-center gap-1.5 font-display">
                      <span className="w-5 h-5 rounded-md bg-slate-200 dark:bg-slate-800 flex items-center justify-center text-[10px] font-mono text-slate-700 dark:text-slate-300 font-bold">iOS</span>
                      Apple iPhone & iPad Safari
                    </span>
                  </div>
                  <ol className="list-decimal pl-4 space-y-1.5 text-[11px] text-slate-500 dark:text-slate-400 font-sans font-medium">
                    <li>Open this website in your native <strong className="text-slate-800 dark:text-slate-200">Safari</strong> browser.</li>
                    <li>Tap the <strong className="text-indigo-600 dark:text-indigo-400">Share button</strong> <span className="inline-flex p-0.5 bg-slate-200 dark:bg-slate-850 rounded">📤</span> in Safari's bottom toolbar.</li>
                    <li>Scroll down the options menu and select <strong className="text-slate-800 dark:text-slate-200">"Add to Home Screen"</strong> <span className="inline-flex p-0.5 bg-slate-200 dark:bg-slate-850 rounded">➕</span>.</li>
                    <li>Tap <strong className="text-indigo-600 dark:text-indigo-400">"Add"</strong> at the top right of your screen. ErMate will immediately install as a native clinical icon!</li>
                  </ol>
                </div>

                {/* 2. Android (Chrome) */}
                <div className="p-4 bg-slate-50 dark:bg-slate-50 dark:bg-slate-900 rounded-xl border border-slate-100 dark:border-slate-850 space-y-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-black text-slate-800 dark:text-white flex items-center gap-1.5 font-display">
                      <span className="w-5 h-5 rounded-md bg-slate-200 dark:bg-slate-800 flex items-center justify-center text-[10px] font-mono text-slate-700 dark:text-slate-300 font-bold">And</span>
                      Android Mobile Chrome
                    </span>
                  </div>
                  <ol className="list-decimal pl-4 space-y-1.5 text-[11px] text-slate-500 dark:text-slate-400 font-sans font-medium">
                    <li>Tap the browser menu button <strong className="text-slate-800 dark:text-slate-200">(three dots ⁝)</strong> in the top-right corner.</li>
                    <li>Select <strong className="text-slate-800 dark:text-slate-200">"Install app"</strong> or <strong className="text-slate-800 dark:text-slate-200">"Add to Home screen"</strong> from the list.</li>
                    <li>Confirm the dialog prompt. The app will install and appear in your app drawer instantly.</li>
                  </ol>
                </div>

                {/* 3. Desktop (Chrome, Edge, Safari) */}
                <div className="p-4 bg-slate-50 dark:bg-slate-50 dark:bg-slate-900 rounded-xl border border-slate-100 dark:border-slate-850 space-y-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-black text-slate-800 dark:text-white flex items-center gap-1.5 font-display">
                      <span className="w-5 h-5 rounded-md bg-slate-200 dark:bg-slate-800 flex items-center justify-center text-[10px] font-mono text-slate-700 dark:text-slate-300 font-bold">PC</span>
                      Desktop Computer (Chrome/Edge/Safari)
                    </span>
                  </div>
                  <ul className="list-disc pl-4 space-y-1.5 text-[11px] text-slate-500 dark:text-slate-400 font-sans font-medium">
                    <li><strong className="text-slate-800 dark:text-slate-200">Option A:</strong> Look at the right-side of your web browser's search URL bar. Click the <strong className="text-indigo-600 dark:text-indigo-400">Install / Download icon</strong> (often a monitor/plus symbol) to install instantly.</li>
                    <li><strong className="text-slate-800 dark:text-slate-200">Option B:</strong> Click the browser menu button <strong className="text-slate-800 dark:text-slate-200">(three dots ⁝ or lines ☰)</strong>, select <strong className="text-slate-800 dark:text-slate-200">"Save and share"</strong>, and choose <strong className="text-slate-800 dark:text-slate-200">"Install App"</strong>.</li>
                  </ul>
                </div>

              </div>
            </div>

            {/* Footer */}
            <div className="p-4 bg-slate-50 dark:bg-slate-50 dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 flex justify-end shrink-0">
              <button
                type="button"
                onClick={() => setShowInstallModal(false)}
                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl transition-all shadow-xs cursor-pointer"
              >
                Got It, Thank You!
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Saved Case Confirmation Banner */}
      {savedBanner.visible && (
        <div className="fixed bottom-20 right-4 md:right-6 z-50 bg-slate-50 dark:bg-slate-900 dark:bg-slate-950 text-white px-4 py-3 rounded-2xl shadow-2xl border border-emerald-500/40 flex items-center gap-3 animate-slide-up max-w-sm w-full">
          <div className="w-2.5 h-10 bg-emerald-500 rounded-full shrink-0" />
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1.5 font-bold text-xs text-emerald-400">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>Case saved to Case Sheet</span>
            </div>
            <div className="text-xs text-slate-200 truncate font-semibold mt-0.5">
              {savedBanner.patientName ? `${savedBanner.patientName} · just now` : 'Just now'}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => {
                setSelectedCaseId(savedBanner.caseId);
                setShowVoiceScribeChat(false);
                setActiveFormMode(null);
                setShowDischargeSummaryId(null);
                setSavedBanner(prev => ({ ...prev, visible: false }));
              }}
              className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-extrabold transition-all cursor-pointer shadow-xs"
            >
              View case
            </button>
            <button
              onClick={() => setSavedBanner(prev => ({ ...prev, visible: false }))}
              className="text-slate-400 hover:text-white p-1 rounded-lg transition-colors cursor-pointer"
              title="Dismiss"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Floating Toast Notifications */}
      <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm w-full pointer-events-none px-4 md:px-0">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`pointer-events-auto p-4 rounded-xl shadow-lg border text-xs flex gap-3 items-start animate-slide-in transition-all bg-white dark:bg-slate-950 ${
              toast.type === "success"
                ? "border-emerald-500/30 dark:border-emerald-500/20 bg-emerald-50/50 dark:bg-emerald-950/10 text-emerald-800 dark:text-emerald-300"
                : toast.type === "warning"
                ? "border-rose-500/30 dark:border-rose-500/20 bg-rose-50/50 dark:bg-rose-950/10 text-rose-800 dark:text-rose-300"
                : "border-blue-500/30 dark:border-blue-500/20 bg-blue-50/50 dark:bg-blue-950/10 text-blue-800 dark:text-blue-300"
            }`}
          >
            <div className={`mt-0.5 shrink-0 w-2.5 h-2.5 rounded-full ${
              toast.type === "success"
                ? "bg-emerald-500"
                : toast.type === "warning"
                ? "bg-rose-500"
                : "bg-blue-500"
            }`} />
            <div className="flex-1">
              <span className="font-extrabold block text-slate-900 dark:text-white">
                {toast.title}
              </span>
              <p className="text-slate-600 dark:text-slate-300 mt-1 leading-normal font-medium">
                {toast.message}
              </p>
            </div>
            <button
              onClick={() => {
                setToasts(prev => prev.filter(t => t.id !== toast.id));
              }}
              className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </div>

      {/* Patient Case Discussion / Rounds Modal - Unified Case Chat Workspace */}
      {discussionModalCase && (
        <BoundChatModal
          initialMode={caseChatInitialMode}
          context={{
            type: 'case',
            id: discussionModalCase.id,
            data: discussionModalCase,
            canEdit: true,
            initialMode: caseChatInitialMode,
            pendingClinicalContext: (voiceScribeCaseId === discussionModalCase.id)
              ? getMergedUnappliedExtraction(scribeMessages)
              : undefined,
            onRecordUpdated: (updatedFields) => {
              setCases(prev => prev.map(c => c.id === discussionModalCase.id ? { ...c, ...updatedFields } : c));
            }
          }}
          activeContexts={cases.map(c => ({
            type: 'case',
            id: c.id,
            data: c
          }))}
          onSelectContext={(ctx) => {
            if (ctx.data) {
              setDiscussionModalCase(ctx.data as ClinicalCase);
            }
          }}
          isOpen={!!discussionModalCase}
          onClose={() => setDiscussionModalCase(null)}
        />
      )}

      {/* Trial Mode Save Attempt Modal */}
      {showTrialSaveModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl max-w-sm w-full p-6 shadow-2xl text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto">
              <AlertCircle className="w-6 h-6" />
            </div>
            <div className="space-y-1.5">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Trial Mode
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                Complete your profile to save this case permanently.
              </p>
            </div>
            <div className="space-y-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setShowTrialSaveModal(false);
                  setShowOnboardingProfile(true);
                }}
                className="w-full min-h-[44px] py-2 px-4 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl transition-all shadow-md active:scale-98 cursor-pointer"
              >
                Complete Profile
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowTrialSaveModal(false);
                  triggerNotification("Trial Mode", "Case retained in memory for exploration.", "info");
                }}
                className="w-full min-h-[38px] py-2 px-4 border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 text-xs font-bold rounded-xl cursor-pointer"
              >
                Continue in Trial Mode
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}