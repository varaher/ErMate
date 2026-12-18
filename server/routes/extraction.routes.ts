// ============================================================
// ErMate — Express Routes for Extraction
// File: server/routes/extraction.routes.ts
// ============================================================

import { createHash } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { GoogleGenAI, Type } from '@google/genai';
import {
  extractClinicalData,
  extractHandoverData,
  generateDischargeSummary,
  generateDifferentials,
} from '../extraction.ts';
import { generateDischargeSummary as generateEMRDischargeSummary } from '../dischargeSummary.ts';
import { requireAuth, type AuthRequest } from '../../src/middleware/auth.ts';
import { deidentifyText } from '../deidentify.ts';
import { meterCredits } from '../services/creditMeter.ts';
import { db } from '../../src/lib/firebase-admin.ts';
import { sanitizeDiagnosticMessage, validateOutboundPayloadNoPhi } from '../aiEngine/privacy.ts';
const router = Router();

const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_REDACTION_METHODS = new Set(['cropped_redacted', 'no_phi_visible', 'deidentified_copy']);
const MAX_REVIEW_AGE_MS = 15 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 2 * 60 * 1000;

export interface HandoverImageDeidentificationReview {
  reviewedByClinician?: boolean;
  phiRemovedConfirmed?: boolean;
  redactionMethod?: string;
  imageSha256?: string;
  reviewedAt?: string;
}

export interface HandoverImageValidationResult {
  allowed: boolean;
  mode: 'text_only' | 'image_only_approved' | 'combined_approved_image' | 'blocked';
  httpStatus?: number;
  code?: 'EMPTY_INPUT' | 'UNAPPROVED_IMAGE_BLOCKED' | 'IMAGE_ATTESTATION_INVALID' | 'INVALID_IMAGE_MIME';
  error?: string;
  imagePreserved: boolean;
  mimeType?: string;
}

/**
 * AI-15 & AI-21: Server-side validation for Handover Quick Paste image transmission.
 *
 * Enforces:
 * 1. Text-only requests proceed directly to the de-identified text pipeline.
 * 2. Any request with an attached image (image-only OR combined image+text) is BLOCKED
 *    unless explicit clinician de-identification review is supplied — NEVER silently
 *    dropping the image to fall through to text.
 * 3. Client-supplied boolean `imageApprovedForTransmission: true` ALONE is NEVER
 *    treated as proof of de-identification; requires structured attestation + matching
 *    SHA-256 hash of the attached image + fresh review timestamp (<= 15 min).
 */
