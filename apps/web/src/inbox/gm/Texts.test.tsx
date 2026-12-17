// @vitest-environment jsdom
import { InboxSchema, type Inbox } from "@josh-os/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoreProvider } from "../../sync/react";
import { SyncStore } from "../../sync/store";
import { readInboxRoute } from "../model";
import { Texts } from "../Texts";
import { chatPath, linkedPath, pixelPath, pixelThreadPath, textsPath } from "../actions";
import { LIMIT, mediaUrl } from "./Media";
import { messagesPath, type Chat, type Message, type Status } from "./api";

const time = Date.now();
const team: Chat = { id: "a/b+c?", name: "Team", group: true, rcs: true, unread: true, preview: "Hey", at: time };
const friend = { ...team, id: "b", name: "Pat", number: "+15555555", group: false, unread: false };
const first: Message = { id: "1", chat: team.id, sender: "Alex", at: time, text: "Hello", mine: false, status: "", media: [] };
const fetchMock = vi.fn<(path: string, options: RequestInit) => Promise<Response>>();
let root: Root;
let status: Status;
let store: SyncStore;
let responses: Map<string, () => Promise<Response>>;
const reply = (path: string, body: object, code = 200) => responses.set(path, async () => Response.json(body, { status: code }));
const posted = (path: string) => fetchMock.mock.calls.filter(([url]) => url === "/api/gm/" + path).map(([, options]) => JSON.parse(String(options.body)));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:review");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  history.replaceState(null, "", "#/inbox/texts");
  status = { state: "ready" };
  responses = new Map([["status", async () => Response.json(status)]]);
  reply("chats", { chats: [team, friend] });
  reply(messagesPath(team.id), { messages: [first] });
  reply(messagesPath(friend.id), { messages: [] });
  reply("send", { status: "Accepted" });
  fetchMock.mockReset().mockImplementation(async (path) => {
    if (path === "/api/phone/contacts") return Response.json({ allowed: true, synced: true, contacts: [{ name: "Taylor", number: "+15551234567" }] });
    const handler = responses.get(path.replace(/^\/api\/gm\//, ""));
    if (!handler) throw new Error("Unexpected request " + path);
    return handler();
  });
  store = new SyncStore();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function open(chatId?: string, thread: string | null = null, source?: "gm" | "pixel", items: Inbox[] = []) {
  await act(async () => root.render(
    <StoreProvider store={store}>
      <Texts items={items} thread={thread} source={source} now={time} chatId={chatId} />
    </StoreProvider>
  ));
}

const find = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const click = async (label: string) => {
  const button = [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === label || el.getAttribute("aria-label") === label);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
};
async function type(selector: string, value: string) {
  const field = find<HTMLInputElement | HTMLTextAreaElement>(selector);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const sync = () => act(async () => { document.dispatchEvent(new Event("visibilitychange")); });

describe("Texts", () => {
  it("preserves Pixel contacts and safeguards, keeping opaque linked ids separate from phone numbers", async () => {
    status = { state: "disabled" };
    await open();
    expect(find('[aria-label="Name or phone number"]')).toBeTruthy();
    expect(document.body.textContent).not.toContain("Google Messages");
    expect(readInboxRoute(["texts", "gm", team.id])).toMatchObject({ thread: null, source: "gm", chatId: team.id });
    expect(readInboxRoute(["texts", "pixel"])).toMatchObject({ thread: null, source: "pixel" });
    await open(team.id);
    expect(find("textarea")).toBeNull();
    expect(document.body.textContent).toContain("Not configured");
    expect(fetchMock.mock.calls.every(([path]) => ["/api/gm/status", "/api/phone/contacts"].includes(path))).toBe(true);
    status = { state: "ready" };
    const route = readInboxRoute(["texts", "pixel", friend.number]);
    expect(route).toMatchObject({ thread: friend.number, source: "pixel" });
    await open(undefined, route.thread, route.source);
    fetchMock.mockClear();
    await sync();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(find("a").getAttribute("href")).toBe(pixelPath);
    await type("textarea", "Pixel draft");
    await click("Send");
    expect(find(".ib-confirm-send")).toBeNull();
    expect(posted("send")).toEqual([]);
    expect(store.list("inbox")).toMatchObject([{ thread: "+15555555", reply: "Pixel draft", replyState: "queued" }]);
    expect(find<HTMLTextAreaElement>("textarea").value).toBe("");
    await open(undefined, null, "pixel");
    expect(find(".gm-bar a").getAttribute("href")).toBe(linkedPath);
    expect(find('[aria-label="Name or phone number"]')).toBeTruthy();
    await click("Contacts");
    expect(find(".ib-recipient").getAttribute("href")).toBe(pixelThreadPath("+15551234567"));
  });

  it("resolves a number bookmark to the direct hosted composer before offering a send", async () => {
    const thread = "+15551234567";
    const direct = { ...friend, number: "(555) 123-4567" };
    const copy = InboxSchema.parse({ id: "copy", thread, kind: "text", app: "sms", text: "Pixel copy", at: time, createdAt: time });
    history.replaceState(null, "", textsPath(thread));
    let finish!: (response: Response) => void;
    responses.set("chats", () => new Promise(resolve => { finish = resolve; }));
    await open(undefined, thread, undefined, [copy]);
    expect(find("textarea")).toBeNull();
    expect(find(".ib-src")).toBeNull();
    const chats = [direct, { ...team, number: thread }];
    await act(async () => finish(Response.json({ chats })));
    expect(location.hash).toBe(chatPath(direct.id));
    expect(fetchMock.mock.calls.every(([url]) => url.startsWith("/api/gm/"))).toBe(true);
    let loadThread!: (response: Response) => void;
    responses.set(messagesPath(direct.id), () => new Promise(resolve => { loadThread = resolve; }));
    const route = readInboxRoute(location.hash.split("/").slice(2).map(decodeURIComponent));
    await open(route.chatId, route.thread, route.source, [copy]);
    expect(find<HTMLTextAreaElement>("textarea").placeholder).toBe("Message");
    expect(document.body.textContent).not.toContain("SMS");
    reply("chats", { chats });
    reply(messagesPath(direct.id), { chat: direct, messages: [] });
    await act(async () => {
      finish(Response.json({ chats }));
      loadThread(Response.json({ chat: direct, messages: [] }));
    });
    expect(find(".ib-src").textContent).toBe("RCS");
    expect(find<HTMLTextAreaElement>("textarea").placeholder).toBe("RCS message");
    await type("textarea", "Test");
    await click("Send");
    expect(posted("send")).toEqual([expect.objectContaining({ chat: direct.id, expectedRcs: true })]);
    expect(store.list("inbox")).toEqual([]);
  });

  it("keeps the phone composer stable for unmatched numbers and never guesses between direct chats", async () => {
    reply("chats", { chats: [friend, { ...friend, id: "other" }] });
    await open(undefined, friend.number);
    expect(find(".ib-src").textContent).toBe("SMS");
    await type("textarea", "Keep this");
    reply("chats", { chats: [friend] });
    await sync();
    expect(find<HTMLTextAreaElement>("textarea").value).toBe("Keep this");
    await open(undefined, "+16505555555");
    expect(find(".ib-src").textContent).toBe("SMS");
    expect(location.hash).toBe(textsPath());
  });

  it("retries a failed hosted lookup without exposing an SMS composer or overriding later navigation", async () => {
    status = { state: "offline" };
    await open(undefined, friend.number);
    expect(find("textarea")).toBeNull();
    expect(find("a").getAttribute("href")).toBe(pixelThreadPath(friend.number));
    let finish!: (response: Response) => void;
    responses.set("chats", () => new Promise(resolve => { finish = resolve; }));
    status = { state: "ready" };
    await sync();
    await open(undefined, friend.number, "pixel");
    await act(async () => finish(Response.json({ chats: [friend] })));
    expect(location.hash).toBe(textsPath());
    expect(find(".ib-src").textContent).toBe("SMS");
  });

  it("does not flash a duplicate Pixel row while Google Messages is loading", async () => {
    const copy = InboxSchema.parse({ id: "copy", thread: friend.number, kind: "text", app: "sms", text: "Pixel copy", at: time, createdAt: time });
    let finish!: (response: Response) => void;
    responses.set("chats", () => new Promise(resolve => { finish = resolve; }));
    await open(undefined, null, undefined, [copy]);
    expect(find(".ib-convo-row")).toBeNull();
    await act(async () => finish(Response.json({ chats: [friend] })));
    expect(document.querySelectorAll(".ib-convo-row")).toHaveLength(1);
    expect(find(".ib-convo-row").getAttribute("href")).toBe(chatPath(friend.id));
  });

  it("combines direct chats by complete number and keeps groups and phone-only conversations searchable", async () => {
    reply("chats", { chats: [friend, { ...team, number: "+15551234567" }] });
    const sms = (thread: string, text: string) => InboxSchema.parse({
      id: thread, thread, kind: "text", direction: "in", app: "sms", text, at: time + 100, createdAt: time,
    });
    const number = "+15551234567";
    await open(undefined, null, undefined, [sms("+1 (555) 5555", "Duplicate"), sms(number, "Phone only")]);
    expect(document.querySelectorAll(".ib-convo-row")).toHaveLength(3);
    expect(find(".ib-convo-row").getAttribute("href")).toBe(textsPath(number));
    expect(document.body.textContent).not.toContain("Duplicate");
    expect([...document.querySelectorAll(".ib-convo-row")].map(row => row.getAttribute("href"))).toContain(chatPath(friend.id));
    await click("Groups");
    expect(document.querySelectorAll(".ib-convo-row")).toHaveLength(1);
    expect(find(".ib-who").textContent).toBe("Team");
    await click("All");
    await type("input[type=search]", "phone only");
    expect(find(".ib-who").textContent).toBe("Taylor");
    expect(store.list("inbox")).toEqual([]);
  });

  it("places a bubble immediately, keeps the next draft and replaces only the matching transaction", async () => {
    let finish!: (response: Response) => void;
    responses.set("send", () => new Promise(resolve => { finish = resolve; }));
    const previous = { ...first, mine: true, status: "Read", text: "from t3 code" };
    reply(messagesPath(team.id), { messages: [previous] });
    await open(team.id);
    await type("textarea", previous.text);
    await click("Send");
    const id = posted("send")[0].id;
    expect(find<HTMLTextAreaElement>("textarea").value).toBe("");
    expect(document.querySelectorAll(".ib-bubble.out")).toHaveLength(2);
    expect(find(".ib-said [role=status]").textContent).toBe("Sending…");
    await type("textarea", "Next draft");
    await act(async () => finish(Response.json({ status: "Accepted" })));
    expect(find(".ib-said [role=status]").textContent).toBe("Accepted");
    expect(find<HTMLTextAreaElement>("textarea").value).toBe("Next draft");
    reply(messagesPath(team.id), { messages: [previous, { ...previous, id: "2", clientId: id, status: "Delivered", at: Date.now() }] });
    await sync();
    expect(document.querySelectorAll(".ib-bubble.out")).toHaveLength(2);
    expect(find(".ib-said [role=status]").textContent).toBe("Delivered");
    expect(find(".ib-bubble").getAttribute("aria-controls")).toBe(find(".ib-message-info").id);
    expect(find(".ib-message-info time")).toBeTruthy();
    expect(posted("send")).toHaveLength(1);
    expect(store.list("inbox")).toEqual([]);
  });

  it("keeps consecutive identical sends separate even when replies arrive out of order", async () => {
    const finish: ((response: Response) => void)[] = [];
    responses.set("send", () => new Promise(resolve => { finish.push(resolve); }));
    await open(team.id);
    for (let i = 0; i < 2; i++) {
      await type("textarea", "Again");
      await click("Send");
    }
    const [a, b] = posted("send");
    expect(a.id).not.toBe(b.id);
    expect(document.querySelectorAll(".ib-bubble.out")).toHaveLength(2);
    const second = { ...first, id: "second", clientId: b.id, at: Date.now(), mine: true, text: "Again", status: "Delivered" };
    reply(messagesPath(team.id), { messages: [first, second] });
    await sync();
    expect(document.querySelectorAll(".ib-bubble.out")).toHaveLength(2);
    await act(async () => finish[1]!(Response.json({ status: "Accepted" })));
    expect(document.body.textContent).toContain("Delivered");
    const other = { ...second, id: "other", clientId: undefined, status: "Sent" };
    reply(messagesPath(team.id), { messages: [first, other, second] });
    await act(async () => finish[0]!(Response.json({ status: "Accepted" })));
    await sync();
    expect(document.querySelectorAll(".ib-bubble.out")).toHaveLength(2);
    expect(document.body.textContent).not.toContain("Accepted");
    expect(document.body.textContent).not.toContain("Sending…");
  });

  it("can recover a rejected message without overwriting a newer draft", async () => {
    let finish!: (response: Response) => void;
    responses.set("send", () => new Promise(resolve => { finish = resolve; }));
    await open(team.id);
    await type("textarea", "First draft");
    await click("Send");
    await type("textarea", "Next draft");
    await act(async () => finish(Response.json({ error: "Check this message." }, { status: 400 })));
    expect(find(".ib-bubble.out")).toBeNull();
    expect(find('[role=alert]').textContent).toBe("Check this message.");
    expect(find<HTMLTextAreaElement>("textarea").value).toBe("Next draft");
    await type("textarea", "");
    await click("Restore draft");
    expect(find<HTMLTextAreaElement>("textarea").value).toBe("First draft");
    expect(posted("send")).toHaveLength(1);
  });

  it("opens Pixel by default, explains access before enabling all chats and confirms disabling only this view", async () => {
    status = { state: "unpaired" };
    responses.set("pair", async () => { status = { state: "ready" }; return Response.json({}); });
    responses.set("disconnect", async () => { status = { state: "unpaired" }; return Response.json({}); });
    await open();
    expect(find('[aria-label="Name or phone number"]')).toBeTruthy();
    expect(find(".gm-bar a").getAttribute("href")).toBe(linkedPath);
    expect(find(".gm-bar a").textContent).toContain("Enable");
    await open(undefined, null, "gm");
    expect(find("input")).toBeNull();
    expect(find(".gm-pair").textContent).toContain("read and send messages in all your chats");
    expect(find(".gm-pair").textContent).toContain("existing Google Messages login");
    expect(posted("pair")).toEqual([]);
    expect(fetchMock.mock.calls.some(([path]) => path.endsWith("/chats"))).toBe(false);
    await click("Enable all chats in Josh OS");
    expect(posted("pair")).toEqual([{}]);
    expect(find(".gm-manage a").getAttribute("href")).toBe(pixelPath);
    expect(find(".ib-who")).toBeTruthy();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await click("Disable hosted Google Messages");
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/all devices.*won’t disconnect your Pixel.*private bridge/));
    expect(posted("disconnect")).toEqual([]);
    confirm.mockReturnValue(true);
    await click("Disable hosted Google Messages");
    expect(posted("disconnect")).toEqual([{}]);
    expect(find(".ib-who")).toBeNull();
    await open();
    expect(find('[aria-label="Name or phone number"]')).toBeTruthy();
  });

  it.each(["offline", "error"] as const)("keeps Pixel available without offering login or enablement when %s", async (state) => {
    status = { state };
    await open();
    expect(find('[aria-label="Name or phone number"]')).toBeTruthy();
    await open(undefined, null, "gm");
    expect(find("input")).toBeNull();
    expect(find(".gm-pair button").textContent).toBe("Check again");
    await click("Check again");
    expect(fetchMock.mock.calls.every(([path]) => ["/api/gm/status", "/api/phone/contacts"].includes(path))).toBe(true);
  });

  it("can revoke hosted access while the login is offline without attempting to reconnect", async () => {
    status = { state: "offline" };
    reply("disconnect", {});
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await open(undefined, null, "gm");
    await click("Disable hosted Google Messages");
    expect(confirm).toHaveBeenCalledOnce();
    expect(posted("disconnect")).toEqual([{}]);
    expect(posted("pair")).toEqual([]);
    expect(find(".gm-bar a").getAttribute("href")).toBe(pixelPath);
    await open();
    expect(find('[aria-label="Name or phone number"]')).toBeTruthy();
  });

  it("searches and filters, then opens a new group without sending", async () => {
    reply("start", { chat: team });
    await open();
    await click("Unread");
    expect(document.querySelectorAll(".rows li")).toHaveLength(1);
    await click("All");
    await type("input[type=search]", "5555");
    expect(find(".ib-who").textContent).toBe("Pat");
    await click("New conversation");
    await type('[aria-label="Recipient 1"]', "+1 555-1234");
    await click("Add recipient");
    await type('[aria-label="Recipient 2"]', "555-2345");
    await click("Open chat");
    expect(posted("start")).toEqual([{ numbers: ["+15551234", "5552345"] }]);
    expect(location.hash).toBe(chatPath(team.id));
    expect(readInboxRoute(location.hash.split("/").slice(2).map(decodeURIComponent))).toMatchObject({ chatId: team.id, thread: null });
    expect(posted("send")).toEqual([]);
  });

  it("pages conversations and keeps older results while refreshing the newest page", async () => {
    reply("chats", { chats: [team], before: "old+" });
    reply("chats?before=old%2B", { chats: [team, friend] });
    await open();
    await click("Show older conversations");
    await sync();
    expect(document.querySelectorAll(".rows li")).toHaveLength(2);
    expect(document.body.textContent).toContain("Pat");
    expect(document.body.textContent).not.toContain("Show older conversations");
  });

  it("offers matching phone contacts and opens their number without sending", async () => {
    reply("start", { chat: friend });
    await open();
    await click("New conversation");
    await type('[aria-label="Recipient 1"]', "Tay");
    await act(async () => find(".gm-start .ib-recipient").click());
    expect(find<HTMLInputElement>('[aria-label="Recipient 1"]').value).toBe("+15551234567");
    await click("Open chat");
    expect(posted("start")).toEqual([{ numbers: ["+15551234567"] }]);
    expect(posted("send")).toEqual([]);
  });

  it("opens only one inline time on click or keyboard and never on hover alone", async () => {
    reply(messagesPath(team.id), { messages: [first, { ...first, id: "2", text: "Later" }] });
    await open(team.id);
    const [a, b] = document.querySelectorAll<HTMLElement>(".ib-bubble");
    const visible = () => document.querySelectorAll('.ib-message-info[aria-hidden="false"]');
    await act(async () => { a!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    expect(visible()).toHaveLength(0);
    await act(async () => a!.click());
    expect(visible()[0]?.id).toBe(a!.getAttribute("aria-controls"));
    await act(async () => { b!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(visible()).toHaveLength(1);
    expect(visible()[0]?.id).toBe(b!.getAttribute("aria-controls"));
    await act(async () => b!.click());
    expect(visible()).toHaveLength(0);
  });

  it("sizes emoji by grapheme and leaves mixed messages and numbered text alone", async () => {
    reply(messagesPath(team.id), { messages: ["😂😂😂😂", "👩🏽‍💻", "🇨🇦 ❤️", "yes 😂", "123", "😂".repeat(15)].map(
      (text, i) => ({ ...first, id: String(i), text })) });
    await open(team.id);
    expect([...document.querySelectorAll<HTMLElement>(".ib-bubble")].map(el => el.dataset.emojiCount))
      .toEqual(["4", "1", "2", undefined, undefined, undefined]);
    await act(async () => find(".gm-more").click());
    await click("React to message");
    await act(async () => { await vi.dynamicImportSettled(); });
    reply("react", {});
    await click("Fire");
    expect(posted("react")).toEqual([{ chat: team.id, message: "0", emoji: "🔥" }]);
    expect(find<HTMLTextAreaElement>("textarea").value).toBe("");
  });

  it("renders the phone's video card and always opens the original link", async () => {
    const url = "https://x.com/example/status/12345?s=19";
    const preview = { url: url.split("?")[0]!, title: "Example", description: "A video", video: true, image: "/api/gm/media?id=preview" };
    reply(messagesPath(team.id), { messages: [
      { ...first, text: url, preview },
      { ...first, id: "2", text: "Look at https://example.org/page.", preview: { ...preview, title: "Spoof" } },
      { ...first, id: "3", text: "javascript:alert(1)" },
    ] });
    await open(team.id);
    expect(find<HTMLAnchorElement>(".ib-card a").href).toBe(url);
    expect(find(".ib-card").textContent).toContain("A video");
    expect(find(".ib-card-play")).toBeTruthy();
    expect(find<HTMLImageElement>(".ib-card img").src).toBe(location.origin + preview.image);
    expect(find<HTMLAnchorElement>(".ib-text-link").href).toBe("https://example.org/page");
    expect(document.body.textContent).not.toContain("Spoof");
    expect(document.querySelectorAll(".ib-bubble a")).toHaveLength(3);
  });

  it("uses the phone's current chat and per-message transport for older direct links", async () => {
    reply("chats", { chats: [] });
    reply(messagesPath(team.id), { chat: team, messages: [{ ...first, transport: "SMS" }] });
    await open(team.id);
    await act(async () => find(".ib-bubble").click());
    expect(find(".ib-message-info").textContent).toContain("SMS");
    expect(find(".gm-more")).toBeNull();
    await type("textarea", "Reply");
    await click("Send");
    expect(posted("send")[0]).toMatchObject({ chat: team.id, expectedRcs: true });
  });

  it("rejects malformed and duplicate numbers before opening a new chat", async () => {
    await open();
    await click("New conversation");
    await type('[aria-label="Recipient 1"]', "123");
    await click("Open chat");
    expect(find('[role=alert]').textContent).toContain("5 to 15");
    await type('[aria-label="Recipient 1"]', "555-1234, 5551234");
    await click("Open chat");
    expect(find('[role=alert]').textContent).toContain("only once");
    expect(posted("start")).toEqual([]);
    expect(posted("send")).toEqual([]);
  });

  it("offers plain messages in a non-RCS chat and warns about carrier charges", async () => {
    reply("chats", { chats: [{ ...team, rcs: false }] });
    await open(team.id);
    expect(find(".gm-more")).toBeNull();
    expect(document.body.textContent).toContain("SMS/MMS");
    expect(document.body.textContent).toContain("Carrier charges");
    await type("textarea", "Plain message");
    await click("Send");
    expect(find(".ib-confirm-send")).toBeNull();
    expect(find(".ib-bubble.out").textContent).toBe("Plain message");
    expect(posted("send")[0]).toMatchObject({ text: "Plain message", chat: team.id, expectedRcs: false });
    expect(store.list("inbox")).toEqual([]);
  });

  it("sends on desktop Enter but preserves IME, Shift+Enter and a changed RCS route", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    await open(team.id);
    const enter = (options: KeyboardEventInit = {}) => act(async () => {
      find("textarea").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...options }));
    });
    await type("textarea", "Draft");
    await enter({ shiftKey: true });
    await enter({ isComposing: true });
    expect(posted("send")).toEqual([]);
    reply("chats", { chats: [{ ...team, rcs: false }] });
    await sync();
    await enter();
    await enter();
    expect(find(".ib-confirm-send")).toBeTruthy();
    expect(posted("send")).toEqual([]);
    await type("textarea", "Edited");
    expect(find(".ib-confirm-send")).toBeNull();
    await enter({ ctrlKey: true });
    await click("Send SMS/MMS");
    expect(posted("send")).toEqual([expect.objectContaining({ text: "Edited", expectedRcs: false })]);
    await type("textarea", "Next");
    await enter();
    expect(posted("send")).toHaveLength(2);
  });

  it("keeps older pages, updates reactions and requires explicit read, react and send gestures", async () => {
    reply(messagesPath(team.id), { messages: [first], before: "c+" });
    reply(messagesPath(team.id, "c+"), { messages: [{ ...first, id: "0", text: "Older", at: time - 1 }, first] });
    reply("read", {});
    reply("react", {});
    await open(team.id);
    expect(posted("read")).toEqual([]);
    await click("Show earlier");
    reply(messagesPath(team.id), { messages: [{ ...first, reactions: ["👍"] }], before: "c+" });
    await sync();
    expect(document.querySelectorAll(".ib-bubble")).toHaveLength(2);
    expect(document.body.textContent).toContain("Older");
    expect(document.body.textContent).not.toContain("Show earlier");
    expect(find(".gm-reactions").textContent).toBe("👍");
    await click("Mark read");
    expect(posted("read")).toEqual([{ chat: team.id, message: first.id }]);
    await act(async () => find<HTMLButtonElement>(".gm-more").click());
    await click("React ❤️");
    expect(posted("react")).toEqual([{ chat: team.id, message: "0", emoji: "❤️" }]);
    await act(async () => find(".gm-more").click());
    await click("Reply");
    await type("textarea", "Thanks");
    expect(posted("send")).toEqual([]);
    await click("Send");
    expect(posted("send")).toEqual([{ chat: team.id, text: "Thanks", expectedRcs: true, replyTo: "0", id: expect.stringMatching(/^[\da-f-]{36}$/) }]);
    expect(find<HTMLTextAreaElement>("textarea").value).toBe("");
    expect(document.body.textContent).toContain("Accepted");
    for (const [, options] of fetchMock.mock.calls) expect(options).toMatchObject({ credentials: "same-origin", mode: "same-origin", cache: "no-store" });
  });

  it("ignores a late chat response and retains a failed draft without retry or fallback", async () => {
    let resolve!: (response: Response) => void;
    const pending = new Promise<Response>((done) => { resolve = done; });
    responses.set(messagesPath(team.id), () => pending);
    reply("send", { error: "Outcome unknown" }, 409);
    status = { state: "ready", account: "owner" };
    await open(team.id);
    await open(friend.id);
    await act(async () => resolve(Response.json({ messages: [first] })));
    expect(document.body.textContent).not.toContain("Hello");
    await type("textarea", "Keep this");
    await click("Send");
    expect(find('[role=alert]').textContent).toContain("Outcome unknown");
    expect(find('[role=alert]').textContent).toContain("Check the conversation before sending again.");
    status = { state: "offline" };
    await sync();
    expect(find<HTMLButtonElement>(".ib-send").disabled).toBe(true);
    expect(find<HTMLTextAreaElement>("textarea").value).toBe("Keep this");
    status = { state: "ready", account: "owner" };
    await sync();
    expect(find<HTMLTextAreaElement>("textarea").value).toBe("Keep this");
    expect(posted("send")).toHaveLength(1);
    expect(store.list("inbox")).toEqual([]);
  });

  it("removes private history and drafts when another device disables access", async () => {
    await open(team.id);
    await type("textarea", "Private draft");
    expect(document.body.textContent).toContain("Hello");
    status = { state: "unpaired" };
    await sync();
    expect(document.body.textContent).not.toContain("Hello");
    expect(find("textarea")).toBeNull();
    expect(find(".gm-pair")).toBeTruthy();
    status = { state: "ready" };
    reply(messagesPath(team.id), { messages: [] });
    await sync();
    expect(document.body.textContent).not.toContain("Hello");
    expect(find<HTMLTextAreaElement>("textarea").value).toBe("");
    expect(posted("send")).toEqual([]);
  });

  it("keeps Enter for line breaks on touch screens and sends with a keyboard shortcut", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    reply("chats", { chats: [{ ...team, rcs: false }] });
    await open(team.id);
    await type("textarea", "Hello");
    const key = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    await act(async () => { find("textarea").dispatchEvent(key); });
    expect(key.defaultPrevented).toBe(false);
    expect(find(".ib-confirm-send")).toBeNull();
    await act(async () => {
      find("textarea").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }));
    });
    expect(find(".ib-confirm-send")).toBeNull();
    expect(posted("send")).toEqual([expect.objectContaining({ text: "Hello", expectedRcs: false })]);
  });

  it("polls only when visible", async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    await open(team.id);
    const calls = () => fetchMock.mock.calls.filter(([path]) => path.includes("/messages?")).length;
    await act(async () => vi.advanceTimersByTimeAsync(4000).then(() => {}));
    expect(calls()).toBe(2);
    hidden.mockReturnValue(true);
    await sync();
    await act(async () => vi.advanceTimersByTimeAsync(20000).then(() => {}));
    expect(calls()).toBe(2);
    hidden.mockReturnValue(false);
    await sync();
    expect(calls()).toBe(3);
  });
});

