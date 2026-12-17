import { readFileSync } from "node:fs";
import { createHash, webcrypto } from "node:crypto";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import { InboxSchema, threadMessages, type Inbox } from "@josh-os/core";
import { webMessages } from "@josh-os/core";
const { contactsByHash, digest, extensionId, prepare, reconcile } = webMessages;
type Snapshot = webMessages.Snapshot;

const extension = (file: string) => readFileSync(new URL("../../../messages-chrome/" + file, import.meta.url), "utf8");
const epoch = new Date(2026, 11, 10, 13).getTime();
const at = (minutes: number) => epoch + minutes * 60000;
const number = "2025550100";
const thread = "+1" + number;
const chat = "789";
const salt = "test-salt";

function sms(id: string, minutes: number, text: string, out = false): Inbox {
  return InboxSchema.parse({ id, at: at(minutes), createdAt: at(minutes), text, thread, app: "sms", kind: "text",
    deviceId: "fixture", direction: out ? "out" : "in", phoneKey: "mms:" + id, mediaOffsets: text === "[Picture]" ? [0] : [] });
}
function bubble(id: number, minutes: number, text: string, out = false, reactions = "") {
  const label = (out ? "Sent" : "Received") + " on December 10, 2026 at 1:" + String(minutes).padStart(2, "0") +
    " PM. " + (out ? "Read. " : "") + "End-to-end encrypted. " + reactions;
  const body = text === "[Picture]" ? '<mws-image-message-part></mws-image-message-part>' :
    '<div data-e2e-text-message-content><span class="text-msg">' + text + '</span></div>';
  const badges = '<span data-e2e-reaction></span>'.repeat(reactions.split(" reacted with ").length - 1);
  return `<mws-message-wrapper msg-id="${id}" is-outgoing="${out}" is-last="true"><div data-e2e-message-rcs="true">
    <mws-message-part-content aria-label="${text} ${label}">${body}</mws-message-part-content>
    <mw-message-reactions-display>${badges}</mw-message-reactions-display></div></mws-message-wrapper>`;
}

async function fixture(html: string, items: Inbox[]) {
  const dom = new JSDOM('<div data-e2e-conversation-header><b class="title-name">Casey</b></div>' + html,
    { url: "https://messages.google.com/web/conversations/" + chat });
  const document = dom.window.document;
  const click = vi.fn();
  document.addEventListener("click", click);
  type Handler = (r: unknown, sender: unknown, reply: (s: Snapshot) => void) => boolean;
  let handler!: Handler;
  const chrome = { runtime: { id: extensionId, onMessage: { addListener: (fn: Handler) => { handler = fn; } } } };
  new Function("chrome", "document", "location", "crypto", extension("reader.js"))(chrome, document, dom.window.location, webcrypto);
  const page = (await prepare(items, number, salt))!;
  const request = { op: "read", chat, salt, name: await digest(salt + "Casey"), keys: page.keys };
  const answer = await new Promise<Snapshot>(resolve => handler(request, { id: extensionId }, resolve));
  expect(click).not.toHaveBeenCalled();
  dom.window.close();
  return { answer, page, result: answer.rows && reconcile(page, chat, answer, at(50)) };
}
const first = sms("1", 0, "Let's meet outside");
const last = sms("2", 8, "See you soon!", true);
const visible = (items: Inbox[]) => threadMessages(items, "sms\0" + thread);

