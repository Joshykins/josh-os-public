import { singleEmoji } from "./reactions";
import { WebMessageSchema, type Inbox, type WebMessage } from "./schema";
import type { Change } from "./changes";

interface Contact { name: string; number: string }

export function numberKey(value: string): string {
  const trimmed = value.trim();
  if (!/\d/.test(trimmed) || /[a-z]/i.test(trimmed)) return trimmed;
  const clean = (trimmed.startsWith("+") ? "+" : "") + trimmed.replace(/\D/g, "");
  return /^\+?1\d{10}$/.test(clean) ? clean.slice(-10) : clean;
}

export const extensionId = "kbbfddjibhlcjaapmnfikomljjdldajn";
const clean = (s: string) => s.normalize("NFC").replace(/[\u200e\u200f\ufe0f]/g, "").replace(/\s+/gu, " ").trim();
const minute = (at: number) => Math.floor(at / 60_000);
export async function digest(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, "0")).join("");
}

export async function contactsByHash(contacts: Contact[], salt: string) {
  const numbers = new Map<string, string | null>();
  for (const contact of contacts) {
    const number = numberKey(contact.number);
    const name = clean(contact.name);
    const previous = numbers.get(name);
    numbers.set(name, previous === undefined || previous === number ? number : null);
  }
  const lookup = new Map<string, string>();
  await Promise.all([...numbers].map(async ([name, number]) => {
    if (number && name) lookup.set(await digest(salt + name), number);
  }));
  return lookup;
}

interface Candidate {
  item: Inbox;
  field: "webMessage" | "webReply";
  at: number;
  direction: "out" | "in";
  text: string;
  media: string;
}

function candidates(items: readonly Inbox[], number: string): Candidate[] {
  const result: Candidate[] = [];
  for (const item of items) {
    if (item.kind !== "text" || item.app !== "sms" || !item.thread || numberKey(item.thread) !== number || !item.deviceId) continue;
    if (item.replyState === "sent" && (item.reply || item.replyImage)) {
      result.push({ item, field: "webReply", direction: "out", at: item.sentAt ?? item.doneAt ?? item.at,
        text: clean(item.reply ?? ""), media: item.replyImage ? "[Picture]" : "" });
    }
    if (!item.phoneKey || !item.text || item.text.length >= 8000) continue;
    const media: string[] = [];
    const text = item.text.replace(/^\[(?:Picture|GIF|Audio|Video)\]$/gm, (label, start) => {
      if (!item.mediaOffsets?.includes(start)) return label;
      media.push(label === "[GIF]" ? "[Picture]" : label);
      return "";
    });
    result.push({ item, field: "webMessage", direction: item.direction, at: item.at,
      text: clean(text), media: media.sort().join(" ") });
  }
  return result;
}

export async function prepare(items: readonly Inbox[], number: string, salt: string) {
  const rows = candidates(items, number);
  if (new Set(rows.map(r => r.item.deviceId)).size !== 1) return null;
  const keys = await Promise.all(rows.map(r => digest(salt + JSON.stringify([minute(r.at), r.direction, r.text, r.media]))));
  return { rows, keys };
}

export interface Snapshot {
  rows: (Omit<WebMessage, "chat"> & { index: number })[];
  complete: boolean;
  latest: boolean;
  /** Newest-first Beeper rows before the first missing or unreadable message. */
  covered?: number;
  numberVerified?: boolean;
  pixelActive?: boolean;
}

function duplicates<T>(values: T[]) {
  const seen = new Set<T>();
  const repeated = new Set<T>();
  for (const value of values) {
    if (seen.has(value)) repeated.add(value);
    seen.add(value);
  }
  return repeated;
}

/** Both sides must identify exactly one bubble. Neither the order of emoji
 * nor their distance from a message ever selects a reaction target. */
