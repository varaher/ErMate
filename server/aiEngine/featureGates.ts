/**
 * server/aiEngine/featureGates.ts
 *
 * Strictly server-controlled workflow feature gates for Phase 2 Clinical AI Engine integration.
 *
 * Security & Safety Invariants:
 *  1. Every workflow flag defaults to `false` (exact existing production baseline behavior).
 *  2. Client request payloads (`req.body`, query params, headers, or `req.context`) can NEVER
 *     unlock candidate engines, policy modes, Gemini Neon quota, or GPT-6.3 Astra benchmark approval.
 *  3. Deterministic workflows (`NO_AI_WORKFLOWS`) and Sonnet-only Q&A / compile policies remain protected.
 *  4. Immediate rollback: disabling any `AI_ENGINE_*_ENABLED` flag reverts that workflow instantly
 *     to its untouched baseline path with zero code deploy or schema migration needed.
 */

import { getDefaultPolicyMode, isAstraBenchmarkApproved, getTaskPolicy } from "./policies.ts";
import type { ClinicalAiTaskId, PolicyMode } from "./types.ts";

export type ClinicalAiWorkflowSection =
  | "case_sheet"
  | "discharge_summary"
  | "handover"
  | "mate";

const ASTRA_ELIGIBLE_TASKS = new Set<ClinicalAiTaskId>([
  "advanced_documentation",
  "case_sheet_extract_complex",
  "discharge_summary",
  "handover_parse",
  "handover_refine",
]);

export function isCaseSheetEngineEnabled(): boolean {
  return process.env.AI_ENGINE_CASE_SHEET_ENABLED === "true";
}

export function isDischargeEngineEnabled(): boolean {
  return process.env.AI_ENGINE_DISCHARGE_ENABLED === "true";
}

export function isHandoverEngineEnabled(): boolean {
  return process.env.AI_ENGINE_HANDOVER_ENABLED === "true";
}

export function isMateEngineEnabled(): boolean {
  return process.env.AI_ENGINE_MATE_ENABLED === "true";
}

export function isSectionEngineEnabled(section: ClinicalAiWorkflowSection): boolean {
  switch (section) {
    case "case_sheet":
      return isCaseSheetEngineEnabled();
    case "discharge_summary":
      return isDischargeEngineEnabled();
    case "handover":
      return isHandoverEngineEnabled();
    case "mate":
      return isMateEngineEnabled();
    default:
      return false;
  }
}

function sectionPolicyEnvVar(section: ClinicalAiWorkflowSection): string {
  switch (section) {
    case "case_sheet":
      return "AI_POLICY_MODE_CASE_SHEET";
    case "discharge_summary":
      return "AI_POLICY_MODE_DISCHARGE_SUMMARY";
    case "handover":
      return "AI_POLICY_MODE_HANDOVER";
    case "mate":
      return "AI_POLICY_MODE_MATE";
  }
}

/**
 * Resolves effective PolicyMode exclusively from server environment variables.
 * Never inspects client request bodies, headers, or query params.
 */
export function resolveServerPolicyMode(section: ClinicalAiWorkflowSection): PolicyMode {
  if (!isSectionEngineEnabled(section)) {
    return "production_baseline";
  }
  const sectionEnv = process.env[sectionPolicyEnvVar(section)];
  if (sectionEnv === "production_baseline") return "production_baseline";
  if (sectionEnv === "candidate_modernized") return "candidate_modernized";
  return "candidate_modernized";
}

/**
 * Parses server-only `AI_ASTRA_PRIMARY_TASKS` list (e.g. "advanced_documentation,discharge_summary").
 * GPT-6.3 Astra is NEVER enabled globally, NEVER enabled before `AI_ASTRA_BENCHMARK_APPROVED=true`,
 * and NEVER permitted for Sonnet-only / Q&A / deterministic workflows.
 */
export function getServerAstraApprovedTasks(): Set<ClinicalAiTaskId> {
  if (!isAstraBenchmarkApproved()) return new Set();
  const raw = String(process.env.AI_ASTRA_PRIMARY_TASKS || "advanced_documentation").trim();
  const allowed = new Set<ClinicalAiTaskId>();
  for (const tok of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
    const taskId = tok as ClinicalAiTaskId;
    if (ASTRA_ELIGIBLE_TASKS.has(taskId)) {
      allowed.add(taskId);
    }
  }
  return allowed;
}

export interface SectionExecutionConfig {
  section: ClinicalAiWorkflowSection;
  engineEnabled: boolean;
  mode: PolicyMode;
  overrideModelLadder?: string[];
  astraPrimaryActive: boolean;
}

export function resolveSectionExecutionConfig(
  section: ClinicalAiWorkflowSection,
  taskId: ClinicalAiTaskId
): SectionExecutionConfig {
  const engineEnabled = isSectionEngineEnabled(section);
  const mode = resolveServerPolicyMode(section);
  const policy = getTaskPolicy(taskId, mode);

  let overrideModelLadder: string[] | undefined;
  let astraPrimaryActive = false;

  if (
    engineEnabled &&
    mode === "candidate_modernized" &&
    !policy.sonnetOnly &&
    isAstraBenchmarkApproved() &&
    getServerAstraApprovedTasks().has(taskId)
  ) {
    overrideModelLadder = ["gpt-6.3-astra", "claude-sonnet-5-5", "gemini-4-neon"];
    astraPrimaryActive = true;
  }

  return {
    section,
    engineEnabled,
    mode,
    overrideModelLadder,
    astraPrimaryActive,
  };
}

/**
 * Explicitly strips any client-supplied model, mode, quota, or gate fields from
 * untrusted request payloads so client inputs can never influence gate resolution.
 */
export function stripClientGateOverrides<T extends Record<string, any>>(payload: T): T {
  if (!payload || typeof payload !== "object") return payload;
  const copy: Record<string, any> = { ...payload };
  const blockedKeys = [
    "mode",
    "policyMode",
    "model",
    "modelLadder",
    "overrideModelLadder",
    "featureGate",
    "useCandidateEngine",
    "engineEnabled",
    "benchmarkGateApproved",
    "geminiNeonQuotaConfirmed",
    "astraPrimary",
    "aiCredits",
  ];
  for (const k of blockedKeys) {
    if (k in copy) delete copy[k];
  }
  return copy as T;
}
