import { foldReactions, type Reaction } from "./reactions";
import type { Inbox } from "./schema";

/**
 * The rules of the inbox, shared by the server (which decides what the
 * phone and the AI are told) and the app (which shows it).
 */

/** Still waiting on you. */
export function isOpenInbox(item: Pick<Inbox, "doneAt">): boolean {
  return item.doneAt === null;
}

/** Open, and no AI has said how much it matters yet. */
export function needsTriage(item: Pick<Inbox, "doneAt" | "level" | "direction">): boolean {
  return item.doneAt === null && item.level === null && item.direction === "in";
}

/** A reply the AI wrote that you have not yet approved, changed or thrown away. */
export function hasPendingDraft(item: Pick<Inbox, "doneAt" | "draft" | "replyState">): boolean {
  return item.doneAt === null && item.draft !== null && item.draft !== "" && item.replyState === null;
}

const RANK: Record<string, number> = { urgent: 0, normal: 1, low: 2 };
/** Something not looked at yet sits with the normal things: it might matter. */
const rankOf = (item: Pick<Inbox, "level">): number => (item.level === null ? 1 : RANK[item.level]!);

/** Urgent first, then normal, then low; newest first inside each. */
export function byInboxOrder<T extends Pick<Inbox, "level" | "at" | "createdAt">>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => rankOf(a) - rankOf(b) || b.at - a.at || b.createdAt - a.createdAt);
}

/** What the inbox shows: everything still open, in order. */
export function openInbox(items: readonly Inbox[]): Inbox[] {
  return byInboxOrder(items.filter(isOpenInbox));
}

/**
 * Names the conversation an item belongs to: the same app and the same
 * thread. Null when it belongs to none.
 */
export function threadKeyOf(item: Pick<Inbox, "app" | "thread">): string | null {
  return item.thread === null || item.thread === "" ? null : `${item.app ?? ""}\u0000${item.thread}`;
}

/** One line of a conversation, as it reads on screen. */
export interface ThreadMessage {
  /** The inbox item this line came from. */
  inboxId: string;
  direction: "in" | "out";
  text: string;
  at: number;
  /** Who said it; null for your own lines. */
  sender: string | null;
  /** A reply you approved that the phone has not confirmed sending yet. */
  pending: boolean;
  /** A reply the phone could not send. */
  failed: boolean;
  image?: string;
  /** The original MMS body can have media labels, unlike a reply or SMS. */
  mms?: boolean;
  mediaOffsets?: number[];
  reply?: boolean;
  preview?: boolean;
  reactions?: Reaction[];
  web?: import("./schema").WebMessage;
}

/**
 * A conversation read back in order, oldest first. Each item is a line;
 * a reply you sent from here is a line of its own, right where it was sent.
 */
