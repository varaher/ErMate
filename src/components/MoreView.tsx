import { BetaBadge } from "./TeamsBeta";
import CreditsPlanCard from "./CreditsPlanCard";
import LegalLinks from "./LegalLinks";
import DeleteAccountCard from "./DeleteAccountCard";
import React, { useState, useEffect } from "react";
import { 
  Building2, FileWarning, BookOpen, Users, 
  TrendingUp, ShieldAlert, Sparkles, ChevronRight, ShieldCheck, 
  User, Award, Wrench, MoreHorizontal, Lock, Bell, Shield,
  LogOut, Moon, Sun, Clock, RefreshCcw, Laptop, HelpCircle,
  Compass, Info, Trash2, Cpu, CheckCircle2, AlertTriangle, X,
  Save, Eye, Check, ExternalLink, Activity, Presentation, Download, CreditCard
} from "lucide-react";
import { UserProfile, ClinicalCase, TeamMember, isActiveMembershipStatus, isPendingApprovalStatus } from "../types";
import { NormalizedRole, getRoleDisplayLabel } from "../utils/roleUtils";
import { ConfirmModal } from "./shared/ConfirmModal";
import MortalityAuditModal from "./MortalityAuditModal";
import { SelfLearningRulesPanel } from "./SelfLearningRulesPanel";
import RoleChangeSection from "./RoleChangeSection";
import { ErMateLogo } from "./shared/ErMateLogo";
import { resetTours } from "../lib/coachTours";
import { APP_VERSION } from "../changelog";
import { HardRefreshTile } from "./shared/HardRefreshTile";
import PitchDeckModal from "./shared/PitchDeckModal";
import { FEATURES } from "../config/features";

interface MoreViewProps {
  profile: UserProfile | null;
  normalizedRole: NormalizedRole;
  onNavigateToTab: (tabId: string) => void;
  isDarkMode?: boolean;
  onOpenUpdatesModal: () => void;
  teamMembers?: TeamMember[];
  erPhysicalBedCapacity?: number | null;
  onUpdateBedCapacity?: (newCapacity: number) => Promise<void> | void;
  onSaveProfile?: (updatedProfile: UserProfile, explicitCapacity?: number | null) => Promise<void>;
  onOpenProfile?: () => void;
  onSignOut?: () => void;
  onDeleteAllCases?: () => void;
  cases?: ClinicalCase[];
  hospitalSubscription?: { active: boolean; subscriptionTier: string } | null;
  handovers?: any[];
  /** Called with the fresh credit fields after a payment is confirmed. */
  onProfileRefreshed?: (fields: { aiCredits?: number; subscriptionTier?: string; tierExpiresAt?: string }) => void;
}

type MoreSection = "home" | "account" | "plan" | "hospital" | "team" | "tools" | "app";

