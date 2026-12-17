import { describe, expect, it } from "vitest";
import { applyOp, InboxSchema, type Change, type Inbox, type Origin } from "@josh-os/core";
import { staleInbox } from "./inboxUpkeep";
import { wantedCommands } from "./phoneCommands";
import { eventChanges } from "./phoneEvents";

const DEVICE = "pixel";
const ORIGIN: Origin = { author: null, agent: null, host: "Pixel", via: "phone", identityId: "device-pixel" };

/** Applies writes the way storage would, so a test can feed the result back in. */
function apply(inbox: Inbox[], changes: Change[]): Inbox[] {
  const byId = new Map(inbox.map((item) => [item.id, item as Record<string, unknown>]));
  for (const change of changes) {
    const result = applyOp("inbox", byId.get(change.id) ?? null, { id: change.id, set: change.set, delete: change.delete });
    if (!result.ok) throw new Error(result.reason);
    if (result.deleted) byId.delete(change.id);
    else byId.set(change.id, result.fields);
  }
  return [...byId.values()].map((fields) => InboxSchema.parse(fields));
}

function report(inbox: Inbox[], events: unknown[], now = 1000) {
  const outcome = eventChanges(inbox, DEVICE, events, now, ORIGIN);
  return { ...outcome, inbox: apply(inbox, outcome.changes) };
}

const note = (more: Record<string, unknown> = {}) => ({
  kind: "notification",
  key: "0|com.chat|1|sam|10",
  app: "com.chat",
  appName: "Chat",
  sender: "Sam",
  thread: "sam",
  title: "Sam",
  text: "Lunch?",
  at: 500,
  canReply: true,
  ...more,
});
const sms = (more: Record<string, unknown> = {}) => ({
  kind: "text",
  key: "sms:1",
  sender: "Ana",
  thread: "+15550002",
  text: "Call me",
  at: 500,
  ...more,
});

