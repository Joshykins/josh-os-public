import type { TextThread } from "@josh-os/core";
import { ChatIcon } from "../ui/icons";
import { textsPath } from "./actions";
import { rcsRoute, type AddressBook } from "./contacts";
import { RCS_SOURCE, SMS_SOURCE, whenOf } from "./model";
import { SourceBadge } from "./SourceBadge";

export interface ConversationSummary {
  href: string;
  name: string;
  number?: string;
  group: boolean;
  rcs: boolean;
  unread: boolean;
  preview: string;
  at: number;
}

export function phoneSummary(entry: TextThread, book: AddressBook | null | undefined, threadPath: (number: string) => string = textsPath): ConversationSummary {
  const last = entry.messages.at(-1);
  const body = last?.text ?? "";
  const preview = (last?.direction === "out" ? "You: " : "") +
    (last?.image ? (body ? "Picture · " : "Picture") : "") +
    (last?.mms ? body.replace(/^\[(Picture|GIF|Video|Audio)\]$/gm, "$1") : body);
  return {
    href: threadPath(entry.thread), name: entry.sender || entry.thread, number: entry.thread,
    group: false, rcs: !!rcsRoute(book, entry.thread), unread: entry.open > 0, preview, at: entry.latestAt,
  };
}

export function ConversationRow({ entry, now }: { entry: ConversationSummary; now: number }) {
  const { href, name, number, group, rcs, unread, preview, at } = entry;
  return (
    <li className="row ib-row">
      <div className="row-wrap">
        <a className="row-inner ib-inner ib-convo-row" href={href} draggable={false}>
          <span className="ib-avatar" aria-hidden>
            {group ? <ChatIcon size={18} /> : name === number ? "#" : Array.from(name.trim())[0]?.toUpperCase()}
          </span>
          <span className="ib-main">
            <span className="ib-top">
              <SourceBadge source={rcs ? RCS_SOURCE : SMS_SOURCE} />
              <span className="ib-person">
                <span className="ib-who">{name}</span>
                {unread && <i className="ib-unread" role="img" aria-label="Unread" />}
                {!group && number && name !== number && <span className="ib-number">{number}</span>}
              </span>
              {at > 0 && <span className="ib-when">{whenOf(at, now)}</span>}
            </span>
            <span className="ib-line one">{group && "Group · "}{preview.replace(/\s+/g, " ") || "No messages yet"}</span>
          </span>
        </a>
      </div>
    </li>
  );
}
