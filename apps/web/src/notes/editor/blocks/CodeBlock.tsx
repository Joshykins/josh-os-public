// Code blocks in a note, and the two that come alive: a ```mermaid fence is
// drawn as a diagram or chart, a ```html fence is run as a page of its own
// (sandboxed). The Markdown is just the fence.
import { useEffect, useState } from "react";
import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { common, createLowlight } from "lowlight";
import { InlineHtml } from "../../HtmlViewer";
import { renderMermaid } from "../../mermaid";

type Live = "mermaid" | "html";

const LIVE: Record<string, Live> = { mermaid: "mermaid", html: "html" };

const lowlight = createLowlight(common);
/** Offered as you type a language; anything else can still be typed. */
const LANGUAGES = [...lowlight.listLanguages(), "mermaid", "html"].sort();

/** The starters behind "/diagram", "/chart" and "/html". */
export const DIAGRAM_TEMPLATE = ["flowchart LR", "  A[Idea] --> B{Worth it?}", "  B -- yes --> C[Do it]", "  B -- no --> D[Let it go]"].join("\n");
export const CHART_TEMPLATE = [
  "xychart-beta",
  '  title "This week"',
  "  x-axis [Mon, Tue, Wed, Thu, Fri, Sat, Sun]",
  '  y-axis "Done" 0 --> 10',
  "  bar [4, 6, 3, 9, 7, 2, 0]",
  "  line [4, 6, 3, 9, 7, 2, 0]",
].join("\n");
export const HTML_TEMPLATE = [
  '<div style="padding: 14px 16px; border: 1px solid var(--ld-line-strong); border-radius: 12px;">',
  "  Anything HTML can do, in the note.",
  "</div>",
].join("\n");

function MermaidPreview({ code }: { code: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      renderMermaid(code).then(
        (out) => {
          if (!live) return;
          setSvg(out);
          setError(null);
        },
        (err: unknown) => {
          if (live) setError(err instanceof Error ? err.message.split("\n")[0]! : String(err));
        },
      );
    }, 180);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [code]);
  return (
    <>
      {svg ? (
        <div className="nt-mermaid" dangerouslySetInnerHTML={{ __html: svg }} />
      ) : error ? null : (
        <div className="nt-frame-pad nt-muted">Drawing…</div>
      )}
      {error ? <div className="nt-frame-pad nt-error">Can't draw this: {error}</div> : null}
    </>
  );
}

function CodeBlockView({ node, editor, getPos, updateAttributes }: NodeViewProps) {
  const language = ((node.attrs.language as string | null) ?? "").trim();
  const live = LIVE[language.toLowerCase()];
  const code = node.textContent;
  const empty = code.trim() === "";
  // The caret inside the block means its source is being written: show it.
  const [inside, setInside] = useState(false);
  const [copied, setCopied] = useState(false);
  const [lang, setLang] = useState(language);

  useEffect(() => setLang(language), [language]);

  useEffect(() => {
    // Only live blocks care where the caret is.
    if (!live) return;
    const check = () => {
      const pos = typeof getPos === "function" ? getPos() : undefined;
      if (pos === undefined) return;
      const { from, to } = editor.state.selection;
      setInside(from > pos && to < pos + node.nodeSize && editor.isFocused);
    };
    check();
    editor.on("selectionUpdate", check);
    editor.on("focus", check);
    editor.on("blur", check);
    return () => {
      editor.off("selectionUpdate", check);
      editor.off("focus", check);
      editor.off("blur", check);
    };
  }, [editor, getPos, node.nodeSize, live]);

  const html = live === "html";
  // A single HTML fence already has a page preview. Open its source as
  // soon as Edit is pressed, without starting the same document twice.
  const [source, setSource] = useState(() => html && editor.state.doc.childCount === 1);
  const showCode = !live || inside || empty || (html && source);

  const commitLang = () => {
    const next = lang.trim().toLowerCase();
    if (next !== language) updateAttributes({ language: next === "" ? null : next });
  };
  const copy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });
  };
  const edit = () => {
    if (html) setSource(true);
    const pos = typeof getPos === "function" ? getPos() : undefined;
    if (pos !== undefined) editor.chain().focus().setTextSelection(pos + 1 + code.length).run();
  };

  const controls = (
    <>
      <input
        type="text"
        value={lang}
        list="nt-languages"
        placeholder="plain text"
        aria-label="Language"
        spellCheck={false}
        autoCapitalize="off"
        onChange={(event) => setLang(event.target.value)}
        onBlur={commitLang}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur();
        }}
        className="nt-lang"
      />
      <span className="nt-head-space" />
      {html && showCode ? (
        <button type="button" className="nt-head-btn" disabled={empty} onClick={() => {
          editor.commands.blur();
          setSource(false);
        }}>Preview</button>
      ) : live && !showCode ? (
        <button type="button" onClick={edit} className="nt-head-btn">{html ? "Edit HTML" : "Edit"}</button>
      ) : null}
      <button type="button" onClick={copy} className="nt-head-btn">{copied ? "Copied" : "Copy"}</button>
    </>
  );

  return (
    <NodeViewWrapper className={live ? "nt-block nt-code live" : "nt-block nt-code"} data-language={language.toLowerCase()}>
      <div className="nt-frame">
        {html && !showCode ? (
          <InlineHtml code={code} title="HTML block">{controls}</InlineHtml>
        ) : (
          <div contentEditable={false} className="nt-head nt-code-head">{controls}</div>
        )}
        {/* The source stays in the document either way; hidden, it is only
            out of sight, and the caret stepping into it brings it back. */}
        <pre className={showCode ? "" : "nt-code-hidden"} spellCheck={false}>
          <NodeViewContent as="code" className={language ? `hljs language-${language}` : "hljs"} />
        </pre>
        {live === "mermaid" && !showCode ? (
          <div contentEditable={false} className="nt-live" onDoubleClick={edit}>
            <MermaidPreview code={code} />
          </div>
        ) : null}
      </div>
    </NodeViewWrapper>
  );
}

/** The one list of languages every code block's label offers. */
export function LanguageList() {
  return (
    <datalist id="nt-languages">
      {LANGUAGES.map((name) => (
        <option key={name} value={name} />
      ))}
    </datalist>
  );
}

/** The code block: highlighted, with a head for its language and a copy button. */
export const NoteCodeBlock = CodeBlockLowlight.extend({
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockView);
  },
}).configure({ lowlight, defaultLanguage: null });
