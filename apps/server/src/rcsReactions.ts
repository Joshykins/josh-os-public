import { z } from "zod";
import { singleEmoji } from "@josh-os/core";
import type { PhoneDeps } from "./phone";

const emoji = z.string().max(64).refine(singleEmoji).nullable();
const id = z.string().regex(/^\d{1,32}$/);
const selection = z.object({
  command: z.string().uuid(), item: z.string().min(1).max(200), reply: z.boolean(),
  chat: id, id, expected: emoji, emoji,
}).strict();
const result = z.object({
  command: z.string().uuid(), state: z.enum(["queued", "changed", "unsupported", "failed", "unknown"]),
});
type Selection = z.infer<typeof selection>;

/** One live reaction at a time, with no redelivery and no SMS conversion. */
export class RcsReactions {
  private pending?: {
    action: Selection; device: string; rcs: string; expires: number; taken: boolean;
    finish(state: string): void;
  };
  private recent = new Map<string, number>();
  constructor(private deps: PhoneDeps) {}

  private target(action: Selection) {
    const item = this.deps.inbox.byId(action.item);
    if (!item?.deviceId || !item.thread || item.kind !== "text" || item.app !== "sms") return;
    const key = action.reply ? item.replyGoogleKey : item.phoneKey;
    const meta = action.reply ? item.directReply : item.directMessage;
    if (!meta?.canReact || (meta.mine ?? null) !== action.expected || key !== `gm:${action.chat}:${action.id}`) return;
    if (action.reply ? item.replyState !== "sent" || !item.replyRcs : item.transport !== "RCS") return;
    const row = this.deps.db.prepare("SELECT contacts FROM phone_contacts WHERE device=?").get(item.deviceId);
    if (!row) return;
    const book = JSON.parse(String(row.contacts)) as { allowed: boolean; contacts: { number: string; rcs?: string }[] };
    const rcs = book.contacts.find(c => c.number === item.thread)?.rcs;
    if (book.allowed && rcs) return { number: item.thread, rcs, device: item.deviceId };
  }

  async send(body: unknown, wake: () => void) {
    const parsed = selection.safeParse(body);
    if (!parsed.success || parsed.data.emoji === parsed.data.expected) return { state: "invalid" };
    const action = parsed.data;
    const target = this.target(action);
    if (!target) return { state: "changed" };
    const now = Date.now();
    for (const [id, at] of this.recent) if (at < now - 300000) this.recent.delete(id);
    if (this.pending || this.recent.has(action.command)) return { state: "busy" };
    this.recent.set(action.command, now);
    return new Promise<{ state: string }>(resolve => {
      const timer = setTimeout(() => finish(this.pending?.taken ? "unknown" : "offline"), 20000);
      const finish = (state: string) => {
        clearTimeout(timer);
        this.pending = undefined;
        resolve({ state });
      };
      this.pending = { action, device: target.device, rcs: target.rcs, expires: now + 12000, taken: false, finish };
      wake();
    });
  }

  take(device: string) {
    const pending = this.pending;
    if (!pending || pending.taken || pending.device !== device) return;
    const { action, expires } = pending;
    const current = this.target(action);
    if (!current || current.device !== device || current.rcs !== pending.rcs || Date.now() >= expires) {
      pending.finish("changed");
      return;
    }
    pending.taken = true;
    return { command: action.command, number: current.number, rcs: current.rcs, chat: action.chat, id: action.id,
      expires, expected: action.expected ?? "", emoji: action.emoji ?? "" };
  }

  settle(device: string, body: unknown) {
    const parsed = result.safeParse(body);
    const pending = this.pending;
    if (!parsed.success || !pending?.taken || pending.device !== device || pending.action.command !== parsed.data.command) return false;
    pending.finish(parsed.data.state);
    return true;
  }
  close() { this.pending?.finish("unknown"); }
}
