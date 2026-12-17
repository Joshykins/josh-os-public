import { inWorkspace, linkedNoteIds, type Focus, type Note } from "@josh-os/core";
import { describe, expect, it } from "vitest";
import { withoutLeaving } from "./actions";
import { findBlocks } from "./editor/commands";
import {
  ancestors,
  buildTree,
  findNotes,
  matchScore,
  planMove,
  planRemove,
  sidebarTitle,
  sortForNew,
  timeAgo,
  visibleRows,
  type NotePatch,
} from "./model";

function note(id: string, parentId: string | null = null, sort = 0, extra: Partial<Note> = {}): Note {
  return { id, title: id, parentId, icon: null, sort, createdAt: 1, editedAt: 1, origin: null, editedBy: null, ...extra };
}

function focus(id: string, noteId: string | null, sort: number): Focus {
  return { id, name: id, color: null, icon: null, sort, noteId, archivedAt: null, createdAt: 1 };
}

/** Applies patches the way the store would, and returns the new list. */
function apply(notes: Note[], patches: NotePatch[]): Note[] {
  return notes.map((current) => {
    const patch = patches.find((candidate) => candidate.id === current.id);
    return patch ? { ...current, ...patch } : current;
  });
}

const ids = (notes: readonly Note[] | undefined) => (notes ?? []).map((item) => item.id);
const order = (notes: Note[], parent = "") => ids(buildTree(notes).children.get(parent));

describe("the tree", () => {
  it("keeps the project name out of repeated sidebar labels only", () => {
    expect(sidebarTitle("Studio - Ideas", true)).toBe("Ideas");
    expect(sidebarTitle("Studio Todos", true)).toBe("Todos");
    expect(sidebarTitle("Studio", true)).toBe("Studio");
    expect(sidebarTitle("Studio - Ideas", false)).toBe("Studio - Ideas");
  });

  it("sorts children by their place, then by most recently edited", () => {
    const notes = [note("b", null, 1), note("a", null, 0), note("old", null, 2, { editedAt: 5 }), note("new", null, 2, { editedAt: 9 })];
    expect(order(notes)).toEqual(["a", "b", "new", "old"]);
  });

  it("nests pages under their parents", () => {
    const notes = [note("root"), note("kid", "root"), note("grandkid", "kid")];
    const tree = buildTree(notes);
    expect(ids(tree.children.get("root"))).toEqual(["kid"]);
    expect(ids(ancestors(tree, "grandkid"))).toEqual(["root", "kid"]);
  });

  it("shows a page whose parent is missing at the top, so nothing is lost", () => {
    expect(order([note("orphan", "gone", 1), note("a")])).toEqual(["a", "orphan"]);
  });

  it("survives pages that claim each other as parents", () => {
    const tree = buildTree([note("a", "b"), note("b", "a"), note("c")]);
    expect(ids(tree.children.get("")).sort()).toEqual(["a", "b", "c"]);
    expect(ancestors(tree, "a").length).toBeLessThan(3);
  });

  it("puts each focus's index page first, in focus order", () => {
    const notes = [note("loose", null, 0), note("work", null, 5), note("home", null, 9)];
    const tree = buildTree(notes, [focus("f2", "work", 1), focus("f1", "home", 0)]);
    expect(ids(tree.children.get(""))).toEqual(["home", "work", "loose"]);
  });

  it("lists only what is unfolded", () => {
    const tree = buildTree([note("a"), note("a1", "a"), note("a2", "a", 1), note("b", null, 1)]);
    expect(visibleRows(tree, new Set()).map((row) => row.note.id)).toEqual(["a", "b"]);
    const open = visibleRows(tree, new Set(["a"]));
    expect(open.map((row) => [row.note.id, row.depth])).toEqual([
      ["a", 0],
      ["a1", 1],
      ["a2", 1],
      ["b", 0],
    ]);
    expect(open[0]).toMatchObject({ hasChildren: true, open: true });
  });
});

