import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Inbox } from "@josh-os/core";
import { wantedCommands } from "./phoneCommands";
import { startTestApp, type TestApp } from "./testing";

const AGENT_TOKEN = "agent-token-agent-token";
const PHONE = "pixel-11-abc";

let t: TestApp;
let client: Client | undefined;

beforeEach(async () => {
  t = await startTestApp();
  t.app.identities.upsert({ id: "claude", name: "Claude", kind: "agent", sigil: null, color: null, token: AGENT_TOKEN, self: false, createdAt: 2 });
  t.write([
    {
      collection: "inbox",
      id: "chat",
      set: { kind: "notification", app: "com.chat", appName: "Chat", sender: "Sam", thread: "sam", title: "Sam", text: "Lunch?", at: 30, createdAt: 30, deviceId: PHONE, phoneKey: "k-chat", canReply: true },
    },
    {
      collection: "inbox",
      id: "promo",
      set: { kind: "notification", app: "com.shop", appName: "Shop", title: "Sale!", text: "50% off", at: 20, createdAt: 20, deviceId: PHONE, phoneKey: "k-shop" },
    },
    {
      collection: "inbox",
      id: "sms-old",
      set: { kind: "text", app: "sms", sender: "Ana", thread: "+15550001", text: "Are you coming?", at: 5, createdAt: 5, deviceId: PHONE, phoneKey: "sms:1", doneAt: 6, reply: "Yes", replyState: "sent" },
    },
    {
      collection: "inbox",
      id: "sms-new",
      set: { kind: "text", app: "sms", sender: "Ana", thread: "+15550001", text: "When?", at: 40, createdAt: 40, deviceId: PHONE, phoneKey: "sms:2" },
    },
  ]);
});

afterEach(async () => {
  await client?.close();
  client = undefined;
  await t.stop();
});

