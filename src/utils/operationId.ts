/**
 * src/utils/operationId.ts
 *
 * Client-side idempotent operation tracking for AI clinical requests.
 *
 * Guarantees:
 * - Same `(scopeKey, logicalPayload)` reuses the exact same UUID `operationId`
 *   across transient retries until explicitly cleared.
 * - Changing the logical payload automatically rotates to a fresh UUID so a
 *   new clinical request never accidentally collides with a prior key.
 * - Uses non-reversible deterministic FNV-1a fingerprinting (zero PHI persisted).
 */

interface ActiveOperationEntry {
  fingerprint: string;
  operationId: string;
}

const activeOperations = new Map<string, ActiveOperationEntry>();

function canonicalStringify(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`).join(",")}}`;
}

function fnv1a32(str: string, seed: number): string {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function computeOperationFingerprint(payload: unknown): string {
  const canonical = canonicalStringify(payload);
  const p1 = fnv1a32(canonical, 0x811c9dc5);
  const p2 = fnv1a32(canonical.split("").reverse().join(""), 0x9e3779b9);
  return `${p1}${p2}-${canonical.length}`;
}

function createOperationUuid(): string {
  try {
    if (typeof globalThis.crypto?.randomUUID === "function") {
      return `op-${globalThis.crypto.randomUUID()}`;
    }
    if (typeof globalThis.crypto?.getRandomValues === "function") {
      const bytes = new Uint8Array(16);
      globalThis.crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      return `op-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
  } catch {
    // fall through
  }
  throw new Error("Secure cryptographic random source unavailable for operation ID generation.");
}

export function getOrCreateClientOperationId(scopeKey: string, payload: unknown): string {
  const fingerprint = computeOperationFingerprint(payload);
  const existing = activeOperations.get(scopeKey);
  if (existing && existing.fingerprint === fingerprint) {
    return existing.operationId;
  }
  const operationId = createOperationUuid();
  activeOperations.set(scopeKey, { fingerprint, operationId });
  return operationId;
}

export function clearClientOperationId(scopeKey: string): void {
  activeOperations.delete(scopeKey);
}

export function createIdempotentHeaders(
  scopeKey: string,
  payload: unknown,
  extraHeaders: Record<string, string> = {}
): { headers: Record<string, string>; operationId: string } {
  const operationId = getOrCreateClientOperationId(scopeKey, payload);
  return {
    operationId,
    headers: {
      ...extraHeaders,
      "X-Idempotency-Key": operationId,
    },
  };
}

export const ALREADY_COMPLETED_MESSAGE =
  "This request already completed earlier with no additional credits charged. Refresh to view the latest result, or submit again to start a new request.";

/**
 * Shared client recovery helper for `409 ALREADY_COMPLETED` responses returned
 * when a prior completed operation is replayed after server restart / cache eviction.
 * Clears the stale client operation ID so the next intentional submission rotates cleanly.
 */
export function handleAlreadyCompletedOperation(
  scopeKey: string,
  status: number,
  body: any
): { isAlreadyCompleted: boolean; message?: string } {
  if (status === 409 && (body?.code === "ALREADY_COMPLETED" || body?.alreadyCompleted === true)) {
    clearClientOperationId(scopeKey);
    return {
      isAlreadyCompleted: true,
      message:
        typeof body?.error === "string" && body.error.trim()
          ? `${body.error.trim()} Refresh to view the latest result, or submit again to start a new request.`
          : ALREADY_COMPLETED_MESSAGE,
    };
  }
  return { isAlreadyCompleted: false };
}

