import type { Op } from "./protocol";
import { newId, type CollectionName, type DocOf, type Focus, type Note, type Task } from "./schema";
import { dropNoteFromFocuses, removeNote } from "./notes";
import { deleteTask, dropNoteLinks } from "./tasks";

/**
 * The task and note rules are written as "here is the list, give me the
 * list after" — easy to read and to test. Storage wants the opposite:
 * the few fields that changed, on the few documents that changed. This
 * file is the bridge: compare a list before and after, and get exactly
 * the writes to send. The server applies them through the hub; a device
 * applies them to its own store.
 */

/** One write to one document: set some fields, or delete it. */
export type Change =
  | { collection: CollectionName; id: string; set: Record<string, unknown>; delete?: undefined }
  | { collection: CollectionName; id: string; delete: true; set?: undefined };

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * The writes that turn `before` into `after`: new documents whole, changed
 * documents by their changed fields only, missing documents deleted.
 * Untouched documents cost nothing.
 */
export function changesBetween<C extends CollectionName>(
  collection: C,
  before: readonly DocOf<C>[],
  after: readonly DocOf<C>[],
): Change[] {
  const old = new Map(before.map((doc) => [doc.id, doc as Record<string, unknown>]));
  const kept = new Set<string>();
  const changes: Change[] = [];
  for (const doc of after) {
    kept.add(doc.id);
    const next = doc as Record<string, unknown>;
    const prev = old.get(doc.id);
    if (prev === next) continue;
    const set: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(next)) {
      if (key === "id") continue;
      if (!prev || !same(prev[key], value)) set[key] = value;
    }
    if (!prev || Object.keys(set).length > 0) changes.push({ collection, id: doc.id, set });
  }
  for (const doc of before) {
    if (!kept.has(doc.id)) changes.push({ collection, id: doc.id, delete: true });
  }
  return changes;
}

/** Shorthand for the commonest case: a task rule's result as writes. */
export const taskChanges = (before: readonly Task[], after: readonly Task[]): Change[] =>
  changesBetween("task", before, after);

/** Writes as the ops the sync protocol carries, each with its own id. */
export function toOps(changes: readonly Change[]): Op[] {
  return changes.map((change) =>
    change.delete
      ? { opId: newId(), collection: change.collection, id: change.id, delete: true }
      : { opId: newId(), collection: change.collection, id: change.id, set: change.set },
  );
}

/** Everything a rule may need to look at: the three lists every device holds in full. */
export interface Library {
  focuses: Focus[];
  notes: Note[];
  tasks: Task[];
}

/**
 * Deleting a note, everywhere it shows: the note and its text go, the
 * notes nested under it climb up to where it was, a focus that used it as
 * its index lets go, and tasks drop their links to it (a recipe that
 * lived in it stays, orphaned). Empty when there is no such note.
 */
export function removeNoteChanges(library: Library, noteId: string): Change[] {
  if (!library.notes.some((note) => note.id === noteId)) return [];
  return [
    ...changesBetween("note", library.notes, removeNote(library.notes, noteId)),
    { collection: "noteBody", id: noteId, delete: true },
    ...changesBetween("task", library.tasks, dropNoteLinks(library.tasks, noteId)),
    ...changesBetween("focus", library.focuses, dropNoteFromFocuses(library.focuses, noteId)),
  ];
}

/** Deleting a task with every step under it. */
export function removeTaskChanges(tasks: readonly Task[], id: string): Change[] {
  return changesBetween("task", tasks, deleteTask([...tasks], id).tasks);
}

/** Apply only reviewed root IDs. No title search, text copying or reparenting. */
export function fileNoteTrees(notes: readonly Note[], roots: readonly string[], studio: boolean): Change[] {
  const byId = new Map(notes.map((note) => [note.id, note]));
  const changes: Change[] = [];
  for (const id of new Set(roots)) {
    const note = byId.get(id);
    if (!note || note.parentId !== null) throw new Error("Expected an existing root page");
    if (Boolean(note.studio) !== studio) changes.push({ collection: "note", id, set: { studio } });
  }
  return changes;
}
