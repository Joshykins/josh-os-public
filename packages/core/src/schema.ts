import { z } from "zod";

/**
 * The things josh-os stores. Each one is its own document, saved and synced
 * on its own, so changing one never moves the rest.
 *
 * Every field except `id` (and the creation stamps) has a default, so a
 * document can be created from a partial write and older documents keep
 * parsing as fields are added.
 */

const nullableString = z.string().nullable().default(null);
const nullableStamp = z.number().nullable().default(null);

/** Who and what made something: stamped at creation, never edited after. */
export const OriginSchema = z.object({
  author: nullableString,
  agent: nullableString,
  host: nullableString,
  via: nullableString,
  identityId: nullableString,
});
export type Origin = z.infer<typeof OriginSchema>;

/** An area of life or work that notes and tasks are organised under. */
export const FocusSchema = z.object({
  id: z.string().min(1),
  name: z.string().default(""),
  color: nullableString,
  icon: nullableString,
  sort: z.number().default(0),
  /** The focus's index note: the root of its tree in the library. */
  noteId: nullableString,
  archivedAt: nullableStamp,
  createdAt: z.number(),
});
export type Focus = z.infer<typeof FocusSchema>;

/**
 * A note's card: everything except its text. Cards sync to every device up
 * front so the library is always complete; the text lives in `noteBody`
 * and is fetched only when a note is opened.
 */
export const NoteSchema = z.object({
  id: z.string().min(1),
  title: z.string().default(""),
  /** Only roots are marked. Descendants follow their tree without changing share links. */
  studio: z.boolean().optional(),
  /** Older roots without either marker belong to Personal. */
  workspace: z.literal("work").nullable().optional(),
  /** Stable target for the original marketing shortcut, even after a rename. */
  studioMarketing: z.literal(true).optional(),
  studioBrand: z.literal(true).optional(),
  /** The note this one nests under; null means it stands alone. */
  parentId: nullableString,
  icon: nullableString,
  sort: z.number().default(0),
  createdAt: z.number(),
  editedAt: z.number(),
  origin: OriginSchema.nullable().default(null),
  editedBy: nullableString,
});
export type Note = z.infer<typeof NoteSchema>;

/** A note's text, keyed by the note's id. Loaded on demand. */
export const NoteBodySchema = z.object({
  id: z.string().min(1),
  markdown: z.string().default(""),
  editedAt: z.number(),
});
export type NoteBody = z.infer<typeof NoteBodySchema>;

/**
 * A task: one piece of work. It sits in one pile — ready (no stamp), active
 * (startedAt), backlog (backloggedAt), done (completedAt) or archived
 * (archivedAt, which wins) — and nests under another task as a step.
 */
export const TaskSchema = z.object({
  id: z.string().min(1),
  focusId: nullableString,
  title: z.string().default(""),
  description: z.string().default(""),
  parentId: nullableString,
  noteIds: z.array(z.string()).default([]),
  sourceNoteId: nullableString,
  recipe: z.boolean().default(false),
  recipeId: nullableString,
  recipeNoteId: nullableString,
  completedAt: nullableStamp,
  archivedAt: nullableStamp,
  backloggedAt: nullableStamp,
  startedAt: nullableStamp,
  sort: z.number().default(0),
  createdAt: z.number(),
  editedAt: z.number(),
  origin: OriginSchema.nullable().default(null),
  editedBy: nullableString,
});
export type Task = z.infer<typeof TaskSchema>;

/** Metadata for a phone-filtered message also visible in the paired browser. */
export const WebMessageSchema = z.object({
  source: z.enum(["beeper", "pixel", "google"]).optional(),
  room: z.string().regex(/^\d{1,24}$/).optional(),
  pixelId: z.string().regex(/^\d{1,24}$/).optional(),
  canReact: z.boolean().optional(),
  chat: z.string().regex(/^\d{1,24}$/),
  id: z.string().regex(/^\d{1,24}$/),
  mine: z.string().min(1).max(64).optional(),
  theirs: z.string().min(1).max(64).optional(),
  rcs: z.boolean(),
  status: z.enum(["", "Sending", "Sent", "Delivered", "Read"]),
});
export type WebMessage = z.infer<typeof WebMessageSchema>;

/**
 * One thing waiting on you: a notification the phone caught, a text
 * message, or something an AI put in front of you. The phone reports what
 * arrives; an AI reads each one, says how much it matters (`level`) and
 * may propose a reply (`draft`); you decide. Nothing is ever sent until
 * you approve it (`reply` + `replyState: "queued"`).
 *
 * Text messages also live here, one document each, so a conversation can
 * be read back: old and outgoing ones simply arrive already done.
 */
