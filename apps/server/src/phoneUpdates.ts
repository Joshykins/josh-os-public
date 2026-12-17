import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { Auth } from "./auth";

// Separate from the Android signing key. Only the local release tool can publish
// or read back device reports. A browser session can download but never publish.
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const build = z.object({
  code: z.number().int().positive().max(2100000000),
  version: z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/),
  sha256: hash,
});
const report = build.extend({ automatic: z.boolean() }).strict();
const release = build.strict();
const maxApk = 16 * 1024 * 1024;
const mime = "application/vnd.android.package-archive";

function parse(raw: string) {
  try { return JSON.parse(raw) as unknown; } catch { return null; }
}

async function read(req: IncomingMessage, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= limit) chunks.push(chunk);
  }
  return size > limit ? null : Buffer.concat(chunks);
}

export class PhoneUpdates {
  private readonly key?: KeyObject;

  constructor(private db: DatabaseSync, publisher?: string | KeyObject) {
    if (publisher) {
      if (typeof publisher === "string" && !publisher.startsWith("-----BEGIN PUBLIC KEY-----")) {
        throw new Error("JOSH_OS_PHONE_PUBLIC_KEY must be a public PEM key");
      }
      this.key = typeof publisher === "string" ? createPublicKey(publisher) : publisher;
      if (this.key.type !== "public" || this.key.asymmetricKeyType !== "ed25519") {
        throw new Error("Phone updates need an Ed25519 public key");
      }
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS phone_release (
        id INTEGER PRIMARY KEY CHECK(id=1), code INTEGER, version TEXT, sha256 TEXT, apk BLOB
      );
      CREATE TABLE IF NOT EXISTS phone_build (
        device TEXT PRIMARY KEY, code INTEGER, version TEXT, sha256 TEXT, automatic INTEGER, seen INTEGER
      );
    `);
  }

  private latest() {
    return this.db.prepare("SELECT code, version, sha256 FROM phone_release WHERE id=1").get() ?? null;
  }

  private signed(req: IncomingMessage, metadata: string) {
    const time = req.headers["x-published-at"];
    const sig = req.headers["x-publisher-signature"];
    if (!this.key || req.headers.origin || typeof time !== "string" || !/^\d{13}$/.test(time) ||
        Math.abs(Date.now() - Number(time)) > 120000 || typeof sig !== "string") return false;
    return verify(null, Buffer.from(`josh-os/phone/update\n${req.method}\n${time}\n${metadata}`), this.key, Buffer.from(sig, "base64"));
  }

  async handle(req: IncomingMessage, res: ServerResponse, route: string, auth: Auth, device: string | null) {
    res.setHeader("cache-control", "private, no-store");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("cross-origin-resource-policy", "same-origin");
    const json = (code: number, body: unknown = {}) => {
      res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body));
    };
    const session = auth.hasSession(req) && auth.sameOrigin(req) && req.headers["sec-fetch-site"] !== "cross-site";
    if (route !== "update") {
      if (req.method !== "GET" || !(session || device || this.signed(req, route))) return json(401);
      const match = /^update\/([a-f0-9]{64})\.apk$/.exec(route);
      const row = match && this.db.prepare("SELECT apk,version FROM phone_release WHERE sha256=?").get(match[1]!);
      if (!row || !(row.apk instanceof Uint8Array)) return json(404);
      res.writeHead(200, {
        "content-type": mime, "content-length": row.apk.length,
        "content-disposition": `attachment; filename="Josh-OS-${row.version}.apk"`,
      }).end(row.apk);
      return;
    }
    if (req.method === "GET") {
      const admin = this.signed(req, "");
      if (!admin && !session) return json(401);
      const latest = this.latest();
      if (!admin) return json(200, { latest });
      const phones = this.db.prepare("SELECT device, code, version, sha256, automatic, seen FROM phone_build ORDER BY seen DESC").all();
      return json(200, { latest, phones });
    }
    if (req.method === "POST") {
      if (!device) return json(401);
      const body = await read(req, 1024);
      if (!body) return json(413);
      const parsed = report.safeParse(parse(body.toString()));
      if (!parsed.success) return json(400);
      const { code, version, sha256, automatic } = parsed.data;
      this.db.prepare("INSERT OR REPLACE INTO phone_build VALUES (?, ?, ?, ?, ?, ?)")
        .run(device, code, version, sha256, Number(automatic), Date.now());
      return json(200, { latest: this.latest() });
    }
    if (req.method !== "PUT") return json(405);
    const meta = req.headers["x-release"];
    if (typeof meta !== "string" || !this.signed(req, meta)) return json(401);
    const parsed = release.safeParse(parse(meta));
    if (!parsed.success || parsed.data.code <= 10 || req.headers["content-type"] !== mime) return json(400);
    const { code, version, sha256 } = parsed.data;
    if (Number(req.headers["content-length"]) > maxApk) return json(413);
    const apk = await read(req, maxApk);
    if (!apk) return json(413);
    if (apk.length < 4 || apk.readUInt32LE(0) !== 0x04034b50 ||
        createHash("sha256").update(apk).digest("hex") !== sha256) return json(400);
    // No await between the version check and replacement. Even racing publishers
    // cannot replace a release with different bytes under an existing code.
    const current = this.latest();
    if (current && Number(current.code) >= code) {
      return json(current.code === code && current.sha256 === sha256 && current.version === version ? 200 : 409, { latest: current });
    }
    this.db.prepare("INSERT OR REPLACE INTO phone_release VALUES (1, ?, ?, ?, ?)").run(code, version, sha256, apk);
    json(201, { latest: this.latest() });
  }
}
