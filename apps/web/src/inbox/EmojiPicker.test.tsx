// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InboxSchema, textThreads } from "@josh-os/core";
import { Compose } from "./Compose";
import { MessageBody } from "./MessageBody";
import { textChanges } from "./actions";
import { preparePicture, uploadPicture } from "./pictures";

vi.mock("./pictures", async importOriginal => ({
  ...await importOriginal<typeof import("./pictures")>(),
  preparePicture: vi.fn(), uploadPicture: vi.fn(),
}));

const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
const send = vi.fn((_words: string, _image?: string) => true);
const render = (initial = "", pictures = true) => act(() => root.render(
  <Compose initial={initial} label="Text" placeholder="Message" pictures={pictures} onSend={send} />,
));
const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const press = (key: string) => act(() => {
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
});
async function open() {
  await act(async () => {
    button("Insert emoji").click();
  });
  await act(async () => { await vi.dynamicImportSettled(); });
  return document.querySelector<HTMLInputElement>('[aria-label="Search emoji"]')!;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("pointer: fine") }));
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("replaces a selection, inserts again at the caret and keeps the edited draft through updates", async () => {
  render("Hi there!");
  const box = host.querySelector("textarea")!;
  box.focus();
  box.setSelectionRange(3, 8);
  const search = await open();
  expect(document.activeElement).toBe(search);
  act(() => {
    const tone = document.querySelector<HTMLSelectElement>('[aria-label="Skin tone"]')!;
    tone.value = "3";
    tone.dispatchEvent(new Event("change", { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "woman technologist");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  press("Enter");
  expect(document.activeElement).toBe(box);
  expect(box.value).toBe("Hi 👩🏽‍💻!");
  expect(box.selectionStart).toBe("Hi 👩🏽‍💻".length);
  expect(box.selectionEnd).toBe(box.selectionStart);
  await open();
  act(() => button("Red Heart").click());
  render("A newer suggestion");
  expect(box.value).toBe("Hi 👩🏽‍💻❤️!");
  expect(send).not.toHaveBeenCalled();
  press("Enter");
  expect(send).toHaveBeenCalledWith("Hi 👩🏽‍💻❤️!", undefined);
  expect(box.value).toBe("");
});

it("navigates with arrows and dismisses without changing or sending the draft", async () => {
  render("Keep this");
  const search = await open();
  press("ArrowDown");
  press("ArrowRight");
  expect(document.activeElement).toBe(button("Red Heart"));
  press("ArrowUp");
  expect(document.activeElement).toBe(search);
  press("Escape");
  expect(document.activeElement).toBe(button("Insert emoji"));
  expect(button("Insert emoji").getAttribute("aria-expanded")).toBe("false");
  await open();
  act(() => { document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(host.querySelector("textarea")!.value).toBe("Keep this");
  expect(send).not.toHaveBeenCalled();
  render("", false);
  expect(button("Insert emoji")).toBeNull();
});

it("fits the visible phone viewport without opening the keyboard, and preserves mobile Enter", async () => {
  const viewport = Object.assign(new EventTarget(), { width: 320, height: 640, offsetLeft: 0, offsetTop: 0 });
  vi.stubGlobal("visualViewport", viewport);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("pointer: coarse") }));
  render();
  const search = await open();
  expect(document.activeElement).not.toBe(search);
  viewport.height = 250;
  viewport.dispatchEvent(new Event("resize"));
  expect(document.querySelector<HTMLElement>('[role="dialog"]')!.style.maxHeight).toBe("234px");
  act(() => button("Red Heart").click());
  press("Enter");
  expect(send).not.toHaveBeenCalled();
  act(() => host.querySelector<HTMLButtonElement>(".ib-send")!.click());
  expect(send).toHaveBeenCalledWith("❤️", undefined);
});

it("keeps a pasted picture through insertion and round-trips the caption through Texts", async () => {
  const id = "b71a4846-9f85-4db1-80b1-3d530b794f69";
  const file = new File(["test"], "picture.png", { type: "image/png" });
  vi.mocked(preparePicture).mockResolvedValue(file);
  vi.mocked(uploadPicture).mockResolvedValue(id);
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return "blob:preview"; }
    static revokeObjectURL() {}
  });
  render("🇨🇦 ");
  const box = host.querySelector("textarea")!;
  box.setSelectionRange(box.value.length, box.value.length);
  await act(async () => {
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    box.dispatchEvent(Object.assign(paste, { clipboardData: { files: [file] } }));
  });
  await open();
  act(() => button("Red Heart").click());
  expect(host.querySelector(".ib-preview img")).toBeTruthy();
  expect(uploadPicture).not.toHaveBeenCalled();
  await act(async () => host.querySelector<HTMLButtonElement>(".ib-send")!.click());
  expect(uploadPicture).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith("🇨🇦 ❤️", id);
  const [words, image] = send.mock.calls[0]!;
  const change = textChanges([], "+15550100", words, 1, "test", image)![0]!;
  const item = InboxSchema.parse(JSON.parse(JSON.stringify({ id: change.id, ...change.set })));
  const line = textThreads([item])[0]!.messages[0]!;
  expect(line.image).toBe(id);
  act(() => root.render(<MessageBody line={line} />));
  expect(host.lastChild?.textContent).toBe("🇨🇦 ❤️");
});

