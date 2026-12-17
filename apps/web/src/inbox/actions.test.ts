import { describe, expect, it } from "vitest";
import { InboxSchema, type Change, type Inbox } from "@josh-os/core";
import { cancelChanges, finishChanges, inboxPath, replyChanges, textChanges, textsPath } from "./actions";

function inbox(id: string, extra: Partial<Inbox> = {}): Inbox {
  return InboxSchema.parse({ id, at: 1000, createdAt: 1000, ...extra });
}
const text = (id: string, extra: Partial<Inbox> = {}): Inbox =>
  inbox(id, { kind: "text", app: "sms", thread: "+15550001", sender: "Mom", deviceId: "pixel", canReply: true, ...extra });

const setOf = (changes: Change[] | null, id: string): Record<string, unknown> | undefined =>
  changes?.find((change) => change.id === id)?.set;

/** What the server looks for before it tells the phone to send: these two fields, exactly. */
const approved = (words: string) => ({ reply: words, replyState: "queued", replyError: null });

describe("addresses", () => {
  it("names an item, the texts, and a conversation by its number", () => {
    expect(inboxPath()).toBe("#/inbox");
    expect(inboxPath("abc")).toBe("#/inbox/abc");
    expect(textsPath()).toBe("#/inbox/texts");
    expect(textsPath("+1 555")).toBe("#/inbox/texts/%2B1%20555");
  });
});

describe("replyChanges (approving a reply)", () => {
  it("writes the words and queues them for the phone, on that item only", () => {
    const item = inbox("n", { kind: "notification", canReply: true, phoneKey: "k" });
    expect(replyChanges([item, inbox("other")], item, "  On my way  ", 5000)).toEqual([{ collection: "inbox", id: "n", set: approved("On my way") }]);
  });

  it("sends nothing when there are no words", () => {
    expect(replyChanges([], inbox("n"), "   ", 5000)).toBeNull();
  });

  it("clears a failure when the same item is sent again", () => {
    const item = text("m", { reply: "old", replyState: "failed", replyError: "No signal" });
    expect(setOf(replyChanges([item], item, "new", 5000), "m")).toEqual(approved("new"));
  });

  it("answering a text finishes the person's other waiting texts, and nobody else's", () => {
    const items = [
      text("m1", { at: 1 }),
      text("m2", { at: 2 }),
      text("gone", { at: 0, doneAt: 1 }),
      text("mine", { at: 3, direction: "out", draft: "x" }),
      text("sam", { at: 2, thread: "+1999" }),
    ];
    const changes = replyChanges(items, items[1]!, "ok", 5000)!;
    expect(setOf(changes, "m2")).toEqual(approved("ok"));
    expect(setOf(changes, "m1")).toEqual({ doneAt: 5000 });
    expect(changes.map((change) => change.id).sort()).toEqual(["m1", "m2"]);
  });
});

describe("textChanges (writing into a conversation)", () => {
  it("rides on a draft the AI left waiting, and finishes the texts it answers", () => {
    const items = [text("in", { at: 1 }), text("draft", { at: 2, direction: "out", draft: "On my way", level: "normal" })];
    const changes = textChanges(items, "+15550001", "On my way!", 5000, "new")!;
    expect(setOf(changes, "draft")).toEqual(approved("On my way!"));
    expect(setOf(changes, "in")).toEqual({ doneAt: 5000 });
    expect(setOf(changes, "new")).toBeUndefined();
  });

  it("rides on the newest text still waiting for an answer", () => {
    const items = [text("m1", { at: 1 }), text("m2", { at: 2 })];
    const changes = textChanges(items, "+15550001", "ok", 5000, "new")!;
    expect(setOf(changes, "m2")).toEqual(approved("ok"));
    expect(setOf(changes, "m1")).toEqual({ doneAt: 5000 });
  });

  it("replaces a reply that failed instead of stacking a second one", () => {
    const items = [text("m", { reply: "old", replyState: "failed", replyError: "No signal" })];
    expect(textChanges(items, "+15550001", "new", 5000, "new")).toEqual([{ collection: "inbox", id: "m", set: approved("new") }]);
  });

  it("makes a new outgoing text when nothing is waiting, sent by the phone that holds the conversation", () => {
    const items = [text("old", { at: 1, doneAt: 2 }), text("busy", { at: 3, reply: "first", replyState: "queued" })];
    const changes = textChanges(items, "+15550001", "second", 5000, "new")!;
    expect(changes).toHaveLength(1);
    const made = setOf(changes, "new")!;
    expect(made).toMatchObject({
      kind: "text",
      direction: "out",
      app: "sms",
      thread: "+15550001",
      sender: "Mom",
      deviceId: "pixel",
      reply: "second",
      replyState: "queued",
      at: 5000,
      createdAt: 5000,
    });
    // It must be a whole, valid inbox item: the store refuses anything else.
    const whole = InboxSchema.parse({ id: "new", ...made });
    expect(whole.text).toBe("");
    expect(whole.doneAt).toBeNull();
    expect(whole.origin?.via).toBe("web");
  });

  it("texts a number never texted before, through whichever phone asks", () => {
    const made = setOf(textChanges([], "+15557777", "hello", 5000, "new"), "new")!;
    expect(made).toMatchObject({ thread: "+15557777", sender: null, deviceId: null, reply: "hello", replyState: "queued" });
  });

  it("sends nothing without words or without a number", () => {
    expect(textChanges([], "+15557777", "  ", 5000)).toBeNull();
    expect(textChanges([], " ", "hello", 5000)).toBeNull();
  });
});

