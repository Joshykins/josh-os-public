import { z } from "zod";
import { isOpenInbox, singleEmoji, newId, WebMessageSchema, threadKeyOf, type Change, type Inbox, type Origin } from "@josh-os/core";

/**
 * Turns what the phone reports into inbox writes. Pure: the inbox as it
 * stands and a batch of events in, the writes out. The phone may send the
 * same batch again after a dropped connection, so every rule here gives
 * the same result the second time.
 */

/** One call carries at most this many events; the phone sends more in further calls. */
export const MAX_EVENTS = 500;

/** A short piece of text from the phone, cut to a sane length. */
const clipped = (max: number) =>
  z
    .string()
    .nullish()
    .transform((value) => (value ?? "").slice(0, max));
const clippedOrNull = (max: number) => clipped(max).transform((value) => (value === "" ? null : value));

const Receipt = z.enum(["Delivered", "Read"]);
const Badges = z.object({ mine: z.string().min(1).max(64).optional(), theirs: z.string().min(1).max(64).optional(), canReact: z.boolean() }).strict();
function direct(key: string, badges?: z.infer<typeof Badges>) {
  const match = /^gm:([0-9]{1,24}):([0-9]{1,24})$/.exec(key);
  if (!match || !badges) return;
  if ((badges.mine && !singleEmoji(badges.mine)) || (badges.theirs && !singleEmoji(badges.theirs))) return;
  return WebMessageSchema.parse({ source: "google", chat: match[1], id: match[2], status: "", rcs: true, ...badges });
}
const ReceiptUpdate = z.object({
  kind: z.enum(["receipt", "rcsUpdate"]), transport: z.literal("RCS"), direction: z.enum(["in", "out"]).default("in"),
  key: z.string().regex(/^gm:[0-9]{1,32}:[0-9]{1,32}$/), thread: z.string().min(1), receipt: Receipt.optional(), badges: Badges.optional(),
});

export const PhoneEventSchema = z.object({
  kind: z.enum(["notification", "text"]),
  /** The phone's own handle: a notification's key, or a text message's id. */
  key: z.string().min(1).max(512),
  app: clippedOrNull(200),
  appName: clippedOrNull(200),
  sender: clippedOrNull(200),
  thread: clippedOrNull(300),
  title: clipped(500),
  text: clipped(8000),
  at: z.number().finite().nonnegative(),
  canReply: z.boolean().default(false),
  direction: z.enum(["in", "out"]).default("in"),
  /** The notification left the phone's shade: swiped away, or opened. */
  removed: z.boolean().default(false),
  /** An old text, uploaded so conversations read back. Never a to-do. */
  history: z.boolean().default(false),
  external: z.boolean().default(false),
  mediaOffsets: z.array(z.number().int().min(0).max(7999)).max(1000).optional(),
  transport: z.enum(["RCS", "SMS", "MMS"]).optional(),
  receipt: Receipt.optional(),
  badges: Badges.optional(),
});
export type PhoneEvent = z.infer<typeof PhoneEventSchema>;

export const PhoneEventsSchema = z.object({
  deviceId: z.string().min(1),
  events: z.array(z.unknown()).max(MAX_EVENTS),
});

export interface EventOutcome {
  changes: Change[];
  /** Inbox items whose notification the phone says is gone. */
  removed: string[];
  /** How many events were taken in (not skipped as malformed). */
  accepted: number;
  /** Events that could not be read, by their position in the batch. */
  rejected: { index: number; reason: string }[];
}

/** After you reply, apps post the notification again with your own words in it. That is not news. */
const ECHO_WINDOW_MS = 60_000;
/** How long after a reply the phone's own record of that sent text is taken to be the same message. */
const SENT_MATCH_MS = 30_000;
const RECENT_MS = 24 * 60 * 60_000;

