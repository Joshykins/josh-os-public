// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useTyping } from "./useTyping";

function Indicator({ rcs }: { rcs?: string }) {
  return useTyping(rcs ? { deviceId: "pixel", rcs } : undefined) ? "Typing" : null;
}

it("clears typing on expiry or switching chats and stops asking when unlinked", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const fetcher = vi.fn(async () => Response.json({ remaining: 500 }));
  vi.stubGlobal("fetch", fetcher);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Indicator rcs="one" />));
    expect(host.textContent).toBe("Typing");
    await act(async () => vi.advanceTimersByTimeAsync(501));
    expect(host.textContent).toBe("");
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(host.textContent).toBe("Typing");
    fetcher.mockResolvedValueOnce(Response.json({ remaining: 0 }));
    await act(async () => root.render(<Indicator rcs="two" />));
    expect(host.textContent).toBe("");
    await act(async () => root.render(<Indicator />));
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(fetcher).toHaveBeenCalledTimes(3);
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
