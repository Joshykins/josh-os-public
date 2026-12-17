// The inbox: one list of what is waiting on you, and beside it your texts.
// No filters and nothing to set up: the AI in front decides what matters,
// and what it called low sits folded at the bottom.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Inbox } from "@josh-os/core";
import { useCollection } from "../sync/react";
import { ChevronIcon } from "../ui/icons";
import { inboxPath, showItem, textsPath } from "./actions";
import { GOODBYE_MS, InboxRow } from "./InboxRow";
import { holdsItem, inboxParts, inboxRows, waitingCount, type InboxEntry, type InboxRoute } from "./model";
import { Texts } from "./Texts";
import "./inbox.css";

/** How long a row whose reply just went out stays to say "Sent". */
const SENT_MS = 2200;

/** The time, refreshed often enough for "5m" to stay honest. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** The count that sits on the Inbox item of the rail when things are waiting. */
export function InboxBadge() {
  const count = waitingCount(useCollection("inbox"));
  if (count === 0) return null;
  return (
    <span className="rail-badge" aria-label={`${count} waiting`}>
      {count > 99 ? "99+" : count}
    </span>
  );
}

export function InboxView({ itemId, texts, thread, chatId, source }: InboxRoute) {
  const items = useCollection("inbox");
  const now = useNow();
  const waiting = useMemo(() => waitingCount(items), [items]);

  return (
    <div className="inbox">
      <nav className="glass ib-tabs rise" aria-label="Inbox and texts">
        <a className={texts ? "ib-tab" : "ib-tab on"} href={inboxPath()} aria-current={texts ? undefined : "page"}>
          Inbox
          {waiting > 0 ? <span className="count">{waiting}</span> : null}
        </a>
        <a className={texts ? "ib-tab on" : "ib-tab"} href={textsPath()} aria-current={texts ? "page" : undefined}>
          Texts
        </a>
      </nav>
      {texts ? <Texts items={items} thread={thread} chatId={chatId} source={source} now={now} /> : <Waiting items={items} itemId={itemId} now={now} />}
    </div>
  );
}

/**
 * A reply the phone has just confirmed finishes its item, which would make
 * the row vanish the instant it worked. This holds such rows for a moment
 * ("kept") so they can say Sent, then lets them go ("leaving").
 */
function useJustSent(items: readonly Inbox[]): { kept: ReadonlySet<string>; leaving: ReadonlySet<string> } {
  const before = useRef<Map<string, Inbox["replyState"]> | null>(null);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const [held, setHeld] = useState<ReadonlyMap<string, "sent" | "leaving">>(new Map());

  // Before the screen is drawn, so the row never blinks out between "Sending" and "Sent".
  useLayoutEffect(() => {
    const was = before.current;
    before.current = new Map(items.map((item) => [item.id, item.replyState]));
    if (!was) return;
    const fresh = items.filter((item) => item.replyState === "sent" && item.doneAt !== null && was.get(item.id) === "queued");
    if (fresh.length === 0) return;
    const ids = fresh.map((item) => item.id);
    const put = (state: "sent" | "leaving" | null) => () =>
      setHeld((current) => {
        const next = new Map(current);
        for (const id of ids) {
          if (state === null) next.delete(id);
          else next.set(id, state);
        }
        return next;
      });
    put("sent")();
    timers.current.add(setTimeout(put("leaving"), SENT_MS));
    timers.current.add(setTimeout(put(null), SENT_MS + GOODBYE_MS));
  }, [items]);

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending) clearTimeout(timer);
    };
  }, []);

  return useMemo(
    () => ({
      kept: new Set(held.keys()),
      leaving: new Set([...held].filter(([, state]) => state === "leaving").map(([id]) => id)),
    }),
    [held],
  );
}

function Waiting({ items, itemId, now }: { items: readonly Inbox[]; itemId: string | null; now: number }) {
  const sent = useJustSent(items);
  const rows = useMemo(() => inboxRows(items, sent.kept), [items, sent.kept]);
  const { main, low } = useMemo(() => inboxParts(rows), [rows]);
  const [lowOpen, setLowOpen] = useState(false);

  // Rows that show up after the screen has settled ease in; the ones it opens with do not.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), 500);
    return () => clearTimeout(timer);
  }, []);

  // The same function for the life of the list, reading what is current: opening
  // or closing one row then redraws that row, not every row.
  const live = useRef({ rows, itemId });
  live.current = { rows, itemId };
  const toggle = useCallback((id: string): void => {
    const { rows, itemId } = live.current;
    showItem(rows.some((row) => holdsItem(row, itemId) && row.item.id === id) ? null : id);
  }, []);

  const row = (entry: InboxEntry) => (
    <InboxRow
      key={entry.item.id}
      entry={entry}
      now={now}
      items={items}
      open={holdsItem(entry, itemId)}
      sent={sent.kept.has(entry.item.id)}
      goodbye={sent.leaving.has(entry.item.id)}
      arrive={settled && !sent.kept.has(entry.item.id)}
      onToggle={toggle}
    />
  );

  const showLow = lowOpen || low.some((entry) => holdsItem(entry, itemId));

  return (
    <section className="glass ib-list rise" style={{ animationDelay: "60ms" }}>
      {main.length > 0 ? <ul className="rows">{main.map(row)}</ul> : <p className="empty ib-empty">Nothing needs you right now.</p>}
      {low.length > 0 ? (
        <div className="ib-low">
          <button
            type="button"
            className={showLow ? "tk-head tk-fold open" : "tk-head tk-fold"}
            aria-expanded={showLow}
            onClick={() => setLowOpen(!showLow)}
          >
            <ChevronIcon size={16} className="tk-chevron" />
            <span className="tk-name">Low priority</span>
            <span className="count">{low.length}</span>
          </button>
          {showLow ? <ul className="rows">{low.map(row)}</ul> : null}
        </div>
      ) : null}
    </section>
  );
}
