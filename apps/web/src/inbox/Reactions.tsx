import { useRef, useState } from "react";
import { showToast } from "../notes/actions";
import { EmojiButton } from "./EmojiPicker";
import type { ThreadMessage } from "@josh-os/core";
import { timeOf } from "./model";

export function Reactions({ line, unlink }: { line: ThreadMessage; unlink?: (id: string) => void }) {
  if (!line.reactions?.length) return null;
  return <div className={`ib-reactions ${line.direction}`}>
    {line.reactions.map(reaction => {
      const who = reaction.direction === "out" ? "You" : "They";
      const label = reaction.direction === "unknown" ? `Reaction ${reaction.emoji} in Google Messages` :
        `${who} reacted ${reaction.emoji}` + (reaction.at ? ` at ${timeOf(reaction.at)}` : " in Google Messages");
      return reaction.manual && unlink ?
        <button key={reaction.source} type="button" className="ib-reaction"
          aria-label={label + ". Restore as a separate message in Josh OS"} title={label + " · Unlink in Josh OS"}
          onClick={() => unlink(reaction.source)}>{reaction.emoji}</button> :
        <span key={reaction.source} className="ib-reaction" role="img" aria-label={label} title={label}>{reaction.emoji}</span>;
    })}
  </div>;
}

const feedback: Record<string, string> = {
  offline: "Reaction not sent. Beeper Desktop needs to be running on Windows.",
  changed: "This message or reaction changed. Wait for sync before reacting.",
  unsupported: "Google Messages doesn’t support native reactions in this chat.",
  busy: "Another reaction is in progress.",
  queued: "Beeper accepted your reaction. Waiting for confirmation.",
  failed: "Couldn’t check this message in Beeper. No reaction sent.",
  invalid: "This reaction isn’t supported.",
};

export function ReactionButton({ line }: { line: ThreadMessage }) {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const web = line.web!;
  const direct = web.source === "google";
  async function choose(emoji: string | null) {
    if (lock.current || emoji === (web.mine ?? null)) return;
    lock.current = true;
    setBusy(true);
    let state = "unknown";
    try {
      const response = await fetch(direct ? "/api/phone/rcs/react" : "/api/phone/beeper/react", {
        method: "POST", headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(25000), redirect: "error",
        body: JSON.stringify({ command: crypto.randomUUID(), item: line.inboxId, reply: !!line.reply,
          chat: web.chat, id: web.id, expected: web.mine ?? null, emoji }),
      });
      if (response.ok) state = (await response.json()).state;
    } catch { /* A lost response does not mean the action failed. Never retry it. */ }
    finally { setBusy(false); lock.current = false; }
    if (direct && state === "queued") return;
    if (direct && (state === "offline" || state === "failed")) return showToast("Reaction unavailable. Check your phone and bridge connection.");
    if (state !== "confirmed") showToast(feedback[state] ?? "Couldn’t confirm this reaction. Check Google Messages before trying again.");
  }
  return <div className="ib-react-action" aria-busy={busy}>
    {busy ? <span role="status" aria-label="Sending reaction">…</span> :
      <EmojiButton disabled={busy} reaction={{ mine: web.mine, remove: () => void choose(null) }}
        onPick={emoji => void choose(emoji)} />}
  </div>;
}
