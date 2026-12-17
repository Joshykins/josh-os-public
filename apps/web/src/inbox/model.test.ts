import { describe, expect, it } from "vitest";
import { InboxSchema, type Inbox } from "@josh-os/core";
import {
  answerItemOf,
  bodyOf,
  canAnswer,
  conversationOf,
  holdsItem,
  inboxParts,
  inboxRows,
  knownThread,
  lineOf,
  looksLikeNumber,
  readInboxRoute,
  replyStatusOf,
  sourceOf,
  startingWords,
  tidyNumber,
  waitingCount,
  whenOf,
  whoOf,
} from "./model";

function inbox(id: string, extra: Partial<Inbox> = {}): Inbox {
  return InboxSchema.parse({ id, at: 1000, createdAt: 1000, ...extra });
}

const text = (id: string, extra: Partial<Inbox> = {}): Inbox =>
  inbox(id, { kind: "text", app: "sms", thread: "+15550001", sender: "Mom", canReply: true, ...extra });

const ids = (rows: { item: Inbox }[]): string[] => rows.map((row) => row.item.id);

describe("readInboxRoute", () => {
  it("reads the list, an opened item, the texts and one conversation", () => {
    expect(readInboxRoute([])).toEqual({ itemId: null, texts: false, thread: null });
    expect(readInboxRoute(["abc"])).toEqual({ itemId: "abc", texts: false, thread: null });
    expect(readInboxRoute(["texts"])).toEqual({ itemId: null, texts: true, thread: null });
    expect(readInboxRoute(["texts", "+15550001"])).toEqual({ itemId: null, texts: true, thread: "+15550001" });
    expect(readInboxRoute(["texts", ""])).toEqual({ itemId: null, texts: true, thread: null });
  });
});

describe("inboxRows", () => {
  it("shows what is open: urgent first, then the rest, low last, newest first inside each", () => {
    const rows = inboxRows([
      inbox("old", { at: 10 }),
      inbox("low", { at: 90, level: "low" }),
      inbox("new", { at: 50 }),
      inbox("urgent", { at: 5, level: "urgent" }),
      inbox("normal", { at: 30, level: "normal" }),
      inbox("done", { at: 99, doneAt: 100 }),
    ]);
    expect(ids(rows)).toEqual(["urgent", "new", "normal", "old", "low"]);
  });

  it("shows something the AI has not looked at yet as it is, among the normal things", () => {
    const rows = inboxRows([inbox("seen", { at: 10, level: "normal" }), inbox("fresh", { at: 20 })]);
    expect(ids(rows)).toEqual(["fresh", "seen"]);
    expect(rows[0]!.level).toBeNull();
  });

  it("folds the waiting texts of one person into one row, led by the newest", () => {
    const rows = inboxRows([
      text("m1", { at: 10, text: "hi" }),
      text("m2", { at: 30, text: "you there?" }),
      text("other", { at: 20, thread: "+15559999", sender: "Sam" }),
      text("m0", { at: 5, doneAt: 6 }),
    ]);
    expect(ids(rows)).toEqual(["m2", "other"]);
    expect(rows[0]!.others.map((item) => item.id)).toEqual(["m1"]);
  });

  it("gives a conversation the most pressing level of anything in it", () => {
    const rows = inboxRows([
      text("m1", { at: 10, level: "urgent" }),
      text("m2", { at: 30, level: "low" }),
      inbox("plain", { at: 99, level: "normal" }),
    ]);
    expect(ids(rows)).toEqual(["m2", "plain"]);
    expect(rows[0]!.level).toBe("urgent");
  });

  it("keeps a text the AI drafted for you to send as a row of its own", () => {
    const rows = inboxRows([text("in", { at: 10 }), text("out", { at: 20, direction: "out", draft: "On my way" })]);
    expect(ids(rows)).toEqual(["out", "in"]);
    expect(rows.every((row) => row.others.length === 0)).toBe(true);
  });

  it("does not fold notifications together, even from one chat", () => {
    const chat = { kind: "notification" as const, app: "com.chat", thread: "room" };
    expect(inboxRows([inbox("a", chat), inbox("b", chat)])).toHaveLength(2);
  });

  it("keeps a finished item on screen when asked to, so a reply can say it was sent", () => {
    const items = [text("sent", { doneAt: 2000, reply: "ok", replyState: "sent" }), inbox("open")];
    expect(ids(inboxRows(items))).toEqual(["open"]);
    expect(ids(inboxRows(items, new Set(["sent"]))).sort()).toEqual(["open", "sent"]);
  });
});

describe("inboxParts and waitingCount", () => {
  const items = [inbox("a", { level: "urgent" }), inbox("b"), inbox("c", { level: "low" }), inbox("d", { level: "low" }), inbox("e", { doneAt: 1 })];

  it("sets what the AI called low apart", () => {
    const { main, low } = inboxParts(inboxRows(items));
    expect(ids(main)).toEqual(["a", "b"]);
    expect(ids(low).sort()).toEqual(["c", "d"]);
  });

  it("counts rows that want you, not low ones, and a conversation once", () => {
    expect(waitingCount(items)).toBe(2);
    expect(waitingCount([text("m1"), text("m2"), text("m3")])).toBe(1);
    expect(waitingCount([])).toBe(0);
  });
});

