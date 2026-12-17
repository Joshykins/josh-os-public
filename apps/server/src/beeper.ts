import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { toOps, webMessages, WebMessageSchema } from "@josh-os/core";
import type { PhoneDeps } from "./phone";
import { same } from "./auth";

const { numberKey, prepare, reconcile, contactsByHash, digest } = webMessages;
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const chat = z.string().regex(/^\d{1,24}$/);
const Health = z.enum(["pairing", "approval", "offline", "checking", "synced", "partial"]);
const Request = z.discriminatedUnion("op", [
  z.object({ op: z.literal("status"), state: Health }).strict(),
  z.object({ op: z.literal("plan") }).strict(),
  z.object({ op: z.literal("prepare"), plan: z.string().uuid(), contact: hash, chat }).strict(),
  z.object({
    op: z.literal("apply"), ticket: z.string().uuid(),
    rows: z.array(WebMessageSchema.omit({ chat: true, source: true, rcs: true, pixelId: true })
      .extend({ index: z.number().int().nonnegative() }).strict()).max(2000),
    complete: z.boolean(), latest: z.boolean(), covered: z.number().int().min(1).max(2000).optional(),
  }).strict(),
]);

type Book = { allowed: boolean; contacts: { name: string; number: string }[] };
type Page = NonNullable<Awaited<ReturnType<typeof prepare>>>;
type Ticket = { page: Page; chat: string; number: string; expires: number; verified: boolean };

/** Separate, revocable capability. Cannot send, read the inbox, retrieve media
 * or act as a phone. No Beeper credential, contact name or message body crosses
 * this interface. Browser-originated requests are refused by the router. */
