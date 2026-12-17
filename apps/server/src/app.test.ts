import { unzipSync } from "fflate/browser";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { ServerMessage } from "@josh-os/core";
import { createApp, type App } from "./app";
import { BRAND } from "./static";
import { Auth } from "./auth";
import { loadConfig } from "./config";

let app: App | null = null;
let dir: string | null = null;

afterEach(async () => {
  await app?.close();
  app = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

async function start(artwork = true): Promise<string> {
  dir = mkdtempSync(path.join(tmpdir(), "josh-os-app-"));
  const webDir = path.join(dir, "web");
  mkdirSync(path.join(webDir, "assets"), { recursive: true });
  writeFileSync(path.join(webDir, "index.html"), "<!doctype html><title>josh-os</title>");
  writeFileSync(path.join(webDir, "build.json"), JSON.stringify({ id: "abc123" }));
  writeFileSync(path.join(webDir, "assets", "app-1a2b.js"), "console.log(1)");
  writeFileSync(path.join(dir, "secret.txt"), "outside the web folder");

  const config = loadConfig({ JOSH_OS_TOKEN: "s3cret", JOSH_OS_DB: ":memory:", JOSH_OS_WEB: webDir, PORT: "0" });
  if (artwork) {
    config.artworkDir = path.join(dir, "private");
    const brand = path.join(config.artworkDir, "brand");
    mkdirSync(brand, { recursive: true });
    for (const name of ["factions-preview.webp", "studio-poster.png"]) {
      writeFileSync(path.join(config.artworkDir, name), "test artwork");
    }
    for (const name of BRAND) writeFileSync(path.join(brand, name), "fixture " + name);
  }
  app = createApp(config);
  await new Promise<void>((resolve) => app!.http.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(app.http.address() as AddressInfo).port}`;
}

async function login(base: string, token: string): Promise<{ status: number; cookie: string | null }> {
  const res = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? null;
  return { status: res.status, cookie };
}

function firstMessage(ws: WebSocket): Promise<ServerMessage> {
  return new Promise((resolve, reject) => {
    ws.once("message", (data) => resolve(JSON.parse(data.toString()) as ServerMessage));
    ws.once("error", reject);
  });
}

describe("server", () => {
  it("refuses to start in production without a secret", () => {
    expect(() => loadConfig({ NODE_ENV: "production" })).toThrow(/JOSH_OS_TOKEN/);
    expect(loadConfig({}).token).toBe("dev");
  });

  it("requires a long production token and signed HTTPS hooks", () => {
    const env = { NODE_ENV: "production", JOSH_OS_TOKEN: "x".repeat(32) };
    expect(() => loadConfig({ ...env, JOSH_OS_TOKEN: "dev" })).toThrow(/JOSH_OS_TOKEN/);
    expect(() => loadConfig({ ...env, JOSH_OS_AI_HOOK: "https://example.org" })).toThrow(/HOOK_SECRET/);
    expect(() => loadConfig({ ...env, JOSH_OS_AI_HOOK: "http://example.org", JOSH_OS_AI_HOOK_SECRET: "key" })).toThrow(/HTTPS/);
    expect(loadConfig(env).production).toBe(true);
  });

  it("preserves active limits under address churn and expires them after a minute", () => {
    const auth = new Auth("local", false);
    for (let i = 0; i < 8; i++) expect(auth.throttled("first", 0)).toBe(false);
    for (let i = 0; i < 1100; i++) auth.throttled(String(i), 1);
    expect(auth.throttled("first", 2)).toBe(true);
    expect(auth.throttled("first", 60000)).toBe(false);
  });

  it("rejects URL credentials and wrong-scheme origins", async () => {
    const base = await start();
    expect((await fetch(base + "/api/session?token=s3cret")).status).toBe(401);
    const origin = base.replace("http:", "https:");
    const body = JSON.stringify({ token: "s3cret" });
    expect((await fetch(base + "/api/login", { method: "POST", headers: { origin }, body })).status).toBe(401);
    expect((await fetch(base + "/api/logout", { method: "POST", headers: { origin } })).status).toBe(403);
  });

  it("signs in with the secret and keeps the session in a cookie", async () => {
    const base = await start();
    expect((await fetch(`${base}/api/session`)).status).toBe(401);
    expect((await login(base, "wrong")).status).toBe(401);

    const { status, cookie } = await login(base, "s3cret");
    expect(status).toBe(204);
    expect(cookie).toMatch(/^josh_os=[0-9a-f]{64}$/);
    expect(cookie).not.toContain("s3cret");

    const session = await fetch(`${base}/api/session`, { headers: { cookie: cookie! } });
    expect(session.status).toBe(200);
    expect(await session.json()).toEqual({ build: "abc123" });
  });

  it("accepts the secret as a bearer token for things that aren't browsers", async () => {
    const base = await start();
    const ok = await fetch(`${base}/api/session`, { headers: { authorization: "Bearer s3cret" } });
    expect(ok.status).toBe(200);
    const bad = await fetch(`${base}/api/session`, { headers: { authorization: "Bearer nope" } });
    expect(bad.status).toBe(401);
  });

  it("slows down someone guessing the secret", async () => {
    const base = await start();
    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) statuses.push((await login(base, "guess")).status);
    expect(statuses.slice(0, 8).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(8)).toEqual([429, 429]);
  });

  it("only opens a socket for a signed-in device from the same site", async () => {
    const base = await start();
    const wsBase = base.replace("http", "ws");

    const anonymous = new WebSocket(`${wsBase}/ws`);
    await expect(new Promise((_, reject) => anonymous.once("error", reject))).rejects.toThrow(/401/);

    const { cookie } = await login(base, "s3cret");
    const foreign = new WebSocket(`${wsBase}/ws`, { headers: { cookie: cookie!, origin: "https://evil.example" } });
    await expect(new Promise((_, reject) => foreign.once("error", reject))).rejects.toThrow(/401/);

    const ws = new WebSocket(`${wsBase}/ws`, { headers: { cookie: cookie! } });
    await new Promise((resolve) => ws.once("open", resolve));
    const welcome = firstMessage(ws);
    ws.send(JSON.stringify({ type: "hello", since: 0, dbId: null, open: [] }));
    expect(await welcome).toMatchObject({ type: "welcome", build: "abc123", rev: 0 });
    ws.close();
  });

  it("serves the web app, caches hashed assets forever, and never leaves its folder", async () => {
    const base = await start();

    const page = await fetch(`${base}/`);
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-cache");
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await page.text()).toContain("josh-os");

    const route = await fetch(`${base}/notes/abc`);
    expect(route.status).toBe(200);
    expect(await route.text()).toContain("josh-os");

    const asset = await fetch(`${base}/assets/app-1a2b.js`);
    expect(asset.headers.get("cache-control")).toContain("immutable");
    expect(asset.headers.get("content-type")).toContain("javascript");

    expect((await fetch(`${base}/assets/missing.js`)).status).toBe(404);
    expect((await fetch(`${base}/..%2Fsecret.txt`)).status).toBe(404);
    expect((await fetch(`${base}/api/nope`)).status).toBe(404);
    expect(await (await fetch(`${base}/healthz`)).text()).toBe("ok");
  });
});

describe("Studio artwork", () => {
  it("works without any private assets", async () => {
    const base = await start(false);
    const { cookie } = await login(base, "s3cret");
    for (const name of ["studio-brand.zip", "brand/index.html", "factions-preview.webp"]) {
      expect((await fetch(base + "/api/studio/" + name, { headers: { cookie: cookie! } })).status).toBe(404);
    }
  });

  it("keeps both files behind sign-in and serves the unmodified PNG", async () => {
    const base = await start();
    const { cookie } = await login(base, "s3cret");
    const headers = { cookie: cookie! };
    for (const name of ["factions-preview.webp", "studio-poster.png"]) {
      const url = `${base}/api/studio/${name}`;
      expect((await fetch(url)).status).toBe(401);
      expect((await fetch(url, { method: "HEAD" })).status).toBe(401);
      expect((await fetch(`${base}/studio/${name}`)).status).toBe(404);
      const response = await fetch(url, { headers });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(response.headers.get("content-type")).toBe(name.endsWith(".png") ? "image/png" : "image/webp");
      expect(await response.text()).toBe("test artwork");
    }
    expect((await fetch(`${base}/api/studio/other.png`, { headers })).status).toBe(404);
  });
});

it("ships the private Studio guide with the same files in its offline kit", async () => {
  const base = await start();
  const { cookie } = await login(base, "s3cret");
  const headers = { cookie: cookie! };
  const kit = base + "/api/studio/studio-brand.zip";
  const folder = base + "/api/studio/brand/";
  expect((await fetch(kit)).status).toBe(401);
  const response = await fetch(kit, { headers });
  expect(response.headers.get("content-type")).toBe("application/zip");
  expect(response.headers.get("cache-control")).toContain("no-store");
  const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
  expect(Object.keys(files).sort()).toEqual([...BRAND].sort());
  for (const [name, contents] of Object.entries(files)) {
    const url = folder + name;
    expect((await fetch(url, { method: "HEAD" })).status).toBe(401);
    const file = await fetch(url, { headers });
    expect(file.status).toBe(200);
    expect(file.headers.get("cache-control")).toContain("private");
    const policy = file.headers.get("content-security-policy")!;
    expect(policy.includes("img-src 'self' data:")).toBe(name.endsWith(".svg"));
    expect(Buffer.from(await file.arrayBuffer()).equals(contents)).toBe(true);
  }
  expect((await fetch(folder + "missing.svg", { headers })).status).toBe(404);
  expect((await fetch(folder + "..%2Findex.js", { headers })).status).toBe(404);
});

it("caches signed-in guide sections and relative assets only for the matching build", async () => {
  const base = await start();
  const { cookie } = await login(base, "s3cret");
  const headers = { cookie: cookie! };
  const frame = new URL("/api/studio/brand-abc123/index.html?block=art", base);
  for (const url of [frame, new URL("guide.js", frame), new URL("terrain.png", frame)]) {
    expect((await fetch(url)).status).toBe(401);
    const file = await fetch(url, { headers, method: "HEAD" });
    expect(file.status).toBe(200);
    expect(file.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(file.headers.get("vary")).toBe("Cookie, Authorization");
  }
  const stale = await fetch(base + "/api/studio/brand-old/guide.js", { headers });
  expect(stale.status).toBe(200);
  expect(stale.headers.get("cache-control")).toContain("no-store");
  const stable = base + "/api/studio/brand/guide.js";
  const original = await fetch(stable, { headers });
  expect(original.headers.get("cache-control")).toBe("private, no-cache");
  const validator = { "if-none-match": original.headers.get("etag")! };
  expect((await fetch(stable, { headers: validator })).status).toBe(401);
  expect((await fetch(stable, { headers: { ...headers, ...validator } })).status).toBe(304);
});
