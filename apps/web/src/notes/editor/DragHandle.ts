import { Extension } from "@tiptap/core";
import type { Attrs, NodeType } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

/** A draggable unit: a top-level block, or a list item at any depth. */
interface Unit {
  from: number;
  to: number;
}

/** A place the dragged unit can land: between two siblings (or at either
 * end) of the document or of a list. Neighbors are held by position so the
 * live DOM can be asked where the gap is, even after auto-scroll. */
interface Gap {
  pos: number;
  beforePos: number | null;
  afterPos: number | null;
  /** The list this gap is inside, or null for a top-level gap. */
  listPos: number | null;
  /** Adjacent to the unit's own spot: dropping here changes nothing. */
  noop: boolean;
}

interface Drag {
  pointerId: number;
  src: Unit;
  /** A list item, as opposed to a whole top-level block. */
  isItem: boolean;
  /** The item's list type and attrs; a top-level drop re-wraps it in one. */
  listType: NodeType | null;
  listAttrs: Attrs | null;
  gaps: Gap[];
  startX: number;
  startY: number;
  grabOffsetY: number;
  started: boolean;
  ghost: HTMLElement | null;
  target: Gap | null;
  scroller: HTMLElement | null;
}

const GRIP_W = 26;
const GRIP_H = 24;
/** The + beside the grip: as wide, so the pair reads as one control. */
const ADD_W = 24;

/** What the page does with a grip click: opens its block menu for the unit at the grip. */
export interface BlockMenuRequest {
  from: number;
  to: number;
  /** Where the grip is, in viewport px. */
  rect: DOMRect;
}

export interface NoteDragHandleOptions {
  onMenu: ((request: BlockMenuRequest) => void) | null;
}
/** Gaps this close in y are the same seam at different indents; x decides. */
const SEAM_PX = 4;

/** Plugin state: the unit being dragged, dimmed via a node decoration.
 * ProseMirror redraws blocks whose DOM is mutated from outside, so the dim
 * must go through a decoration, never a direct classList change. */
const KEY = new PluginKey<Unit | null>("noteDragHandle");

/**
 * Notion-style block dragging, on pointer events rather than HTML5 drag and
 * drop (which the Tauri webview intercepts for file drops, and which allows
 * no styling of the drag anyway). A grip appears in the left margin, level
 * with the first line of the hovered unit; grabbing it floats a ghost of the
 * unit under the cursor, an emerald line slides between units to mark the
 * drop, and the landed unit flashes. Escape cancels a drag in progress.
 *
 * Units are top-level blocks and, inside lists, the individual items — a
 * list is never one draggable lump. An item can land between the items of
 * any list of the same kind, at any depth, or between top-level blocks
 * (where it becomes a one-item list). Where several gaps share a seam
 * (the end of a nested list is also the end of its parent item), the
 * pointer's x picks the indent, as in Notion.
 *
 * The grip and drop line live as absolutely positioned children of the
 * editor's wrapper, which must be `position: relative`. The wrapper sits
 * under the app's text-size zoom, so viewport measurements are divided by
 * it before they become CSS px.
 */
class GripView {
  private view: EditorView;
  private grip: HTMLElement;
  private add: HTMLElement;
  private line: HTMLElement;
  private hoverDom: HTMLElement | null = null;
  private drag: Drag | null = null;
  private hideTimer: number | null = null;

  constructor(
    view: EditorView,
    private readonly options: () => NoteDragHandleOptions,
  ) {
    this.view = view;
    this.grip = document.createElement("div");
    this.grip.className = "ld-grip hide";
    this.grip.setAttribute("aria-hidden", "true");
    this.grip.setAttribute("data-tip", "Drag to move · Click for options");
    // The + to the grip's left: a block below on a click, above with Alt.
    this.add = document.createElement("div");
    this.add.className = "ld-add hide";
    this.add.setAttribute("aria-hidden", "true");
    this.add.setAttribute("data-tip", "Click to add below · Alt-click to add above");
    this.line = document.createElement("div");
    this.line.className = "ld-drop-line hide";
    const parent = this.parent();
    parent.appendChild(this.add);
    parent.appendChild(this.grip);
    parent.appendChild(this.line);
    view.dom.addEventListener("mousemove", this.onHover);
    parent.addEventListener("mouseleave", this.onLeave);
    this.grip.addEventListener("mouseenter", this.cancelHide);
    this.grip.addEventListener("pointerdown", this.onDown);
    this.grip.addEventListener("pointermove", this.onDragMove);
    this.grip.addEventListener("pointerup", this.onDragEnd);
    this.grip.addEventListener("pointercancel", this.onCancel);
    this.add.addEventListener("mouseenter", this.cancelHide);
    // Mousedown is swallowed so the editor keeps its selection; the click adds.
    this.add.addEventListener("mousedown", (e) => e.preventDefault());
    this.add.addEventListener("click", this.onAdd);
    window.addEventListener("keydown", this.onKey);
  }

