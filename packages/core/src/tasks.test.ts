import { describe, expect, it } from "vitest";
import {
  byOrder,
  byRecent,
  childTasks,
  completeTask,
  containerOf,
  dedupeTasks,
  deleteTask,
  moveTask,
  nestTask,
  openTasks,
  pileOf,
  placeTask,
  reorderTask,
  setArchived,
  setParked,
  setStarted,
  sortAtHead,
  sortAtTail,
  upsertTask,
  rootOf,
  stepCount,
  alignFamilies,
  promoteTask,
  listItemsOf,
  descriptionOf,
  spawnFamilyFromNote,
  recipesOf,
  spawnRun,
  keepAsRecipe,
  runsOf,
  openRunOf,
  bornTask,
  linkNote,
  unlinkNote,
  dropNoteLinks,
  tasksLinking,
  toggleDone,
  isRootTask,
  focusOfTask,
  taskMatches,
  familyMatches,
} from "./tasks";
import type { Focus, Task } from "./schema";
import type { NoteText } from "./notes";

function task(overrides: Partial<Task>): Task {
  return {
    id: "c1",
    focusId: "t1",
    title: "Ship the launch page",
    description: "",
    parentId: null,
    noteIds: [],
    completedAt: null,
    archivedAt: null,
    sourceNoteId: null,
    recipe: false,
    recipeId: null,
    recipeNoteId: null,
    origin: null,
    editedBy: null,
    backloggedAt: null,
    startedAt: null,
    sort: 0,
    createdAt: 0,
    editedAt: 0,
    ...overrides,
  };
}

const ids = (list: Task[]) => list.map((t) => t.id);

describe("byRecent", () => {
  it("sorts most recently edited first without touching the input", () => {
    const list = [task({ id: "a", editedAt: 1 }), task({ id: "b", editedAt: 2 })];
    expect(ids(byRecent(list))).toEqual(["b", "a"]);
    expect(ids(list)).toEqual(["a", "b"]);
  });
});

describe("byOrder", () => {
  it("orders by hand-set sort, ties newest first", () => {
    const list = [
      task({ id: "late", sort: 1, createdAt: 9 }),
      task({ id: "older", sort: 0, createdAt: 2 }),
      task({ id: "newer", sort: 0, createdAt: 5 }),
    ];
    expect(ids(byOrder(list))).toEqual(["newer", "older", "late"]);
    expect(ids(list)).toEqual(["late", "older", "newer"]);
  });

  it("holds steady when a task is renamed (editedAt moves, order does not)", () => {
    const list = [task({ id: "a", createdAt: 2 }), task({ id: "b", createdAt: 1 })];
    const renamed = list.map((t) => (t.id === "b" ? { ...t, title: "New name", editedAt: 99 } : t));
    expect(ids(byOrder(renamed))).toEqual(["a", "b"]);
  });
});

describe("containers", () => {
  it("keys top-level tasks by focus and subtasks by parent", () => {
    expect(containerOf(task({ focusId: "t1" }))).toBe("focus:t1");
    expect(containerOf(task({ focusId: null }))).toBe("focus:");
    expect(containerOf(task({ parentId: "p" }))).toBe("parent:p");
  });

  it("lands new tasks at the head or tail of their list", () => {
    const list = [task({ id: "a", sort: 2 }), task({ id: "b", sort: 5 }), task({ id: "x", focusId: "t2", sort: 9 })];
    expect(sortAtHead(list, "focus:t1")).toBe(1);
    expect(sortAtTail(list, "focus:t1")).toBe(6);
    expect(sortAtHead(list, "focus:none")).toBe(0);
    expect(sortAtTail(list, "focus:none")).toBe(0);
  });

  it("lists a parent's subtasks in order", () => {
    const list = [
      task({ id: "p" }),
      task({ id: "s2", parentId: "p", sort: 1 }),
      task({ id: "s1", parentId: "p", sort: 0 }),
      task({ id: "other" }),
    ];
    expect(ids(childTasks(list, "p"))).toEqual(["s1", "s2"]);
  });
});

