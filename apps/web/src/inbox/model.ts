// What the inbox shows, worked out from the inbox documents. Nothing here
// touches the screen or the store, so every rule can be tested on its own.
import { byInboxOrder, hasPendingDraft, isOpenInbox, threadKeyOf, threadMessages, type Inbox, type ThreadMessage } from "@josh-os/core";

/** Where in the inbox section an address points. */
export interface InboxRoute {
  /** The item opened in place in the list, if the address names one. */
  itemId: string | null;
  /** True for the texts side: the conversations, or one of them. */
  texts: boolean;
  /** The conversation open on the texts side: the other person's number. */
  thread: string | null;
  /** Linked chat ids are opaque and must never become SMS recipients. */
  chatId?: string;
  source?: "pixel" | "gm";
}

/** Keep Pixel number links separate from the hosted chat namespace. */
export function readInboxRoute(parts: readonly string[]): InboxRoute {
  const [first = "", second = ""] = parts;
  if (first === "texts" && second === "gm") return { itemId: null, texts: true, thread: null, source: "gm", chatId: parts[2] };
  if (first === "texts" && second === "pixel") return { itemId: null, texts: true, thread: parts[2] || null, source: "pixel" };
  if (first === "texts") return { itemId: null, texts: true, thread: second !== "" ? second : null };
  return { itemId: first !== "" ? first : null, texts: false, thread: null };
}

/** One line of the inbox: a thing waiting, or a whole text conversation waiting. */
export interface InboxEntry {
  /** The item the row stands for; for a conversation, its newest message. */
  item: Inbox;
  /** Older messages of the same text conversation that are still waiting. They are cleared with it. */
  others: Inbox[];
  /** How much it matters: the most pressing level of anything in it. */
  level: Inbox["level"];
}

const RANK: Record<string, number> = { urgent: 0, normal: 1, low: 2 };
const rank = (level: Inbox["level"]): number => (level === null ? 1 : RANK[level]!);

/** The more pressing of two levels. Not looked at yet counts as normal, but stays "not looked at". */
function pressing(a: Inbox["level"], b: Inbox["level"]): Inbox["level"] {
  return rank(b) < rank(a) ? b : a;
}

/** A text someone sent you: several of these from one person read as one row. */
const isIncomingText = (item: Inbox): boolean => item.kind === "text" && item.direction === "in" && threadKeyOf(item) !== null;

/**
 * The inbox, top to bottom: everything still open (plus anything in `keep`,
 * which lets a reply that just went out stay a moment to say so), most
 * pressing first, newest first within that. Texts from one person fold
 * into one row.
 */
export function inboxRows(items: readonly Inbox[], keep: ReadonlySet<string> | null = null): InboxEntry[] {
  const rows: InboxEntry[] = [];
  const byThread = new Map<string, InboxEntry>();
  const shown = items.filter((item) => isOpenInbox(item) || keep?.has(item.id) === true);
  // Newest first, so the first message met in a conversation is the one the row stands for.
  for (const item of [...shown].sort((a, b) => b.at - a.at || b.createdAt - a.createdAt)) {
    const key = isIncomingText(item) ? threadKeyOf(item) : null;
    const row = key !== null ? byThread.get(key) : undefined;
    if (row) {
      row.others.push(item);
      row.level = pressing(row.level, item.level);
      continue;
    }
    const made: InboxEntry = { item, others: [], level: item.level };
    if (key !== null) byThread.set(key, made);
    rows.push(made);
  }
  const order = byInboxOrder(rows.map((row) => ({ row, level: row.level, at: row.item.at, createdAt: row.item.createdAt })));
  return order.map((entry) => entry.row);
}

/** The inbox in its two parts: what shows, and what the AI called low, folded away below. */
export function inboxParts(rows: readonly InboxEntry[]): { main: InboxEntry[]; low: InboxEntry[] } {
  return { main: rows.filter((row) => row.level !== "low"), low: rows.filter((row) => row.level === "low") };
}

/** Every item a row stands for, the newest first. */
export const membersOf = (row: InboxEntry): Inbox[] => [row.item, ...row.others];

/** Whether a row is the one an address names (by any of the items in it). */
export const holdsItem = (row: InboxEntry, id: string | null): boolean =>
  id !== null && (row.item.id === id || row.others.some((other) => other.id === id));

/**
 * The item of a row that a reply belongs to: the one already carrying a
 * reply, else the one the AI drafted for, else the newest.
 */