export function validateHandoverImageTransmissionRequest(
  body: {
    image?: unknown;
    mimeType?: unknown;
    rawText?: unknown;
    imageApprovedForTransmission?: unknown;
    imageDeidentificationReview?: HandoverImageDeidentificationReview | unknown;
  },
  now: Date = new Date()
): HandoverImageValidationResult {
  const hasText = typeof body?.rawText === 'string' && body.rawText.trim().length > 0;
  const hasImage = typeof body?.image === 'string' && body.image.length > 10;

  if (!hasText && !hasImage) {
    return {
      allowed: false,
      mode: 'blocked',
      httpStatus: 400,
      code: 'EMPTY_INPUT',
      error: 'No text or image provided for handover extraction',
      imagePreserved: false,
    };
  }

  if (!hasImage) {
    return {
      allowed: true,
      mode: 'text_only',
      imagePreserved: false,
    };
  }

  const imageStr = body.image as string;
  const rawMime = typeof body?.mimeType === 'string' && body.mimeType.trim() ? body.mimeType.trim().toLowerCase() : 'image/jpeg';
  if (!ALLOWED_IMAGE_MIME_TYPES.has(rawMime)) {
    return {
      allowed: false,
      mode: 'blocked',
      httpStatus: 400,
      code: 'INVALID_IMAGE_MIME',
      error: 'Unsupported clinical image format. Upload JPEG, PNG, or WebP, or paste de-identified text instead.',
      imagePreserved: true,
    };
  }

  if (body?.imageApprovedForTransmission !== true) {
    return {
      allowed: false,
      mode: 'blocked',
      httpStatus: 403,
      code: 'UNAPPROVED_IMAGE_BLOCKED',
      error:
        'Clinical images cannot be sent to external AI without explicit de-identification review. Review and redact patient identifiers, or remove the image and submit de-identified text instead.',
      imagePreserved: true,
    };
  }

  const review =
    body?.imageDeidentificationReview && typeof body.imageDeidentificationReview === 'object'
      ? (body.imageDeidentificationReview as HandoverImageDeidentificationReview)
      : null;

  if (!review) {
    return {
      allowed: false,
      mode: 'blocked',
      httpStatus: 403,
      code: 'IMAGE_ATTESTATION_INVALID',
      error:
        'Image approval requires a structured clinician de-identification review bound to the attached image. Please complete the image review checklist or remove the image and enter text instead.',
      imagePreserved: true,
    };
  }

  if (
    review.reviewedByClinician !== true ||
    review.phiRemovedConfirmed !== true ||
    typeof review.redactionMethod !== 'string' ||
    !ALLOWED_REDACTION_METHODS.has(review.redactionMethod)
  ) {
    return {
      allowed: false,
      mode: 'blocked',
      httpStatus: 403,
      code: 'IMAGE_ATTESTATION_INVALID',
      error:
        'Incomplete image de-identification review. Confirm clinician review, PHI redaction, and redaction method before submitting.',
      imagePreserved: true,
    };
  }

  const reviewedMs = typeof review.reviewedAt === 'string' ? Date.parse(review.reviewedAt) : NaN;
  const nowMs = now.getTime();
  if (!Number.isFinite(reviewedMs) || nowMs - reviewedMs > MAX_REVIEW_AGE_MS || reviewedMs - nowMs > MAX_FUTURE_SKEW_MS) {
    return {
      allowed: false,
      mode: 'blocked',
      httpStatus: 403,
      code: 'IMAGE_ATTESTATION_INVALID',
      error:
        'Image de-identification review expired. Please review the attached image again before transmitting.',
      imagePreserved: true,
    };
  }

  const expectedSha = createHash('sha256').update(imageStr, 'utf8').digest('hex');
  const providedSha = typeof review.imageSha256 === 'string' ? review.imageSha256.trim().toLowerCase() : '';
  if (!/^[a-f0-9]{64}$/.test(providedSha) || providedSha !== expectedSha) {
    return {
      allowed: false,
      mode: 'blocked',
      httpStatus: 403,
      code: 'IMAGE_ATTESTATION_INVALID',
      error:
        'Image de-identification review does not match the attached image. Please re-review the current image or switch to text-only entry.',
      imagePreserved: true,
    };
  }

  return {
    allowed: true,
    mode: hasText ? 'combined_approved_image' : 'image_only_approved',
    imagePreserved: true,
    mimeType: rawMime,
  };
}

// ── Route 1: Voice dictation → case extraction ────────────────
// Called after Sarvam transcribes the audio
router.post(
  '/api/voice/extract-clinical',
  requireAuth,
  meterCredits('voice_extract', () => db),
  async (req: AuthRequest, res: Response) => {
    const transcript = req.body.transcript || req.body.dictation;

    if (!transcript || typeof transcript !== 'string' || !transcript.trim()) {
      return res.status(400).json({
        success: false,
        error: 'No transcript provided',
      });
    }

    console.log('[Route] extract-clinical — length:', transcript.length);

    const result = await extractClinicalData(transcript);

    if (!result.success) {
      return res.status(500).json(result);
    }

    return res.json({
      success: true,
      data: result.data || result.extracted,
      extracted: result.extracted || result.data,
      isHeuristicFallback: result.isHeuristicFallback || false
    });
  }
);