describe("reorderTask", () => {
  const lane = [
    task({ id: "a", sort: 0, createdAt: 3 }),
    task({ id: "b", sort: 1, createdAt: 2 }),
    task({ id: "c", sort: 2, createdAt: 1 }),
    task({ id: "x", focusId: "t2", sort: 0 }),
    task({ id: "y", focusId: "t2", sort: 0, backloggedAt: 10 }),
  ];

  it("slots before and after the target and renumbers the list 0..n", () => {
    const before = reorderTask(lane, "c", "a", "before");
    expect(ids(byOrder(before.filter((t) => t.focusId === "t1")))).toEqual(["c", "a", "b"]);
    expect(before.find((t) => t.id === "c")!.sort).toBe(0);
    const after = reorderTask(lane, "a", "c", "after");
    expect(ids(byOrder(after.filter((t) => t.focusId === "t1")))).toEqual(["b", "c", "a"]);
  });

  it("leaves other lists and every editedAt alone", () => {
    const next = reorderTask(lane, "c", "a", "before");
    expect(next.find((t) => t.id === "x")).toBe(lane[3]);
    expect(next.every((t) => t.editedAt === 0)).toBe(true);
  });

  it("moves a task into the target's list: another focus, or a parent's subtasks", () => {
    const moved = reorderTask(lane, "a", "x", "after");
    expect(moved.find((t) => t.id === "a")!.focusId).toBe("t2");
    const withSub = [...lane, task({ id: "s", parentId: "b", backloggedAt: null })];
    const joined = reorderTask(withSub, "c", "s", "before");
    expect(joined.find((t) => t.id === "c")!.parentId).toBe("b");
    expect(ids(childTasks(joined, "b"))).toEqual(["c", "s"]);
  });

  it("lets a subtask climb out beside a top-level task", () => {
    const withSub = [...lane, task({ id: "s", parentId: "b", focusId: "t1" })];
    const out = reorderTask(withSub, "s", "a", "before");
    expect(out.find((t) => t.id === "s")!.parentId).toBeNull();
    expect(ids(byOrder(out.filter((t) => t.focusId === "t1" && t.parentId === null)))).toEqual(["s", "a", "b", "c"]);
  });

  it("carries subtasks along when their parent changes focus", () => {
    const withSub = [...lane, task({ id: "s", parentId: "a" })];
    const moved = reorderTask(withSub, "a", "x", "before");
    expect(moved.find((t) => t.id === "s")!.focusId).toBe("t2");
  });

  it("lets a parent join another task's subtasks, its own subtasks in tow", () => {
    const withSub = [...lane, task({ id: "s", parentId: "a" }), task({ id: "s2", parentId: "b", focusId: "t1" })];
    const next = reorderTask(withSub, "a", "s2", "before");
    expect(next.find((t) => t.id === "a")!.parentId).toBe("b");
    expect(next.find((t) => t.id === "s")!.parentId).toBe("a");
    expect(ids(childTasks(next, "b"))).toEqual(["a", "s2"]);
  });

  it("refuses to land beside its own subtask, on itself, or on nothing", () => {
    const withSub = [...lane, task({ id: "s", parentId: "a" }), task({ id: "ss", parentId: "s" })];
    expect(reorderTask(withSub, "a", "s", "after")).toBe(withSub);
    expect(reorderTask(withSub, "a", "ss", "before")).toBe(withSub);
    expect(reorderTask(withSub, "a", "a", "after")).toBe(withSub);
    expect(reorderTask(withSub, "a", "missing", "after")).toBe(withSub);
  });
});

describe("nestTask", () => {
  const list = [
    task({ id: "p", focusId: "t1", backloggedAt: 7 }),
    task({ id: "s", parentId: "p", sort: 3 }),
    task({ id: "a", focusId: "t2" }),
  ];

  it("makes the task the last subtask, following the parent's focus and parked state", () => {
    const next = nestTask(list, "a", "p");
    const a = next.find((t) => t.id === "a")!;
    expect(a.parentId).toBe("p");
    expect(a.focusId).toBe("t1");
    expect(a.backloggedAt).toBe(7);
    expect(ids(childTasks(next, "p"))).toEqual(["s", "a"]);
  });

  it("nests to any depth and carries a parent's subtasks along", () => {
    const deep = nestTask(list, "a", "s");
    expect(deep.find((t) => t.id === "a")!.parentId).toBe("s");
    const moved = nestTask(list, "p", "a");
    expect(moved.find((t) => t.id === "p")!.parentId).toBe("a");
    expect(moved.find((t) => t.id === "p")!.focusId).toBe("t2");
    expect(moved.find((t) => t.id === "s")!.parentId).toBe("p");
    expect(moved.find((t) => t.id === "s")!.focusId).toBe("t2");
  });

  it("never nests a task under itself or under its own subtask", () => {
    expect(nestTask(list, "a", "a")).toBe(list);
    expect(nestTask(list, "p", "s")).toBe(list);
  });
});

describe("moveTask", () => {
  const list = [
    task({ id: "p", focusId: "t1" }),
    task({ id: "s", parentId: "p", focusId: "t1" }),
    task({ id: "done", parentId: "p", focusId: "t1", completedAt: 1 }),
    task({ id: "q", focusId: "t2", sort: 4 }),
  ];

  it("parks the family in another focus's backlog, first in its list, skipping done subtasks", () => {
    const next = moveTask(list, "p", "t2", "backlog", 50);
    const p = next.find((t) => t.id === "p")!;
    expect(p.focusId).toBe("t2");
    expect(p.backloggedAt).toBe(50);
    expect(p.sort).toBe(3);
    expect(next.find((t) => t.id === "s")!.backloggedAt).toBe(50);
    expect(next.find((t) => t.id === "done")!.backloggedAt).toBeNull();
  });

  it("brings a subtask out to the top level of the queue", () => {
    const next = moveTask(list, "s", null, "queue", 50);
    const s = next.find((t) => t.id === "s")!;
    expect(s.parentId).toBeNull();
    expect(s.focusId).toBeNull();
    expect(s.backloggedAt).toBeNull();
  });
});