export function threadMessages(items: readonly Inbox[], key: string, notices: readonly Inbox[] = []): ThreadMessage[] {
  const lines: ThreadMessage[] = [];
  const owners = new Map<string, Inbox>();
  // Older phones also imported the Android copy of an approved picture. Pair it
  // once, within the send interval, preserving unrelated pictures and captions.
  const pictures = items.filter(item => threadKeyOf(item) === key && item.replyImage && item.replyState === "sent");
  const copies = new Set<string>();
  for (const sent of pictures) {
    const caption = sent.reply ?? "";
    const matches = items.filter(item => item.direction === "out" && item.phoneKey?.startsWith("mms:") &&
      threadKeyOf(item) === key && (!sent.deviceId || item.deviceId === sent.deviceId) &&
      !copies.has(item.id) && (caption ? item.text === caption + "\n[Picture]" || item.text === "[Picture]\n" + caption
        : item.text === "[Picture]") && item.at >= Math.max(sent.at - 999, (sent.sentAt ?? sent.doneAt ?? sent.at) - 30_000) &&
      item.at <= (sent.sentAt ?? sent.doneAt ?? sent.at) + 1_000);
    if (matches.length === 1) copies.add(matches[0]!.id);
  }
  for (const item of items) {
    if (threadKeyOf(item) !== key) continue;
    owners.set(item.id, item);
    const body = item.text || item.title;
    if (body !== "" && !copies.has(item.id)) {
      lines.push({
        inboxId: item.id,
        direction: item.direction,
        text: body,
        web: item.directMessage ?? item.webMessage ?? undefined,
        ...(item.kind === "text" && /^(mms|gm):/.test(item.phoneKey ?? "") ? { mms: true, mediaOffsets: item.mediaOffsets } : {}),
        at: item.at,
        sender: item.direction === "in" ? item.sender : null,
        pending: false,
        failed: false,
      });
    }
    if ((item.reply || item.replyImage) && item.replyState !== null) {
      lines.push({
        inboxId: item.id,
        direction: "out",
        text: item.reply ?? "",
        reply: true,
        web: item.directReply ?? item.webReply ?? undefined,
        ...(item.replyImage ? { image: item.replyImage } : {}),
        // A sent reply sits where it was sent; one still waiting sits last.
        at: item.replyState === "sent" ? (item.sentAt ?? item.doneAt ?? item.at) : Number.MAX_SAFE_INTEGER,
        sender: null,
        pending: item.replyState === "queued",
        failed: item.replyState === "failed",
      });
    }
  }
  // Direct notification quotes participate in the same timeline as imported
  // reactions. A notification never becomes a text item or a reply target.
  for (const notice of notices) {
    owners.set(notice.id, notice);
    lines.push({ inboxId: notice.id, direction: "in", text: notice.text, at: notice.at,
      sender: notice.sender, pending: false, failed: false, preview: true });
  }
  lines.sort((a, b) => {
    if (a.at !== b.at) return a.at - b.at;
    const left = owners.get(a.inboxId)!;
    const right = owners.get(b.inboxId)!;
    // MMS dates only have second precision. Use provider order even on newest-first imports.
    if (!a.reply && !b.reply && left.deviceId === right.deviceId && a.mms === b.mms) {
      const gm = /^gm:([0-9]+):([0-9]+)$/;
      const l = left.phoneKey?.match(gm), r = right.phoneKey?.match(gm);
      if (l && r && l[1] === r[1] && l[2] !== r[2]) return BigInt(l[2]!) < BigInt(r[2]!) ? -1 : 1;
      const byRow = Number(left.phoneKey?.split(":")[1]) - Number(right.phoneKey?.split(":")[1]);
      if (byRow) return byRow;
    }
    return left.createdAt - right.createdAt || a.inboxId.localeCompare(b.inboxId);
  });
  return foldReactions(lines, owners);
}

/** One text conversation, for a list of them. */
export interface TextThread {
  key: string;
  /** The other person's number. */
  thread: string;
  /** Their name as the phone knows it, when any message carried one. */
  sender: string | null;
  /** When the last thing was said. */
  latestAt: number;
  /** How many of their messages still wait on you. */
  open: number;
  messages: ThreadMessage[];
}

/** Every text conversation, the one spoken in most recently first. */
export function textThreads(items: readonly Inbox[], reactionNotices?: ReadonlyMap<string, Inbox[]>): TextThread[] {
  const byKey = new Map<string, Inbox[]>();
  for (const item of items) {
    if (item.kind !== "text") continue;
    const key = threadKeyOf(item);
    if (key === null) continue;
    const list = byKey.get(key);
    if (list) list.push(item);
    else byKey.set(key, [item]);
  }
  const threads: TextThread[] = [];
  for (const [key, list] of byKey) {
    const named = [...list].sort((a, b) => b.at - a.at).find((item) => item.sender !== null && item.sender !== "");
    threads.push({
      key,
      thread: list[0]!.thread!,
      sender: named?.sender ?? null,
      latestAt: Math.max(...list.map((item) => item.replyState === "sent" ? item.sentAt ?? item.doneAt ?? item.at : item.at)),
      open: list.filter((item) => item.direction === "in" && isOpenInbox(item)).length,
      messages: threadMessages(list, key, reactionNotices?.get(list[0]!.thread!)),
    });
  }
  return threads.sort((a, b) => b.latestAt - a.latestAt);
}
