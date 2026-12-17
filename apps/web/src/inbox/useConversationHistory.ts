import { useCallback, useEffect, useRef, useState } from "react";

interface Cursor { before: number; beforeKey?: string }

/** Android reads only the open contact. Messages arrive through normal inbox sync. */
export function useConversationHistory(number: string | null, lastNotice: number) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [earliest, setEarliest] = useState<Cursor | null>(null);
  const pending = useRef<AbortController | null>(null);
  const load = useCallback(async (cursor?: Cursor) => {
    if (!number || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setFailed(false);
    try {
      const result = await fetch("/api/phone/history", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ number, ...cursor }), signal: controller.signal,
      });
      if (!result.ok) throw new Error();
      const { oldest, beforeKey } = await result.json();
      if (!controller.signal.aborted) {
        const next = oldest ? { before: oldest, beforeKey } : null;
        setEarliest(previous => cursor || !previous ? next : previous);
      }
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }, [number]);

  useEffect(() => {
    const refresh = () => { if (!document.hidden) void load(); };
    const timer = setTimeout(refresh, 250);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      pending.current?.abort();
      pending.current = null;
    };
  }, [load, lastNotice]);

  return { busy, failed, earliest, load };
}
