import { COLLECTIONS, type BodyOf, type CollectionName, type DocOf, type Focus, type Library, type Note, type Task } from "@josh-os/core";
import type { DocStore } from "./db";

/**
 * Everything the server-side readers need — the AI tools, search, the
 * share links — as plain lists: focuses, notes, tasks, and every note's
 * text. Unlike a device, the server has all the text at hand.
 */
export interface LibraryView extends Library {
  /** The change number this view was read at. */
  rev: number;
  /** Each note's Markdown by note id. */
  bodies: Map<string, string>;
  bodyOf: BodyOf;
}

/**
 * Reads the library out of storage, and keeps the result until something
 * changes. Reads far outnumber writes, so most calls cost nothing.
 */
export class LibraryReader {
  private cached: LibraryView | null = null;

  constructor(private readonly store: DocStore) {}

  get(): LibraryView {
    if (this.cached && this.cached.rev === this.store.rev) return this.cached;
    const bodies = new Map<string, string>();
    for (const body of this.read("noteBody")) bodies.set(body.id, body.markdown);
    this.cached = {
      rev: this.store.rev,
      focuses: this.read("focus") as Focus[],
      notes: this.read("note") as Note[],
      tasks: this.read("task") as Task[],
      bodies,
      bodyOf: (noteId) => bodies.get(noteId) ?? "",
    };
    return this.cached;
  }

  private read<C extends CollectionName>(collection: C): DocOf<C>[] {
    const docs: DocOf<C>[] = [];
    for (const stored of this.store.list(collection)) {
      // Parsing fills in fields added since the document was saved.
      const parsed = COLLECTIONS[collection].schema.safeParse(stored.fields);
      if (parsed.success) docs.push(parsed.data as DocOf<C>);
    }
    return docs;
  }
}
