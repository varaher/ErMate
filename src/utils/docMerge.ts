/**
 * Three-way merge for clinical documents edited on more than one device (Audit P0-03, 1 Dec 2026;
 * residual corrections R5/R6, 1 Dec 2026).
 *
 *   base   = the version this device last loaded or saved
 *   local  = this device's edited copy ("mine")
 *   remote = what is in Firestore right now ("theirs")
 *
 * Rules
 *  - A change made on only one side is kept.
 *  - Objects merge field by field.
 *  - Arrays of items with a stable string `id` (vitals, reports, Rx lines, diagnoses, flags, tasks, devices…)
 *    merge ITEM BY ITEM: additions from both devices are kept (so two serial BP readings entered on two
 *    devices both survive), an item deleted on one side and untouched on the other is deleted, and an item
 *    changed on both sides is merged field by field.
 *  - Arrays of plain values (advice, differentials, investigations…) keep both sides' additions and removals.
 *  - The same field changed differently on both sides is a CONFLICT. The merged copy holds the remote
 *    (already saved) value and the conflict is reported WITH BOTH VALUES, so the caller can keep both for the
 *    doctor to decide (see toConflictRecords) — nothing is discarded silently.
 *  - Deleted on one side but edited on the other: the edited item is kept (no clinical text is lost) and reported.
 *
 * Paths: "core.chiefComplaint", "core.vitals[id=vt_1].value", "rx[id=rx_9]" (a whole item).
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

export interface MergeConflictDetail { path: string; base: unknown; mine: unknown; theirs: unknown }
export interface MergeResult<T> { merged: T; conflicts: string[]; details: MergeConflictDetail[] }

/** Keys that are bookkeeping, recomputed on every save — never reported as conflicts. */
const DEFAULT_IGNORE = new Set(["updatedAt", "rev"]);

const idOf = (x: unknown): string | null => (isPlainObject(x) && typeof x.id === "string" && x.id ? x.id : null);
function idList(a: unknown[]): boolean {
  const seen = new Set<string>();
  for (const x of a) {
    const id = idOf(x);
    if (!id || seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}
const isPrim = (x: unknown) => x === null || ["string", "number", "boolean"].includes(typeof x);

export function threeWayMerge<T>(base: T, local: T, remote: T, ignore: Set<string> = DEFAULT_IGNORE): MergeResult<T> {
  const details: MergeConflictDetail[] = [];
  const conflict = (path: string, b: unknown, l: unknown, r: unknown) => {
    const leaf = path.replace(/\[id=[^\]]+\]$/, "").split(".").pop() || path;
    if (ignore.has(leaf)) return;
    details.push({ path: path || "(document)", base: b, mine: l, theirs: r });
  };

  const mergeById = (b: any[], l: any[], r: any[], path: string): any[] => {
    const bm = new Map(b.map((x) => [x.id, x]));
    const lm = new Map(l.map((x) => [x.id, x]));
    const rm = new Map(r.map((x) => [x.id, x]));
    const out: any[] = [];
    for (const item of r) {
      const p = `${path}[id=${item.id}]`;
      if (lm.has(item.id)) { out.push(walk(bm.get(item.id), lm.get(item.id), item, p)); continue; }
      if (!bm.has(item.id)) { out.push(item); continue; }                 // added on the other device
      if (deepEqual(item, bm.get(item.id))) continue;                      // deleted here, untouched there
      out.push(item);                                                      // deleted here, edited there: keep
      conflict(p, bm.get(item.id), null, item);
    }
    for (const item of l) {
      if (rm.has(item.id)) continue;
      const p = `${path}[id=${item.id}]`;
      if (!bm.has(item.id)) { out.push(item); continue; }                  // added on this device
      if (deepEqual(item, bm.get(item.id))) continue;                      // deleted there, untouched here
      out.push(item);                                                      // deleted there, edited here: keep
      conflict(p, bm.get(item.id), item, null);
    }
    return out;
  };

  const mergePrimList = (b: unknown[], l: unknown[], r: unknown[]): unknown[] => {
    const removedHere = b.filter((x) => !l.some((y) => deepEqual(x, y)));
    const addedHere = l.filter((x) => !b.some((y) => deepEqual(x, y)));
    const out = r.filter((x) => !removedHere.some((y) => deepEqual(x, y)));
    for (const x of addedHere) if (!out.some((y) => deepEqual(x, y))) out.push(x);
    return out;
  };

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
    if (Array.isArray(l) && Array.isArray(r) && (b === undefined || b === null || Array.isArray(b))) {
      const bb: unknown[] = Array.isArray(b) ? b : [];
      if (idList(l) && idList(r) && idList(bb)) return mergeById(bb, l, r, path);
      if ([...bb, ...l, ...r].every(isPrim)) return mergePrimList(bb, l, r);
    }
    conflict(path, b, l, r);
    return r;                                  // both changed differently: hold the saved value, report both
  };

  const merged = walk(base, local, remote, "") as T;
  return { merged, conflicts: details.map((d) => d.path), details };
}

