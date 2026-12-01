// FILE: src/utils/docMerge.ts   (NEW FILE — copy everything)
/**
 * Three-way merge for clinical documents edited on more than one device (Audit P0-03, 1 Dec 2026).
 *
 *   base   = the version this device last loaded or saved
 *   local  = this device's edited copy
 *   remote = what is in Firestore right now
 *
 * A change made on only one side is kept. If both devices changed the SAME field to different values,
 * the field keeps the REMOTE value (already saved by the other device) and the path is reported as a
 * conflict so the doctor is told — nothing is ever lost silently. Arrays are treated as one value.
 * Pure: no Firebase, so it is unit-tested in verify scripts.
 */

export const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a === null || b === null) return a === b;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => deepEqual(x, b[i]));
  }
  if (isPlainObject(a)) {
    if (!isPlainObject(b)) return false;
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) if (!deepEqual(a[k], b[k])) return false;
    return true;
  }
  return false;
}

export interface MergeResult<T> { merged: T; conflicts: string[] }

/** Keys that are bookkeeping, recomputed on every save — never reported as conflicts. */
const DEFAULT_IGNORE = new Set(["updatedAt", "rev"]);

export function threeWayMerge<T>(base: T, local: T, remote: T, ignore: Set<string> = DEFAULT_IGNORE): MergeResult<T> {
  const conflicts: string[] = [];
  const walk = (b: any, l: any, r: any, path: string): any => {
    if (deepEqual(l, r)) return l;            // same on both sides
    if (deepEqual(l, b)) return r;            // only the other device changed it
    if (deepEqual(r, b)) return l;            // only this device changed it
    if (isPlainObject(l) && isPlainObject(r)) {
      const out: Record<string, unknown> = {};
      const bb = isPlainObject(b) ? b : {};
      const keys = new Set([...Object.keys(l), ...Object.keys(r)]);
      for (const k of keys) {
        const v = walk(bb[k], l[k], r[k], path ? `${path}.${k}` : k);
        if (v !== undefined) out[k] = v;
      }
      return out;
    }
    const leaf = path.split(".").pop() || path;
    if (!ignore.has(leaf)) conflicts.push(path || "(document)");
    return r;                                  // both changed differently: keep what is already saved
  };
  return { merged: walk(base, local, remote, "") as T, conflicts };
}

/** Human labels for conflict paths, e.g. "core.vitals" → "vitals". */
export function describeConflicts(paths: string[]): string {
  const names = Array.from(new Set(paths.map((p) => {
    const parts = p.split(".");
    return parts[parts.length - 1] === "text" || parts[parts.length - 1] === "status" ? parts.slice(-2).join(" ") : parts[parts.length - 1];
  })));
  return names.slice(0, 6).join(", ") + (names.length > 6 ? "…" : "");
}