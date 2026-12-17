import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Inbox } from "@josh-os/core";
import { SECRET, startTestApp, type TestApp } from "./testing";

let t: TestApp;
let cookie: string;

beforeEach(async () => {
  t = await startTestApp();
  const login = await fetch(`${t.base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: SECRET }),
  });
  cookie = login.headers.get("set-cookie")!.split(";")[0]!;
});

afterEach(async () => {
  await t.stop();
});

const DEVICE = "pixel-11-abc";

async function pair(deviceId = DEVICE, name = "Pixel"): Promise<string> {
  const res = await fetch(`${t.base}/api/phone/pair`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ deviceId, name }),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { token: string }).token;
}

const post = (path: string, token: string | null, body: unknown) =>
  fetch(`${t.base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const poll = async (token: string, wait = 0, deviceId = DEVICE) => {
  const res = await fetch(`${t.base}/api/phone/commands?deviceId=${deviceId}&wait=${wait}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { commands: Array<Record<string, any>> }).commands;
};

const inbox = (): Inbox[] => t.app.inbox.all();
const set = (id: string, fields: Record<string, unknown>) => t.write([{ collection: "inbox", id, set: fields }]);

const note = (more: Record<string, unknown> = {}) => ({
  kind: "notification",
  key: "0|com.chat|1|sam|10",
  app: "com.chat",
  appName: "Chat",
  sender: "Sam",
  thread: "sam",
  title: "Sam",
  text: "Lunch?",
  at: Date.now(),
  canReply: true,
  ...more,
});

describe("pairing", () => {
  it("needs a signed-in session", async () => {
    const res = await post("/api/phone/pair", null, { deviceId: DEVICE, name: "Pixel" });
    expect(res.status).toBe(401);
    expect(t.app.identities.all().filter((i) => i.kind === "device")).toEqual([]);
  });

  it("gives a device its own token, and the same one when asked again", async () => {
    const token = await pair();
    expect(token.length).toBeGreaterThan(30);
    expect(await pair(DEVICE, "Pixel 11")).toBe(token);
    const devices = t.app.identities.all().filter((i) => i.kind === "device");
    expect(devices.map((d) => [d.id, d.name])).toEqual([[`device-${DEVICE}`, "Pixel 11"]]);
    // A second phone is a second identity with a different token.
    expect(await pair("tablet-1234")).not.toBe(token);
  });

  it("keeps phone access separate from owner and agent access", async () => {
    expect((await post("/api/phone/pair", SECRET, { deviceId: DEVICE })).status).toBe(401);
    const device = await pair();
    expect((await post("/file", device, "text")).status).toBe(401);
    expect((await post("/mcp", device, {})).status).toBe(401);
    expect((await fetch(t.base + "/api/phone/commands?token=" + device)).status).toBe(401);
  });

  it("refuses a strange device id", async () => {
    const res = await fetch(`${t.base}/api/phone/pair`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ deviceId: "no spaces please" }),
    });
    expect(res.status).toBe(400);
  });

  it("only answers POST", async () => {
    expect((await fetch(`${t.base}/api/phone/pair`, { headers: { cookie } })).status).toBe(405);
  });
});

describe("who may use the phone routes", () => {
  it("turns away no token, the owner's secret, and an AI's token", async () => {
    t.app.identities.upsert({ id: "claude", name: "Claude", kind: "agent", sigil: null, color: null, token: "agent-token-agent-token", self: false, createdAt: 2 });
    for (const token of [null, SECRET, "agent-token-agent-token", "made-up"]) {
      expect((await post("/api/phone/events", token, { deviceId: DEVICE, events: [] })).status).toBe(401);
    }
    expect((await fetch(`${t.base}/api/phone/commands?deviceId=${DEVICE}&wait=0`)).status).toBe(401);
    expect((await post("/api/phone/commands/ack", null, { deviceId: DEVICE, results: [] })).status).toBe(401);
  });

  it("holds a token to its own device", async () => {
    const token = await pair();
    expect((await post("/api/phone/events", token, { deviceId: "someone-else", events: [] })).status).toBe(403);
    expect((await post("/api/phone/events", token, { events: [] })).status).toBe(400);
    const res = await fetch(`${t.base}/api/phone/commands?deviceId=someone-else&wait=0`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(403);
    const bare = await fetch(`${t.base}/api/phone/commands?wait=0`, { headers: { authorization: `Bearer ${token}` } });
    expect(bare.status).toBe(400);
  });

  it("keeps a phone's token out of the AI tools and the sync socket's secret out of nothing new", async () => {
    const token = await pair();
    const res = await fetch(`${t.base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(401);
    expect((await fetch(`${t.base}/api/search?q=x`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
  });

  it("answers bad bodies plainly", async () => {
    const token = await pair();
    expect((await post("/api/phone/events", token, "{not json")).status).toBe(400);
    expect((await post("/api/phone/events", token, { deviceId: DEVICE, events: "nope" })).status).toBe(400);
    expect((await post("/api/phone/events", token, { deviceId: DEVICE, events: new Array(501).fill(note()) })).status).toBe(400);
    expect((await post("/api/phone/events", token, "x".repeat(2 * 1024 * 1024 + 10))).status).toBe(413);
    expect((await fetch(`${t.base}/api/phone/events`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(405);
    expect((await post("/api/phone/nothing", token, {})).status).toBe(404);
  });
});

describe("events", () => {
  it("puts what the phone saw in the inbox, stamped with the phone, and tells open devices", async () => {
    const token = await pair();
    const seen: string[] = [];
    const stop = t.app.hub.onChange((docs) => seen.push(...docs.map((doc) => doc.collection)));
    const res = await post("/api/phone/events", token, { deviceId: DEVICE, events: [note(), { kind: "broken" }] });
    stop();
    expect(await res.json()).toEqual({ accepted: 1, rejected: [{ index: 1, reason: expect.any(String) }] });
    expect(seen).toEqual(["inbox"]);
    expect(inbox()).toHaveLength(1);
    expect(inbox()[0]).toMatchObject({
      text: "Lunch?",
      deviceId: DEVICE,
      level: null,
      origin: { host: "Pixel", via: "phone", identityId: `device-${DEVICE}` },
    });
  });

  it("is safe to send twice", async () => {
    const token = await pair();
    const batch = { deviceId: DEVICE, events: [note({ at: 5 }), { kind: "text", key: "sms:1", thread: "+1555", text: "Hi", at: 6 }] };
    await post("/api/phone/events", token, batch);
    const rev = t.app.store.rev;
    await post("/api/phone/events", token, batch);
    expect(inbox()).toHaveLength(2);
    expect(t.app.store.rev).toBe(rev);
  });
});

describe("commands", () => {
  it("has nothing to say when nothing is decided, and writes nothing while waiting", async () => {
    const token = await pair();
    await post("/api/phone/events", token, { deviceId: DEVICE, events: [note()] });
    const rev = t.app.store.rev;
    expect(await poll(token)).toEqual([]);
    expect(t.app.store.rev).toBe(rev);
  });

  it("buzzes once for something an AI calls urgent, then never again", async () => {
    const token = await pair();
    await post("/api/phone/events", token, { deviceId: DEVICE, events: [note()] });
    const id = inbox()[0]!.id;
    set(id, { level: "urgent", summary: "Sam wants lunch now" });

    const commands = await poll(token);
    expect(commands).toEqual([
      {
        id: expect.any(String),
        type: "alert",
        inboxId: id,
        phoneKey: "0|com.chat|1|sam|10",
        thread: "sam",
        to: null,
        title: "Chat · Sam",
        text: "Sam wants lunch now",
      },
    ]);
    // Handed over a moment ago: not handed over again yet.
    expect(await poll(token)).toEqual([]);

    const ack = await post("/api/phone/commands/ack", token, { deviceId: DEVICE, results: [{ id: commands[0]!.id, ok: true }] });
    expect(await ack.json()).toEqual({ ok: true, unknown: [] });
    expect(inbox()[0]!.alertedAt).toEqual(expect.any(Number));
    expect(await poll(token)).toEqual([]);
  });

  it("sends an approved reply, and marks the item dealt with once the phone confirms", async () => {
    const token = await pair();
    await post("/api/phone/events", token, { deviceId: DEVICE, events: [note()] });
    const id = inbox()[0]!.id;
    set(id, { reply: "On my way", replyState: "queued" });

    const [command] = await poll(token);
    expect(command).toMatchObject({ type: "reply", inboxId: id, phoneKey: "0|com.chat|1|sam|10", text: "On my way" });
    await post("/api/phone/commands/ack", token, { deviceId: DEVICE, results: [{ id: command!.id, ok: true }] });
    expect(inbox()[0]).toMatchObject({ replyState: "sent", replyError: null, doneAt: expect.any(Number) });

    // Now that it is done, the notification itself should go.
    const [dismiss] = await poll(token);
    expect(dismiss).toMatchObject({ type: "dismiss", inboxId: id, phoneKey: "0|com.chat|1|sam|10" });
    await post("/api/phone/commands/ack", token, { deviceId: DEVICE, results: [{ id: dismiss!.id, ok: true }] });
    expect(await poll(token)).toEqual([]);

    // Answering the same command again changes nothing.
    const rev = t.app.store.rev;
    await post("/api/phone/commands/ack", token, { deviceId: DEVICE, results: [{ id: command!.id, ok: false, error: "late" }] });
    expect(t.app.store.rev).toBe(rev);
    expect(inbox()[0]!.replyState).toBe("sent");
  });

  it("records a reply the phone could not send, and tries again as a new command when re-approved", async () => {
    const token = await pair();
    await post("/api/phone/events", token, { deviceId: DEVICE, events: [{ kind: "text", key: "sms:1", thread: "+15550002", text: "Call me", at: 5 }] });
    const id = inbox()[0]!.id;
    set(id, { reply: "Calling", replyState: "queued" });

    const [first] = await poll(token);
    expect(first).toMatchObject({ type: "sendText", to: "+15550002", thread: "+15550002", text: "Calling" });
    await post("/api/phone/commands/ack", token, { deviceId: DEVICE, results: [{ id: first!.id, ok: false, error: "No signal" }] });
    expect(inbox()[0]).toMatchObject({ replyState: "failed", replyError: "No signal", doneAt: null });
    expect(await poll(token)).toEqual([]);

    set(id, { replyState: "queued" });
    const [second] = await poll(token);
    expect(second!.type).toBe("sendText");
    expect(second!.id).not.toBe(first!.id);
  });

  it("drops a command when the reply is taken back before the phone answers", async () => {
    const token = await pair();
    await post("/api/phone/events", token, { deviceId: DEVICE, events: [note()] });
    const id = inbox()[0]!.id;
    set(id, { reply: "Hmm", replyState: "queued" });
    const [command] = await poll(token);
    set(id, { reply: null, replyState: null });
    expect(await poll(token)).toEqual([]);
    // A late answer for it is harmless.
    const ack = await post("/api/phone/commands/ack", token, { deviceId: DEVICE, results: [{ id: command!.id, ok: true }, { id: "never-existed", ok: true }] });
    expect(await ack.json()).toEqual({ ok: true, unknown: ["never-existed"] });
    expect(inbox()[0]).toMatchObject({ replyState: null, doneAt: null });
  });

  it("treats a reply reworded after it was handed over as a new command", async () => {
    const token = await pair();
    await post("/api/phone/events", token, { deviceId: DEVICE, events: [note()] });
    const id = inbox()[0]!.id;
    set(id, { reply: "Yes", replyState: "queued" });
    const [first] = await poll(token);
    set(id, { reply: "Yes, at noon" });
    const [second] = await poll(token);
    expect(second).toMatchObject({ type: "reply", text: "Yes, at noon" });
    expect(second!.id).not.toBe(first!.id);
    // The phone's answer about the old wording settles nothing; the new one does.
    await post("/api/phone/commands/ack", token, { deviceId: DEVICE, results: [{ id: first!.id, ok: true }] });
    expect(inbox()[0]!.replyState).toBe("queued");
    await post("/api/phone/commands/ack", token, { deviceId: DEVICE, results: [{ id: second!.id, ok: true }] });
    expect(inbox()[0]).toMatchObject({ reply: "Yes, at noon", replyState: "sent" });
  });

  it("asks the phone to dismiss what was finished on another device, but not what the phone itself swiped away", async () => {
    const token = await pair();
    await post("/api/phone/events", token, {
      deviceId: DEVICE,
      events: [note(), note({ key: "other-key", text: "Second", thread: "ana" })],
    });
    const first = inbox().find((i) => i.phoneKey !== "other-key");
    const second = inbox().find((i) => i.phoneKey === "other-key");
    set(first!.id, { doneAt: Date.now() });
    await post("/api/phone/events", token, { deviceId: DEVICE, events: [note({ key: "other-key", removed: true })] });
    expect(inbox().find((i) => i.id === second!.id)!.doneAt).not.toBeNull();

    const commands = await poll(token);
    expect(commands.map((c) => [c.type, c.inboxId])).toEqual([["dismiss", first!.id]]);
  });

  it("wakes a waiting phone the moment there is work", async () => {
    const token = await pair();
    await post("/api/phone/events", token, { deviceId: DEVICE, events: [note()] });
    const id = inbox()[0]!.id;
    const started = Date.now();
    const waiting = poll(token, 20);
    setTimeout(() => set(id, { level: "urgent" }), 150);
    const commands = await waiting;
    expect(commands.map((c) => c.type)).toEqual(["alert"]);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("answers empty when the wait runs out", async () => {
    const token = await pair();
    const started = Date.now();
    expect(await poll(token, 1)).toEqual([]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
  });

  it("gives an AI's own urgent item to the phone, and only this phone's replies to this phone", async () => {
    const token = await pair();
    const other = await pair("tablet-1234");
    t.write([
      { collection: "inbox", id: "ai-1", set: { kind: "ai", title: "Server down", level: "urgent", at: 1, createdAt: 1 } },
      { collection: "inbox", id: "n-1", set: { deviceId: DEVICE, phoneKey: "k", reply: "ok", replyState: "queued", at: 1, createdAt: 1 } },
    ]);
    expect((await poll(other, 0, "tablet-1234")).map((c) => c.type)).toEqual(["alert"]);
    // The alert was just handed to the tablet; this phone gets only its own reply.
    expect((await poll(token)).map((c) => c.type)).toEqual(["reply"]);
  });
});

describe("private address book and pictures", () => {
  it("replaces just this phone’s contacts, keeps them out of inbox and requires a session to read", async () => {
    const token = await pair();
    const path = "/api/phone/contacts";
    const read = () => fetch(t.base + path, { headers: { cookie } }).then(r => r.json());
    const contacts = [{ name: "José", number: "+12025550123" }];
    expect((await fetch(t.base + path, { headers: { authorization: "Bearer " + token } })).status).toBe(401);
    expect((await post(path, token, { deviceId: "other", allowed: true, contacts })).status).toBe(403);
    expect((await post(path, token, { deviceId: DEVICE, allowed: true, contacts })).status).toBe(200);
    expect(await read()).toEqual({ synced: true, allowed: true, contacts });
    expect(inbox()).toHaveLength(0);
    expect((await post(path, token, { deviceId: DEVICE, allowed: true, contacts: [{ name: "Bad", number: "911,1234" }] })).status).toBe(400);
    expect(await read()).toMatchObject({ contacts });
    await post(path, token, { deviceId: DEVICE, allowed: false, contacts: [] });
    expect(await read()).toEqual({ synced: true, allowed: false, contacts: [] });
  });

  it("only queues a private picture on approval and never splits off the caption", async () => {
    const token = await pair();
    const path = t.base + "/api/phone/pictures";
    const bytes = Buffer.from([255, 216, 255, 222, 255, 217]);
    const upload = (body: Buffer) => fetch(path, { method: "POST", body, headers: { cookie, "content-type": "image/jpeg" } });
    expect((await fetch(path, { method: "POST", body: bytes })).status).toBe(401);
    expect((await upload(Buffer.alloc(280001))).status).toBe(413);
    expect((await upload(Buffer.from("not a picture"))).status).toBe(400);
    const { id } = await (await upload(bytes)).json() as { id: string };
    expect((await fetch(path + "/" + id)).status).toBe(401);
    const saved = await fetch(path + "/" + id, { headers: { cookie } });
    expect(saved.headers.get("cache-control")).toContain("no-store");
    expect(Buffer.from(await saved.arrayBuffer())).toEqual(bytes);
    expect(await poll(token)).toEqual([]);
    set("photo", { kind: "text", app: "sms", direction: "out", deviceId: DEVICE, thread: "+12025550123",
      reply: "", replyImage: id, replyState: "queued", at: 1, createdAt: 1 });
    const [command] = await poll(token);
    expect(command).toMatchObject({ type: "sendPicture", text: "", to: "+12025550123", jpeg: bytes.toString("base64") });
    expect(await poll(token)).toEqual([]);
    set("photo", { reply: "caption" });
    await post("/api/phone/commands/ack", token, { deviceId: DEVICE, results: [{ id: command!.id, ok: true }] });
    expect(inbox()[0]!.replyState).toBe("queued");
    const [retry] = await poll(token);
    expect(retry).toMatchObject({ type: "sendPicture", text: "caption", jpeg: bytes.toString("base64") });
    await post("/api/phone/commands/ack", token, { deviceId: DEVICE, results: [{ id: retry!.id, ok: true }] });
    expect(inbox()[0]!.replyState).toBe("sent");
  });
});

describe("reading a conversation on demand", () => {
  it("continues through equal dates across both stores, rejecting repeats at the boundary", async () => {
    const token = await pair();
    const number = "+12025550123";
    await post("/api/phone/contacts", token, { deviceId: DEVICE, allowed: true, contacts: [{ number, name: "Sam" }] });
    for (const [beforeKey, keys] of [["mms:11", ["mms:10", "sms:17"]], ["sms:17", ["sms:16"]]] as const) {
      const browser = fetch(t.base + "/api/phone/history", {
        method: "POST", headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ number, before: 5000, beforeKey }),
      });
      const request = await fetch(t.base + "/api/phone/commands?history=1&deviceId=" + DEVICE + "&wait=2", {
        headers: { authorization: "Bearer " + token },
      });
      const { history } = await request.json() as { history: { id: string; beforeKey: string } };
      expect(history.beforeKey).toBe(beforeKey);
      const event = (key: string) => ({ kind: "text", key, thread: number, text: "sample", history: true, at: 5000 });
      const page = { id: history.id, deviceId: DEVICE, more: keys.length === 2 };
      const result = "/api/phone/history/result";
      expect((await post(result, token, { ...page, events: [event(beforeKey)] })).status).toBe(400);
      expect((await post(result, token, { ...page, events: keys.map(event) })).status).toBe(200);
      const body = await (await browser).json();
      expect(body).toMatchObject(keys.length === 2 ? { oldest: 5000, beforeKey: "sms:17" } : { oldest: null });
    }
    expect(inbox()).toHaveLength(3);
  });


  it("continues through a full page of live Google messages without marking any as history", async () => {
    const token = await pair();
    const number = "+12025550123";
    const other = await pair("tablet-1234");
    const rcs = "ca47859f-bd94-4169-bad2-029f31814c23";
    await post("/api/phone/contacts", token, { deviceId: DEVICE, allowed: true, contacts: [{ number, name: "Sam", rcs }] });
    await post("/api/phone/contacts", other, { deviceId: "tablet-1234", allowed: true, contacts: [{ number, name: "Sam" }] });
    const browser = fetch(t.base + "/api/phone/history", {
      method: "POST", headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ number, before: 5000, beforeKey: "gm:3:100" }),
    });
    const request = await fetch(t.base + "/api/phone/commands?history=1&deviceId=" + DEVICE + "&wait=2", {
      headers: { authorization: "Bearer " + token },
    });
    const { history } = await request.json() as { history: { id: string } };
    const page = (key: string) => post("/api/phone/history/result", token, {
      id: history.id, deviceId: DEVICE, more: true, events: [], cursor: { at: 5000, key },
    });
    expect((await page("gm:3:100")).status).toBe(400);
    expect((await page("gm:4:99")).status).toBe(400);
    expect((await page("gm:3:99")).status).toBe(200);
    expect(await (await browser).json()).toMatchObject({ oldest: 5000, beforeKey: "gm:3:99", count: 0 });
    expect(inbox()).toHaveLength(0);
  });

  it("imports both directions as history only from the selected contact’s phone", async () => {
    const token = await pair();
    const other = await pair("tablet-1234");
    const number = "+12025550123";
    const request = () => fetch(t.base + "/api/phone/history", {
      method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ number, before: 5000 }),
    });
    expect((await post("/api/phone/history", token, { number })).status).toBe(401);
    expect((await request()).status).toBe(404);
    await post("/api/phone/contacts", token, { deviceId: DEVICE, allowed: true, contacts: [{ number, name: "Sam" }] });
    const events = [
      { kind: "text", key: "mms:44", text: "from phone", thread: number, history: true, at: 4000, direction: "out" },
      { kind: "text", key: "sms:44", text: "hello", thread: number, history: true, at: 3000 },
    ];
    for (const added of [2, 0]) {
      const browser = request();
      const response = await fetch(t.base + "/api/phone/commands?history=1&deviceId=" + DEVICE + "&wait=2", {
        headers: { authorization: "Bearer " + token },
      });
      const packet = await response.json() as { history: { id: string }; commands: unknown[] };
      expect(packet.commands).toEqual([]);
      expect(packet.history).toMatchObject({ number, before: 5000 });
      const page = { id: packet.history.id, deviceId: DEVICE, events };
      const path = "/api/phone/history/result";
      expect((await post(path, other, { ...page, deviceId: "tablet-1234" })).status).toBe(404);
      expect((await post(path, token, { ...page, events: [{ ...events[0], thread: "+1999" }] })).status).toBe(400);
      expect((await post(path, token, page)).status).toBe(200);
      expect(await (await browser).json()).toEqual({ count: 2, added, oldest: 3000 });
      expect((await post(path, token, page)).status).toBe(404);
    }
    expect(inbox().map(i => i.direction).sort()).toEqual(["in", "out"]);
    expect(inbox().every(i => i.doneAt !== null)).toBe(true);
    expect(await poll(token)).toEqual([]);
  });
});

describe("private MMS media", () => {
  it("relays a single part only from its paired phone to its signed-in viewer", async () => {
    const token = await pair();
    const other = await pair("tablet-1234");
    const number = "+12025550123";
    const path = "/api/phone/media";
    const view = (offset: number) => fetch(t.base + path, { method: "POST",
      headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ id: "photo", offset }) });
    const take = async () => {
      const result = await fetch(t.base + "/api/phone/commands?media=1&deviceId=" + DEVICE + "&wait=2",
        { headers: { authorization: "Bearer " + token } });
      const data = await result.json() as { media: { id: string }; commands: unknown[] };
      expect(data.commands).toEqual([]);
      expect(data.media).toMatchObject({ number, mid: "123", offset: 3, at: 6000 });
      return data.media.id;
    };
    set("photo", { kind: "text", app: "sms", deviceId: DEVICE, thread: number,
      phoneKey: "mms:123", at: 6000, createdAt: 9000, doneAt: 9000, text: "🌷\n[GIF]" });
    expect((await post(path, token, { id: "photo", offset: 3 })).status).toBe(401);
    expect((await view(3)).status).toBe(404);
    await post("/api/phone/contacts", token, { deviceId: DEVICE, allowed: true, contacts: [{ number, name: "Alex" }] });
    expect((await view(0)).status).toBe(404);
    const gif = Buffer.from("GIF89a");
    const upload = (id: string, bearer: string, type = "image/gif") => fetch(t.base + path + "/" + id,
      { method: "POST", body: gif, headers: { authorization: "Bearer " + bearer, "content-type": type } });
    const first = view(3);
    const id = await take();
    expect((await upload(id, other)).status).toBe(404);
    expect((await upload(id, token)).status).toBe(200);
    const received = await first;
    expect(received.headers.get("content-type")).toBe("image/gif");
    expect(received.headers.get("cache-control")).toContain("no-store");
    expect(Buffer.from(await received.arrayBuffer())).toEqual(gif);
    expect((await upload(id, token)).status).toBe(404);
    const second = view(3);
    await upload(await take(), token, "text/html");
    expect((await second).status).toBe(404);
    expect(await poll(token)).toEqual([]);
  });
});

describe("scoped Beeper connector", () => {
  const key = "a".repeat(64);
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  const path = "/api/phone/beeper";
  const sync = async (data: unknown) => (await post(path, key, data)).json() as Promise<Record<string, any>>;
  it("shows only the signed-in owner a recent background check and clears it on disconnect", async () => {
    const status = () => fetch(t.base + path + "/status", { headers: { cookie } }).then(r => r.json());
    expect(await status()).toEqual({ state: "absent" });
    await post(path + "/register", SECRET, { digest: sha(key) });
    expect(await status()).toEqual({ state: "offline" });
    expect(await sync({ op: "status", state: "pairing", text: "private" })).toEqual({ state: "invalid" });
    expect(await sync({ op: "status", state: "pairing" })).toEqual({ state: "ready" });
    expect(await status()).toEqual({ state: "pairing", at: expect.any(Number) });
    expect((await fetch(t.base + path + "/status", { headers: { authorization: "Bearer " + key } })).status).toBe(401);
    await post(path + "/register", SECRET, { digest: null });
    expect(await status()).toEqual({ state: "absent" });
  });
  it("reads reactions from the paired phone without a desktop and preserves independent desktop IDs", async () => {
    const token = await pair();
    const number = "+12025550123";
    const android = async (data: unknown) => (await post(path + "/android", token, data)).json() as Promise<Record<string, any>>;
    await post("/api/phone/contacts", token, { deviceId: DEVICE, allowed: true, contacts: [{ number, name: "Casey" }] });
    await post("/api/phone/events", token, { deviceId: DEVICE, events: [
      { kind: "text", key: "mms:77", text: "Picture tomorrow", at: 60000, thread: number, history: true },
    ] });
    const plan = await android({ op: "plan" });
    const prepare = { op: "prepare", plan: plan.id, contact: sha(plan.id + "Casey"), chat: "12" };
    const row = { index: 0, id: "33", mine: "❤️", status: "" };
    const apply = { op: "apply", complete: true, latest: true };
    expect(await android({ ...apply, rows: [row], ticket: (await android(prepare)).ticket })).toMatchObject({ matched: 1 });
    expect(inbox()[0]?.webMessage).toMatchObject({ source: "pixel", mine: "❤️", pixelId: "33" });
    await android({ op: "status", state: "synced" });
    await post(path + "/register", SECRET, { digest: sha(key) });
    const desktop = await sync({ op: "plan" });
    const query = { ...prepare, plan: desktop.id, contact: sha(desktop.id + "tel:2025550123"), chat: "99" };
    const old = { ...row, id: "42", room: "12", canReact: true, mine: "😂" };
    await sync({ ...apply, rows: [old], ticket: (await sync(query)).ticket });
    expect(inbox()[0]?.webMessage).toMatchObject({ source: "beeper", mine: "❤️", chat: "99", id: "42", canReact: true });
    await android({ ...apply, rows: [{ ...row, mine: undefined }], ticket: (await android(prepare)).ticket });
    expect(inbox()[0]?.webMessage?.mine).toBeUndefined();
    expect(inbox()[0]?.webMessage?.id).toBe("42");
    const other = await pair("other-device");
    const otherPlan = await (await post(path + "/android", other, { op: "plan" })).json();
    expect(otherPlan).toMatchObject({ targets: [] });
    expect((await post(path + "/android", key, { op: "plan" })).status).toBe(401);
    expect(await poll(token)).toEqual([]);
  });

  it("reserves native reactions for live same-origin choices and never queues texts or repeats a handoff", async () => {
    const token = await pair();
    const number = "+12025550123";
    await post(path + "/register", SECRET, { digest: sha(key) });
    await post("/api/phone/contacts", token, { deviceId: DEVICE, allowed: true, contacts: [{ number, name: "Casey" }] });
    const web = { chat: "12", id: "40", source: "beeper", status: "", rcs: false, canReact: true, theirs: "🔥" };
    set("target", { kind: "text", app: "sms", deviceId: DEVICE, thread: number, phoneKey: "mms:12",
      at: 60000, createdAt: 60000, doneAt: 60000, text: "private words", webMessage: web });
    const command = "9f08e81a-c86d-4b72-8dc9-e8ba77acbeef";
    const action = { command, item: "target", reply: false, id: "40", chat: "12", expected: null, emoji: "❤️" };
    const send = (body: unknown, origin = t.base) => fetch(t.base + path + "/react", {
      method: "POST", headers: { cookie, origin, "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await send(action, "https://wrong.example")).status).toBe(401);
    expect((await post(path + "/react", key, action)).status).toBe(401);
    expect((await post(path + "/react", token, action)).status).toBe(401);
    expect(await sync(action)).toEqual({ state: "invalid" });
    expect(await (await send(action)).json()).toEqual({ state: "offline" });
    const next = sync({ op: "listen" });
    await expect.poll(async () => (await (await fetch(t.base + path + "/status", { headers: { cookie } })).json() as any).reactions).toBe(true);
    expect(await (await send({ ...action, emoji: "hello" })).json()).toEqual({ state: "invalid" });
    expect(await (await send({ ...action, id: "41" })).json()).toEqual({ state: "changed" });
    const response = send(action);
    const task = await next;
    expect(task).toMatchObject({ state: "react", command, emoji: "❤️", chat: "12", id: "40",
      contact: sha(command + "tel:2025550123"), key: sha(command + JSON.stringify([1,"in","private words",""])) });
    expect(JSON.stringify(task)).not.toMatch(/private words|2025550123|target/);
    expect(await (await send(action)).json()).toEqual({ state: "busy" });
    expect(await sync({ op: "result", command, state: "confirmed" })).toEqual({ state: "ready" });
    expect(await (await response).json()).toEqual({ state: "confirmed" });
    expect(inbox()[0]?.webMessage).toMatchObject({ ...web, mine: "❤️" });
    expect(await sync({ op: "result", command, state: "confirmed" })).toEqual({ state: "invalid" });
    expect(await poll(token)).toEqual([]);
  });

  it("binds matched indices to one expiring phone snapshot and never queues a send", async () => {
    const token = await pair();
    const number = "+12025550123";
    expect((await post(path + "/register", token, { digest: sha(key) })).status).toBe(401);
    expect((await post(path + "/register", SECRET, { digest: sha(key) })).status).toBe(200);
    expect((await post(path, token, { op: "plan" })).status).toBe(401);
    expect((await post("/api/phone/events", key, {})).status).toBe(401);
    expect((await fetch(t.base + "/api/phone/contacts", { headers: { authorization: "Bearer " + key } })).status).toBe(401);
    await post("/api/phone/contacts", token, { deviceId: DEVICE, allowed: true, contacts: [{ number, name: "Casey" }] });
    const event = { kind: "text", key: "mms:7", text: "Message to match", at: 1000, thread: number, history: true };
    await post("/api/phone/events", token, { deviceId: DEVICE, events: [event] });
    const plan = await sync({ op: "plan" });
    const contact = sha(plan.id + "tel:2025550123");
    expect(plan.targets).toContain(contact);
    expect(JSON.stringify(plan)).not.toContain("Casey");
    const query = { op: "prepare", plan: plan.id, chat: "123", contact };
    const page = await sync(query);
    expect(page.keys).toEqual([sha(plan.id + JSON.stringify([0,"in",event.text,""]))]);
    const row = { index: 0, id: "456", mine: "❤️", status: "" };
    const data = { op: "apply", ticket: page.ticket, complete: true, latest: true, rows: [row] };
    expect(await sync({ ...data, rows: [{ ...row, text: "forbidden" }] })).toEqual({ state: "invalid" });
    expect(await sync(data)).toMatchObject({ state: "ready", matched: 1, updated: 1 });
    expect(await sync(data)).toEqual({ state: "changed" });
    expect(inbox()[0]?.webMessage).toMatchObject({ source: "beeper", mine: "❤️", rcs: false });
    const stale = await sync(query);
    await post("/api/phone/events", token, { deviceId: DEVICE, events: [{ ...event, key: "mms:8", at: 125000 }] });
    expect(await sync({ ...data, ticket: stale.ticket })).toEqual({ state: "changed" });
    expect(await sync({ ...data, ticket: (await sync(query)).ticket, rows: [{ ...row, mine: undefined }] })).toMatchObject({ state: "ready" });
    expect(inbox().find(i => i.phoneKey === "mms:7")?.webMessage?.mine).toBeUndefined();
    expect(await poll(token)).toEqual([]);
    expect((await post(path + "/register", SECRET, { digest: null })).status).toBe(200);
    expect((await post(path, key, { op: "plan" })).status).toBe(401);
  });
});

it("delivers an approved RCS reply only to the selected device and never requeues it as SMS", async () => {
  const token = await pair();
  const other = await pair("other-phone");
  const number = "+12025550123";
  const rcs = "ca47859f-bd94-4169-bad2-029f31814c23";
  const contacts = [{ number, name: "Sam", rcs }];
  await post("/api/phone/contacts", token, { deviceId: DEVICE, allowed: true, contacts });
  const book = await fetch(t.base + "/api/phone/contacts", { headers: { cookie } });
  expect(await book.json()).toMatchObject({ contacts: [{ ...contacts[0], deviceId: DEVICE }] });
  const event = { kind: "text", thread: number, key: "gm:12:900", text: "Hello", at: 1000, transport: "RCS" };
  await post("/api/phone/events", token, { deviceId: DEVICE, events: [event, event] });
  expect(inbox()).toHaveLength(1);
  const id = inbox()[0]!.id;
  expect(inbox()[0]).toMatchObject({ phoneKey: event.key, transport: "RCS" });
  set(id, { draft: "Hi" });
  expect(await poll(token)).toEqual([]);
  set(id, { reply: "Hi", replyState: "queued", replyRcs: rcs });
  expect(await poll(other, 0, "other-phone")).toEqual([]);
  const commands = await poll(token);
  expect(commands).toEqual([expect.objectContaining({ type: "sendRcs", rcs, to: number, text: "Hi" })]);
  const result = { id: commands[0]!.id, ok: false, error: "RCS unconfirmed" };
  await post("/api/phone/commands/ack", other, { deviceId: "other-phone", results: [result] });
  expect(inbox()[0]!.replyState).toBe("queued");
  await post("/api/phone/commands/ack", token, { deviceId: DEVICE, results: [result] });
  expect(inbox()[0]).toMatchObject({ replyState: "failed", replyError: result.error, replyRcs: rcs });
  expect(await poll(token)).toEqual([]);
});

it("keeps RCS receipts on the confirmed outgoing identity and never regresses a read", async () => {
  const token = await pair(), other = await pair("other-phone");
  const thread = "+12025550123";
  const rcs = "ca47859f-bd94-4169-bad2-029f31814c23";
  const event = { kind: "text", thread, key: "gm:12:900", text: "Hi", at: 1000, transport: "RCS" };
  await post("/api/phone/events", token, { deviceId: DEVICE, events: [event] });
  const id = inbox()[0]!.id;
  set(id, { reply: "Hi", replyState: "queued", replyRcs: rcs });
  const [command] = await poll(token);
  const googleKey = "gm:12:901";
  await post("/api/phone/commands/ack", token, { deviceId: DEVICE, results: [{ id: command!.id, ok: true, googleKey }] });
  expect(inbox()[0]).toMatchObject({ replyState: "sent", replyGoogleKey: googleKey });
  const receipt = { kind: "receipt", thread, direction: "out", key: googleKey, transport: "RCS", receipt: "Delivered" };
  await post("/api/phone/events", other, { deviceId: "other-phone", events: [receipt] });
  await post("/api/phone/events", token, { deviceId: DEVICE, events: [
    { ...receipt, key: "gm:12:902" }, { ...receipt, thread: "+12025550124" }, { ...receipt, key: event.key },
  ] });
  expect(inbox()).toHaveLength(1);
  expect(inbox()[0]?.replyReceipt).toBeUndefined();
  expect(inbox()[0]?.receipt).toBeUndefined();
  const external = { ...event, direction: "out", key: "gm:12:903", receipt: "Delivered" };
  await post("/api/phone/events", token, { deviceId: DEVICE, events: [receipt, external] });
  expect(inbox().find(i => i.id === id)?.replyReceipt).toBe("Delivered");
  await post("/api/phone/events", token, { deviceId: DEVICE, events: [
    { ...receipt, receipt: "Read" }, receipt, { ...receipt, key: external.key, receipt: "Read" }, external,
  ] });
  expect(inbox()).toHaveLength(2);
  expect(inbox().find(i => i.id === id)?.replyReceipt).toBe("Read");
  expect(inbox().find(i => i.phoneKey === external.key)?.receipt).toBe("Read");
});

it("limits typing to selected routes and clears it on stop or unlink", async () => {
  const token = await pair();
  const rcs = "ca47859f-bd94-4169-bad2-029f31814c23";
  const path = "/api/phone/typing";
  const url = t.base + path + "?deviceId=" + DEVICE + "&rcs=" + rcs;
  const remaining = async () => ((await (await fetch(url, { headers: { cookie } })).json()) as { remaining: number }).remaining;
  const write = (routes: string[]) => post(path, token, { deviceId: DEVICE, routes });
  expect((await fetch(url)).status).toBe(401);
  expect((await write([rcs])).status).toBe(400);
  await post("/api/phone/contacts", token, { deviceId: DEVICE, allowed: true, contacts: [{ number: "+12025550123", name: "Sam", rcs }] });
  expect((await write([rcs])).status).toBe(200);
  expect(await remaining()).toBeGreaterThan(0);
  await write([]);
  expect(await remaining()).toBe(0);
  await write([rcs]);
  await post("/api/phone/contacts", token, { deviceId: DEVICE, allowed: false, contacts: [] });
  expect(await remaining()).toBe(0);
  expect(inbox()).toHaveLength(0);
});

it("routes an authorized reaction to the selected phone once and waits for actual Google badges", async () => {
  const token = await pair(), other = await pair("other-phone");
  const number = "+12025550123", rcs = "ca47859f-bd94-4169-bad2-029f31814c23";
  await post("/api/phone/contacts", token, { deviceId: DEVICE, allowed: true, contacts: [{ number, name: "Sam", rcs }] });
  const event = { kind: "text", thread: number, key: "gm:12:900", text: "Hello", at: 1000,
    transport: "RCS", badges: { canReact: true, theirs: "👍" } };
  await post("/api/phone/events", token, { deviceId: DEVICE, events: [event] });
  expect(inbox()[0]?.directMessage).toMatchObject({ source: "google", canReact: true, theirs: "👍", id: "900" });
  const command = "ab67bbe1-1c31-4b03-ac11-0cc9d264bdfa";
  const action = { command, item: inbox()[0]!.id, reply: false, expected: null, emoji: "❤️", chat: "12", id: "900" };
  const path = "/api/phone/rcs/react";
  const react = (body: unknown) => fetch(t.base + path, { method: "POST", headers: {
    cookie, origin: t.base, "content-type": "application/json" }, body: JSON.stringify(body) });
  expect((await post(path, token, action)).status).toBe(401);
  expect(await (await react({ ...action, expected: "🔥" })).json()).toEqual({ state: "changed" });
  const read = async (key: string, deviceId: string, wait: number) =>
    (await fetch(t.base + "/api/phone/commands?reactions=1&deviceId=" + deviceId + "&wait=" + wait,
      { headers: { authorization: "Bearer " + key } })).json();
  const response = react(action);
  const job = await read(token, DEVICE, 2);
  expect(job).toMatchObject({ commands: [], reaction: { command, number, rcs, expected: "", emoji: "❤️", chat: "12", id: "900" } });
  expect(await read(token, DEVICE, 0)).toEqual({ commands: [] });
  expect(await read(other, "other-phone", 0)).toEqual({ commands: [] });
  const result = { command, state: "queued" };
  expect((await post("/api/phone/rcs/result", other, { deviceId: "other-phone", ...result })).status).toBe(400);
  expect((await post("/api/phone/rcs/result", token, { deviceId: DEVICE, ...result })).status).toBe(200);
  expect(await (await response).json()).toEqual({ state: "queued" });
  expect(inbox()[0]?.directMessage?.mine).toBeUndefined();
  expect(await (await react(action)).json()).toEqual({ state: "busy" });
  const update = { ...event, kind: "rcsUpdate", badges: { canReact: true, mine: "❤️" } };
  await post("/api/phone/events", token, { deviceId: DEVICE, events: [update] });
  expect(inbox()).toHaveLength(1);
  expect(inbox()[0]?.directMessage?.mine).toBe("❤️");
  expect(inbox()[0]?.directMessage?.theirs).toBeUndefined();
  await post("/api/phone/contacts", token, { deviceId: DEVICE, allowed: false, contacts: [] });
  expect(await (await react({ ...action, expected: "❤️", emoji: null })).json()).toEqual({ state: "changed" });
});
