import { afterEach, describe, expect, it } from "vitest";
import type { Change } from "@josh-os/core";
import { SEARCH_LIMIT } from "./search";
import { noteChanges, SECRET, startTestApp, type TestApp } from "./testing";

let t: TestApp | null = null;

afterEach(async () => {
  await t?.stop();
  t = null;
});

interface Result {
  id: string;
  title: string;
  snippet: string;
}

async function search(q: string): Promise<Result[]> {
  const res = await fetch(`${t!.base}/api/search?q=${encodeURIComponent(q)}`, { headers: { authorization: `Bearer ${SECRET}` } });
  expect(res.status).toBe(200);
  return ((await res.json()) as { results: Result[] }).results;
}

describe("GET /api/search", () => {
  it("is for signed-in devices only", async () => {
    t = await startTestApp();
    expect((await fetch(`${t.base}/api/search?q=x`)).status).toBe(401);
    expect((await fetch(`${t.base}/api/search?q=x`, { headers: { authorization: "Bearer nope" } })).status).toBe(401);
    expect((await fetch(`${t.base}/api/search?q=x`, { method: "POST", headers: { authorization: `Bearer ${SECRET}` } })).status).toBe(404);
  });

  it("matches title and text whatever the case, and answers with id, title and a snippet", async () => {
    t = await startTestApp();
    t.write([
      ...noteChanges("a", "Garden plan", "Tomatoes along the south wall."),
      ...noteChanges("b", "Shopping", `${"filler ".repeat(60)}buy TOMATO seeds this week ${"more ".repeat(60)}`),
      ...noteChanges("c", "Unrelated", "Nothing to see."),
    ]);
    const results = await search("tomato");
    expect(results.map((r) => r.id).sort()).toEqual(["a", "b"]);
    for (const result of results) expect(Object.keys(result).sort()).toEqual(["id", "snippet", "title"]);
    const shopping = results.find((r) => r.id === "b")!;
    expect(shopping.title).toBe("Shopping");
    // The snippet is cut from around the match, on one line.
    expect(shopping.snippet).toContain("buy TOMATO seeds");
    expect(shopping.snippet.startsWith("…")).toBe(true);
    expect(shopping.snippet.endsWith("…")).toBe(true);
    expect(shopping.snippet.length).toBeLessThanOrEqual(170);

    expect((await search("GARDEN"))[0]!.id).toBe("a");
    expect(await search("   ")).toEqual([]);
    expect(await search("zebra")).toEqual([]);
  });

  it("puts the best match first: the exact title, then a title that starts with it, then one that holds it, then text", async () => {
    t = await startTestApp();
    t.write([
      ...noteChanges("text", "Weekend", "we should plan the trip", { editedAt: 50 }),
      ...noteChanges("holds", "Trip plan", "", { editedAt: 40 }),
      ...noteChanges("starts", "Plan for June", "", { editedAt: 30 }),
      ...noteChanges("exact", "Plan", "", { editedAt: 20 }),
      ...noteChanges("inside", "Explanation", "", { editedAt: 10 }),
    ]);
    expect((await search("plan")).map((r) => r.id)).toEqual(["exact", "starts", "holds", "inside", "text"]);
  });

  it("breaks ties by the most recent edit, and finds several words that are apart", async () => {
    t = await startTestApp();
    t.write([
      ...noteChanges("old", "Notes on bread", "", { editedAt: 10 }),
      ...noteChanges("new", "Notes on wine", "", { editedAt: 20 }),
      ...noteChanges("apart", "Kitchen", "bread goes well with a glass of wine"),
    ]);
    expect((await search("notes on")).map((r) => r.id)).toEqual(["new", "old"]);
    expect((await search("wine bread")).map((r) => r.id)).toEqual(["apart"]);
  });

  it("returns at most 30, sees edits at once, and stays quick over a few thousand notes", async () => {
    t = await startTestApp();
    const changes: Change[] = [];
    for (let i = 0; i < 3000; i += 1) {
      changes.push(...noteChanges(`n${i}`, `Note ${i}`, `${"lorem ipsum dolor sit amet ".repeat(40)} marker${i % 2}`, { editedAt: i }));
    }
    t.write(changes);
    const first = await search("marker1");
    expect(first).toHaveLength(SEARCH_LIMIT);
    expect(SEARCH_LIMIT).toBe(30);
    // The newest of the equal matches lead.
    expect(first[0]!.id).toBe("n2999");

    const started = performance.now();
    for (let i = 0; i < 10; i += 1) await search(`marker${i % 2} `);
    // Ten searches over 3,000 notes, HTTP round trip included.
    expect(performance.now() - started).toBeLessThan(2000);

    t.write([{ collection: "noteBody", id: "n0", set: { markdown: "a brand new needle" } }]);
    expect((await search("needle")).map((r) => r.id)).toEqual(["n0"]);
  });
});
