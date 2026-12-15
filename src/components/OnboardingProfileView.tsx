import React, { useState, useEffect } from "react";
import CreditsPlanCard from "./CreditsPlanCard";
import {
  User, Building2, Stethoscope, Bed, Sparkles, Check, ArrowRight,
  Shield, Users, Share2, Copy, CheckCircle2, AlertCircle, Eye, EyeOff,
  Edit3, Save, RotateCcw
} from "lucide-react";
import { UserProfile, type WorkArea } from "../types";
import { ErMateLogo } from "./shared/ErMateLogo";
import { isClinicalProfileComplete, getProfileCompletenessDetails, hasHospitalLocation } from "../utils/profileCompleteness";
import { createHospitalWorkspace, createTeamInvite, requestToJoinTeam } from "../services/teamInviteService";
import HospitalTeamFinder from "./HospitalTeamFinder";
import { FEATURES } from "../config/features";
import {
  INDIAN_STATES_AND_UTS,
  HospitalDirectoryEntry,
  searchHospitalDirectory,
  ensureHospitalDirectoryEntry,
  formatHospitalLocation,
} from "../utils/hospitalDirectory";

interface OnboardingProfileViewProps {
  profile: UserProfile | null;
  erPhysicalBedCapacity?: number | null;
  onSaveProfile: (updatedProfile: UserProfile, capacity?: number | null) => Promise<void>;
  onContinueToDashboard?: () => void;
  onOpenTeam?: () => void;
  onTeamCreated?: (hospitalId: string, hospitalName: string) => void;
  hasActiveTrialCase?: boolean;
  onSaveActiveTrialCase?: () => Promise<void> | void;
  coveredByTeam?: boolean;
  teamName?: string;
}

export const ROLE_OPTIONS = [
  "EM Resident",
  "Consultant",
  "Senior Consultant",
  "Medical Officer",
  "Emergency Physician",
  "EM Intern",
  "Fellow",
  "Postgraduate Resident",
  "HOD / Department Lead",
  "Staff Nurse",
  "Nursing In-charge",
  "Paramedic",
  "Other healthcare staff"
];

export const DEPARTMENT_OPTIONS = [
  "Emergency & Trauma Medicine",
  "Emergency Medicine",
  "Trauma Resuscitation Unit",
  "Pediatric Emergency",
  "Acute Care & Resuscitation",
  "Emergency Department"
];

