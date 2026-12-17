import { useRef, useState } from "react";
import { ChevronIcon, DotsIcon } from "../../ui/icons";
import { useThreadScroll } from "../useThreadScroll";
import { EmojiButton } from "../EmojiPicker";
import { MessageText } from "../MessageText";
import { MessageBubble } from "../MessageBubble";
import { textsPath } from "../actions";
import { SourceBadge } from "../SourceBadge";
import { RCS_SOURCE, SMS_SOURCE, dayOf, timeOf } from "../model";
import { mergePages, messagesPath, problem, request, usePoll, type Chat, type Message, type Page } from "./api";
import { Composer } from "./Composer";
import { Attachment, Review } from "./Media";

interface Props {
  id: string;
  chat?: Chat;
  now: number;
  ready: boolean;
  warning?: string;
  missing: boolean;
  refreshChats: () => void;
  refreshStatus: () => void;
}

export function Thread({ id, chat: listed, now, ready, warning, missing, refreshChats, refreshStatus }: Props) {
  const { data, setData, error, refresh } = usePoll<Page>(ready ? messagesPath(id) : null, 4000, mergePages);
  // A brand-new chat may not appear in the inbox until its first send.
  const chat = data?.chat?.id === id ? data.chat : listed;
  const [earlier, setEarlier] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [menu, setMenu] = useState<string>();
  const [reply, setReply] = useState<Message>();
  const panel = useRef<HTMLElement>(null);
  const { scrollProps, follow, beforePrepend, detailsFor } = useThreadScroll();
  const messages = (data?.messages ?? []).filter((line) => line.chat === id);
  const byId = new Map(messages.map((line) => [line.id, line]));
  const latest = messages.filter(line => !line.local).at(-1);
  const enabled = ready && typeof chat?.rcs === "boolean" && !!data && !error && !warning;
  const name = chat?.name || chat?.number || (chat?.group ? "Group chat" : "Google Messages");

  async function older() {
    if (!data?.before || earlier) return;
    setEarlier(true);
    setFailure("");
    try {
      const page = await request<Page>(messagesPath(id, data.before));
      beforePrepend();
      setData((current) => current ? mergePages(page, current) : page);
    } catch (e) {
      setFailure(problem(e));
    } finally {
      setEarlier(false);
    }
  }

  async function act(message: string, emoji?: string) {
    if (!enabled || busy) return;
    setBusy(true);
    setFailure("");
    try {
      await request(emoji ? "react" : "read", { chat: id, message, emoji });
      setMenu(undefined);
      refresh();
      refreshChats();
    } catch (e) {
      setFailure(problem(e));
    } finally {
      setBusy(false);
    }
  }

  const lostRcs = reply && !chat?.rcs;
  const issue = warning || error || failure || (lostRcs && "Quoted replies require RCS. Cancel the reply to send a regular message.") ||
    (missing && !chat && "This chat isn’t in your conversation list. Sending is unavailable.");
  return (
    <section ref={panel} className="glass ib-convo gm-thread rise">
      <header className="ib-convo-head">
        <a className="ib-back" href={textsPath()} aria-label="All conversations"><ChevronIcon size={18} /></a>
        <div className="ib-convo-name">
          <h2 title={name}>{name}</h2>
          {chat?.group ? <p>Group</p> : chat?.number && chat.number !== name && <p>{chat.number}</p>}
        </div>
        {chat && <SourceBadge source={chat.rcs ? RCS_SOURCE : SMS_SOURCE} />}
        {chat?.unread && latest && <button className="ib-quiet" disabled={!enabled || busy} onClick={() => act(latest.id)}>Mark read</button>}
      </header>
      {issue && <p className="gm-error" role="alert">{issue} <button className="ib-quiet" onClick={() => {
        setFailure("");
        refreshStatus();
        refresh();
        refreshChats();
      }}>Refresh</button></p>}
      <div {...scrollProps}>
        <div className="ib-thread">
          {data?.before && <button className="tk-more" disabled={earlier || !ready} onClick={older}>
            {earlier ? "Loading…" : "Show earlier"}
          </button>}
          {!messages.length && !issue && <p className="empty ib-empty">{data ? "Nothing said yet." : "Loading messages…"}</p>}
          {messages.map((line, i) => {
            const previous = messages[i - 1];
            const newDay = !previous || new Date(previous.at).toDateString() !== new Date(line.at).toDateString();
            const author = line.mine ? "You" : line.sender || (chat?.group ? "Unknown sender" : name);
            const quoted = line.replyTo ? byId.get(line.replyTo) : undefined;
            const actionable = !line.local && chat?.rcs && (!line.transport || line.transport === "RCS");
            const showStatus = line.mine && line.status && (i === messages.length - 1 || line.status === "Sending" || line.status === "Check phone" || !!line.local);
            const visual = !line.text && !line.replyTo && line.media?.length === 1 && /^(image|video)\//.test(line.media[0]!.mime);
            const side = line.mine ? "out" : "in";
            return (
              <div key={line.id} className={`ib-said ${side}`}>
                {newDay && <p className="ib-day">{dayOf(line.at, now)}</p>}
                {chat?.group && !line.mine && (newDay || previous?.mine || previous?.sender !== line.sender) &&
                  <p className="gm-author">{author}</p>}
                <MessageBubble {...detailsFor(line.id)} className={`ib-bubble ${side}${visual ? " ib-visual" : ""}`} at={line.at} transport={line.transport}
                  plainText={line.replyTo || line.media?.length || line.local?.file ? undefined : line.text}
                  receipt={line.mine && !showStatus ? line.status : undefined}
                  actions={actionable && <button className="gm-more" aria-expanded={line.id === menu}
                    aria-label={`Actions for ${author} at ${timeOf(line.at)}`}
                    onClick={() => setMenu(line.id === menu ? undefined : line.id)}><DotsIcon size={17} /></button>}>
                  {line.replyTo && <blockquote className="gm-quote">{quoted ?
                    `${quoted.mine ? "You" : quoted.sender || name} · ${quoted.text || quoted.media?.[0]?.name || "Attachment"}` :
                    "Reply to an earlier message"}</blockquote>}
                  {line.text ? <MessageText text={line.text} preview={line.preview} /> :
                    !line.media?.length && !line.local?.file && "Unsupported message"}
                  {line.media?.map((file, index) => <Attachment key={index} file={file} />)}
                  {line.local?.file && <Review file={line.local.file} />}
                </MessageBubble>
                {line.reactions?.length ? <span className={`ib-reactions ${side} gm-reactions`}>{line.reactions.join(" ")}</span> : null}
                {showStatus && <p className={line.status === "Check phone" ? "ib-meta warn" : "ib-meta"} role="status">{line.status}</p>}
                {actionable && line.id === menu && (
                  <div className="gm-tools gm-actions">
                    <div className="gm-react-tray" role="group" aria-label="Quick reactions">
                      {["❤️", "😂", "😮", "😢", "😡", "👍"].map((emoji) => (
                        <button className="gm-react" key={emoji} aria-label={`React ${emoji}`} disabled={busy || !enabled}
                          onClick={() => act(line.id, emoji)}>{emoji}</button>
                      ))}
                      <EmojiButton disabled={busy || !enabled} onPick={emoji => void act(line.id, emoji)} reaction={{}} />
                    </div>
                    <button className="ib-quiet" onClick={() => { setReply(line); setMenu(undefined); }}>Reply</button>
                  </div>
                )}
              </div>
            );
          })}
          {data?.typing && chat?.rcs && <p className="gm-note" role="status">{chat.group ? "Someone is typing…" : "Typing…"}</p>}
        </div>
      </div>
      <Composer panel={panel} ready={enabled && !lostRcs} rcs={chat?.rcs} chat={id} name={name} reply={reply}
        setReply={setReply}
        onSending={(line) => {
          follow.current = true;
          setMenu(undefined);
          setData(current => current && { ...current, messages: [...current.messages, line] });
        }}
        onSettled={(clientId, status) => {
          // A poll may have already replaced the local bubble with the phone's copy.
          setData(current => current && { ...current, messages: current.messages.flatMap(line =>
            line.id !== clientId ? [line] : status ? [{ ...line, status }] : []) });
          refresh();
          refreshChats();
        }} />
    </section>
  );
}
