import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  byInboxOrder,
  isOpenInbox,
  needsTriage,
  newId,
  threadKeyOf,
  threadMessages,
  type Change,
  type Inbox,
  type Origin,
} from "@josh-os/core";
import type { Identity } from "./identities";
import type { InboxReader } from "./inboxReader";

// The inbox tools: how an AI sits in front of everything the phone
// catches. It reads what arrived, says how much each thing matters, may
// propose a reply, and can put things of its own in front of the user.
//
// What it can never do is send. No tool here sets `reply` or `replyState`:
// those are written only by a signed-in device, when the user approves.

const TEXT_CHARS = 600;
const THREAD_LINES = 20;

export interface InboxToolContext {
  inbox: InboxReader;
  identity: Identity | null;
  /** Saves writes and tells every open device; throws when a write is refused. */
  commit(changes: Change[]): void;
  stamp(via: string | undefined): Origin;
}

const text = (value: unknown): { content: Array<{ type: "text"; text: string }> } => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
});
const toolError = (message: string): { content: Array<{ type: "text"; text: string }>; isError: true } => ({
  content: [{ type: "text", text: message }],
  isError: true,
});

const iso = (at: number | null): string | null => (at === null ? null : new Date(at).toISOString());
const clip = (value: string, max: number): string => (value.length > max ? `${value.slice(0, max)}…` : value);

/** An item as a list shows it: enough to judge it, without the long tail. */
function brief(item: Inbox): Record<string, unknown> {
  return {
    id: item.id,
    kind: item.kind,
    direction: item.direction,
    app: item.app,
    appName: item.appName,
    sender: item.sender,
    thread: item.thread,
    title: item.title,
    text: clip(item.text, TEXT_CHARS),
    at: iso(item.at),
    canReply: item.canReply,
    level: item.level,
    summary: item.summary,
    draft: item.draft,
    replyState: item.replyState,
    done: !isOpenInbox(item),
  };
}

const URGENT_RULE =
  'Keep "urgent" for what truly cannot wait: it is the only level that makes the phone buzz. ' +
  'Most things are "normal" (worth seeing when the user next looks) or "low" (noise).';
const RULES_NOTE =
  'Before triaging, read the user\'s note titled "Phone rules" (search_notes, then read_note) and follow it.';

