// Everything the app does to tasks. Each action runs the same rule the AI
// tools run (from @josh-os/core) on the whole list, then writes only what
// the rule changed — as one step, so the screen settles once.
import {
  bornTask,
  familyIds,
  focusOfNote,
  moveTask,
  nestTask,
  newId,
  openRunOf,
  pileOf,
  placeTask,
  removeTaskChanges,
  reorderTask,
  rootOf,
  setArchived,
  setParked,
  setStarted,
  sortAtHead,
  containerOf,
  spawnRun,
  taskChanges,
  toggleDone,
  type Origin,
  type Task,
} from "@josh-os/core";
import type { SyncStore } from "../sync/store";
import { PILE_OF_SECTION, type Section } from "./model";

const WEB_ORIGIN: Origin = { author: "Owner", agent: null, host: null, via: "web", identityId: null };

/** The address that opens a task in place on the tasks screen. */
export const taskPath = (id: string): string => `#/tasks/${id}`;

export function openTask(id: string): void {
  location.hash = taskPath(id);
}

/** Runs a list-in, list-out rule and writes the difference. */
function rule(store: SyncStore, change: (tasks: Task[]) => Task[]): void {
  const before = store.list("task");
  const after = change(before);
  if (after !== before) store.apply(taskChanges(before, after));
}

// --- making ----------------------------------------------------------------------

/** A new task, first in Next under `focusId`. Returns its id. */
export function addTask(store: SyncStore, title: string, focusId: string | null): string {
  const id = newId();
  rule(store, (tasks) => [...tasks, bornTask(tasks, { id, title, focusId, origin: WEB_ORIGIN, at: Date.now() })]);
  return id;
}

/** A new step, last inside `parentId` (or right after `afterId`). Returns its id, or null if the parent is gone. */
export function addStep(store: SyncStore, parentId: string, title: string, afterId: string | null = null): string | null {
  const id = newId();
  let made = false;
  rule(store, (tasks) => {
    const parent = tasks.find((task) => task.id === parentId);
    if (!parent) return tasks;
    made = true;
    const born = bornTask(tasks, { id, title, focusId: parent.focusId, parent, origin: WEB_ORIGIN, at: Date.now() });
    const next = [...tasks, born];
    return afterId !== null && next.some((task) => task.id === afterId) ? reorderTask(next, id, afterId, "after") : next;
  });
  return made ? id : null;
}

// --- words -----------------------------------------------------------------------

export function renameTask(store: SyncStore, id: string, title: string): void {
  const task = store.get("task", id);
  if (!task || task.title === title) return;
  store.set("task", id, { title, editedAt: Date.now() });
}

export function describeTask(store: SyncStore, id: string, description: string): void {
  const task = store.get("task", id);
  if (!task || task.description === description) return;
  store.set("task", id, { description, editedAt: Date.now() });
}

// --- state -----------------------------------------------------------------------

/**
 * Ticks or unticks. A task that stands on its own finishes (into Done) or
 * reopens (into Next) with its steps in tow; a step only takes its own
 * mark and never moves the task it belongs to.
 */
export function setDone(store: SyncStore, id: string, done: boolean): void {
  rule(store, (tasks) => {
    const task = tasks.find((candidate) => candidate.id === id);
    if (!task || task.recipe) return tasks;
    const at = Date.now();
    if (rootOf(tasks, id)?.id === id) return placeTask(tasks, id, done ? "done" : "queue", null, at);
    return (task.completedAt !== null) === done ? tasks : toggleDone(tasks, id, at);
  });
}

/** Into Now. */
export const startTask = (store: SyncStore, id: string): void => rule(store, (tasks) => setStarted(tasks, id, Date.now()));

/** Back to Next, from Now or Later. */
export const queueTask = (store: SyncStore, id: string): void =>
  rule(store, (tasks) => setParked(setStarted(tasks, id, null), id, null));

/** Into Later. */
export const parkTask = (store: SyncStore, id: string): void => rule(store, (tasks) => setParked(tasks, id, Date.now()));

export const archiveTask = (store: SyncStore, id: string): void => rule(store, (tasks) => setArchived(tasks, id, Date.now()));

