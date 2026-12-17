// One page: where it sits, its icon and title, and its text.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { BRAND_SECTIONS, type Note } from "@josh-os/core";
import { useDoc, useStore, useWatch } from "../sync/react";
import { watchGuideBuild } from "../update";
import { reward } from "../ui/feedback";
import { CopyIcon, DotsIcon, DownloadIcon, ExpandIcon, PencilIcon, PlusIcon, SidebarIcon, TrashIcon } from "../ui/icons";
import { libraryPath, createPage, notePath, openLibrary, openNote, removeWithUndo, showToast, takeTitleFocus } from "./actions";
import { NoteEditor, type NoteEditorHandle } from "./editor/Editor";
import { htmlAttachment, htmlPage } from "./html";
import { HtmlAttachment, HtmlFrame } from "./HtmlViewer";
import { MenuRow, place, useDismiss } from "./float";
import { setOpen, useNow, useOnline } from "./library";
import { ancestors, displayTitle, timeAgo, type TreeIndex } from "./model";
import { IconButton } from "./IconPicker";
import { hasSigil, Sigil } from "./Sigil";

const Editor = memo(NoteEditor);

export function Page({ id, tree, phone, onDrawer, studio }: { studio: boolean; id: string; tree: TreeIndex; phone: boolean; onDrawer: () => void }) {
  const note = useDoc("note", id);
  useWatch("noteBody", id);
  const body = useDoc("noteBody", id);
  const online = useOnline();
  const editor = useRef<NoteEditorHandle>(null);
  const title = useRef<HTMLTextAreaElement>(null);

  // A page with no text yet has nothing for the server to send. Once the
  // server has had a moment to answer and sent nothing, the page is empty.
  // Offline there is no telling, so the text waits rather than risk
  // overwriting what another device wrote.
  const [empty, setEmpty] = useState(false);
  useEffect(() => {
    if (body || !online) return;
    const timer = setTimeout(() => setEmpty(true), 1200);
    return () => clearTimeout(timer);
  }, [body, online]);

  useEffect(() => {
    if (takeTitleFocus(id)) title.current?.focus();
  }, [id]);

  const toTitle = useCallback(() => {
    const el = title.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  // The empty space under the text is part of the page: a click there
  // carries on writing at the end.
  const belowText = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (event.button !== 0 || event.target !== event.currentTarget) return;
    const text = event.currentTarget.querySelector(".nt-editor");
    if (!text || event.clientY < text.getBoundingClientRect().bottom) return;
    event.preventDefault();
    editor.current?.focusEnd();
  }, []);

  const markdown = body?.markdown ?? "";
  const html = useMemo(() => htmlPage(markdown), [markdown]);
  const file = useMemo(() => htmlAttachment(markdown), [markdown]);
  const guide = note?.studioBrand && Object.values(BRAND_SECTIONS).some(src => markdown.includes(src));
  useEffect(() => guide ? watchGuideBuild() : undefined, [guide]);
  const canRead = !!(html || file || guide);
  // Keep the editor open when a save turns a regular note into an HTML
  // page, for example when the user types /html on the first line.
  const [editing, setEditing] = useState(false);
  const [wide, setWide] = useState(false);
  const reading = canRead && !editing;
  const expanded = reading && wide;
  const collapse = useCallback(() => setWide(false), []);
  useEffect(() => {
    if (!expanded) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) collapse();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [expanded, collapse]);

  if (!note) return <Gone studio={studio} />;
  const path = ancestors(tree, id);
  const children = tree.children.get(id) ?? [];
  const ready = body !== null || empty;

  return (
    <div className="page" data-reader={reading ? (html || file ? "html" : "guide") : undefined} data-expanded={expanded || undefined}>
      <PageBar studio={studio} note={note} path={path} phone={phone && !expanded} onDrawer={onDrawer}>
        {canRead && (
          <>
            {file && reading && (
              <a className="page-bar-btn" title="Download HTML" aria-label="Download HTML" href={file} download>
                <DownloadIcon size={17} />
              </a>
            )}
            <button type="button" className="page-mode" onClick={() => {
              editor.current?.flush();
              collapse();
              setEditing(!editing);
            }}>
              {reading ? <><PencilIcon size={15} /> Edit</> : "Preview"}
            </button>
            {reading && (
              <button type="button" className="page-expand page-bar-btn" onClick={() => setWide(!expanded)}
                title={expanded ? "Exit full screen" : "Expand page"} aria-label={expanded ? "Exit full screen" : "Expand page"}>
                {expanded ? "Close" : <ExpandIcon size={18} />}
              </button>
            )}
          </>
        )}
      </PageBar>
      {reading && html ? (
        <HtmlFrame code={html} title={displayTitle(note)} fill onEscape={collapse} />
      ) : reading && file ? (
        <HtmlAttachment key={file} src={file} title={displayTitle(note)} />
      ) : (
        <div className="page-scroll">
          <article className="page-sheet" onMouseDown={reading ? undefined : belowText}
            onFocusCapture={reading ? undefined : () => setEditing(true)}>
            {!reading && (
              <>
                <div className={hasSigil(note.icon) ? "page-icon-row has" : "page-icon-row"}>
                  <IconButton note={note} />
                </div>
                <Title note={note} inputRef={title} onDown={() => editor.current?.focusStart()} />
              </>
            )}
            {ready ? (
              <Editor noteId={id} reading={reading} remote={markdown} onLeaveUp={toTitle} handle={editor} />
            ) : online ? (
              <div className="page-wait" aria-hidden />
            ) : (
              <p className="page-offline">This page's text isn't on this device yet. It will be here as soon as you're back online.</p>
            )}
            {children.length > 0 ? (
              <nav className="page-children" aria-label="Pages inside">
                <div className="eyebrow">Pages inside</div>
                {children.map((child) => (
                  <a key={child.id} href={notePath(child.id, studio)} className="page-child">
                    <Sigil name={child.icon} size={17} />
                    <span>{displayTitle(child)}</span>
                  </a>
                ))}
              </nav>
            ) : null}
          </article>
        </div>
      )}
    </div>
  );
}

