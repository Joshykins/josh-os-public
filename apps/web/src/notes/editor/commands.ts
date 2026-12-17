// What the menus do: the blocks "/" offers, the kinds a block can turn
// into, and the moves a block can make (up, down, copy, gone).
import type { Editor, Range } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { matchScore } from "../model";
import { CHART_TEMPLATE, DIAGRAM_TEMPLATE, HTML_TEMPLATE } from "./blocks/CodeBlock";
import { nameWhenShown } from "./blocks/Recipe";
import { insertFiles, pickFiles } from "./insertFiles";

/** What the open page lends the menu, for blocks that are more than text. */
export interface BlockHost {
  /** Makes an empty recipe that lives in the open page and returns its id. */
  newRecipe(): string;
}

export interface BlockItem {
  key: string;
  title: string;
  hint: string;
  /** A short mark shown in the menu, drawn as text. */
  mark: string;
  /** Extra words that find it. */
  words: string;
  run(editor: Editor, range: Range, host: BlockHost): void;
}

const clear = (editor: Editor, range: Range) => editor.chain().focus().deleteRange(range);

function insertCode(editor: Editor, range: Range, language: string, text: string): void {
  clear(editor, range)
    .insertContent({ type: "codeBlock", attrs: { language }, content: [{ type: "text", text }] })
    .run();
}

/** Everything "/" can make, in the order it is offered. */
export const BLOCKS: BlockItem[] = [
  { key: "text", title: "Text", hint: "Plain writing", mark: "T", words: "paragraph plain", run: (e, r) => clear(e, r).clearNodes().run() },
  {
    key: "h1",
    title: "Heading 1",
    hint: "A big section title",
    mark: "H1",
    words: "title h1 #",
    run: (e, r) => clear(e, r).setNode("heading", { level: 1 }).run(),
  },
  {
    key: "h2",
    title: "Heading 2",
    hint: "A section title",
    mark: "H2",
    words: "subtitle h2 ##",
    run: (e, r) => clear(e, r).setNode("heading", { level: 2 }).run(),
  },
  {
    key: "h3",
    title: "Heading 3",
    hint: "A small section title",
    mark: "H3",
    words: "h3 ###",
    run: (e, r) => clear(e, r).setNode("heading", { level: 3 }).run(),
  },
  { key: "todo", title: "To-do list", hint: "Things to tick off", mark: "☐", words: "task check checkbox todo", run: (e, r) => clear(e, r).toggleTaskList().run() },
  { key: "bullet", title: "Bulleted list", hint: "A simple list", mark: "•", words: "unordered ul", run: (e, r) => clear(e, r).toggleBulletList().run() },
  { key: "ordered", title: "Numbered list", hint: "A list in order", mark: "1.", words: "ordered ol steps", run: (e, r) => clear(e, r).toggleOrderedList().run() },
  { key: "quote", title: "Quote", hint: "Set words apart", mark: "❝", words: "blockquote callout", run: (e, r) => clear(e, r).setBlockquote().run() },
  { key: "divider", title: "Divider", hint: "A line between parts", mark: "—", words: "rule hr line separator", run: (e, r) => clear(e, r).setHorizontalRule().run() },
  {
    key: "page",
    title: "Page",
    hint: "A new page inside this one",
    mark: "▤",
    words: "subpage child new note",
    // Opens the page finder; naming the page there makes it.
    run: (e, r) => clear(e, r).insertContent("[[").run(),
  },
  {
    key: "link",
    title: "Link to page",
    hint: "Point at another page",
    mark: "↗",
    words: "mention reference backlink",
    run: (e, r) => clear(e, r).insertContent("@").run(),
  },
  {
    key: "recipe",
    title: "Recipe",
    hint: "A checklist to use again and again",
    mark: "↻",
    words: "checklist routine template preset steps reusable",
    run: (e, r, host) => {
      const id = host.newRecipe();
      // The new card opens with the caret in its name.
      nameWhenShown(id);
      clear(e, r).insertContent({ type: "recipe", attrs: { id, label: "" } }).run();
    },
  },
  { key: "code", title: "Code", hint: "Code with highlighting", mark: "</>", words: "snippet pre fence", run: (e, r) => clear(e, r).setCodeBlock().run() },
  {
    key: "table",
    title: "Table",
    hint: "Rows and columns",
    mark: "▦",
    words: "grid",
    run: (e, r) => clear(e, r).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    key: "picture",
    title: "Picture",
    hint: "From this device",
    mark: "▣",
    words: "image photo img upload",
    run: (e, r) => {
      clear(e, r).run();
      pickFiles("image/*", (files) => insertFiles(e, files));
    },
  },
  {
    key: "file",
    title: "File",
    hint: "Attach anything",
    mark: "⎘",
    words: "attachment upload pdf audio document",
    run: (e, r) => {
      clear(e, r).run();
      pickFiles("", (files) => insertFiles(e, files));
    },
  },
  {
    key: "video",
    title: "Video",
    hint: "YouTube, Vimeo, Loom or a link",
    mark: "▶",
    words: "embed youtube vimeo loom movie",
    run: (e, r) => clear(e, r).insertContent({ type: "embed", attrs: { url: null, title: "" } }).run(),
  },
  { key: "toc", title: "Contents", hint: "This page's headings", mark: "≡", words: "table of contents toc outline", run: (e, r) => clear(e, r).insertContent({ type: "toc" }).run() },
  { key: "diagram", title: "Diagram", hint: "Boxes and arrows, drawn from text", mark: "◇", words: "mermaid flowchart graph", run: (e, r) => insertCode(e, r, "mermaid", DIAGRAM_TEMPLATE) },
  { key: "chart", title: "Chart", hint: "Bars and lines, drawn from text", mark: "▁▃▅", words: "mermaid graph plot bar", run: (e, r) => insertCode(e, r, "mermaid", CHART_TEMPLATE) },
  { key: "html", title: "HTML", hint: "Anything HTML can do", mark: "<>", words: "custom widget embed", run: (e, r) => insertCode(e, r, "html", HTML_TEMPLATE) },
];

