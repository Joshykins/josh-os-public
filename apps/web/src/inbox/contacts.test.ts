import { expect, it } from "vitest";
import { matching, recipients } from "./contacts";

it("finds contacts without history and keeps multiple numbers visible", () => {
  const entries = [
    { name: "José Green", number: "+12025550123" },
    { name: "José Green", number: "+12025550124" },
    { name: "Jenny", number: "+13105550123" },
  ];
  const rows = recipients([...entries, entries[0]!], []);
  expect(matching(rows, "jose gr")).toHaveLength(2);
  expect(matching(rows, "green jose")).toHaveLength(2);
  expect(matching(rows, "(202) 555-0124")).toEqual([entries[1]]);
  expect(matching(rows, "5550123")).toHaveLength(2);
  expect(matching(rows, "unknown")).toEqual([]);
});

it("reuses only a matching full conversation and updates a stale name", () => {
  const phone = { name: "New name", number: "+12025550123" };
  const thread = { sender: "Old name", thread: "2025550123", key: "sms", messages: [], open: 0, latestAt: 0 };
  const rows = recipients([phone], [thread, { ...thread, thread: "3105550123" }]);
  expect(rows).toContainEqual({ name: "New name", number: "2025550123" });
  expect(rows).toContainEqual({ name: "Old name", number: "3105550123" });
  expect(rows).toHaveLength(2);
});
