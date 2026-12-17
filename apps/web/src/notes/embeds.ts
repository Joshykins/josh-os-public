// Video links a note can play in place: YouTube, Vimeo, Loom, or a plain
// video file somewhere on the web. In the Markdown they stay what they
// are — a link — so a share link or an AI reading the note still sees
// where the video lives.

export type EmbedProvider = "youtube" | "vimeo" | "loom" | "video";

export interface VideoEmbed {
  provider: EmbedProvider;
  /** What the head row calls it. */
  label: string;
  /** The URL to put in the player frame (or the file, for a plain video). */
  src: string;
  /** A still to show before the player loads, when the provider offers one. */
  poster: string | null;
}

const YOUTUBE_ID = /^[A-Za-z0-9_-]{6,}$/;

function youtubeId(url: URL): string | null {
  const host = url.hostname.replace(/^(www|m|music)\./, "");
  if (host === "youtu.be") return url.pathname.slice(1).split("/")[0] || null;
  if (host !== "youtube.com" && host !== "youtube-nocookie.com") return null;
  const v = url.searchParams.get("v");
  if (v) return v;
  const m = url.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/?]+)/);
  return m ? m[1]! : null;
}

/** What a link would play as; null when it is not a video anyone can stream. */
export function videoEmbed(href: string): VideoEmbed | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.replace(/^www\./, "");

  const yt = youtubeId(url);
  if (yt && YOUTUBE_ID.test(yt)) {
    const start = url.searchParams.get("t") ?? url.searchParams.get("start");
    const seconds = start ? Number.parseInt(start, 10) : 0;
    const q = new URLSearchParams({ rel: "0", modestbranding: "1" });
    if (Number.isFinite(seconds) && seconds > 0) q.set("start", String(seconds));
    return {
      provider: "youtube",
      label: "YouTube",
      src: `https://www.youtube-nocookie.com/embed/${yt}?${q}`,
      poster: `https://i.ytimg.com/vi/${yt}/hqdefault.jpg`,
    };
  }

  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const m = url.pathname.match(/(?:^\/video\/|^\/)(\d+)/);
    if (m) return { provider: "vimeo", label: "Vimeo", src: `https://player.vimeo.com/video/${m[1]}`, poster: null };
  }

  if (host === "loom.com") {
    const m = url.pathname.match(/^\/(?:share|embed)\/([A-Za-z0-9]+)/);
    if (m) return { provider: "loom", label: "Loom", src: `https://www.loom.com/embed/${m[1]}`, poster: null };
  }

  if (/\.(mp4|m4v|webm|ogv|mov)$/i.test(url.pathname)) {
    return { provider: "video", label: "Video", src: href, poster: null };
  }

  return null;
}

/** True for one bare URL and nothing else (what a paste of a link looks like). */
export function isBareUrl(text: string): boolean {
  const t = text.trim();
  return /^https?:\/\/\S+$/.test(t) && !/\s/.test(t);
}
