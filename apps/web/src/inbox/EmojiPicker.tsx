import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Emoji, EmojiMartData } from "@emoji-mart/data";
import { isTouch, place, useDismiss, visibleBox } from "../notes/float";
import { ChevronIcon, SearchIcon } from "../ui/icons";
import "./emoji.css";

const categories: Record<string, string> = {
  quick: "Quick picks", people: "Smileys & people", nature: "Animals & nature", foods: "Food & drink",
  activity: "Activities", places: "Travel & places", objects: "Objects", symbols: "Symbols", flags: "Flags",
};
const quick = [
  "+1", "heart", "joy", "sob", "blush", "fire", "pray",
  "grinning", "laughing", "sweat_smile", "rolling_on_the_floor_laughing", "wink", "heart_eyes", "kissing_heart",
  "melting_face", "slightly_smiling_face", "upside_down_face", "sunglasses", "smirk", "thinking_face", "face_with_rolling_eyes",
  "hugging_face", "pleading_face", "smiling_face_with_3_hearts", "scream", "angry", "skull", "weary",
  "wave", "clap", "muscle", "ok_hand", "crossed_fingers", "raised_hands", "eyes",
  "tada", "sparkles", "100", "white_check_mark", "rocket", "birthday", "sparkling_heart",
];
const tones = ["Default", "Light", "Medium-light", "Medium", "Medium-dark", "Dark"];
const columns = 7;

function matches(data: EmojiMartData, category: string, query: string, recent: string[]) {
  if (!query) {
    const ids = category === "quick" ? [...new Set([...recent, ...quick])].slice(0, quick.length)
      : data.categories.find(c => c.id === category)!.emojis;
    return ids.map(id => data.emojis[id]!);
  }
  const words = query.split(/\s+/);
  const rank = (emoji: Emoji) => {
    const name = emoji.name.toLowerCase();
    if (emoji.id === query || name === query || emoji.skins[0]!.native === query) return 0;
    if (name.startsWith(query)) return 1;
    if (name.includes(query)) return 2;
    return 3;
  };
  return Object.values(data.emojis).filter(emoji => {
    const terms = [emoji.name, emoji.id, ...emoji.keywords, emoji.skins[0]!.native].join(" ").toLowerCase();
    return words.every(word => terms.includes(word));
  }).sort((a, b) => rank(a) - rank(b));
}

type ReactionMode = { mine?: string; remove?(): void };

export function EmojiButton({ disabled, onPick, reaction }: {
  disabled: boolean; onPick(emoji: string): void; reaction?: ReactionMode;
}) {
  const label = reaction ? (reaction.mine ? "Change reaction" : "React to message") : "Insert emoji";
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);
  const [tone, setTone] = useState(0);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);

  return <>
    <button type="button" ref={trigger} className="ib-attach ib-emoji" disabled={disabled}
      title={label} aria-label={label} aria-haspopup="dialog" aria-expanded={open}
      aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
        <circle cx="12" cy="12" r="9" /><path d="M9 10h.01M15 10h.01M8.5 14a4 4 0 0 0 7 0" />
      </svg>
    </button>
    {open && !disabled && trigger.current && createPortal(
      <EmojiPicker reaction={reaction} id={id} anchor={trigger.current} recent={recent} tone={tone} setTone={setTone}
        close={() => {
          setOpen(false);
          trigger.current?.focus({ preventScroll: true });
        }}
        pick={(emoji) => {
          setRecent([emoji.id, ...recent.filter(key => key !== emoji.id)].slice(0, columns));
          setOpen(false);
          onPick((emoji.skins[tone] ?? emoji.skins[0]!).native);
        }} />,
      document.body,
    )}
  </>;
}

