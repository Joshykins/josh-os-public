import type { Focus, Origin, Task } from "./schema";
import { newId } from "./schema";
import type { NoteText } from "./notes";

/** Most recently edited first: the order the Done and Archived piles fall back to. */
export function byRecent(tasks: Task[]): Task[] {
  return [...tasks].sort((a, b) => b.editedAt - a.editedAt || b.createdAt - a.createdAt);
}

/**
 * The hand-set order of a list: sort first (lower first), newest first
 * breaking ties — so a list never dragged reads newest first, and a
 * rename never shuffles anything. Only dragging changes it.
 */
export function byOrder(tasks: Task[]): Task[] {
  return [...tasks].sort((a, b) => a.sort - b.sort || b.createdAt - a.createdAt || a.id.localeCompare(b.id));
}

/**
 * The list a task is ordered within: its parent's subtasks, or the
 * top-level tasks of its focus. Sort numbers only mean anything inside
 * one container.
 */
export function containerOf(task: Pick<Task, "parentId" | "focusId">): string {
  return task.parentId !== null ? `parent:${task.parentId}` : `focus:${task.focusId ?? ""}`;
}

/** Every task in one container, in order. */
export function containerTasks(tasks: Task[], container: string): Task[] {
  return byOrder(tasks.filter((t) => containerOf(t) === container));
}

/** A task's subtasks, in order. */
export function childTasks(tasks: Task[], parentId: string): Task[] {
  return byOrder(tasks.filter((t) => t.parentId === parentId));
}

/** The task with every subtask under it, to any depth: state changes ride together. */
export function familyIds(tasks: Task[], id: string): Set<string> {
  const ids = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const t of tasks) {
      if (t.parentId !== null && ids.has(t.parentId) && !ids.has(t.id)) {
        ids.add(t.id);
        grew = true;
      }
    }
  }
  return ids;
}

/** True when `id` sits somewhere under `ancestorId`. */
export function isUnderTask(tasks: Task[], id: string, ancestorId: string): boolean {
  return id !== ancestorId && familyIds(tasks, ancestorId).has(id);
}

/**
 * The top of a task's family: the task itself when it is top-level, else
 * the ancestor with no parent. Cycle-safe; a subtask whose parent is
 * missing counts as its own root.
 */
export function rootOf(tasks: Task[], id: string): Task | undefined {
  let cur = tasks.find((t) => t.id === id);
  const seen = new Set<string>();
  while (cur && cur.parentId !== null && !seen.has(cur.id)) {
    seen.add(cur.id);
    const parent = tasks.find((t) => t.id === cur!.parentId);
    if (!parent) break;
    cur = parent;
  }
  return cur;
}

/** The root's id, or the id itself when the task is unknown. */
export function rootIdOf(tasks: Task[], id: string): string {
  return rootOf(tasks, id)?.id ?? id;
}

/** The steps inside a task: every subtask under it, to any depth, in no particular order. */
export function stepsOf(tasks: Task[], id: string): Task[] {
  const family = familyIds(tasks, id);
  return tasks.filter((t) => t.id !== id && family.has(t.id));
}

/** How a task's steps stand: done, open, and total. A task without steps reads 0/0. */
export function stepCount(tasks: Task[], id: string): { done: number; open: number; total: number } {
  const steps = stepsOf(tasks, id);
  const done = steps.filter((t) => t.completedAt !== null).length;
  return { done, open: steps.length - done, total: steps.length };
}

/**
 * The family rule, applied to a whole list: a subtask's focus, parked
 * stamp, and archived stamp mirror its root's (an open step takes the
 * root's parked stamp; a done step is never parked), and a step never
 * carries the started stamp — Active is the root's pile. Untouched tasks
 * keep their identity, so a list already in line comes back as is.
 */
