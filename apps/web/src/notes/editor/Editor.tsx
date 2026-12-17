// The note editor. Typing touches only this component: nothing above it
// re-renders per keystroke, the Markdown is only written out once typing
// pauses, and what it saves never comes back in as a change.
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { Extension, type Editor, type Range } from "@tiptap/core";
import Placeholder from "@tiptap/extension-placeholder";
import { TextSelection } from "@tiptap/pm/state";
import { EditorContent, useEditor } from "@tiptap/react";
import { NOTE_HREF } from "@josh-os/core";
import { useStore } from "../../sync/react";
import { newRecipe } from "../../tasks/actions";
import { reward } from "../../ui/feedback";
import { createPage, openNote } from "../actions";
import { isBareUrl, videoEmbed } from "../embeds";
import { displayTitle, matchScore, noteHref } from "../model";
import { LanguageList } from "./blocks/CodeBlock";
import { duplicateUnit, findBlocks, moveUnit, unitAtSelection } from "./commands";
import { NoteDragHandle, type BlockMenuRequest } from "./DragHandle";
import { ClickBelow, contentExtensions, getMarkdown, TabIndent } from "./extensions";
import { insertFiles } from "./insertFiles";
import { BlockMenu, MobileBar, PickerMenu, SelectionBar, TableBar } from "./menus";
import { pickerExtension, PickerStore, type PickerItem } from "./pickers";

export interface NoteEditorHandle {
  /** Puts the caret at the start of the text. */
  focusStart(): void;
  /** Puts the caret at the end of the text. */
  focusEnd(): void;
  /** Saves now whatever is waiting to be saved. */
  flush(): void;
}

/** Saved this long after the last keystroke… */
const SAVE_MS = 500;
/** …and at least this often while typing never stops. */
const SAVE_MAX_MS = 4000;
/** How often, at most, typing stamps the page's card as edited (each stamp wakes the library). */
const TOUCH_MS = 15_000;

const BlockKeys = Extension.create({
  name: "blockKeys",
  addKeyboardShortcuts() {
    const move = (direction: "up" | "down") => () => {
      const unit = unitAtSelection(this.editor);
      if (unit) moveUnit(this.editor, unit, direction);
      return true;
    };
    return {
      "Mod-Shift-ArrowUp": move("up"),
      "Mod-Shift-ArrowDown": move("down"),
      "Mod-d": () => {
        const unit = unitAtSelection(this.editor);
        if (unit) duplicateUnit(this.editor, unit);
        return true;
      },
    };
  },
});

function insertPageLink(editor: Editor, range: Range, id: string, title: string): void {
  editor
    .chain()
    .focus()
    .insertContentAt(range, [
      { type: "text", text: title, marks: [{ type: "link", attrs: { href: noteHref(id) } }] },
      { type: "text", text: " " },
    ])
    .run();
}