  update(view: EditorView, prevState: EditorState) {
    this.view = view;
    // The document changed under the grip: its position is stale. Selection
    // and decoration transactions leave it alone.
    if (!this.drag && view.state.doc !== prevState.doc) this.hideGrip();
  }

  destroy() {
    this.cleanup();
    this.cancelHide();
    this.view.dom.removeEventListener("mousemove", this.onHover);
    this.grip.parentElement?.removeEventListener("mouseleave", this.onLeave);
    window.removeEventListener("keydown", this.onKey);
    this.grip.remove();
    this.add.remove();
    this.line.remove();
  }

  private parent(): HTMLElement {
    return this.view.dom.parentElement ?? document.body;
  }

  /** The dragged unit's current DOM node; decorations can replace the element mid-drag. */
  private srcDom(): HTMLElement | null {
    const el = this.drag ? this.view.nodeDOM(this.drag.src.from) : null;
    return el instanceof HTMLElement ? el : null;
  }

  private hideGrip() {
    this.grip.classList.add("hide");
    this.add.classList.add("hide");
    this.hoverDom = null;
  }

  // Leaving the note hides the grip on a short delay, so the trip from text
  // to grip (crossing the pane's padding) never loses it.
  private hideGripSoon() {
    if (this.hideTimer !== null) return;
    this.hideTimer = window.setTimeout(() => {
      this.hideTimer = null;
      this.hideGrip();
    }, 250);
  }

  private cancelHide = () => {
    if (this.hideTimer !== null) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  };

  /** The top-level block element containing `el`, or null. */
  private blockAt(el: Element | null): HTMLElement | null {
    let cur: Element | null = el;
    while (cur && cur.parentElement !== this.view.dom) cur = cur.parentElement;
    return cur instanceof HTMLElement ? cur : null;
  }

  /** Fallback for gaps between blocks, where the event target is the editor itself. */
  private blockAtY(y: number): HTMLElement | null {
    for (const child of Array.from(this.view.dom.children)) {
      const r = child.getBoundingClientRect();
      if (y >= r.top - 6 && y <= r.bottom + 6) return child as HTMLElement;
    }
    return null;
  }

  private static isList(el: Element | null): el is HTMLElement {
    return el instanceof HTMLElement && (el.tagName === "UL" || el.tagName === "OL");
  }

  /** The unit under the pointer: the innermost list item, else the
   * top-level block. A list itself is never a unit; hovering its seams
   * resolves to the item at that height. */
  private unitDomAt(target: Element | null, y: number): HTMLElement | null {
    const li = target?.closest?.("li");
    if (li instanceof HTMLElement && this.view.dom.contains(li) && li !== this.view.dom) return li;
    const block = this.blockAt(target) ?? this.blockAtY(y);
    if (!GripView.isList(block)) return block;
    for (const child of Array.from(block.children)) {
      const r = child.getBoundingClientRect();
      if (child.tagName === "LI" && y >= r.top - 6 && y <= r.bottom + 6) return child as HTMLElement;
    }
    return null;
  }

  /** The document range of the node rendered by `dom`, or null. */
  private unitOf(dom: HTMLElement): Unit | null {
    const { doc } = this.view.state;
    let pos = -1;
    try {
      pos = this.view.posAtDOM(dom, 0) - 1;
    } catch {
      pos = -1;
    }
    if (pos < 0 || this.view.nodeDOM(pos) !== dom) {
      // Node views (task items) put their content in a nested element, so
      // the quick guess can miss; walk the tree instead.
      pos = -1;
      doc.descendants((_node, p) => {
        if (pos >= 0) return false;
        if (this.view.nodeDOM(p) === dom) pos = p;
        return pos < 0;
      });
    }
    const node = pos >= 0 ? doc.nodeAt(pos) : null;
    return node ? { from: pos, to: pos + node.nodeSize } : null;
  }

