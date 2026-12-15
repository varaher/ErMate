import TeamHomeView from "./TeamHomeView";
import TeamStartCard from "./TeamStartCard"; // ← NEW
import TeamPlanCard from "./TeamPlanCard";
import ShiftTimingsEditor from "./ShiftTimingsEditor";
import { HowTeamsWorks, HowRotaWorks, MyUpcomingDuties } from "./TeamGuides";
import { DutyBoard } from "./DutyBoard";
import RotaPlanner from "./RotaPlanner";
import { TeamNotifications } from "./TeamNotifications";
import { TeamsBetaNote } from "./TeamsBeta";
import { WorkspaceRotaSyncModal } from "./shared/WorkspaceRotaSyncModal";
import React, { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { TEAM_ROLE_OPTIONS, teamRoleLabel, teamRoleOptionsFor } from "../lib/teamRoles";
import { 
  Users, Plus, Trash2, Shield, Clock, Search, UserCheck, 
  UserX, ShieldAlert, CheckCircle2, Mail, Calendar, Sparkles,
  Building2, Link, Copy, Check, ChevronRight, ClipboardList,
  LayoutDashboard, Settings, Share2, QrCode, UserPlus, Activity,
  RefreshCw, Send, ShieldCheck, X, AlertCircle
} from "lucide-react";
import { TeamMember, UserProfile, ClinicalCase, isPendingApprovalStatus, isActiveMembershipStatus } from "../types";
import GoogleCalendarModal from "./GoogleCalendarModal";
import { createTeamInvite, createHospitalWorkspace, acceptSecureTeamInvite, regenerateTeamInvite, revokeTeamInvite, verifyTeamInstitution, activateWaitingTeams, requestToJoinTeam, setTeamAdminRole, setTeamRotaManagerRole, updateTeamWorkspace } from "../services/teamInviteService";
import { auth, db } from "../firebase";
import { doc, getDoc } from "firebase/firestore";

export const ROTA_SHIFTS = [
  { id: "morning", codes: ["M"], name: "Morning", time: "08:00 - 14:00", color: "text-amber-600 bg-amber-50 border-amber-200 dark:text-amber-400 dark:bg-amber-400/10 dark:border-amber-400/20" },
  { id: "evening", codes: ["E"], name: "Evening", time: "14:00 - 20:00", color: "text-orange-600 bg-orange-50 border-orange-200 dark:text-orange-400 dark:bg-orange-400/10 dark:border-orange-400/20" },
  { id: "night", codes: ["N"], name: "Night", time: "20:00 - 08:00", color: "text-indigo-600 bg-indigo-50 border-indigo-200 dark:text-indigo-400 dark:bg-indigo-400/10 dark:border-indigo-400/20" },
  { id: "off", codes: ["O", "OFF", "L", "LEAVE"], name: "Off Shift", time: "Off Duty", color: "text-slate-500 bg-slate-50 border-slate-200 dark:text-slate-400 dark:bg-slate-400/10 dark:border-slate-400/20" },
  { id: "d1", codes: ["D1"], name: "D1 Shift", time: "08:00 - 18:00", color: "text-teal-600 bg-teal-50 border-teal-200 dark:text-teal-400 dark:bg-teal-400/10 dark:border-teal-400/20" },
  { id: "d2", codes: ["D2"], name: "D2 Shift", time: "18:00 - 08:00", color: "text-rose-600 bg-rose-50 border-rose-200 dark:text-rose-400 dark:bg-rose-400/10 dark:border-rose-400/20" },
  { id: "g1", codes: ["G1"], name: "G1 Shift", time: "08:00 - 16:00", color: "text-cyan-600 bg-cyan-50 border-cyan-200 dark:text-cyan-400 dark:bg-cyan-400/10 dark:border-cyan-400/20" },
  { id: "g2", codes: ["G2"], name: "G2 Shift", time: "12:00 - 20:00", color: "text-emerald-600 bg-emerald-50 border-emerald-200 dark:text-emerald-400 dark:bg-emerald-400/10 dark:border-emerald-400/20" },
];

export const SHIFT_COLOR_OPTIONS = [
  { label: "Amber / Morning", color: "text-amber-600 bg-amber-50 border-amber-200 dark:text-amber-400 dark:bg-amber-400/10 dark:border-amber-400/20" },
  { label: "Orange / Evening", color: "text-orange-600 bg-orange-50 border-orange-200 dark:text-orange-400 dark:bg-orange-400/10 dark:border-orange-400/20" },
  { label: "Indigo / Night", color: "text-indigo-600 bg-indigo-50 border-indigo-200 dark:text-indigo-400 dark:bg-indigo-400/10 dark:border-indigo-400/20" },
  { label: "Slate / Off Duty", color: "text-slate-500 bg-slate-50 border-slate-200 dark:text-slate-400 dark:bg-slate-400/10 dark:border-slate-400/20" },
  { label: "Teal / D1 Shift", color: "text-teal-600 bg-teal-50 border-teal-200 dark:text-teal-400 dark:bg-teal-400/10 dark:border-teal-400/20" },
  { label: "Rose / D2 Shift", color: "text-rose-600 bg-rose-50 border-rose-200 dark:text-rose-400 dark:bg-rose-400/10 dark:border-rose-400/20" },
  { label: "Cyan / G1 Shift", color: "text-cyan-600 bg-cyan-50 border-cyan-200 dark:text-cyan-400 dark:bg-cyan-400/10 dark:border-cyan-400/20" },
  { label: "Emerald / G2 Shift", color: "text-emerald-600 bg-emerald-50 border-emerald-200 dark:text-emerald-400 dark:bg-emerald-400/10 dark:border-emerald-400/20" },
  { label: "Purple / Resus", color: "text-purple-600 bg-purple-50 border-purple-200 dark:text-purple-400 dark:bg-purple-400/10 dark:border-purple-400/20" },
  { label: "Blue / Triage", color: "text-blue-600 bg-blue-50 border-blue-200 dark:text-blue-400 dark:bg-blue-400/10 dark:border-blue-400/20" },
];

export interface TeamRosterBoardProps {
  /** Opens the personal profile editor (Team home row). */
  onEditProfile?: () => void;
  /** Opens Hospital & ER Setup (Team home row). */
  onEditHospital?: () => void;
  teamMembers: TeamMember[];
  profile: UserProfile;
  cases?: ClinicalCase[];
  onSaveCase?: (updatedCase: ClinicalCase) => Promise<void>;
  onAddMember: (name: string, email: string, role: string, shift: string) => Promise<string | void> | string | void;
  onRemoveMember: (id: string) => Promise<void> | void;
  onUpdateShift: (id: string, shift: string) => Promise<void> | void;
  onApproveMember?: (id: string, role?: string, isTeamAdmin?: boolean) => Promise<void> | void;
  onDeclineMember?: (id: string) => Promise<void> | void;
  onUpdateRole?: (id: string, role: string) => Promise<void> | void;
  hospitalSubscriptionActive?: boolean;
  shifts?: any[];
  /** Must reject when the save did not happen (ROTA-08). `baseShifts` = what the editor started from. */
  onUpdateShifts?: (newShifts: any[], baseShifts?: any[]) => Promise<void> | void;
  hospitalName?: string;
  onHospitalChange?: (name: string) => void;
  onSaveConfig?: (teamName: string, department: string, teamColor: "emerald" | "blue" | "indigo" | "violet") => void;
  onLeaveTeam?: () => Promise<void>;
  erPhysicalBedCapacity?: number | null;
  onUpdateBedCapacity?: (newCapacity: number) => Promise<void> | void;
}

export type TeamSectionTab = "home" | "overview" | "members" | "rota" | "settings";

export default function TeamRosterBoard({
  teamMembers: teamMembersAll,
  profile,
  cases = [],
  onSaveCase,
  onAddMember,
  onRemoveMember,
  onUpdateShift,
  onApproveMember,
  onDeclineMember,
  onUpdateRole,
  hospitalSubscriptionActive = false,
  shifts = [],
  onUpdateShifts,
  hospitalName = "",
  onHospitalChange,
  onSaveConfig,
  onLeaveTeam,
  erPhysicalBedCapacity = 30,
   onUpdateBedCapacity,
  onEditProfile,
  onEditHospital,
}: TeamRosterBoardProps) {
  // Teams audit H2 (20 Nov 2026): the live list holds every record ever filed under this team,
  // including people who left, were removed, declined or cancelled. Only active members and
  // pending join requests belong on the Team page, the rota and the counts.
  const teamMembers = useMemo(
    () => (teamMembersAll || []).filter(m => isActiveMembershipStatus(m.status) || isPendingApprovalStatus(m.status)),
    [teamMembersAll]
  );
  // Navigation Tabs: 1. OVERVIEW, 2. MEMBERS, 3. ROTA, 4. SETTINGS
    const [activeTab, setActiveTab] = useState<TeamSectionTab>(() => {
    // "Set up your rota" and a freshly created team open straight on the Rota tab.
    try {
      if (typeof sessionStorage !== "undefined" && sessionStorage.getItem("ermate_open_rota") === "1") {
        sessionStorage.removeItem("ermate_open_rota");
        return "rota";
      }
    } catch { /* storage unavailable: start on Team home */ }
    return "home";
  });

  // Duty board (Rota Part 2 · Step 3): live counts from the sent rota + doctors' own check-ins.
  const [boardCounts, setBoardCounts] = useState<{ scheduledNow: number; checkedIn: number; awaiting: number } | null>(null);

  // Active dynamic shifts
  const activeShifts = shifts && shifts.length > 0 ? shifts : ROTA_SHIFTS;

  // Modal and state controllers
  const [showShiftManagerModal, setShowShiftManagerModal] = useState(false);
  const [showWorkspaceSync, setShowWorkspaceSync] = useState(false);
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [showQR, setShowQR] = useState(false);


  // Filters
  const [searchQuery, setSearchQuery] = useState("");
  const [shiftFilter, setShiftFilter] = useState("all");

  // Handover state
  const [selectedMemberForCases, setSelectedMemberForCases] = useState<TeamMember | null>(null);
  const [selectedCaseIdsToTake, setSelectedCaseIdsToTake] = useState<string[]>([]);
  const [handoverInProgress, setHandoverInProgress] = useState(false);
  const [handoverSuccessMsg, setHandoverSuccessMsg] = useState("");

  // Add Clinician Form State
  const [showAddMemberForm, setShowAddMemberForm] = useState(false);
  const [addMode, setAddMode] = useState<"single" | "bulk">("single");
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newRole, setNewRole] = useState("EM Resident");
  // Personal invite links made by "Add clinician" / bulk add in this visit (Teams audit H5).
  const [personalInviteLinks, setPersonalInviteLinks] = useState<{ name: string; email: string; link: string }[]>([]);
  const [copiedInviteEmail, setCopiedInviteEmail] = useState("");
  const [newShift, setNewShift] = useState("morning");
  const [bulkEmailsText, setBulkEmailsText] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [successMsg, setSuccessMsg] = useState("");
  const [copiedLink, setCopiedLink] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  // Workplace Settings State
  const [workplaceInput, setWorkplaceInput] = useState(hospitalName || profile.workplaceName || profile.hospital || "");
  const [teamNameInput, setTeamNameInput] = useState(profile.teamName || "EM Trauma Response Core");
  const [departmentInput, setDepartmentInput] = useState(profile.department || "Emergency & Trauma Medicine");
  const [teamColorInput, setTeamColorInput] = useState<"emerald" | "blue" | "indigo" | "violet">(profile.teamColor || "blue");
  const [bedCapacityInput, setBedCapacityInput] = useState<number>(
    typeof erPhysicalBedCapacity === "number" && erPhysicalBedCapacity > 0 ? erPhysicalBedCapacity : 30
  );
  const [configSavedNotice, setConfigSavedNotice] = useState(false);
  // P0-6 / P1-6 (15 Dec 2026): Team Settings fill from the live team record until the admin starts typing,
  // and save through the server so every member sees the change.
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsError, setSettingsError] = useState("");
  // Leave team: two-step confirm on the page (no browser pop-up).
  const [confirmLeaveSettings, setConfirmLeaveSettings] = useState(false);
  const [leavingTeam, setLeavingTeam] = useState(false);
  // Member card actions (Team Admin / Rota Manager): inline result instead of alert + page reload.
  const [memberActionBusy, setMemberActionBusy] = useState<string | null>(null);
  const [memberActionError, setMemberActionError] = useState<{ id: string; msg: string } | null>(null);

  useEffect(() => {
    if (typeof erPhysicalBedCapacity === "number" && erPhysicalBedCapacity > 0 && !settingsDirty) {
      setBedCapacityInput(erPhysicalBedCapacity);
    }
  }, [erPhysicalBedCapacity, settingsDirty]);

  // Sandbox Simulator State

  // Calendar sync modal state
  const [isCalendarModalOpen, setIsCalendarModalOpen] = useState(false);
  const [calendarModalConfig, setCalendarModalConfig] = useState<{
    defaultEventType: "shift" | "audit" | "handover";
    initialTitle: string;
    initialDescription: string;
    initialStartTime: string;
    initialEndTime: string;
  }>({
    defaultEventType: "shift",
    initialTitle: `ER Duty Shift — ${profile.hospital || "Hospital"}`,
    initialDescription: `Assigned duty shift for Dr. ${profile.name} at ${profile.hospital || "Emergency Department"}.`,
    initialStartTime: "08:00",
    initialEndTime: "14:00",
  });

  const userEmailLower = profile.email.toLowerCase().trim();
  const isPlatformAdmin = userEmailLower === "varahgrp@gmail.com";

  // CORE PRODUCT RULE:
  // Professional role != Team membership.
  // Team authorization role exists ONLY when there is a valid, active, verified team_members document.
  const myCanonicalMember = teamMembers.find(
    (m) =>
      (m.email || "").toLowerCase().trim() === userEmailLower ||
      (auth.currentUser && (m.uid === auth.currentUser.uid || m.id === auth.currentUser.uid))
  );

  const isTeamMember = isPlatformAdmin || Boolean(
    myCanonicalMember &&
    isActiveMembershipStatus(myCanonicalMember.status)
  );

  const isUserTeamAdmin = isPlatformAdmin || Boolean(
    myCanonicalMember &&
    isActiveMembershipStatus(myCanonicalMember.status) &&
    (
      myCanonicalMember.isTeamAdmin === true ||
      myCanonicalMember.teamRole === "admin" ||
      myCanonicalMember.isAdmin === true ||
      (myCanonicalMember.membershipVerified === true && ["hod", "hod / department lead", "hod / shift lead"].includes(
        String(myCanonicalMember.role || "").trim().toLowerCase()
      ))
    )
  );

  const isCanonicalTeamMember = isTeamMember;
  const isUserHOD = isUserTeamAdmin;

  // P1-6: fill Team Settings from the team record once it loads (and when another admin changes it),
  // but never overwrite what this admin is typing.
  const memberTeamName = String(myCanonicalMember?.teamName || "");
  const memberHospitalName = String(myCanonicalMember?.hospitalName || myCanonicalMember?.hospital || "");
  const memberDepartment = String(myCanonicalMember?.department || "");
  useEffect(() => {
    if (settingsDirty) return;
    if (memberTeamName) setTeamNameInput(memberTeamName);
    if (memberHospitalName) setWorkplaceInput(memberHospitalName);
    if (memberDepartment) setDepartmentInput(memberDepartment);
  }, [memberTeamName, memberHospitalName, memberDepartment, settingsDirty]);

  // TEAM-10 (2 Dec 2026): before offering "Create / Join team", read this doctor's own membership.
  // A network or server error must never look like "no team" (that invited a duplicate team).
  const [selfCheck, setSelfCheck] = useState<"checking" | "none" | "pending" | "active" | "error">("checking");
  const [selfCheckRun, setSelfCheckRun] = useState(0);
  const [pendingTeamName, setPendingTeamName] = useState("");
  const [pendingCancelBusy, setPendingCancelBusy] = useState(false);
  const [pendingCancelError, setPendingCancelError] = useState("");
  useEffect(() => {
    if (isCanonicalTeamMember) { setSelfCheck("active"); return; }
    const u = auth.currentUser;
    if (!u) { setSelfCheck("none"); return; }
    let cancelled = false;
    setSelfCheck("checking");
    getDoc(doc(db, "team_members", u.uid))
      .then((snap) => {
        if (cancelled) return;
        if (!snap.exists()) { setSelfCheck("none"); return; }
        const st = String(snap.data()?.status || "");
        if (isPendingApprovalStatus(st)) {
          const d = snap.data() || {};
          setPendingTeamName(String(d.teamName || d.hospitalName || d.hospital || ""));
          setSelfCheck("pending");
        }
        else if (isActiveMembershipStatus(st) && snap.data()?.membershipVerified === true) setSelfCheck("active");
        else setSelfCheck("none");
      })
      .catch(() => { if (!cancelled) setSelfCheck("error"); });
    return () => { cancelled = true; };
  }, [isCanonicalTeamMember, selfCheckRun]);

  // Requirement E: Rota manager is a separate permission from HOD and Team Admin
  const isRotaManager = isPlatformAdmin || Boolean(
    myCanonicalMember &&
    isActiveMembershipStatus(myCanonicalMember.status) &&
    (
      myCanonicalMember.isRotaManager === true ||
      myCanonicalMember.rotaManager === true ||
      isUserTeamAdmin
    )
  );

  // ROTA-01: the same people the server and Firestore rules allow (Team Admin, HOD, Rota Manager).
  const canEditShifts = isRotaManager || isUserTeamAdmin;
  const saveShiftTimings = async (next: any[], baseShifts: any[]) => {
    if (!onUpdateShifts) throw new Error("Saving is not available here.");
    await onUpdateShifts(next, baseShifts); // rejects on failure — the editor shows the reason (ROTA-08)
  };
  // ROTA-09: a doctor whose shift is unknown or deleted is shown as "Shift not set", never as the first shift.
  const UNSET_SHIFT = { id: "__unset", name: "Shift not set", time: "", color: "text-slate-500 bg-slate-50 border-slate-200 dark:text-slate-400 dark:bg-slate-400/10 dark:border-slate-400/20" };
  // P1-5 (15 Dec 2026): "on duty" only for a real working shift of this team. An empty, unknown
  // (e.g. old "Active") or off-duty shift is never counted as on duty.
  const isWorkingShift = (shiftId: unknown): boolean => {
    const id = String(shiftId || "");
    if (!id || id === "off") return false;
    const s: any = activeShifts.find((x: any) => x.id === id);
    return Boolean(s) && s.offDuty !== true;
  };
  const isKnownShift = (shiftId: unknown): boolean => activeShifts.some((x: any) => x.id === String(shiftId || ""));

  const isInstitutionalVerified = Boolean(
    myCanonicalMember &&
    myCanonicalMember.membershipVerified === true &&
    myCanonicalMember.verificationStatus === "verified"
  );

  // Individual Workspace Transition States (Option 1 & Option 2)
  const [showCreateTeamModal, setShowCreateTeamModal] = useState(false);
  const [newTeamName, setNewTeamName] = useState(profile.workplaceName ? `${profile.workplaceName} Emergency Team` : "");
  const [newHospitalName, setNewHospitalName] = useState(profile.workplaceName || profile.hospital || "");
  const [newDepartmentName, setNewDepartmentName] = useState(profile.department || "Emergency Medicine");
  const [newBedCapacity, setNewBedCapacity] = useState<number>(
    typeof erPhysicalBedCapacity === "number" && erPhysicalBedCapacity > 0 ? erPhysicalBedCapacity : 30
  );
  const [isCreatingTeam, setIsCreatingTeam] = useState(false);
  const [createTeamError, setCreateTeamError] = useState<string | null>(null);
  const [teamCreatedSuccessNotice, setTeamCreatedSuccessNotice] = useState<string | null>(null);
  const [inviteCopiedNotice, setInviteCopiedNotice] = useState<string | null>(null);
  const [approvalRoles, setApprovalRoles] = useState<Record<string, string>>({});
  const [approvalAdminStatus, setApprovalAdminStatus] = useState<Record<string, boolean>>({});

  const [showJoinModal, setShowJoinModal] = useState(false);
  const [joinTokenInput, setJoinTokenInput] = useState("");
  const [isJoiningTeam, setIsJoiningTeam] = useState(false);
  const [joinTeamError, setJoinTeamError] = useState<string | null>(null);

  const handleCreateHospitalWorkspaceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateTeamError(null);
    const cleanHospital = newHospitalName.trim();
    if (!cleanHospital || cleanHospital.length < 2) {
      setCreateTeamError("Please enter a valid hospital or workplace name (at least 2 characters).");
      return;
    }
    const cleanTeam = newTeamName.trim() || `${cleanHospital} Emergency Team`;
    const cleanDept = newDepartmentName.trim() || "Emergency Medicine";
    const rawCap = Number(newBedCapacity);
    if (isNaN(rawCap) || !Number.isInteger(rawCap) || rawCap < 1 || rawCap > 1000) {
      setCreateTeamError("ER Physical Bed Capacity must be a whole number between 1 and 1000.");
      return;
    }
    const cap = rawCap;

    setIsCreatingTeam(true);
    try {
      await createHospitalWorkspace(
        cleanHospital,
        cleanDept,
        cap,
        cleanTeam,
        profile.displayRole || profile.role
      );
        try { sessionStorage.setItem("ermate_open_rota", "1"); } catch { /* ignore */ }
      setShowCreateTeamModal(false);

      setTeamCreatedSuccessNotice("Your team has been created.");
      setTimeout(() => setTeamCreatedSuccessNotice(null), 5000);
      window.location.reload();
    } catch (err: any) {
      setCreateTeamError(err?.message || "Failed to create team workspace.");
    } finally {
      setIsCreatingTeam(false);
    }
  };

  const handleAcceptInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setJoinTeamError(null);
    if (!joinTokenInput.trim()) {
      setJoinTeamError("Please enter a valid invitation code or link.");
      return;
    }
    setIsJoiningTeam(true);
    try {
      const res = await requestToJoinTeam(joinTokenInput.trim(), profile.displayRole || profile.role);
      setShowJoinModal(false);
      alert(res.message || "Join request sent. Waiting for Admin approval.");
      window.location.reload();
    } catch (err: any) {
      setJoinTeamError(err?.message || "Failed to submit join request.");
    } finally {
      setIsJoiningTeam(false);
    }
  };

  const handleVerifyTeamInstitution = async () => {
    if (!isPlatformAdmin) return;
    const teamId = myCanonicalMember?.teamId || myCanonicalMember?.hospitalId || workplaceInput;
    if (!teamId) return;
    try {
      const res = await verifyTeamInstitution(teamId, true);
      alert(res.message || "Team has been institutionally verified.");
      window.location.reload();
    } catch (e: any) {
      alert(e.message || "Failed to verify institution.");
    }
  };
  const handleActivateWaitingTeams = async () => {
    if (!isPlatformAdmin) return;
    try {
      const preview = await activateWaitingTeams(false);
      if (!preview.waitingMembers) {
        alert("No teams are waiting. Nothing to activate.");
        return;
      }
      const ok = window.confirm(`${preview.waitingMembers} member(s) in ${preview.waitingTeams} team(s) are waiting. Activate them all?`);
      if (!ok) return;
      const done = await activateWaitingTeams(true);
      alert(`Activated ${done.activatedMembers} member(s) in ${done.activatedTeams} team(s).`);
      window.location.reload();
    } catch (e: any) {
      alert(e.message || "Failed to activate waiting teams.");
    }
  };
  type InviteGenerationStatus = "idle" | "loading" | "success" | "error";
  const [inviteStatus, setInviteStatus] = useState<InviteGenerationStatus>("idle");
  const [inviteGenerationError, setInviteGenerationError] = useState<string | null>(null);
  const [generatedLink, setGeneratedLink] = useState<string>("");

  const activeHospitalName = (workplaceInput || profile.workplaceName || profile.hospital || "Emergency Department").trim();

  const resolveCanonicalHospitalScope = useCallback(async (): Promise<{ hospitalId?: string; hospitalName?: string }> => {
    if (!auth.currentUser) {
      throw new Error("Not authenticated");
    }

    const user = auth.currentUser;
    const userEmail = (user.email || "").trim().toLowerCase();
    const isPlatformAdmin = userEmail === "varahgrp@gmail.com";

    let canonicalHospitalId: string | undefined;
    let canonicalHospitalName: string | undefined;

    // 1. Resolve from canonical team_members/{uid}
    const memberSnap = await getDoc(doc(db, "team_members", user.uid));
    if (memberSnap.exists()) {
      const memberData = memberSnap.data() as any;
      const status = String(memberData.status || "");
      const isMemberAdmin = memberData.isTeamAdmin === true || memberData.teamRole === "admin" || memberData.isAdmin === true || ["hod", "hod / department lead", "hod / shift lead"].includes(String(memberData.role || "").toLowerCase());

      if (memberData.teamId && String(memberData.teamId).trim()) {
        canonicalHospitalId = String(memberData.teamId).trim();
        canonicalHospitalName = String(memberData.teamName || memberData.hospitalName || memberData.hospital || "").trim();
      } else if (memberData.hospitalId && String(memberData.hospitalId).trim()) {
        canonicalHospitalId = String(memberData.hospitalId).trim();
        canonicalHospitalName = String(memberData.hospitalName || memberData.hospital || "").trim();
      } else if (memberData.hospital && String(memberData.hospital).trim()) {
        canonicalHospitalId = String(memberData.hospital).trim();
        canonicalHospitalName = String(memberData.hospital).trim();
      }

      if (!isPlatformAdmin) {
        if (!isActiveMembershipStatus(status) || !isMemberAdmin) {
          throw new Error("Only Team Admins can generate invitations.");
        }
      }
    } else if (!isPlatformAdmin) {
      throw new Error("Only Team Admins can generate invitations.");
    }

    // 2. If platform admin, resolve from users/{uid} if not found in team_members
    if (isPlatformAdmin && (!canonicalHospitalId || !canonicalHospitalName)) {
      const userSnap = await getDoc(doc(db, "users", user.uid));
      if (userSnap.exists()) {
        const userData = userSnap.data() as any;
        if (userData.hospitalId && (userData.hospital || userData.hospitalName)) {
          canonicalHospitalId = String(userData.hospitalId).trim();
          canonicalHospitalName = String(userData.hospital || userData.hospitalName).trim();
        }
      }
    }

    if (isPlatformAdmin && (!canonicalHospitalId || !canonicalHospitalName)) {
      throw new Error("Platform admin invites require a valid hospital workspace.");
    }

    return { hospitalId: canonicalHospitalId, hospitalName: canonicalHospitalName };
  }, []);

  const handleGenerateInvite = useCallback(async (opts?: { noCreateAfterRevoke?: boolean }) => {
    if (!auth.currentUser) {
      setInviteStatus("error");
      setInviteGenerationError("Not authenticated");
      return;
    }

    setInviteStatus("loading");
    setInviteGenerationError(null);

    try {
      const scope = await resolveCanonicalHospitalScope();
      const res = await createTeamInvite({
        hospitalId: scope.hospitalId,
        hospitalName: scope.hospitalName,
        role: "resident",
        noCreateAfterRevoke: opts?.noCreateAfterRevoke === true
      });

      if (res?.link) {
        setGeneratedLink(res.link);
        setInviteStatus("success");
        setInviteGenerationError(null);
      } else if (opts?.noCreateAfterRevoke) {
        // The admin revoked the link earlier: show "No active link. Tap New link." — don't make one.
        setGeneratedLink("");
        setInviteStatus("success");
        setInviteGenerationError(null);
      } else {
        throw new Error("Failed to generate invitation link.");
      }
    } catch (err: any) {
      const message = err?.message || "Could not generate invitation.";
      setInviteStatus("error");
      setInviteGenerationError(message);
      setGeneratedLink("");
    }
  }, [resolveCanonicalHospitalScope]);

  // Make one starter link for Team Admins only, once. After a Revoke the admin
  // decides when to make the next link (no surprise re-creation).
  const inviteAutoTriedRef = useRef(false);
  useEffect(() => {
    if (auth.currentUser && isUserTeamAdmin && inviteStatus === "idle" && !inviteAutoTriedRef.current) {
      inviteAutoTriedRef.current = true;
      // TEAM-A03: opening the Team screen only fetches the current link; never re-creates a revoked one.
      handleGenerateInvite({ noCreateAfterRevoke: true });
    }
  }, [handleGenerateInvite, inviteStatus, isUserTeamAdmin]);

  const handleCopyLink = () => {
    if (!generatedLink) return;
    navigator.clipboard.writeText(generatedLink);
    setCopiedLink(true);
    setInviteCopiedNotice("Invitation link copied.");
    setTimeout(() => {
      setCopiedLink(false);
      setInviteCopiedNotice(null);
    }, 3000);
  };

  const handleRegenerateInvite = async () => {
    if (!auth.currentUser) return;
    setInviteStatus("loading");
    setInviteGenerationError(null);
    try {
      const scope = await resolveCanonicalHospitalScope();
      const res = await regenerateTeamInvite(scope.hospitalId);
      if (res?.link) {
        setGeneratedLink(res.link);
        setInviteStatus("success");
      }
    } catch (err: any) {
      setInviteStatus("error");
      setInviteGenerationError(err?.message || "Failed to regenerate invitation link.");
    }
  };

  const handleRevokeInvite = async () => {
    if (!generatedLink) return;
    const token = generatedLink.replace(/^.*\/join\//, "").replace(/^.*\/invite\//, "");
    try {
      await revokeTeamInvite(token);
      setGeneratedLink("");
      setInviteStatus("idle");
    } catch (err: any) {
      setInviteStatus("error");
      setInviteGenerationError(err?.message || "Failed to revoke invitation link.");
    }
  };

  const handleShareLink = async () => {
    if (!generatedLink) return;
    if (typeof navigator !== "undefined" && navigator.share) {
      try {
        await navigator.share({
          title: `Join ${activeHospitalName} Team on ErMate`,
          text: `Share this secure link with clinicians who have already been added to your team:`,
          url: generatedLink,
        });
        return;
      } catch (err) {
        // Fallback to copy if user dismisses or share fails
      }
    }
    handleCopyLink();
  };

  const handleWhatsAppShare = () => {
    if (!generatedLink) return;
    const shareText = `Join the Emergency Department team at ${activeHospitalName} on ErMate: ${generatedLink}`;
    const waUrl = `https://api.whatsapp.com/send?text=${encodeURIComponent(shareText)}`;
    window.open(waUrl, "_blank", "noopener,noreferrer");
  };

  // Add Clinician Submit
  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isUserHOD) {
      setErrorMsg("Only Department Leads / HODs can add team clinicians.");
      return;
    }
    if (!newName.trim() || !newEmail.trim()) {
      setErrorMsg("Please fill in both name and email.");
      return;
    }
    if (!newEmail.includes("@")) {
      setErrorMsg("Please enter a valid email address.");
      return;
    }

    const emailLower = newEmail.toLowerCase().trim();
    if (teamMembers.some(m => m.email.toLowerCase().trim() === emailLower)) {
      setErrorMsg("A team member with this email already exists.");
      return;
    }

    setIsSubmitting(true);
    setErrorMsg("");
    setSuccessMsg("");

    try {
      const link = await onAddMember(newName.trim(), emailLower, newRole, newShift);
      if (typeof link === "string" && link) {
        setPersonalInviteLinks(prev => [{ name: newName.trim(), email: emailLower, link }, ...prev.filter(p => p.email !== emailLower)]);
      }
      setSuccessMsg(`Invite link ready for Dr. ${newName.trim()}. Send it to them below — they join after you approve.`);
      setNewName("");
      setNewEmail("");
      setNewRole("EM Resident");
      setNewShift("morning");
      setTimeout(() => setSuccessMsg(""), 4000);
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to add clinician. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  // Bulk Add Submit
  const handleBulkAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isUserHOD) {
      setErrorMsg("Only Department Leads / HODs can add team clinicians.");
      return;
    }
    const rawEmails = bulkEmailsText
      .split(/[\n,;]+/)
      .map(e => e.trim().toLowerCase())
      .filter(e => e.length > 3 && e.includes("@"));

    if (rawEmails.length === 0) {
      setErrorMsg("Please paste valid email addresses.");
      return;
    }

    const newOnes = rawEmails.filter(email => !teamMembers.some(m => m.email.toLowerCase() === email));
    if (newOnes.length === 0) {
      setErrorMsg("All provided emails are already on the team.");
      return;
    }

    setIsSubmitting(true);
    setErrorMsg("");
    setSuccessMsg("");

    // One personal link per email. Each is kept and shown (with Copy / WhatsApp); a failure on one
    // email doesn't hide the links already made.
    const made: { name: string; email: string; link: string }[] = [];
    const failedEmails: string[] = [];
    try {
      for (const email of newOnes) {
        const namePart = email.split("@")[0].replace(/[._-]+/g, " ");
        const formattedName = namePart.charAt(0).toUpperCase() + namePart.slice(1);
        try {
          const link = await onAddMember(formattedName, email, newRole, newShift);
          if (typeof link === "string" && link) made.push({ name: formattedName, email, link });
        } catch {
          failedEmails.push(email);
        }
      }
      if (made.length > 0) {
        setPersonalInviteLinks(prev => [...made, ...prev.filter(p => !made.some(m => m.email === p.email))]);
        setSuccessMsg(`${made.length} invite link${made.length > 1 ? "s" : ""} ready. Send each one below — they join after you approve.`);
        setBulkEmailsText("");
      }
      if (failedEmails.length > 0) {
        setErrorMsg(`Could not make a link for: ${failedEmails.join(", ")}.`);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  // P0-6 (15 Dec 2026): Team Settings save through the server (teams, shift settings and every member's
  // record), so the new team name / department / bed capacity reach the whole team.
  const handleSaveTeamSettings = async () => {
    setSettingsError("");
    setConfigSavedNotice(false);
    if (!isUserTeamAdmin) {
      setSettingsError("Only Team Admins can change team settings.");
      return;
    }
    const teamId = String(myCanonicalMember?.teamId || myCanonicalMember?.hospitalId || "").trim();
    if (!teamId) {
      setSettingsError("Your team could not be found. Close and reopen the Team page, then try again.");
      return;
    }
    const name = teamNameInput.replace(/\s+/g, " ").trim();
    const dept = departmentInput.replace(/\s+/g, " ").trim();
    const cap = Number(bedCapacityInput);
    if (name.length < 2 || name.length > 100) { setSettingsError("Team name must be 2–100 characters."); return; }
    if (dept.length < 2 || dept.length > 100) { setSettingsError("Department must be 2–100 characters."); return; }
    if (!Number.isInteger(cap) || cap < 1 || cap > 1000) { setSettingsError("ER bed capacity must be a whole number from 1 to 1000."); return; }

    setSettingsSaving(true);
    try {
      await updateTeamWorkspace(teamId, { teamName: name, department: dept, erPhysicalBedCapacity: cap });
      // Theme colour is a personal display choice (profile only). Its failure never undoes the team save.
      if (onSaveConfig) {
        try { await Promise.resolve(onSaveConfig(name, dept, teamColorInput)); } catch { /* team settings already saved */ }
      }
      setSettingsDirty(false);
      setConfigSavedNotice(true);
      setTimeout(() => setConfigSavedNotice(false), 4000);
    } catch (e: any) {
      setSettingsError(e?.message || "Team settings were not saved. Try again.");
    } finally {
      setSettingsSaving(false);
    }
  };

  // Filter calculations
  // Members list and rota show active members only; pending requests have their own approval list.
  const filteredMembers = teamMembers.filter(m => {
    if (!isActiveMembershipStatus(m.status)) return false;
    const q = searchQuery.toLowerCase();
    const matchesSearch =
      String(m.name || "").toLowerCase().includes(q) ||
      String(m.email || "").toLowerCase().includes(q) ||
      String(m.role || "").toLowerCase().includes(q);
    const matchesShift = shiftFilter === "all" || m.shift === shiftFilter;
    return matchesSearch && matchesShift;
  });

  const joinedMembers = teamMembers.filter(m => isActiveMembershipStatus(m.status));
  const pendingApprovals = teamMembers.filter(m => isPendingApprovalStatus(m.status));
  const pendingInvites = teamMembers.filter(m => !isActiveMembershipStatus(m.status) && !isPendingApprovalStatus(m.status));
  const totalPending = pendingApprovals.length + pendingInvites.length;

  const onDutyMembers = teamMembers.filter(m => isWorkingShift(m.shift) && isActiveMembershipStatus(m.status));
  // Checked-in doctors from the duty board once it has loaded (being on the rota is not "on duty").
  const onDutyCount = boardCounts ? boardCounts.checkedIn : onDutyMembers.length;

  if (!isCanonicalTeamMember && (selfCheck === "checking" || selfCheck === "active" || selfCheck === "error")) {
    return (
      <div id="team-roster-board" className="max-w-4xl mx-auto text-left animate-fade-in">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
          <p className="text-sm font-bold text-slate-900 dark:text-white">
            {selfCheck === "error" ? "Couldn't load your team" : "Loading your team…"}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {selfCheck === "error"
              ? "Check your internet connection and try again. Your team and cases are safe."
              : "This takes a moment. If it doesn't change, tap Try again."}
          </p>
          {selfCheck !== "checking" && (
            <button
              type="button"
              onClick={() => (selfCheck === "active" ? window.location.reload() : setSelfCheckRun((n) => n + 1))}
              className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs rounded-xl"
            >
              Try again
            </button>
          )}
        </div>
      </div>
    );
  }

  // TEAM-10 (re-audit): a doctor whose join request is waiting must not be offered Create / Join.
  if (!isCanonicalTeamMember && selfCheck === "pending") {
    const cancelRequest = async () => {
      if (pendingCancelBusy) return;
      setPendingCancelBusy(true);
      setPendingCancelError("");
      try {
        const token = await auth.currentUser?.getIdToken();
        if (!token) throw new Error("Please sign in again.");
        const res = await fetch("/api/team/cancel-request", { method: "POST", headers: { Authorization: `Bearer ${token}` } });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Could not cancel the request.");
        setSelfCheckRun((n) => n + 1);
      } catch (e: any) {
        setPendingCancelError(e?.message || "Could not cancel the request.");
      } finally {
        setPendingCancelBusy(false);
      }
    };
    return (
      <div id="team-roster-board" className="max-w-4xl mx-auto text-left animate-fade-in">
        <div className="mb-4"><TeamsBetaNote /></div>
        <div className="mb-4"><HowTeamsWorks stage="pending" /></div>
        <div data-testid="team-request-pending" className="bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-900/50 rounded-2xl p-5 space-y-3">
          <p className="text-sm font-bold text-slate-900 dark:text-white">Request sent — waiting for approval</p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {pendingTeamName ? `Your request to join ${pendingTeamName} is waiting for the Team Admin.` : "Your join request is waiting for the Team Admin."}
            {" "}You can keep using ErMate on your own meanwhile.
          </p>
          <div className="flex gap-3">
            <button type="button" onClick={() => setSelfCheckRun((n) => n + 1)} className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs rounded-xl">
              Check again
            </button>
            <button type="button" disabled={pendingCancelBusy} onClick={() => void cancelRequest()} className="px-3.5 py-1.5 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-bold text-xs rounded-xl disabled:opacity-50">
              {pendingCancelBusy ? "Cancelling…" : "Cancel request"}
            </button>
          </div>
          {pendingCancelError && <p className="text-xs text-rose-600">{pendingCancelError}</p>}
        </div>
      </div>
    );
  }

  if (!isCanonicalTeamMember) {
    return (
      <div id="team-roster-board" className="space-y-6 text-slate-800 dark:text-slate-100 max-w-4xl mx-auto text-left animate-fade-in">
             {/* Plain-words "Work as a team" (replaces the Individual Workspace + Transition cards) */}
        <div className="mb-4"><TeamsBetaNote /></div>
        <HowTeamsWorks stage="independent" />
        <div data-testid="team-unlock-hint">
          <TeamStartCard role={profile?.displayRole || profile?.role} hospitalKey={String(profile?.hospitalDirectoryId || profile?.hospital || "")} onCreate={() => setShowCreateTeamModal(true)} onJoin={() => setShowJoinModal(true)} />
        </div>

        {/* Modal: Create Team Workspace */}
        {showCreateTeamModal && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl">
              <div className="flex justify-between items-center">
                <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Building2 className="w-4 h-4 text-indigo-500" />
                  Create Team Workspace
                </h3>
                <button
                  type="button"
                  onClick={() => setShowCreateTeamModal(false)}
                  className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleCreateHospitalWorkspaceSubmit} className="space-y-3.5">
                {createTeamError && (
                  <div className="p-3 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs rounded-xl flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{createTeamError}</span>
                  </div>
                )}

                <div className="space-y-1">
                  <label className="text-xs font-bold text-slate-700 dark:text-slate-300 font-mono">
                    Hospital or Workplace Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={newHospitalName}
                    onChange={(e) => {
                      const val = e.target.value;
                      setNewHospitalName(val);
                      if (!newTeamName || newTeamName.endsWith("Emergency Team")) {
                        setNewTeamName(val ? `${val} Emergency Team` : "");
                      }
                    }}
                    placeholder="e.g. City General Hospital"
                    className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-bold text-slate-700 dark:text-slate-300 font-mono">
                    Team Name (Display Name)
                  </label>
                  <input
                    type="text"
                    value={newTeamName}
                    onChange={(e) => setNewTeamName(e.target.value)}
                    placeholder="e.g. City General ER Team"
                    className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-bold text-slate-700 dark:text-slate-300 font-mono">
                    Department
                  </label>
                  <input
                    type="text"
                    value={newDepartmentName}
                    onChange={(e) => setNewDepartmentName(e.target.value)}
                    placeholder="e.g. Emergency & Trauma Medicine"
                    className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between items-center">
                    <label className="text-xs font-bold text-slate-700 dark:text-slate-300 font-mono">
                      ER Physical Bed Capacity (1-1000) *
                    </label>
                    <span className="text-[10px] font-mono text-emerald-600 dark:text-emerald-400 font-bold">
                      Canonical MATE Bed Limit
                    </span>
                  </div>
                  <input
                    type="number"
                    min="1"
                    max="1000"
                    step="1"
                    required
                    value={newBedCapacity}
                    onChange={(e) => {
                      const val = e.target.value;
                      setNewBedCapacity(val === '' ? ('' as any) : Number(val));
                    }}
                    className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500 font-mono"
                  />
                  <p className="text-[10px] text-slate-400 dark:text-slate-500">
                    Used by MATE for bed availability and active department census.
                  </p>
                </div>

                <div className="flex gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowCreateTeamModal(false)}
                    className="flex-1 py-2.5 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold text-xs rounded-xl cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isCreatingTeam}
                    className="flex-1 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-bold text-xs rounded-xl shadow-xs transition-all cursor-pointer flex items-center justify-center gap-2"
                  >
                    {isCreatingTeam ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                    <span>{isCreatingTeam ? "Creating..." : "Create Team"}</span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Modal: Join Hospital Team */}
        {showJoinModal && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl">
              <div className="flex justify-between items-center">
                <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Link className="w-4 h-4 text-indigo-500" />
                  Join Hospital Team
                </h3>
                <button
                  type="button"
                  onClick={() => setShowJoinModal(false)}
                  className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleAcceptInviteSubmit} className="space-y-4">
                {joinTeamError && (
                  <div className="p-3 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs rounded-xl flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{joinTeamError}</span>
                  </div>
                )}

                <div className="space-y-1">
                  <label className="text-xs font-bold text-slate-700 dark:text-slate-300 font-mono">
                    Invitation Token or Link *
                  </label>
                  <input
                    type="text"
                    required
                    value={joinTokenInput}
                    onChange={(e) => setJoinTokenInput(e.target.value)}
                    placeholder="Paste inv_... or https://ermate.in/join/..."
                    className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500 font-mono"
                  />
                </div>

                <div className="flex gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowJoinModal(false)}
                    className="flex-1 py-2.5 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold text-xs rounded-xl cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isJoiningTeam}
                    className="flex-1 py-2.5 bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-950 font-bold text-xs rounded-xl shadow-xs transition-all cursor-pointer flex items-center justify-center gap-2"
                  >
                    {isJoiningTeam ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                    <span>{isJoiningTeam ? "Joining..." : "Join Team"}</span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div id="team-roster-board" className="space-y-5 text-slate-800 dark:text-slate-100 max-w-7xl mx-auto">
      
      {/* Team status: a calm line. The team works; only the hospital badge is pending. */}
      {!isInstitutionalVerified && (
        <div
          data-testid="team-status-line"
          className="rounded-2xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
        >
          <div className="text-xs text-emerald-900 dark:text-emerald-200">
            {myCanonicalMember?.membershipVerified === true ? (
              <>
                <strong>Your team is active.</strong> Members, rota and shifts are ready. The hospital badge is added later by the ErMate team.
              </>
            ) : (
              <>
                <strong>Your team is being activated.</strong> Close and reopen ErMate in a minute. If this stays, contact ErMate support.
              </>
            )}
          </div>
          {isPlatformAdmin && (
            <div className="flex flex-wrap gap-2 shrink-0">
              <button
                type="button"
                onClick={handleVerifyTeamInstitution}
                className="min-h-[40px] px-3 py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded-xl cursor-pointer"
              >
                Verify Institution
              </button>
              <button
                type="button"
                data-testid="activate-waiting-teams"
                onClick={handleActivateWaitingTeams}
                className="min-h-[40px] px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl cursor-pointer"
              >
                Activate all waiting teams
              </button>
            </div>
          )}
        </div>
      )}

      {/* ======================================================== */}
      {/* TOP-LEVEL 4-SECTION NAVIGATION BAR (MOBILE-FIRST)        */}
       {/* 1. OVERVIEW  2. MEMBERS  3. ROTA  4. SETTINGS            */}
      {/* ======================================================== */}
      {activeTab === "home" ? (
        <>
        <div className="mb-4"><TeamsBetaNote /></div>
        <div className="mb-4"><HowTeamsWorks stage={canEditShifts ? "admin" : "member"} /></div>
        <TeamHomeView
          teamName={myCanonicalMember?.teamName || profile.teamName || ""}
          hospitalName={myCanonicalMember?.hospitalName || myCanonicalMember?.hospital || profile.hospital || ""}
          department={myCanonicalMember?.department || profile.department || ""}
          bedCapacity={erPhysicalBedCapacity}
          memberCount={teamMembers.filter((m) => isActiveMembershipStatus(m.status)).length}
          pendingCount={pendingApprovals.length}
          canEditRota={isRotaManager || isUserTeamAdmin}
          onEditProfile={onEditProfile}
          onEditHospital={onEditHospital}
          onEditTeam={() => setActiveTab("settings")}
          onEditShiftTimings={() => {
            setActiveTab("rota");
            if (isRotaManager || isUserTeamAdmin) setShowShiftManagerModal(true);
          }}
          onSyncRota={() => setActiveTab("rota")}
          onOpenMembers={() => setActiveTab("members")}
                    onLeaveTeam={onLeaveTeam}
          isLead={isUserTeamAdmin}
        />
        </>
      ) : (
        <button
          type="button"
          data-testid="team-back-home"
          onClick={() => setActiveTab("home")}
          className="min-h-[40px] text-xs font-bold text-indigo-600 dark:text-indigo-400 cursor-pointer"
        >
          ‹ Team
        </button>
      )}
      {activeTab !== "home" && (
      <div className="flex items-center gap-1.5 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-2xl border border-slate-200/80 dark:border-slate-700/80 shadow-xs overflow-x-auto no-scrollbar">
        <button
          type="button"
          onClick={() => setActiveTab("overview")}
          className={`flex-1 min-w-[90px] py-2 px-3 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
            activeTab === "overview"
              ? "bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs font-black"
              : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
          }`}
        >
          <LayoutDashboard className="w-3.5 h-3.5 shrink-0" />
          <span>Overview</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("members")}
          className={`flex-1 min-w-[90px] py-2 px-3 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
            activeTab === "members"
              ? "bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs font-black"
              : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
          }`}
        >
          <Users className="w-3.5 h-3.5 shrink-0" />
          <span>Members</span>
          {teamMembers.length > 0 && (
            <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300 font-mono">
              {teamMembers.length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("rota")}
          className={`flex-1 min-w-[90px] py-2 px-3 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
            activeTab === "rota"
              ? "bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs font-black"
              : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
          }`}
        >
          <Calendar className="w-3.5 h-3.5 shrink-0" />
          <span>Rota</span>
          {onDutyCount > 0 && (
            <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400 font-mono font-bold">
              {onDutyCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("settings")}
          className={`flex-1 min-w-[90px] py-2 px-3 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
            activeTab === "settings"
              ? "bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs font-black"
              : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
          }`}
        >
          <Settings className="w-3.5 h-3.5 shrink-0" />
          <span>Settings</span>
          {pendingApprovals.length > 0 && (
            <span className="text-[10px] w-4 h-4 rounded-full bg-amber-500 text-white font-bold flex items-center justify-center">
              !
            </span>
          )}
        </button>
      </div>
)}

      {/* ======================================================== */}
      {/* 1. OVERVIEW (DEFAULT SCREEN)                             */}
      {/* ======================================================== */}
      {activeTab === "overview" && (
        <div className="space-y-6 animate-fade-in">
          
          {/* Header Card */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 md:p-6 shadow-xs flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
            <div className="space-y-1">
              <span className="text-[10px] font-black uppercase tracking-widest text-indigo-600 dark:text-indigo-400 font-mono">
                TEAM
              </span>
              <h2 className="text-xl md:text-2xl font-black text-slate-900 dark:text-white tracking-tight">
                {activeHospitalName}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">
                {joinedMembers.length} clinicians · {onDutyCount} {boardCounts ? "checked in" : "on duty"}
              </p>
            </div>

            {/* Primary Actions — Team Admins only (P1-7) */}
            {isUserTeamAdmin && (
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => {
                  setActiveTab("members");
                  setShowAddMemberForm(true);
                }}
                className="flex-1 sm:flex-initial px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold text-xs rounded-xl shadow-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>+ Add Clinician</span>
              </button>
              <button
                type="button"
                onClick={() => setShowInviteModal(true)}
                className="flex-1 sm:flex-initial px-4 py-2 bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-950 font-extrabold text-xs rounded-xl shadow-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Share2 className="w-3.5 h-3.5" />
                <span>Invite Team</span>
              </button>
            </div>
            )}
          </div>

          {/* 4 Summary Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
            {/* 1. Members */}
            <div 
              onClick={() => setActiveTab("members")}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-1 shadow-xs hover:border-indigo-300 dark:hover:border-indigo-800 transition-all cursor-pointer group"
            >
              <div className="flex justify-between items-center text-slate-400">
                <span className="text-[10px] font-bold uppercase font-mono tracking-wider">Members</span>
                <Users className="w-4 h-4 text-indigo-500 group-hover:scale-110 transition-transform" />
              </div>
              <div className="text-2xl font-black text-slate-900 dark:text-white">
                {joinedMembers.length}
              </div>
              <p className="text-[10.5px] text-slate-500 dark:text-slate-400 font-mono">
                {teamMembers.length} allowlisted seats
              </p>
            </div>

            {/* 2. Pending Invitations */}
            <div 
              onClick={() => setActiveTab("members")}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-1 shadow-xs hover:border-amber-300 dark:hover:border-amber-800 transition-all cursor-pointer group"
            >
              <div className="flex justify-between items-center text-slate-400">
                <span className="text-[10px] font-bold uppercase font-mono tracking-wider">Pending Invitations</span>
                <Clock className="w-4 h-4 text-amber-500 group-hover:scale-110 transition-transform" />
              </div>
              <div className="text-2xl font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                <span>{totalPending}</span>
                {pendingApprovals.length > 0 && (
                  <span className="text-[10px] bg-amber-100 text-amber-700 px-1.5 py-0.2 rounded font-bold uppercase font-mono animate-pulse">
                    {pendingApprovals.length} Approval
                  </span>
                )}
              </div>
              <p className="text-[10.5px] text-slate-500 dark:text-slate-400 font-mono">
                {totalPending > 0 ? "Awaiting join / approval" : "All verified"}
              </p>
            </div>

            {/* 3. On Duty Now */}
            <div 
              onClick={() => setActiveTab("rota")}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-1 shadow-xs hover:border-emerald-300 dark:hover:border-emerald-800 transition-all cursor-pointer group"
            >
              <div className="flex justify-between items-center text-slate-400">
                <span className="text-[10px] font-bold uppercase font-mono tracking-wider">On Duty Now</span>
                <Activity className="w-4 h-4 text-emerald-500 group-hover:scale-110 transition-transform" />
              </div>
              <div className="text-2xl font-black text-slate-900 dark:text-white flex items-center gap-2">
                <span>{onDutyCount}</span>
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              </div>
              <p className="text-[10.5px] text-slate-500 dark:text-slate-400 font-mono">
                {boardCounts ? `Checked in · ${boardCounts.scheduledNow} scheduled` : "Active clinical shift"}
              </p>
            </div>

            {/* 4. Configured Shifts */}
            <div 
              onClick={() => setActiveTab("rota")}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-1 shadow-xs hover:border-purple-300 dark:hover:border-purple-800 transition-all cursor-pointer group"
            >
              <div className="flex justify-between items-center text-slate-400">
                <span className="text-[10px] font-bold uppercase font-mono tracking-wider">Configured Shifts</span>
                <Calendar className="w-4 h-4 text-purple-500 group-hover:scale-110 transition-transform" />
              </div>
              <div className="text-2xl font-black text-slate-900 dark:text-white">
                {activeShifts.length}
              </div>
              <p className="text-[10.5px] text-slate-500 dark:text-slate-400 font-mono">
                Universal shift slots
              </p>
            </div>
          </div>

          {/* Duty board — scheduled (rota) vs checked in (actual) */}
          <DutyBoard onCounts={setBoardCounts} />
          {/* Part 2B: saved team notifications + reminder settings */}
          <TeamNotifications />

          {/* Pending Approval Alert if any */}
          {isUserHOD && pendingApprovals.length > 0 && (
            <div className="bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/40 rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-xs">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-amber-500/20 text-amber-600 rounded-xl">
                  <ShieldAlert className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="text-xs font-bold text-amber-900 dark:text-amber-300">
                    {pendingApprovals.length} doctor{pendingApprovals.length > 1 ? "s" : ""} waiting for your approval
                  </h4>
                  <p className="text-[11px] text-amber-700/80 dark:text-amber-400 font-mono">
                    Verify and approve registration to grant access to the department roster.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab("members")}
                className="px-3.5 py-1.5 bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs rounded-xl shadow-xs transition-all cursor-pointer shrink-0"
              >
                Review Requests →
              </button>
            </div>
          )}

          {/* TODAY'S TEAM */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 md:p-6 space-y-4 shadow-xs">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-sm font-black text-slate-900 dark:text-white uppercase font-mono tracking-wider flex items-center gap-2">
                  <span>TODAY'S TEAM</span>
                  <span className="text-[10px] bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 px-2 py-0.5 rounded-full font-bold">
                    {joinedMembers.length} Clinicians
                  </span>
                </h3>
                <p className="text-[11px] text-slate-400">Current assigned shift and on-call active status</p>
              </div>

              <button
                type="button"
                onClick={() => setActiveTab("rota")}
                className="text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1 cursor-pointer"
              >
                <span>Full Shift Schedule</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Clinician Rows */}
            {joinedMembers.length === 0 ? (
              <div className="py-10 text-center space-y-2 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
                <UserX className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
                <p className="text-xs font-bold text-slate-600 dark:text-slate-300">No active clinicians on the team yet</p>
                <p className="text-[11px] text-slate-400 max-w-sm mx-auto">
                  Add doctors using the directory or share your team invitation link.
                </p>
                {isUserTeamAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab("members");
                    setShowAddMemberForm(true);
                  }}
                  className="mt-2 px-3.5 py-1.5 bg-indigo-600 text-white rounded-xl text-xs font-bold"
                >
                  + Add First Clinician
                </button>
                )}
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {joinedMembers.map((member) => {
                  const isSelf = member.email.toLowerCase().trim() === userEmailLower;
                  const shiftObj = activeShifts.find(s => s.id === member.shift) || UNSET_SHIFT;
                  const isOnDuty = isWorkingShift(member.shift);

                  return (
                    <div
                      key={member.id}
                      className="py-3 sm:py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 transition-all hover:bg-slate-50/50 dark:hover:bg-slate-800/30 px-2 rounded-xl"
                    >
                      <div className="flex items-center gap-3">
                        {/* Avatar Initial with Status Dot */}
                        <div className="relative">
                          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-500/20 to-purple-500/20 text-indigo-600 dark:text-indigo-400 font-black text-xs flex items-center justify-center border border-indigo-200/50 dark:border-indigo-500/20">
                            {member.name.charAt(0).toUpperCase()}
                          </div>
                          {isOnDuty && (
                            <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 bg-emerald-500 rounded-full border-2 border-white dark:border-slate-900" />
                          )}
                        </div>

                        <div>
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-extrabold text-slate-900 dark:text-white">
                              Dr {member.name}
                            </span>
                            {isSelf && (
                              <span className="text-[8.5px] bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-400 font-mono font-bold px-1.5 py-0.2 rounded border border-indigo-200 dark:border-indigo-800">
                                You
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {member.role}
                          </p>
                        </div>
                      </div>

                      {/* Shift & Duty Badge */}
                      <div className="flex items-center gap-2 self-start sm:self-center">
                        <span className={`text-[11px] font-bold font-mono px-2.5 py-1 rounded-xl border ${shiftObj.color}`}>
                          {shiftObj.name} · {isOnDuty ? "On Duty" : "Off Duty"}
                        </span>
                        
                        {isOnDuty ? (
                          <span className="text-[10px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-900 px-2 py-0.5 rounded-full inline-flex items-center gap-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                            On Duty
                          </span>
                        ) : (
                          <span className="text-[10px] font-bold bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400 px-2 py-0.5 rounded-full">
                            Off
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

        </div>
      )}

      {/* ======================================================== */}
      {/* 2. MEMBERS (MEMBER DIRECTORY & INVITATIONS)               */}
      {/* ======================================================== */}
      {activeTab === "members" && (
        <div className="space-y-6 animate-fade-in">

          {/* Section Header */}
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs">
            <div>
              <span className="text-[10px] font-black uppercase tracking-widest text-indigo-600 dark:text-indigo-400 font-mono">
                DIRECTORY
              </span>
              <h2 className="text-lg font-black text-slate-900 dark:text-white">
                MEMBER DIRECTORY
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Manage clinician roster accounts, duty designations, and access credentials.
              </p>
            </div>

            {isUserTeamAdmin && (
            <div className="flex items-center gap-2 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => setShowAddMemberForm(!showAddMemberForm)}
                className="flex-1 sm:flex-initial px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold text-xs rounded-xl shadow-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{showAddMemberForm ? "Close Form" : "+ Add Clinician"}</span>
              </button>

              <button
                type="button"
                onClick={() => setShowInviteModal(true)}
                className="flex-1 sm:flex-initial px-3.5 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-white font-bold text-xs rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Share2 className="w-3.5 h-3.5 text-indigo-500" />
                <span>Invite Team</span>
              </button>
            </div>
            )}
          </div>

          {/* Add Clinician Form (Collapsible or visible) — Team Admins only */}
          {showAddMemberForm && isUserTeamAdmin && (
            <div className="bg-white dark:bg-slate-900 border-2 border-indigo-200 dark:border-indigo-900/50 rounded-2xl p-5 space-y-4 shadow-sm animate-fade-in">
              <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
                <div className="flex items-center gap-2">
                  <UserPlus className="w-4 h-4 text-indigo-500" />
                  <h3 className="text-xs font-black uppercase font-mono tracking-wider text-slate-900 dark:text-white">
                    Add Clinician to Department
                  </h3>
                </div>

                {/* Single / Bulk toggle */}
                <div className="flex bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl text-[10px] font-bold font-mono">
                  <button
                    type="button"
                    onClick={() => setAddMode("single")}
                    className={`px-2.5 py-1 rounded-lg transition-all ${
                      addMode === "single" ? "bg-white dark:bg-slate-900 text-indigo-600 font-black shadow-xs" : "text-slate-500"
                    }`}
                  >
                    Single Clinician
                  </button>
                  <button
                    type="button"
                    onClick={() => setAddMode("bulk")}
                    className={`px-2.5 py-1 rounded-lg transition-all ${
                      addMode === "bulk" ? "bg-white dark:bg-slate-900 text-indigo-600 font-black shadow-xs" : "text-slate-500"
                    }`}
                  >
                    Bulk Import
                  </button>
                </div>
              </div>

              {addMode === "single" ? (
                <form onSubmit={handleAddSubmit} className="space-y-3.5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wide">Full Name</label>
                      <input
                        type="text"
                        value={newName}
                        onChange={e => setNewName(e.target.value)}
                        placeholder="e.g. Dr Amit Verma"
                        className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wide">Gmail / Email</label>
                      <input
                        type="email"
                        value={newEmail}
                        onChange={e => setNewEmail(e.target.value)}
                        placeholder="e.g. amit@gmail.com"
                        className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wide">Designation</label>
                      <select
                        value={newRole}
                        onChange={e => setNewRole(e.target.value)}
                        className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-xs font-bold text-slate-900 dark:text-white focus:outline-none"
                      >
                        {TEAM_ROLE_OPTIONS.map(r => (
                          <option key={r} value={r}>{r}</option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wide">Assigned Shift</label>
                      <select
                        value={newShift}
                        onChange={e => setNewShift(e.target.value)}
                        className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-xs font-bold text-slate-900 dark:text-white focus:outline-none"
                      >
                        {activeShifts.map(s => (
                          <option key={s.id} value={s.id}>
                            {s.name} ({s.time})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {errorMsg && <p className="text-xs text-rose-600 bg-rose-50 border border-rose-200 p-2 rounded-xl font-mono">{errorMsg}</p>}
                  {successMsg && <p className="text-xs text-emerald-600 bg-emerald-50 border border-emerald-200 p-2 rounded-xl font-mono">{successMsg}</p>}

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setShowAddMemberForm(false)}
                      className="px-3 py-2 text-xs text-slate-500 hover:text-slate-800 font-bold cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold text-xs rounded-xl shadow-xs transition-all cursor-pointer flex items-center gap-1.5"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>{isSubmitting ? "Making link..." : "Make invite link"}</span>
                    </button>
                  </div>
                </form>
              ) : (
                <form onSubmit={handleBulkAddSubmit} className="space-y-3">
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wide">Paste Clinician Emails</label>
                    <textarea
                      rows={3}
                      value={bulkEmailsText}
                      onChange={e => setBulkEmailsText(e.target.value)}
                      placeholder="e.g. rahul.sharma@gmail.com, amit.clinical@gmail.com, priya.nair@gmail.com"
                      className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-3 text-xs font-mono text-slate-900 dark:text-white focus:outline-none"
                    />
                    <p className="text-[10px] text-slate-400 font-mono">
                      Separate addresses by commas, semicolons, or lines.
                    </p>
                  </div>

                  {errorMsg && <p className="text-xs text-rose-600 bg-rose-50 border border-rose-200 p-2 rounded-xl font-mono">{errorMsg}</p>}
                  {successMsg && <p className="text-xs text-emerald-600 bg-emerald-50 border border-emerald-200 p-2 rounded-xl font-mono">{successMsg}</p>}

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setShowAddMemberForm(false)}
                      className="px-3 py-2 text-xs text-slate-500 hover:text-slate-800 font-bold cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold text-xs rounded-xl shadow-xs transition-all cursor-pointer"
                    >
                      {isSubmitting ? "Making links..." : "Make invite links"}
                    </button>
                  </div>
                </form>
              )}

              {/* Personal invite links made above — each must be sent to that doctor (Teams audit H5). */}
              {personalInviteLinks.length > 0 && (
                <div className="mt-4 border-t border-slate-100 dark:border-slate-800 pt-3 space-y-2">
                  <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wide">
                    Send each doctor their link (valid 7 days, works only for their email)
                  </p>
                  {personalInviteLinks.map(p => (
                    <div key={p.email} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-2.5">
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900 dark:text-white truncate">Dr. {p.name}</p>
                        <p className="text-[11px] text-slate-500 font-mono truncate">{p.email}</p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={async () => {
                            try { await navigator.clipboard.writeText(p.link); setCopiedInviteEmail(p.email); setTimeout(() => setCopiedInviteEmail(""), 2000); } catch { /* clipboard blocked */ }
                          }}
                          className="px-3 py-1.5 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold rounded-lg cursor-pointer"
                        >
                          {copiedInviteEmail === p.email ? "Copied" : "Copy link"}
                        </button>
                        <a
                          href={`https://wa.me/?text=${encodeURIComponent(`Join our ED team on ErMate: ${p.link}`)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-lg"
                        >
                          WhatsApp
                        </a>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Canonical Team Invitation Card — Team Admins only (P1-7) */}
          {isUserTeamAdmin && (
          <div className="bg-gradient-to-br from-indigo-50/60 to-purple-50/40 dark:from-slate-900 dark:to-indigo-950/20 border border-indigo-150 dark:border-indigo-900/40 rounded-2xl p-5 space-y-4 shadow-xs">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2">
              <div>
                <span className="text-[10px] font-black uppercase tracking-wider text-indigo-600 dark:text-indigo-400 font-mono">
                  SECURE ONBOARDING
                </span>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  TEAM INVITATION
                </h3>
              </div>
              <span className="text-[10px] bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-bold px-2 py-0.5 rounded-full font-mono">
                Team link
              </span>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Share this one link with your emergency team (like a WhatsApp group link). It keeps working until you tap New link or Revoke. Anyone who opens it can only ask to join — a Team Admin approves each doctor.
            </p>

            {inviteStatus === "error" ? (
              <div className="bg-rose-50/80 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/50 rounded-xl p-3.5 space-y-2">
                <div className="flex items-center gap-2 text-rose-700 dark:text-rose-400 font-bold text-xs">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>Could not generate invitation.</span>
                </div>
                <p className="text-[11px] text-slate-600 dark:text-slate-300 font-sans">
                  {inviteGenerationError || "Only active Team Admins can manage team invites."}
                </p>
                <button
                  type="button"
                  onClick={() => handleGenerateInvite()}
                  className="px-3 py-1.5 bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800 hover:bg-rose-50 dark:hover:bg-rose-950/50 text-rose-700 dark:text-rose-300 font-bold text-xs rounded-lg transition-all flex items-center gap-1.5 cursor-pointer shadow-2xs"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry</span>
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex flex-col sm:flex-row bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-2 items-center gap-2">
                  <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 select-all truncate flex-1 px-2 w-full sm:w-auto">
                      {generatedLink || (inviteStatus === "loading" ? "Generating secure invite link..." : "No active link. Tap New link.")}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto justify-end">
                    <button
                      type="button"
                      onClick={handleCopyLink}
                      disabled={!generatedLink || inviteStatus === "loading"}
                      className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-bold text-xs rounded-lg transition-all flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedLink ? "Copied" : "Copy Link"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleWhatsAppShare}
                      disabled={!generatedLink || inviteStatus === "loading"}
                      className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold text-xs rounded-lg transition-all flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <Share2 className="w-3.5 h-3.5" />
                      <span>WhatsApp</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleShareLink}
                      disabled={!generatedLink || inviteStatus === "loading"}
                      className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 disabled:opacity-50 text-slate-700 dark:text-slate-200 font-bold text-xs rounded-lg transition-all flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <Share2 className="w-3.5 h-3.5" />
                      <span>Share</span>
                    </button>
                  </div>
                </div>

                {isUserTeamAdmin && (
                  <div className="flex items-center justify-between pt-1 px-1">
                    <span className="text-[10.5px] text-slate-500 dark:text-slate-400 font-mono">
                      Works until you make a new link or revoke it.
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleRegenerateInvite}
                        disabled={inviteStatus === "loading"}
                        className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1 cursor-pointer"
                      >
                        <RefreshCw className="w-3 h-3" />
                       <span>New link</span>
                      </button>
                      <span className="text-slate-300 dark:text-slate-700">•</span>
                      <button
                        type="button"
                        onClick={handleRevokeInvite}
                        disabled={!generatedLink}
                        className="text-[11px] font-bold text-rose-500 hover:underline cursor-pointer disabled:opacity-40"
                      >
                        Revoke
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
          )}

          {/* Pending Invitations & Join Requests */}
          {(pendingApprovals.length > 0 || pendingInvites.length > 0) && (
            <div className="bg-amber-50/40 dark:bg-amber-950/10 border border-amber-200/70 dark:border-amber-900/40 rounded-2xl p-5 space-y-4 shadow-xs">
              <div className="flex items-center gap-2 border-b border-amber-100 dark:border-amber-900/30 pb-2">
                <Clock className="w-4 h-4 text-amber-500" />
                <h3 className="text-xs font-black uppercase text-slate-900 dark:text-white font-mono tracking-wider">
                  PENDING INVITATIONS & APPROVALS ({totalPending})
                </h3>
              </div>

              <div className="space-y-2.5">
                {/* Pending Team Admin Approvals */}
                {pendingApprovals.map(req => {
                  // TEAM-09 (2 Dec 2026): keep the requested designation, never swap it for Resident.
                  // An "HOD" request starts with no role picked: HOD also makes them a Team Admin,
                  // so the lead must choose it (or another role) on purpose before Approve works.
                  const requestedLabel = teamRoleLabel(req.role);
                  const roleChoices = requestedLabel ? teamRoleOptionsFor(req.role) : TEAM_ROLE_OPTIONS;
                  const defaultRole = requestedLabel === "HOD" ? "" : (requestedLabel || "Resident");
                  const selectedRole = approvalRoles[req.id] ?? defaultRole;
                  const isMakeAdmin = approvalAdminStatus[req.id] === true;

                  return (
                    <div key={req.id} className="flex flex-col md:flex-row md:items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-900/40 p-3.5 rounded-xl">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <strong className="text-xs font-bold text-slate-900 dark:text-white">Dr {req.name}</strong>
                          <span className="text-[9px] bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 px-2 py-0.2 rounded-full font-bold uppercase font-mono animate-pulse">
                            Awaiting Approval
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                          {req.email} • Requested: <span className="font-semibold text-slate-700 dark:text-slate-300">{teamRoleLabel(req.role) || "Resident"}</span>
                        </p>
                      </div>

                      {isUserHOD && (
                        <div className="flex flex-wrap items-center gap-2.5 self-end md:self-center">
                          {/* Role selector */}
                          <div className="flex items-center gap-1.5">
                            <span className="text-[10px] font-mono text-slate-400">Role:</span>
                            <select
                              value={selectedRole}
                              onChange={(e) => setApprovalRoles(prev => ({ ...prev, [req.id]: e.target.value }))}
                              className="text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1 text-slate-900 dark:text-slate-100 font-semibold focus:outline-none"
                            >
                              {selectedRole === "" && (
                                <option value="" disabled>Choose role…</option>
                              )}
                              {roleChoices.map(r => (
                                <option key={r} value={r}>{r}</option>
                              ))}
                            </select>
                          </div>
                          {selectedRole === "HOD" && (
                            <span className="text-[10px] font-mono text-amber-600 dark:text-amber-400">HOD = Team Admin too</span>
                          )}

                          {/* Appoint as Admin toggle */}
                          <label className="flex items-center gap-1.5 text-[11px] font-mono text-slate-600 dark:text-slate-300 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={isMakeAdmin}
                              onChange={(e) => setApprovalAdminStatus(prev => ({ ...prev, [req.id]: e.target.checked }))}
                              className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 w-3.5 h-3.5"
                            />
                            <span>Team Admin</span>
                          </label>

                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onDeclineMember && onDeclineMember(req.id)}
                              className="px-3 py-1.5 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 text-slate-600 dark:text-slate-400 text-xs font-bold rounded-xl cursor-pointer"
                            >
                              Decline
                            </button>
                            <button
                              type="button"
                              onClick={() => selectedRole && onApproveMember && onApproveMember(req.id, selectedRole, isMakeAdmin)}
                              disabled={!selectedRole}
                              title={!selectedRole ? "Choose a role first" : undefined}
                              className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold text-xs rounded-xl shadow-xs cursor-pointer flex items-center gap-1"
                            >
                              <span>Approve</span>
                              <Check className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}

                {/* Pending Link Clicks */}
                {pendingInvites.map(inv => (
                  <div key={inv.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-150 dark:border-slate-850 p-3.5 rounded-xl">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <strong className="text-xs font-bold text-slate-800 dark:text-slate-200">Dr {inv.name}</strong>
                        <span className="text-[9px] bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400 px-2 py-0.2 rounded-full font-bold uppercase font-mono">
                          Invited · Awaiting join
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                        {inv.email} • {inv.role}
                      </p>
                    </div>

                    {isUserHOD && (
                      <button
                        type="button"
                        onClick={() => onRemoveMember(inv.id)}
                        className="text-xs text-rose-500 hover:underline self-end sm:self-center font-bold"
                      >
                        Revoke Invite
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Members Search & Cards */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4 shadow-xs">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
              <h3 className="text-xs font-black uppercase font-mono tracking-wider text-slate-500 dark:text-slate-400">
                TEAM MEMBERS ({filteredMembers.length})
              </h3>

              <div className="relative w-full sm:w-72">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="Search by name, email, designation..."
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl pl-9 pr-3 py-1.5 text-xs text-slate-900 dark:text-white focus:outline-none"
                />
              </div>
            </div>

            {/* Member Cards Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 pt-1">
              {filteredMembers.map(member => {
                const isSelf = member.email.toLowerCase().trim() === userEmailLower;
                const shiftObj = activeShifts.find(s => s.id === member.shift) || UNSET_SHIFT;

                return (
                  <div
                    key={member.id}
                    className="p-4 bg-slate-50/60 dark:bg-slate-950/40 border border-slate-200 dark:border-slate-800/80 rounded-2xl space-y-3 transition-all hover:border-indigo-300 dark:hover:border-indigo-800/60"
                  >
                    <div className="flex justify-between items-start">
                      <div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <h4 className="text-xs font-black text-slate-900 dark:text-white">
                            Dr {member.name}
                          </h4>
                          {isSelf && (
                            <span className="text-[8.5px] bg-indigo-50 text-indigo-700 font-mono font-bold px-1.5 py-0.2 rounded border border-indigo-200">
                              You
                            </span>
                          )}
                          {(member.isTeamAdmin === true || member.teamRole === "admin" || (member.membershipVerified === true && ["hod", "hod / department lead", "hod / shift lead"].includes(String(member.role || "").trim().toLowerCase()))) && (
                            <span className="text-[8.5px] bg-purple-100 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 font-mono font-bold px-1.5 py-0.2 rounded border border-purple-200 dark:border-purple-800">
                              Team Admin
                            </span>
                          )}
                          {(member.isRotaManager === true || (member as any).rotaManager === true) && (
                            <span className="text-[8.5px] bg-teal-100 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 font-mono font-bold px-1.5 py-0.2 rounded border border-teal-200 dark:border-teal-800">
                              Rota Manager
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono mt-0.5">
                          {member.email}
                        </p>
                      </div>

                      {/* Status badge */}
                      {isActiveMembershipStatus(member.status) ? (
                        <span className="text-[9px] bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400 border border-emerald-200 px-2 py-0.5 rounded-full font-bold uppercase font-mono">
                          Active
                        </span>
                      ) : isPendingApprovalStatus(member.status) ? (
                        <span className="text-[9px] bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-400 border border-amber-200 px-2 py-0.5 rounded-full font-bold uppercase font-mono animate-pulse">
                          Pending Approval
                        </span>
                      ) : (
                        <span className="text-[9px] bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400 px-2 py-0.5 rounded-full font-bold uppercase font-mono">
                          Invited
                        </span>
                      )}
                    </div>

                    <div className="flex items-center justify-between text-xs pt-1 border-t border-slate-150 dark:border-slate-800/60">
                      <div>
                        <span className="text-[9px] text-slate-400 uppercase font-bold font-mono block">Designation</span>
                        {isUserHOD && !isSelf && onUpdateRole ? (
                          <select
                            value={teamRoleLabel(member.role)}
                            onChange={e => onUpdateRole(member.id, e.target.value)}
                            className="bg-transparent text-xs font-bold text-slate-800 dark:text-slate-200 focus:outline-none cursor-pointer"
                          >
                            {teamRoleOptionsFor(member.role).map(r => (
                              <option key={r} value={r}>{r}</option>
                            ))}
                          </select>
                        ) : (
                          <span className="font-bold text-slate-800 dark:text-slate-200">{teamRoleLabel(member.role)}</span>
                        )}
                      </div>

                      <div className="text-right">
                        <span className="text-[9px] text-slate-400 uppercase font-bold font-mono block">Shift Rota</span>
                        {canEditShifts || isSelf ? (
                          <select
                            value={isKnownShift(member.shift) ? member.shift : ""}
                            onChange={e => { if (e.target.value) onUpdateShift(member.id, e.target.value); }}
                            className="bg-transparent text-xs font-bold text-indigo-600 dark:text-indigo-400 focus:outline-none cursor-pointer"
                          >
                            {!isKnownShift(member.shift) && <option value="" disabled>Shift not set</option>}
                            {activeShifts.map(s => (
                              <option key={s.id} value={s.id}>{s.name}</option>
                            ))}
                          </select>
                        ) : (
                          <span className="font-bold text-slate-700 dark:text-slate-300">{shiftObj.name}</span>
                        )}
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="flex items-center justify-between pt-2 border-t border-slate-150 dark:border-slate-800/60 text-xs">
                      {isUserHOD && !isSelf ? (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={memberActionBusy === member.id}
                            onClick={async () => {
                              setMemberActionBusy(member.id);
                              setMemberActionError(null);
                              try {
                                const currentIsAdmin = member.isTeamAdmin === true || member.teamRole === "admin";
                                await setTeamAdminRole(member.id, !currentIsAdmin);
                                // The member list is live: the badge updates by itself, no reload needed.
                              } catch (e: any) {
                                setMemberActionError({ id: member.id, msg: e?.message || "Failed to update admin role." });
                              } finally {
                                setMemberActionBusy(null);
                              }
                            }}
                            className="text-slate-500 hover:text-indigo-600 dark:hover:text-indigo-400 text-[11px] font-bold cursor-pointer disabled:opacity-50"
                          >
                            {(member.isTeamAdmin === true || member.teamRole === "admin") ? "Revoke Admin" : "Make Admin"}
                          </button>
                          <span className="text-slate-300 dark:text-slate-700">•</span>
                          {/* P0-8 (15 Dec 2026): Team Admins appoint / remove Rota Managers here. */}
                          <button
                            type="button"
                            data-testid="toggle-rota-manager"
                            disabled={memberActionBusy === member.id}
                            onClick={async () => {
                              setMemberActionBusy(member.id);
                              setMemberActionError(null);
                              try {
                                const isRm = member.isRotaManager === true || (member as any).rotaManager === true;
                                await setTeamRotaManagerRole(member.id, !isRm);
                              } catch (e: any) {
                                setMemberActionError({ id: member.id, msg: e?.message || "Failed to update Rota Manager." });
                              } finally {
                                setMemberActionBusy(null);
                              }
                            }}
                            className="text-slate-500 hover:text-teal-600 dark:hover:text-teal-400 text-[11px] font-bold cursor-pointer disabled:opacity-50"
                          >
                            {(member.isRotaManager === true || (member as any).rotaManager === true) ? "Remove Rota Manager" : "Make Rota Manager"}
                          </button>
                          <span className="text-slate-300 dark:text-slate-700">•</span>
                          {pendingDeleteId === member.id ? (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={async () => {
                                  await onRemoveMember(member.id);
                                  setPendingDeleteId(null);
                                }}
                                className="px-2 py-1 bg-rose-600 text-white font-bold rounded-lg text-[10px] cursor-pointer"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setPendingDeleteId(null)}
                                className="px-2 py-1 bg-slate-200 text-slate-700 font-bold rounded-lg text-[10px] cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setPendingDeleteId(member.id)}
                              className="text-slate-400 hover:text-rose-600 text-[11px] font-bold cursor-pointer"
                            >
                              Remove
                            </button>
                          )}
                        </div>
                      ) : (
                        <span className="text-[10px] text-slate-400 font-mono">
                          {isSelf ? "My Profile" : "Verified Doctor"}
                        </span>
                      )}
                      {memberActionError?.id === member.id && (
                        <span role="alert" className="text-[10.5px] text-rose-600 font-semibold">{memberActionError.msg}</span>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          setCalendarModalConfig({
                            defaultEventType: "shift",
                            initialTitle: `ER Duty Shift (${shiftObj.name}) — Dr. ${member.name}`,
                            initialDescription: `Scheduled Duty Shift for ${member.name} (${member.role}) at ${activeHospitalName}.`,
                            initialStartTime: shiftObj.time.split(" - ")[0] || "08:00",
                            initialEndTime: shiftObj.time.split(" - ")[1] || "14:00",
                          });
                          setIsCalendarModalOpen(true);
                        }}
                        className="text-indigo-600 dark:text-indigo-400 font-bold text-[11px] hover:underline flex items-center gap-1 cursor-pointer"
                      >
                        <Calendar className="w-3 h-3" />
                        <span>Sync Calendar</span>
                      </button>
                    </div>

                  </div>
                );
              })}
            </div>
          </div>

        </div>
      )}

      {/* ======================================================== */}
      {/* 3. ROTA (DUTY SHIFTS & SCHEDULE)                         */}
      {/* ======================================================== */}
      {activeTab === "rota" && (
        <div className="space-y-6 animate-fade-in">
          {/* 4 Dec 2026: every hospital's rota uses its own short forms — ask for them before the first upload */}
          {canEditShifts && !(shifts || []).some((s: any) => Array.isArray(s?.codes) && s.codes.length > 0) && (
            <div className="p-4 rounded-2xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/20 space-y-2" data-testid="rota-codes-setup">
              <p className="text-sm font-bold text-amber-900 dark:text-amber-200">First, tell ErMate your rota's short forms</p>
              <p className="text-xs text-amber-800 dark:text-amber-300">
                Every hospital writes its rota differently (M, A, N1, G1, 12HR, O, L…). In Shift timings below, add each shift with its times and the short forms used for it,
                and list the short forms that mean off or leave. ErMate then reads your Excel or photo exactly — nothing is guessed.
              </p>
              <button type="button" onClick={() => document.getElementById("shift-setup")?.scrollIntoView({ behavior: "smooth", block: "start" })}
                className="text-xs font-bold px-3 py-1.5 rounded-lg bg-amber-600 text-white">Set up short forms</button>
            </div>
          )}
          <HowRotaWorks canEdit={canEditShifts} />
          <MyUpcomingDuties />
          {/* Rota Part 2A: day / week / month rota; admins add, edit, transfer or cancel duties through the same send engine */}
          <RotaPlanner
            members={joinedMembers.filter(m => !!m.email).map(m => ({ email: String(m.email).toLowerCase(), name: m.name || String(m.email) }))}
            shifts={activeShifts}
            canEdit={canEditShifts}
            onSent={() => { import("../services/rotashifts").then(({ invalidateMyShifts }) => invalidateMyShifts()); }}
          />

          {/* Section Header */}
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs">
            <div>
              <span className="text-[10px] font-black uppercase tracking-widest text-indigo-600 dark:text-indigo-400 font-mono">
                SCHEDULE
              </span>
              <h2 className="text-lg font-black text-slate-900 dark:text-white">
                ROTA & DUTY SHIFTS
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Pick a shift for each doctor. Changes are shared with your team automatically.
              </p>
            </div>

            <div className="flex items-center gap-2 w-full sm:w-auto">
              {(isRotaManager || isUserTeamAdmin) && (
                <button
                  type="button"
                  onClick={() => setShowWorkspaceSync(true)}
                  className="flex-1 sm:flex-initial px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs rounded-xl shadow-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Calendar className="w-3.5 h-3.5" />
                  <span>Sync Google Calendar</span>
                </button>
              )}

              {canEditShifts && (
              <button
                type="button"
                onClick={() => setShowShiftManagerModal(true)}
                className="flex-1 sm:flex-initial px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold text-xs rounded-xl shadow-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>+ Add / Edit Shifts</span>
              </button>
              )}
            </div>
          </div>

          {/* Shift Filter Tabs */}
          <div className="flex gap-2 overflow-x-auto pb-1 no-scrollbar">
            <button
              type="button"
              onClick={() => setShiftFilter("all")}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 cursor-pointer ${
                shiftFilter === "all"
                  ? "bg-indigo-600 text-white shadow-xs"
                  : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:bg-slate-50"
              }`}
            >
              All Shifts ({joinedMembers.length})
            </button>
            {activeShifts.map(s => {
              const count = joinedMembers.filter(m => m.shift === s.id).length;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setShiftFilter(s.id)}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 cursor-pointer flex items-center gap-1.5 ${
                    shiftFilter === s.id
                      ? "bg-indigo-600 text-white shadow-xs"
                      : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:bg-slate-50"
                  }`}
                >
                  <span>{s.name}</span>
                  <span className="text-[10px] opacity-75 font-mono">({count})</span>
                </button>
              );
            })}
          </div>

          {/* Clinicians on Selected Rota */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4 shadow-xs">
            <h3 className="text-xs font-black uppercase font-mono tracking-wider text-slate-500 dark:text-slate-400">
              CLINICIANS ON ROTA ({filteredMembers.length})
            </h3>

            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredMembers.map(member => {
                const shiftObj = activeShifts.find(s => s.id === member.shift) || UNSET_SHIFT;
                const isSelf = member.email.toLowerCase().trim() === userEmailLower;
                const isOnDuty = isWorkingShift(member.shift);

                return (
                  <div key={member.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <strong className="text-xs font-bold text-slate-900 dark:text-white">Dr {member.name}</strong>
                        {isSelf && <span className="text-[8.5px] bg-indigo-100 text-indigo-700 font-mono font-bold px-1.5 py-0.2 rounded">You</span>}
                      </div>
                      <p className="text-[11px] text-slate-500 font-mono">
                        {member.role} • {member.email}
                      </p>
                    </div>

                    <div className="flex items-center gap-2.5 self-start sm:self-center">
                      {/* Shift selector — Rota Managers / Team Admins for everyone, others only for themselves (P1-7) */}
                      {canEditShifts || isSelf ? (
                      <select
                        value={isKnownShift(member.shift) ? member.shift : ""}
                        onChange={e => { if (e.target.value) onUpdateShift(member.id, e.target.value); }}
                        className={`text-xs font-bold rounded-xl px-2.5 py-1.5 border focus:outline-none cursor-pointer ${shiftObj.color}`}
                      >
                        {!isKnownShift(member.shift) && <option value="" disabled>Shift not set</option>}
                        {activeShifts.map(s => (
                          <option key={s.id} value={s.id}>
                            {s.name} ({s.time})
                          </option>
                        ))}
                      </select>
                      ) : (
                        <span className={`text-xs font-bold rounded-xl px-2.5 py-1.5 border ${shiftObj.color}`}>
                          {shiftObj.name}{shiftObj.time ? ` (${shiftObj.time})` : ""}
                        </span>
                      )}

                      {/* On Duty Status Badge */}
                      {isOnDuty ? (
                        <span className="text-[10.5px] font-bold text-emerald-600 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-xl">
                          On Duty
                        </span>
                      ) : (
                        <span className="text-[10.5px] font-bold text-slate-500 bg-slate-100 px-2.5 py-1 rounded-xl">
                          Off Shift
                        </span>
                      )}

                      {/* Case logs & handover trigger */}
                      {cases && cases.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedMemberForCases(member);
                            const memberCases = cases.filter(c => c.doctorEmail?.toLowerCase().trim() === member.email.toLowerCase().trim() && c.status === "Active");
                            setSelectedCaseIdsToTake(memberCases.map(c => c.id));
                          }}
                          className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-lg cursor-pointer"
                          title="View case logs / Handover"
                        >
                          Cases
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Universal Shift Setup (Shift Configuration for HOD) */}
          <div id="shift-setup" className="bg-slate-50 dark:bg-slate-950/40 border border-slate-150 dark:border-slate-850 p-5 rounded-2xl space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <span className="text-[10px] font-black uppercase tracking-wider text-purple-700 dark:text-purple-400 font-mono">
                  CONFIGURED SHIFT SLOTS
                </span>
                <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200">
                  Universal Shift Setup
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Configure duty hours and badge colors for all ER rosters.
                </p>
              </div>

            </div>

            <ShiftTimingsEditor
              shifts={activeShifts}
              defaultShifts={ROTA_SHIFTS}
              colorOptions={SHIFT_COLOR_OPTIONS}
              canEdit={canEditShifts}
              members={teamMembers as any[]}
              onSave={saveShiftTimings}
            />
          </div>

        </div>
      )}

      {/* ======================================================== */}
      {/* 4. SETTINGS (WORKPLACE SETUP & LEADERSHIP PANEL)         */}
      {/* ======================================================== */}
      {activeTab === "settings" && (
        <div className="space-y-6 animate-fade-in">

          {/* Section Header */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs">
            <span className="text-[10px] font-black uppercase tracking-widest text-indigo-600 dark:text-indigo-400 font-mono">
              WORKPLACE
            </span>
            <h2 className="text-lg font-black text-slate-900 dark:text-white">
              TEAM & WORKPLACE SETTINGS
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Hospital branding, department identity, leadership governance, and license status.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">

            {/* Left: Workplace Setup */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4 shadow-xs">
              <div className="border-b border-slate-100 dark:border-slate-800 pb-3">
                <h3 className="text-xs font-black uppercase font-mono tracking-wider text-slate-900 dark:text-white flex items-center gap-1.5">
                  <Building2 className="w-4 h-4 text-indigo-500" />
                  Workplace Branding & Metadata
                </h3>
                <p className="text-[11px] text-slate-400 mt-0.5">Customizes invitations and printable clinical headers.</p>
              </div>

              <div className="space-y-3.5">
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-500 uppercase font-mono">Hospital / Institution Name</label>
                  {/* The hospital is fixed for a team (one team per hospital). Shown, not edited here. */}
                  <input
                    type="text"
                    value={workplaceInput}
                    readOnly
                    aria-readonly="true"
                    className="w-full bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-xs font-bold text-slate-600 dark:text-slate-300 focus:outline-none cursor-default"
                  />
                  <p className="text-[10px] text-slate-400 dark:text-slate-500 leading-tight">
                    To correct the hospital name, contact ErMate support.
                  </p>
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-500 uppercase font-mono">Specialty Department</label>
                  <input
                    type="text"
                    value={departmentInput}
                    disabled={!isUserTeamAdmin}
                    maxLength={100}
                    onChange={e => { setSettingsDirty(true); setDepartmentInput(e.target.value); }}
                    placeholder="e.g. Emergency & Trauma Medicine"
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-xs font-bold text-slate-900 dark:text-white focus:outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-500 uppercase font-mono">Team Name</label>
                  <input
                    type="text"
                    value={teamNameInput}
                    disabled={!isUserTeamAdmin}
                    maxLength={100}
                    onChange={e => { setSettingsDirty(true); setTeamNameInput(e.target.value); }}
                    placeholder="e.g. EM Trauma Response Core"
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-xs font-bold text-slate-900 dark:text-white focus:outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between items-center">
                    <label className="text-[10px] font-bold text-slate-500 uppercase font-mono">ER Physical Bed Capacity</label>
                    <span className="text-[9px] font-mono text-emerald-600 dark:text-emerald-400 font-bold">MATE Limit</span>
                  </div>
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    value={bedCapacityInput}
                    disabled={!isUserTeamAdmin}
                    onChange={e => {
                      setSettingsDirty(true);
                      const val = parseInt(e.target.value, 10);
                      setBedCapacityInput(isNaN(val) ? 1 : Math.min(1000, Math.max(1, val)));
                    }}
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-xs font-mono font-bold text-slate-900 dark:text-white focus:outline-none"
                  />
                  <p className="text-[10px] text-slate-400 dark:text-slate-500 leading-tight">
                    Enter the number of physical ER bed locations. MATE uses this to validate bed numbers and A/B subdivisions.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label className="text-[10px] font-bold text-slate-500 uppercase font-mono">Brand Theme Accent</label>
                  <div className="flex gap-2">
                    {(["blue", "emerald", "indigo", "violet"] as const).map(color => (
                      <button
                        key={color}
                        type="button"
                        disabled={!isUserTeamAdmin}
                        onClick={() => { setSettingsDirty(true); setTeamColorInput(color); }}
                        className={`flex-1 py-1 px-2 rounded-lg text-[10px] font-mono capitalize border transition-all ${
                          teamColorInput === color
                            ? "bg-slate-900 text-white dark:bg-white dark:text-slate-950 border-slate-800 font-black shadow-xs"
                            : "bg-slate-50 text-slate-500 border-slate-200 hover:bg-slate-100"
                        }`}
                      >
                        {color}
                      </button>
                    ))}
                  </div>
                </div>

                {configSavedNotice && (
                  <p role="status" className="text-xs text-emerald-600 bg-emerald-50 border border-emerald-200 p-2 rounded-xl font-mono">
                    ✓ Team settings saved. Everyone in the team now sees the new details.
                  </p>
                )}
                {settingsError && (
                  <p role="alert" className="text-xs text-rose-700 bg-rose-50 border border-rose-200 p-2 rounded-xl">
                    {settingsError}
                  </p>
                )}

                {isUserTeamAdmin ? (
                  <button
                    type="button"
                    data-testid="save-team-settings"
                    disabled={settingsSaving}
                    onClick={handleSaveTeamSettings}
                    className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-extrabold text-xs rounded-xl shadow-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    <span>{settingsSaving ? "Saving…" : "Save team settings"}</span>
                  </button>
                ) : (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-2.5">
                    Only Team Admins can change these settings.
                  </p>
                )}
              </div>
            </div>

            {/* Right: Leadership & Subscription */}
            <div className="space-y-6">
              
              {/* Department Leadership / Team Admins Card */}
              <div className="bg-gradient-to-r from-amber-500/15 via-amber-500/5 to-indigo-500/15 border border-amber-500/30 rounded-2xl p-5 shadow-xs space-y-3">
                {(() => {
                  const admins = teamMembers.filter(
                    m => m.isTeamAdmin === true || m.teamRole === "admin" || (m.membershipVerified === true && ["hod", "hod / department lead", "hod / shift lead"].includes(String(m.role || "").trim().toLowerCase()))
                  );
                  const primaryLeader = admins.length > 0 ? admins[0] : null;

                  return (
                    <div className="space-y-2">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-amber-500/20 text-amber-500 border border-amber-500/30 flex items-center justify-center shrink-0">
                          <ShieldAlert className="w-5 h-5 text-amber-500" />
                        </div>
                        <div>
                          <span className="text-[10px] font-black uppercase tracking-widest text-amber-600 dark:text-amber-400 font-mono">
                            👑 Team Administration & Leadership
                          </span>
                          <h3 className="text-sm font-black text-slate-900 dark:text-white">
                            {primaryLeader ? `Dr. ${primaryLeader.name}` : `Dr. ${profile.name}`}
                          </h3>
                          <p className="text-[11px] text-slate-500 font-mono">
                            {primaryLeader?.email || profile.email} • {primaryLeader?.role || "Team Admin"}
                          </p>
                        </div>
                      </div>

                      {admins.length > 1 && (
                        <div className="pt-2 border-t border-amber-500/20 text-xs">
                          <span className="text-[10px] font-mono font-bold text-amber-800 dark:text-amber-300 block mb-1">
                            Additional Team Admins:
                          </span>
                          <div className="flex flex-wrap gap-1.5">
                            {admins.slice(1).map(adm => (
                              <span key={adm.id} className="text-[11px] bg-white/60 dark:bg-slate-900/60 px-2 py-0.5 rounded-lg border border-amber-200 dark:border-amber-900/40 text-slate-800 dark:text-slate-200 font-medium">
                                Dr. {adm.name} ({adm.role || "Admin"})
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>

              {/* ₹300 Team plan (2 Dec 2026): admin pays for all, or a member pays for themselves. */}
              <TeamPlanCard />

              {/* Team summary (Teams audit H4: replaces a group-licence card that showed no real plan,
                  and a test "simulate join" panel whose button made a real approval call).
                  Only true facts here. */}
              {(() => {
                const badgeVerified =
                  myCanonicalMember?.isInstitutionallyVerified === true ||
                  String(myCanonicalMember?.verificationStatus || "").toLowerCase() === "verified";
                return (
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3 shadow-xs">
                    <div className="flex justify-between items-center border-b border-slate-100 dark:border-slate-800 pb-2">
                      <span className="text-xs font-black uppercase font-mono tracking-wider text-slate-900 dark:text-white">
                        Team summary
                      </span>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full font-mono ${badgeVerified ? "text-emerald-700 bg-emerald-50" : "text-slate-600 bg-slate-100 dark:bg-slate-800 dark:text-slate-300"}`}>
                        {badgeVerified ? "Hospital verified" : "Hospital not yet verified"}
                      </span>
                    </div>

                    <div className="text-xs space-y-1.5 text-slate-600 dark:text-slate-300">
                      <p>• Active members: <strong className="text-emerald-600">{joinedMembers.length}</strong></p>
                      <p>• Waiting for approval: <strong className="text-amber-600">{pendingApprovals.length}</strong></p>
                      <p className="text-[11px] text-slate-500">
                        The team works fully either way. "Hospital verified" is a badge the ErMate team adds after checking the department.
                      </p>
                    </div>
                  </div>
                );
              })()}

              {/* Leave Team — every member, Team Admins included (P1-10). The server refuses if you are the
                  only Team Admin while others remain, and says what to do. */}
              {onLeaveTeam && (
                <div className="pt-2 space-y-2">
                  {!confirmLeaveSettings ? (
                    <button
                      type="button"
                      onClick={() => setConfirmLeaveSettings(true)}
                      className="w-full py-2 border border-rose-200 text-rose-600 hover:bg-rose-50 text-xs font-bold rounded-xl transition-all cursor-pointer"
                    >
                      Leave Clinical Team
                    </button>
                  ) : (
                    <div className="border border-rose-200 bg-rose-50/60 dark:bg-rose-950/20 rounded-xl p-3 space-y-2">
                      <p className="text-xs text-rose-700 dark:text-rose-300 font-semibold">
                        Leave this team? Your own cases and your own plan stay with you.
                        {isUserTeamAdmin ? " If you are the only Team Admin, make someone else Team Admin first." : ""}
                      </p>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={leavingTeam}
                          onClick={async () => {
                            setLeavingTeam(true);
                            try { await onLeaveTeam(); } finally { setLeavingTeam(false); setConfirmLeaveSettings(false); }
                          }}
                          className="flex-1 py-2 bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-xs font-bold rounded-xl cursor-pointer"
                        >
                          {leavingTeam ? "Leaving…" : "Yes, leave team"}
                        </button>
                        <button
                          type="button"
                          disabled={leavingTeam}
                          onClick={() => setConfirmLeaveSettings(false)}
                          className="flex-1 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold rounded-xl cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

            </div>
          </div>

        </div>
      )}

      {/* ======================================================== */}
      {/* CANONICAL TEAM INVITATION MODAL                           */}
      {/* ======================================================== */}
      {showInviteModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto animate-fade-in">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-lg overflow-hidden shadow-2xl space-y-0 my-auto">
            <div className="p-5 bg-gradient-to-r from-slate-900 to-indigo-950 text-white flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-indigo-500/20 rounded-xl border border-indigo-400/30 text-indigo-300">
                  <Share2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold tracking-tight">TEAM INVITATION</h3>
                  <p className="text-xs text-slate-300">{activeHospitalName}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowInviteModal(false)}
                className="p-1.5 text-slate-400 hover:text-white rounded-lg transition-colors cursor-pointer text-sm font-bold"
              >
                ✕
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed font-sans">
                Share this one link with your emergency team (like a WhatsApp group link). It keeps working until you tap New link or Revoke. Anyone who opens it can only ask to join — a Team Admin approves each doctor.
              </p>

              {inviteStatus === "error" ? (
                <div className="bg-rose-50/80 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/50 rounded-xl p-3.5 space-y-2">
                  <div className="flex items-center gap-2 text-rose-700 dark:text-rose-400 font-bold text-xs">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>Could not generate invitation.</span>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-300 font-sans">
                    {inviteGenerationError || "Only active Team Admins can manage team invites."}
                  </p>
                  <button
                    type="button"
                    onClick={() => handleGenerateInvite()}
                    className="px-3 py-1.5 bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800 hover:bg-rose-50 dark:hover:bg-rose-950/50 text-rose-700 dark:text-rose-300 font-bold text-xs rounded-xl transition-all flex items-center gap-1.5 cursor-pointer shadow-2xs"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Retry</span>
                  </button>
                </div>
              ) : (
                <div className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-3 space-y-2.5">
                  <span className="text-[11px] font-mono text-slate-600 dark:text-slate-300 select-all break-all block">
                    {generatedLink || (inviteStatus === "loading" ? "Generating secure invite link..." : "Generating invitation...")}
                  </span>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={handleCopyLink}
                      disabled={!generatedLink || inviteStatus === "loading"}
                      className="flex-1 min-w-[120px] py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-extrabold text-xs rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
                    >
                      {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedLink ? "Link Copied!" : "Copy Link"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleWhatsAppShare}
                      disabled={!generatedLink || inviteStatus === "loading"}
                      className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold text-xs rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
                    >
                      <Share2 className="w-3.5 h-3.5" />
                      <span>WhatsApp</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleShareLink}
                      disabled={!generatedLink || inviteStatus === "loading"}
                      className="px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 disabled:opacity-50 text-slate-800 dark:text-white font-bold text-xs rounded-xl transition-all flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <Share2 className="w-3.5 h-3.5" />
                      <span>Share</span>
                    </button>
                  </div>

                  {isUserTeamAdmin && (
                    <div className="flex items-center justify-between pt-2 border-t border-slate-200 dark:border-slate-800 text-[11px]">
                      <span className="text-slate-400 font-mono">Works until you make a new link or revoke it</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={handleRegenerateInvite}
                          disabled={inviteStatus === "loading"}
                          className="text-indigo-600 dark:text-indigo-400 font-bold hover:underline cursor-pointer flex items-center gap-1"
                        >
                          <RefreshCw className="w-3 h-3" />
                         <span>New link</span>
                        </button>
                        <span className="text-slate-300 dark:text-slate-700">•</span>
                        <button
                          type="button"
                          onClick={handleRevokeInvite}
                          disabled={!generatedLink}
                          className="text-rose-500 font-bold hover:underline cursor-pointer disabled:opacity-40"
                        >
                          Revoke
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* PENDING INVITATIONS IN MODAL */}
              <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 font-mono block">
                  PENDING INVITATIONS
                </span>
                {totalPending === 0 ? (
                  <p className="text-[11px] text-slate-400 font-mono">All allowlisted doctors have joined the team.</p>
                ) : (
                  <div className="space-y-1.5 max-h-36 overflow-y-auto">
                    {pendingApprovals.map(p => (
                      <div key={p.id} className="flex justify-between items-center text-xs p-2 bg-amber-50 dark:bg-amber-950/20 rounded-lg">
                        <span className="font-bold text-slate-800 dark:text-slate-200">Dr {p.name}</span>
                        <span className="text-[10px] font-bold text-amber-600">Pending Approval</span>
                      </div>
                    ))}
                    {pendingInvites.map(p => (
                      <div key={p.id} className="flex justify-between items-center text-xs p-2 bg-slate-50 dark:bg-slate-950 rounded-lg">
                        <span className="font-bold text-slate-700 dark:text-slate-300">Dr {p.name}</span>
                        <span className="text-[10px] text-slate-400 font-mono">Invited · Awaiting join</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="p-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end">
              <button
                type="button"
                onClick={() => setShowInviteModal(false)}
                className="px-4 py-2 bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-bold text-xs rounded-xl cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* SHIFT MANAGER MODAL                                      */}
      {/* ======================================================== */}
      {showShiftManagerModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto animate-fade-in">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-2xl overflow-hidden shadow-2xl space-y-0 my-auto">
            <div className="p-5 bg-gradient-to-r from-slate-900 to-indigo-950 text-white flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-indigo-500/20 rounded-xl border border-indigo-400/30 text-indigo-300">
                  <Clock className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold tracking-tight">Department Duty Shift Manager</h3>
                  <p className="text-xs text-slate-300">Configure duty shift slots and hours for {activeHospitalName}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowShiftManagerModal(false)}
                className="p-1.5 text-slate-400 hover:text-white rounded-lg transition-colors cursor-pointer text-sm font-bold"
              >
                ✕
              </button>
            </div>

            <div className="p-5 max-h-[70vh] overflow-y-auto">
              <ShiftTimingsEditor
                shifts={activeShifts}
                defaultShifts={ROTA_SHIFTS}
                colorOptions={SHIFT_COLOR_OPTIONS}
                canEdit={canEditShifts}
                members={teamMembers as any[]}
                onSave={saveShiftTimings}
                onSaved={() => window.setTimeout(() => setShowShiftManagerModal(false), 1200)}
              />
            </div>
          </div>
        </div>
      )}

      {/* Case Handover Overlay */}
      {selectedMemberForCases && (() => {
        const memberEmailLower = selectedMemberForCases.email.toLowerCase().trim();
        const memberCases = cases.filter(c => c.doctorEmail?.toLowerCase().trim() === memberEmailLower);
        const activeMemberCases = memberCases.filter(c => !c.archivedAt && c.status === "Active");

        const handleToggleSelectCase = (caseId: string) => {
          if (selectedCaseIdsToTake.includes(caseId)) {
            setSelectedCaseIdsToTake(prev => prev.filter(id => id !== caseId));
          } else {
            setSelectedCaseIdsToTake(prev => [...prev, caseId]);
          }
        };

        const handleTakeHandoverAction = async () => {
          if (selectedCaseIdsToTake.length === 0 || !onSaveCase) return;
          setHandoverInProgress(true);
          try {
            for (const caseId of selectedCaseIdsToTake) {
              const targetCase = cases.find(c => c.id === caseId);
              if (targetCase) {
                const updated: ClinicalCase = {
                  ...targetCase,
                  doctorEmail: profile.email,
                  doctorName: "Dr. " + profile.name,
                  currentAssigneeEmail: profile.email,
                  currentAssigneeName: "Dr. " + profile.name,
                };
                await onSaveCase(updated);
              }
            }
            setHandoverSuccessMsg(`✓ Successfully took handover of ${selectedCaseIdsToTake.length} cases!`);
            setSelectedCaseIdsToTake([]);
            setTimeout(() => {
              setHandoverSuccessMsg("");
              setSelectedMemberForCases(null);
            }, 2500);
          } catch (err) {
            console.error("Error taking handover:", err);
          } finally {
            setHandoverInProgress(false);
          }
        };

        return (
          <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex justify-end animate-fade-in no-print">
            <div className="w-full max-w-xl bg-white dark:bg-slate-950 h-full overflow-y-auto shadow-2xl flex flex-col border-l border-slate-200 dark:border-slate-800">
              <div className="p-6 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white uppercase font-mono">
                    Cases Seen By: Dr {selectedMemberForCases.name}
                  </h3>
                  <p className="text-[11px] text-slate-400 font-mono">
                    {selectedMemberForCases.email} • {selectedMemberForCases.role}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedMemberForCases(null)}
                  className="p-1.5 hover:bg-slate-200 rounded-lg text-slate-500 font-bold text-xs"
                >
                  ✕ Close
                </button>
              </div>

              {handoverSuccessMsg && (
                <div className="m-6 p-4 bg-emerald-50 border border-emerald-200 rounded-xl text-xs font-bold text-emerald-700">
                  {handoverSuccessMsg}
                </div>
              )}

              <div className="p-6 flex-1 space-y-3">
                {activeMemberCases.length === 0 ? (
                  <p className="text-xs text-slate-400 font-mono text-center py-10">No active cases assigned to this clinician.</p>
                ) : (
                  activeMemberCases.map(c => (
                    <div
                      key={c.id}
                      onClick={() => handleToggleSelectCase(c.id)}
                      className={`p-3 border rounded-xl flex items-center justify-between cursor-pointer transition-all ${
                        selectedCaseIdsToTake.includes(c.id) ? "border-indigo-500 bg-indigo-50/30" : "border-slate-200"
                      }`}
                    >
                      <div>
                        <strong className="text-xs font-bold text-slate-900">{c.displayId || c.id}</strong>
                        <p className="text-[11px] text-slate-500">{c.patient?.gender || "Patient"} • Bed {c.bedNo || "Unassigned"}</p>
                      </div>
                      <input
                        type="checkbox"
                        checked={selectedCaseIdsToTake.includes(c.id)}
                        onChange={() => {}}
                        className="rounded text-indigo-600"
                      />
                    </div>
                  ))
                )}
              </div>

              {activeMemberCases.length > 0 && onSaveCase && (
                <div className="p-5 border-t border-slate-200 bg-slate-50 flex justify-end">
                  <button
                    type="button"
                    onClick={handleTakeHandoverAction}
                    disabled={selectedCaseIdsToTake.length === 0 || handoverInProgress}
                    className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-bold text-xs rounded-xl shadow-xs"
                  >
                    {handoverInProgress ? "Transferring..." : `Take Handover of ${selectedCaseIdsToTake.length} Cases`}
                  </button>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* Google Calendar Modal */}
      <GoogleCalendarModal
        isOpen={isCalendarModalOpen}
        onClose={() => setIsCalendarModalOpen(false)}
        defaultEventType={calendarModalConfig.defaultEventType}
        initialTitle={calendarModalConfig.initialTitle}
        initialDescription={calendarModalConfig.initialDescription}
        initialStartTime={calendarModalConfig.initialStartTime}
        initialEndTime={calendarModalConfig.initialEndTime}
        hospitalName={activeHospitalName}
      />

      {/* Workspace Google Calendar Sync */}
      {showWorkspaceSync && (
        <WorkspaceRotaSyncModal
          onClose={() => setShowWorkspaceSync(false)}
      onSuccess={() => {
            setShowWorkspaceSync(false);
          }} 
          teamMembers={teamMembers.filter(m => isActiveMembershipStatus(m.status) && !!m.email).map(m => ({ email: m.email, name: m.name || m.email }))}
          shifts={activeShifts}
          canEditSettings={canEditShifts}
        />
      )}

    </div>
  );
}