export function alignFamilies(tasks: Task[]): Task[] {
  return tasks.map((t) => {
    if (t.parentId === null) return t;
    const root = rootOf(tasks, t.id);
    if (!root || root.id === t.id) return t;
    const backloggedAt = t.completedAt === null && root.archivedAt === null ? root.backloggedAt : null;
    if (
      t.focusId === root.focusId &&
      t.archivedAt === root.archivedAt &&
      t.backloggedAt === backloggedAt &&
      t.startedAt === null &&
      t.recipe === root.recipe
    )
      return t;
    return {
      ...t,
      focusId: root.focusId,
      archivedAt: root.archivedAt,
      backloggedAt,
      startedAt: null,
      recipe: root.recipe,
    };
  });
}

/** Parks a parent's open subtasks with it, or brings them all back, matching the parent's state. */
function followParked(t: Task, parent: Task): Task {
  if (parent.backloggedAt === null) return t.backloggedAt === null ? t : { ...t, backloggedAt: null };
  if (t.completedAt !== null || t.archivedAt !== null || t.backloggedAt !== null) return t;
  return { ...t, backloggedAt: parent.backloggedAt };
}

/** The sort that lands a new task first in its container. */
export function sortAtHead(tasks: Task[], container: string): number {
  const members = containerTasks(tasks, container);
  return members.length === 0 ? 0 : members[0]!.sort - 1;
}

/** The sort that lands a new task last in its container. */
export function sortAtTail(tasks: Task[], container: string): number {
  const members = containerTasks(tasks, container);
  return members.length === 0 ? 0 : members[members.length - 1]!.sort + 1;
}

/** Numbers `ordered` 0..n in place in the list; untouched tasks keep their identity. */
function renumber(tasks: Task[], ordered: Task[]): Task[] {
  const position = new Map(ordered.map((t, i) => [t.id, i]));
  return tasks.map((t) => {
    const sort = position.get(t.id);
    return sort === undefined || sort === t.sort ? t : { ...t, sort };
  });
}

/**
 * A focus's workable tasks — the top-level ones not done, archived, or
 * backlogged, and not recipes — most recently edited first. Steps ride
 * inside their root and are not listed on their own.
 */
export function openTasks(tasks: Task[], focusId: string): Task[] {
  return byRecent(
    tasks.filter(
      (t) =>
        t.parentId === null &&
        !t.recipe &&
        t.focusId === focusId &&
        t.completedAt === null &&
        t.archivedAt === null &&
        t.backloggedAt === null,
    ),
  );
}

/**
 * Slots the dragged task directly before or after the target, in the
 * target's list, like a note dragged between rows — a subtask dragged
 * beside a top-level task climbs out, a task dragged beside a subtask
 * joins that parent (and follows its focus and parked state, subtasks in
 * tow). The whole list renumbers 0..n so the order sticks; editedAt stays
 * untouched. Nothing lands beside its own subtask.
 */
export function reorderTask(tasks: Task[], dragId: string, targetId: string, side: "before" | "after"): Task[] {
  const dragged = tasks.find((t) => t.id === dragId);
  const target = tasks.find((t) => t.id === targetId);
  if (!dragged || !target || dragId === targetId || isUnderTask(tasks, targetId, dragId)) return tasks;
  const parent = target.parentId !== null ? tasks.find((t) => t.id === target.parentId) : undefined;
  const moved: Task = {
    ...(parent ? followParked(dragged, parent) : dragged),
    parentId: target.parentId,
    focusId: target.focusId,
  };
  const list = containerTasks(tasks, containerOf(target)).filter((t) => t.id !== dragId);
  const at = list.findIndex((t) => t.id === targetId);
  list.splice(side === "before" ? at : at + 1, 0, moved);
  const family = familyIds(tasks, dragId);
  const next = tasks.map((t) =>
    t.id === dragId ? moved : family.has(t.id) ? { ...followParked(t, moved), focusId: moved.focusId } : t,
  );
  return renumber(next, list);
}

/**
 * Makes the dragged task the last subtask of `parentId`, like a note
 * dropped onto another. Any depth; refused only for a task dropped on
 * itself or on one of its own subtasks. The subtask takes the parent's
 * focus and parked state, its own subtasks in tow; editedAt stays
 * untouched.
 */
