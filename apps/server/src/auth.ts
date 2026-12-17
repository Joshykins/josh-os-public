import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { IncomingMessage } from "node:http";

const COOKIE = "josh_os";
const YEAR_SECONDS = 60 * 60 * 24 * 365;

/** Constant-time compare (hash first so lengths always match). */
export function same(a: string, b: string): boolean {
  return timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
}

/**
 * One person, one secret. A browser trades the secret for a cookie once
 * and stays signed in; anything that isn't a browser (the phone app, AI
 * tools) presents the secret as a bearer token on each request.
 */
export class Auth {
  private readonly session: string;
  private readonly attempts = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly token: string,
    private readonly production: boolean,
    private readonly railway = false,
  ) {
    // The cookie holds a value derived from the secret, never the secret itself.
    this.session = createHash("sha256").update(`josh-os-session:${token}`).digest("hex");
  }

  tokenMatches(candidate: string | null | undefined): boolean {
    return typeof candidate === "string" && candidate.length > 0 && same(candidate, this.token);
  }

  isWebOrigin(req: IncomingMessage): boolean {
    const scheme = this.production ? "https" : "http";
    return req.headers.origin === `${scheme}://${req.headers.host}`;
  }

  sameOrigin(req: IncomingMessage): boolean {
    return (req.headers.origin === undefined || this.isWebOrigin(req)) &&
      req.headers["sec-fetch-site"] !== "cross-site";
  }

  hasSession(req: IncomingMessage): boolean {
    const cookie = readCookie(req.headers.cookie, COOKIE);
    return !!cookie && same(cookie, this.session);
  }

  allows(req: IncomingMessage): boolean {
    return this.sameOrigin(req) && (this.hasSession(req) || this.tokenMatches(presentedToken(req)));
  }

  address(req: IncomingMessage): string {
    const ip = req.headers["x-real-ip"];
    if (this.railway && typeof ip === "string" && isIP(ip)) return ip;
    return req.socket.remoteAddress ?? "unknown";
  }

  sessionCookie(): string {
    return this.cookie(this.session, YEAR_SECONDS);
  }

  clearedCookie(): string {
    return this.cookie("", 0);
  }

  /** At most 8 sign-in attempts a minute from one address. */
  throttled(address: string, now = Date.now()): boolean {
    const entry = this.attempts.get(address);
    if (!entry || entry.resetAt <= now) {
      // Fixed windows are inserted in expiry order. Never clear other active limits.
      for (const [key, value] of this.attempts) {
        if (value.resetAt > now) break;
        this.attempts.delete(key);
      }
      if (this.attempts.size >= 4096) return true;
      this.attempts.set(address, { count: 1, resetAt: now + 60_000 });
      return false;
    }
    entry.count += 1;
    return entry.count > 8;
  }

  private cookie(value: string, maxAge: number): string {
    const secure = this.production ? "; Secure" : "";
    return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
  }
}

/** Never take credentials from URLs, which can appear in logs and browsing history. */
export function presentedToken(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (header?.startsWith("Bearer ")) return header.slice(7);
  return null;
}

function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}