export class Beeper {
  private last?: { state: z.infer<typeof Health>; at: number };
  private tickets = new Map<string, Ticket>();
  private plan?: { id: string; targets: Map<string, string>; numbers: Set<string>; expires: number; items: string };
  private readers = new Map<string, Beeper>();
  constructor(private deps: PhoneDeps, private device?: string) {
    deps.db.exec("CREATE TABLE IF NOT EXISTS beeper_sync (id INTEGER PRIMARY KEY, digest TEXT NOT NULL)");
  }
  register(value: unknown) {
    this.last = undefined;
    this.tickets.clear();
    this.plan = undefined;
    if (value === null) this.deps.db.exec("DELETE FROM beeper_sync");
    else if (hash.safeParse(value).success) this.deps.db.prepare("INSERT OR REPLACE INTO beeper_sync VALUES (1, ?)").run(String(value));
    else return false;
    return true;
  }
  async android(device: string, data: unknown) {
    let reader = this.readers.get(device);
    if (!reader) this.readers.set(device, reader = new Beeper(this.deps, device));
    return reader.handle(data);
  }
  private fresh() {
    return this.last && Date.now() - this.last.at < 300000 && this.last.state === "synced";
  }
  status() {
    if ([...this.readers.values()].some(reader => reader.fresh())) {
      return { state: "pixel", desktop: !!this.fresh() };
    }
    if (!this.deps.db.prepare("SELECT 1 FROM beeper_sync WHERE id=1").get()) return { state: "absent" };
    if (!this.last || Date.now() - this.last.at > 180000) return { state: "offline" };
    return this.last;
  }
  authorized(key: string | undefined) {
    if (!key || !/^[a-f0-9]{64}$/.test(key)) return false;
    const row = this.deps.db.prepare("SELECT digest FROM beeper_sync WHERE id=1").get();
    return !!row && same(String(row.digest), createHash("sha256").update(key).digest("hex"));
  }
  private books() {
    return this.deps.db.prepare("SELECT device,contacts,updated FROM phone_contacts ORDER BY device").all().filter(b => !this.device || b.device === this.device);
  }
  private items() {
    const all = this.deps.inbox.all();
    return this.device ? all.filter(i => i.deviceId === this.device) : all;
  }
  async handle(body: unknown) {
    const parsed = Request.safeParse(body);
    if (!parsed.success) return { state: "invalid" };
    const request = parsed.data;
    const now = Date.now();
    if (request.op === "status") {
      this.last = { state: request.state, at: now };
      return { state: "ready" };
    }
    for (const [id, ticket] of this.tickets) if (ticket.expires <= now) this.tickets.delete(id);
    const books = this.books();
    const version = JSON.stringify(books.map(b => [b.device, b.updated]));
    if (request.op === "plan") {
      const id = randomUUID();
      const contacts = books.flatMap(row => {
        const book = JSON.parse(String(row.contacts)) as Book;
        return book.allowed ? book.contacts : [];
      });
      const active = new Set(this.items().flatMap(i => i.kind === "text" && i.app === "sms" && i.thread && i.deviceId ? [numberKey(i.thread)] : []));
      const targets = new Map([...(await contactsByHash(contacts, id))].filter(([, n]) => active.has(n)));
      const numbers = new Set<string>();
      for (const n of new Set(contacts.map(c => numberKey(c.number)))) {
        if (!active.has(n)) continue;
        const key = await digest(id + "tel:" + n);
        targets.set(key, n);
        numbers.add(key);
      }
      if (this.device) {
        const rooms = new Map<string, string | null>();
        for (const item of this.items()) {
          if (!item.thread || item.kind !== "text") continue;
          const number = numberKey(item.thread);
          for (const web of [item.webMessage, item.webReply]) {
            if (!web?.room || web.source !== "beeper" || !active.has(number)) continue;
            rooms.set(web.room, rooms.has(web.room) && rooms.get(web.room) !== number ? null : number);
          }
        }
        for (const [room, n] of rooms) {
          if (!n || !numbers.has(await digest(id + "tel:" + n))) continue;
          targets.set(await digest(id + "room:" + room), n);
        }
      }
      this.tickets.clear();
      this.plan = { id, targets, numbers, expires: now + 300000, items: version };
      return { state: "plan", id, targets: [...targets.keys()] };
    }
    const plan = this.plan;
    if (!plan || plan.expires < now || plan.items !== version) return { state: "changed" };
    if (request.op === "prepare") {
      const number = plan.targets.get(request.contact);
      if (!number || request.plan !== plan.id) return { state: "contact" };
      const page = await prepare(this.items(), number, plan.id);
      if (!page || this.tickets.size >= 32) return { state: "unmatched" };
      const ticket = randomUUID();
      this.tickets.set(ticket, { page, number, verified: plan.numbers.has(request.contact), chat: request.chat, expires: now + 60000 });
      return { state: "prepared", ticket, keys: page.keys };
    }
    const ticket = this.tickets.get(request.ticket);
    this.tickets.delete(request.ticket);
    if (!ticket) return { state: "changed" };
    const versionBefore = this.deps.inbox.all();
    const items = this.items();
    const page = await prepare(items, ticket.number, plan.id);
    if (this.plan !== plan || !page || versionBefore !== this.deps.inbox.all() || page.keys.length !== ticket.page.keys.length ||
        page.rows.some((row, i) => page.keys[i] !== ticket.page.keys[i] ||
          row.item.id !== ticket.page.rows[i]!.item.id || row.field !== ticket.page.rows[i]!.field ||
          row.item.deviceId !== ticket.page.rows[i]!.item.deviceId ||
          JSON.stringify(row.item[row.field]) !== JSON.stringify(ticket.page.rows[i]!.item[row.field]))) return { state: "changed" };
    const result = reconcile(page, ticket.chat, { ...request, numberVerified: ticket.verified,
      pixelActive: !!this.readers.get(page.rows[0]?.item.deviceId ?? "")?.fresh(),
      rows: request.rows.map(row => this.device
        ? { ...row, source: "pixel", pixelId: row.id, room: ticket.chat, canReact: undefined, status: "", rcs: false }
        : { ...row, source: "beeper", canReact: ticket.verified && row.canReact || undefined, rcs: false }) }, now);
    if (!result) return { state: "unmatched" };
    if (result.changes.length && this.deps.hub.apply(toOps(result.changes)).nacked.length) return { state: "failed" };
    return { state: "ready", matched: result.matched, updated: result.changes.length };
  }
}
