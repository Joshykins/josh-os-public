import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ThreadMessage } from "@josh-os/core";
import { MessageText } from "./MessageText";
import { pictureUrl } from "./pictures";
import "./messageMedia.css";

function Picture({ src, alt, failed }: { src: string; alt: string; failed?: () => void }) {
  const viewer = useRef<HTMLDialogElement>(null);
  return <>
    <button type="button" className="ib-media-open" aria-label={`Enlarge ${alt}`} onClick={() => viewer.current?.showModal()}>
      <img className="ib-picture" src={src} alt={alt} onError={failed} />
    </button>
    <dialog ref={viewer} className="ib-media-viewer" aria-label={alt} onClick={() => viewer.current?.close()}>
      <button type="button" aria-label="Close picture">×</button>
      <img src={src} alt={alt} />
    </dialog>
  </>;
}

function Attachment({ id, offset, label }: { id: string; offset: number; label: string }) {
  const holder = useRef<HTMLSpanElement>(null);
  const [attempt, retry] = useState(0);
  const [src, setSrc] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let url = "";
    async function load() {
      setError("");
      try {
        const result = await fetch("/api/phone/media", { method: "POST", signal: controller.signal,
          headers: { "content-type": "application/json" }, body: JSON.stringify({ id, offset }) });
        if (!result.ok) {
          if (!controller.signal.aborted) setError(result.status === 404 ? "unavailable" : "couldn’t load");
          return;
        }
        const blob = await result.blob();
        if (controller.signal.aborted) return;
        if (!blob.size) throw new Error();
        url = URL.createObjectURL(blob);
        setSrc(url);
      } catch {
        if (!controller.signal.aborted) setError("couldn’t load");
      }
    }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void load();
    }, { rootMargin: "240px" });
    observer.observe(holder.current!);
    return () => {
      observer.disconnect();
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, offset, attempt]);

  const failed = () => setError("can’t display this format");
  return <span ref={holder} className={`ib-media ${label.toLowerCase()}`}>
    {error ? <span className="ib-media-status">{label} {error}
      <button type="button" className="ib-quiet" onClick={() => { setSrc(""); setError(""); retry(n => n + 1); }}>Retry</button>
    </span> : !src ? <span className="ib-media-status" role="status">Loading {label === "GIF" ? label : label.toLowerCase()}…</span>
      : label === "Video" ? <video controls playsInline src={src} onError={failed} />
      : label === "Audio" ? <audio controls src={src} onError={failed} />
      : <Picture src={src} alt={label} failed={failed} />}
  </span>;
}

/** Replace whole MMS marker lines only, keeping the exact caption and original part offsets. */
export function MessageBody({ line }: { line: ThreadMessage }) {
  if (line.image) return <><Picture src={pictureUrl(line.image)} alt="Attached picture" /><MessageText text={line.text} /></>;
  if (!line.mms) return <MessageText text={line.text} />;
  const body: ReactNode[] = [];
  let cursor = 0;
  for (const match of line.text.matchAll(/^\[(Picture|GIF|Video|Audio)\]$/gm)) {
    const offset = match.index!;
    if (line.mediaOffsets && !line.mediaOffsets.includes(offset)) continue;
    if (offset > cursor) body.push(<MessageText key={`text:${cursor}`} text={line.text.slice(cursor, offset - 1)} />);
    body.push(<Attachment key={offset} id={line.inboxId} offset={offset} label={match[1]!} />);
    cursor = offset + match[0].length + 1;
  }
  return <>{body}<MessageText text={line.text.slice(cursor)} /></>;
}