describe("notifications", () => {
  it("makes an open, unjudged item stamped with the phone", () => {
    const { inbox, accepted } = report([], [note()]);
    expect(accepted).toBe(1);
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({
      kind: "notification",
      direction: "in",
      app: "com.chat",
      sender: "Sam",
      text: "Lunch?",
      at: 500,
      deviceId: DEVICE,
      phoneKey: "0|com.chat|1|sam|10",
      canReply: true,
      level: null,
      doneAt: null,
      origin: ORIGIN,
      createdAt: 1000,
    });
  });

  it("is the same the second time the phone sends it", () => {
    const first = report([], [note()]);
    const again = report(first.inbox, [note()]);
    expect(again.changes).toEqual([]);
    expect(again.inbox).toHaveLength(1);
  });

  it("updates the open item when the same key posts again, and asks the AI to look again", () => {
    let { inbox } = report([], [note()]);
    inbox = apply(inbox, [{ collection: "inbox", id: inbox[0]!.id, set: { level: "low", summary: "Lunch invite", draft: "Sure" } }]);
    const next = report(inbox, [note({ text: "Lunch? It's urgent", at: 600 })]);
    expect(next.inbox).toHaveLength(1);
    expect(next.inbox[0]).toMatchObject({ text: "Lunch? It's urgent", at: 600, level: null, summary: null, draft: null });
  });

  it("keeps the AI's read when an update says nothing new", () => {
    let { inbox } = report([], [note()]);
    inbox = apply(inbox, [{ collection: "inbox", id: inbox[0]!.id, set: { level: "low", summary: "Lunch invite" } }]);
    const next = report(inbox, [note({ at: 700 })]);
    expect(next.inbox[0]).toMatchObject({ at: 700, level: "low", summary: "Lunch invite" });
  });

  it("marks it done when the phone says it left the shade", () => {
    const { inbox } = report([], [note()]);
    const gone = report(inbox, [note({ removed: true })], 2000);
    expect(gone.inbox[0]!.doneAt).toBe(2000);
    expect(gone.removed).toEqual([inbox[0]!.id]);
    // Removing something unknown is nothing.
    expect(report([], [note({ removed: true })]).changes).toEqual([]);
  });

  it("starts a new item when the key posts again after the old one was dealt with", () => {
    const { inbox } = report([], [note()]);
    const done = report(inbox, [note({ removed: true })], 2000).inbox;
    const next = report(done, [note({ text: "Dinner then?", at: 3000 })], 3001);
    expect(next.inbox).toHaveLength(2);
    expect(next.inbox.filter((i) => i.doneAt === null).map((i) => i.text)).toEqual(["Dinner then?"]);
    // ...but the old posting sent again is not news.
    expect(report(done, [note()], 3001).changes).toEqual([]);
  });

  it("does not treat an app echoing your own reply as something new", () => {
    let { inbox } = report([], [note()]);
    inbox = apply(inbox, [
      { collection: "inbox", id: inbox[0]!.id, set: { reply: "On my way", replyState: "sent", doneAt: 5000 } },
    ]);
    expect(report(inbox, [note({ text: "On my way", at: 5001 })], 5010).changes).toEqual([]);
    // A real answer a moment later is news.
    expect(report(inbox, [note({ text: "Great", at: 5002 })], 5010).inbox).toHaveLength(2);
  });

  it("handles two events about the same thing in one batch", () => {
    const { inbox } = report([], [note(), note({ text: "Lunch? Hello?", at: 510 }), note({ removed: true })], 900);
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ text: "Lunch? Hello?", doneAt: 900 });
  });

  it("leaves another phone's items alone", () => {
    const other = InboxSchema.parse({ id: "x", at: 1, createdAt: 1, deviceId: "tablet", phoneKey: "0|com.chat|1|sam|10" });
    const { inbox } = report([other], [note({ removed: true }), note()]);
    expect(inbox.find((i) => i.id === "x")!.doneAt).toBeNull();
    expect(inbox).toHaveLength(2);
  });

  it("skips what it cannot read and says which, without losing the rest", () => {
    const { inbox, accepted, rejected } = report([], [{ kind: "nope" }, note(), { kind: "text", key: "", at: 1 }, "junk"]);
    expect(inbox).toHaveLength(1);
    expect(accepted).toBe(1);
    expect(rejected.map((r) => r.index)).toEqual([0, 2, 3]);
  });

  it("cuts absurdly long text instead of refusing it", () => {
    const { inbox } = report([], [note({ text: "x".repeat(20_000), title: "t".repeat(2000) })]);
    expect(inbox[0]!.text).toHaveLength(8000);
    expect(inbox[0]!.title).toHaveLength(500);
  });
});

