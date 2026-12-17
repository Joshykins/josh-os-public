// Your texts: the conversations, newest first, and one of them opened to
// read and write in. A message written here goes out the same way an
// approved reply does: the phone sends it and says when it has.
import { useEffect, useMemo, useRef, useState } from "react";
import { singleEmoji, hasPendingDraft, isOpenInbox, type Inbox, type TextThread, type ThreadMessage } from "@josh-os/core";
import { useDismiss } from "../notes/float";
import { showToast } from "../notes/actions";
import { useStore } from "../sync/react";
import { reward } from "../ui/feedback";
import { CheckIcon, ChevronIcon, DotsIcon, SparkIcon } from "../ui/icons";
import { chatPath, finish, linkedPath, pixelPath, pixelThreadPath, retryReply, sendText, textsPath, unconfirmed } from "./actions";
import { RecipientPicker, useAddressBook } from "./RecipientPicker";
import { conversations, MESSAGES } from "./history";
import { useConversationHistory } from "./useConversationHistory";
import { numberKey, rcsRoute, type RcsRoute } from "./contacts";
import { ConversationRow, phoneSummary } from "./ConversationRow";
import { MessageBubble } from "./MessageBubble";
import { MessageBody } from "./MessageBody";
import { useThreadScroll } from "./useThreadScroll";
import { useTyping } from "./useTyping";
import { useCompanion } from "./MessagesCompanion";
import { Reactions, ReactionButton } from "./Reactions";
import { Compose } from "./Compose";
import { bubbleClass, Sending } from "./InboxRow";
import { LinkedTexts } from "./gm/LinkedTexts";
import { usePoll, type Chat, type Status } from "./gm/api";
import { dayOf, RCS_SOURCE, SMS_SOURCE, timeOf, type InboxRoute } from "./model";
import { SourceBadge } from "./SourceBadge";

/** How many messages a conversation opens with; the rest are a tap away. */
const PAGE = 60;

type TextsProps = Pick<InboxRoute, "thread" | "source" | "chatId"> & {
  items: readonly Inbox[];
  now: number;
};

// A temporary outage needn't discard a draft. A disconnect or a different
// account must retire the entire previous chat view, including cached history.
function mergeStatus(previous: Status | undefined, next: Status): Status {
  if (next.state === "offline" || next.state === "error") {
    return { ...next, account: next.account ?? previous?.account };
  }
  return next;
}

export function Texts(props: TextsProps) {
  const { thread, source, chatId, now } = props;
  const status = usePoll<Status>(thread === null ? "status" : null, 5000, mergeStatus);
  if (thread !== null) return source === "pixel" ? <PixelTexts {...props} /> :
    <NumberConversation key={thread} {...props} thread={thread} />;

  const state = status.data?.state;
  if (!state && !status.error && source !== "pixel") {
    return <p className="empty ib-empty" role="status">Checking messages…</p>;
  }
  const linked = source === "gm" || chatId || (source !== "pixel" && state === "ready" && !status.error);
  if (linked) {
    const key = state === "unpaired" || state === "disabled" ? "setup" : `account:${status.data?.account ?? ""}`;
    return <LinkedTexts key={key} items={props.items} status={status} chatId={chatId} now={now} />;
  }
  return <PixelTexts {...props} hosted={status.error ? "error" : state} />;
}

// Inbox links and older bookmarks only have a phone number. Resolve it before
// mounting a composer, then keep that route stable for the life of the draft.
function NumberConversation(props: TextsProps & { thread: string }) {
  const { thread } = props;
  const [pixel, setPixel] = useState(false);
  const status = usePoll<Status>(pixel ? null : "status", 5000);
  const state = status.error ? "error" : status.data?.state;
  const chats = usePoll<{ chats: Chat[] }>(!pixel && state === "ready" ? "chats" : null, 8000);
  useEffect(() => {
    if (pixel) return;
    if (state === "disabled" || state === "unpaired") return setPixel(true);
    if (state !== "ready" || !chats.data || chats.error) return;
    const key = numberKey(thread);
    const matches = chats.data.chats.filter(c => !c.group && c.number && numberKey(c.number) === key);
    if (matches.length === 1) location.replace(chatPath(matches[0]!.id));
    else setPixel(true);
  }, [thread, pixel, state, chats.data, chats.error]);

  if (pixel) return <PixelTexts {...props} />;
  const unavailable = state === "offline" || state === "error" || chats.error;
  return (
    <p className="empty ib-empty" role="status">
      {unavailable ? "Google Messages unavailable. Retrying…" : "Checking Google Messages…"}{" "}
      <a className="ib-quiet" href={pixelThreadPath(thread)}>Open Pixel conversation</a>
    </p>
  );
}

