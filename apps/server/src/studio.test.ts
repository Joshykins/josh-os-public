import { installBrandNote, installMarketingNote } from "./marketing";
import { expect, it } from "vitest";
import { fileNoteTrees, studioNoteIds, removeNoteChanges } from "@josh-os/core";
import { noteChanges, startTestApp } from "./testing";

it("files reviewed trees once, keeps links and bodies intact and reverses without reverting edits", async () => {
  const t = await startTestApp();
  const read = () => t.app.library.get();
  const members = () => [...studioNoteIds(read().notes)].sort();
  try {
    t.write([
      ...noteChanges("a", "Game", "[Other](/note/x) ![](/file/f/art.png)", { sort: 5 }),
      ...noteChanges("b", "Child", "", { parentId: "a" }),
      ...noteChanges("c", "Nested", "", { parentId: "b" }),
      ...noteChanges("x", "Other", "mentions Studio"),
    ]);
    const before = read();
    expect(() => fileNoteTrees(before.notes, ["a", "missing"], true)).toThrow();
    expect(() => fileNoteTrees(before.notes, ["b"], true)).toThrow();
    t.write(fileNoteTrees(before.notes, ["a", "a"], true));
    expect(read().rev).toBe(before.rev + 1);
    expect(members()).toEqual(["a", "b", "c"]);
    expect(read().notes).toEqual(before.notes.map(n => n.id === "a" ? { ...n, studio: true } : n));
    expect(read().bodies).toEqual(before.bodies);
    expect(fileNoteTrees(read().notes, ["a"], true)).toEqual([]);
    t.write([{ collection: "note", id: "a", set: { title: "Edited" } }]);
    t.write(fileNoteTrees(read().notes, ["a"], false));
    expect(members()).toEqual([]);
    expect(read().notes.find(n => n.id === "a")?.title).toBe("Edited");
    t.write(fileNoteTrees(read().notes, ["a"], true));
    t.write(removeNoteChanges(read(), "a"));
    expect(members()).toEqual(["b", "c"]);
  } finally {
    await t.stop();
  }
});

it("adds Marketing Materials once and respects edits, moves and deletion", async () => {
  const t = await startTestApp();
  try {
    installMarketingNote(t.app);
    const [page] = t.app.library.get().notes;
    expect(page).toMatchObject({ title: "Marketing Materials", icon: "megaphone", studio: true, studioMarketing: true });
    expect(t.app.library.get().bodyOf(page!.id)).toContain("[Faction poster](/api/studio/");
    t.write([
      { collection: "note", id: page!.id, set: { title: "Artwork", studio: false } },
      { collection: "noteBody", id: page!.id, set: { markdown: "Edited" } },
    ]);
    const edited = t.app.store.rev;
    installMarketingNote(t.app);
    expect(t.app.store.rev).toBe(edited);
    t.write(removeNoteChanges(t.app.library.get(), page!.id));
    installMarketingNote(t.app);
    expect(t.app.library.get().notes).toEqual([]);
  } finally {
    await t.stop();
  }
});

it("adds the brand guide under existing marketing materials once and preserves the user's note", async () => {
  const t = await startTestApp();
  try {
    installMarketingNote(t.app);
    const read = () => t.app.library.get();
    const poster = read().notes[0]!;
    t.write([{ collection: "noteBody", id: poster.id, set: { markdown: "Keep this" } }]);
    installBrandNote(t.app);
    const guide = read().notes.find(n => n.studioBrand)!;
    expect(guide).toMatchObject({ title: "Brand guide", parentId: poster.id });
    expect(studioNoteIds(read().notes).has(guide.id)).toBe(true);
    expect(read().bodyOf(poster.id)).toBe("Keep this");
    expect(read().bodyOf(guide.id)).toContain("## Typography");
    expect(read().bodyOf(guide.id)?.match(/\?block=/g)).toHaveLength(5);
    t.write([
      { collection: "note", id: guide.id, set: { parentId: null, title: "My guide" } },
      { collection: "noteBody", id: guide.id, set: { markdown: "Edited" } },
    ]);
    const rev = t.app.store.rev;
    installBrandNote(t.app);
    expect(t.app.store.rev).toBe(rev);
    t.write(removeNoteChanges(read(), guide.id));
    installBrandNote(t.app);
    expect(read().notes).toEqual([poster]);
  } finally {
    await t.stop();
  }
});
