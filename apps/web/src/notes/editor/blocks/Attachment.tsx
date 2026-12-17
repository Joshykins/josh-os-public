// A file in a note that is not a picture: sound, video, a PDF, a text file,
// or anything else. In the Markdown it is one line, a link to the stored
// file (`[name](url)`); on the page it is a block that shows what it can —
// a player for sound and video, the pages of a PDF, the first lines of a
// text file, and a card with a download for the rest.
import { useEffect, useRef, useState } from "react";
import { mergeAttributes, Node } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { BUILD_ID } from "../../../update";
import { BRAND_ROOT, brandRoot, FACTION_POSTER, FILE_HREF, isBrandSection, fileKind, formatBytes, type FileKind } from "@josh-os/core";
import { localSrc, retryUpload, useUploads } from "../../files";
import { htmlFile } from "../../html";
import { HtmlAttachment, InlineHtml } from "../../HtmlViewer";
import { Poster } from "./Poster";
import { settleUpload } from "../insertFiles";
import { HeadButton, UploadFace, type MarkdownState } from "./shared";

const KIND_LABEL: Record<FileKind, string> = {
  image: "Picture",
  audio: "Sound",
  video: "Video",
  pdf: "PDF",
  text: "Text",
  file: "File",
};

interface FileInfo {
  size: number | null;
  mime: string | null;
}

// What the server knows about a file, asked once per address.
const infoCache = new Map<string, Promise<FileInfo>>();

function fileInfo(href: string): Promise<FileInfo> {
  let pending = infoCache.get(href);
  if (!pending) {
    pending = fetch(href, { method: "HEAD" })
      .then((res) => ({
        size: res.ok ? Number(res.headers.get("content-length")) || null : null,
        mime: res.ok ? res.headers.get("content-type") : null,
      }))
      .catch(() => ({ size: null, mime: null }));
    infoCache.set(href, pending);
  }
  return pending;
}

function useFileInfo(href: string | null): FileInfo | null {
  const [info, setInfo] = useState<FileInfo | null>(null);
  useEffect(() => {
    if (!href) return;
    let live = true;
    void fileInfo(href).then((found) => {
      if (live) setInfo(found);
    });
    return () => {
      live = false;
    };
  }, [href]);
  return info;
}