// ── Paths with [id=…] segments ─────────────────────────────────
type Seg = { key: string } | { id: string };
export function parsePath(path: string): Seg[] {
  const out: Seg[] = [];
  const re = /\[id=([^\]]+)\]|([^.[\]]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(path))) out.push(m[1] !== undefined ? { id: m[1] } : { key: m[2] });
  return out;
}

export function getAtPath(obj: any, path: string): any {
  let cur = obj;
  for (const s of parsePath(path)) {
    if (cur == null) return undefined;
    cur = "id" in s ? (Array.isArray(cur) ? cur.find((x: any) => x?.id === s.id) : undefined) : cur[s.key];
  }
  return cur;
}

/**
 * Write `value` at `path` IN PLACE. For an `[id=…]` segment at the end, null/undefined removes the item and
 * an object replaces (or appends) it. Missing intermediate objects are created.
 */
export function applyAtPath(obj: any, path: string, value: unknown): void {
  const segs = parsePath(path);
  let cur = obj;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const last = i === segs.length - 1;
    if ("id" in s) {
      if (!Array.isArray(cur)) return;
      const idx = cur.findIndex((x: any) => x?.id === s.id);
      if (last) {
        if (value === null || value === undefined) { if (idx >= 0) cur.splice(idx, 1); }
        else if (idx >= 0) cur[idx] = value;
        else cur.push(value);
        return;
      }
      if (idx < 0) return;
      cur = cur[idx];
    } else {
      if (last) { if (value === undefined) delete cur[s.key]; else cur[s.key] = value; return; }
      if (cur[s.key] == null || typeof cur[s.key] !== "object") {
        cur[s.key] = "id" in segs[i + 1] ? [] : {};
      }
      cur = cur[s.key];
    }
  }
}

export function setAtPath<T>(obj: T, path: string, value: unknown): T {
  const copy = JSON.parse(JSON.stringify(obj));
  applyAtPath(copy, path, value);
  return copy;
}

// ── Conflict records kept ON the document until the doctor decides ─────────
/**
 * One unresolved conflict, stored in the document's `mergeConflicts` list. Values are JSON text so any shape
 * (including "item deleted" = null) survives Firestore. A document with records cannot be signed.
 */
export interface MergeConflictRecord {
  id: string;
  path: string;
  mineJson: string;    // this device's value
  theirsJson: string;  // the value saved on the other device
  detectedAt: string;
}

const toJson = (v: unknown) => JSON.stringify(v === undefined ? null : v);

export function toConflictRecords(details: MergeConflictDetail[], now = new Date()): MergeConflictRecord[] {
  return details.map((d, i) => ({
    id: `mc_${now.getTime().toString(36)}_${i}_${Math.random().toString(36).slice(2, 6)}`,
    path: d.path,
    mineJson: toJson(d.mine),
    theirsJson: toJson(d.theirs),
    detectedAt: now.toISOString(),
  }));
}

/** Add new records; a newer record for the same path replaces the older one. */
export function addConflictRecords(existing: MergeConflictRecord[] | undefined, fresh: MergeConflictRecord[]): MergeConflictRecord[] {
  const paths = new Set(fresh.map((r) => r.path));
  return [...(existing || []).filter((r) => !paths.has(r.path)), ...fresh];
}

/** Resolve one record on a copy of the document: write the chosen value and drop the record. */
export function resolveConflictRecord<T extends { mergeConflicts?: MergeConflictRecord[] }>(docu: T, recordId: string, keep: "mine" | "theirs"): T {
  const rec = (docu.mergeConflicts || []).find((r) => r.id === recordId);
  if (!rec) return docu;
  const copy: T = JSON.parse(JSON.stringify(docu));
  applyAtPath(copy, rec.path, JSON.parse(keep === "mine" ? rec.mineJson : rec.theirsJson));
  copy.mergeConflicts = (copy.mergeConflicts || []).filter((r) => r.id !== recordId);
  return copy;
}

