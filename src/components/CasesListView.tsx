import React, { useState } from "react";
import { ConfirmModal } from "./shared/ConfirmModal";
import { Search, Filter, Plus, Calendar, Activity, Eye, Edit, Trash2, Clock, CheckCircle, ChevronLeft, MessageSquare, FileText, Bed, X, AlertTriangle, GraduationCap } from "lucide-react";
import { ClinicalCase } from "../types";
import DischargeSummariesPanel from "./DischargeSummariesPanel";
import { getTriageDisplay, triageBadgeClass, matchesTriageCode } from "../utils/triageScale";
import { CriticalAlertBadge } from "./shared/CriticalAlertBadge";
import { MateCaseAlert } from "./shared/MateCaseAlert";
import { computeCriticalAlerts } from "../utils/criticalAlerts";
import { isCaseArchived } from "../utils/caseLifecycle";
import { caseSyncHealth, SYNC_TEXT, type SyncLevel } from "../utils/caseRetrieval";

interface CasesListViewProps {
  cases: ClinicalCase[];
  onSelectCase: (caseId: string) => void;
  onViewSheet?: (caseId: string) => void;
  onNavigateToDischarge?: (caseId: string) => void;
  onDeleteCase: (caseId: string) => void;
  onStartFullFlow: () => void;
  onStartQuickCase: () => void;
  onNavigateToTab?: (tabId: string) => void;
  onDiscussCase?: (patientCase: ClinicalCase, mode?: "discuss" | "rounds") => void;
  onDeleteAllCases?: () => void;
  onAssignBed?: (caseId: string, bedInput: string) => Promise<{ success: boolean; error?: string; assignedBed?: string }>;
  physicalBedCapacity?: number;
  isIndependent?: boolean;
  isPlatformAdmin?: boolean;
  /** Put an archived case back on the active list (3 Dec 2026). Resolves true when saved. */
  onRestoreCase?: (caseId: string) => Promise<boolean>;
  /** Which account / workspace this list comes from — lets devices sharing a login be compared. */
  scopeLabel?: string;
  /** Server-sync state of the case list (3 Dec 2026). */
  syncLevel?: SyncLevel;
  lastServerConfirmedAt?: string | null;
  syncErrors?: string[];
}

