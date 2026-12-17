// One thing waiting, as a row: a check to clear it, who it is from and
// where, the line about it, and when. Tapping it opens it right where it
// is: the whole message, and the reply if there is one to send. Home and
// the inbox both use this row.
import { memo, useEffect, useRef, useState, type MouseEvent } from "react";
import type { Inbox, ThreadMessage } from "@josh-os/core";
import { showToast } from "../notes/actions";
import { useStore } from "../sync/react";
import { reward } from "../ui/feedback";
import { CheckIcon, SparkIcon } from "../ui/icons";
import { cancelReply, finish, inboxPath, sendReply, textsPath, unconfirmed } from "./actions";
import { Reactions } from "./Reactions";
import { useAddressBook } from "./RecipientPicker";
import { MESSAGES } from "./history";
import { rcsRoute } from "./contacts";
import { MessageBody } from "./MessageBody";
import { Compose } from "./Compose";
import {
  answerItemOf,
  bodyOf,
  canAnswer,
  conversationOf,
  lineOf,
  membersOf,
  replyStatusOf,
  sourceOf,
  startingWords,
  whenOf,
  whoOf,
  type InboxEntry,
  type ReplyStatus,
} from "./model";
import { SourceBadge } from "./SourceBadge";
import "../tasks/tasks.css";
import "./inbox.css";

/** How long a cleared row takes to say goodbye before it is really cleared. */
export const GOODBYE_MS = 460;

const MARKS: Record<ReplyStatus, string | null> = {
  none: null,
  draft: "Reply drafted",
  sending: "Sending…",
  sent: "Sent",
  failed: "Didn’t send",
};

/** How long a reply waits on the phone before taking it back is offered. */
const SLOW_MS = 12_000;

/**
 * What a reply on its way says. The phone normally takes it within a
 * moment, and from then on it cannot be called back, so nothing is
 * offered at first. Only when the phone is clearly not answering (off,
 * or out of reach) is there a way to take the reply back.
 */
export function Sending({ id }: { id: string }) {
  const store = useStore();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, [id]);
  if (!slow) return <>Sending…</>;
  return (
    <>
      Waiting for your phone…
      <button type="button" className="ib-quiet" onClick={() => cancelReply(store, id)}>
        Don’t send
      </button>
    </>
  );
}

export interface InboxRowProps {
  entry: InboxEntry;
  /** The time, for "5m". */
  now: number;
  /** Every inbox item: an opened text shows the conversation around it. */
  items?: readonly Inbox[] | null;
  open?: boolean;
  /** Home's rows lead to the inbox instead of opening. */
  link?: boolean;
  /** Its reply has just gone out: it stays a moment to say so. */
  sent?: boolean;
  /** Told to say goodbye from outside (after "Sent" has been seen). */
  goodbye?: boolean;
  /** It showed up after the screen had settled, so it eases in. */
  arrive?: boolean;
  onToggle?(id: string): void;
}

export const InboxRow = memo(function InboxRow({
  entry,
  now,
  items = null,
  open = false,
  link = false,
  sent = false,
  goodbye = false,
  arrive = false,
  onToggle,
}: InboxRowProps) {
  const store = useStore();
  const [leaving, setLeaving] = useState(false);
  const [arriving, setArriving] = useState(arrive);
  const { item } = entry;
  const holder = answerItemOf(entry);
  const status: ReplyStatus = sent ? "sent" : replyStatusOf(holder);
  const who = whoOf(item);
  const source = sourceOf(item);
  const line = lineOf(item);
  const number = item.kind === "text" && item.sender && item.sender !== item.thread ? item.thread : null;
  const mark = status === "draft" && item.direction === "out" ? "Text drafted" : MARKS[status];

  function clear(button: HTMLElement): void {
    if (leaving || goodbye) return;
    setLeaving(true);
    reward("complete", button);
    const ids = membersOf(entry).map((member) => member.id);
    // Let the row play its goodbye, then make it true.
    setTimeout(() => {
      if (open) onToggle?.(item.id);
      const undo = finish(store, ids);
      showToast("Cleared", { label: "Undo", run: undo });
    }, GOODBYE_MS);
  }

  function onRowClick(event: MouseEvent): void {
    // The check, the fields and the buttons answer for themselves.
    if (link || (event.target as Element).closest("button, a, textarea, input")) return;
    onToggle?.(item.id);
  }

  const classes = ["row", "ib-row"];
  if (open) classes.push("open");
  if (leaving || goodbye) classes.push("leaving");
  if (arriving) classes.push("arrive");

  const main = (
    <>
      <span className="ib-top">
        {entry.level === "urgent" ? <i className="ib-urgent" role="img" aria-label="Urgent" /> : null}
        <SourceBadge source={source} />
        {item.kind !== "notification" || who !== source.label ? (
          <span className="ib-person">
            <span className="ib-who">{who}</span>
            {number ? <span className="ib-number">{number}</span> : null}
          </span>
        ) : null}
        <span className="ib-when">{whenOf(item.at, now)}</span>
      </span>
      {line !== "" && !(open && !item.summary) ? <span className="ib-line">{line}</span> : null}
      {!open && (mark !== null || entry.others.length > 0) ? (
        <span className="ib-marks">
          {mark !== null ? <span className={`ib-chip ${status}`}>{mark}</span> : null}
          {entry.others.length > 0 ? <span className="ib-chip">{entry.others.length + 1} messages</span> : null}
        </span>
      ) : null}
    </>
  );

  return (
    <li
      className={classes.join(" ")}
      data-inbox={item.id}
      // Once it has eased in it is an ordinary row again, not a layer of its own held at the animation's end.
      onAnimationEnd={arriving ? (event) => event.target === event.currentTarget && setArriving(false) : undefined}
    >
      <div className="row-wrap">
        <div className="row-inner ib-inner" onClick={onRowClick}>
          <button type="button" className="check" data-reward aria-label={`Done: ${who}`} onClick={(event) => clear(event.currentTarget)}>
            <CheckIcon size={15} />
          </button>
          {link ? (
            <a className="ib-main" href={inboxPath(item.id)} draggable={false}>
              {main}
            </a>
          ) : (
            <button type="button" className="ib-main" aria-expanded={open} onClick={() => onToggle?.(item.id)}>
              {main}
            </button>
          )}
        </div>
        {open && items ? <Detail entry={entry} holder={holder} status={status} items={items} /> : null}
      </div>
    </li>
  );
});

