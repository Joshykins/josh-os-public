import { Extension, type AnyExtension } from "@tiptap/core";
import Link from "@tiptap/extension-link";
import Table from "@tiptap/extension-table";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import TableRow from "@tiptap/extension-table-row";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import { Plugin } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "tiptap-markdown";
import { NoteAttachment } from "./blocks/Attachment";
import { NoteCodeBlock } from "./blocks/CodeBlock";
import { NoteEmbed } from "./blocks/Embed";
import { NoteImage } from "./blocks/Image";
import { RecipeBlock } from "./blocks/Recipe";
import { NoteToc } from "./blocks/Toc";

/**
 * Everything that decides what a note can contain and how it reads and
 * writes Markdown. The stored format is the old app's: plain Markdown, with
 * the special blocks kept as ordinary links and fences so the text stays
 * readable anywhere.
 *
 *   picture      ![caption](url)
 *   file         [name](…/file/<id>/<name>)   alone on its line
 *   video        [title](https://youtu.be/…)   alone on its line
 *   recipe       [title](/recipe/<id>)         alone on its line
 *   contents     [[toc]]
 *   diagram      ```mermaid fence
 *   custom HTML  ```html fence
 *   page link    [title](/note/<id>)
 */
export function contentExtensions(options: { recipeTitle?: (id: string) => string | null } = {}): AnyExtension[] {
  return [
    StarterKit.configure({ dropcursor: { color: "var(--accent)", width: 2 }, codeBlock: false }),
    NoteCodeBlock,
    Markdown.configure({ transformPastedText: true, transformCopiedText: true }),
    Link.configure({ openOnClick: false, linkOnPaste: true }),
    TaskList,
    TaskItem.configure({ nested: true }),
    TightTaskLists,
    Table.configure({ resizable: false }),
    TableRow,
    TableHeader,
    TableCell,
    NoteImage,
    NoteAttachment,
    NoteEmbed,
    NoteToc,
    RecipeBlock.configure({ titleOf: options.recipeTitle ?? (() => null) }),
  ];
}

// The Markdown layer remembers whether a bulleted or numbered list was
// written with blank lines between its items, and writes it back the same
// way. It forgets for to-do lists and always spreads them out. This keeps
// a to-do list as it was read; one made here is spread out, as the old app
// wrote them.
const TightTaskLists = Extension.create({
  name: "tightTaskLists",
  addGlobalAttributes() {
    return [
      {
        types: ["taskList"],
        attributes: {
          tight: {
            default: false,
            parseHTML: (element: HTMLElement) =>
              element.getAttribute("data-tight") === "true" || !element.querySelector(":scope > li > p"),
            renderHTML: (attributes: { tight?: boolean }) => (attributes.tight ? { "data-tight": "true" } : {}),
          },
        },
      },
    ];
  },
});

/** Reads the document back out as Markdown. */
export function getMarkdown(editor: { storage: unknown }): string {
  return (editor.storage as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown();
}

// Tab indents where indenting means something: list items nest, code blocks
// get a tab character. Anywhere else it is swallowed so focus never jumps
// out of the note mid-writing.
export const TabIndent = Extension.create({
  name: "tabIndent",
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      Tab: () => {
        if (this.editor.isActive("codeBlock")) return this.editor.commands.insertContent("\t");
        if (this.editor.isActive("table")) return false;
        return this.editor.commands.sinkListItem("taskItem") || this.editor.commands.sinkListItem("listItem") || true;
      },
      "Shift-Tab": () => {
        if (this.editor.isActive("table")) return false;
        return this.editor.commands.liftListItem("taskItem") || this.editor.commands.liftListItem("listItem") || true;
      },
    };
  },
});

// Clicking the empty room under the last block puts the cursor on a fresh
// line there: the blank paragraph at the end if one is already there, else
// a new one — so a note ending in a picture, a list or a code block is
// never stuck without a place to write next.
export const ClickBelow = Extension.create({
  name: "clickBelow",
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        props: {
          handleDOMEvents: {
            mousedown: (view, event) => {
              if (event.button !== 0 || event.target !== view.dom) return false;
              const last = view.dom.lastElementChild;
              if (!last || event.clientY <= last.getBoundingClientRect().bottom) return false;
              const doc = view.state.doc;
              const tail = doc.lastChild;
              const blank = tail?.type.name === "paragraph" && tail.content.size === 0;
              event.preventDefault();
              const chain = editor.chain();
              if (!blank) chain.insertContentAt(doc.content.size, { type: "paragraph" });
              chain.focus("end").run();
              view.focus();
              return true;
            },
          },
        },
      }),
    ];
  },
});