export function NoteEditor({
  noteId,
  remote,
  reading = false,
  onLeaveUp,
  handle,
}: {
  noteId: string;
  /** The note's Markdown as the store has it now. */
  remote: string;
  reading?: boolean;
  /** The caret went up out of the first line. */
  onLeaveUp: () => void;
  handle?: Ref<NoteEditorHandle>;
}) {
  const store = useStore();
  const picker = useMemo(() => new PickerStore(), []);
  const [menu, setMenu] = useState<BlockMenuRequest | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const leaveUp = useRef(onLeaveUp);
  leaveUp.current = onLeaveUp;

  const sync = useRef({
    /** Edits made here that haven't been written out yet. */
    dirty: false,
    /** The Markdown last read from, or written to, the store. */
    lastKnown: remote,
    /** True while content is being put in from outside: those changes aren't edits. */
    quiet: false,
    timer: 0,
    dirtySince: 0,
    touchedAt: 0,
    touchOwed: false,
  });

  /** Pages that answer what was typed after "@" or "[[". */
  const pageItems = (query: string, brackets: boolean): PickerItem[] => {
    if (/^\s/.test(query)) return [];
    const q = query.replace(/\]+$/, "").trim();
    if (q.length > 60) return [];
    const spaced = /\s/.test(q);
    const notes = store.list("note").filter((note) => note.id !== noteId);
    const found =
      q === ""
        ? [...notes].sort((a, b) => b.editedAt - a.editedAt).slice(0, 7)
        : notes
            .map((note) => ({ note, score: matchScore(displayTitle(note), q) }))
            // A phrase must really be in the title; loose letter-matching is for single words.
            .filter((hit) => hit.score >= (spaced ? 30 : 10))
            .sort((a, b) => b.score - a.score || b.note.editedAt - a.note.editedAt)
            .slice(0, 7)
            .map((hit) => hit.note);
    const items: PickerItem[] = found.map((note) => ({
      key: note.id,
      title: displayTitle(note),
      icon: note.icon,
      run: (editor, range) => insertPageLink(editor, range, note.id, displayTitle(note)),
    }));
    if (brackets && q.toLowerCase() === "toc") {
      items.unshift({
        key: "toc",
        title: "Contents",
        hint: "This page's headings",
        mark: "≡",
        run: (editor, range) => editor.chain().focus().deleteRange(range).insertContent({ type: "toc" }).run(),
      });
    }
    const exists = found.some((note) => note.title.trim().toLowerCase() === q.toLowerCase());
    if (q !== "" && !exists && (brackets || !spaced)) {
      items.push({
        key: "new",
        title: `New page “${q}”`,
        hint: "Made inside this page",
        mark: "+",
        run: (editor, range) => {
          const id = createPage(store, { parentId: noteId, title: q });
          insertPageLink(editor, range, id, q);
          const caret = editor.view.coordsAtPos(editor.state.selection.from);
          reward("decide", { x: caret.left, y: caret.top });
        },
      });
    }
    return items;
  };

  const extensions = useMemo(
    () => [
      ...contentExtensions({
        recipeTitle: (id) => {
          const task = store.get("task", id);
          return task && task.recipe ? task.title : null;
        },
      }),
      Placeholder.configure({
        showOnlyCurrent: true,
        placeholder: ({ node }) =>
          node.type.name === "heading" ? `Heading ${node.attrs.level as number}` : node.type.name === "paragraph" ? "Write, or press / for blocks" : "",
      }),
      TabIndent,
      ClickBelow,
      BlockKeys,
      NoteDragHandle.configure({ onMenu: (request) => setMenu(request) }),
      pickerExtension({
        name: "blockPicker",
        char: "/",
        allowSpaces: false,
        store: picker,
        items: (query) =>
          findBlocks(query).map((block) => ({
            key: block.key,
            title: block.title,
            hint: block.hint,
            mark: block.mark,
            run: (editor, range) => {
              block.run(editor, range, { newRecipe: () => newRecipe(store, noteId) });
              if (block.key === "recipe") {
                const caret = editor.view.coordsAtPos(editor.state.selection.from);
                reward("decide", { x: caret.left, y: caret.top });
              }
            },
          })),
      }),
      pickerExtension({ name: "mentionPicker", char: "@", allowSpaces: true, store: picker, items: (query) => pageItems(query, false) }),
      pickerExtension({ name: "bracketPicker", char: "[[", allowSpaces: true, store: picker, items: (query) => pageItems(query, true) }),
    ],
    // Built once per editor; everything inside reads live values through refs or the store.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const save = () => {
    const state = sync.current;
    clearTimeout(state.timer);
    const editor = editorRef.current;
    if (!state.dirty || !editor || editor.isDestroyed) return;
    state.dirty = false;
    // A page removed while open must not be brought back by its own last save.
    if (!store.get("note", noteId)) return;
    const markdown = getMarkdown(editor);
    if (markdown === state.lastKnown) return;
    state.lastKnown = markdown;
    const now = Date.now();
    store.set("noteBody", noteId, { markdown, editedAt: now });
    if (now - state.touchedAt >= TOUCH_MS) {
      state.touchedAt = now;
      state.touchOwed = false;
      store.set("note", noteId, { editedAt: now });
    } else {
      state.touchOwed = true;
    }
  };

  /** Saves, and settles the page's "edited" stamp: for leaving the page or the app. */
  const flush = () => {
    save();
    const state = sync.current;
    if (state.touchOwed && store.get("note", noteId)) {
      state.touchOwed = false;
      state.touchedAt = Date.now();
      store.set("note", noteId, { editedAt: state.touchedAt });
    }
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  const flushSave = useRef(save);
  flushSave.current = save;

  const openHref = (href: string): void => {
    const path = href.split(/[?#]/)[0]!;
    const note = path.match(NOTE_HREF);
    if (note && store.get("note", note[1]!)) {
      flushRef.current();
      openNote(note[1]!);
    } else if (/^(https?:|mailto:|tel:)/i.test(href) || href.startsWith("/")) {
      window.open(href, "_blank", "noopener");
    }
  };

  const editor = useEditor(
    {
      extensions,
      content: remote,
      editable: !reading,
      shouldRerenderOnTransaction: false,
      editorProps: {
        attributes: { class: "ld-note", spellcheck: "true" },
        handleKeyDown: (view, event) => {
          const mod = event.metaKey || event.ctrlKey;
          if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "k") {
            // With nothing selected, Ctrl/Cmd+K is the app's quick find.
            if (view.state.selection.empty) return false;
            view.dom.dispatchEvent(new CustomEvent("nt-link"));
            return true;
          }
          if (mod || event.altKey || event.shiftKey || picker.get()) return false;
          const { selection, doc } = view.state;
          if (!selection.empty) return false;
          if (event.key === "ArrowUp") {
            const first = TextSelection.atStart(doc).$from;
            if (first.parent.isTextblock && selection.$from.start() === first.start() && view.endOfTextblock("up")) {
              leaveUp.current();
              return true;
            }
          }
          if (event.key === "Backspace" && doc.childCount === 1) {
            const only = doc.firstChild!;
            if (only.type.name === "paragraph" && only.content.size === 0) {
              leaveUp.current();
              return true;
            }
          }
          return false;
        },
        handleClick: (view, _pos, event) => {
          const anchor = (event.target as Element | null)?.closest?.("a[href]");
          if (!anchor || !view.dom.contains(anchor) || anchor.closest(".nt-block")) return false;
          openHref(anchor.getAttribute("href") ?? "");
          return true;
        },
        handlePaste: (view, event) => {
          const instance = editorRef.current;
          const data = event.clipboardData;
          if (!instance || !data) return false;
          const text = data.getData("text/plain").trim();
          const files = [...data.files];
          if (files.length > 0 && text === "") {
            event.preventDefault();
            insertFiles(instance, files);
            return true;
          }
          const { selection } = view.state;
          if (text === "" || !isBareUrl(text) || !selection.empty) return false;
          const parent = selection.$from.parent;
          // A video's address pasted on an empty line becomes the player.
          if (videoEmbed(text) && selection.$from.depth === 1 && parent.type.name === "paragraph" && parent.content.size === 0) {
            instance.chain().focus().insertContent({ type: "embed", attrs: { url: text, title: "" } }).run();
            return true;
          }
          // A link to one of your own pages comes in under the page's name.
          const id = text.split(/[?#]/)[0]!.match(NOTE_HREF)?.[1] ?? text.match(/#\/notes\/([A-Za-z0-9_-]+)$/)?.[1];
          const note = id ? store.get("note", id) : null;
          if (note && parent.type.name !== "codeBlock") {
            insertPageLink(instance, { from: selection.from, to: selection.to }, note.id, displayTitle(note));
            return true;
          }
          return false;
        },
        handleDrop: (view, event, _slice, moved) => {
          const instance = editorRef.current;
          const files = [...(event.dataTransfer?.files ?? [])];
          if (!instance || moved || files.length === 0) return false;
          event.preventDefault();
          const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
          insertFiles(instance, files, at);
          return true;
        },
      },
      onUpdate: ({ transaction }) => {
        const state = sync.current;
        if (state.quiet || !transaction.docChanged) return;
        const now = Date.now();
        if (!state.dirty) {
          state.dirty = true;
          state.dirtySince = now;
        }
        clearTimeout(state.timer);
        state.timer = window.setTimeout(() => flushSave.current(), Math.max(0, Math.min(SAVE_MS, state.dirtySince + SAVE_MAX_MS - now)));
      },
    },
    [],
  );
  editorRef.current = editor;
  useEffect(() => {
    if (editor && !editor.isDestroyed) editor.setEditable(!reading, false);
  }, [editor, reading]);

  useImperativeHandle(handle, () => ({
    // Focus moves at once (the editor's own focus command waits a frame),
    // so whatever is typed next lands in the text, not the title.
    focusStart: () => {
      const instance = editorRef.current;
      if (!instance || instance.isDestroyed) return;
      const { state, view } = instance;
      view.dispatch(state.tr.setSelection(TextSelection.atStart(state.doc)).scrollIntoView());
      view.focus();
    },
    focusEnd: () => {
      const instance = editorRef.current;
      if (!instance || instance.isDestroyed) return;
      const { state, view } = instance;
      view.dispatch(state.tr.setSelection(TextSelection.atEnd(state.doc)));
      view.focus();
    },
    flush: () => flushRef.current(),
  }));

  // A change made somewhere else lands here in place — unless this device
  // is mid-edit, in which case what is being typed wins and is saved next.
  useEffect(() => {
    const state = sync.current;
    if (!editor || editor.isDestroyed || remote === state.lastKnown || state.dirty) return;
    const { from, to } = editor.state.selection;
    state.quiet = true;
    try {
      editor.commands.setContent(remote, false);
      const size = editor.state.doc.content.size;
      if (editor.isFocused) editor.commands.setTextSelection({ from: Math.min(from, size), to: Math.min(to, size) });
    } finally {
      state.quiet = false;
    }
    state.lastKnown = remote;
  }, [remote, editor]);

  // Nothing typed is ever left unsaved: leaving the page, hiding the tab
  // and closing the app all write it out first.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") flushRef.current();
    };
    const onLeave = () => flushRef.current();
    document.addEventListener("visibilitychange", onHide);
    addEventListener("pagehide", onLeave);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      removeEventListener("pagehide", onLeave);
      flushRef.current();
    };
  }, []);

  // Ticking a to-do is finishing something: the app answers.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const dom = editor.view.dom;
    const onChange = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || target.type !== "checkbox" || !target.checked) return;
      reward("complete", target);
      // The box pops as it fills. Animated from here, not from CSS, so
      // boxes already ticked don't all pop when a page opens.
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      target.animate(
        [
          { transform: "scale(1)", boxShadow: "0 0 0 0 rgb(94 224 168 / 0.35)" },
          { transform: "scale(1.28)", boxShadow: "0 0 0 7px rgb(94 224 168 / 0.22)", offset: 0.4 },
          { transform: "scale(1)", boxShadow: "0 0 0 10px rgb(94 224 168 / 0)" },
        ],
        { duration: 460, easing: "cubic-bezier(0.34, 1.56, 0.64, 1)" },
      );
    };
    dom.addEventListener("change", onChange);
    return () => dom.removeEventListener("change", onChange);
  }, [editor]);

  if (!editor) return null;
  return (
    <div className="nt-editor">
      {reading && <GuideNav editor={editor} />}
      <EditorContent editor={editor} className="nt-editor-body" />
      <TableBar editor={editor} />
      {/* The bubble menu lifts its own element out of the page on mount, so it
          must never be the sibling React inserts next to (the table bar
          appearing crashed the app). This wrapper stays put. */}
      <div style={{ display: "contents" }}>
        <SelectionBar editor={editor} />
      </div>
      <PickerMenu store={picker} />
      <BlockMenu editor={editor} request={menu} onClose={() => setMenu(null)} />
      {!reading && <MobileBar editor={editor} />}
      <LanguageList />
    </div>
  );
}

