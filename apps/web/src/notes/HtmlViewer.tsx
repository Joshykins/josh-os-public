import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import geist from "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?inline";
import { ExpandIcon } from "../ui/icons";

// An opaque-origin frame cannot use the app's font stylesheet. Include Geist
// and the current palette for fragments, including the old widget variables.
function fragmentDefaults() {
  const root = document.documentElement;
  const theme = root.dataset.theme === "light" ? "light" : "dark";
  const css = getComputedStyle(root);
  const rgb = css.getPropertyValue("--accent").trim().match(/^#([a-f0-9]{6})$/i)?.[1];
  const glow = rgb ? rgb.match(/../g)!.map(pair => parseInt(pair, 16)).join(" ") : "97 215 255";
  const vars = ["ground", "ink", "ink-2", "ink-3", "edge", "surface", "field", "accent", "signal", "good", "warn", "danger"]
    .map(key => `--${key}:${css.getPropertyValue("--" + key)};`).join("");
  return `<!doctype html><html data-theme="${theme}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
@font-face{font-family:Geist;src:url("${geist}") format("woff2");font-weight:100 900;font-display:swap}
:root{color-scheme:${theme};${vars}
--ld-plate:var(--surface);--ld-surface:var(--field);--ld-well:var(--ground);--ld-ink:var(--ink);--ld-muted:var(--ink-3);
--ld-line:var(--edge);--ld-line-strong:color-mix(in srgb,var(--ink) 22%,transparent);--ld-glow:var(--accent);--ld-glow-ink:var(--accent);
--ld-seal-ink:#08090a;--ld-glow-rgb:${glow};--ld-gold:#e6c15a;--ld-silver:#c9d2e3;--ld-iron:#f08a7b;
--ld-mercury:#9fd3e6;--ld-copper:#e39a6b;--ld-tin:#a9b4c9;--ld-lead:#7f8aa3;
--ld-font-ui:Geist,system-ui,sans-serif;--ld-font-display:var(--ld-font-ui);--ld-font-annot:Georgia,serif}
:where(body){display:flow-root;margin:0;color:var(--ink);font:400 16px/1.5 var(--ld-font-ui);letter-spacing:-.012em}
:where(a){color:var(--accent)}:where(img,video){max-width:100%}:where(button,input,select,textarea){font:inherit}
:where(:focus-visible){outline:2px solid var(--accent);outline-offset:3px}
</style></head><body>`;
}

// Never nest an authored document inside a second body. Its doctype, head,
// root attributes, body layout and scripts belong to the document itself.
const documentStart = /^(?:\s|<!--[\s\S]*?-->)*<(?:!doctype\s+html|html|head|body)\b/i;

export function htmlDocument(code: string, file = false): string {
  const full = documentStart.test(code);
  const content = full ? code : fragmentDefaults() + code + "</body></html>";
  if (file) {
    // Uploaded files are data. Keep the server's no-script policy and only
    // allow embedded assets, even when the user opens a file preview.
    return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; base-uri 'none'">` + content;
  }
  return content + `<script>(() => {
    const report = () => parent.postMessage({
      type: "nt-html-size", height: Math.ceil(document.body.getBoundingClientRect().height)
    }, "*");
    new ResizeObserver(report).observe(document.body);
    addEventListener("load", report);
    addEventListener("keydown", event => {
      if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector("dialog:modal")) {
        parent.postMessage({type: "nt-html-escape"}, "*");
      }
    });
  })()</script>`;
}

export function HtmlFrame({ code, title, file = false, fill = false, onEscape }: {
  code: string; title: string; file?: boolean; fill?: boolean; onEscape?: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState<number>();
  const [theme, setTheme] = useState(document.documentElement.dataset.theme);
  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => setTheme(root.dataset.theme));
    observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);
  const srcDoc = useMemo(() => htmlDocument(code, file), [code, file, theme]);
  useLayoutEffect(() => {
    if (file) return;
    const receive = (event: MessageEvent) => {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      const data = event.data;
      if (data?.type === "nt-html-escape") onEscape?.();
      if (!fill && data?.type === "nt-html-size" && Number.isFinite(data.height) && data.height > 0) {
        setHeight(Math.max(32, Math.min(16000, Math.ceil(data.height))));
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [file, fill, onEscape]);
  return (
    <iframe
      ref={frame}
      title={title}
      sandbox={file ? "" : "allow-scripts"}
      referrerPolicy="no-referrer"
      className="nt-html"
      srcDoc={srcDoc}
      style={{ height: fill ? "100%" : height, background: documentStart.test(code) ? "white" : undefined }}
    />
  );
}

// Keep the whole document, including any embedded fonts or image data.
export function HtmlAttachment({ src, title, inline }: {
  src: string; title: string; inline?: (code: string) => ReactNode;
}) {
  const [code, setCode] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch(src, { signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error(String(response.status));
        return response.text();
      })
      .then(setCode)
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [src]);
  if (failed) return <div className="nt-frame-pad nt-muted" role="status">Couldn’t read {title}. <a href={src} download>Download file</a></div>;
  if (code === null) return <div className="nt-frame-pad nt-muted" role="status">Opening {title}…</div>;
  return inline ? inline(code) : <HtmlFrame code={code} title={title} file fill />;
}

// Keep the very same browsing context when expanding an inline demo. A second
// iframe would restart scripts, reset form fields and lose scroll position.
export function InlineHtml({ code, title, file = false, children }: {
  code: string; title: string; file?: boolean; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const toggleView = () => {
    const el = dialog.current!;
    el.close();
    if (expanded) el.show();
    else el.showModal();
    toggle.current?.focus({ preventScroll: true });
    setExpanded(!expanded);
  };
  return (
    <dialog open ref={dialog} className="nt-html-view" aria-label={title} contentEditable={false}
      onCancel={event => { event.preventDefault(); toggleView(); }}>
      <div className="nt-head">
        {children}
        <button ref={toggle} type="button" className="page-bar-btn" aria-label={expanded ? "Exit full screen" : "Expand HTML"}
          title={expanded ? "Exit full screen" : "Expand HTML"} onClick={toggleView}>
          {expanded ? "Close" : <ExpandIcon size={17} />}
        </button>
      </div>
      <HtmlFrame code={code} title={title} file={file} fill={expanded} onEscape={expanded ? toggleView : undefined} />
    </dialog>
  );
}
