import { useEffect, useState } from "react";
import { DownloadIcon } from "../../ui/icons";
import type { Media } from "./api";

export const LIMIT = 25 * 1024 * 1024;

export function mediaUrl(value: string): string | null {
  try {
    const url = new URL(value, location.origin);
    if (url.pathname !== "/api/gm/media" || !url.searchParams.get("id") || url.origin !== location.origin || !/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

function Preview({ url, mime, name }: Pick<Media, "url" | "mime" | "name">) {
  if (mime.startsWith("image/")) return <img loading="lazy" src={url} alt={name} />;
  if (mime.startsWith("video/")) return <video src={url} aria-label={name} controls playsInline preload="none" />;
  if (mime.startsWith("audio/")) return <audio src={url} aria-label={name} controls preload="none" />;
  return null;
}

function sizeOf(bytes: number) {
  return bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MiB` : `${Math.ceil(bytes / 1024)} KiB`;
}

export function Attachment({ file }: { file: Media }) {
  const url = mediaUrl(file.url);
  const [failed, setFailed] = useState(false);
  if (!url) return <p className="gm-error">Attachment unavailable</p>;
  if (!failed && /^(image|video)\//.test(file.mime)) {
    return (
      <div className="gm-media gm-visual" onErrorCapture={() => setFailed(true)}>
        <Preview {...file} url={url} />
        <a href={url} download={file.name || "attachment"} aria-label={`Download ${file.name} · ${sizeOf(file.size)}`}>
          <DownloadIcon size={17} />
        </a>
      </div>
    );
  }
  return (
    <div className="gm-media">
      {!failed && <Preview {...file} url={url} />}
      <a href={url} download={file.name || "attachment"}>Download {file.name} · {sizeOf(file.size)}</a>
    </div>
  );
}

export function Review({ file }: { file: File }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return (
    <div className="gm-media">
      {url && <Preview url={url} mime={file.type} name={file.name} />}
      <p>{file.name} · {sizeOf(file.size)}</p>
    </div>
  );
}

export function encode(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]!);
    reader.onerror = () => reject(new Error("Couldn’t read the attachment."));
    reader.readAsDataURL(file);
  });
}