export const restoreTask = (store: SyncStore, id: string): void => rule(store, (tasks) => setArchived(tasks, id, null));

/** A dragged task lands in a part of the screen, beside a neighbour or at its top. */
export function dropTask(
  store: SyncStore,
  id: string,
  section: Section,
  neighbor: { id: string; side: "before" | "after" } | null,
): void {
  rule(store, (tasks) => placeTask(tasks, id, PILE_OF_SECTION[section], neighbor, Date.now()));
}

/** Moves a task and its steps under another focus, first in line there. */
export function refocusTask(store: SyncStore, id: string, focusId: string | null): void {
  rule(store, (tasks) => {
    const root = rootOf(tasks, id);
    if (!root || root.focusId === focusId) return tasks;
    const pile = pileOf(root);
    if (pile === "queue" || pile === "active" || pile === "backlog") return moveTask(tasks, root.id, focusId, pile, Date.now());
    // Finished, archived and recipe families only change their label.
    const family = familyIds(tasks, root.id);
    const sort = sortAtHead(
      tasks.filter((task) => task.id !== root.id),
      containerOf({ parentId: null, focusId }),
    );
    return tasks.map((task) => (family.has(task.id) ? { ...task, focusId, sort: task.id === root.id ? sort : task.sort } : task));
  });
}

// --- steps -----------------------------------------------------------------------

export const moveStep = (store: SyncStore, id: string, targetId: string, side: "before" | "after"): void =>
  rule(store, (tasks) => reorderTask(tasks, id, targetId, side));

/** Tucks a step inside the step above it. */
export function nestStep(store: SyncStore, id: string, aboveId: string): void {
  rule(store, (tasks) => nestTask(tasks, id, aboveId));
}

/** Lifts a nested step out, to sit right after the step it was inside. A task's own steps stay steps. */
export function liftStep(store: SyncStore, id: string): void {
  rule(store, (tasks) => {
    const step = tasks.find((task) => task.id === id);
    const parent = step?.parentId != null ? tasks.find((task) => task.id === step.parentId) : undefined;
    if (!step || !parent || parent.parentId === null || !tasks.some((task) => task.id === parent.parentId)) return tasks;
    return reorderTask(tasks, id, parent.id, "after");
  });
}

/**
 * Removes a task or step with everything inside it. Returns a way to put
 * it all back, exactly as it was.
 */
export function removeTask(store: SyncStore, id: string): () => void {
  const before = store.list("task");
  const family = familyIds(before, id);
  const removed = before.filter((task) => family.has(task.id));
  store.apply(removeTaskChanges(before, id));
  return () => {
    const now = store.list("task");
    const here = new Set(now.map((task) => task.id));
    store.apply(taskChanges(now, [...now, ...removed.filter((task) => !here.has(task.id))]));
  };
}

// --- recipes ---------------------------------------------------------------------

/** The run of a recipe that is still open, if any: a recipe is out one copy at a time. */
export const openRun = (store: SyncStore, recipeId: string): Task | null => openRunOf(store.list("task"), recipeId);

/** Drops a fresh copy of a recipe at the top of Next. Returns the copy's id, or null if a copy is already out. */
export function runRecipe(store: SyncStore, recipeId: string): string | null {
  const tasks = store.list("task");
  if (openRunOf(tasks, recipeId)) return null;
  const run = spawnRun(tasks, recipeId, { origin: WEB_ORIGIN, at: Date.now() });
  if (!run) return null;
  store.apply(taskChanges(tasks, run.tasks));
  return run.root.id;
}

/** A new, empty recipe that lives in `noteId` (under that note's focus). Returns its id. */
export function newRecipe(store: SyncStore, noteId: string | null): string {
  const id = newId();
  const notes = store.list("note");
  const note = noteId !== null ? notes.find((candidate) => candidate.id === noteId) : undefined;
  rule(store, (tasks) => {
    const focusId = note ? focusOfNote(note, notes, store.list("focus"), tasks) : null;
    return [...tasks, bornTask(tasks, { id, title: "", focusId, pile: "recipe", recipeNoteId: note?.id ?? null, origin: WEB_ORIGIN, at: Date.now() })];
  });
  return id;
}