export function answerItemOf(row: InboxEntry): Inbox {
  const members = membersOf(row);
  return members.find((item) => item.replyState !== null) ?? members.find((item) => hasPendingDraft(item)) ?? row.item;
}

/** How many things are waiting, for the badge and for Home. What the AI called low does not count. */
export function waitingCount(items: readonly Inbox[]): number {
  return inboxParts(inboxRows(items)).main.length;
}

// --- how an item reads ----------------------------------------------------------

export interface InboxSource {
  label: string;
  glyph: "text" | "mail" | "facebook" | "messenger" | "whatsapp" | "instagram" | "telegram" | "chat" | "ai" | "app";
}

export const RCS_SOURCE: InboxSource = { label: "RCS", glyph: "text" };
export const SMS_SOURCE: InboxSource = { label: "SMS", glyph: "text" };

// Android can omit the display name. Package endings like "gm", "katana"
// and "orca" give no clue which app sent the notification.
const packages = new Map<string, InboxSource>([
  ["com.android.email", { label: "Email", glyph: "mail" }],
  ["com.google.android.gm", { label: "Gmail", glyph: "mail" }],
  ["com.google.android.gm.lite", { label: "Gmail Go", glyph: "mail" }],
  ["com.microsoft.office.outlook", { label: "Outlook", glyph: "mail" }],
  ["com.samsung.android.email.provider", { label: "Samsung Email", glyph: "mail" }],
  ["com.yahoo.mobile.client.android.mail", { label: "Yahoo Mail", glyph: "mail" }],
  ["ch.protonmail.android", { label: "Proton Mail", glyph: "mail" }],
  ["com.facebook.katana", { label: "Facebook", glyph: "facebook" }],
  ["com.facebook.lite", { label: "Facebook Lite", glyph: "facebook" }],
  ["com.facebook.orca", { label: "Messenger", glyph: "messenger" }],
  ["com.facebook.mlite", { label: "Messenger Lite", glyph: "messenger" }],
  ["com.whatsapp", { label: "WhatsApp", glyph: "whatsapp" }],
  ["com.whatsapp.w4b", { label: "WhatsApp Business", glyph: "whatsapp" }],
  ["com.instagram.android", { label: "Instagram", glyph: "instagram" }],
  ["org.telegram.messenger", { label: "Telegram", glyph: "telegram" }],
  ["org.thoughtcrime.securesms", { label: "Signal", glyph: "chat" }],
  ["com.google.android.apps.messaging", { label: "Google Messages", glyph: "chat" }],
  ["com.samsung.android.messaging", { label: "Samsung Messages", glyph: "chat" }],
]);
const glyphsByName = new Map([...packages.values()].map(({ label, glyph }) => [label.toLowerCase(), glyph]));
glyphsByName.set("facebook messenger", "messenger");
glyphsByName.set("messages", "chat");

/** Where it came from, independent of any sender, summary or message content. */
export function sourceOf(item: Inbox): InboxSource {
  if (item.kind === "text") {
    if (item.transport === "RCS" || (item.direction === "out" && item.replyRcs)) return RCS_SOURCE;
    if (item.transport === "MMS") return { label: "MMS", glyph: "text" };
    return SMS_SOURCE;
  }
  if (item.kind === "ai") return { label: item.origin?.agent || item.origin?.author || "AI", glyph: "ai" };
  const app = item.app?.trim() ?? "";
  const known = packages.get(app.toLowerCase());
  if (known) return known;

  const label = item.appName?.trim();
  if (label) {
    const glyph = glyphsByName.get(label.toLowerCase()) ?? (/\b(?:e-?mail|mail)\b/i.test(label) ? "mail" : "app");
    return { label, glyph };
  }
  const last = app.split(".").pop();
  const fallback = last && !/^(android|app|mobile|client)$/i.test(last) ? last.charAt(0).toUpperCase() + last.slice(1) : app;
  return { label: fallback || "Phone", glyph: "app" };
}

