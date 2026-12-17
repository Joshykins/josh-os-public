import bell from "@phosphor-icons/core/fill/bell-fill.svg";
import chat from "@phosphor-icons/core/fill/chats-circle-fill.svg";
import mail from "@phosphor-icons/core/fill/envelope-simple-fill.svg";
import facebook from "@phosphor-icons/core/fill/facebook-logo-fill.svg";
import instagram from "@phosphor-icons/core/fill/instagram-logo-fill.svg";
import messenger from "@phosphor-icons/core/fill/messenger-logo-fill.svg";
import sparkle from "@phosphor-icons/core/fill/sparkle-fill.svg";
import telegram from "@phosphor-icons/core/fill/telegram-logo-fill.svg";
import text from "@phosphor-icons/core/fill/chat-text-fill.svg";
import whatsapp from "@phosphor-icons/core/fill/whatsapp-logo-fill.svg";
import type { InboxSource } from "./model";

const icons = { app: bell, ai: sparkle, chat, mail, facebook, instagram, messenger, telegram, text, whatsapp };

export function SourceBadge({ source }: { source: InboxSource }) {
  const icon = `url("${icons[source.glyph]}") center / contain no-repeat`;
  return (
    <span className="ib-src" data-source={source.glyph} title={source.label}>
      <span aria-hidden className="ib-src-icon" style={{ mask: icon, WebkitMask: icon }} />
      <span className="ib-src-label">{source.label}</span>
    </span>
  );
}
