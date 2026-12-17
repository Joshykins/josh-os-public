// What the notes screens do to the library: open a page, make one, move
// one, remove one (with a moment to take it back).
import { useSyncExternalStore } from "react";
import { inWorkspace, newId, type Scope, type Note, type Origin } from "@josh-os/core";
import type { SyncStore } from "../sync/store";
import { buildTree, displayTitle, planRemove, sortForNew, type NotePatch } from "./model";

// --- getting around ------------------------------------------------------------

export const libraryPath = (studio: boolean): string => studio ? "#/studio/notes" : "#/notes";
export const notePath = (id: string, studio = false): string => `${libraryPath(studio)}/${encodeURIComponent(id)}`;

export function openNote(id: string, studio = false): void {
  location.hash = notePath(id, studio);
}

export function openLibrary(studio: boolean): void {
  location.hash = libraryPath(studio);
}

/** The page whose title should take the caret as soon as it opens (a page just made). */
let titleFocus: string | null = null;

export function takeTitleFocus(id: string): boolean {
  if (titleFocus !== id) return false;
  titleFocus = null;
  return true;
}

// --- making --------------------------------------------------------------------

const WEB_ORIGIN: Origin = { author: "Owner", agent: null, host: null, via: "web", identityId: null };

/** Makes a page, at the end of its siblings, and returns its id. */
export function createPage(store: SyncStore, options: { scope?: Scope; parentId?: string | null; title?: string; focusTitle?: boolean } = {}): string {
  const id = newId();
  const now = Date.now();
  const parentId = options.parentId ?? null;
  const all = store.list("note");
  const scope = options.scope ?? "all";
  const tree = buildTree(parentId ? all : inWorkspace(all, scope));
  store.set("note", id, {
    title: options.title ?? "",
    ...(!parentId && scope === "studio" ? { studio: true } : {}),
    ...(!parentId && scope === "work" ? { workspace: scope } : {}),
    parentId,
    icon: null,
    sort: sortForNew(tree, parentId),
    createdAt: now,
    editedAt: now,
    origin: WEB_ORIGIN,
    editedBy: null,
  });
  // The text exists from the start, so opening the page never waits on the server.
  store.set("noteBody", id, { markdown: "", editedAt: now });
  if (options.focusTitle) titleFocus = id;
  return id;
}

export function applyPatches(store: SyncStore, patches: readonly NotePatch[]): void {
  for (const { id, ...fields } of patches) store.set("note", id, fields);
}

// --- removing ------------------------------------------------------------------

/**
 * A removed page is hidden at once but only truly removed a few seconds
 * later, so "Undo" is nothing more than not doing it.
 */
const leaving = new Map<string, { timer: ReturnType<typeof setTimeout>; store: SyncStore }>();
const leavingListeners = new Set<() => void>();
let leavingIds: ReadonlySet<string> = new Set();

function emitLeaving(): void {
  leavingIds = new Set(leaving.keys());
  for (const listener of leavingListeners) listener();
}

/** Ids of pages on their way out; the library is shown as if they were already gone. */
export function useLeaving(): ReadonlySet<string> {
  return useSyncExternalStore(
    (listener) => {
      leavingListeners.add(listener);
      return () => leavingListeners.delete(listener);
    },
    () => leavingIds,
  );
}

export const UNDO_MS = 6000;

export function removePage(store: SyncStore, id: string): void {
  if (leaving.has(id) || !store.get("note", id)) return;
  leaving.set(id, { store, timer: setTimeout(() => commitRemove(id), UNDO_MS) });
  emitLeaving();
}

export function undoRemove(id: string): void {
  const entry = leaving.get(id);
  if (!entry) return;
  clearTimeout(entry.timer);
  leaving.delete(id);
  emitLeaving();
}

function commitRemove(id: string): void {
  const entry = leaving.get(id);
  if (!entry) return;
  clearTimeout(entry.timer);
  leaving.delete(id);
  const { store } = entry;
  if (store.get("note", id)) {
    // Its children climb up to where it was; nothing under it is lost.
    applyPatches(store, planRemove(buildTree(store.list("note")), id));
    for (const focus of store.list("focus")) {
      if (focus.noteId === id) store.set("focus", focus.id, { noteId: null });
    }
    store.remove("note", id);
    store.remove("noteBody", id);
  }
  emitLeaving();
}

/** Closing the app mid-countdown must not bring a removed page back. */
if (typeof addEventListener === "function") {
  addEventListener("pagehide", () => {
    for (const id of [...leaving.keys()]) commitRemove(id);
  });
}

/** The library as it will be once every page on its way out is gone. */
export function withoutLeaving(notes: readonly Note[], gone: ReadonlySet<string>): readonly Note[] {
  if (gone.size === 0) return notes;
  const byId = new Map(notes.map((note) => [note.id, note]));
  const climb = (parentId: string | null): Pick<Note, "parentId" | "studio" | "workspace"> => {
    let current = parentId;
    const seen = new Set<string>();
    while (current !== null && gone.has(current) && !seen.has(current)) {
      seen.add(current);
      const parent = byId.get(current);
      if (parent?.studio) return { parentId: null, studio: true };
      if (parent?.workspace) return { parentId: null, workspace: parent.workspace };
      current = parent?.parentId ?? null;
    }
    return { parentId: current };
  };
  const kept: Note[] = [];
  for (const note of notes) {
    if (gone.has(note.id)) continue;
    const patch = climb(note.parentId);
    kept.push(patch.parentId === note.parentId ? note : { ...note, ...patch });
  }
  return kept;
}

// --- the one message at the bottom of the screen ---------------------------------

export interface Toast {
  id: number;
  text: string;
  action: { label: string; run: () => void } | null;
}

let toast: Toast | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let toastSeq = 0;
const toastListeners = new Set<() => void>();

function setToast(next: Toast | null): void {
  toast = next;
  for (const listener of toastListeners) listener();
}

export function showToast(text: string, action: Toast["action"] = null, ms = UNDO_MS): void {
  if (toastTimer) clearTimeout(toastTimer);
  setToast({ id: ++toastSeq, text, action });
  toastTimer = setTimeout(() => setToast(null), ms);
}

export function hideToast(): void {
  if (toastTimer) clearTimeout(toastTimer);
  setToast(null);
}

export function useToast(): Toast | null {
  return useSyncExternalStore(
    (listener) => {
      toastListeners.add(listener);
      return () => toastListeners.delete(listener);
    },
    () => toast,
  );
}

/** Removes a page and offers to take it back. Returns the page to show instead, if any. */
export function removeWithUndo(store: SyncStore, id: string, onUndo?: () => void): void {
  const note = store.get("note", id);
  if (!note) return;
  removePage(store, id);
  showToast(`Removed “${displayTitle(note)}”`, {
    label: "Undo",
    run: () => {
      undoRemove(id);
      onUndo?.();
    },
  });
}
