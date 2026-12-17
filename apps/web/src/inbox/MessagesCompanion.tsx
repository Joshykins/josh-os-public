import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { webMessages, type WebMessage } from "@josh-os/core";
import { useStore } from "../sync/react";
import { showToast } from "../notes/actions";
import { numberKey, type AddressBook } from "./contacts";

const { contactsByHash, extensionId, prepare, reconcile } = webMessages;
type Snapshot = webMessages.Snapshot;

interface Companion {
  state: string;
  number?: string;
  matched?: number;
  focus?: (message: WebMessage) => void;
  ids?: Set<string>;
}
const Context = createContext<Companion>({ state: "absent" });
type Answer = { state: string; chat: string; name: string } & Snapshot;
type Chrome = { runtime?: { sendMessage?: (id: string, request: unknown) => Promise<Answer> } };

export function MessagesCompanion({ children }: { children: ReactNode }) {
  const store = useStore();
  const [value, setValue] = useState<Companion>({ state: "absent" });
  useEffect(() => {
    const runtime = (window as Window & { chrome?: Chrome }).chrome?.runtime;
    if (!runtime?.sendMessage) return;
    const send = (request: unknown) => runtime.sendMessage!(extensionId, request);
    const salt = crypto.randomUUID();
    let book: Map<string, string> | undefined;
    let refresh = 0;
    let timer: number;
    let stopped = false;
    let previous = "";
    let cache: { items: ReturnType<typeof store.list<"inbox">>; number: string; page: Awaited<ReturnType<typeof prepare>> } | undefined;
    const abort = new AbortController();
    const update = (next: Companion) => {
      const key = JSON.stringify([next.state, next.number, next.matched, next.ids && [...next.ids]]);
      if (!stopped && previous !== key) {
        previous = key;
        setValue(next);
      }
    };
    async function sync() {
      if (!store.getStatus().online) return;
      const thread = location.hash.match(/^#\/inbox\/texts\/([^/]+)$/)?.[1];
      const key = thread && numberKey(decodeURIComponent(thread));
      const preferred = book && key ? [...book].find(([, number]) => number === key)?.[0] : undefined;
      const peek = await send({ op: "peek", salt, preferred });
      if (peek.state !== "open") return update({ state: peek.state });
      if (!book || Date.now() > refresh) {
        const response = await fetch("/api/phone/contacts", { cache: "no-store", signal: abort.signal });
        if (!response.ok) return update({ state: "unavailable" });
        const data: AddressBook = await response.json();
        book = await contactsByHash(data.allowed ? data.contacts : [], salt);
        refresh = Date.now() + 60_000;
      }
      const { chat, name } = peek;
      const number = book.get(name);
      if (!number) return update({ state: "contact" });
      const items = store.list("inbox");
      if (cache?.items !== items || cache.number !== number) cache = { items, number, page: await prepare(items, number, salt) };
      const page = cache.page;
      if (!page) return update({ state: "unmatched" });
      const query = { chat, name, salt, keys: page.keys };
      const snapshot = await send({ ...query, op: "read" });
      if (stopped || !store.getStatus().online || items !== store.list("inbox")) return;
      if (snapshot.state !== "ready") return update({ state: snapshot.state });
      const result = reconcile(page, chat, snapshot, Date.now());
      if (!result) return update({ state: "unmatched" });
      store.apply(result.changes);
      update({ state: "ready", number, matched: result.matched, ids: result.ids,
        focus: async message => {
          const answer = message.chat === chat && await send({ ...query, op: "focus", id: message.id }).catch(() => null);
          if (!answer || answer.state !== "focused") showToast("Open this conversation in Google Messages and try again.");
        } });
    }
    async function run() {
      let delay = 6000;
      try { await sync(); }
      catch { update({ state: "absent" }); delay = 60_000; }
      if (!stopped) timer = window.setTimeout(run, delay);
    }
    void run();
    return () => { stopped = true; clearTimeout(timer); abort.abort(); };
  }, [store]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useCompanion(thread: string) {
  const companion = useContext(Context);
  return companion.number && companion.number !== numberKey(thread) ? { state: "choose" } : companion;
}
