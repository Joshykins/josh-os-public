import { vaultRoute } from "./vault";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { AiHook } from "./aiHook";
import { Auth, presentedToken } from "./auth";
import type { Config } from "./config";
import { DocStore } from "./db";
import { FileIndex, handleFileRoutes } from "./files";
import { googleMessagesRoute } from "./googleMessages";
import { SyncHub, type Peer } from "./hub";
import { IdentityStore } from "./identities";
import { InboxReader } from "./inboxReader";
import { startInboxUpkeep } from "./inboxUpkeep";
import { LibraryReader } from "./library";
import { messagesRoute } from "./messagesBridge";
import { handleMcp } from "./mcp";
import { handleNoteRoutes } from "./noteRoutes";
import { PhoneBridge } from "./phone";
import { PhoneCommands } from "./phoneCommands";
import { searchNotes } from "./search";
import { serveStudio, serveWeb } from "./static";

export interface App {
  http: Server;
  hub: SyncHub;
  store: DocStore;
  library: LibraryReader;
  inbox: InboxReader;
  identities: IdentityStore;
  files: FileIndex;
  aiHook: AiHook;
  close(): Promise<void>;
}

/** Builds the whole server from a config: storage, sync, sign-in, and the web app. */
export function createApp(config: Config): App {
  const store = new DocStore(config.dbPath);
  const hub = new SyncHub(store, config.build);
  const auth = new Auth(config.token, config.production, config.railway);
  const vault = vaultRoute(store.database, auth);
  const library = new LibraryReader(store);
  const identities = new IdentityStore(store.database);
  // Something has to own what the owner's secret writes.
  identities.ensureSelf();
  const files = new FileIndex(store.database);
  const inbox = new InboxReader(store);
  const phone = new PhoneBridge({ publisherKey: config.publisherKey, db: store.database, hub, inbox, identities, auth, commands: new PhoneCommands(store.database) });
  // Something new in the inbox rings the AI's bell (when one is wired up).
  const aiHook = new AiHook({ url: config.aiHook, secret: config.aiHookSecret, inbox: () => inbox.all() });
  const stopHookListening = hub.onChange((docs) => {
    if (docs.some((doc) => doc.collection === "inbox")) aiHook.nudge();
  });
  aiHook.nudge();
  const stopUpkeep = startInboxUpkeep(hub, inbox);
  const fileRoutes = {
    dir: config.filesDir,
    index: files,
    // A signed-in device, the owner's secret, or an AI tool's own token.
    canWrite: (req: IncomingMessage) => {
      if (!auth.sameOrigin(req)) return false;
      if (auth.allows(req)) return true;
      const identity = identities.byToken(presentedToken(req));
      return identity !== null && identity.kind !== "device";
    },
  };

  const http = createServer((req, res) => {
    route(req, res).catch((error: unknown) => {
      console.error("request failed:", error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = URL.parse(req.url ?? "/", "http://localhost");
    if (!url) return json(res, 400, { error: "Invalid request URL." });
    const { pathname } = url;
    if (pathname.startsWith("/api/gm/")) return googleMessagesRoute(req, res, url, auth, config.messagesSocket);

    if (pathname === "/healthz") {
      res.writeHead(200, { "content-type": "text/plain" }).end("ok");
      return;
    }

    if (/^\/(?:v1|_matrix|_synapse)(?:\/|$)/.test(pathname)) {
      return messagesRoute(req, res, config.messagesPort);
    }

    if (pathname === "/api/login" && req.method === "POST") {
      const address = auth.address(req);
      if (auth.throttled(address)) {
        res.setHeader("Retry-After", "60");
        json(res, 429, { error: "Too many attempts. Wait a minute." });
        return;
      }
      const body = await readJson(req);
      const token = body && typeof body.token === "string" ? body.token : null;
      if (!auth.sameOrigin(req) || !auth.tokenMatches(token)) {
        json(res, 401, { error: "That secret didn't match." });
        return;
      }
      res.writeHead(204, { "set-cookie": auth.sessionCookie() }).end();
      return;
    }

    if (pathname === "/api/logout" && req.method === "POST") {
      if (!auth.sameOrigin(req)) return json(res, 403, { error: "Cross-site request." });
      res.writeHead(204, { "set-cookie": auth.clearedCookie() }).end();
      return;
    }

    if (pathname === "/api/session" && req.method === "GET") {
      if (auth.allows(req)) json(res, 200, { build: config.build });
      else json(res, 401, { error: "Signed out." });
      return;
    }

    if (pathname === "/api/vault") return vault(req, res);

    if (pathname === "/api/search" && req.method === "GET") {
      if (!auth.allows(req)) {
        json(res, 401, { error: "Signed out." });
        return;
      }
      const query = new URL(req.url ?? "/", "http://localhost").searchParams.get("q") ?? "";
      json(res, 200, { results: searchNotes(library.get(), query) });
      return;
    }

    if (pathname.startsWith("/api/studio/") && (req.method === "GET" || req.method === "HEAD")) {
      if (!auth.allows(req)) json(res, 401, { error: "Signed out." });
      else await serveStudio(req, res, pathname, config.build, config.artworkDir);
      return;
    }

    if (await phone.handle(req, res)) return;

    if (pathname.startsWith("/api/")) {
      json(res, 404, { error: "Not found." });
      return;
    }

    if (handleMcp(req, res, { hub, library, inbox, identities, auth })) return;
    if (handleFileRoutes(req, res, fileRoutes)) return;
    if (handleNoteRoutes(req, res, () => library.get())) return;

    if (serveWeb(req, res, config.webDir)) return;
    res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });

  http.on("upgrade", (req, socket, head) => {
    const pathname = URL.parse(req.url ?? "/", "http://localhost")?.pathname;
    if (pathname !== "/ws" || !auth.allows(req)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws));
  });

  wss.on("connection", (ws: WebSocket) => {
    const peer: Peer = {
      send(text) {
        if (ws.readyState === ws.OPEN) ws.send(text);
      },
    };
    hub.connect(peer);
    ws.on("message", (data) => {
      // One bad message must not take the server down for every device.
      try {
        hub.handle(peer, data.toString());
      } catch (error) {
        console.error("failed to handle message:", error);
      }
    });
    ws.on("close", () => hub.disconnect(peer));
    ws.on("error", () => ws.close());
  });

  // Sockets that go quiet (a laptop lid, a phone leaving wifi) are noticed and dropped.
  const alive = new WeakSet<WebSocket>();
  wss.on("connection", (ws) => {
    alive.add(ws);
    ws.on("pong", () => alive.add(ws));
  });
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) {
        ws.terminate();
        continue;
      }
      alive.delete(ws);
      ws.ping();
    }
  }, 30_000);

  return {
    http,
    hub,
    store,
    library,
    inbox,
    identities,
    files,
    aiHook,
    close() {
      clearInterval(heartbeat);
      stopHookListening();
      stopUpkeep();
      aiHook.stop();
      phone.close();
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      return new Promise((resolve) => {
        http.close(() => {
          store.close();
          resolve();
        });
        http.closeAllConnections();
      });
    },
  };
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

/** Reads a small JSON body; anything large or malformed is just null. */
async function readJson(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > 16 * 1024) return null;
    chunks.push(buffer);
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