describe("moving a page", () => {
  const notes = [note("a", null, 0), note("b", null, 1), note("c", null, 2), note("a1", "a", 0), note("a2", "a", 1)];

  it("reorders among siblings", () => {
    const moved = apply(notes, planMove(buildTree(notes), "c", "a", "before"));
    expect(order(moved)).toEqual(["c", "a", "b"]);
    const back = apply(moved, planMove(buildTree(moved), "c", "b", "after"));
    expect(order(back)).toEqual(["a", "b", "c"]);
  });

  it("nests a page inside another, at the end", () => {
    const moved = apply(notes, planMove(buildTree(notes), "b", "a", "inside"));
    expect(order(moved)).toEqual(["a", "c"]);
    expect(order(moved, "a")).toEqual(["a1", "a2", "b"]);
  });

  it("lifts a page out to sit beside its old parent", () => {
    const moved = apply(notes, planMove(buildTree(notes), "a2", "a", "after"));
    expect(order(moved)).toEqual(["a", "a2", "b", "c"]);
    expect(order(moved, "a")).toEqual(["a1"]);
  });

  it("refuses to put a page inside itself or its own children", () => {
    const tree = buildTree(notes);
    expect(planMove(tree, "a", "a", "inside")).toEqual([]);
    expect(planMove(tree, "a", "a1", "inside")).toEqual([]);
    expect(planMove(tree, "a", "a2", "before")).toEqual([]);
  });

  it("writes nothing when the page is dropped where it already is", () => {
    const tree = buildTree(notes);
    expect(planMove(tree, "b", "a", "after")).toEqual([]);
    expect(planMove(tree, "b", "c", "before")).toEqual([]);
  });

  it("holds its order even when every sibling had the same place", () => {
    const flat = [note("x", null, 0, { editedAt: 3 }), note("y", null, 0, { editedAt: 2 }), note("z", null, 0, { editedAt: 1 })];
    const moved = apply(flat, planMove(buildTree(flat), "z", "x", "before"));
    expect(order(moved)).toEqual(["z", "x", "y"]);
  });

  it("puts a new page after its siblings", () => {
    const tree = buildTree(notes);
    expect(sortForNew(tree, null)).toBe(3);
    expect(sortForNew(tree, "a")).toBe(2);
    expect(sortForNew(tree, "c")).toBe(0);
  });
});

describe("removing a page", () => {
  const notes = [note("top"), note("mid", "top"), note("leaf1", "mid"), note("leaf2", "mid", 1), note("other", null, 1)];

  it("lets its children climb to where it was", () => {
    const patches = planRemove(buildTree(notes), "mid");
    expect(patches).toEqual([
      { id: "leaf1", parentId: "top" },
      { id: "leaf2", parentId: "top" },
    ]);
    expect(planRemove(buildTree(notes), "top")).toEqual([{ id: "mid", parentId: null }]);
  });

  it("shows the library as it will be while the removal can still be undone", () => {
    const shown = withoutLeaving(notes, new Set(["mid"]));
    expect(ids(shown)).toEqual(["top", "leaf1", "leaf2", "other"]);
    expect(order([...shown], "top")).toEqual(["leaf1", "leaf2"]);
    // A parent and child both leaving: the grandchildren climb past both.
    const both = withoutLeaving(notes, new Set(["top", "mid"]));
    expect(order([...both])).toEqual(["leaf1", "leaf2", "other"]);
    expect(withoutLeaving(notes, new Set())).toBe(notes);
  });
});

