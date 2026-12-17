import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { toOps, type Origin } from "@josh-os/core";
import { presentedToken, type Auth } from "./auth";
import type { SyncHub } from "./hub";
import type { Identity, IdentityStore } from "./identities";
import type { InboxReader } from "./inboxReader";
import type { PhoneCommands } from "./phoneCommands";
import { RcsReactions } from "./rcsReactions";
import { BeeperReactions } from "./beeperReactions";
import { Beeper } from "./beeper";
import { PhoneUpdates } from "./phoneUpdates";
import { PhoneMedia } from "./phoneMedia";
import { eventChanges, PhoneEventSchema, PhoneEventsSchema } from "./phoneEvents";

/**
 * The phone's side door. The phone reports what it sees (notifications,
 * texts) and asks what it should do (send an approved reply, dismiss
 * something handled elsewhere, buzz for something urgent). The whole
 * contract, with examples, is in docs/phone.md.
 *
 * The phone never holds the owner's secret: it pairs once from a signed-in
 * page and gets a token of its own that opens only these routes.
 */

const MAX_BODY_BYTES = 2 * 1024 * 1024;
/** The longest one "anything for me?" request is held open. */
const MAX_WAIT_SECONDS = 50;
const DEFAULT_WAIT_SECONDS = 25;
const DEVICE_PREFIX = "device-";

const DeviceIdSchema = z.string().regex(/^[A-Za-z0-9_-]{4,64}$/);
const PairSchema = z.object({ deviceId: DeviceIdSchema, name: z.string().trim().min(1).max(80).default("Phone") });
const AckSchema = z.object({
  deviceId: z.string(),
  results: z
    .array(z.object({ id: z.string().min(1), ok: z.boolean(), error: z.string().nullish(),
      googleKey: z.string().regex(/^gm:[0-9]{1,32}:[0-9]{1,32}$/).optional(), completedAt: z.number().int().positive().optional() }))
    .max(500),
});

const ContactsSchema = z.object({
  allowed: z.boolean(),
  contacts: z.array(z.object({
    name: z.string().trim().min(1).max(200),
    rcs: z.string().uuid().optional(),
    number: z.string().regex(/^\+?[0-9]{3,20}$/),
  })).max(50000),
});

const HistoryQuery = z.object({
  number: z.string().regex(/^\+?[0-9]{3,20}$/),
  before: z.number().int().positive().optional(),
  beforeKey: z.string().regex(/^(?:(?:sms|mms):[0-9]{1,19}|gm:[0-9]{1,32}:[0-9]{1,32})$/).optional(),
});
const HistoryResult = z.object({
  id: z.string().uuid(),
  failed: z.boolean().optional(),
  more: z.boolean().optional(),
  events: z.array(PhoneEventSchema).max(120).default([]),
  cursor: z.object({ at: z.number().int().positive(), key: z.string().regex(/^gm:[0-9]{1,32}:[0-9]{1,32}$/) }).optional(),
});
// At a tied date the phone reads MMS first, then SMS, each by descending row ID.
function earlierKey(key: string, boundary?: string): boolean {
  if (!boundary) return false;
  if (key.startsWith("gm:") || boundary.startsWith("gm:")) {
    const [kind, chat, id] = key.split(":");
    const [lastKind, lastChat, lastId] = boundary.split(":");
    return kind === lastKind && chat === lastChat && BigInt(id!) < BigInt(lastId!);
  }
  const [kind, id] = key.split(":");
  const [lastKind, lastId] = boundary.split(":");
  return kind === lastKind ? BigInt(id!) < BigInt(lastId!) : lastKind === "mms";
}

interface HistoryRequest {
  id: string;
  number: string;
  deviceId: string;
  before: number;
  beforeKey?: string;
  taken: boolean;
  finish(status: number, data: unknown): void;
}

export interface PhoneDeps {
  db: DatabaseSync;
  hub: SyncHub;
  inbox: InboxReader;
  identities: IdentityStore;
  auth: Auth;
  commands: PhoneCommands;
  publisherKey?: string;
}

