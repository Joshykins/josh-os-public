import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { NOTE_ICONS, readIcon, Sigil } from "./Sigil";

it("resolves the bundled SVGs and preserves icons from older notes", () => {
  expect(NOTE_ICONS.length).toBeGreaterThan(85);
  for (const key of [...NOTE_ICONS, "mercury", "🎬", "🏙️", "1️⃣", "2️⃣", "💬", "🎖️", "🛡️", "🔐"]) {
    expect(readIcon(key), key).toBeTruthy();
    expect(renderToStaticMarkup(<Sigil name={key} />)).toContain("<svg");
  }
});

it("limits stored names and colors to the catalog", () => {
  expect(readIcon("fish:purple")).toEqual({ name: "fish", color: "purple" });
  expect(renderToStaticMarkup(<Sigil name="fish:purple" />)).toContain("var(--icon-purple)");
  const fallback = renderToStaticMarkup(<Sigil name={null} />);
  for (const key of ["", "toString", "__proto__", "<svg onload=alert()>", "fish:url(bad)", "fish:red:green"]) {
    expect(readIcon(key)).toBeNull();
    expect(renderToStaticMarkup(<Sigil name={key} />)).toBe(fallback);
  }
});
