// The library, as a tree down the side: pages nest, fold, and can be picked
// up and put down somewhere else.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { rootWorkspace, WORKSPACES, workspaceIds, type Note, type Scope } from "@josh-os/core";
import { useStore } from "../sync/react";
import { reward } from "../ui/feedback";
import { ChevronIcon, DotsIcon, PencilIcon, PlusIcon, SearchIcon, TrashIcon } from "../ui/icons";
import { showToast, applyPatches, createPage, notePath, openLibrary, openNote, removeWithUndo } from "./actions";
import { MenuRow, place, useDismiss } from "./float";
import { setOpen, useOpenIds } from "./library";
import { ancestors, displayTitle, planMove, sidebarTitle, visibleRows, type DropZone, type TreeIndex } from "./model";
import { IconButton } from "./IconPicker";

interface RowActions {
  studio: boolean;
  aggregate: boolean;
  toggle(id: string, open: boolean): void;
  addInside(id: string, at: Element): void;
  openMenu(id: string, rect: DOMRect): void;
  rename(id: string): void;
  commitRename(id: string, title: string | null): void;
  pointerDown(event: ReactPointerEvent, id: string): void;
  picked(): void;
}

const Row = memo(function Row({
  note,
  depth,
  hasChildren,
  open,
  active,
  zone,
  lifted,
  renaming,
  actions,
}: {
  note: Note;
  depth: number;
  hasChildren: boolean;
  open: boolean;
  active: boolean;
  zone: DropZone | null;
  lifted: boolean;
  renaming: boolean;
  actions: RowActions;
}) {
  const title = displayTitle(note);
  let className = "tree-row";
  if (active) className += " on";
  if (zone) className += ` drop-${zone}`;
  if (lifted) className += " lifted";
  if (note.title.trim() === "") className += " untitled";
  return (
    <div
      className={className}
      data-note-row={note.id}
      role="treeitem"
      aria-selected={active}
      aria-expanded={hasChildren ? open : undefined}
      style={{ "--indent": `${depth * 16}px` } as CSSProperties}
      onPointerDown={(event) => actions.pointerDown(event, note.id)}
      onContextMenu={(event) => {
        event.preventDefault();
        actions.openMenu(note.id, new DOMRect(event.clientX, event.clientY, 0, 0));
      }}
    >
      {hasChildren ? (
        <button
          type="button"
          className={open ? "tree-twist open" : "tree-twist"}
          aria-label={open ? "Fold" : "Unfold"}
          onClick={() => actions.toggle(note.id, !open)}
        >
          <ChevronIcon size={14} />
        </button>
      ) : (
        <span className="tree-twist" aria-hidden />
      )}
      <IconButton note={note} sidebar />
      {renaming ? (
        <span className="tree-link">
          <input
            className="tree-rename"
            defaultValue={note.title}
            placeholder="Untitled"
            autoFocus
            onFocus={(event) => event.currentTarget.select()}
            onBlur={(event) => actions.commitRename(note.id, event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "Escape") actions.commitRename(note.id, null);
            }}
          />
        </span>
      ) : (
        <a
          className="tree-link"
          href={notePath(note.id, actions.studio)}
          draggable={false}
          onClick={actions.picked}
          onDoubleClick={() => actions.rename(note.id)}
        >
          <span className="tree-title" title={title}>{sidebarTitle(title, actions.studio)}</span>
        </a>
      )}
      {actions.aggregate && depth === 0 && (
        <i className={`workspace-dot ws-${rootWorkspace(note)}`} title={WORKSPACES[rootWorkspace(note)]} />
      )}
      <span className="tree-actions">
        <button
          type="button"
          aria-label={`More for ${title}`}
          title="Rename, remove…"
          onClick={(event) => actions.openMenu(note.id, event.currentTarget.getBoundingClientRect())}
        >
          <DotsIcon size={16} />
        </button>
        <button
          type="button"
          aria-label={`Add a page inside ${title}`}
          title="Add a page inside"
          data-reward
          onClick={(event) => actions.addInside(note.id, event.currentTarget)}
        >
          <PlusIcon size={16} />
        </button>
      </span>
    </div>
  );
});

interface Drag {
  id: string;
  pointerId: number;
  x: number;
  y: number;
  touch: boolean;
  started: boolean;
  timer: number;
  ghost: HTMLElement | null;
  drop: { id: string; zone: DropZone } | null;
}

