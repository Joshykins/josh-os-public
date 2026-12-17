import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { WORKSPACES, workspaceIds, type Scope } from "@josh-os/core";
import { CheckIcon, ChevronIcon, HomeIcon } from "./icons";
import "./workspaces.css";

const choices: Scope[] = ["all", ...workspaceIds];
const label = (id: Scope) => id === "all" ? "All workspaces" : WORKSPACES[id];

function WorkspaceMark({ id }: { id: Scope }) {
  return (
    <span aria-hidden className={`ws-mark ws-${id}`}>
      {id === "studio" ? <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 19V5l9 10 9-10v14" /></svg> :
        id === "personal" ? <HomeIcon size={17} /> :
        <svg width="17" height="17" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          {id === "all" ? <path d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5" /> :
            <path d="m12 2 8 3v6q0 7-8 11-8-4-8-11V5zM8.5 11.5l2.4 2.4 4.8-5" />}
        </svg>}
    </span>
  );
}

export function WorkspaceSwitch({ scope, select }: { scope: Scope; select: (scope: Scope) => void }) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<number | null>(null);
  const open = active !== null;

  useLayoutEffect(() => {
    if (active !== null) menu.current?.querySelectorAll("button")[active]?.focus();
  }, [active]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setActive(null);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);

  function close() {
    setActive(null);
    trigger.current?.focus();
  }

  function navigate(event: KeyboardEvent) {
    const at = active ?? choices.indexOf(scope);
    switch (event.key) {
      case "Tab":
        if (open) close();
        return;
      case "Escape":
        if (!open) return;
        close();
        break;
      case "ArrowDown": setActive(open ? (at + 1) % choices.length : at); break;
      case "ArrowUp": setActive(open ? (at + choices.length - 1) % choices.length : at); break;
      case "Home": setActive(0); break;
      case "End": setActive(choices.length - 1); break;
      default: {
        if (!open || event.key.length !== 1 || event.ctrlKey || event.altKey || event.metaKey) return;
        const index = choices.findIndex(choice => label(choice).toLowerCase().startsWith(event.key.toLowerCase()));
        if (index < 0) return;
        setActive(index);
      }
    }
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <div className="workspace-switch" ref={root} onKeyDown={navigate}
      onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setActive(null); }}>
      <button type="button" className="ws-trigger" ref={trigger} aria-haspopup="menu"
        aria-expanded={open} aria-controls={open ? id : undefined} aria-label={`Workspace, ${label(scope)}`}
        onClick={() => setActive(open ? null : choices.indexOf(scope))}>
        <WorkspaceMark id={scope} />
        {label(scope)}
        <ChevronIcon size={14} className="ws-arrow" />
      </button>
      {open && <div ref={menu} id={id} className="ws-menu" role="menu" aria-label="Workspace">
        {choices.map((choice, index) => (
          <button type="button" key={choice} role="menuitemradio" aria-checked={scope === choice}
            tabIndex={index === active ? 0 : -1} className={`ws-option ws-${choice}`}
            onClick={() => { close(); select(choice); }}>
            <WorkspaceMark id={choice} />
            {label(choice)}
            {choice === scope && <CheckIcon size={17} />}
          </button>
        ))}
      </div>}
    </div>
  );
}
