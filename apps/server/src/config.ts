import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEV_PORT = 4400;

export interface Config {
  port: number;
  host: string;
  /** The one secret that unlocks this server. */
  token: string;
  dbPath: string;
  /** The folder note attachments live in: `files`, right beside the database. */
  filesDir: string;
  /** The built web app to serve; missing in dev, where Vite serves it. */
  webDir: string;
  /** Names the web build being served, so open apps know when to update. */
  build: string;
  /** Where to poke the AI when something new lands in the inbox; null means no AI is wired up. */
  aiHook: string | null;
  /** Signs those pokes so the receiver knows they are from here. */
  aiHookSecret: string | null;
  artworkDir?: string;
  publisherKey?: string;
  messagesPort?: number;
  messagesSocket?: string;
  production: boolean;
  railway: boolean;
}

/**
 * Reads config from the environment. Locally everything falls back to dev
 * defaults so `pnpm dev` just runs; in production a missing JOSH_OS_TOKEN
 * is a hard startup failure, never a silently open server.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const production = Boolean(env.RAILWAY_ENVIRONMENT) || env.NODE_ENV === "production";

  const token = env.JOSH_OS_TOKEN ?? (production ? null : "dev");
  if (!token) {
    throw new Error("JOSH_OS_TOKEN must be set in production (refusing to run an open server)");
  }

  if (production && (token.trim().length < 32 || token !== token.trim())) {
    throw new Error("JOSH_OS_TOKEN must be a random secret of at least 32 characters without surrounding whitespace");
  }
  const aiHook = env.JOSH_OS_AI_HOOK?.trim() || null;
  const aiHookSecret = env.JOSH_OS_AI_HOOK_SECRET?.trim() || null;
  if (production && aiHook && (!aiHookSecret || URL.parse(aiHook)?.protocol !== "https:")) {
    throw new Error("Production AI hooks require HTTPS and JOSH_OS_AI_HOOK_SECRET");
  }

  const webDir = env.JOSH_OS_WEB ?? fileURLToPath(new URL("../../web/dist", import.meta.url));
  const dbPath = env.JOSH_OS_DB ?? ".data/josh-os.db";
  return {
    port: env.PORT ? Number(env.PORT) : DEV_PORT,
    host: env.HOST ?? (production ? "0.0.0.0" : "127.0.0.1"),
    token,
    dbPath,
    filesDir: env.JOSH_OS_FILES ?? filesDirFor(dbPath),
    webDir,
    build: readBuild(webDir),
    aiHook, aiHookSecret,
    artworkDir: env.JOSH_OS_ARTWORK || undefined,
    publisherKey: env.JOSH_OS_PHONE_PUBLIC_KEY || undefined,
    messagesPort: Number(env.JOSH_MESSAGES_PORT) || undefined,
    messagesSocket: Number(env.JOSH_MESSAGES_PORT) && env.JOSH_MESSAGES_HOME && path.isAbsolute(env.JOSH_MESSAGES_HOME)
      ? path.join(env.JOSH_MESSAGES_HOME, "phone", "linked", "linked.sock") : undefined,
    production,
    railway: Boolean(env.RAILWAY_ENVIRONMENT),
  };
}

/**
 * Where a database's attachments live: a `files` folder next to it. The
 * old app kept them in the same place, so on the hosted volume (/data)
 * the files already there are found without being moved. A database that
 * only lives in memory (tests) gets a folder of its own in the temp dir.
 */
export function filesDirFor(dbPath: string): string {
  if (dbPath === ":memory:") return path.join(tmpdir(), `josh-os-files-${process.pid}-${randomUUID()}`);
  return path.join(path.dirname(path.resolve(dbPath)), "files");
}

/** The web build writes build.json beside index.html; without one this is a dev server. */
function readBuild(webDir: string): string {
  try {
    const parsed = JSON.parse(readFileSync(path.join(webDir, "build.json"), "utf8")) as { id?: unknown };
    return typeof parsed.id === "string" && parsed.id ? parsed.id : "dev";
  } catch {
    return "dev";
  }
}