describe("attachments", () => {
  it("limits media to same-origin HTTP(S)", () => {
    expect(mediaUrl("/api/gm/media?id=x")).toBe(location.origin + "/api/gm/media?id=x");
    for (const url of ["//evil.test/file", "javascript:alert(1)", "data:,x", "blob:" + location.origin + "/x"]) expect(mediaUrl(url)).toBeNull();
  });

  it("shows a quoted attachment with a download link and rejects off-site previews", async () => {
    const url = "/api/gm/media?id=hello";
    const image = { name: "hello.png", mime: "image/png", url, size: 12 };
    reply(messagesPath(team.id), { messages: [
      first,
      { ...first, id: "2", mine: true, text: "", replyTo: first.id, media: [image, { ...image, url: "https://elsewhere.test/x" }] },
    ] });
    await open(team.id);
    expect(find(".gm-quote").textContent).toContain("Alex · Hello");
    expect(document.querySelectorAll("img")).toHaveLength(1);
    expect(find<HTMLAnchorElement>("a[download]").href).toBe(location.origin + url);
    expect(document.body.textContent).toContain("Attachment unavailable");
  });

  it("reviews dropped files and pasted images, rejects oversize files and sends only base64 on approval", async () => {
    await open(team.id);
    const image = new File(["gif"], "hello.gif", { type: "image/gif" });
    const paste = (files: unknown[]) => act(async () => {
      find("textarea").dispatchEvent(Object.assign(new Event("paste", { bubbles: true }), { clipboardData: { files } }));
    });
    await paste([{ size: LIMIT + 1 }]);
    expect(find('[role=alert]').textContent).toContain("25 MiB");
    await paste([image]);
    expect(find("img").getAttribute("src")).toBe("blob:review");
    await click("Remove");
    expect(URL.revokeObjectURL).toHaveBeenCalled();
    await act(async () => {
      find(".gm-thread").dispatchEvent(Object.assign(new Event("drop"), { dataTransfer: { types: ["Files"], files: [image] } }));
    });
    await type("textarea", "A caption");
    expect(posted("send")).toHaveLength(0);
    await act(async () => {
      find(".ib-send").click();
      await vi.waitFor(() => expect(posted("send")).toHaveLength(1));
    });
    expect(posted("send")[0]).toMatchObject({ text: "A caption", file: { name: "hello.gif", mime: "image/gif", data: "Z2lm" } });
  });

  it("shows a filename rejection without an uncertain-send warning and keeps the draft", async () => {
    const error = "The file name looks like it contains a verification code.";
    reply("send", { error }, 400);
    await open(team.id);
    const file = new File(["png"], "code_1234.png", { type: "image/png" });
    await act(async () => {
      find(".gm-thread").dispatchEvent(Object.assign(new Event("drop"), { dataTransfer: { types: ["Files"], files: [file] } }));
    });
    await type("textarea", "A caption");
    await act(async () => {
      find(".ib-send").click();
      await vi.waitFor(() => expect(posted("send")).toHaveLength(1));
    });
    expect(find('[role=alert]').textContent).toBe(error);
    expect(find<HTMLTextAreaElement>("textarea").value).toBe("A caption");
    expect(find(".gm-review").textContent).toContain(file.name);
  });

  it("restores a failed MMS attachment without an automatic retry", async () => {
    reply("chats", { chats: [{ ...team, rcs: false }] });
    reply("send", { error: "Upload failed" }, 502);
    await open(team.id);
    const file = new File(["gif"], "draft.gif", { type: "image/gif" });
    await act(async () => {
      find(".gm-thread").dispatchEvent(Object.assign(new Event("drop"), { dataTransfer: { types: ["Files"], files: [file] } }));
    });
    await act(async () => {
      find(".ib-send").click();
      await vi.waitFor(() => expect(posted("send")).toHaveLength(1));
    });
    expect(posted("send")[0]).toMatchObject({ expectedRcs: false, file: { name: "draft.gif" } });
    expect(find(".gm-review").textContent).toContain("draft.gif");
    expect(find('[role=alert]').textContent).toContain("Upload failed");
    expect(find(".ib-confirm-send")).toBeNull();
    expect(posted("send")).toHaveLength(1);
  });

  it("stops microphone tracks after review or leaving a chat and never sends automatically", async () => {
    const stop = vi.fn();
    const stream = { getTracks: () => [{ stop }] };
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => stream } });
    vi.stubGlobal("MediaRecorder", class {
      stream = stream;
      mimeType = "audio/webm";
      ondataavailable?: (event: { data: Blob }) => void;
      onstop?: () => void;
      start() {}
      stop() { this.ondataavailable?.({ data: new Blob(["audio"]) }); this.onstop?.(); }
    });
    await open(team.id);
    await click("Add attachment");
    await click("Record audio");
    await click("Stop & review");
    expect(find("audio")).toBeTruthy();
    expect(stop).toHaveBeenCalledTimes(1);
    await click("Remove");
    await click("Add attachment");
    await click("Record audio");
    await open(friend.id);
    expect(stop).toHaveBeenCalledTimes(2);
    expect(posted("send")).toHaveLength(0);
    Reflect.deleteProperty(navigator, "mediaDevices");
  });
});
