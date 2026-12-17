// Pure adapter for Beeper Desktop. No requests, persisted history or message logs.
import { createHash } from "node:crypto";

const clean = s => s.normalize("NFC").replace(/[\u200e\u200f\ufe0f]/g, "").replace(/\s+/gu, " ").trim();
const phone = s => {
  const n = s.replace(/[^0-9+]/g, "");
  return /^\+?1\d{10}$/.test(n) ? n.slice(-10) : n;
};
const hash = value => createHash("sha256").update(value).digest("hex");
export const id = (...values) => BigInt("0x" + hash(JSON.stringify(values)).slice(0, 19)).toString();
export const emoji = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3)(?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic})*$/u;

export function googleAccount(accounts) {
  const found = accounts.filter(account => [account.bridge?.type, account.network, account.bridge?.id].some(value =>
    /^(local-)?(gmessages|google[ _-]?messages)$/i.test(value ?? "")));
  if (found.length !== 1 || !["connected", "backfilling"].includes(found[0].status)) return null;
  return found[0];
}

export function direct(account, chat, plan) {
  if (chat.accountID !== account.accountID || chat.type !== "single" || chat.merge || chat.mergedIntoChatID ||
      chat.participants?.hasMore || !chat.id) return null;
  const users = chat.participants?.items ?? [];
  const self = new Set([account.user?.id, ...users.filter(u => u.isSelf).map(u => u.id)].filter(Boolean));
  const others = users.filter(u => !self.has(u.id));
  if (others.length !== 1 || !others[0].id) return null;
  const other = others[0];
  const names = [other.fullName, chat.title].filter(Boolean).map(s => hash(plan.id + clean(s)));
  const options = other.phoneNumber ? [hash(plan.id + "tel:" + phone(other.phoneNumber))] : names;
  const hits = new Set(options.filter(key => plan.targets.includes(key)));
  if (hits.size !== 1) return null;
  const canReact = !!other.phoneNumber && !chat.isReadOnly && chat.capabilities?.reaction === 2 &&
    chat.capabilities?.reactionCount === 1 && !chat.capabilities?.allowedReactions;
  return { self, room: id(chat.id), canReact, other: other.id, contact: [...hits][0], chat: id(account.accountID, chat.id),
    accountID: account.accountID, chatID: chat.id };
}

function fingerprint(message, out, salt) {
  const minute = Math.floor(Date.parse(message.timestamp) / 60000);
  if (!Number.isFinite(minute)) return;
  const parts = (message.attachments ?? []).map(a =>
    ({ img: "[Picture]", audio: "[Audio]", video: "[Video]" })[a.type] ?? "[Attachment]");
  let text = clean(message.text ?? "");
  if (parts.length && message.attachments.some(a => a.fileName === text)) text = "";
  if (!text && !parts.length) return;
  return hash(salt + JSON.stringify([minute, out ? "out" : "in", text, parts.sort().join(" ")]));
}

function receipt(m, peer) {
  if (m.seen === true || (typeof m.seen === "string" && m.seen) || m.seen?.[peer]) return "Read";
  if (m.sendStatus?.deliveredToUsers?.includes(peer)) return "Delivered";
  return m.sendStatus?.status === "SUCCESS" ? "Sent" : "";
}

/** Messages are newest first. A missing older page cannot invalidate a fully
 * covered recent interval. A gap inside that interval must never hide emoji. */
export function snapshot(conversation, messages, salt, keys) {
  const rows = [];
  const positions = new Map(keys.map((key, index) => [key, index]));
  const seen = new Set();
  const self = new Set(conversation.self);
  const source = messages.filter(m => m.accountID === conversation.accountID && m.chatID === conversation.chatID);
  for (const m of source) if (m.isSender && m.senderID && m.senderID !== conversation.other) self.add(m.senderID);
  const newest = source.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  let covered;
  const gap = () => { covered ??= rows.length; };
  for (const message of newest) {
    if (message.type === "REACTION") continue;
    if (!message.id) { gap(); continue; }
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    const out = message.isSender === true || self.has(message.senderID);
    if (message.isDeleted || message.isHidden || (!out && message.senderID !== conversation.other) ||
        (message.sendStatus && message.sendStatus.status !== "SUCCESS")) {
      gap();
      continue;
    }
    const index = positions.get(fingerprint(message, out, salt));
    if (index === undefined) { gap(); continue; }
    const row = { index, room: conversation.room, ...(conversation.canReact ? { canReact: true } : {}), id: id(conversation.chat, message.id), status: out ? receipt(message, conversation.other) : "" };
    let valid = true;
    for (const reaction of message.reactions ?? []) {
      const who = self.has(reaction.participantID) ? "mine" : reaction.participantID === conversation.other ? "theirs" : null;
      if (!who || row[who] || !emoji.test(reaction.reactionKey) || reaction.reactionKey.length > 64) { valid = false; break; }
      row[who] = reaction.reactionKey;
    }
    if (valid) rows.push(row);
    else gap();
  }
  return { rows, complete: covered === undefined, latest: true, ...(covered ? { covered } : {}) };
}