describe("cancelChanges (taking a reply back)", () => {
  it("un-queues a reply to something that arrived, keeping the item and the AI's draft", () => {
    const item = text("m", { draft: "ok", reply: "ok", replyState: "queued" });
    expect(cancelChanges(item)).toEqual([{ collection: "inbox", id: "m", set: { reply: null, replyState: null, replyError: null } }]);
  });

  it("puts a text the AI drafted back to a draft", () => {
    const item = text("d", { direction: "out", draft: "On my way", reply: "On my way", replyState: "queued" });
    expect(cancelChanges(item)[0]!.set).toMatchObject({ replyState: null });
  });

  it("removes a text that was only ever this message", () => {
    const item = text("d", { direction: "out", reply: "hello", replyState: "queued" });
    expect(cancelChanges(item)).toEqual([{ collection: "inbox", id: "d", delete: true }]);
  });
});

describe("finishChanges (done, and undo)", () => {
  it("finishes what is open and can bring exactly those back", () => {
    const { finish, undo } = finishChanges([inbox("a"), inbox("b", { doneAt: 7 }), inbox("c")], 5000);
    expect(finish).toEqual([
      { collection: "inbox", id: "a", set: { doneAt: 5000 } },
      { collection: "inbox", id: "c", set: { doneAt: 5000 } },
    ]);
    expect(undo).toEqual([
      { collection: "inbox", id: "a", set: { doneAt: null } },
      { collection: "inbox", id: "c", set: { doneAt: null } },
    ]);
  });
});

it("queues image-only texts, clears attachments on cancel and never sends them as a notification reply", () => {
  const image = "b71a4846-9f85-4db1-80b1-3d530b794f69";
  const made = setOf(textChanges([], "+12025550123", "", 1, "pic", image), "pic")!;
  expect(made).toMatchObject({ reply: "", replyImage: image, replyState: "queued" });
  const item = text("received", { replyImage: image, reply: "Hi", replyState: "queued" });
  expect(cancelChanges(item)[0]!.set).toMatchObject({ replyImage: null });
  expect(replyChanges([], inbox("notification"), "Hi", 1, image)).toBeNull();
  expect(setOf(replyChanges([], item, "Just words", 1), item.id)).toMatchObject({ replyImage: null });
});

it("binds new RCS messages, drafts and approved replies to the chosen Pixel", () => {
  const route = { rcs: "ca47859f-bd94-4169-bad2-029f31814c23", deviceId: "pixel" };
  const expected = { reply: "Hi", replyState: "queued", deviceId: "pixel", replyRcs: route.rcs };
  expect(setOf(textChanges([], "+15550001", "Hi", 10, "new", undefined, route), "new")).toMatchObject(expected);
  for (const target of [text("t"), text("t", { direction: "out", draft: "Hello", deviceId: null })]) {
    expect(setOf(textChanges([target], "+15550001", "Hi", 10, "new", undefined, route), "t")).toMatchObject(expected);
  }
  expect(setOf(cancelChanges(text("t", { replyRcs: route.rcs })), "t")).toMatchObject({ replyRcs: null });
});

it("does not retry an unconfirmed send or silently change its transport", () => {
  const route = { rcs: "ca47859f-bd94-4169-bad2-029f31814c23", deviceId: "pixel" };
  const item = text("t", { replyState: "failed", replyRcs: route.rcs, replyError: "RCS unconfirmed. Check Google Messages." });
  expect(replyChanges([item], item, "Hi", 10, undefined, route)).toBeNull();
  expect(replyChanges([item], { ...item, replyError: "Unavailable" }, "Hi", 10)).toBeNull();
  expect(setOf(textChanges([item], "+15550001", "Another", 10, "new", undefined, route), "new")).toMatchObject({ replyRcs: route.rcs });
});
