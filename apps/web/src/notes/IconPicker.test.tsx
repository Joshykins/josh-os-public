// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { StoreProvider, useDoc } from "../sync/react";
import { SyncStore } from "../sync/store";
import { IconButton } from "./IconPicker";

it("picks, recolors and removes a synced icon from either entry point", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const store = new SyncStore();
  const id = store.create("note", { title: "Plan", createdAt: 1, editedAt: 1 });
  store.set("noteBody", id, { markdown: "Draft", editedAt: 1 });
  const body = store.get("noteBody", id);
  function Buttons() {
    const note = useDoc("note", id)!;
    return <><IconButton note={note} /><IconButton note={note} sidebar /></>;
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const click = (selector: string) => act(() => document.querySelector<HTMLButtonElement>(selector)!.click());
  try {
    act(() => root.render(<StoreProvider store={store}><Buttons /></StoreProvider>));
    click(".tree-icon");
    click(".tree-icon");
    expect(document.querySelector(".icon-picker")).toBeNull();
    click(".tree-icon");
    click('[aria-label="pink"]');
    const input = document.querySelector("input")!;
    const press = (key: string) => act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
    press("ArrowDown");
    press("ArrowRight");
    expect(document.activeElement).toBe(document.querySelectorAll(".icon-cell")[1]);
    input.focus();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "todo");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.querySelectorAll(".icon-cell")).toHaveLength(1);
    press("Enter");
    expect(store.get("note", id)?.icon).toBe("list-checks:pink");
    expect(host.querySelectorAll("svg")).toHaveLength(2);
    expect(document.querySelector(".icon-picker")).toBeNull();
    click(".page-icon");
    click('[aria-label="green"]');
    click(".icon-footer button + button");
    expect(store.get("note", id)?.icon).toBe("list-checks:green");
    click(".tree-icon");
    click('[aria-label="blue"]');
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(store.get("note", id)?.icon).toBe("list-checks:green");
    click(".page-icon");
    click(".icon-footer button");
    expect(store.get("note", id)).toMatchObject({ title: "Plan", icon: null });
    expect(store.get("noteBody", id)).toBe(body);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("leaves the phone keyboard closed on open and fits above it during search", () => {
  const viewport = Object.assign(new EventTarget(), { width: 360, height: 640, offsetLeft: 0, offsetTop: 0 });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("visualViewport", viewport);
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const store = new SyncStore();
  const id = store.create("note", { title: "Plan", createdAt: 1, editedAt: 1 });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    act(() => root.render(<StoreProvider store={store}><IconButton note={store.get("note", id)!} /></StoreProvider>));
    act(() => host.querySelector("button")!.click());
    const picker = document.querySelector<HTMLElement>(".icon-picker")!;
    const search = picker.querySelector("input")!;
    expect(document.activeElement).not.toBe(search);
    search.focus();
    viewport.height = 280;
    viewport.dispatchEvent(new Event("resize"));
    expect(picker.style.maxHeight).toContain("264px");
    act(() => { document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); });
    expect(document.querySelector(".icon-picker")).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