/** The blocks that answer what was typed after "/", best first. */
export function findBlocks(query: string): BlockItem[] {
  const q = query.trim();
  if (q === "") return BLOCKS;
  return BLOCKS.map((item, order) => ({
    item,
    order,
    score: Math.max(matchScore(item.title, q), matchScore(item.words, q) > 10 ? matchScore(item.words, q) - 15 : 0),
  }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .map((hit) => hit.item);
}

// --- turning a block into another kind -------------------------------------------

export type Kind = "text" | "h1" | "h2" | "h3" | "bullet" | "ordered" | "todo" | "quote" | "code";

export const KINDS: { key: Kind; label: string }[] = [
  { key: "text", label: "Text" },
  { key: "h1", label: "Heading 1" },
  { key: "h2", label: "Heading 2" },
  { key: "h3", label: "Heading 3" },
  { key: "todo", label: "To-do list" },
  { key: "bullet", label: "Bulleted list" },
  { key: "ordered", label: "Numbered list" },
  { key: "quote", label: "Quote" },
  { key: "code", label: "Code" },
];

/** Which kind the selection is in now. */
export function kindAt(editor: Editor): Kind {
  if (editor.isActive("heading", { level: 1 })) return "h1";
  if (editor.isActive("heading", { level: 2 })) return "h2";
  if (editor.isActive("heading", { level: 3 })) return "h3";
  if (editor.isActive("taskList")) return "todo";
  if (editor.isActive("bulletList")) return "bullet";
  if (editor.isActive("orderedList")) return "ordered";
  if (editor.isActive("codeBlock")) return "code";
  if (editor.isActive("blockquote")) return "quote";
  return "text";
}

export function turnInto(editor: Editor, kind: Kind): void {
  const chain = editor.chain().focus().clearNodes();
  switch (kind) {
    case "text":
      chain.run();
      break;
    case "h1":
    case "h2":
    case "h3":
      chain.setNode("heading", { level: Number(kind[1]) }).run();
      break;
    case "bullet":
      chain.toggleBulletList().run();
      break;
    case "ordered":
      chain.toggleOrderedList().run();
      break;
    case "todo":
      chain.toggleTaskList().run();
      break;
    case "quote":
      chain.setBlockquote().run();
      break;
    case "code":
      chain.setCodeBlock().run();
      break;
  }
}

// --- a block as a thing to move ---------------------------------------------------

/** A block's place in the document: a top-level block, or one list item. */
export interface Unit {
  from: number;
  to: number;
}

const ITEM_TYPES = new Set(["listItem", "taskItem"]);

/** The block the caret is in: the innermost list item, else the top-level block. */
export function unitAtSelection(editor: Editor): Unit | null {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    if (ITEM_TYPES.has($from.node(depth).type.name)) return { from: $from.before(depth), to: $from.after(depth) };
  }
  if ($from.depth === 0) {
    // A picked block (a picture, a divider) is the selection itself.
    const node = $from.nodeAfter;
    return node ? { from: $from.pos, to: $from.pos + node.nodeSize } : null;
  }
  return { from: $from.before(1), to: $from.after(1) };
}

/** Whether the block can be turned into text, a heading, a list. */
export function canTurn(editor: Editor, unit: Unit): boolean {
  const node = editor.state.doc.nodeAt(unit.from);
  if (!node) return false;
  return node.isTextblock || ITEM_TYPES.has(node.type.name) || node.type.name === "blockquote";
}

/** Puts the caret inside a block, so a command acts on it. */
export function selectUnit(editor: Editor, unit: Unit): void {
  const { doc } = editor.state;
  const node = doc.nodeAt(unit.from);
  if (!node) return;
  if (node.isAtom) editor.commands.setNodeSelection(unit.from);
  else editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(doc.resolve(unit.from + 1))));
}