/** A conversation as bubbles: theirs on the left, yours on the right. */
export function Bubbles({ lines }: { lines: readonly ThreadMessage[] }) {
  return (
    <div className="ib-thread">
      {lines.map((line, at) => (
        <div key={at} className={`ib-said ${line.direction}`}>
          <div className={bubbleClass(line)}><MessageBody line={line} /></div>
          <Reactions line={line} />
        </div>
      ))}
    </div>
  );
}

export function bubbleClass(line: Pick<ThreadMessage, "direction" | "pending" | "failed">): string {
  return `ib-bubble ${line.direction}${line.pending ? " pending" : ""}${line.failed ? " failed" : ""}`;
}

/** What a row opens into: all of it, and the reply. */
function Detail({ entry, holder, status, items }: { entry: InboxEntry; holder: Inbox; status: ReplyStatus; items: readonly Inbox[] }) {
  const store = useStore();
  const { item } = entry;
  const isText = item.kind === "text";
  const book = useAddressBook(isText);
  const route = isText ? rcsRoute(book, holder.thread) : undefined;
  const lines = isText ? conversationOf(items, item) : [];
  const body = bodyOf(item);
  const retry = !unconfirmed(holder) && (!holder.replyRcs || holder.replyRcs === route?.rcs);
  const waiting = status === "none" || status === "draft" || (status === "failed" && retry);
  const said = holder.reply !== null && holder.reply !== "" && status !== "none" && status !== "draft";

  // Opened (here, or from Home), or changed by a reply going out or failing:
  // the whole of it is brought into view, reply box and all.
  const self = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = self.current?.closest("li");
    if (!row) return;
    const frame = requestAnimationFrame(() => row.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }));
    return () => cancelAnimationFrame(frame);
  }, [status]);

  return (
    <div ref={self} className="tk-detail ib-detail">
      {isText ? lines.length > 0 ? <Bubbles lines={lines} /> : null : body !== "" ? <p className="ib-body">{body}</p> : null}
      {/* A text's reply already shows in the conversation above; anything else shows it here. */}
      {!isText && said ? (
        <div className="ib-thread">
          <p className={bubbleClass({ direction: "out", pending: status === "sending", failed: status === "failed" })}>{holder.reply}</p>
        </div>
      ) : null}

      {status === "sending" ? (
        <p className="ib-state">
          <Sending id={holder.id} />
        </p>
      ) : null}
      {status === "sent" ? (
        <p className="ib-state good">
          <CheckIcon size={15} />
          Sent
        </p>
      ) : null}
      {status === "failed" ? <p className="ib-state warn">{holder.replyError || "Didn’t send."}</p> : null}

      {waiting && canAnswer(holder) ? (
        <>
          {status === "draft" ? (
            <p className="ib-by">
              <SparkIcon size={13} />
              Drafted for you. Change anything, then send.
            </p>
          ) : null}
          <Compose
            pictures={isText}
            rcs={isText || holder.app === MESSAGES ? route?.rcs ?? null : undefined}
            initialImage={holder.replyState === "failed" ? holder.replyImage ?? null : null}
            initial={startingWords(holder)}
            placeholder={route ? "RCS reply" : isText ? "SMS reply" : "Reply"}
            label={`Reply to ${whoOf(item)}`}
            send={status === "failed" ? "Retry" : "Send"}
            onSend={(words, image) => sendReply(store, holder.id, words, image, route)}
          />
        </>
      ) : null}

      {isText && item.thread ? (
        <a className="ib-link" href={textsPath(item.thread)}>
          Whole conversation
        </a>
      ) : null}
    </div>
  );
}
