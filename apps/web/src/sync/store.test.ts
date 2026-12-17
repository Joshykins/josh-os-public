import { describe, expect, it, vi } from "vitest";
import type { Op, StoredDoc } from "@josh-os/core";
import { SyncStore, type Persistence } from "./store";

const stamps = { createdAt: 1, editedAt: 1 };

function serverDoc(id: string, fields: Record<string, unknown>, rev: number, deleted = false): StoredDoc {
  return {
    collection: "task",
    id,
    rev,
    deleted,
    fields: {
      id,
      focusId: null,
      title: "",
      description: "",
      parentId: null,
      noteIds: [],
      sourceNoteId: null,
      recipe: false,
      recipeId: null,
      recipeNoteId: null,
      completedAt: null,
      archivedAt: null,
      backloggedAt: null,
      startedAt: null,
      sort: 0,
      origin: null,
      editedBy: null,
      ...stamps,
      ...fields,
    },
  };
}

function recording(): Persistence & { outbox: Op[]; docs: StoredDoc[]; cleared: number } {
  const log = {
    outbox: [] as Op[],
    docs: [] as StoredDoc[],
    cleared: 0,
    saveDocs(docs: StoredDoc[]) {
      log.docs.push(...docs);
    },
    saveOutbox(outbox: Op[]) {
      log.outbox = [...outbox];
    },
    saveMeta() {},
    clearDocs() {
      log.cleared += 1;
    },
  };
  return log;
}

