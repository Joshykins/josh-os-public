import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ServerMessage } from "@josh-os/core";
import type { LibraryView } from "./library";
import { SECRET, startTestApp, type TestApp } from "./testing";

const AGENT_TOKEN = "agent-token-agent-token";

let t: TestApp;
let base: string;
let client: Client | undefined;

beforeEach(async () => {
  t = await startTestApp();
  base = t.base;
  // The old app started with a person and an agent, and a few focuses.
  t.app.identities.replaceAll([
    ...t.app.identities.all(),
    { id: "claude", name: "Claude", kind: "agent", sigil: null, color: null, token: AGENT_TOKEN, self: false, createdAt: 2 },
  ]);
  t.write([
    { collection: "focus", id: "work", set: { name: "Work", sort: 0, createdAt: 1 } },
    { collection: "focus", id: "home", set: { name: "Home", sort: 1, createdAt: 1 } },
    { collection: "focus", id: "gone", set: { name: "Old", sort: 2, createdAt: 1, archivedAt: 5 } },
  ]);
});

afterEach(async () => {
  await client?.close();
  client = undefined;
  await t.stop();
});

async function connect(token: string = SECRET): Promise<Client> {
  client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

function resultText(result: unknown): string {
  const content = (result as { content?: Array<{ type: string; text: string }> }).content;
  return content?.[0]?.text ?? "";
}

const lib = (): LibraryView => t.app.library.get();
const noteOf = (id: string) => lib().notes.find((n) => n.id === id);
const taskOf = (id: string) => lib().tasks.find((task) => task.id === id);
const isError = (result: unknown) => (result as { isError?: boolean }).isError === true;
const json = async (c: Client, name: string, args: Record<string, unknown>) =>
  JSON.parse(resultText(await c.callTool({ name, arguments: args }))) as Record<string, any>;

describe("auth and method gating", () => {
  it("401s without a bearer token and with a wrong one", async () => {
    for (const headers of [{}, { authorization: "Bearer nope" }] as Array<Record<string, string>>) {
      const res = await fetch(`${base}/mcp`, { method: "POST", headers });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ jsonrpc: "2.0", error: { code: -32001, message: "unauthorized" }, id: null });
    }
    // The cookie and ?token= that open the web app do not open this door.
    expect((await fetch(`${base}/mcp?token=${SECRET}`, { method: "POST" })).status).toBe(401);
  });

  it("405s GET", async () => {
    const res = await fetch(`${base}/mcp`, { method: "GET", headers: { authorization: `Bearer ${SECRET}` } });
    expect(res.status).toBe(405);
  });

  it("refuses a stranger's token", async () => {
    const stranger = new Client({ name: "stranger", version: "0.0.0" });
    await expect(
      stranger.connect(
        new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
          requestInit: { headers: { authorization: "Bearer not-a-token" } },
        }),
      ),
    ).rejects.toThrow();
  });
});

