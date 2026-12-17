import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { Auth } from "./auth";
import { PhoneUpdates } from "./phoneUpdates";
import { SECRET, startTestApp } from "./testing";

const bytes = Buffer.from("PK\x03\x04test");
const sha256 = createHash("sha256").update(bytes).digest("hex");
const release = { code: 11, version: "0.2.8", sha256 };
const mime = "application/vnd.android.package-archive";

it("keeps the installer private, scopes reports to device bearer tokens and denies browser publication", async () => {
  const t = await startTestApp();
  try {
    const url = t.base + "/api/phone/update";
    const cookie = new Auth(SECRET, false).sessionCookie().split(";")[0]!;
    const paired = await fetch(t.base + "/api/phone/pair", {
      method: "POST", headers: { cookie }, body: JSON.stringify({ deviceId: "pixel-test" }),
    });
    const token = (await paired.json() as { token: string }).token;
    const authorization = "Bearer " + token;
    const body = JSON.stringify({ ...release, automatic: true });
    t.app.store.database.prepare("INSERT INTO phone_release VALUES (1, ?, ?, ?, ?)").run(11, "0.2.8", sha256, bytes);
    const download = url + "/" + sha256 + ".apk";
    for (const path of [url, download]) {
      expect((await fetch(path)).status).toBe(401);
      expect((await fetch(path + "?token=" + SECRET)).status).toBe(401);
      expect((await fetch(path, { headers: { cookie, origin: "https://other.example" } })).status).toBe(401);
    }
    for (const headers of [new Headers({ cookie }), new Headers({ authorization })]) {
      expect((await fetch(url, { method: "PUT", headers, body })).status).toBe(401);
      const file = await fetch(download, { headers });
      expect(file.headers.get("cache-control")).toContain("no-store");
      expect(file.headers.get("content-type")).toBe(mime);
      expect(Buffer.from(await file.arrayBuffer())).toEqual(bytes);
    }
    expect((await fetch(url, { method: "POST", headers: { cookie }, body })).status).toBe(401);
    expect((await fetch(url + "?token=" + token, { method: "POST", body })).status).toBe(401);
    expect((await fetch(url, { method: "POST", headers: { authorization }, body: body.replace("}", ',"device":"other"}') })).status).toBe(400);
    const report = await fetch(url, { method: "POST", headers: { authorization }, body });
    expect(await report.json()).toEqual({ latest: release });
    expect(t.app.store.database.prepare("SELECT device FROM phone_build").get()?.device).toBe("device-pixel-test");
    expect(await (await fetch(url, { headers: { cookie } })).json()).toEqual({ latest: release });
  } finally { await t.stop(); }
});

it("binds publication to a fresh signed manifest, checks bytes and blocks rollback or replacement", async () => {
  const db = new DatabaseSync(":memory:");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const service = new PhoneUpdates(db, publicKey);
  const auth = new Auth(SECRET, false);
  const server = createServer((req, res) => void service.handle(req, res, "update", auth, null));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  function signed(meta: string, time = Date.now(), method = "PUT") {
    const message = Buffer.from(`josh-os/phone/update\n${method}\n${time}\n${meta}`);
    return {
      "x-release": meta, "x-published-at": String(time), "content-type": mime,
      "x-publisher-signature": sign(null, message, privateKey).toString("base64"),
    };
  }
  const put = async (headers: Record<string, string>, body = bytes) =>
    (await fetch(url, { method: "PUT", headers, body })).status;
  try {
    const meta = JSON.stringify(release);
    expect(await put(signed(meta, Date.now() - 200000))).toBe(401);
    expect(await put({ ...signed(meta), "x-release": meta.replace("0.2.8", "0.3.0") })).toBe(401);
    expect(await put(signed(meta), Buffer.from("changed"))).toBe(400);
    expect(await put(signed(meta))).toBe(201);
    expect(await put(signed(meta))).toBe(200);
    expect(await put(signed(JSON.stringify({ ...release, version: "0.2.9" })))).toBe(409);
    expect(await put(signed(JSON.stringify({ ...release, code: 12 })))).toBe(201);
    expect(await put(signed(meta))).toBe(409);
    const status = await fetch(url, { headers: signed("", Date.now(), "GET") });
    expect(await status.json()).toEqual({ latest: { ...release, code: 12 }, phones: [] });
  } finally { server.close(); db.close(); }
});
