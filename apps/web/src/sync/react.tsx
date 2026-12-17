import { createContext, useCallback, useContext, useEffect, useSyncExternalStore, type ReactNode } from "react";
import type { CollectionName, DocOf } from "@josh-os/core";
import type { Connection } from "./connection";
import type { SyncStatus, SyncStore } from "./store";

const StoreContext = createContext<SyncStore | null>(null);

export function StoreProvider({ store, children }: { store: SyncStore; children: ReactNode }) {
  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
}

export function useStore(): SyncStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error("useStore must be used inside <StoreProvider>");
  return store;
}

/** Every document in a collection. Re-renders only when that collection changes. */
export function useCollection<C extends CollectionName>(collection: C): DocOf<C>[] {
  const store = useStore();
  const subscribe = useCallback((listener: () => void) => store.subscribe(collection, listener), [store, collection]);
  return useSyncExternalStore(subscribe, () => store.list(collection));
}

/** One document, or null. Re-renders only when that document changes. */
export function useDoc<C extends CollectionName>(collection: C, id: string | null): DocOf<C> | null {
  const store = useStore();
  const subscribe = useCallback((listener: () => void) => store.subscribe(collection, listener), [store, collection]);
  return useSyncExternalStore(subscribe, () => (id === null ? null : store.get(collection, id)));
}

const ConnectionContext = createContext<Connection | null>(null);

export function ConnectionProvider({ connection, children }: { connection: Connection; children: ReactNode }) {
  return <ConnectionContext.Provider value={connection}>{children}</ConnectionContext.Provider>;
}

/**
 * Follows a document that is only sent on request (a note's text) for as
 * long as the caller is on screen. Read it with `useDoc`.
 */
export function useWatch(collection: CollectionName, id: string | null): void {
  const connection = useContext(ConnectionContext);
  useEffect(() => {
    if (!connection || id === null) return;
    const ref = { collection, id };
    connection.watch(ref, true);
    return () => connection.watch(ref, false);
  }, [connection, collection, id]);
}

export function useSyncStatus(): SyncStatus {
  const store = useStore();
  return useSyncExternalStore(store.subscribeStatus, store.getStatus);
}
