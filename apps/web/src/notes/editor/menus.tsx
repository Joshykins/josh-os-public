// The editor's menus: the one that opens as you type "/", "@" or "[[", the
// bar over a selection, the menu behind a block's grip, the little bar over
// a table, and the bar that rides above a phone's keyboard.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Editor } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import { BubbleMenu, useEditorState } from "@tiptap/react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  BulletsIcon,
  CopyIcon,
  IndentIcon,
  KeyboardDownIcon,
  LinkIcon,
  OutdentIcon,
  PlusIcon,
  RedoIcon,
  TodoIcon,
  TrashIcon,
  UndoIcon,
} from "../../ui/icons";
import { isTouch, MenuRow, place, useDismiss } from "../float";
import { Sigil } from "../Sigil";
import type { BlockMenuRequest } from "./DragHandle";
import { canTurn, deleteUnit, duplicateUnit, kindAt, KINDS, moveUnit, selectUnit, turnInto, unitAtSelection, type Kind } from "./commands";
import type { PickerStore } from "./pickers";

// --- the menu that opens as you type -----------------------------------------------

export function PickerMenu({ store }: { store: PickerStore }) {
  const view = useSyncExternalStore(store.subscribe, store.get);
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !view?.rect) return;
    place(el, view.rect);
    el.querySelector(".on")?.scrollIntoView({ block: "nearest" });
  }, [view]);

  if (!view) return null;
  return createPortal(
    <div ref={ref} className="nt-menu nt-picker" role="listbox" onMouseDown={(event) => event.preventDefault()}>
      {view.items.map((item, index) => (
        <button
          key={item.key}
          type="button"
          role="option"
          aria-selected={index === view.index}
          className={index === view.index ? "nt-menu-item on" : "nt-menu-item"}
          onMouseMove={() => store.setIndex(index)}
          onClick={() => view.choose(item)}
        >
          <span className="nt-menu-mark">{item.icon !== undefined ? <Sigil name={item.icon} size={17} /> : item.mark}</span>
          <span className="nt-menu-text">
            <span className="nt-menu-title">{item.title}</span>
            {item.hint ? <span className="nt-menu-hint">{item.hint}</span> : null}
          </span>
        </button>
      ))}
    </div>,
    document.body,
  );
}

// --- the menu behind a block's grip --------------------------------------------------

export function BlockMenu({ editor, request, onClose }: { editor: Editor; request: BlockMenuRequest | null; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, request !== null, onClose);

  useLayoutEffect(() => {
    if (ref.current && request) place(ref.current, request.rect);
  }, [request]);

  if (!request) return null;
  const unit = { from: request.from, to: request.to };
  const act = (run: () => void) => () => {
    run();
    onClose();
  };
  return createPortal(
    <div ref={ref} className="nt-menu nt-block-menu" role="menu">
      {canTurn(editor, unit) ? (
        <>
          <div className="nt-menu-label">Turn into</div>
          <div className="nt-kinds">
            {KINDS.map((kind) => (
              <button
                key={kind.key}
                type="button"
                className="nt-kind-btn"
                onClick={act(() => {
                  selectUnit(editor, unit);
                  turnInto(editor, kind.key);
                })}
              >
                {kind.label}
              </button>
            ))}
          </div>
          <div className="nt-menu-rule" />
        </>
      ) : null}
      <MenuRow icon={<CopyIcon size={17} />} label="Duplicate" keys="Ctrl D" onClick={act(() => duplicateUnit(editor, unit))} />
      <MenuRow icon={<ArrowUpIcon size={17} />} label="Move up" keys="Ctrl ⇧ ↑" onClick={act(() => moveUnit(editor, unit, "up"))} />
      <MenuRow icon={<ArrowDownIcon size={17} />} label="Move down" keys="Ctrl ⇧ ↓" onClick={act(() => moveUnit(editor, unit, "down"))} />
      <div className="nt-menu-rule" />
      <MenuRow icon={<TrashIcon size={17} />} label="Delete" danger onClick={act(() => deleteUnit(editor, unit))} />
    </div>,
    document.body,
  );
}

// --- the bar over a selection --------------------------------------------------------