export const openConflictCount = (d: { mergeConflicts?: MergeConflictRecord[] } | null | undefined) => (d?.mergeConflicts || []).length;

/** Thrown when a save must not go ahead because the merge found conflicts (e.g. the OPD preview Apply). */
export class MergeConflictError<T = unknown> extends Error {
  constructor(public details: MergeConflictDetail[], public remote: T, public merged: T) {
    super(`Changed on another device: ${describeConflicts(details.map((d) => d.path))}`);
    this.name = "MergeConflictError";
  }
}

const PATH_WORDS: Record<string, string> = {
  chiefComplaint: "chief complaint", hpi: "history", sinceLastVisit: "since last visit", pastHistory: "past history",
  currentMeds: "current medicines", stoppedMeds: "stopped medicines", investigationsOrdered: "investigations ordered",
  redFlags: "red flags", diagnoses: "diagnosis", differentials: "differentials", rx: "prescription", emrEdits: "edited wording",
};
/** Human labels for conflict paths, e.g. "core.vitals[id=vt_1].value" → "vitals". */
export function describeConflicts(paths: string[]): string {
  const names = Array.from(new Set(paths.map((p) => {
    const parts = p.replace(/\[id=[^\]]+\]/g, "").split(".").filter(Boolean);
    const known = [...parts].reverse().find((x) => PATH_WORDS[x]);
    if (known) return PATH_WORDS[known];
    const last = parts[parts.length - 1] || p;
    return (last === "text" || last === "status" || last === "value") && parts.length > 1 ? parts[parts.length - 2] : last;
  })));
  return names.slice(0, 6).join(", ") + (names.length > 6 ? "…" : "");
}
// ── Concurrency-safe save decision (shared by OPD visits and ICU notes; residual R6/R7, 1 Dec 2026) ──
/*
 * Pure — the stores call it inside a Firestore transaction with the document they just read.
 *  - Signed remote document → refuse (never overwrite a signed record).
 *  - Another device saved since `base` (rev differs) → three-way merge.
 *  - Conflicts: abortOnConflict → throw MergeConflictError, NOTHING written (OPD preview Apply);
 *    otherwise the saved value is kept AND a mergeConflicts record with both values. Signing refused while any remain.
 */
export interface MergedWritePlan<T> { next: T; conflicts: string[] }

type Doc = { status?: string; updatedAt?: string; mergeConflicts?: MergeConflictRecord[] };

export function planMergedWrite<T extends Doc>(args: {
  base: T | null;
  local: T;
  remote: T | null;
  ignore: Set<string>;
  signedMessage: string;
  abortOnConflict?: boolean;
  /** Recompute derived fields (badges) after merging. */
  post?: (d: T) => T;
  /** Sign etc. Runs on the MERGED document; may throw to refuse. */
  finalize?: (d: T) => T;
  now?: Date;
}): MergedWritePlan<T> {
  const { base, local, remote } = args;
  const now = args.now || new Date();
  const post = args.post || ((d: T) => d);
  if (remote && remote.status === "signed") throw new Error(args.signedMessage);

  let merged: T = local;
  let conflicts: string[] = [];
  if (remote && base && ((remote as any).rev || 0) !== ((base as any).rev || 0)) {
    const m = threeWayMerge<T>(base, local, remote, args.ignore);
    merged = m.merged;
    conflicts = m.conflicts;
    if (m.details.length) {
      if (args.abortOnConflict) throw new MergeConflictError<T>(m.details, remote, post(m.merged));
      merged = { ...merged, mergeConflicts: addConflictRecords(merged.mergeConflicts, toConflictRecords(m.details, now)) };
    }
  }
  let next = post({ ...merged, updatedAt: now.toISOString() });
  if (args.finalize) {
    if (openConflictCount(next) > 0) {
      throw new Error("Some edits conflict with a version saved on another device. Choose which to keep before signing.");
    }
    next = post(args.finalize(next));
  }
  (next as any).rev = (((remote as any)?.rev) || 0) + 1;
  return { next, conflicts };
}