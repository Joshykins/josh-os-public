import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "./config";
import { SECRET, startTestApp, type TestApp } from "./testing";

let owner: { cookie: string; origin: string };
let json: typeof owner & { "content-type": string };
let server: TestApp | undefined;
let bridge: Server | undefined;
let dir: string | undefined;

afterEach(async () => {
  await server?.stop();
  server = undefined;
  bridge?.close();
  bridge = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

async function login(app: TestApp) {
  const res = await fetch(app.base + "/api/login", { method: "POST", body: JSON.stringify({ token: SECRET }) });
  owner = { cookie: res.headers.get("set-cookie")!.split(";")[0]!, origin: app.base };
  json = { ...owner, "content-type": "application/json; charset=utf-8" };
}

async function startConnector() {
  dir = mkdtempSync(path.join(tmpdir(), "gm-"));
  mkdirSync(path.join(dir, "phone", "linked"), { recursive: true });
  let sends = 0;
  bridge = createServer(async (req, res) => {
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) body += chunk;
    res.setHeader("set-cookie", "bad=cookie");
    res.setHeader("x-private", "private");
    res.setHeader("cache-control", "public");
    if (req.url === "/api/gm/send" && body === '{"crash":true}') {
      sends++;
      return res.destroy();
    }
    if (req.url?.startsWith("/api/gm/media") && req.headers.range === "bytes=1-2") {
      res.writeHead(206, {
        "content-type": "video/mp4", "content-disposition": "inline",
        "content-length": 2, "accept-ranges": "bytes", "content-range": "bytes 1-2/4"
      });
      return res.end(Buffer.from([0, 255]));
    }
    res.writeHead(req.url === "/api/gm/react" ? 409 : 200, { "content-type": "application/json" });
    res.end(JSON.stringify({ method: req.method, url: req.url, headers: req.headers, body }));
  });
  const socket = path.join(dir, "phone", "linked", "linked.sock");
  await new Promise<void>((resolve, reject) => bridge!.once("error", reject).listen(socket, resolve));
  server = await startTestApp({ JOSH_MESSAGES_PORT: "29341", JOSH_MESSAGES_HOME: dir });
  await login(server);
  return { base: server.base + "/api/gm", sends: () => sends };
}

describe("Google Messages", () => {
  it("requires an absolute private home and an enabled bridge", () => {
    expect(loadConfig({ JOSH_MESSAGES_HOME: "/test" }).messagesSocket).toBeUndefined();
    expect(loadConfig({ JOSH_MESSAGES_PORT: "29341", JOSH_MESSAGES_HOME: "relative" }).messagesSocket).toBeUndefined();
  });

  it("requires an owner session even when disabled, and rejects query tokens and foreign origins", async () => {
    server = await startTestApp();
    await login(server);
    const base = server.base + "/api/gm";
    server.app.identities.upsert({
      id: "device-fake", kind: "device", name: "Test", sigil: null, color: null,
      token: "device-token", self: false, createdAt: 0,
    });
    expect((await fetch(base + "/status")).status).toBe(401);
    expect((await fetch(base + "/status?token=" + SECRET)).status).toBe(401);
    expect((await fetch(base + "/status?%74oken=x", { headers: owner })).status).toBe(401);
    expect((await fetch(base + "/status?Token=x", { headers: owner })).status).toBe(401);
    expect((await fetch(base + "/status", { headers: { authorization: `Bearer ${SECRET}` } })).status).toBe(401);
    expect((await fetch(base + "/pair", { method: "POST", headers: { cookie: owner.cookie } })).status).toBe(401);
    for (const headers of [{ authorization: "Bearer device-token" }, { ...owner, origin: "https://evil.example" }] as Record<string,string>[]) {
      expect((await fetch(base + "/status", { headers })).status).toBe(401);
    }
    const status = await fetch(base + "/status", { headers: owner });
    expect(await status.json()).toEqual({ state: "disabled" });
    expect(status.headers.get("cache-control")).toBe("no-store");
    expect((await fetch(base + "/chats", { headers: owner })).status).toBe(503);
    expect((await fetch(base + "/send", { method: "POST", headers: json, body: "{}" })).status).toBe(503);
  });

  it("reports an unavailable socket without exposing its path or failing the rest of the server", async () => {
    server = await startTestApp({
      JOSH_MESSAGES_HOME: "/nonexistent", JOSH_MESSAGES_PORT: "29341",
    });
    await login(server);
    const response = await fetch(server.base + "/api/gm/status", { headers: owner });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Google Messages connector unavailable." });
    expect(await (await fetch(server.base + "/healthz")).text()).toBe("ok");
  });

  it("proxies only exact paths and methods, preserving queries, JSON bytes and connector status", async () => {
    const { base } = await startConnector();
    for (const route of ["status", "chats", "messages", "media"]) {
      const target = "/" + route + "?id=a%2Fb%2B&before=7";
      const result = await fetch(base + target, { headers: { ...owner, "x-private": "private" } });
      expect(await result.json()).toEqual({
        method: "GET", url: "/api/gm" + target, body: "", headers: { host: "localhost", connection: "close" },
      });
      expect((await fetch(base + target, { method: "POST", headers: json, body: "{}" })).status).toBe(405);
    }
    for (const route of ["pair", "disconnect", "start", "send", "read", "react"]) {
      const body = '{ "text": "📱" }\n';
      const result = await fetch(base + "/" + route, { method: "POST", headers: { ...json, range: "bytes=1-2" }, body });
      expect(result.status).toBe(route === "react" ? 409 : 200);
      expect(await result.json()).toEqual({
        method: "POST", url: "/api/gm/" + route, body,
        headers: { host: "localhost", connection: "close", "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) },
      });
      expect((await fetch(base + "/" + route, { headers: owner })).status).toBe(405);
    }
    for (const route of ["unknown", "send/", "status/extra", "%73tatus"]) {
      expect((await fetch(base + "/" + route, { headers: owner })).status).toBe(404);
    }
    expect((await fetch(base + "/status", { method: "HEAD", headers: owner })).status).toBe(405);
    expect((await fetch(base + "/send", { method: "POST", headers: owner, body: "{}" })).status).toBe(415);
  });

  it("applies byte limits before forwarding fixed and chunked bodies", async () => {
    const { base } = await startConnector();
    const body = JSON.stringify("a".repeat(16 * 1024 - 2));
    const post = (route: string, body: string) => fetch(base + route, { method: "POST", headers: json, body });
    expect((await post("/pair", body)).status).toBe(200);
    expect((await post("/pair", body + " ")).status).toBe(413);
    expect((await post("/send", body + " ")).status).toBe(200);
    const status = (route: string, headers: Record<string, string>) => new Promise<number | undefined>((resolve, reject) => {
      const req = request(base + route, { method: "POST", headers }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on("error", reject);
      req.write(body);
      req.end(" ");
    });
    expect(await status("/read", json)).toBe(413);
    expect(await status("/send", { ...json, "content-length": String(36 * 1024 * 1024 + 1) })).toBe(413);
  });

  it("streams byte ranges with only the allowed media headers and private response policy", async () => {
    const { base } = await startConnector();
    const result = await fetch(base + "/media?id=123", { headers: { ...owner, range: "bytes=1-2" } });
    expect(result.status).toBe(206);
    expect(new Uint8Array(await result.arrayBuffer())).toEqual(new Uint8Array([0, 255]));
    expect(Object.fromEntries(result.headers)).toMatchObject({
      "content-type": "video/mp4", "content-disposition": "inline", "content-length": "2",
      "accept-ranges": "bytes", "content-range": "bytes 1-2/4", "cache-control": "no-store",
      "content-security-policy": "sandbox", "x-content-type-options": "nosniff",
    });
    expect(result.headers.has("set-cookie")).toBe(false);
    expect(result.headers.has("x-private")).toBe(false);
  });

  it("handles a broken socket without repeating a send or exposing the socket error", async () => {
    const { base, sends } = await startConnector();
    const response = await fetch(base + "/send", { method: "POST", headers: json, body: '{"crash":true}' });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Google Messages connector unavailable." });
    expect((await fetch(base + "/status", { headers: owner })).status).toBe(200);
    expect(sends()).toBe(1);
  });
});