/** "example.com" means https://example.com; paths and full addresses are kept. */
function normalizeHref(value: string): string {
  const href = value.trim();
  if (href === "" || /^[a-z][a-z0-9+.-]*:/i.test(href) || /^[/#]/.test(href)) return href;
  return /^[^\s/]+\.[^\s/]+/.test(href) ? `https://${href}` : href;
}

export function SelectionBar({ editor }: { editor: Editor }) {
  const [mode, setMode] = useState<"marks" | "link" | "kind">("marks");
  const [href, setHref] = useState("");
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      strike: e.isActive("strike"),
      code: e.isActive("code"),
      link: e.isActive("link"),
      kind: kindAt(e),
    }),
  });

  const openLink = () => {
    setHref((editor.getAttributes("link").href as string | undefined) ?? "");
    setMode("link");
  };
  const openLinkRef = useRef(openLink);
  openLinkRef.current = openLink;

  // Ctrl/Cmd+K over a selection asks for the link box.
  useEffect(() => {
    const dom = editor.view.dom;
    const on = () => openLinkRef.current();
    dom.addEventListener("nt-link", on);
    return () => dom.removeEventListener("nt-link", on);
  }, [editor]);

  const applyLink = () => {
    const next = normalizeHref(href);
    const chain = editor.chain().focus().extendMarkRange("link");
    if (next === "") chain.unsetLink().run();
    else chain.setLink({ href: next }).run();
    setMode("marks");
  };

  const mark = (label: string, on: boolean, run: () => void, child: ReactNode, keys: string) => (
    <button
      type="button"
      aria-label={label}
      aria-pressed={on}
      title={`${label} · ${keys}`}
      className={on ? "nt-bubble-btn on" : "nt-bubble-btn"}
      onMouseDown={(event) => event.preventDefault()}
      onClick={run}
    >
      {child}
    </button>
  );

  return (
    <BubbleMenu
      editor={editor}
      className="nt-bubble"
      tippyOptions={{ duration: 120, placement: "top", maxWidth: "none", onHidden: () => setMode("marks") }}
      shouldShow={({ editor: e, state: s, from, to }) => {
        if (!e.isEditable || isTouch()) return false;
        const { selection } = s;
        if (selection.empty || selection instanceof NodeSelection || e.isActive("codeBlock")) return false;
        return s.doc.textBetween(from, to, " ").trim().length > 0;
      }}
    >
      {mode === "link" ? (
        <form
          className="nt-bubble-link"
          onSubmit={(event) => {
            event.preventDefault();
            applyLink();
          }}
        >
          <LinkIcon size={16} />
          <input
            autoFocus
            value={href}
            placeholder="Paste or type a link"
            spellCheck={false}
            onChange={(event) => setHref(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                setMode("marks");
                editor.commands.focus();
              }
            }}
          />
          <button type="submit" className="nt-bubble-btn text">
            {href.trim() === "" && state.link ? "Remove" : "Done"}
          </button>
        </form>
      ) : mode === "kind" ? (
        <div className="nt-bubble-kinds">
          {KINDS.map((kind) => (
            <button
              key={kind.key}
              type="button"
              className={kind.key === state.kind ? "nt-menu-item on" : "nt-menu-item"}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                turnInto(editor, kind.key);
                setMode("marks");
              }}
            >
              <span className="nt-menu-title">{kind.label}</span>
            </button>
          ))}
        </div>
      ) : (
        <>
          <button
            type="button"
            className="nt-bubble-btn text"
            title="Turn into"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setMode("kind")}
          >
            {KINDS.find((kind) => kind.key === state.kind)?.label ?? "Text"}
            <span className="nt-caret" aria-hidden />
          </button>
          <span className="nt-bubble-rule" />
          {mark("Bold", state.bold, () => editor.chain().focus().toggleBold().run(), <b>B</b>, "Ctrl B")}
          {mark("Italic", state.italic, () => editor.chain().focus().toggleItalic().run(), <i>I</i>, "Ctrl I")}
          {mark("Strikethrough", state.strike, () => editor.chain().focus().toggleStrike().run(), <s>S</s>, "Ctrl ⇧ S")}
          {mark("Code", state.code, () => editor.chain().focus().toggleCode().run(), <span className="nt-mono">{"<>"}</span>, "Ctrl E")}
          {mark("Link", state.link, openLink, <LinkIcon size={16} />, "Ctrl K")}
        </>
      )}
    </BubbleMenu>
  );
}

// --- the bar over a table ------------------------------------------------------------

export function TableBar({ editor }: { editor: Editor }) {
  // Where the table under the caret sits inside the editor's box, or null.
  const at = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      if (!e.isActive("table") || !e.isFocused) return null;
      const { $from } = e.state.selection;
      for (let depth = $from.depth; depth > 0; depth--) {
        if ($from.node(depth).type.name !== "table") continue;
        const dom = e.view.nodeDOM($from.before(depth));
        const parent = e.view.dom.parentElement;
        if (!(dom instanceof HTMLElement) || !parent) return null;
        const box = dom.getBoundingClientRect();
        const base = parent.getBoundingClientRect();
        return { top: Math.round(box.top - base.top), left: Math.round(box.left - base.left) };
      }
      return null;
    },
  });
  if (!at) return null;
  const run = (command: (chain: ReturnType<Editor["chain"]>) => ReturnType<Editor["chain"]>) => () => command(editor.chain().focus()).run();
  const button = (label: string, onClick: () => void) => (
    <button type="button" className="nt-table-btn" onMouseDown={(event) => event.preventDefault()} onClick={onClick}>
      {label}
    </button>
  );
  return (
    <div className="nt-table-bar" style={{ top: at.top, left: at.left }} contentEditable={false}>
      {button("+ Row", run((c) => c.addRowAfter()))}
      {button("+ Column", run((c) => c.addColumnAfter()))}
      {button("− Row", run((c) => c.deleteRow()))}
      {button("− Column", run((c) => c.deleteColumn()))}
      {button("Remove table", run((c) => c.deleteTable()))}
    </div>
  );
}

