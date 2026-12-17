import type { IncomingMessage, ServerResponse } from "node:http";
import { hostname } from "node:os";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import {
  activeFocuses,
  bornNote,
  bornTask,
  byPileOrder,
  byRecentNotes,
  bySort,
  childNotes,
  childTasks,
  collectReachableNotes,
  familyIds,
  focusOfNote,
  isUnderNote,
  linkNote,
  noteWorkspaces,
  newId,
  openRunOf,
  pileOf,
  placeTask,
  removeNoteChanges,
  removeTaskChanges,
  renderFlatMarkdown,
  renderNoteMarkdown,
  rootOf,
  shelveRecipes,
  spawnRun,
  stepCount,
  taskChanges,
  toggleDone,
  toOps,
  unlinkNote,
  withoutRecipeBlock,
  withRecipeBlock,
  type Change,
  type Note,
  type Origin,
  type Task,
  type TaskPile,
} from "@josh-os/core";
import type { Auth } from "./auth";
import type { SyncHub } from "./hub";
import { identityColorCss, identitySigil, originOf, type Identity, type IdentityStore } from "./identities";
import type { InboxReader } from "./inboxReader";
import type { LibraryReader } from "./library";
import { registerInboxTools } from "./mcpInbox";

// The MCP surface: AI tools connect here to read, search, and write notes
// and tasks directly. It needs a token, unlike the /note share links — it
// can write and can list everything, so "the id is the secret" does not
// apply. Every write goes through the sync hub, so open devices see it at
// once.
//
// The tools keep the names and arguments they have always had (including
// "trackId" for a focus), because other AI threads already call them.
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const SEARCH_LIMIT = 25;
const SNIPPET_CHARS = 160;

export interface McpDeps {
  hub: SyncHub;
  library: LibraryReader;
  inbox: InboxReader;
  identities: IdentityStore;
  auth: Auth;
}

