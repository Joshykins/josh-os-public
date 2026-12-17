import { useState, type ReactNode } from "react";
import { singleEmoji } from "@josh-os/core";
import { LinkIcon } from "../ui/icons";
import { mediaUrl } from "./gm/Media";

export interface LinkPreview {
  url: string;
  title?: string;
  description?: string;
  image?: string;
  video?: boolean;
}

const segments = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

/** Size whole glyphs together, including flags, skin tones and joined families. */
export function emojiCount(text: string): number {
  if (!text || text.length > 256 || !/\p{Emoji}/u.test(text)) return 0;
  if (!segments) return singleEmoji(text.trim()) ? 1 : 0;
  let count = 0;
  for (const { segment } of segments.segment(text)) {
    if (!segment.trim()) continue;
    if (!singleEmoji(segment) || ++count > 6) return 0;
  }
  return count;
}

function webUrl(raw: string) {
  try {
    const url = new URL(raw);
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password) return url;
  } catch { /* Keep malformed links as plain text. */ }
}

function Card({ url, preview }: { url: URL; preview?: LinkPreview }) {
  const [broken, setBroken] = useState<string>();
  const host = url.hostname.replace(/^www\./, "");
  const image = preview?.image && mediaUrl(preview.image);
  const author = /^(?:x|twitter)\.com$/.test(host) && url.pathname.match(/^\/([\w]+)\/status\/\d+/)?.[1];
  const title = preview?.title || (author ? `Post by @${author}` : host);
  const description = preview?.description || (!author && !preview?.title && url.pathname !== "/" ? url.pathname : "");
  return (
    <div className="ib-card">
      {image && image !== broken && <a className="ib-card-cover" href={url.href} target="_blank" rel="noopener noreferrer" aria-label={`Open ${title} on ${host}`}>
        <img src={image} loading="lazy" alt="" onError={() => setBroken(image)} />
        {preview?.video && <span className="ib-card-play" aria-hidden><svg width="19" height="19" viewBox="0 0 20 20" fill="currentColor"><path d="M4 2 18 10 4 18Z" /></svg></span>}
      </a>}
      <span className="ib-card-copy">
        <strong>{title}</strong>
        {description && <span>{description}</span>}
        <a href={url.href} target="_blank" rel="noopener noreferrer"><LinkIcon size={14} />{host}</a>
      </span>
    </div>
  );
}

export function MessageText({ text, preview }: { text: string; preview?: LinkPreview }) {
  if (!/https?:\/\//i.test(text)) return <>{text}</>;
  const target = preview && webUrl(preview.url);
  const parts: ReactNode[] = [];
  let start = 0;
  let card: ReactNode;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"“”]+/gi)) {
    const raw = match[0].replace(/[.,!?:;’]+$/, "").replace(/\)$/, end => match[0].includes("(") ? end : "");
    const url = webUrl(raw);
    if (!url) continue;
    // Always navigate to the message itself. Metadata cannot supply the destination.
    // Google may strip the query string from a shared URL in its preview.
    const info = target && target.origin === url.origin && target.pathname === url.pathname &&
      (!target.search || target.search === url.search) ? preview : undefined;
    if (text.trim() === raw) return <Card url={url} preview={info} />;
    const index = match.index!;
    parts.push(text.slice(start, index), <a className="ib-text-link" key={index} href={url.href}
      target="_blank" rel="noopener noreferrer">{raw}</a>);
    if (info && !card) card = <Card url={url} preview={info} />;
    start = index + raw.length;
  }
  return <>{parts}{text.slice(start)}{card}</>;
}
