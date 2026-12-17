import { z } from "zod";

/**
 * Files attached to notes — images, sound, video, PDFs, anything — live
 * on the server, stored once and served at `/file/<id>/<name>`. A note's
 * Markdown only ever holds the link: an image as `![caption](url)`, any
 * other file as `[name](url)` on a line of its own, so the body stays
 * plain Markdown that any reader can follow, and exported notes keep
 * working links. The id is the only secret, like a note's share URL.
 */
export interface StoredFile {
  id: string;
  /** The name it was uploaded with; what a link shows and a download saves as. */
  name: string;
  /** Its media type, sniffed from the name when the upload did not say. */
  mime: string;
  size: number;
  createdAt: number;
}

export const StoredFileSchema = z.object({
  id: z.string(),
  name: z.string(),
  mime: z.string(),
  size: z.number(),
  createdAt: z.number(),
}) satisfies z.ZodType<StoredFile>;

/**
 * Matches one href that points at a stored file, with or without the
 * name after the id; group 1 is the id. Hosts vary between localhost and
 * the deployed server, so only the path identifies a file — the one regex
 * every surface (editor, server routes) must share.
 */
export const FILE_HREF = /\/file\/([A-Za-z0-9_-]+)(?:\/[^\s)]*)?$/;

/** The path a stored file is served at; the name rides along so a link reads well and downloads keep it. */
export function filePath(id: string, name: string): string {
  const safe = encodeURIComponent(name).replace(/%2F/gi, "-");
  return safe === "" ? `/file/${id}` : `/file/${id}/${safe}`;
}

/** Ids of every stored file the body links or embeds, in order of appearance, deduped. */
export function attachmentIds(body: string): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const match of body.matchAll(/\]\(<?([^()\s>]+)>?\)/g)) {
    const href = match[1]!.split(/[?#]/)[0]!;
    const file = href.match(FILE_HREF);
    if (file && !seen.has(file[1]!)) {
      seen.add(file[1]!);
      ids.push(file[1]!);
    }
  }
  return ids;
}

/** How a file is shown in a note: as a picture, a player, a page, a text preview, or a card. */
export type FileKind = "image" | "audio" | "video" | "pdf" | "text" | "file";

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  flac: "audio/flac",
  opus: "audio/opus",
  weba: "audio/webm",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  xml: "application/xml",
  yaml: "text/yaml",
  yml: "text/yaml",
  toml: "text/plain",
  ini: "text/plain",
  log: "text/plain",
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  ts: "text/plain",
  tsx: "text/plain",
  jsx: "text/plain",
  py: "text/x-python",
  rs: "text/plain",
  go: "text/plain",
  java: "text/plain",
  c: "text/plain",
  h: "text/plain",
  cpp: "text/plain",
  cs: "text/plain",
  sh: "text/plain",
  sql: "text/plain",
  zip: "application/zip",
  gz: "application/gzip",
  tar: "application/x-tar",
  "7z": "application/x-7z-compressed",
  rar: "application/vnd.rar",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  epub: "application/epub+zip",
  ttf: "font/ttf",
  otf: "font/otf",
  woff: "font/woff",
  woff2: "font/woff2",
};

/** The extension of a file name, lowercased, without the dot; "" when it has none. */
export function fileExt(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

/** The media type a name implies; octet-stream when nothing is known. */
export function mimeFor(name: string): string {
  return MIME_BY_EXT[fileExt(name)] ?? "application/octet-stream";
}

const TEXT_MIMES = new Set([
  "application/json",
  "application/xml",
  "application/javascript",
  "application/x-sh",
  "application/toml",
  "application/yaml",
]);

/**
 * What a file is for display, from its media type (the name decides when
 * the type says nothing). SVG counts as an image; HTML counts as text,
 * shown as source, never run.
 */
export function fileKind(mime: string | null | undefined, name: string): FileKind {
  const type = (mime && mime !== "application/octet-stream" ? mime : mimeFor(name)).split(";")[0]!.trim().toLowerCase();
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("audio/")) return "audio";
  if (type.startsWith("video/")) return "video";
  if (type === "application/pdf") return "pdf";
  if (type.startsWith("text/") || TEXT_MIMES.has(type)) return "text";
  return "file";
}

/** "812 B", "4.2 KB", "1.5 MB" — for file cards. */
export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size < 0) return "";
  if (size < 1024) return `${Math.round(size)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = size / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** Unlike share-by-ID file links, the poster requires a Josh OS session. */
export const FACTION_POSTER = "/api/studio/studio-poster.png";
export const FACTION_PREVIEW = "/api/studio/factions-preview.webp";

/** Notes keep stable links. Only the rendered URLs include the deployment ID. */
export const BRAND_ROOT = "/api/studio/brand/";
export function brandRoot(build: string): string {
  return build === "dev" ? BRAND_ROOT : `/api/studio/brand-${build}/`;
}
const guide = BRAND_ROOT + "index.html";
/** These are the only guide embeds a note may load. */
export const BRAND_SECTIONS = {
  art: guide + "?block=art",
  logos: guide + "?block=logos",
  type: guide + "?block=type",
  color: guide + "?block=color",
  controls: guide + "?block=controls",
};
export function isBrandSection(href: string | null): boolean {
  return href !== null && Object.values(BRAND_SECTIONS).includes(href);
}
