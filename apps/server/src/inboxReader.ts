import { InboxSchema, type Inbox } from "@josh-os/core";
import type { DocStore } from "./db";

/**
 * Reads the inbox out of storage and keeps the list until something
 * changes, the same way the library reader does.
 */
export class InboxReader {
  private cached: { rev: number; items: Inbox[] } | null = null;

  constructor(private readonly store: DocStore) {}

  all(): Inbox[] {
    if (this.cached && this.cached.rev === this.store.rev) return this.cached.items;
    const items: Inbox[] = [];
    for (const stored of this.store.list("inbox")) {
      // Parsing fills in fields added since the item was saved.
      const parsed = InboxSchema.safeParse(stored.fields);
      if (parsed.success) items.push(parsed.data);
    }
    this.cached = { rev: this.store.rev, items };
    return items;
  }

  byId(id: string): Inbox | null {
    return this.all().find((item) => item.id === id) ?? null;
  }
}