describe("tools", () => {
  it("lists the tools other AI threads already call, with the arguments they pass", async () => {
    const c = await connect();
    const { tools } = await c.listTools();
    // The inbox tools came later and are checked in their own test; these are the originals.
    const inboxTools = ["draft_text", "finish_inbox_item", "list_inbox", "push_to_inbox", "read_inbox_item", "triage_inbox_item"];
    const originals = tools.map((tool) => tool.name).filter((name) => !inboxTools.includes(name));
    expect(originals.sort()).toEqual([
      "create_note",
      "create_recipe",
      "create_task",
      "delete_note",
      "delete_task",
      "finish_task",
      "link_note",
      "list_focuses",
      "list_library",
      "list_recipes",
      "list_tasks",
      "move_note",
      "move_task",
      "read_note",
      "read_note_flat",
      "read_task",
      "search_notes",
      "update_note",
      "update_task",
      "use_recipe",
      "whoami",
    ]);
    const args = (name: string) =>
      Object.keys((tools.find((tool) => tool.name === name)!.inputSchema as { properties?: object }).properties ?? {}).sort();
    expect(args("create_note")).toEqual(["agent", "author", "body", "icon", "parentId", "process", "studio", "title"]);
    expect(args("create_task")).toEqual(["description", "noteIds", "parentId", "pile", "process", "steps", "title", "trackId"]);
    expect(args("create_recipe")).toEqual(["description", "noteId", "place", "process", "steps", "title", "trackId"]);
    expect(args("move_task")).toEqual(["id", "pile", "trackId"]);
    expect(args("list_tasks")).toEqual(["pile", "trackId"]);
    expect(args("use_recipe")).toEqual(["id", "pile", "process", "trackId"]);
    expect(args("link_note")).toEqual(["noteId", "taskId", "unlink"]);
  });

  it("writes as the identity behind the token: an agent's token stamps the agent, the shared secret stamps self", async () => {
    const josh = t.app.identities.self()!;

    const agent = await connect(AGENT_TOKEN);
    expect(await json(agent, "whoami", {})).toEqual({
      id: "claude",
      name: "Claude",
      kind: "agent",
      sigil: "quicksilver",
      color: "var(--ld-mercury)",
    });
    const { id, url } = await json(agent, "create_note", { title: "Drafted", body: "v1", process: "pipeline" });
    expect(url).toBe(`/note/${id}.md`);
    expect(noteOf(id)?.origin).toMatchObject({ identityId: "claude", agent: "Claude", author: null, via: "pipeline" });
    expect(noteOf(id)?.editedBy).toBe("claude");
    const made = await json(agent, "create_recipe", { title: "Steps", steps: ["a"], noteId: id });
    expect(taskOf(made.id)?.origin?.identityId).toBe("claude");
    await agent.close();

    const owner = await connect();
    expect(await json(owner, "whoami", {})).toMatchObject({ id: josh.id, kind: "person" });
    await owner.callTool({ name: "update_note", arguments: { id, body: "v2" } });
    expect(noteOf(id)?.origin?.identityId).toBe("claude"); // who made it never changes
    expect(noteOf(id)?.editedBy).toBe(josh.id);
    expect(lib().bodyOf(id)).toBe("v2");
    const read = resultText(await owner.callTool({ name: "read_note", arguments: { id } }));
    expect(read).toContain("by: Claude · edited by: Owner");
  });

  it("tells every open device about a write, the moment it lands", async () => {
    const seen: ServerMessage[] = [];
    const peer = { send: (text: string) => seen.push(JSON.parse(text) as ServerMessage) };
    t.app.hub.connect(peer);
    t.app.hub.handle(peer, JSON.stringify({ type: "hello", dbId: null, since: t.app.store.rev, open: [] }));
    seen.length = 0;

    const c = await connect();
    const { id } = await json(c, "create_note", { title: "From an AI", body: "words" });
    const docs = seen.flatMap((message) => (message.type === "changes" ? message.docs : []));
    // The card reaches every device; the text only one that has the note open.
    expect(docs.map((doc) => `${doc.collection}:${doc.id}`)).toEqual([`note:${id}`]);
    expect(docs[0]!.fields).toMatchObject({ title: "From an AI" });

    seen.length = 0;
    t.app.hub.handle(peer, JSON.stringify({ type: "open", collection: "noteBody", id }));
    seen.length = 0;
    await c.callTool({ name: "update_note", arguments: { id, body: "new words" } });
    const after = seen.flatMap((message) => (message.type === "changes" ? message.docs : []));
    expect(after.map((doc) => doc.collection).sort()).toEqual(["note", "noteBody"]);
    expect(after.find((doc) => doc.collection === "noteBody")!.fields).toMatchObject({ markdown: "new words" });
    t.app.hub.disconnect(peer);
  });

  it("moves notes around the tree, refusing loops, and deletes one with its links dropped", async () => {
    const c = await connect();
    const make = async (title: string, parentId?: string) => (await json(c, "create_note", { title, parentId })).id as string;
    const group = await make("Prompts");
    const leaf = await make("Voice");
    const inner = await make("Deep", leaf);
    await c.callTool({ name: "move_note", arguments: { id: leaf, parentId: group } });
    expect(noteOf(leaf)).toMatchObject({ parentId: group, sort: 0 });
    expect(isError(await c.callTool({ name: "move_note", arguments: { id: group, parentId: leaf } }))).toBe(true);
    expect(isError(await c.callTool({ name: "move_note", arguments: { id: group, parentId: inner } }))).toBe(true);
    expect(isError(await c.callTool({ name: "move_note", arguments: { id: group, parentId: group } }))).toBe(true);
    await c.callTool({ name: "move_note", arguments: { id: leaf, parentId: null } });
    expect(noteOf(leaf)?.parentId).toBeNull();
    await c.callTool({ name: "move_note", arguments: { id: leaf, parentId: group } });

    const recipe = await json(c, "create_recipe", { title: "Review", noteId: group, steps: [] });
    const task = await json(c, "create_task", { title: "Uses it", noteIds: [group] });
    t.write([{ collection: "focus", id: "work", set: { noteId: group } }]);
    expect(await json(c, "delete_note", { id: group })).toEqual({ id: group, deleted: true });
    expect(noteOf(group)).toBeUndefined();
    expect(t.app.store.get("noteBody", group)?.deleted).toBe(true);
    // Its child climbs up; the recipe, the task and the focus let go of it.
    expect(noteOf(leaf)?.parentId).toBeNull();
    expect(taskOf(recipe.id)).toMatchObject({ recipe: true, recipeNoteId: null });
    expect(taskOf(task.id)?.noteIds).toEqual([]);
    expect(lib().focuses.find((f) => f.id === "work")?.noteId).toBeNull();
    expect(isError(await c.callTool({ name: "delete_note", arguments: { id: group } }))).toBe(true);
  });

  it("creates a recipe with steps in its note, placed as a block, and lists it by shelf", async () => {
    const c = await connect();
    const focuses = JSON.parse(resultText(await c.callTool({ name: "list_focuses", arguments: {} }))) as Array<{
      id: string;
      name: string;
      noteId: string | null;
    }>;
    // Archived focuses are not offered.
    expect(focuses).toEqual([
      { id: "work", name: "Work", noteId: null },
      { id: "home", name: "Home", noteId: null },
    ]);
    const { id: noteId } = await json(c, "create_note", { title: "QA", body: "Before a release." });
    const made = await json(c, "create_recipe", {
      title: "Release checklist",
      description: "Every release.",
      steps: ["Smoke test", "Tag it"],
      noteId,
      trackId: "work",
    });
    expect(made).toEqual({ id: made.id, noteId, trackId: "work", placed: true });
    expect(taskOf(made.id)).toMatchObject({ recipe: true, recipeNoteId: noteId, focusId: "work", description: "Every release." });
    const steps = lib()
      .tasks.filter((task) => task.parentId === made.id)
      .sort((a, b) => a.sort - b.sort);
    expect(steps.map((task) => task.title)).toEqual(["Smoke test", "Tag it"]);
    expect(steps.every((task) => task.recipe && task.focusId === "work")).toBe(true);
    expect(lib().bodyOf(noteId)).toBe(`Before a release.\n\n[Release checklist](/recipe/${made.id})\n`);
    const listed = resultText(await c.callTool({ name: "list_recipes", arguments: {} }));
    expect(listed).toContain("# Unfiled");
    expect(listed).toContain(`- QA (${noteId})`);
    expect(listed).toContain(`  - Release checklist (${made.id}) · 2 steps`);

    expect(isError(await c.callTool({ name: "create_recipe", arguments: { title: "x", noteId: "nope" } }))).toBe(true);
    expect(isError(await c.callTool({ name: "create_recipe", arguments: { title: "x", trackId: "nope" } }))).toBe(true);
    const loose = await json(c, "create_recipe", { title: "Orphan", noteId, place: false });
    expect(loose.placed).toBe(false);
    expect(lib().bodyOf(noteId)).not.toContain(loose.id);
  });

  it("create, search, read round-trip", async () => {
    const c = await connect();
    const { id } = await json(c, "create_note", { title: "Operant conditioning", body: "Reinforcement shapes behavior." });
    expect(noteOf(id)).toBeDefined();
    expect(lib().bodyOf(id)).toBe("Reinforcement shapes behavior.");

    const found = await c.callTool({ name: "search_notes", arguments: { query: "reinforcement" } });
    expect(JSON.parse(resultText(found))).toMatchObject([{ id, title: "Operant conditioning" }]);
    expect(isError(await c.callTool({ name: "search_notes", arguments: { query: "  " } }))).toBe(true);

    const read = resultText(await c.callTool({ name: "read_note", arguments: { id } }));
    expect(read).toContain("# Operant conditioning");
    expect(read).toContain(`id: ${id}`);
    expect(read).toContain("parentId: none");
    expect(isError(await c.callTool({ name: "read_note", arguments: { id: "nope" } }))).toBe(true);
  });

  it("nests with parentId, shows the tree in list_library, and flat-reads it", async () => {
    const c = await connect();
    const group = await json(c, "create_note", { title: "Prompts" });
    const leaf = await json(c, "create_note", { title: "Voice", body: "Plain words.", parentId: group.id });
    const index = await json(c, "create_note", { title: "Work index" });
    const under = await json(c, "create_note", { title: "Roadmap", parentId: index.id });
    t.write([{ collection: "focus", id: "work", set: { noteId: index.id } }]);

    const tree = resultText(await c.callTool({ name: "list_library", arguments: {} }));
    expect(tree).toContain(`# Work\n- Work index (${index.id}) [index]\n  - Roadmap (${under.id})`);
    expect(tree).toContain("# Unfiled");
    expect(tree).toContain(`- Prompts (${group.id})`);
    expect(tree).toContain(`  - Voice (${leaf.id})`);

    const flat = resultText(await c.callTool({ name: "read_note_flat", arguments: { id: group.id } }));
    const viaHttp = await (await fetch(`${base}/note/${group.id}/flat.md`)).text();
    expect(`${flat}\n`).toBe(viaHttp);
    expect(flat).toContain("# Voice");
  });

  it("update_note merges fields; unknown ids and bad parents error", async () => {
    const c = await connect();
    const { id } = await json(c, "create_note", { title: "Draft", body: "v1" });
    const edited = await json(c, "update_note", { id, body: "v2" });
    expect(noteOf(id)).toMatchObject({ title: "Draft", editedAt: edited.editedAt });
    expect(lib().bodyOf(id)).toBe("v2");
    await c.callTool({ name: "update_note", arguments: { id, title: "Final", icon: "star" } });
    expect(noteOf(id)).toMatchObject({ title: "Final", icon: "star" });
    expect(lib().bodyOf(id)).toBe("v2");

    expect(isError(await c.callTool({ name: "update_note", arguments: { id: "nope", body: "x" } }))).toBe(true);
    expect(isError(await c.callTool({ name: "create_note", arguments: { title: "x", parentId: "nope" } }))).toBe(true);
  });
});

