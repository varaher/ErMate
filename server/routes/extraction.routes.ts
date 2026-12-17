// ============================================================
// ErMate — Express Routes for Extraction
// File: server/routes/extraction.routes.ts
// ============================================================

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
router.post(
  '/api/handover/parse-structured',
  requireAuth,
  meterCredits('handover_parse', () => db),
  async (req: AuthRequest, res: Response) => {
    const { image, mimeType, rawText, doctorName, patientName, imageApprovedForTransmission } = req.body;

    const hasText = typeof rawText === 'string' && rawText.trim().length > 0;
    const hasImage = typeof image === 'string' && image.length > 10;

    if (!hasText && !hasImage) {
      return res.status(400).json({
        success: false,
        error: 'No text or image provided for handover extraction',
      });
    }

    console.log('[Route] parse-structured — text length:', hasText ? rawText.length : 0, 'hasImage:', hasImage);

    // AI-15: Never transmit unapproved clinical document images to external AI models.
    if (hasImage && imageApprovedForTransmission !== true) {
      if (!hasText) {
        return res.status(403).json({
          success: false,
          code: 'UNAPPROVED_IMAGE_BLOCKED',
          error: 'Clinical images require explicit de-identification approval before external AI processing. Paste de-identified clinical text instead.',
        });
      }
      // Fall through to the de-identified text pipeline without transmitting the image.
    } else if (hasImage) {
      try {
        const apiKey = process.env.GEMINI_API_KEY;
        if (!apiKey) {
          throw new Error('ErMate API key is missing');
        }
        const ai = new GoogleGenAI({ apiKey });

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
          });
        }

        const imagePart = {
          inlineData: {
            mimeType: mimeType || "image/jpeg",
            data: image,
          },
        };
        const textPart = { text: textPrompt };

        const candidates = ['gemini-2.0-flash', 'gemini-1.5-flash'];
        let parsedData: any = null;

        for (const modelCandidate of candidates) {
          try {
            const resp = await ai.models.generateContent({
              model: modelCandidate,
              contents: { parts: [imagePart, textPart] },
              config: {
                systemInstruction,
                temperature: 0.0,
                responseMimeType: "application/json",
                responseSchema: schema
              }
            });
            if (resp.text) {
              parsedData = JSON.parse(resp.text);
              break;
            }
          } catch (mErr: any) {
            console.warn(`[Parse-Structured Vision] Candidate ${modelCandidate} failed:`, sanitizeDiagnosticMessage(mErr?.message || String(mErr)));
          }
        }

        if (parsedData) {
          return res.json({ success: true, data: parsedData, extracted: parsedData });
        }
      } catch (imgErr: any) {
        console.warn("[Parse-Structured] Image vision failed, falling back to text pipeline:", sanitizeDiagnosticMessage(imgErr?.message || String(imgErr)));
      }
    }

       // Never substitute a placeholder string for missing content — that risks
    // fabricating a full clinical extraction from meaningless input.
    if (!hasText) {
      return res.status(422).json({
        success: false,
        error: 'Image analysis failed and no text was provided. Please retry the photo or paste the case sheet text directly.',
      });
    }

    // Default to full 5-step handover pipeline
    const result = await extractHandoverData(rawText, doctorName, patientName);
    return res.json(result);
  }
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