export function nestTask(tasks: Task[], dragId: string, parentId: string): Task[] {
  const dragged = tasks.find((t) => t.id === dragId);
  const parent = tasks.find((t) => t.id === parentId);
  if (!dragged || !parent || dragId === parentId || isUnderTask(tasks, parentId, dragId)) return tasks;
  const sort = sortAtTail(
    tasks.filter((t) => t.id !== dragId),
    containerOf({ parentId, focusId: parent.focusId }),
  );
  const moved: Task = { ...followParked(dragged, parent), parentId, focusId: parent.focusId, sort };
  const family = familyIds(tasks, dragId);
  return tasks.map((t) =>
    t.id === dragId ? moved : family.has(t.id) ? { ...followParked(t, moved), focusId: moved.focusId } : t,
  );
}

/**
 * Moves a task (with its subtasks) to a focus's queue, active pile, or
 * backlog, landing first in its new list. A subtask moved this way
 * climbs out to the top level. Parking stamps the open members;
 * unparking clears every member. "active" keeps (or sets) the root's
 * started stamp; the other places clear it.
 */
export function moveTask(
  tasks: Task[],
  id: string,
  focusId: string | null,
  place: "queue" | "active" | "backlog",
  at: number,
): Task[] {
  const root = tasks.find((t) => t.id === id);
  if (!root) return tasks;
  const family = familyIds(tasks, id);
  const sort = sortAtHead(
    tasks.filter((t) => t.id !== id),
    containerOf({ parentId: null, focusId }),
  );
  return tasks.map((t) => {
    if (!family.has(t.id)) return t;
    const parked =
      place === "backlog" ? (t.completedAt === null && t.archivedAt === null ? (t.backloggedAt ?? at) : null) : null;
    if (t.id !== id) return { ...t, focusId, backloggedAt: parked, startedAt: null };
    const started =
      place === "active" && t.completedAt === null && t.archivedAt === null ? (t.startedAt ?? at) : null;
    return { ...t, focusId, parentId: null, backloggedAt: parked, startedAt: started, sort };
  });
}

/**
 * Parks a family in the backlog (`at`), or brings it back to the queue
 * (null). The pile belongs to the family, so a subtask's id parks its
 * root's whole family. Done and archived tasks are never parked; parking
 * takes a task out of Active. editedAt stays untouched: state changes
 * never reorder.
 */
export function setParked(tasks: Task[], id: string, at: number | null): Task[] {
  const family = familyIds(tasks, rootIdOf(tasks, id));
  return tasks.map((t) => {
    if (!family.has(t.id)) return t;
    if (at === null) return t.backloggedAt === null ? t : { ...t, backloggedAt: null };
    if (t.completedAt !== null || t.archivedAt !== null || t.backloggedAt !== null) return t;
    return { ...t, backloggedAt: at, startedAt: null };
  });
}

/**
 * Starts a family — its root moves to Active (`at`), out of the backlog
 * — or takes it back to Ready (null). A subtask's id starts its root.
 * Done and archived tasks are never started. editedAt stays untouched.
 */
export function setStarted(tasks: Task[], id: string, at: number | null): Task[] {
  const rootId = rootIdOf(tasks, id);
  const family = familyIds(tasks, rootId);
  return tasks.map((t) => {
    if (!family.has(t.id)) return t;
    if (at === null) return t.startedAt === null ? t : { ...t, startedAt: null };
    if (t.id !== rootId) return t.backloggedAt === null ? t : { ...t, backloggedAt: null };
    if (t.completedAt !== null || t.archivedAt !== null || t.startedAt !== null) return t;
    return { ...t, startedAt: at, backloggedAt: null };
  });
}

/**
 * Archives a family (`at`; parking and starting clear, archived tasks
 * are never backlogged or active), or restores it (null). A subtask's id
 * archives its root's whole family: steps have no pile of their own.
 */
