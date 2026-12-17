import { useEffect, useState } from "react";
import { Wordmark } from "../ui/Brand";
import { Login } from "./Login";

type Release = { version: string; code: number; sha256: string };

// Bootstrap in a regular browser. No inbox sync or phone credentials here.
export function PhoneUpdate() {
  const [attempt, retry] = useState(0);
  const [state, set] = useState<Release | "loading" | "login" | "empty" | "offline">("loading");
  useEffect(() => {
    let active = true;
    set("loading");
    void (async () => {
      const response = await fetch("/api/phone/update", { cache: "no-store" });
      if (response.status === 401) return "login";
      if (!response.ok) return "offline";
      return (await response.json()).latest ?? "empty";
    })().then(value => { if (active) set(value); }).catch(() => { if (active) set("offline"); });
    return () => { active = false; };
  }, [attempt]);

  if (state === "login") return <Login onSignedIn={() => retry(attempt + 1)} />;
  return (
    <main className="login" style={{ overflowY: "auto" }}>
      <section className="glass login-card rise">
        <h1><Wordmark /></h1>
        {typeof state === "object" ? <>
          <h2 className="mt-5 text-xl font-semibold">Android {state.version}</h2>
          <p className="hero-sub">On your Pixel, open the APK in Chrome and choose <strong>Update</strong>.
            If Android asks to install a new app, cancel. Keep the existing app installed.</p>
          <a className="btn btn-primary btn-wide" href={`/api/phone/update/${state.sha256}.apk`} download>
            Download signed APK
          </a>
          <p className="hero-sub">Reopen Josh OS after updating. You can turn off Chrome’s install access and opt in to future updates inside Josh OS.</p>
          <details className="mt-4 text-sm"><summary className="cursor-pointer">Build {state.code} · SHA-256</summary>
            <code style={{ overflowWrap: "anywhere" }}>{state.sha256}</code>
          </details>
        </> : <>
          <p role="status">{state === "loading" ? "Checking for updates…" :
            state === "empty" ? "No update has been published yet." : "Couldn’t reach Josh OS."}</p>
          {state !== "loading" && <button className="btn" onClick={() => retry(attempt + 1)}>Check again</button>}
        </>}
      </section>
    </main>
  );
}