  private onHover = (e: MouseEvent) => {
    if (this.drag || !this.view.editable) return;
    this.cancelHide();
    const unit = this.unitDomAt(e.target as Element, e.clientY);
    if (!unit) {
      this.hideGrip();
      return;
    }
    this.hoverDom = unit;
    const z = 1;
    const parentRect = this.parent().getBoundingClientRect();
    const rect = unit.getBoundingClientRect();
    const cs = window.getComputedStyle(unit);
    const lineHeight = parseInt(cs.lineHeight, 10) || parseInt(cs.fontSize, 10) * 1.2 || 20;
    // Level with the first line: top of the unit, plus half the difference
    // between one line and the grip.
    const top = (rect.top - parentRect.top) / z + (parseInt(cs.paddingTop, 10) || 0) + (lineHeight - GRIP_H) / 2;
    // A list item's box starts after its bullet; the grip goes left of the
    // list instead, so every grip at one depth shares a column.
    const anchor = unit.tagName === "LI" && GripView.isList(unit.parentElement) ? unit.parentElement : unit;
    const left = (anchor.getBoundingClientRect().left - parentRect.left) / z - GRIP_W;
    this.grip.style.top = `${top}px`;
    // The grip's hitbox touches the unit's left edge, so the pointer never
    // crosses a dead zone on its way over; the + sits flush to its left.
    this.grip.style.left = `${left}px`;
    this.grip.classList.remove("hide");
    this.add.style.top = `${top}px`;
    this.add.style.left = `${left - ADD_W}px`;
    this.add.classList.remove("hide");
  };

  /** A fresh block beside the hovered unit — after it, or before with Alt —
   * with the block palette already open, so the next thing typed picks it.
   * Beside a list item the new block is a sibling item, so the list grows. */
  private onAdd = (e: MouseEvent) => {
    if (!this.hoverDom || this.drag) return;
    const unit = this.unitOf(this.hoverDom);
    if (!unit) return;
    const { state } = this.view;
    const $unit = state.doc.resolve(unit.from);
    const at = e.altKey ? unit.from : unit.to;
    const tr = state.tr;
    let caret: number;
    if ($unit.depth > 0) {
      const item = state.doc.nodeAt(unit.from)?.type.createAndFill();
      if (!item) return;
      tr.insert(at, item);
      caret = at + 2;
    } else {
      tr.insert(at, state.schema.nodes.paragraph!.create());
      caret = at + 1;
    }
    tr.insertText("/", caret);
    tr.setSelection(TextSelection.create(tr.doc, caret + 1));
    this.view.dispatch(tr);
    this.view.focus();
    this.hideGrip();
  };

