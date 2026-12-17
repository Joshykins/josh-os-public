import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { InboxSchema, type Inbox } from "@josh-os/core";
import { PhoneCommands, REDELIVER_MS } from "./phoneCommands";

const PHONE = "pixel-11-abc";
const T0 = 1_700_000_000_000;

let commands: PhoneCommands;

beforeEach(() => {
  commands = new PhoneCommands(new DatabaseSync(":memory:"));
});

const item = (id: string, more: Partial<Inbox> = {}): Inbox =>
  InboxSchema.parse({ id, at: 1, createdAt: 1, deviceId: PHONE, phoneKey: `k-${id}`, ...more });

/** The inbox after the phone's answers are written back to it. */
const applied = (inbox: Inbox[], changes: ReturnType<PhoneCommands["ack"]>["changes"]): Inbox[] =>
  inbox.map((i) => {
    const change = changes.find((c) => c.id === i.id);
    return change ? InboxSchema.parse({ ...i, ...change.set }) : i;
  });

describe("handing commands to the phone", () => {
  it("hands a command over once, and again only after a minute without an answer", () => {
    const inbox = [item("a", { reply: "Yes", replyState: "queued" })];
    const [first] = commands.take(inbox, PHONE, T0);
    expect(first).toMatchObject({ type: "reply", inboxId: "a", text: "Yes" });

    expect(commands.pending(inbox, PHONE, T0 + REDELIVER_MS - 1)).toBe(false);
    expect(commands.take(inbox, PHONE, T0 + REDELIVER_MS - 1)).toEqual([]);

    // The phone never answered: it gets the very same command again.
    expect(commands.pending(inbox, PHONE, T0 + REDELIVER_MS)).toBe(true);
    expect(commands.take(inbox, PHONE, T0 + REDELIVER_MS)).toEqual([first]);
    expect(commands.take(inbox, PHONE, T0 + REDELIVER_MS + 1)).toEqual([]);
    expect(commands.take(inbox, PHONE, T0 + 2 * REDELIVER_MS)).toEqual([first]);
  });

  it("never hands a command over again once it is answered", () => {
    let inbox = [item("a", { reply: "Yes", replyState: "queued" }), item("b", { level: "urgent" })];
    const handed = commands.take(inbox, PHONE, T0);
    expect(handed.map((c) => c.type).sort()).toEqual(["alert", "reply"]);

    const answer = commands.ack(inbox, handed.map((c) => ({ id: c.id, ok: true })), T0 + 5);
    expect(answer.unknown).toEqual([]);
    inbox = applied(inbox, answer.changes);
    expect(inbox[0]).toMatchObject({ replyState: "sent", doneAt: T0 + 5 });
    expect(inbox[1]).toMatchObject({ alertedAt: T0 + 5 });

    // Days later the only thing left is clearing the answered notification, once.
    const later = commands.take(inbox, PHONE, T0 + 10 * REDELIVER_MS);
    expect(later.map((c) => [c.type, c.inboxId])).toEqual([["dismiss", "a"]]);
    commands.ack(inbox, [{ id: later[0]!.id, ok: true }], T0 + 10 * REDELIVER_MS + 1);
    expect(commands.pending(inbox, PHONE, T0 + 60 * REDELIVER_MS)).toBe(false);
    expect(commands.take(inbox, PHONE, T0 + 60 * REDELIVER_MS)).toEqual([]);

    // The phone repeating an old answer changes nothing.
    expect(commands.ack(inbox, handed.map((c) => ({ id: c.id, ok: false, error: "late" })), T0 + 99).changes).toEqual([]);
  });

  it("buzzes once even when the phone says the buzz failed", () => {
    let inbox = [item("b", { level: "urgent" })];
    const [alert] = commands.take(inbox, PHONE, T0);
    inbox = applied(inbox, commands.ack(inbox, [{ id: alert!.id, ok: false, error: "muted" }], T0 + 1).changes);
    expect(inbox[0]!.alertedAt).toBe(T0 + 1);
    expect(commands.take(inbox, PHONE, T0 + 10 * REDELIVER_MS)).toEqual([]);
  });

  it("does not ask to dismiss what the phone already said is gone", () => {
    const inbox = [item("a", { doneAt: T0 })];
    commands.settleDismiss(["a"], T0);
    commands.settleDismiss(["a"], T0 + 1);
    expect(commands.pending(inbox, PHONE, T0 + 2)).toBe(false);
    expect(commands.take(inbox, PHONE, T0 + 2)).toEqual([]);
  });

  it("stops chasing a notification a day after its item was finished", () => {
    const inbox = [item("a", { doneAt: T0 })];
    expect(commands.pending(inbox, PHONE, T0 + 23 * 60 * 60_000)).toBe(true);
    expect(commands.pending(inbox, PHONE, T0 + 25 * 60 * 60_000)).toBe(false);
  });

  it("keeps its memory across a restart", () => {
    const db = new DatabaseSync(":memory:");
    const before = new PhoneCommands(db);
    const inbox = [item("b", { level: "urgent" })];
    const [alert] = before.take(inbox, PHONE, T0);
    const after = new PhoneCommands(db);
    expect(after.take(inbox, PHONE, T0 + 1)).toEqual([]);
    expect(after.take(inbox, PHONE, T0 + REDELIVER_MS)).toEqual([alert]);
  });
});

it("keeps new-number sends on the original phone and preserves send time after delayed acknowledgment", () => {
  const row = item("new", { kind: "text", deviceId: null, direction: "out", phoneKey: null, at: T0,
    thread: "+12025550123", reply: "hello", replyState: "queued", doneAt: T0 + 1 });
  const [command] = commands.take([row], PHONE, T0);
  const now = T0 + 3 * REDELIVER_MS;
  expect(commands.pending([row], "other", now)).toBe(false);
  expect(commands.take([row], "other", now)).toEqual([]);
  const results = [{ id: command!.id, ok: true, completedAt: T0 + 500 }];
  expect(commands.ack([row], results, now, "other").changes).toEqual([]);
  expect(commands.take([row], PHONE, now)).toEqual([command]);
  const result = commands.ack([row], results, now, PHONE);
  expect(applied([row], result.changes)[0]).toMatchObject({ deviceId: PHONE, replyState: "sent", doneAt: T0 + 1, sentAt: T0 + 500 });
});

it("keeps RCS picture retries stable and ignores acknowledgments for a replaced route", () => {
  const rcs = "ca47859f-bd94-4169-bad2-029f31814c23";
  const image = "9dbbf449-960b-41ae-a031-44296de7a339";
  const original = item("a", { kind: "text", replyImage: image, thread: "+12025550123", replyRcs: rcs,
    reply: "", replyState: "queued" });
  const [first] = commands.take([original], PHONE, T0);
  expect(first).toMatchObject({ type: "sendRcs", image, rcs, text: "" });
  expect(commands.take([original], PHONE, T0 + REDELIVER_MS)).toEqual([first]);
  const changed = { ...original, replyRcs: "26b5c528-7522-4c62-9c2f-147247271ee8" };
  expect(commands.ack([changed], [{ id: first!.id, ok: true }], T0 + REDELIVER_MS + 1, PHONE).changes).toEqual([]);
  const [second] = commands.take([changed], PHONE, T0 + REDELIVER_MS + 2);
  expect(second!.id).not.toBe(first!.id);
  expect(commands.ack([changed], [{ id: second!.id, ok: true }], T0 + REDELIVER_MS + 3, PHONE).changes[0]?.set)
    .toMatchObject({ replyState: "sent" });
});
