import { describe, expect, it } from "vitest";
import type { ClientMessage, Op, ServerMessage, StoredDoc } from "@josh-os/core";
import { DocStore } from "./db";
import { SyncHub, type Peer } from "./hub";

class FakePeer implements Peer {
  readonly got: ServerMessage[] = [];
  send(text: string): void {
    this.got.push(JSON.parse(text) as ServerMessage);
  }
  /** Every document received so far, latest version per document. */
  docs(): Map<string, StoredDoc> {
    const map = new Map<string, StoredDoc>();
    for (const message of this.got) {
      if (message.type === "changes") for (const doc of message.docs) map.set(`${doc.collection}/${doc.id}`, doc);
    }
    return map;
  }
  of<T extends ServerMessage["type"]>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.got.filter((m): m is Extract<ServerMessage, { type: T }> => m.type === type);
  }
}

function setup() {
  const store = new DocStore(":memory:");
  const hub = new SyncHub(store, "build-1");
  const join = (hello: Partial<Extract<ClientMessage, { type: "hello" }>> = {}) => {
    const peer = new FakePeer();
    hub.connect(peer);
    send(peer, { type: "hello", since: 0, dbId: null, open: [], ...hello });
    return peer;
  };
  const send = (peer: FakePeer, message: ClientMessage) => hub.handle(peer, JSON.stringify(message));
  return { store, hub, join, send };
}

const task = (id: string, title: string, opId = `op-${id}-${title}`): Op => ({
  opId,
  collection: "task",
  id,
  set: { title, createdAt: 1, editedAt: 1 },
});