describe("setParked and setArchived", () => {
  const list = [
    task({ id: "p" }),
    task({ id: "s", parentId: "p" }),
    task({ id: "done", parentId: "p", completedAt: 1 }),
    task({ id: "other" }),
  ];

  it("parks the open family and unparks it together", () => {
    const parked = setParked(list, "p", 9);
    expect(parked.find((t) => t.id === "s")!.backloggedAt).toBe(9);
    expect(parked.find((t) => t.id === "done")!.backloggedAt).toBeNull();
    expect(parked.find((t) => t.id === "other")).toBe(list[3]);
    const back = setParked(parked, "p", null);
    expect(back.every((t) => t.backloggedAt === null)).toBe(true);
  });

  it("archives the family, clearing parked, and restores it", () => {
    const archived = setArchived(setParked(list, "p", 9), "p", 20);
    expect(archived.filter((t) => t.archivedAt === 20).map((t) => t.id)).toEqual(["p", "s", "done"]);
    expect(archived.every((t) => t.backloggedAt === null)).toBe(true);
    const restored = setArchived(archived, "p", null);
    expect(restored.every((t) => t.archivedAt === null)).toBe(true);
  });
});

describe("deleteTask", () => {
  it("removes the task with every subtask under it and reports what left", () => {
    const list = [
      task({ id: "p" }),
      task({ id: "s", parentId: "p" }),
      task({ id: "ss", parentId: "s" }),
      task({ id: "other" }),
    ];
    const { tasks, removed } = deleteTask(list, "p");
    expect(ids(tasks)).toEqual(["other"]);
    expect(ids(removed)).toEqual(["p", "s", "ss"]);
  });
});

describe("openTasks", () => {
  it("keeps open tasks, drops finished, archived, parked, and other focuses", () => {
    const tasks = [
      task({ id: "open" }),
      task({ id: "done", completedAt: 100 }),
      task({ id: "trashed", archivedAt: 100 }),
      task({ id: "parked", backloggedAt: 100 }),
      task({ id: "elsewhere", focusId: "t2" }),
    ];
    expect(ids(openTasks(tasks, "t1"))).toEqual(["open"]);
  });
});

describe("completeTask", () => {
  it("stamps an open task", () => {
    expect(completeTask([task({})], "c1", 500)[0]!.completedAt).toBe(500);
  });

  it("keeps the first stamp on an already-finished task", () => {
    expect(completeTask([task({ completedAt: 100 })], "c1", 500)[0]!.completedAt).toBe(100);
  });
});

describe("upsertTask", () => {
  it("appends a new task and replaces an existing one by id", () => {
    const added = upsertTask([], task({}));
    expect(added).toHaveLength(1);
    const replaced = upsertTask(added, task({ title: "Long run" }));
    expect(replaced).toHaveLength(1);
    expect(replaced[0]!.title).toBe("Long run");
  });
});

describe("dedupeTasks", () => {
  it("drops later duplicates by id, keeping the first", () => {
    const list = [task({ id: "a", title: "first" }), task({ id: "b" }), task({ id: "a", title: "dup" })];
    const out = dedupeTasks(list);
    expect(ids(out)).toEqual(["a", "b"]);
    expect(out[0]!.title).toBe("first");
  });
});

describe("pileOf", () => {
  it("reads the pile from the stamps, archived first", () => {
    expect(pileOf(task({}))).toBe("queue");
    expect(pileOf(task({ backloggedAt: 5 }))).toBe("backlog");
    expect(pileOf(task({ completedAt: 5, backloggedAt: 5 }))).toBe("done");
    expect(pileOf(task({ archivedAt: 5, completedAt: 5 }))).toBe("archived");
  });
});

