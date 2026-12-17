import { isOpenInbox, toOps, type Change, type Inbox } from "@josh-os/core";
import type { SyncHub } from "./hub";
import type { InboxReader } from "./inboxReader";

/**
 * Keeps the inbox from growing forever. Every device holds the whole
 * inbox, and a phone sees a lot of notifications; once one has been dealt
 * with for a month nobody needs it. Texts are kept: a conversation should
 * read back as far as it goes.
 */

const KEEP_DONE_MS = 30 * 24 * 60 * 60_000;
const EVERY_MS = 6 * 60 * 60_000;
/** Deleted a slice at a time, so no single sync message is huge. */
const SLICE = 400;

/** The deletes that clear out long-finished notifications and AI items. */
export function staleInbox(items: readonly Inbox[], now: number): Change[] {
  const changes: Change[] = [];
  for (const item of items) {
    if (item.kind === "text" || isOpenInbox(item)) continue;
    if (now - item.doneAt! > KEEP_DONE_MS) changes.push({ collection: "inbox", id: item.id, delete: true });
  }
  return changes;
}

/** Tidies now and then for as long as the server runs. Returns the way to stop. */
export function startInboxUpkeep(hub: SyncHub, inbox: InboxReader): () => void {
  const tidy = (): void => {
    try {
      const stale = staleInbox(inbox.all(), Date.now());
      for (let start = 0; start < stale.length; start += SLICE) hub.apply(toOps(stale.slice(start, start + SLICE)));
    } catch (error) {
      console.error("inbox upkeep failed:", error);
    }
  };
  // Shortly after start (not during it), then a few times a day.
  const first = setTimeout(tidy, 30_000);
  const timer = setInterval(tidy, EVERY_MS);
  first.unref?.();
  timer.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
