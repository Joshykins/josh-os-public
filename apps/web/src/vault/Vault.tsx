import { flushSync } from "react-dom";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { VAULT_LIMIT, VaultEnvelopeSchema, type Scope, type VaultEnvelope, type VaultSnapshot } from "@josh-os/core";
import { LockIcon, VaultIcon } from "../ui/icons";
import { loadVault, saveVault, VaultError } from "./api";
import { createVault, unlock, type Unlocked } from "./crypto";
import { initialContents, type Contents } from "./model";
import { Copy, Library } from "./Library";
import "./vault.css";

interface Session {
  unlocked: Unlocked;
  saved: VaultSnapshot;
  code?: string;
}

function Gate({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="vault-gate">
      <div className="glass vault-card rise">
        <div className="vault-emblem"><VaultIcon size={38} /></div>
        <h1>{title}</h1>
        {children}
      </div>
    </div>
  );
}

function Entry({ saved, enter }: { saved: VaultSnapshot | null; enter: (session: Session) => void }) {
  const [backup, setBackup] = useState<VaultEnvelope>();
  const [mode, setMode] = useState<"unlock" | "recover" | "change">("unlock");
  const recover = mode === "recover";
  const change = mode === "change";
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const existing = saved?.envelope ?? backup;
  const setup = !existing || mode !== "unlock";

  async function restore(file: File) {
    setBusy(true);
    setError("");
    try {
      if (file.size > VAULT_LIMIT + 1024) throw new Error();
      setBackup(VaultEnvelopeSchema.parse(JSON.parse(await file.text())));
    } catch {
      setError("Choose a valid encrypted Josh OS backup.");
    } finally { setBusy(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password"));
    if (setup && (password.trim().length < 15 || password !== form.get("repeat"))) {
      setError("Use at least 15 characters and enter the same password twice.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      // A locked tab may have been open through edits or a password change on another device.
      const latest = saved ? await loadVault() : null;
      if (saved && !latest) throw new VaultError("Vault changed. Reopen it to check the latest version.");
      const source = latest?.envelope ?? backup;
      const credential = setup ? String(form.get("credential")) : password;
      const previous = source && await unlock(source, credential, recover).catch(() => {
        throw new VaultError(recover ? "Check your recovery code or backup." : "Check your master password or backup.");
      });
      if (latest && previous && !setup) {
        enter({ unlocked: previous, saved: latest });
      } else {
        // Reset or restore always rotates the data key and both unlock methods.
        const created = await createVault(password, previous?.contents ?? initialContents());
        const next = await saveVault(created.unlocked, latest?.revision ?? 0, previous?.writeToken);
        enter({ ...next, code: created.code });
      }
    } catch (err) {
      setError(err instanceof VaultError ? err.message : "Couldn’t confirm the save. Reopen Vault to check the latest version.");
      setBusy(false);
    }
  }

  const title = change ? "Change master password" : recover ? "Recover Vault" : backup ? "Restore Vault" : saved ? "Unlock Vault" : "Create your Vault";
  return (
    <Gate title={title}>
      <p>{change ? "Enter your current password and choose a new one. You’ll also get a new recovery code."
        : recover ? "Use your recovery code to set a new password. Your old code will be replaced."
        : backup ? "Enter the backup’s master password. This restores all workspaces and creates a new recovery code."
        : saved ? "Enter your master password to unlock on this device."
        : "Choose a separate master password. Your device encrypts every item before it syncs."}</p>
      <form key={title} onSubmit={submit} method="post" autoComplete="off">
        <fieldset disabled={busy}>
          {(recover || change) && <label>{recover ? "Recovery code" : "Current master password"}
            <input type="password" name="credential" required autoFocus autoComplete="off" />
          </label>}
          <label>{recover || change ? "New master password" : "Master password"}
            <input type="password" name="password" autoFocus={!recover && !change} required minLength={setup ? 15 : 1}
              placeholder={setup ? "At least 15 characters" : ""} autoComplete={setup ? "new-password" : "off"} />
          </label>
          {setup && <label>Confirm master password<input type="password" name="repeat" required autoComplete="new-password" /></label>}
          {setup && <p className="hint">Keep your recovery code somewhere safe. If you lose both, your data can’t be recovered.</p>}
          <button className="btn btn-primary btn-wide"><LockIcon size={17} />{busy ? "Working…" : !existing ? "Create Vault" : title}</button>
        </fieldset>
      </form>
      {error && <p role="alert" className="error">{error}</p>}
      {existing && <button className="vault-link" disabled={busy} onClick={() => { setMode(mode === "unlock" ? "recover" : "unlock"); setError(""); }}>
        {mode === "unlock" ? "Use recovery code" : "Use master password"}
      </button>}
      {saved && mode === "unlock" && <button className="vault-link" disabled={busy} onClick={() => { setMode("change"); setError(""); }}>
        Change master password
      </button>}
      {!saved && (backup ? <button className="vault-link" disabled={busy} onClick={() => { setBackup(undefined); setMode("unlock"); setError(""); }}>Cancel restore</button>
        : <label className="vault-link">Restore encrypted backup<input className="sr-only" type="file" accept=".json" disabled={busy}
          onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void restore(file);
          }} /></label>)}
    </Gate>
  );
}

export default function Vault({ scope }: { scope: Scope }) {
  // A fresh component on lock also invalidates any in-flight unlock/save callbacks.
  const [generation, setGeneration] = useState(0);
  const lock = useCallback(() => setGeneration(n => n + 1), []);
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const events = new BroadcastChannel("josh-os:vault-lock");
    channel.current = events;
    events.onmessage = () => lock();
    return () => { events.close(); channel.current = null; };
  }, [lock]);
  const notify = useCallback(() => channel.current?.postMessage("lock"), []);
  return <div className="vault"><VaultSession key={generation} scope={scope} lock={lock} notify={notify} /></div>;
}

