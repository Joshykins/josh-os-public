// Dragging rows with a mouse or a finger. A mouse drag starts once the
// pointer has moved a little; a finger has to rest on the row first, so
// scrolling the list never picks a row up by accident. While dragging, a
// line shows where the row will land.
//
// Rows that can receive a drop carry `data-drop-row="<id>"`; whole areas
// (a section's heading, an empty section) carry `data-drop-zone="<name>"`.
// Both also carry `data-drop-group`, so tasks only land among tasks and
// steps among steps.
import type { PointerEvent as ReactPointerEvent } from "react";

export type DropTarget = { row: string; side: "before" | "after"; zone: string | null } | { row: null; zone: string };

interface Options {
  id: string;
  group: string;
  /** Words shown beside the pointer while dragging. */
  label: string;
  /** Rows that may not receive this drop (the row itself is always skipped). */
  refuse?: (rowId: string) => boolean;
  /**
   * A handle that exists only for dragging: a finger picks the row up as
   * soon as it moves, without resting first. The handle must not scroll
   * (`touch-action: none`).
   */
  handle?: boolean;
  /** `at` is where on screen the row was let go. */
  onDrop(target: DropTarget, at: { x: number; y: number }): void;
}

const HOLD_MS = 380;
const MOUSE_SLOP = 6;
const TOUCH_SLOP = 9;

let active = false;

// A finger dragging a row must not also scroll the page or call up the
// press-and-hold menu. A browser decides whether a touch may scroll from
// the listeners already in place when the finger lands, so these are
// always there and only speak up while a row is being dragged.
if (typeof document !== "undefined") {
  document.addEventListener(
    "touchmove",
    (event) => {
      if (active && event.cancelable) event.preventDefault();
    },
    { passive: false },
  );
  document.addEventListener("contextmenu", (event) => {
    if (active) event.preventDefault();
  });
}