describe("placeTask", () => {
  const board = () => [
    task({ id: "a", sort: 0 }),
    task({ id: "b", sort: 1 }),
    task({ id: "c", sort: 2, backloggedAt: 10 }),
    task({ id: "c1", parentId: "c", sort: 0, backloggedAt: 10 }),
    task({ id: "d", sort: 3, completedAt: 20 }),
    task({ id: "e", sort: 4, archivedAt: 30, completedAt: 20 }),
    task({ id: "x", focusId: "t2", sort: 0 }),
    task({ id: "y", focusId: "t2", sort: 0, backloggedAt: 10 }),
  ];
  const find = (list: Task[], id: string) => list.find((t) => t.id === id)!;

  it("finishes a queued task dropped in Done", () => {
    const next = placeTask(board(), "a", "done", null, 99);
    expect(find(next, "a")).toMatchObject({ completedAt: 99, backloggedAt: null, archivedAt: null });
  });

  it("reopens a done task dropped in the queue and keeps its first stamp otherwise", () => {
    const next = placeTask(board(), "d", "queue", null, 99);
    expect(find(next, "d").completedAt).toBeNull();
    const again = placeTask(board(), "d", "done", null, 99);
    expect(find(again, "d").completedAt).toBe(20);
  });

  it("restores and parks an archived task dropped in the backlog, subtasks following", () => {
    const list = [...board(), task({ id: "e1", parentId: "e", archivedAt: 30 })];
    const next = placeTask(list, "e", "backlog", null, 99);
    expect(find(next, "e")).toMatchObject({ archivedAt: null, completedAt: null, backloggedAt: 99 });
    expect(find(next, "e1")).toMatchObject({ archivedAt: null, backloggedAt: 99 });
  });

  it("archives the family when dropped in Archived", () => {
    const next = placeTask(board(), "c", "archived", null, 99);
    expect(find(next, "c")).toMatchObject({ archivedAt: 99, backloggedAt: null });
    expect(find(next, "c1")).toMatchObject({ archivedAt: 99, backloggedAt: null });
  });

  it("slots beside a neighbor from its own list", () => {
    const next = placeTask(board(), "a", "queue", { id: "b", side: "after" }, 99);
    const queue = byOrder(next.filter((t) => t.focusId === "t1" && t.parentId === null && pileOf(t) === "queue"));
    expect(ids(queue)).toEqual(["b", "a"]);
  });

  it("takes the neighbor's focus and slots there when dropped beside a root of another focus", () => {
    const next = placeTask(board(), "x", "backlog", { id: "c", side: "before" }, 99);
    const moved = find(next, "x");
    expect(moved.focusId).toBe("t1");
    expect(moved.backloggedAt).toBe(99);
    const backlog = byOrder(next.filter((t) => t.focusId === "t1" && t.parentId === null && pileOf(t) === "backlog"));
    expect(ids(backlog)).toEqual(["x", "c"]);
  });

  it("carries its steps into the neighbor's focus", () => {
    const next = placeTask(board(), "c", "queue", { id: "x", side: "after" }, 99);
    expect(find(next, "c").focusId).toBe("t2");
    expect(find(next, "c1").focusId).toBe("t2");
    expect(ids(byOrder(next.filter((t) => t.focusId === "t2" && t.parentId === null)))).toEqual(["x", "c", "y"]);
  });

  it("keeps its focus and lands first beside a neighbor that is a step", () => {
    const next = placeTask(board(), "x", "backlog", { id: "c1", side: "before" }, 99);
    const moved = find(next, "x");
    expect(moved.focusId).toBe("t2");
    expect(moved.sort).toBe(-1);
  });

  it("lands first in its list when the column is empty", () => {
    const next = placeTask(board(), "d", "backlog", null, 99);
    expect(find(next, "d").sort).toBeLessThan(find(next, "c").sort);
  });

  it("leaves the list alone for an unknown task", () => {
    const list = board();
    expect(placeTask(list, "nope", "done", null, 99)).toBe(list);
  });
});

const note = (overrides: Partial<NoteText>): NoteText => ({
  id: "n1",
  title: "QA checklist",
  body: "",
  ...overrides,
});

describe("families own their pile", () => {
  const family = [
    task({ id: "root" }),
    task({ id: "s1", parentId: "root" }),
    task({ id: "s2", parentId: "s1", completedAt: 5 }),
    task({ id: "other" }),
  ];

  it("finds the root of any member and counts the steps under it", () => {
    expect(rootOf(family, "s2")?.id).toBe("root");
    expect(rootOf(family, "root")?.id).toBe("root");
    expect(rootOf(family, "missing")).toBeUndefined();
    expect(stepCount(family, "root")).toEqual({ done: 1, open: 1, total: 2 });
    expect(stepCount(family, "other")).toEqual({ done: 0, open: 0, total: 0 });
  });

  it("parks and archives the whole family from a step's id", () => {
    const parked = setParked(family, "s2", 9);
    expect(parked.find((t) => t.id === "root")!.backloggedAt).toBe(9);
    expect(parked.find((t) => t.id === "s1")!.backloggedAt).toBe(9);
    expect(parked.find((t) => t.id === "s2")!.backloggedAt).toBeNull();
    expect(parked.find((t) => t.id === "other")!.backloggedAt).toBeNull();
    const archived = setArchived(family, "s1", 11);
    expect(archived.filter((t) => t.archivedAt === 11).map((t) => t.id)).toEqual(["root", "s1", "s2"]);
  });

  it("lands the root when a step is dropped on the board", () => {
    const next = placeTask(family, "s2", "done", null, 7);
    expect(next.find((t) => t.id === "root")!.completedAt).toBe(7);
    expect(next.find((t) => t.id === "s1")!.completedAt).toBeNull();
  });

  it("aligns steps to their root's focus, parked, and archived stamps", () => {
    const stray = [
      task({ id: "root", focusId: "t2", backloggedAt: 3 }),
      task({ id: "s1", parentId: "root", focusId: "t1", backloggedAt: null, archivedAt: 8 }),
      task({ id: "s2", parentId: "root", completedAt: 5, backloggedAt: 3 }),
    ];
    const aligned = alignFamilies(stray);
    expect(aligned[1]).toMatchObject({ focusId: "t2", backloggedAt: 3, archivedAt: null });
    expect(aligned[2]).toMatchObject({ backloggedAt: null, completedAt: 5 });
    expect(alignFamilies(aligned)).toEqual(aligned);
  });

  it("keeps identity for a list already in line", () => {
    const aligned = alignFamilies(family);
    aligned.forEach((t, i) => expect(t).toBe(family[i]));
  });

  it("lists only top-level tasks as workable", () => {
    expect(openTasks(family, "t1").map((t) => t.id)).toEqual(["root", "other"]);
  });
});

