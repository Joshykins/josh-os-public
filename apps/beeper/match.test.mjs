import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { direct, googleAccount, snapshot } from "./match.mjs";

const hash = value => createHash("sha256").update(value).digest("hex");
const account = { accountID: "account", user: { id: "me" }, bridge: { type: "gmessages" }, status: "connected" };
const peer = { id: "them", phoneNumber: "+12025550123" };
const chat = { id: "chat", accountID: "account", type: "single", participants: { items: [peer, { id: "me", isSelf: true }] } };
const plan = { id: "salt", targets: [hash("salttel:2025550123")] };
const match = direct(account, chat, plan);
const message = { id: "m", accountID: account.accountID, chatID: chat.id, senderID: peer.id,
  timestamp: new Date(300000).toISOString(), text: "existing filtered history" };
const key = (body, side = "in", media = "") => hash("salt" + JSON.stringify([5, side, body, media]));

test("accept one Google account and a saved direct contact, no name fallback on an explicit number mismatch", () => {
  assert.equal(googleAccount([account]), account);
  assert.equal(googleAccount([account, account]), null);
  assert.equal(googleAccount([{ ...account, bridge: { type: "other" } }]), null);
  assert.ok(match);
  assert.equal(direct(account, { ...chat, type: "group" }, plan), null);
  assert.equal(direct(account, { ...chat, accountID: "other" }, plan), null);
  assert.equal(direct(account, { ...chat, title: "Sam" }, { ...plan, targets: [hash("saltSam")] }), null);
});
test("both reaction participants, changes, removals, media and receipts use their message IDs", () => {
  const picture = { ...message, id: "b", attachments: [{ type: "img", fileName: "pic.png" }], text: "pic.png",
    senderID: "me", isSender: true, seen: { them: true }, reactions: [{ participantID: "them", reactionKey: "👍" }] };
  const reactions = [{ participantID: "me", reactionKey: "❤️" }, { participantID: "them", reactionKey: "😂" }];
  const get = reactions => snapshot(match, [{ ...message, reactions }, picture], plan.id, [key(message.text), key("", "out", "[Picture]")]);
  const a = get(reactions);
  assert.equal(a.complete, true);
  assert.equal(a.rows[0].mine, "❤️");
  assert.equal(a.rows[0].theirs, "😂");
  assert.equal(a.rows[1].theirs, "👍");
  assert.equal(a.rows[1].status, "Read");
  assert.equal(get([{ ...reactions[0], reactionKey: "😮" }]).rows[0].mine, "😮");
  assert.equal(get([]).rows[0].id, a.rows[0].id);
  assert.equal(get([]).rows[0].mine, undefined);
  assert.equal(JSON.stringify(a).includes(message.text), false);
});
test("private, unmatched and foreign message data cannot enter a sync packet", () => {
  const data = snapshot(match, [{ ...message, text: "Your OTP 852916" },
    { ...message, id: "q", accountID: "other" }, { ...message, id: "p", chatID: "another" },
    { ...message, id: "t", reactions: [{ participantID: "me", reactionKey: "private words" }] }],
  plan.id, [key(message.text)]);
  assert.deepEqual(data, { rows: [], complete: false, latest: true });
});

test("the recent interval stops at a filtered or missing message while older matches still sync", () => {
  const row = (index, text) => ({ ...message, id: String(index), timestamp: new Date(index * 60000).toISOString(), text });
  const rows = [row(1, "old"), row(2, "filtered"), row(3, "third"), row(4, "fourth")];
  const keys = rows.map((m, i) => hash("salt" + JSON.stringify([i + 1, "in", m.text, ""])));
  keys[1] = "unrelated";
  const snap = snapshot(match, rows, plan.id, keys);
  assert.equal(snap.complete, false);
  assert.equal(snap.covered, 2);
  assert.deepEqual(snap.rows.map(r => r.index), [3, 2, 0]);
  assert.equal(snapshot(match, [...rows, row(5, "unknown")], plan.id, keys).covered, undefined);
});

process.env.JOSH_OS_URL = "https://josh.example";

test("worker only reads Beeper and posts matched metadata to the scoped Josh OS endpoint", async t => {
  const { run } = await import("./sync.mjs");
  const calls = [], posted = [], reports = [];
  let accounts = [];
  const respond = value => Response.json(value);
  const result = (state, data) => reports.push({ state, ...data });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const { origin, pathname } = new URL(url);
    assert.equal(options.redirect, "error");
    if (origin === "http://127.0.0.1:23373") {
      assert.equal(options.method, "GET");
      assert.equal(options.headers.authorization, "Bearer LOCAL");
      calls.push(pathname);
      if (pathname === "/v1/accounts") return respond(accounts);
      if (pathname === "/v1/chats") return respond({ items: [chat, { ...chat, type: "group", id: "group" }] });
      assert.equal(pathname, "/v1/chats/chat/messages");
      return respond({ items: [{ ...message, reactions: [{ participantID: "me", reactionKey: "❤️" }] },
        { ...message, id: "x", text: "verification code 929418" }] });
    }
    assert.equal(url, "https://josh.example/api/phone/beeper");
    assert.equal(options.method, "POST");
    assert.equal(options.headers.authorization, "Bearer SCOPED");
    const data = JSON.parse(options.body);
    posted.push(data);
    if (data.op === "plan") return respond({ ...plan, state: "plan" });
    if (data.op === "prepare") return respond({ state: "prepared", ticket: "ticket", keys: [key(message.text)] });
    return respond({ state: "ready", updated: 1, matched: 1 });
  });
  await run("LOCAL", "SCOPED", result);
  assert.equal(reports[0].state, "waiting-for-google-messages");
  assert.deepEqual(posted, []);
  accounts = [account];
  await run("LOCAL", "SCOPED", result);
  assert.deepEqual(calls, ["/v1/accounts", "/v1/accounts", "/v1/chats", "/v1/chats/chat/messages"]);
  assert.deepEqual(posted.map(d => d.op), ["plan", "prepare", "apply"]);
  assert.equal(posted[2].rows[0].mine, "❤️");
  assert.equal(reports[1].state, "synced");
  assert.equal(reports[1].errors, 0);
  // A late Pixel copy changes the phone history only. A targeted recheck
  // must request fresh keys even with an unchanged Beeper signature.
  posted.length = 0;
  await run("LOCAL", "SCOPED", result);
  await run("LOCAL", "SCOPED", result, new Set(["different-chat"]));
  assert.deepEqual(posted, []);
  await run("LOCAL", "SCOPED", result, new Set([match.chat]));
  assert.deepEqual(posted.map(d => d.op), ["prepare", "apply"]);
  assert.equal(posted[1].rows[0].mine, "❤️");
  assert.doesNotMatch(JSON.stringify([posted, reports]), /verification|929418|filtered history|2025550123|LOCAL|SCOPED/);
});

