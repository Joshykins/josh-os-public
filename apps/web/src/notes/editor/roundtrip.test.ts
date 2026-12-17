// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { contentExtensions, getMarkdown } from "./extensions";

const editors: Editor[] = [];

function open(markdown: string, recipeTitle?: (id: string) => string | null): Editor {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: contentExtensions({ recipeTitle }),
    content: markdown,
  });
  editors.push(editor);
  return editor;
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

/** Markdown in, Markdown out, with no edit in between. */
const roundTrip = (markdown: string, recipeTitle?: (id: string) => string | null): string =>
  getMarkdown(open(markdown, recipeTitle));

/** The names of the top-level blocks the Markdown turned into. */
const blocks = (markdown: string): string[] => {
  const names: string[] = [];
  open(markdown).state.doc.forEach((node) => names.push(node.type.name));
  return names;
};

// Each sample is written the way the old editor saved it. Reading one and
// writing it straight back must give the same text, character for character.
const SAMPLES: Record<string, string> = {
  "headings and text": "# One\n\n## Two\n\n### Three\n\nPlain words, **bold**, *italic*, ~~struck~~ and `code`.",
  "bulleted list": "- alpha\n- beta\n  - nested\n  - nested two\n- gamma",
  "numbered list": "1. first\n2. second\n3. third",
  "to-do list": "- [ ] open\n\n- [x] done\n\n  - [ ] a step inside\n\n  - [ ] and another",
  "to-do list written tight": "- [ ] open\n- [x] done\n  - [ ] a step inside",
  quote: "> Something worth keeping.\n>\n> Second paragraph.",
  divider: "Above\n\n---\n\nBelow",
  "code fence": "```ts\nconst x: number = 1;\nconsole.log(x);\n```",
  "code fence without a language": "```\nplain\n  indented\n```",
  diagram: "```mermaid\nflowchart LR\n  A[Idea] --> B{Worth it?}\n  B -- yes --> C[Do it]\n```",
  "custom html": '```html\n<div style="padding: 14px 16px;">\n  Anything HTML can do.\n</div>\n```',
  picture: "![A caption](https://example.com/file/abc123/photo.png)",
  poster: "[Faction poster](/api/studio/studio-poster.png)",
  guide: "[Color palette](/api/studio/brand/index.html?block=color)",
  "picture without a caption": "![](/file/abc123/photo.png)",
  file: "[report.pdf](https://josh-os.example/file/f1L3_id/report.pdf)",
  "file on this server": "[notes.txt](/file/f1L3_id/notes.txt)",
  video: "[YouTube](https://www.youtube.com/watch?v=dQw4w9WgXcQ)",
  "video with a title": "[How it works](https://youtu.be/dQw4w9WgXcQ)",
  contents: "[[toc]]\n\n# First\n\nText\n\n## Second",
  recipe: "[Morning routine](/recipe/rec1pe_id)",
  "page link": "See [Project plan](https://josh-os.example/note/n0te_id) for the rest.",
  "page link on this server": "See [Project plan](/note/n0te_id) for the rest.",
  link: "A [plain link](https://example.com/a?b=c) in a sentence.",
  table: "| Name | Qty |\n| --- | --- |\n| Apples | 3 |\n| Pears | 12 |\n\nAfter the table.",
  "everything together": [
    "# Trip notes",
    "",
    "[[toc]]",
    "",
    "Some words with a [link](https://example.com).",
    "",
    "- [ ] book flights",
    "- [x] renew passport",
    "",
    "![Map](/file/img1/map.png)",
    "",
    "[tickets.pdf](/file/pdf1/tickets.pdf)",
    "",
    "[Packing list](/recipe/r1)",
    "",
    "```mermaid\nflowchart LR\n  A --> B\n```",
    "",
    "> Leave early.",
    "",
    "1. airport\n2. hotel",
  ].join("\n"),
};

describe("Markdown round trip", () => {
  for (const [name, markdown] of Object.entries(SAMPLES)) {
    it(`keeps ${name} exactly`, () => {
      const once = roundTrip(markdown, () => null);
      expect(once).toBe(markdown);
      expect(roundTrip(once, () => null)).toBe(once);
    });
  }

  it("settles after one pass on Markdown written by other tools", () => {
    const foreign = "* star bullet\n* another\n\nSetext heading\n==============\n\n__bold__ and _italic_\n\n1) one\n2) two\n";
    const once = roundTrip(foreign);
    expect(roundTrip(once)).toBe(once);
  });
});

describe("special blocks", () => {
  it("reads each kind of line as its own block", () => {
    expect(blocks("![x](/file/a/b.png)")).toEqual(["image"]);
    expect(blocks("[b.pdf](/file/a/b.pdf)")).toEqual(["attachment"]);
    expect(blocks(SAMPLES.poster!)).toEqual(["attachment"]);
    expect(blocks(SAMPLES.guide!)).toEqual(["attachment"]);
    expect(blocks("[Other](/api/studio/brand/index.html?block=anything)")).toEqual(["paragraph"]);
    expect(blocks("[YouTube](https://youtu.be/dQw4w9WgXcQ)")).toEqual(["embed"]);
    expect(blocks("[Routine](/recipe/abc)")).toEqual(["recipe"]);
    expect(blocks("[[toc]]")).toEqual(["toc"]);
    expect(blocks("```mermaid\ngraph TD\n```")).toEqual(["codeBlock"]);
    expect(blocks("| a | b |\n| --- | --- |\n| 1 | 2 |")).toEqual(["table"]);
  });

  it("leaves a link inside a sentence as a link", () => {
    expect(blocks("Read [b.pdf](/file/a/b.pdf) first.")).toEqual(["paragraph"]);
    expect(blocks("Use [Routine](/recipe/abc) daily.")).toEqual(["paragraph"]);
  });

  it("names a recipe block by the recipe's current title", () => {
    expect(roundTrip("[Old name](/recipe/abc)", () => "New name")).toBe("[New name](/recipe/abc)");
  });

  it("keeps a recipe link's words when the recipe isn't on this device", () => {
    expect(roundTrip("[Old name](/recipe/abc)", () => null)).toBe("[Old name](/recipe/abc)");
  });

  it("writes a to-do list made here the way the old app did", () => {
    const editor = open("");
    editor.commands.setContent({
      type: "doc",
      content: [
        {
          type: "taskList",
          content: ["one", "two"].map((text) => ({
            type: "taskItem",
            attrs: { checked: false },
            content: [{ type: "paragraph", content: [{ type: "text", text }] }],
          })),
        },
      ],
    });
    expect(getMarkdown(editor)).toBe("- [ ] one\n\n- [ ] two");
  });

  it("settles a note that ends in a table", () => {
    const once = roundTrip("| a | b |\n| --- | --- |\n| 1 | 2 |");
    expect(roundTrip(once)).toBe(once);
  });

  it("writes nothing for a video block still waiting for its link", () => {
    const editor = open("Before");
    editor.commands.insertContentAt(editor.state.doc.content.size, { type: "embed", attrs: { url: null, title: "" } });
    expect(getMarkdown(editor)).toBe("Before");
  });

  it("writes nothing for a file that is still uploading", () => {
    const editor = open("Before");
    editor.commands.insertContentAt(editor.state.doc.content.size, [
      { type: "image", attrs: { src: null, alt: "", title: null, uploadId: "u1" } },
      { type: "attachment", attrs: { href: null, name: "a.pdf", uploadId: "u2" } },
    ]);
    expect(getMarkdown(editor)).toBe("Before");
  });
});
