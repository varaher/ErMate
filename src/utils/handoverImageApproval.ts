/**
 * src/utils/handoverImageApproval.ts
 *
 * AI-21: Pure, deterministic client workflow state machine for Handover Quick Paste
 * clinical image de-identification review & approval.
 *
 * Safety invariants:
 * 1. NEVER auto-sets imageApprovedForTransmission=true.
 * 2. Checkboxes ALWAYS start unchecked on every submission attempt.
 * 3. Cancelling review or encountering server rejection ALWAYS retains user text & image
 *    so clinicians can redact, edit, switch to text-only, or retry without losing data.
 * 4. Binds clinician approval to the exact image payload via SHA-256 digest + timestamp.
 */

export type ImageRedactionMethod = "cropped_redacted" | "no_phi_visible" | "deidentified_copy";

export interface ImageDeidentificationReview {
  reviewedByClinician: true;
  phiRemovedConfirmed: true;
  redactionMethod: ImageRedactionMethod;
  imageSha256: string;
  reviewedAt: string;
}

export interface QuickPasteComposerState {
  rawText: string;
  imageBase64: string | null;
  imageMimeType: string;
  imageName: string | null;
  approvalModalOpen: boolean;
  reviewedByClinician: boolean;
  phiRemovedConfirmed: boolean;
  redactionMethod: ImageRedactionMethod;
  rejectionBanner: string | null;
  lastRejectedCode: string | null;
}

export interface QuickPasteSubmissionPayload {
  rawText: string;
  image: string | null;
  mimeType: string;
  imageApprovedForTransmission: boolean;
  imageDeidentificationReview?: ImageDeidentificationReview;
}

export function createInitialQuickPasteComposerState(
  overrides?: Partial<QuickPasteComposerState>
): QuickPasteComposerState {
  return {
    rawText: "",
    imageBase64: null,
    imageMimeType: "image/jpeg",
    imageName: null,
    approvalModalOpen: false,
    reviewedByClinician: false,
    phiRemovedConfirmed: false,
    redactionMethod: "cropped_redacted",
    rejectionBanner: null,
    lastRejectedCode: null,
    ...overrides,
  };
}

/**
 * Pure TypeScript SHA-256 fallback (no Node built-ins) so hashing works identically
 * in browser SubtleCrypto and non-WebCrypto test contexts.
 */
function sha256Utf8Fallback(str: string): string {
  const bytes = new TextEncoder().encode(str);
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);

  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const W = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }

  return Array.from(H)
    .map((x) => x.toString(16).padStart(8, "0"))
    .join("");
}

