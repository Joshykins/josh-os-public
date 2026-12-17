import { byOrder, pileOf, type Focus, type Task } from "@josh-os/core";

/**
 * How the task screens read the task list: which tasks stand on their own,
 * which are steps inside another, and which part of the screen each one
 * belongs to. Pure: no React, no store. The rules that *change* tasks live
 * in @josh-os/core, shared with the AI tools.
 */

export interface TaskIndex {
  byId: Map<string, Task>;
  /** The steps directly inside each task, in order. */
  steps: Map<string, Task[]>;
  /** Tasks that stand on their own: top-level, or a step whose parent is gone. */
  roots: Task[];
}

export function indexTasks(tasks: readonly Task[]): TaskIndex {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const buckets = new Map<string, Task[]>();
  const roots: Task[] = [];
  for (const task of tasks) {
    if (task.parentId === null || !byId.has(task.parentId)) {
      roots.push(task);
      continue;
    }
    const list = buckets.get(task.parentId);
    if (list) list.push(task);
    else buckets.set(task.parentId, [task]);
  }
  const steps = new Map<string, Task[]>();
  for (const [parent, list] of buckets) steps.set(parent, byOrder(list));
  return { byId, steps, roots };
}

const NO_STEPS: Task[] = [];

export const stepsOf = (index: TaskIndex, id: string): Task[] => index.steps.get(id) ?? NO_STEPS;

export interface Progress {
  done: number;
  total: number;
}

/**
 * The counts each index has already worked out. A screen asks about every
 * row each time it redraws, and the answer only changes when the tasks do
 * (which makes a new index).
 */
const counted = new WeakMap<TaskIndex, Map<string, Progress>>();

/** How many of a task's steps are done, counting steps inside steps. */
export function progressOf(index: TaskIndex, id: string): Progress {
  let known = counted.get(index);
  if (!known) counted.set(index, (known = new Map()));
  let progress = known.get(id);
  if (!progress) known.set(id, (progress = countSteps(index, id)));
  return progress;
}

function countSteps(index: TaskIndex, id: string): Progress {
  let done = 0;
  let total = 0;
  const seen = new Set<string>([id]);
  const walk = (parent: string): void => {
    for (const step of stepsOf(index, parent)) {
      if (seen.has(step.id)) continue;
      seen.add(step.id);
      total += 1;
      if (step.completedAt !== null) done += 1;
      walk(step.id);
    }
  };
  walk(id);
  return { done, total };
}

/** The parts of the tasks screen, top to bottom. */
export type Section = "now" | "next" | "later" | "done" | "archived";

/** The pile (the shared rules' word) each part of the screen shows. */
export const PILE_OF_SECTION = {
  now: "active",
  next: "queue",
  later: "backlog",
  done: "done",
  archived: "archived",
} as const;

export function sectionOf(task: Task): Section | "recipe" {
  const pile = pileOf(task);
  return pile === "active" ? "now" : pile === "queue" ? "next" : pile === "backlog" ? "later" : pile;
}

export interface Sections {
  now: Task[];
  next: Task[];
  later: Task[];
  done: Task[];
  archived: Task[];
  recipes: Task[];
}

/** Focuses still in use, in their order. */
export function liveFocuses(focuses: readonly Focus[]): Focus[] {
  return focuses.filter((focus) => focus.archivedAt === null).sort((a, b) => a.sort - b.sort || a.createdAt - b.createdAt);
}

/**
 * Every task that stands on its own, sorted into the parts of the screen.
 * `focusId` null shows them all. Open work keeps its hand-set order, focus
 * by focus (an order only means something inside one focus); finished and
 * archived work reads most recent first.
 */
export function sectionsOf(index: TaskIndex, focuses: readonly Focus[], focusId: string | null): Sections {
  const out: Sections = { now: [], next: [], later: [], done: [], archived: [], recipes: [] };
  for (const task of index.roots) {
    if (focusId !== null && task.focusId !== focusId) continue;
    const section = sectionOf(task);
    if (section === "recipe") out.recipes.push(task);
    else out[section].push(task);
  }
  const rank = new Map(liveFocuses(focuses).map((focus, at) => [focus.id, at]));
  // Work without a focus leads (it is what was just jotted down); work under a focus no longer in use trails.
  const rankOf = (task: Task): number => (task.focusId !== null ? (rank.get(task.focusId) ?? 9_999) : -1);
  const ordered = (list: Task[]): Task[] => byOrder(list).sort((a, b) => rankOf(a) - rankOf(b));
  out.now = ordered(out.now);
  out.next = ordered(out.next);
  out.later = ordered(out.later);
  out.recipes = ordered(out.recipes);
  out.done.sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0) || b.createdAt - a.createdAt);
  out.archived.sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0) || b.createdAt - a.createdAt);
  return out;
}

/** Tasks finished since midnight; steps don't count. */
export function clearedToday(index: TaskIndex, now = new Date()): number {
  const since = new Date(now);
  since.setHours(0, 0, 0, 0);
  const from = since.getTime();
  return index.roots.filter((task) => !task.recipe && task.completedAt !== null && task.completedAt >= from).length;
}

export const displayTitle = (task: Pick<Task, "title">): string => task.title.trim() || "Untitled";
