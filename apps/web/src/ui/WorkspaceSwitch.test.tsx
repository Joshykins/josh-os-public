// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceSwitch } from "./WorkspaceSwitch";

function renderSwitch() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const select = vi.fn();
  act(() => root.render(<WorkspaceSwitch scope="studio" select={select} />));
  const trigger = host.querySelector("button")!;
  const press = (key: string) => act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
  return { host, root, trigger, select, press };
}

let ui: ReturnType<typeof renderSwitch>;
afterEach(() => {
  act(() => ui.root.unmount());
  ui.host.remove();
  vi.unstubAllGlobals();
});

it("marks the current workspace, moves focus, and selects only on activation", () => {
  ui = renderSwitch();
  const { trigger, host, press, select } = ui;
  act(() => trigger.click());
  const options = host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]');
  expect(Array.from(options, option => option.textContent)).toEqual(["All workspaces", "Personal", "Studio", "Work"]);
  expect(document.activeElement).toBe(options[2]);
  expect(options[2]?.getAttribute("aria-checked")).toBe("true");
  press("ArrowDown");
  expect(document.activeElement).toBe(options[3]);
  press("ArrowDown");
  expect(document.activeElement).toBe(options[0]);
  press("p");
  expect(document.activeElement).toBe(options[1]);
  expect(select).not.toHaveBeenCalled();
  act(() => options[1]!.click());
  expect(select).toHaveBeenCalledWith("personal");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger);
});

it("dismisses on Escape, Tab and outside presses without changing workspace", () => {
  ui = renderSwitch();
  const { trigger, press, select } = ui;
  trigger.focus();
  press("ArrowUp");
  press("Home");
  expect(document.activeElement?.textContent).toBe("All workspaces");
  press("Escape");
  expect(document.activeElement).toBe(trigger);
  press("ArrowDown");
  press("Tab");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  act(() => trigger.click());
  act(() => document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(select).not.toHaveBeenCalled();
});
