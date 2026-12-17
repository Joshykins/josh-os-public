import { z } from "zod";
import { COLLECTION_NAMES, type CollectionName } from "./schema";

/**
 * How a device and the server keep each other current.
 *
 * The server numbers every saved change (`rev`, always rising). A device
 * remembers the last number it saw and asks only for what came after, so
 * a reconnect costs a handful of documents, never the whole database.
 * Devices write by sending small ops ("set these fields on this document");
 * the server saves them, numbers them, and tells every device.
 */

/** One document as the server holds it. */
export interface StoredDoc {
  collection: CollectionName;
  id: string;
  fields: Record<string, unknown>;
  /** The server's change number when this document last changed. */
  rev: number;
  /** A deleted document stays as a marker so every device learns of it. */
  deleted: boolean;
}

/** One write. `set` merges fields into the document, creating it if new. */
export interface Op {
  opId: string;
  collection: CollectionName;
  id: string;
  set?: Record<string, unknown>;
  delete?: boolean;
}

export interface DocRef {
  collection: CollectionName;
  id: string;
}

export type ClientMessage =
  /** First message: where this device left off, and which lazy documents it has open. */
  | { type: "hello"; since: number; dbId: string | null; open: DocRef[] }
  /** Reviewed batches can require an unchanged database snapshot. */
  | { type: "push"; ops: Op[]; ifRev?: number }
  | { type: "open"; collection: CollectionName; id: string }
  | { type: "close"; collection: CollectionName; id: string };

export type ServerMessage =
  /**
   * Answer to hello. `reset` means the device's copy belongs to another
   * database (or is ahead of this one) and must be thrown away first.
   * `build` names the app version the server is serving.
   */
  | { type: "welcome"; dbId: string; rev: number; build: string; reset: boolean }
  | { type: "changes"; docs: StoredDoc[]; rev: number }
  | { type: "ack"; opIds: string[] }
  | { type: "nack"; opId: string; reason: string };

const CollectionSchema = z.enum(COLLECTION_NAMES as [CollectionName, ...CollectionName[]]);

export const OpSchema = z.object({
  opId: z.string().min(1),
  collection: CollectionSchema,
  id: z.string().min(1),
  set: z.record(z.string(), z.unknown()).optional(),
  delete: z.boolean().optional(),
});

const DocRefSchema = z.object({ collection: CollectionSchema, id: z.string().min(1) });

export const ClientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hello"),
    since: z.number().int().min(0),
    dbId: z.string().nullable(),
    open: z.array(DocRefSchema).max(200).default([]),
  }),
  z.object({ type: z.literal("push"), ifRev: z.number().int().min(0).optional(), ops: z.array(OpSchema).min(1).max(500) }),
  z.object({ type: z.literal("open"), collection: CollectionSchema, id: z.string().min(1) }),
  z.object({ type: z.literal("close"), collection: CollectionSchema, id: z.string().min(1) }),
]);

export const docKey = (collection: string, id: string): string => `${collection}/${id}`;