  private onLeave = () => {
    if (!this.drag) this.hideGripSoon();
  };

  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && this.drag) this.cleanup();
  };

  private onDown = (e: PointerEvent) => {
    if (!this.hoverDom || e.button !== 0) return;
    e.preventDefault();
    const src = this.unitOf(this.hoverDom);
    if (!src) return;
    const $src = this.view.state.doc.resolve(src.from);
    const isItem = $src.depth > 0;
    const list = isItem ? $src.parent : null;
    this.grip.setPointerCapture(e.pointerId);
    const rect = this.hoverDom.getBoundingClientRect();
    this.drag = {
      pointerId: e.pointerId,
      src,
      isItem,
      listType: list?.type ?? null,
      listAttrs: list?.attrs ?? null,
      gaps: [],
      startX: e.clientX,
      startY: e.clientY,
      grabOffsetY: e.clientY - rect.top,
      started: false,
      ghost: null,
      target: null,
      scroller: this.findScroller(),
    };
    this.drag.gaps = this.collectGaps(this.drag);
  };

  /** Every gap the unit may land in. The document does not change during
   * a drag (only decorations), so positions stay good until the drop. */
  private collectGaps(d: Drag): Gap[] {
    const { doc } = this.view.state;
    const gaps: Gap[] = [];
    const push = (pos: number, beforePos: number | null, afterPos: number | null, listPos: number | null) => {
      // Never inside itself.
      if (pos > d.src.from && pos < d.src.to) return;
      gaps.push({ pos, beforePos, afterPos, listPos, noop: pos === d.src.from || pos === d.src.to });
    };
    // Top-level gaps. For an item, a gap that touches a list of its own
    // kind is already served by that list's first or last gap.
    const covered = (n: { type: NodeType } | null) => !!(d.isItem && n && n.type === d.listType);
    let pos = 0;
    let prevPos: number | null = null;
    for (let i = 0; i < doc.childCount; i++) {
      const child = doc.child(i);
      const prev = prevPos === null ? null : doc.nodeAt(prevPos);
      if (!covered(prev) && !covered(child)) push(pos, prevPos, pos, null);
      prevPos = pos;
      pos += child.nodeSize;
    }
    if (!covered(prevPos === null ? null : doc.nodeAt(prevPos))) push(pos, prevPos, null, null);
    if (!d.isItem || !d.listType) return gaps;
    // Item gaps in every list of the same kind, at any depth.
    doc.descendants((node, listPos) => {
      if (node.type !== d.listType) return true;
      let childPos = listPos + 1;
      let before: number | null = null;
      for (let i = 0; i < node.childCount; i++) {
        push(childPos, before, childPos, listPos);
        before = childPos;
        childPos += node.child(i).nodeSize;
      }
      push(childPos, before, null, listPos);
      return true;
    });
    return gaps;
  }

  /** Where a gap is right now, in viewport px. */
  private gapRect(g: Gap): { y: number; left: number; right: number } | null {
    const refPos = g.afterPos ?? g.beforePos;
    const ref = refPos === null ? null : this.view.nodeDOM(refPos);
    if (!(ref instanceof HTMLElement)) return null;
    const r = ref.getBoundingClientRect();
    const container = g.listPos === null ? this.view.dom : this.view.nodeDOM(g.listPos);
    const c = container instanceof HTMLElement ? container.getBoundingClientRect() : r;
    return { y: g.afterPos !== null ? r.top : r.bottom, left: c.left, right: c.right };
  }

  private onDragMove = (e: PointerEvent) => {
    const d = this.drag;
    if (!d) return;
    if (!d.started) {
      // A grip click is not yet a drag; wait for real movement.
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 4) return;
      const src = this.srcDom();
      if (!src) return;
      d.started = true;
      d.ghost = this.makeGhost(src);
      this.setDim(d.src);
      document.body.classList.add("ld-dragging");
      this.grip.classList.add("grabbing");
    }
    const left = this.srcDom()?.getBoundingClientRect().left ?? d.startX;
    // Viewport pixels in, but the ghost is styled under the text-size zoom.
    const z = 1;
    d.ghost!.style.transform = `translate(${left / z}px, ${(e.clientY - d.grabOffsetY) / z}px)`;
    this.autoScroll(e.clientY, d.scroller);
    this.updateTarget(e.clientX, e.clientY);
  };

  private onDragEnd = () => {
    const d = this.drag;
    if (!d) return;
    const { started, target } = d;
    const rect = this.grip.getBoundingClientRect();
    this.cleanup();
    if (started && target && !target.noop) this.moveUnit(d, target);
    // A grip pressed and released without moving is a click: the block's menu.
    else if (!started) this.options().onMenu?.({ from: d.src.from, to: d.src.to, rect });
  };

  private onCancel = () => this.cleanup();

  /** Dims the unit through the plugin's node decoration. */
  private setDim(unit: Unit | null) {
    this.view.dispatch(this.view.state.tr.setMeta(KEY, unit));
  }

  private cleanup() {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    d.ghost?.remove();
    if (d.started) this.setDim(null);
    document.body.classList.remove("ld-dragging");
    this.grip.classList.remove("grabbing");
    if (this.grip.hasPointerCapture(d.pointerId)) this.grip.releasePointerCapture(d.pointerId);
    this.line.classList.add("hide");
    this.hideGrip();
  }

  /** A floating copy of the unit. It borrows the note wrapper's classes so
   * bullets, checkboxes, and headings look as they do in place; a lone item
   * rides inside a shallow copy of its list for the same reason. */
  private makeGhost(src: HTMLElement): HTMLElement {
    const ghost = document.createElement("div");
    const noteClasses = this.parent().className.split(/\s+/).filter((c) => c && c !== "relative");
    ghost.className = ["ld-drag-ghost", "ld-note", ...noteClasses].join(" ");
    const copy = src.cloneNode(true) as HTMLElement;
    if (src.tagName === "LI" && GripView.isList(src.parentElement)) {
      const list = src.parentElement.cloneNode(false) as HTMLElement;
      list.style.marginTop = "0";
      list.appendChild(copy);
      ghost.appendChild(list);
    } else {
      copy.style.marginTop = "0";
      ghost.appendChild(copy);
    }
    ghost.style.width = `${src.getBoundingClientRect().width / 1}px`;
    document.body.appendChild(ghost);
    return ghost;
  }

  /** The gap nearest the pointer in y becomes the drop target; the line
   * marks it. Gaps on one seam are told apart by x: the indent under the
   * pointer wins, so dragging left outdents and right keeps the nesting. */
  private updateTarget(x: number, y: number) {
    const d = this.drag!;
    let best: { gap: Gap; rect: { y: number; left: number; right: number } } | null = null;
    let bestDy = Infinity;
    let bestDx = Infinity;
    for (const gap of d.gaps) {
      const rect = this.gapRect(gap);
      if (!rect) continue;
      const dy = Math.abs(y - rect.y);
      const dx = Math.abs(x - rect.left);
      if (dy < bestDy - SEAM_PX || (dy <= bestDy + SEAM_PX && dx < bestDx)) {
        best = { gap, rect };
        bestDy = Math.min(dy, bestDy);
        bestDx = dx;
      }
    }
    d.target = best?.gap ?? null;
    // Dropping beside itself changes nothing; the hidden line says so.
    if (!best || best.gap.noop) {
      this.line.classList.add("hide");
      return;
    }
    const z = 1;
    const parentRect = this.parent().getBoundingClientRect();
    // List gaps reach back over the bullets so the line reads as the list's.
    const inset = best.gap.listPos === null ? 0 : 20;
    this.line.style.top = `${(best.rect.y - parentRect.top) / z - 3}px`;
    this.line.style.left = `${(best.rect.left - parentRect.left) / z - inset}px`;
    this.line.style.width = `${(best.rect.right - best.rect.left) / z + inset}px`;
    this.line.classList.remove("hide");
  }

  private findScroller(): HTMLElement | null {
    let el: HTMLElement | null = this.view.dom;
    while (el && el !== document.body) {
      if (el.scrollHeight > el.clientHeight + 1) {
        const oy = window.getComputedStyle(el).overflowY;
        if (oy === "auto" || oy === "scroll") return el;
      }
      el = el.parentElement;
    }
    return document.scrollingElement as HTMLElement | null;
  }

  private autoScroll(y: number, scroller: HTMLElement | null) {
    if (!scroller) return;
    const r =
      scroller === document.scrollingElement
        ? { top: 0, bottom: window.innerHeight }
        : scroller.getBoundingClientRect();
    if (y < r.top + 48) scroller.scrollTop -= 14;
    else if (y > r.bottom - 48) scroller.scrollTop += 14;
  }

  /** Moves the unit into the gap, then flashes it in place. An item dropped
   * between top-level blocks is wrapped in a fresh list of its kind. */
  private moveUnit(d: Drag, gap: Gap) {
    const { state } = this.view;
    const node = state.doc.nodeAt(d.src.from);
    if (!node || d.src.to !== d.src.from + node.nodeSize) return;
    // The last item leaves with its list; a bare delete would have the
    // schema refill the list with an empty item.
    const $src = state.doc.resolve(d.src.from);
    const lone = d.isItem && $src.parent.childCount === 1;
    const tr = state.tr.delete(lone ? $src.before() : d.src.from, lone ? $src.after() : d.src.to);
    const at = tr.mapping.map(gap.pos);
    const wrap = d.isItem && gap.listPos === null && d.listType !== null;
    const content = wrap ? d.listType!.create(d.listAttrs, node) : node;
    const landed = at + (wrap ? 1 : 0);
    tr.insert(at, content);
    tr.setSelection(TextSelection.near(tr.doc.resolve(landed + 1)));
    this.view.dispatch(tr);
    this.flash(landed);
  }

  /** A brief emerald wash over the landed unit — an overlay, so the editor's
   * own DOM is never touched. */
  private flash(pos: number) {
    requestAnimationFrame(() => {
      const dom = this.view.nodeDOM(pos);
      if (!(dom instanceof HTMLElement)) return;
      const z = 1;
      const parentRect = this.parent().getBoundingClientRect();
      const rect = dom.getBoundingClientRect();
      const overlay = document.createElement("div");
      overlay.className = "ld-flash-overlay";
      overlay.style.top = `${(rect.top - parentRect.top) / z - 2}px`;
      overlay.style.left = `${(rect.left - parentRect.left) / z - 4}px`;
      overlay.style.width = `${rect.width / z + 8}px`;
      overlay.style.height = `${rect.height / z + 4}px`;
      this.parent().appendChild(overlay);
      setTimeout(() => overlay.remove(), 650);
    });
  }
}

export const NoteDragHandle = Extension.create<NoteDragHandleOptions>({
  name: "noteDragHandle",
  addOptions() {
    return { onMenu: null };
  },
  addProseMirrorPlugins() {
    const options = () => this.options;
    return [
      new Plugin<Unit | null>({
        key: KEY,
        state: {
          init: () => null,
          apply: (tr, cur) => {
            const meta = tr.getMeta(KEY) as Unit | null | undefined;
            if (meta !== undefined) return meta;
            if (cur && tr.docChanged) return { from: tr.mapping.map(cur.from), to: tr.mapping.map(cur.to) };
            return cur;
          },
        },
        props: {
          decorations(state) {
            const range = KEY.getState(state);
            if (!range) return null;
            return DecorationSet.create(state.doc, [Decoration.node(range.from, range.to, { class: "ld-drag-src" })]);
          },
        },
        view: (view) => new GripView(view, options),
      }),
    ];
  },
});
