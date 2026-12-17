import { describe, expect, it } from "vitest";
import { applyOp } from "./merge";
import { changesBetween, removeNoteChanges, removeTaskChanges, taskChanges, toOps } from "./changes";
import {
  bornNote,
  byRecentNotes,
  bySort,
  childNotes,
  collectReachableNotes,
  dropNoteFromFocuses,
  focusOfNote,
  focusOfRecipe,
  isUnderNote,
  linkedNoteIds,
  recipeBlockIds,
  removeNote,
  renderFlatMarkdown,
  renderNoteMarkdown,
  shelveRecipes,
  withoutRecipeBlock,
  withRecipeBlock,
} from "./notes";
import type { Focus, Note, Task } from "./schema";
import { placeTask } from "./tasks";

const note = (overrides: Partial<Note>): Note => ({
  id: "n1",
  title: "Operant conditioning",
  parentId: null,
  icon: null,
  sort: 0,
  createdAt: 0,
  editedAt: 0,
  origin: null,
  editedBy: null,
  ...overrides,
});

const task = (overrides: Partial<Task>): Task => ({
  id: "c1",
  focusId: null,
  title: "Ship it",
  description: "",
  parentId: null,
  noteIds: [],
  sourceNoteId: null,
  recipe: false,
  recipeId: null,
  recipeNoteId: null,
  completedAt: null,
  archivedAt: null,
  backloggedAt: null,
  startedAt: null,
  sort: 0,
  createdAt: 0,
  editedAt: 0,
  origin: null,
  editedBy: null,
  ...overrides,
});

const focus = (overrides: Partial<Focus>): Focus => ({
  id: "t1",
  name: "Work",
  color: null,
  icon: null,
  sort: 0,
  noteId: null,
  archivedAt: null,
  createdAt: 0,
  ...overrides,
});

/** Bodies kept beside the cards, the way a caller would hold them. */
const bodies = (map: Record<string, string>) => (id: string) => map[id] ?? "";

describe("recipe blocks", () => {
  it("finds the recipe blocks placed in a body, in order, deduped, and nothing else", () => {
    const body = [
      "Before a release:",
      "",
      "[Release checklist](/recipe/abc)",
      "",
      "See [the note](http://h/note/n1.md) and [again](/recipe/abc), then [smoke](/recipe/def).",
      "/recipe/loose in prose is not a block.",
    ].join("\n");
    expect(recipeBlockIds(body)).toEqual(["abc", "def"]);
    expect(recipeBlockIds("")).toEqual([]);
  });

  it("places a block at the end of the text and takes it back out", () => {
    const placed = withRecipeBlock("Intro.\n", "Release [v2]", "abc");
    expect(placed).toBe("Intro.\n\n[Release  v2](/recipe/abc)\n");
    expect(withRecipeBlock("", "", "abc")).toBe("[recipe](/recipe/abc)\n");
    expect(withoutRecipeBlock(placed, "abc")).toBe("Intro.\n");
    expect(withoutRecipeBlock(placed, "other")).toBe(placed);
  });
});

describe("shelveRecipes", () => {
  const recipe = (id: string, recipeNoteId: string | null, sort = 0): Task =>
    task({ id, title: id, recipe: true, recipeNoteId, sort });

  it("shelves by the library's tree: focus by focus, notes in sidebar order, then unfiled, then the orphans", () => {
    const notes = [
      note({ id: "index", title: "Work" }),
      note({ id: "deploys", title: "Deploys", parentId: "index", sort: 1 }),
      note({ id: "onboarding", title: "Onboarding", parentId: "index", sort: 0 }),
      note({ id: "deep", title: "Rollback", parentId: "deploys" }),
      note({ id: "loose", title: "Loose" }),
    ];
    const focuses = [focus({ id: "t1", noteId: "index" })];
    const tasks = [
      recipe("r-deep", "deep"),
      recipe("r-deploy", "deploys"),
      recipe("r-onboard", "onboarding"),
      recipe("r-loose", "loose"),
      recipe("r-orphan", null),
      recipe("r-gone", "missing"),
      task({ id: "not-a-recipe" }),
    ];
    const shelves = shelveRecipes(tasks, notes, focuses);
    expect(shelves.map((s) => [s.note?.id ?? null, s.focusId, s.recipes.map((r) => r.id)])).toEqual([
      ["onboarding", "t1", ["r-onboard"]],
      ["deploys", "t1", ["r-deploy"]],
      ["deep", "t1", ["r-deep"]],
      ["loose", null, ["r-loose"]],
      [null, null, ["r-gone", "r-orphan"]],
    ]);
    expect(shelves[2]!.path.map((n) => n.id)).toEqual(["deploys"]);
  });

  it("is empty without recipes, and never loops on a cycle", () => {
    expect(shelveRecipes([], [note({})], [])).toEqual([]);
    const looped = [note({ id: "a", parentId: "b" }), note({ id: "b", parentId: "a" })];
    expect(shelveRecipes([recipe("r", "a")], looped, []).map((s) => s.note?.id)).toEqual(["a"]);
  });
});

