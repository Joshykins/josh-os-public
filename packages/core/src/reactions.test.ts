import { expect, it } from "vitest";
import { InboxSchema, type Inbox } from "./schema";
import { textThreads } from "./inbox";
import { quotedReaction, singleEmoji } from "./reactions";

function message(id: number, text: string, more: Partial<Inbox> = {}) {
  return InboxSchema.parse({ kind: "text", app: "sms", deviceId: "pixel", direction: "in", phoneKey: "mms:" + id,
    id: String(id), text, thread: "+12025550123", at: id * 1000, createdAt: 99000, doneAt: 99000, ...more });
}
const out = { direction: "out" as const };
const read = (...items: Inbox[]) => textThreads(items)[0]!.messages;
const original = message(1, "Over here");
const heart = message(3, "❤️", out);
const linked = { ...heart, reactionLink: { id: "1", reply: false } };

it("never treats an emoji, even between related messages, as metadata", () => {
  for (const emoji of ["❤️", "❤", "🥳", "👍🏾", "👩🏾‍💻", "🇳🇿", "1️⃣"]) expect(singleEmoji(emoji)).toBe(true);
  for (const text of ["🤔🍿", "1", "yes ❤️", "", "x"]) expect(singleEmoji(text)).toBe(false);
  expect(read(original, message(2, "❤️"), heart, message(4, "❤️", out)).map(line => line.text))
    .toEqual(["Over here", "❤️", "❤️", "❤️"]);
});

it("links the chosen original including media, across intervening messages, and restores the emoji on unlink", () => {
  const photo = message(1, "[Picture]\ncaption", { mediaOffsets: [0] });
  const other = message(2, "[GIF]");
  const lines = read(linked, other, photo);
  expect(lines).toHaveLength(2);
  expect(lines[0]).toMatchObject({ inboxId: "1", mediaOffsets: [0], reactions: [{ emoji: "❤️", direction: "out", manual: true }] });
  expect(lines[1]?.reactions).toBeUndefined();
  expect(read(photo, other, { ...linked, reactionLink: null })).toHaveLength(3);
  expect(read(photo, { ...linked, deviceId: "other" })).toHaveLength(2);
  expect(read(photo, { ...linked, at: 500 })).toHaveLength(2);
  expect(read(linked)[0]?.text).toBe("❤️");
  expect(read(photo, { ...linked, text: "Hello" })).toHaveLength(2);
});

it("can target a sent picture reply independently from the incoming body, with each actor kept separate", () => {
  const picture = { ...original, replyImage: "f84791e1-c09a-412a-8097-2a32ad7eb2f9", replyState: "sent" as const, sentAt: 2000 };
  const reactionLink = { id: "1", reply: true };
  const lines = read(picture, { ...heart, reactionLink }, message(4, "👍", { reactionLink }));
  expect(lines).toHaveLength(2);
  expect(lines[0]?.reactions).toBeUndefined();
  expect(lines[1]).toMatchObject({ reply: true, at: 2000, reactions: [{ emoji: "❤️" }, { emoji: "👍" }] });
  expect(read({ ...picture, replyState: "failed" }, { ...heart, reactionLink })).toHaveLength(3);
});

it("applies explicit additions, replacements and matching removals in provider order in either direction", () => {
  for (const direction of ["in", "out"] as const) {
    const target = { ...original, direction: direction === "in" ? "out" as const : "in" as const };
    const event = (n: number, text: string) => message(n, text, { direction, at: 5000 });
    const add = event(9, "Loved “Over here”");
    const change = event(10, 'Reacted 🔥 to "Over here"');
    const stale = event(11, "Removed a heart from “Over here”");
    const remove = event(12, "Removed 🔥 from “Over here”");
    const changed = read(stale, change, add, target);
    expect(changed).toHaveLength(1);
    expect(changed[0]?.reactions).toMatchObject([{ emoji: "🔥", direction }]);
    expect(read(remove, stale, change, target, add)[0]?.reactions).toEqual([]);
    expect(read(target, add)[0]?.reactions?.[0]?.emoji).toBe("❤️");
  }
});

it("requires a unique exact quote from the same phone and conversation", () => {
  const like = message(5, "👍 to “Over here”", out);
  expect(read(original, message(2, "Another"), like)).toHaveLength(2);
  expect(read(original, message(2, "Over here"), like)).toHaveLength(3);
  expect(read(original, { ...like, deviceId: "another" })).toHaveLength(2);
  expect(read(original, { ...like, direction: "in" })).toHaveLength(2);
  expect(read(original, message(4, "Loved “Over”", out))).toHaveLength(2);
  expect(read(message(1, "[Picture]"), message(2, "Liked “[Picture]”", out))).toHaveLength(2);
  for (const raw of ["Liked an image", "❤️ to “Over…”", "hello to “Over here”", "Liked “Over here” too"]) {
    expect(quotedReaction(raw)).toBeNull();
  }
});

it("keeps exact historical Pixel targets after the reader is retired, until updated or removed", () => {
  const saved = { phoneBadges: { observedAt: 9090, emoji: ["❤️"] } };
  const first = InboxSchema.parse({ ...original, ...saved });
  const second = message(2, "Other target", saved);
  const copies = [{ ...heart, webCopy: true }, message(4, "❤️", { ...out, webCopy: true })];
  const separate = message(5, "❤️", out);
  const lines = read(first, second, ...copies, separate);
  expect(lines.map(line => line.inboxId)).toEqual(["1", "2", "5"]);
  expect(lines.slice(0, 2).map(line => line.reactions)).toMatchObject([
    [{ emoji: "❤️", direction: "unknown", at: 0 }], [{ emoji: "❤️", direction: "unknown", at: 0 }],
  ]);
  expect(lines[2]?.reactions).toBeUndefined();
  const webMessage = { source: "beeper" as const, chat: "1", id: "2", status: "" as const, rcs: false };
  expect(read({ ...first, webMessage })[0]?.reactions).toEqual([]);
  expect(read({ ...first, webMessage: { ...webMessage, mine: "👍" } })[0]?.reactions)
    .toMatchObject([{ emoji: "👍", direction: "out" }]);
  expect(read(first, message(10, "Removed a heart from “Over here”", out))[0]?.reactions).toEqual([]);
});

it("recognizes Android’s invisible delimiters around explicitly quoted reactions", () => {
  expect(quotedReaction("\u200b❤️\u200b to “\u200aOver here\u200a”")).toEqual({ emoji: "❤️", quote: "Over here", remove: false });
  expect(quotedReaction("Removed \u200c❤️\u200c from “\u200aOver here\u200a”")?.remove).toBe(true);
});