const MORE_NAV: Array<{ id: Exclude<MoreSection, "home">; label: string; sub: string; icon: any; tint: string }> = [
  { id: "account", label: "My Account", sub: "Profile, role, security, privacy", icon: User, tint: "bg-purple-100 text-purple-700 dark:bg-purple-950/50 dark:text-purple-300" },
  { id: "plan", label: "Plan & Credits", sub: "AI credits and recharge", icon: CreditCard, tint: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300" },
  { id: "hospital", label: "Hospital & ER Setup", sub: "Facility, beds, theme", icon: Building2, tint: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300" },
  { id: "team", label: "Team", sub: "Roster and workspace", icon: Users, tint: "bg-purple-100 text-purple-700 dark:bg-purple-950/50 dark:text-purple-300" },
  { id: "tools", label: "Clinical Tools", sub: "Learn, log book, analytics, audits", icon: Wrench, tint: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300" },
  { id: "app", label: "App & Help", sub: "Display, what's new, support", icon: HelpCircle, tint: "bg-purple-100 text-purple-700 dark:bg-purple-950/50 dark:text-purple-300" },
];

export default function MoreView({
  profile,
  normalizedRole,
  onNavigateToTab,
  isDarkMode = false,
  onOpenUpdatesModal,
  teamMembers = [],
  erPhysicalBedCapacity = 30,
  onUpdateBedCapacity,
  onSaveProfile,
  onOpenProfile,
  onSignOut,
  onDeleteAllCases,
  cases = [],
  hospitalSubscription = null,
  handovers = [],
  onProfileRefreshed,
}: MoreViewProps) {
  const isAdminUser = profile?.email?.toLowerCase().trim() === "varahgrp@gmail.com";
  const isHOD = normalizedRole === "hod" || isAdminUser;
  const isConsultant = normalizedRole === "consultant";
  const displayedRoleLabel = getRoleDisplayLabel(normalizedRole, profile?.role);

  // Derive canonical team membership status
  const currentEmail = (profile?.email || "").toLowerCase().trim();
  const myMembership = teamMembers.find(
    (m) => m.email.toLowerCase().trim() === currentEmail
  );

  // Canonical verified HOD authority (strictly matches Firestore security rules)
  const isCanonicalVerifiedHod = Boolean(
    myMembership &&
    isActiveMembershipStatus(myMembership.status) &&
    myMembership.membershipVerified === true &&
    ["hod", "hod / department lead", "hod / shift lead"].includes(
      String(myMembership.role || "").trim().toLowerCase()
    ) &&
    (Boolean(myMembership.hospitalId) || Boolean(myMembership.hospital))
  );

  // The Facility editor is writable ONLY when verified canonical authority is present.
  // TEAM-A10 (15 Dec 2026, Batch 3): same people the server allows — HOD, Team Admin or Rota Manager.
  const isCanonicalTeamEditor = Boolean(
    myMembership &&
    isActiveMembershipStatus(myMembership.status) &&
    myMembership.membershipVerified === true &&
    (myMembership.isTeamAdmin === true || myMembership.teamRole === "admin" ||
      (myMembership as any).isRotaManager === true || (myMembership as any).rotaManager === true)
  );
  const canEditFacility = isAdminUser || isCanonicalVerifiedHod || isCanonicalTeamEditor;

  const isMembershipActive = Boolean(
    isAdminUser || (
      myMembership &&
      isActiveMembershipStatus(myMembership.status) &&
      myMembership.membershipVerified === true
    )
  );

  const isMembershipPending = myMembership
    ? isPendingApprovalStatus(myMembership.status)
    : false;

  const activeHospitalName = (
    myMembership?.hospitalName ||
    myMembership?.hospital ||
    profile?.hospitalLabel ||
    profile?.workplaceName ||
    profile?.hospital ||
    "Emergency Department"
  ).trim();

  // Modal controls
  const [activeModal, setActiveModal] = useState<
    "profile" | "role" | "security" | "notifications" | "privacy" | "mortality" | "self-learning" | "support" | "about" | "tour" | "pitch-deck" | null
  >(null);

  // Facility Setup Local State
  // Section navigation: phone shows a landing list ("home") then one section at a time;
  // desktop shows a left sidebar and defaults to "account". Hidden sections stay mounted (display:none),
  // so no state or behaviour inside a section changes.
  const [moreSection, setMoreSection] = useState<MoreSection>("home");
  const secClass = (id: Exclude<MoreSection, "home">) =>
    moreSection === id ? "" : moreSection === "home" && id === "account" ? "hidden md:block" : "hidden";
  const openMoreSection = (id: MoreSection) => {
    setMoreSection(id);
    try { window.scrollTo({ top: 0 }); } catch { /* ignore */ }
  };
  const [facilityHospitalName, setFacilityHospitalName] = useState<string>(activeHospitalName);
  const [facilityDepartment, setFacilityDepartment] = useState<string>("Emergency & Trauma Medicine");
  const [facilitySpecialty, setFacilitySpecialty] = useState<string>("Emergency Medicine");
  const [facilityBedCapacity, setFacilityBedCapacity] = useState<number>(
    typeof erPhysicalBedCapacity === "number" && erPhysicalBedCapacity > 0 ? erPhysicalBedCapacity : 30
  );
  const [facilityTeamCore, setFacilityTeamCore] = useState<string>("EM Trauma Core");
  const [facilityThemeAccent, setFacilityThemeAccent] = useState<"emerald" | "blue" | "indigo" | "violet">("indigo");
  const [savingFacility, setSavingFacility] = useState<boolean>(false);
  const [facilitySavedNotice, setFacilitySavedNotice] = useState<string | null>(null);

  useEffect(() => {
    if (typeof erPhysicalBedCapacity === "number" && erPhysicalBedCapacity > 0) {
      setFacilityBedCapacity(erPhysicalBedCapacity);
    }
  }, [erPhysicalBedCapacity]);

  // Profile Edit Local State
  const [editName, setEditName] = useState<string>(profile?.name || "");
  const [editRole, setEditRole] = useState<string>(profile?.displayRole || profile?.role || "EM Resident");
  const [editHospital, setEditHospital] = useState<string>(profile?.workplaceName || profile?.hospitalLabel || profile?.hospital || "");
  const [editDepartment, setEditDepartment] = useState<string>(profile?.department || "Emergency & Trauma Medicine");
  const [editBedCapacity, setEditBedCapacity] = useState<number>(
    typeof erPhysicalBedCapacity === "number" && erPhysicalBedCapacity > 0
      ? erPhysicalBedCapacity
      : typeof (profile as any)?.erPhysicalBedCapacity === "number" && (profile as any).erPhysicalBedCapacity > 0
      ? (profile as any).erPhysicalBedCapacity
      : 30
  );
  const [editQualifications, setEditQualifications] = useState<string>(profile?.qualifications || "MBBS, MD Emergency Medicine");
  const [editRegNo, setEditRegNo] = useState<string>(profile?.regNo || "");
  const [editPhone, setEditPhone] = useState<string>(profile?.phone || "");
  const [profileSavedNotice, setProfileSavedNotice] = useState<boolean>(false);
  const [profileSaving, setProfileSaving] = useState<boolean>(false);
  const [profileSaveError, setProfileSaveError] = useState<string | null>(null);

  // Delete All Cases Safeguards
  const [showDeleteModal, setShowDeleteModal] = useState<boolean>(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState<string>("");

  // Display Mode Local State
  const [displayMode, setDisplayMode] = useState<"auto" | "light" | "dark">(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("ermate_display_mode");
      if (saved === "light" || saved === "dark" || saved === "auto") return saved;
    }
    return isDarkMode ? "dark" : "auto";
  });

  const handleDisplayModeChange = (mode: "auto" | "light" | "dark") => {
    setDisplayMode(mode);
    if (typeof window !== "undefined") {
      localStorage.setItem("ermate_display_mode", mode);
    }
  };

  const handleSaveFacilitySettings = async () => {
    if (!canEditFacility) {
      setFacilitySavedNotice("Your verified hospital membership could not be confirmed. Facility settings were not changed.");
      return;
    }
    setSavingFacility(true);
    setFacilitySavedNotice(null);
    try {
      const validCapacity = Math.max(1, Math.floor(facilityBedCapacity));
      if (onUpdateBedCapacity) {
        await onUpdateBedCapacity(validCapacity);
      }
      if (onSaveProfile && profile) {
        onSaveProfile({
          ...profile,
          hospital: profile.hospital,
          hospitalLabel: facilityHospitalName,
          workplaceName: facilityHospitalName,
          department: facilityDepartment,
        });
      }
      setFacilitySavedNotice(`Facility configuration saved. ER physical capacity set to ${validCapacity} beds.`);
      setTimeout(() => setFacilitySavedNotice(null), 4000);
    } catch (err: any) {
      setFacilitySavedNotice(err?.message || "Failed to save facility settings.");
    } finally {
      setSavingFacility(false);
    }
  };

  const handleSaveProfileDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile || !onSaveProfile) return;
    setProfileSaving(true);
    setProfileSaveError(null);
    try {
      // In a team the field shows the team's capacity (read-only); the app keeps the team value anyway.
      const rawCapacity = Number(isMembershipActive && !isAdminUser ? (erPhysicalBedCapacity || 30) : editBedCapacity);
      if (isNaN(rawCapacity) || !Number.isInteger(rawCapacity) || rawCapacity < 1 || rawCapacity > 1000) {
        setProfileSaveError("ER physical bed capacity must be a whole number between 1 and 1000.");
        setProfileSaving(false);
        return;
      }
      const parsedCapacity = rawCapacity;
      await onSaveProfile({
        ...profile,
        name: editName.trim() || profile.name,
        role: profile.role,
        displayRole: editRole.trim() || profile.displayRole || profile.role,
        hospital: profile.hospital,
        workplaceName: editHospital.trim() || profile.workplaceName || "",
        hospitalLabel: editHospital.trim() || profile.hospitalLabel || "",
        department: editDepartment.trim() || profile.department,
        erPhysicalBedCapacity: parsedCapacity,
        qualifications: editQualifications.trim() || profile.qualifications,
        regNo: editRegNo.trim() || profile.regNo,
        phone: editPhone.trim() || profile.phone,
      }, parsedCapacity);
      setProfileSavedNotice(true);
      setTimeout(() => {
        setProfileSavedNotice(false);
        setActiveModal(null);
      }, 1500);
    } catch (err: any) {
      console.error("Failed to save profile details:", err);
      setProfileSaveError(err?.message || "Failed to save profile changes.");
    } finally {
      setProfileSaving(false);
    }
  };

  const handleDeleteAllCasesSecure = () => {
    if (deleteConfirmText.trim().toUpperCase() !== "DELETE ALL") {
      return;
    }
    if (onDeleteAllCases) {
      onDeleteAllCases();
    }
    setShowDeleteModal(false);
    setDeleteConfirmText("");
    setActiveModal(null);
  };

  return (
    <div className="space-y-6 max-w-5xl mx-auto animate-fade-in pb-16 font-sans" id="more-utilities-hub">
      {/* Header (phone: only on the landing list) */}
      <div className={`border-b border-slate-200 dark:border-slate-800 pb-5 ${moreSection === "home" ? "" : "hidden md:block"}`}>
        <div className="flex items-center gap-2.5 mb-1.5">
          <div className="p-2 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 rounded-xl">
            <MoreHorizontal className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl md:text-2xl font-bold font-display text-slate-900 dark:text-white">
              More
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Account, plan, hospital setup, team and tools.
            </p>
          </div>
        </div>
      </div>

      {/* Phone: back to the landing list */}
      {moreSection !== "home" && (
        <button
          type="button"
          onClick={() => openMoreSection("home")}
          data-testid="more-back"
          className="md:hidden -mt-2 flex items-center gap-1 text-sm font-semibold text-purple-700 dark:text-purple-300 cursor-pointer"
        >
          <ChevronRight className="w-4 h-4 rotate-180" /> More
        </button>
      )}

      <div className="md:flex md:gap-6 md:items-start space-y-6 md:space-y-0">
        {/* Desktop: left sidebar */}
        <nav
          aria-label="More sections"
          data-testid="more-side-nav"
          className="hidden md:flex md:flex-col gap-1 w-60 shrink-0 sticky top-[calc(var(--ermate-header-height,50px)+8px)] bg-white/80 dark:bg-slate-900/70 backdrop-blur-md border border-slate-200 dark:border-slate-800 rounded-2xl p-2.5"
        >
          {MORE_NAV.map((item) => {
            const Icon = item.icon;
            const active = (moreSection === "home" ? "account" : moreSection) === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => openMoreSection(item.id)}
                data-testid={`more-nav-${item.id}`}
                aria-current={active ? "page" : undefined}
                className={`w-full rounded-xl px-2.5 py-2 flex items-center gap-3 text-left transition-colors cursor-pointer ${
                  active ? "bg-purple-100 dark:bg-purple-950/50 text-purple-700 dark:text-purple-300" : "text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                }`}
              >
                <span className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${active ? "bg-purple-600 text-white" : "bg-slate-100 dark:bg-slate-800"}`}>
                  <Icon className="w-4 h-4" />
                </span>
                <span className="text-sm font-semibold">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="flex-1 min-w-0 space-y-6">
          {/* Phone: landing list */}
          {moreSection === "home" && (
            <div className="md:hidden bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-100 dark:divide-slate-800" data-testid="more-landing">
              {MORE_NAV.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => openMoreSection(item.id)}
                    data-testid={`more-landing-${item.id}`}
                    className="w-full flex items-center gap-3 px-3.5 py-3 text-left cursor-pointer active:bg-slate-50 dark:active:bg-slate-800"
                  >
                    <span className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${item.tint}`}>
                      <Icon className="w-4 h-4" />
                    </span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-[15px] font-semibold text-slate-900 dark:text-white">{item.label}{item.id === "team" && <BetaBadge className="ml-1.5" />}</span>
                      <span className="block text-xs text-slate-500 dark:text-slate-400">{item.sub}</span>
                    </span>
                    <ChevronRight className="w-4 h-4 text-slate-300" />
                  </button>
                );
              })}
            </div>
          )}

      {/* COMPACT ACCOUNT SUMMARY CARD */}
      <div className={`bg-gradient-to-r from-slate-900 via-slate-850 to-slate-900 text-white rounded-3xl p-5 md:p-6 shadow-xl border border-slate-800 relative overflow-hidden ${secClass("account")}`}>
        <div className="absolute top-0 right-0 w-64 h-64 bg-indigo-500/10 rounded-full blur-3xl pointer-events-none" />
        
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 relative z-10">
          <div className="flex items-center gap-3.5">
            <div className="w-13 h-13 rounded-2xl bg-gradient-to-tr from-emerald-500 to-indigo-600 text-white flex items-center justify-center font-bold text-base font-mono shadow-md uppercase shrink-0">
              {profile?.name ? profile.name.slice(0, 2) : "DR"}
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-lg md:text-xl font-bold tracking-tight">
                  Dr. {profile?.name || "Emergency Clinician"}
                </h2>
                <span className="text-[10px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-bold px-2.5 py-0.5 rounded-full font-mono uppercase tracking-wide">
                  {displayedRoleLabel}
                </span>
              </div>
              <p className="text-xs text-slate-400 font-mono mt-0.5">
                {profile?.email || "doctor@ermate.in"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:self-center">
            <span className="text-[11px] bg-white/10 text-slate-200 border border-white/15 rounded-xl px-3 py-1 font-medium flex items-center gap-1.5">
              <Building2 className="w-3.5 h-3.5 text-indigo-400" />
              <span>{activeHospitalName}</span>
            </span>
            <span className={`text-[11px] rounded-xl px-3 py-1 font-bold font-mono border ${
              isMembershipActive 
                ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/30" 
                : isMembershipPending 
                  ? "bg-amber-500/20 text-amber-300 border-amber-500/30"
                  : "bg-blue-500/20 text-blue-300 border-blue-500/30"
            }`}>
              {isMembershipActive ? "Hospital Team Account" : isMembershipPending ? "Individual (Team Pending)" : "Individual Workspace"}
            </span>
          </div>
        </div>
      </div>

      <div className={secClass("plan")}>
      <CreditsPlanCard
        profile={profile}
        coveredByTeam={!isAdminUser && isMembershipActive && hospitalSubscription?.active === true}
        teamName={activeHospitalName}
        onProfileRefreshed={onProfileRefreshed}
      />
      </div>

      {/* SECTION A: MY ACCOUNT */}
      <section className={`space-y-3 ${secClass("account")}`}>
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2">
            <User className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            <h2 className="text-xs font-black uppercase font-mono tracking-wider text-slate-500 dark:text-slate-400">
              My Account
            </h2>
          </div>
          <span className="text-[10px] text-slate-400 font-mono">Personal Credentials & Security</span>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-100 dark:divide-slate-800 shadow-xs">
          {/* 1. Profile */}
          <div 
            onClick={() => {
              if (onOpenProfile) {
                onOpenProfile();
              } else {
                setActiveModal("profile");
              }
            }}
            className="p-4 flex items-center justify-between gap-3 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                <User className="w-4.5 h-4.5" />
              </div>
              <div className="text-left">
                <strong className="text-sm font-bold text-slate-900 dark:text-white block">Profile & Clinical Credentials</strong>
                <span className="text-xs text-slate-500 dark:text-slate-400 block mt-0.5">
                  Reg: <span className="font-mono text-slate-700 dark:text-slate-300 font-semibold">{profile?.regNo || "Verified"}</span> • Qualifications: <span className="text-slate-700 dark:text-slate-300">{profile?.qualifications || "MBBS, MD EM"}</span>
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (onOpenProfile) {
                  onOpenProfile();
                } else {
                  setActiveModal("profile");
                }
              }}
              className="flex items-center gap-1 text-xs text-indigo-600 dark:text-indigo-400 font-bold shrink-0 hover:underline cursor-pointer"
            >
              <span>Edit Profile</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          {/* 2. Role & Workplace */}
          <div 
            onClick={() => setActiveModal("role")}
            className="p-4 flex items-center justify-between gap-3 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                <Award className="w-4.5 h-4.5" />
              </div>
              <div className="text-left">
                <strong className="text-sm font-bold text-slate-900 dark:text-white block">Role & Workplace</strong>
                <span className="text-xs text-slate-500 dark:text-slate-400 block mt-0.5">
                  <span className="font-semibold text-slate-800 dark:text-slate-200">{displayedRoleLabel}</span> · {activeHospitalName}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400 font-bold shrink-0">
              <span>View</span>
              <ChevronRight className="w-4 h-4" />
            </div>
          </div>

          {/* 3. Security */}
          <div 
            onClick={() => setActiveModal("security")}
            className="p-4 flex items-center justify-between gap-3 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                <Lock className="w-4.5 h-4.5" />
              </div>
              <div className="text-left">
                <strong className="text-sm font-bold text-slate-900 dark:text-white block">Security & Access</strong>
                <span className="text-xs text-slate-500 dark:text-slate-400 block mt-0.5">
                  Protected by your ErMate sign-in
                </span>
              </div>
            </div>
            <div className="flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400 font-bold shrink-0">
              <span>Configure</span>
              <ChevronRight className="w-4 h-4" />
            </div>
          </div>

          {/* 4. Notifications */}
          <div 
            onClick={() => setActiveModal("notifications")}
            className="p-4 flex items-center justify-between gap-3 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                <Bell className="w-4.5 h-4.5" />
              </div>
              <div className="text-left">
                <strong className="text-sm font-bold text-slate-900 dark:text-white block">Notifications & Alerts</strong>
                <span className="text-xs text-slate-500 dark:text-slate-400 block mt-0.5">
                  ErMate does not send clinical alerts
                </span>
              </div>
            </div>
            <div className="flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400 font-bold shrink-0">
              <span>Manage</span>
              <ChevronRight className="w-4 h-4" />
            </div>
          </div>

          {/* 5. Privacy & Data */}
          <div 
            onClick={() => setActiveModal("privacy")}
            className="p-4 flex items-center justify-between gap-3 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-purple-50 dark:bg-purple-950/40 text-purple-600 dark:text-purple-400 flex items-center justify-center shrink-0">
                <ShieldCheck className="w-4.5 h-4.5" />
              </div>
              <div className="text-left">
                <strong className="text-sm font-bold text-slate-900 dark:text-white block">Privacy & Data Controls</strong>
                <span className="text-xs text-slate-500 dark:text-slate-400 block mt-0.5">
                  Your data and privacy • Delete account • Record management
                </span>
              </div>
            </div>
            <div className="flex items-center gap-1 text-xs text-purple-600 dark:text-purple-400 font-bold shrink-0">
              <span>Controls</span>
              <ChevronRight className="w-4 h-4" />
            </div>
          </div>
        </div>
      </section>

      {/* SECTION B: HOSPITAL & ER SETUP */}
      <section className={`space-y-3 ${secClass("hospital")}`}>
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2">
            <Building2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <h2 className="text-xs font-black uppercase font-mono tracking-wider text-slate-500 dark:text-slate-400">
              Hospital & ER Setup
            </h2>
          </div>
          <span className="text-[10px] text-slate-400 font-mono">
            {canEditFacility ? "Department Leadership Controls" : "Read-Only Department Identity"}
          </span>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4">
          {canEditFacility ? (
            <>
              <div className="border-b border-slate-100 dark:border-slate-800 pb-3">
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                  <span>Facility Configuration & Bed Allocation</span>
                  <span className="text-[10px] bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-800 px-2 py-0.5 rounded-full font-mono font-bold">
                    HOD / Admin
                  </span>
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Sets institutional branding and canonical ER bed capacity used by MATE bed resolver, census, and triage.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Hospital Name */}
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300 font-mono uppercase">
                    Hospital / Institution Name
                  </label>
                  <input
                    type="text"
                    value={facilityHospitalName}
                    onChange={(e) => setFacilityHospitalName(e.target.value)}
                    placeholder="e.g. City Emergency Care"
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2 text-xs font-bold text-slate-900 dark:text-white focus:outline-indigo-500"
                  />
                </div>

                {/* ER Department Name */}
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300 font-mono uppercase">
                    ER / Department Name
                  </label>
                  <input
                    type="text"
                    value={facilityDepartment}
                    onChange={(e) => setFacilityDepartment(e.target.value)}
                    placeholder="e.g. Emergency & Trauma Medicine"
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2 text-xs font-bold text-slate-900 dark:text-white focus:outline-indigo-500"
                  />
                </div>

                {/* Specialty */}
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300 font-mono uppercase">
                    Specialty
                  </label>
                  <input
                    type="text"
                    value={facilitySpecialty}
                    onChange={(e) => setFacilitySpecialty(e.target.value)}
                    placeholder="e.g. Emergency Medicine & Trauma Resuscitation"
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2 text-xs font-bold text-slate-900 dark:text-white focus:outline-indigo-500"
                  />
                </div>

                {/* ER Physical Bed Capacity */}
                <div className="space-y-1">
                  <div className="flex justify-between items-center">
                    <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300 font-mono uppercase">
                      ER Physical Bed Capacity
                    </label>
                    <span className="text-[10px] font-mono text-emerald-600 dark:text-emerald-400 font-bold">
                      Canonical MATE Bed Limit
                    </span>
                  </div>
                  <input
                    type="number"
                    min={1}
                    max={200}
                    value={facilityBedCapacity}
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10);
                      setFacilityBedCapacity(isNaN(val) ? 1 : Math.max(1, val));
                    }}
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2 text-xs font-mono font-bold text-slate-900 dark:text-white focus:outline-emerald-500"
                  />
                  <p className="text-[10px] text-slate-400 dark:text-slate-500 leading-tight">
                    Enter the number of physical ER bed locations. MATE uses this to validate bed numbers and A/B subdivisions.
                  </p>
                </div>

                {/* Team Core Identifier */}
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300 font-mono uppercase">
                    Team Core Identifier
                  </label>
                  <input
                    type="text"
                    value={facilityTeamCore}
                    onChange={(e) => setFacilityTeamCore(e.target.value)}
                    placeholder="e.g. EM Trauma Response Core"
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2 text-xs font-bold text-slate-900 dark:text-white focus:outline-indigo-500"
                  />
                </div>

                {/* Theme Accent */}
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300 font-mono uppercase">
                    Brand Theme Accent
                  </label>
                  <div className="grid grid-cols-4 gap-2 pt-0.5">
                    {(["indigo", "emerald", "blue", "violet"] as const).map((accent) => (
                      <button
                        key={accent}
                        type="button"
                        onClick={() => setFacilityThemeAccent(accent)}
                        className={`py-1.5 rounded-xl text-xs font-bold font-mono capitalize border transition-all cursor-pointer ${
                          facilityThemeAccent === accent
                            ? "bg-slate-900 text-white dark:bg-white dark:text-slate-950 border-slate-800 font-black shadow-xs"
                            : "bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800 hover:bg-slate-100"
                        }`}
                      >
                        {accent}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {facilitySavedNotice && (
                <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/80 rounded-xl text-xs font-bold text-emerald-700 dark:text-emerald-300 font-mono flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                  <span>{facilitySavedNotice}</span>
                </div>
              )}

              <div className="pt-2 flex justify-end">
                <button
                  type="button"
                  onClick={handleSaveFacilitySettings}
                  disabled={savingFacility}
                  className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold rounded-xl shadow-md transition-all flex items-center gap-2 cursor-pointer font-mono"
                >
                  <Save className="w-4 h-4" />
                  <span>{savingFacility ? "Saving..." : "Save Facility & Bed Capacity"}</span>
                </button>
              </div>
            </>
          ) : (
            /* Read-Only View for Non-HOD Clinicians */
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    {activeHospitalName}
                  </h3>
                  <p className="text-xs text-slate-500 font-mono mt-0.5">
                    Emergency Medicine & Trauma Resuscitation Core
                  </p>
                </div>
                <span className="text-[10px] bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700 font-mono font-bold px-2 py-0.5 rounded-full">
                  Verified Facility
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-2 text-xs">
                <div className="bg-slate-50 dark:bg-slate-950 p-3 rounded-xl border border-slate-150 dark:border-slate-800">
                  <span className="text-[10px] font-mono text-slate-400 block">PHYSICAL BEDS</span>
                  <strong className="text-sm font-bold font-mono text-slate-800 dark:text-slate-200">
                    {erPhysicalBedCapacity || 30} Beds
                  </strong>
                </div>
                <div className="bg-slate-50 dark:bg-slate-950 p-3 rounded-xl border border-slate-150 dark:border-slate-800">
                  <span className="text-[10px] font-mono text-slate-400 block">DEPARTMENT LEAD</span>
                  <strong className="text-sm font-bold text-slate-800 dark:text-slate-200">
                    {(() => {
                      const hod = teamMembers.find(m => m.role?.toLowerCase().includes("hod") || m.role?.toLowerCase().includes("head"));
                      return hod ? `Dr. ${hod.name}` : "HOD Emergency";
                    })()}
                  </strong>
                </div>
                <div className="bg-slate-50 dark:bg-slate-950 p-3 rounded-xl border border-slate-150 dark:border-slate-800 col-span-2 sm:col-span-1">
                  <span className="text-[10px] font-mono text-slate-400 block">STATUS</span>
                  <strong className="text-sm font-bold text-emerald-600 dark:text-emerald-400 flex items-center gap-1 font-mono">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Live Sync
                  </strong>
                </div>
              </div>

              <p className="text-[11px] text-slate-400 font-mono pt-1">
                Facility parameters and ER bed capacity are managed by your Department Head (HOD).
              </p>
            </div>
          )}
        </div>
      </section>

      {/* SECTION C: TEAM & SUBSCRIPTION */}
      <section className={`space-y-3 ${secClass("team")}`}>
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-blue-600 dark:text-blue-400" />
            <h2 className="text-xs font-black uppercase font-mono tracking-wider text-slate-500 dark:text-slate-400">
              Team & Subscription
            </h2>
          </div>
          <span className="text-[10px] text-slate-400 font-mono">Canonical Workplace Plan</span>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-4">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  {isMembershipActive ? "Team workspace" : "Individual workspace"}
                </h3>
                <span className={`text-[10px] font-bold font-mono px-2.5 py-0.5 rounded-full border ${
                  isMembershipActive 
                    ? "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800"
                    : isMembershipPending
                      ? "bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400 border-amber-200 dark:border-amber-800"
                      : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700"
                }`}>
                  {isMembershipActive ? "Joined" : isMembershipPending ? "Invitation awaiting approval" : "Not joined"}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                {isMembershipActive 
                  ? `Member of ${activeHospitalName}. Billing coverage is shown above.`
                  : isMembershipPending 
                    ? "Invitation submitted — awaiting authorization from department lead."
                    : "Your personal ErMate workspace."}
              </p>
            </div>

            {(FEATURES.teamsLaunch || FEATURES.teamsForIndividuals || isMembershipActive) && (
            <button
              type="button"
              onClick={() => onNavigateToTab("team")}
              data-coach="more-team"
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl transition-all shadow-xs flex items-center gap-1.5 cursor-pointer font-mono shrink-0"
            >
              <Users className="w-3.5 h-3.5" />
              <span>Open Team Roster</span>
              <BetaBadge />
            </button>
            )}
          </div>

          {/* Details Grid */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
            <div className="p-3 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-100 dark:border-slate-800">
              <span className="text-[10px] font-mono text-slate-400 block uppercase">Plan</span>
              <strong className="text-xs font-bold text-slate-900 dark:text-white mt-0.5 block">
                {isMembershipActive ? "Team workspace" : "Individual workspace"}
              </strong>
            </div>

            <div className="p-3 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-100 dark:border-slate-800">
              <span className="text-[10px] font-mono text-slate-400 block uppercase">Managed By</span>
              <strong className="text-xs font-bold text-slate-900 dark:text-white mt-0.5 block truncate">
                {isMembershipActive ? activeHospitalName : "Self"}
              </strong>
            </div>

            <div className="p-3 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-100 dark:border-slate-800">
              <span className="text-[10px] font-mono text-slate-400 block uppercase">Team</span>
              <strong className="text-xs font-bold text-slate-900 dark:text-white mt-0.5 block truncate">
                {isMembershipActive ? activeHospitalName : "Independent Clinician"}
              </strong>
            </div>

            <div className="p-3 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-100 dark:border-slate-800">
              <span className="text-[10px] font-mono text-slate-400 block uppercase">Membership</span>
              <strong className={`text-xs font-bold mt-0.5 block font-mono ${
                isMembershipActive ? "text-emerald-600 dark:text-emerald-400" : isMembershipPending ? "text-amber-500" : "text-slate-500"
              }`}>
                {isMembershipActive ? "Joined" : isMembershipPending ? "Pending" : "Not Joined"}
              </strong>
            </div>
          </div>

          <p className="text-[10.5px] text-slate-400 dark:text-slate-500 font-mono leading-relaxed">
            Team membership and paid subscription coverage are separate. Your current billing status is shown in Your plan & credits above.
          </p>
        </div>
      </section>

      {/* SECTION D: MY WORK / CLINICAL TOOLS */}
      <section className={`space-y-3 ${secClass("tools")}`}>
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2">
            <Wrench className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            <h2 className="text-xs font-black uppercase font-mono tracking-wider text-slate-500 dark:text-slate-400">
              My Work / Clinical Tools
            </h2>
          </div>
          <span className="text-[10px] text-slate-400 font-mono">Department Registries & Modules</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {/* 1. Clinical Knowledge & Learn */}
          <div
            onClick={() => onNavigateToTab("learn")}
            className="group bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 hover:border-purple-500 rounded-2xl p-4.5 cursor-pointer shadow-xs hover:shadow-md transition-all flex flex-col justify-between"
          >
            <div>
              <div className="w-9 h-9 rounded-xl bg-purple-50 dark:bg-purple-950/40 text-purple-600 dark:text-purple-400 flex items-center justify-center mb-2.5 group-hover:scale-105 transition-transform">
                <BookOpen className="w-4.5 h-4.5" />
              </div>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white mb-1">
                Learn
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                ER Guide, EM reference chat, simulations, trivia and your clinical memory log.
              </p>
            </div>
            <div className="mt-4 flex items-center justify-between text-xs font-bold text-purple-600 dark:text-purple-400 border-t border-slate-100 dark:border-slate-800 pt-2.5">
              <span>Open Learn Hub</span>
              <ChevronRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
            </div>
          </div>

      

          {/* 3. My Log Book */}
          <div
            onClick={() => onNavigateToTab("logbook")}
            className="group bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 hover:border-indigo-500 rounded-2xl p-4.5 cursor-pointer shadow-xs hover:shadow-md transition-all flex flex-col justify-between"
          >
            <div>
              <div className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 flex items-center justify-center mb-2.5 group-hover:scale-105 transition-transform">
                <Award className="w-4.5 h-4.5" />
              </div>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white mb-1">
                My Log Book
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                International standard clinical logs for resuscitation, procedures, and patient cases.
              </p>
            </div>
            <div className="mt-4 flex items-center justify-between text-xs font-bold text-indigo-600 dark:text-indigo-400 border-t border-slate-100 dark:border-slate-800 pt-2.5">
              <span>Open Log Book</span>
              <ChevronRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
            </div>
          </div>

          {/* 4. Clinical Analytics & KPIs */}
          <div
            onClick={() => onNavigateToTab("analytics")}
            className="group bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 hover:border-rose-500 rounded-2xl p-4.5 cursor-pointer shadow-xs hover:shadow-md transition-all flex flex-col justify-between"
          >
            <div>
              <div className="w-9 h-9 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 flex items-center justify-center mb-2.5 group-hover:scale-105 transition-transform">
                <TrendingUp className="w-4.5 h-4.5" />
              </div>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white mb-1">
                Clinical Analytics & KPIs
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Triage acuity distribution, P1 resuscitation metrics, and case volume trends.
              </p>
            </div>
            <div className="mt-4 flex items-center justify-between text-xs font-bold text-rose-600 dark:text-rose-400 border-t border-slate-100 dark:border-slate-800 pt-2.5">
              <span>View Analytics</span>
              <ChevronRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
            </div>
          </div>

          {/* 5. Incoming Handovers */}
          <div
            onClick={() => onNavigateToTab("handover")}
            className="group bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 hover:border-blue-500 rounded-2xl p-4.5 cursor-pointer shadow-xs hover:shadow-md transition-all flex flex-col justify-between"
          >
            <div>
              <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 flex items-center justify-center mb-2.5 group-hover:scale-105 transition-transform">
                <RefreshCcw className="w-4.5 h-4.5" />
              </div>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white mb-1">
                Incoming Handovers
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Shift transfer sheets, verbal handover logs, and pending sign-offs.
              </p>
            </div>
            <div className="mt-4 flex items-center justify-between text-xs font-bold text-blue-600 dark:text-blue-400 border-t border-slate-100 dark:border-slate-800 pt-2.5">
              <span>View Handovers ({handovers.length})</span>
              <ChevronRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
            </div>
          </div>

          {/* 6. Medico-Legal (MLC) Certificates */}
          <div
            onClick={() => onNavigateToTab("mlc")}
            className="group bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 hover:border-orange-500 rounded-2xl p-4.5 cursor-pointer shadow-xs hover:shadow-md transition-all flex flex-col justify-between"
          >
            <div>
              <div className="w-9 h-9 rounded-xl bg-orange-50 dark:bg-orange-950/40 text-orange-600 dark:text-orange-400 flex items-center justify-center mb-2.5 group-hover:scale-105 transition-transform">
                <FileWarning className="w-4.5 h-4.5" />
              </div>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white mb-1">
                Medico-Legal (MLC) Certificates
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Draft, sign, and print Medico-Legal case certificates & police intimations.
              </p>
            </div>
            <div className="mt-4 flex items-center justify-between text-xs font-bold text-orange-600 dark:text-orange-400 border-t border-slate-100 dark:border-slate-800 pt-2.5">
              <span>Open MLC Registry</span>
              <ChevronRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
            </div>
          </div>

          {/* 7. Clinician Directory */}
          {FEATURES.teamsForIndividuals && (
          <div
            onClick={() => onNavigateToTab("directory")}
            className="group bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 hover:border-amber-500 rounded-2xl p-4.5 cursor-pointer shadow-xs hover:shadow-md transition-all flex flex-col justify-between"
          >
            <div>
              <div className="w-9 h-9 rounded-xl bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400 flex items-center justify-center mb-2.5 group-hover:scale-105 transition-transform">
                <Building2 className="w-4.5 h-4.5" />
              </div>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white mb-1">
                Clinician Directory
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Find and connect with verified emergency physicians across state departments.
              </p>
            </div>
            <div className="mt-4 flex items-center justify-between text-xs font-bold text-amber-600 dark:text-amber-400 border-t border-slate-100 dark:border-slate-800 pt-2.5">
              <span>Open Directory</span>
              <ChevronRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
            </div>
          </div>
          )}

          {/* 6. Mortality Audit (HOD & Consultant) */}
          {(isHOD || isConsultant) && (
            <div
              onClick={() => setActiveModal("mortality")}
              className="group bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 hover:border-red-500 rounded-2xl p-4.5 cursor-pointer shadow-xs hover:shadow-md transition-all flex flex-col justify-between"
            >
              <div>
                <div className="w-9 h-9 rounded-xl bg-red-50 dark:bg-red-950/40 text-red-600 dark:text-red-400 flex items-center justify-center mb-2.5 group-hover:scale-105 transition-transform">
                  <ShieldAlert className="w-4.5 h-4.5" />
                </div>
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white mb-1">
                  Mortality & M&M Audit
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  Conduct clinical case deconstructions, mortality reviews, and debrief notes.
                </p>
              </div>
              <div className="mt-4 flex items-center justify-between text-xs font-bold text-red-600 dark:text-red-400 border-t border-slate-100 dark:border-slate-800 pt-2.5">
                <span>Open M&M Suite</span>
                <ChevronRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
              </div>
            </div>
          )}

          {/* 7. Self-Learning Rules Panel (HOD / Admin) */}
          {isHOD && (
            <div
              onClick={() => setActiveModal("self-learning")}
              className="group bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 hover:border-teal-500 rounded-2xl p-4.5 cursor-pointer shadow-xs hover:shadow-md transition-all flex flex-col justify-between"
            >
              <div>
                <div className="w-9 h-9 rounded-xl bg-teal-50 dark:bg-teal-950/40 text-teal-600 dark:text-teal-400 flex items-center justify-center mb-2.5 group-hover:scale-105 transition-transform">
                  <Cpu className="w-4.5 h-4.5" />
                </div>
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white mb-1">
                  Self-Learning Rules
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  Review clinician AI feedback corrections and hospital-specific guidelines.
                </p>
              </div>
              <div className="mt-4 flex items-center justify-between text-xs font-bold text-teal-600 dark:text-teal-400 border-t border-slate-100 dark:border-slate-800 pt-2.5">
                <span>Manage Rules</span>
                <ChevronRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
              </div>
            </div>
          )}
        </div>
      </section>

      {/* SECTION E: HELP & APP SETTINGS */}
      <section className={`space-y-3 ${secClass("app")}`}>
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2">
            <HelpCircle className="w-4 h-4 text-slate-600 dark:text-slate-400" />
            <h2 className="text-xs font-black uppercase font-mono tracking-wider text-slate-500 dark:text-slate-400">
              Help & App Settings
            </h2>
          </div>
          <span className="text-[10px] text-slate-400 font-mono">App Configuration & Support</span>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-5">
          {/* Theme / Display Mode */}
          <div className="space-y-2">
            <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300 font-mono uppercase block">
              DISPLAY MODE
            </label>
            <div className="bg-slate-100 dark:bg-slate-950 p-1.5 rounded-xl flex items-center gap-1.5 border border-slate-200 dark:border-slate-800">
              {[
                { id: "auto" as const, label: "Auto (9pm-6am)" },
                { id: "light" as const, label: "Always Light" },
                { id: "dark" as const, label: "Always Dark" },
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => handleDisplayModeChange(m.id)}
                  className={`flex-1 py-1.5 px-2 text-center rounded-lg font-bold text-xs transition-all cursor-pointer ${
                    displayMode === m.id
                      ? "bg-slate-900 text-white dark:bg-white dark:text-slate-950 shadow-xs"
                      : "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <p className="text-[10.5px] text-slate-400 font-mono">
              {displayMode === "auto"
                ? "Auto shift mode: Night mode activates during evening and night shifts."
                : displayMode === "dark"
                  ? "Always Dark: High-contrast dark room theme."
                  : "Always Light: Standard daylight medical illumination."}
            </p>
          </div>

          {/* Quick Support & Guide Rows */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2">
            <button
              type="button"
              onClick={() => setActiveModal("notifications")}
              className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl text-left hover:border-indigo-500 transition-all cursor-pointer flex items-center justify-between"
            >
              <div className="flex items-center gap-2.5">
                <Bell className="w-4 h-4 text-amber-500 shrink-0" />
                <div>
                  <strong className="text-xs font-bold text-slate-900 dark:text-white block">Notifications</strong>
                  <span className="text-[10px] text-slate-400 font-mono">Alert preferences</span>
                </div>
              </div>
              <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
            </button>

            <button
              type="button"
              onClick={() => { resetTours(profile?.email); onNavigateToTab("dashboard"); }}
              className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl text-left hover:border-indigo-500 transition-all cursor-pointer flex items-center justify-between"
              data-testid="take-app-tour"
            >
              <div className="flex items-center gap-2.5">
                <Compass className="w-4 h-4 text-purple-500 shrink-0" />
                <div>
                  <strong className="text-xs font-bold text-slate-900 dark:text-white block">Take the app tour</strong>
                  <span className="text-[10px] text-slate-400 font-mono">Show the page tips again</span>
                </div>
              </div>
              <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
            </button>

            <button
              type="button"
              onClick={onOpenUpdatesModal}
              className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl text-left hover:border-indigo-500 transition-all cursor-pointer flex items-center justify-between"
            >
              <div className="flex items-center gap-2.5">
                <Sparkles className="w-4 h-4 text-teal-500 shrink-0" />
                <div>
                  <strong className="text-xs font-bold text-slate-900 dark:text-white block">What's New</strong>
                  <span className="text-[10px] text-slate-400 font-mono">Changelog & Updates</span>
                </div>
              </div>
              <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
            </button>

            <button
              type="button"
              onClick={() => setActiveModal("support")}
              className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl text-left hover:border-indigo-500 transition-all cursor-pointer flex items-center justify-between"
            >
              <div className="flex items-center gap-2.5">
                <HelpCircle className="w-4 h-4 text-blue-500 shrink-0" />
                <div>
                  <strong className="text-xs font-bold text-slate-900 dark:text-white block">Help & Support</strong>
                  <span className="text-[10px] text-slate-400 font-mono">Ops desk contact</span>
                </div>
              </div>
              <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
            </button>

            <button
              type="button"
              onClick={() => setActiveModal("about")}
              className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl text-left hover:border-indigo-500 transition-all cursor-pointer flex items-center justify-between"
            >
              <div className="flex items-center gap-2.5">
                <Info className="w-4 h-4 text-indigo-500 shrink-0" />
                <div>
                  <strong className="text-xs font-bold text-slate-900 dark:text-white block">About ErMate</strong>
                  <span className="text-[10px] text-slate-400 font-mono">ErMate v{APP_VERSION}</span>
                </div>
              </div>
              <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
            </button>

            <HardRefreshTile />

            {/* Investor Pitch Deck: platform admin only */}
            {isAdminUser && (
            <div className="p-3.5 bg-gradient-to-r from-sky-50 to-indigo-50 dark:from-sky-950/40 dark:to-indigo-950/40 border border-sky-200 dark:border-sky-800 rounded-xl flex flex-col gap-2.5">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-sky-600 text-white flex items-center justify-center shrink-0 shadow-sm">
                  <Presentation className="w-4 h-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <strong className="text-xs font-bold text-slate-900 dark:text-white block flex items-center gap-1.5">
                    Investor Pitch Deck
                    <span className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-sky-200 dark:bg-sky-900 text-sky-800 dark:text-sky-300">11 SLIDES</span>
                  </strong>
                  <span className="text-[10px] text-slate-500 dark:text-slate-400">Emergency Medicine AI pitch presentation</span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-sky-100 dark:border-sky-900/50">
                <button
                  type="button"
                  onClick={() => setActiveModal("pitch-deck")}
                  className="py-1.5 px-2.5 bg-sky-100 dark:bg-sky-950/80 hover:bg-sky-200 dark:hover:bg-sky-900 text-sky-800 dark:text-sky-300 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer border border-sky-300 dark:border-sky-800"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>View Slides</span>
                </button>
                <a
                  href="/api/download/pitch-deck?format=ppt"
                  download="ErMate_Investor_Pitch_Deck.ppt"
                  className="flex-1 py-1.5 px-2 bg-sky-600 hover:bg-sky-700 text-white rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer shadow-xs"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download .PPT</span>
                </a>
                <a
                  href="/api/download/pitch-deck?format=pptx"
                  download="ErMate_Investor_Pitch_Deck.pptx"
                  className="flex-1 py-1.5 px-2 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-slate-400" />
                  <span>Download .PPTX</span>
                </a>
              </div>
            </div>
            )}
          </div>

          {/* Sign Out Button */}
          {onSignOut && (
            <div className="border-t border-slate-100 dark:border-slate-800 pt-4">
              <button
                type="button"
                onClick={onSignOut}
                className="w-full py-3 bg-slate-100 hover:bg-rose-50 text-slate-700 hover:text-rose-600 dark:bg-slate-800 dark:hover:bg-rose-950/30 dark:text-slate-200 dark:hover:text-rose-300 font-bold text-xs rounded-xl transition-all flex items-center justify-center gap-2 cursor-pointer font-mono"
              >
                <LogOut className="w-4 h-4" />
                <span>Logout from Clinical Session</span>
              </button>
            </div>
          )}

          {onSignOut && (
            <div className="pt-2">
              <DeleteAccountCard onDeleted={onSignOut} />
            </div>
          )}
        </div>
      </section>

        </div>
      </div>

      {/* FOOTER */}
      <div className="text-center pt-2 font-mono text-[11px] text-slate-400 space-y-2">
        <p>ErMate v{APP_VERSION} • Certified ATLS Protocol Engine • Data stored in Mumbai, India • Encrypted in transit</p>
        <LegalLinks />
      </div>

      {/* ----------------- SUBSECTION MODALS ----------------- */}

      {/* 1. Profile Edit Modal */}
      {activeModal === "profile" && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <User className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Profile Credentials</h3>
              </div>
              <button
                type="button"
                onClick={() => setActiveModal(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveProfileDetails} className="space-y-3.5 max-h-[75vh] overflow-y-auto pr-1">
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500 uppercase font-mono">Doctor Name *</label>
                <input
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2 text-xs font-bold text-slate-900 dark:text-white"
                  required
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500 uppercase font-mono">Professional Role *</label>
                <select
                  value={editRole}
                  onChange={(e) => setEditRole(e.target.value)}
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2 text-xs font-bold text-slate-900 dark:text-white"
                  required
                >
                  <option value="EM Resident">EM Resident</option>
                  <option value="Consultant">Consultant</option>
                  <option value="Senior Consultant">Senior Consultant</option>
                  <option value="Medical Officer">Medical Officer</option>
                  <option value="Emergency Physician">Emergency Physician</option>
                  <option value="EM Intern">EM Intern</option>
                  <option value="Fellow">Fellow</option>
                  <option value="Postgraduate Resident">Postgraduate Resident</option>
                  <option value="HOD / Department Lead">HOD / Department Lead</option>
                  <option value="Staff Nurse">Staff Nurse</option>
                  <option value="Nursing In-charge">Nursing In-charge</option>
                  <option value="Paramedic">Paramedic</option>
                  <option value="Other healthcare staff">Other healthcare staff</option>
                </select>
                <span className="text-[10px] text-slate-400 block font-mono">Informational profile credential.</span>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500 uppercase font-mono">Hospital / Workplace Name *</label>
                <input
                  type="text"
                  value={editHospital}
                  onChange={(e) => setEditHospital(e.target.value)}
                  placeholder="e.g. City General Hospital"
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2 text-xs font-bold text-slate-900 dark:text-white"
                  required
                />
                <span className="text-[10px] text-slate-400 block font-mono">Personal workplace metadata.</span>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500 uppercase font-mono">Department *</label>
                <input
                  type="text"
                  value={editDepartment}
                  onChange={(e) => setEditDepartment(e.target.value)}
                  placeholder="e.g. Emergency & Trauma Medicine"
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2 text-xs font-bold text-slate-900 dark:text-white"
                  required
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500 uppercase font-mono">ER Physical Bed Capacity *</label>
                {/* TEAM-A10: in a team the capacity is the team's — set in Facility / Team Settings, not here. */}
                {isMembershipActive && !isAdminUser && (
                  <p className="text-[10px] text-slate-400 leading-tight">Set by your team ({erPhysicalBedCapacity || 30} beds). Team Admin, HOD or Rota Manager changes it in Facility settings.</p>
                )}
                <input
                  type="number"
                  min={1}
                  max={1000}
                  step="1"
                  disabled={isMembershipActive && !isAdminUser}
                  value={isMembershipActive && !isAdminUser ? (erPhysicalBedCapacity || 30) : editBedCapacity}
                  onChange={(e) => {
                    const val = e.target.value;
                    setEditBedCapacity(val === '' ? ('' as any) : Number(val));
                  }}
                  placeholder="e.g. 30"
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2 text-xs font-bold text-slate-900 dark:text-white"
                  required
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500 uppercase font-mono">Qualifications</label>
                <input
                  type="text"
                  value={editQualifications}
                  onChange={(e) => setEditQualifications(e.target.value)}
                  placeholder="e.g. MBBS, MD Emergency Medicine, FACEM"
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2 text-xs font-bold text-slate-900 dark:text-white"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500 uppercase font-mono">GMC / State Registration No.</label>
                <input
                  type="text"
                  value={editRegNo}
                  onChange={(e) => setEditRegNo(e.target.value)}
                  placeholder="e.g. KMC/104928"
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2 text-xs font-bold text-slate-900 dark:text-white"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500 uppercase font-mono">Phone Number</label>
                <input
                  type="tel"
                  value={editPhone}
                  onChange={(e) => setEditPhone(e.target.value)}
                  placeholder="e.g. +91 9876543210"
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2 text-xs font-bold text-slate-900 dark:text-white"
                />
              </div>

              {profileSaveError && (
                <p className="text-xs font-bold text-red-600 bg-red-50 dark:bg-red-950/40 p-2 rounded-xl text-center">
                  ⚠️ {profileSaveError}
                </p>
              )}

              {profileSavedNotice && (
                <p className="text-xs font-bold text-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 p-2 rounded-xl text-center">
                  ✓ Profile updated successfully!
                </p>
              )}

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setProfileSaveError(null);
                    setActiveModal(null);
                  }}
                  className="px-4 py-2 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 text-xs font-bold rounded-xl cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={profileSaving}
                  className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold rounded-xl shadow-xs cursor-pointer flex items-center gap-1.5"
                >
                  {profileSaving ? (
                    <>
                      <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      <span>Saving...</span>
                    </>
                  ) : (
                    <span>Save Changes</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 2. Role Modal (RoleChangeSection) */}
      {activeModal === "role" && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl max-w-lg w-full p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Award className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Role & Workplace Governance</h3>
              </div>
              <button
                type="button"
                onClick={() => setActiveModal(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {profile && (
              <RoleChangeSection
                currentProfile={profile}
                onSaveProfile={(updated) => {
                  if (onSaveProfile) onSaveProfile(updated);
                  setActiveModal(null);
                }}
              />
            )}
          </div>
        </div>
      )}

      {/* 3. Security Modal */}
      {activeModal === "security" && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Lock className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Security & Access</h3>
              </div>
              <button
                type="button"
                onClick={() => setActiveModal(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl space-y-1">
                <span className="font-bold text-slate-800 dark:text-slate-200 block">Sign-in protection</span>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Access is protected by your ErMate sign-in (email/password or Google). Fingerprint / Face ID unlock and auto-lock are coming soon.
                </p>
              </div>
              <div className="p-3 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-xl">
                <p className="text-[11px] text-amber-800 dark:text-amber-300">
                  Lock your phone when unattended, and sign out on shared computers.
                </p>
              </div>
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={() => setActiveModal(null)}
                className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 4. Notifications Modal */}
      {activeModal === "notifications" && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Bell className="w-5 h-5 text-amber-600 dark:text-amber-400" />
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Notifications & Alerts</h3>
              </div>
              <button
                type="button"
                onClick={() => setActiveModal(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="p-3 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-xl space-y-1">
                <span className="font-bold text-amber-800 dark:text-amber-300 block">ErMate does not send clinical alerts</span>
                <p className="text-[11px] text-amber-800 dark:text-amber-300">
                  ErMate is a documentation companion. It does not monitor patients, triage or vitals. Rely on your department's monitors and alarm systems. MATE reassessment reminders (e.g. "remind me in 10 min to reassess Bed 4") are coming soon.
                </p>
              </div>
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={() => setActiveModal(null)}
                className="px-5 py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded-xl cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 5. Privacy & Data Controls Modal (SAFE HOUSING FOR DELETE ALL CASES) */}
      {activeModal === "privacy" && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl max-w-lg w-full p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-purple-600 dark:text-purple-400" />
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Privacy & Data Governance</h3>
              </div>
              <button
                type="button"
                onClick={() => setActiveModal(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4 text-xs">
              <div className="p-3.5 bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800 rounded-2xl space-y-1.5">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                  <strong className="text-slate-900 dark:text-white">Data protection (DPDP Act 2023)</strong>
                </div>
                <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                  Clinical text is automatically de-identified on the server (names, UHIDs, phone numbers and Aadhaar numbers are removed by pattern matching) before it is sent to AI models, some of which run outside India. Automatic removal reduces, but cannot guarantee, that no identifier remains. Voice recordings go to Sarvam AI as recorded.
                </p>
              </div>

              <div className="p-3.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-2xl space-y-1">
                <strong className="text-slate-800 dark:text-slate-200 block">Local Device Cache</strong>
                <p className="text-[11px] text-slate-400">
                  Patient records on this terminal: <span className="font-mono font-bold text-slate-700 dark:text-slate-300">{cases.length} records</span>. Records are synchronized to secure department Firestore and protected via client encryption.
                </p>
              </div>

              {/* DANGER ZONE: SAFELY COLLAPSED / GUARDED */}
              <div className="border border-red-200 dark:border-red-900/50 bg-red-50/50 dark:bg-red-950/20 p-4 rounded-2xl space-y-3">
                <div className="flex items-center gap-2 text-red-600 dark:text-red-400">
                  <AlertTriangle className="w-4 h-4" />
                  <strong className="text-xs uppercase font-mono tracking-wider">Advanced Data Management — Danger Zone</strong>
                </div>
                <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                  Purge cached clinical records on this terminal. This will not delete audit logs or verified team memberships.
                </p>
                <button
                  type="button"
                  onClick={() => setShowDeleteModal(true)}
                  className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white font-bold text-xs rounded-xl shadow-xs transition-all flex items-center gap-1.5 cursor-pointer font-mono"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Purge Local Case Records</span>
                </button>
              </div>
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={() => setActiveModal(null)}
                className="px-5 py-2 bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold rounded-xl cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete All Confirmation Modal */}
      {showDeleteModal && (
        <div className="fixed inset-0 z-60 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-red-500 rounded-3xl max-w-sm w-full p-6 shadow-2xl space-y-4 text-center">
            <div className="w-12 h-12 rounded-full bg-red-100 dark:bg-red-950/50 text-red-600 mx-auto flex items-center justify-center">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Confirm Data Purge</h3>
              <p className="text-xs text-slate-500 mt-1">
                Type <span className="font-mono font-bold text-red-600">DELETE ALL</span> to confirm purging all {cases.length} clinical records from this device.
              </p>
            </div>

            <input
              type="text"
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
              placeholder="DELETE ALL"
              className="w-full text-center font-mono font-bold text-xs bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 uppercase"
            />

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setShowDeleteModal(false);
                  setDeleteConfirmText("");
                }}
                className="flex-1 py-2.5 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteConfirmText.trim().toUpperCase() !== "DELETE ALL"}
                onClick={handleDeleteAllCasesSecure}
                className="flex-1 py-2.5 bg-red-600 disabled:opacity-40 hover:bg-red-700 text-white rounded-xl text-xs font-bold cursor-pointer font-mono"
              >
                Confirm Purge
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 6. Mortality Audit Modal */}
      {activeModal === "mortality" && (
        <MortalityAuditModal
          isOpen={true}
          onClose={() => setActiveModal(null)}
          profile={profile || ({} as any)}
          cases={cases}
        />
      )}

      {/* 7. Self-Learning Rules Modal */}
      {activeModal === "self-learning" && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl max-w-2xl w-full p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Cpu className="w-5 h-5 text-teal-600 dark:text-teal-400" />
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Self-Learning Rules Panel</h3>
              </div>
              <button
                type="button"
                onClick={() => setActiveModal(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <SelfLearningRulesPanel />
          </div>
        </div>
      )}

      {/* 8. Help & Support Modal */}
      {activeModal === "support" && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <HelpCircle className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Hospital Operations Support</h3>
              </div>
              <button
                type="button"
                onClick={() => setActiveModal(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="p-3.5 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 space-y-1">
                <strong className="block text-slate-900 dark:text-white font-bold">Clinical Operations Hotline</strong>
                <p className="text-slate-500 font-mono">support@ermate.in • 24/7 ER Onboarding Desk</p>
              </div>

              <div className="p-3.5 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 space-y-1">
                <strong className="block text-slate-900 dark:text-white font-bold">Hardware Pairing & Voice Mic</strong>
                <p className="text-slate-500">
                  Bluetooth boundary microphones and desktop workstation pairing available through Team Roster settings.
                </p>
              </div>
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={() => setActiveModal(null)}
                className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 9. About Modal */}
      {activeModal === "about" && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Info className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <h3 className="text-base font-bold text-slate-900 dark:text-white">About ErMate Clinical OS</h3>
              </div>
              <button
                type="button"
                onClick={() => setActiveModal(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex flex-col items-center py-2">
              <ErMateLogo variant="full" size="lg" showSubtitle={false} />
            </div>

            <div className="space-y-3 text-xs text-slate-600 dark:text-slate-300">
              <p>
                <strong className="text-slate-900 dark:text-white block font-bold">ErMate Clinical Operating System (v{APP_VERSION})</strong>
                Engineered for Emergency Departments, Resuscitation Bays, and Acute Care Wards.
              </p>
              <div className="space-y-1.5 font-mono text-[11px] pt-1">
                <p>• ATLS 10th Edition Clinical Architecture</p>
                <p>• Automatic de-identification before AI processing</p>
                <p>• Data stored in Mumbai, India</p>
                <p>• Monotonic Sequence Case Identity Counter</p>
              </div>
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={() => setActiveModal(null)}
                className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 10. Pitch Deck Slide Viewer Modal */}
      {isAdminUser && (
        <PitchDeckModal
          isOpen={activeModal === "pitch-deck"}
          onClose={() => setActiveModal(null)}
        />
      )}
    </div>
  );
}