export function setArchived(tasks: Task[], id: string, at: number | null): Task[] {
  const family = familyIds(tasks, rootIdOf(tasks, id));
  return tasks.map((t) => {
    if (!family.has(t.id)) return t;
    if (at === null) return t.archivedAt === null ? t : { ...t, archivedAt: null };
    return t.archivedAt !== null ? t : { ...t, archivedAt: at, backloggedAt: null, startedAt: null };
  });
}

/** Removes a task and its subtasks; `removed` lists what left. */
export function deleteTask(tasks: Task[], id: string): { tasks: Task[]; removed: Task[] } {
  const family = familyIds(tasks, id);
  return {
    tasks: tasks.filter((t) => !family.has(t.id)),
    removed: tasks.filter((t) => family.has(t.id)),
  };
}

/** Marks a task finished; an already-finished one keeps its first stamp. */
export function completeTask(tasks: Task[], taskId: string, at: number): Task[] {
  return tasks.map((t) => (t.id === taskId && t.completedAt === null ? { ...t, completedAt: at } : t));
}

/**
 * The seal's click: a done task reopens (into Ready), an open one
 * finishes at `at` and leaves the backlog and Active. editedAt stays
 * untouched, so the task keeps its place.
 */
export function toggleDone(tasks: Task[], id: string, at: number): Task[] {
  return tasks.map((t) =>
    t.id !== id
      ? t
      : t.completedAt !== null
        ? { ...t, completedAt: null }
        : { ...t, completedAt: at, backloggedAt: null, startedAt: null },
  );
}

/** True for a top-level task, or a subtask whose parent is gone. Only roots have a pile. */
export function isRootTask(tasks: Task[], task: Task): boolean {
  return task.parentId === null || !tasks.some((t) => t.id === task.parentId);
}

/** The focus a task sits under; null for none, or for a focus that no longer exists. */
export function focusOfTask(focuses: Focus[], task: Pick<Task, "focusId">): Focus | null {
  return task.focusId !== null ? (focuses.find((t) => t.id === task.focusId) ?? null) : null;
}

/** True when the search text appears in the task's title or description; blank matches all. */
export function taskMatches(task: Task, filter: string): boolean {
  const q = filter.trim().toLowerCase();
  if (q === "") return true;
  return task.title.toLowerCase().includes(q) || task.description.toLowerCase().includes(q);
}

/** True when the search text hits the task or any step inside it. */
export function familyMatches(tasks: Task[], task: Task, filter: string): boolean {
  return (
    taskMatches(task, filter) || (filter.trim() !== "" && stepsOf(tasks, task.id).some((t) => taskMatches(t, filter)))
  );
}

/**
 * The five piles a task can sit in, left to right as work moves through
 * them — backlog, queue (shown as Ready), active, done, archived — and
 * the shelf beside them, "recipe", where presets wait outside the flow.
 */
export type TaskPile = "recipe" | "backlog" | "queue" | "active" | "done" | "archived";

/** The five piles of the board, in the order work moves through them. */
export const BOARD_PILES: Exclude<TaskPile, "recipe">[] = ["backlog", "queue", "active", "done", "archived"];

/**
 * The pile a task sits in now: a recipe is on the shelf whatever its
 * stamps; else archived outranks done, done outranks parked, parked
 * outranks started, and no stamp at all is Ready.
 */
export function pileOf(task: Task): TaskPile {
  return task.recipe
    ? "recipe"
    : task.archivedAt !== null
      ? "archived"
      : task.completedAt !== null
        ? "done"
        : task.backloggedAt !== null
          ? "backlog"
          : task.startedAt !== null
            ? "active"
            : "queue";
}

/** Ready, Active, and Backlog keep a hand-set order; Done and Archived read most recent first. */
export function byPileOrder(pile: TaskPile, tasks: Task[]): Task[] {
  return pile === "done" || pile === "archived" ? byRecent(tasks) : byOrder(tasks);
}

