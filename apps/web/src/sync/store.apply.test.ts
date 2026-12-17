import { describe, expect, it, vi } from "vitest";
import { taskChanges, type Task } from "@josh-os/core";
import { SyncStore } from "./store";

const stamps = { createdAt: 1, editedAt: 1 };

function seed(store: SyncStore, ids: string[]): void {
  for (const id of ids) store.set("task", id, { title: id, ...stamps });
}

describe("apply", () => {
  it("makes several writes and wakes readers once", () => {
    const store = new SyncStore();
    seed(store, ["a", "b", "c"]);
    const woke = vi.fn();
    store.subscribe("task", woke);
    const before = store.list("task");
    const after = before.map((task): Task => ({ ...task, backloggedAt: 5 }));

    store.apply(taskChanges(before, after));

    expect(woke).toHaveBeenCalledTimes(1);
    expect(store.list("task").map((task) => task.backloggedAt)).toEqual([5, 5, 5]);
  });

  it("sends only the fields that changed, and deletes what is gone", () => {
    const store = new SyncStore();
    seed(store, ["a", "b"]);
    store.takeUnsent();
    const before = store.list("task");
    const after = before.filter((task) => task.id !== "b").map((task): Task => ({ ...task, startedAt: 9 }));

    store.apply(taskChanges(before, after));

    const sent = store.takeUnsent();
    expect(sent).toHaveLength(2);
    expect(sent.find((op) => op.id === "a")?.set).toEqual({ startedAt: 9 });
    expect(sent.find((op) => op.id === "b")?.delete).toBe(true);
    expect(store.get("task", "b")).toBeNull();
  });

  it("tells the connection once, after everything is in place", () => {
    const store = new SyncStore();
    seed(store, ["a", "b", "c"]);
    const seen: number[] = [];
    store.onPending = () => seen.push(store.list("task").filter((task) => task.completedAt !== null).length);
    const before = store.list("task");

    store.apply(taskChanges(before, before.map((task): Task => ({ ...task, completedAt: 3 }))));

    expect(seen).toEqual([3]);
  });

  it("does nothing for an empty list of changes", () => {
    const store = new SyncStore();
    const woke = vi.fn();
    store.subscribe("task", woke);
    store.apply([]);
    expect(woke).not.toHaveBeenCalled();
    expect(store.getStatus().pending).toBe(0);
  });

  it("holds wake-ups for a whole batch, including plain writes", () => {
    const store = new SyncStore();
    const woke = vi.fn();
    store.subscribe("task", woke);
    store.batch(() => {
      store.set("task", "a", { title: "one", ...stamps });
      store.set("task", "b", { title: "two", ...stamps });
      expect(woke).not.toHaveBeenCalled();
    });
    expect(woke).toHaveBeenCalledTimes(1);
    expect(store.list("task")).toHaveLength(2);
  });
});
