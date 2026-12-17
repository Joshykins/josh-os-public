import { describe, expect, it } from "vitest";
import { applyOp } from "./merge";
import {
  byInboxOrder,
  hasPendingDraft,
  isOpenInbox,
  needsTriage,
  openInbox,
  textThreads,
  threadKeyOf,
  threadMessages,
} from "./inbox";
import { COLLECTIONS, EAGER_COLLECTIONS, InboxSchema, type Inbox } from "./schema";

const item = (id: string, more: Partial<Inbox> = {}): Inbox => InboxSchema.parse({ id, at: 1, createdAt: 1, ...more });

describe("the inbox document", () => {
  it("fills every field from almost nothing, like the other documents", () => {
    expect(item("a")).toEqual({
      id: "a",
      kind: "notification",
      direction: "in",
      app: null,
      appName: null,
      sender: null,
      thread: null,
      title: "",
      text: "",
      at: 1,
      deviceId: null,
      phoneKey: null,
      canReply: false,
      level: null,
      summary: null,
      draft: null,
      draftBy: null,
      reply: null,
      replyState: null,
      replyError: null,
      alertedAt: null,
      doneAt: null,
      origin: null,
      createdAt: 1,
    });
  });

  it("is a collection every device holds in full", () => {
    expect(COLLECTIONS.inbox.lazy).toBe(false);
    expect(EAGER_COLLECTIONS).toContain("inbox");
  });

  it("merges a small write into an existing item and refuses a nonsense level", () => {
    const made = applyOp("inbox", null, { id: "a", set: { title: "Hi", at: 5, createdAt: 5 } });
    expect(made.ok).toBe(true);
    const triaged = applyOp("inbox", made.ok ? made.fields : null, { id: "a", set: { level: "urgent", summary: "Now" } });
    expect(triaged.ok && triaged.fields).toMatchObject({ title: "Hi", level: "urgent", summary: "Now" });
    expect(applyOp("inbox", null, { id: "b", set: { at: 1, createdAt: 1, level: "panic" } }).ok).toBe(false);
  });
});

describe("what is open and what needs a look", () => {
  it("is open until it is done", () => {
    expect(isOpenInbox(item("a"))).toBe(true);
    expect(isOpenInbox(item("a", { doneAt: 9 }))).toBe(false);
  });

  it("needs triage only while open, unjudged, and incoming", () => {
    expect(needsTriage(item("a"))).toBe(true);
    expect(needsTriage(item("a", { level: "low" }))).toBe(false);
    expect(needsTriage(item("a", { doneAt: 2 }))).toBe(false);
    expect(needsTriage(item("a", { direction: "out" }))).toBe(false);
  });

  it("has a pending draft until the user acts on it", () => {
    expect(hasPendingDraft(item("a", { draft: "On my way" }))).toBe(true);
    expect(hasPendingDraft(item("a", { draft: "On my way", replyState: "queued" }))).toBe(false);
    expect(hasPendingDraft(item("a", { draft: "On my way", doneAt: 3 }))).toBe(false);
    expect(hasPendingDraft(item("a"))).toBe(false);
  });
});

describe("order", () => {
  it("puts urgent first, low last, and the newest first inside each", () => {
    const list = [
      item("low-new", { level: "low", at: 90 }),
      item("normal-old", { level: "normal", at: 10 }),
      item("unseen", { level: null, at: 50 }),
      item("urgent-old", { level: "urgent", at: 1 }),
      item("urgent-new", { level: "urgent", at: 2 }),
    ];
    expect(byInboxOrder(list).map((i) => i.id)).toEqual(["urgent-new", "urgent-old", "unseen", "normal-old", "low-new"]);
  });

  it("shows only what is still open", () => {
    const list = [item("a", { doneAt: 5 }), item("b"), item("c", { level: "urgent" })];
    expect(openInbox(list).map((i) => i.id)).toEqual(["c", "b"]);
  });
});

