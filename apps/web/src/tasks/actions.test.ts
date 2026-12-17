import { describe, expect, it, vi } from "vitest";
import { pileOf, type Task } from "@josh-os/core";
import { SyncStore } from "../sync/store";
import {
  addStep,
  addTask,
  archiveTask,
  dropTask,
  liftStep,
  moveStep,
  nestStep,
  newRecipe,
  openRun,
  parkTask,
  queueTask,
  refocusTask,
  removeTask,
  restoreTask,
  runRecipe,
  setDone,
  startTask,
} from "./actions";
import { indexTasks, sectionsOf, stepsOf } from "./model";

const get = (store: SyncStore, id: string): Task => store.get("task", id)!;
const pile = (store: SyncStore, id: string): string => pileOf(get(store, id));
const stepTitles = (store: SyncStore, id: string): string[] => stepsOf(indexTasks(store.list("task")), id).map((step) => step.title);
const nextTitles = (store: SyncStore): string[] => sectionsOf(indexTasks(store.list("task")), [], null).next.map((task) => task.title);

describe("adding", () => {
  it("puts a new task first in Next, under the chosen focus", () => {
    const store = new SyncStore();
    addTask(store, "first", "work");
    const second = addTask(store, "second", "work");
    expect(get(store, second)).toMatchObject({ title: "second", focusId: "work", parentId: null });
    expect(pile(store, second)).toBe("queue");
    expect(nextTitles(store)).toEqual(["second", "first"]);
  });

  it("adds steps at the end, or right after another step", () => {
    const store = new SyncStore();
    const task = addTask(store, "task", "work");
    const one = addStep(store, task, "one")!;
    addStep(store, task, "three");
    addStep(store, task, "two", one);
    expect(stepTitles(store, task)).toEqual(["one", "two", "three"]);
    expect(get(store, one).focusId).toBe("work");
    expect(addStep(store, "nowhere", "lost")).toBeNull();
  });

  it("wakes the screen once per action, however many tasks it touches", () => {
    const store = new SyncStore();
    const task = addTask(store, "task", null);
    addStep(store, task, "one");
    addStep(store, task, "two");
    const woke = vi.fn();
    store.subscribe("task", woke);
    parkTask(store, task);
    expect(woke).toHaveBeenCalledTimes(1);
    expect(store.list("task").every((item) => item.backloggedAt !== null)).toBe(true);
  });
});

describe("finishing", () => {
  it("finishes a task into Done and reopens it into Next", () => {
    const store = new SyncStore();
    const task = addTask(store, "task", null);
    const step = addStep(store, task, "step")!;
    startTask(store, task);
    setDone(store, task, true);
    expect(pile(store, task)).toBe("done");
    expect(get(store, task).startedAt).toBeNull();
    expect(get(store, step).startedAt).toBeNull();
    setDone(store, task, false);
    expect(pile(store, task)).toBe("queue");
  });

  it("ticking a step never moves the task", () => {
    const store = new SyncStore();
    const task = addTask(store, "task", null);
    const step = addStep(store, task, "only step")!;
    startTask(store, task);
    setDone(store, step, true);
    expect(get(store, step).completedAt).not.toBeNull();
    expect(pile(store, task)).toBe("active");
    setDone(store, step, false);
    expect(get(store, step).completedAt).toBeNull();
    expect(pile(store, task)).toBe("active");
  });
});

describe("moving between Now, Next and Later", () => {
  it("starts, parks, queues, archives and restores a task with its steps", () => {
    const store = new SyncStore();
    const task = addTask(store, "task", null);
    const step = addStep(store, task, "step")!;
    startTask(store, task);
    expect(pile(store, task)).toBe("active");
    parkTask(store, task);
    expect(pile(store, task)).toBe("backlog");
    expect(get(store, step).backloggedAt).not.toBeNull();
    queueTask(store, task);
    expect(pile(store, task)).toBe("queue");
    expect(get(store, step).backloggedAt).toBeNull();
    startTask(store, task);
    queueTask(store, task);
    expect(pile(store, task)).toBe("queue");
    archiveTask(store, task);
    expect(pile(store, task)).toBe("archived");
    expect(get(store, step).archivedAt).not.toBeNull();
    restoreTask(store, task);
    expect(pile(store, task)).toBe("queue");
  });

  it("drops a task beside a neighbour, or at the top of a part", () => {
    const store = new SyncStore();
    const c = addTask(store, "c", "work");
    const b = addTask(store, "b", "work");
    const a = addTask(store, "a", "work");
    expect(nextTitles(store)).toEqual(["a", "b", "c"]);
    dropTask(store, a, "next", { id: c, side: "after" });
    expect(nextTitles(store)).toEqual(["b", "c", "a"]);
    dropTask(store, a, "next", { id: b, side: "before" });
    expect(nextTitles(store)).toEqual(["a", "b", "c"]);
    dropTask(store, b, "now", null);
    expect(pile(store, b)).toBe("active");
    dropTask(store, c, "later", null);
    expect(pile(store, c)).toBe("backlog");
    dropTask(store, c, "next", { id: a, side: "before" });
    expect(pile(store, c)).toBe("queue");
    expect(nextTitles(store)).toEqual(["c", "a"]);
  });

  it("takes the focus of the neighbour it is dropped beside, steps included", () => {
    const store = new SyncStore();
    const gym = addTask(store, "gym task", "gym");
    const work = addTask(store, "work task", "work");
    const step = addStep(store, work, "step")!;
    dropTask(store, work, "next", { id: gym, side: "after" });
    expect(get(store, work).focusId).toBe("gym");
    expect(get(store, step).focusId).toBe("gym");
  });

  it("moves a task and its steps to another focus", () => {
    const store = new SyncStore();
    const task = addTask(store, "task", "work");
    const step = addStep(store, task, "step")!;
    startTask(store, task);
    refocusTask(store, task, "gym");
    expect(get(store, task).focusId).toBe("gym");
    expect(get(store, step).focusId).toBe("gym");
    expect(pile(store, task)).toBe("active");
  });
});

