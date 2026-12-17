// A video from elsewhere on the web — YouTube, Vimeo, Loom, or a plain video
// file — played in place. In the Markdown it is one line, a link; on the
// page it is a player. A YouTube link shows its still with a play button
// first and loads the player on the click, so a note full of videos opens
// light.
import { useState } from "react";
import { mergeAttributes, Node } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { videoEmbed, type VideoEmbed } from "../../embeds";
import type { MarkdownState } from "./shared";

function Player({ embed, autoplay }: { embed: VideoEmbed; autoplay: boolean }) {
  if (embed.provider === "video") return <video src={embed.src} controls autoPlay={autoplay} preload="metadata" />;
  const src = autoplay ? `${embed.src}${embed.src.includes("?") ? "&" : "?"}autoplay=1` : embed.src;
  return (
    <iframe
      src={src}
      title={embed.label}
      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
      allowFullScreen
      referrerPolicy="strict-origin-when-cross-origin"
    />
  );
}

/** Asks for a link when the block was placed empty. */
function LinkPrompt({ onSubmit, onCancel }: { onSubmit: (url: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState("");
  const [bad, setBad] = useState(false);
  const submit = () => {
    if (videoEmbed(value.trim())) onSubmit(value.trim());
    else setBad(true);
  };
  return (
    <div className="nt-frame-pad nt-prompt">
      <input
        autoFocus
        type="url"
        value={value}
        placeholder="Paste a YouTube, Vimeo or Loom link"
        aria-label="Video link"
        onChange={(event) => {
          setValue(event.target.value);
          setBad(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            submit();
          } else if (event.key === "Escape") onCancel();
        }}
        onBlur={() => {
          if (value.trim() === "") onCancel();
        }}
      />
      {bad ? <span className="nt-error">That link isn't a video this page can play.</span> : null}
    </div>
  );
}

function EmbedView({ node, updateAttributes, deleteNode, selected }: NodeViewProps) {
  const url = node.attrs.url as string | null;
  const title = (node.attrs.title as string | null) ?? "";
  const embed = url ? videoEmbed(url) : null;
  const [playing, setPlaying] = useState(false);

  return (
    <NodeViewWrapper className="nt-block" data-embed={url ?? ""}>
      <div contentEditable={false} className={selected ? "nt-frame selected" : "nt-frame"}>
        {url === null ? (
          <LinkPrompt onSubmit={(next) => updateAttributes({ url: next })} onCancel={deleteNode} />
        ) : !embed ? (
          <div className="nt-frame-pad nt-muted">{url} isn't a video this page can play.</div>
        ) : (
          <>
            <div className="nt-head">
              <span className="nt-kind">{embed.label}</span>
              <input
                type="text"
                value={title}
                placeholder="Add a title"
                aria-label="Title"
                onChange={(event) => updateAttributes({ title: event.target.value })}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur();
                }}
                className="nt-head-input"
              />
              <a href={url} target="_blank" rel="noreferrer" className="nt-head-btn">
                Open
              </a>
            </div>
            <div className="nt-player">
              {playing || embed.provider !== "youtube" ? (
                <Player embed={embed} autoplay={playing} />
              ) : (
                <button type="button" onClick={() => setPlaying(true)} aria-label="Play" className="nt-facade">
                  {embed.poster ? <img src={embed.poster} alt="" /> : null}
                  <span aria-hidden>▶</span>
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </NodeViewWrapper>
  );
}

/**
 * The block node: an atom carrying the video's link and a title. On the way
 * out it becomes `[title](url)` on its own line; on the way in, a paragraph
 * that is only a link to a playable video becomes the block again. A block
 * still waiting for its link writes nothing.
 */
export const NoteEmbed = Node.create({
  name: "embed",
  group: "block",
  atom: true,
  draggable: true,

  addAttributes() {
    return {
      url: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute("data-embed"),
        renderHTML: (attributes: { url: string | null }) => ({ "data-embed": attributes.url }),
      },
      title: {
        default: "",
        parseHTML: (element: HTMLElement) => element.getAttribute("data-title") ?? "",
        renderHTML: (attributes: { title: string }) => ({ "data-title": attributes.title }),
      },
    };
  },

  parseHTML() {
    return [{ tag: "div[data-embed]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes)];
  },

  addNodeView() {
    return ReactNodeViewRenderer(EmbedView);
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: MarkdownState, node: { attrs: { url: string | null; title: string } }) {
          if (!node.attrs.url) return;
          const label = node.attrs.title.replace(/[[\]\n]/g, " ").trim() || videoEmbed(node.attrs.url)?.label || "video";
          state.write(`[${label}](${node.attrs.url})`);
          state.closeBlock(node);
        },
        parse: {
          updateDOM(element: HTMLElement) {
            for (const anchor of [...element.querySelectorAll<HTMLAnchorElement>("p > a")]) {
              const href = anchor.getAttribute("href") ?? "";
              const paragraph = anchor.parentElement;
              const embed = videoEmbed(href);
              if (!embed || !paragraph || paragraph.textContent?.trim() !== anchor.textContent?.trim()) continue;
              const text = anchor.textContent?.trim() ?? "";
              const block = element.ownerDocument.createElement("div");
              block.setAttribute("data-embed", href);
              // The provider's own name was the default label, not a title.
              block.setAttribute("data-title", text === embed.label || text === "video" ? "" : text);
              paragraph.replaceWith(block);
            }
          },
        },
      },
    };
  },
});