test("a cached chat still picks up a changed and removed reaction on the fifth page", async t => {
  const { run } = await import("./sync.mjs?history");
  const applied = [];
  let reaction = "❤️";
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/v1/accounts") return Response.json([account]);
    if (pathname === "/v1/chats") return Response.json({ items: [chat] });
    if (pathname === "/v1/chats/chat/messages") {
      assert.equal(options.method, "GET");
      const page = Number(searchParams.get("cursor") ?? 1);
      if (page < 5) return Response.json({
        items: [{ ...message, id: "page-" + page, text: "newer " + page }],
        hasMore: true, oldestCursor: String(page + 1),
      });
      return Response.json({ items: [{ ...message, reactions: reaction ? [{ participantID: "me", reactionKey: reaction }] : [] }] });
    }
    const data = JSON.parse(options.body);
    if (data.op === "plan") return Response.json({ ...plan, state: "plan" });
    if (data.op === "prepare") return Response.json({ state: "prepared", ticket: "one", keys: [key(message.text)] });
    applied.push(data.rows[0]);
    return Response.json({ state: "ready", updated: 1, matched: 1 });
  });
  for (const value of ["❤️", "❤️", "👍", null]) {
    reaction = value;
    await run("LOCAL", "SCOPED", (state, stats) => {
      assert.equal(state, "synced");
      assert.equal(stats.matched, 1);
      assert.equal(stats.errors, 0);
    });
  }
  assert.deepEqual(applied.map(r => r.mine), ["❤️", "👍", undefined]);
  assert.equal(new Set(applied.map(r => r.id)).size, 1);
});

test("one native write per explicit action, no text fallback, retry or stale reaction", async t => {
  const { react } = await import("./reactions.mjs");
  const { id } = await import("./match.mjs");
  const command = "9f08e81a-c86d-4b72-8dc9-e8ba77acbeef";
  const selected = {
    command, contact: hash(command + "tel:2025550123"), key: hash(command + JSON.stringify([5, "in", message.text, ""])),
    chat: match.chat, id: id(match.chat, message.id), expected: null, emoji: "❤️", expires: Date.now() + 12000,
  };
  let mine = null, support = 2, lost = false;
  const writes = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const { pathname, origin } = new URL(url);
    assert.equal(origin, "http://127.0.0.1:23373");
    assert.equal(options.redirect, "error");
    if (pathname === "/v1/accounts") return Response.json([account]);
    if (pathname === "/v1/chats") return Response.json({ items: [
      { ...chat, capabilities: { reaction: support, reactionCount: 1 } },
    ] });
    const m = { ...message, reactions: mine ? [{ participantID: "me", reactionKey: mine }] : [] };
    if (pathname === "/v1/chats/chat/messages") return Response.json({ items: [m] });
    if (pathname === "/v1/chats/chat/messages/m") return Response.json(m);
    writes.push([options.method, decodeURIComponent(pathname), options.body && JSON.parse(options.body)]);
    if (lost) throw Error("lost");
    const reactionKey = options.body ? JSON.parse(options.body).reactionKey : mine;
    mine = options.body ? reactionKey : null;
    return Response.json({ success: true, reactionKey, chatID: chat.id, messageID: message.id });
  });
  for (const change of [{ id: "9" }, { expected: "😂" }, { contact: "wrong" }, { key: "wrong" }, { expires: 0 }, { emoji: "text" }]) {
    assert.notEqual(await react({ ...selected, ...change }, "fixture"), "confirmed");
  }
  support = 1;
  assert.equal(await react(selected, "fixture"), "unsupported");
  assert.equal(writes.length, 0);
  support = 2;
  assert.equal(await react(selected, "fixture"), "confirmed");
  assert.equal(await react({ ...selected, expected: "❤️", emoji: "👍" }, "fixture"), "confirmed");
  assert.equal(await react({ ...selected, expected: "👍", emoji: null }, "fixture"), "confirmed");
  const url = "/v1/chats/chat/messages/m/reactions";
  assert.deepEqual(writes, [
    ["POST", url, { reactionKey: "❤️", transactionID: command }],
    ["POST", url, { reactionKey: "👍", transactionID: command }],
    ["DELETE", url + "/👍", undefined],
  ]);
  lost = true;
  assert.equal(await react(selected, "fixture"), "unknown");
  assert.equal(writes.length, 4);
});
