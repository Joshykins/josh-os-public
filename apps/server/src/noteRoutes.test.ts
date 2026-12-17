import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { noteChanges, startTestApp, type TestApp } from "./testing";

let t: TestApp;
let base: string;

beforeEach(async () => {
  t = await startTestApp();
  base = t.base;
});

afterEach(async () => {
  await t.stop();
});

describe("single-note route", () => {
  it("serves the note as markdown, with or without .md, even with a query string, and with no sign-in", async () => {
    t.write(noteChanges("n1", "Operant conditioning", "Reinforcement shapes behavior."));
    for (const path of ["/note/n1.md", "/note/n1", "/note/n1.md?utm=x"]) {
      const res = await fetch(`${base}${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
      expect(await res.text()).toBe("# Operant conditioning\n\nReinforcement shapes behavior.\n");
    }
    const head = await fetch(`${base}/note/n1.md`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  it("serves an untitled note as just its text, and follows edits", async () => {
    t.write(noteChanges("n1", "", "Only words."));
    expect(await (await fetch(`${base}/note/n1.md`)).text()).toBe("Only words.\n");
    t.write([{ collection: "noteBody", id: "n1", set: { markdown: "Changed." } }]);
    expect(await (await fetch(`${base}/note/n1.md`)).text()).toBe("Changed.\n");
  });

  it("404s an unknown or deleted id and 405s a POST", async () => {
    t.write(noteChanges("n1", "Here"));
    expect((await fetch(`${base}/note/nope.md`)).status).toBe(404);
    expect((await fetch(`${base}/note/n1.md`, { method: "POST" })).status).toBe(405);
    t.write([{ collection: "note", id: "n1", delete: true }]);
    expect((await fetch(`${base}/note/n1.md`)).status).toBe(404);
  });
});

describe("flat route", () => {
  it("serves the note plus linked and child notes once, in reach order", async () => {
    t.write([
      ...noteChanges("n1", "Operant conditioning", "See [child](http://elsewhere.example/note/n2.md) twice: [again](/note/n2)"),
      ...noteChanges("n2", "Voice", "Plain words."),
      ...noteChanges("n3", "Grouped", "Lives under n2.", { parentId: "n2" }),
    ]);
    const res = await fetch(`${base}/note/n1/flat.md`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    const parts = (await res.text()).split("\n\n---\n\n");
    expect(parts).toHaveLength(3);
    expect(parts[0]).toContain("# Operant conditioning");
    expect(parts[1]).toContain("# Voice");
    expect(parts[2]).toContain("# Grouped");
  });

  it("survives a link cycle and 404s an unknown root", async () => {
    t.write([...noteChanges("a", "A", "[b](/note/b.md)"), ...noteChanges("b", "B", "[a](/note/a.md)")]);
    const res = await fetch(`${base}/note/a/flat.md`);
    expect((await res.text()).split("\n\n---\n\n")).toHaveLength(2);
    expect((await fetch(`${base}/note/missing/flat.md`)).status).toBe(404);
  });
});