// --- the bar above a phone's keyboard ------------------------------------------------

const HEADING_CYCLE: Record<Kind, Kind> = {
  text: "h1",
  h1: "h2",
  h2: "h3",
  h3: "text",
  bullet: "h1",
  ordered: "h1",
  todo: "h1",
  quote: "h1",
  code: "text",
};

export function MobileBar({ editor }: { editor: Editor }) {
  const [shown, setShown] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({ bold: e.isActive("bold"), italic: e.isActive("italic"), kind: kindAt(e) }),
  });

  useEffect(() => {
    if (!isTouch()) return;
    let timer = 0;
    const onFocus = () => {
      clearTimeout(timer);
      setShown(true);
    };
    // A beat, so a tap that moves focus within the page doesn't flicker the bar.
    const onBlur = () => {
      timer = window.setTimeout(() => setShown(false), 120);
    };
    editor.on("focus", onFocus);
    editor.on("blur", onBlur);
    if (editor.isFocused) setShown(true);
    return () => {
      clearTimeout(timer);
      editor.off("focus", onFocus);
      editor.off("blur", onBlur);
    };
  }, [editor]);

  // Sit on top of the keyboard: the visible part of the screen ends there.
  useEffect(() => {
    if (!shown) return;
    const vv = window.visualViewport;
    const update = () => {
      const el = ref.current;
      if (!el) return;
      const covered = vv ? Math.max(0, innerHeight - vv.height - vv.offsetTop) : 0;
      el.style.bottom = `${covered}px`;
    };
    update();
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    return () => {
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
    };
  }, [shown]);

  if (!shown) return null;

  const button = (label: string, run: () => void, child: ReactNode, on = false) => (
    <button
      key={label}
      type="button"
      aria-label={label}
      className={on ? "nt-mobile-btn on" : "nt-mobile-btn"}
      // Keep the keyboard up: the press must not take focus from the note.
      onPointerDown={(event) => event.preventDefault()}
      onClick={run}
    >
      {child}
    </button>
  );
  const chain = () => editor.chain().focus();
  const move = (direction: "up" | "down") => {
    const unit = unitAtSelection(editor);
    if (unit) moveUnit(editor, unit, direction);
  };
  const openBlocks = () => {
    const { $from } = editor.state.selection;
    const before = $from.parent.textBetween(Math.max(0, $from.parentOffset - 1), $from.parentOffset, undefined, " ");
    chain()
      .insertContent(before === "" || before === " " ? "/" : " /")
      .run();
  };

  return createPortal(
    <div ref={ref} className="nt-mobile-bar" role="toolbar" aria-label="Formatting">
      {button("Add a block", openBlocks, <PlusIcon size={20} />)}
      {button("To-do", () => chain().toggleTaskList().run(), <TodoIcon size={20} />, state.kind === "todo")}
      {button("Bullets", () => chain().toggleBulletList().run(), <BulletsIcon size={20} />, state.kind === "bullet")}
      {button(
        "Heading",
        () => turnInto(editor, HEADING_CYCLE[state.kind]),
        <span className="nt-mobile-letter">{state.kind === "h1" || state.kind === "h2" || state.kind === "h3" ? state.kind.toUpperCase() : "H"}</span>,
        state.kind === "h1" || state.kind === "h2" || state.kind === "h3",
      )}
      {button("Bold", () => chain().toggleBold().run(), <b className="nt-mobile-letter">B</b>, state.bold)}
      {button("Italic", () => chain().toggleItalic().run(), <i className="nt-mobile-letter">I</i>, state.italic)}
      {button(
        "Move out",
        () => {
          if (!editor.commands.liftListItem("taskItem")) editor.commands.liftListItem("listItem");
        },
        <OutdentIcon size={20} />,
      )}
      {button(
        "Move in",
        () => {
          if (!editor.commands.sinkListItem("taskItem")) editor.commands.sinkListItem("listItem");
        },
        <IndentIcon size={20} />,
      )}
      {button("Move up", () => move("up"), <ArrowUpIcon size={20} />)}
      {button("Move down", () => move("down"), <ArrowDownIcon size={20} />)}
      {button("Undo", () => chain().undo().run(), <UndoIcon size={20} />)}
      {button("Redo", () => chain().redo().run(), <RedoIcon size={20} />)}
      {button("Hide keyboard", () => editor.commands.blur(), <KeyboardDownIcon size={20} />)}
    </div>,
    document.body,
  );
}