// ── Route 2: Paste EMR & Case Sheet Image → handover extraction ─────────────────

export interface HandoverParseStructuredDeps {
  runImageVision?: (input: {
    image: string;
    mimeType: string;
    textPrompt: string;
    systemInstruction: string;
    schema: Record<string, any>;
  }) => Promise<Record<string, any> | null>;
  runTextExtraction?: (
    rawText: string,
    doctorName?: string,
    patientName?: string
  ) => Promise<any>;
}

async function defaultRunImageVision(input: {
  image: string;
  mimeType: string;
  textPrompt: string;
  systemInstruction: string;
  schema: Record<string, any>;
}): Promise<Record<string, any> | null> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('ErMate API key is missing');
  }
  const ai = new GoogleGenAI({ apiKey });
  const imagePart = {
    inlineData: {
      mimeType: input.mimeType || "image/jpeg",
      data: input.image,
    },
  };
  const textPart = { text: input.textPrompt };
  const candidates = ['gemini-2.0-flash', 'gemini-1.5-flash'];
  let lastErr: any = null;

  for (const modelCandidate of candidates) {
    try {
      const resp = await ai.models.generateContent({
        model: modelCandidate,
        contents: { parts: [imagePart, textPart] },
        config: {
          systemInstruction: input.systemInstruction,
          temperature: 0.0,
          responseMimeType: "application/json",
          responseSchema: input.schema,
        },
      });
      if (resp.text) {
        return JSON.parse(resp.text);
      }
    } catch (mErr: any) {
      lastErr = mErr;
      console.warn(
        `[Parse-Structured Vision] Candidate ${modelCandidate} failed:`,
        sanitizeDiagnosticMessage(mErr?.message || String(mErr))
      );
    }
  }
  if (lastErr) throw lastErr;
  return null;
}

