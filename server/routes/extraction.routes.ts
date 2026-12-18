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
import { db as defaultDb } from '../../src/lib/firebase-admin.ts';
import { sanitizeDiagnosticMessage, validateOutboundPayloadNoPhi } from '../aiEngine/privacy.ts';
import type { EngineOptions } from '../aiEngine/engine.ts';
import {
  isCaseSheetEngineEnabled,
  isDischargeEngineEnabled,
  isHandoverEngineEnabled,
  stripClientGateOverrides,
} from '../aiEngine/featureGates.ts';
import {
  mapCaseSheetOutputToExtractionContract,
  mapDischargeOutputToContract,
  mapHandoverOutputToContract,
} from '../aiEngine/mappers.ts';
import { CREDIT_COSTS } from '../../src/lib/pricing.ts';
import {
  buildBillingIdempotencyKey,
  chargeCreditsIdempotently,
  computeBillingPayloadHash,
} from '../aiEngine/billing.ts';
import {
  executeMeteredClinicalTask,
  extractStableRequestId,
  resolveServerWorkspaceId,
  withExecutionIdempotency,
} from '../aiEngine/routeBilling.ts';
import type { HandoverSourcePatient } from '../aiEngine/types.ts';
import {
  buildDischargeSystemPrompt,
  formatDischargeContractToEmrShape,
  formatDischargeContractToPlainSummary,
  serializeCaseDataForDischarge,
} from './phase2Handlers.ts';

const db = defaultDb;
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
  /** Server-computed SHA-256 hex digest of the approved image bytes (never trusts client string). */
  imageSha256?: string;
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
    imageSha256: expectedSha,
  };
}

export interface ExtractionRouteDeps {
  db?: any;
  engineOptions?: EngineOptions;
}

// ── Route 1: Voice dictation → case extraction ────────────────
// Called after Sarvam transcribes the audio
export function createVoiceExtractClinicalHandler(deps: ExtractionRouteDeps = {}) {
  return async (req: AuthRequest, res: Response) => {
    const safeBody = stripClientGateOverrides(req.body || {});
    const transcript = safeBody.transcript || safeBody.dictation;

    if (!transcript || typeof transcript !== 'string' || !transcript.trim()) {
      return res.status(400).json({
        success: false,
        error: 'No transcript provided',
      });
    }

    if (!isCaseSheetEngineEnabled()) {
      console.log('[Route] extract-clinical — length:', transcript.length);
      const result = await extractClinicalData(transcript);
      if (!result.success) {
        return res.status(500).json(result);
      }
      return res.json({
        success: true,
        data: result.data || result.extracted,
        extracted: result.extracted || result.data,
        isHeuristicFallback: result.isHeuristicFallback || false,
      });
    }

    const activeDb = deps.db || db;
    const taskId = transcript.length > 4500 ? 'case_sheet_extract_complex' : 'case_sheet_extract';
    const { aiRes, workspaceConflict } = await executeMeteredClinicalTask<Record<string, any>>({
      req,
      res,
      db: activeDb,
      section: 'case_sheet',
      taskId,
      action: 'voice_extract',
      sourceText: transcript,
      buildPrompt: (scrubbed) => ({
        systemPrompt:
          'You are an Emergency Medicine Clinical Scribe extracting verified clinical findings from de-identified dictation into JSON. Preserve exact vitals, neonatal/infant ages in days/months, weightKg, explicit negatives, allergies, medications with dose/route/status, and omit unmentioned fields (return null / []).',
        userPrompt: `De-identified Dictation:\n"""\n${scrubbed}\n"""`,
      }),
      context: {
        patientName: typeof safeBody.patientName === 'string' ? safeBody.patientName : undefined,
        clinicianName: typeof safeBody.clinicianName === 'string' ? safeBody.clinicianName : undefined,
        patientAgeYears: typeof safeBody.patientAgeYears === 'number' ? safeBody.patientAgeYears : undefined,
        patientAgeUnit: safeBody.patientAgeUnit,
        establishedDemographics: safeBody.establishedDemographics,
        isPediatric: typeof safeBody.isPediatric === 'boolean' ? safeBody.isPediatric : undefined,
        caseWorkspaceId: typeof safeBody.caseWorkspaceId === 'string' ? safeBody.caseWorkspaceId : undefined,
      },
      engineOptions: deps.engineOptions,
    });

    if (!aiRes.ok || !aiRes.data) {
      const status = workspaceConflict
        ? 403
        : aiRes.verificationStatus === 'incomplete_clinician_review' || aiRes.verificationStatus === 'policy_blocked'
        ? 422
        : 503;
      return res.status(status).json({
        success: false,
        code: aiRes.safeError?.code || 'VOICE_EXTRACT_FAILED',
        error: aiRes.safeError?.message || 'Clinical extraction failed validation or AI availability.',
        verificationStatus: aiRes.verificationStatus,
        requiresClinicianReview: true,
        missingDocumentedFacts: aiRes.missingDocumentedFacts || [],
        billing: {
          chargeable: aiRes.billing.chargeable,
          reason: aiRes.billing.reason,
          committed: aiRes.billing.committed,
        },
        isHeuristicFallback: false,
      });
    }

    const contract = mapCaseSheetOutputToExtractionContract(aiRes.data, {
      patientAgeYears: typeof safeBody.patientAgeYears === 'number' ? safeBody.patientAgeYears : undefined,
      patientAgeUnit: safeBody.patientAgeUnit,
      establishedDemographics: safeBody.establishedDemographics,
      isPediatric: typeof safeBody.isPediatric === 'boolean' ? safeBody.isPediatric : undefined,
    });

    return res.json({
      success: true,
      data: contract,
      extracted: contract,
      pediatricSafety: contract.pediatricSafety,
      verificationStatus: aiRes.verificationStatus,
      requiresClinicianReview: aiRes.requiresClinicianReview,
      provider: aiRes.provider,
      model: aiRes.model,
      billing: {
        chargeable: aiRes.billing.chargeable,
        reason: aiRes.billing.reason,
        committed: aiRes.billing.committed,
      },
      isHeuristicFallback: false,
    });
  };
}

