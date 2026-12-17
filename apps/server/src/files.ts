import { createReadStream, createWriteStream, mkdirSync } from "node:fs";
import { rename, stat, unlink } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { filePath, mimeFor, newId, type StoredFile } from "@josh-os/core";

// Note attachments. POST /file stores one upload — the raw body, with the
// name in `x-file-name` (URL-encoded) and the type in content-type — under
// a fresh id and answers with where it now lives. GET /file/<id>[/<name>]
// serves it back with its type, ranges (a player seeks), and long caching
// (an id never changes what it holds). Uploading needs a signed-in device
// or a token; serving needs neither, like a note's share link — the
// unguessable id is the secret, and that is what lets an image in an
// exported note load anywhere.
const FILE_ROUTE = /^\/file\/([A-Za-z0-9_-]+)(?:\/[^/]*)?$/;
const UPLOAD_ROUTE = /^\/file\/?$/;

/** A file larger than this is refused; note attachments are pictures, clips, and documents, not backups. */
export const MAX_FILE_BYTES = 256 * 1024 * 1024;

/**
 * What is known about each stored file: its name, type and size. The
 * bytes themselves sit on disk in the files folder, one file per id.
 */
export class FileIndex {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS files (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
  }

  record(file: StoredFile): void {
    this.db
      .prepare(
        "INSERT INTO files (id, name, mime, size, created_at) VALUES (?, ?, ?, ?, ?) " +
          "ON CONFLICT (id) DO UPDATE SET name = excluded.name, mime = excluded.mime, size = excluded.size",
      )
      .run(file.id, file.name, file.mime, file.size, file.createdAt);
  }

  get(id: string): StoredFile | null {
    const row = this.db.prepare("SELECT id, name, mime, size, created_at FROM files WHERE id = ?").get(id) as
      | { id: string; name: string; mime: string; size: number; created_at: number }
      | undefined;
    return row ? { id: row.id, name: row.name, mime: row.mime, size: row.size, createdAt: row.created_at } : null;
  }

  count(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM files").get() as { n: number }).n;
  }
}

export interface FileRouteDeps {
  /** The folder the bytes live in. */
  dir: string;
  index: FileIndex;
  /** Whether this request may upload. */
  canWrite(req: IncomingMessage): boolean;
}

/** The name an upload came with: `x-file-name`, URL-encoded, tidied to one plain segment. */
function nameOf(req: IncomingMessage): string {
  const raw = req.headers["x-file-name"];
  const header = Array.isArray(raw) ? raw[0] : raw;
  let name = "";
  try {
    name = decodeURIComponent(header ?? "");
  } catch {
    name = header ?? "";
  }
  name = name
    .split(/[/\\]/)
    .pop()!
    .replace(/[\x00-\x1f\x7f]/g, "")
    .trim();
  return name === "" || name === "." || name === ".." ? "file" : name.slice(0, 200);
}

// A served file may be asked for from another site (an exported note
// opened elsewhere, a preview fetching text), so reading says anyone may
// ask. Uploading says no such thing: it only works from the app itself.
const READ_CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, OPTIONS",
  "access-control-allow-headers": "range",
  "access-control-expose-headers": "content-length, content-type, content-range, accept-ranges",
  "access-control-max-age": "86400",
};

/** Returns true if the request was a /file route (and has been handled). */
export function handleFileRoutes(req: IncomingMessage, res: ServerResponse, deps: FileRouteDeps): boolean {
  const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
  if (UPLOAD_ROUTE.test(pathname)) {
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" }).end();
      return true;
    }
    if (!deps.canWrite(req)) {
      res.writeHead(401).end();
      // Let the unwanted body drain so the connection closes cleanly.
      req.resume();
      return true;
    }
    void storeUpload(req, res, deps);
    return true;
  }

  const match = FILE_ROUTE.exec(pathname);
  if (!match) return false;
  if (req.method === "OPTIONS") {
    res.writeHead(204, READ_CORS).end();
    return true;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { allow: "GET, HEAD" }).end();
    return true;
  }
  const file = deps.index.get(match[1]!);
  if (!file) {
    res.writeHead(404, { "content-type": "text/plain" }).end("file not found");
    return true;
  }
  void serveFile(req, res, path.join(deps.dir, file.id), file);
  return true;
}

