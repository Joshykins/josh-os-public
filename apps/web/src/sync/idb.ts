import type { Op, StoredDoc } from "@josh-os/core";
import type { Persistence, Snapshot } from "./store";

const DB_NAME = "josh-os";
const DOCS = "docs";
const META = "meta";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore(DOCS, { keyPath: ["collection", "id"] });
      db.createObjectStore(META);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("could not open local storage"));
  });
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("local storage read failed"));
  });
}

/**
 * The device's copy on disk (IndexedDB). Reads happen once at startup;
 * writes are collected and saved together a moment later, so a burst of
 * typing costs one small save.
 */
export async function openLocalCopy(): Promise<{ snapshot: Snapshot; persistence: Persistence }> {
  const db = await open();

  const read = db.transaction([DOCS, META], "readonly");
  const [docs, outbox, sync] = await Promise.all([
    done(read.objectStore(DOCS).getAll() as IDBRequest<StoredDoc[]>),
    done(read.objectStore(META).get("outbox") as IDBRequest<Op[] | undefined>),
    done(read.objectStore(META).get("sync") as IDBRequest<{ rev: number; dbId: string | null } | undefined>),
  ]);

  let queuedDocs = new Map<string, StoredDoc>();
  let queuedOutbox: Op[] | null = null;
  let queuedMeta: { rev: number; dbId: string | null } | null = null;
  let clearFirst = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function flush(): void {
    timer = null;
    const tx = db.transaction([DOCS, META], "readwrite");
    const docStore = tx.objectStore(DOCS);
    const metaStore = tx.objectStore(META);
    if (clearFirst) docStore.clear();
    for (const doc of queuedDocs.values()) docStore.put(doc);
    if (queuedOutbox) metaStore.put(queuedOutbox, "outbox");
    if (queuedMeta) metaStore.put(queuedMeta, "sync");
    queuedDocs = new Map();
    queuedOutbox = null;
    queuedMeta = null;
    clearFirst = false;
    tx.onerror = () => console.warn("josh-os: saving the local copy failed", tx.error);
  }

  function schedule(): void {
    if (timer === null) timer = setTimeout(flush, 60);
  }

  // Leaving the page: save whatever is still waiting.
  addEventListener("pagehide", () => {
    if (timer !== null) {
      clearTimeout(timer);
      flush();
    }
  });

  const persistence: Persistence = {
    saveDocs(changed) {
      for (const doc of changed) queuedDocs.set(`${doc.collection}/${doc.id}`, doc);
      schedule();
    },
    saveOutbox(next) {
      queuedOutbox = next.slice();
      schedule();
    },
    saveMeta(meta) {
      queuedMeta = meta;
      schedule();
    },
    clearDocs() {
      queuedDocs = new Map();
      clearFirst = true;
      schedule();
    },
  };

  return {
    snapshot: { docs, outbox: outbox ?? [], rev: sync?.rev ?? 0, dbId: sync?.dbId ?? null },
    persistence,
  };
}