export function duplicateUnit(editor: Editor, unit: Unit): void {
  const node = editor.state.doc.nodeAt(unit.from);
  if (!node) return;
  editor.view.dispatch(editor.state.tr.insert(unit.to, node.copy(node.content)).scrollIntoView());
}

/** Removes a block. The last item of a list leaves with its list. */
export function deleteUnit(editor: Editor, unit: Unit): void {
  const { doc, tr } = editor.state;
  const $from = doc.resolve(unit.from);
  let { from, to } = unit;
  if ($from.depth > 0 && $from.parent.childCount === 1) {
    from = $from.before($from.depth);
    to = $from.after($from.depth);
  }
  editor.view.dispatch(tr.delete(from, to));
  editor.commands.focus();
}

/** Swaps a block with the one before or after it. Returns false at the edge. */
export function moveUnit(editor: Editor, unit: Unit, direction: "up" | "down"): boolean {
  const { doc, tr, selection } = editor.state;
  const $from = doc.resolve(unit.from);
  const parent = $from.parent;
  const index = $from.index();
  const node = parent.maybeChild(index);
  if (!node) return false;
  const other = parent.maybeChild(direction === "up" ? index - 1 : index + 1);
  if (!other) return false;
  const target = direction === "up" ? unit.from - other.nodeSize : unit.from + other.nodeSize;
  // The caret rides along, at the same place inside the block.
  const offset = selection.from - unit.from;
  const inside = selection.from >= unit.from && selection.to <= unit.to;
  tr.delete(unit.from, unit.to).insert(target, node);
  if (inside) {
    if (node.isAtom) tr.setSelection(TextSelection.near(tr.doc.resolve(target)));
    else tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(target + offset, tr.doc.content.size))));
  }
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}
