import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "./app";
import { loadConfig } from "./config";
import { DocStore } from "./db";
import { FileIndex } from "./files";
import { IdentityStore } from "./identities";
import { LibraryReader } from "./library";
import { formatReport, migrate, MigrationRefused } from "./migration";

let dir: string;
let from: string;
let to: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "josh-os-migrate-"));
  from = path.join(dir, "old", "josh-os.db");
  to = path.join(dir, "new", "josh-os-v2.db");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const SAVED_AT = 9000;

// An old save holding records from every era of the old app, plus a few
// broken ones.
function oldSave(): Record<string, unknown> {
  return {
    session: { id: "s1", trackId: "t-work", presetId: "p1", candleId: null, plannedMinutes: 25, startedAt: 1, endedAt: null, status: "active" },
    tracks: [
      { id: "t-work", name: "Work", metal: "gold", sigil: null, color: null, sort: 0, kind: "goal", noteId: "n-index", archivedAt: null },
      { id: "t-art", name: "Art", metal: "mercury", sigil: "quill", color: "#b76065", sort: 1, kind: "goal", noteId: "n-gone", archivedAt: 77 },
      // The oldest tracks: no sigil, kind, noteId or archivedAt; the color names a metal.
      { id: "t-gym", name: "Gym", metal: "iron", color: "tin", sort: 2 },
      { id: "t-free", name: "Free time", metal: "tin", sort: 100, kind: "free" },
      { name: "no id" },
    ],
    presets: [{ id: "p1", trackId: "t-work", name: "Deep", rules: [{ id: "r1", matcher: "url", pattern: "x.com", action: "block" }] }],
    notes: [
      {
        id: "n-index",
        title: "Work index",
        body: "See [plan](http://old.example/note/n-plan.md) and ![pic](http://old.example/file/f1/pic.png)",
        parentId: null,
        icon: "tome",
        sort: 3,
        createdAt: 100,
        editedAt: 200,
        origin: { author: "Josh", agent: null, host: "desk", via: "desktop", identityId: "i-josh" },
        editedBy: "i-claude",
      },
      // Saved before notes had icons, origins or a sort.
      { id: "n-plan", title: "Plan", body: "words", parentId: "n-index", createdAt: 110, editedAt: 210 },
      { id: "n-lost", title: "Lost child", body: "x", parentId: "n-gone", createdAt: 120, editedAt: 120 },
      { id: "n-plan", title: "A second Plan", body: "dupe", createdAt: 1, editedAt: 1 },
      { id: "n-bad", body: "no title" },
      { id: "n-page", title: "Task page", body: "this page says something", createdAt: 130, editedAt: 130 },
      { id: "n-blank", title: "Blank page", body: "  \n", createdAt: 131, editedAt: 131 },
    ],
    candles: [
      // Today's shape.
      {
        id: "k-root",
        trackId: "t-work",
        title: "Ship",
        description: "one line",
        parentId: null,
        noteIds: ["n-plan", "n-gone"],
        sourceNoteId: null,
        recipe: false,
        recipeId: null,
        recipeNoteId: null,
        completedAt: null,
        archivedAt: null,
        backloggedAt: 500,
        startedAt: null,
        sort: 4,
        createdAt: 300,
        editedAt: 310,
        origin: { author: null, agent: "Claude", host: null, via: "mcp", identityId: "i-claude" },
        editedBy: "i-josh",
      },
      // A step that drifted from its family: wrong track, started, not parked.
      { id: "k-step", trackId: "t-art", title: "Step", parentId: "k-root", noteIds: [], startedAt: 5, createdAt: 301, editedAt: 301 },
      { id: "k-recipe", trackId: "t-work", title: "Checklist", recipe: true, recipeNoteId: "n-gone", noteIds: [], createdAt: 302, editedAt: 302 },
      { id: "k-free", trackId: "t-free", title: "Relax", noteIds: [], completedAt: 400, createdAt: 303, editedAt: 303 },
      // The era when every task had a page of its own.
      { id: "k-paged", trackId: "t-work", title: "Paged", description: "kept", noteId: "n-page", createdAt: 304, editedAt: 304 },
      { id: "k-blankpaged", trackId: "t-work", title: "Blank paged", noteId: "n-blank", createdAt: 305, editedAt: 305 },
      // The oldest: `name`, the text inline, a parent in a list that no longer exists, no editedAt.
      { id: "k-old", trackId: "t-work", name: "Old one", description: "The old body text", parentId: "list-1", createdAt: 306 },
      { id: "k-old-empty", name: "Old empty", createdAt: 307 },
      { id: "k-root", trackId: "t-work", title: "A second Ship", noteIds: [], createdAt: 1, editedAt: 1 },
      { id: "k-bad", title: "no createdAt", noteIds: [] },
    ],
    identities: [
      { id: "i-josh", name: "Josh", kind: "person", sigil: "gear", color: "gold", token: null, self: true, createdAt: 1 },
      { id: "i-claude", name: "Claude", kind: "agent", sigil: "lodestone", color: "iron", token: "tok-claude", self: false, createdAt: 2 },
    ],
  };
}