describe("note list helpers", () => {
  it("byRecentNotes sorts most recently edited first", () => {
    const list = [note({ id: "old", editedAt: 1 }), note({ id: "new", editedAt: 9 })];
    expect(byRecentNotes(list).map((n) => n.id)).toEqual(["new", "old"]);
  });

  it("bySort orders by hand-set sort, then most recently edited", () => {
    const list = [
      note({ id: "b", sort: 1, editedAt: 5 }),
      note({ id: "a", sort: 0, editedAt: 1 }),
      note({ id: "c", sort: 1, editedAt: 9 }),
    ];
    expect(bySort(list).map((n) => n.id)).toEqual(["a", "c", "b"]);
  });

  it("childNotes lists a note's children in list order", () => {
    const list = [note({ id: "p" }), note({ id: "x", parentId: "p" }), note({ id: "y", parentId: "p" }), note({ id: "z" })];
    expect(childNotes(list, "p").map((n) => n.id)).toEqual(["x", "y"]);
  });

  it("knows what sits under what, even through a cycle", () => {
    const list = [note({ id: "p" }), note({ id: "c", parentId: "p" }), note({ id: "g", parentId: "c" })];
    expect(isUnderNote(list, "g", "p")).toBe(true);
    expect(isUnderNote(list, "p", "g")).toBe(false);
    const looped = [note({ id: "a", parentId: "b" }), note({ id: "b", parentId: "a" })];
    expect(isUnderNote(looped, "a", "nowhere")).toBe(false);
  });

  it("bornNote makes a blank note under a parent, stamped with who made it", () => {
    const origin = { author: "josh", agent: null, host: null, via: "web", identityId: "me" };
    const born = bornNote({ id: "x", parentId: "p", at: 7, origin });
    expect(born).toMatchObject({ id: "x", title: "", parentId: "p", createdAt: 7, editedAt: 7, editedBy: "me" });
    expect(bornNote({ at: 1 }).parentId).toBeNull();
    expect(bornNote({ at: 1 }).id).not.toBe("");
  });
});

describe("linkedNoteIds", () => {
  it("extracts ids from page-link destinations, with or without .md, any host", () => {
    const body = "See [a](http://localhost:4400/note/abc.md), [b](https://x.example/note/def) and [c](/note/g-h_1.md).";
    expect(linkedNoteIds(body)).toEqual(["abc", "def", "g-h_1"]);
  });

  it("strips query strings and fragments before matching", () => {
    expect(linkedNoteIds("[a](/note/abc.md?x=1#top)")).toEqual(["abc"]);
  });

  it("ignores bare /note/ paths in prose and non-note links, dedupes, keeps order", () => {
    const body = "/note/loose is prose. [x](https://example.com) [a](/note/b) [again](/note/b.md) [c](/note/a)";
    expect(linkedNoteIds(body)).toEqual(["b", "a"]);
  });
});

describe("collectReachableNotes", () => {
  const list = [
    note({ id: "root" }),
    note({ id: "linked" }),
    note({ id: "child", parentId: "root" }),
    note({ id: "deep" }),
    note({ id: "island" }),
  ];
  const bodyOf = bodies({ root: "[l](/note/linked.md) [gone](/note/missing)", linked: "[d](/note/deep) [back](/note/root)" });

  it("follows page links and children breadth-first, visiting each note once", () => {
    const found = collectReachableNotes("root", list, bodyOf);
    expect(found.notes.map((n) => n.id)).toEqual(["root", "linked", "child", "deep"]);
    expect(found.truncated).toBe(false);
  });

  it("returns empty for an unknown root", () => {
    expect(collectReachableNotes("nope", list, bodyOf)).toEqual({ notes: [], truncated: false });
  });

  it("truncates at the limit and says so", () => {
    const found = collectReachableNotes("root", list, bodyOf, 2);
    expect(found.notes.map((n) => n.id)).toEqual(["root", "linked"]);
    expect(found.truncated).toBe(true);
  });
});

describe("flat markdown rendering", () => {
  it("renders a titled note with a heading and an untitled note as body alone", () => {
    expect(renderNoteMarkdown({ title: " Title ", body: "Body." })).toBe("# Title\n\nBody.");
    expect(renderNoteMarkdown({ title: "  ", body: "Body." })).toBe("Body.");
  });

  it("joins notes with rules and appends a truncation footer when cut short", () => {
    const flat = renderFlatMarkdown([{ title: "A", body: "a" }, { title: "", body: "b" }], true);
    expect(flat).toBe("# A\n\na\n\n---\n\nb\n\n---\n\n<!-- truncated: 500-note limit -->");
  });
});

