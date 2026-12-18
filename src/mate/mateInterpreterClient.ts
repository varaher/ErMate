/**
 * ErMate — MATE Interpreter Client
 *
 * Client-side integration for calling POST /api/mate/interpret
 * using authenticatedFetch.
 *
 * Invariants:
 * 1. Attaches Firebase bearer token via authenticatedFetch.
 * 2. If user is unauthenticated, throws AuthRequiredError.
 * 3. Gracefully returns fallback response if network/server fails.
 */

import { authenticatedFetch, AuthRequiredError } from "../services/authenticatedFetch.ts";
import { createIdempotentHeaders, clearClientOperationId, handleAlreadyCompletedOperation } from "../utils/operationId.ts";
import type {
  MateClientContract,
  MateInterpretation,
  MateInterpretationRequestBody,
} from "./mateInterpretationTypes.ts";
import { sanitizeInterpretation } from "./mateInterpretationSanitizer.ts";

export interface InterpretWithServerOptions {
  getToken?: () => Promise<string | null>;
}

export interface InterpretWithServerResult {
  success: boolean;
  data: MateInterpretation;
  mateContract?: MateClientContract | null;
  isAuthError?: boolean;
  isPolicyBlocked?: boolean;
  isStaleContext?: boolean;
  policyCode?: string;
  errorMessage?: string;
}

export async function interpretWithServer(
  body: MateInterpretationRequestBody,
  options?: InterpretWithServerOptions
): Promise<InterpretWithServerResult> {
  const op = createIdempotentHeaders("mate_interpret", body);
  const payload = { ...body, requestId: body.requestId || op.operationId };

  try {
    let res: Response;
    if (options?.getToken) {
      const token = await options.getToken();
      if (!token) {
        return {
          success: false,
          isAuthError: true,
          data: {
            conversationalReply: "Your session needs to be refreshed. Please sign in again.",
            tasks: [],
            needsClarification: false,
            confidence: "LOW",
          },
        };
      }
      res = await fetch("/api/mate/interpret", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          ...op.headers,
        },
        body: JSON.stringify(payload),
      });
    } else {
      res = await authenticatedFetch("/api/mate/interpret", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...op.headers,
        },
        body: JSON.stringify(payload),
      });
    }

    if (!res.ok) {
      if (res.status === 401) {
        return {
          success: false,
          isAuthError: true,
          data: {
            conversationalReply: "Your session needs to be refreshed. Please sign in again.",
            tasks: [],
            needsClarification: false,
            confidence: "LOW",
          },
        };
      }
      const errJson = await res.json().catch(() => ({}));
      const code = typeof errJson?.code === "string" ? errJson.code : undefined;
      const alreadyDone = handleAlreadyCompletedOperation("mate_interpret", res.status, errJson);
      if (alreadyDone.isAlreadyCompleted) {
        return {
          success: false,
          policyCode: "ALREADY_COMPLETED",
          errorMessage: alreadyDone.message,
          mateContract: errJson?.mateContract || null,
          data: {
            conversationalReply: alreadyDone.message || "This request already completed earlier.",
            tasks: [],
            needsClarification: false,
            confidence: "LOW",
          },
        };
      }
      const isPolicyBlocked = res.status === 403 || code === "POLICY_BLOCKED" || errJson?.isPolicyBlocked === true;
      const isStaleContext = res.status === 409 || code === "STALE_CONTEXT";
      clearClientOperationId("mate_interpret");

      if (isPolicyBlocked || isStaleContext) {
        const fallbackReply = isStaleContext
          ? "This patient chart changed on another screen. Please refresh before continuing."
          : "That patient cannot be accessed from your active workspace.";
        return {
          success: false,
          isPolicyBlocked,
          isStaleContext,
          policyCode: code,
          errorMessage: errJson?.error || fallbackReply,
          mateContract: errJson?.mateContract || null,
          data: errJson?.data
            ? sanitizeInterpretation(errJson.data)
            : {
                conversationalReply: fallbackReply,
                tasks: [],
                needsClarification: isStaleContext,
                confidence: "LOW",
              },
        };
      }
      throw new Error(errJson.error || "Server interpretation failed");
    }

    clearClientOperationId("mate_interpret");
    const json = await res.json();
    const data = sanitizeInterpretation(json.data);
    const mateContract: MateClientContract | undefined =
      json?.mateContract && typeof json.mateContract === "object"
        ? json.mateContract
        : undefined;
    return {
      success: true,
      data,
      ...(mateContract ? { mateContract } : {}),
    };
  } catch (err: any) {
    if (err instanceof AuthRequiredError) {
      return {
        success: false,
        isAuthError: true,
        data: {
          conversationalReply: "Your session needs to be refreshed. Please sign in again.",
          tasks: [],
          needsClarification: false,
          confidence: "LOW",
        },
      };
    }
    return {
      success: false,
      errorMessage: err?.message || undefined,
      data: {
        conversationalReply: "Sorry, I didn't quite get that. Which patient are you referring to?",
        tasks: [],
        needsClarification: false,
        confidence: "LOW",
      },
    };
  }
}
