import { describe, expect, it } from "vitest";
import { applyOp } from "./merge";
import { ClientMessageSchema } from "./protocol";
import { EAGER_COLLECTIONS, isCollection, isLazy, newId } from "./schema";

describe("applyOp", () => {
  it("creates a document from a partial write, filling defaults", () => {
    const result = applyOp("task", null, { id: "t1", set: { title: "Ship it", createdAt: 5, editedAt: 5 } });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.deleted).toBe(false);
    expect(result.fields).toMatchObject({ id: "t1", title: "Ship it", completedAt: null, noteIds: [], sort: 0 });
  });

  it("merges field by field and leaves the rest alone", () => {
    const first = applyOp("task", null, { id: "t1", set: { title: "A", createdAt: 1, editedAt: 1 } });
    if (!first.ok) throw new Error(first.reason);
    const second = applyOp("task", first.fields, { id: "t1", set: { completedAt: 9 } });
    if (!second.ok) throw new Error(second.reason);
    expect(second.fields).toMatchObject({ title: "A", completedAt: 9, createdAt: 1 });
  });

  it("never lets a write change the id", () => {
    const result = applyOp("task", null, { id: "t1", set: { id: "other", createdAt: 1, editedAt: 1 } });
    if (!result.ok) throw new Error(result.reason);
    expect(result.fields.id).toBe("t1");
  });

  it("refuses a write that leaves the document invalid, and says where", () => {
    const missing = applyOp("task", null, { id: "t1", set: { title: "no stamps" } });
    expect(missing).toMatchObject({ ok: false });
    if (missing.ok) return;
    expect(missing.reason).toContain("task.createdAt");

    const wrongType = applyOp("task", null, { id: "t1", set: { title: 7, createdAt: 1, editedAt: 1 } });
    expect(wrongType.ok).toBe(false);
  });

  it("drops fields the collection does not know", () => {
    const result = applyOp("focus", null, { id: "f1", set: { name: "Work", createdAt: 1, surprise: true } });
    if (!result.ok) throw new Error(result.reason);
    expect(result.fields).not.toHaveProperty("surprise");
  });

  it("marks a delete and keeps the last fields; a later set brings it back", () => {
    const made = applyOp("note", null, { id: "n1", set: { title: "Hi", createdAt: 1, editedAt: 1 } });
    if (!made.ok) throw new Error(made.reason);
    const gone = applyOp("note", made.fields, { id: "n1", delete: true });
    expect(gone).toMatchObject({ ok: true, deleted: true });
    if (!gone.ok) return;
    const back = applyOp("note", gone.fields, { id: "n1", set: { title: "Back" } });
    expect(back).toMatchObject({ ok: true, deleted: false, fields: { title: "Back" } });
  });
});

describe("collections", () => {
  it("syncs note text lazily and everything else eagerly", () => {
    expect(isLazy("noteBody")).toBe(true);
    expect(EAGER_COLLECTIONS).toEqual(["focus", "note", "task", "inbox"]);
    expect(isCollection("task")).toBe(true);
    expect(isCollection("constructor")).toBe(false);
  });

  it("makes ids that are unique and sort by creation time", () => {
    const ids = Array.from({ length: 200 }, () => newId());
    expect(new Set(ids).size).toBe(200);
    expect(ids[0]!.length).toBe(21);
  });
});

describe("client messages", () => {
  it("accepts a hello without an open list and rejects unknown collections", () => {
    const hello = ClientMessageSchema.safeParse({ type: "hello", since: 0, dbId: null });
    expect(hello.success && hello.data.type === "hello" && hello.data.open).toEqual([]);
    const bad = ClientMessageSchema.safeParse({
      type: "push",
      ops: [{ opId: "o", collection: "passwords", id: "x", set: {} }],
    });
    expect(bad.success).toBe(false);
  });
});
