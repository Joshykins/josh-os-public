// The library as the notes screens read it, and the small things they
// remember on this device: which pages are unfolded, which was open last.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { inWorkspace, type Scope, type Note } from "@josh-os/core";
import { useCollection, useStore } from "../sync/react";
import { useLeaving, withoutLeaving } from "./actions";
import { buildTree, type TreeIndex } from "./model";

export interface Library {
  notes: readonly Note[];
  tree: TreeIndex;
}

/** Every page, sorted into its tree. Pages on their way out are already gone from it. */
export function useLibrary(scope: Scope): Library {
  const all = useCollection("note");
  const focuses = useCollection("focus");
  const gone = useLeaving();
  const notes = useMemo(() => {
    const present = withoutLeaving(all, gone);
    return inWorkspace(present, scope);
  }, [all, gone, scope]);
  const tree = useMemo(() => buildTree(notes, focuses), [notes, focuses]);
  return useMemo(() => ({ notes, tree }), [notes, tree]);
}

/** Whether the server is reachable right now. Changes rarely, unlike the full sync status. */
export function useOnline(): boolean {
  const store = useStore();
  return useSyncExternalStore(store.subscribeStatus, () => store.getStatus().online);
}

export function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const on = () => setMatches(media.matches);
    on();
    media.addEventListener("change", on);
    return () => media.removeEventListener("change", on);
  }, [query]);
  return matches;
}

/** The time, refreshed now and then, for "5 min ago" lines. */
export function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

// --- remembered on this device ----------------------------------------------------

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode or a full disk: forgetting this is harmless.
  }
}

const OPEN_KEY = "josh-os:notes:open";
const lastKey = (scope: Scope) => `josh-os:${scope === "all" ? "notes" : scope}:last`;

let openIds: ReadonlySet<string> = new Set<string>(
  (() => {
    try {
      const saved: unknown = JSON.parse(read(OPEN_KEY) ?? "[]");
      return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : [];
    } catch {
      return [];
    }
  })(),
);
const openListeners = new Set<() => void>();

function setOpenIds(next: ReadonlySet<string>): void {
  openIds = next;
  write(OPEN_KEY, JSON.stringify([...next]));
  for (const listener of openListeners) listener();
}

/** The pages whose children are showing in the tree. */
export function useOpenIds(): ReadonlySet<string> {
  return useSyncExternalStore(
    (listener) => {
      openListeners.add(listener);
      return () => openListeners.delete(listener);
    },
    () => openIds,
  );
}

export function setOpen(ids: readonly string[], open: boolean): void {
  if (ids.every((id) => openIds.has(id) === open)) return;
  const next = new Set(openIds);
  for (const id of ids) {
    if (open) next.add(id);
    else next.delete(id);
  }
  setOpenIds(next);
}

export const lastOpenNote = (scope: Scope): string | null => read(lastKey(scope));
export const rememberNote = (id: string, scope: Scope): void => write(lastKey(scope), id);