describe("promoteTask", () => {
  const family = [
    task({ id: "root", sort: 0 }),
    task({ id: "s1", parentId: "root", title: "Write the copy" }),
    task({ id: "s2", parentId: "s1" }),
    task({ id: "other", sort: 0 }),
  ];

  it("lifts a step to the top of its focus, its steps in tow", () => {
    const tasks = promoteTask(family, "s1", 20);
    const s1 = tasks.find((t) => t.id === "s1")!;
    expect(s1.parentId).toBeNull();
    expect(s1.sort).toBeLessThan(0);
    expect(tasks.find((t) => t.id === "s2")).toMatchObject({ parentId: "s1" });
  });

  it("leaves a top-level task alone", () => {
    expect(promoteTask(family, "root", 20)).toBe(family);
  });
});

describe("bornTask and note links", () => {
  it("births a root at the head of its focus, parked when born in the backlog", () => {
    const list = [task({ id: "a", sort: 0 })];
    const root = bornTask(list, { id: "b", title: "New", focusId: "t1", at: 9 });
    expect(root).toMatchObject({ parentId: null, focusId: "t1", noteIds: [], backloggedAt: null });
    expect(root.sort).toBeLessThan(0);
    const parked = bornTask(list, { id: "c", title: "Later", focusId: "t1", pile: "backlog", at: 9 });
    expect(parked.backloggedAt).toBe(9);
  });

  it("births a step at the tail of its parent's list, sharing focus and parked state", () => {
    const parent = task({ id: "p", focusId: "t2", backloggedAt: 4 });
    const list = [parent, task({ id: "s0", parentId: "p", sort: 3 })];
    const step = bornTask(list, { id: "s1", title: "Step", focusId: null, parent, at: 9 });
    expect(step).toMatchObject({ parentId: "p", focusId: "t2", backloggedAt: 4, sort: 4 });
  });

  it("links and unlinks notes once, and drops every link when a note goes", () => {
    const list = [task({ id: "a" }), task({ id: "b", noteIds: ["n1"], sourceNoteId: "n1" })];
    const linked = linkNote(linkNote(list, "a", "n1", 5), "a", "n1", 6);
    expect(linked.find((t) => t.id === "a")).toMatchObject({ noteIds: ["n1"], editedAt: 5 });
    expect(
      tasksLinking(linked, "n1")
        .map((t) => t.id)
        .sort(),
    ).toEqual(["a", "b"]);
    expect(unlinkNote(linked, "a", "n1", 7).find((t) => t.id === "a")!.noteIds).toEqual([]);
    const dropped = dropNoteLinks(linked, "n1");
    expect(dropped.every((t) => t.noteIds.length === 0 && t.sourceNoteId === null)).toBe(true);
  });
});

describe("listItemsOf", () => {
  it("reads top-level bullets, numbers, and checkboxes as plain titles", () => {
    const body = [
      "# QA",
      "Some prose.",
      "- [ ] Check the **home** page",
      "- [x] Check [pricing](https://x.test)",
      "  - nested step stays out",
      "* Run `lighthouse`",
      "1. Read the logs",
      "2) Close the tab",
      "-",
      "",
    ].join("\n");
    expect(listItemsOf(body)).toEqual([
      "Check the home page",
      "Check pricing",
      "Run lighthouse",
      "Read the logs",
      "Close the tab",
    ]);
  });
});