export default function CasesListView({
  cases,
  onSelectCase,
  onViewSheet,
  onNavigateToDischarge,
  onDeleteCase,
  onStartFullFlow,
  onStartQuickCase,
  onNavigateToTab,
  onDiscussCase,
  onDeleteAllCases,
  onAssignBed,
  physicalBedCapacity = 30,
  isIndependent = false,
  isPlatformAdmin = false,
  onRestoreCase,
  scopeLabel,
  syncLevel,
  lastServerConfirmedAt,
  syncErrors = [],
}: CasesListViewProps) {
  const [searchTerm, setSearchTerm] = useState("");
  const [assigningBedCase, setAssigningBedCase] = useState<ClinicalCase | null>(null);
  const [bedInputValue, setBedInputValue] = useState("");
  const [assignBedError, setAssignBedError] = useState<string | null>(null);
  const [isAssigningBed, setIsAssigningBed] = useState(false);

  const handleConfirmAssignBed = async () => {
    if (!assigningBedCase || !onAssignBed) return;
    setIsAssigningBed(true);
    setAssignBedError(null);
    try {
      const res = await onAssignBed(assigningBedCase.id, bedInputValue);
      if (res.success) {
        setAssigningBedCase(null);
        setBedInputValue("");
      } else {
        setAssignBedError(res.error || "Failed to assign bed.");
      }
    } catch (err: any) {
      setAssignBedError(err?.message || "Failed to assign bed.");
    } finally {
      setIsAssigningBed(false);
    }
  };
  const [caseToDelete, setCaseToDelete] = useState<{ id: string; name: string } | null>(null);
  const [showDeleteAllConfirm, setShowDeleteAllConfirm] = useState(false);
  const [statusFilter, setStatusFilter] = useState<"All" | "Active" | "Triage" | "Admitted" | "Discharged" | "Transferred" | "MLC" | "Archived">("All");
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const restore = async (id: string) => {
    if (!onRestoreCase || restoringId) return;
    setRestoringId(id);
    try { await onRestoreCase(id); } finally { setRestoringId(null); }
  };
  const [triageFilter, setTriageFilter] = useState<"All" | "P1" | "P2" | "P3" | "P4" | "P5">("All");
  const [ageGroupFilter, setAgeGroupFilter] = useState<"All" | "Adult" | "Pediatric">("All");

  const filteredCases = cases.filter((c) => {
    const matchesSearch = 
      c.patient.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      c.patient.presentingComplaint.toLowerCase().includes(searchTerm.toLowerCase()) ||
      (c.provisionalPrimaryDiagnosis || "").toLowerCase().includes(searchTerm.toLowerCase()) ||
      (c.doctorName || "").toLowerCase().includes(searchTerm.toLowerCase()) ||
      (c.displayId && c.displayId.toLowerCase().includes(searchTerm.toLowerCase())) ||
      c.id.toLowerCase().includes(searchTerm.toLowerCase());

    let matchesStatus = true;
    const dispType = c.dispositionDetails?.dispositionType || c.dispositionAndPlan?.dispositionStatus;
    if (statusFilter === "Active") {
      matchesStatus = !isCaseArchived(c) && (c.status === "Active" || !c.status);
    } else if (statusFilter === "Triage") {
      matchesStatus = !isCaseArchived(c) && c.status === "Triage";
    } else if (statusFilter === "Discharged") {
      matchesStatus = c.status === "Discharged" || dispType === "Discharge";
    } else if (statusFilter === "Admitted") {
      matchesStatus = dispType === "Admit" || dispType === "ICU" || (c.status as string) === "Admitted";
    } else if (statusFilter === "Transferred") {
      matchesStatus = dispType === "Refer" || (c.status as string) === "Transferred";
    } else if (statusFilter === "Archived") {
      matchesStatus = isCaseArchived(c);
    } else if (statusFilter === "MLC") {
      matchesStatus = Boolean(c.patient.isMlc || c.patient.mlcDetails?.isMlc || (c as any).isMLC);
    }

    const matchesTriage = 
      triageFilter === "All" ||
      matchesTriageCode(c.patient, triageFilter);

    const matchesAgeGroup = 
      ageGroupFilter === "All" ||
      (ageGroupFilter === "Pediatric" && c.isPediatric) ||
      (ageGroupFilter === "Adult" && !c.isPediatric);

    return matchesSearch && matchesStatus && matchesTriage && matchesAgeGroup;
  });

  const resetFilters = () => {
    setSearchTerm("");
    setStatusFilter("All");
    setTriageFilter("All");
    setAgeGroupFilter("All");
  };

  const isFiltered = searchTerm !== "" || statusFilter !== "All" || triageFilter !== "All" || ageGroupFilter !== "All";

  return (
    <div className="space-y-6 animate-fade-in" id="cases-list-container">
      {onNavigateToTab && (
        <button
          type="button"
          onClick={() => onNavigateToTab("dashboard")}
          className="inline-flex items-center gap-1 text-xs font-bold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 transition-all cursor-pointer"
        >
          <ChevronLeft className="w-4 h-4 text-emerald-500" /> Back to Dashboard
        </button>
      )}

      {/* Header Panel */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl md:text-2xl font-bold font-display text-slate-900 dark:text-white">
              {isIndependent ? "My Cases" : "Case Registry & History"}
            </h1>
            <span className="text-[10px] font-mono bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 px-2 py-0.5 rounded-full font-bold">
              {filteredCases.length} of {cases.length} Records
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-2xl">
            {isIndependent
              ? "Searchable registry of your emergency patient records, clinical history, and discharge summaries. For live real-time management and active triage, use Dashboard."
              : "Searchable registry of authorized emergency patient records, clinical history, and discharge summaries. For live real-time bed management and active triage, use Dashboard."}
          </p>
          {scopeLabel && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 font-mono" data-testid="cases-scope">{scopeLabel}</p>
          )}
          {syncLevel && (
            <p data-testid="cases-sync" className={`text-[11px] mt-1 font-semibold ${syncLevel === "verified" ? "text-emerald-700 dark:text-emerald-300" : syncLevel === "failed" ? "text-rose-700 dark:text-rose-300" : "text-amber-700 dark:text-amber-300"}`}>
              {SYNC_TEXT[syncLevel]}{lastServerConfirmedAt ? ` · last server check ${new Date(lastServerConfirmedAt).toLocaleTimeString()}` : ""}
              {syncErrors.length > 0 ? ` (${syncErrors.join(", ")})` : ""}
            </p>
          )}
          <details className="mt-1 text-[11px] text-slate-500 dark:text-slate-400" data-testid="cases-health">
            <summary className="cursor-pointer font-semibold">Case sync health · How this list works</summary>
            {(() => {
              const h = caseSyncHealth(cases);
              return (
                <div className="mt-1 space-y-0.5">
                  <p>{h.total} cases on this account: {h.team} team · {h.personal} personal · {h.legacy} older records · {h.archived} archived{h.missingOwnership ? ` · ${h.missingOwnership} without owner details` : ""}</p>
                  {h.duplicateDisplayIds.length > 0 && <p className="text-amber-700 dark:text-amber-300">Same case number used twice: {h.duplicateDisplayIds.slice(0, 5).join(", ")}</p>}
                  <p>"All" shows every case this account can open — team and personal, current and old, archived included. Home shows only the current shift; this registry is the full list on every device.</p>
                  <p>Archived cases: use the Archived filter and Restore. Discharged cases come back as records; open cases return to the ER only if their bed is still free.</p>
                </div>
              );
            })()}
          </details>
        </div>
        <div className="flex flex-wrap gap-2.5">
          <button
            onClick={() => onStartFullFlow()}
            className="px-4 py-2 bg-gradient-to-r from-emerald-600 via-teal-600 to-purple-600 hover:from-emerald-700 hover:via-teal-700 hover:to-purple-700 text-white text-xs font-bold rounded-lg transition-all flex items-center gap-1 shadow-sm"
          >
            <Plus className="w-4 h-4" /> Standard Triage Case
          </button>
          <button
            onClick={() => onStartQuickCase()}
            className="px-4 py-2 bg-slate-100 dark:bg-slate-900 hover:bg-slate-200 dark:hover:bg-slate-800 border text-slate-700 dark:text-slate-300 text-xs font-semibold rounded-lg transition-all"
          >
            Quick Case
          </button>
          {onDeleteAllCases && isPlatformAdmin && (
            <button
              onClick={() => {
                setShowDeleteAllConfirm(true);
              }}
              className="px-4 py-2 bg-red-50 dark:bg-red-950/30 hover:bg-red-100 dark:hover:bg-red-900/40 border border-red-200 dark:border-red-900/50 text-red-600 dark:text-red-400 text-xs font-semibold rounded-lg transition-all flex items-center gap-1 shadow-sm"
              title="Delete All Cases"
            >
              <Trash2 className="w-4 h-4" /> Clear All
            </button>
          )}
        </div>
      </div>

      {/* Discharge summaries prepared in the last 24 hours (25 Nov 2026) */}
      {onNavigateToDischarge && <DischargeSummariesPanel cases={cases} onOpen={(id) => onNavigateToDischarge(id)} limit={5} />}

      {/* Filter and Search controls */}
      <div className="space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          {/* Search Input */}
          <div className="relative md:col-span-2">
            <Search className="absolute left-3 top-2.5 w-4.5 h-4.5 text-slate-400" />
            <input
              type="text"
              placeholder="Search by bed, case ID, complaint, diagnosis, or doctor..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-8 py-2 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-xs text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => setSearchTerm("")}
                className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 text-xs"
              >
                ✕
              </button>
            )}
          </div>

          {/* Triage Filter */}
          <div className="flex gap-1 bg-slate-50 dark:bg-slate-950 p-1 rounded-lg border border-slate-200 dark:border-slate-800 overflow-x-auto">
            {(["All", "P1", "P2", "P3", "P4", "P5"] as const).map((filter) => (
              <button
                key={filter}
                onClick={() => setTriageFilter(filter)}
                className={`text-[11px] px-2.5 py-1 font-bold rounded-md transition-all shrink-0 ${
                  triageFilter === filter
                    ? "bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-xs"
                    : "text-slate-500 hover:text-slate-800 dark:hover:text-slate-300"
                }`}
              >
                {filter === "All" ? "All Triage" : filter}
              </button>
            ))}
          </div>

          {/* Age Group Filter */}
          <div className="flex gap-1 bg-slate-50 dark:bg-slate-950 p-1 rounded-lg border border-slate-200 dark:border-slate-800 overflow-x-auto">
            {(["All", "Adult", "Pediatric"] as const).map((filter) => (
              <button
                key={filter}
                onClick={() => setAgeGroupFilter(filter)}
                className={`text-[11px] px-3 py-1 font-bold rounded-md transition-all shrink-0 ${
                  ageGroupFilter === filter
                    ? "bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-xs"
                    : "text-slate-500 hover:text-slate-800 dark:hover:text-slate-300"
                }`}
              >
                {filter}
              </button>
            ))}
          </div>
        </div>

        {/* Status Filter buttons */}
        <div className="flex items-center justify-between gap-2 overflow-x-auto pb-1">
          <div className="flex gap-1 bg-slate-50 dark:bg-slate-950 p-1 rounded-lg border border-slate-200 dark:border-slate-800">
            {(["All", "Active", "Triage", "Admitted", "Discharged", "Transferred", "MLC", "Archived"] as const).map((filter) => (
              <button
                key={filter}
                onClick={() => setStatusFilter(filter)}
                className={`text-[11px] px-3 py-1 font-bold rounded-md transition-all shrink-0 ${
                  statusFilter === filter
                    ? "bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-xs"
                    : "text-slate-500 hover:text-slate-800 dark:hover:text-slate-300"
                }`}
              >
                {filter === "All" ? "All Statuses" : filter}
              </button>
            ))}
          </div>

          {isFiltered && (
            <button
              type="button"
              onClick={resetFilters}
              className="text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:underline px-2 py-1 shrink-0 cursor-pointer"
            >
              Reset Filters
            </button>
          )}
        </div>
      </div>

      {/* Grid of cases */}
      {filteredCases.length === 0 ? (
        <div className="bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-12 text-center">
          <Activity className="w-12 h-12 mx-auto text-slate-300 dark:text-slate-700 mb-4 animate-pulse-slow" />
          <h3 className="text-base font-bold text-slate-700 dark:text-slate-300">No cases matched your filter criteria</h3>
          <p className="text-xs text-slate-400 mt-1 max-w-md mx-auto">
            {searchTerm ? `No results for "${searchTerm}".` : "No records match the selected status or triage criteria."} Try adjusting or resetting your filters.
          </p>
          {isFiltered && (
            <button
              type="button"
              onClick={resetFilters}
              className="mt-4 px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold rounded-lg transition-all"
            >
              Reset All Filters
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredCases.map((c, idx) => {
            const abnormalVitals = Object.entries(c.vitals).filter(([k, v]) => {
              if (!v) return false;
              const n = parseFloat(v);
              if (isNaN(n)) return false;
              if (c.isPediatric) {
                if (k === "hr" && (n < 70 || n > 120)) return true;
                if (k === "rr" && (n < 18 || n > 30)) return true;
                if (k === "spo2" && n < 94) return true;
              } else {
                if (k === "hr" && (n < 60 || n > 100)) return true;
                if (k === "rr" && (n < 12 || n > 20)) return true;
                if (k === "spo2" && n < 94) return true;
              }
              return false;
            }).length;

            return (
              <div
                key={`${c.id}-${idx}`}
                className="bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 hover:border-blue-300 dark:hover:border-blue-900 rounded-xl p-5 shadow-sm hover:shadow-md transition-all flex flex-col justify-between group"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span title={getTriageDisplay(c.patient).label} className={`text-[9px] px-2 py-0.5 rounded font-mono font-bold border ${
                          triageBadgeClass(getTriageDisplay(c.patient).tone, "outline-soft")
                        }`}>
                          {getTriageDisplay(c.patient).code}
                        </span>
                        {c.isPediatric ? (
                          <span className="text-[9px] bg-sky-50 text-sky-700 border border-sky-100 px-1.5 py-0.2 rounded font-semibold uppercase">
                            Pediatric
                          </span>
                        ) : (
                          <span className="text-[9px] bg-blue-50 text-blue-700 border border-blue-100 px-1.5 py-0.2 rounded font-semibold uppercase">
                            Adult
                          </span>
                        )}
                        <span className="text-[9px] font-mono font-medium px-1.5 py-0.2 rounded bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-500">
                          {c.displayId || c.id}
                        </span>
                        <CriticalAlertBadge alerts={computeCriticalAlerts(c)} />
                        <MateCaseAlert caseData={c} />
                      </div>
                      <h3 className="text-sm font-bold text-slate-800 dark:text-white mt-1 group-hover:text-blue-600 transition-colors">
                        {c.patient.name}
                      </h3>
                    </div>

                    {isCaseArchived(c) ? (
                      <span className="flex items-center gap-1.5">
                        <span className="text-[10px] px-2 py-0.5 rounded-full font-semibold bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400 font-mono" title={`Archived: ${c.archiveReason || "incomplete_case_24h"}`}>
                          Archived
                        </span>
                        {onRestoreCase && (
                          <button type="button" disabled={restoringId === c.id}
                            onClick={(e) => { e.stopPropagation(); void restore(c.id); }}
                            className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
                            title="Put this case back on the active list">
                            {restoringId === c.id ? "Restoring…" : "Restore"}
                          </button>
                        )}
                      </span>
                    ) : (
                      <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${
                        c.status === "Discharged"
                          ? "bg-slate-100 text-slate-600 dark:bg-slate-900 dark:text-slate-400"
                          : "bg-blue-50 text-blue-700 dark:bg-blue-950/20 dark:text-blue-400 animate-pulse-slow"
                      }`}>
                        {c.status}
                      </span>
                    )}
                  </div>

                  <div className="text-xs text-slate-500 space-y-1 pt-1.5 border-t border-slate-100 dark:border-slate-900 font-mono">
                    <p className="truncate"><span className="font-semibold text-slate-700 dark:text-slate-300">Complaint:</span> {c.patient.presentingComplaint}</p>
                    <p><span className="font-semibold text-slate-700 dark:text-slate-300">Vitals:</span> HR {c.vitals.hr || "N/A"} | BP {c.vitals.bp || "N/A"}</p>
                    <p className="flex items-center gap-1">
                      <span className="font-semibold text-slate-700 dark:text-slate-300">Opened:</span> {c.patient.dateOpened}
                    </p>
                  </div>

                  {abnormalVitals > 0 && (
                    <div className="bg-rose-50/50 dark:bg-rose-950/10 text-rose-700 dark:text-rose-400 px-2.5 py-1 rounded-md text-[10px] font-semibold flex items-center gap-1 font-mono">
                      <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-ping" />
                      {abnormalVitals} Abnormal vital parameter alerts flagged
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between border-t border-slate-100 dark:border-slate-900 pt-3 mt-4">
                  <div className="text-[10px] text-slate-400 font-mono flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" />
                    ~{c.timeSpentMin} mins spent
                  </div>

                  <div className="flex items-center gap-1.5">
                    {onDiscussCase && (
                      <button
                        onClick={() => onDiscussCase(c, "discuss")}
                        className="px-2 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 dark:bg-blue-950/40 dark:hover:bg-blue-900/60 dark:text-blue-300 border border-blue-200 dark:border-blue-800 rounded-lg text-xs font-semibold transition-all flex items-center gap-1"
                        title="Discuss case with AI Assistant"
                      >
                        <MessageSquare className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                        <span>Discuss</span>
                      </button>
                    )}
                    {onDiscussCase && (
                      <button
                        onClick={() => onDiscussCase(c, "rounds")}
                        className="px-2 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 dark:bg-indigo-950/40 dark:hover:bg-indigo-900/60 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 rounded-lg text-xs font-semibold transition-all flex items-center gap-1"
                        title="7-Lens Clinical Rounds learning & debrief"
                      >
                        <GraduationCap className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                        <span>Rounds</span>
                      </button>
                    )}
                    <button
                      onClick={() => onViewSheet ? onViewSheet(c.id) : onSelectCase(c.id)}
                      className="p-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 dark:bg-indigo-950/40 dark:hover:bg-indigo-900/60 dark:text-indigo-300 rounded-lg transition-all cursor-pointer"
                      title="View Case Sheet"
                    >
                      <Eye className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                    </button>
                    <button
                      onClick={() => onSelectCase(c.id)}
                      className="p-1.5 bg-slate-50 hover:bg-slate-100 text-slate-600 hover:text-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800 dark:text-slate-400 rounded-lg transition-all cursor-pointer"
                      title="Edit Case Sheet Form"
                    >
                      <Edit className="w-4 h-4" />
                    </button>
                    {onNavigateToDischarge && (
                      <button
                        onClick={() => onNavigateToDischarge(c.id)}
                        className="p-1.5 bg-purple-50 hover:bg-purple-100 text-purple-700 dark:bg-purple-950/40 dark:hover:bg-purple-900/60 dark:text-purple-300 rounded-lg transition-all cursor-pointer"
                        title="View / Edit Discharge Summary Card"
                      >
                        <FileText className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                      </button>
                    )}
                    {isPlatformAdmin ? (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          e.preventDefault();
                          setCaseToDelete({ id: c.id, name: c.patient.name });
                        }}
                        className="p-1.5 bg-rose-50 hover:bg-rose-100 text-rose-500 hover:text-rose-700 dark:bg-rose-950/20 dark:hover:bg-rose-950/40 rounded-lg transition-all cursor-pointer"
                        title="Delete Case"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled
                        className="p-1.5 opacity-30 cursor-not-allowed text-slate-400 dark:text-slate-600 rounded-lg"
                        title="Only the platform administrator can delete cases"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <ConfirmModal
        isOpen={!!caseToDelete}
        title="Delete Case"
        message={
          <>
            Are you sure you want to delete the case for <strong className="text-slate-900 dark:text-white">{caseToDelete?.name}</strong>? This action cannot be undone.
          </>
        }
        confirmText="Delete Case"
        onConfirm={() => {
          if (caseToDelete && onDeleteCase) onDeleteCase(caseToDelete.id);
          setCaseToDelete(null);
        }}
        onCancel={() => setCaseToDelete(null)}
      />

      <ConfirmModal
        isOpen={showDeleteAllConfirm}
        title="Delete All Cases"
        message="Are you sure you want to delete ALL cases in ErMate? This action cannot be undone."
        confirmText="Delete All"
        onConfirm={() => {
          if (onDeleteAllCases) onDeleteAllCases();
          setShowDeleteAllConfirm(false);
        }}
        onCancel={() => setShowDeleteAllConfirm(false)}
      />
    </div>
  );
}