import {
  applyOp,
  ClientMessageSchema,
  docKey,
  EAGER_COLLECTIONS,
  isLazy,
  type Op,
  type ServerMessage,
  type StoredDoc,
} from "@josh-os/core";
import type { DocStore, DocWrite } from "./db";

/** How many documents one "changes" message carries at most. */
const CHUNK = 400;

export interface Peer {
  send(text: string): void;
}

export interface ApplyOutcome {
  acked: string[];
  nacked: { opId: string; reason: string }[];
  changed: StoredDoc[];
}

/**
 * The live side of sync: knows every connected device, answers "what did
 * I miss", saves writes, and tells everyone what changed. Eager documents
 * go to every device; a lazy document goes only to devices that have it open.
 */
export class SyncHub {
  private readonly peers = new Map<Peer, Set<string>>();
  private readonly listeners = new Set<(docs: readonly StoredDoc[]) => void>();

  constructor(
    private readonly store: DocStore,
    private readonly build: string,
  ) {}

  get peerCount(): number {
    return this.peers.size;
  }

  /**
   * Lets other parts of the server hear every saved change (the phone
   * bridge wakes a waiting phone; the AI hook pokes the AI). Returns the
   * way to stop listening.
   */
  onChange(listener: (docs: readonly StoredDoc[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  connect(peer: Peer): void {
    this.peers.set(peer, new Set());
  }

  disconnect(peer: Peer): void {
    this.peers.delete(peer);
  }

  handle(peer: Peer, raw: string): void {
    const watching = this.peers.get(peer);
    if (!watching) return;

    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return;
    }
    const parsed = ClientMessageSchema.safeParse(json);
    if (!parsed.success) return;
    const message = parsed.data;

    switch (message.type) {
      case "hello": {
        // A copy from another database, or one ahead of this one, can't be
        // brought current by a diff: the device starts over from zero.
        const reset = (message.dbId !== null && message.dbId !== this.store.dbId) || message.since > this.store.rev;
        const since = reset ? 0 : message.since;
        this.send(peer, { type: "welcome", dbId: this.store.dbId, rev: this.store.rev, build: this.build, reset });

        const docs = this.store.since(since, EAGER_COLLECTIONS);
        for (const ref of message.open) {
          if (!isLazy(ref.collection)) continue;
          watching.add(docKey(ref.collection, ref.id));
          const doc = this.store.get(ref.collection, ref.id);
          if (doc) docs.push(doc);
        }
        this.sendChanges(peer, docs);
        break;
      }
      case "push": {
        if (message.ifRev !== undefined && message.ifRev !== this.store.rev) {
          for (const { opId } of message.ops) this.send(peer, { type: "nack", opId, reason: "Snapshot changed" });
          break;
        }
        // Writing a lazy document means having it open.
        for (const op of message.ops) {
          if (isLazy(op.collection)) watching.add(docKey(op.collection, op.id));
        }
        const outcome = this.apply(message.ops);
        if (outcome.acked.length > 0) this.send(peer, { type: "ack", opIds: outcome.acked });
        for (const nack of outcome.nacked) this.send(peer, { type: "nack", ...nack });
        break;
      }
      case "open": {
        if (!isLazy(message.collection)) break;
        watching.add(docKey(message.collection, message.id));
        const doc = this.store.get(message.collection, message.id);
        if (doc) this.sendChanges(peer, [doc]);
        break;
      }
      case "close": {
        watching.delete(docKey(message.collection, message.id));
        break;
      }
    }
  }

  /**
   * Saves a batch of writes and tells every device. Each op stands alone:
   * a bad one is refused and the rest still save. Also the door for writes
   * that don't come from a signed-in device (the AI tools, the phone).
   */
  apply(ops: readonly Op[]): ApplyOutcome {
    const acked: string[] = [];
    const nacked: ApplyOutcome["nacked"] = [];
    // Later ops in the batch build on earlier ones for the same document.
    const working = new Map<string, DocWrite>();

    for (const op of ops) {
      const key = docKey(op.collection, op.id);
      const prior = working.get(key) ?? this.store.get(op.collection, op.id);
      const result = applyOp(op.collection, prior ? prior.fields : null, op);
      if (!result.ok) {
        nacked.push({ opId: op.opId, reason: result.reason });
        continue;
      }
      working.set(key, { collection: op.collection, id: op.id, fields: result.fields, deleted: result.deleted });
      acked.push(op.opId);
    }

    const changed = this.store.write([...working.values()]);
    this.broadcast(changed);
    if (changed.length > 0) {
      for (const listener of this.listeners) {
        // A listener's trouble is its own; the write is already saved.
        try {
          listener(changed);
        } catch (error) {
          console.error("change listener failed:", error);
        }
      }
    }
    return { acked, nacked, changed };
  }

  private broadcast(docs: readonly StoredDoc[]): void {
    if (docs.length === 0) return;
    for (const [peer, watching] of this.peers) {
      const visible = docs.filter((doc) => !isLazy(doc.collection) || watching.has(docKey(doc.collection, doc.id)));
      this.sendChanges(peer, visible);
    }
  }

  private sendChanges(peer: Peer, docs: readonly StoredDoc[]): void {
    for (let start = 0; start < docs.length; start += CHUNK) {
      this.send(peer, { type: "changes", docs: docs.slice(start, start + CHUNK), rev: this.store.rev });
    }
  }

  private send(peer: Peer, message: ServerMessage): void {
    peer.send(JSON.stringify(message));
  }
}