describe("spawnFamilyFromNote", () => {
  const source = note({ id: "qa", title: "QA checklist", body: "- Home\n- Pricing\n- Blog" });

  it("makes a root linking the source, one step per item", () => {
    const existing = [task({ id: "other", sort: 0 })];
    const { tasks, root } = spawnFamilyFromNote(existing, source, { focusId: "t1", at: 30 });
    expect(root).toMatchObject({
      title: "QA checklist",
      sourceNoteId: "qa",
      noteIds: ["qa"],
      parentId: null,
      focusId: "t1",
    });
    expect(root.sort).toBeLessThan(0);
    const steps = tasks.filter((t) => t.parentId === root.id);
    expect(steps.map((t) => t.title)).toEqual(["Home", "Pricing", "Blog"]);
    expect(steps.map((t) => t.sort)).toEqual([0, 1, 2]);
    expect(steps.every((t) => t.noteIds.length === 0 && t.sourceNoteId === null)).toBe(true);
    expect(tasks).toHaveLength(5);
  });

  it("parks the whole family when spawned into the backlog", () => {
    const { tasks } = spawnFamilyFromNote([], source, { focusId: null, pile: "backlog", at: 30 });
    expect(tasks.every((t) => t.backloggedAt === 30)).toBe(true);
  });

  it("describes the root with the note's first paragraph", () => {
    const recipe = note({ id: "r", title: "Weekly review", body: "# Review\n\nLook back, then plan.\n\n- Inbox\n- Calendar" });
    const { root } = spawnFamilyFromNote([], recipe, { focusId: null, at: 30 });
    expect(root.description).toBe("Look back, then plan.");
  });
});

describe("recipes", () => {
  const recipe = task({
    id: "r",
    title: "QA checklist",
    description: "Before every release.",
    noteIds: ["sop"],
    recipe: true,
    recipeNoteId: "sop",
    focusId: "t1",
    sort: 3,
  });
  const steps = [
    task({ id: "s2", parentId: "r", title: "Pricing", recipe: true, sort: 1 }),
    task({ id: "s1", parentId: "r", title: "Home", recipe: true, sort: 0 }),
    task({ id: "s1a", parentId: "s1", title: "Hero", recipe: true, sort: 0 }),
  ];
  const other = task({ id: "o", sort: 0 });

  it("is a pile of its own, outside the flow and the open work", () => {
    expect(pileOf(recipe)).toBe("recipe");
    expect(pileOf(task({ recipe: true, completedAt: 1 }))).toBe("recipe");
    expect(recipesOf([recipe, ...steps, other]).map((t) => t.id)).toEqual(["r"]);
    expect(openTasks([recipe, other], "t1").map((t) => t.id)).toEqual(["o"]);
    expect(alignFamilies([recipe, task({ id: "s", parentId: "r" })])[1]!.recipe).toBe(true);
    expect(bornTask([], { id: "n", title: "SOP", focusId: null, pile: "recipe", at: 1 }).recipe).toBe(true);
    expect(bornTask([], { id: "n", title: "step", focusId: null, parent: recipe, at: 1 }).recipe).toBe(true);
  });

  it("lives in a note as its SOP, and is orphaned when the note goes", () => {
    const born = bornTask([], { id: "n", title: "SOP", focusId: null, pile: "recipe", recipeNoteId: "sop", at: 1 });
    expect(born.recipeNoteId).toBe("sop");
    expect(bornTask([], { id: "s", title: "step", focusId: null, parent: born, at: 1 }).recipeNoteId).toBeNull();
    expect(bornTask([], { id: "q", title: "task", focusId: null, recipeNoteId: "sop", at: 1 }).recipeNoteId).toBeNull();
    const [orphan] = dropNoteLinks([recipe], "sop");
    expect(orphan).toMatchObject({ recipe: true, recipeNoteId: null, noteIds: [] });
  });

  it("spawnRun copies the family into the queue, remembering the recipe; the recipe stays", () => {
    const before = [recipe, ...steps, other];
    const run = spawnRun(before, "r", { at: 9 })!;
    expect(run.tasks.slice(0, before.length)).toEqual(before);
    expect(run.root).toMatchObject({
      title: "QA checklist",
      description: "Before every release.",
      noteIds: ["sop"],
      focusId: "t1",
      recipe: false,
      recipeId: "r",
      recipeNoteId: null,
      origin: null,
      editedBy: null,
      parentId: null,
      completedAt: null,
      backloggedAt: null,
      startedAt: null,
      createdAt: 9,
    });
    expect(run.root.id).not.toBe("r");
    expect(run.root.sort).toBeLessThan(0);
    const copied = run.tasks.filter((t) => t.recipeId === null && t.createdAt === 9);
    expect(copied.map((t) => t.title).sort()).toEqual(["Hero", "Home", "Pricing"]);
    const home = copied.find((t) => t.title === "Home")!;
    expect(home.parentId).toBe(run.root.id);
    expect(copied.find((t) => t.title === "Hero")!.parentId).toBe(home.id);
    expect(copied.every((t) => !t.recipe && t.focusId === "t1")).toBe(true);
    expect(pileOf(run.root)).toBe("queue");
  });

  it("spawnRun's root links the note the recipe lives in, once; an orphan's run links nothing new", () => {
    const inNote = { ...recipe, noteIds: [] };
    const run = spawnRun([inNote, ...steps], "r", { at: 9 })!;
    expect(run.root.noteIds).toEqual(["sop"]);
    expect(run.tasks.filter((t) => t.parentId === run.root.id).every((t) => t.noteIds.length === 0)).toBe(true);
    expect(spawnRun([recipe, ...steps], "r", { at: 9 })!.root.noteIds).toEqual(["sop"]);
    const orphan = { ...recipe, noteIds: ["other"], recipeNoteId: null };
    expect(spawnRun([orphan, ...steps], "r", { at: 9 })!.root.noteIds).toEqual(["other"]);
  });

  it("spawnRun lands in another focus or the backlog when asked, and refuses what is not a recipe", () => {
    const run = spawnRun([recipe, other], "r", { focusId: null, pile: "backlog", at: 9 })!;
    expect(run.root).toMatchObject({ focusId: null, backloggedAt: 9 });
    expect(pileOf(run.root)).toBe("backlog");
    expect(spawnRun([recipe, other], "o", { at: 9 })).toBeNull();
    expect(spawnRun([recipe, other], "nope", { at: 9 })).toBeNull();
  });

  it("keepAsRecipe copies a family off the board, into its first note, and makes the task its first run", () => {
    const root = task({ id: "w", title: "Weekly review", completedAt: 5, noteIds: ["how", "why"] });
    const step = task({ id: "w1", parentId: "w", title: "Inbox", completedAt: 5 });
    const { tasks, recipe: kept } = keepAsRecipe([root, step, other], "w1", 9);
    expect(kept).toMatchObject({
      title: "Weekly review",
      recipe: true,
      recipeId: null,
      recipeNoteId: "how",
      completedAt: null,
      parentId: null,
    });
    expect(keepAsRecipe([root], "w", 9, null).recipe.recipeNoteId).toBeNull();
    expect(keepAsRecipe([task({ id: "bare" })], "bare", 9).recipe.recipeNoteId).toBeNull();
    expect(tasks.find((t) => t.parentId === kept.id)).toMatchObject({ title: "Inbox", recipe: true, completedAt: null });
    expect(tasks.find((t) => t.id === "w")).toMatchObject({ recipeId: kept.id, completedAt: 5, editedAt: 9 });
    expect(tasks.find((t) => t.id === "o")).toBe(other);
    // A run already from a recipe keeps its own.
    const again = keepAsRecipe([task({ id: "x", recipeId: "elsewhere" })], "x", 9);
    expect(again.tasks.find((t) => t.id === "x")!.recipeId).toBe("elsewhere");
  });

  it("placeTask onto the shelf keeps a family as a recipe; off it, takes it back", () => {
    const root = task({ id: "d", completedAt: 5 });
    const step = task({ id: "d1", parentId: "d", completedAt: 5 });
    const shelved = placeTask([root, step], "d", "recipe", null, 9);
    expect(shelved.every((t) => t.recipe && t.completedAt === null)).toBe(true);
    const back = placeTask(shelved, "d", "queue", null, 10);
    expect(back.every((t) => !t.recipe)).toBe(true);
    expect(pileOf(back.find((t) => t.id === "d")!)).toBe("queue");
  });
});