/** Who it is from (or, for something you are about to send, who it is to). */
export function whoOf(item: Inbox): string {
  if (item.direction === "out") return `To ${item.sender || item.thread || "someone"}`;
  if (item.kind === "text") return item.sender || item.thread || "Unknown number";
  if (item.kind === "ai") return item.title || "Untitled";
  return item.sender || item.title || sourceOf(item).label;
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** Its heading and its words, leaving out a heading the row already shows as "who". */
function partsOf(item: Inbox): string[] {
  if (item.direction === "out") return [];
  const title = item.kind === "ai" || item.title === whoOf(item) ? "" : item.title.trim();
  return [title, item.text.trim()].filter((part) => part !== "");
}

/** Everything it says, for reading in full. */
export function bodyOf(item: Inbox): string {
  return partsOf(item).join("\n");
}

/** The one line a row shows: the AI's summary when there is one, otherwise its own words. */
export function lineOf(item: Inbox): string {
  if (item.summary) return oneLine(item.summary);
  if (item.direction === "out") return oneLine(item.reply || item.draft || "");
  return partsOf(item).map(oneLine).join(" — ");
}

/** Where a reply stands. "draft" is the AI's proposal waiting for you. */
export type ReplyStatus = "none" | "draft" | "sending" | "sent" | "failed";

export function replyStatusOf(item: Inbox): ReplyStatus {
  if (item.replyState === "queued") return "sending";
  if (item.replyState === "sent") return "sent";
  if (item.replyState === "failed") return "failed";
  return hasPendingDraft(item) ? "draft" : "none";
}

/** Whether there is anywhere for an answer to go. */
export function canAnswer(item: Inbox): boolean {
  if (item.kind === "text") return item.thread !== null && item.thread !== "";
  if (item.kind === "notification") return item.canReply && item.phoneKey !== null;
  return false;
}

/** What the answer box starts with: the reply that failed, or the AI's draft. */
export function startingWords(item: Inbox): string {
  if (item.replyState === "failed") return item.reply ?? "";
  return hasPendingDraft(item) ? (item.draft ?? "") : "";
}

/** The last few lines of the conversation an item belongs to, oldest first; empty when it belongs to none. */
export function conversationOf(items: readonly Inbox[], item: Inbox, last = 8): ThreadMessage[] {
  const key = threadKeyOf(item);
  if (key === null) return [];
  const lines = threadMessages(items, key);
  return lines.slice(Math.max(0, lines.length - last));
}

// --- time ----------------------------------------------------------------------

/** A short, calm "when": now, 5m, 2h, Tue, Mar 3. */
export function whenOf(at: number, now: number): string {
  const gap = now - at;
  if (gap < 60_000) return "now";
  if (gap < 3_600_000) return `${Math.floor(gap / 60_000)}m`;
  if (gap < 86_400_000) return `${Math.floor(gap / 3_600_000)}h`;
  const date = new Date(at);
  if (gap < 6 * 86_400_000) return date.toLocaleDateString(undefined, { weekday: "short" });
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** The day a message was said, for the line between days in a conversation. */
export function dayOf(at: number, now: number): string {
  const date = new Date(at);
  const today = new Date(now);
  const days = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return date.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}

export const timeOf = (at: number): string => new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

// --- texts ---------------------------------------------------------------------

/** A phone number reduced to what identifies it, so "+1 (555) 000-1" and "15550001" compare. */
const digits = (value: string): string => value.replace(/\D/g, "");

/**
 * The conversation typed words belong to, if there is one already: the
 * person's name, the same number, or the same number with a country code
 * in front of one of them.
 */
export function knownThread(threads: readonly { thread: string; sender: string | null }[], typed: string): string | null {
  const words = typed.trim().toLowerCase();
  if (words === "") return null;
  const named = threads.find((entry) => entry.sender?.trim().toLowerCase() === words || entry.thread.trim().toLowerCase() === words);
  if (named) return named.thread;
  const wanted = digits(typed);
  if (wanted === "" || /[a-z]/i.test(typed)) return null;
  for (const { thread } of threads) {
    const have = digits(thread);
    if (have === "") continue;
    if (have === wanted) return thread;
    if (wanted.length >= 7 && have.length >= 7 && (have.endsWith(wanted) || wanted.endsWith(have))) return thread;
  }
  return null;
}

/** Whether typed words could be a number to text: mostly digits, at least three of them. */
export const looksLikeNumber = (typed: string): boolean => /^[+\d][\d\s().-]*$/.test(typed.trim()) && digits(typed).length >= 3;

/** A typed number, tidied: digits, with a leading + kept. Short codes and names are left alone. */
export function tidyNumber(typed: string): string {
  const value = typed.trim();
  if (!/\d/.test(value) || /[a-z]/i.test(value)) return value;
  return (value.startsWith("+") ? "+" : "") + digits(value);
}