describe("focusOfNote", () => {
  const notes = [
    note({ id: "index" }),
    note({ id: "group", parentId: "index" }),
    note({ id: "leaf", parentId: "group" }),
    note({ id: "tasked" }),
    note({ id: "alone" }),
  ];
  const focuses = [focus({ id: "t1", noteId: "index" }), focus({ id: "t2", noteId: "alone", archivedAt: 5 })];
  const tasks = [task({ id: "c1", focusId: "t9", noteIds: ["tasked"] })];

  it("resolves through the parent chain to the focus index note", () => {
    expect(focusOfNote(notes[2]!, notes, focuses, tasks)).toBe("t1");
    expect(focusOfNote(notes[0]!, notes, focuses, tasks)).toBe("t1");
  });

  it("falls back to the owning task's focus, then to none; an archived focus does not count", () => {
    expect(focusOfNote(notes[3]!, notes, focuses, tasks)).toBe("t9");
    expect(focusOfNote(notes[4]!, notes, focuses, tasks)).toBeNull();
  });

  it("survives a parent cycle", () => {
    const looped = [note({ id: "a", parentId: "b" }), note({ id: "b", parentId: "a" })];
    expect(focusOfNote(looped[0]!, looped, focuses, [])).toBeNull();
  });

  it("a recipe follows its note's focus; an orphan keeps its own", () => {
    const homed = task({ id: "r1", recipe: true, recipeNoteId: "leaf", focusId: "elsewhere" });
    const orphan = task({ id: "r2", recipe: true, focusId: "t7" });
    expect(focusOfRecipe(homed, notes, focuses, tasks)).toBe("t1");
    expect(focusOfRecipe(orphan, notes, focuses, tasks)).toBe("t7");
  });
});

describe("removing a note", () => {
  it("drops the note and lifts its children to its parent", () => {
    const list = [note({ id: "top" }), note({ id: "mid", parentId: "top" }), note({ id: "kid", parentId: "mid" })];
    const next = removeNote(list, "mid");
    expect(next.map((n) => [n.id, n.parentId])).toEqual([
      ["top", null],
      ["kid", "top"],
    ]);
    expect(removeNote(list, "nope")).toBe(list);
  });

  it("clears the pointer on any focus that had it, and leaves the rest alone", () => {
    const list = [focus({ id: "t1", noteId: "n1" }), focus({ id: "t2", noteId: "n2" })];
    expect(dropNoteFromFocuses(list, "n1").map((f) => f.noteId)).toEqual([null, "n2"]);
    expect(dropNoteFromFocuses(list, "nope")).toBe(list);
  });

  it("becomes the few writes that undo every trace of it", () => {
    const library = {
      notes: [note({ id: "top" }), note({ id: "mid", parentId: "top" }), note({ id: "kid", parentId: "mid" })],
      focuses: [focus({ id: "t1", noteId: "mid" })],
      tasks: [
        task({ id: "c1", noteIds: ["mid", "top"], sourceNoteId: "mid" }),
        task({ id: "r1", recipe: true, recipeNoteId: "mid" }),
        task({ id: "c2" }),
      ],
    };
    expect(removeNoteChanges(library, "mid")).toEqual([
      { collection: "note", id: "kid", set: { parentId: "top" } },
      { collection: "note", id: "mid", delete: true },
      { collection: "noteBody", id: "mid", delete: true },
      { collection: "task", id: "c1", set: { noteIds: ["top"], sourceNoteId: null } },
      { collection: "task", id: "r1", set: { recipeNoteId: null } },
      { collection: "focus", id: "t1", set: { noteId: null } },
    ]);
    expect(removeNoteChanges(library, "nope")).toEqual([]);
  });
});

describe("changesBetween", () => {
  it("writes only what a rule changed, field by field", () => {
    const before = [task({ id: "root", startedAt: 3 }), task({ id: "step", parentId: "root" }), task({ id: "other" })];
    const after = placeTask(before, "root", "done", null, 50);
    expect(taskChanges(before, after)).toEqual([
      { collection: "task", id: "root", set: { completedAt: 50, startedAt: null, sort: -1 } },
    ]);
    expect(taskChanges(before, before)).toEqual([]);
  });

  it("writes a new document whole, deletes a missing one, and survives the real merge", () => {
    const fresh = task({ id: "new", title: "Fresh", createdAt: 4, editedAt: 4 });
    const changes = changesBetween("task", [task({ id: "gone" })], [fresh]);
    expect(changes[0]).toMatchObject({ collection: "task", id: "new" });
    expect(changes[1]).toEqual({ collection: "task", id: "gone", delete: true });

    const ops = toOps(changes);
    expect(new Set(ops.map((op) => op.opId)).size).toBe(2);
    const made = applyOp("task", null, ops[0]!);
    expect(made).toEqual({ ok: true, fields: fresh, deleted: false });
    expect(ops[1]).toMatchObject({ id: "gone", delete: true });
  });

  it("deletes a task with every step under it", () => {
    const list = [task({ id: "root" }), task({ id: "s1", parentId: "root" }), task({ id: "s2", parentId: "s1" }), task({ id: "x" })];
    expect(removeTaskChanges(list, "root").map((c) => [c.id, c.delete])).toEqual([
      ["root", true],
      ["s1", true],
      ["s2", true],
    ]);
  });
});