describe("paired Chrome companion", () => {
  it("pins its ID and exposes no account or browsing-history permissions", () => {
    const manifest = JSON.parse(extension("manifest.json"));
    const id = createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex").slice(0, 32)
      .replace(/./g, n => String.fromCharCode(97 + parseInt(n, 16)));
    expect(id).toBe(extensionId);
    expect(manifest.host_permissions).toEqual(["https://messages.google.com/*"]);
    expect(manifest.permissions).toBeUndefined();
    expect(manifest.externally_connectable.matches).toEqual(["https://josh.example/*"]);
  });

  it("reads both directions, nonadjacent hearts and media while preserving a separate heart and receipts", async () => {
    const items = [first, sms("3", 1, "[Picture]"), sms("4", 2, "❤️", true), sms("5", 3, "❤️", true),
      sms("6", 6, "❤️", true), last];
    const html = bubble(11, 0, first.text, false, "You reacted with love.") +
      bubble(12, 1, "[Picture]", false, "You reacted with love.") +
      bubble(13, 2, "❤️", true) + bubble(14, 8, last.text, true, "Casey reacted with laugh.");
    const { answer, result } = await fixture(html, items);
    expect(answer).toMatchObject({ state: "ready", complete: true });
    expect(result?.matched).toBe(4);
    const apply = (source: Inbox[], changes: NonNullable<typeof result>["changes"]) =>
      source.map(item => InboxSchema.parse({ ...item, ...changes.find(c => c.id === item.id)?.set }));
    const synced = apply(items, result!.changes);
    const lines = visible(synced);
    expect(lines.map(l => l.inboxId)).toEqual(["1", "3", "4", "2"]);
    expect(lines.map(l => l.reactions?.map(r => [r.direction, r.emoji]))).toEqual([
      [["out", "❤️"]], [["out", "❤️"]], [], [["in", "😂"]],
    ]);
    expect(lines[3]!.web).toMatchObject({ rcs: true, status: "Read" });
    expect((await fixture(html, synced)).result?.changes).toEqual([]);
    const restored = synced.map(item => item.id === "5" ? { ...item, webCopy: false } : item);
    expect(visible(restored).map(l => l.inboxId)).toEqual(["1", "3", "4", "5", "2"]);
    expect((await fixture(html, restored)).result?.changes).toEqual([]);
    const change = await fixture(html.replace("You reacted with love.", "You reacted with like.")
      .replace("Casey reacted with laugh.", "").replace(/<span data-e2e-reaction><\/span>(?=<\/mw-message-reactions-display><\/div><\/mws-message-wrapper>$)/, ""), synced);
    const updated = visible(apply(synced, change.result!.changes));
    expect(updated[0]!.reactions?.[0]?.emoji).toBe("👍");
    expect(updated.at(-1)!.reactions).toEqual([]);
    expect(JSON.stringify(answer)).not.toContain("Casey");
    expect(JSON.stringify(answer)).not.toContain(first.text);
    expect(JSON.stringify(result!.changes)).not.toMatch(/replyState|queued|doneAt|sendText/);
  });

  it("does not disclose unmatched texts or codes or suppress emoji on a partial page", async () => {
    const items = [first, sms("3", 3, "❤️", true), last];
    const { answer, result } = await fixture(bubble(11, 0, first.text, false, "You reacted with love.") +
      bubble(30, 1, "Verification code 774411") + bubble(14, 8, last.text, true), items);
    expect(answer.complete).toBe(false);
    expect(JSON.stringify(answer)).not.toMatch(/774411|Verification/);
    expect(result?.changes.some(c => c.id === "3")).toBe(false);
  });

  it("rejects shared titles, ambiguous timestamps, other phones, group chats and stale IDs", async () => {
    expect((await contactsByHash([{ name: "Casey", number }, { name: "Casey", number: "5555" }], salt)).size).toBe(0);
    expect(await prepare([first, { ...last, deviceId: "other" }], number, salt)).toBeNull();
    const html = bubble(1, 0, first.text, false, "You reacted with love.") + bubble(2, 8, last.text, true);
    const items = [first, { ...first, id: "duplicate" }, last];
    expect((await fixture(html, items)).result?.changes.map(c => c.id)).toEqual(["2"]);
    expect((await fixture(html + '<div class="participant-display-name"></div>', items)).answer).toMatchObject({ state: "choose" });
    const known = { ...first, webMessage: { chat, id: "233", status: "" as const, rcs: true } };
    expect((await fixture(html, [known, last])).result).toBeNull();
  });
});

it("reads the matching PWA alongside a blank tab without opening or navigating either window", async () => {
  type Reply = { state: string; name?: string; chat?: string };
  type Listener = (request: object, sender: object, reply: (r: Reply) => void) => void;
  let handler!: Listener;
  const chrome = {
    runtime: { getManifest: () => JSON.parse(extension("manifest.json")), onMessageExternal: { addListener: (fn: Listener) => { handler = fn; } } },
    tabs: {
      query: async () => [{ id: 1 }, { id: 2 }, { id: 3 }],
      sendMessage: vi.fn(async (id: number, request: { op: string }) => {
        if (id === 1) return { state: "choose" };
        if (request.op === "peek") return { state: "open", chat: String(id), name: "name" + id };
        expect(id).toBe(3);
        return { state: "ready" };
      }),
      update: vi.fn(), create: vi.fn(),
    },
  };
  new Function("chrome", extension("background.js"))(chrome);
  const sender = { origin: "https://josh.example", frameId: 0 };
  expect(handler({ op: "peek" }, { ...sender, origin: "https://other.example" }, vi.fn())).toBeUndefined();
  const run = (request: object) => new Promise<Reply>(reply => handler(request, sender, reply));
  expect(await run({ op: "peek", preferred: "name3", salt })).toMatchObject({ chat: "3" });
  expect(await run({ op: "read", chat: "3", name: "name3", salt })).toEqual({ state: "ready" });
  expect(await run({ op: "read", chat: "2", name: "name3", salt })).toEqual({ state: "changed" });
  expect(chrome.tabs.create).not.toHaveBeenCalled();
  expect(chrome.tabs.update).not.toHaveBeenCalled();
});

