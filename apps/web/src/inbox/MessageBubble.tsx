import { useId, type ReactNode } from "react";
import { emojiCount } from "./MessageText";
import { timeOf } from "./model";

interface Props {
  className: string;
  at?: number;
  plainText?: string;
  transport?: string | null;
  receipt?: string | null;
  expanded: boolean;
  toggle: () => void;
  actions?: ReactNode;
  children: ReactNode;
}

export function MessageBubble({ className, at, plainText, transport, receipt, expanded, toggle, actions, children }: Props) {
  const details = useId();
  const count = plainText && emojiCount(plainText);
  return (
    <>
      <div className="ib-bubble-row">
        <div className={className} data-emoji-count={count || undefined}
          role={at === undefined ? undefined : "button"} tabIndex={at === undefined ? undefined : 0}
          aria-expanded={at === undefined ? undefined : expanded}
          aria-controls={at === undefined ? undefined : details}
          onClick={(event) => {
            if (at === undefined || (event.target as Element).closest("a,button,audio,video,dialog") || window.getSelection()?.toString()) return;
            event.currentTarget.focus({ preventScroll: true });
            toggle();
          }}
          onKeyDown={(event) => {
            if (at === undefined || event.currentTarget !== event.target) return;
            if (event.key === "Enter" || event.key === " " || (expanded && event.key === "Escape")) {
              event.preventDefault();
              if (!event.repeat) toggle();
            }
          }}>
          {children}
        </div>
        {actions}
      </div>
      {at !== undefined && (
        <div id={details} className="ib-message-info" aria-hidden={!expanded}>
          <div>
            <time dateTime={new Date(at).toISOString()}>{timeOf(at)}</time>
            {transport && <span>{transport}</span>}
            {receipt && <span>{receipt}</span>}
          </div>
        </div>
      )}
    </>
  );
}
