import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { fitSoon, watchWidth } from "./fit";

interface Props {
  value: string;
  /** Called on every keystroke: words are saved as they are typed. */
  onCommit(value: string): void;
  label: string;
  placeholder?: string;
  className?: string;
  /**
   * Take the caret as soon as it appears. "late" waits a moment first, for
   * a field born inside something that is itself still grabbing the caret
   * (a block just placed in a note).
   */
  focus?: boolean | "late";
  /** Enter pressed. Without this, Enter just leaves the field. */
  onEnter?(element: HTMLTextAreaElement): void;
  /** Backspace pressed in an empty field. */
  onEmptyBackspace?(element: HTMLTextAreaElement): void;
  /** Tab (false) or Shift+Tab (true) pressed. */
  onTab?(back: boolean, element: HTMLTextAreaElement): void;
  /** Extra attributes for finding the field (data-*). */
  marks?: Record<`data-${string}`, string>;
  /** Keeps the words on one logical line: no line breaks, even pasted ones. */
  oneLine?: boolean;
}

/**
 * A line of text you can edit where it sits. It looks like plain text
 * until touched, wraps instead of cutting long words off, and grows to fit.
 * Changes made elsewhere show up unless you are typing in it right now.
 */
export function Text({ value, onCommit, label, placeholder, className, focus, onEnter, onEmptyBackspace, onTab, marks, oneLine }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState(value);
  const typing = useRef(false);
  const latest = useRef(value);
  latest.current = value;

  useEffect(() => {
    if (!typing.current) setDraft(value);
  }, [value]);

  // Grows to fit the words, now and whenever they change...
  useLayoutEffect(() => {
    if (ref.current) fitSoon(ref.current);
  }, [draft]);

  // ...and whenever the room for them does.
  useLayoutEffect(() => (ref.current ? watchWidth(ref.current) : undefined), []);

  useEffect(() => {
    if (!focus) return;
    const take = (): void => {
      const element = ref.current;
      if (!element) return;
      element.focus({ preventScroll: true });
      element.setSelectionRange(element.value.length, element.value.length);
    };
    if (focus !== "late") {
      take();
      return;
    }
    const timer = setTimeout(take, 60);
    return () => clearTimeout(timer);
  }, [focus]);

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.nativeEvent.isComposing) return;
    const element = event.currentTarget;
    if (event.key === "Enter" && (oneLine || !event.shiftKey)) {
      event.preventDefault();
      if (onEnter) onEnter(element);
      else element.blur();
    } else if (event.key === "Escape") {
      element.blur();
    } else if (event.key === "Backspace" && element.value === "" && onEmptyBackspace) {
      event.preventDefault();
      onEmptyBackspace(element);
    } else if (event.key === "Tab" && onTab) {
      event.preventDefault();
      onTab(event.shiftKey, element);
    }
  }

  return (
    <textarea
      ref={ref}
      rows={1}
      className={className ? `tk-text ${className}` : "tk-text"}
      value={draft}
      placeholder={placeholder}
      aria-label={label}
      autoComplete="off"
      spellCheck={false}
      enterKeyHint="done"
      onFocus={() => {
        typing.current = true;
      }}
      onBlur={() => {
        typing.current = false;
        setDraft(latest.current);
      }}
      onChange={(event) => {
        const next = oneLine ? event.target.value.replace(/\s*\n\s*/g, " ") : event.target.value;
        setDraft(next);
        onCommit(next);
      }}
      onKeyDown={onKeyDown}
      {...marks}
    />
  );
}