// Follow the actual note, including renamed, removed and reordered sections.
function GuideNav({ editor }: { editor: Editor }) {
  const [sections, setSections] = useState<HTMLElement[]>([]);
  const [active, setActive] = useState(0);
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const root = editor.view.dom;
    const scroller = root.closest(".page-scroll");
    if (!scroller) return;
    const update = () => {
      const headings = [...root.querySelectorAll<HTMLElement>(":scope > h2")];
      setSections([root, ...headings.filter(heading => heading.textContent?.trim())]);
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(root, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, [editor]);

  useEffect(() => {
    const scroll = nav.current?.closest(".page-scroll");
    if (!scroll || !sections.length) return;
    const track = () => {
      const top = scroll.getBoundingClientRect().top + 80;
      let index = 0;
      sections.forEach((section, i) => {
        if (section.getBoundingClientRect().top <= top) index = i;
      });
      if (scroll.scrollTop > 0 && scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 1) index = sections.length - 1;
      setActive(index);
    };
    track();
    scroll.addEventListener("scroll", track);
    return () => scroll.removeEventListener("scroll", track);
  }, [sections]);
  return (
    <nav className="guide-nav" aria-label="Guide sections" ref={nav}>
      {sections.map((section, index) => (
        <button type="button" key={index} aria-current={index === active ? "location" : undefined}
          onClick={() => section.scrollIntoView({ block: "start" })}>
          {index ? section.textContent : "Artwork"}
        </button>
      ))}
    </nav>
  );
}