export function Tree({ tree, activeId, onPicked, scope }: { scope: Scope; tree: TreeIndex; activeId: string | null; onPicked?: () => void }) {
  const studio = scope === "studio";
  const store = useStore();
  const open = useOpenIds();
  const rows = useMemo(() => visibleRows(tree, open), [tree, open]);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ id: string; rect: DOMRect } | null>(null);
  const [drop, setDrop] = useState<{ id: string; zone: DropZone } | null>(null);
  const [lifted, setLifted] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);

  // What the long-lived handlers below read, always current.
  const live = useRef({ tree, activeId, onPicked, renaming });
  live.current = { tree, activeId, onPicked, renaming };

  // The open page is always findable: its parents unfold, and it scrolls into view.
  useEffect(() => {
    if (!activeId) return;
    setOpen(
      ancestors(live.current.tree, activeId).map((note) => note.id),
      true,
    );
    const timer = requestAnimationFrame(() => {
      scroller.current?.querySelector(`[data-note-row="${CSS.escape(activeId)}"]`)?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(timer);
  }, [activeId]);

  useDismiss(menuRef, menu !== null, () => setMenu(null));
  useLayoutEffect(() => {
    if (menu && menuRef.current) place(menuRef.current, menu.rect);
  }, [menu]);

  // Everything below is made once: the handlers stay the same functions for
  // the life of the tree (listeners are added and removed by identity) and
  // read whatever is current through `live`.
  const { actions, newPage, remove, endDrag } = useMemo(() => {
  const newPage = (parentId: string | null, at: Element) => {
    const id = createPage(store, { scope, parentId, focusTitle: true });
    if (parentId) setOpen([parentId], true);
    reward("decide", at);
    openNote(id, studio);
    live.current.onPicked?.();
  };

  const remove = (id: string) => {
    const note = store.get("note", id);
    if (!note) return;
    const wasOpen = live.current.activeId === id;
    removeWithUndo(store, id, () => {
      if (wasOpen) openNote(id, studio);
    });
    if (wasOpen) {
      if (note.parentId && store.get("note", note.parentId)) openNote(note.parentId, studio);
      else openLibrary(studio);
    }
  };

  // --- picking a page up and putting it down ------------------------------------

  const endDrag = () => {
    const current = drag.current;
    if (!current) return;
    clearTimeout(current.timer);
    current.ghost?.remove();
    drag.current = null;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", endDragAndClear);
    document.removeEventListener("touchmove", onTouchMove);
    window.removeEventListener("keydown", onKey);
    document.body.classList.remove("tree-dragging");
  };
  const endDragAndClear = () => {
    endDrag();
    setDrop(null);
    setLifted(null);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") endDragAndClear();
  };
  // Once a page is in hand, the finger moves it rather than scrolling the list.
  const onTouchMove = (event: TouchEvent) => {
    if (drag.current?.started && event.cancelable) event.preventDefault();
  };

  const beginDrag = () => {
    const current = drag.current;
    if (!current || current.started) return;
    const note = live.current.tree.byId.get(current.id);
    if (!note) return;
    current.started = true;
    const ghost = document.createElement("div");
    ghost.className = "tree-ghost";
    ghost.textContent = displayTitle(note);
    document.body.appendChild(ghost);
    current.ghost = ghost;
    ghost.style.transform = `translate(${current.x + 12}px, ${current.y + 8}px)`;
    document.body.classList.add("tree-dragging");
    setLifted(current.id);
    if (current.touch) navigator.vibrate?.(8);
  };

  const dropAt = (x: number, y: number): { id: string; zone: DropZone } | null => {
    const current = drag.current;
    const list = scroller.current;
    if (!current || !list) return null;
    const box = list.getBoundingClientRect();
    if (x < box.left || x > box.right || y < box.top - 20 || y > box.bottom + 20) return null;
    // Near the top or bottom edge, the list scrolls to let the page travel.
    if (y < box.top + 28) list.scrollTop -= 14;
    else if (y > box.bottom - 28) list.scrollTop += 14;

    const row = document.elementFromPoint(x, Math.max(box.top + 1, Math.min(y, box.bottom - 1)))?.closest<HTMLElement>("[data-note-row]");
    let target: { id: string; zone: DropZone } | null = null;
    if (row) {
      const rect = row.getBoundingClientRect();
      const part = (y - rect.top) / rect.height;
      target = { id: row.dataset.noteRow!, zone: part < 0.28 ? "before" : part > 0.72 ? "after" : "inside" };
    } else {
      // Below the last page: the end of the top level.
      const roots = live.current.tree.children.get("") ?? [];
      const last = roots[roots.length - 1];
      if (last) target = { id: last.id, zone: "after" };
    }
    if (!target) return null;
    return planMove(live.current.tree, current.id, target.id, target.zone).length > 0 ? target : null;
  };

  const onMove = (event: PointerEvent) => {
    const current = drag.current;
    if (!current || event.pointerId !== current.pointerId) return;
    const moved = Math.hypot(event.clientX - current.x, event.clientY - current.y);
    if (!current.started) {
      if (current.touch) {
        // A finger that travels before the hold completes is scrolling.
        if (moved > 8) endDragAndClear();
        return;
      }
      if (moved < 5) return;
      beginDrag();
    }
    if (current.ghost) current.ghost.style.transform = `translate(${event.clientX + 12}px, ${event.clientY + 8}px)`;
    const next = dropAt(event.clientX, event.clientY);
    current.drop = next;
    setDrop((before) => (before?.id === next?.id && before?.zone === next?.zone ? before : next));
  };

  const onUp = (event: PointerEvent) => {
    const current = drag.current;
    if (!current || event.pointerId !== current.pointerId) return;
    const { started, id, drop: target } = current;
    endDragAndClear();
    if (!started) return;
    // The click that ends a drag must not also open the page under it.
    const swallow = (click: MouseEvent) => {
      click.preventDefault();
      click.stopPropagation();
    };
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
    if (!target) return;
    const patches = planMove(live.current.tree, id, target.id, target.zone);
    if (patches.length === 0) return;
    applyPatches(store, patches);
    if (target.zone === "inside") setOpen([target.id], true);
    reward("decide", { x: event.clientX, y: event.clientY });
  };

  const actions: RowActions = {
      studio,
      aggregate: scope === "all",
      toggle: (id, next) => setOpen([id], next),
      addInside: (id, at) => newPage(id, at),
      openMenu: (id, rect) => {
        if (drag.current?.started) return;
        setMenu({ id, rect });
      },
      rename: (id) => setRenaming(id),
      commitRename: (id, title) => {
        setRenaming(null);
        const note = store.get("note", id);
        if (title === null || !note) return;
        const next = title.replace(/\s+/g, " ").trim();
        if (next !== note.title) store.set("note", id, { title: next, editedAt: Date.now() });
      },
      pointerDown: (event, id) => {
        if (event.button !== 0 || live.current.renaming || drag.current) return;
        if ((event.target as Element).closest("button, input")) return;
        const touch = event.pointerType !== "mouse";
        drag.current = {
          id,
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          touch,
          started: false,
          timer: touch ? window.setTimeout(beginDrag, 380) : 0,
          ghost: null,
          drop: null,
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", endDragAndClear);
        window.addEventListener("keydown", onKey);
        if (touch) document.addEventListener("touchmove", onTouchMove, { passive: false });
      },
      picked: () => live.current.onPicked?.(),
    };
    return { actions, newPage, remove, endDrag };
  }, [store, studio, scope]);

  useEffect(() => endDrag, [endDrag]);

  const menuNote = menu ? tree.byId.get(menu.id) : undefined;

  return (
    <div className="tree">
      <div className="tree-head">
        <h2>Notes</h2>
        <button
          type="button"
          className="tree-head-btn"
          aria-label="Find a page"
          title="Find · Ctrl K"
          onClick={() => window.dispatchEvent(new CustomEvent("josh-os:find"))}
        >
          <SearchIcon size={18} />
        </button>
        <button
          type="button"
          className="tree-head-btn"
          aria-label="New page"
          title="New page"
          data-reward
          onClick={(event) => newPage(null, event.currentTarget)}
        >
          <PlusIcon size={19} />
        </button>
      </div>
      <div className="tree-scroll" ref={scroller} role="tree" aria-label="Pages">
        {rows.length === 0 ? (
          <div className="tree-empty">
            <p>Nothing here yet.</p>
            <button type="button" className="btn btn-primary" data-reward onClick={(event) => newPage(null, event.currentTarget)}>
              <PlusIcon size={18} />
              New page
            </button>
          </div>
        ) : (
          rows.map((row) => (
            <Row
              key={row.note.id}
              note={row.note}
              depth={row.depth}
              hasChildren={row.hasChildren}
              open={row.open}
              active={row.note.id === activeId}
              zone={drop?.id === row.note.id ? drop.zone : null}
              lifted={lifted === row.note.id}
              renaming={renaming === row.note.id}
              actions={actions}
            />
          ))
        )}
      </div>
      {menu && menuNote
        ? createPortal(
            <div ref={menuRef} className="nt-menu" role="menu">
              <MenuRow
                icon={<PencilIcon size={17} />}
                label="Rename"
                onClick={() => {
                  setMenu(null);
                  setRenaming(menu.id);
                }}
              />
              <MenuRow
                icon={<PlusIcon size={17} />}
                label="Add a page inside"
                onClick={() => {
                  const at = menuRef.current;
                  setMenu(null);
                  if (at) newPage(menu.id, at);
                }}
              />
              {menuNote.parentId === null && workspaceIds.filter(id => id !== rootWorkspace(menuNote)).map(id => (
                <MenuRow
                  key={id}
                  icon={<ChevronIcon size={17} />}
                  label={`Move to ${WORKSPACES[id]}`}
                  onClick={() => {
                    setMenu(null);
                    const before = rootWorkspace(menuNote);
                    const move = (to: typeof id) => store.set("note", menuNote.id, {
                      studio: to === "studio", workspace: to === "work" ? to : null,
                    });
                    if (scope !== "all" && activeId && (activeId === menuNote.id ||
                      ancestors(tree, activeId).some(note => note.id === menuNote.id))) openLibrary(studio);
                    move(id);
                    showToast(`Moved to ${WORKSPACES[id]}`, {
                      label: "Undo",
                      run: () => {
                        const current = store.get("note", menuNote.id);
                        if (current?.parentId === null && rootWorkspace(current) === id) move(before);
                      },
                    });
                  }}
                />
              ))}
              <div className="nt-menu-rule" />
              <MenuRow
                icon={<TrashIcon size={17} />}
                label="Remove"
                danger
                onClick={() => {
                  setMenu(null);
                  remove(menu.id);
                }}
              />
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