describe("holdsItem and answerItemOf", () => {
  it("finds a row by any message in it", () => {
    const [row] = inboxRows([text("m1", { at: 1 }), text("m2", { at: 2 })]);
    expect(holdsItem(row!, "m1")).toBe(true);
    expect(holdsItem(row!, "m2")).toBe(true);
    expect(holdsItem(row!, "zz")).toBe(false);
    expect(holdsItem(row!, null)).toBe(false);
  });

  it("answers on the message that already carries a reply, then the drafted one, then the newest", () => {
    const plain = inboxRows([text("m1", { at: 1 }), text("m2", { at: 2 })])[0]!;
    expect(answerItemOf(plain).id).toBe("m2");
    const drafted = inboxRows([text("m1", { at: 1, draft: "ok!" }), text("m2", { at: 2 })])[0]!;
    expect(answerItemOf(drafted).id).toBe("m1");
    const failed = inboxRows([text("m1", { at: 1, reply: "ok", replyState: "failed" }), text("m2", { at: 2, draft: "x" })])[0]!;
    expect(answerItemOf(failed).id).toBe("m1");
  });
});

describe("how an item reads", () => {
  it.each([
    ["com.google.android.gm", "Gmail", "mail"],
    ["com.microsoft.office.outlook", "Outlook", "mail"],
    ["com.facebook.katana", "Facebook", "facebook"],
    ["com.facebook.orca", "Messenger", "messenger"],
    ["com.whatsapp", "WhatsApp", "whatsapp"],
    ["com.google.android.apps.messaging", "Google Messages", "chat"],
  ])("recognizes %s even without a display name", (app, label, glyph) => {
    expect(sourceOf(inbox("n", { app }))).toEqual({ label, glyph });
    expect(sourceOf(inbox("n", { appName: label }))).toEqual({ label, glyph });
  });

  it("uses the app's own name and falls back without guessing from the message", () => {
    expect(sourceOf(inbox("n", { appName: " Fast Mail " }))).toEqual({ label: "Fast Mail", glyph: "mail" });
    expect(sourceOf(inbox("n", { appName: "Parcel", title: "Facebook", text: "Check Gmail" }))).toEqual({ label: "Parcel", glyph: "app" });
    expect(sourceOf(inbox("n", { app: "com.parcel", appName: " " })).label).toBe("Parcel");
    expect(sourceOf(inbox("n")).label).toBe("Phone");
  });

  it("identifies SMS and AI items independently of notification app names", () => {
    expect(sourceOf(text("t", { appName: "Messages" }))).toEqual({ label: "SMS", glyph: "text" });
    const origin = { author: null, agent: "Fable", host: null, via: "mcp", identityId: "i" };
    expect(sourceOf(inbox("a", { kind: "ai", origin }))).toEqual({ label: "Fable", glyph: "ai" });
    expect(sourceOf(inbox("a", { kind: "ai" })).label).toBe("AI");
  });

  it("names who it is from, or who it is going to", () => {
    expect(whoOf(text("t"))).toBe("Mom");
    expect(whoOf(text("t", { sender: null }))).toBe("+15550001");
    expect(whoOf(text("t", { direction: "out" }))).toBe("To Mom");
    expect(whoOf(inbox("n", { kind: "notification", sender: "Sam", title: "Climbing" }))).toBe("Sam");
    expect(whoOf(inbox("n", { kind: "notification", title: "Out for delivery", appName: "Parcel" }))).toBe("Out for delivery");
    expect(whoOf(inbox("n", { kind: "notification", appName: "Parcel" }))).toBe("Parcel");
    expect(whoOf(inbox("a", { kind: "ai", title: "Deploy failed" }))).toBe("Deploy failed");
  });

  it("uses the AI's summary for the line when there is one, otherwise its own words on one line", () => {
    expect(lineOf(text("t", { text: "can you\ncall me?", summary: "Mom wants a call" }))).toBe("Mom wants a call");
    expect(lineOf(text("t", { text: "can you\n  call me?" }))).toBe("can you call me?");
    expect(lineOf(inbox("n", { kind: "notification", sender: "Sam", title: "Climbing", text: "6pm?" }))).toBe("Climbing — 6pm?");
    expect(lineOf(inbox("n", { kind: "notification", title: "Out for delivery", text: "By 8pm" }))).toBe("By 8pm");
    expect(lineOf(text("t", { direction: "out", draft: "On my way" }))).toBe("On my way");
  });

  it("gives the whole thing to read, without repeating what the row already says", () => {
    expect(bodyOf(inbox("n", { kind: "notification", sender: "Sam", title: "Climbing", text: "6pm?" }))).toBe("Climbing\n6pm?");
    expect(bodyOf(inbox("n", { kind: "notification", sender: "Sam", title: "Sam", text: "6pm?" }))).toBe("6pm?");
    expect(bodyOf(inbox("a", { kind: "ai", title: "Deploy failed", text: "Build 12 broke." }))).toBe("Build 12 broke.");
    expect(bodyOf(text("t", { direction: "out", draft: "x" }))).toBe("");
  });
});

