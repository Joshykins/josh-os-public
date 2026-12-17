// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { InboxSchema } from "@josh-os/core";
import { Texts } from "./Texts";

const set = vi.hoisted(() => vi.fn());
vi.mock("../sync/react", () => ({ useStore: () => ({ set }) }));
vi.mock("../notes/actions", () => ({ showToast: vi.fn() }));
vi.mock("./RecipientPicker", () => ({ useAddressBook: () => null }));

it("keeps standalone emoji quiet and can undo an old manual link without queuing a message, fetching a typed marker, or exposing a recipient", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ state: "pairing" })));
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    const thread = "+12025550123";
    const photo = InboxSchema.parse({ id: "a", thread, kind: "text", app: "sms", phoneKey: "mms:1", deviceId: "test",
      at: 1000, createdAt: 1000, doneAt: 1000, text: "[Picture]", mediaOffsets: [] });
    const heart = { ...photo, id: "b", at: 2000, phoneKey: "mms:2", direction: "out" as const, text: "❤️" };
    const link = { id: "a", reply: false };
    await act(async () => root.render(<Texts source="pixel" items={[photo, heart]} thread={thread} now={5000} />));
    expect(host.textContent).not.toMatch(/Waiting for Google Messages|Background sync active|Open Google Messages|Pictures via MMS/);
    expect(host.querySelector(".ib-convo-foot")?.firstElementChild).toBe(host.querySelector(".ib-compose"));
    const options = host.querySelector<HTMLButtonElement>('button[aria-label="Conversation options"]')!;
    act(() => options.click());
    expect(host.querySelector(".ib-options a")?.getAttribute("href")).toBe("https://messages.google.com/web/");
    act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(host.querySelector(".ib-options")).toBeNull();
    expect(host.querySelector(".ib-media")).toBeNull();
    expect(host.querySelector(".ib-bubble")?.textContent).toBe("[Picture]");
    expect(host.textContent).not.toContain("Link as reaction");
    expect(host.querySelectorAll(".ib-bubble")).toHaveLength(2);
    expect(set).not.toHaveBeenCalled();
    act(() => root.render(<Texts source="pixel" items={[photo, { ...heart, reactionLink: link }]} thread={thread} now={5000} />));
    expect(host.querySelectorAll(".ib-bubble")).toHaveLength(1);
    const badge = host.querySelector<HTMLButtonElement>(".ib-said.in button.ib-reaction")!;
    expect(badge.textContent).toBe("❤️");
    act(() => badge.click());
    expect(set).toHaveBeenLastCalledWith("inbox", "b", { reactionLink: null });
    act(() => root.render(<Texts source="pixel" items={[photo, { ...heart, webCopy: true }]} thread={thread} now={5000} />));
    expect(host.querySelectorAll(".ib-bubble")).toHaveLength(1);
    act(() => options.click());
    act(() => host.querySelector<HTMLElement>(".ib-options summary")!.click());
    act(() => host.querySelector<HTMLButtonElement>(".ib-web-copies button")!.click());
    expect(set).toHaveBeenLastCalledWith("inbox", "b", { webCopy: false });
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("offers an emoji picker on a matched message and a separate removal choice without touching Compose", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const requests: any[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, options: RequestInit) => {
    if (url === "/api/phone/beeper/react") requests.push(JSON.parse(String(options.body)));
    return Response.json({ state: "confirmed" });
  }));
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    const thread = "+12025550123";
    const web = { source: "beeper" as const, status: "" as const, rcs: false, canReact: true, id: "2", chat: "1" };
    const message = InboxSchema.parse({ id: "target", thread, kind: "text", app: "sms", phoneKey: "mms:1", deviceId: "test",
      at: 1000, createdAt: 1000, doneAt: 1000, text: "never posted", webMessage: web });
    const render = async (mine?: string) => act(async () => root.render(
      <Texts source="pixel" items={[{ ...message, webMessage: { ...web, mine } }]} thread={thread} now={5000} />));
    const open = async () => {
      await act(async () => host.querySelector<HTMLButtonElement>(".ib-react-action button")!.click());
      await act(async () => { await vi.dynamicImportSettled(); });
    };
    await render();
    await open();
    expect(requests).toHaveLength(0);
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Red Heart"]')!.click());
    expect(requests[0]).toMatchObject({ item: "target", chat: "1", id: "2", expected: null, emoji: "❤️" });
    await render("❤️");
    await open();
    await act(async () => document.querySelector<HTMLButtonElement>(".ib-react-caption button")!.click());
    expect(requests[1]).toMatchObject({ item: "target", expected: "❤️", emoji: null });
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests)).not.toMatch(/never posted|2025550123/);
    expect(host.querySelector("textarea")?.value).toBe("");
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
