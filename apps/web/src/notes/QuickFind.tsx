// Find anything, from anywhere: Ctrl/Cmd+K. Titles answer at once from
// this device; matches inside the text follow from the server a moment
// later. If the server can't be asked, titles are simply all you get.
import type { Scope } from "@josh-os/core";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useCollection, useStore } from "../sync/react";
import { reward } from "../ui/feedback";
import { PlusIcon, SearchIcon } from "../ui/icons";
import { createPage, hideToast, openNote, useToast } from "./actions";
import { displayTitle, findNotes } from "./model";
import { Sigil } from "./Sigil";
import "./overlay.css";

interface Hit {
  key: string;
  id: string | null;
  title: string;
  icon: string | null;
  snippet: string | null;
}

interface ServerResult {
  id: string;
  title: string;
  snippet: string;
}

export function QuickFind({ scope }: { scope: Scope }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // The editor takes Ctrl/Cmd+K itself when text is selected (to make a link).
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      setOpen((was) => !was);
    };
    const onAsk = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("josh-os:find", onAsk);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("josh-os:find", onAsk);
    };
  }, []);

  return open ? <FindPanel scope={scope} onClose={() => setOpen(false)} /> : null;
}

/** The words of a snippet with what was searched for picked out. */
function marked(text: string, query: string): ReactNode {
  const q = query.trim();
  if (q === "") return text;
  const at = text.toLowerCase().indexOf(q.toLowerCase());
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + q.length)}</mark>
      {text.slice(at + q.length)}
    </>
  );
}

function FindPanel({ onClose, scope }: { scope: Scope; onClose: () => void }) {
  const store = useStore();
  const notes = useCollection("note");
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [server, setServer] = useState<ServerResult[]>([]);
  const list = useRef<HTMLDivElement>(null);
  const q = query.trim();

  useEffect(() => {
    if (q.length < 2) {
      setServer([]);
      return;
    }
    const control = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal: control.signal })
        .then((res) => (res.ok ? (res.json() as Promise<{ results?: ServerResult[] }>) : null))
        .then((data) => {
          if (data && Array.isArray(data.results)) setServer(data.results);
        })
        .catch(() => {
          // Offline, or an older server: titles still work.
        });
    }, 140);
    return () => {
      clearTimeout(timer);
      control.abort();
    };
  }, [q]);

  const hits = useMemo(() => {
    const byId = new Map(server.map((result) => [result.id, result]));
    const out: Hit[] = findNotes(notes, q, q === "" ? 9 : 8).map((note) => {
      const snippet = byId.get(note.id)?.snippet ?? null;
      return {
        key: note.id,
        id: note.id,
        title: displayTitle(note),
        icon: note.icon,
        // Only worth showing when the words are really in the text.
        snippet: snippet && q !== "" && snippet.toLowerCase().includes(q.toLowerCase()) ? snippet : null,
      };
    });
    const seen = new Set(out.map((hit) => hit.id));
    for (const result of server) {
      if (seen.has(result.id) || out.length >= 16) continue;
      const note = store.get("note", result.id);
      if (!note) continue;
      out.push({ key: result.id, id: result.id, title: displayTitle(note), icon: note.icon, snippet: result.snippet || null });
    }
    if (q !== "") out.push({ key: "new", id: null, title: `New page “${q}”`, icon: null, snippet: null });
    return out;
  }, [notes, server, q, store]);

  useEffect(() => setIndex(0), [q]);
  useEffect(() => {
    list.current?.querySelector(".on")?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const choose = (hit: Hit | undefined, at: Element | null) => {
    if (!hit) return;
    onClose();
    if (hit.id) {
      openNote(hit.id);
      return;
    }
    const id = createPage(store, { title: q, scope });
    if (at) reward("decide", at);
    openNote(id, scope === "studio");
  };

  return (
    <div className="find-scrim" onPointerDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="glass find" role="dialog" aria-label="Find a page">
        <div className="find-box">
          <SearchIcon size={19} />
          <input
            autoFocus
            value={query}
            placeholder="Find a page, or name a new one"
            spellCheck={false}
            enterKeyHint="go"
            aria-label="Find"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setIndex((at) => (hits.length === 0 ? 0 : (at + 1) % hits.length));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setIndex((at) => (hits.length === 0 ? 0 : (at - 1 + hits.length) % hits.length));
              } else if (event.key === "Enter") {
                event.preventDefault();
                choose(hits[index], list.current?.querySelector(".on") ?? null);
              } else if (event.key === "Escape") {
                event.preventDefault();
                onClose();
              }
            }}
          />
          <kbd>esc</kbd>
        </div>
        <div className="find-list" ref={list} role="listbox">
          {q === "" && hits.length > 0 ? <div className="find-label">Recent</div> : null}
          {hits.map((hit, at) => (
            <button
              key={hit.key}
              type="button"
              role="option"
              aria-selected={at === index}
              className={at === index ? "find-hit on" : "find-hit"}
              data-reward={hit.id ? undefined : ""}
              onMouseMove={() => setIndex(at)}
              onClick={(event) => choose(hit, event.currentTarget)}
            >
              <span className="find-mark">{hit.id ? <Sigil name={hit.icon} size={18} /> : <PlusIcon size={18} />}</span>
              <span className="find-text">
                <span className="find-title">{hit.id ? marked(hit.title, q) : hit.title}</span>
                {hit.snippet ? <span className="find-snippet">{marked(hit.snippet, q)}</span> : null}
              </span>
            </button>
          ))}
          {hits.length === 0 ? <div className="find-none">No pages yet.</div> : null}
        </div>
      </div>
    </div>
  );
}

/** The one message at the bottom of the screen ("Removed … · Undo"). */
export function ToastView() {
  const toast = useToast();
  if (!toast) return null;
  return (
    <div className="toast glass" role="status" key={toast.id}>
      <span>{toast.text}</span>
      {toast.action ? (
        <button
          type="button"
          onClick={() => {
            toast.action?.run();
            hideToast();
          }}
        >
          {toast.action.label}
        </button>
      ) : null}
    </div>
  );
}
