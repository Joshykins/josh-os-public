import {
  applyOp,
  docKey,
  newId,
  toOps,
  type Change,
  type CollectionName,
  type DocOf,
  type DocRef,
  type Op,
  type StoredDoc,
} from "@josh-os/core";

type Fields = Record<string, unknown>;

/** What survives a reload: the device's copy of the data and its unsent writes. */
export interface Snapshot {
  docs: StoredDoc[];
  outbox: Op[];
  rev: number;
  dbId: string | null;
}

/** Where the store keeps its copy between sessions. Every call returns at once. */
export interface Persistence {
  saveDocs(docs: StoredDoc[]): void;
  saveOutbox(outbox: Op[]): void;
  saveMeta(meta: { rev: number; dbId: string | null }): void;
  clearDocs(): void;
}

export const noPersistence: Persistence = {
  saveDocs() {},
  saveOutbox() {},
  saveMeta() {},
  clearDocs() {},
};

export interface SyncStatus {
  online: boolean;
  /** Writes made here that the server has not confirmed yet. */
  pending: number;
}

/**
 * This device's copy of the data.
 *
 * It holds what the server last confirmed, plus the writes made here that
 * the server hasn't confirmed yet. What the app shows is the first with
 * the second laid on top, so an edit appears the instant it is made and
 * stays put while it travels. Nothing waits on the network.
 *
 * Readers subscribe per collection: changing a task wakes only the parts
 * of the screen that read tasks.
 */
export class SyncStore {
  private readonly confirmed = new Map<string, StoredDoc>();
  private readonly view = new Map<CollectionName, Map<string, Fields>>();
  private readonly lists = new Map<CollectionName, Fields[]>();
  private readonly listeners = new Map<CollectionName, Set<() => void>>();
  private readonly statusListeners = new Set<() => void>();
  private readonly inFlight = new Set<string>();
  private readonly opened = new Map<string, DocRef>();
  private outbox: Op[] = [];
  private status: SyncStatus = { online: false, pending: 0 };
  /** Above zero while a batch of writes is being made. */
  private batching = 0;
  /** Collections whose readers are owed a wake-up. */
  private readonly woken = new Set<CollectionName>();
  /** True when writes were made that the saved copy and the connection haven't heard about. */
  private wrote = false;

  rev = 0;
  dbId: string | null = null;
  /** Called when there are writes waiting to be sent. */
  onPending: (() => void) | null = null;

  constructor(private readonly persistence: Persistence = noPersistence) {}

  // --- loading -------------------------------------------------------------

  /** Loads the saved copy. Call once, before the app renders. */
  hydrate(snapshot: Snapshot): void {
    for (const doc of snapshot.docs) this.confirmed.set(docKey(doc.collection, doc.id), doc);
    this.outbox = [...snapshot.outbox];
    this.rev = snapshot.rev;
    this.dbId = snapshot.dbId;
    const touched = new Set<string>();
    for (const doc of snapshot.docs) touched.add(docKey(doc.collection, doc.id));
    for (const op of this.outbox) touched.add(docKey(op.collection, op.id));
    this.rebuild(touched);
    this.setStatus({ pending: this.outbox.length });
  }

  // --- reading -------------------------------------------------------------

  get<C extends CollectionName>(collection: C, id: string): DocOf<C> | null {
    return (this.view.get(collection)?.get(id) as DocOf<C> | undefined) ?? null;
  }

  /** Every live document in a collection. The same array is returned until one changes. */
  list<C extends CollectionName>(collection: C): DocOf<C>[] {
    let list = this.lists.get(collection);
    if (!list) {
      list = [...(this.view.get(collection)?.values() ?? [])];
      this.lists.set(collection, list);
    }
    return list as DocOf<C>[];
  }

  subscribe(collection: CollectionName, listener: () => void): () => void {
    let set = this.listeners.get(collection);
    if (!set) this.listeners.set(collection, (set = new Set()));
    set.add(listener);
    return () => set.delete(listener);
  }