/** Saves a copy: fetched to a blob first, so the app never navigates away. */
async function downloadFile(href: string, name: string): Promise<void> {
  const res = await fetch(href);
  if (!res.ok) return;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** The first lines of a text file, with the rest a click away. */
function TextPreview({ src }: { src: string }) {
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    fetch(src)
      .then((res) => (res.ok ? res.text() : Promise.reject(new Error(String(res.status)))))
      .then((body) => {
        if (live) setText(body.slice(0, 200_000));
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [src]);
  if (failed) return <div className="nt-frame-pad nt-muted">This file couldn't be read.</div>;
  if (text === null) return <div className="nt-frame-pad nt-muted">Reading…</div>;
  return <TextSource text={text} />;
}

function HtmlFileView({ src, name, code }: { src: string; name: string; code: string }) {
  const [source, setSource] = useState(false);
  const controls = (
    <>
      <span className="nt-head-name" title={name}>{name}</span>
      <HeadButton label={source ? "Preview HTML" : "Show HTML source"} onClick={() => setSource(!source)}>
        {source ? "Preview" : "Source"}
      </HeadButton>
      <HeadButton label="Save a copy" onClick={() => void downloadFile(src, name)}>Download</HeadButton>
    </>
  );
  return source ? (
    <>
      <div className="nt-head">{controls}</div>
      <TextSource text={code} />
    </>
  ) : <InlineHtml code={code} title={name} file>{controls}</InlineHtml>;
}

function TextSource({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const lines = text.split("\n");
  const LIMIT = 24;
  return (
    <>
      <pre className="nt-text-preview">{all ? text : lines.slice(0, LIMIT).join("\n")}</pre>
      {lines.length > LIMIT ? (
        <button type="button" onClick={() => setAll(!all)} className="nt-frame-foot">
          {all ? "Show less" : `Show all ${lines.length} lines`}
        </button>
      ) : null}
    </>
  );
}

function AttachmentView({ node, editor, deleteNode, selected }: NodeViewProps) {
  const original = node.attrs.href as string | null;
  const href = original ? localSrc(original) : null;
  const name = (node.attrs.name as string | null) ?? "file";
  const uploadId = node.attrs.uploadId as string | null;
  const upload = useUploads().get(uploadId ?? "") ?? null;
  const guide = isBrandSection(href);
  const info = useFileInfo(guide || href === FACTION_POSTER ? null : href);
  const kind = fileKind(info?.mime ?? upload?.file.type, name);

  if (href && (guide || href === FACTION_POSTER)) {
    return (
      <NodeViewWrapper className="nt-block" data-attachment={href}>
        {guide ? <BrandSection href={href} name={name} /> : <Poster name={name} />}
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper className="nt-block" data-attachment={original ?? ""}>
      <div contentEditable={false} className={selected ? "nt-frame selected" : "nt-frame"}>
        {href === null ? (
          <div className="nt-frame-pad">
            <UploadFace
              kindLabel={KIND_LABEL[kind]}
              name={name}
              upload={upload}
              onRetry={() => uploadId && retryUpload(uploadId, (result) => settleUpload(editor, uploadId, result))}
              onRemove={deleteNode}
            />
          </div>
        ) : kind === "text" && (htmlFile(name) || htmlFile(href)) ? (
          <HtmlAttachment key={href} src={href} title={name}
            inline={code => <HtmlFileView src={href} name={name} code={code} />} />
        ) : (
          <>
            <div className="nt-head">
              <span className="nt-kind">{KIND_LABEL[kind]}</span>
              <span className="nt-head-name" title={name}>
                {name}
              </span>
              {info?.size != null ? <span className="nt-head-meta">{formatBytes(info.size)}</span> : null}
              <HeadButton label="Save a copy" onClick={() => void downloadFile(href, name)}>
                Download
              </HeadButton>
            </div>
            {kind === "audio" ? (
              <audio src={href} controls preload="metadata" className="nt-audio" />
            ) : kind === "video" ? (
              <video src={href} controls preload="metadata" className="nt-video" />
            ) : kind === "pdf" ? (
              <iframe src={`${href}#toolbar=0&navpanes=0`} title={name} className="nt-pdf" />
            ) : kind === "text" ? (
              <TextPreview src={href} />
            ) : kind === "image" ? (
              <img src={href} alt={name} className="nt-attached-image" />
            ) : null}
          </>
        )}
      </div>
    </NodeViewWrapper>
  );
}

/**
 * The block node: an atom carrying the file's address and name. On the way
 * out it becomes `[name](url)` on its own line; on the way in, a paragraph
 * that is only a link to a stored file becomes the block again. A block
 * whose upload has not landed writes nothing.
 */
export const NoteAttachment = Node.create({
  name: "attachment",
  group: "block",
  atom: true,
  draggable: true,

  addAttributes() {
    return {
      href: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute("data-attachment"),
        renderHTML: (attributes: { href: string | null }) => ({ "data-attachment": attributes.href }),
      },
      name: {
        default: "file",
        parseHTML: (element: HTMLElement) => element.getAttribute("data-name") ?? "file",
        renderHTML: (attributes: { name: string }) => ({ "data-name": attributes.name }),
      },
      uploadId: { default: null, rendered: false },
    };
  },

  parseHTML() {
    return [{ tag: "div[data-attachment]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes)];
  },

  addNodeView() {
    return ReactNodeViewRenderer(AttachmentView);
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: MarkdownState, node: { attrs: { href: string | null; name: string } }) {
          if (!node.attrs.href) return;
          const name = node.attrs.name.replace(/[[\]\n]/g, " ").trim() || "file";
          state.write(`[${name}](${node.attrs.href})`);
          state.closeBlock(node);
        },
        parse: {
          updateDOM(element: HTMLElement) {
            for (const anchor of [...element.querySelectorAll<HTMLAnchorElement>("p > a")]) {
              const href = anchor.getAttribute("href") ?? "";
              const paragraph = anchor.parentElement;
              if (!paragraph || (href !== FACTION_POSTER && !isBrandSection(href) && !FILE_HREF.test(href.split(/[?#]/)[0]!))) continue;
              if (paragraph.textContent?.trim() !== anchor.textContent?.trim()) continue;
              const block = element.ownerDocument.createElement("div");
              block.setAttribute("data-attachment", href);
              block.setAttribute("data-name", anchor.textContent?.trim() || "file");
              paragraph.replaceWith(block);
            }
          },
        },
      },
    };
  },
});

// Reserve the last measured space on return, before the five frames load.
const sectionHeights = new Map<string, number>();

// A trusted same-origin specimen fits the note's own scroll area, including when
// the user opens the markup sample, changes the window width or loads a font.
function BrandSection({ href, name }: { href: string; name: string }) {
  const observer = useRef<ResizeObserver | null>(null);
  useEffect(() => () => observer.current?.disconnect(), []);
  return (
    <iframe title={name} src={href.replace(BRAND_ROOT, brandRoot(BUILD_ID))}
      height={sectionHeights.get(href)} className="mc-note-block" contentEditable={false}
      onLoad={({ currentTarget: frame }) => {
        observer.current?.disconnect();
        const body = frame.contentDocument?.body;
        if (!body) return;
        const resize = () => {
          const height = Math.ceil(body.getBoundingClientRect().height);
          if (!height) return;
          sectionHeights.set(href, height + 2);
          frame.style.height = height + 2 + "px";
        };
        observer.current = new ResizeObserver(resize);
        observer.current.observe(body);
        resize();
      }} />
  );
}