describe("descriptionOf", () => {
  it("takes the first paragraph as plain words, skipping headings, lists, quotes, and code", () => {
    const body = [
      "# Title",
      "",
      "> a quote",
      "```",
      "not this either",
      "```",
      "- a step",
      "",
      "Do the **whole** thing [here](/note/x.md).",
      "",
      "Second paragraph.",
    ].join("\n");
    expect(descriptionOf(body)).toBe("Do the whole thing here.");
  });

  it("is empty for an all-list or blank body", () => {
    expect(descriptionOf("- one\n- two")).toBe("");
    expect(descriptionOf("")).toBe("");
  });
});

describe("runsOf and openRunOf", () => {
  const runs = [
    task({ id: "old", recipeId: "r", completedAt: 5, sort: 2 }),
    task({ id: "parked", recipeId: "r", backloggedAt: 6, sort: 1 }),
    task({ id: "live", recipeId: "r", sort: 0 }),
    task({ id: "step", parentId: "live" }),
    task({ id: "other", recipeId: "s" }),
  ];

  it("lists every root used from the recipe, in list order", () => {
    expect(runsOf(runs, "r").map((t) => t.id)).toEqual(["live", "parked", "old"]);
  });

  it("finds the queued run first, then a parked one, and nothing once all are done", () => {
    expect(openRunOf(runs, "r")?.id).toBe("live");
    expect(openRunOf(runs.filter((t) => t.id !== "live"), "r")?.id).toBe("parked");
    expect(openRunOf([runs[0]!], "r")).toBeNull();
    expect(openRunOf(runs, "none")).toBeNull();
  });
});

describe("toggleDone", () => {
  it("finishes an open task, leaving the backlog", () => {
    const parked = task({ id: "a", backloggedAt: 5 });
    const [next] = toggleDone([parked], "a", 9);
    expect(next!.completedAt).toBe(9);
    expect(next!.backloggedAt).toBeNull();
  });

  it("reopens a done task and leaves others alone", () => {
    const done = task({ id: "a", completedAt: 3 });
    const other = task({ id: "b", completedAt: 3 });
    const [a, b] = toggleDone([done, other], "a", 9);
    expect(a!.completedAt).toBeNull();
    expect(b).toBe(other);
  });
});

