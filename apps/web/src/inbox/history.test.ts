import { InboxSchema } from "@josh-os/core";
import { expect, it } from "vitest";
import { conversations, MESSAGES } from "./history";

const contact = { name: "Alex", number: "+12025550123" };
const preview = InboxSchema.parse({ id: "notice", app: MESSAGES, sender: "Alex", title: "Alex", thread: "123",
  text: "hello", at: 10999, createdAt: 10999, kind: "notification", canReply: true });
const sms = InboxSchema.parse({ id: "received", app: "sms", phoneKey: "mms:45", direction: "in",
  thread: contact.number, kind: "text", at: 10000, createdAt: 10001, text: "hello", doneAt: 11000 });

it("adds direct Messages previews to the right conversation, without treating them as SMS", () => {
  const rows = conversations([preview, { ...preview, id: "copy" }], [contact]);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ thread: contact.number, open: 0 });
  expect(rows[0]?.messages).toHaveLength(1);
  expect(rows[0]?.messages[0]?.inboxId).toBe("notice");
  expect(conversations([preview, sms], [contact])[0]?.messages.map(line => line.inboxId)).toEqual(["received"]);
  expect(conversations([{ ...preview, at: 20000 }, sms], [contact])[0]?.messages.map(line => line.inboxId)).toEqual(["received", "notice"]);
});

it("never guesses between numbers, group notifications or other apps", () => {
  expect(conversations([preview], [contact, { ...contact, number: "+12025550124" }])).toEqual([]);
  expect(conversations([{ ...preview, title: "Team" }, { ...preview, app: "other" }], [contact])).toEqual([]);
});

it("folds direct quoted notices in order with imported history, preserving subsequent removals and ambiguous previews", () => {
  const sent = { ...sms, direction: "out" as const };
  const notice = { ...preview, at: 12000, text: "Loved “hello”" };
  const later = { ...sms, id: "later", phoneKey: "mms:47", at: 14000, text: "more" };
  const read = (...list: typeof sms[]) => conversations(list, [contact])[0]!.messages;
  expect(read(sent, notice, { ...notice, id: "copy" })).toHaveLength(1);
  expect(read(sent, notice, later)[0]?.reactions).toMatchObject([{ emoji: "❤️", direction: "in" }]);
  expect(read(sent, notice, { ...later, text: "Removed a heart from “hello”" })[0]?.reactions).toEqual([]);
  expect(read(sent, { ...sent, id: "repeat" }, notice)).toHaveLength(3);
  expect(read(sent, { ...notice, deviceId: "other" })).toHaveLength(2);
  expect(read(sent, { ...notice, text: "Loved “hel…”" })).toHaveLength(2);
  expect(read(notice)[0]?.text).toBe(notice.text);
});

it("uses the linked conversation instead of adding direct notification previews", () => {
  const rows = conversations([sms, { ...preview, at: 20000 }], [{ ...contact, rcs: "route" }]);
  expect(rows[0]?.messages.map(line => line.inboxId)).toEqual(["received"]);
});
