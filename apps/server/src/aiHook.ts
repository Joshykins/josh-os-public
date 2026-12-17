import { createHmac } from "node:crypto";
import { needsTriage, type Inbox } from "@josh-os/core";

/**
 * Pokes the AI when something new lands in the inbox. The AI does not
 * live here: it is an agent in T3 Code that wakes on a webhook, reads the
 * inbox through the MCP tools, and writes back what it thinks. This file
 * only rings the bell — a tiny signed message saying "there is something
 * to look at" — and never holds a request up while doing so.
 *
 * With no JOSH_OS_AI_HOOK set, nothing here ever runs.
 */

/** Never ring more often than this, however fast things arrive. */
export const MIN_GAP_MS = 20_000;
/** A short pause before ringing, so a burst of notifications is one ring. */
const GATHER_MS = 1_500;
/** After a failed ring, wait this long, then twice as long, up to the cap. */
const RETRY_FIRST_MS = 20_000;
const RETRY_CAP_MS = 10 * 60_000;
const REQUEST_TIMEOUT_MS = 15_000;
/** The message names at most this many items; `count` always says how many there are. */
const MAX_IDS = 50;

export interface AiHookOptions {
  url: string | null;
  secret: string | null;
  /** The inbox as it stands right now. */
  inbox: () => Inbox[];
  fetch?: typeof fetch;
  now?: () => number;
}

/** Signs a body the way the receiver checks it: HMAC-SHA256 of the exact bytes, in hex. */
export function signBody(secret: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

export class AiHook {
  /** What each item said when the AI was last told about it; new words mean telling it again. */
  private readonly told = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;
  private lastRingAt = Number.NEGATIVE_INFINITY;
  private failures = 0;
  private stopped = false;
  private readonly fetch: typeof fetch;
  private readonly now: () => number;

  constructor(private readonly options: AiHookOptions) {
    this.fetch = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  get enabled(): boolean {
    return this.options.url !== null && this.options.url !== "";
  }

  /** Call whenever the inbox may have changed. Cheap, and safe to call often. */
  nudge(): void {
    if (!this.enabled || this.stopped || this.timer) return;
    if (this.news().length === 0) return;
    this.schedule(Math.max(GATHER_MS, this.lastRingAt + MIN_GAP_MS - this.now()));
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Items waiting for a first look that the AI has not been told about as they now read. */
  private news(): Inbox[] {
    return this.options.inbox().filter((item) => needsTriage(item) && this.told.get(item.id) !== wordsOf(item));
  }

  private schedule(delay: number): void {
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.ring();
    }, delay);
    // A pending ring should never keep the server from shutting down.
    this.timer.unref?.();
  }

  private async ring(): Promise<void> {
    if (this.stopped) return;
    const news = this.news();
    if (news.length === 0) return;
    const waiting = this.options.inbox().filter(needsTriage);
    const at = this.now();
    const body = JSON.stringify({
      event: "inbox.new",
      ids: waiting.slice(0, MAX_IDS).map((item) => item.id),
      count: waiting.length,
      // Inside the signed body, so a recorded message cannot be passed off as a fresh one.
      at,
    });
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "user-agent": "josh-os",
      "x-josh-os-event": "inbox.new",
      "x-josh-os-timestamp": String(at),
    };
    if (this.options.secret) headers["x-josh-os-signature"] = signBody(this.options.secret, body);

    this.lastRingAt = at;
    let ok = false;
    try {
      const res = await this.fetch(this.options.url!, {
        method: "POST",
        redirect: "error",
        headers,
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      ok = res.ok;
      if (!ok) console.error(`ai hook answered ${res.status}`);
    } catch (error) {
      console.error("ai hook failed:", error instanceof Error ? error.message : error);
    }
    if (this.stopped) return;

    if (ok) {
      this.failures = 0;
      for (const item of waiting) this.told.set(item.id, wordsOf(item));
      // Forget items that have since been looked at, so this never grows without end.
      const stillWaiting = new Set(this.options.inbox().filter(needsTriage).map((item) => item.id));
      for (const id of this.told.keys()) if (!stillWaiting.has(id)) this.told.delete(id);
      // Anything that arrived while the bell was ringing gets its own ring.
      if (!this.timer && this.news().length > 0) this.schedule(MIN_GAP_MS);
      return;
    }
    this.failures += 1;
    if (!this.timer) this.schedule(Math.min(RETRY_CAP_MS, RETRY_FIRST_MS * 2 ** (this.failures - 1)));
  }
}

const wordsOf = (item: Inbox): string => `${item.at}\u0000${item.title}\u0000${item.text}`;
