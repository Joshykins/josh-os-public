declare const __BUILD_ID__: string;

/** The build this copy of the app was made from. "dev" while developing. */
export const BUILD_ID: string = __BUILD_ID__;

const TRIED = "josh-os:update-tried";

/**
 * The server says which build it is serving every time the app connects.
 * If that isn't this one, a newer version has been deployed: load it. All
 * data and unsent edits are already saved on the device, so reloading
 * loses nothing. If you're mid-sentence it waits until you pause.
 */
export function followBuild(serverBuild: string): void {
  if (BUILD_ID === "dev" || serverBuild === "dev" || serverBuild === BUILD_ID) return;
  // Reload at most once per new build, so a stale cache can't cause a loop.
  try {
    if (sessionStorage.getItem(TRIED) === serverBuild) return;
    sessionStorage.setItem(TRIED, serverBuild);
  } catch {
    return;
  }

  const go = async (): Promise<void> => {
    // Vault drafts and the one-time recovery code exist only in memory.
    if (location.hash.startsWith("#/vault")) {
      window.addEventListener("hashchange", () => void go(), { once: true });
      return;
    }
    try {
      const registration = await navigator.serviceWorker?.getRegistration();
      await registration?.update();
    } catch {
      // No service worker, or offline again: the reload still fetches the page.
    }
    location.reload();
  };

  const typing = (): boolean => {
    const el = document.activeElement;
    return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el instanceof HTMLElement && el.isContentEditable);
  };

  if (!typing()) {
    void go();
    return;
  }
  // Wait for a pause in typing, or for focus to leave the field.
  let idle = setTimeout(() => void go(), 20_000);
  const bump = (): void => {
    clearTimeout(idle);
    idle = setTimeout(() => void go(), 20_000);
  };
  document.addEventListener("keydown", bump);
  document.addEventListener(
    "focusout",
    () => {
      clearTimeout(idle);
      setTimeout(() => {
        if (!typing()) void go();
        else bump();
      }, 300);
    },
    { once: true },
  );
}

/** Lets the app open instantly and offline once it has been loaded before. */
export function registerServiceWorker(): void {
  if (BUILD_ID === "dev" || !("serviceWorker" in navigator)) return;
  addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch((error: unknown) => {
      console.warn("josh-os: offline support unavailable", error);
    });
  });
}

/** Check in the background even if the existing sync socket is still connected. */
export function watchGuideBuild(): (() => void) | undefined {
  if (BUILD_ID === "dev") return;
  const controller = new AbortController();
  const check = async () => {
    if (document.hidden) return;
    try {
      const response = await fetch("/api/session", { cache: "no-store", signal: controller.signal });
      if (!response.ok) return;
      const { build } = await response.json();
      if (!controller.signal.aborted && typeof build === "string") followBuild(build);
    } catch {
      // Offline or leaving the guide. Keep the cached copy.
    }
  };
  void check();
  document.addEventListener("visibilitychange", check);
  return () => {
    controller.abort();
    document.removeEventListener("visibilitychange", check);
  };
}