function Gone({ studio }: { studio: boolean }) {
  return (
    <div className="page-gone">
      <p>This page isn't here anymore.</p>
      <a className="btn btn-primary" href={libraryPath(studio)}>
        Back to notes
      </a>
    </div>
  );
}

// --- the bar along the top -------------------------------------------------------

function PageBar({ note, path, phone, onDrawer, studio, children }: { children: ReactNode; studio: boolean; note: Note; path: Note[]; phone: boolean; onDrawer: () => void }) {
  const store = useStore();
  const now = useNow(30_000);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useDismiss(menuRef, menu !== null, () => setMenu(null));
  useLayoutEffect(() => {
    if (menu && menuRef.current) place(menuRef.current, { left: menu.right - menuRef.current.offsetWidth, top: menu.top, bottom: menu.bottom });
  }, [menu]);

  // A long trail keeps its two ends: the top of the tree, and where you are.
  const trail = path.length > 3 ? [path[0]!, null, ...path.slice(-2)] : path;

  const addInside = (at: Element) => {
    const id = createPage(store, { parentId: note.id, focusTitle: true });
    setOpen([note.id], true);
    reward("decide", at);
    openNote(id, studio);
  };
  const remove = () => {
    removeWithUndo(store, note.id, () => openNote(note.id, studio));
    if (note.parentId && store.get("note", note.parentId)) openNote(note.parentId, studio);
    else openLibrary(studio);
  };
  const copyLink = () => {
    const link = `${location.origin}${location.pathname}${notePath(note.id, studio)}`;
    void navigator.clipboard?.writeText(link).then(
      () => showToast("Link copied", null, 1800),
      () => showToast("Couldn't copy the link", null, 2400),
    );
  };

  return (
    <header className="page-bar">
      {phone ? (
        <button type="button" className="page-bar-btn" aria-label="Show the list of pages" onClick={onDrawer}>
          <SidebarIcon size={20} />
        </button>
      ) : null}
      <nav className="crumbs" aria-label="Where this page is">
        {trail.map((step, index) =>
          step === null ? (
            <span key={`gap-${index}`} className="crumb-gap">
              …
            </span>
          ) : (
            <a key={step.id} href={notePath(step.id, studio)} className="crumb">
              {hasSigil(step.icon) ? <Sigil name={step.icon} size={14} /> : null}
              <span>{displayTitle(step)}</span>
            </a>
          ),
        )}
        <span className="crumb here">{displayTitle(note)}</span>
      </nav>
      {children || <span className="page-edited">Edited {timeAgo(note.editedAt, Math.max(now, note.editedAt))}</span>}
      <button
        type="button"
        className="page-bar-btn"
        aria-label="More for this page"
        title="More"
        onClick={(event) => setMenu(event.currentTarget.getBoundingClientRect())}
      >
        <DotsIcon size={19} />
      </button>
      {menu
        ? createPortal(
            <div ref={menuRef} className="nt-menu" role="menu">
              <MenuRow
                icon={<PlusIcon size={17} />}
                label="Add a page inside"
                onClick={() => {
                  const at = menuRef.current;
                  setMenu(null);
                  if (at) addInside(at);
                }}
              />
              <MenuRow
                icon={<CopyIcon size={17} />}
                label="Copy link"
                onClick={() => {
                  setMenu(null);
                  copyLink();
                }}
              />
              <div className="nt-menu-rule" />
              <MenuRow
                icon={<TrashIcon size={17} />}
                label="Remove page"
                danger
                onClick={() => {
                  setMenu(null);
                  remove();
                }}
              />
            </div>,
            document.body,
          )
        : null}
    </header>
  );
}

// --- title -----------------------------------------------------------------------

function Title({ note, inputRef, onDown }: { note: Note; inputRef: RefObject<HTMLTextAreaElement | null>; onDown: () => void }) {
  const store = useStore();
  const [value, setValue] = useState(note.title);
  const focused = useRef(false);

  // A rename from elsewhere shows here, unless this is where the typing is.
  useEffect(() => {
    if (!focused.current) setValue(note.title);
  }, [note.title]);

  // The box is exactly as tall as the title, however it wraps.
  const fit = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${el.scrollHeight}px`;
  }, [inputRef]);
  useLayoutEffect(fit, [fit, value]);
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const observer = new ResizeObserver(fit);
    observer.observe(el.parentElement ?? el);
    return () => observer.disconnect();
  }, [fit, inputRef]);

  return (
    <textarea
      ref={inputRef}
      className="page-title"
      rows={1}
      value={value}
      placeholder="Untitled"
      aria-label="Title"
      spellCheck={false}
      onFocus={() => (focused.current = true)}
      onBlur={() => {
        focused.current = false;
        if (value !== note.title) setValue(note.title);
      }}
      onChange={(event) => {
        const next = event.target.value.replace(/[\r\n]+/g, " ");
        setValue(next);
        store.set("note", note.id, { title: next, editedAt: Date.now() });
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        const el = event.currentTarget;
        const atEnd = el.selectionStart === el.value.length && el.selectionEnd === el.value.length;
        if (event.key === "Enter" || (event.key === "ArrowDown" && atEnd)) {
          event.preventDefault();
          onDown();
        }
      }}
    />
  );
}