function PixelTexts({ items, thread, now, hosted, source }: TextsProps & { hosted?: Status["state"] }) {
  const threadPath = source === "pixel" ? pixelThreadPath : textsPath;
  const book = useAddressBook();
  const names = useMemo(() => new Map(book?.contacts.map(c => [numberKey(c.number), c.name])), [book]);
  const threads = useMemo(() => conversations(items, book?.contacts ?? []), [items, book]);
  if (thread !== null) {
    const found = threads.find((entry) => entry.thread === thread) ?? null;
    return <Conversation key={thread} back={source === "pixel" ? pixelPath : textsPath()} route={rcsRoute(book, thread)} items={items} found={found} contact={names.get(numberKey(thread))} thread={thread} now={now} />;
  }
  return (
    <section className="glass ib-list rise" style={{ animationDelay: "60ms" }}>
      <header className="gm-bar">
        <h2>Pixel conversations</h2>
        {hosted && hosted !== "disabled" && (
          <a className="ib-quiet" href={linkedPath}>
            {hosted === "unpaired" ? "Enable hosted Google Messages" :
              hosted === "ready" ? "Google Messages" : "Hosted Google Messages unavailable"}
          </a>
        )}
      </header>
      <RecipientPicker threads={threads} book={book} threadPath={threadPath}>
        {threads.length === 0 ? (
          <p className="empty ib-empty">No texts yet.</p>
        ) : (
          <ul className="rows">
            {threads.map((entry) => (
              <ConversationRow key={entry.key} entry={phoneSummary(entry, book, threadPath)} now={now} />
            ))}
          </ul>
        )}
      </RecipientPicker>
    </section>
  );
}

const sameDay = (a: number, b: number): boolean => new Date(a).toDateString() === new Date(b).toDateString();
/** A reply still waiting on the phone (or one it could not send) has no time of its own yet. */
const timed = (line: ThreadMessage): boolean => !line.pending && !line.failed;