async function storeUpload(req: IncomingMessage, res: ServerResponse, deps: FileRouteDeps): Promise<void> {
  const declared = Number(req.headers["content-length"] ?? 0);
  if (declared > MAX_FILE_BYTES) {
    res.writeHead(413, { "content-type": "text/plain" }).end("file too large");
    req.resume();
    return;
  }
  const id = newId();
  const name = nameOf(req);
  // The type the upload declared wins, unless it declared nothing useful —
  // then the name decides (a browser sends nothing for a type it doesn't
  // know; curl's --data-binary claims a form, which no file is).
  const header = (req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  const vague = header === "" || header === "application/octet-stream" || header === "application/x-www-form-urlencoded";
  const mime = vague ? mimeFor(name) : header;
  mkdirSync(deps.dir, { recursive: true });
  const finalPath = path.join(deps.dir, id);
  // Write to a temp name and rename so a GET never sees a half-upload.
  const tmpPath = `${finalPath}.upload`;
  let size = 0;
  let failed = false;
  const out = createWriteStream(tmpPath);
  const fail = (status: number, message: string) => {
    if (failed) return;
    failed = true;
    out.destroy();
    void unlink(tmpPath).catch(() => {});
    if (!res.headersSent) res.writeHead(status, { "content-type": "text/plain" }).end(message);
    req.resume();
  };
  req.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_FILE_BYTES) {
      req.unpipe(out);
      fail(413, "file too large");
    }
  });
  req.on("error", () => fail(500, "upload failed"));
  out.on("error", () => fail(500, "upload failed"));
  out.on("finish", () => {
    if (failed) return;
    const file: StoredFile = { id, name, mime, size, createdAt: Date.now() };
    void rename(tmpPath, finalPath).then(
      () => {
        deps.index.record(file);
        res
          .writeHead(201, { "content-type": "application/json" })
          .end(JSON.stringify({ ...file, path: filePath(file.id, file.name) }));
      },
      () => fail(500, "upload failed"),
    );
  });
  req.pipe(out);
}

async function serveFile(req: IncomingMessage, res: ServerResponse, diskPath: string, file: StoredFile): Promise<void> {
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(diskPath);
    if (!info.isFile()) throw new Error("not a file");
  } catch {
    res.writeHead(404, { "content-type": "text/plain" }).end("file not found");
    return;
  }
  const total = info.size;
  // Text and HTML are served as what they are but never run as a page in
  // the server's origin: an attachment is a document, not an app.
  const type = file.mime.startsWith("text/html") ? "text/plain; charset=utf-8" : file.mime;
  const headers: Record<string, string | number> = {
    ...READ_CORS,
    "content-type": type,
    "accept-ranges": "bytes",
    "cache-control": "public, max-age=31536000, immutable",
    "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    "x-content-type-options": "nosniff",
  };
  // Files are served from the app's own address, so a stored file (an SVG,
  // say) opened on its own must never run scripts as if it were the app.
  // PDFs are left alone: the browser's viewer refuses to open a locked-down
  // one, and it never runs a PDF's scripts against the page anyway.
  if (type !== "application/pdf") {
    headers["content-security-policy"] = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src 'self'";
  }

  const range = req.headers.range;
  const parsed = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
  if (parsed && total > 0) {
    let start = parsed[1] === "" ? NaN : Number(parsed[1]);
    let end = parsed[2] === "" ? total - 1 : Number(parsed[2]);
    if (Number.isNaN(start)) {
      // A suffix range: the last n bytes.
      start = Math.max(0, total - Number(parsed[2]));
      end = total - 1;
    }
    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
      res.writeHead(416, { "content-range": `bytes */${total}` }).end();
      return;
    }
    end = Math.min(end, total - 1);
    res.writeHead(206, {
      ...headers,
      "content-range": `bytes ${start}-${end}/${total}`,
      "content-length": end - start + 1,
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    createReadStream(diskPath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, { ...headers, "content-length": total });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  createReadStream(diskPath).pipe(res);
}
