import { bySort, type Focus, type Note } from "@josh-os/core";

/**
 * The pure parts of the library: ordering, the tree, and moving pages
 * around. No React, no store. What a link to a note or a recipe looks like
 * when read (NOTE_HREF, RECIPE_HREF, linkedNoteIds) and the sidebar's order
 * (bySort) are the shared rules in @josh-os/core.
 */

// --- links, as written into a note's Markdown -----------------------------------

export const noteHref = (id: string): string => `/note/${id}`;
export const recipeHref = (id: string): string => `/recipe/${id}`;

// --- ordering -----------------------------------------------------------------

export function byRecent(notes: readonly Note[]): Note[] {
  return [...notes].sort((a, b) => b.editedAt - a.editedAt || b.createdAt - a.createdAt);
}

export const displayTitle = (note: Pick<Note, "title">): string => note.title.trim() || "Untitled";

/** The project heading already supplies this prefix. Keep full titles in search and the editor. */
export function sidebarTitle(title: string, studio: boolean): string {
  if (!studio) return title;
  return title.replace(/^Studio(?:\s*[-–—:]\s*|\s+)/i, "").trim() || title;
}

// --- the tree -----------------------------------------------------------------

export interface TreeIndex {
  byId: Map<string, Note>;
  /** Children of each note in sidebar order; the key "" holds the roots. */
  children: Map<string, Note[]>;
}

/**
 * Sorts every note under its parent. A note whose parent is missing (or
 * that sits in a loop) is shown at the root, so nothing is ever lost from
 * view. Roots that are a focus's index page come first, in focus order.
 */
export function buildTree(notes: readonly Note[], focuses: readonly Focus[] = []): TreeIndex {
  const byId = new Map(notes.map((note) => [note.id, note]));
  const buckets = new Map<string, Note[]>();
  for (const note of notes) {
    const parent = note.parentId !== null && byId.has(note.parentId) && !inLoop(note, byId) ? note.parentId : "";
    const list = buckets.get(parent);
    if (list) list.push(note);
    else buckets.set(parent, [note]);
  }
  const focusRank = new Map<string, number>();
  [...focuses]
    .filter((focus) => focus.archivedAt === null && focus.noteId !== null)
    .sort((a, b) => a.sort - b.sort)
    .forEach((focus, index) => focusRank.set(focus.noteId!, index));

  const children = new Map<string, Note[]>();
  for (const [parent, list] of buckets) {
    const sorted = bySort(list);
    if (parent === "" && focusRank.size > 0) {
      sorted.sort((a, b) => (focusRank.get(a.id) ?? Infinity) - (focusRank.get(b.id) ?? Infinity));
    }
    children.set(parent, sorted);
  }
  return { byId, children };
}

function inLoop(note: Note, byId: Map<string, Note>): boolean {
  const seen = new Set<string>([note.id]);
  let current = note.parentId !== null ? byId.get(note.parentId) : undefined;
  while (current) {
    if (seen.has(current.id)) return true;
    seen.add(current.id);
    current = current.parentId !== null ? byId.get(current.parentId) : undefined;
  }
  return false;
}

export interface TreeRow {
  note: Note;
  depth: number;
  hasChildren: boolean;
  open: boolean;
}

/** The rows on screen: every root, and the children of whatever is open. */
export function visibleRows(tree: TreeIndex, open: ReadonlySet<string>, hidden: ReadonlySet<string> = new Set()): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (parent: string, depth: number): void => {
    for (const note of tree.children.get(parent) ?? []) {
      if (hidden.has(note.id)) continue;
      const kids = (tree.children.get(note.id) ?? []).filter((kid) => !hidden.has(kid.id));
      const isOpen = open.has(note.id);
      rows.push({ note, depth, hasChildren: kids.length > 0, open: isOpen });
      if (isOpen && kids.length > 0) walk(note.id, depth + 1);
    }
  };
  walk("", 0);
  return rows;
}

/** The pages from the root down to (not including) this note. */
export function ancestors(tree: TreeIndex, id: string): Note[] {
  const path: Note[] = [];
  const seen = new Set<string>([id]);
  let current = tree.byId.get(id);
  while (current && current.parentId !== null) {
    const parent = tree.byId.get(current.parentId);
    if (!parent || seen.has(parent.id)) break;
    seen.add(parent.id);
    path.unshift(parent);
    current = parent;
  }
  return path;
}

export function isDescendant(tree: TreeIndex, id: string, maybeAncestor: string): boolean {
  return ancestors(tree, id).some((note) => note.id === maybeAncestor);
}

// --- moving -------------------------------------------------------------------

export type DropZone = "before" | "after" | "inside";

