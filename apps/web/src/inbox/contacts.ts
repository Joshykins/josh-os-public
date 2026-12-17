import { webMessages, type TextThread } from "@josh-os/core";

export interface Contact {
  name: string;
  number: string;
  rcs?: string;
  deviceId?: string;
}

export interface AddressBook {
  synced: boolean;
  allowed: boolean;
  contacts: Contact[];
}

export interface RcsRoute { rcs: string; deviceId: string }

export function rcsRoute(book: AddressBook | null | undefined, number: string | null): RcsRoute | undefined {
  if (!number) return;
  const match = book?.contacts.find(c => c.number === number && c.rcs && c.deviceId);
  if (match?.rcs && match.deviceId) return { rcs: match.rcs, deviceId: match.deviceId };
}

const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const digits = (value: string) => value.replace(/\D/g, "");

// Only merge complete numbers. Never guess the recipient from a shared suffix.
export const numberKey = webMessages.numberKey;

export function recipients(contacts: Contact[], threads: TextThread[]): Contact[] {
  const existing = new Map(threads.map(t => [numberKey(t.thread), t]));
  const covered = new Set<string>();
  const rows = new Map<string, Contact>();
  for (const { name, number, rcs } of contacts) {
    const key = numberKey(number);
    rows.set(fold(name) + "|" + key, { name, number: rcs ? number : existing.get(key)?.thread ?? number });
    covered.add(key);
  }
  for (const { sender, thread } of existing.values()) {
    if (covered.has(numberKey(thread))) continue;
    rows.set("thread:" + thread, { name: sender || thread, number: thread });
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name) || a.number.localeCompare(b.number));
}

export function matching(rows: Contact[], typed: string): Contact[] {
  const query = fold(typed);
  if (!query) return rows;
  const number = /^[+\d ().-]+$/.test(query) ? digits(query) : "";
  const terms = query.split(/\s+/);
  const rank = (row: Contact) => {
    const name = fold(row.name);
    if (name === query || (number && digits(row.number) === number)) return 0;
    if (name.startsWith(query)) return 1;
    if (terms.every(term => name.includes(term)) || (number && digits(row.number).includes(number))) return 2;
    return 3;
  };
  return rows.map(row => ({ row, score: rank(row) })).filter(hit => hit.score < 3)
    .sort((a, b) => a.score - b.score).map(hit => hit.row);
}