export async function computeImageSha256Hex(imageBase64: string): Promise<string> {
  if (typeof globalThis !== "undefined" && globalThis.crypto?.subtle) {
    const data = new TextEncoder().encode(imageBase64);
    const digest = await globalThis.crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  return sha256Utf8Fallback(imageBase64);
}

/**
 * Step 1: User clicks Send on Quick Paste composer.
 * - Text-only proceeds directly to text-only submission.
 * - Any submission with an attached image (image-only OR combined) ALWAYS opens the
 *   explicit de-identification review modal with checkboxes unchecked.
 */
export function requestQuickPasteSubmission(state: QuickPasteComposerState): {
  action: "noop" | "submit_text_only" | "open_approval_modal";
  state: QuickPasteComposerState;
  payload?: QuickPasteSubmissionPayload;
} {
  const trimmedText = state.rawText.trim();
  const hasImage = Boolean(state.imageBase64 && state.imageBase64.length > 10);

  if (!trimmedText && !hasImage) {
    return { action: "noop", state };
  }

  if (!hasImage) {
    return {
      action: "submit_text_only",
      state: {
        ...state,
        approvalModalOpen: false,
        rejectionBanner: null,
        lastRejectedCode: null,
      },
      payload: {
        rawText: trimmedText,
        image: null,
        mimeType: state.imageMimeType || "image/jpeg",
        imageApprovedForTransmission: false,
      },
    };
  }

  return {
    action: "open_approval_modal",
    state: {
      ...state,
      approvalModalOpen: true,
      // Safety invariant: clinician must explicitly tick both boxes every time
      reviewedByClinician: false,
      phiRemovedConfirmed: false,
      rejectionBanner: null,
      lastRejectedCode: null,
    },
  };
}

export function canApproveImageSubmission(state: QuickPasteComposerState): boolean {
  const validMethod: ImageRedactionMethod[] = ["cropped_redacted", "no_phi_visible", "deidentified_copy"];
  return Boolean(
    state.imageBase64 &&
      state.imageBase64.length > 10 &&
      state.reviewedByClinician === true &&
      state.phiRemovedConfirmed === true &&
      validMethod.includes(state.redactionMethod)
  );
}

export async function approveAndBuildImagePayload(
  state: QuickPasteComposerState,
  now: Date = new Date()
): Promise<{
  ok: boolean;
  error?: string;
  state: QuickPasteComposerState;
  payload?: QuickPasteSubmissionPayload;
}> {
  if (!canApproveImageSubmission(state) || !state.imageBase64) {
    return {
      ok: false,
      error: "Please confirm both de-identification checks before transmitting the clinical image.",
      state,
    };
  }
  const imageSha256 = await computeImageSha256Hex(state.imageBase64);
  const review: ImageDeidentificationReview = {
    reviewedByClinician: true,
    phiRemovedConfirmed: true,
    redactionMethod: state.redactionMethod,
    imageSha256,
    reviewedAt: now.toISOString(),
  };
  return {
    ok: true,
    state: {
      ...state,
      approvalModalOpen: false,
      rejectionBanner: null,
      lastRejectedCode: null,
    },
    payload: {
      rawText: state.rawText.trim(),
      image: state.imageBase64,
      mimeType: state.imageMimeType || "image/jpeg",
      imageApprovedForTransmission: true,
      imageDeidentificationReview: review,
    },
  };
}

/** Safe text-entry alternative: removes image, closes modal, preserves text for immediate send or editing. */
export function switchPendingSubmissionToTextOnly(state: QuickPasteComposerState): {
  canSubmitImmediately: boolean;
  state: QuickPasteComposerState;
  payload?: QuickPasteSubmissionPayload;
} {
  const nextState: QuickPasteComposerState = {
    ...state,
    imageBase64: null,
    imageName: null,
    approvalModalOpen: false,
    reviewedByClinician: false,
    phiRemovedConfirmed: false,
    rejectionBanner: null,
    lastRejectedCode: null,
  };
  const trimmedText = nextState.rawText.trim();
  if (trimmedText) {
    return {
      canSubmitImmediately: true,
      state: nextState,
      payload: {
        rawText: trimmedText,
        image: null,
        mimeType: "image/jpeg",
        imageApprovedForTransmission: false,
      },
    };
  }
  return {
    canSubmitImmediately: false,
    state: nextState,
  };
}

/** Cancelling the approval modal retains BOTH text and attached image untouched. */
export function cancelImageApprovalModal(state: QuickPasteComposerState): QuickPasteComposerState {
  return {
    ...state,
    approvalModalOpen: false,
    reviewedByClinician: false,
    phiRemovedConfirmed: false,
  };
}

/** Server rejection retains BOTH text and attached image untouched so clinician can correct and retry. */
export function handleQuickPasteRejection(
  state: QuickPasteComposerState,
  errorMessage: string,
  code?: string | null
): QuickPasteComposerState {
  return {
    ...state,
    approvalModalOpen: false,
    reviewedByClinician: false,
    phiRemovedConfirmed: false,
    rejectionBanner:
      errorMessage ||
      "Clinical image could not be transmitted safely. Review/redact identifiers or remove the image and enter de-identified text.",
    lastRejectedCode: code || "UNAPPROVED_IMAGE_BLOCKED",
  };
}

/** Clears composer ONLY after a confirmed successful parse. */
export function clearComposerAfterSuccess(state: QuickPasteComposerState): QuickPasteComposerState {
  return {
    ...state,
    rawText: "",
    imageBase64: null,
    imageName: null,
    approvalModalOpen: false,
    reviewedByClinician: false,
    phiRemovedConfirmed: false,
    rejectionBanner: null,
    lastRejectedCode: null,
  };
}