/** Call from a row's (or a grip's) onPointerDown. */
export function beginRowDrag(event: ReactPointerEvent, options: Options): void {
  if (event.button !== 0 || active) return;
  const source = (event.currentTarget as HTMLElement).closest<HTMLElement>("[data-drop-row]") ?? (event.currentTarget as HTMLElement);
  const pointerId = event.pointerId;
  const touch = event.pointerType !== "mouse" && !options.handle;
  const startX = event.clientX;
  const startY = event.clientY;
  let started = false;
  let target: DropTarget | null = null;
  let line: HTMLElement | null = null;
  let chip: HTMLElement | null = null;
  let lastX = startX;
  let lastY = startY;
  let scrollFrame = 0;
  const scroller = source.closest<HTMLElement>(".content");

  const timer = touch ? window.setTimeout(() => start(), HOLD_MS) : 0;

  function start(): void {
    if (started) return;
    started = true;
    active = true;
    document.body.classList.add("row-dragging");
    source.classList.add("drag-source");
    line = document.createElement("div");
    line.className = "drop-line";
    line.hidden = true;
    chip = document.createElement("div");
    chip.className = "drag-chip";
    chip.textContent = options.label;
    document.body.append(line, chip);
    if (touch) navigator.vibrate?.(8);
    place(lastX, lastY);
    scrollFrame = requestAnimationFrame(autoScroll);
  }

  function find(x: number, y: number): DropTarget | null {
    const under = document.elementFromPoint(x, y);
    if (!under) return null;
    const group = `[data-drop-group="${options.group}"]`;
    const row = under.closest<HTMLElement>(`[data-drop-row]${group}`);
    const zone = under.closest<HTMLElement>(`[data-drop-zone]${group}`);
    if (row) {
      const id = row.dataset.dropRow!;
      if (id === options.id || options.refuse?.(id) || source.contains(row)) return null;
      // Decide by the row's own line, not by whatever it has open beneath it.
      const head = row.querySelector<HTMLElement>("[data-drop-head]") ?? row;
      const box = head.getBoundingClientRect();
      return { row: id, side: y < box.top + box.height / 2 ? "before" : "after", zone: row.dataset.dropIn ?? null };
    }
    if (!zone) return null;
    // Below an area's last row means "at the end"; anywhere else in it means "at the top".
    const rows = [...zone.querySelectorAll<HTMLElement>(`[data-drop-row]${group}`)].filter(
      (candidate) => candidate.dataset.dropRow !== options.id && !source.contains(candidate) && !options.refuse?.(candidate.dataset.dropRow!),
    );
    const last = rows[rows.length - 1];
    if (last && y > last.getBoundingClientRect().bottom) {
      return { row: last.dataset.dropRow!, side: "after", zone: last.dataset.dropIn ?? zone.dataset.dropZone! };
    }
    return { row: null, zone: zone.dataset.dropZone! };
  }

  function place(x: number, y: number): void {
    if (!line || !chip) return;
    chip.style.transform = `translate(${x + 14}px, ${y + 12}px)`;
    target = find(x, y);
    for (const lit of document.querySelectorAll(".drop-zone-lit")) lit.classList.remove("drop-zone-lit");
    if (!target) {
      line.hidden = true;
      return;
    }
    if (target.row === null) {
      line.hidden = true;
      document.querySelector(`[data-drop-zone="${target.zone}"][data-drop-group="${options.group}"]`)?.classList.add("drop-zone-lit");
      return;
    }
    const row = document.querySelector<HTMLElement>(`[data-drop-row="${target.row}"][data-drop-group="${options.group}"]`);
    if (!row) return;
    const box = row.getBoundingClientRect();
    line.hidden = false;
    line.style.left = `${box.left + 6}px`;
    line.style.width = `${box.width - 12}px`;
    line.style.top = `${(target.side === "before" ? box.top : box.bottom) - 1}px`;
  }

  /** Near the top or bottom edge, the list scrolls so far-away rows can be reached. */
  function autoScroll(): void {
    if (!started) return;
    if (scroller) {
      const box = scroller.getBoundingClientRect();
      const edge = 70;
      const speed = lastY < box.top + edge ? -(box.top + edge - lastY) / 5 : lastY > box.bottom - edge ? (lastY - (box.bottom - edge)) / 5 : 0;
      if (speed !== 0) {
        scroller.scrollTop += Math.max(-18, Math.min(18, speed));
        place(lastX, lastY);
      }
    }
    scrollFrame = requestAnimationFrame(autoScroll);
  }

  function onMove(move: PointerEvent): void {
    if (move.pointerId !== pointerId) return;
    lastX = move.clientX;
    lastY = move.clientY;
    const moved = Math.hypot(lastX - startX, lastY - startY);
    if (!started) {
      if (touch) {
        // The finger is scrolling, not holding: let it.
        if (moved > TOUCH_SLOP) finish(false);
        return;
      }
      if (moved < MOUSE_SLOP) return;
      start();
    }
    place(lastX, lastY);
  }

  function onUp(up: PointerEvent): void {
    if (up.pointerId !== pointerId) return;
    finish(true);
  }

  function onKey(key: KeyboardEvent): void {
    if (key.key === "Escape") finish(false);
  }

  function swallowClick(click: MouseEvent): void {
    click.stopPropagation();
    click.preventDefault();
  }

  function finish(drop: boolean): void {
    clearTimeout(timer);
    cancelAnimationFrame(scrollFrame);
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("keydown", onKey);
    if (!started) return;
    started = false;
    active = false;
    document.body.classList.remove("row-dragging");
    source.classList.remove("drag-source");
    for (const lit of document.querySelectorAll(".drop-zone-lit")) lit.classList.remove("drop-zone-lit");
    line?.remove();
    chip?.remove();
    // The click that ends a drag must not also open the row under it.
    window.addEventListener("click", swallowClick, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallowClick, { capture: true }), 60);
    if (drop && target) options.onDrop(target, { x: lastX, y: lastY });
  }

  function onCancel(): void {
    finish(false);
  }

  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("keydown", onKey);
}