describe("task tools", () => {
  it("creates a family with steps and notes, lists it on the board, reads it, and edits it", async () => {
    const c = await connect();
    const self = t.app.identities.self()!;
    const { id: noteId } = await json(c, "create_note", { title: "Launch plan" });
    const made = await json(c, "create_task", {
      title: "Ship v2",
      description: "The big one.",
      trackId: "work",
      steps: ["Tag", "Deploy"],
      noteIds: [noteId],
    });
    expect(made).toEqual({ id: made.id, parentId: null, trackId: "work", pile: "queue" });
    expect(taskOf(made.id)).toMatchObject({
      description: "The big one.",
      focusId: "work",
      noteIds: [noteId],
      origin: { identityId: self.id, via: "mcp" },
    });

    const step = await json(c, "create_task", { title: "Announce", parentId: made.id });
    expect(step).toMatchObject({ parentId: made.id, trackId: "work" });

    const board = resultText(await c.callTool({ name: "list_tasks", arguments: {} }));
    expect(board).toContain("# Work");
    expect(board).toContain("## Ready");
    expect(board).toContain(`- Ship v2 (${made.id}) · 0/3 steps · 1 notes — The big one.`);
    expect(resultText(await c.callTool({ name: "list_tasks", arguments: { pile: "done" } }))).not.toContain("Ship v2");
    expect(resultText(await c.callTool({ name: "list_tasks", arguments: { trackId: "home" } }))).not.toContain("Ship v2");

    const read = await json(c, "read_task", { id: step.id });
    expect(read.id).toBe(made.id);
    expect(read.pile).toBe("queue");
    expect(read.focus).toEqual({ id: "work", name: "Work" });
    expect(read.steps.map((s: { title: string }) => s.title)).toEqual(["Tag", "Deploy", "Announce"]);
    expect(read.notes).toEqual([{ id: noteId, title: "Launch plan" }]);

    await c.callTool({ name: "update_task", arguments: { id: made.id, title: "Ship v2.0" } });
    expect(taskOf(made.id)).toMatchObject({ title: "Ship v2.0", description: "The big one." });

    expect(isError(await c.callTool({ name: "create_task", arguments: { title: "x", trackId: "nope" } }))).toBe(true);
    expect(isError(await c.callTool({ name: "create_task", arguments: { title: "x", noteIds: ["nope"] } }))).toBe(true);
    expect(isError(await c.callTool({ name: "read_task", arguments: { id: "nope" } }))).toBe(true);
  });

  it("moves families between piles and focuses, finishes and reopens, links notes, deletes", async () => {
    const c = await connect();
    const { id } = await json(c, "create_task", { title: "Tidy", trackId: "work", steps: ["a", "b"] });
    const stepsOf = () => lib().tasks.filter((task) => task.parentId === id);
    const a = stepsOf().find((task) => task.title === "a")!;

    expect(await json(c, "move_task", { id: a.id, pile: "backlog" })).toMatchObject({ id, pile: "backlog" });
    expect(stepsOf().every((task) => task.backloggedAt !== null)).toBe(true);
    expect(await json(c, "move_task", { id, trackId: null })).toMatchObject({ pile: "backlog", trackId: null });
    expect(taskOf(a.id)?.focusId).toBeNull();
    expect(await json(c, "move_task", { id, pile: "active", trackId: "home" })).toMatchObject({ pile: "active", trackId: "home" });
    expect(taskOf(id)?.startedAt).not.toBeNull();
    await json(c, "move_task", { id, pile: "queue" });

    expect(await json(c, "finish_task", { id: a.id })).toMatchObject({ id: a.id, done: true, pile: "queue" });
    expect(await json(c, "finish_task", { id })).toMatchObject({ done: true, pile: "done" });
    expect(stepsOf().find((task) => task.id !== a.id)?.completedAt).toBeNull();
    expect(await json(c, "finish_task", { id, done: false })).toMatchObject({ done: false, pile: "queue" });
    expect(taskOf(a.id)?.completedAt).not.toBeNull();

    const { id: noteId } = await json(c, "create_note", { title: "Ref" });
    expect(await json(c, "link_note", { taskId: id, noteId })).toEqual({ taskId: id, noteIds: [noteId] });
    expect(await json(c, "link_note", { taskId: id, noteId, unlink: true })).toEqual({ taskId: id, noteIds: [] });

    expect(await json(c, "delete_task", { id: a.id })).toMatchObject({ deleted: 1, noteId: null });
    expect(await json(c, "delete_task", { id })).toMatchObject({ deleted: 2 });
    expect(lib().tasks.some((task) => task.id === id || task.parentId === id)).toBe(false);
    expect(isError(await c.callTool({ name: "move_task", arguments: { id, pile: "queue" } }))).toBe(true);
  });

  it("uses a recipe once at a time, and deleting a recipe strips its block from its note", async () => {
    const c = await connect();
    const { id: noteId } = await json(c, "create_note", { title: "QA", body: "Before a release." });
    const recipe = await json(c, "create_recipe", { title: "Checklist", steps: ["Smoke", "Tag"], noteId });

    expect(isError(await c.callTool({ name: "move_task", arguments: { id: recipe.id, pile: "queue" } }))).toBe(true);
    expect(isError(await c.callTool({ name: "finish_task", arguments: { id: recipe.id } }))).toBe(true);

    const run = await json(c, "use_recipe", { id: recipe.id });
    expect(run).toMatchObject({ recipeId: recipe.id, pile: "queue" });
    expect(taskOf(run.id)).toMatchObject({ recipe: false, recipeId: recipe.id });
    expect(
      lib()
        .tasks.filter((task) => task.parentId === run.id)
        .sort((x, y) => x.sort - y.sort)
        .map((task) => task.title),
    ).toEqual(["Smoke", "Tag"]);
    expect(resultText(await c.callTool({ name: "list_recipes", arguments: {} }))).toContain("[in the queue]");
    expect(isError(await c.callTool({ name: "use_recipe", arguments: { id: recipe.id } }))).toBe(true);
    await json(c, "finish_task", { id: run.id });
    expect(isError(await c.callTool({ name: "use_recipe", arguments: { id: recipe.id } }))).toBe(false);

    expect(await json(c, "delete_task", { id: recipe.id })).toMatchObject({ deleted: 3, noteId });
    expect(lib().bodyOf(noteId)).toBe("Before a release.\n");
    expect(taskOf(recipe.id)).toBeUndefined();
    // Runs of it stay, orphaned from their recipe.
    expect(taskOf(run.id)).toBeDefined();
  });
});

it("shows project roots once and keeps a child in Studio when promoted", async () => {
  const c = await connect();
  const root = await json(c, "create_note", { title: "Design", studio: true });
  const child = await json(c, "create_note", { title: "Characters", parentId: root.id });
  const tree = resultText(await c.callTool({ name: "list_library", arguments: {} }));
  expect(tree).toContain("# Studio");
  expect(tree.match(/Characters/g)).toHaveLength(1);
  await json(c, "move_note", { id: child.id, parentId: null });
  expect(noteOf(child.id)?.studio).toBe(true);
});