async function connect(): Promise<Client> {
  client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${t.base}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${AGENT_TOKEN}` } },
    }),
  );
  return client;
}

const resultText = (result: unknown): string =>
  (result as { content?: Array<{ type: string; text: string }> }).content?.[0]?.text ?? "";
const isError = (result: unknown) => (result as { isError?: boolean }).isError === true;
const call = (c: Client, name: string, args: Record<string, unknown>) => c.callTool({ name, arguments: args });
const json = async (c: Client, name: string, args: Record<string, unknown>) =>
  JSON.parse(resultText(await call(c, name, args))) as Record<string, any>;
const itemOf = (id: string): Inbox => t.app.inbox.byId(id)!;

const INBOX_TOOLS: Record<string, string[]> = {
  draft_text: ["process", "text", "thread", "to"],
  finish_inbox_item: ["id"],
  list_inbox: ["kind", "limit", "state", "untriaged"],
  push_to_inbox: ["level", "process", "text", "title"],
  read_inbox_item: ["id"],
  triage_inbox_item: ["draft", "id", "level", "summary"],
};

describe("the inbox tools", () => {
  it("are listed beside the others, with their arguments and the two rules an AI must hear", async () => {
    const c = await connect();
    const { tools } = await c.listTools();
    expect(tools).toHaveLength(21 + 6);
    const mine = tools.filter((tool) => tool.name in INBOX_TOOLS);
    expect(
      Object.fromEntries(mine.map((tool) => [tool.name, Object.keys(tool.inputSchema.properties ?? {}).sort()])),
    ).toEqual(INBOX_TOOLS);

    const describing = (name: string) => mine.find((tool) => tool.name === name)!.description!;
    // "Urgent" is the only thing that buzzes the phone, wherever a level can be set.
    for (const name of ["triage_inbox_item", "push_to_inbox"]) {
      expect(describing(name)).toMatch(/urgent.*truly cannot wait.*only level that makes the phone buzz/s);
    }
    for (const name of ["list_inbox", "triage_inbox_item"]) expect(describing(name)).toContain('note titled "Phone rules"');
    // No tool lets an AI send: nothing takes a reply or a state.
    for (const args of Object.values(INBOX_TOOLS)) {
      expect(args).not.toContain("reply");
      expect(args).not.toContain("replyState");
    }
    expect(describing("draft_text")).toContain("You cannot send texts yourself");
  });

  it("lists what is open, most pressing first, and can narrow it", async () => {
    const c = await connect();
    t.write([{ collection: "inbox", id: "promo", set: { level: "urgent" } }]);
    const open = await json(c, "list_inbox", {});
    expect(open.total).toBe(3);
    expect(open.items.map((i: { id: string }) => i.id)).toEqual(["promo", "sms-new", "chat"]);
    expect(open.items[1]).toMatchObject({
      id: "sms-new",
      kind: "text",
      sender: "Ana",
      thread: "+15550001",
      text: "When?",
      at: new Date(40).toISOString(),
      level: null,
      done: false,
    });

    const untriaged = await json(c, "list_inbox", { untriaged: true });
    expect(untriaged.items.map((i: { id: string }) => i.id)).toEqual(["sms-new", "chat"]);
    expect((await json(c, "list_inbox", { kind: "text", state: "all" })).items.map((i: { id: string }) => i.id)).toEqual(["sms-new", "sms-old"]);
    expect((await json(c, "list_inbox", { state: "done" })).items.map((i: { id: string }) => i.id)).toEqual(["sms-old"]);
    const one = await json(c, "list_inbox", { limit: 1 });
    expect([one.total, one.items.length]).toEqual([3, 1]);
  });

  it("reads one item with its conversation", async () => {
    const c = await connect();
    const read = await json(c, "read_inbox_item", { id: "sms-new" });
    expect(read).toMatchObject({ id: "sms-new", text: "When?", reply: null, doneAt: null });
    expect(read.conversation.map((line: { from: string; text: string }) => [line.from, line.text])).toEqual([
      ["Ana", "Are you coming?"],
      ["user", "Yes"],
      ["Ana", "When?"],
    ]);
    expect(isError(await call(c, "read_inbox_item", { id: "nope" }))).toBe(true);
  });

  it("triages: a level, a line, and a draft that is only ever a proposal", async () => {
    const c = await connect();
    const seen: string[] = [];
    const stop = t.app.hub.onChange((docs) => seen.push(...docs.map((doc) => `${doc.collection}:${doc.id}`)));
    const out = await json(c, "triage_inbox_item", { id: "chat", level: "urgent", summary: " Sam wants lunch now ", draft: "On my way" });
    stop();
    expect(out).toEqual({ id: "chat", level: "urgent", drafted: true, done: false });
    // It went through the same door as every write, so open devices heard.
    expect(seen).toEqual(["inbox:chat"]);
    expect(itemOf("chat")).toMatchObject({
      level: "urgent",
      summary: "Sam wants lunch now",
      draft: "On my way",
      draftBy: "claude",
      reply: null,
      replyState: null,
      text: "Lunch?",
    });
    // Urgent buzzes the phone; the draft sends nothing.
    expect(wantedCommands(t.app.inbox.all(), PHONE, Date.now()).map((command) => command.type)).toEqual(["alert"]);
  });

  it("drops a draft where no reply can go, or where the user already approved one", async () => {
    const c = await connect();
    expect(await json(c, "triage_inbox_item", { id: "promo", level: "low", summary: "Ad", draft: "No thanks" })).toMatchObject({ drafted: false });
    expect(itemOf("promo")).toMatchObject({ level: "low", summary: "Ad", draft: null, draftBy: null });

    t.write([{ collection: "inbox", id: "chat", set: { reply: "Mine", replyState: "queued" } }]);
    expect(await json(c, "triage_inbox_item", { id: "chat", level: "normal", summary: "Lunch", draft: "Theirs" })).toMatchObject({ drafted: false });
    expect(itemOf("chat")).toMatchObject({ reply: "Mine", replyState: "queued", draft: null });

    // A text can always be answered, even without the phone saying so.
    expect(await json(c, "triage_inbox_item", { id: "sms-new", level: "normal", summary: "Ana asks when", draft: "At 6" })).toMatchObject({ drafted: true });
    expect(isError(await call(c, "triage_inbox_item", { id: "nope", level: "low", summary: "" }))).toBe(true);
    expect(isError(await call(c, "triage_inbox_item", { id: "chat", level: "panic", summary: "" }))).toBe(true);
  });

  it("cannot send, whatever extra arguments it tries", async () => {
    const c = await connect();
    await call(c, "triage_inbox_item", { id: "chat", level: "normal", summary: "x", draft: "Hi", reply: "Hi", replyState: "queued" });
    await call(c, "draft_text", { to: "+15559999", text: "Hello", reply: "Hello", replyState: "queued" });
    await call(c, "push_to_inbox", { title: "Look", reply: "x", replyState: "queued" });
    await call(c, "finish_inbox_item", { id: "promo", replyState: "queued" });
    for (const item of t.app.inbox.all()) {
      if (item.id === "sms-old") continue;
      expect([item.id, item.reply, item.replyState]).toEqual([item.id, null, null]);
    }
    const sends = wantedCommands(t.app.inbox.all(), PHONE, Date.now()).filter((command) => command.type === "reply" || command.type === "sendText");
    expect(sends).toEqual([]);
  });

  it("finishes an item, once", async () => {
    const c = await connect();
    expect(await json(c, "finish_inbox_item", { id: "promo" })).toEqual({ id: "promo", done: true });
    const doneAt = itemOf("promo").doneAt;
    expect(doneAt).toEqual(expect.any(Number));
    const rev = t.app.store.rev;
    await json(c, "finish_inbox_item", { id: "promo" });
    expect(t.app.store.rev).toBe(rev);
    expect(itemOf("promo").doneAt).toBe(doneAt);
    // The phone is asked to clear the notification.
    expect(wantedCommands(t.app.inbox.all(), PHONE, Date.now())).toEqual([expect.objectContaining({ type: "dismiss", phoneKey: "k-shop" })]);
    expect(isError(await call(c, "finish_inbox_item", { id: "nope" }))).toBe(true);
  });

  it("puts something of its own in front of the user", async () => {
    const c = await connect();
    const made = await json(c, "push_to_inbox", { title: "Deploy failed", text: "The build broke on main.", process: "ci-watch" });
    expect(made.level).toBe("normal");
    expect(itemOf(made.id)).toMatchObject({
      kind: "ai",
      direction: "in",
      title: "Deploy failed",
      text: "The build broke on main.",
      level: "normal",
      deviceId: null,
      doneAt: null,
      origin: { agent: "Claude", via: "ci-watch", identityId: "claude" },
    });
    // Already judged by the AI that made it, so it is not handed back for triage.
    expect((await json(c, "list_inbox", { untriaged: true })).items.map((i: { id: string }) => i.id)).not.toContain(made.id);

    const urgent = await json(c, "push_to_inbox", { title: "Server down", level: "urgent" });
    const alerts = wantedCommands(t.app.inbox.all(), "any-phone", Date.now()).filter((command) => command.type === "alert");
    expect(alerts).toEqual([expect.objectContaining({ inboxId: urgent.id, title: "Server down" })]);
    expect(isError(await call(c, "push_to_inbox", { title: "" }))).toBe(true);
  });

  it("drafts a text that waits for approval, one per conversation", async () => {
    const c = await connect();
    const first = await json(c, "draft_text", { thread: "+15550001", text: "Running late" });
    expect(first).toMatchObject({ thread: "+15550001", replaced: false });
    expect(itemOf(first.id)).toMatchObject({
      kind: "text",
      direction: "out",
      app: "sms",
      sender: "Ana",
      thread: "+15550001",
      // The phone that holds the conversation is the one that would send it.
      deviceId: PHONE,
      text: "",
      draft: "Running late",
      draftBy: "claude",
      level: "normal",
      reply: null,
      replyState: null,
      doneAt: null,
    });

    const second = await json(c, "draft_text", { thread: "+15550001", text: "Running 10 min late" });
    expect(second).toEqual({ id: first.id, thread: "+15550001", replaced: true });
    expect(itemOf(first.id).draft).toBe("Running 10 min late");
    expect(t.app.inbox.all().filter((item) => item.direction === "out")).toHaveLength(1);

    // A new number belongs to no phone yet: whichever phone asks will send it, once approved.
    const fresh = await json(c, "draft_text", { to: "+15557777", text: "Hello" });
    expect(itemOf(fresh.id)).toMatchObject({ thread: "+15557777", deviceId: null, sender: null });
    expect(wantedCommands(t.app.inbox.all(), PHONE, Date.now())).toEqual([]);

    // Only the user's approval, written from their own device, turns it into something to send.
    t.write([{ collection: "inbox", id: fresh.id, set: { reply: "Hello", replyState: "queued" } }]);
    expect(wantedCommands(t.app.inbox.all(), PHONE, Date.now())).toEqual([
      expect.objectContaining({ type: "sendText", to: "+15557777", text: "Hello" }),
    ]);

    expect(isError(await call(c, "draft_text", { text: "To nobody" }))).toBe(true);
  });
});
