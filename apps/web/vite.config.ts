import { readFileSync } from "node:fs";
import { zipSync } from "fflate";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin, type ProxyOptions } from "vite";

/**
 * Where /api and /ws go while developing. By default that's the server
 * `pnpm dev` runs beside this one; `pnpm dev --live` points it at the live
 * server instead, so the local UI works on real data.
 */
const remote = process.env.JOSH_OS_REMOTE ?? "http://127.0.0.1:4400";
const isLive = Boolean(process.env.JOSH_OS_REMOTE);

function proxy(ws: boolean): ProxyOptions {
  return {
    target: remote,
    ws,
    changeOrigin: isLive,
    configure(server) {
      if (!isLive) return;
      // To the live server this must look like its own page talking to it,
      // and its https-only cookie has to be usable on http://localhost.
      const origin = new URL(remote).origin;
      server.on("proxyReq", (req) => req.setHeader("origin", origin));
      server.on("proxyReqWs", (req) => req.setHeader("origin", origin));
      server.on("proxyRes", (res) => {
        const cookies = res.headers["set-cookie"];
        if (cookies) res.headers["set-cookie"] = cookies.map((cookie) => cookie.replace(/;\s*Secure/i, ""));
      });
    },
  };
}

/**
 * Writes the two files that make deploys reach open apps: build.json (the
 * server reads it and tells every device which build is live) and sw.js
 * (the service worker, with the build baked in so each deploy replaces it).
 */
function shellFiles(buildId: string): Plugin {
  return {
    name: "kaizen-shell-files",
    apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "build.json", source: JSON.stringify({ id: buildId }) });
      this.emitFile({ type: "asset", fileName: "sw.js", source: serviceWorker(buildId) });
      const files = ["manifest.json", "background.js", "reader.js"].map(name =>
        [name, readFileSync(new URL("../messages-chrome/" + name, import.meta.url))] as const);
      const host = process.env.RAILWAY_PUBLIC_DOMAIN;
      const origin = process.env.JOSH_OS_URL || (host ? "https://" + host : "https://josh.example");
      if (!origin.startsWith("https://") || URL.parse(origin)?.origin !== origin || origin.includes("*")) {
        throw new Error("Set JOSH_OS_URL to a single HTTPS origin without a path.");
      }
      const manifest = JSON.parse(files[0]![1].toString());
      manifest.externally_connectable.matches = [origin + "/*"];
      const source = zipSync({ ...Object.fromEntries(files), "manifest.json": Buffer.from(JSON.stringify(manifest)) },
        { mtime: new Date(2020, 0, 1) });
      // Keep the previous URL working for existing setup instructions.
      for (const fileName of ["kaizen-messages.zip", "josh-os-messages.zip"]) {
        this.emitFile({ type: "asset", fileName, source });
      }
    },
  };
}

function serviceWorker(buildId: string): string {
  return `// Kaizen service worker, build ${buildId}.
// The page itself is always fetched fresh (so a deploy shows at once) and
// falls back to the saved copy offline. Hashed assets never change, so
// they're served from the saved copy first.
const CACHE = "kaizen-${buildId}";

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname === "/ws" || url.pathname === "/healthz") return;
  // Stored files go straight to the server: they can be huge, and video is
  // fetched in ranges, which a saved copy can't answer.
  if (/^\\/(file|note|mcp)(\\/|$)/.test(url.pathname)) return;

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        try {
          const fresh = await fetch(request);
          if (fresh.ok) await cache.put("/", fresh.clone());
          return fresh;
        } catch {
          return (await cache.match("/")) ?? Response.error();
        }
      })(),
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const saved = await cache.match(request);
      if (saved && url.pathname.startsWith("/assets/")) return saved;
      try {
        const fresh = await fetch(request);
        if (fresh.ok) await cache.put(request, fresh.clone());
        return fresh;
      } catch {
        return saved ?? Response.error();
      }
    })(),
  );
});
`;
}

export default defineConfig(({ command }) => {
  const buildId =
    command === "serve" ? "dev" : (process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 12) ?? Date.now().toString(36));
  return {
    plugins: [react(), tailwindcss(), shellFiles(buildId)],
    define: { __BUILD_ID__: JSON.stringify(buildId) },
    server: {
      port: 4401,
      strictPort: true,
      proxy: {
        "/api": proxy(false),
        "/ws": proxy(true),
        "/healthz": proxy(false),
        "/mcp": proxy(false),
        // Stored files and shared notes are the server's too. Anchored, so
        // they can never swallow one of the app's own source paths.
        "^/(file|note)(/|$)": proxy(false),
      },
    },
    build: { target: "es2022", sourcemap: true },
  };
});