/**
 * Lands a task dragged on the board: its family takes `pile`'s state
 * (the same rules as the pile actions — parking stamps the open members,
 * restoring clears every member, archiving takes them all; a subtask's id
 * lands its root), then the root settles into place. Beside a neighbor from its own list it
 * slots exactly there; beside a root of another focus (the board showing
 * every focus, its columns in lanes) the family takes that focus and
 * slots there; otherwise — an empty column, a neighbor that is a step —
 * it lands first in its own list and keeps its focus. editedAt stays
 * untouched: moving never reorders by recency. Landing on the shelf
 * makes the family a recipe: every stamp cleared, every step open
 * again; landing anywhere else takes it off.
 */
export function placeTask(
  tasks: Task[],
  taskId: string,
  pile: TaskPile,
  neighbor: { id: string; side: "before" | "after" } | null,
  at: number,
): Task[] {
  const root = rootOf(tasks, taskId);
  if (!root) return tasks;
  const id = root.id;
  const family = familyIds(tasks, id);
  const settled = tasks.map((t): Task => {
    if (!family.has(t.id)) return t;
    const self = t.id === id;
    switch (pile) {
      case "recipe":
        return { ...t, recipe: true, completedAt: null, archivedAt: null, backloggedAt: null, startedAt: null };
      case "queue":
        return self
          ? { ...t, recipe: false, completedAt: null, archivedAt: null, backloggedAt: null, startedAt: null }
          : { ...t, recipe: false, archivedAt: null, backloggedAt: null, startedAt: null };
      case "active":
        return self
          ? {
              ...t,
              recipe: false,
              completedAt: null,
              archivedAt: null,
              backloggedAt: null,
              startedAt: t.startedAt ?? at,
            }
          : { ...t, recipe: false, archivedAt: null, backloggedAt: null, startedAt: null };
      case "backlog":
        if (self)
          return {
            ...t,
            recipe: false,
            completedAt: null,
            archivedAt: null,
            backloggedAt: t.backloggedAt ?? at,
            startedAt: null,
          };
        return {
          ...t,
          recipe: false,
          archivedAt: null,
          backloggedAt: t.completedAt === null ? (t.backloggedAt ?? at) : null,
          startedAt: null,
        };
      case "done":
        return self
          ? {
              ...t,
              recipe: false,
              completedAt: t.completedAt ?? at,
              archivedAt: null,
              backloggedAt: null,
              startedAt: null,
            }
          : { ...t, recipe: false, archivedAt: null, startedAt: null };
      case "archived":
        return t.archivedAt !== null && !t.recipe
          ? t
          : { ...t, recipe: false, archivedAt: at, backloggedAt: null, startedAt: null };
    }
  });
  const moved = settled.find((t) => t.id === id)!;
  const target = neighbor ? settled.find((t) => t.id === neighbor.id) : undefined;
  if (neighbor && target && !family.has(target.id)) {
    if (containerOf(target) === containerOf(moved)) return reorderTask(settled, id, target.id, neighbor.side);
    if (target.parentId === null) {
      const refocused = settled.map((t) => (family.has(t.id) ? { ...t, focusId: target.focusId } : t));
      return reorderTask(refocused, id, target.id, neighbor.side);
    }
  }
  const sort = sortAtHead(
    settled.filter((t) => t.id !== id),
    containerOf(moved),
  );
  return settled.map((t) => (t.id === id ? { ...t, sort } : t));
}

/** Adds a task, or replaces the one already carrying its id. */
export function upsertTask(tasks: Task[], task: Task): Task[] {
  const exists = tasks.some((t) => t.id === task.id);
  return exists ? tasks.map((t) => (t.id === task.id ? task : t)) : [...tasks, task];
}

/** Repairs a list that picked up duplicate ids: the first occurrence wins. */
export function dedupeTasks(tasks: Task[]): Task[] {
  const seen = new Set<string>();
  return tasks.filter((t) => {
    if (seen.has(t.id)) return false;
    seen.add(t.id);
    return true;
  });
}

/**
 * A step grown into real work: the subtask climbs out to the top level of
 * its focus, first in the list, its own subtasks in tow. A top-level task
 * comes back unchanged.
 */
