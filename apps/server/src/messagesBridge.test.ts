import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it } from "vitest";
import { startTestApp, type TestApp } from "./testing";

const authorization = "Bearer " + "a".repeat(64);
const seen: { url?: string; headers: IncomingHttpHeaders; body: string }[] = [];
const bridge = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  seen.push({ url: req.url, headers: req.headers, body });
  res.setHeader("set-cookie", "never=forward");
  if (req.url === "/v1/messages") {
    res.writeHead(200, { "content-type": "application/octet-stream" }).end(Buffer.from([0, 255]));
  } else if (req.url === "/healthz") res.end('{"state":"running"}');
  else res.writeHead(409).end('{"state":"login"}');
});
let t: TestApp;
beforeEach(async () => {
  seen.length = 0;
  await new Promise<void>((done) => bridge.listen(0, "127.0.0.1", done));
  t = await startTestApp({ JOSH_MESSAGES_PORT: String((bridge.address() as AddressInfo).port) });
});
afterEach(async () => {
  await t.stop();
  if (bridge.listening) bridge.close();
});

it("forwards the device grant, status and media without app cookies or upstream cookies", async () => {
  const opts = { method: "POST", headers: { authorization, cookie: "session=secret" }, body: "{}" };
  const pair = await fetch(t.base + "/v1/pair", opts);
  expect(pair.status).toBe(409);
  expect(await pair.json()).toEqual({ state: "login" });
  expect(pair.headers.get("cache-control")).toBe("no-store");
  expect(pair.headers.has("set-cookie")).toBe(false);
  const media = await fetch(t.base + "/v1/messages", opts);
  expect(media.headers.get("content-type")).toBe("application/octet-stream");
  expect(new Uint8Array(await media.arrayBuffer())).toEqual(new Uint8Array([0, 255]));
  expect(seen.map((r) => r.url)).toEqual(["/v1/pair", "/v1/messages"]);
  expect(seen[0]?.body).toBe("{}");
  expect(seen[0]?.headers.authorization).toBe(authorization);
  expect(seen[0]?.headers.cookie).toBeUndefined();
});

it("rejects browser origins, admin routes, query strings and oversized requests locally", async () => {
  const opts = { method: "POST", headers: { authorization } };
  for (const path of ["/_matrix/client/versions", "/_synapse/admin", "/v1/admin", "/v1/messages?op=send"]) {
    expect((await fetch(t.base + path, opts)).status).toBe(404);
  }
  const url = t.base + "/v1/messages";
  expect((await fetch(url, { method: "POST" })).status).toBe(401);
  expect((await fetch(url, { ...opts, headers: { authorization, origin: t.base } })).status).toBe(404);
  expect((await fetch(url, { ...opts, body: "x".repeat(512 * 1024 + 1) })).status).toBe(413);
  expect(seen).toHaveLength(0);
});

it("reports bridge failure separately from the app", async () => {
  expect(await (await fetch(t.base + "/v1/healthz")).json()).toEqual({ state: "running" });
  expect(seen[0]?.url).toBe("/healthz");
  await new Promise<void>((done) => bridge.close(() => done()));
  expect((await fetch(t.base + "/v1/healthz")).status).toBe(503);
  expect((await fetch(t.base + "/v1/messages", { method: "POST", headers: { authorization } })).status).toBe(503);
  expect(await (await fetch(t.base + "/healthz")).text()).toBe("ok");
});