export function createHandoverParseStructuredHandler(deps: HandoverParseStructuredDeps = {}) {
  const runImageVision = deps.runImageVision || defaultRunImageVision;
  const runTextExtraction =
    deps.runTextExtraction ||
    ((rawText: string, doctorName?: string, patientName?: string) =>
      extractHandoverData(rawText, doctorName, patientName));

  return async (req: AuthRequest, res: Response) => {
    const {
      image,
      mimeType,
      rawText,
      doctorName,
      patientName,
      imageApprovedForTransmission,
      imageDeidentificationReview,
      textOnlyContinuationAfterImageFailure,
    } = req.body || {};

    const hasText = typeof rawText === 'string' && rawText.trim().length > 0;
    const hasImage = typeof image === 'string' && image.length > 10;

    // AI-15 & AI-21: Strict server-side image approval gate (never silently drops attached image)
    const imgCheck = validateHandoverImageTransmissionRequest({
      image,
      mimeType,
      rawText,
      imageApprovedForTransmission,
      imageDeidentificationReview,
    });

    if (!imgCheck.allowed) {
      return res.status(imgCheck.httpStatus || 403).json({
        success: false,
        code: imgCheck.code,
        error: imgCheck.error,
        imagePreserved: imgCheck.imagePreserved,
        requiresImageReview: imgCheck.code === 'UNAPPROVED_IMAGE_BLOCKED' || imgCheck.code === 'IMAGE_ATTESTATION_INVALID',
      });
    }

    console.log('[Route] parse-structured — text length:', hasText ? rawText.length : 0, 'hasImage:', hasImage, 'mode:', imgCheck.mode);

    if (hasImage) {
      const schema = {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING, description: "Bed ID or anonymized patient label only (never personal patient name)" },
          ageGender: { type: Type.STRING, description: "Age and gender (e.g., 57F, 45y / Male, or 'Unknown')" },
          inERSince: { type: Type.STRING, description: "Time or timestamp when patient arrived" },
          triage: { type: Type.STRING, description: "Triage Priority level ('P1 (Immediate)', 'P2 (Urgent)', 'P3 (Non-Urgent)')" },
          vitals: { type: Type.STRING, description: "Vital signs extracted or summarized" },
          presentingComplaint: { type: Type.STRING, description: "Chief presenting complaint, primary symptoms, onset, duration" },
          rawNotes: { type: Type.STRING, description: "Transcription or compilation of raw text" },
          structuredSBAR: {
            type: Type.OBJECT,
            properties: {
              situation: { type: Type.STRING, description: "Situation (S): Bed/room, age/gender, and FULL provisional diagnosis. Do not use generic placeholders like 'Under evaluation'." },
              background: { type: Type.STRING, description: "Background (B): Extract ALL details of comorbidities, past medical history, and surgical history. NEVER return 'No background parsed'." },
              assessment: { type: Type.STRING, description: "Assessment (A): Most recent vitals, physical exam highlights, investigations." },
              recommendation: { type: Type.STRING, description: "Recommendation (R): Pending actions, transfers, consults." }
            },
            required: ["situation", "background", "assessment", "recommendation"]
          }
        },
        required: ["name", "ageGender", "triage", "vitals", "presentingComplaint", "rawNotes", "structuredSBAR"]
      };

      // The typed overlay text is de-identified before it leaves the server.
      let safeOverlayText = hasText ? deidentifyText(rawText).deidentified : "";
      if (safeOverlayText && typeof patientName === 'string' && patientName.trim()) {
        for (const tok of patientName.split(/\s+/).filter((t: string) => t.length > 2)) {
          safeOverlayText = safeOverlayText.replace(new RegExp(`\\b${tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, 'gi'), '[PATIENT]');
        }
      }

      const textPrompt = `You are an expert Emergency Medicine Clinical Lead extracting a clinical handover from a de-identified case sheet photo or referral letter. Extract clinical information (bed ID, age/gender, triage, vitals, chief complaints, PMH, diagnosis, done actions, pending tasks). Do not output personal names or phone numbers. Text overlay: "${safeOverlayText}"`;
      const systemInstruction = "You are an expert emergency medical scribe specializing in clinical shift handovers. Convert medical documents and case sheet images into structured clinical handovers in JSON.";
      const phiCheck = validateOutboundPayloadNoPhi({
        systemPrompt: systemInstruction,
        userPrompt: textPrompt,
        patientName: typeof patientName === 'string' ? patientName : undefined,
        clinicianName: typeof doctorName === 'string' ? doctorName : undefined,
      });
      if (!phiCheck.clean) {
        return res.status(422).json({
          success: false,
          code: 'PHI_BLOCKED',
          error: 'Protected health identifier detected in overlay text after de-identification; blocked external transmission.',
          imageProcessed: false,
          imagePreserved: true,
        });
      }

      try {
        const parsedData = await runImageVision({
          image,
          mimeType: imgCheck.mimeType || mimeType || 'image/jpeg',
          textPrompt,
          systemInstruction,
          schema,
        });

        if (parsedData && typeof parsedData === 'object') {
          return res.json({
            success: true,
            imageProcessed: true,
            processingMode: hasText ? 'combined_image_and_text' : 'image_only',
            data: parsedData,
            extracted: parsedData,
          });
        }

        // AI-21: Empty/malformed vision output on an approved image must NEVER silently fall back to text
        return res.status(502).json({
          success: false,
          code: 'IMAGE_PROCESSING_FAILED',
          error:
            'Approved clinical image could not be extracted. Your input has been preserved. Retry image processing or explicitly continue with text-only extraction.',
          imageProcessed: false,
          imagePreserved: true,
          canRetryImage: true,
          canContinueTextOnly: hasText,
          requiresClinicianReview: true,
          billing: { chargeable: false, reason: 'image_processing_failed' },
        });
      } catch (imgErr: any) {
        const safeErrMsg = sanitizeDiagnosticMessage(imgErr?.message || String(imgErr));
        const isTimeout =
          imgErr?.code === 'TIMEOUT' ||
          imgErr?.name === 'AbortError' ||
          /\b(?:timeout|timed\s*out|deadline\s+exceeded)\b/i.test(safeErrMsg);
        console.warn(
          `[Parse-Structured] Approved image vision failed (explicit failure, no silent text fallback):`,
          safeErrMsg
        );
        return res.status(isTimeout ? 504 : 502).json({
          success: false,
          code: isTimeout ? 'IMAGE_PROCESSING_TIMEOUT' : 'IMAGE_PROCESSING_FAILED',
          error: isTimeout
            ? 'Approved clinical image processing timed out. Your input has been preserved. Retry image processing or explicitly continue with text-only extraction.'
            : 'Approved clinical image processing failed. Your input has been preserved. Retry image processing or explicitly continue with text-only extraction.',
          imageProcessed: false,
          imagePreserved: true,
          canRetryImage: true,
          canContinueTextOnly: hasText,
          requiresClinicianReview: true,
          billing: {
            chargeable: false,
            reason: isTimeout ? 'image_processing_timeout' : 'image_processing_failed',
          },
        });
      }
    }

    // Never substitute a placeholder string for missing content — that risks
    // fabricating a full clinical extraction from meaningless input.
    if (!hasText) {
      return res.status(422).json({
        success: false,
        error: 'No clinical text or approved image was provided. Please paste the case sheet text or attach a reviewed image.',
      });
    }

    // Default to full 5-step handover pipeline (text-only)
    const result = await runTextExtraction(rawText, doctorName, patientName);
    if (textOnlyContinuationAfterImageFailure === true && result && typeof result === 'object') {
      return res.json({
        ...result,
        imageProcessed: false,
        processingMode: 'text_only_after_image_failure',
        imageSkippedNotice: 'Image was not processed; handover was extracted from clinical text only.',
      });
    }
    return res.json(result);
  };
}

router.post(
  '/api/handover/parse-structured',
  requireAuth,
  meterCredits('handover_parse', () => db),
  createHandoverParseStructuredHandler()
);

// ── Route 3: Generate discharge summary from registered case ─────
router.post(
  '/api/discharge-summary',
  requireAuth,
  meterCredits('discharge_summary', () => db),
  async (req: AuthRequest, res: Response) => {
    const { caseData } = req.body;

    if (!caseData) {
      return res.status(400).json({
        success: false,
        error: 'No case data provided',
      });
    }

    const result = await generateDischargeSummary(caseData);

    if (!result.success) {
      return res.status(500).json(result);
    }

    return res.json(result);
  }
);

// ── Route 3b: Direct EMR Paste → Generate structured Discharge Summary ──
router.post(
  '/api/discharge-summary/generate',
  requireAuth,
  meterCredits('discharge_summary', () => db),
  async (req: AuthRequest, res: Response) => {
    const { rawText } = req.body;

    if (!rawText || typeof rawText !== 'string' || !rawText.trim()) {
      return res.status(400).json({
        success: false,
        error: 'No EMR text provided',
      });
    }

    console.log('[Route] discharge-summary/generate — length:', rawText.length);

    const result = await generateEMRDischargeSummary(rawText);

    if (!result.success) {
      return res.status(500).json(result);
    }

    return res.json(result);
  }
);

// ── Route 4: Generate differentials ──────────────────────────
router.post(
  '/api/differentials',
  requireAuth,
  meterCredits('differentials', () => db),
  async (req: AuthRequest, res: Response) => {
    const { caseData } = req.body;

    if (!caseData) {
      return res.status(400).json({
        success: false,
        error: 'No case data provided',
      });
    }

    const result = await generateDifferentials(caseData);

    if (!result.success) {
      return res.status(500).json(result);
    }

    return res.json(result);
  }
);

export default router;