export class PhoneBridge {
  /** Phones waiting to hear of work; each is woken when the inbox changes. */
  private readonly waiting = new Set<() => void>();
  private readonly stopListening: () => void;
  private closed = false;
  // Only a signed-in conversation can ask for history. Requests expire when the browser leaves.
  private readonly media = new PhoneMedia();
  private readonly updates: PhoneUpdates;
  private readonly beeper: Beeper;
  private readonly direct: RcsReactions;
  private readonly reactions: BeeperReactions;
  private readonly typing = new Map<string, { routes: Set<string>; until: number }>();
  private readonly history = new Map<string, HistoryRequest>();

  constructor(private readonly deps: PhoneDeps) {
    deps.db.exec(`
      CREATE TABLE IF NOT EXISTS phone_contacts (device TEXT PRIMARY KEY, contacts TEXT NOT NULL, updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS text_images (id TEXT PRIMARY KEY, jpeg BLOB NOT NULL);
    `);
    this.updates = new PhoneUpdates(deps.db, deps.publisherKey);
    this.beeper = new Beeper(deps);
    this.reactions = new BeeperReactions(deps);
    this.direct = new RcsReactions(deps);
    this.stopListening = deps.hub.onChange((docs) => {
      if (docs.some((doc) => doc.collection === "inbox")) this.wake();
    });
  }

  /** Lets every held request answer now, with whatever there is. */
  close(): void {
    this.stopListening();
    this.media.close();
    this.reactions.close();
    this.direct.close();
    this.typing.clear();
    this.closed = true;
    for (const request of this.history.values()) request.finish(503, { error: "Restarting." });
    this.wake();
  }

  private wake(): void {
    for (const resume of [...this.waiting]) resume();
  }