it("keeps carrier fallback behind a separate approval even on repeated Enter", () => {
  const show = (rcs: string | null) => act(() => root.render(
    <Compose initial="Stay here" label="Text" placeholder="Message" pictures rcs={rcs} onSend={send} />,
  ));
  show("direct");
  const box = host.querySelector("textarea")!;
  box.focus();
  show(null);
  press("Enter");
  press("Enter");
  expect(send).not.toHaveBeenCalled();
  expect(box.value).toBe("Stay here");
  const approve = () => host.querySelector<HTMLButtonElement>('[role="group"] .btn-primary');
  expect(approve()?.textContent).toBe("Send SMS");
  press("Escape");
  expect(approve()).toBeNull();
  press("Enter");
  show("direct");
  expect(approve()).toBeNull();
  press("Enter");
  expect(send).toHaveBeenCalledExactlyOnceWith("Stay here", undefined);
});

it("sends an MMS directly when the draft started on a carrier route", () => {
  act(() => root.render(<Compose initial="Caption" label="Text" placeholder="Message" pictures
    rcs={null} initialImage="picture" onSend={send} />));
  act(() => host.querySelector<HTMLButtonElement>(".ib-send")!.click());
  expect(host.querySelector(".ib-confirm-send")).toBeNull();
  expect(send).toHaveBeenCalledExactlyOnceWith("Caption", "picture");
});

it("also warns before replying through a Google Messages notification", () => {
  act(() => root.render(<Compose initial="Reply" label="Text" placeholder="Message" rcs={null} onSend={send} />));
  act(() => host.querySelector<HTMLButtonElement>(".ib-send")!.click());
  expect(host.textContent).toContain("may send this reply by SMS");
  expect(send).not.toHaveBeenCalled();
});

it("retains a picture and draft if the RCS route disappears during upload", async () => {
  const file = new File(["test"], "picture.png", { type: "image/png" });
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return "blob:preview"; }
    static revokeObjectURL() {}
  });
  vi.mocked(preparePicture).mockResolvedValue(file);
  let finish!: (value: string) => void;
  vi.mocked(uploadPicture).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const show = (rcs: string | null) => act(() => root.render(
    <Compose initial="Draft" label="Text" placeholder="Message" pictures rcs={rcs} onSend={send} />,
  ));
  show("direct");
  await act(async () => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    host.querySelector("textarea")!.dispatchEvent(Object.assign(event, { clipboardData: { files: [file] } }));
  });
  act(() => host.querySelector<HTMLButtonElement>(".ib-send")!.click());
  show(null);
  await act(async () => finish("attachment"));
  expect(send).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("connection changed");
  expect(host.querySelector("textarea")?.value).toBe("Draft");
  expect(host.querySelector("img")).toBeTruthy();
});