function EmojiPicker({ id, anchor, recent, tone, setTone, close, pick, reaction }: {
  reaction?: ReactionMode;
  id: string;
  anchor: HTMLButtonElement;
  recent: string[];
  tone: number;
  setTone(value: number): void;
  close(): void;
  pick(emoji: Emoji): void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const toneSelect = useRef<HTMLSelectElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [data, setData] = useState<EmojiMartData | null>(null);
  const [failed, setFailed] = useState(false);
  const [category, setCategory] = useState("quick");
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const results = data ? matches(data, category, term, recent) : [];

  useEffect(() => {
    void import("@emoji-mart/data/sets/15/native.json").then(module => setData(module.default), () => setFailed(true));
  }, []);
  useDismiss(panel, true, close, anchor);
  useLayoutEffect(() => {
    const menu = panel.current!;
    const position = (event?: Event) => {
      if (event?.target instanceof Node && menu.contains(event.target)) return;
      const box = visibleBox();
      const rect = anchor.getBoundingClientRect();
      // Leave the draft visible when there's room for at least two rows.
      const available = box.bottom - box.top - 16;
      const beside = Math.max(rect.top - box.top, box.bottom - rect.bottom) - 14;
      menu.style.maxHeight = (beside >= 200 ? Math.min(available, beside) : available) + "px";
      menu.style.maxWidth = (box.right - box.left - 16) + "px";
      place(menu, { left: rect.right - menu.offsetWidth, top: rect.top, bottom: rect.bottom });
    };
    position();
    (isTouch() ? menu : search.current)?.focus({ preventScroll: true });
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    window.visualViewport?.addEventListener("resize", position);
    window.visualViewport?.addEventListener("scroll", position);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      window.visualViewport?.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("scroll", position);
    };
  }, [anchor]);

  return (
    <div className="ib-picker" role="dialog" id={id} aria-label={reaction ? "Send a reaction" : "Emoji"} tabIndex={-1} ref={panel}
      onKeyDown={event => {
        // Tab out of the portal in the composer's normal tab order.
        if (event.key !== "Tab") return;
        const first = event.target === search.current || event.target === panel.current;
        const last = results.length ? grid.current?.contains(event.target as Node) : event.target === toneSelect.current;
        if (event.shiftKey ? first : last) close();
      }}>
      {reaction && <div className="ib-react-caption">
        <span>{reaction.mine ? "Change reaction" : "Send a reaction"}</span>
        {reaction.mine && <button type="button" className="ib-quiet" onClick={() => {
          close();
          reaction.remove?.();
        }}>Remove {reaction.mine}</button>}
      </div>}
      <div className="ib-emoji-row">
        <label>
          <SearchIcon size={17} />
          <input ref={search} type="search" placeholder="Search emoji" aria-label="Search emoji"
            autoComplete="off" enterKeyHint="search" value={query} onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter" && results[0]) {
                event.preventDefault();
                pick(results[0]);
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                grid.current?.querySelector("button")?.focus();
              }
            }} />
        </label>
        <button type="button" aria-label="Close emoji picker" onClick={close}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
            <path d="m6 6 12 12M6 18 18 6" />
          </svg>
        </button>
      </div>
      <div className="ib-emoji-row">
        {term ? <span role="status">{results.length} {results.length === 1 ? "result" : "results"}</span> :
          <label>
            {categories[category]} <ChevronIcon size={15} />
            <select aria-label="Emoji category" value={category} onChange={event => setCategory(event.target.value)}>
              {Object.entries(categories).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
            </select>
          </label>}
        <label title="Skin tone">
          <span aria-hidden>{data?.emojis.wave!.skins[tone]!.native ?? "👋"}</span> <ChevronIcon size={15} />
          <select ref={toneSelect} aria-label="Skin tone" value={tone} onChange={event => setTone(Number(event.target.value))}>
            {tones.map((name, index) => <option key={name} value={index}>{data?.emojis.wave!.skins[index]!.native} {name}</option>)}
          </select>
        </label>
      </div>
      <div className="ib-emoji-grid" key={category + ":" + term} ref={grid} role="group" aria-label="Emoji choices"
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {results.map((emoji, index) => {
          const skin = emoji.skins[tone];
          const label = tone && skin ? `${emoji.name}, ${tones[tone]} skin tone` : emoji.name;
          return <button key={emoji.id} type="button" title={label} aria-label={label} tabIndex={index === 0 ? 0 : -1}
            onClick={() => pick(emoji)} onKeyDown={event => {
              const next = { ArrowUp: index - columns, ArrowDown: index + columns, ArrowLeft: index - 1,
                ArrowRight: index + 1, Home: 0, End: results.length - 1 }[event.key];
              if (next === undefined) return;
              event.preventDefault();
              if (next < 0 && event.key === "ArrowUp") search.current?.focus();
              else (grid.current?.children[next] as HTMLButtonElement | undefined)?.focus();
            }}>
            {(skin ?? emoji.skins[0]!).native}
          </button>;
        })}
        {!results.length && <p role="status">{failed ? "Couldn’t load emoji. Try reopening the picker." :
          data ? "No emoji found" : "Loading emoji…"}</p>}
      </div>
    </div>
  );
}
