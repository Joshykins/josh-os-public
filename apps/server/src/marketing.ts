import { bornNote, BRAND_SECTIONS, FACTION_POSTER, studioNoteIds, toOps } from "@josh-os/core";
import type { App } from "./app";

/** Install the original poster as an editable note once. A deleted card retains
 * its fields, so a restart never undoes a deletion, rename, move or edit. */
export function installMarketingNote({ store, hub }: Pick<App, "store" | "hub">): void {
  const installed = store.database.prepare(
    "SELECT 1 FROM docs WHERE collection = 'note' AND json_extract(fields, '$.studioMarketing') = 1 LIMIT 1",
  ).get();
  if (installed) return;

  const at = Date.now();
  const { id, ...card } = bornNote({ title: "Marketing Materials", icon: "megaphone", sort: -1, at });
  const result = hub.apply(toOps([
    { collection: "note", id, set: { ...card, studio: true, studioMarketing: true } },
    { collection: "noteBody", id, set: { markdown: `[Faction poster](${FACTION_POSTER})`, editedAt: at } },
  ]));
  if (result.nacked.length) throw new Error("Could not install the marketing note");
}

/** Install on existing libraries too. Never rewrite an edited guide or resurrect a deleted one. */
export function installBrandNote({ store, hub, library }: Pick<App, "store" | "hub" | "library">): void {
  const installed = store.database.prepare(
    "SELECT 1 FROM docs WHERE collection = 'note' AND json_extract(fields, '$.studioBrand') = 1 LIMIT 1",
  ).get();
  if (installed) return;

  const { notes } = library.get();
  const marketing = notes.find(note => note.studioMarketing);
  const parentId = marketing && studioNoteIds(notes).has(marketing.id) ? marketing.id : null;
  const at = Date.now();
  const { id, ...card } = bornNote({ title: "Brand guide", parentId, icon: "palette:orange", sort: -1, at });
  const markdown = [
    `[Banner and artwork](${BRAND_SECTIONS.art})`,
    "## Logos",
    `[Wordmarks, symbol and icon](${BRAND_SECTIONS.logos})`,
    "## Typography",
    `[Font samples and downloads](${BRAND_SECTIONS.type})`,
    "## Color",
    `[Color palette](${BRAND_SECTIONS.color})`,
    "## Buttons",
    `[Button samples and CSS](${BRAND_SECTIONS.controls})`,
  ].join("\n\n");
  const result = hub.apply(toOps([
    { collection: "note", id, set: { ...card, ...(!parentId && { studio: true }), studioBrand: true } },
    { collection: "noteBody", id, set: { markdown, editedAt: at } },
  ]));
  if (result.nacked.length) throw new Error("Could not install the Studio brand guide");
}