  /** Handles /api/phone/*; resolves false for any other path. */
  async handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!url.pathname.startsWith("/api/phone/")) return false;
    const route = url.pathname.slice("/api/phone/".length);
    if (route === "update" || route.startsWith("update/")) {
      const device = !req.headers.origin && req.headers.authorization?.startsWith("Bearer ") ? this.deviceOf(req) : null;
      await this.updates.handle(req, res, route, this.deps.auth, device?.id ?? null);
      return true;
    }

    if (route === "beeper/react" || route === "rcs/react") {
      if (!method(req, res, "POST")) return true;
      if (!this.deps.auth.hasSession(req) || !this.deps.auth.isWebOrigin(req)) {
        json(res, 401, { error: "Signed-in browser required." });
        return true;
      }
      const data = await readJson(req, res, 2048);
      if (data !== undefined) json(res, 200, route === "rcs/react" ? await this.direct.send(data, () => this.wake()) : await this.reactions.send(data));
      return true;
    }
    if (route === "beeper/android") {
      if (!method(req, res, "POST")) return true;
      const device = this.deviceOf(req);
      if (!device || req.headers.origin) {
        json(res, 401, { error: "Not paired." });
        return true;
      }
      const data = await readJson(req, res, 512 * 1024);
      if (data !== undefined) json(res, 200, await this.beeper.android(device.id.slice(DEVICE_PREFIX.length), data));
      return true;
    }
    if (route === "beeper/status") {
      if (!method(req, res, "GET")) return true;
      if (!this.deps.auth.hasSession(req)) json(res, 401, { error: "Signed out." });
      else json(res, 200, { ...this.beeper.status(), ...(this.reactions.ready ? { reactions: true } : {}) });
      return true;
    }
    if (route === "beeper" || route === "beeper/register") {
      if (!method(req, res, "POST")) return true;
      const key = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
      const register = route === "beeper/register";
      if (req.headers.origin || !(register ? this.deps.auth.tokenMatches(key) : this.beeper.authorized(key))) {
        json(res, 401, { error: "Not authorized." });
        return true;
      }
      const data = await readJson(req, res, 512 * 1024);
      if (data === undefined) return true;
      const op = (data as { op?: unknown } | null)?.op;
      if (!register && !this.beeper.authorized(key)) {
        json(res, 401, { error: "Not authorized." });
      } else if (register) {
        this.reactions.close();
        const ok = this.beeper.register((data as { digest?: unknown } | null)?.digest);
        json(res, ok ? 200 : 400, { ok });
      } else if (op === "listen") {
        const controller = new AbortController();
        res.once("close", () => controller.abort());
        const result = await this.reactions.listen(controller.signal);
        if (!res.destroyed) json(res, 200, result);
      } else if (op === "result") json(res, 200, this.reactions.result(data));
      else json(res, 200, await this.beeper.handle(data));
      return true;
    }
    if (route === "media") {
      if (method(req, res, "POST")) await this.requestMedia(req, res);
      return true;
    }
    if (route === "history") {
      if (method(req, res, "POST")) await this.requestHistory(req, res);
      return true;
    }
    if (route === "typing" && req.method === "GET") {
      if (!this.deps.auth.hasSession(req)) json(res, 401, { error: "Signed out." });
      else {
        const device = url.searchParams.get("deviceId") ?? "";
        const state = this.typing.get(device);
        const remaining = state && state.routes.has(url.searchParams.get("rcs") ?? "") ? state.until - Date.now() : 0;
        res.setHeader("Cache-Control", "no-store");
        json(res, 200, { remaining: Math.max(0, remaining) });
      }
      return true;
    }
    if (route === "contacts" && req.method === "GET") {
      if (!this.deps.auth.hasSession(req)) json(res, 401, { error: "Signed out." });
      else {
        const rows = this.deps.db.prepare("SELECT device, contacts FROM phone_contacts ORDER BY updated DESC").all();
        const books = rows.map(row => JSON.parse(String(row.contacts)) as z.infer<typeof ContactsSchema>);
        json(res, 200, { synced: books.length > 0, allowed: books.some(book => book.allowed), contacts: books.flatMap((book, index) =>
          book.contacts.map(contact => contact.rcs ? { ...contact, deviceId: rows[index]!.device } : contact)) });
      }
      return true;
    }
    if (route === "pictures" || route.startsWith("pictures/")) {
      await this.picture(req, res, route);
      return true;
    }
    if (route === "pair") {
      if (!method(req, res, "POST")) return true;
      await this.pair(req, res);
      return true;
    }
    if (!route.startsWith("media/") && route !== "history/result" && route !== "contacts" && route !== "typing" && route !== "rcs/result" && route !== "events" && route !== "commands" && route !== "commands/ack") {
      json(res, 404, { error: "Not found." });
      return true;
    }

    const device = this.deviceOf(req);
    if (!device) {
      json(res, 401, { error: "This phone is not paired." });
      return true;
    }
    const deviceId = device.id.slice(DEVICE_PREFIX.length);

    if (route.startsWith("media/")) {
      if (method(req, res, "POST")) await this.media.receive(route.slice(6), deviceId, req, res);
      return true;
    }
    if (route === "commands") {
      if (!method(req, res, "GET")) return true;
      const claimed = url.searchParams.get("deviceId");
      if (claimed !== deviceId) {
        json(res, claimed === null ? 400 : 403, {
          error: claimed === null ? "deviceId is missing." : "That token belongs to another device.",
        });
        return true;
      }
      await this.commands(req, res, deviceId, url.searchParams.get("wait"), url.searchParams.get("history") === "1", url.searchParams.get("media") === "1", url.searchParams.get("reactions") === "1");
      return true;
    }

    if (!method(req, res, "POST")) return true;
    const body = await readJson(req, res, route === "contacts" ? 8 * 1024 * 1024 : MAX_BODY_BYTES);
    if (body === undefined) return true;
    const claimed = body !== null && typeof body === "object" ? (body as { deviceId?: unknown }).deviceId : undefined;
    if (claimed !== deviceId) {
      json(res, claimed === undefined ? 400 : 403, {
        error: claimed === undefined ? "deviceId is missing." : "That token belongs to another device.",
      });
      return true;
    }
    if (route === "history/result") {
      this.receiveHistory(res, body, device, deviceId);
    } else if (route === "rcs/result") {
      const ok = this.direct.settle(deviceId, body);
      json(res, ok ? 200 : 400, { ok });
    } else if (route === "typing") {
      const update = z.object({ routes: z.array(z.string().uuid()).max(100) }).safeParse(body);
      const row = this.deps.db.prepare("SELECT contacts FROM phone_contacts WHERE device=?").get(deviceId);
      const book = row && JSON.parse(String(row.contacts)) as z.infer<typeof ContactsSchema>;
      const allowed = new Set(book?.contacts.map(contact => contact.rcs));
      if (!update.success || !book?.allowed || update.data.routes.some(id => !allowed.has(id))) {
        json(res, 400, { error: "Invalid typing update." });
        return true;
      }
      const routes = new Set(update.data.routes);
      if (routes.size) {
        const snapshot = { routes, until: Date.now() + 8_000 };
        this.typing.set(deviceId, snapshot);
        setTimeout(() => {
          if (this.typing.get(deviceId) === snapshot) this.typing.delete(deviceId);
        }, 8_000).unref();
      } else this.typing.delete(deviceId);
      json(res, 200, { ok: true });
    } else if (route === "contacts") {
      const parsed = ContactsSchema.safeParse(body);
      if (!parsed.success || (!parsed.data.allowed && parsed.data.contacts.length > 0)) {
        json(res, 400, { error: "Invalid contacts." });
        return true;
      }
      this.typing.delete(deviceId);
      this.deps.db.prepare("INSERT OR REPLACE INTO phone_contacts VALUES (?, ?, ?)").run(deviceId, JSON.stringify(parsed.data), Date.now());
      json(res, 200, { count: parsed.data.contacts.length });
    } else if (route === "events") this.events(res, body, device, deviceId);
    else this.ack(res, body);
    return true;
  }

  private async requestMedia(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.deps.auth.hasSession(req) || !this.deps.auth.sameOrigin(req)) return json(res, 401, { error: "Signed out." });
    const body = await readJson(req, res, 2048);
    if (body === undefined) return;
    const parsed = z.object({ id: z.string().min(1).max(128), offset: z.number().int().min(0).max(7999) }).safeParse(body);
    if (!parsed.success) return json(res, 400, { error: "Invalid attachment." });
    const item = this.deps.inbox.byId(parsed.data.id);
    const book = item?.deviceId && this.deps.db.prepare("SELECT contacts FROM phone_contacts WHERE device=?").get(item.deviceId);
    if (!item || !book || !(JSON.parse(String(book.contacts)) as z.infer<typeof ContactsSchema>)
        .contacts.some(contact => contact.number === item.thread)) return json(res, 404, { error: "Attachment unavailable." });
    if (this.media.request(res, item, parsed.data.offset)) this.wake();
  }

  private async requestHistory(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.deps.auth.hasSession(req) || !this.deps.auth.sameOrigin(req)) return json(res, 401, { error: "Signed out." });
    const body = await readJson(req, res);
    if (body === undefined) return;
    const parsed = HistoryQuery.safeParse(body);
    if (!parsed.success) return json(res, 400, { error: "Expected a phone number." });
    const { number, beforeKey, before = Date.now() + 1 } = parsed.data;
    const books = this.deps.db.prepare("SELECT device, contacts FROM phone_contacts ORDER BY updated DESC").all();
    // Use the same linked phone as the composer, even if a tablet synced more recently.
    const candidates = books.flatMap(row => {
      const book = JSON.parse(String(row.contacts)) as z.infer<typeof ContactsSchema>;
      const matches = book.contacts.filter(contact => contact.number === number);
      return matches.length ? [{ device: row.device, linked: matches.some(contact => contact.rcs) }] : [];
    });
    const phone = candidates.find(candidate => candidate.linked) ?? candidates[0];
    if (!phone) return json(res, 404, { error: "This number is not in your phone contacts." });
    if (this.history.size >= 20) return json(res, 429, { error: "Too many history requests." });
    const id = randomUUID();
    const release = () => {
      clearTimeout(timer);
      this.history.delete(id);
    };
    const finish = (status: number, data: unknown) => {
      release();
      json(res, status, data);
    };
    const timer = setTimeout(() => finish(504, { error: "Phone unavailable." }), 25_000);
    res.once("close", release);
    this.history.set(id, { id, number, before, beforeKey, deviceId: String(phone.device), taken: false, finish });
    this.wake();
  }

  private receiveHistory(res: ServerResponse, body: unknown, device: Identity, deviceId: string): void {
    const parsed = HistoryResult.safeParse(body);
    if (!parsed.success) return json(res, 400, { error: "Invalid history page." });
    const { id, events, failed, more } = parsed.data;
    const request = this.history.get(id);
    if (!request?.taken || request.deviceId !== deviceId) return json(res, 404, { error: "Request expired." });
    if (failed) {
      request.finish(502, { error: "Could not read phone history." });
      return json(res, 200, { ok: true });
    }
    if (events.some(event => event.kind !== "text" || !event.history || event.removed || event.thread !== request.number ||
        !/^(?:(?:sms|mms):[0-9]{1,19}|gm:[0-9]{1,32}:[0-9]{1,32})$/.test(event.key) || event.at > request.before ||
        (event.at === request.before && !earlierKey(event.key, request.beforeKey)))) {
      return json(res, 400, { error: "Wrong conversation or date." });
    }
    const origin: Origin = { author: null, agent: null, host: device.name, via: "phone", identityId: device.id };
    const { cursor } = parsed.data;
    if (cursor && (events.length || !more || cursor.at > request.before ||
        (cursor.at === request.before && !earlierKey(cursor.key, request.beforeKey)))) {
      return json(res, 400, { error: "Invalid history cursor." });
    }
    const last = cursor ?? events.at(-1);
    const outcome = eventChanges(this.deps.inbox.all(), deviceId, events.reverse(), Date.now(), origin);
    const applied = this.deps.hub.apply(toOps(outcome.changes));
    request.finish(applied.nacked.length ? 500 : 200, {
      count: events.length, added: applied.changed.length,
      oldest: cursor?.at ?? (events.length && more !== false ? Math.min(...events.map(event => event.at)) : null),
      ...(more && last ? { beforeKey: last.key } : {}),
    });
    json(res, 200, { ok: true });
  }

  // Pictures never go through the shareable note attachment routes.
  private async picture(req: IncomingMessage, res: ServerResponse, route: string): Promise<void> {
    if (!this.deps.auth.hasSession(req) || !this.deps.auth.sameOrigin(req)) {
      json(res, 401, { error: "Signed out." });
      return;
    }
    if (route !== "pictures") {
      if (!method(req, res, "GET")) return;
      const jpeg = this.jpeg(route.slice("pictures/".length));
      if (!jpeg) return json(res, 404, { error: "Picture missing." });
      res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "private, no-store", "x-content-type-options": "nosniff" }).end(jpeg);
      return;
    }
    if (!method(req, res, "POST")) return;
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size <= 280_000) chunks.push(chunk);
    }
    if (size > 280_000) return json(res, 413, { error: "Picture too large." });
    const jpeg = Buffer.concat(chunks);
    if (req.headers["content-type"] !== "image/jpeg" || jpeg[0] !== 255 || jpeg[1] !== 216 || jpeg[2] !== 255 ||
        jpeg.at(-2) !== 255 || jpeg.at(-1) !== 217) return json(res, 400, { error: "Expected a JPEG." });
    const id = randomUUID();
    this.deps.db.prepare("INSERT INTO text_images VALUES (?, ?)").run(id, jpeg);
    json(res, 201, { id });
  }

  private jpeg(id: string): Buffer | null {
    const bytes = this.deps.db.prepare("SELECT jpeg FROM text_images WHERE id = ?").get(id)?.jpeg;
    return bytes instanceof Uint8Array ? Buffer.from(bytes) : null;
  }

  /** The identity a request's token belongs to, when that is a paired device. */
  private deviceOf(req: IncomingMessage): Identity | null {
    const identity = this.deps.identities.byToken(presentedToken(req));
    return identity && identity.kind === "device" && identity.id.startsWith(DEVICE_PREFIX) ? identity : null;
  }

  /**
   * Pairing: the phone app shows the josh-os web page, already signed in;
   * that page asks here for a token and hands it to the app. Asking again
   * for the same device gives the same token, so pairing twice is harmless.
   */
  private async pair(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.deps.auth.sameOrigin(req) || !this.deps.auth.hasSession(req)) {
      json(res, 401, { error: "Signed out." });
      return;
    }
    const body = await readJson(req, res);
    if (body === undefined) return;
    const parsed = PairSchema.safeParse(body);
    if (!parsed.success) {
      json(res, 400, { error: describe(parsed.error) });
      return;
    }
    const id = `${DEVICE_PREFIX}${parsed.data.deviceId}`;
    const known = this.deps.identities.byId(id);
    const saved =
      known && known.kind === "device"
        ? known.name === parsed.data.name
          ? known
          : this.deps.identities.upsert({ ...known, name: parsed.data.name })
        : this.deps.identities.upsert({
            id,
            name: parsed.data.name,
            kind: "device",
            sigil: null,
            color: null,
            token: null,
            self: false,
            createdAt: Date.now(),
          });
    json(res, 200, { deviceId: parsed.data.deviceId, token: saved.token });
  }

  private events(res: ServerResponse, body: unknown, device: Identity, deviceId: string): void {
    const parsed = PhoneEventsSchema.safeParse(body);
    if (!parsed.success) {
      json(res, 400, { error: describe(parsed.error) });
      return;
    }
    const now = Date.now();
    const origin: Origin = { author: null, agent: null, host: device.name, via: "phone", identityId: device.id };
    const outcome = eventChanges(this.deps.inbox.all(), deviceId, parsed.data.events, now, origin);
    const applied = this.deps.hub.apply(toOps(outcome.changes));
    if (applied.nacked.length > 0) console.error("phone events refused:", applied.nacked[0]!.reason);
    this.deps.commands.settleDismiss(outcome.removed, now);
    json(res, 200, { accepted: outcome.accepted, rejected: outcome.rejected });
  }

  private async commands(req: IncomingMessage, res: ServerResponse, deviceId: string, wait: string | null, readsHistory: boolean, readsMedia: boolean, reactions: boolean): Promise<void> {
    const asked = wait === null ? DEFAULT_WAIT_SECONDS : Number(wait);
    const seconds = Number.isFinite(asked) ? Math.min(MAX_WAIT_SECONDS, Math.max(0, asked)) : DEFAULT_WAIT_SECONDS;
    const deadline = Date.now() + seconds * 1000;
    let gone = false;
    res.on("close", () => {
      gone = true;
      this.wake();
    });

    for (;;) {
      if (gone) return;
      const now = Date.now();
      // Only hand work over when there is some, so a quiet wait writes nothing.
      const commands = this.deps.commands.pending(this.deps.inbox.all(), deviceId, now)
        ? this.deps.commands.take(this.deps.inbox.all(), deviceId, now)
        : [];
      const page = readsHistory ? [...this.history.values()].find(job => job.deviceId === deviceId && !job.taken) : undefined;
      const media = readsMedia ? this.media.take(deviceId) : undefined;
      const reaction = reactions ? this.direct.take(deviceId) : undefined;
      if (commands.length > 0 || page || media || reaction || now >= deadline || this.closed) {
        if (page) page.taken = true;
        json(res, 200, {
          ...(reaction ? { reaction } : {}),
          ...(media ? { media } : {}),
          ...(page ? { history: { id: page.id, number: page.number, before: page.before, beforeKey: page.beforeKey } } : {}),
          commands: commands.map(command => command.image
          ? { ...command, jpeg: this.jpeg(command.image)?.toString("base64") ?? null }
          : command) });
        return;
      }
      await new Promise<void>((resolve) => {
        const resume = (): void => {
          clearTimeout(timer);
          this.waiting.delete(resume);
          resolve();
        };
        const timer = setTimeout(resume, deadline - now);
        this.waiting.add(resume);
      });
    }
  }

  private ack(res: ServerResponse, body: unknown): void {
    const parsed = AckSchema.safeParse(body);
    if (!parsed.success) {
      json(res, 400, { error: describe(parsed.error) });
      return;
    }
    const outcome = this.deps.commands.ack(this.deps.inbox.all(), parsed.data.results, Date.now(), parsed.data.deviceId);
    const applied = this.deps.hub.apply(toOps(outcome.changes));
    if (applied.nacked.length > 0) console.error("phone ack refused:", applied.nacked[0]!.reason);
    json(res, 200, { ok: true, unknown: outcome.unknown });
  }
}

function method(req: IncomingMessage, res: ServerResponse, wanted: "GET" | "POST"): boolean {
  if (req.method === wanted) return true;
  res.writeHead(405, { allow: wanted, "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify({ error: `Use ${wanted}.` }));
  return false;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function describe(error: z.ZodError): string {
  const issue = error.issues[0];
  return `${issue?.path.join(".") || "body"}: ${issue?.message ?? "invalid"}`;
}

/** Reads a JSON body. On a bad or oversized one it answers the request itself and gives undefined. */
async function readJson(req: IncomingMessage, res: ServerResponse, limit = MAX_BODY_BYTES): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  // An oversized body is read to its end but not kept, so the answer can still be delivered.
  await new Promise<void>((resolve) => {
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
    });
    req.on("end", resolve);
    req.on("error", () => resolve());
    req.on("close", resolve);
  });
  if (size > limit) {
    json(res, 413, { error: "Too large. Send fewer events at a time." });
    return undefined;
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    json(res, 400, { error: "The body is not JSON." });
    return undefined;
  }
}