describe("steps", () => {
  it("reorders steps, tucks one inside another, and lifts it out again", () => {
    const store = new SyncStore();
    const task = addTask(store, "task", null);
    const one = addStep(store, task, "one")!;
    const two = addStep(store, task, "two")!;
    const three = addStep(store, task, "three")!;
    moveStep(store, three, one, "before");
    expect(stepTitles(store, task)).toEqual(["three", "one", "two"]);
    nestStep(store, two, one);
    expect(stepTitles(store, task)).toEqual(["three", "one"]);
    expect(stepTitles(store, one)).toEqual(["two"]);
    liftStep(store, two);
    expect(stepTitles(store, task)).toEqual(["three", "one", "two"]);
    // A task's own steps stay steps: lifting one of them does nothing.
    liftStep(store, three);
    expect(get(store, three).parentId).toBe(task);
  });

  it("removes a step with what is inside it, and can put it all back", () => {
    const store = new SyncStore();
    const task = addTask(store, "task", null);
    const one = addStep(store, task, "one")!;
    const inner = addStep(store, one, "inner")!;
    const undo = removeTask(store, one);
    expect(store.get("task", one)).toBeNull();
    expect(store.get("task", inner)).toBeNull();
    undo();
    expect(get(store, one).title).toBe("one");
    expect(get(store, inner).parentId).toBe(one);
  });
});

describe("recipes", () => {
  it("makes an empty recipe that lives in a note, under that note's focus", () => {
    const store = new SyncStore();
    store.set("note", "n1", { title: "Routines", createdAt: 1, editedAt: 1 });
    store.set("focus", "gym", { name: "Gym", noteId: "n1", createdAt: 1 });
    const recipe = newRecipe(store, "n1");
    expect(get(store, recipe)).toMatchObject({ recipe: true, recipeNoteId: "n1", focusId: "gym", title: "" });
    expect(pile(store, recipe)).toBe("recipe");
  });

  it("drops a fresh copy into Next, one copy at a time", () => {
    const store = new SyncStore();
    store.set("note", "n1", { title: "Routines", createdAt: 1, editedAt: 1 });
    const recipe = newRecipe(store, "n1");
    store.set("task", recipe, { title: "Morning" });
    addStep(store, recipe, "Stretch");
    addStep(store, recipe, "Coffee");

    const run = runRecipe(store, recipe)!;
    expect(get(store, run)).toMatchObject({ title: "Morning", recipe: false, recipeId: recipe, noteIds: ["n1"] });
    expect(pile(store, run)).toBe("queue");
    expect(stepTitles(store, run)).toEqual(["Stretch", "Coffee"]);
    // The recipe itself is untouched.
    expect(stepTitles(store, recipe)).toEqual(["Stretch", "Coffee"]);
    expect(pile(store, recipe)).toBe("recipe");

    expect(openRun(store, recipe)?.id).toBe(run);
    expect(runRecipe(store, recipe)).toBeNull();

    setDone(store, run, true);
    expect(openRun(store, recipe)).toBeNull();
    expect(runRecipe(store, recipe)).not.toBeNull();
  });

  it("leaves a recipe's steps unticked", () => {
    const store = new SyncStore();
    const recipe = newRecipe(store, null);
    const step = addStep(store, recipe, "step")!;
    setDone(store, step, true);
    expect(get(store, step).completedAt).toBeNull();
  });
});
