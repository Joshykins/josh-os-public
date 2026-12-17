import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { VAULT_LIMIT, VaultWriteSchema } from "@josh-os/core";
import type { Auth } from "./auth";

export function vaultRoute(db: DatabaseSync, auth: Auth) {
  db.exec("CREATE TABLE IF NOT EXISTS vault (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, envelope TEXT NOT NULL, write_hash TEXT NOT NULL)");
  const read = db.prepare("SELECT revision, envelope FROM vault WHERE id=1");
  const create = db.prepare("INSERT OR IGNORE INTO vault (id, revision, envelope, write_hash) VALUES (1, 1, ?, ?)");
  const update = db.prepare("UPDATE vault SET revision=revision+1, envelope=?, write_hash=? WHERE id=1 AND revision=? AND write_hash=?");

  return async (req: IncomingMessage, res: ServerResponse) => {
    function reply(status: number, data: unknown = null) {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      res.end(JSON.stringify(data));
    }
    // No bearer, phone, MCP or URL tokens. Require an explicit first-party fetch.
    if (!auth.hasSession(req)) return reply(401);
    const site = req.headers["sec-fetch-site"];
    if ((site && site !== "same-origin") || !auth.sameOrigin(req) || req.headers["x-josh-vault"] !== "1") return reply(403);
    if (req.method === "GET") {
      const row = read.get() as { revision: number; envelope: string } | undefined;
      return reply(200, row ? { revision: row.revision, envelope: JSON.parse(row.envelope) } : null);
    }
    if (req.method !== "PUT") return reply(405);
    if (!req.headers.origin || !auth.isWebOrigin(req)) return reply(403);
    if (req.headers["content-type"] !== "application/json") return reply(415);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > VAULT_LIMIT + 1024) return reply(413);
      chunks.push(chunk);
    }
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString());
    } catch {
      return reply(400);
    }
    const parsed = VaultWriteSchema.safeParse(body);
    if (!parsed.success) return reply(400);
    const { revision, envelope, proof, nextHash } = parsed.data;
    const value = JSON.stringify(envelope);
    // The conditional update consumes proof and rotates the verifier atomically.
    // Neither the current token nor its digest appears in the read API.
    const result = proof === null ? create.run(value, nextHash) :
      update.run(value, nextHash, revision, createHash("sha256").update(proof).digest("hex"));
    if (!result.changes) return reply(409);
    reply(200, { revision: revision + 1 });
  };
}