router.post(
  '/api/voice/extract-clinical',
  requireAuth,
  meterCredits('voice_extract', () => db),
  createVoiceExtractClinicalHandler()
);

// ── Route 2: Paste EMR & Case Sheet Image → handover extraction ─────────────────

export interface HandoverParseStructuredDeps extends ExtractionRouteDeps {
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

      const activeDb = deps.db || db;
      const uid = String(req.user?.uid || '').trim();
      const requestId = extractStableRequestId(req);
      const workspaceId = await resolveServerWorkspaceId(activeDb, req);
      const locals: Record<string, any> =
        (res as any).locals && typeof (res as any).locals === 'object'
          ? (res as any).locals
          : ((res as any).locals = {});
      locals.aiEngineBillingHandled = true;
      const creditExempt = locals.creditCheckStatus === 'free' || (CREDIT_COSTS.handover_parse || 0) <= 0;
      const reviewObj =
        imageDeidentificationReview && typeof imageDeidentificationReview === 'object'
          ? (imageDeidentificationReview as HandoverImageDeidentificationReview)
          : null;
      const imagePayloadHash = computeBillingPayloadHash({
        route: 'handover_parse_image',
        mode: imgCheck.mode,
        imageSha256: imgCheck.imageSha256,
        mimeType: imgCheck.mimeType || mimeType || 'image/jpeg',
        rawText: hasText ? rawText : '',
        redactionMethod: reviewObj?.redactionMethod || null,
      });