function VaultSession({ scope, lock, notify }: { scope: Scope; lock: () => void; notify: () => void }) {
  const [saved, setSaved] = useState<VaultSnapshot | null>();
  const [session, setSession] = useState<Session>();
  const [error, setError] = useState("");

  useEffect(() => {
    if (window.self !== window.top) {
      setError("Open Josh OS directly to use Vault.");
      return;
    }
    if (!crypto.subtle) {
      setError("Vault requires HTTPS or localhost and a browser with Web Crypto.");
      return;
    }
    let active = true;
    loadVault().then(data => { if (active) setSaved(data); }).catch(() => {
      if (active) setError("Can’t reach Vault. Check your connection and sign-in.");
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const idle = 5 * 60_000;
    let deadline = Infinity;
    let timer: number | undefined;
    // Remove revealed values before the browser freezes the page for history.
    const expire = () => flushSync(lock);
    const activity = (event?: Event) => {
      if (Date.now() >= deadline && event) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return expire();
      }
      clearTimeout(timer);
      const delay = document.hidden ? 30_000 : idle;
      deadline = Date.now() + delay;
      timer = window.setTimeout(expire, delay);
    };
    if (session) activity();
    const events = ["pointerdown", "keydown", "input", "wheel", "visibilitychange"];
    for (const event of events) document.addEventListener(event, activity, true);
    window.addEventListener("pagehide", expire);
    window.addEventListener("focus", activity);
    return () => {
      clearTimeout(timer);
      for (const event of events) document.removeEventListener(event, activity, true);
      window.removeEventListener("pagehide", expire);
      window.removeEventListener("focus", activity);
    };
  }, [lock, session]);

  if (error) return <Gate title="Vault unavailable"><p role="alert">{error}</p><button className="btn btn-wide" onClick={lock}>Retry</button></Gate>;
  if (saved === undefined) return <Gate title="Opening Vault…" />;
  if (!session) return <Entry saved={saved} enter={next => {
    if (next.code) notify();
    setSession(next);
  }} />;
  if (session.code) return (
    <Gate title="Save your recovery code">
      <p>Store this code separately from Josh OS. It can unlock every workspace and won’t be shown again.</p>
      <div className="vault-code"><code>{session.code}</code><Copy value={session.code} label="recovery code" /></div>
      <button className="btn btn-primary btn-wide" onClick={() => setSession({ ...session, code: undefined })}>I’ve saved my code</button>
    </Gate>
  );

  async function save(contents: Contents) {
    if (!session) return;
    const unlocked = { ...session.unlocked, contents };
    const next = await saveVault(unlocked, session.saved.revision);
    setSession(next);
  }
  return <Library key={scope} scope={scope} data={session.unlocked.contents} envelope={session.saved.envelope} save={save} lock={() => { notify(); lock(); }} />;
}
