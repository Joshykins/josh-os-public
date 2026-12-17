import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { Inbox } from "@josh-os/core";
import { showToast } from "../../notes/actions";
import { PlusIcon, SearchIcon } from "../../ui/icons";
import { chatPath, pixelPath } from "../actions";
import { matching, numberKey, recipients as contactRows, type AddressBook } from "../contacts";
import { useAddressBook } from "../RecipientPicker";
import { conversations } from "../history";
import { ConversationRow, phoneSummary, type ConversationSummary } from "../ConversationRow";
import { problem, request, usePoll, type Chat, type Status } from "./api";
import { Thread } from "./Thread";
import "./messages.css";

const chatName = (chat: Chat) => chat.name || chat.number || (chat.group ? "Group chat" : "Unknown sender");

const states: Record<Status["state"], string> = {
  disabled: "Not configured", unpaired: "Private bridge online",
  ready: "Connected", offline: "Hosted login unavailable", error: "Connection failed",
};

interface ChatList { chats: Chat[]; before?: string }

interface Props {
  items: readonly Inbox[];
  status: ReturnType<typeof usePoll<Status>>;
  chatId?: string;
  now: number;
}

export function LinkedTexts({ status, chatId, now, items }: Props) {
  const { data, error, refresh } = status;
  const [action, setAction] = useState<"pair" | "disconnect" | null>(null);
  const [failure, setFailure] = useState("");
  const [creating, setCreating] = useState(false);
  const [started, setStarted] = useState<Chat>();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("All");
  const state = error ? "error" : data?.state ?? "error";
  const ready = state === "ready" && !action;
  const chats = usePoll<ChatList>(ready ? "chats" : null, 8000);
  const [earlier, setEarlier] = useState<ChatList>();
  const [loading, setLoading] = useState(false);
  const before = (earlier ?? chats.data)?.before;
  const list = useMemo(() => {
    const all = new Map(earlier?.chats.map((item) => [item.id, item]));
    for (const item of chats.data?.chats ?? []) all.set(item.id, item);
    return [...all.values()];
  }, [earlier, chats.data]);
  const book = useAddressBook(ready && !chatId);
  const rows = useMemo(() => {
    if (!ready || chatId || !chats.data) return [];
    // Keep private chat history out of the synced inbox. Deduplicate only
    // direct conversations with a complete matching phone number.
    const linked = new Set(list.flatMap(c => !c.group && c.number ? [numberKey(c.number)] : []));
    const summaries: ConversationSummary[] = list.map(c => ({ ...c, name: chatName(c), href: chatPath(c.id) }));
    for (const thread of conversations(items, book?.contacts ?? [])) {
      if (!linked.has(numberKey(thread.thread))) summaries.push(phoneSummary(thread, book));
    }
    return summaries.sort((a, b) => b.at - a.at);
  }, [list, items, book, ready, chatId, chats.data]);
  const chat = list.find((item) => item.id === chatId) ?? (started?.id === chatId ? started : undefined);

  async function older() {
    if (!ready || !before || loading) return;
    setLoading(true);
    setFailure("");
    try {
      const page = await request<ChatList>("chats?" + new URLSearchParams({ before }));
      setEarlier({ chats: [...(earlier?.chats ?? []), ...page.chats], before: page.before });
    } catch (e) {
      setFailure(problem(e));
    } finally {
      setLoading(false);
    }
  }

  async function change(next: "pair" | "disconnect") {
    if (action) return;
    if (next === "disconnect" && !window.confirm(
      "Disable hosted Google Messages in Josh OS on all devices? This won’t disconnect your Pixel or sign out of your private bridge."
    )) return;
    setAction(next);
    setFailure("");
    try {
      await request(next, {});
      if (next === "disconnect") {
        // Clear all cached chats immediately, even when the bridge is offline.
        status.setData(undefined);
        showToast("Hosted Google Messages disabled on all Josh OS devices.");
      }
    } catch (e) {
      setFailure(problem(e));
    } finally {
      refresh();
      setAction(null);
    }
  }

  const issue = failure || error || data?.error;
  if (chatId && (chat || ready) && state !== "unpaired" && state !== "disabled") {
    return (
      <Thread key={chatId} id={chatId} now={now} chat={chat} ready={ready}
        warning={error || data?.error || (!ready ? states[state] : chats.error)}
        missing={!!chats.data && !chat} refreshChats={chats.refresh} refreshStatus={refresh} />
    );
  }

  const needle = search.trim().toLowerCase();
  const results = rows.filter((entry) =>
    (filter === "All" || (filter === "Groups" ? entry.group : entry.unread)) &&
    [entry.name, entry.number, entry.preview].some((value) => value?.toLowerCase().includes(needle))
  );

  return (
    <section className="glass ib-list gm-list rise">
      <header className="gm-bar">
        <div className="ib-convo-name">
          <h2>{ready ? "Conversations" : "Google Messages"}</h2>
          <p><span className={ready ? "gm-online" : ""}>{error ? "Unavailable" : states[state]}</span></p>
        </div>
        {ready ? <button className="gm-new" aria-expanded={creating} onClick={() => setCreating(!creating)}>
          <PlusIcon size={18} /> New conversation
        </button> : <a className="ib-quiet" href={pixelPath}>Pixel conversations</a>}
      </header>
      {issue && <p role="alert" className="gm-error">{issue}</p>}
      {state !== "ready" && (
        <div className="gm-pair">
          {state === "unpaired" ? (
            <>
              <p>This uses your private bridge’s existing Google Messages login. Anyone with access to your Josh OS
                account on any device will be able to read and send messages in all your chats, including private
                conversations and attachments.</p>
              <button className="btn btn-primary" disabled={!!action} onClick={() => change("pair")}>
                {action === "pair" ? "Enabling…" : "Enable all chats in Josh OS"}
              </button>
            </>
          ) : (
            <>
              <p>{state === "disabled" ? "The private bridge isn’t configured on this server." :
                state === "offline" ? "The private bridge’s Google Messages login is unavailable. You can still use Pixel conversations." :
                "Couldn’t check hosted access. You can still use Pixel conversations."}</p>
              <button className="ib-quiet" onClick={refresh}>Check again</button>
            </>
          )}
        </div>
      )}
      {ready && (
        <>
          {creating && <NewChat book={book} onCancel={() => setCreating(false)} onStart={(newChat) => {
            setCreating(false);
            setStarted(newChat);
            chats.refresh();
            location.hash = chatPath(newChat.id);
          }} />}
          <label className="capture ib-new">
            <SearchIcon size={18} className="capture-icon" />
            <input type="search" aria-label="Search conversations" placeholder="Search conversations"
              value={search} onChange={(event) => setSearch(event.target.value)} />
          </label>
          <div className="gm-tools" role="group" aria-label="Filter conversations">
            {["All", "Unread", "Groups"].map((label) => (
              <button key={label} className="ib-quiet" aria-pressed={filter === label} onClick={() => setFilter(label)}>{label}</button>
            ))}
          </div>
          {chats.error && <p role="alert" className="gm-error">{chats.error} <button className="ib-quiet" onClick={chats.refresh}>Refresh</button></p>}
          {results.length ? (
            <ul className="rows">
              {results.map((entry) => <ConversationRow key={entry.href} entry={entry} now={now} />)}
            </ul>
          ) : !chats.error && <p className="empty ib-empty">{!chats.data ? "Loading chats…" : rows.length ? "No matches." : "No conversations yet."}</p>}
          {before && <button className="tk-more" disabled={loading} onClick={older}>
            {loading ? "Loading…" : "Show older conversations"}
          </button>}
        </>
      )}
      {(state === "ready" || state === "offline") && (
        <footer className="gm-manage">
          <details>
            <summary>Message settings</summary>
            {ready && <a className="ib-quiet" href={pixelPath}>Pixel conversations</a>}
            <button className="ib-quiet" disabled={!!action} onClick={() => change("disconnect")}>
              {action === "disconnect" ? "Disconnecting…" : "Disable hosted Google Messages"}
            </button>
          </details>
        </footer>
      )}
    </section>
  );
}