export default function OnboardingProfileView({
  profile,
  erPhysicalBedCapacity,
  onSaveProfile,
  onContinueToDashboard,
  onOpenTeam,
  onTeamCreated,
  hasActiveTrialCase = false,
  onSaveActiveTrialCase,
  coveredByTeam = false,
  teamName,
}: OnboardingProfileViewProps) {
  const initialCap =
    typeof erPhysicalBedCapacity === "number" && erPhysicalBedCapacity > 0
      ? erPhysicalBedCapacity
      : typeof (profile as any)?.erPhysicalBedCapacity === "number" && (profile as any).erPhysicalBedCapacity > 0
      ? (profile as any).erPhysicalBedCapacity
      : undefined;

  // 1. Initial field values
  const [name, setName] = useState<string>(profile?.name || "Dr. ");
  const [role, setRole] = useState<string>(profile?.displayRole || profile?.role || "EM Resident");
  const [hospital, setHospital] = useState<string>(
    profile?.workplaceName || profile?.hospitalLabel || profile?.hospital || ""
  );
  const [department, setDepartment] = useState<string>(
    profile?.department || "Emergency & Trauma Medicine"
  );
  // Hospital directory location (hospital list only — never who works where)
  const [hospitalPlace, setHospitalPlace] = useState<string>(profile?.place || "");
  const [hospitalDistrict, setHospitalDistrict] = useState<string>(profile?.district || "");
  const [hospitalState, setHospitalState] = useState<string>(profile?.state || "");
  const [hospitalSuggestions, setHospitalSuggestions] = useState<HospitalDirectoryEntry[]>([]);
  const [showHospitalSuggestions, setShowHospitalSuggestions] = useState<boolean>(false);
   const [bedCapacity, setBedCapacity] = useState<number | string>(initialCap ?? "");
  // Section the doctor works in — decides which panel opens after login.
  const [workArea, setWorkArea] = useState<WorkArea>(profile?.workArea || "ER");

  // Saved values snapshot (to support Cancel in EDITING and render SAVED state)
  const [savedData, setSavedData] = useState<{
    name: string;
    role: string;
    hospital: string;
    department: string;
    bedCapacity?: number | null;
  }>({
    name: profile?.name || "",
    role: profile?.displayRole || profile?.role || "EM Resident",
    hospital: profile?.workplaceName || profile?.hospitalLabel || profile?.hospital || "",
    department: profile?.department || "Emergency & Trauma Medicine",
    bedCapacity: initialCap ?? null,
  });

  const isInitiallyComplete = isClinicalProfileComplete(profile, erPhysicalBedCapacity) && hasHospitalLocation(profile);

  // Suggest hospitals already in the directory while the doctor types.
  useEffect(() => {
    if (!showHospitalSuggestions || hospital.trim().length < 2) {
      setHospitalSuggestions([]);
      return;
    }
    let cancelled = false;
    const t = setTimeout(async () => {
      const results = await searchHospitalDirectory(hospital);
      if (!cancelled) setHospitalSuggestions(results);
    }, 300);
    return () => { cancelled = true; clearTimeout(t); };
  }, [hospital, showHospitalSuggestions]);

  const handlePickHospital = (entry: HospitalDirectoryEntry) => {
    setHospital(entry.name);
    setHospitalPlace(entry.place || "");
    setHospitalDistrict(entry.district || "");
    setHospitalState(entry.state || "");
    setShowHospitalSuggestions(false);
  };

  // Profile State Machine: "INCOMPLETE" | "SAVED" | "EDITING"
  const [profileMode, setProfileMode] = useState<"INCOMPLETE" | "SAVED" | "EDITING">(
    isInitiallyComplete ? "SAVED" : "INCOMPLETE"
  );

  const [saving, setSaving] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Sub-step for optional team creation flow: "profile" | "team_create" | "invite_share"
  const [step, setStep] = useState<"profile" | "team_create" | "invite_share">("profile");

  // Keep savedData in sync with profile prop when it updates
  useEffect(() => {
    if (profile) {
      const cap =
        typeof erPhysicalBedCapacity === "number" && erPhysicalBedCapacity > 0
          ? erPhysicalBedCapacity
          : typeof (profile as any)?.erPhysicalBedCapacity === "number" && (profile as any).erPhysicalBedCapacity > 0
          ? (profile as any).erPhysicalBedCapacity
          : null;
      setSavedData({
        name: profile.name || "",
        role: profile.displayRole || profile.role || "EM Resident",
        hospital: profile.workplaceName || profile.hospitalLabel || profile.hospital || "",
        department: profile.department || "Emergency & Trauma Medicine",
        bedCapacity: cap,
      });
      if (isClinicalProfileComplete(profile, erPhysicalBedCapacity) && hasHospitalLocation(profile) && profileMode === "INCOMPLETE") {
        setProfileMode("SAVED");
      }
    }
  }, [profile, erPhysicalBedCapacity]);

  // Team creation local state
  const [teamCustomName, setTeamCustomName] = useState<string>("");
  const [teamHospitalName, setTeamHospitalName] = useState<string>("");
  const [teamDepartment, setTeamDepartment] = useState<string>("");
  const [teamBedCapacity, setTeamBedCapacity] = useState<number>(30);
  const [creatingTeam, setCreatingTeam] = useState<boolean>(false);
  const [teamError, setTeamError] = useState<string | null>(null);
  const [trialSaveError, setTrialSaveError] = useState<string | null>(null);

  // Join a team with an invite link (the Department Lead approves)
  const [joinLink, setJoinLink] = useState<string>("");
  const [joining, setJoining] = useState<boolean>(false);
  const [joinMsg, setJoinMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const handleJoinWithLink = async () => {
    setJoining(true);
    setJoinMsg(null);
    try {
      const raw = joinLink.trim().split("?")[0].replace(/\/+$/, "");
      const token = raw.split("/").pop() || raw;
      const res = await requestToJoinTeam(token, savedData.role);
      setJoinMsg({ ok: !!res.success, text: res.message || (res.success ? "Request sent. Your Department Lead will approve you." : "Could not send the request.") });
    } catch (err: any) {
      setJoinMsg({ ok: false, text: err?.message || "Could not send the request. Check the link and try again." });
    } finally {
      setJoining(false);
    }
  };
  const [isContinuing, setIsContinuing] = useState<boolean>(false);
  // One team per hospital: hide "Create team" when the doctor's hospital already has one.
  const [hospitalHasTeam, setHospitalHasTeam] = useState<boolean>(false);

  // Invite share state
  const [inviteLink, setInviteLink] = useState<string>("");
  const [copiedInvite, setCopiedInvite] = useState<boolean>(false);

  // Handle Profile Save / Save Changes
  const handleProfileSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const cleanName = name.trim();
    const cleanRole = role.trim();
    const cleanHospital = hospital.trim();
    const cleanDept = department.trim();

    // Bed capacity is optional. If supplied, validate whole number between 1 and 1000.
    let parsedCapacity: number | null = null;
    const rawCapacityStr = String(bedCapacity ?? "").trim();
    if (rawCapacityStr !== "") {
      const rawCapacity = Number(rawCapacityStr);
      if (isNaN(rawCapacity) || !Number.isInteger(rawCapacity) || rawCapacity < 1 || rawCapacity > 1000) {
        setErrorMsg("ER Physical Bed Capacity must be a whole number between 1 and 1000.");
        return;
      }
      parsedCapacity = rawCapacity;
    }

    if (!cleanName || cleanName.length < 2) {
      setErrorMsg("Please enter your doctor name (at least 2 characters).");
      return;
    }
    if (!cleanRole) {
      setErrorMsg("Please select or enter your professional role.");
      return;
    }
    if (!cleanHospital || cleanHospital.length < 2) {
      setErrorMsg("Please enter your hospital or workplace name.");
      return;
    }
    if (!cleanDept || cleanDept.length < 2) {
      setErrorMsg("Please specify your department.");
      return;
    }
    const cleanPlace = hospitalPlace.trim();
    const cleanDistrict = hospitalDistrict.trim();
    const cleanState = hospitalState.trim();
    if (!cleanPlace || !cleanDistrict || !cleanState) {
      setErrorMsg("Please enter the hospital's place, district and state.");
      return;
    }

    setSaving(true);
    try {
      // Add the hospital to the shared directory (hospital details only).
      // A directory failure never blocks saving the doctor's profile.
      let hospitalDirectoryId: string | undefined;
      try {
        hospitalDirectoryId = await ensureHospitalDirectoryEntry({
          name: cleanHospital, place: cleanPlace, district: cleanDistrict, state: cleanState,
        });
      } catch (dirErr) {
        console.warn("[HospitalDirectory] could not add hospital:", dirErr);
      }

      const updated: UserProfile = {
        ...(profile || {}),
        email: profile?.email || "",
        aiCredits: profile?.aiCredits ?? 100,
        streak: profile?.streak ?? 1,
        subscriptionTier: profile?.subscriptionTier || "Free Standard",
        name: cleanName,
        role: profile?.role || "EM Resident",
        displayRole: cleanRole,
        hospital: profile?.hospital || "",
        workplaceName: cleanHospital,
        hospitalLabel: cleanHospital,
                department: cleanDept,
        workArea,
        place: cleanPlace,
        district: cleanDistrict,
        state: cleanState,
        ...(hospitalDirectoryId ? { hospitalDirectoryId } : {}),
        ...(parsedCapacity !== null ? { erPhysicalBedCapacity: parsedCapacity } : {}),
        onboardingComplete: true
      };

      await onSaveProfile(updated, parsedCapacity);

      // On successful Firestore save:
      setSavedData({
        name: cleanName,
        role: cleanRole,
        hospital: cleanHospital,
        department: cleanDept,
        bedCapacity: parsedCapacity,
      });

      // Pre-fill team creation defaults in case user optionally creates team
      setTeamCustomName(cleanHospital ? `${cleanHospital} ER Team` : "Emergency Team");
      setTeamHospitalName(cleanHospital);
      setTeamDepartment(cleanDept);
      setTeamBedCapacity(parsedCapacity || 30);

      // Switch to SAVED state
      setProfileMode("SAVED");
      setErrorMsg(null);
    } catch (err: any) {
      console.error("Profile save failed:", err);
      // SAVE FAILED: Keep entered values, display actionable error, offer Retry, NEVER switch to SAVED
      setErrorMsg(err?.message || "Failed to save profile. Please check your connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  // Start Editing (populate fields from saved Firestore values)
  const handleStartEdit = () => {
    setName(savedData.name);
    setRole(savedData.role);
    setHospital(savedData.hospital);
    setDepartment(savedData.department);
    setBedCapacity(savedData.bedCapacity ?? "");
    setErrorMsg(null);
    setProfileMode("EDITING");
  };

  // Cancel Editing (restore previous saved values)
  const handleCancelEdit = () => {
    setHospitalPlace(profile?.place || "");
    setHospitalDistrict(profile?.district || "");
        setHospitalState(profile?.state || "");
    setShowHospitalSuggestions(false);
    setWorkArea(profile?.workArea || "ER");
    setName(savedData.name);
    setRole(savedData.role);
    setHospital(savedData.hospital);
    setDepartment(savedData.department);
    setBedCapacity(savedData.bedCapacity ?? "");
    setErrorMsg(null);
    setProfileMode("SAVED");
  };

  // Continue to Dashboard (safely persists active trial case, reports errors, does not navigate away on failure)
  const handleContinueToDashboard = async () => {
    setTrialSaveError(null);
    if (hasActiveTrialCase && onSaveActiveTrialCase) {
      setIsContinuing(true);
      try {
        await onSaveActiveTrialCase();
      } catch (err: any) {
        console.error("Trial case save failed during continue:", err);
        setTrialSaveError(err?.message || "Failed to save your trial case permanently. Your profile is saved, but the case could not be synchronized yet. Please retry.");
        setIsContinuing(false);
        return; // BLOCK navigation on trial-case save failure
      } finally {
        setIsContinuing(false);
      }
    }
    onContinueToDashboard?.();
  };

  // Handle Team Creation Submit
  const handleCreateTeamSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTeamError(null);

    const cleanHospital = teamHospitalName.trim();
    const cleanTeam = teamCustomName.trim() || `${cleanHospital} ER Team`;
    const cleanDept = teamDepartment.trim() || "Emergency Medicine";
    const rawCap = Number(teamBedCapacity);

    if (!cleanHospital || cleanHospital.length < 2) {
      setTeamError("Please enter a valid hospital or workplace name.");
      return;
    }
    if (isNaN(rawCap) || !Number.isInteger(rawCap) || rawCap < 1 || rawCap > 1000) {
      setTeamError("Bed capacity must be a whole number between 1 and 1000.");
      return;
    }
    const parsedCap = rawCap;

    setCreatingTeam(true);
    try {
      const result = await createHospitalWorkspace(cleanHospital, cleanDept, parsedCap, cleanTeam, role);
      onTeamCreated?.(result.hospitalId, result.hospitalName);

      // Generate canonical invite link to share immediately
      try {
        const invite = await createTeamInvite({
          hospitalId: result.hospitalId,
          hospitalName: result.hospitalName,
          role: "resident",
          maxUses: 25,
        });
        setInviteLink(invite.link);
      } catch (invErr: any) {
        console.warn("Could not pre-generate invite link:", invErr);
      }

      setStep("invite_share");
    } catch (err: any) {
      console.error("Failed to create hospital workspace:", err);
      setTeamError(err?.message || "Failed to create hospital workspace.");
    } finally {
      setCreatingTeam(false);
    }
  };

  // Copy invite link
  const handleCopyInvite = async () => {
    if (!inviteLink) return;
    try {
      await navigator.clipboard.writeText(inviteLink);
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 3000);
    } catch (e) {
      console.warn("Copy failed:", e);
    }
  };

  // Web Share API
  const handleShareInvite = async () => {
    if (!inviteLink) return;
    if (navigator.share) {
      try {
        await navigator.share({
          title: `Join ${teamHospitalName || "our"} Emergency Department on ErMate`,
          text: `You are invited to join the ${teamHospitalName || "Emergency Department"} team on ErMate for collaborative clinical workflows.`,
          url: inviteLink,
        });
      } catch (e) {
        // User cancelled or share failed
      }
    } else {
      handleCopyInvite();
    }
  };

  // ==========================================
  // STATE: SAVED (Read-Only Profile Summary)
  // ==========================================
  if (step === "profile" && profileMode === "SAVED") {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col items-center justify-center p-4 sm:p-6 transition-colors duration-200">
        <div className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-8 shadow-xl space-y-6">
          {/* Header */}
          <div className="text-center space-y-2">
            <div className="flex justify-center mb-2">
              <ErMateLogo size="md" variant="full" />
            </div>
            <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 rounded-full text-emerald-700 dark:text-emerald-300 text-xs font-bold font-mono">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Profile Saved & Active</span>
            </div>
            <h1 className="text-xl sm:text-2xl font-black tracking-tight text-slate-900 dark:text-white">
              Individual Clinical Profile
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
              Your clinical identity is confirmed. Bedside documentation, Voice Scribe, and permanent individual case saving are enabled.
            </p>
          </div>

          {/* Active Trial Case Notice */}
          {hasActiveTrialCase && (
            <div className="bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 rounded-2xl p-4 flex items-start gap-3">
              <Sparkles className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <div className="text-xs space-y-1">
                <strong className="text-emerald-900 dark:text-emerald-200 font-bold block">
                  Trial Case Ready to Sync
                </strong>
                <p className="text-emerald-800 dark:text-emerald-300">
                  Your trial dictation is safely preserved and will synchronize to your persistent individual census when you enter the dashboard.
                </p>
              </div>
            </div>
          )}

          {/* Read-only Profile Summary Card */}
          <div className="bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3.5">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 flex items-center justify-center font-bold text-sm">
                  <User className="w-5 h-5" />
                </div>
                <div>
                  <span className="text-[10px] font-mono uppercase text-slate-400 font-bold block">Doctor Name</span>
                  <strong className="text-sm font-bold text-slate-900 dark:text-white block">
                    {savedData.name || "Doctor"}
                  </strong>
                </div>
              </div>
              <span className="text-xs font-mono font-bold px-2.5 py-1 bg-indigo-50 dark:bg-indigo-950 text-indigo-600 dark:text-indigo-300 rounded-lg border border-indigo-200 dark:border-indigo-800">
                {savedData.role}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="space-y-1 p-2.5 bg-white dark:bg-slate-900 rounded-xl border border-slate-100 dark:border-slate-800/80">
                <span className="text-[10px] font-mono uppercase text-slate-400 font-bold flex items-center gap-1">
                  <Building2 className="w-3 h-3 text-blue-500" /> Hospital / Workplace
                </span>
                <p className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                  {savedData.hospital || "Not Specified"}
                </p>
                {formatHospitalLocation({ place: profile?.place || "", district: profile?.district || "", state: profile?.state || "" }) && (
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                    {formatHospitalLocation({ place: profile?.place || "", district: profile?.district || "", state: profile?.state || "" })}
                  </p>
                )}
              </div>

              <div className="space-y-1 p-2.5 bg-white dark:bg-slate-900 rounded-xl border border-slate-100 dark:border-slate-800/80">
                <span className="text-[10px] font-mono uppercase text-slate-400 font-bold flex items-center gap-1">
                  <Shield className="w-3 h-3 text-purple-500" /> Department
                </span>
                <p className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                  {savedData.department || "Emergency Medicine"}
                </p>
              </div>

              <div className="space-y-1 p-2.5 bg-white dark:bg-slate-900 rounded-xl border border-slate-100 dark:border-slate-800/80 sm:col-span-2 flex items-center justify-between">
                <div>
                  <span className="text-[10px] font-mono uppercase text-slate-400 font-bold flex items-center gap-1">
                    <Bed className="w-3 h-3 text-amber-500" /> Physical Bed Capacity
                  </span>
                  <p className="font-semibold text-slate-800 dark:text-slate-200">
                    {savedData.bedCapacity ? `${savedData.bedCapacity} Emergency Beds` : "Not Specified (Optional)"}
                  </p>
                </div>
                {savedData.bedCapacity ? (
                  <span className="text-[10px] font-mono text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/60 px-2 py-0.5 rounded-md border border-emerald-200 dark:border-emerald-800">
                    Ready for Bedside MATE
                  </span>
                ) : (
                  <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded-md">
                    Optional
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Trial Save Failure Error (Separate from Profile Save Success) */}
          {trialSaveError && (
            <div className="p-3.5 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 rounded-xl text-xs text-red-600 dark:text-red-400 font-medium flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-500" />
              <div className="flex-1">
                <strong className="font-bold block">Case Synchronization Error</strong>
                <span>{trialSaveError}</span>
              </div>
            </div>
          )}

          <CreditsPlanCard profile={profile} coveredByTeam={coveredByTeam} teamName={teamName} />

          {/* CTAs: Primary "Edit Profile", Secondary "Continue to Dashboard" */}
          <div className="space-y-2.5 pt-1">
            <button
              type="button"
              disabled={isContinuing}
              onClick={handleStartEdit}
              className="w-full min-h-[46px] py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl transition-all shadow-md active:scale-98 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <Edit3 className="w-4 h-4" />
              <span>Edit Profile</span>
            </button>

            <button
              type="button"
              disabled={isContinuing}
              onClick={handleContinueToDashboard}
              className="w-full min-h-[44px] py-2.5 px-4 bg-slate-900 hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700 text-white text-xs font-bold rounded-xl transition-all shadow-sm active:scale-98 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {isContinuing ? (
                <>
                  <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  <span>Saving Trial Case...</span>
                </>
              ) : (
                <>
                  <span>Continue to Dashboard</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </div>

          {/* ErMate Teams: create or join (shown right after the profile is saved) */}
          {FEATURES.teamsLaunch && (
          <div data-testid="onboarding-team-card" className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-3">
            <div className="text-center space-y-1">
              <h3 className="text-sm font-black text-slate-900 dark:text-white">Work as a team</h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Share your rota, hand over between shifts and see who is on duty at {savedData.hospital || "your hospital"}.
              </p>
            </div>
            <HospitalTeamFinder role={savedData.role} onResult={setHospitalHasTeam} hospitalKey={String(savedData.hospital || "")} />
            {!hospitalHasTeam && (
            <div className="rounded-2xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 p-3.5 space-y-1.5">
              <strong className="text-xs text-emerald-900 dark:text-emerald-200 block">Create your team</strong>
              <p className="text-[11px] text-emerald-800 dark:text-emerald-300">You become Department Lead (HOD) and invite colleagues by link.</p>
              <button
                type="button"
                data-testid="onboarding-create-team"
                onClick={() => { setTeamHospitalName(savedData.hospital || ""); setStep("team_create"); }}
                className="w-full min-h-[44px] bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl cursor-pointer flex items-center justify-center gap-2"
              >
                <Users className="w-4 h-4" />
                <span>Create team</span>
              </button>
            </div>
            )}
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-2">
              <strong className="text-xs text-slate-900 dark:text-white block">I have an invite link</strong>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Paste the link your Department Lead sent. They approve you.</p>
              <input
                type="text"
                data-testid="onboarding-invite-input"
                value={joinLink}
                onChange={(e) => { setJoinLink(e.target.value); setJoinMsg(null); }}
                placeholder="Paste invite link"
                className="w-full bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-3 py-2 text-xs"
              />
              <button
                type="button"
                data-testid="onboarding-join-team"
                disabled={joining || joinLink.trim().length < 6}
                onClick={handleJoinWithLink}
                className="w-full min-h-[40px] border border-indigo-500 text-indigo-600 dark:text-indigo-300 text-xs font-bold rounded-xl cursor-pointer disabled:opacity-50"
              >
                {joining ? "Sending request..." : "Request to join"}
              </button>
              {joinMsg && (
                <p className={`text-[11px] font-medium ${joinMsg.ok ? "text-emerald-700 dark:text-emerald-300" : "text-red-600 dark:text-red-400"}`}>{joinMsg.text}</p>
              )}
            </div>
            <p className="text-[10px] text-center text-slate-400">You can also do this later from More.</p>
          </div>
          )}
        </div>
      </div>
    );
  }

  // ==========================================
  // STATE: INCOMPLETE or EDITING (Form View)
  // ==========================================
  if (step === "profile" && (profileMode === "INCOMPLETE" || profileMode === "EDITING")) {
    const isEditing = profileMode === "EDITING";

    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col items-center justify-center p-4 sm:p-6 transition-colors duration-200">
        <div className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-8 shadow-xl space-y-6">
          {/* Header */}
          <div className="text-center space-y-2">
            <div className="flex justify-center mb-3">
              <ErMateLogo size="md" variant="full" />
            </div>
            <h1 className="text-xl sm:text-2xl font-black tracking-tight text-slate-900 dark:text-white">
              {isEditing ? "Edit Clinical Profile" : "Complete Your ErMate Profile"}
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
              {isEditing
                ? "Update your clinical identity, workplace details, or bed capacity."
                : "Your hospital lets colleagues find the same hospital and work as a team: shared rota, handover and cases."}
            </p>
          </div>

          {/* Existing doctors: teams are launching, hospital location is now needed */}
          {!isEditing && isClinicalProfileComplete(profile, erPhysicalBedCapacity) && !hasHospitalLocation(profile) && (
            <div data-testid="teams-launch-notice" className="bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800/60 rounded-2xl p-4 text-xs space-y-1">
              <strong className="text-amber-900 dark:text-amber-200 block">ErMate Teams are launching</strong>
              <p className="text-amber-800 dark:text-amber-300">
                Add your hospital's place, district and state so your colleagues can find you and share the rota. Your cases are safe and unchanged.
              </p>
            </div>
          )}

          {/* Active Trial Case Notice (if in incomplete mode) */}
          {hasActiveTrialCase && !isEditing && (
            <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-2xl p-4 flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="text-xs space-y-1">
                <strong className="text-amber-900 dark:text-amber-200 font-bold block">
                  Active Clinical Draft Preserved
                </strong>
                <p className="text-amber-800 dark:text-amber-300">
                  Your current trial dictation will remain safely in memory and can be permanently saved once your profile is completed.
                </p>
              </div>
            </div>
          )}

          {/* Actionable Error Banner (SAVE FAILED state) */}
          {errorMsg && (
            <div className="p-3.5 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 rounded-xl text-xs text-red-600 dark:text-red-400 font-medium flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-500" />
              <div>
                <strong className="font-bold block">Save Error</strong>
                <span>{errorMsg}</span>
              </div>
            </div>
          )}

          {/* Profile Form */}
          <form onSubmit={handleProfileSubmit} className="space-y-4">
            {/* 1. Doctor Name */}
            <div className="space-y-1.5">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 uppercase font-mono flex items-center gap-1.5">
                <User className="w-3.5 h-3.5 text-indigo-500" />
                <span>Doctor Name *</span>
              </label>
              <input
                type="text"
                disabled={saving}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Dr. Sarah Rao"
                className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-2.5 text-xs font-bold text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-indigo-500/30 disabled:opacity-60"
                required
              />
            </div>

            {/* 2. Professional Role */}
            <div className="space-y-1.5">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 uppercase font-mono flex items-center gap-1.5">
                <Stethoscope className="w-3.5 h-3.5 text-emerald-500" />
                <span>Professional Role *</span>
              </label>
              <select
                disabled={saving}
                value={role}
                onChange={(e) => setRole(e.target.value)}
                className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-2.5 text-xs font-bold text-slate-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-indigo-500/30 disabled:opacity-60"
                required
              >
                {ROLE_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
              <span className="text-[10px] text-slate-500 dark:text-slate-400 block font-mono">
                Informational clinical credential.
              </span>
            </div>

            {/* 3. Hospital / Workplace Name */}
            <div className="space-y-1.5">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 uppercase font-mono flex items-center gap-1.5">
                <Building2 className="w-3.5 h-3.5 text-blue-500" />
                <span>Hospital / Workplace Name *</span>
              </label>
              <div className="relative">
                <input
                  type="text"
                  disabled={saving}
                  value={hospital}
                  onChange={(e) => { setHospital(e.target.value); setShowHospitalSuggestions(true); }}
                  onBlur={() => setTimeout(() => setShowHospitalSuggestions(false), 200)}
                  placeholder="Start typing — pick your hospital if it is listed"
                  autoComplete="off"
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-2.5 text-xs font-bold text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-indigo-500/30 disabled:opacity-60"
                  required
                />
                {showHospitalSuggestions && hospitalSuggestions.length > 0 && (
                  <div className="absolute z-20 left-0 right-0 mt-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-lg max-h-60 overflow-y-auto">
                    {hospitalSuggestions.map((h) => (
                      <button
                        key={h.id}
                        type="button"
                        onMouseDown={(e) => { e.preventDefault(); handlePickHospital(h); }}
                        className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 border-b last:border-b-0 border-slate-100 dark:border-slate-800"
                      >
                        <span className="block text-xs font-bold text-slate-900 dark:text-white">{h.name}</span>
                        <span className="block text-[10px] text-slate-500 dark:text-slate-400">{formatHospitalLocation(h)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  disabled={saving}
                  value={hospitalPlace}
                  onChange={(e) => setHospitalPlace(e.target.value)}
                  placeholder="Place / town *"
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-2.5 text-xs font-bold text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-indigo-500/30 disabled:opacity-60"
                  required
                />
                <input
                  type="text"
                  disabled={saving}
                  value={hospitalDistrict}
                  onChange={(e) => setHospitalDistrict(e.target.value)}
                  placeholder="District *"
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-2.5 text-xs font-bold text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-indigo-500/30 disabled:opacity-60"
                  required
                />
                <select
                  disabled={saving}
                  value={hospitalState}
                  onChange={(e) => setHospitalState(e.target.value)}
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-2.5 text-xs font-bold text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-indigo-500/30 disabled:opacity-60"
                  required
                >
                  <option value="">State *</option>
                  {INDIAN_STATES_AND_UTS.map((st) => (
                    <option key={st} value={st}>{st}</option>
                  ))}
                </select>
              </div>
              <span className="text-[10px] text-slate-500 dark:text-slate-400 block font-mono">
                Hospital name and location are added to the ErMate hospital directory. Your name is never shown in it.
              </span>
            </div>

            {/* 4. Department */}
            <div className="space-y-1.5">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 uppercase font-mono flex items-center gap-1.5">
                <Shield className="w-3.5 h-3.5 text-purple-500" />
                <span>Department *</span>
              </label>
              <input
                type="text"
                disabled={saving}
                list="dept-options"
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                placeholder="e.g. Emergency & Trauma Medicine"
                className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-2.5 text-xs font-bold text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-indigo-500/30 disabled:opacity-60"
                required
              />
              <datalist id="dept-options">
                {DEPARTMENT_OPTIONS.map((dept) => (
                  <option key={dept} value={dept} />
                ))}
              </datalist>
            </div>
            {/* 4b. Work area — which ErMate panel opens after login */}
            <fieldset className="space-y-1.5" disabled={saving}>
              <legend className="text-[11px] font-bold text-slate-700 dark:text-slate-300 uppercase font-mono flex items-center gap-1.5">
                <Stethoscope className="w-3.5 h-3.5 text-purple-500" />
                <span>Where do you work? *</span>
              </legend>
              <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Work area">
                {([
                  { id: "ER", label: "Emergency", sub: "ER" },
                  { id: "ICU", label: "ICU", sub: "Critical care" },
                  { id: "OPD", label: "OPD", sub: "Coming soon" },
                ] as { id: WorkArea; label: string; sub: string }[]).map((opt) => {
                  const selected = workArea === opt.id;
                  const soon = opt.id === "OPD";
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={soon}
                      onClick={() => setWorkArea(opt.id)}
                      className={`min-h-[52px] rounded-xl border px-2 py-2 text-left transition-all ${
                        selected
                          ? "border-purple-500 bg-purple-50 dark:bg-purple-950/40 ring-2 ring-purple-500/30"
                          : "border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950"
                      } ${soon ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
                    >
                      <span className="block text-xs font-bold text-slate-900 dark:text-white">{opt.label}</span>
                      <span className="block text-[10px] text-slate-500 dark:text-slate-400">{opt.sub}</span>
                    </button>
                  );
                })}
              </div>
              <span className="text-[10px] text-slate-500 dark:text-slate-400 block font-mono">
                ErMate opens this section after you sign in. You can switch any time from the ER · ICU · OPD switch on Home.
              </span>
            </fieldset>

            {/* 5. ER Physical Bed Capacity (Optional) */}
            <div className="space-y-1.5">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 uppercase font-mono flex items-center gap-1.5">
                <Bed className="w-3.5 h-3.5 text-amber-500" />
                <span>ER Physical Bed Capacity (Optional)</span>
              </label>
              <input
                type="number"
                disabled={saving}
                min={1}
                max={1000}
                step="1"
                value={bedCapacity}
                onChange={(e) => {
                  const val = e.target.value;
                  setBedCapacity(val === '' ? ('' as any) : Number(val));
                }}
                placeholder="e.g. 30 (Optional, 1..1000)"
                className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-2.5 text-xs font-bold text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-indigo-500/30 disabled:opacity-60"
              />
              <span className="text-[10px] text-slate-500 dark:text-slate-400 block font-mono">
                Optional: Total physical emergency beds (1..1000) for MATE bedside referencing.
              </span>
            </div>

            {/* CTA Buttons */}
            <div className="pt-3 space-y-2.5">
              {isEditing ? (
                <>
                  <button
                    type="submit"
                    disabled={saving}
                    className="w-full min-h-[46px] py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl transition-all shadow-md active:scale-98 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    {saving ? (
                      <>
                        <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                        <span>Saving...</span>
                      </>
                    ) : (
                      <>
                        <Save className="w-4 h-4" />
                        <span>Save Changes</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleCancelEdit}
                    className="w-full min-h-[40px] py-2 px-4 border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 text-xs font-bold rounded-xl transition-all cursor-pointer text-center disabled:opacity-50"
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="submit"
                    disabled={saving}
                    className="w-full min-h-[46px] py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl transition-all shadow-md active:scale-98 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    {saving ? (
                      <>
                        <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                        <span>Saving...</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Complete Profile & Save</span>
                      </>
                    )}
                  </button>
                </>
              )}
            </div>
          </form>
        </div>
      </div>
    );
  }

  // ==========================================
  // STATE: Optional Create Team Workspace Form
  // ==========================================
  if (step === "team_create") {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-4 sm:p-6 transition-colors duration-200">
        <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-8 shadow-xl space-y-5">
          <div className="text-center space-y-2">
            <div className="w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center mx-auto">
              <Building2 className="w-6 h-6" />
            </div>
            <h2 className="text-xl font-black text-slate-900 dark:text-white">
              Create Team Workspace
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              You will become the first Team Admin for this workspace while preserving your professional clinical designation.
            </p>
          </div>

          {teamError && (
            <div className="p-3 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 rounded-xl text-xs text-red-600 dark:text-red-400 font-medium">
              ⚠️ {teamError}
            </div>
          )}

          <form onSubmit={handleCreateTeamSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 uppercase font-mono">
                Team Name *
              </label>
              <input
                type="text"
                value={teamCustomName}
                onChange={(e) => setTeamCustomName(e.target.value)}
                placeholder="e.g. City ER Team"
                className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-2.5 text-xs font-bold text-slate-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-indigo-500/30"
                required
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 uppercase font-mono">
                Hospital or Workplace Name *
              </label>
              <input
                type="text"
                value={teamHospitalName}
                onChange={(e) => setTeamHospitalName(e.target.value)}
                placeholder="e.g. City General Hospital"
                className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-2.5 text-xs font-bold text-slate-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-indigo-500/30"
                required
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 uppercase font-mono">
                Department
              </label>
              <input
                type="text"
                value={teamDepartment}
                onChange={(e) => setTeamDepartment(e.target.value)}
                placeholder="e.g. Emergency & Trauma Medicine"
                className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-2.5 text-xs font-bold text-slate-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-indigo-500/30"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 uppercase font-mono">
                ER Physical Bed Capacity (1–1000) *
              </label>
              <input
                type="number"
                min={1}
                max={1000}
                step="1"
                value={teamBedCapacity}
                onChange={(e) => {
                  const val = e.target.value;
                  setTeamBedCapacity(val === '' ? ('' as any) : Number(val));
                }}
                className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-2.5 text-xs font-bold text-slate-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-indigo-500/30"
                required
              />
            </div>

            <div className="pt-2 space-y-2">
              <button
                type="submit"
                disabled={creatingTeam}
                className="w-full min-h-[46px] py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl transition-all shadow-md active:scale-98 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {creatingTeam ? (
                  <>
                    <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    <span>Creating Workspace...</span>
                  </>
                ) : (
                  <>
                    <Building2 className="w-4 h-4" />
                    <span>Create Hospital Workspace</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => setStep("profile")}
                className="w-full min-h-[40px] py-2 px-4 border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 text-xs font-bold rounded-xl transition-all cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  // ==========================================
  // STATE: Share Team Invite Link
  // ==========================================
  if (step === "invite_share") {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-4 sm:p-6 transition-colors duration-200">
        <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-8 shadow-xl text-center space-y-5">
          <div className="w-14 h-14 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto shadow-xs">
            <CheckCircle2 className="w-8 h-8" />
          </div>

          <div className="space-y-2">
            <h2 className="text-xl font-black text-slate-900 dark:text-white">
              Your Emergency Department Workspace is ready!
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400">
              Invite your team members to join {teamHospitalName}. They will immediately share census, handovers, and rota.
            </p>
          </div>

          {inviteLink ? (
            <div className="space-y-3 p-4 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-2xl text-left">
              <label className="text-[10px] font-mono uppercase text-slate-400 block font-bold">
                Canonical Team Invitation Link
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={inviteLink}
                  className="flex-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-3 py-1.5 text-[11px] font-mono text-slate-800 dark:text-slate-200 select-all"
                />
                <button
                  type="button"
                  onClick={handleCopyInvite}
                  className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-lg flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  {copiedInvite ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedInvite ? "Copied" : "Copy"}</span>
                </button>
              </div>
            </div>
          ) : (
            <p className="text-xs text-slate-500">
              You can generate invitation links anytime from More → Team Roster.
            </p>
          )}

          <div className="space-y-2.5 pt-2">
            {inviteLink && (
              <button
                type="button"
                onClick={handleShareInvite}
                className="w-full min-h-[46px] py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl transition-all shadow-md active:scale-98 flex items-center justify-center gap-2 cursor-pointer"
              >
                <Share2 className="w-4 h-4" />
                <span>Share Invitation Link</span>
              </button>
            )}

            {onOpenTeam && (
              <button
                type="button"
                data-testid="onboarding-open-rota"
                onClick={onOpenTeam}
                className="w-full min-h-[46px] py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl transition-all shadow-md cursor-pointer flex items-center justify-center gap-2"
              >
                <Users className="w-4 h-4" />
                <span>Set up your rota</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleContinueToDashboard}
              className="w-full min-h-[40px] py-2 px-4 border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-bold rounded-xl transition-all cursor-pointer"
            >
              Go to Dashboard
            </button>
          </div>
        </div>
      </div>
    );
  }

  return null;
}