/** Returns true if the request was the /mcp route (and has been handled). */
export function handleMcp(req: IncomingMessage, res: ServerResponse, deps: McpDeps): boolean {
  const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
  if (pathname !== "/mcp") return false;

  const header = req.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : null;
  // An agent's own token writes as that agent; the owner's secret writes as the owner.
  // A phone's token opens the phone routes only, never these tools.
  const known = deps.identities.byToken(token);
  const agent = known && known.kind !== "device" ? known : null;
  const owner = deps.auth.tokenMatches(token);
  if (!agent && !owner) {
    res
      .writeHead(401, { "content-type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: "unauthorized" }, id: null }));
    return true;
  }

  // Stateless transport: no standalone event stream, so only POST is served.
  if (req.method !== "POST") {
    res.writeHead(405, { allow: "POST" }).end();
    return true;
  }

  void serveMcpPost(req, res, deps, agent ?? deps.identities.self());
  return true;
}

async function serveMcpPost(
  req: IncomingMessage,
  res: ServerResponse,
  deps: McpDeps,
  identity: Identity | null,
): Promise<void> {
  let body: unknown;
  try {
    body = JSON.parse(await readBody(req, MAX_BODY_BYTES));
  } catch (error) {
    const tooLarge = error instanceof RangeError;
    res.writeHead(tooLarge ? 413 : 400, { "content-type": "text/plain" }).end(tooLarge ? "too large" : "bad json");
    return;
  }
  // Stateless: a fresh server + transport per request, torn down with it.
  const server = createMcpServer(deps, identity);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (error) {
    console.error("mcp request failed:", error);
    if (!res.headersSent) res.writeHead(500).end();
  }
}

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new RangeError("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function text(value: string): { content: Array<{ type: "text"; text: string }> } {
  return { content: [{ type: "text", text: value }] };
}

function toolError(message: string): {
  content: Array<{ type: "text"; text: string }>;
  isError: true;
} {
  return { content: [{ type: "text", text: message }], isError: true };
}

function snippetFor(body: string, query: string): string {
  const at = body.toLowerCase().indexOf(query.toLowerCase());
  const start = at < 0 ? 0 : Math.max(0, at - Math.floor(SNIPPET_CHARS / 2));
  const raw = body
    .slice(start, start + SNIPPET_CHARS)
    .replace(/\s+/g, " ")
    .trim();
  return `${start > 0 ? "…" : ""}${raw}${start + SNIPPET_CHARS < body.length ? "…" : ""}`;
}

const titled = (thing: { title: string }): string => thing.title.trim() || "untitled";

/**
 * The MCP server over the live library, writing as `identity` — the one
 * whose token opened the request (null only on a server with no
 * identities at all).
 */
export function createMcpServer(deps: McpDeps, identity: Identity | null = null): McpServer {
  const { hub, library, identities } = deps;
  const server = new McpServer({ name: "josh-os", version: "2.0.0" });

  /** Saves a set of writes and tells every open device; a refused write fails the tool. */
  const commit = (changes: Change[]): void => {
    if (changes.length === 0) return;
    const outcome = hub.apply(toOps(changes));
    if (outcome.nacked.length > 0) throw new Error(`write refused: ${outcome.nacked[0]!.reason}`);
  };

  /** What this request's writes are stamped with; `via` names the process. */
  const stamp = (via: string | undefined, fallback?: { author?: string; agent?: string }): Origin =>
    identity
      ? originOf(identity, via ?? "mcp", hostname())
      : {
          author: fallback?.author ?? null,
          agent: fallback?.agent ?? null,
          host: hostname(),
          via: via ?? "mcp",
          identityId: null,
        };

  /** The writes for an edit to a note's words: the card, and its text when that changed too. */
  const noteEdit = (note: Note, words: { title?: string; icon?: string; body?: string }, at: number): Change[] => {
    const card: Record<string, unknown> = { editedAt: at, editedBy: identity?.id ?? note.editedBy };
    if (words.title !== undefined) card.title = words.title;
    if (words.icon !== undefined) card.icon = words.icon;
    const changes: Change[] = [{ collection: "note", id: note.id, set: card }];
    if (words.body !== undefined) {
      changes.push({ collection: "noteBody", id: note.id, set: { markdown: words.body, editedAt: at } });
    }
    return changes;
  };

  server.registerTool(
    "whoami",
    {
      description:
        "The identity this token writes as: its id, name, kind (person or agent), sigil, and color. " +
        "Everything created or edited through this connection is stamped with it.",
      inputSchema: {},
    },
    () =>
      text(
        JSON.stringify(
          identity
            ? {
                id: identity.id,
                name: identity.name,
                kind: identity.kind,
                sigil: identitySigil(identity),
                color: identityColorCss(identity),
              }
            : null,
          null,
          2,
        ),
      ),
  );

  server.registerTool(
    "search_notes",
    {
      description:
        "Search library notes by title and body (case-insensitive substring). " +
        "Returns id, title, and a snippet for each match, most recently edited first.",
      inputSchema: { query: z.string() },
    },
    ({ query }) => {
      const q = query.trim().toLowerCase();
      if (q === "") return toolError("empty query");
      const view = library.get();
      const matches = byRecentNotes(view.notes)
        .filter((n) => n.title.toLowerCase().includes(q) || view.bodyOf(n.id).toLowerCase().includes(q))
        .slice(0, SEARCH_LIMIT)
        .map((n) => ({ id: n.id, title: titled(n), snippet: snippetFor(view.bodyOf(n.id), q) }));
      return text(JSON.stringify(matches, null, 2));
    },
  );

  server.registerTool(
    "read_note",
    {
      description: "Read one note as Markdown, with an id/parent/edited metadata comment.",
      inputSchema: { id: z.string() },
    },
    ({ id }) => {
      const view = library.get();
      const note = view.notes.find((n) => n.id === id);
      if (!note) return toolError(`no note with id ${id}`);
      const nameOf = (identityId: string | null) => identities.byId(identityId)?.name ?? null;
      const by = nameOf(note.origin?.identityId ?? null) ?? note.origin?.author ?? note.origin?.agent ?? "unknown";
      const editedBy = nameOf(note.editedBy);
      const meta =
        `<!-- id: ${note.id} · parentId: ${note.parentId ?? "none"} · by: ${by}` +
        `${editedBy && editedBy !== by ? ` · edited by: ${editedBy}` : ""}` +
        ` · edited: ${new Date(note.editedAt).toISOString()} -->`;
      return text(`${meta}\n${renderNoteMarkdown({ title: note.title, body: view.bodyOf(note.id) })}`);
    },
  );

  server.registerTool(
    "read_note_flat",
    {
      description:
        "Read a note plus every note reachable from it (page links and children) " +
        "as one flat Markdown document — the same output as GET /note/<id>/flat.md.",
      inputSchema: { id: z.string() },
    },
    ({ id }) => {
      const view = library.get();
      const { notes, truncated } = collectReachableNotes(id, view.notes, view.bodyOf);
      if (notes.length === 0) return toolError(`no note with id ${id}`);
      return text(renderFlatMarkdown(notes.map((n) => ({ title: n.title, body: view.bodyOf(n.id) })), truncated));
    },
  );

  server.registerTool(
    "list_library",
    {
      description:
        "The whole library as a tree: Studio, each focus, its index note, groups, and notes; " +
        "then unfiled notes. Every line carries the note id.",
      inputSchema: {},
    },
    () => {
      const { notes, focuses, tasks } = library.get();
      const lines: string[] = [];
      const listed = new Set<string>();
      const walk = (parentId: string, depth: number) => {
        for (const child of bySort(childNotes(notes, parentId))) {
          if (listed.has(child.id)) continue;
          listed.add(child.id);
          lines.push(`${"  ".repeat(depth)}- ${titled(child)} (${child.id})`);
          walk(child.id, depth + 1);
        }
      };
      const project = bySort(notes.filter((n) => n.parentId === null && n.studio));
      if (project.length) {
        lines.push("# Studio");
        for (const root of project) {
          listed.add(root.id);
          lines.push(`- ${titled(root)} (${root.id})`);
          walk(root.id, 1);
        }
        lines.push("");
      }
      for (const focus of activeFocuses(focuses)) {
        lines.push(`# ${focus.name}`);
        const index = focus.noteId ? notes.find((n) => n.id === focus.noteId) : undefined;
        if (index && !listed.has(index.id)) {
          listed.add(index.id);
          lines.push(`- ${titled(index)} (${index.id}) [index]`);
          walk(index.id, 1);
        }
        // Notes a focus's tasks link belong to it through the task, not the tree.
        for (const task of tasks.filter((t) => t.focusId === focus.id)) {
          for (const noteId of task.noteIds) {
            const note = notes.find((n) => n.id === noteId);
            if (note && !listed.has(note.id)) {
              listed.add(note.id);
              lines.push(`- ${titled(note)} (${note.id}) [task]`);
              walk(note.id, 1);
            }
          }
        }
        lines.push("");
      }
      const unfiled = notes.filter((n) => !listed.has(n.id) && n.parentId === null);
      if (unfiled.length > 0) {
        lines.push("# Unfiled");
        for (const note of unfiled) {
          listed.add(note.id);
          lines.push(`- ${titled(note)} (${note.id})`);
          walk(note.id, 1);
        }
      }
      return text(lines.join("\n").trim());
    },
  );

  server.registerTool(
    "create_note",
    {
      description:
        "Create a library note. Optional parentId nests it under another note " +
        "(a focus index note or a group). The note is stamped with the identity this " +
        "token writes as (see whoami); process names the pipeline or code path making " +
        "the call. Returns the new id and share path.",
      inputSchema: {
        title: z.string(),
        body: z.string().default(""),
        parentId: z.string().optional(),
        studio: z.boolean().optional().describe("File a new root in Studio. Children follow their parent."),
        icon: z.string().optional(),
        agent: z.string().optional(),
        author: z.string().optional(),
        process: z.string().optional(),
      },
    },
    ({ title, body, parentId, studio, icon, agent, author, process }) => {
      const { notes } = library.get();
      if (parentId !== undefined && !notes.some((n) => n.id === parentId)) {
        return toolError(`no note with id ${parentId} to nest under`);
      }
      const now = Date.now();
      const note = bornNote({ title, parentId, icon, at: now, origin: stamp(process, { author, agent }) });
      if (studio && !parentId) note.studio = true;
      const { id, ...card } = note;
      commit([
        { collection: "note", id, set: card },
        { collection: "noteBody", id, set: { markdown: body, editedAt: now } },
      ]);
      return text(JSON.stringify({ id, url: `/note/${id}.md` }));
    },
  );

  server.registerTool(
    "list_focuses",
    {
      description:
        "The focuses (goal tracks) with their ids and index note ids — what create_recipe and " +
        "the Library's tree are organized by.",
      inputSchema: {},
    },
    () => {
      const focuses = activeFocuses(library.get().focuses).map((f) => ({ id: f.id, name: f.name, noteId: f.noteId }));
      return text(JSON.stringify(focuses, null, 2));
    },
  );

  server.registerTool(
    "move_note",
    {
      description:
        "Move a note under another note (a focus index note or a group), or to the library's " +
        "root with parentId null. It lands last among its new siblings. A pure move: content " +
        "and edited time stay as they are.",
      inputSchema: { id: z.string(), parentId: z.string().nullable() },
    },
    ({ id, parentId }) => {
      const { notes } = library.get();
      if (!notes.some((n) => n.id === id)) return toolError(`no note with id ${id}`);
      if (parentId !== null) {
        if (!notes.some((n) => n.id === parentId)) return toolError(`no note with id ${parentId} to move under`);
        if (parentId === id || isUnderNote(notes, parentId, id))
          return toolError("a note cannot move under itself or under one of its own descendants");
      }
      const siblings = parentId === null ? notes.filter((n) => n.parentId === null) : childNotes(notes, parentId);
      const sort = siblings.filter((n) => n.id !== id).length;
      const scope = parentId === null ? noteWorkspaces(notes).get(id) : null;
      const studio = scope === "studio";
      const workspace = scope === "work" ? scope : null;
      commit([{ collection: "note", id, set: { parentId, sort, studio, workspace } }]);
      return text(JSON.stringify({ id, parentId }));
    },
  );

  server.registerTool(
    "delete_note",
    {
      description:
        "Delete a note forever. Notes nested under it climb up to where it was; tasks that " +
        "linked it keep working without the link; a recipe that lived in it is orphaned, not deleted.",
      inputSchema: { id: z.string() },
    },
    ({ id }) => {
      const view = library.get();
      if (!view.notes.some((n) => n.id === id)) return toolError(`no note with id ${id}`);
      commit(removeNoteChanges(view, id));
      return text(JSON.stringify({ id, deleted: true }));
    },
  );

  // ---- Tasks. Recipes stay with list_recipes / create_recipe; the rest
  // work the board — the piles a family moves through.

  // Ready first (the queue, as the board names it), then what is being worked on.
  const BOARD_PILES: Exclude<TaskPile, "recipe">[] = ["queue", "active", "backlog", "done", "archived"];
  const PILE_HEAD: Record<Exclude<TaskPile, "recipe">, string> = {
    queue: "Ready",
    active: "Active",
    backlog: "Backlog",
    done: "Done",
    archived: "Archived",
  };
  /** Where a recipe's open run stands, for a tool's words. */
  const runState = (run: Task): string =>
    pileOf(run) === "active" ? "in progress" : pileOf(run) === "queue" ? "in the queue" : "in the backlog";
  const focusName = (focusId: string | null): string =>
    focusId === null ? "No focus" : (library.get().focuses.find((f) => f.id === focusId)?.name ?? "Unknown focus");

  server.registerTool(
    "list_recipes",
    {
      description:
        "The recipes — presets of tasks — shelved the way the Library is: focus by focus, each " +
        "note that has recipes, then the notes outside every focus, then the orphans (no note). " +
        "Every line carries the recipe id, its step count, and whether a run of it is out.",
      inputSchema: {},
    },
    () => {
      const { notes, tasks, focuses } = library.get();
      const lines: string[] = [];
      let lastHead = "";
      for (const shelf of shelveRecipes(tasks, notes, focuses)) {
        const focus = shelf.focusId !== null ? focuses.find((f) => f.id === shelf.focusId) : undefined;
        const head = shelf.note === null ? "# Orphaned" : focus ? `# ${focus.name}` : "# Unfiled";
        if (head !== lastHead) {
          if (lines.length > 0) lines.push("");
          lines.push(head);
          lastHead = head;
        }
        if (shelf.note) {
          const path = [...shelf.path, shelf.note].map(titled).join(" › ");
          lines.push(`- ${path} (${shelf.note.id})`);
        }
        for (const recipe of shelf.recipes) {
          const steps = stepCount(tasks, recipe.id).total;
          const run = openRunOf(tasks, recipe.id);
          const state = run ? ` [${runState(run)}]` : "";
          lines.push(`${shelf.note ? "  " : ""}- ${titled(recipe)} (${recipe.id}) · ${steps} steps${state}`);
        }
      }
      return text(lines.join("\n").trim() || "No recipes yet.");
    },
  );

  server.registerTool(
    "create_recipe",
    {
      description:
        "Create a recipe: a preset of a task (a checklist, a procedure) to use again and again. " +
        "Give its steps in order. With noteId it lives in that note — under the note's focus " +
        "unless trackId says otherwise — and, unless place is false, is placed at the end of the " +
        "note's text as a block. Without noteId it is orphaned (still usable from the Workbench). " +
        "Returns the new id. process names the pipeline or code path making the call.",
      inputSchema: {
        title: z.string(),
        description: z.string().optional(),
        steps: z.array(z.string()).default([]),
        noteId: z.string().optional(),
        trackId: z.string().nullable().optional(),
        place: z.boolean().optional(),
        process: z.string().optional(),
      },
    },
    ({ title, description, steps, noteId, trackId, place, process }) => {
      const view = library.get();
      const { notes, tasks, focuses } = view;
      const note = noteId !== undefined ? notes.find((n) => n.id === noteId) : undefined;
      if (noteId !== undefined && !note) return toolError(`no note with id ${noteId}`);
      const focus = trackId !== undefined ? trackId : note ? focusOfNote(note, notes, focuses, tasks) : null;
      if (focus !== null && !focuses.some((f) => f.id === focus)) return toolError(`no focus with id ${focus}`);
      const at = Date.now();
      const origin = stamp(process);
      const root: Task = {
        ...bornTask(tasks, {
          id: newId(),
          title,
          focusId: focus,
          pile: "recipe",
          recipeNoteId: note?.id ?? null,
          origin,
          at,
        }),
        description: description ?? "",
      };
      let next = [...tasks, root];
      for (const step of steps) {
        next = [...next, bornTask(next, { id: newId(), title: step, focusId: focus, parent: root, origin, at })];
      }
      const placed = note !== undefined && place !== false;
      commit([
        ...taskChanges(tasks, next),
        ...(placed ? noteEdit(note!, { body: withRecipeBlock(view.bodyOf(note!.id), title, root.id) }, at) : []),
      ]);
      return text(JSON.stringify({ id: root.id, noteId: note?.id ?? null, trackId: focus, placed }));
    },
  );

  server.registerTool(
    "update_note",
    {
      description: "Update a note's title, body, and/or icon. Omitted fields keep their value.",
      inputSchema: {
        id: z.string(),
        title: z.string().optional(),
        body: z.string().optional(),
        icon: z.string().optional(),
      },
    },
    ({ id, title, body, icon }) => {
      const note = library.get().notes.find((n) => n.id === id);
      if (!note) return toolError(`no note with id ${id}`);
      const now = Date.now();
      commit(noteEdit(note, { title, body, icon }, now));
      return text(JSON.stringify({ id, editedAt: now }));
    },
  );

  /** One task family as plain data: the root, its steps as a tree, its notes by title. */
  const taskView = (root: Task) => {
    const { tasks, notes } = library.get();
    const steps = (parentId: string): unknown[] =>
      childTasks(tasks, parentId).map((s) => ({
        id: s.id,
        title: s.title,
        done: s.completedAt !== null,
        steps: steps(s.id),
      }));
    const count = stepCount(tasks, root.id);
    return {
      id: root.id,
      title: root.title,
      description: root.description,
      pile: pileOf(root),
      focus: { id: root.focusId, name: focusName(root.focusId) },
      steps: steps(root.id),
      stepsDone: count.done,
      stepsTotal: count.total,
      notes: root.noteIds.map((id) => ({ id, title: notes.find((n) => n.id === id)?.title.trim() || "untitled" })),
      recipeId: root.recipeId,
      sourceNoteId: root.sourceNoteId,
      createdAt: new Date(root.createdAt).toISOString(),
      completedAt: root.completedAt === null ? null : new Date(root.completedAt).toISOString(),
    };
  };

  server.registerTool(
    "list_tasks",
    {
      description:
        "The Workbench board: every task family, focus by focus, in its pile — queue (shown as " +
        "Ready: open, not yet started), active (being worked on), backlog, done, archived — in " +
        "board order. Each line carries the task id, steps done of total, " +
        "and the count of linked notes. Filter by trackId (null for tasks outside every focus) " +
        "and/or pile. Recipes are not tasks; see list_recipes.",
      inputSchema: {
        trackId: z.string().nullable().optional(),
        pile: z.enum(["queue", "active", "backlog", "done", "archived"]).optional(),
      },
    },
    ({ trackId, pile }) => {
      const { tasks, focuses } = library.get();
      const roots = tasks.filter((t) => !t.recipe && rootOf(tasks, t.id)?.id === t.id);
      const lanes: Array<string | null> = [...activeFocuses(focuses).map((f) => f.id), null];
      const lines: string[] = [];
      for (const focus of lanes) {
        if (trackId !== undefined && trackId !== focus) continue;
        const mine = roots.filter((t) => t.focusId === focus);
        if (mine.length === 0 && focus === null) continue;
        lines.push(`# ${focusName(focus)}`);
        for (const p of BOARD_PILES) {
          if (pile !== undefined && pile !== p) continue;
          const inPile = mine.filter((t) => pileOf(t) === p);
          if (inPile.length === 0) continue;
          lines.push(`## ${PILE_HEAD[p]}`);
          for (const t of byPileOrder(p, inPile)) {
            const count = stepCount(tasks, t.id);
            const steps = count.total > 0 ? ` · ${count.done}/${count.total} steps` : "";
            const linked = t.noteIds.length > 0 ? ` · ${t.noteIds.length} notes` : "";
            const desc = t.description.trim() ? ` — ${t.description.trim()}` : "";
            lines.push(`- ${titled(t)} (${t.id})${steps}${linked}${desc}`);
          }
        }
        lines.push("");
      }
      return text(lines.join("\n").trim() || "No tasks.");
    },
  );

  server.registerTool(
    "read_task",
    {
      description:
        "Read one task family as JSON: the root's title, description, pile, focus, its steps as " +
        "a tree with done marks, and the notes it links. A step's id reads its root's family.",
      inputSchema: { id: z.string() },
    },
    ({ id }) => {
      const root = rootOf(library.get().tasks, id);
      if (!root) return toolError(`no task with id ${id}`);
      return text(JSON.stringify(taskView(root), null, 2));
    },
  );

  server.registerTool(
    "create_task",
    {
      description:
        "Create a task on the Workbench: a root first in the queue (Ready; or the backlog) of a focus, with " +
        "ordered steps and linked notes; or, with parentId, one step at the tail of that task's " +
        "steps (it takes the parent's focus and pile). Returns the new id. process names the " +
        "pipeline or code path making the call.",
      inputSchema: {
        title: z.string(),
        description: z.string().optional(),
        trackId: z.string().nullable().optional(),
        pile: z.enum(["queue", "backlog"]).optional(),
        steps: z.array(z.string()).default([]),
        noteIds: z.array(z.string()).default([]),
        parentId: z.string().optional(),
        process: z.string().optional(),
      },
    },
    ({ title, description, trackId, pile, steps, noteIds, parentId, process }) => {
      const { tasks, notes, focuses } = library.get();
      const parent = parentId !== undefined ? tasks.find((t) => t.id === parentId) : undefined;
      if (parentId !== undefined && !parent) return toolError(`no task with id ${parentId} to step under`);
      const focus = parent ? parent.focusId : (trackId ?? null);
      if (focus !== null && !focuses.some((f) => f.id === focus)) return toolError(`no focus with id ${focus}`);
      const missing = noteIds.filter((n) => !notes.some((note) => note.id === n));
      if (missing.length > 0) return toolError(`no note with id ${missing[0]}`);
      const at = Date.now();
      const origin = stamp(process);
      const root: Task = {
        ...bornTask(tasks, { id: newId(), title, focusId: focus, parent, pile: pile ?? "queue", noteIds, origin, at }),
        description: description ?? "",
      };
      let next = [...tasks, root];
      for (const step of steps) {
        next = [...next, bornTask(next, { id: newId(), title: step, focusId: focus, parent: root, origin, at })];
      }
      commit(taskChanges(tasks, next));
      return text(JSON.stringify({ id: root.id, parentId: parent?.id ?? null, trackId: focus, pile: pileOf(root) }));
    },
  );

  server.registerTool(
    "update_task",
    {
      description: "Update a task's title and/or description. Omitted fields keep their value.",
      inputSchema: { id: z.string(), title: z.string().optional(), description: z.string().optional() },
    },
    ({ id, title, description }) => {
      const task = library.get().tasks.find((t) => t.id === id);
      if (!task) return toolError(`no task with id ${id}`);
      const now = Date.now();
      const set: Record<string, unknown> = { editedAt: now, editedBy: identity?.id ?? task.editedBy };
      if (title !== undefined) set.title = title;
      if (description !== undefined) set.description = description;
      commit([{ collection: "task", id, set }]);
      return text(JSON.stringify({ id, editedAt: now }));
    },
  );

  server.registerTool(
    "move_task",
    {
      description:
        "Move a task family on the board: to a pile (queue — Ready —, active — being worked on —, backlog, done, archived) and/or to a " +
        "focus (trackId; null takes it out of every focus). It lands first in its new list. A " +
        "step's id moves its whole family. Recipes do not move; use use_recipe.",
      inputSchema: {
        id: z.string(),
        pile: z.enum(["queue", "active", "backlog", "done", "archived"]).optional(),
        trackId: z.string().nullable().optional(),
      },
    },
    ({ id, pile, trackId }) => {
      const { tasks, focuses } = library.get();
      const root = rootOf(tasks, id);
      if (!root) return toolError(`no task with id ${id}`);
      if (root.recipe) return toolError(`${root.id} is a recipe; use use_recipe to put a run of it on the board`);
      if (trackId !== undefined && trackId !== null && !focuses.some((f) => f.id === trackId))
        return toolError(`no focus with id ${trackId}`);
      const at = Date.now();
      const family = familyIds(tasks, root.id);
      const refocused =
        trackId === undefined ? tasks : tasks.map((t) => (family.has(t.id) ? { ...t, focusId: trackId } : t));
      const target = (pile ?? pileOf(root)) as TaskPile;
      const next = placeTask(refocused, root.id, target, null, at);
      commit(taskChanges(tasks, next));
      const moved = next.find((t) => t.id === root.id)!;
      return text(JSON.stringify({ id: root.id, pile: pileOf(moved), trackId: moved.focusId }));
    },
  );

  server.registerTool(
    "finish_task",
    {
      description:
        "Finish a task (done true, the default) or reopen it (done false). A root finishes " +
        "its family — open steps stay open, so the record shows what was skipped — and moves to " +
        "Done; reopened, it returns to the queue (Ready). A step just takes its own done mark.",
      inputSchema: { id: z.string(), done: z.boolean().default(true) },
    },
    ({ id, done }) => {
      const { tasks } = library.get();
      const task = tasks.find((t) => t.id === id);
      if (!task) return toolError(`no task with id ${id}`);
      if (task.recipe) return toolError(`${id} is a recipe; recipes are never finished`);
      const at = Date.now();
      const isRoot = rootOf(tasks, id)?.id === id;
      const next = isRoot
        ? placeTask(tasks, id, done ? "done" : "queue", null, at)
        : (task.completedAt !== null) === done
          ? tasks
          : toggleDone(tasks, id, at);
      commit(taskChanges(tasks, next));
      const after = next.find((t) => t.id === id)!;
      return text(JSON.stringify({ id, done: after.completedAt !== null, pile: pileOf(rootOf(next, id)!) }));
    },
  );

  server.registerTool(
    "delete_task",
    {
      description:
        "Delete a task forever, with every step under it. A step's id deletes just that step " +
        "(and its own steps). Deleting a recipe also takes its block out of the note it lived in.",
      inputSchema: { id: z.string() },
    },
    ({ id }) => {
      const view = library.get();
      const task = view.tasks.find((t) => t.id === id);
      if (!task) return toolError(`no task with id ${id}`);
      const at = Date.now();
      const removed = removeTaskChanges(view.tasks, id);
      const home = task.recipe && task.recipeNoteId ? view.notes.find((n) => n.id === task.recipeNoteId) : undefined;
      const body = home ? view.bodyOf(home.id) : "";
      const cleaned = home ? withoutRecipeBlock(body, id) : body;
      const unplaced = home !== undefined && cleaned !== body;
      commit([...removed, ...(unplaced ? noteEdit(home, { body: cleaned }, at) : [])]);
      const deleted = removed.filter((change) => change.delete).length;
      return text(JSON.stringify({ id, deleted, noteId: unplaced ? home.id : null }));
    },
  );

  server.registerTool(
    "link_note",
    {
      description:
        "Link a library note to a task (its reference, the page it writes into), or unlink one " +
        "with unlink true. The note's page then lists the task.",
      inputSchema: { taskId: z.string(), noteId: z.string(), unlink: z.boolean().default(false) },
    },
    ({ taskId, noteId, unlink }) => {
      const { tasks, notes } = library.get();
      if (!tasks.some((t) => t.id === taskId)) return toolError(`no task with id ${taskId}`);
      if (!unlink && !notes.some((n) => n.id === noteId)) return toolError(`no note with id ${noteId}`);
      const at = Date.now();
      const next = unlink ? unlinkNote(tasks, taskId, noteId, at) : linkNote(tasks, taskId, noteId, at);
      commit(taskChanges(tasks, next));
      return text(JSON.stringify({ taskId, noteIds: next.find((t) => t.id === taskId)!.noteIds }));
    },
  );

  server.registerTool(
    "use_recipe",
    {
      description:
        "Use a recipe: a fresh run of it — the family copied, every step open, linking the note " +
        "the recipe lives in — first in the queue (or backlog) of the recipe's own focus unless " +
        "trackId says otherwise. The recipe stays as it is. Refused while a run of it is still " +
        "out; finish or archive that one first.",
      inputSchema: {
        id: z.string(),
        trackId: z.string().nullable().optional(),
        pile: z.enum(["queue", "backlog"]).optional(),
        process: z.string().optional(),
      },
    },
    ({ id, trackId, pile, process }) => {
      const { tasks, focuses } = library.get();
      const recipe = tasks.find((t) => t.id === id && t.recipe && t.parentId === null);
      if (!recipe) return toolError(`no recipe with id ${id}`);
      if (trackId !== undefined && trackId !== null && !focuses.some((f) => f.id === trackId))
        return toolError(`no focus with id ${trackId}`);
      const open = openRunOf(tasks, id);
      if (open) return toolError(`a run of this recipe is already ${runState(open)}: ${open.id}`);
      const at = Date.now();
      const run = spawnRun(tasks, id, { focusId: trackId, pile, origin: stamp(process), at });
      if (!run) return toolError(`no recipe with id ${id}`);
      commit(taskChanges(tasks, run.tasks));
      return text(JSON.stringify({ id: run.root.id, recipeId: id, trackId: run.root.focusId, pile: pileOf(run.root) }));
    },
  );

  registerInboxTools(server, { inbox: deps.inbox, identity, commit, stamp });

  return server;
}
