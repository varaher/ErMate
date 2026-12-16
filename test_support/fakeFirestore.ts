/**
 * In-memory Firestore stand-in for behavioural tests (15 Dec 2026). Never talks to Firebase.
 *
 * Supports what the Teams routes use: collection/doc/sub-collection, get/set(merge)/update/delete,
 * where(==)/limit/orderBy queries, batch, getAll, and runTransaction with OPTIMISTIC CONCURRENCY:
 * every document (and query result) a transaction read is re-checked at commit; if anything changed,
 * the transaction is retried, exactly like Firestore. tx.get yields to the event loop, so two
 * transactions started together really interleave.
 *
 * Test hooks: failWrites(predicate) makes any commit that writes a matching path fail (nothing applied);
 * onceAfterTxRead(path, fn) runs fn once right after a transaction reads that path.
 */
import { FieldValue } from "firebase-admin/firestore";

type Data = Record<string, any>;
interface Stored { data: Data; version: number }

const DELETE = FieldValue.delete();
const isDelete = (v: any) => v && typeof v === "object" && typeof v.isEqual === "function" && v.isEqual(DELETE);
const clone = (v: any) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const tick = () => new Promise<void>((r) => setImmediate(r));
let autoId = 0;
const newId = () => `auto_${(++autoId).toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

function deepMerge(target: Data, patch: Data): Data {
  const out: Data = { ...target };
  for (const [k, v] of Object.entries(patch)) {
    if (isDelete(v)) { delete out[k]; continue; }
    if (v && typeof v === "object" && !Array.isArray(v) && typeof (v as any).isEqual !== "function" && out[k] && typeof out[k] === "object" && !Array.isArray(out[k])) {
      out[k] = deepMerge(out[k], v as Data);
    } else {
      out[k] = clone(v);
    }
  }
  return out;
}
function applyUpdate(target: Data, patch: Data): Data {
  const out: Data = clone(target);
  for (const [k, v] of Object.entries(patch)) {
    const parts = k.split(".");
    let cur = out;
    for (let i = 0; i < parts.length - 1; i++) { cur[parts[i]] = cur[parts[i]] && typeof cur[parts[i]] === "object" ? cur[parts[i]] : {}; cur = cur[parts[i]]; }
    const last = parts[parts.length - 1];
    if (isDelete(v)) delete cur[last]; else cur[last] = clone(v);
  }
  return out;
}
const stripDeletes = (d: Data) => deepMerge({}, d);

type Write = { kind: "set" | "update" | "delete"; path: string; data?: Data; merge?: boolean };

export class FakeFirestore {
  store = new Map<string, Stored>();
  private failPred: ((path: string) => boolean) | null = null;
  private afterRead = new Map<string, () => void>();
  txAttempts = 0;

  // ── test helpers ──
  seed(path: string, data: Data) { this.store.set(path, { data: clone(data), version: 1 }); }
  read(path: string): Data | undefined { return clone(this.store.get(path)?.data); }
  list(collectionPath: string): { id: string; data: Data }[] {
    const depth = collectionPath.split("/").length + 1;
    return [...this.store.entries()]
      .filter(([p]) => p.startsWith(collectionPath + "/") && p.split("/").length === depth)
      .map(([p, s]) => ({ id: p.split("/").pop()!, data: clone(s.data) }));
  }
  failWrites(pred: ((path: string) => boolean) | null) { this.failPred = pred; }
  onceAfterTxRead(path: string, fn: () => void) { this.afterRead.set(path, fn); }

  // ── API ──
  collection(path: string) { return new FakeCollection(this, path); }
  doc(path: string) { return new FakeDoc(this, path); }
  batch() { return new FakeBatch(this); }
  async getAll(...refs: FakeDoc[]) { return refs.map((r) => this.snap(r.path)); }

  snap(path: string) {
    const s = this.store.get(path);
    return new FakeSnap(this, path, s ? clone(s.data) : undefined);
  }

  commit(writes: Write[]) {
    if (this.failPred && writes.some((w) => this.failPred!(w.path))) {
      throw new Error("Injected write failure");
    }
    // validate updates first (update on a missing doc fails the whole commit)
    for (const w of writes) if (w.kind === "update" && !this.store.has(w.path)) throw new Error(`NOT_FOUND: ${w.path}`);
    for (const w of writes) {
      const cur = this.store.get(w.path);
      const version = (cur?.version || 0) + 1;
      if (w.kind === "delete") { this.store.delete(w.path); continue; }
      if (w.kind === "update") { this.store.set(w.path, { data: applyUpdate(cur!.data, w.data!), version }); continue; }
      const data = w.merge && cur ? deepMerge(cur.data, w.data!) : stripDeletes(w.data!);
      this.store.set(w.path, { data, version });
    }
  }

  version(path: string) { return this.store.get(path)?.version || 0; }

  async runTransaction<T>(fn: (tx: FakeTransaction) => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt < 10; attempt++) {
      this.txAttempts++;
      const tx = new FakeTransaction(this);
      const result = await fn(tx);
      await tick();
      if (!tx.stillValid()) continue; // something we read changed: retry like Firestore
      this.commit(tx.writes);
      return result;
    }
    throw new Error("ABORTED: too much contention");
  }

  async fireAfterRead(path: string) {
    const fn = this.afterRead.get(path);
    if (fn) { this.afterRead.delete(path); fn(); }
  }
}

export class FakeSnap {
  constructor(private db: FakeFirestore, public path: string, private d: Data | undefined) {}
  get exists() { return this.d !== undefined; }
  get id() { return this.path.split("/").pop()!; }
  get ref() { return new FakeDoc(this.db, this.path); }
  data() { return this.d === undefined ? undefined : clone(this.d); }
  get(field: string) { return this.d?.[field]; }
}

export class FakeDoc {
  constructor(private db: FakeFirestore, public path: string) {}
  get id() { return this.path.split("/").pop()!; }
  collection(name: string) { return new FakeCollection(this.db, `${this.path}/${name}`); }
  async get() { await tick(); return this.db.snap(this.path); }
  async set(data: Data, opts?: { merge?: boolean }) { await tick(); this.db.commit([{ kind: "set", path: this.path, data, merge: !!opts?.merge }]); }
  async update(data: Data) { await tick(); this.db.commit([{ kind: "update", path: this.path, data }]); }
  async delete() { await tick(); this.db.commit([{ kind: "delete", path: this.path }]); }
  async create(data: Data) { await tick(); if (this.db.store.has(this.path)) throw new Error("ALREADY_EXISTS"); this.db.commit([{ kind: "set", path: this.path, data }]); }
}

class FakeQuery {
  constructor(protected db: FakeFirestore, public path: string, protected filters: [string, string, any][] = [], protected lim = 0,
    protected byName = false, protected afterPath = "") {}
  where(field: string, op: string, value: any) { return new FakeQuery(this.db, this.path, [...this.filters, [field, op, value]], this.lim, this.byName, this.afterPath); }
  limit(n: number) { return new FakeQuery(this.db, this.path, this.filters, n, this.byName, this.afterPath); }
  /** orderBy("__name__") sorts by document id (needed for paging); any other orderBy is ignored. */
  orderBy(field?: any) { return String(field) === "__name__" ? new FakeQuery(this.db, this.path, this.filters, this.lim, true, this.afterPath) : this; }
  /** startAfter(snapshot) — page after that document (document-id order). */
  startAfter(snap: any) { return new FakeQuery(this.db, this.path, this.filters, this.lim, true, String(snap?.path || "")); }
  matches(): FakeSnap[] {
    const depth = this.path.split("/").length + 1;
    let entries = [...this.db.store.entries()]
      .filter(([p]) => p.startsWith(this.path + "/") && p.split("/").length === depth)
      .filter(([, s]) => this.filters.every(([f, op, v]) => {
        const x = s.data[f];
        if (op === "==") return x === v;
        if (op === "in") return Array.isArray(v) && v.includes(x);
        if (op === "array-contains") return Array.isArray(x) && x.includes(v);
        throw new Error(`fake query op not supported: ${op}`);
      }));
    if (this.byName) entries = entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    if (this.afterPath) entries = entries.filter(([p]) => p > this.afterPath);
    let out = entries.map(([p, s]) => new FakeSnap(this.db, p, clone(s.data)));
    if (this.lim) out = out.slice(0, this.lim);
    return out;
  }
  signature() { return this.matches().map((s) => `${s.path}@${this.db.version(s.path)}`).sort().join("|"); }
  async get() { await tick(); const docs = this.matches(); return { docs, empty: docs.length === 0, size: docs.length, forEach: (f: any) => docs.forEach(f) }; }
}

export class FakeCollection extends FakeQuery {
  constructor(db: FakeFirestore, path: string) { super(db, path); }
  doc(id?: string) { return new FakeDoc(this.db, `${this.path}/${id || newId()}`); }
  async add(data: Data) { const d = this.doc(); await d.set(data); return d; }
}

class FakeBatch {
  writes: Write[] = [];
  constructor(private db: FakeFirestore) {}
  set(ref: FakeDoc, data: Data, opts?: { merge?: boolean }) { this.writes.push({ kind: "set", path: ref.path, data, merge: !!opts?.merge }); return this; }
  update(ref: FakeDoc, data: Data) { this.writes.push({ kind: "update", path: ref.path, data }); return this; }
  delete(ref: FakeDoc) { this.writes.push({ kind: "delete", path: ref.path }); return this; }
  async commit() { await tick(); this.db.commit(this.writes); }
}

export class FakeTransaction {
  writes: Write[] = [];
  private docReads = new Map<string, number>();
  private queryReads: { q: FakeQuery; sig: string }[] = [];
  constructor(private db: FakeFirestore) {}
  async get(target: FakeDoc | FakeQuery): Promise<any> {
    await tick();
    if (target instanceof FakeDoc) {
      this.docReads.set(target.path, this.db.version(target.path));
      const snap = this.db.snap(target.path);
      await this.db.fireAfterRead(target.path);
      return snap;
    }
    const q = target as FakeQuery;
    this.queryReads.push({ q, sig: q.signature() });
    const docs = q.matches();
    return { docs, empty: docs.length === 0, size: docs.length, forEach: (f: any) => docs.forEach(f) };
  }
  async getAll(...refs: FakeDoc[]) { return Promise.all(refs.map((r) => this.get(r))); }
  set(ref: FakeDoc, data: Data, opts?: { merge?: boolean }) { this.writes.push({ kind: "set", path: ref.path, data, merge: !!opts?.merge }); return this; }
  update(ref: FakeDoc, data: Data) { this.writes.push({ kind: "update", path: ref.path, data }); return this; }
  delete(ref: FakeDoc) { this.writes.push({ kind: "delete", path: ref.path }); return this; }
  create(ref: FakeDoc, data: Data) { this.writes.push({ kind: "set", path: ref.path, data }); return this; }
  stillValid(): boolean {
    for (const [p, v] of this.docReads) if (this.db.version(p) !== v) return false;
    for (const { q, sig } of this.queryReads) if (q.signature() !== sig) return false;
    return true;
  }
}

export const fakeDb = new FakeFirestore();