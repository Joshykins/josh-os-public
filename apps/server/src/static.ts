// The browser entry provides synchronous ZIP without adding a Node worker bootstrap to the server bundle.
import { zipSync } from "fflate/browser";
import { readFile } from "node:fs/promises";
import { BRAND_ROOT, brandRoot, FACTION_POSTER, FACTION_PREVIEW } from "@josh-os/core";
import { createReadStream, existsSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".zip": "application/zip",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ttf": "font/ttf",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".wav": "audio/wav",
  ".txt": "text/plain; charset=utf-8",
};

/**
 * Serves the built web app. Files under /assets carry a hash in their name
 * and are cached forever; everything else (the page itself, the service
 * worker) is revalidated every time, so a deploy reaches open apps at once.
 * Unknown paths get the page, which routes them itself.
 */
export function serveWeb(req: IncomingMessage, res: ServerResponse, webDir: string): boolean {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  const root = path.resolve(webDir);
  if (!existsSync(path.join(root, "index.html"))) return false;

  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
  } catch {
    return false;
  }

  let file = path.join(root, pathname);
  // Never read outside the web folder, whatever the path says.
  if (file !== root && !file.startsWith(root + path.sep)) return false;

  if (!isFile(file)) {
    // A missing file with an extension is a real 404; anything else is an app route.
    if (path.extname(pathname)) return false;
    file = path.join(root, "index.html");
  }

  const ext = path.extname(file);
  const immutable = pathname.startsWith("/assets/");
  res.writeHead(200, {
    ...(ext === ".html" ? {
      "content-security-policy": "frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
    } : {}),
    "content-type": TYPES[ext] ?? "application/octet-stream",
    "content-length": statSync(file).size,
    "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
    "x-content-type-options": "nosniff",
  });
  if (req.method === "HEAD") {
    res.end();
  } else {
    createReadStream(file).pipe(res);
  }
  return true;
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** Both the offline kit and the signed-in guide use exactly these files. */
export const BRAND = [
  "index.html", "guide.css", "guide.js", "studio.css", "sources.txt",
  "studio-rust.svg", "studio-rust.png",
  "studio.svg", "studio.png", "studio-ink.svg", "studio-ink.png",
  "studio-m.svg", "studio-m.png", "studio-icon.svg", "studio-icon.png", "original-game-icon.png",
  "studio-banner.png", "terrain.png", "reddit-original.png", "first-light.png",
  "Barlow-Medium.ttf", "BarlowSemiCondensed-SemiBold.ttf", "Barlow-OFL.txt",
];

const artwork = new Map([
  [FACTION_PREVIEW, path.basename(FACTION_PREVIEW)],
  [FACTION_POSTER, path.basename(FACTION_POSTER)],
  ...BRAND.map((name) => [BRAND_ROOT + name, `brand/${name}`] as const),
]);

/** Private originals live outside the web root. Never resolve a user-provided filename. */
export async function serveStudio(req: IncomingMessage, res: ServerResponse, pathname: string, build: string, dir?: string): Promise<void> {
  if (!dir) {
    res.writeHead(404).end();
    return;
  }
  const headers = {
    "cache-control": "private, no-store",
    "cross-origin-resource-policy": "same-origin",
    "x-content-type-options": "nosniff",
    // The bundled logo SVGs carry their steel texture as an embedded JPEG.
    "content-security-policy": "default-src 'self'; frame-ancestors 'self'; base-uri 'none'; object-src 'none'"
      + (pathname.endsWith(".svg") ? "; img-src 'self' data:" : ""),
  };
  if (pathname === "/api/studio/studio-brand.zip") {
    if (!BRAND.every(name => isFile(path.join(dir, "brand", name)))) {
      res.writeHead(404).end();
      return;
    }
    // PNGs already account for most of the bytes. Store them without recompression.
    const files = await Promise.all(BRAND.map(async name =>
      [name, await readFile(path.join(dir, "brand", name))] as const));
    const kit = zipSync(Object.fromEntries(files), { level: 0 });
    res.writeHead(200, {
      ...headers,
      "content-disposition": 'attachment; filename="studio-brand.zip"',
      "content-type": "application/zip",
      "content-length": kit.byteLength,
    });
    res.end(req.method === "HEAD" ? undefined : kit);
    return;
  }
  // Keep relative styles, fonts and artwork on the same build as the frame.
  // During a rolling deploy an older tab can still load files, but only the
  // matching build may populate its long-lived browser cache.
  const root = pathname.match(/^\/api\/studio\/brand-[a-zA-Z0-9_-]+\//)?.[0];
  const name = artwork.get(root ? BRAND_ROOT + pathname.slice(root.length) : pathname);
  const file = name && path.join(dir, name);
  if (!file || !isFile(file)) {
    res.writeHead(404).end();
    return;
  }
  const stat = statSync(file);
  if (name?.startsWith("brand/")) {
    res.setHeader("Vary", "Cookie, Authorization");
    if (root && root === brandRoot(build)) {
      headers["cache-control"] = "private, max-age=31536000, immutable";
    } else if (!root) {
      headers["cache-control"] = "private, no-cache";
      const tag = `W/"${stat.size}-${stat.mtimeMs}"`;
      res.setHeader("ETag", tag);
      if (req.headers["if-none-match"] === tag) {
        res.writeHead(304, headers).end();
        return;
      }
    }
  }
  res.writeHead(200, {
    ...headers,
    "content-type": TYPES[path.extname(file)]!,
    "content-length": stat.size,
  });
  if (req.method === "HEAD") res.end();
  else createReadStream(file).on("error", () => res.destroy()).pipe(res);
}