      try {
        const idempOutcome = await withExecutionIdempotency<{
          httpStatus: number;
          body: Record<string, any>;
        }>({
          db: activeDb,
          uid,
          workspaceId,
          taskId: 'handover_parse',
          requestId,
          action: 'handover_parse',
          payloadHash: imagePayloadHash,
          execute: async () => {
            let parsedData: Record<string, any> | null = null;
            try {
              parsedData = await runImageVision({
                image,
                mimeType: imgCheck.mimeType || mimeType || 'image/jpeg',
                textPrompt,
                systemInstruction,
                schema,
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
              return {
                shouldComplete: false,
                value: {
                  httpStatus: isTimeout ? 504 : 502,
                  body: {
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
                  },
                },
              };
            }

            if (parsedData && typeof parsedData === 'object') {
              let finalizeCost = 0;
              const outerIdempKey = buildBillingIdempotencyKey({
                uid,
                workspaceId,
                taskId: 'handover_parse',
                requestId,
              });
              if (!creditExempt && activeDb && uid) {
                let chargeRes: Awaited<ReturnType<typeof chargeCreditsIdempotently>>;
                try {
                  chargeRes = await chargeCreditsIdempotently(activeDb, {
                    uid,
                    workspaceId,
                    taskId: 'handover_parse',
                    requestId,
                    action: 'handover_parse',
                    cost: CREDIT_COSTS.handover_parse,
                    payloadHash: imagePayloadHash,
                    receipt: {
                      chargeable: true,
                      reason: 'verified_ai_success',
                      commitToken: outerIdempKey,
                      committed: false,
                      uid,
                      workspaceId,
                      taskId: 'handover_parse',
                      requestId,
                      idempotencyKey: outerIdempKey,
                    },
                  });
                } catch (billErr: any) {
                  console.warn(
                    '[Parse-Structured] Credit transaction failed after approved image extraction:',
                    sanitizeDiagnosticMessage(billErr?.message || String(billErr))
                  );
                  return {
                    shouldComplete: false,
                    value: {
                      httpStatus: 503,
                      body: {
                        success: false,
                        code: 'BILLING_TRANSACTION_FAILED',
                        error: 'Credit accounting could not be verified. Please retry this operation.',
                        imageProcessed: false,
                        imagePreserved: true,
                        billing: { chargeable: false, reason: 'billing_failed', committed: false },
                      },
                    },
                  };
                }
                if (chargeRes.skippedReason === 'insufficient_credits') {
                  return {
                    shouldComplete: false,
                    value: {
                      httpStatus: 402,
                      body: {
                        success: false,
                        code: 'INSUFFICIENT_CREDITS',
                        error: 'Insufficient AI credits to complete this approved image handover request.',
                        imageProcessed: false,
                        imagePreserved: true,
                        billing: { chargeable: false, reason: 'insufficient_credits', committed: false },
                      },
                    },
                  };
                }
                if (chargeRes.skippedReason === 'payload_mismatch') {
                  return {
                    shouldComplete: false,
                    value: {
                      httpStatus: 409,
                      body: {
                        success: false,
                        code: 'IDEMPOTENCY_CONFLICT',
                        error: 'This image request identifier was already used with different input.',
                        imageProcessed: false,
                        imagePreserved: true,
                        billing: { chargeable: false, reason: 'payload_mismatch', committed: false },
                      },
                    },
                  };
                }
                if (!chargeRes.duplicate && (chargeRes.charged <= 0 || Boolean(chargeRes.skippedReason))) {
                  return {
                    shouldComplete: false,
                    value: {
                      httpStatus: 503,
                      body: {
                        success: false,
                        code: 'BILLING_TRANSACTION_FAILED',
                        error: 'Credit accounting could not be verified. Please retry this operation.',
                        imageProcessed: false,
                        imagePreserved: true,
                        billing: { chargeable: false, reason: 'billing_failed', committed: false },
                      },
                    },
                  };
                }
                finalizeCost = chargeRes.charged;
              }

              return {
                shouldComplete: true,
                finalizeCost,
                value: {
                  httpStatus: 200,
                  body: {
                    success: true,
                    imageProcessed: true,
                    processingMode: hasText ? 'combined_image_and_text' : 'image_only',
                    data: parsedData,
                    extracted: parsedData,
                    billing: {
                      chargeable: !creditExempt,
                      reason: creditExempt ? 'credit_exempt' : 'verified_ai_success',
                      committed: !creditExempt,
                      charged: finalizeCost,
                      idempotencyKey: outerIdempKey,
                    },
                  },
                },
              };
            }

            // AI-21: Empty/malformed vision output on an approved image must NEVER silently fall back to text
            return {
              shouldComplete: false,
              value: {
                httpStatus: 502,
                body: {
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
                },
              },
            };
          },
        });

        if (idempOutcome.status === 'conflict') {
          return res.status(409).json({
            success: false,
            code: idempOutcome.code || 'IDEMPOTENCY_CONFLICT',
            error: idempOutcome.message || 'This image request identifier conflicts with different clinical input.',
            imageProcessed: false,
            imagePreserved: true,
            billing: { chargeable: false, reason: 'idempotency_conflict' },
          });
        }
        if (idempOutcome.status === 'already_completed') {
          return res.status(409).json({
            success: false,
            code: 'ALREADY_COMPLETED',
            alreadyCompleted: true,
            duplicate: true,
            resultRecovered: false,
            recoveryMode: 'reconcile_without_recharge',
            chargeProtection: 'no_additional_credit_charged',
            resultDigest: idempOutcome.resultDigest,
            completedAt: idempOutcome.completedAt,
            error: idempOutcome.message || 'This operation has already completed; no additional credits were charged.',
            imageProcessed: false,
            imagePreserved: true,
            billing: { chargeable: false, reason: 'already_completed', committed: true, duplicate: true, charged: 0 },
          });
        }

        const out = idempOutcome.value!;
        return res.status(out.httpStatus).json(out.body);
      } catch (outerErr: any) {
        console.warn('[Parse-Structured] Image idempotency wrapper error:', sanitizeDiagnosticMessage(outerErr?.message || String(outerErr)));
        return res.status(503).json({
          success: false,
          code: 'IMAGE_PROCESSING_FAILED',
          error: 'Could not safely coordinate image processing. Your input has been preserved; please retry.',
          imageProcessed: false,
          imagePreserved: true,
          canRetryImage: true,
          canContinueTextOnly: hasText,
          requiresClinicianReview: true,
          billing: { chargeable: false, reason: 'image_processing_failed' },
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

    if (!isHandoverEngineEnabled()) {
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
    }

    const safeBody = stripClientGateOverrides(req.body || {});
    const rawSourcePatients = Array.isArray(safeBody.sourcePatients)
      ? (safeBody.sourcePatients as any[])
          .filter((sp) => sp && typeof sp === 'object' && typeof sp.id === 'string')
          .slice(0, 60)
          .map(
            (sp): HandoverSourcePatient => ({
              id: String(sp.id).trim(),
              caseId: typeof sp.caseId === 'string' ? sp.caseId.trim() : undefined,
              bedNo: typeof sp.bedNo === 'string' ? sp.bedNo.trim() : undefined,
              eligible: typeof sp.eligible === 'boolean' ? sp.eligible : true,
              sourceText: typeof sp.sourceText === 'string' ? sp.sourceText : undefined,
            })
          )
      : undefined;

    const activeDb = deps.db || db;
    const { aiRes, workspaceConflict } = await executeMeteredClinicalTask<{ patients: any[] }>({
      req,
      res,
      db: activeDb,
      section: 'handover',
      taskId: 'handover_parse',
      action: 'handover_parse',
      sourceText: rawText,
      buildPrompt: (scrubbed) => ({
        systemPrompt:
          'You are an Emergency Medicine Clinical Lead extracting structured handover cards from de-identified clinical notes into strictly valid JSON ({ "patients": [...] }). Preserve exact bed/case identity isolation per patient, never swap vitals or labs between patients, never invent fields, never use literal SBAR labels or placeholder strings, and preserve allergies, negative findings, observation times, medications, and procedures.',
        userPrompt: `De-identified Handover Input:\n"""\n${scrubbed}\n"""`,
      }),
      context: {
        clinicianName: typeof doctorName === 'string' ? doctorName : undefined,
        patientName: typeof patientName === 'string' ? patientName : undefined,
        sourcePatients: rawSourcePatients && rawSourcePatients.length > 0 ? rawSourcePatients : undefined,
        caseWorkspaceId: typeof safeBody.caseWorkspaceId === 'string' ? safeBody.caseWorkspaceId : undefined,
      },
      engineOptions: deps.engineOptions,
    });

    if (!aiRes.ok || !aiRes.data) {
      const status = workspaceConflict
        ? 403
        : aiRes.safeError?.code === 'INSUFFICIENT_CREDITS'
        ? 402
        : aiRes.safeError?.code === 'IDEMPOTENCY_CONFLICT' ||
          aiRes.safeError?.code === 'REQUEST_IN_PROGRESS' ||
          aiRes.safeError?.code === 'ALREADY_COMPLETED'
        ? 409
        : aiRes.safeError?.code === 'BILLING_TRANSACTION_FAILED'
        ? 503
        : aiRes.clarificationRequired ||
          aiRes.verificationStatus === 'incomplete_clinician_review' ||
          aiRes.verificationStatus === 'policy_blocked'
        ? 422
        : 503;
      return res.status(status).json({
        success: false,
        code: aiRes.safeError?.code || 'HANDOVER_PARSE_FAILED',
        ...(aiRes.safeError?.code === 'ALREADY_COMPLETED' ? { alreadyCompleted: true, duplicate: true } : {}),
        error:
          aiRes.safeError?.message ||
          'Handover extraction could not be clinically validated. Review or clarify patient entries manually.',
        verificationStatus: aiRes.verificationStatus,
        requiresClinicianReview: true,
        clarificationRequired: aiRes.clarificationRequired,
        missingDocumentedFacts: aiRes.missingDocumentedFacts || [],
        billing: {
          chargeable: aiRes.billing.chargeable,
          reason: aiRes.billing.reason,
          committed: aiRes.billing.committed,
        },
        isHeuristicFallback: false,
      });
    }

    const mapped = mapHandoverOutputToContract(aiRes.data);
    // Re-inject treating physician locally post-extraction (never requested from external AI)
    const localDoctor = typeof doctorName === 'string' && doctorName.trim() ? doctorName.trim() : undefined;
    const canonicalRows = mapped.canonicalRows.map((row) =>
      localDoctor && !row.treatingPhysician ? { ...row, treatingPhysician: localDoctor } : row
    );
    const patients = mapped.patients.map((p) =>
      localDoctor && !p.treatingPhysician ? { ...p, treatingPhysician: localDoctor } : p
    );

    const firstRow = canonicalRows[0];
    const firstPatient = patients[0];
    const compatData = firstRow
      ? {
          patientLabel: {
            name: firstRow.bed || 'Bed Patient',
            ageSex: firstPatient?.ageSex || 'Unknown',
            bed: firstRow.bed || null,
            erNumber: null,
            admittingConsultant: firstRow.admittingConsultant || null,
            inERSince: null,
            status:
              firstRow.triage && /P1|RED|CRITICAL/i.test(firstRow.triage)
                ? 'critical'
                : 'unstable',
          },
          presentingComplaint: firstRow.complaints || firstPatient?.presentingComplaint || '',
          story: firstRow.history || '',
          pmh: firstRow.history || null,
          diagnosis: firstRow.diagnosis || firstPatient?.provisionalDiagnosis || '',
          done: firstRow.planDone ? firstRow.planDone.split(/;\s*/).filter(Boolean) : [],
          toBeDone: firstRow.planToBeDone ? firstRow.planToBeDone.split(/;\s*/).filter(Boolean) : [],
          vitalsNow: firstRow.vitals || null,
          triage: firstRow.triage || 'P2 (Urgent)',
          rawNotes: aiRes.deidentifiedSource,
          differentials: firstPatient?.differentials || [],
          investigationsAwaited: firstPatient?.pendingTasks || [],
          bystander: firstRow.bystander || null,
        }
      : { patients };

    return res.json({
      success: true,
      patients,
      canonicalRows,
      data: patients.length === 1 ? compatData : { patients, canonicalRows },
      extracted: patients.length === 1 ? compatData : { patients, canonicalRows },
      verificationStatus: aiRes.verificationStatus,
      requiresClinicianReview: aiRes.requiresClinicianReview,
      provider: aiRes.provider,
      model: aiRes.model,
      billing: {
        chargeable: aiRes.billing.chargeable,
        reason: aiRes.billing.reason,
        committed: aiRes.billing.committed,
      },
      isHeuristicFallback: false,
      ...(textOnlyContinuationAfterImageFailure === true
        ? {
            imageProcessed: false,
            processingMode: 'text_only_after_image_failure',
            imageSkippedNotice: 'Image was not processed; handover was extracted from clinical text only.',
          }
        : {}),
    });
  };
}

router.post(
  '/api/handover/parse-structured',
  requireAuth,
  meterCredits('handover_parse', () => db),
  createHandoverParseStructuredHandler()
);

// ── Route 3: Generate discharge summary from registered case ─────
export function createDischargeSummaryHandler(deps: ExtractionRouteDeps = {}) {
  return async (req: AuthRequest, res: Response) => {
    const safeBody = stripClientGateOverrides(req.body || {});
    const { caseData } = safeBody;

    if (!caseData) {
      return res.status(400).json({
        success: false,
        error: 'No case data provided',
      });
    }

    if (!isDischargeEngineEnabled()) {
      const result = await generateDischargeSummary(caseData);
      if (!result.success) {
        return res.status(500).json(result);
      }
      return res.json(result);
    }

    const serialized = serializeCaseDataForDischarge(caseData);
    if (!serialized.sourceText.trim()) {
      return res.status(422).json({
        success: false,
        code: 'EMPTY_SOURCE',
        error: 'Insufficient documented clinical facts to generate a discharge summary.',
        billing: { chargeable: false, reason: 'validation_failed', committed: false },
      });
    }

    const activeDb = deps.db || db;
    const { aiRes, workspaceConflict } = await executeMeteredClinicalTask<Record<string, any>>({
      req,
      res,
      db: activeDb,
      section: 'discharge_summary',
      taskId: 'discharge_summary',
      action: 'discharge_summary',
      sourceText: serialized.sourceText,
      buildPrompt: (scrubbed) => ({
        systemPrompt: buildDischargeSystemPrompt(),
        userPrompt: `De-identified ER Case Record:\n${scrubbed}`,
      }),
      context: serialized.context,
      engineOptions: deps.engineOptions,
    });

    if (!aiRes.ok || !aiRes.data) {
      const status = workspaceConflict
        ? 403
        : aiRes.safeError?.code === 'INSUFFICIENT_CREDITS'
        ? 402
        : aiRes.safeError?.code === 'IDEMPOTENCY_CONFLICT' ||
          aiRes.safeError?.code === 'REQUEST_IN_PROGRESS' ||
          aiRes.safeError?.code === 'ALREADY_COMPLETED'
        ? 409
        : aiRes.safeError?.code === 'BILLING_TRANSACTION_FAILED'
        ? 503
        : aiRes.verificationStatus === 'incomplete_clinician_review' || aiRes.verificationStatus === 'policy_blocked'
        ? 422
        : 503;
      return res.status(status).json({
        success: false,
        code: aiRes.safeError?.code || 'DISCHARGE_SUMMARY_FAILED',
        ...(aiRes.safeError?.code === 'ALREADY_COMPLETED' ? { alreadyCompleted: true, duplicate: true } : {}),
        error:
          aiRes.safeError?.message ||
          'Discharge summary failed clinical validation or AI availability. Complete clinician documentation manually.',
        verificationStatus: aiRes.verificationStatus,
        requiresClinicianReview: true,
        missingDocumentedFacts: aiRes.missingDocumentedFacts || [],
        billing: {
          chargeable: aiRes.billing.chargeable,
          reason: aiRes.billing.reason,
          committed: aiRes.billing.committed,
        },
      });
    }

    const contract = mapDischargeOutputToContract(aiRes.data, aiRes.deidentifiedSource, serialized.context);
    const summary = formatDischargeContractToPlainSummary(contract);

    return res.json({
      success: true,
      summary,
      data: contract,
      contract,
      verificationStatus: aiRes.verificationStatus,
      requiresClinicianReview: aiRes.requiresClinicianReview,
      provider: aiRes.provider,
      model: aiRes.model,
      billing: {
        chargeable: aiRes.billing.chargeable,
        reason: aiRes.billing.reason,
        committed: aiRes.billing.committed,
      },
    });
  };
}

router.post(
  '/api/discharge-summary',
  requireAuth,
  meterCredits('discharge_summary', () => db),
  createDischargeSummaryHandler()
);

// ── Route 3b: Direct EMR Paste → Generate structured Discharge Summary ──
export function createDischargeSummaryGenerateHandler(deps: ExtractionRouteDeps = {}) {
  return async (req: AuthRequest, res: Response) => {
    const safeBody = stripClientGateOverrides(req.body || {});
    const { rawText } = safeBody;

    if (!rawText || typeof rawText !== 'string' || !rawText.trim()) {
      return res.status(400).json({
        success: false,
        error: 'No EMR text provided',
      });
    }

    if (!isDischargeEngineEnabled()) {
      console.log('[Route] discharge-summary/generate — length:', rawText.length);
      const result = await generateEMRDischargeSummary(rawText);
      if (!result.success) {
        return res.status(500).json(result);
      }
      return res.json(result);
    }

    const activeDb = deps.db || db;
    const { aiRes, workspaceConflict } = await executeMeteredClinicalTask<Record<string, any>>({
      req,
      res,
      db: activeDb,
      section: 'discharge_summary',
      taskId: 'discharge_summary',
      action: 'discharge_summary',
      sourceText: rawText,
      buildPrompt: (scrubbed) => ({
        systemPrompt: buildDischargeSystemPrompt(),
        userPrompt: `De-identified EMR Case Text:\n"""\n${scrubbed}\n"""`,
      }),
      context: {
        patientName: typeof safeBody.patientName === 'string' ? safeBody.patientName : undefined,
        clinicianName: typeof safeBody.clinicianName === 'string' ? safeBody.clinicianName : undefined,
        patientAgeYears: typeof safeBody.patientAgeYears === 'number' ? safeBody.patientAgeYears : undefined,
        isPediatric: typeof safeBody.isPediatric === 'boolean' ? safeBody.isPediatric : undefined,
        caseWorkspaceId: typeof safeBody.caseWorkspaceId === 'string' ? safeBody.caseWorkspaceId : undefined,
      },
      engineOptions: deps.engineOptions,
    });

    if (!aiRes.ok || !aiRes.data) {
      const status = workspaceConflict
        ? 403
        : aiRes.safeError?.code === 'INSUFFICIENT_CREDITS'
        ? 402
        : aiRes.safeError?.code === 'IDEMPOTENCY_CONFLICT' ||
          aiRes.safeError?.code === 'REQUEST_IN_PROGRESS' ||
          aiRes.safeError?.code === 'ALREADY_COMPLETED'
        ? 409
        : aiRes.safeError?.code === 'BILLING_TRANSACTION_FAILED'
        ? 503
        : aiRes.verificationStatus === 'incomplete_clinician_review' || aiRes.verificationStatus === 'policy_blocked'
        ? 422
        : 503;
      return res.status(status).json({
        success: false,
        code: aiRes.safeError?.code || 'DISCHARGE_SUMMARY_FAILED',
        ...(aiRes.safeError?.code === 'ALREADY_COMPLETED' ? { alreadyCompleted: true, duplicate: true } : {}),
        error:
          aiRes.safeError?.message ||
          'Discharge summary failed clinical validation or AI availability. Complete clinician documentation manually.',
        verificationStatus: aiRes.verificationStatus,
        requiresClinicianReview: true,
        missingDocumentedFacts: aiRes.missingDocumentedFacts || [],
        billing: {
          chargeable: aiRes.billing.chargeable,
          reason: aiRes.billing.reason,
          committed: aiRes.billing.committed,
        },
        isHeuristicFallback: false,
      });
    }

    const contract = mapDischargeOutputToContract(aiRes.data, aiRes.deidentifiedSource, {
      patientAgeYears: typeof safeBody.patientAgeYears === 'number' ? safeBody.patientAgeYears : undefined,
      isPediatric: typeof safeBody.isPediatric === 'boolean' ? safeBody.isPediatric : undefined,
    });
    const summary = formatDischargeContractToEmrShape(contract);

    return res.json({
      success: true,
      summary,
      contract,
      verificationStatus: aiRes.verificationStatus,
      requiresClinicianReview: aiRes.requiresClinicianReview,
      provider: aiRes.provider,
      model: aiRes.model,
      billing: {
        chargeable: aiRes.billing.chargeable,
        reason: aiRes.billing.reason,
        committed: aiRes.billing.committed,
      },
      isHeuristicFallback: false,
    });
  };
}

router.post(
  '/api/discharge-summary/generate',
  requireAuth,
  meterCredits('discharge_summary', () => db),
  createDischargeSummaryGenerateHandler()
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