describe("texts", () => {
  it("makes one item per message, in the sms app, never twice", () => {
    const first = report([], [sms(), sms({ key: "sms:2", text: "Now please", at: 510 })]);
    expect(first.inbox.map((i) => [i.kind, i.app, i.thread, i.text])).toEqual([
      ["text", "sms", "+15550002", "Call me"],
      ["text", "sms", "+15550002", "Now please"],
    ]);
    expect(report(first.inbox, [sms(), sms({ key: "sms:2", text: "Now please", at: 510 })]).changes).toEqual([]);
  });

  it("takes old texts as history: readable, never waiting", () => {
    const { inbox } = report([], [sms({ history: true }), sms({ key: "sms:9", direction: "out", history: true, text: "ok" })]);
    expect(inbox.every((i) => i.doneAt !== null)).toBe(true);
    expect(inbox.every((i) => i.level === null)).toBe(true);
  });

  it("takes your own text from the phone as the answer to what came before", () => {
    const { inbox } = report([], [sms(), sms({ key: "sms:other", thread: "+15559999", text: "Unrelated" })]);
    const next = report(inbox, [sms({ key: "sms:3", direction: "out", text: "Calling now", at: 600 })], 2000);
    const byText = Object.fromEntries(next.inbox.map((i) => [i.text, i]));
    expect(byText["Call me"]!.doneAt).toBe(2000);
    expect(byText["Unrelated"]!.doneAt).toBeNull();
    expect(byText["Calling now"]).toMatchObject({ direction: "out", doneAt: 2000 });
  });

  it("does not double a reply sent from here when the phone reports its own copy", () => {
    let { inbox } = report([], [sms()]);
    inbox = apply(inbox, [
      { collection: "inbox", id: inbox[0]!.id, set: { reply: "Calling now", replyState: "sent", doneAt: 9000 } },
    ]);
    const copy = sms({ key: "sms:4", direction: "out", text: "Calling now", at: 9500 });
    const saved = report(inbox, [copy], 9600).inbox;
    expect(saved).toHaveLength(1);
    expect(report(saved, [copy]).changes).toEqual([]);
    for (const row of [{ ...copy, key: "sms:5" }, { ...copy, key: "mms:5" }, { ...copy, key: "sms:6", external: true }]) {
      expect(report(saved, [row]).inbox).toHaveLength(2);
    }
    expect(report(inbox, [{ ...copy, external: true }]).inbox).toHaveLength(2);
    expect(report(inbox, [{ ...copy, key: "mms:8" }]).inbox).toHaveLength(2);
    // Different words are a different message.
    expect(report(inbox, [sms({ key: "sms:5", direction: "out", text: "Actually no", at: 9500 })], 9600).inbox).toHaveLength(2);
  });

  it("recognises the sent copy of a text an AI drafted for a new number", () => {
    const draft = InboxSchema.parse({
      id: "d",
      kind: "text",
      direction: "out",
      app: "sms",
      thread: "+15550002",
      at: 1,
      createdAt: 1,
      draft: "Hi",
      reply: "Hi there",
      replyState: "sent",
      doneAt: 9000,
    });
    expect(report([draft], [sms({ key: "sms:6", direction: "out", text: "Hi there", at: 9100 })], 9200).inbox).toHaveLength(1);
  });
});

describe("what the phone is asked to do", () => {
  const base = { at: 1, createdAt: 1, deviceId: DEVICE, phoneKey: "k1" };
  const made = (more: Record<string, unknown>): Inbox => InboxSchema.parse({ id: "a", ...base, ...more });
  const types = (inbox: Inbox[], device = DEVICE, now = 1000) => wantedCommands(inbox, device, now).map((c) => c.type);

  it("asks for nothing while nothing is decided", () => {
    expect(types([made({}), made({ id: "b", level: "normal", draft: "Sure" })])).toEqual([]);
  });

  it("sends an approved reply through the notification, or as a text", () => {
    expect(wantedCommands([made({ reply: "Yes", replyState: "queued", thread: "sam" })], DEVICE, 1000)).toEqual([
      { type: "reply", inboxId: "a", phoneKey: "k1", thread: "sam", to: null, title: null, text: "Yes" },
    ]);
    expect(
      wantedCommands([made({ kind: "text", thread: "+1555", reply: "Yes", replyState: "queued" })], DEVICE, 1000),
    ).toEqual([{ type: "sendText", inboxId: "a", phoneKey: "k1", thread: "+1555", to: "+1555", title: null, text: "Yes" }]);
    // Sent, failed, or empty: nothing to do.
    expect(types([made({ reply: "Yes", replyState: "sent" }), made({ id: "b", reply: "", replyState: "queued" })])).toEqual([]);
  });

  it("buzzes once for something urgent that is still open", () => {
    const urgent = made({ level: "urgent", appName: "Chat", sender: "Sam", text: "Call me", summary: "Sam needs a call" });
    expect(wantedCommands([urgent], DEVICE, 1000)).toEqual([
      { type: "alert", inboxId: "a", phoneKey: "k1", thread: null, to: null, title: "Chat · Sam", text: "Sam needs a call" },
    ]);
    expect(types([{ ...urgent, alertedAt: 900 }])).toEqual([]);
    expect(types([{ ...urgent, doneAt: 900 }])).toEqual(["dismiss"]);
    expect(types([made({ level: "normal" }), made({ id: "b", level: "low" })])).toEqual([]);
  });

  it("dismisses the notification of something finished elsewhere, for a day", () => {
    const done = made({ doneAt: 500 });
    expect(types([done])).toEqual(["dismiss"]);
    expect(types([done], DEVICE, 500 + 25 * 60 * 60_000)).toEqual([]);
    expect(types([made({ kind: "text", doneAt: 500 })])).toEqual([]);
  });

  it("gives an AI's own item to whichever phone asks, and another phone's to nobody else", () => {
    const fromAi = InboxSchema.parse({ id: "ai", kind: "ai", at: 1, createdAt: 1, level: "urgent", title: "Server down" });
    expect(wantedCommands([fromAi], "any-phone", 1000)).toEqual([
      { type: "alert", inboxId: "ai", phoneKey: null, thread: null, to: null, title: "Server down", text: "Server down" },
    ]);
    expect(types([made({ level: "urgent" })], "tablet")).toEqual([]);
  });
});

