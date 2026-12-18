/**
 * POST /api/case-sheet/hpi-from-case
 * Writes the History of Present Illness from the whole recorded case (server/caseSummaryHpi.ts).
 * Protected by requireAuth. Not credit-metered (a few paise per case, part of preparing the sheet).
 * Body: HpiCaseInput — history fields only; no patient name / UHID is sent by the app.
 */
import { Router, type Response } from "express";
import Anthropic from "@anthropic-ai/sdk";
import { requireAuth, type AuthRequest } from "../../src/middleware/auth.ts";
import {
  writeHpiFromCase,
  defaultHpiModels,
  hasHistoryContent,
  buildSafeCaseText,
  buildUserPrompt,
  pronounFor,
  HPI_SYSTEM_PROMPT,
  cleanHpiOutput,
  type HpiCaseInput,
} from "../caseSummaryHpi.ts";
import {
  executeClinicalAiTask,
  type EngineOptions,
} from "../aiEngine/engine.ts";
import {
  isCaseSheetEngineEnabled,
  resolveSectionExecutionConfig,
  stripClientGateOverrides,
} from "../aiEngine/featureGates.ts";

const router = Router();

let anthropicClient: Anthropic | null = null;
function getAnthropic(): Anthropic | null {
  if (anthropicClient) return anthropicClient;
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key || !key.trim() || key === "MY_ANTHROPIC_API_KEY") return null;
  anthropicClient = new Anthropic({ apiKey: key });
  return anthropicClient;
}

const field = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, 4000) : null);

export interface HpiRouteDeps {
  engineOptions?: EngineOptions;
}

export function createHpiFromCaseHandler(deps: HpiRouteDeps = {}) {
  return async (req: AuthRequest, res: Response) => {
    try {
      const b = stripClientGateOverrides(req.body || {});
      const input: HpiCaseInput = {
        sex: field(b.sex),
        presentingComplaint: field(b.presentingComplaint),
        symptoms: field(b.symptoms),
        events: field(b.events),
        currentHpi: field(b.currentHpi),
        pastHistory: field(b.pastHistory),
        surgicalHistory: field(b.surgicalHistory),
        medications: field(b.medications),
        arrivalMode: field(b.arrivalMode),
        notes: field(b.notes),
      };

      if (!isCaseSheetEngineEnabled()) {
        const result = await writeHpiFromCase(input, defaultHpiModels(getAnthropic));
        return res.json({ success: true, ...result });
      }

      if (!hasHistoryContent(input)) {
        return res.json({ success: true, hpi: null, source: "none", reason: "no history recorded" });
      }

      const safeText = buildSafeCaseText(input);
      const userPrompt = buildUserPrompt(safeText, pronounFor(input.sex));
      const cfg = resolveSectionExecutionConfig("case_sheet", "case_sheet_hpi");

      const aiRes = await executeClinicalAiTask<{ hpi: string }>(
        {
          taskId: "case_sheet_hpi",
          mode: cfg.mode,
          overrideModelLadder: cfg.overrideModelLadder,
          sourceText: safeText,
          buildPrompt: () => ({
            systemPrompt: HPI_SYSTEM_PROMPT,
            userPrompt,
          }),
          context: {
            uid: req.user?.uid ? String(req.user.uid) : null,
          },
        },
        deps.engineOptions
      );

      if (aiRes.ok && aiRes.data?.hpi) {
        const cleaned = cleanHpiOutput(aiRes.data.hpi, safeText);
        if (cleaned) {
          return res.json({
            success: true,
            hpi: cleaned,
            source: "ai",
            provider: aiRes.provider,
            model: aiRes.model,
            verificationStatus: aiRes.verificationStatus,
          });
        }
      }

      return res.status(503).json({
        success: false,
        hpi: null,
        source: "none",
        error: "Could not write the HPI right now.",
        verificationStatus: aiRes.verificationStatus,
      });
    } catch (error: any) {
      console.error("[HPI from case] failed:", error?.message || error);
      // Never fabricate: the app keeps whatever HPI the case already has.
      return res.status(503).json({ success: false, hpi: null, source: "none", error: "Could not write the HPI right now." });
    }
  };
}

router.post("/hpi-from-case", requireAuth, createHpiFromCaseHandler());

export default router;