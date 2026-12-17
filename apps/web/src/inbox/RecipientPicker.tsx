import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { TextThread } from "@josh-os/core";
import { SearchIcon, ChevronIcon } from "../ui/icons";
import { matching, numberKey, recipients, type AddressBook } from "./contacts";
import { looksLikeNumber, tidyNumber } from "./model";

export function useAddressBook(enabled = true) {
  const [book, setBook] = useState<AddressBook | null>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/phone/contacts", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error();
        setBook(await response.json());
      } catch {
        if (!controller.signal.aborted) setBook(current => current ?? null);
      }
    }
    void load();
    const retry = setInterval(() => { if (!document.hidden) void load(); }, 60_000);
    window.addEventListener("focus", load);
    window.addEventListener("online", load);
    return () => {
      controller.abort();
      clearInterval(retry);
      window.removeEventListener("focus", load);
      window.removeEventListener("online", load);
    };
  }, [enabled]);
  return book;
}

export function RecipientPicker({ threads, book, children, threadPath }: { children: ReactNode; threads: TextThread[]; book: AddressBook | null | undefined; threadPath: (number: string) => string }) {
  const [typed, setTyped] = useState("");
  const [browse, setBrowse] = useState(false);
  const [limit, setLimit] = useState(40);
  const [index, setIndex] = useState(-1);
  const rows = useMemo(() => recipients(book?.contacts ?? [], threads), [threads, book]);
  const searching = typed.trim() !== "";
  const matches = useMemo(() => matching(rows, typed), [rows, typed]);
  const visible = matches.slice(0, limit);
  const exact = matches.find(row => numberKey(row.number) === numberKey(typed));
  const number = (looksLikeNumber(typed) || (/^\([0-9]/.test(typed.trim()) && looksLikeNumber(typed.trim().slice(1)))) ? exact?.number ?? tidyNumber(typed) : null;
  const target = visible[index]?.number ?? number ?? (searching && matches.length === 1 ? matches[0]?.number : null);
  const status = book === undefined ? "Loading contacts…" : book === null ? "Contacts unavailable. Check your connection."
    : !book.synced ? "Waiting for contact sync. Open the updated Josh OS app on your phone."
    : !book.allowed ? "Allow Contacts in Android settings for Josh OS to sync names and numbers." : null;

  return (
    <>
      <form className="capture ib-new" onSubmit={event => {
        event.preventDefault();
        if (target) location.hash = threadPath(target);
      }}>
        <SearchIcon size={18} className="capture-icon" />
        <input type="search" value={typed} placeholder="Name or phone number" aria-label="Name or phone number"
          enterKeyHint="go" autoComplete="off" onChange={event => {
            setTyped(event.target.value);
            setIndex(-1);
            setLimit(40);
          }}
          onKeyDown={event => {
            if (event.key === "Escape") { setTyped(""); setBrowse(false); setIndex(-1); }
            if (!searching && !browse) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const next = Math.max(-1, Math.min(visible.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)));
              setIndex(next);
              document.getElementById("ib-recipient-" + next)?.scrollIntoView({ block: "nearest" });
            }
          }} />
        {searching ? <button type="submit" className="btn btn-primary" disabled={!target}>Text</button> :
          <button key="contacts" type="button" className="ib-quiet" aria-expanded={browse}
            onClick={() => { setBrowse(!browse); setIndex(-1); }}>{browse ? "Recent" : "Contacts"}</button>}
      </form>
      {status ? <p className="hint ib-hint" role="status">{status}</p> : null}
      {searching || browse ? <section className="ib-recipients" aria-label="Recipients">
        {number && !exact ? <a className="ib-recipient" href={threadPath(number)}>New text to {number}<ChevronIcon size={16} /></a> : null}
        {visible.map(({ name, number }, at) => (
          <a key={name + "|" + number} className={at === index ? "ib-recipient selected" : "ib-recipient"}
             id={"ib-recipient-" + at} href={threadPath(number)}>
            <span className="ib-avatar" aria-hidden>{name.charAt(0).toUpperCase()}</span>
            <span><strong>{name}</strong>{name !== number && <small>{number}</small>}</span>
            <ChevronIcon size={16} />
          </a>
        ))}
        {!number && matches.length === 0 ? <p className="empty ib-empty">No matches. Try another name or enter a number.</p> : null}
        {matches.length > limit && <button className="tk-more" type="button" onClick={() => setLimit(limit + 80)}>Show more</button>}
      </section> : children}
    </>
  );
}
