import type { ClientMessage, DocRef, ServerMessage } from "@josh-os/core";
import type { SyncStore } from "./store";

export interface ConnectionEvents {
  /** The server is serving this build of the app. */
  onBuild(build: string): void;
  /** The server no longer accepts this device's sign-in. */
  onSignedOut(): void;
}

/** A burst of edits is sent together after this long. */
const SEND_DELAY_MS = 120;
const MAX_BACKOFF_MS = 15_000;

/**
 * Keeps one socket to the server alive. On connect it says where this
 * device left off and gets only what it missed; after that it sends local
 * writes in small batches and applies whatever the server announces. When
 * the socket drops it retries, backing off, and the app keeps working on
 * its local copy meanwhile.
 */
export class Connection {
  private ws: WebSocket | null = null;
  private ready = false;
  private stopped = true;
  private attempts = 0;
  private sendTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly store: SyncStore,
    private readonly events: ConnectionEvents,
  ) {}

  // Coming back online, or back to the tab, is the moment to reconnect at once.
  private readonly onOnline = (): void => this.retryNow();
  private readonly onVisible = (): void => {
    if (document.visibilityState === "visible") this.retryNow();
  };

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.store.onPending = () => this.scheduleSend();
    addEventListener("online", this.onOnline);
    document.addEventListener("visibilitychange", this.onVisible);
    this.connect();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.store.onPending = null;
    removeEventListener("online", this.onOnline);
    document.removeEventListener("visibilitychange", this.onVisible);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.sendTimer) clearTimeout(this.sendTimer);
    this.retryTimer = null;
    this.sendTimer = null;
    const ws = this.ws;
    this.ws = null;
    this.ready = false;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      ws.close();
    }
    this.store.connectionLost();
  }

  /** Start or stop following a lazy document (a note's text). */
  watch(ref: DocRef, open: boolean): void {
    this.store.markOpen(ref, open);
    if (this.ready) this.send({ type: open ? "open" : "close", ...ref });
  }

  private connect(): void {
    if (this.stopped || this.ws) return;
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${scheme}://${location.host}/ws`);
    this.ws = ws;

    ws.onopen = () => {
      this.attempts = 0;
      this.send({ type: "hello", since: this.store.rev, dbId: this.store.dbId, open: this.store.openDocs() });
    };

    ws.onmessage = (event) => {
      let message: ServerMessage;
      try {
        message = JSON.parse(event.data as string) as ServerMessage;
      } catch {
        return;
      }
      switch (message.type) {
        case "welcome":
          this.store.welcome(message.dbId, message.reset);
          this.ready = true;
          this.store.connectionReady();
          this.events.onBuild(message.build);
          this.flush();
          break;
        case "changes":
          this.store.receive(message.docs, message.rev);
          break;
        case "ack":
          this.store.ack(message.opIds);
          break;
        case "nack":
          this.store.nack(message.opId, message.reason);
          break;
      }
    };

    ws.onclose = () => {
      const wasReady = this.ready;
      this.ws = null;
      this.ready = false;
      this.store.connectionLost();
      if (this.stopped) return;
      // A socket that never got as far as a welcome may have been refused
      // for being signed out; the session endpoint tells us which.
      if (!wasReady) void this.checkSession();
      this.scheduleRetry();
    };
    ws.onerror = () => ws.close();
  }

  private async checkSession(): Promise<void> {
    try {
      const res = await fetch("/api/session", { cache: "no-store" });
      if (res.status === 401) {
        this.stop();
        this.events.onSignedOut();
      }
    } catch {
      // Offline: nothing to conclude. The retry loop carries on.
    }
  }

  private scheduleRetry(): void {
    if (this.stopped || this.retryTimer) return;
    const delay = Math.min(MAX_BACKOFF_MS, 400 * 2 ** this.attempts) * (0.7 + Math.random() * 0.6);
    this.attempts += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  private retryNow(): void {
    if (this.stopped || this.ws) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.attempts = 0;
    this.connect();
  }

  private scheduleSend(): void {
    if (!this.ready || this.sendTimer) return;
    this.sendTimer = setTimeout(() => {
      this.sendTimer = null;
      this.flush();
    }, SEND_DELAY_MS);
  }

  private flush(): void {
    if (!this.ready) return;
    const ops = this.store.takeUnsent();
    for (let start = 0; start < ops.length; start += 400) {
      this.send({ type: "push", ops: ops.slice(start, start + 400) });
    }
  }

  private send(message: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }
}