describe("finding", () => {
  it("ranks a whole match over a prefix over a word over a mention over scattered letters", () => {
    const scores = ["plan", "plan b", "trip plan", "explanation", "people and"].map((text) => matchScore(text, "plan"));
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(new Set(scores).size).toBe(scores.length);
    expect(matchScore("Meeting notes", "mtg")).toBeGreaterThan(0);
    expect(matchScore("Meeting notes", "xyz")).toBe(0);
    expect(matchScore("Project plan", "pro pl")).toBeGreaterThan(0);
  });

  it("finds pages by title, best first, recent first on a tie", () => {
    const notes = [
      note("1", null, 0, { title: "Groceries" }),
      note("2", null, 0, { title: "Trip to Oslo", editedAt: 5 }),
      note("3", null, 0, { title: "Trip to Rome", editedAt: 9 }),
      note("4", null, 0, { title: "Road trip" }),
    ];
    expect(ids(findNotes(notes, "trip"))).toEqual(["3", "2", "4"]);
    expect(ids(findNotes(notes, ""))).toEqual(["3", "2", "1", "4"]);
    expect(findNotes(notes, "zzz")).toEqual([]);
  });

  it("offers blocks by name or by another word for them", () => {
    expect(findBlocks("").length).toBeGreaterThan(15);
    expect(findBlocks("head").map((block) => block.key)).toEqual(["h1", "h2", "h3"]);
    expect(findBlocks("todo")[0]?.key).toBe("todo");
    expect(findBlocks("image")[0]?.key).toBe("picture");
    expect(findBlocks("mermaid").map((block) => block.key)).toContain("diagram");
    expect(findBlocks("qqqq")).toEqual([]);
  });
});

describe("links and times", () => {
  it("reads the pages a note links to, old addresses included", () => {
    const markdown = "See [A](/note/aaa), [B](https://old.example/note/bbb.md), [A again](/note/aaa) and [not a note](/file/x/y.png).";
    expect(linkedNoteIds(markdown)).toEqual(["aaa", "bbb"]);
  });

  it("says how long ago in plain words", () => {
    const now = new Date(2026, 5, 15, 12, 0, 0).getTime();
    expect(timeAgo(now - 10_000, now)).toBe("just now");
    expect(timeAgo(now - 5 * 60_000, now)).toBe("5 min ago");
    expect(timeAgo(now - 3 * 3_600_000, now)).toBe("3 hr ago");
    expect(timeAgo(now - 26 * 3_600_000, now)).toBe("yesterday");
    expect(timeAgo(now - 4 * 86_400_000, now)).toBe("4 days ago");
  });
});

describe("Studio note trees", () => {
  const root = note("root", null, 0, { studio: true });
  const notes = [root, note("page", "root"), note("child", "page"), note("other", null, 1, { studio: true })];
  it("retains membership on drag out and clears the root flag on nesting", () => {
    const promoted = apply(notes, planMove(buildTree(notes), "page", "root", "after"));
    expect(promoted[1]).toMatchObject({ parentId: null, studio: true });
    const nested = apply(promoted, planMove(buildTree(promoted), "page", "other", "inside"));
    expect(nested[1]).toMatchObject({ parentId: "other", studio: false });
  });
  it("keeps promoted children in the section during undo and after removal", () => {
    expect(withoutLeaving(notes, new Set(["root", "page"]))[0]).toMatchObject({ id: "child", parentId: null, studio: true });
    expect(planRemove(buildTree(notes), "root")).toEqual([{ id: "page", parentId: null, studio: true }]);
  });
});

describe("workspace inheritance", () => {
  const notes = [note("root", null, 0, { workspace: "work" }), note("page", "root"), note("old"),
    note("mc", null, 2, { studio: true })];
  it("combines legacy roots and keeps nested notes in one workspace", () => {
    expect(inWorkspace(notes, "all")).toEqual(notes);
    expect(inWorkspace(notes, "work").map(n => n.id)).toEqual(["root", "page"]);
    expect(inWorkspace(notes, "personal").map(n => n.id)).toEqual(["old"]);
    expect(inWorkspace(notes, "studio").map(n => n.id)).toEqual(["mc"]);
  });
  it("retains Work during undo, removal and promotion to a root", () => {
    expect(withoutLeaving(notes, new Set(["root"]))[0]?.workspace).toBe("work");
    expect(planRemove(buildTree(notes), "root")[0]?.workspace).toBe("work");
    const promoted = apply(notes, planMove(buildTree(notes), "page", "root", "after"));
    expect(promoted[1]).toMatchObject({ parentId: null, workspace: "work" });
  });
});
