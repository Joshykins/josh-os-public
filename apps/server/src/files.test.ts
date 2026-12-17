import { existsSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SECRET, startTestApp, type TestApp } from "./testing";

let t: TestApp;
let base: string;

beforeEach(async () => {
  t = await startTestApp();
  base = t.base;
});

afterEach(async () => {
  await t.stop();
});

async function upload(name: string, body: string | Uint8Array, type = "", headers: Record<string, string> = {}) {
  return fetch(`${base}/file`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${SECRET}`,
      "x-file-name": encodeURIComponent(name),
      ...(type ? { "content-type": type } : {}),
      ...headers,
    },
    body,
  });
}

interface Stored {
  id: string;
  name: string;
  mime: string;
  size: number;
  createdAt: number;
  path: string;
}

describe("upload", () => {
  it("stores a file under a fresh id and serves it back with its type and name", async () => {
    const posted = await upload("my photo.png", new Uint8Array([137, 80, 78, 71]), "image/png");
    expect(posted.status).toBe(201);
    const info = (await posted.json()) as Stored;
    expect(Object.keys(info).sort()).toEqual(["createdAt", "id", "mime", "name", "path", "size"]);
    expect(info.name).toBe("my photo.png");
    expect(info.mime).toBe("image/png");
    expect(info.size).toBe(4);
    expect(info.path).toBe(`/file/${info.id}/my%20photo.png`);
    expect(t.app.files.get(info.id)?.size).toBe(4);
    // The bytes sit in the files folder under the id alone.
    expect(existsSync(path.join(t.dir, "files", info.id))).toBe(true);

    const got = await fetch(`${base}${info.path}`);
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("image/png");
    expect(got.headers.get("accept-ranges")).toBe("bytes");
    expect(got.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(got.headers.get("content-disposition")).toBe("inline; filename*=UTF-8''my%20photo.png");
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(new Uint8Array([137, 80, 78, 71]));
    // With or without the name after the id.
    expect((await fetch(`${base}/file/${info.id}`)).status).toBe(200);
  });

  it("sniffs the type from the name when the upload does not say", async () => {
    // A byte body carries no content-type (a string body would say text/plain).
    const info = (await (await upload("clip.mp3", new Uint8Array([1, 2, 3]))).json()) as Stored;
    expect(info.mime).toBe("audio/mpeg");
    // curl's --data-binary default says form data; no attachment is one.
    const form = (await (await upload("pic.png", "x", "application/x-www-form-urlencoded")).json()) as Stored;
    expect(form.mime).toBe("image/png");
  });

  it("tidies a path-like name and defaults an empty one", async () => {
    expect(((await (await upload("../../etc/passwd", "x")).json()) as Stored).name).toBe("passwd");
    expect(((await (await upload("", "x")).json()) as Stored).name).toBe("file");
  });

  it("needs to be signed in, and only POST", async () => {
    const anon = await fetch(`${base}/file`, { method: "POST", body: "x" });
    expect(anon.status).toBe(401);
    const wrong = await fetch(`${base}/file?token=nope`, { method: "POST", body: "x" });
    expect(wrong.status).toBe(401);
    expect((await fetch(`${base}/file`)).status).toBe(405);
    // URLs must never carry owner credentials.
    expect((await fetch(`${base}/file?token=${SECRET}`, { method: "POST", body: "x" })).status).toBe(401);
  });

  it("takes the browser's session cookie, the way the web app uploads", async () => {
    const login = await fetch(`${base}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: SECRET }),
    });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const posted = await fetch(`${base}/file`, { method: "POST", headers: { cookie, "x-file-name": "a.txt" }, body: "hi" });
    expect(posted.status).toBe(201);
  });

  it("takes an AI tool's own token", async () => {
    t.app.identities.replaceAll([
      ...t.app.identities.all(),
      { id: "agent", name: "Claude", kind: "agent", sigil: null, color: null, token: "agent-token", self: false, createdAt: 2 },
    ]);
    const posted = await fetch(`${base}/file`, {
      method: "POST",
      headers: { authorization: "Bearer agent-token", "x-file-name": "a.txt" },
      body: "hi",
    });
    expect(posted.status).toBe(201);
  });
});

describe("serving", () => {
  it("needs no sign-in: the id is the secret, like a note's share link", async () => {
    const info = (await (await upload("a.txt", "hello")).json()) as Stored;
    const got = await fetch(`${base}${info.path}`);
    expect(got.status).toBe(200);
    expect(await got.text()).toBe("hello");
    // Another site may read it (an exported note opened elsewhere).
    expect(got.headers.get("access-control-allow-origin")).toBe("*");
    expect(got.headers.get("access-control-expose-headers")).toContain("content-length");
    const pre = await fetch(`${base}${info.path}`, { method: "OPTIONS" });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("answers byte ranges for players that seek", async () => {
    const info = (await (await upload("song.wav", "0123456789", "audio/wav")).json()) as Stored;
    const part = await fetch(`${base}${info.path}`, { headers: { range: "bytes=2-5" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(await part.text()).toBe("2345");
    const tail = await fetch(`${base}${info.path}`, { headers: { range: "bytes=-3" } });
    expect(await tail.text()).toBe("789");
    const open = await fetch(`${base}${info.path}`, { headers: { range: "bytes=7-" } });
    expect(await open.text()).toBe("789");
    const bad = await fetch(`${base}${info.path}`, { headers: { range: "bytes=20-30" } });
    expect(bad.status).toBe(416);
  });

  it("404s an unknown id, and HEAD carries the size without the body", async () => {
    expect((await fetch(`${base}/file/nope/x.png`)).status).toBe(404);
    const info = (await (await upload("a.txt", "hello")).json()) as Stored;
    const head = await fetch(`${base}${info.path}`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("5");
    expect(await head.text()).toBe("");
    expect((await fetch(`${base}${info.path}`, { method: "DELETE" })).status).toBe(405);
  });

  it("never lets a stored file run as a page of the app", async () => {
    const html = (await (await upload("page.html", "<script>1</script>", "text/html")).json()) as Stored;
    const page = await fetch(`${base}${html.path}`);
    expect(page.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(page.headers.get("x-content-type-options")).toBe("nosniff");
    const svg = (await (await upload("pic.svg", "<svg/>", "image/svg+xml")).json()) as Stored;
    expect((await fetch(`${base}${svg.path}`)).headers.get("content-security-policy")).toContain("sandbox");
    // A PDF is left for the browser's own viewer, which a sandbox would stop.
    const pdf = (await (await upload("doc.pdf", "%PDF-1.4", "application/pdf")).json()) as Stored;
    expect((await fetch(`${base}${pdf.path}`)).headers.get("content-security-policy")).toBeNull();
  });
});