export function promoteTask(tasks: Task[], id: string, at: number): Task[] {
  void at;
  const task = tasks.find((t) => t.id === id);
  if (!task || task.parentId === null) return tasks;
  const sort = sortAtHead(
    tasks.filter((t) => t.id !== id),
    containerOf({ parentId: null, focusId: task.focusId }),
  );
  return tasks.map((t) => (t.id === id ? { ...t, parentId: null, sort } : t));
}

/**
 * A task born by hand: a root at the head of its focus's list (parked
 * when born in the backlog, a recipe when born on the shelf), or a step
 * at the tail of its parent's, sharing the parent's focus, parked state,
 * and shelf. No page: a task links notes instead.
 */
export function bornTask(
  tasks: Task[],
  opts: {
    id: string;
    title: string;
    focusId: string | null;
    parent?: Task | null;
    pile?: "queue" | "backlog" | "recipe";
    noteIds?: string[];
    /** A recipe's note — the one it lives in. */
    recipeNoteId?: string | null;
    /** Who made it, on what surface; null when unknown. */
    origin?: Origin | null;
    at: number;
  },
): Task {
  const parent = opts.parent ?? null;
  const home = parent ? { parentId: parent.id, focusId: parent.focusId } : { parentId: null, focusId: opts.focusId };
  const origin = opts.origin ?? null;
  return {
    id: opts.id,
    ...home,
    title: opts.title,
    description: "",
    noteIds: opts.noteIds ?? [],
    sourceNoteId: null,
    recipe: parent ? parent.recipe : opts.pile === "recipe",
    recipeId: null,
    recipeNoteId: !parent && opts.pile === "recipe" ? (opts.recipeNoteId ?? null) : null,
    completedAt: null,
    archivedAt: null,
    backloggedAt: parent ? parent.backloggedAt : opts.pile === "backlog" ? opts.at : null,
    startedAt: null,
    sort: parent ? sortAtTail(tasks, containerOf(home)) : sortAtHead(tasks, containerOf(home)),
    createdAt: opts.at,
    editedAt: opts.at,
    origin,
    editedBy: origin?.identityId ?? null,
  };
}

/** Links a note to a task (once); an unknown task leaves the list alone. */
export function linkNote(tasks: Task[], id: string, noteId: string, at: number): Task[] {
  return tasks.map((t) =>
    t.id === id && !t.noteIds.includes(noteId) ? { ...t, noteIds: [...t.noteIds, noteId], editedAt: at } : t,
  );
}

/** Unlinks a note from a task. */
export function unlinkNote(tasks: Task[], id: string, noteId: string, at: number): Task[] {
  return tasks.map((t) =>
    t.id === id && t.noteIds.includes(noteId)
      ? { ...t, noteIds: t.noteIds.filter((n) => n !== noteId), editedAt: at }
      : t,
  );
}

/**
 * Every link to a note, gone — the note was deleted. Runs keep working;
 * they just lose their source. A recipe that lived in the note stays,
 * orphaned.
 */
export function dropNoteLinks(tasks: Task[], noteId: string): Task[] {
  return tasks.map((t) => {
    const linked = t.noteIds.includes(noteId);
    const sourced = t.sourceNoteId === noteId;
    const homed = t.recipeNoteId === noteId;
    if (!linked && !sourced && !homed) return t;
    return {
      ...t,
      noteIds: linked ? t.noteIds.filter((n) => n !== noteId) : t.noteIds,
      sourceNoteId: sourced ? null : t.sourceNoteId,
      recipeNoteId: homed ? null : t.recipeNoteId,
    };
  });
}

/** The tasks linking a note, in order. */
export function tasksLinking(tasks: Task[], noteId: string): Task[] {
  return byOrder(tasks.filter((t) => t.noteIds.includes(noteId)));
}

/** The recipes on the shelf — the presets of tasks — in list order. */
export function recipesOf(tasks: Task[]): Task[] {
  return byOrder(tasks.filter((t) => t.recipe && t.parentId === null));
}