function Conversation({ items, found, thread, now, contact, route, back }: { route?: RcsRoute; contact: string | undefined; items: readonly Inbox[]; found: TextThread | null; thread: string; now: number; back: string }) {
  const store = useStore();
  const companion = useCompanion(thread);
  const typing = useTyping(route);
  const [shown, setShown] = useState(PAGE);
  const [options, setOptions] = useState(false);
  const optionsButton = useRef<HTMLButtonElement>(null);
  const optionsPanel = useRef<HTMLDivElement>(null);
  useDismiss(optionsPanel, options, () => {
    setOptions(false);
    optionsButton.current?.focus({ preventScroll: true });
  }, optionsButton.current ?? undefined);
  const { scrollProps, follow, beforePrepend, detailsFor } = useThreadScroll();
  const lines = found?.messages ?? [];
  const visible = lines.slice(Math.max(0, lines.length - shown));
  const name = contact || found?.sender || thread;
  const finePointer = typeof matchMedia === "function" && matchMedia("(pointer: fine)").matches;

  // A new notification can mean the phone has a newer history page.
  const lastNotice = useMemo(() => items.reduce((last, item) =>
    item.app === MESSAGES && item.sender === contact
      ? Math.max(last, item.at) : last, 0), [items, contact]);
  const history = useConversationHistory(contact ? thread : null, lastNotice);

  const mine = useMemo(() => items.filter((item) => item.kind === "text" && item.thread === thread), [items, thread]);
  const byId = useMemo(() => new Map(mine.map((item) => [item.id, item])), [mine]);
  const copies = mine.filter(item => item.webCopy && !item.webMessage && !item.reactionLink && singleEmoji(item.text));
  const focused = [...lines].reverse().find(line => line.web && companion.ids?.has(line.web.id))?.web;

  function unlink(id: string) {
    const previous = byId.get(id)?.reactionLink ?? null;
    store.set("inbox", id, { reactionLink: null });
    showToast("Restored as a separate message", {
      label: "Undo", run: () => store.set("inbox", id, { reactionLink: previous }),
    });
  }
  const open = mine.filter((item) => item.direction === "in" && isOpenInbox(item));
  // What the AI wrote for this conversation, if it left something waiting.
  const drafted = [...mine].sort((a, b) => b.at - a.at).find((item) => hasPendingDraft(item)) ?? null;

  const latest = lines.at(-1);
  function clear(button: HTMLElement): void {
    reward("complete", button);
    const undo = finish(
      store,
      open.map((item) => item.id),
    );
    showToast("Cleared", { label: "Undo", run: undo });
  }

  return (
    <section className="glass ib-convo rise" style={{ animationDelay: "60ms" }}>
      <header className="ib-convo-head">
        <a className="ib-back" href={back} aria-label="All conversations">
          <ChevronIcon size={18} />
        </a>
        <div className="ib-convo-name">
          <h2>{name}</h2>
          {name !== thread ? <p>{thread}</p> : null}
        </div>
        <SourceBadge source={route ? RCS_SOURCE : SMS_SOURCE} />
        {contact && <button type="button" className="ib-quiet" disabled={history.busy}
          onClick={() => void history.load()}>{history.busy ? "Syncing…" : "Refresh"}</button>}
        {open.length > 0 ? (
          <button type="button" className="check" data-reward aria-label={`Done: ${name}`} onClick={(event) => clear(event.currentTarget)}>
            <CheckIcon size={15} />
          </button>
        ) : null}
        <button type="button" className="ib-options-toggle" aria-label="Conversation options"
          aria-expanded={options} ref={optionsButton} onClick={() => setOptions(!options)}>
          <DotsIcon size={20} />
        </button>
        {options && <div className="ib-options" ref={optionsPanel}>
          {focused ? <button type="button" onClick={() => { setOptions(false); companion.focus?.(focused); }}>
            Open Google Messages ↗
          </button> : <a href="https://messages.google.com/web/" target="_blank" rel="noreferrer"
            onClick={() => setOptions(false)}>Open Google Messages ↗</a>}
          {copies.length > 0 && <details>
            <summary>Review phone-only emoji ({copies.length})</summary>
            <p>These emoji have no separate bubble in the matched Google history. Restore any that belong on their own.</p>
            <div className="ib-web-copies">
              {copies.map(item => <p key={item.id}>{item.direction === "out" ? "You" : name} · {dayOf(item.at, now)} {timeOf(item.at)} · {item.text}
                <button className="ib-quiet" type="button" onClick={() => store.set("inbox", item.id, { webCopy: false })}>Restore</button>
              </p>)}
            </div>
          </details>}
        </div>}
      </header>

      <div {...scrollProps}>
        <div className="ib-thread">
          {lines.length > visible.length ? (
            <button type="button" className="tk-more" onClick={() => { beforePrepend(); setShown(shown + PAGE); }}>
              Show earlier
            </button>
          ) : history.earliest !== null ? (
            <button type="button" className="tk-more" disabled={history.busy} onClick={() => {
              follow.current = false;
              void history.load(history.earliest!);
              setShown(shown + PAGE);
            }}>Load earlier from phone</button>
          ) : null}
          {lines.length === 0 && !history.failed ? (
            <p className="empty ib-empty">{history.busy ? "Checking your phone…" : "No messages synced yet."}</p>
          ) : null}
          {visible.map((line, at) => {
            const key = `${line.inboxId}:${line.direction}:${line.mms ? "mms" : "text"}`;
            const before = visible[at - 1];
            const item = byId.get(line.inboxId);
            const newDay = timed(line) && (!before || !sameDay(before.at, line.at));
            const transport = line.reply && item ? (item.replyRcs ? "RCS" : item.replyImage ? "MMS" : "SMS") : item?.transport;
            const receipt = (line.reply ? item?.replyReceipt : item?.receipt) || line.web?.status || (line.reply ? "Sent" : "");
            const canReact = item && (line.web?.source === "beeper" || (line.web?.source === "google" && route)) && line.web.canReact;
            return (
              <div key={key} className={`ib-said ${line.direction}`}>
                {newDay && <p className="ib-day">{dayOf(line.at, now)}</p>}
                <MessageBubble {...detailsFor(key)} className={bubbleClass(line)} plainText={line.image ? undefined : line.text}
                  at={timed(line) ? line.at : undefined}
                  transport={line.web?.rcs ? "RCS" : transport} receipt={line !== latest ? receipt : undefined}
                  actions={canReact && line.web && timed(line) &&
                    <ReactionButton key={line.web.id + (line.web.mine ?? "")} line={line} />}>
                  <MessageBody line={line} />
                </MessageBubble>
                <Reactions line={line} unlink={unlink} />
                {!item ? (
                  <p className="ib-meta">Google Messages preview</p>
                ) : line.pending ? (
                  <p className="ib-meta">
                    <Sending id={line.inboxId} />
                  </p>
                ) : line.failed ? (
                  <p className="ib-meta warn">
                    {item.replyError || "Didn’t send."}
                    {!unconfirmed(item) && (item.replyRcs ?? undefined) === route?.rcs && <button type="button" className="ib-quiet" data-reward onClick={() => retryReply(store, line.inboxId, route)}>
                      Retry {transport}
                    </button>}
                  </p>
                ) : line.direction === "out" && line === latest && receipt ? (
                  <p className="ib-meta">{receipt}</p>
                ) : null}
                {line.web && companion.ids?.has(line.web.id) &&
                  <button type="button" className="ib-quiet ib-web-focus" onClick={() => companion.focus?.(line.web!)}>
                    {line.web.mine ? "Change reaction" : "React"} in Messages ↗
                  </button>}
              </div>
            );
          })}
        </div>
      </div>

      <footer className="ib-convo-foot">
        {typing && <p className="ib-by" role="status">{name} is typing…</p>}
        {visible.some(line => !byId.has(line.inboxId)) && <p className="ib-by">Some messages are only available as notification previews. Your phone’s replies may be missing.</p>}
        {history.failed && <p role="status" className="ib-state warn">Couldn’t load history. Check your phone and try Refresh.</p>}
        {drafted ? (
          <p className="ib-by">
            <SparkIcon size={13} />
            Drafted for you. Change anything, then send.
          </p>
        ) : null}
        <Compose
          initial={drafted?.draft ?? ""}
          pictures
          rcs={route?.rcs ?? null}
          placeholder={route ? "RCS message" : finePointer ? "SMS or paste a picture for MMS" : "SMS message"}
          label={`Text ${name}`}
          focus={lines.length === 0 || finePointer}
          onSend={(words, image) => {
            follow.current = true;
            return sendText(store, thread, words, image, route);
          }}
        />
      </footer>
    </section>
  );
}
