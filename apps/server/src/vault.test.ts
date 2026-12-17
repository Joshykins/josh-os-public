import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { VAULT_LIMIT } from "@josh-os/core";
import { SECRET, startTestApp, type TestApp } from "./testing";

describe("private vault", () => {
  let server: TestApp;
  let url: string;
  let headers: Record<string, string>;
  const iv = "a".repeat(16);
  const slot = { iv, data: "b".repeat(64) };
  const envelope = { version: 1, salt: "s".repeat(22) + "==", password: slot, recovery: slot, iv, data: "c".repeat(64) };
  const token = (n: number) => Buffer.alloc(32, n).toString("base64");
  const digest = (n: number) => createHash("sha256").update(token(n)).digest("hex");
  const put = (revision: number, box = envelope, proof: string | null = revision ? token(revision) : null) => fetch(url, {
    method: "PUT", headers, body: JSON.stringify({ revision, envelope: box, proof, nextHash: digest(revision + 1) }),
  });

  beforeEach(async () => {
    server = await startTestApp();
    url = server.base + "/api/vault";
    const login = await fetch(server.base + "/api/login", { method: "POST", body: JSON.stringify({ token: SECRET }) });
    headers = { origin: server.base, cookie: login.headers.get("set-cookie")!.split(";")[0]!, "x-josh-vault": "1", "content-type": "application/json" };
  });
  afterEach(() => server.stop());

  it("requires a session cookie and a first-party request even with the owner's bearer", async () => {
    expect((await fetch(url + "?token=" + SECRET, { headers: { authorization: "Bearer " + SECRET, "x-josh-vault": "1" } })).status).toBe(401);
    expect((await fetch(url, { headers: { cookie: headers.cookie! } })).status).toBe(403);
    delete headers.origin;
    expect((await put(0)).status).toBe(403);
    headers.origin = server.base.replace("http:", "https:");
    expect((await put(0)).status).toBe(403);
    headers.origin = server.base;
    headers["sec-fetch-site"] = "same-site";
    expect((await put(0)).status).toBe(403);
    delete headers["sec-fetch-site"];
    headers.origin = "https://elsewhere.example";
    expect((await put(0)).status).toBe(403);
  });

  it("accepts only bounded envelopes, never arbitrary fields", async () => {
    expect((await put(0, { ...envelope, ...{ plaintext: "no" } })).status).toBe(400);
    expect((await put(0, { ...envelope, iv: "" })).status).toBe(400);
    expect((await put(0, { ...envelope, data: "x".repeat(VAULT_LIMIT + 1024) })).status).toBe(413);
    expect(await (await fetch(url, { headers })).json()).toBeNull();
  });

  it("requires the current unlock proof and consumes it exactly once", async () => {
    expect((await put(0)).status).toBe(200);
    expect((await put(1, envelope, null)).status).toBe(400);
    expect((await put(1, envelope, token(42))).status).toBe(409);
    const row = server.app.store.database.prepare("SELECT * FROM vault").get();
    expect(JSON.stringify(row)).not.toContain(token(1));
    expect(row?.write_hash).toBe(digest(1));
    expect(await (await fetch(url, { headers })).json()).toEqual({ revision: 1, envelope });
    const race = await Promise.all([put(1), put(1)]);
    expect(race.map(res => res.status).sort()).toEqual([200, 409]);
    expect((await put(2, envelope, token(1))).status).toBe(409);
    expect((await put(2)).status).toBe(200);
  });

  it("never syncs, refuses stale writers and keeps the latest snapshot", async () => {
    const before = server.app.store.rev;
    expect((await put(1)).status).toBe(409);
    expect((await put(0)).status).toBe(200);
    expect((await put(0)).status).toBe(409);
    const next = { ...envelope, data: "z".repeat(40) };
    expect((await put(1, next)).status).toBe(200);
    expect((await put(1)).status).toBe(409);
    const response = await fetch(url, { headers });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ revision: 2, envelope: next });
    expect(server.app.store.rev).toBe(before);
  });
});