  getStatus = (): SyncStatus => this.status;

  subscribeStatus = (listener: () => void): (() => void) => {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  };

  // --- writing -------------------------------------------------------------

  /**
   * Sets fields on a document, creating it if it doesn't exist. Shows at
   * once; syncs in the background. Throws if the result would be invalid,
   * which is a bug in the caller, not something the user did.
   */
  set<C extends CollectionName>(collection: C, id: string, fields: Partial<DocOf<C>>): void {
    this.write({ opId: newId(), collection, id, set: fields as Fields });
  }

  /** Makes a new document and returns its id. */
  create<C extends CollectionName>(collection: C, fields: Partial<DocOf<C>>): string {
    const id = newId();
    this.set(collection, id, fields);
    return id;
  }

  remove(collection: CollectionName, id: string): void {
    this.write({ opId: newId(), collection, id, delete: true });
  }

  /**
   * Makes several writes as one: the screen wakes once, with all of them
   * in place, instead of once per document. A rule that touches a whole
   * family of tasks (finishing, parking, reordering) lands in one step.
   */
  apply(changes: readonly Change[]): void {
    if (changes.length === 0) return;
    this.batch(() => {
      for (const op of toOps(changes)) this.write(op);
    });
  }

  /** Runs `fn`, holding back the wake-ups its writes cause until it is done. */
  batch(fn: () => void): void {
    this.batching++;
    try {
      fn();
    } finally {
      if (--this.batching === 0) this.flush();
    }
  }

  private write(op: Op): void {
    const key = docKey(op.collection, op.id);
    const current = this.view.get(op.collection)?.get(op.id) ?? null;
    const result = applyOp(op.collection, current, op);
    if (!result.ok) throw new Error(`Invalid write: ${result.reason}`);

    // Typing produces a stream of writes to one document. While the last
    // one hasn't left yet, fold the new one into it: one op, latest values.
    const last = this.outbox[this.outbox.length - 1];
    if (
      last &&
      !this.inFlight.has(last.opId) &&
      last.collection === op.collection &&
      last.id === op.id &&
      !last.delete &&
      !op.delete
    ) {
      this.outbox[this.outbox.length - 1] = { ...last, set: { ...last.set, ...op.set } };
    } else {
      this.outbox.push(op);
    }

    this.rebuild([key]);
    this.wrote = true;
    if (this.batching === 0) this.flush();
  }

  /** Tells everyone what changed since the last time: readers, the saved copy, the connection. */
  private flush(): void {
    const woken = [...this.woken];
    this.woken.clear();
    for (const collection of woken) {
      for (const listener of this.listeners.get(collection) ?? []) listener();
    }
    if (!this.wrote) return;
    this.wrote = false;
    this.persistence.saveOutbox(this.outbox);
    this.setStatus({ pending: this.outbox.length });
    this.onPending?.();
  }

  // --- the server's side ---------------------------------------------------

  /** Writes that still need sending. Marks them as on their way. */
  takeUnsent(): Op[] {
    const unsent = this.outbox.filter((op) => !this.inFlight.has(op.opId));
    for (const op of unsent) this.inFlight.add(op.opId);
    return unsent;
  }

  /** The connection dropped: whatever was on its way must be sent again. */
  connectionLost(): void {
    this.inFlight.clear();
    this.setStatus({ online: false });
  }

  connectionReady(): void {
    this.setStatus({ online: true });
  }

  /** The server sent documents that changed. */
  receive(docs: readonly StoredDoc[], rev: number): void {
    const touched: string[] = [];
    const fresh: StoredDoc[] = [];
    for (const doc of docs) {
      const key = docKey(doc.collection, doc.id);
      const known = this.confirmed.get(key);
      if (known && known.rev >= doc.rev) continue;
      this.confirmed.set(key, doc);
      touched.push(key);
      fresh.push(doc);
    }
    if (fresh.length > 0) {
      this.rebuild(touched);
      this.persistence.saveDocs(fresh);
    }
    if (rev > this.rev) {
      this.rev = rev;
      this.persistence.saveMeta({ rev: this.rev, dbId: this.dbId });
    }
  }

