import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InboxSchema, type Inbox } from "@josh-os/core";
import { AiHook, MIN_GAP_MS, signBody } from "./aiHook";

const URL = "https://t3.example/hooks/abc";

interface Call {
  url: string;
  body: string;
  headers: Record<string, string>;
}

let items: Inbox[];
let calls: Call[];
/** What the fake receiver answers next; an Error means the network failed. */
let answers: Array<number | Error>;
let hook: AiHook;
/** Runs once, while the next message is on its way. */
let whileRinging: (() => void) | null = null;

const item = (id: string, more: Partial<Inbox> = {}): Inbox => InboxSchema.parse({ id, at: 1, createdAt: 1, title: id, ...more });

const fakeFetch = (async (url: unknown, init?: RequestInit) => {
  calls.push({ url: String(url), body: String(init?.body), headers: init?.headers as Record<string, string> });
  whileRinging?.();
  whileRinging = null;
  const answer = answers.shift() ?? 200;
  if (answer instanceof Error) throw answer;
  return new Response(null, { status: answer });
}) as typeof fetch;

const start = (options: { url?: string | null; secret?: string | null } = {}): AiHook => {
  hook = new AiHook({
    url: options.url === undefined ? URL : options.url,
    secret: options.secret === undefined ? "shh" : options.secret,
    inbox: () => items,
    fetch: fakeFetch,
  });
  return hook;
};

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
  vi.spyOn(console, "error").mockImplementation(() => {});
  items = [];
  calls = [];
  answers = [];
});

afterEach(() => {
  hook?.stop();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the AI hook", () => {
  it("does nothing at all without a URL", async () => {
    start({ url: null });
    expect(hook.enabled).toBe(false);
    items = [item("a")];
    hook.nudge();
    await pass(60 * 60_000);
    expect(calls).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rings once for a burst, naming what waits", async () => {
    start();
    for (const id of ["a", "b", "c"]) {
      items = [...items, item(id)];
      hook.nudge();
    }
    expect(calls).toEqual([]);
    await pass(1_500);
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url).toBe(URL);
    const body = JSON.parse(call.body) as Record<string, unknown>;
    expect(body).toEqual({ event: "inbox.new", ids: ["a", "b", "c"], count: 3, at: 1_700_000_001_500 });
  });

  it("signs the exact bytes it sends, with the time inside them", async () => {
    start({ secret: "shh" });
    items = [item("a")];
    hook.nudge();
    await pass(1_500);
    const { body, headers } = calls[0]!;
    const expected = `sha256=${createHmac("sha256", "shh").update(body).digest("hex")}`;
    expect(headers["x-josh-os-signature"]).toBe(expected);
    expect(signBody("shh", body)).toBe(expected);
    expect(headers["x-josh-os-timestamp"]).toBe(String((JSON.parse(body) as { at: number }).at));
    expect(headers["x-josh-os-event"]).toBe("inbox.new");
    expect(headers["content-type"]).toBe("application/json");
  });

  it("sends unsigned when there is no secret", async () => {
    start({ secret: null });
    items = [item("a")];
    hook.nudge();
    await pass(1_500);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers["x-josh-os-signature"]).toBeUndefined();
  });

  it("only speaks of what no AI has judged yet", async () => {
    start();
    items = [item("judged", { level: "low" }), item("done", { doneAt: 5 }), item("mine", { direction: "out" })];
    hook.nudge();
    await pass(60_000);
    expect(calls).toEqual([]);

    // Something that was judged while the bell was being reached for is not news either.
    items = [...items, item("a")];
    hook.nudge();
    items = items.map((i) => (i.id === "a" ? { ...i, level: "normal" as const } : i));
    await pass(60_000);
    expect(calls).toEqual([]);
  });

  it("never rings more than once in twenty seconds", async () => {
    start();
    items = [item("a")];
    hook.nudge();
    await pass(1_500);
    expect(calls).toHaveLength(1);

    items = [...items, item("b")];
    hook.nudge();
    await pass(MIN_GAP_MS - 1);
    hook.nudge();
    expect(calls).toHaveLength(1);
    await pass(1);
    expect(calls).toHaveLength(2);
    expect((JSON.parse(calls[1]!.body) as { ids: string[] }).ids).toEqual(["a", "b"]);
  });

  it("does not ring again for what it already told, until its words change", async () => {
    start();
    items = [item("a", { text: "one" })];
    hook.nudge();
    await pass(1_500);
    expect(calls).toHaveLength(1);

    // Still waiting, nothing new: other changes to the inbox stay quiet.
    hook.nudge();
    await pass(10 * 60_000);
    expect(calls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);

    items = [item("a", { text: "one two", at: 2 })];
    hook.nudge();
    await pass(1_500);
    expect(calls).toHaveLength(2);
  });

  it("tries again after a failure, waiting longer each time, and settles once it gets through", async () => {
    start();
    answers = [new Error("offline"), 502, 500, 200];
    items = [item("a")];
    hook.nudge();
    await pass(1_500);
    expect(calls).toHaveLength(1);

    await pass(19_999);
    expect(calls).toHaveLength(1);
    await pass(1);
    expect(calls).toHaveLength(2);

    await pass(39_999);
    expect(calls).toHaveLength(2);
    await pass(1);
    expect(calls).toHaveLength(3);

    await pass(80_000);
    expect(calls).toHaveLength(4);

    await pass(60 * 60_000);
    expect(calls).toHaveLength(4);
  });

  it("gives up retrying once the item is dealt with", async () => {
    start();
    answers = [500];
    items = [item("a")];
    hook.nudge();
    await pass(1_500);
    items = [item("a", { doneAt: 9 })];
    await pass(60 * 60_000);
    expect(calls).toHaveLength(1);
  });

  it("rings again for what arrived while it was ringing", async () => {
    start();
    items = [item("a")];
    hook.nudge();
    // "b" lands after the message was put together but before the answer is in.
    whileRinging = () => {
      items = [...items, item("b")];
    };
    await pass(1_500);
    expect(calls).toHaveLength(1);
    expect((JSON.parse(calls[0]!.body) as { ids: string[] }).ids).toEqual(["a"]);
    await pass(MIN_GAP_MS);
    expect(calls).toHaveLength(2);
    expect((JSON.parse(calls[1]!.body) as { count: number }).count).toBe(2);
  });

  it("names at most fifty items but counts them all", async () => {
    start();
    items = Array.from({ length: 60 }, (_, i) => item(`n${String(i).padStart(2, "0")}`));
    hook.nudge();
    await pass(1_500);
    const body = JSON.parse(calls[0]!.body) as { ids: string[]; count: number };
    expect(body.ids).toHaveLength(50);
    expect(body.count).toBe(60);
  });

  it("stays silent once stopped", async () => {
    start();
    items = [item("a")];
    hook.nudge();
    hook.stop();
    await pass(60_000);
    hook.nudge();
    await pass(60_000);
    expect(calls).toEqual([]);
  });
});
