import { noteWorkspaces } from "./workspaces";
import { newId, type Focus, type Note, type Origin, type Task } from "./schema";
import { recipesOf } from "./tasks";

/**
 * Rules about notes. A note's card (title, place in the tree) is on every
 * device; its text is fetched only when opened. So anything here that
 * needs text takes it as an argument — a body string, or `bodyOf`, a
 * lookup the caller provides from wherever it keeps the text.
 */

/** Looks up a note's Markdown; "" for a note with no text (or none loaded). */
export type BodyOf = (noteId: string) => string;

/** A note with its text beside it, for rendering and export. */
export interface NoteText {
  id: string;
  title: string;
  body: string;
}

/** Most recently edited first, same order as tasks. */
export function byRecentNotes(notes: readonly Note[]): Note[] {
  return [...notes].sort((a, b) => b.editedAt - a.editedAt || b.createdAt - a.createdAt);
}

/**
 * Sidebar order: hand-set sort first, most recently edited breaking ties —
 * so a list never dragged into an order still reads newest first.
 */
export function bySort(notes: readonly Note[]): Note[] {
  return [...notes].sort((a, b) => a.sort - b.sort || b.editedAt - a.editedAt || b.createdAt - a.createdAt);
}

/** All children of a note, in list order. */
export function childNotes(notes: readonly Note[], parentId: string): Note[] {
  return notes.filter((n) => n.parentId === parentId);
}

/** True when `id` sits somewhere under `ancestorId` in the tree. Cycle-safe. */
export function isUnderNote(notes: readonly Note[], id: string, ancestorId: string): boolean {
  const byId = new Map(notes.map((n) => [n.id, n]));
  const seen = new Set<string>();
  let current = byId.get(id);
  while (current && current.parentId !== null && !seen.has(current.id)) {
    seen.add(current.id);
    if (current.parentId === ancestorId) return true;
    current = byId.get(current.parentId);
  }
  return false;
}

/**
 * A note born by hand: blank, under `parentId` (or alone in the library),
 * stamped with who made it. One shape for every "new note".
 */
export function bornNote(opts: {
  id?: string;
  title?: string;
  parentId?: string | null;
  icon?: string | null;
  sort?: number;
  at: number;
  origin?: Origin | null;
}): Note {
  const origin = opts.origin ?? null;
  return {
    id: opts.id ?? newId(),
    title: opts.title ?? "",
    parentId: opts.parentId ?? null,
    icon: opts.icon ?? null,
    sort: opts.sort ?? 0,
    createdAt: opts.at,
    editedAt: opts.at,
    origin,
    editedBy: origin?.identityId ?? null,
  };
}

/** Membership follows containment only. Links, task references and title matches never move pages. */
export function studioNoteIds(notes: readonly Note[]): Set<string> {
  return new Set([...noteWorkspaces(notes)].filter(([, value]) => value === "studio").map(([id]) => id));
}

/** Removes a note; the notes nested under it climb up to where it was. */
export function removeNote(notes: readonly Note[], id: string): Note[] {
  const gone = notes.find((n) => n.id === id);
  if (!gone) return notes as Note[];
  return notes.filter((n) => n.id !== id).map((n) => (n.parentId === id ? { ...n, parentId: gone.parentId, ...(gone.studio ? { studio: true } : {}), ...(gone.workspace ? { workspace: gone.workspace } : {}) } : n));
}

/** No focus points at the note any more (it was deleted); the same list comes back when none did. */
export function dropNoteFromFocuses(focuses: readonly Focus[], noteId: string): Focus[] {
  return focuses.some((f) => f.noteId === noteId)
    ? focuses.map((f) => (f.noteId === noteId ? { ...f, noteId: null } : f))
    : (focuses as Focus[]);
}

/**
 * Matches one href that points at a library note, with or without .md;
 * group 1 is the id. Hosts vary between localhost and the deployed server,
 * so only the path suffix identifies a note — the one regex every surface
 * (editor, server routes, MCP) must share.
 */
export const NOTE_HREF = /\/note\/([A-Za-z0-9_-]+)(?:\.md)?$/;