function makeOldDb(save: unknown = oldSave(), savedAt = SAVED_AT): void {
  mkdirSync(path.join(path.dirname(from), "files"), { recursive: true });
  const db = new DatabaseSync(from);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS snapshot (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS session_history (id TEXT PRIMARY KEY, track_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS rule_hits (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS note_revisions (seq INTEGER PRIMARY KEY AUTOINCREMENT, note_id TEXT NOT NULL);
  `);
  db.prepare(
    "INSERT INTO snapshot (id, json, updated_at) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at",
  ).run(JSON.stringify(save), savedAt);
  db.exec(`
    INSERT OR IGNORE INTO files VALUES ('f1', 'pic.png', 'image/png', 4, 50), ('f2', 'gone.pdf', 'application/pdf', 9, 60);
    INSERT OR IGNORE INTO session_history VALUES ('s0', 't-work'), ('s1', 't-work');
    INSERT INTO note_revisions (note_id) VALUES ('n-plan'), ('n-plan'), ('n-index');
  `);
  db.close();
  writeFileSync(path.join(path.dirname(from), "files", "f1"), Buffer.from([137, 80, 78, 71]));
}

/** Opens the migrated database the way the server reads it. */
function read<T>(fn: (store: DocStore, library: ReturnType<LibraryReader["get"]>) => T): T {
  const store = new DocStore(to);
  try {
    return fn(store, new LibraryReader(store).get());
  } finally {
    store.close();
  }
}

describe("migration", () => {
  it("brings focuses, notes, tasks, identities and files across, and leaves the rest behind", () => {
    makeOldDb();
    const report = migrate({ from, to });

    expect(report.rerun).toBe(false);
    expect(report.focuses).toEqual({ added: 3, kept: 0, replaced: 0 });
    expect(report.notes).toEqual({ added: 5, kept: 0, replaced: 0 });
    expect(report.tasks).toEqual({ added: 8, kept: 0, replaced: 0 });
    expect(report.identities).toEqual({ carried: 2, kept: 0 });
    expect(report.dropped).toEqual({ session: true, presets: 1, rules: 1, pastSessions: 2, ruleHits: 0, noteRevisions: 3 });
    expect(report.skipped).toEqual([
      { what: "note", id: "n-plan", why: "a second note with the same id" },
      { what: "note", id: "n-bad", why: expect.stringContaining("title") },
      { what: "task", id: "k-bad", why: expect.stringContaining("createdAt") },
      { what: "task", id: "k-root", why: "a second task with the same id" },
      { what: "focus", id: "t-free", why: 'the "free" track is not a focus' },
      { what: "focus", id: null, why: expect.stringContaining("id") },
    ]);

    read((store, library) => {
      expect(store.count()).toBe(3 + 5 + 5 + 8);

      // Tracks become focuses: a metal becomes its color, the mark it wore its icon.
      expect(library.focuses.sort((a, b) => a.sort - b.sort)).toEqual([
        { id: "t-work", name: "Work", color: "#D9B052", icon: "gold", sort: 0, noteId: "n-index", archivedAt: null, createdAt: 100 },
        // Its index note was gone; nothing is filed under it, so it dates from the save.
        { id: "t-art", name: "Art", color: "#b76065", icon: "quill", sort: 1, noteId: null, archivedAt: 77, createdAt: SAVED_AT },
        { id: "t-gym", name: "Gym", color: "#8FA8D4", icon: "iron", sort: 2, noteId: null, archivedAt: null, createdAt: SAVED_AT },
      ]);

      // Notes: the card and the text apart, with nothing rewritten in the text.
      expect(library.notes.map((n) => n.id).sort()).toEqual(["k-old", "n-index", "n-lost", "n-page", "n-plan"]);
      expect(library.notes.find((n) => n.id === "n-index")).toEqual({
        id: "n-index",
        title: "Work index",
        parentId: null,
        icon: "tome",
        sort: 3,
        createdAt: 100,
        editedAt: 200,
        origin: { author: "Josh", agent: null, host: "desk", via: "desktop", identityId: "i-josh" },
        editedBy: "i-claude",
      });
      expect(library.bodyOf("n-index")).toBe(
        "See [plan](http://old.example/note/n-plan.md) and ![pic](http://old.example/file/f1/pic.png)",
      );
      expect(store.get("noteBody", "n-index")?.fields).toEqual({
        id: "n-index",
        markdown: library.bodyOf("n-index"),
        editedAt: 200,
      });
      expect(library.notes.find((n) => n.id === "n-plan")).toMatchObject({ title: "Plan", parentId: "n-index", icon: null, origin: null, sort: 0 });
      expect(library.bodyOf("n-plan")).toBe("words");
      // Its parent was gone, so it stands alone rather than vanishing from the tree.
      expect(library.notes.find((n) => n.id === "n-lost")?.parentId).toBeNull();
      // The oldest task's inline text became a note carrying the task's id.
      expect(library.notes.find((n) => n.id === "k-old")).toMatchObject({ title: "Old one", createdAt: 306, editedAt: 306 });
      expect(library.bodyOf("k-old")).toBe("The old body text");

      const task = (id: string) => library.tasks.find((t) => t.id === id)!;
      expect(library.tasks.map((t) => t.id).sort()).toEqual([
        "k-blankpaged",
        "k-free",
        "k-old",
        "k-old-empty",
        "k-paged",
        "k-recipe",
        "k-root",
        "k-step",
      ]);
      expect(task("k-root")).toEqual({
        id: "k-root",
        focusId: "t-work",
        title: "Ship",
        description: "one line",
        parentId: null,
        noteIds: ["n-plan"], // the link to a note that is gone was dropped
        sourceNoteId: null,
        recipe: false,
        recipeId: null,
        recipeNoteId: null,
        completedAt: null,
        archivedAt: null,
        backloggedAt: 500,
        startedAt: null,
        sort: 4,
        createdAt: 300,
        editedAt: 310,
        origin: { author: null, agent: "Claude", host: null, via: "mcp", identityId: "i-claude" },
        editedBy: "i-josh",
      });
      // A step mirrors its root: same focus, parked with it, never "started".
      expect(task("k-step")).toMatchObject({ focusId: "t-work", parentId: "k-root", backloggedAt: 500, startedAt: null });
      // A recipe whose note is gone is an orphan, not lost.
      expect(task("k-recipe")).toMatchObject({ recipe: true, recipeNoteId: null, focusId: "t-work" });
      // A task under the free track has no focus now.
      expect(task("k-free")).toMatchObject({ focusId: null, completedAt: 400 });
      // A page that said something became a linked note; a blank one went.
      expect(task("k-paged")).toMatchObject({ noteIds: ["n-page"], description: "kept" });
      expect(task("k-blankpaged").noteIds).toEqual([]);
      // name → title; the inline text moved to a note; the old list parent is gone.
      expect(task("k-old")).toMatchObject({ title: "Old one", description: "", parentId: null, noteIds: ["k-old"], editedAt: 306 });
      expect(task("k-old-empty")).toMatchObject({ title: "Old empty", noteIds: [], focusId: null });

      // Identities keep their ids and tokens, in a table of their own.
      const identities = new IdentityStore(store.database);
      expect(identities.all()).toEqual([
        { id: "i-josh", name: "Josh", kind: "person", sigil: "gear", color: "gold", token: null, self: true, createdAt: 1 },
        { id: "i-claude", name: "Claude", kind: "agent", sigil: "lodestone", color: "iron", token: "tok-claude", self: false, createdAt: 2 },
      ]);

      // Files keep their ids, so the links inside notes still work.
      const files = new FileIndex(store.database);
      expect(files.get("f1")).toEqual({ id: "f1", name: "pic.png", mime: "image/png", size: 4, createdAt: 50 });
      expect(files.count()).toBe(2);
    });
    expect(report.files).toMatchObject({ known: 2, copied: 1, inPlace: 0, missing: [{ id: "f2", name: "gone.pdf" }] });
    expect(readFileSync(path.join(dir, "new", "files", "f1"))).toEqual(Buffer.from([137, 80, 78, 71]));

    const summary = formatReport(report);
    expect(summary).toContain("focuses     3 added");
    expect(summary).toContain("notes       5 added");
    expect(summary).toContain("tasks       8 added");
    expect(summary).toContain("identities  2 carried over");
    expect(summary).toContain("files       2 known, 1 copied to");
    expect(summary).toContain("1 missing");
    expect(summary).toContain("1 running session, 1 presets, 1 rules, 2 past sessions, 0 rule hits, 3 note revisions");
    expect(summary).toContain('focus t-free: the "free" track is not a focus');
    expect(summary).toContain("Missing file: f2 (gone.pdf)");
  });

  it("never writes to the old database", () => {
    makeOldDb();
    const before = readFileSync(from);
    migrate({ from, to });
    migrate({ from, to });
    expect(readFileSync(from).equals(before)).toBe(true);
  });

  it("is safe to run twice: what is there stays as it is, edits and deletions included", () => {
    makeOldDb();
    migrate({ from, to });
    // Life goes on in the new app: one note is renamed, one task deleted.
    const store = new DocStore(to);
    const plan = store.get("note", "n-plan")!;
    store.write([
      { collection: "note", id: "n-plan", fields: { ...plan.fields, title: "Renamed since" }, deleted: false },
      { collection: "task", id: "k-free", fields: store.get("task", "k-free")!.fields, deleted: true },
    ]);
    const rev = store.rev;
    new IdentityStore(store.database).replaceAll([
      { id: "i-josh", name: "Joshua", kind: "person", sigil: null, color: null, token: null, self: true, createdAt: 1 },
    ]);
    store.close();

    const again = migrate({ from, to });
    expect(again.rerun).toBe(true);
    expect(again.focuses).toEqual({ added: 0, kept: 3, replaced: 0 });
    expect(again.notes).toEqual({ added: 0, kept: 5, replaced: 0 });
    expect(again.tasks).toEqual({ added: 0, kept: 8, replaced: 0 });
    expect(again.identities).toEqual({ carried: 0, kept: 1 });
    expect(again.files).toMatchObject({ copied: 0, inPlace: 1 });
    expect(formatReport(again)).toContain("Already migrated; checked again");
    read((reopened, library) => {
      // Not one document was rewritten.
      expect(reopened.rev).toBe(rev);
      expect(library.notes.find((n) => n.id === "n-plan")?.title).toBe("Renamed since");
      expect(library.tasks.some((t) => t.id === "k-free")).toBe(false);
      expect(new IdentityStore(reopened.database).all().map((i) => i.name)).toEqual(["Joshua"]);
    });
  });

  it("refuses a target that already holds other documents, unless told to write over it", () => {
    makeOldDb();
    const store = new DocStore(to);
    store.write([
      { collection: "note", id: "mine", fields: { id: "mine", title: "Already here", createdAt: 1, editedAt: 1 }, deleted: false },
      { collection: "note", id: "n-plan", fields: { id: "n-plan", title: "Same id, other words", createdAt: 1, editedAt: 1 }, deleted: false },
    ]);
    store.close();

    expect(() => migrate({ from, to })).toThrow(MigrationRefused);
    expect(() => migrate({ from, to })).toThrow(/already holds 2 documents/);
    read((reopened, library) => {
      expect(reopened.count()).toBe(2);
      expect(library.notes.find((n) => n.id === "n-plan")?.title).toBe("Same id, other words");
      expect(new IdentityStore(reopened.database).all()).toEqual([]);
    });

    const forced = migrate({ from, to, force: true });
    expect(forced.notes).toEqual({ added: 4, kept: 0, replaced: 1 });
    read((_, library) => {
      expect(library.notes.find((n) => n.id === "n-plan")?.title).toBe("Plan");
      // What the old database never had is left alone.
      expect(library.notes.find((n) => n.id === "mine")?.title).toBe("Already here");
    });
  });

  it("treats a changed old database as a new source: refused, then written over with force", () => {
    makeOldDb();
    migrate({ from, to });
    const save = oldSave();
    (save.notes as { id: string; title: string }[])[1]!.title = "Plan, revised in the old app";
    makeOldDb(save, SAVED_AT + 1);

    expect(() => migrate({ from, to })).toThrow(MigrationRefused);
    const forced = migrate({ from, to, force: true });
    expect(forced.notes).toEqual({ added: 0, kept: 4, replaced: 1 });
    expect(forced.tasks).toEqual({ added: 0, kept: 8, replaced: 0 });
    read((_, library) => expect(library.notes.find((n) => n.id === "n-plan")?.title).toBe("Plan, revised in the old app"));
    // And from here the same source is recognised again.
    expect(migrate({ from, to }).rerun).toBe(true);
  });

  it("leaves files where they are when both databases share a folder, and copies when told where", () => {
    makeOldDb();
    // Hosted, the old and new database sit side by side on one volume.
    const beside = path.join(dir, "old", "josh-os-v2.db");
    const shared = migrate({ from, to: beside });
    expect(shared.files).toMatchObject({ known: 2, copied: 0, inPlace: 1, from: path.join(dir, "old", "files"), to: path.join(dir, "old", "files") });
    expect(shared.files.missing).toEqual([{ id: "f2", name: "gone.pdf" }]);
    expect(formatReport(shared)).toContain("1 left in place in");

    const elsewhere = path.join(dir, "elsewhere");
    const copied = migrate({ from, to, filesTo: elsewhere });
    expect(copied.files).toMatchObject({ copied: 1, inPlace: 0, to: elsewhere });
    expect(existsSync(path.join(elsewhere, "f1"))).toBe(true);
    expect(existsSync(path.join(dir, "new", "files"))).toBe(false);
  });

  it("says plainly why it will not run", () => {
    expect(() => migrate({ from, to })).toThrow(/there is no database at/);
    makeOldDb();
    expect(() => migrate({ from, to: from })).toThrow(/same file/);
    // The new app's own database is not an old one.
    migrate({ from, to });
    expect(() => migrate({ from: to, to: path.join(dir, "third.db") })).toThrow(/not an old josh-os database/);
    expect(existsSync(path.join(dir, "third.db"))).toBe(false);

    makeOldDb("just a string");
    expect(() => migrate({ from, to: path.join(dir, "fourth.db") })).toThrow(/not a josh-os save/);
    expect(existsSync(path.join(dir, "fourth.db"))).toBe(false);
  });

  it("reads a save from before identities, leaving the server to start with just the owner", () => {
    const save = oldSave();
    delete save.identities;
    makeOldDb(save);
    const report = migrate({ from, to });
    expect(report.identities).toEqual({ carried: 0, kept: 0 });
    expect(report.notes.added).toBe(5);
  });

  it("gives a database the server runs on: share links, files and the old tokens all work", async () => {
    makeOldDb();
    migrate({ from, to });
    const app = createApp(loadConfig({ JOSH_OS_TOKEN: "s3cret", JOSH_OS_DB: to, JOSH_OS_WEB: path.join(dir, "web") }));
    await new Promise<void>((resolve) => app.http.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(app.http.address() as AddressInfo).port}`;
    try {
      expect(await (await fetch(`${base}/note/n-plan.md`)).text()).toBe("# Plan\n\nwords\n");
      const flat = await (await fetch(`${base}/note/n-index/flat.md`)).text();
      expect(flat).toContain("# Work index");
      expect(flat).toContain("# Plan");
      // The file is found at the path the old note text links, whatever host it names.
      const file = await fetch(`${base}/file/f1/pic.png`);
      expect(file.headers.get("content-type")).toBe("image/png");
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([137, 80, 78, 71]));
      const found = await fetch(`${base}/api/search?q=words`, { headers: { authorization: "Bearer s3cret" } });
      expect(((await found.json()) as { results: { id: string }[] }).results.map((r) => r.id)).toEqual(["n-plan"]);

      const whoami = async (token: string) => {
        const client = new Client({ name: "test", version: "0.0.0" });
        await client.connect(
          new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }),
        );
        const result = (await client.callTool({ name: "whoami", arguments: {} })) as { content: { text: string }[] };
        await client.close();
        return JSON.parse(result.content[0]!.text) as { id: string; name: string };
      };
      expect(await whoami("tok-claude")).toMatchObject({ id: "i-claude", name: "Claude" });
      // The owner's secret writes as the old self, not a freshly seeded one.
      expect(await whoami("s3cret")).toMatchObject({ id: "i-josh", name: "Josh" });
      expect(app.identities.all()).toHaveLength(2);
    } finally {
      await app.close();
    }
  });
});
