import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Note } from "@josh-os/core";
import { useStore } from "../sync/react";
import { SearchIcon } from "../ui/icons";
import { isTouch, place, useDismiss, visibleBox } from "./float";
import { displayTitle } from "./model";
import { hasSigil, ICON_COLORS, NOTE_ICONS, readIcon, Sigil } from "./Sigil";

export function IconButton({ note, sidebar = false }: { note: Note; sidebar?: boolean }) {
  const store = useStore();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const has = hasSigil(note.icon);
  const label = sidebar ? `Change icon for ${displayTitle(note)}` : has ? "Change the icon" : "Add an icon";
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };

  return (
    <>
      <button
        type="button"
        ref={trigger}
        className={sidebar ? "tree-icon" : has ? "page-icon" : "page-icon-add"}
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={label}
        onClick={() => setOpen(!open)}
      >
        {sidebar || has ? <Sigil name={note.icon} size={sidebar ? 18 : 46} /> : "Add icon"}
      </button>
      {open && trigger.current && createPortal(
        <IconPicker
          anchor={trigger.current}
          value={note.icon}
          onClose={close}
          onPick={(icon) => {
            if (icon !== note.icon) store.set("note", note.id, { icon, editedAt: Date.now() });
            close();
          }}
        />,
        document.body,
      )}
    </>
  );
}

const columns = 7;
const arrows = new Map([["ArrowUp", -columns], ["ArrowDown", columns], ["ArrowLeft", -1], ["ArrowRight", 1]]);
const keywords: Record<string, string> = {
  "list-checks": "todo to do tasks checklist", megaphone: "marketing launch", "film-slate": "movie campaign",
  "chat-circle-dots": "message dialogue", "game-controller": "gaming", images: "photo picture poster",
  "rocket-launch": "space", lightbulb: "idea", folder: "project", archive: "box",
};

function IconPicker({ anchor, value, onClose, onPick }: {
  anchor: HTMLButtonElement;
  value: string | null;
  onClose: () => void;
  onPick: (icon: string | null) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const current = readIcon(value);
  const [color, setColor] = useState(current?.color);
  const [query, setQuery] = useState("");
  const search = query.trim().toLowerCase().replaceAll("-", " ");
  const icons = NOTE_ICONS.filter((name) => `${name.replaceAll("-", " ")} ${keywords[name] ?? ""}`.includes(search));
  const grid = useRef<HTMLDivElement>(null);
  const colored = (name: string) => color ? `${name}:${color}` : name;
  useDismiss(ref, true, onClose, anchor);
  useLayoutEffect(() => {
    const position = () => {
      const menu = ref.current;
      if (!menu) return;
      const box = visibleBox();
      menu.style.maxHeight = `min(416px, ${box.bottom - box.top - 16}px)`;
      place(menu, anchor.getBoundingClientRect());
    };
    position();
    window.visualViewport?.addEventListener("resize", position);
    return () => window.visualViewport?.removeEventListener("resize", position);
  }, [anchor]);

  return (
    <div className="nt-menu icon-picker" role="dialog" aria-label="Page icon" ref={ref}>
      <label className="icon-search">
        <SearchIcon size={17} />
        <input
          type="search"
          placeholder="Search icons"
          aria-label="Search icons"
          autoFocus={!isTouch()}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter" && icons[0]) onPick(colored(icons[0]));
            if (event.key === "ArrowDown") {
              event.preventDefault();
              grid.current?.querySelector("button")?.focus();
            }
          }}
        />
      </label>
      <div className="icon-palette" role="group" aria-label="Icon color">
        {[undefined, ...ICON_COLORS].map((tone) => (
          <button
            key={tone ?? "auto"}
            type="button"
            aria-label={tone ?? "Original colors"}
            title={tone ?? "Original colors"}
            aria-pressed={tone === color}
            onClick={() => setColor(tone)}
          >
            <span style={{ background: tone ? `var(--icon-${tone})` : undefined }} />
          </button>
        ))}
      </div>
      <div
        className="icon-grid"
        key={search}
        ref={grid}
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
      >
        {icons.map((name, index) => (
          <button
            key={name}
            type="button"
            title={name.replaceAll("-", " ")}
            aria-label={name.replaceAll("-", " ")}
            aria-pressed={current?.name === name}
            className="icon-cell"
            tabIndex={index === 0 ? 0 : -1}
            onKeyDown={(event) => {
              const step = arrows.get(event.key);
              if (!step) return;
              event.preventDefault();
              const next = grid.current?.children[index + step];
              if (next instanceof HTMLButtonElement) next.focus();
            }}
            onClick={() => onPick(colored(name))}
          >
            <Sigil name={colored(name)} size={24} />
          </button>
        ))}
        {!icons.length && <p role="status">No icons found</p>}
      </div>
      {current && (
        <div className="icon-footer">
          <button type="button" onClick={() => onPick(null)}>Remove icon</button>
          {color !== current.color && (
            <button type="button" onClick={() => onPick(colored(current.name))}>
              <Sigil name={colored(current.name)} /> Apply color
            </button>
          )}
        </div>
      )}
    </div>
  );
}
