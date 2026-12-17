import { quotedReaction, textThreads, type Inbox, type TextThread, type ThreadMessage } from "@josh-os/core";
import { numberKey, type Contact } from "./contacts";

export const MESSAGES = "com.google.android.apps.messaging";

/** Some Google Messages conversations are absent from the app-readable phone store.
 * Display only unambiguous direct previews after the last imported message.
 * Keep these items out of SMS reply, draft, unread and dismissal logic. */
export function conversations(items: readonly Inbox[], contacts: Contact[]): TextThread[] {
  const selected = new Set(contacts.filter(contact => contact.rcs).map(contact => contact.number));
  const names = new Map<string, string>();
  const recipients = new Map<string, string | null>();
  for (const { name, number } of contacts) {
    const key = numberKey(number);
    names.set(key, name);
    const previous = recipients.get(name);
    recipients.set(name, previous === undefined || previous === number ? number : null);
  }
  const direct = new Map<Inbox, string>();
  const imported = new Set<string>();
  const latestImport = new Map<string, number>();
  for (const item of items) {
    if (item.kind !== "text" || !item.thread) continue;
    imported.add(item.thread);
    if (!item.phoneKey) continue;
    const key = numberKey(item.thread);
    latestImport.set(key, Math.max(latestImport.get(key) ?? 0, item.at));
  }
  const reactions = new Map<string, Inbox[]>();
  const seen = new Set<string>();
  for (const item of items) {
    if (item.kind !== "notification" || item.app !== MESSAGES || !item.sender || item.title !== item.sender ||
        !item.thread || !item.text || item.direction !== "in") continue;
    const number = recipients.get(item.sender);
    if (!number) continue;
    const fingerprint = JSON.stringify([number, item.deviceId, item.at, item.text]);
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    if (imported.has(number) && quotedReaction(item.text)) {
      const list = reactions.get(number) ?? [];
      list.push(item);
      reactions.set(number, list);
    } else if (!selected.has(number) && item.at >= (latestImport.get(numberKey(number)) ?? 0) + 1000) direct.set(item, number);
  }
  const threads = textThreads(items, reactions);
  const byNumber = new Map<string, TextThread>();
  for (const thread of threads) {
    const key = numberKey(thread.thread);
    thread.sender = names.get(key) ?? thread.sender;
    byNumber.set(key, thread);
    const notices = reactions.get(thread.thread);
    if (!notices) continue;
    // Older previews can carry an explicit target, but never keep an old
    // unmatched notification bubble once its history has been imported.
    const cutoff = (latestImport.get(key) ?? 0) + 1000;
    thread.messages = thread.messages.filter(line => !line.preview || line.at >= cutoff);
    for (const notice of notices) thread.latestAt = Math.max(thread.latestAt, notice.at);
  }
  const changed = new Set<TextThread>();
  for (const [item, number] of direct) {
    const key = numberKey(number);
    const existing = byNumber.get(key);
    const thread = existing ?? { key: "sms\u0000" + number, thread: number, sender: item.sender,
      latestAt: item.at, open: 0, messages: [] as ThreadMessage[] };
    if (!existing) {
      byNumber.set(key, thread);
      threads.push(thread);
    }
    thread.latestAt = Math.max(thread.latestAt, item.at);
    thread.messages.push({ inboxId: item.id, direction: "in", at: item.at, text: item.text,
      sender: item.sender, pending: false, failed: false, preview: true });
    changed.add(thread);
  }
  for (const thread of changed) thread.messages.sort((a, b) => a.at - b.at);
  return threads.sort((a, b) => b.latestAt - a.latestAt);
}
