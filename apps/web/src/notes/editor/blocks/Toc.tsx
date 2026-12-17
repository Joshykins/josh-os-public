// A table of contents: the note's headings, kept current as they change,
// each a jump to its place. In the Markdown it is `[[toc]]` on a line of its
// own — the shape other Markdown tools use for the same thing.
import { useEffect, useState } from "react";
import { mergeAttributes, Node } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import type { MarkdownState } from "./shared";

interface Heading {
  pos: number;
  level: number;
  text: string;
}

function headingsOf(editor: NodeViewProps["editor"]): Heading[] {
  const out: Heading[] = [];
  editor.state.doc.forEach((node, pos) => {
    if (node.type.name === "heading") out.push({ pos, level: node.attrs.level as number, text: node.textContent.trim() });
  });
  return out;
}

const sameHeadings = (a: Heading[], b: Heading[]): boolean =>
  a.length === b.length && a.every((h, i) => h.pos === b[i]!.pos && h.level === b[i]!.level && h.text === b[i]!.text);

function TocView({ editor, selected }: NodeViewProps) {
  const [headings, setHeadings] = useState<Heading[]>(() => headingsOf(editor));
  useEffect(() => {
    // Typing ordinary text must not re-render this; only a changed heading does.
    const refresh = () => setHeadings((current) => {
      const next = headingsOf(editor);
      return sameHeadings(current, next) ? current : next;
    });
    editor.on("update", refresh);
    return () => {
      editor.off("update", refresh);
    };
  }, [editor]);

  const top = headings.reduce((min, h) => Math.min(min, h.level), 6);

  const jump = (heading: Heading) => {
    const dom = editor.view.nodeDOM(heading.pos);
    if (dom instanceof HTMLElement) dom.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, heading.pos + 1)));
    editor.view.focus();
  };

  return (
    <NodeViewWrapper className="nt-block" data-toc="">
      <nav contentEditable={false} aria-label="Contents" className={selected ? "nt-toc selected" : "nt-toc"}>
        <span className="nt-kind">Contents</span>
        {headings.length === 0 ? (
          <span className="nt-muted nt-toc-empty">Headings on this page will be listed here.</span>
        ) : (
          headings.map((heading) => (
            <button
              key={heading.pos}
              type="button"
              onClick={() => jump(heading)}
              style={{ paddingLeft: 8 + (heading.level - top) * 16 }}
              className={heading.level === top ? "nt-toc-row top" : "nt-toc-row"}
            >
              {heading.text || "Untitled heading"}
            </button>
          ))
        )}
      </nav>
    </NodeViewWrapper>
  );
}

/** The block node: an atom with nothing to carry — the headings are read live from the note. */
export const NoteToc = Node.create({
  name: "toc",
  group: "block",
  atom: true,
  draggable: true,

  parseHTML() {
    return [{ tag: "div[data-toc]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-toc": "" })];
  },

  addNodeView() {
    return ReactNodeViewRenderer(TocView);
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: MarkdownState, node: unknown) {
          state.write("[[toc]]");
          state.closeBlock(node);
        },
        parse: {
          updateDOM(element: HTMLElement) {
            for (const paragraph of [...element.querySelectorAll("p")]) {
              if (paragraph.textContent?.trim().toLowerCase() !== "[[toc]]") continue;
              const block = element.ownerDocument.createElement("div");
              block.setAttribute("data-toc", "");
              paragraph.replaceWith(block);
            }
          },
        },
      },
    };
  },
});