describe("SyncStore", () => {
  it("shows a write at once, before any server answer", () => {
    const store = new SyncStore();
    const id = store.create("task", { title: "Call the bank", ...stamps });
    expect(store.get("task", id)).toMatchObject({ title: "Call the bank", completedAt: null });
    expect(store.list("task")).toHaveLength(1);
    expect(store.getStatus().pending).toBe(1);
  });

  it("wakes only readers of the collection that changed", () => {
    const store = new SyncStore();
    const tasks = vi.fn();
    const notes = vi.fn();
    store.subscribe("task", tasks);
    store.subscribe("note", notes);
    store.create("task", { title: "x", ...stamps });
    expect(tasks).toHaveBeenCalledTimes(1);
    expect(notes).not.toHaveBeenCalled();
  });

  it("returns the same list until something in it changes", () => {
    const store = new SyncStore();
    const id = store.create("task", { title: "x", ...stamps });
    const first = store.list("task");
    expect(store.list("task")).toBe(first);
    store.set("task", id, { title: "y" });
    expect(store.list("task")).not.toBe(first);
  });

  it("does not wake anyone for a write that changes nothing", () => {
    const store = new SyncStore();
    const id = store.create("task", { title: "x", ...stamps });
    const listener = vi.fn();
    store.subscribe("task", listener);
    store.set("task", id, { title: "x" });
    expect(listener).not.toHaveBeenCalled();
  });

  it("folds a burst of edits to one document into a single write", () => {
    const store = new SyncStore();
    const id = store.create("task", { title: "", ...stamps });
    for (const title of ["H", "He", "Hel", "Hello"]) store.set("task", id, { title });
    const ops = store.takeUnsent();
    expect(ops).toHaveLength(1);
    expect(ops[0]!.set).toMatchObject({ title: "Hello", createdAt: 1 });
  });

  it("never folds into a write that is already on its way", () => {
    const store = new SyncStore();
    const id = store.create("task", { title: "a", ...stamps });
    const sent = store.takeUnsent();
    store.set("task", id, { title: "b" });
    const next = store.takeUnsent();
    expect(next).toHaveLength(1);
    expect(next[0]!.opId).not.toBe(sent[0]!.opId);
    expect(store.takeUnsent()).toHaveLength(0);
  });

  it("keeps an unsent edit on top when the server sends an older version", () => {
    const store = new SyncStore();
    store.receive([serverDoc("t1", { title: "server" }, 1)], 1);
    store.set("task", "t1", { title: "mine" });
    store.receive([serverDoc("t1", { title: "server", completedAt: 7 }, 2)], 2);
    // My title stays; the other device's completion comes through.
    expect(store.get("task", "t1")).toMatchObject({ title: "mine", completedAt: 7 });
  });

  it("settles on the server's version once the write is confirmed", () => {
    const store = new SyncStore();
    store.set("task", "t1", { title: "mine", ...stamps });
    const [op] = store.takeUnsent();
    store.receive([serverDoc("t1", { title: "mine" }, 1)], 1);
    store.ack([op!.opId]);
    expect(store.get("task", "t1")).toMatchObject({ title: "mine" });
    expect(store.getStatus().pending).toBe(0);
    expect(store.rev).toBe(1);
  });

  it("rolls back a write the server refuses", () => {
    const store = new SyncStore();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    store.receive([serverDoc("t1", { title: "server" }, 1)], 1);
    store.set("task", "t1", { title: "rejected" });
    const [op] = store.takeUnsent();
    store.nack(op!.opId, "nope");
    expect(store.get("task", "t1")).toMatchObject({ title: "server" });
    warn.mockRestore();
  });

  it("removes at once and stays removed when the server confirms", () => {
    const store = new SyncStore();
    store.receive([serverDoc("t1", { title: "x" }, 1)], 1);
    store.remove("task", "t1");
    expect(store.get("task", "t1")).toBeNull();
    const [op] = store.takeUnsent();
    store.receive([serverDoc("t1", { title: "x" }, 2, true)], 2);
    store.ack([op!.opId]);
    expect(store.list("task")).toHaveLength(0);
  });

  it("ignores a version older than the one it already has", () => {
    const store = new SyncStore();
    store.receive([serverDoc("t1", { title: "new" }, 5)], 5);
    store.receive([serverDoc("t1", { title: "old" }, 3)], 5);
    expect(store.get("task", "t1")).toMatchObject({ title: "new" });
  });

  it("resends what was on its way when the connection drops", () => {
    const store = new SyncStore();
    store.create("task", { title: "x", ...stamps });
    expect(store.takeUnsent()).toHaveLength(1);
    expect(store.takeUnsent()).toHaveLength(0);
    store.connectionLost();
    expect(store.takeUnsent()).toHaveLength(1);
  });

  it("comes back from a reload with its data and its unsent writes", () => {
    const disk = recording();
    const first = new SyncStore(disk);
    first.receive([serverDoc("t1", { title: "saved" }, 1)], 1);
    first.set("task", "t1", { title: "edited offline" });

    const second = new SyncStore();
    second.hydrate({ docs: disk.docs, outbox: disk.outbox, rev: 1, dbId: "db" });
    expect(second.get("task", "t1")).toMatchObject({ title: "edited offline" });
    expect(second.takeUnsent()).toHaveLength(1);
    expect(second.getStatus().pending).toBe(1);
  });

  it("throws its copy away when the server is a different database, keeping unsent writes", () => {
    const disk = recording();
    const store = new SyncStore(disk);
    store.receive([serverDoc("old", { title: "from the other db" }, 4)], 4);
    const mine = store.create("task", { title: "unsent", ...stamps });

    store.welcome("new-db", true);
    expect(store.get("task", "old")).toBeNull();
    expect(store.get("task", mine)).toMatchObject({ title: "unsent" });
    expect(store.rev).toBe(0);
    expect(store.dbId).toBe("new-db");
    expect(disk.cleared).toBe(1);
  });

  it("refuses an invalid write loudly", () => {
    const store = new SyncStore();
    expect(() => store.create("task", { title: "no stamps" })).toThrow(/Invalid write/);
    expect(store.getStatus().pending).toBe(0);
  });

  it("tracks which lazy documents are open", () => {
    const store = new SyncStore();
    store.markOpen({ collection: "noteBody", id: "n1" }, true);
    expect(store.openDocs()).toEqual([{ collection: "noteBody", id: "n1" }]);
    store.markOpen({ collection: "noteBody", id: "n1" }, false);
    expect(store.openDocs()).toEqual([]);
  });
});
