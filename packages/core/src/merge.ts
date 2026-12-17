import { COLLECTIONS, type CollectionName } from "./schema";
import type { Op } from "./protocol";

export type ApplyResult =
  | { ok: true; fields: Record<string, unknown>; deleted: boolean }
  | { ok: false; reason: string };

/**
 * Applies one op to a document. The server uses it to save a write and
 * every device uses it to show that write before the server has answered,
 * so both always agree on the result.
 *
 * A `set` merges field by field: two devices changing different fields of
 * one document both keep their change. On the same field, the write the
 * server receives last wins.
 */
export function applyOp(
  collection: CollectionName,
  existing: Record<string, unknown> | null,
  op: Pick<Op, "id" | "set" | "delete">,
): ApplyResult {
  if (op.delete) {
    return { ok: true, fields: existing ?? { id: op.id }, deleted: true };
  }
  const merged = { ...(existing ?? {}), ...(op.set ?? {}), id: op.id };
  const parsed = COLLECTIONS[collection].schema.safeParse(merged);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.join(".") || "document";
    return { ok: false, reason: `${collection}.${where}: ${issue?.message ?? "invalid"}` };
  }
  return { ok: true, fields: parsed.data as Record<string, unknown>, deleted: false };
}
