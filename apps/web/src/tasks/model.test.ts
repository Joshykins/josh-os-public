import { describe, expect, it } from "vitest";
import type { Focus, Task } from "@josh-os/core";
import { clearedToday, indexTasks, liveFocuses, progressOf, sectionOf, sectionsOf, stepsOf } from "./model";

function task(id: string, extra: Partial<Task> = {}): Task {
  return {
    id,
    focusId: null,
    title: id,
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
    createdAt: 1,
    editedAt: 1,
    origin: null,
    editedBy: null,
    ...extra,
  };
}

function focus(id: string, sort: number, extra: Partial<Focus> = {}): Focus {
  return { id, name: id, color: null, icon: null, sort, noteId: null, archivedAt: null, createdAt: 1, ...extra };
}

const ids = (tasks: Task[]): string[] => tasks.map((item) => item.id);

describe("indexTasks", () => {
  it("separates tasks that stand alone from steps, and keeps steps in order", () => {
    const index = indexTasks([
      task("a"),
      task("a2", { parentId: "a", sort: 2 }),
      task("a1", { parentId: "a", sort: 1 }),
      task("b"),
    ]);
    expect(ids(index.roots)).toEqual(["a", "b"]);
    expect(ids(stepsOf(index, "a"))).toEqual(["a1", "a2"]);
    expect(stepsOf(index, "b")).toEqual([]);
  });

  it("treats a step whose task is gone as a task of its own", () => {
    const index = indexTasks([task("lost", { parentId: "nowhere" })]);
    expect(ids(index.roots)).toEqual(["lost"]);
  });
});

describe("progressOf", () => {
  it("counts steps inside steps", () => {
    const index = indexTasks([
      task("a"),
      task("s1", { parentId: "a", completedAt: 5 }),
      task("s2", { parentId: "a" }),
      task("s2a", { parentId: "s2", completedAt: 5 }),
      task("s2b", { parentId: "s2" }),
    ]);
    expect(progressOf(index, "a")).toEqual({ done: 2, total: 4 });
    expect(progressOf(index, "s2")).toEqual({ done: 1, total: 2 });
    expect(progressOf(index, "s1")).toEqual({ done: 0, total: 0 });
  });

  it("counts once per index, and afresh when the tasks change", () => {
    const before = [task("a"), task("s1", { parentId: "a" }), task("s2", { parentId: "a" })];
    const index = indexTasks(before);
    const first = progressOf(index, "a");
    expect(first).toEqual({ done: 0, total: 2 });
    // Asked again about the same list, it hands back the count it already has.
    expect(progressOf(index, "a")).toBe(first);

    // A step ticked makes a new list, and a new index never answers with the old count.
    const after = indexTasks(before.map((item) => (item.id === "s1" ? { ...item, completedAt: 5 } : item)));
    expect(progressOf(after, "a")).toEqual({ done: 1, total: 2 });
    expect(progressOf(index, "a")).toEqual({ done: 0, total: 2 });
  });

  it("survives steps that point at each other", () => {
    const index = indexTasks([task("a"), task("x", { parentId: "y" }), task("y", { parentId: "x" }), task("s", { parentId: "a" })]);
    expect(progressOf(index, "a")).toEqual({ done: 0, total: 1 });
    expect(progressOf(index, "x")).toEqual({ done: 0, total: 1 });
  });
});

describe("sectionOf", () => {
  it("names the part of the screen a task belongs to", () => {
    expect(sectionOf(task("a"))).toBe("next");
    expect(sectionOf(task("a", { startedAt: 1 }))).toBe("now");
    expect(sectionOf(task("a", { backloggedAt: 1 }))).toBe("later");
    expect(sectionOf(task("a", { completedAt: 1, startedAt: 1 }))).toBe("done");
    expect(sectionOf(task("a", { archivedAt: 1, completedAt: 1 }))).toBe("archived");
    expect(sectionOf(task("a", { recipe: true }))).toBe("recipe");
  });
});

describe("sectionsOf", () => {
  const focuses = [focus("work", 1), focus("gym", 0), focus("old", 2, { archivedAt: 9 })];
  const tasks = [
    task("w2", { focusId: "work", sort: 2 }),
    task("w1", { focusId: "work", sort: 1 }),
    task("g1", { focusId: "gym", sort: 5 }),
    task("loose", { sort: 9 }),
    task("o1", { focusId: "old" }),
    task("doing", { focusId: "work", startedAt: 3 }),
    task("parked", { focusId: "gym", backloggedAt: 3 }),
    task("done-old", { focusId: "work", completedAt: 10 }),
    task("done-new", { focusId: "gym", completedAt: 20 }),
    task("gone", { focusId: "gym", archivedAt: 30, completedAt: 5 }),
    task("recipe", { focusId: "gym", recipe: true }),
    task("step", { parentId: "w1", focusId: "work" }),
  ];
  const index = indexTasks(tasks);

  it("sorts every standing task into its part of the screen", () => {
    const all = sectionsOf(index, focuses, null);
    expect(ids(all.now)).toEqual(["doing"]);
    expect(ids(all.later)).toEqual(["parked"]);
    expect(ids(all.archived)).toEqual(["gone"]);
    expect(ids(all.recipes)).toEqual(["recipe"]);
  });

  it("shows open work focus by focus in hand-set order: unfocused first, retired focuses last", () => {
    expect(ids(sectionsOf(index, focuses, null).next)).toEqual(["loose", "g1", "w1", "w2", "o1"]);
  });

  it("shows finished work most recent first", () => {
    expect(ids(sectionsOf(index, focuses, null).done)).toEqual(["done-new", "done-old"]);
  });

  it("narrows to one focus", () => {
    const work = sectionsOf(index, focuses, "work");
    expect(ids(work.next)).toEqual(["w1", "w2"]);
    expect(ids(work.now)).toEqual(["doing"]);
    expect(ids(work.done)).toEqual(["done-old"]);
    expect(work.later).toEqual([]);
    expect(work.recipes).toEqual([]);
  });

  it("never lists a step as a task", () => {
    const all = sectionsOf(index, focuses, null);
    expect(Object.values(all).flat().some((item) => item.id === "step")).toBe(false);
  });
});

describe("liveFocuses", () => {
  it("drops focuses no longer in use and keeps the rest in order", () => {
    expect(liveFocuses([focus("b", 2), focus("x", 0, { archivedAt: 1 }), focus("a", 1)]).map((item) => item.id)).toEqual(["a", "b"]);
  });
});

describe("clearedToday", () => {
  it("counts tasks finished since midnight, not steps and not recipes", () => {
    const now = new Date(2026, 5, 10, 15, 0, 0);
    const morning = new Date(2026, 5, 10, 8, 0, 0).getTime();
    const yesterday = new Date(2026, 5, 9, 23, 0, 0).getTime();
    const index = indexTasks([
      task("today", { completedAt: morning }),
      task("yesterday", { completedAt: yesterday }),
      task("open"),
      task("step", { parentId: "open", completedAt: morning }),
    ]);
    expect(clearedToday(index, now)).toBe(1);
  });
});