  /** The server saved these writes. */
  ack(opIds: readonly string[]): void {
    this.drop(new Set(opIds));
  }

  /** The server refused a write: forget it and show what the server has. */
  nack(opId: string, reason: string): void {
    console.warn(`josh-os: the server refused a write (${reason})`);
    this.drop(new Set([opId]));
  }

  /**
   * The server's answer to hello. A reset means this copy belongs to a
   * different database: throw the documents away and start from nothing.
   * Unsent writes are kept and sent to the new one.
   */
  welcome(dbId: string, reset: boolean): void {
    if (reset) {
      const touched = [...this.confirmed.keys()];
      this.confirmed.clear();
      this.rev = 0;
      this.persistence.clearDocs();
      this.rebuild(touched);
    }
    this.dbId = dbId;
    this.persistence.saveMeta({ rev: this.rev, dbId });
  }

  // --- lazy documents ------------------------------------------------------

  /** Notes this device has open; the server keeps these current too. */
  openDocs(): DocRef[] {
    return [...this.opened.values()];
  }

  markOpen(ref: DocRef, open: boolean): void {
    const key = docKey(ref.collection, ref.id);
    if (open) this.opened.set(key, ref);
    else this.opened.delete(key);
  }

  // --- internals -----------------------------------------------------------

  private drop(opIds: Set<string>): void {
    const touched = new Set<string>();
    this.outbox = this.outbox.filter((op) => {
      if (!opIds.has(op.opId)) return true;
      touched.add(docKey(op.collection, op.id));
      this.inFlight.delete(op.opId);
      return false;
    });
    if (touched.size === 0) return;
    this.rebuild(touched);
    this.persistence.saveOutbox(this.outbox);
    this.setStatus({ pending: this.outbox.length });
  }

  /** Recomputes what the app shows for these documents: confirmed, then unsent writes on top. */
  private rebuild(keys: Iterable<string>): void {
    const changed = new Set<CollectionName>();
    for (const key of keys) {
      const slash = key.indexOf("/");
      const collection = key.slice(0, slash) as CollectionName;
      const id = key.slice(slash + 1);

      const base = this.confirmed.get(key);
      let fields: Fields | null = base && !base.deleted ? base.fields : null;
      for (const op of this.outbox) {
        if (op.collection !== collection || op.id !== id) continue;
        const result = applyOp(collection, fields, op);
        if (result.ok) fields = result.deleted ? null : result.fields;
      }

      let docs = this.view.get(collection);
      if (!docs) this.view.set(collection, (docs = new Map()));
      const before = docs.get(id);
      if (fields === null) {
        if (before === undefined) continue;
        docs.delete(id);
      } else {
        if (before !== undefined && sameFields(before, fields)) continue;
        docs.set(id, fields);
      }
      changed.add(collection);
    }
    for (const collection of changed) {
      this.lists.delete(collection);
      this.woken.add(collection);
    }
    if (this.batching === 0) this.flush();
  }

  private setStatus(patch: Partial<SyncStatus>): void {
    const next = { ...this.status, ...patch };
    if (next.online === this.status.online && next.pending === this.status.pending) return;
    this.status = next;
    for (const listener of this.statusListeners) listener();
  }
}

/** Shallow-plus compare, so a write that changes nothing wakes no one. */
function sameFields(a: Fields, b: Fields): boolean {
  if (a === b) return true;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    const x = a[key];
    const y = b[key];
    if (x === y) continue;
    if (typeof x === "object" && typeof y === "object" && JSON.stringify(x) === JSON.stringify(y)) continue;
    return false;
  }
  return true;
}