describe("isRootTask and focusOfTask", () => {
  it("treats a top-level task and an orphaned step as roots", () => {
    const root = task({ id: "a" });
    const step = task({ id: "b", parentId: "a" });
    const orphan = task({ id: "c", parentId: "gone" });
    expect(isRootTask([root, step, orphan], root)).toBe(true);
    expect(isRootTask([root, step, orphan], step)).toBe(false);
    expect(isRootTask([root, step, orphan], orphan)).toBe(true);
  });

  it("finds a task's focus, or null", () => {
    const focus = { id: "t1", name: "Work" } as Focus;
    expect(focusOfTask([focus], task({ focusId: "t1" }))).toBe(focus);
    expect(focusOfTask([focus], task({ focusId: "t2" }))).toBeNull();
    expect(focusOfTask([focus], task({ focusId: null }))).toBeNull();
  });
});

describe("taskMatches and familyMatches", () => {
  it("searches the title and description, blank matching all", () => {
    const t = task({ title: "Ship it", description: "the launch page" });
    expect(taskMatches(t, "")).toBe(true);
    expect(taskMatches(t, "LAUNCH")).toBe(true);
    expect(taskMatches(t, "nope")).toBe(false);
  });

  it("matches a family through its steps", () => {
    const root = task({ id: "a", title: "Release" });
    const step = task({ id: "b", parentId: "a", title: "Write the notes" });
    expect(familyMatches([root, step], root, "notes")).toBe(true);
    expect(familyMatches([root, step], root, "nothing")).toBe(false);
  });
});

describe("the Active pile", () => {
  it("pileOf reads started as active, behind parked, done, and archived", () => {
    expect(pileOf(task({ startedAt: 5 }))).toBe("active");
    expect(pileOf(task({ startedAt: 5, backloggedAt: 6 }))).toBe("backlog");
    expect(pileOf(task({ startedAt: 5, completedAt: 6 }))).toBe("done");
    expect(pileOf(task({ startedAt: 5, archivedAt: 6 }))).toBe("archived");
    expect(pileOf(task({}))).toBe("queue");
  });

  it("setStarted stamps the root, out of the backlog, and back to ready on null", () => {
    const root = task({ id: "a", backloggedAt: 3 });
    const step = task({ id: "b", parentId: "a", backloggedAt: 3 });
    const started = setStarted([root, step], "b", 9);
    expect(started.find((t) => t.id === "a")).toMatchObject({ startedAt: 9, backloggedAt: null });
    expect(started.find((t) => t.id === "b")).toMatchObject({ startedAt: null, backloggedAt: null });
    const back = setStarted(started, "a", null);
    expect(pileOf(back.find((t) => t.id === "a")!)).toBe("queue");
    const done = task({ id: "d", completedAt: 1 });
    expect(setStarted([done], "d", 9)[0]!.startedAt).toBeNull();
  });

  it("parking, finishing, and archiving take a task out of Active", () => {
    const active = task({ id: "a", startedAt: 5 });
    expect(pileOf(setParked([active], "a", 7)[0]!)).toBe("backlog");
    expect(toggleDone([active], "a", 7)[0]).toMatchObject({ completedAt: 7, startedAt: null });
    expect(setArchived([active], "a", 7)[0]).toMatchObject({ archivedAt: 7, startedAt: null });
  });

  it("placeTask lands a family in Active and out again", () => {
    const root = task({ id: "a", completedAt: 2 });
    const step = task({ id: "b", parentId: "a", completedAt: 2 });
    const landed = placeTask([root, step], "a", "active", null, 9);
    expect(landed.find((t) => t.id === "a")).toMatchObject({ startedAt: 9, completedAt: null });
    expect(landed.find((t) => t.id === "b")).toMatchObject({ startedAt: null, completedAt: 2 });
    const ready = placeTask(landed, "a", "queue", null, 10);
    expect(pileOf(ready.find((t) => t.id === "a")!)).toBe("queue");
  });

  it("moveTask keeps an active family active across focuses, and a step never carries the stamp", () => {
    const root = task({ id: "a", focusId: "t1", startedAt: 5 });
    const step = task({ id: "b", parentId: "a", focusId: "t1", startedAt: 5 });
    const moved = moveTask([root, step], "a", "t2", "active", 9);
    expect(moved.find((t) => t.id === "a")).toMatchObject({ focusId: "t2", startedAt: 5 });
    expect(moved.find((t) => t.id === "b")).toMatchObject({ focusId: "t2", startedAt: null });
    expect(alignFamilies([root, step]).find((t) => t.id === "b")!.startedAt).toBeNull();
  });

  it("openRunOf prefers the run being worked on", () => {
    const recipe = task({ id: "r", recipe: true });
    const parked = task({ id: "p", recipeId: "r", backloggedAt: 1 });
    const active = task({ id: "w", recipeId: "r", startedAt: 1 });
    expect(openRunOf([recipe, parked, active], "r")?.id).toBe("w");
  });
});