export function eventChanges(
  inbox: readonly Inbox[],
  deviceId: string,
  rawEvents: readonly unknown[],
  now: number,
  origin: Origin,
): EventOutcome {
  // The inbox as it will be once the writes so far are applied, so two
  // events about the same thing in one batch build on each other.
  const items = new Map<string, Inbox>();
  for (const item of inbox) items.set(item.id, item);
  const sets = new Map<string, Record<string, unknown>>();
  const removed: string[] = [];
  const rejected: EventOutcome["rejected"] = [];
  let accepted = 0;

  const patch = (item: Inbox, fields: Partial<Inbox>): void => {
    const changed: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(fields)) {
      if ((item as Record<string, unknown>)[key] !== value) changed[key] = value;
    }
    if (Object.keys(changed).length === 0) return;
    items.set(item.id, { ...item, ...changed } as Inbox);
    sets.set(item.id, { ...(sets.get(item.id) ?? {}), ...changed });
  };
  const create = (item: Inbox): void => {
    items.set(item.id, item);
    const { id: _id, ...fields } = item;
    sets.set(item.id, fields);
  };
  const mine = (): Inbox[] => [...items.values()].filter((item) => item.deviceId === deviceId);

  rawEvents.forEach((raw, index) => {
    const kind = (raw as { kind?: unknown } | null)?.kind;
    if (kind === "receipt" || kind === "rcsUpdate") {
      const update = ReceiptUpdate.safeParse(raw);
      if (!update.success || (!update.data.receipt && !update.data.badges) || (update.data.receipt && update.data.direction !== "out")) {
        rejected.push({ index, reason: "Invalid RCS receipt." });
        return;
      }
      accepted++;
      const { thread, key, receipt, direction, badges } = update.data;
      const meta = direct(key, badges);
      for (const item of mine()) {
        if (item.kind !== "text" || item.thread !== thread) continue;
        if (item.direction === direction && item.transport === "RCS" && item.phoneKey === key) {
          if (receipt && item.receipt !== "Read") patch(item, { receipt });
          if (meta && JSON.stringify(meta) !== JSON.stringify(item.directMessage)) patch(item, { directMessage: meta });
        }
        if (direction === "out" && item.replyRcs && item.replyState === "sent" && item.replyGoogleKey === key) {
          if (receipt && item.replyReceipt !== "Read") patch(item, { replyReceipt: receipt });
          if (meta && JSON.stringify(meta) !== JSON.stringify(item.directReply)) patch(item, { directReply: meta });
        }
      }
      return;
    }
    const parsed = PhoneEventSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      rejected.push({ index, reason: `${issue?.path.join(".") || "event"}: ${issue?.message ?? "invalid"}` });
      return;
    }
    accepted += 1;
    const event = parsed.data;
    if (event.kind !== "text" || event.direction !== "out" || event.transport !== "RCS" ||
        !/^gm:[0-9]{1,32}:[0-9]{1,32}$/.test(event.key)) delete event.receipt;
    if (event.kind !== "text" || event.transport !== "RCS" || !direct(event.key, event.badges)) delete event.badges;
    const app = event.app ?? (event.kind === "text" ? "sms" : null);
    const sameKey = mine().filter((item) => item.kind === event.kind && item.phoneKey === event.key);

    if (event.removed) {
      for (const item of sameKey) {
        // Keys are reused, so old items share this one; only a recent item's notification can be what left.
        if (!isOpenInbox(item) && now - item.doneAt! > RECENT_MS) continue;
        if (isOpenInbox(item)) patch(item, { doneAt: now });
        removed.push(item.id);
      }
      return;
    }

    if (event.kind === "text") {
      if (mine().some(item => item.legacyPhoneKey === event.key)) return;
      // An envelope may arrive before its last part. Refresh only a matching MMS identity.
      if (sameKey.length > 0) {
        const known = sameKey[0]!;
        const meta = direct(event.key, event.badges);
        if (meta && known.direction === event.direction && known.transport === "RCS" && known.thread === event.thread &&
            JSON.stringify(meta) !== JSON.stringify(known.directMessage)) patch(known, { directMessage: meta });
        if (event.receipt && known.receipt !== "Read" && known.thread === event.thread &&
            known.direction === "out" && known.transport === "RCS") patch(known, { receipt: event.receipt });
        if (/^(mms|gm):/.test(event.key) && event.mediaOffsets && known.thread === event.thread &&
            known.at === event.at && known.direction === event.direction && known.app === app &&
            (known.text !== event.text || JSON.stringify(known.mediaOffsets) !== JSON.stringify(event.mediaOffsets))) {
          patch(known, { mediaOffsets: event.mediaOffsets, text: event.text });
        }
        return;
      }
      const threadKey = threadKeyOf({ app, thread: event.thread });
      const google = event.key.startsWith("gm:");
      // During the handover, one legacy row can correspond to one Google
      // message. Preserve its inbox state. Never collapse two Google IDs.
      if (google && threadKey && event.history) {
        const matches = mine().filter(item => item.kind === "text" && threadKeyOf(item) === threadKey &&
          item.direction === event.direction && /^(sms|mms):/.test(item.phoneKey ?? "") &&
          item.text === event.text && Math.abs(item.at - event.at) < 1000);
        if (matches.length === 1) {
          patch(matches[0]!, { legacyPhoneKey: matches[0]!.phoneKey!, phoneKey: event.key, at: event.at, ...(event.mediaOffsets ? { mediaOffsets: event.mediaOffsets } : {}), ...(event.transport ? { transport: event.transport } : {}),
            ...(event.receipt ? { receipt: event.receipt } : {}),
            ...(event.badges ? { directMessage: direct(event.key, event.badges) } : {}) });
          return;
        }
      }
      if (!google && threadKey && event.history && /^(sms|mms):/.test(event.key)) {
        const matches = mine().filter(item => item.kind === "text" && threadKeyOf(item) === threadKey &&
          item.direction === event.direction && item.phoneKey?.startsWith("gm:") && !item.legacyPhoneKey &&
          item.text === event.text && Math.abs(item.at - event.at) < 1000);
        if (matches.length === 1) {
          patch(matches[0]!, { legacyPhoneKey: event.key });
          return;
        }
      }
      if (event.direction === "out") {
        // A draft an AI wrote for a new number belongs to no phone yet, so those count too.
        const inThread = [...items.values()].filter(
          (item) =>
            threadKey !== null &&
            (item.deviceId === deviceId || item.deviceId === null) &&
            threadKeyOf(item) === threadKey,
        );
        // The phone's record of a reply sent from here: already in the conversation.
        // Modern phones exclude our own rows and mark external SMS explicitly.
        // A legacy phone may lack creator information. Match at most one copy
        // per approved SMS, never another app's row or a shared MMS/RCS copy.
        if (!event.external && event.key.startsWith("sms:")) {
          if (inThread.some(item => item.replyCopy === event.key)) return;
          const matches = inThread.filter(item => item.replyState === "sent" && !item.replyImage && !item.replyRcs &&
            !item.replyCopy && item.reply === event.text &&
            Math.abs((item.sentAt ?? item.doneAt ?? item.at) - event.at) <= SENT_MATCH_MS);
          if (matches.length === 1) {
            patch(matches[0]!, { replyCopy: event.key });
            return;
          }
        }
        // Writing back yourself, on the phone, answers what came before.
        if (!event.history) {
          for (const item of inThread) {
            if (item.direction === "in" && isOpenInbox(item) && item.at <= event.at) patch(item, { doneAt: now });
          }
        }
      }
      create(
        newItem(event, app, deviceId, now, origin, {
          doneAt: event.history || event.direction === "out" ? now : null,
        }),
      );
      return;
    }

    // A notification's key is reused: the same conversation posts again
    // under it. While its item is open, that is an update to it.
    const open = sameKey.find(isOpenInbox);
    if (open) {
      const said = open.title !== event.title || open.text !== event.text;
      patch(open, {
        app,
        appName: event.appName,
        sender: event.sender,
        thread: event.thread,
        title: event.title,
        text: event.text,
        at: event.at,
        canReply: event.canReply,
        // New words need a new look from the AI; its old read no longer fits.
        ...(said ? { level: null, summary: null, draft: null, draftBy: null } : {}),
      });
      return;
    }
    // The very same posting again (a retry) is already known.
    if (sameKey.some((item) => item.at === event.at && item.title === event.title && item.text === event.text)) return;
    // Your own reply echoed back by the app.
    const echo = sameKey.some(
      (item) =>
        item.replyState === "sent" &&
        item.doneAt !== null &&
        now - item.doneAt <= ECHO_WINDOW_MS &&
        item.reply !== null &&
        item.reply !== "" &&
        event.text.trim().endsWith(item.reply.trim()),
    );
    if (echo) return;
    create(newItem(event, app, deviceId, now, origin, { doneAt: event.direction === "out" ? now : null }));
  });

  const changes: Change[] = [];
  for (const [id, set] of sets) changes.push({ collection: "inbox", id, set });
  return { changes, removed, accepted, rejected };
}

function newItem(
  event: PhoneEvent,
  app: string | null,
  deviceId: string,
  now: number,
  origin: Origin,
  more: { doneAt: number | null },
): Inbox {
  return {
    id: newId(),
    kind: event.kind,
    direction: event.direction,
    app,
    appName: event.appName,
    sender: event.sender,
    thread: event.thread,
    title: event.title,
    text: event.text,
    at: event.at,
    deviceId,
    phoneKey: event.key,
    ...(event.kind === "text" && /^(mms|gm):/.test(event.key) && event.mediaOffsets
      ? { mediaOffsets: event.mediaOffsets } : {}),
    ...(event.transport ? { transport: event.transport } : {}),
    ...(event.receipt ? { receipt: event.receipt } : {}),
    ...(event.badges ? { directMessage: direct(event.key, event.badges) } : {}),
    canReply: event.canReply,
    level: null,
    summary: null,
    draft: null,
    draftBy: null,
    reply: null,
    replyState: null,
    replyError: null,
    alertedAt: null,
    doneAt: more.doneAt,
    origin,
    createdAt: now,
  };
}