/** Every run of a recipe — the roots used from it — in list order. */
export function runsOf(tasks: Task[], recipeId: string): Task[] {
  return byOrder(tasks.filter((t) => t.recipeId === recipeId && t.parentId === null));
}

/**
 * The run of a recipe still open: the one being worked on, else the one
 * in the queue, else the one parked in the backlog, else null. What
 * "already queued" means for a recipe — a finished or archived run does
 * not count.
 */
export function openRunOf(tasks: Task[], recipeId: string): Task | null {
  const runs = runsOf(tasks, recipeId);
  return (
    runs.find((t) => pileOf(t) === "active") ??
    runs.find((t) => pileOf(t) === "queue") ??
    runs.find((t) => pileOf(t) === "backlog") ??
    null
  );
}

/**
 * A family copied under fresh ids: every member's title, description,
 * note links, and order kept, its parent pointing at the parent's copy,
 * every stamp cleared and every step open again, all stamped `at`.
 * `shape` finishes each copy (the root is told which it is).
 */
function copyFamily(
  tasks: Task[],
  id: string,
  at: number,
  origin: Origin | null,
  shape: (copy: Task, root: boolean) => Task,
): { tasks: Task[]; root: Task } {
  const ids = familyIds(tasks, id);
  const fresh = new Map([...ids].map((member) => [member, newId()]));
  const copies = tasks
    .filter((t) => ids.has(t.id))
    .map((t) =>
      shape(
        {
          ...t,
          id: fresh.get(t.id)!,
          parentId: t.parentId !== null && fresh.has(t.parentId) ? fresh.get(t.parentId)! : null,
          completedAt: null,
          archivedAt: null,
          backloggedAt: null,
          startedAt: null,
          createdAt: at,
          editedAt: at,
          origin,
          editedBy: origin?.identityId ?? null,
        },
        t.id === id,
      ),
    );
  return { tasks: [...tasks, ...copies], root: copies.find((c) => c.id === fresh.get(id))! };
}

/**
 * A recipe used: a fresh run of it — the family copied, off the shelf,
 * remembering the recipe — first in the queue (or backlog) of the
 * recipe's own focus unless another is given. The run's root links the
 * note the recipe lives in (a recipe born in a note links it no other
 * way), so that note's page lists the run beside the recipe. The recipe
 * stays as it is. Null when there is no such recipe.
 */
export function spawnRun(
  tasks: Task[],
  recipeId: string,
  opts: { focusId?: string | null; pile?: "queue" | "backlog"; origin?: Origin | null; at: number },
): { tasks: Task[]; root: Task } | null {
  const recipe = tasks.find((t) => t.id === recipeId && t.recipe && t.parentId === null);
  if (!recipe) return null;
  const focusId = opts.focusId === undefined ? recipe.focusId : opts.focusId;
  const parked = opts.pile === "backlog" ? opts.at : null;
  const sort = sortAtHead(tasks, containerOf({ parentId: null, focusId }));
  const home = recipe.recipeNoteId;
  return copyFamily(tasks, recipe.id, opts.at, opts.origin ?? null, (copy, root) => ({
    ...copy,
    focusId,
    noteIds: root && home !== null && !copy.noteIds.includes(home) ? [...copy.noteIds, home] : copy.noteIds,
    recipe: false,
    recipeId: root ? recipe.id : null,
    recipeNoteId: null,
    sourceNoteId: null,
    backloggedAt: parked,
    sort: root ? sort : copy.sort,
  }));
}

/**
 * A task kept as a recipe: its family copied off the board — under the
 * same focus, into the first note the task links (orphaned when it
 * links none, or when `noteId` says so) — while the task stays where it
 * is and counts as the recipe's first run (unless it already came from
 * one). A step's id keeps its root's family.
 */
