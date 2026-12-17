import { z } from "zod";
import { singleEmoji, toOps, webMessages } from "@josh-os/core";
import type { PhoneDeps } from "./phone";

const emoji = z.string().max(64).refine(singleEmoji).nullable();
const target = z.string().regex(/^\d{1,24}$/);
const Action = z.object({
  command: z.string().uuid(), item: z.string().min(1).max(200), reply: z.boolean(),
  chat: target, id: target, expected: emoji, emoji,
}).strict();
type Action = z.infer<typeof Action>;
const Result = z.object({
  op: z.literal("result"), command: z.string().uuid(),
  state: z.enum(["confirmed", "queued", "changed", "unsupported", "failed", "unknown"]),
}).strict();
type Response = { state: string };
type Dispatch = Response & Omit<Action, "item" | "reply"> & { contact: string; key: string; expires: number };

/** A short live handoff, never a durable outbound queue. Only the signed-in
 * browser can originate an action. A worker can collect it exactly once. */
export class BeeperReactions {
  private listener?: (value: Dispatch | Response) => void;
  private pending?: { action: Action; finish(state: string): void };
  private recent = new Map<string, number>();
  constructor(private deps: PhoneDeps) {}

  get ready() { return !!this.listener; }

  close() {
    this.listener?.({ state: "idle" });
    this.pending?.finish("unknown");
  }

  listen(signal: AbortSignal) {
    return new Promise<Dispatch | Response>(resolve => {
      this.listener?.({ state: "idle" });
      const idle = () => finish({ state: "idle" });
      const timer = setTimeout(idle, 25000);
      const finish = (value: Dispatch | Response) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", idle);
        if (this.listener === finish) this.listener = undefined;
        resolve(value);
      };
      this.listener = finish;
      signal.addEventListener("abort", idle, { once: true });
      if (signal.aborted) idle();
    });
  }

  private current(action: Action) {
    const item = this.deps.inbox.byId(action.item);
    const field = action.reply ? "webReply" : "webMessage";
    const web = item?.[field];
    if (!item?.thread || !item.deviceId || item.kind !== "text" || item.app !== "sms" ||
        web?.source !== "beeper" || !web.canReact || web.chat !== action.chat ||
        web.id !== action.id || (web.mine ?? null) !== action.expected) return;
    const number = webMessages.numberKey(item.thread);
    const row = this.deps.db.prepare("SELECT contacts FROM phone_contacts WHERE device=?").get(item.deviceId);
    if (!row) return;
    const book = JSON.parse(String(row.contacts)) as { allowed: boolean; contacts: { number: string }[] };
    if (book.allowed && book.contacts.some(c => webMessages.numberKey(c.number) === number)) return { item, field, web, number };
  }

  async send(body: unknown): Promise<Response> {
    const parsed = Action.safeParse(body);
    if (!parsed.success || parsed.data.expected === parsed.data.emoji) return { state: "invalid" };
    const action = parsed.data;
    const current = this.current(action);
    if (!current) return { state: "changed" };
    const { command, chat, id, expected, emoji } = action;
    const all = this.deps.inbox.all();
    const page = await webMessages.prepare(all, current.number, command);
    const contact = await webMessages.digest(command + "tel:" + current.number);
    const index = page?.rows.findIndex(r => r.item.id === action.item && r.field === current.field);
    const key = page && index !== undefined && page.keys[index];
    if (!key || page?.keys.filter(k => k === key).length !== 1 || this.deps.inbox.all() !== all || !this.current(action)) return { state: "changed" };
    const now = Date.now();
    for (const [rid, at] of this.recent) if (now - at > 300000) this.recent.delete(rid);
    if (this.recent.has(command) || this.pending) return { state: "busy" };
    const worker = this.listener;
    if (!worker) return { state: "offline" };
    this.recent.set(command, now);
    return new Promise<Response>(resolve => {
      const timer = setTimeout(() => finish("unknown"), 20000);
      const finish = (state: string) => {
        clearTimeout(timer);
        this.pending = undefined;
        resolve({ state });
      };
      this.pending = { action, finish };
      worker({ state: "react", command, chat, id, expected, emoji, key, contact, expires: now + 12000 });
    });
  }

  result(body: unknown) {
    const parsed = Result.safeParse(body);
    if (!parsed.success || !this.pending || parsed.data.command !== this.pending.action.command) return { state: "invalid" };
    const { action, finish } = this.pending;
    const current = this.current(action);
    if (current && parsed.data.state === "confirmed") {
      const { mine: previous, ...web } = current.web;
      const next = action.emoji ? { ...web, mine: action.emoji } : web;
      this.deps.hub.apply(toOps([{ collection: "inbox", id: action.item, set: { [current.field]: next } }]));
    }
    finish(parsed.data.state);
    return { state: "ready" };
  }
}