describe("upkeep", () => {
  it("clears notifications and AI items done over a month ago, and keeps texts and anything open", () => {
    const now = 100 * 24 * 60 * 60_000;
    const old = now - 31 * 24 * 60 * 60_000;
    const recent = now - 60_000;
    const items = [
      InboxSchema.parse({ id: "old-note", at: 1, createdAt: 1, doneAt: old }),
      InboxSchema.parse({ id: "old-ai", kind: "ai", at: 1, createdAt: 1, doneAt: old }),
      InboxSchema.parse({ id: "old-text", kind: "text", at: 1, createdAt: 1, doneAt: old }),
      InboxSchema.parse({ id: "recent", at: 1, createdAt: 1, doneAt: recent }),
      InboxSchema.parse({ id: "open", at: 1, createdAt: 1 }),
    ];
    expect(staleInbox(items, now)).toEqual([
      { collection: "inbox", id: "old-note", delete: true },
      { collection: "inbox", id: "old-ai", delete: true },
    ]);
  });
});

it("upgrades legacy MMS parts in place without touching a different thread or losing local corrections", () => {
  const row = sms({ key: "mms:90", text: "[Picture]", history: true });
  const legacy = report([], [row]).inbox;
  const full = { ...row, text: "[Picture]\n[GIF]", mediaOffsets: [10] };
  const updated = report(legacy, [full]).inbox;
  expect(updated).toHaveLength(1);
  expect(updated[0]).toMatchObject({ id: legacy[0]!.id, text: full.text, mediaOffsets: [10] });
  for (const change of [row, full, { ...full, thread: "+15559999", text: "wrong" }, { ...full, at: 1, text: "wrong" }]) {
    expect(report(updated, [change]).changes).toEqual([]);
  }
});

it("reconciles a legacy row once and keeps distinct Google IDs, even for identical words", () => {
  const prev = report([], [sms({ key: "mms:1" })]).inbox;
  const google = sms({ key: "gm:12:90", transport: "RCS", history: true, mediaOffsets: [] });
  const next = report(prev, [google, google, { ...google, key: "gm:12:91" }]).inbox;
  expect(next).toHaveLength(2);
  expect(next[0]).toMatchObject({ id: prev[0]!.id, doneAt: null, phoneKey: "gm:12:90", transport: "RCS" });
  expect(next[1]!.doneAt).not.toBeNull();
  expect(report(next, [google, sms({ key: "mms:1", history: true })]).changes).toEqual([]);
  const restored = report(next, [sms({ key: "mms:2", history: true })]).inbox;
  expect(restored).toHaveLength(2);
  expect(restored[1]!.legacyPhoneKey).toBe("mms:2");
});
