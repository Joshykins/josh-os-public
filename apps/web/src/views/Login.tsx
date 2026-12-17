import { ThemeSwitch, Wordmark } from "../ui/Brand";
import { ArrowRightIcon } from "../ui/icons";
import { useState, type FormEvent } from "react";
import { reward } from "../ui/feedback";

export function Login({ onSignedIn }: { onSignedIn: () => void }) {
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!secret || busy) return;
    const form = event.currentTarget;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: secret }),
      });
      if (res.ok) {
        reward("complete", form);
        onSignedIn();
        return;
      }
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      setError(body?.error ?? "That didn't work.");
    } catch {
      setError("Can't reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <ThemeSwitch />
      <form className="glass login-card rise" onSubmit={(event) => void submit(event)} data-reward>
        <h1><Wordmark /></h1>
        <p className="hero-sub">Enter your secret to open it on this device.</p>
        <input
          className="field"
          type="password"
          value={secret}
          onChange={(event) => setSecret(event.target.value)}
          placeholder="Secret"
          aria-label="Secret"
          autoComplete="current-password"
          autoFocus
        />
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn-primary btn-wide" disabled={!secret || busy}>
          {busy ? "Opening…" : "Open Josh OS"} <ArrowRightIcon size={17} />
        </button>
      </form>
    </main>
  );
}
