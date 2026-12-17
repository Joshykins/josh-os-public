import { useEffect, useReducer, useState } from "react";

export interface Status {
  state: "disabled" | "unpaired" | "ready" | "offline" | "error";
  error?: string;
  account?: string;
}

export interface Chat {
  id: string;
  name: string;
  number?: string;
  group: boolean;
  rcs: boolean;
  unread: boolean;
  preview: string;
  at: number;
}

export interface Media {
  url: string;
  name: string;
  mime: string;
  size: number;
}

export interface Message {
  preview?: import("../MessageText").LinkPreview;
  clientId?: string;
  local?: { file?: File };
  id: string;
  chat: string;
  sender: string;
  mine: boolean;
  at: number;
  text: string;
  status: string;
  transport?: "RCS" | "MMS" | "SMS";
  media: Media[];
  reactions?: string[];
  replyTo?: string;
}

export interface Page {
  chat?: Chat;
  messages: Message[];
  typing?: boolean;
  before?: string;
}

export const problem = (error: unknown) => error instanceof Error ? error.message : "Couldn’t reach Google Messages.";

// The bridge returns 400 for validation failures before it attempts a send.
export class ValidationError extends Error {}

export async function request<T = void>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/gm/${path}`, {
    credentials: "same-origin",
    mode: "same-origin",
    redirect: "error",
    cache: "no-store",
    signal,
    ...(body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    const message = detail?.error || `Google Messages unavailable (${response.status}).`;
    if (response.status === 400) throw new ValidationError(message);
    throw new Error(message);
  }
  return response.status === 204 ? undefined as T : response.json();
}

// One read at a time. Refreshing or switching chats invalidates even a response
// that was already being decoded when its request was cancelled.
export function usePoll<T>(path: string | null, delay: number, merge?: (current: T | undefined, next: T) => T) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [version, refresh] = useReducer((v: number) => v + 1, 0);
  useEffect(() => {
    if (!path) return;
    let timer: number;
    let active: AbortController | undefined;
    const read = async () => {
      window.clearTimeout(timer);
      active?.abort();
      active = undefined;
      if (document.hidden) return;
      const controller = new AbortController();
      active = controller;
      // The connector can spend up to 85 seconds waiting on the phone.
      const timeout = window.setTimeout(() => controller.abort(), path === "status" ? 10_000 : 90_000);
      try {
        const next = await request<T>(path, undefined, controller.signal);
        if (active !== controller) return;
        setData((prev) => merge ? merge(prev, next) : next);
        setError("");
      } catch (e) {
        if (active === controller) setError(problem(e));
      } finally {
        window.clearTimeout(timeout);
        if (active === controller) timer = window.setTimeout(read, delay);
      }
    };
    void read();
    document.addEventListener("visibilitychange", read);
    return () => {
      document.removeEventListener("visibilitychange", read);
      window.clearTimeout(timer);
      active?.abort();
      active = undefined;
    };
  }, [path, delay, version, merge]);
  return { data, setData, error, refresh };
}

export const messagesPath = (chat: string, before?: string) =>
  `messages?${new URLSearchParams(before ? { chat, before } : { chat })}`;

// Some history pages omit the transaction ID. Match only a newly seen
// outgoing message in this chat, never an identical bubble already on screen.
function sameSend(local: Message, echo: Message): boolean {
  const file = local.local?.file;
  return local.chat === echo.chat && Math.abs(local.at - echo.at) < 30_000 &&
    local.text === echo.text && local.replyTo === echo.replyTo &&
    (file ? echo.media?.length === 1 && file.name === echo.media[0]?.name : !echo.media?.length);
}

// Only a history request advances the oldest cursor. In an overlap the
// newest page wins, including changed reactions and delivery states.
export function mergePages(older: Page | undefined, newer: Page): Page {
  if (!older) return newer;
  const byId = new Map(older.messages.map((message) => [message.id, message]));
  // Resolve exact IDs first, even when several identical texts arrive together.
  for (const message of newer.messages) {
    if (!message.mine || !message.clientId) continue;
    const pending = byId.get(message.clientId);
    if (pending?.local && pending.chat === message.chat) byId.delete(pending.id);
  }
  const pending = older.messages.filter(line => line.local && byId.has(line.id));
  for (const message of newer.messages) {
    if (message.mine && !message.clientId && !message.local && !byId.has(message.id)) {
      const match = pending.find(line => byId.has(line.id) && sameSend(line, message));
      if (match) byId.delete(match.id);
    }
    byId.set(message.id, message);
  }
  return { chat: newer.chat ?? older.chat, before: older.before, typing: newer.typing, messages: [...byId.values()].sort((a, b) => a.at - b.at) };
}