describe("replies", () => {
  it("says where a reply stands", () => {
    expect(replyStatusOf(text("t"))).toBe("none");
    expect(replyStatusOf(text("t", { draft: "ok" }))).toBe("draft");
    expect(replyStatusOf(text("t", { draft: "ok", reply: "ok", replyState: "queued" }))).toBe("sending");
    expect(replyStatusOf(text("t", { reply: "ok", replyState: "sent", doneAt: 5 }))).toBe("sent");
    expect(replyStatusOf(text("t", { reply: "ok", replyState: "failed" }))).toBe("failed");
  });

  it("knows what can be answered: any text, a notification the phone can reply to, never an AI note", () => {
    expect(canAnswer(text("t", { canReply: false }))).toBe(true);
    expect(canAnswer(text("t", { thread: null }))).toBe(false);
    expect(canAnswer(inbox("n", { kind: "notification", canReply: true, phoneKey: "k" }))).toBe(true);
    expect(canAnswer(inbox("n", { kind: "notification", canReply: false, phoneKey: "k" }))).toBe(false);
    expect(canAnswer(inbox("n", { kind: "notification", canReply: true }))).toBe(false);
    expect(canAnswer(inbox("a", { kind: "ai", canReply: true }))).toBe(false);
  });

  it("starts the box with the AI's draft, or with the reply that did not go out", () => {
    expect(startingWords(text("t"))).toBe("");
    expect(startingWords(text("t", { draft: "ok" }))).toBe("ok");
    expect(startingWords(text("t", { draft: "ok", reply: "ok then", replyState: "failed" }))).toBe("ok then");
    expect(startingWords(text("t", { draft: "ok", reply: "ok", replyState: "queued" }))).toBe("");
  });

  it("shows the last lines of a text's conversation, history included, oldest first", () => {
    const items = [
      text("h1", { at: 1, text: "one", doneAt: 1 }),
      text("h2", { at: 2, text: "two", direction: "out", doneAt: 2 }),
      text("m", { at: 3, text: "three" }),
      text("x", { at: 4, text: "elsewhere", thread: "+1999" }),
    ];
    expect(conversationOf(items, items[2]!).map((line) => line.text)).toEqual(["one", "two", "three"]);
    expect(conversationOf(items, items[2]!, 2).map((line) => line.text)).toEqual(["two", "three"]);
    expect(conversationOf(items, inbox("n"))).toEqual([]);
  });
});

describe("whenOf", () => {
  const now = new Date(2026, 2, 14, 12, 0, 0).getTime();
  it("keeps recent times short", () => {
    expect(whenOf(now - 20_000, now)).toBe("now");
    expect(whenOf(now - 5 * 60_000, now)).toBe("5m");
    expect(whenOf(now - 3 * 3_600_000, now)).toBe("3h");
  });
  it("names the day for older ones", () => {
    expect(whenOf(now - 2 * 86_400_000, now)).toBe(new Date(now - 2 * 86_400_000).toLocaleDateString(undefined, { weekday: "short" }));
    expect(whenOf(now - 30 * 86_400_000, now)).toBe(
      new Date(now - 30 * 86_400_000).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
    );
  });
});

describe("starting a text", () => {
  const threads = [
    { thread: "+15550001", sender: "Mom" },
    { thread: "5550199", sender: null },
  ];

  it("finds the conversation a name or a number already has", () => {
    expect(knownThread(threads, "mom")).toBe("+15550001");
    expect(knownThread(threads, "(555) 000-1")).toBe("+15550001");
    expect(knownThread(threads, "000-1")).toBeNull();
    expect(knownThread(threads, "1 555 0001")).toBe("+15550001");
    expect(knownThread(threads, "+1 555 0199")).toBe("5550199");
    expect(knownThread(threads, "555 0199")).toBe("5550199");
    expect(knownThread(threads, "Bob")).toBeNull();
    expect(knownThread(threads, "")).toBeNull();
  });

  it("tells a number from other words, and tidies one", () => {
    expect(looksLikeNumber("+1 (555) 000-1234")).toBe(true);
    expect(looksLikeNumber("911")).toBe(true);
    expect(looksLikeNumber("Bob")).toBe(false);
    expect(looksLikeNumber("12")).toBe(false);
    expect(tidyNumber(" +1 (555) 000-1234 ")).toBe("+15550001234");
    expect(tidyNumber("555 0199")).toBe("5550199");
  });
});
