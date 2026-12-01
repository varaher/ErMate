// FILE: server/routes/opd.routes.ts   (NEW FILE — copy everything)
// ============================================================
// ErMate — OPD Mode: dictation / pasted note → structured OPD visit draft
// File: server/routes/opd.routes.ts
//
// Pipeline (same as ICU): requireAuth → credit meter → deidentifyText (DPDP, server-side)
//           → withFallback (existing extraction cascade, temperature 0) → JSON.
// The client sanitises the JSON again (src/opd/opdLogic.ts → sanitizeExtraction)
// and shows it as "Not yet applied" until the doctor taps Apply.
// ============================================================

import { Router, type Response } from "express";
import { requireAuth, type AuthRequest } from "../../src/middleware/auth.ts";
import { deidentifyText } from "../deidentify.ts";
import { withFallback, safeParseJSON } from "../extraction.ts";
import { meterCredits } from "../services/creditMeter.ts";
import { db } from "../../src/lib/firebase-admin.ts";
import { buildOpdExtractionPrompt, type OpdPromptVisitType } from "../opdPrompt.ts";

const router = Router();

const MAX_CHARS = 15_000;
const VISIT_TYPES: OpdPromptVisitType[] = ["NEW", "FOLLOW_UP", "REPORT_REVIEW"];

router.post(
  "/api/opd/extract",
  requireAuth,
  meterCredits("voice_extract", () => db),
  async (req: AuthRequest, res: Response) => {
    const raw = typeof req.body?.text === "string" ? req.body.text : "";
    const visitType: OpdPromptVisitType = VISIT_TYPES.includes(req.body?.visitType) ? req.body.visitType : "NEW";
    const withMedicineBlock = req.body?.blockId === "gen_med_v1";
    const text = raw.trim();
    if (!text) return res.status(400).json({ success: false, error: "Nothing was dictated." });
    if (text.length > MAX_CHARS) {
      return res.status(413).json({ success: false, error: "Dictation is too long. Please split it into parts." });
    }

    // DPDP: strip PHI before any model call.
    const phi = deidentifyText(text);

    try {
      const out = await withFallback(buildOpdExtractionPrompt(phi.deidentified, visitType, withMedicineBlock), "OPDExtract");
      const parsed = safeParseJSON(out, "OPDExtract");
      if (!parsed) {
        return res.status(502).json({ success: false, error: "Could not read the note. Please try again." });
      }
      return res.json({ success: true, data: parsed, phiProtectedCount: phi.phiCount });
    } catch (err: any) {
      console.error("[OPDExtract] failed:", err?.message);
      return res.status(503).json({ success: false, error: "OPD scribe is temporarily unavailable. Nothing was saved." });
    }
  },
);

export default router;