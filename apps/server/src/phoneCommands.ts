import type { DatabaseSync } from "node:sqlite";
import { newId, type Change, type Inbox } from "@josh-os/core";

/**
 * What the phone is asked to do. There is no queue anyone fills by hand:
 * every command follows from the inbox itself — a reply you approved, an
 * item you finished elsewhere whose notification is still showing, an
 * urgent thing the phone has not buzzed for yet. This file works out that
 * list and remembers, in a small table, which commands were handed to the
 * phone and which it has answered.
 */

export type CommandType = "sendRcs" | "reply" | "sendPicture" | "sendText" | "dismiss" | "alert";

export interface PhoneCommand {
  id: string;
  type: CommandType;
  inboxId: string;
  /** The notification to act on (reply, dismiss), or the one an alert is about. */
  phoneKey: string | null;
  thread: string | null;
  /** The number to text (sendText only). */
  to: string | null;
  title: string | null;
  text: string | null;
  image?: string;
  rcs?: string;
}

/** A command not answered within this long is handed out again. */
export const REDELIVER_MS = 60_000;
/** A finished item's notification is only chased for this long. */
const DISMISS_WINDOW_MS = 24 * 60 * 60_000;
/** Answered commands are forgotten after this long. */
const KEEP_ANSWERED_MS = 7 * 24 * 60 * 60_000;

type Wanted = Omit<PhoneCommand, "id">;

/** The command an inbox item calls for from this device right now, if any, by type. */
export function wantedCommands(inbox: readonly Inbox[], deviceId: string, now: number): Wanted[] {
  const wanted: Wanted[] = [];
  for (const item of inbox) {
    // An AI's own item belongs to no phone, so whichever phone asks gets it.
    if (item.deviceId !== null && item.deviceId !== deviceId) continue;
    const reply = item.reply ?? "";

    if (item.replyState === "queued" && item.replyRcs) {
      // Never reinterpret a queued RCS approval as an SMS, even for older phones.
      if (item.kind === "text" && item.thread && item.deviceId === deviceId && (reply || item.replyImage)) {
        wanted.push({ type: "sendRcs", inboxId: item.id, phoneKey: item.phoneKey, thread: item.thread,
          to: item.thread, title: null, text: reply, rcs: item.replyRcs, ...(item.replyImage ? { image: item.replyImage } : {}) });
      }
    } else if (item.replyState === "queued" && item.replyImage && item.kind === "text" && item.thread) {
      // A separate command prevents older phones from sending only the caption.
      wanted.push({ type: "sendPicture", inboxId: item.id, phoneKey: item.phoneKey, thread: item.thread,
        to: item.thread, title: null, text: reply, image: item.replyImage });
    } else if (item.replyState === "queued" && reply !== "") {
      if (item.kind === "text" && item.thread) {
        wanted.push({ type: "sendText", inboxId: item.id, phoneKey: item.phoneKey, thread: item.thread, to: item.thread, title: null, text: reply });
      } else if (item.kind === "notification" && item.phoneKey) {
        wanted.push({ type: "reply", inboxId: item.id, phoneKey: item.phoneKey, thread: item.thread, to: null, title: null, text: reply });
      }
    }

    if (item.level === "urgent" && item.alertedAt === null && item.doneAt === null) {
      wanted.push({
        type: "alert",
        inboxId: item.id,
        phoneKey: item.phoneKey,
        thread: item.thread,
        to: null,
        title: [item.appName, item.sender].filter(Boolean).join(" · ") || item.title || "josh-os",
        text: item.summary || item.text || item.title,
      });
    }

    if (
      item.kind === "notification" &&
      item.phoneKey &&
      item.deviceId === deviceId &&
      item.doneAt !== null &&
      now - item.doneAt < DISMISS_WINDOW_MS
    ) {
      wanted.push({ type: "dismiss", inboxId: item.id, phoneKey: item.phoneKey, thread: item.thread, to: null, title: null, text: null });
    }
  }
  return wanted;
}

interface Row {
  id: string;
  inbox_id: string;
  type: string;
  /** The words a reply or text was to carry; empty for the other kinds. */
  text: string;
  device_id: string | null;
  handed_at: number | null;
  acked_at: number | null;
}