export function registerInboxTools(server: McpServer, ctx: InboxToolContext): void {
  const { inbox, identity, commit, stamp } = ctx;

  server.registerTool(
    "list_inbox",
    {
      description:
        "List the user's inbox: notifications and texts their phone caught, and things AIs put in front of them. " +
        "Open items by default, most pressing first. Set untriaged true for only the items no AI has looked at " +
        `yet (level null) — those are yours to triage with triage_inbox_item. ${RULES_NOTE}`,
      inputSchema: {
        state: z.enum(["open", "done", "all"]).default("open"),
        kind: z.enum(["notification", "text", "ai"]).optional(),
        untriaged: z.boolean().default(false),
        limit: z.number().int().min(1).max(200).default(50),
      },
    },
    ({ state, kind, untriaged, limit }) => {
      const matching = inbox.all().filter(
        (item) =>
          (state === "all" || isOpenInbox(item) === (state === "open")) &&
          (kind === undefined || item.kind === kind) &&
          (!untriaged || needsTriage(item)),
      );
      const ordered = state === "open" ? byInboxOrder(matching) : [...matching].sort((a, b) => b.at - a.at);
      return text({ total: matching.length, items: ordered.slice(0, limit).map(brief) });
    },
  );

  server.registerTool(
    "read_inbox_item",
    {
      description:
        "Read one inbox item in full, with the recent messages of its conversation (oldest first) so a reply " +
        "can be judged in context.",
      inputSchema: { id: z.string() },
    },
    ({ id }) => {
      const item = inbox.byId(id);
      if (!item) return toolError(`no inbox item with id ${id}`);
      const key = threadKeyOf(item);
      const lines = key === null ? [] : threadMessages(inbox.all(), key).slice(-THREAD_LINES);
      return text({
        ...brief(item),
        text: item.text,
        reply: item.reply,
        replyError: item.replyError,
        alertedAt: iso(item.alertedAt),
        doneAt: iso(item.doneAt),
        conversation: lines.map((line) => ({
          from: line.direction === "in" ? (line.sender ?? "them") : "user",
          text: line.text,
          at: line.at === Number.MAX_SAFE_INTEGER ? null : iso(line.at),
          ...(line.pending ? { state: "waiting to send" } : line.failed ? { state: "failed to send" } : {}),
        })),
      });
    },
  );

  server.registerTool(
    "triage_inbox_item",
    {
      description:
        "Say how much an inbox item matters and what it is, in one line, and optionally propose a reply. " +
        `${URGENT_RULE} The draft is only a proposal: nothing is sent until the user approves it on their own ` +
        `device. Only draft when the item can be replied to (canReply, or a text). ${RULES_NOTE}`,
      inputSchema: {
        id: z.string(),
        level: z.enum(["urgent", "normal", "low"]),
        summary: z.string().max(300),
        draft: z.string().max(4000).optional(),
      },
    },
    ({ id, level, summary, draft }) => {
      const item = inbox.byId(id);
      if (!item) return toolError(`no inbox item with id ${id}`);
      const set: Record<string, unknown> = { level, summary: summary.trim() || null };
      // A draft only makes sense where a reply can go, and never over one the user already approved.
      const canDraft = (item.canReply || item.kind === "text") && item.replyState === null;
      const drafted = draft !== undefined && draft.trim() !== "" && canDraft;
      if (drafted) {
        set.draft = draft;
        set.draftBy = identity?.id ?? null;
      }
      commit([{ collection: "inbox", id, set }]);
      return text({ id, level, drafted, done: !isOpenInbox(item) });
    },
  );

  server.registerTool(
    "finish_inbox_item",
    {
      description:
        "Mark an inbox item as dealt with, taking it out of the user's inbox (and dismissing its notification " +
        "on the phone). Use for noise the user's Phone rules say to clear, or for something you have handled.",
      inputSchema: { id: z.string() },
    },
    ({ id }) => {
      const item = inbox.byId(id);
      if (!item) return toolError(`no inbox item with id ${id}`);
      if (isOpenInbox(item)) commit([{ collection: "inbox", id, set: { doneAt: Date.now() } }]);
      return text({ id, done: true });
    },
  );

  server.registerTool(
    "push_to_inbox",
    {
      description:
        "Put something in front of the user: a finding, a question, a thing that needs their decision. It " +
        `appears in their inbox on every device. ${URGENT_RULE} process names the process doing it.`,
      inputSchema: {
        title: z.string().min(1).max(300),
        text: z.string().max(8000).default(""),
        level: z.enum(["urgent", "normal", "low"]).default("normal"),
        process: z.string().optional(),
      },
    },
    ({ title, text: body, level, process }) => {
      const at = Date.now();
      const id = newId();
      commit([
        {
          collection: "inbox",
          id,
          set: { kind: "ai", direction: "in", title, text: body, level, at, createdAt: at, origin: stamp(process) },
        },
      ]);
      return text({ id, level });
    },
  );

  server.registerTool(
    "draft_text",
    {
      description:
        "Draft a text message for the user to send: to a phone number (to), or into an existing conversation " +
        "(thread, as shown on an inbox item). It waits in their inbox as a draft; it is sent only if they approve " +
        "it on their own device. You cannot send texts yourself. To answer a text that is already in the inbox, " +
        "use triage_inbox_item with a draft instead.",
      inputSchema: {
        to: z.string().min(1).max(100).optional(),
        thread: z.string().min(1).max(300).optional(),
        text: z.string().min(1).max(4000),
        process: z.string().optional(),
      },
    },
    ({ to, thread, text: body, process }) => {
      const target = (thread ?? to ?? "").trim();
      if (target === "") return toolError("give a number (to) or a conversation (thread)");
      const key = threadKeyOf({ app: "sms", thread: target });
      const known = inbox
        .all()
        .filter((item) => item.kind === "text" && threadKeyOf(item) === key)
        .sort((a, b) => b.at - a.at);
      const at = Date.now();
      // One waiting draft per conversation: a second one replaces the first.
      const waiting = known.find(
        (item) => item.direction === "out" && isOpenInbox(item) && item.replyState === null && item.text === "",
      );
      if (waiting) {
        commit([{ collection: "inbox", id: waiting.id, set: { draft: body, draftBy: identity?.id ?? null, at } }]);
        return text({ id: waiting.id, thread: target, replaced: true });
      }
      const id = newId();
      commit([
        {
          collection: "inbox",
          id,
          set: {
            kind: "text",
            direction: "out",
            app: "sms",
            appName: known[0]?.appName ?? null,
            sender: known.find((item) => item.sender)?.sender ?? null,
            thread: target,
            // The phone that holds this conversation sends it; a new number goes to whichever phone asks.
            deviceId: known[0]?.deviceId ?? null,
            canReply: true,
            level: "normal",
            draft: body,
            draftBy: identity?.id ?? null,
            at,
            createdAt: at,
            origin: stamp(process),
          },
        },
      ]);
      return text({ id, thread: target, replaced: false });
    },
  );
}
