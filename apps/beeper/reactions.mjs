// The only Beeper writes are single, short-lived owner actions. No retry,
// message send, mark-read, or SMS fallback, even after an ambiguous failure.
import { setTimeout as delay } from "node:timers/promises";
import { local } from "./access.mjs";
import { direct, googleAccount, snapshot, emoji, id } from "./match.mjs";

const same = (a, b) => (a ?? "").replace(/\uFE0F/g, "") === (b ?? "").replace(/\uFE0F/g, "");
const valid = value => value === null || (typeof value === "string" && value.length <= 64 && emoji.test(value));

export async function react(action, token) {
  if (!valid(action.emoji) || !valid(action.expected) || same(action.emoji, action.expected) ||
      !/^[a-f0-9-]{36}$/.test(action.command) || !Number.isSafeInteger(action.expires) ||
      action.expires <= Date.now() || action.expires > Date.now() + 30000) return "changed";
  const request = async (path, method = "GET", body) => {
    const r = await fetch(local + "/v1/" + path, {
      method, redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { authorization: "Bearer " + token, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!r.ok) throw Error("rejected");
    return r.json();
  };
  async function pages(path, count) {
    const items = [];
    let cursor;
    for (let i = 0; i < count; i++) {
      const page = await request(path + (cursor ? (path.includes("?") ? "&" : "?") + "cursor=" + encodeURIComponent(cursor) : ""));
      items.push(...page.items);
      if (!page.hasMore || !page.oldestCursor || cursor === page.oldestCursor) break;
      cursor = page.oldestCursor;
    }
    return items;
  }
  let attempted = false;
  try {
    const account = googleAccount(await request("accounts"));
    if (account?.status !== "connected") return "unsupported";
    const plan = { id: action.command, targets: [action.contact] };
    const chats = await pages("chats?limit=150&accountIDs=" + encodeURIComponent(account.accountID), 3);
    const peers = chats.map(c => direct(account, c, plan)).filter(Boolean);
    const peer = peers[0];
    if (peers.length !== 1 || peer.chat !== action.chat) return "changed";
    if (!peer.canReact) return "unsupported";
    const path = "chats/" + encodeURIComponent(peer.chatID) + "/messages";
    const messages = await pages(path, 5);
    const matched = rows => snapshot(peer, rows, action.command, [action.key]).rows;
    const rows = matched(messages);
    const candidates = messages.filter(m => id(peer.chat, m.id) === action.id);
    if (rows.length !== 1 || rows[0].id !== action.id || candidates.length !== 1 ||
        !same(rows[0].mine, action.expected) || action.expires <= Date.now()) return "changed";
    const messageID = candidates[0].id;
    if (!messageID || [messageID, peer.chatID].some(v => v === "." || v === "..")) return "changed";
    const target = path + "/" + encodeURIComponent(messageID);
    const url = target + "/reactions";
    const symbol = action.emoji ?? rows[0].mine;
    attempted = true;
    // Google Messages supports one reaction per person. Replace in one operation.
    const answer = action.emoji === null
      ? await request(url + "/" + encodeURIComponent(symbol), "DELETE")
      : await request(url, "POST", { reactionKey: symbol, transactionID: action.command });
    if (answer.success !== true || answer.chatID !== peer.chatID || answer.messageID !== messageID ||
        !same(answer.reactionKey, symbol)) return "unknown";
    for (const wait of [150, 500, 1200]) {
      await delay(wait);
      const current = matched([await request(target)]);
      if (current.length === 1 && current[0].id === action.id && same(current[0].mine, action.emoji)) return "confirmed";
    }
    return "queued";
  } catch {
    return attempted ? "unknown" : "failed";
  }
}