describe("conversations", () => {
  const text = (id: string, more: Partial<Inbox>): Inbox => item(id, { kind: "text", app: "sms", thread: "+15550001", ...more });

  it("merges the imported copy of an approved picture without hiding other media", () => {
    const image = "f84791e1-c09a-412a-8097-2a32ad7eb2f9";
    const sent = text("sent", { direction: "out", replyImage: image, reply: "", replyState: "sent", at: 44470, doneAt: 47828 });
    const copy = text("copy", { direction: "out", at: 45000, text: "[Picture]", phoneKey: "mms:2" });
    const other = text("other", { direction: "out", at: 51000, text: "[Picture]", phoneKey: "mms:3" });
    const received = text("incoming", { at: 45000, text: "[Picture]", phoneKey: "mms:4" });
    const lines = threadMessages([copy, sent, other, received], threadKeyOf(sent)!);
    expect(lines.map(line => line.inboxId)).toEqual(["incoming", "sent", "other"]);
    expect(lines[1]?.image).toBe(image);
    expect(lines[0]?.mms).toBe(true);
    expect(threadMessages([{ ...copy, text: "[Picture]\nhi" }, sent], threadKeyOf(sent)!)).toHaveLength(2);
  });

  it("names a conversation by its app and thread", () => {
    expect(threadKeyOf(item("a"))).toBeNull();
    expect(threadKeyOf(text("a", {}))).toBe(threadKeyOf(text("b", {})));
    expect(threadKeyOf(text("a", {}))).not.toBe(threadKeyOf(text("b", { thread: "+15550002" })));
    expect(threadKeyOf(text("a", {}))).not.toBe(threadKeyOf(text("b", { app: "com.whatsapp" })));
  });

  it("reads back oldest first, with a reply sent from here in its place", () => {
    const list = [
      text("b", { text: "Sure, 6?", at: 30, direction: "out", doneAt: 30 }),
      text("a", { text: "Dinner?", at: 10, sender: "Sam", reply: "Yes!", replyState: "sent", doneAt: 20 }),
      text("c", { text: "See you", at: 40, sender: "Sam" }),
      text("other", { text: "Not this one", thread: "+15550002" }),
    ];
    const lines = threadMessages(list, threadKeyOf(list[0]!)!);
    expect(lines.map((l) => [l.direction, l.text, l.sender])).toEqual([
      ["in", "Dinner?", "Sam"],
      ["out", "Yes!", null],
      ["out", "Sure, 6?", null],
      ["in", "See you", "Sam"],
    ]);
  });

  it("puts a reply still waiting last, and marks a failed one", () => {
    const waiting = [text("a", { text: "Hi", at: 10, reply: "Hello", replyState: "queued" }), text("b", { text: "?", at: 20 })];
    const lines = threadMessages(waiting, threadKeyOf(waiting[0]!)!);
    expect(lines.map((l) => l.text)).toEqual(["Hi", "?", "Hello"]);
    expect(lines.at(-1)).toMatchObject({ pending: true, failed: false });

    const failed = [text("a", { text: "Hi", at: 10, reply: "Hello", replyState: "failed" })];
    expect(threadMessages(failed, threadKeyOf(failed[0]!)!).at(-1)).toMatchObject({ pending: false, failed: true });
  });

  it("shows an AI's drafted text only once it is approved", () => {
    const draft = text("d", { direction: "out", draft: "Running late", at: 5 });
    const key = threadKeyOf(draft)!;
    expect(threadMessages([draft], key)).toEqual([]);
    const sent = { ...draft, reply: "Running late!", replyState: "sent" as const, doneAt: 8 };
    expect(threadMessages([sent], key).map((l) => [l.text, l.at])).toEqual([["Running late!", 8]]);
  });

  it("lists text conversations, the latest first, with who and how many wait", () => {
    const list = [
      text("a", { text: "Old", at: 10, sender: "Sam" }),
      text("b", { text: "Newer", at: 20, sender: "Sam", doneAt: 21 }),
      text("c", { text: "From Ana", at: 50, thread: "+15550002", sender: "Ana" }),
      text("d", { text: "ok", at: 15, direction: "out", doneAt: 15 }),
      item("n", { kind: "notification", thread: "+15550001", app: "sms" }),
    ];
    const threads = textThreads(list);
    expect(threads.map((t) => [t.thread, t.sender, t.latestAt, t.open, t.messages.length])).toEqual([
      ["+15550002", "Ana", 50, 1, 1],
      ["+15550001", "Sam", 20, 1, 3],
    ]);
  });
});
