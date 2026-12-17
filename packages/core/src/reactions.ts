import type { ThreadMessage } from "./inbox";
import type { Inbox } from "./schema";

const pictograph = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3)(?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic})*$/u;

/** Only offer to link a single emoji. Being an emoji is never itself evidence of a reaction. */
export function singleEmoji(text: string): boolean {
  return text.length <= 64 && pictograph.test(text);
}

const verbs = new Map([
  ["Liked", "👍"], ["Loved", "❤️"], ["Disliked", "👎"], ["Laughed at", "😂"],
  ["Emphasized", "‼️"], ["Questioned", "❓"],
  ["Removed a like from", "👍"], ["Removed a heart from", "❤️"], ["Removed a dislike from", "👎"],
  ["Removed a laugh from", "😂"], ["Removed an exclamation from", "‼️"], ["Removed a question mark from", "❓"],
]);

/** Full quotation only. Generic "a photo", shortened previews and partial matches are unsafe. */
export function quotedReaction(text: string) {
  // Google Messages wraps the emoji and full quote in zero-width and hair spaces.
  text = text.replace(/^([\u200b])(.+?)\1 to “\u200a(.+)\u200a”$/su, "$2 to “$3”")
    .replace(/^Removed \u200c(.+?)\u200c from “\u200a(.+)\u200a”$/su, "Removed $1 from “$2”");
  const match = /^([^\n]{1,90}) (?:“([\s\S]+)”|"([\s\S]+)")$/u.exec(text);
  if (!match) return null;
  const phrase = match[1]!;
  const quote = match[2] ?? match[3]!;
  if (/(?:…|\.\.\.)$/.test(quote) || text.length >= 8000) return null;
  const custom = /^(?:Reacted (.+) to|(.+) to|Removed (.+) reaction from|Removed (.+) from)$/u.exec(phrase);
  const symbol = custom?.slice(1).find(Boolean);
  const emoji = verbs.get(phrase) ?? (symbol && singleEmoji(symbol) ? symbol : null);
  return emoji ? { emoji, quote, remove: phrase.startsWith("Removed ") } : null;
}

export interface Reaction {
  emoji: string;
  direction: "in" | "out" | "unknown";
  at: number;
  source: string;
  manual: boolean;
}

export function canLink(source: Inbox, target: ThreadMessage, owner: Inbox): boolean {
  return source.kind === "text" && owner.kind === "text" && source.app === "sms" && owner.app === "sms" &&
    !!source.thread && source.thread === owner.thread && !!source.phoneKey && singleEmoji(source.text) &&
    source.deviceId === owner.deviceId && source.id !== owner.id && target.inboxId === owner.id &&
    !target.pending && !target.failed && target.at <= source.at && !owner.reactionLink;
}

/** Called on sorted, fresh lines for one conversation, before slicing for display. */
export function foldReactions(lines: ThreadMessage[], items: ReadonlyMap<string, Inbox>): ThreadMessage[] {
  const hidden = new Set<ThreadMessage>();
  const quoted = new Map<string, ThreadMessage[]>();
  const targets = new Map(lines.map(line => [line.inboxId + ":" + !!line.reply, line]));
  for (const line of lines) {
    const item = items.get(line.inboxId);
    if (!item || line.pending || line.failed) continue;
    if (!line.reply && item.webCopy && !line.web && !item.reactionLink && line.mms && singleEmoji(line.text)) {
      hidden.add(line);
      continue;
    }
    const preview = line.preview;
    if (item.kind !== "text" && !preview) continue;
    const link = !line.reply && item.reactionLink;
    const parsed = !link && !line.web && !line.image ? quotedReaction(line.text) : null;
    let target: ThreadMessage | undefined;
    if (link) {
      const candidate = targets.get(link.id + ":" + link.reply);
      const owner = items.get(link.id);
      if (candidate && owner && canLink(item, candidate, owner) && !hidden.has(candidate)) target = candidate;
    } else if (parsed) {
      const matches = quoted.get(parsed.quote)?.filter(other => other.direction !== line.direction &&
        items.get(other.inboxId)?.deviceId === item.deviceId && other.at < line.at);
      if (matches?.length === 1) target = matches[0];
    }
    if (target) {
      const emoji = parsed?.emoji ?? line.text;
      const previous = target.reactions ?? [];
      const remaining = previous.filter(r => r.direction !== line.direction ||
        (parsed?.remove && r.emoji.replace(/\uFE0F/g, "") !== emoji.replace(/\uFE0F/g, "")));
      if (!parsed?.remove) remaining.push({ emoji, direction: line.direction, at: line.at, source: line.inboxId, manual: !!link });
      target.reactions = remaining;
      hidden.add(line);
    } else if (!preview && !line.image && line.text.length < 8000 && !/^\[(Picture|GIF|Audio|Video|Attachment)\]$/m.test(line.text)) {
      const matches = quoted.get(line.text) ?? [];
      matches.push(line);
      quoted.set(line.text, matches);
    }
  }
  // A native badge belongs to this exact Google message. The latest snapshot
  // replaces both participants, including an empty snapshot after removal.
  for (const line of lines) {
    if (!line.web) {
      // Old Pixel versions saved target-specific badges. Preserve those observations
      // unless a newer source has supplied the state, including an explicit removal.
      const saved = !line.reply && items.get(line.inboxId)?.phoneBadges;
      if (saved && !line.reactions) {
        line.reactions = saved.emoji.filter(singleEmoji).map((emoji, index) => ({
          emoji, direction: "unknown", source: "phone:" + index, manual: false, at: 0,
        }));
      }
      continue;
    }
    const badges = (line.reactions ?? []).filter(r => r.manual);
    for (const direction of ["in", "out"] as const) {
      const emoji = direction === "in" ? line.web.theirs : line.web.mine;
      if (emoji && singleEmoji(emoji) && !badges.some(b => b.direction === direction)) {
        badges.push({ direction, emoji, source: "web:" + direction, manual: false, at: 0 });
      }
    }
    line.reactions = badges;
  }
  return lines.filter(line => !hidden.has(line));
}
