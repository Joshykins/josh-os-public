// The shared bits of every floating menu in notes: where it goes, when it
// closes, and what a row in it looks like.
import { useEffect, useRef, type ReactNode, type RefObject } from "react";

/** True on phones and tablets, where there is no hover and a keyboard slides up. */
export const isTouch = (): boolean => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

/** The part of the screen not covered by an on-screen keyboard. */
export function visibleBox(): { top: number; bottom: number; left: number; right: number } {
  const vv = window.visualViewport;
  if (!vv) return { top: 0, bottom: innerHeight, left: 0, right: innerWidth };
  return { top: vv.offsetTop, bottom: vv.offsetTop + vv.height, left: vv.offsetLeft, right: vv.offsetLeft + vv.width };
}

/** Places a floating menu beside `anchor`: under it, or over it when there is no room. */
export function place(el: HTMLElement, anchor: { left: number; top: number; bottom: number }): void {
  const box = visibleBox();
  const margin = 8;
  const width = el.offsetWidth;
  const height = el.offsetHeight;
  let top = anchor.bottom + 6;
  if (top + height > box.bottom - margin && anchor.top - 6 - height >= box.top + margin) top = anchor.top - 6 - height;
  top = Math.max(box.top + margin, Math.min(top, box.bottom - margin - height));
  const left = Math.max(box.left + margin, Math.min(anchor.left, box.right - margin - width));
  el.style.top = `${top}px`;
  el.style.left = `${left}px`;
}

/** Closes a floating thing on a press outside it, or Escape. */
export function useDismiss(ref: RefObject<HTMLElement | null>, open: boolean, onClose: () => void, trigger?: HTMLElement): void {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (ref.current && !ref.current.contains(target) && !trigger?.contains(target)) close.current();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close.current();
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open, ref, trigger]);
}

export function MenuRow({
  icon,
  label,
  keys,
  danger,
  onClick,
}: {
  icon?: ReactNode;
  label: string;
  keys?: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" role="menuitem" className={danger ? "nt-menu-item danger" : "nt-menu-item"} onClick={onClick}>
      {icon ? <span className="nt-menu-mark">{icon}</span> : null}
      <span className="nt-menu-title">{label}</span>
      {keys ? <span className="nt-menu-keys">{keys}</span> : null}
    </button>
  );
}