export const InboxSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["notification", "text", "ai"]).default("notification"),
  /** "out" is something you (or the phone) sent; it is history, not a to-do. */
  direction: z.enum(["in", "out"]).default("in"),
  /** The Android package it came from; "sms" for texts; null for an AI's own item. */
  app: nullableString,
  appName: nullableString,
  /** Who it is from, as the phone shows them. */
  sender: nullableString,
  /** The conversation it belongs to. For texts this is the other person's number. */
  thread: nullableString,
  title: z.string().default(""),
  text: z.string().default(""),
  /** When it happened, on the phone's clock. */
  at: z.number(),
  /** The phone that reported it; null for an AI's own item. */
  deviceId: nullableString,
  /** The phone's own handle for it, used to reply to or dismiss the real notification. */
  phoneKey: nullableString,
  legacyPhoneKey: z.string().regex(/^(sms|mms):[0-9]+$/).optional(),
  /** A display correction chosen by the owner. Never a request to transmit anything. */
  reactionLink: z.object({ id: z.string().min(1), reply: z.boolean() }).nullable().optional(),
  /** Historical Pixel observations attached to the original message. No reactor identity. */
  phoneBadges: z.object({ observedAt: z.number().int().positive(), emoji: z.array(z.string().min(1).max(64)).max(2) }).optional(),
  directMessage: WebMessageSchema.optional(),
  directReply: WebMessageSchema.optional(),
  webMessage: WebMessageSchema.nullable().optional(),
  webReply: WebMessageSchema.nullable().optional(),
  /** Extra provider emoji absent from a reconciled Messages page. Keep the original for recovery. */
  webCopy: z.boolean().optional(),
  /** UTF-16 offsets of actual multimedia parts, absent on legacy imports. */
  mediaOffsets: z.array(z.number().int().min(0).max(7999)).max(1000).optional(),
  /** A phone acknowledgment has its own time even when the inbox item was already cleared. */
  sentAt: z.number().nonnegative().optional(),
  replyCopy: z.string().optional(),
  /** Transport observed on the phone. A reply has its own explicitly selected route. */
  transport: z.enum(["RCS", "SMS", "MMS"]).optional(),
  receipt: z.enum(["Delivered", "Read"]).optional(),
  replyReceipt: z.enum(["Delivered", "Read"]).optional(),
  replyGoogleKey: z.string().regex(/^gm:[0-9]{1,32}:[0-9]{1,32}$/).optional(),
  replyRcs: z.string().uuid().nullable().optional(),
  canReply: z.boolean().default(false),
  /** How much it matters, as judged by the AI. Null means no AI has looked yet. */
  level: z.enum(["urgent", "normal", "low"]).nullable().default(null),
  /** The AI's one-line summary. */
  summary: nullableString,
  /** A reply the AI proposes. It only ever becomes a real reply when you approve it. */
  draft: nullableString,
  /** The identity that wrote the draft. */
  draftBy: nullableString,
  /** The reply you approved, word for word as it will be sent. */
  reply: nullableString,
  /** Private JPEG held outside document sync. Used for outgoing MMS and RCS. */
  replyImage: z.string().uuid().nullable().optional(),
  /** Where the approved reply is: waiting for the phone, sent, or failed. */
  replyState: z.enum(["queued", "sent", "failed"]).nullable().default(null),
  replyError: nullableString,
  /** When the phone was told to make noise about it. Only urgent things ever are. */
  alertedAt: nullableStamp,
  /** When it was dealt with: answered, dismissed, or swiped away on the phone. */
  doneAt: nullableStamp,
  origin: OriginSchema.nullable().default(null),
  createdAt: z.number(),
});
export type Inbox = z.infer<typeof InboxSchema>;

/**
 * Every collection, its shape, and how it syncs. An eager collection is
 * sent to each device in full and kept current; a lazy one is sent one
 * document at a time, only while a device has that document open.
 */
export const COLLECTIONS = {
  focus: { schema: FocusSchema, lazy: false },
  note: { schema: NoteSchema, lazy: false },
  noteBody: { schema: NoteBodySchema, lazy: true },
  task: { schema: TaskSchema, lazy: false },
  inbox: { schema: InboxSchema, lazy: false },
} as const;

export type CollectionName = keyof typeof COLLECTIONS;
export type DocOf<C extends CollectionName> = z.infer<(typeof COLLECTIONS)[C]["schema"]>;

export const COLLECTION_NAMES = Object.keys(COLLECTIONS) as CollectionName[];
export const EAGER_COLLECTIONS = COLLECTION_NAMES.filter((name) => !COLLECTIONS[name].lazy);

export function isCollection(name: string): name is CollectionName {
  return Object.prototype.hasOwnProperty.call(COLLECTIONS, name);
}

export function isLazy(name: CollectionName): boolean {
  return COLLECTIONS[name].lazy;
}

/** A sortable, collision-safe id for a new document. */
export function newId(): string {
  const time = Date.now().toString(36).padStart(9, "0");
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let random = "";
  for (const byte of bytes) random += byte.toString(36).padStart(2, "0");
  return `${time}${random.slice(0, 12)}`;
}