/** A reply is one command per wording: change the words and it is a new command. */
function wordsOf(want: Wanted): string {
  if (want.type === "sendRcs") return JSON.stringify([want.rcs, want.to, want.image ?? null, want.text]);
  if (want.type === "sendPicture") return JSON.stringify([want.to, want.image, want.text]);
  return want.type === "reply" || want.type === "sendText" ? want.text ?? "" : "";
}

export interface AckResult {
  id: string;
  ok: boolean;
  error?: string | null;
  completedAt?: number;
  googleKey?: string;
}

export class PhoneCommands {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS phone_commands (
        id TEXT PRIMARY KEY,
        inbox_id TEXT NOT NULL,
        type TEXT NOT NULL,
        text TEXT NOT NULL DEFAULT '',
        handed_at INTEGER,
        acked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS phone_commands_by_item ON phone_commands (inbox_id, type);
    `);
    if (!db.prepare("PRAGMA table_info(phone_commands)").all().some(column => column.name === "device_id")) {
      db.exec("ALTER TABLE phone_commands ADD COLUMN device_id TEXT");
    }
  }

  /**
   * The commands to hand this device now: everything the inbox calls for
   * that the phone has not answered, minus what was handed over less than
   * a minute ago (the phone is presumably still doing it).
   */
  take(inbox: readonly Inbox[], deviceId: string, now: number): PhoneCommand[] {
    const wanted = wantedCommands(inbox, deviceId, now);
    const rows = this.rows();
    const byItem = grouped(rows);
    const out: PhoneCommand[] = [];
    const live = new Set<string>();

    for (const want of wanted) {
      const mine = byItem.get(`${want.inboxId}|${want.type}`) ?? [];
      // A notification is dismissed once; the other kinds end when the item itself changes.
      if (want.type === "dismiss" && mine.some((row) => row.acked_at !== null)) continue;
      const words = wordsOf(want);
      let row = mine.find((r) => r.acked_at === null && r.text === words);
      if (!row) {
        row = { id: newId(), inbox_id: want.inboxId, type: want.type, text: words, device_id: deviceId, handed_at: null, acked_at: null };
        this.db
          .prepare("INSERT INTO phone_commands (id, inbox_id, type, text, handed_at, acked_at) VALUES (?, ?, ?, ?, NULL, NULL)")
          .run(row.id, row.inbox_id, row.type, row.text);
      }
      live.add(row.id);
      // The first phone to take a new-number send owns it across timeouts and restarts.
      if (row.device_id && row.device_id !== deviceId) continue;
      if (row.handed_at !== null && now - row.handed_at < REDELIVER_MS) continue;
      this.db.prepare("UPDATE phone_commands SET handed_at = ?, device_id = ? WHERE id = ?").run(now, deviceId, row.id);
      out.push({ id: row.id, ...want });
    }

    // A command nobody wants any more (you took the reply back) is dropped,
    // unless another phone may still be the one it is meant for.
    for (const row of rows) {
      if (row.acked_at !== null) {
        if (now - row.acked_at > KEEP_ANSWERED_MS) this.db.prepare("DELETE FROM phone_commands WHERE id = ?").run(row.id);
        continue;
      }
      if (live.has(row.id)) continue;
      const item = inbox.find((i) => i.id === row.inbox_id);
      if (!item || item.deviceId === null || item.deviceId === deviceId) {
        this.db.prepare("DELETE FROM phone_commands WHERE id = ?").run(row.id);
      }
    }
    return out;
  }

  /** True when the inbox calls for something this device has not been handed (or must be handed again). */
  pending(inbox: readonly Inbox[], deviceId: string, now: number): boolean {
    const byItem = grouped(this.rows());
    return wantedCommands(inbox, deviceId, now).some((want) => {
      const mine = byItem.get(`${want.inboxId}|${want.type}`) ?? [];
      if (want.type === "dismiss" && mine.some((row) => row.acked_at !== null)) return false;
      const words = wordsOf(want);
      const row = mine.find((r) => r.acked_at === null && r.text === words);
      if (row?.device_id && row.device_id !== deviceId) return false;
      return !row || row.handed_at === null || now - row.handed_at >= REDELIVER_MS;
    });
  }

  /**
   * The phone's answers, as the inbox writes they amount to. An answer
   * for a command already answered (the phone retried) changes nothing.
   */
  ack(inbox: readonly Inbox[], results: readonly AckResult[], now: number, deviceId?: string): { changes: Change[]; unknown: string[] } {
    const changes: Change[] = [];
    const unknown: string[] = [];
    for (const result of results) {
      const row = this.db
        .prepare("SELECT id, inbox_id, type, text, handed_at, acked_at, device_id FROM phone_commands WHERE id = ?")
        .get(result.id) as Row | undefined;
      if (!row || (deviceId && row.device_id && row.device_id !== deviceId)) {
        unknown.push(result.id);
        continue;
      }
      if (row.acked_at !== null) continue;
      this.db.prepare("UPDATE phone_commands SET acked_at = ? WHERE id = ?").run(now, row.id);
      const item = inbox.find((i) => i.id === row.inbox_id);
      if (!item) continue;

      if (row.type === "reply" || row.type === "sendText" || row.type === "sendPicture" || row.type === "sendRcs") {
        // Only a reply still waiting, in these words, is settled; one you changed since is a new command.
        const current = item.replyRcs ? JSON.stringify([item.replyRcs, item.thread, item.replyImage ?? null, item.reply ?? ""])
          : item.replyImage ? JSON.stringify([item.thread, item.replyImage, item.reply ?? ""]) : item.reply ?? "";
        if (item.replyState !== "queued" || (item.replyRcs && item.deviceId !== row.device_id) || Boolean(item.replyRcs) !== (row.type === "sendRcs") ||
            (!item.replyRcs && Boolean(item.replyImage) !== (row.type === "sendPicture")) || current !== row.text) continue;
        const completed = result.completedAt;
        const sentAt = completed && completed >= item.at && completed <= now + 60_000 ? completed : now;
        const phone = item.kind === "text" && !item.deviceId && row.device_id ? { deviceId: row.device_id } : {};
        changes.push({
          collection: "inbox",
          id: item.id,
          set: result.ok
            ? { ...phone, ...(item.replyRcs && result.googleKey ? { replyGoogleKey: result.googleKey } : {}),
                replyState: "sent", replyError: null, sentAt, doneAt: item.doneAt ?? now }
            : { replyState: "failed", replyError: (result.error ?? "").slice(0, 500) || "The phone could not send it." },
        });
      } else if (row.type === "alert") {
        // Told once, whether or not the phone managed to make noise: asking again would not help.
        changes.push({ collection: "inbox", id: item.id, set: { alertedAt: now } });
      }
    }
    return { changes, unknown };
  }

  /** The phone says these items' notifications are gone, so there is nothing left to dismiss. */
  settleDismiss(inboxIds: readonly string[], now: number): void {
    for (const inboxId of new Set(inboxIds)) {
      const rows = this.db
        .prepare("SELECT id, acked_at FROM phone_commands WHERE inbox_id = ? AND type = 'dismiss'")
        .all(inboxId) as unknown as { id: string; acked_at: number | null }[];
      if (rows.length === 0) {
        this.db
          .prepare("INSERT INTO phone_commands (id, inbox_id, type, handed_at, acked_at) VALUES (?, ?, 'dismiss', ?, ?)")
          .run(newId(), inboxId, now, now);
        continue;
      }
      for (const row of rows) {
        if (row.acked_at === null) this.db.prepare("UPDATE phone_commands SET acked_at = ? WHERE id = ?").run(now, row.id);
      }
    }
  }

  private rows(): Row[] {
    return this.db.prepare("SELECT id, inbox_id, type, text, handed_at, acked_at, device_id FROM phone_commands").all() as unknown as Row[];
  }
}

function grouped(rows: readonly Row[]): Map<string, Row[]> {
  const map = new Map<string, Row[]>();
  for (const row of rows) {
    const key = `${row.inbox_id}|${row.type}`;
    const list = map.get(key);
    if (list) list.push(row);
    else map.set(key, [row]);
  }
  return map;
}
