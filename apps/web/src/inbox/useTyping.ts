import { useEffect, useState } from "react";
import type { RcsRoute } from "./contacts";

/** Only the visible conversation receives a short-lived typing indicator. */
export function useTyping(route?: RcsRoute): boolean {
  const [active, setActive] = useState<string>();
  const { rcs, deviceId } = route ?? {};
  useEffect(() => {
    if (!rcs || !deviceId) return;
    const query = new URLSearchParams({ rcs, deviceId });
    let request: AbortController | undefined;
    let expiry: number | undefined;
    let next: number | undefined;
    function stop() {
      request?.abort();
      window.clearTimeout(expiry);
      window.clearTimeout(next);
    }
    async function check() {
      if (document.hidden) return setActive(undefined);
      const controller = new AbortController();
      request = controller;
      const start = Date.now();
      const timeout = window.setTimeout(() => controller.abort(), 3000);
      try {
        const response = await fetch("/api/phone/typing?" + query, { signal: controller.signal, cache: "no-store" });
        const data = response.ok ? await response.json() : null;
        if (controller.signal.aborted) return;
        const ms = Math.min(8000, Number(data?.remaining)) - (Date.now() - start);
        window.clearTimeout(expiry);
        setActive(ms > 0 ? rcs : undefined);
        if (ms > 0) expiry = window.setTimeout(() => setActive(undefined), ms);
      } catch {
        if (request === controller) setActive(undefined);
      } finally {
        window.clearTimeout(timeout);
        if (request === controller) next = window.setTimeout(check, 2000);
      }
    }
    const visibility = () => {
      stop();
      request = undefined;
      setActive(undefined);
      if (!document.hidden) void check();
    };
    visibility();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      stop();
      request = undefined;
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [rcs, deviceId]);
  return !!rcs && active === rcs;
}