export function reconcile(page: NonNullable<Awaited<ReturnType<typeof prepare>>>, chat: string, snapshot: Snapshot, now: number) {
  const { rows, keys } = page;
  const repeated = duplicates(keys);
  const collision = duplicates(snapshot.rows.map(row => row.index));
  const matches = new Map<Candidate, WebMessage>();
  if (duplicates(snapshot.rows.map(row => row.id)).size) return null;
  for (const row of snapshot.rows) {
    const candidate = rows[row.index];
    if (!candidate || repeated.has(keys[row.index]!) || collision.has(row.index)) continue;
    const parsed = WebMessageSchema.safeParse({ ...row, chat });
    if (!parsed.success || [row.mine, row.theirs].some(emoji => emoji && !singleEmoji(emoji))) return null;
    const known = candidate.item[candidate.field];
    if (known?.source && !row.source) continue;
    if (known?.room && parsed.data.room && known.room !== parsed.data.room) continue;
    if (row.source === "pixel" && known?.source === "beeper") {
      if (known.pixelId && known.pixelId !== row.id) continue;
      // Android supplies the badges. Keep the desktop target for sending and receipts.
      matches.set(candidate, { ...known, room: chat, pixelId: row.id, mine: row.mine, theirs: row.theirs });
      continue;
    }
    if (row.source === "beeper" && known?.pixelId) {
      parsed.data.pixelId = known.pixelId;
      if (snapshot.pixelActive) {
        parsed.data.mine = known.mine;
        parsed.data.theirs = known.theirs;
      }
    }
    if (known && known.source === row.source && (known.chat !== chat || known.id !== row.id)) return null;
    matches.set(candidate, parsed.data);
  }
  // A contact title alone isn't an identity. Require corroborating text from
  // the same phone, even for an image or emoji with an exact minute match.
  const evidence = [...matches.keys()].filter(r => r.text && !singleEmoji(r.text));
  if (!evidence.some(r => r.text.length >= 5) && evidence.length < 2 &&
      ![...matches.values()].some(r => r.source && snapshot.numberVerified)) return null;
  const changes: Change[] = [];
  for (const [r, web] of matches) {
    if (JSON.stringify(r.item[r.field]) === JSON.stringify(WebMessageSchema.parse(web)) && !(r.field === "webMessage" && r.item.webCopy)) continue;
    const set = r.field === "webMessage" ? { webMessage: web, ...(r.item.webCopy ? { webCopy: false } : {}) } : { webReply: web };
    changes.push({ collection: "inbox", id: r.item.id, set });
  }

  // Provider-only emoji are a separate reconciliation problem. Never hide a
  // real web bubble, or collapse extras on an incomplete/ambiguous page.
  const covered = snapshot.complete ? snapshot.rows : snapshot.latest && snapshot.covered &&
    snapshot.covered <= snapshot.rows.length && snapshot.rows.every(r => r.source)
    ? snapshot.rows.slice(0, snapshot.covered) : [];
  const interval = covered.map(r => rows[r.index]).filter((r): r is Candidate => !!r && matches.has(r));
  if (interval.length === covered.length && interval.length >= 2) {
    const dates = interval.map(r => minute(r.at));
    const start = Math.min(...dates);
    // A separate reply in the phone history need not exist in Beeper (for
    // example, a text sent through Android). It cannot explain an MMS emoji.
    // Check each direction and symbol independently against the native page.
    const native = covered.every(r => r.source === "beeper" || r.source === "pixel");
    const end = snapshot.latest ? (native ? minute(now) + 1 : minute(now) - 2) : Math.max(...dates);
    const extra = rows.filter(r => !matches.has(r) && minute(r.at) > start && minute(r.at) < end);
    const counts = new Map<string, number>();
    for (const candidate of interval) {
      const web = matches.get(candidate)!;
      for (const [who, emoji] of [["out", web.mine], ["in", web.theirs]] as const) {
        if (emoji) {
          const key = who + clean(emoji);
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
      }
    }
    const groups = new Map<string, Candidate[]>();
    for (const r of extra) {
      const eligible = r.field === "webMessage" && r.item.phoneKey?.startsWith("mms:") && singleEmoji(r.item.text);
      // Keep the stricter whole-page check for a partial browser viewport.
      if (!native && (!eligible || r.item.webMessage || r.item.reactionLink)) {
        groups.clear();
        break;
      }
      if (!eligible) continue;
      const key = r.direction + r.text;
      const group = groups.get(key) ?? [];
      group.push(r);
      groups.set(key, group);
    }
    for (const [key, group] of groups) {
      if (counts.get(key) !== group.length || group.some(r => r.item.webMessage || r.item.reactionLink)) continue;
      for (const r of group) {
        if (r.item.webCopy === undefined) changes.push({ collection: "inbox", id: r.item.id, set: { webCopy: true } });
      }
    }
  }
  return { changes, matched: matches.size, ids: new Set([...matches.values()].map(w => w.id)) };
}
