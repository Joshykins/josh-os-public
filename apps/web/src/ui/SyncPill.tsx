import { CheckIcon } from "./icons";
import { useSyncStatus } from "../sync/react";

/** One quiet line saying whether everything here has reached the server. */
export function SyncPill() {
  const { online, pending } = useSyncStatus();
  const state = !online ? "offline" : pending > 0 ? "saving" : "synced";
  const label =
    state === "offline"
      ? pending > 0
        ? `Offline · ${pending} saved here`
        : "Offline"
      : state === "saving"
        ? "Saving"
        : "Synced";
  return (
    <span className={`chip sync ${state}`} role="status" aria-live="polite">
      {state === "synced" ? <CheckIcon size={16} /> : <i className="dot" aria-hidden />}
      {label}
    </span>
  );
}
