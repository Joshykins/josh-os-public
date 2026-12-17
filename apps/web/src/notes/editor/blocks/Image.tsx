// A picture in a note. In the Markdown it is `![caption](url)` like anywhere
// else; on the page it sits centred with its caption under it and opens
// full-size on a click. While it uploads, a placeholder shows it filling.
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import Image from "@tiptap/extension-image";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { fallbackSrc, localSrc, retryUpload, useUploads } from "../../files";
import { settleUpload } from "../insertFiles";
import { UploadFace, type MarkdownState } from "./shared";

function Lightbox({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return createPortal(
    <div role="dialog" aria-label={alt || "Picture"} onClick={onClose} className="nt-lightbox">
      <img src={src} alt={alt} />
      {alt ? <span>{alt}</span> : null}
    </div>,
    document.body,
  );
}

function ImageView({ node, editor, updateAttributes, deleteNode, selected }: NodeViewProps) {
  const original = node.attrs.src as string | null;
  const alt = (node.attrs.alt as string | null) ?? "";
  const uploadId = node.attrs.uploadId as string | null;
  const upload = useUploads().get(uploadId ?? "") ?? null;
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  // A file written on another server address is tried here first, then there.
  const [src, setSrc] = useState(original ? localSrc(original) : null);
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    setSrc(original ? localSrc(original) : null);
    setBroken(false);
  }, [original]);

  return (
    <NodeViewWrapper className="nt-block" data-image={original ?? ""}>
      <figure contentEditable={false} className={selected ? "nt-figure selected" : "nt-figure"}>
        {src === null ? (
          <div className="nt-frame nt-frame-pad">
            <UploadFace
              kindLabel="Picture"
              name={upload?.file.name ?? "picture"}
              upload={upload}
              onRetry={() => uploadId && retryUpload(uploadId, (result) => settleUpload(editor, uploadId, result))}
              onRemove={deleteNode}
            />
          </div>
        ) : broken ? (
          <div className="nt-frame nt-frame-pad nt-muted">This picture couldn't be loaded.</div>
        ) : (
          <img
            src={src}
            alt={alt}
            draggable={false}
            onLoad={() => setLoaded(true)}
            onError={() => {
              const other = original ? fallbackSrc(original) : null;
              if (other && src !== other) setSrc(other);
              else setBroken(true);
            }}
            onClick={() => setOpen(true)}
            className={loaded ? "nt-image loaded" : "nt-image"}
          />
        )}
        {src !== null && !broken ? (
          <input
            type="text"
            value={alt}
            placeholder="Add a caption"
            aria-label="Caption"
            onChange={(event) => updateAttributes({ alt: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur();
            }}
            className="nt-caption"
          />
        ) : null}
      </figure>
      {open && src ? <Lightbox src={src} alt={alt} onClose={() => setOpen(false)} /> : null}
    </NodeViewWrapper>
  );
}

/**
 * The image node, block-level and draggable, with one attribute of its own:
 * the upload it is waiting on, never written to HTML or Markdown. A picture
 * still uploading writes nothing.
 */
export const NoteImage = Image.extend({
  draggable: true,

  addAttributes() {
    return {
      ...this.parent?.(),
      uploadId: { default: null, rendered: false },
    };
  },

  addNodeView() {
    return ReactNodeViewRenderer(ImageView);
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: MarkdownState, node: { attrs: { src: string | null; alt: string | null; title: string | null } }) {
          const src = node.attrs.src;
          if (!src) return;
          const alt = (node.attrs.alt ?? "").replace(/[[\]\n]/g, " ").trim();
          const title = (node.attrs.title ?? "").replace(/["\n]/g, " ").trim();
          state.write(`![${alt}](${src}${title ? ` "${title}"` : ""})`);
          state.closeBlock(node);
        },
        parse: {
          // handled by markdown-it
        },
      },
    };
  },
});