describe("SyncHub", () => {
  it("welcomes a device with the database id, change number, and build", () => {
    const { join, store } = setup();
    const peer = join();
    expect(peer.of("welcome")[0]).toEqual({ type: "welcome", dbId: store.dbId, rev: 0, build: "build-1", reset: false });
  });

  it("saves a write, acks it, and tells every device including the writer", () => {
    const { join, send } = setup();
    const a = join();
    const b = join();
    send(a, { type: "push", ops: [task("t1", "Buy milk")] });

    expect(a.of("ack")).toEqual([{ type: "ack", opIds: ["op-t1-Buy milk"] }]);
    for (const peer of [a, b]) {
      expect(peer.docs().get("task/t1")).toMatchObject({ rev: 1, deleted: false, fields: { title: "Buy milk" } });
    }
    // The writer hears the saved document before the ack, so it never flickers.
    const order = a.got.map((m) => m.type);
    expect(order.indexOf("changes")).toBeLessThan(order.indexOf("ack"));
  });

  it("sends a returning device only what changed since it left", () => {
    const { join, send, store } = setup();
    const a = join();
    send(a, { type: "push", ops: [task("t1", "one"), task("t2", "two")] });
    const seen = store.rev;
    send(a, { type: "push", ops: [task("t3", "three")] });

    const back = join({ since: seen, dbId: store.dbId });
    expect([...back.docs().keys()]).toEqual(["task/t3"]);
    expect(back.of("welcome")[0]!.reset).toBe(false);
  });

  it("tells a device with another database's copy, or one from the future, to start over", () => {
    const { join, send, store } = setup();
    const a = join();
    send(a, { type: "push", ops: [task("t1", "one")] });

    const stranger = join({ since: 1, dbId: "some-other-db" });
    expect(stranger.of("welcome")[0]!.reset).toBe(true);
    expect([...stranger.docs().keys()]).toEqual(["task/t1"]);

    const ahead = join({ since: 999, dbId: store.dbId });
    expect(ahead.of("welcome")[0]!.reset).toBe(true);
  });

  it("merges writes to different fields of one document", () => {
    const { join, send } = setup();
    const a = join();
    const b = join();
    send(a, { type: "push", ops: [task("t1", "Draft")] });
    send(a, { type: "push", ops: [{ opId: "a2", collection: "task", id: "t1", set: { title: "Final" } }] });
    send(b, { type: "push", ops: [{ opId: "b1", collection: "task", id: "t1", set: { completedAt: 50 } }] });

    expect(a.docs().get("task/t1")!.fields).toMatchObject({ title: "Final", completedAt: 50 });
  });

  it("refuses a bad write with a reason and still saves the good ones beside it", () => {
    const { join, send } = setup();
    const a = join();
    send(a, {
      type: "push",
      ops: [task("t1", "good"), { opId: "bad", collection: "task", id: "t2", set: { title: "no stamps" } }],
    });
    expect(a.of("ack")[0]!.opIds).toEqual(["op-t1-good"]);
    expect(a.of("nack")[0]).toMatchObject({ opId: "bad" });
    expect(a.docs().has("task/t2")).toBe(false);
  });

  it("builds later ops in a batch on earlier ones and stores the document once", () => {
    const { join, send, store } = setup();
    const a = join();
    send(a, {
      type: "push",
      ops: [task("t1", "first"), { opId: "second", collection: "task", id: "t1", set: { description: "more" } }],
    });
    expect(store.rev).toBe(1);
    expect(store.get("task", "t1")!.fields).toMatchObject({ title: "first", description: "more" });
  });

  it("keeps a deleted document as a marker so every device hears about it", () => {
    const { join, send, store } = setup();
    const a = join();
    send(a, { type: "push", ops: [task("t1", "temp")] });
    send(a, { type: "push", ops: [{ opId: "del", collection: "task", id: "t1", delete: true }] });

    const late = join({ since: 1, dbId: store.dbId });
    expect(late.docs().get("task/t1")).toMatchObject({ deleted: true });
  });

  it("sends note text only to devices that have that note open", () => {
    const { join, send } = setup();
    const writer = join();
    const reader = join();
    const elsewhere = join();
    const body = (markdown: string, opId: string): Op => ({
      opId,
      collection: "noteBody",
      id: "n1",
      set: { markdown, editedAt: 1 },
    });

    send(writer, { type: "push", ops: [body("hello", "w1")] });
    expect(reader.docs().has("noteBody/n1")).toBe(false);

    send(reader, { type: "open", collection: "noteBody", id: "n1" });
    expect(reader.docs().get("noteBody/n1")!.fields).toMatchObject({ markdown: "hello" });

    send(writer, { type: "push", ops: [body("hello again", "w2")] });
    expect(reader.docs().get("noteBody/n1")!.fields).toMatchObject({ markdown: "hello again" });
    expect(elsewhere.docs().has("noteBody/n1")).toBe(false);

    send(reader, { type: "close", collection: "noteBody", id: "n1" });
    send(writer, { type: "push", ops: [body("third", "w3")] });
    expect(reader.docs().get("noteBody/n1")!.fields).toMatchObject({ markdown: "hello again" });
  });

  it("reopens a returning device's notes from its hello", () => {
    const { join, send, store } = setup();
    const writer = join();
    send(writer, {
      type: "push",
      ops: [{ opId: "w1", collection: "noteBody", id: "n1", set: { markdown: "kept", editedAt: 1 } }],
    });
    const back = join({ since: store.rev, dbId: store.dbId, open: [{ collection: "noteBody", id: "n1" }] });
    expect(back.docs().get("noteBody/n1")!.fields).toMatchObject({ markdown: "kept" });
  });

  it("ignores garbage and forgets devices that leave", () => {
    const { hub, join } = setup();
    const a = join();
    hub.handle(a, "not json");
    hub.handle(a, JSON.stringify({ type: "push", ops: [] }));
    hub.handle(a, JSON.stringify({ type: "push", ops: [{ opId: "x", collection: "nope", id: "1" }] }));
    expect(a.got.length).toBe(1);
    hub.disconnect(a);
    expect(hub.peerCount).toBe(0);
  });
});

describe("DocStore", () => {
  it("keeps its id and change number across reopen", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const dir = mkdtempSync(path.join(tmpdir(), "josh-os-db-"));
    const file = path.join(dir, "nested", "test.db");
    try {
      const first = new DocStore(file);
      first.write([{ collection: "task", id: "t1", fields: { id: "t1" }, deleted: false }]);
      const { dbId } = first;
      first.close();

      const second = new DocStore(file);
      expect(second.dbId).toBe(dbId);
      expect(second.rev).toBe(1);
      expect(second.get("task", "t1")).toMatchObject({ rev: 1 });
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

it("refuses an entire reviewed batch when the snapshot has changed", () => {
  const { join, send, store } = setup();
  const peer = join();
  send(peer, { type: "push", ifRev: 0, ops: [task("a", "First")] });
  send(peer, { type: "push", ifRev: 0, ops: [task("a", "Second"), task("b", "Third")] });
  expect(peer.of("nack")).toHaveLength(2);
  expect(store.rev).toBe(1);
  expect(store.get("task", "a")?.fields.title).toBe("First");
  store.close();
});
