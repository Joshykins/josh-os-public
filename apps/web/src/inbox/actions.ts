// Everything the inbox writes. The phone is never told what to do
// directly: it works that out from these documents. A reply goes out
// because an item says `reply` + `replyState: "queued"`; a notification is
// cleared on the phone because its item says `doneAt`.
import { isOpenInbox, newId, threadKeyOf, type Change, type Inbox, type Origin } from "@josh-os/core";
import type { RcsRoute } from "./contacts";
import type { SyncStore } from "../sync/store";

const WEB_ORIGIN: Origin = { author: "Owner", agent: null, host: null, via: "web", identityId: null };

export const inboxPath = (id: string | null = null): string => (id === null ? "#/inbox" : `#/inbox/${encodeURIComponent(id)}`);
export const textsPath = (thread: string | null = null): string =>
  thread === null ? "#/inbox/texts" : `#/inbox/texts/${encodeURIComponent(thread)}`;

export const pixelPath = `${textsPath()}/pixel`;
export const pixelThreadPath = (number: string) => `${pixelPath}/${encodeURIComponent(number)}`;
export const linkedPath = `${textsPath()}/gm`;
export const chatPath = (id: string) => `${linkedPath}/${encodeURIComponent(id)}`;

const set = (id: string, fields: Partial<Inbox>): Change => ({ collection: "inbox", id, set: fields });

/** The texts of one conversation, by the other person's number. */
const inThread = (items: readonly Inbox[], thread: string): Inbox[] => {
  const key = threadKeyOf({ app: "sms", thread });
  return items.filter((item) => item.kind === "text" && threadKeyOf({ app: item.app ?? "sms", thread: item.thread }) === key);
};

// --- pure: the writes, worked out -------------------------------------------------

export function unconfirmed(item: Inbox): boolean {
  return !!item.replyRcs && item.replyState === "failed" && !!item.replyError?.startsWith("RCS unconfirmed");
}

/**
 * Approving a reply to `item`: these exact words, queued for the phone.
 * Answering a text answers the conversation, so the person's earlier
 * texts that were still waiting are finished too. Null when there is
 * nothing to send.
 */
export function replyChanges(items: readonly Inbox[], item: Inbox, words: string, now: number, image?: string, route?: RcsRoute): Change[] | null {
  if (unconfirmed(item) || (item.replyRcs && item.replyRcs !== route?.rcs)) return null;
  const reply = words.trim();
  if ((!reply && !image) || (image && item.kind !== "text")) return null;
  const changes: Change[] = [set(item.id, { reply,
    ...(route ? { replyRcs: route.rcs, deviceId: route.deviceId } : {}),
    ...(image || item.replyImage ? { replyImage: image ?? null } : {}), replyState: "queued", replyError: null })];
  if (item.kind === "text" && item.thread) {
    for (const other of inThread(items, item.thread)) {
      if (other.id !== item.id && other.direction === "in" && isOpenInbox(other)) changes.push(set(other.id, { doneAt: now }));
    }
  }
  return changes;
}

/**
 * A text written into a conversation (or to a number never texted
 * before). It rides on what is already there when it can — a draft the AI
 * left waiting, or the newest text still waiting for an answer — and
 * otherwise becomes a new outgoing item, the same shape the AI's
 * `draft_text` makes, already approved.
 */
export function textChanges(items: readonly Inbox[], thread: string, words: string, now: number, id: string = newId(), image?: string, route?: RcsRoute): Change[] | null {
  const reply = words.trim();
  if ((!reply && !image) || thread.trim() === "") return null;
  const known = inThread(items, thread).sort((a, b) => b.at - a.at);

  const waitingDraft = known.find((item) => item.direction === "out" && isOpenInbox(item) && item.replyState === null && item.text === "");
  const unanswered = known.find(
    (item) => item.direction === "in" && isOpenInbox(item) && (item.replyState === null || (item.replyState === "failed" && !unconfirmed(item) && (!item.replyRcs || item.replyRcs === route?.rcs))),
  );
  const target = waitingDraft ?? unanswered;
  if (target) return replyChanges(items, target, reply, now, image, route);

  return [
    set(id, {
      kind: "text",
      direction: "out",
      app: "sms",
      appName: known[0]?.appName ?? null,
      sender: known.find((item) => item.sender)?.sender ?? null,
      thread,
      // The phone that holds this conversation sends it; a new number goes to whichever phone asks.
      deviceId: route?.deviceId ?? known[0]?.deviceId ?? null,
      ...(route ? { replyRcs: route.rcs } : {}),
      canReply: true,
      level: "normal",
      reply,
      ...(image ? { replyImage: image } : {}),
      replyState: "queued",
      at: now,
      createdAt: now,
      origin: WEB_ORIGIN,
    }),
  ];
}

/**
 * Taking a reply back before the phone has sent it. A text that was only
 * ever this reply (started here, no draft behind it) goes away entirely.
 */
export function cancelChanges(item: Inbox): Change[] {
  const onlyThis = item.direction === "out" && item.text === "" && !item.draft;
  if (onlyThis) return [{ collection: "inbox", id: item.id, delete: true }];
  return [set(item.id, { reply: null, ...(item.replyRcs ? { replyRcs: null } : {}), ...(item.replyImage ? { replyImage: null } : {}), replyState: null, replyError: null })];
}

/** Finishing items, and the writes that bring exactly those back. */
export function finishChanges(items: readonly Inbox[], now: number): { finish: Change[]; undo: Change[] } {
  const open = items.filter(isOpenInbox);
  return {
    finish: open.map((item) => set(item.id, { doneAt: now })),
    undo: open.map((item) => set(item.id, { doneAt: null })),
  };
}

// --- with the store ------------------------------------------------------------

/** Send (approve) a reply to an item. False when there was nothing to send. */
export function sendReply(store: SyncStore, id: string, words: string, image?: string, route?: RcsRoute): boolean {
  const item = store.get("inbox", id);
  if (!item) return false;
  const changes = replyChanges(store.list("inbox"), item, words, Date.now(), image, route);
  if (!changes) return false;
  store.apply(changes);
  return true;
}

/** Send a text into a conversation, or to a new number. False when there was nothing to send. */
export function sendText(store: SyncStore, thread: string, words: string, image?: string, route?: RcsRoute): boolean {
  const changes = textChanges(store.list("inbox"), thread, words, Date.now(), newId(), image, route);
  if (!changes) return false;
  store.apply(changes);
  return true;
}

export function cancelReply(store: SyncStore, id: string): void {
  const item = store.get("inbox", id);
  if (item && item.replyState === "queued") store.apply(cancelChanges(item));
}

/** Try a reply the phone could not send again, word for word. */
export function retryReply(store: SyncStore, id: string, route?: RcsRoute): void {
  const item = store.get("inbox", id);
  if (item && (item.replyRcs ?? undefined) === route?.rcs && (!route || route.deviceId === item.deviceId) && !unconfirmed(item) && item.replyState === "failed" && (item.reply || item.replyImage)) store.set("inbox", id, { replyState: "queued", replyError: null });
}

/** Opens or closes an item in place. The address says which one is open, so Back and a reload agree. */
export function showItem(id: string | null): void {
  history.replaceState(null, "", inboxPath(id));
  dispatchEvent(new HashChangeEvent("hashchange"));
}

/** Clears items from the inbox. Returns how to bring them back. */
export function finish(store: SyncStore, ids: readonly string[]): () => void {
  const items = ids.flatMap((id) => store.get("inbox", id) ?? []);
  const { finish: done, undo } = finishChanges(items, Date.now());
  store.apply(done);
  return () => store.apply(undo);
}
