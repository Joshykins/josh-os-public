// Sync reads from loopback. A separate live listener handles explicit owner reactions.
import { react } from "./reactions.mjs";
import { createHash } from "node:crypto";
import { writeFileSync, existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { load, local } from "./access.mjs";
import { direct, googleAccount, snapshot } from "./match.mjs";

const origin = process.env.JOSH_OS_URL;
if (!origin?.startsWith("https://") || URL.parse(origin)?.origin !== origin) {
  throw Error("Set JOSH_OS_URL to the HTTPS origin of your own Josh OS server.");
}
const endpoint = origin + "/api/phone/beeper";
const once = process.argv.includes("--once");
const statusFile = new URL("status.json", import.meta.url);
let auth, key, plan, planAt = 0;
const synced = new Map();
const log = async (state, stats = {}) => {
  const line = JSON.stringify({ at: new Date().toISOString(), state, ...stats });
  writeFileSync(statusFile, line);
  if (once) console.log(line);
  const health = {
    "waiting-for-google-messages": "pairing",
    "awaiting-approval": "approval",
    "beeper-401": "approval",
    "beeper-403": "approval",
    "no-matches": stats.errors ? "partial" : "checking",
    synced: stats.errors ? "partial" : "synced",
  };
  if (key && !state.startsWith("server-")) {
    await sync({ op: "status", state: health[state] ?? "offline" }).catch(() => {});
  }
};

async function request(url, token, data) {
  const response = await fetch(url, {
    method: data ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(data?.op === "listen" ? 40000 : 15000),
    headers: { authorization: "Bearer " + token, ...(data ? { "content-type": "application/json" } : {}) },
    ...(data ? { body: JSON.stringify(data) } : {}),
  });
  if (!response.ok) throw Error((data ? "server" : "beeper") + "-" + response.status);
  return response.json();
}
const get = path => request(local + "/v1/" + path, auth);
const sync = data => request(endpoint, key, data);

async function list(path, maxPages) {
  let cursor;
  const items = [];
  for (let i = 0; i < maxPages; i++) {
    const suffix = cursor ? (path.includes("?") ? "&" : "?") + "cursor=" + encodeURIComponent(cursor) : "";
    const page = await get(path + suffix);
    items.push(...page.items);
    if (!page.hasMore || !page.oldestCursor || page.oldestCursor === cursor) break;
    cursor = page.oldestCursor;
  }
  return items;
}

export async function run(beeperKey, serverKey, report = log, refresh) {
  auth = beeperKey;
  key = serverKey;
  const account = googleAccount(await get("accounts"));
  if (!account) return report("waiting-for-google-messages");
  const now = Date.now();
  if (!plan || now - planAt > 120000) {
    plan = await sync({ op: "plan" });
    planAt = now;
    if (plan.state !== "plan") throw Error("plan");
  }
  const chats = await list("chats?limit=150&accountIDs=" + encodeURIComponent(account.accountID), 3);
  const eligible = chats.map(chat => direct(account, chat, plan)).filter(Boolean);
  const counts = new Map();
  for (const chat of eligible) counts.set(chat.contact, (counts.get(chat.contact) ?? 0) + 1);
  const stats = { direct: eligible.length, checked: 0, matched: 0, updated: 0, badges: 0, errors: 0 };
  const ordered = eligible.filter(chat => counts.get(chat.contact) === 1);
  // Inspect the busiest chats frequently and rotate through older conversations.
  const recent = ordered.slice(0, 8);
  const others = ordered.slice(8).sort((a, b) => (synced.get(a.chat)?.checked ?? 0) - (synced.get(b.chat)?.checked ?? 0));
  const selected = refresh ? ordered.filter(c => refresh.has(c.chat)) : [...recent, ...others.slice(0, once ? 72 : 6)];
  for (const chat of selected) {
    if (Date.now() - planAt > 260000) { plan = null; break; }
    try {
      const previous = synced.get(chat.chat);
      // Reactions can change without moving a message to the newest page.
      // Revisit the same history window on every pass, including cache hits.
      const messages = await list("chats/" + encodeURIComponent(chat.chatID) + "/messages", 5);
      stats.checked++;
      const signature = createHash("sha256").update(JSON.stringify([account.status, messages.map(m =>
        [m.id, m.timestamp, m.editedTimestamp, m.reactions, m.seen, m.sendStatus?.status, m.sendStatus?.deliveredToUsers, m.isHidden, m.isDeleted]
      )])).digest("hex");
      if (!refresh && previous && signature === previous.signature && now - previous.applied < 120000) {
        previous.checked = now;
        stats.matched += previous.matched;
        stats.badges += previous.badges;
        continue;
      }
      const page = await sync({ op: "prepare", plan: plan.id, contact: chat.contact, chat: chat.chat });
      if (page.state === "changed") { plan = null; break; }
      if (page.state !== "prepared") { stats.errors++; continue; }
      const snap = snapshot(chat, messages, plan.id, page.keys);
      // A chat still being imported cannot prove a standalone emoji is absent.
      if (account.status === "backfilling") {
        snap.complete = false;
        delete snap.covered;
      }
      const result = await sync({ op: "apply", ticket: page.ticket, ...snap });
      if (result.state !== "ready") { stats.errors++; continue; }
      const badges = snap.rows.reduce((n, r) => n + Number(!!r.mine) + Number(!!r.theirs), 0);
      stats.matched += result.matched;
      stats.updated += result.updated;
      stats.badges += badges;
      synced.set(chat.chat, { signature, applied: Date.now(), checked: now, matched: result.matched, badges });
    } catch (e) {
      if (/^(beeper|server)-(401|403|429)$/.test(e.message)) throw e;
      stats.errors++;
    }
  }
  return report(stats.matched ? "synced" : "no-matches", stats);
}

// The Pixel's MMS copy can arrive after Beeper has already updated the badge.
// Re-read only the affected conversation, even when Beeper hasn't changed.
// Coalesce wakeups and serialize reads with normal sync. Never queue a write.
const pending = new Set();
let wake;
function recheck(chat) {
  for (const ms of [1000, 6000, 20000]) setTimeout(() => {
    pending.add(chat);
    wake?.();
  }, ms);
}

async function listen() {
  for (;;) {
    if (!key || !auth) { await delay(1500); continue; }
    const server = key, beeper = auth;
    try {
      const action = await request(endpoint, server, { op: "listen" });
      if (action.state === "idle") continue;
      if (action.state !== "react") { await delay(15000); continue; }
      const state = await react(action, beeper);
      if (state === "confirmed" || state === "queued") recheck(action.chat);
      await request(endpoint, server, { op: "result", command: action.command, state });
    } catch { await delay(3000); }
  }
}

const main = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (main && !once) void listen();
let nextPass = 0;
if (main) do {
  const refresh = pending.size ? new Set(pending) : undefined;
  pending.clear();
  try {
    key ??= load("sync");
    if (!existsSync(new URL("beeper.dpapi", import.meta.url))) await log("awaiting-approval");
    else if (refresh) await run(auth ?? load("beeper"), key, () => {}, refresh);
    else await run(auth ?? load("beeper"), key);
  } catch (e) {
    await log(/^(beeper|server)-\d+$/.test(e.message) ? e.message : "offline");
    auth = key = plan = undefined;
  }
  if (!refresh) nextPass = Date.now() + 30000;
  if (!once && !pending.size && nextPass > Date.now()) await new Promise(resolve => {
    const timer = setTimeout(resolve, nextPass - Date.now());
    wake = () => { clearTimeout(timer); resolve(); };
  });
  wake = undefined;
} while (!once);