/** A recipe block's link destination inside a note's Markdown: `/recipe/<id>`. */
export const RECIPE_HREF = /^\/recipe\/([A-Za-z0-9_-]+)$/;

/** Every Markdown link destination in a body, in order. */
function* linkTargets(body: string): Generator<string> {
  for (const match of body.matchAll(/\]\(<?([^()\s>]+)>?\)/g)) yield match[1]!;
}

/** Ids of every note the body page-links to, in order of appearance, deduped. */
export function linkedNoteIds(body: string): string[] {
  const ids = new Set<string>();
  // Only markdown link destinations count; /note/<id> in prose is not a link.
  for (const target of linkTargets(body)) {
    const note = target.split(/[?#]/)[0]!.match(NOTE_HREF);
    if (note) ids.add(note[1]!);
  }
  return [...ids];
}

/**
 * Ids of every recipe placed in the body as a block — a Markdown link to
 * `/recipe/<id>` — in order of appearance, deduped.
 */
export function recipeBlockIds(body: string): string[] {
  const ids = new Set<string>();
  for (const target of linkTargets(body)) {
    const recipe = target.match(RECIPE_HREF);
    if (recipe) ids.add(recipe[1]!);
  }
  return [...ids];
}

/** The line that places a recipe in a note's text as a block. */
export function recipeBlock(title: string, recipeId: string): string {
  return `[${title.replace(/[[\]\n]/g, " ").trim() || "recipe"}](/recipe/${recipeId})`;
}

/** A body with a recipe's block appended on a line of its own. */
export function withRecipeBlock(body: string, title: string, recipeId: string): string {
  return `${body.trimEnd()}${body.trim() === "" ? "" : "\n\n"}${recipeBlock(title, recipeId)}\n`;
}

/** A body with a recipe's block taken out; the same string back when it held none. */
export function withoutRecipeBlock(body: string, recipeId: string): string {
  const line = new RegExp(`^[ \\t]*\\[[^\\]\\n]*\\]\\(<?/recipe/${recipeId}>?\\)[ \\t]*\\n?`, "gm");
  if (!line.test(body)) return body;
  line.lastIndex = 0;
  return body.replace(line, "").trimEnd() + (body.endsWith("\n") ? "\n" : "");
}

/** One shelf of the recipe drawer: a note's recipes, and where the note sits. */
export interface RecipeShelf {
  /** The note the recipes belong to; null for the orphans. */
  note: Note | null;
  /** The focus whose tree the note sits in; null when the note is unfiled, or for the orphans. */
  focusId: string | null;
  /** The notes between the focus's index note (or the library's root) and this one, top-down. */
  path: Note[];
  recipes: Task[];
}

/** The focuses still in use, in their hand-set order. */
export function activeFocuses(focuses: readonly Focus[]): Focus[] {
  return focuses.filter((f) => f.archivedAt === null).sort((a, b) => a.sort - b.sort);
}

/**
 * Recipes shelved the way the library is: focus by focus (in their
 * order), each note of the tree in sidebar order carrying the recipes
 * that belong to it; then the notes outside every focus; and last the
 * orphans — recipes whose note is gone or was never set. Only notes with
 * recipes get a shelf. Cycle-safe.
 */
export function shelveRecipes(tasks: readonly Task[], notes: readonly Note[], focuses: readonly Focus[]): RecipeShelf[] {
  const byNote = new Map<string, Task[]>();
  const orphans: Task[] = [];
  for (const recipe of recipesOf([...tasks])) {
    const home = recipe.recipeNoteId !== null ? notes.find((n) => n.id === recipe.recipeNoteId) : undefined;
    if (!home) orphans.push(recipe);
    else byNote.set(home.id, [...(byNote.get(home.id) ?? []), recipe]);
  }
  const shelves: RecipeShelf[] = [];
  const seen = new Set<string>();
  const walk = (note: Note, focusId: string | null, path: Note[], index: boolean) => {
    if (seen.has(note.id)) return;
    seen.add(note.id);
    const recipes = byNote.get(note.id);
    if (recipes) shelves.push({ note, focusId, path, recipes });
    // A focus's index note is the focus itself: its children start the path.
    const below = index ? path : [...path, note];
    for (const child of bySort(childNotes(notes, note.id))) walk(child, focusId, below, false);
  };
  for (const focus of activeFocuses(focuses)) {
    const index = focus.noteId !== null ? notes.find((n) => n.id === focus.noteId) : undefined;
    if (index) walk(index, focus.id, [], true);
  }
  for (const root of bySort(notes.filter((n) => n.parentId === null))) walk(root, null, [], false);
  // Notes under a parent that no longer exists still get their shelf.
  for (const note of bySort(notes)) walk(note, null, [], false);
  if (orphans.length > 0) shelves.push({ note: null, focusId: null, path: [], recipes: orphans });
  return shelves;
}

export const MAX_FLAT_NOTES = 500;

/**
 * The note plus every note reachable from it — page links in bodies plus
 * parentId children — breadth-first with a visited set, so cycles and
 * diamond links each appear once. Empty when rootId is unknown. The limit
 * is a safety valve, not a product cap.
 */
export function collectReachableNotes(
  rootId: string,
  notes: readonly Note[],
  bodyOf: BodyOf,
  limit: number = MAX_FLAT_NOTES,
): { notes: Note[]; truncated: boolean } {
  const byId = new Map(notes.map((n) => [n.id, n]));
  const visited = new Set<string>();
  const queue: string[] = [];
  const found: Note[] = [];
  const enqueue = (id: string) => {
    if (!visited.has(id) && byId.has(id)) {
      visited.add(id);
      queue.push(id);
    }
  };
  enqueue(rootId);
  let truncated = false;
  while (queue.length > 0) {
    if (found.length >= limit) {
      truncated = true;
      break;
    }
    const note = byId.get(queue.shift()!)!;
    found.push(note);
    for (const id of linkedNoteIds(bodyOf(note.id))) enqueue(id);
    for (const child of bySort(childNotes(notes, note.id))) enqueue(child.id);
  }
  return { notes: found, truncated };
}

/** One note as shareable Markdown: "# title" then the body, or the body alone when untitled. */
export function renderNoteMarkdown(note: Pick<NoteText, "title" | "body">): string {
  const title = note.title.trim();
  return title === "" ? note.body : `# ${title}\n\n${note.body}`;
}

/**
 * The flat export: one Markdown document a model can take in one call —
 * every note rendered like the single share route, separated by rules.
 */
export function renderFlatMarkdown(notes: readonly Pick<NoteText, "title" | "body">[], truncated = false): string {
  const parts = notes.map(renderNoteMarkdown);
  if (truncated) parts.push(`<!-- truncated: ${MAX_FLAT_NOTES}-note limit -->`);
  return parts.join("\n\n---\n\n");
}

/**
 * Which focus a note belongs to, for display grouping: the note's parent
 * chain reaching a focus's index note wins, then the first task linking
 * the note, then null (no focus). Cycle-safe.
 */
export function focusOfNote(
  note: Note,
  notes: readonly Note[],
  focuses: readonly Focus[],
  tasks: readonly Task[],
): string | null {
  const byId = new Map(notes.map((n) => [n.id, n]));
  const seen = new Set<string>();
  let current: Note | undefined = note;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    const focus = focuses.find((f) => f.noteId === current!.id && f.archivedAt === null);
    if (focus) return focus.id;
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return tasks.find((t) => t.noteIds.includes(note.id))?.focusId ?? null;
}

/**
 * Which focus a recipe belongs to: its note's, when it lives in one — a
 * recipe has no focus of its own and follows its note through the
 * library. An orphan keeps the focus it was made under.
 */
export function focusOfRecipe(
  recipe: Task,
  notes: readonly Note[],
  focuses: readonly Focus[],
  tasks: readonly Task[],
): string | null {
  const home = recipe.recipeNoteId !== null ? notes.find((n) => n.id === recipe.recipeNoteId) : undefined;
  return home ? focusOfNote(home, notes, focuses, tasks) : recipe.focusId;
}