export interface NotePatch {
  id: string;
  parentId?: string | null;
  sort?: number;
  studio?: boolean;
  workspace?: Note["workspace"];
}

/**
 * What to write so `id` lands before, after, or inside `targetId`. Returns
 * no patches when the move is impossible (onto itself, into its own
 * subtree) or changes nothing. Siblings are renumbered only as far as
 * needed to make the new order hold.
 */
export function planMove(tree: TreeIndex, id: string, targetId: string, zone: DropZone): NotePatch[] {
  const note = tree.byId.get(id);
  const target = tree.byId.get(targetId);
  if (!note || !target || id === targetId) return [];
  if (isDescendant(tree, targetId, id)) return [];

  const parentId = zone === "inside" ? target.id : effectiveParent(tree, target);
  const siblings = (tree.children.get(parentId ?? "") ?? []).filter((sibling) => sibling.id !== id);
  let index: number;
  if (zone === "inside") index = siblings.length;
  else {
    const at = siblings.findIndex((sibling) => sibling.id === target.id);
    index = zone === "before" ? at : at + 1;
  }
  const order = [...siblings.slice(0, index), note, ...siblings.slice(index)];

  const patches: NotePatch[] = [];
  order.forEach((sibling, position) => {
    const patch: NotePatch = { id: sibling.id };
    if (sibling.sort !== position) patch.sort = position;
    if (sibling.id === id && note.parentId !== parentId) {
      patch.parentId = parentId;
      const root = ancestors(tree, id)[0];
      if (parentId === null && root?.studio) patch.studio = true;
      if (parentId === null && root?.workspace) patch.workspace = root.workspace;
      if (parentId !== null && note.workspace) patch.workspace = null;
      if (parentId !== null && note.studio) patch.studio = false;
    }
    if (patch.sort !== undefined || patch.parentId !== undefined) patches.push(patch);
  });
  // Dropping a page exactly where it already sits writes nothing.
  const before = (tree.children.get(effectiveParent(tree, note) ?? "") ?? []).map((sibling) => sibling.id).join();
  if (effectiveParent(tree, note) === parentId && before === order.map((sibling) => sibling.id).join()) return [];
  return patches;
}

/** The parent a note is shown under: null when its stored parent is gone. */
function effectiveParent(tree: TreeIndex, note: Note): string | null {
  return note.parentId !== null && tree.byId.has(note.parentId) ? note.parentId : null;
}

/** Where a brand-new page goes among its siblings: at the end. */
export function sortForNew(tree: TreeIndex, parentId: string | null): number {
  const siblings = tree.children.get(parentId ?? "") ?? [];
  return siblings.reduce((max, sibling) => Math.max(max, sibling.sort), -1) + 1;
}

/** Removing a page: its children climb up to where it was. */
export function planRemove(tree: TreeIndex, id: string): NotePatch[] {
  const gone = tree.byId.get(id);
  if (!gone) return [];
  return [...tree.byId.values()].filter((note) => note.parentId === id).map((note) => ({ id: note.id, parentId: gone.parentId, ...(gone.studio ? { studio: true } : {}), ...(gone.workspace ? { workspace: gone.workspace } : {}) }));
}

// --- finding ------------------------------------------------------------------

/**
 * How well `text` answers `query`: 0 for no match, higher for better.
 * Whole-prefix beats word-prefix beats substring beats scattered letters.
 */
export function matchScore(text: string, query: string): number {
  const t = text.toLowerCase();
  const q = query.trim().toLowerCase();
  if (q === "") return 1;
  if (t === q) return 100;
  if (t.startsWith(q)) return 80;
  const at = t.indexOf(q);
  if (at >= 0) return /[\s\-_/([]/.test(t[at - 1] ?? " ") ? 60 : 40;
  // Every word of the query starts some word of the text.
  const words = q.split(/\s+/).filter(Boolean);
  if (words.length > 1 && words.every((word) => t.split(/[\s\-_/]+/).some((part) => part.startsWith(word)))) return 30;
  // Letters in order ("mtg" finds "Meeting notes").
  let from = 0;
  for (const letter of q.replace(/\s+/g, "")) {
    from = t.indexOf(letter, from);
    if (from < 0) return 0;
    from += 1;
  }
  return q.length >= 2 ? 10 : 0;
}

export function findNotes(notes: readonly Note[], query: string, limit = 8): Note[] {
  const q = query.trim();
  if (q === "") return byRecent(notes).slice(0, limit);
  return notes
    .map((note) => ({ note, score: matchScore(displayTitle(note), q) }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score || b.note.editedAt - a.note.editedAt)
    .slice(0, limit)
    .map((hit) => hit.note);
}

/** "just now", "5 min ago", "yesterday", "12 Mar". */
export function timeAgo(at: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  const date = new Date(at);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
}