export function keepAsRecipe(
  tasks: Task[],
  id: string,
  at: number,
  noteId?: string | null,
  origin: Origin | null = null,
): { tasks: Task[]; recipe: Task } {
  const root = rootOf(tasks, id);
  if (!root) return { tasks, recipe: tasks.find((t) => t.id === id)! };
  const home = noteId === undefined ? (root.noteIds[0] ?? null) : noteId;
  const sort = sortAtHead(tasks, containerOf({ parentId: null, focusId: root.focusId }));
  const kept = copyFamily(tasks, root.id, at, origin, (copy, isRoot) => ({
    ...copy,
    recipe: true,
    recipeId: null,
    recipeNoteId: isRoot ? home : null,
    sourceNoteId: null,
    sort: isRoot ? sort : copy.sort,
  }));
  return {
    tasks: kept.tasks.map((t) =>
      t.id === root.id && t.recipeId === null ? { ...t, recipeId: kept.root.id, editedAt: at } : t,
    ),
    recipe: kept.root,
  };
}

/** A list line's words without its markup: links keep their text, marks go. */
function plainItem(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*_~]/g, "")
    .trim();
}

/**
 * The top-level list items of a Markdown body, as plain titles: bullets
 * (-, *, +), numbers (1. or 1)), and checklist boxes, which are stripped.
 * Indented lines are steps within a step and stay out; blank items stay out.
 */
export function listItemsOf(body: string): string[] {
  const items: string[] = [];
  for (const raw of body.split("\n")) {
    const line = raw.replace(/\r$/, "");
    const match = line.match(/^[ ]{0,1}(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/);
    if (!match) continue;
    const title = plainItem(match[1]!);
    if (title !== "") items.push(title);
  }
  return items;
}

/**
 * The one line a note says about itself: its first paragraph, as plain
 * words. Headings, list items, quotes, rules, and fenced code are not
 * paragraphs and are skipped (the fence's contents too). Empty when the
 * body is all list or nothing.
 */
export function descriptionOf(body: string): string {
  let fenced = false;
  for (const raw of body.split("\n")) {
    const line = raw.replace(/\r$/, "").trim();
    if (/^(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || line === "") continue;
    if (/^(#{1,6}\s|>|(?:[-*+]|\d+[.)])\s|(?:[-*_]\s*){3,}$|\||<)/.test(line)) continue;
    const words = plainItem(line);
    if (words !== "") return words;
  }
  return "";
}

/**
 * A family born from a note's list: a root task titled like the note,
 * described by its first paragraph, and linking it, with one step per
 * top-level list item, in the note's order. The root lands first in its
 * focus's queue (or backlog) and remembers the source, so the checklist
 * can be queued again once this run is done.
 */
export function spawnFamilyFromNote(
  tasks: Task[],
  source: NoteText,
  opts: {
    focusId: string | null;
    pile?: "queue" | "backlog";
    origin?: Origin | null;
    at: number;
  },
): { tasks: Task[]; root: Task } {
  const { focusId, at } = opts;
  const parked = opts.pile === "backlog" ? at : null;
  const origin = opts.origin ?? null;
  const editedBy = origin?.identityId ?? null;
  const rootId = newId();
  const title = source.title.trim() === "" ? "Checklist" : source.title;
  const root: Task = {
    id: rootId,
    focusId,
    title,
    description: descriptionOf(source.body),
    parentId: null,
    noteIds: [source.id],
    sourceNoteId: source.id,
    recipe: false,
    recipeId: null,
    recipeNoteId: null,
    completedAt: null,
    archivedAt: null,
    backloggedAt: parked,
    startedAt: null,
    sort: sortAtHead(tasks, containerOf({ parentId: null, focusId })),
    createdAt: at,
    editedAt: at,
    origin,
    editedBy,
  };
  const steps: Task[] = listItemsOf(source.body).map((text, i) => ({
    id: newId(),
    focusId,
    title: text,
    description: "",
    parentId: rootId,
    noteIds: [],
    sourceNoteId: null,
    recipe: false,
    recipeId: null,
    recipeNoteId: null,
    completedAt: null,
    archivedAt: null,
    backloggedAt: parked,
    startedAt: null,
    sort: i,
    createdAt: at,
    editedAt: at,
    origin,
    editedBy,
  }));
  return { tasks: [...tasks, root, ...steps], root };
}