it("only reconciles extra MMS emoji in the uninterrupted part of a Beeper import", async () => {
  const items = [first, sms("3", 2, "❤️", true), sms("4", 4, "Recent"), sms("5", 5, "❤️", true), last];
  const page = (await prepare(items, number, salt))!;
  const rows = [4, 2, 0].map(index => ({
    id: String(index), index, rcs: false, status: "" as const, source: "beeper" as const,
    ...(index === 4 ? {} : { mine: "❤️" }),
  }));
  const snap = { rows, latest: true, complete: false, covered: 2 };
  const copies = (s: Snapshot) => reconcile(page, chat, s, at(50))?.changes.filter(c => c.set?.webCopy).map(c => c.id);
  expect(copies(snap)).toEqual(["5"]);
  expect(copies({ ...snap, covered: 1 })).toEqual([]);
  expect(copies({ ...snap, covered: undefined })).toEqual([]);
  expect(copies({ ...snap, rows: rows.map(r => ({ ...r, source: undefined })) })).toEqual([]);
});

it("reconciles a fresh outgoing MMS echo across a picture and an unrelated sent reply", async () => {
  const copy = sms("3", 4, "❤️", true);
  const photo = { ...sms("2", 4, "[Picture]"), reply: "separate text", replyState: "sent" as const, sentAt: at(5) };
  const items = [first, photo, copy];
  const page = (await prepare(items, number, salt))!;
  const rows = [2, 0].map(index => ({ index, id: String(index), source: "beeper" as const, rcs: false,
    status: "" as const, ...(index === 0 ? { mine: "❤" } : {}) }));
  const snapshot = { latest: true, complete: false, covered: 2, rows };
  const result = reconcile(page, chat, snapshot, at(5))!;
  const synced = items.map(item => InboxSchema.parse({ ...item, ...result.changes.find(c => c.id === item.id)?.set }));
  expect(visible(synced).map(l => l.text)).toEqual([first.text, "[Picture]", "separate text"]);
  expect(visible(synced)[0]?.reactions?.[0]?.emoji).toBe("❤");
  expect(reconcile(page, chat, { ...snapshot, covered: 1 }, at(5))?.changes.some(c => c.id === "3")).toBe(false);
  // A real standalone message arriving on a later pass always restores its bubble.
  const next = (await prepare(synced, number, salt))!;
  const actual = { index: 3, id: "33", source: "beeper" as const, rcs: false, status: "" as const };
  const restored = reconcile(next, chat, { ...snapshot, covered: 3, rows: [actual, ...rows] }, at(6));
  expect(restored?.changes.find(c => c.id === "3")?.set).toMatchObject({ webCopy: false, webMessage: { id: "33" } });
});

it("keeps ambiguous copies, opposite directions and unrelated standalone emoji visible", async () => {
  const items = [first, last, sms("3", 9, "❤️", true), sms("4", 10, "❤", true),
    sms("5", 11, "❤️"), sms("6", 12, "😂", true)];
  const page = (await prepare(items, number, salt))!;
  const rows = [1, 0].map(index => ({ index, id: String(index), source: "pixel" as const, rcs: false,
    status: "" as const, ...(index === 0 ? { mine: "❤" } : {}) }));
  const snapshot = { latest: true, complete: true, rows };
  const copies = (s: Snapshot) => reconcile(page, chat, s, at(12))?.changes.filter(c => c.set?.webCopy).map(c => c.id);
  expect(copies(snapshot)).toEqual([]);
  const confirmed = { ...rows[0]!, index: 3, id: "44" };
  expect(copies({ ...snapshot, rows: [confirmed, ...rows] })).toEqual(["3"]);
});