function NewChat({ book, onCancel, onStart }: { book: AddressBook | null | undefined; onCancel: () => void; onStart: (chat: Chat) => void }) {
  const [numbers, setNumbers] = useState([""]);
  const [choosing, setChoosing] = useState<number>();
  const contacts = useMemo(() => contactRows(book?.contacts ?? [], []), [book]);
  const query = choosing === undefined ? "" : numbers[choosing] ?? "";
  const matches = useMemo(() => query.trim() ? matching(contacts, query).slice(0, 6) : [], [contacts, query]);
  const group = numbers.length > 1 || numbers.some((value) => /[,;]/.test(value));
  const [error, setError] = useState("");
  const [pending, setPending] = useState<AbortController>();
  useEffect(() => () => pending?.abort(), [pending]);

  function setRecipient(index: number, value: string) {
    setNumbers(numbers.map((n, i) => i === index ? value : n));
    setError("");
  }

  async function start(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    const recipients = numbers.flatMap((line) => line.split(/[,;\n]/)).map((n) => n.replace(/[\s().-]/g, ""));
    if (recipients.length > 30) return setError("A chat can have up to 30 recipients.");
    if (!recipients.every((n) => /^\+?\d{5,15}$/.test(n))) return setError("Enter 5 to 15 digits for each phone number.");
    if (new Set(recipients).size !== recipients.length) return setError("Enter each phone number only once.");
    const controller = new AbortController();
    const from = location.hash;
    setPending(controller);
    setError("");
    try {
      const { chat } = await request<{ chat: Chat }>("start", { numbers: recipients }, controller.signal);
      if (!chat?.id) throw new Error("Couldn’t identify the conversation.");
      if (!controller.signal.aborted && location.hash === from) onStart(chat);
    } catch (e) {
      setError(problem(e));
    } finally {
      setPending(undefined);
    }
  }

  return (
    <form className="gm-start" onSubmit={start}>
      {numbers.map((value, index) => (
        <div key={index}>
          <div className="capture ib-new">
            <input type="text" aria-label={`Recipient ${index + 1}`} placeholder="Name or phone number" autoFocus autoComplete="off" disabled={!!pending}
              value={value} onFocus={() => setChoosing(index)}
              onKeyDown={(event) => { if (event.key === "Escape") setChoosing(undefined); }}
              onChange={(event) => { setChoosing(index); setRecipient(index, event.target.value); }} />
            {numbers.length > 1 && <button type="button" className="ib-quiet" disabled={!!pending} onClick={() => {
              setChoosing(undefined);
              setNumbers(numbers.filter((_, i) => i !== index));
            }}>Remove</button>}
          </div>
          {choosing === index && matches.map(({ name, number }) => (
            <button key={name + "|" + number} className="ib-recipient" type="button" disabled={!!pending}
              onClick={() => { setRecipient(index, number); setChoosing(undefined); }}>
              <span><strong>{name}</strong><small>{number}</small></span>
            </button>
          ))}
        </div>
      ))}
      {group && <p className="gm-note">Opening a new group can notify its members. Check each number first.</p>}
      {error && <p className="gm-error" role="alert">{error}</p>}
      <div className="gm-tools">
        <button type="button" className="ib-quiet" disabled={!!pending || numbers.length >= 30} onClick={() => setNumbers([...numbers, ""])}>Add recipient</button>
        <button type="button" className="ib-quiet" onClick={() => { pending?.abort(); onCancel(); }}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={!!pending}>{pending ? "Opening…" : "Open chat"}</button>
      </div>
    </form>
  );
}
