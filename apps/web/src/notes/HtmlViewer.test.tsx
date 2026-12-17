// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { htmlAttachment, htmlPage } from "./html";
import { HtmlFrame, htmlDocument } from "./HtmlViewer";

describe("HTML pages", () => {
  it("opens a lone fence without changing whitespace or nested examples", () => {
    const sample = '  <pre>\n```\n</pre>  ';
    expect(htmlPage("\n````HTML\n" + sample + "\n````\n")).toBe(sample);
    expect(htmlPage("~~~html\r\n<p>Hi</p>\r\n~~~")).toBe("<p>Hi</p>");
  });

  it.each([
    "```html\n\n```",
    "```html\nHi",
    "```js\nHi\n```",
    "Intro\n\n```html\nHi\n```",
    "```html\nHi\n```\n\nAfter",
    "```html\nOne\n```\n\n```html\nTwo\n```",
  ])("keeps empty, incomplete and mixed notes in the editor (%s)", markdown => {
    expect(htmlPage(markdown)).toBeNull();
  });

  it("only promotes a single local HTML attachment", () => {
    expect(htmlAttachment("[Page](/file/abc-a/brand%20guide.HTM)\n")).toBe("/file/abc-a/brand%20guide.HTM");
    expect(htmlAttachment("[Page](https://example.com/page.html)")).toBeNull();
    expect(htmlAttachment("[Page](/file/abc/page.html)\n\nAfter")).toBeNull();
    expect(htmlAttachment("![Image](/file/abc/page.html)")).toBeNull();
  });

  it("preserves the authored root, head and body of a complete document", () => {
    const source = '<!doctype html><html lang="es"><head><title>Guide</title></head><body class="page">Hi</body></html>';
    expect(htmlDocument(source)).toMatch(/^<!doctype html><html lang="es">/);
    expect(htmlDocument(source)).toContain(source);
    expect(htmlDocument(source)).not.toContain("--ld-ink");
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("data-theme");
});

it("accepts measurements only from its own frame and isolates uploaded files", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  document.documentElement.dataset.theme = "light";
  try {
    act(() => root.render(<HtmlFrame title="Widget" code="<p>Hi</p>" />));
    const frame = host.querySelector("iframe")!;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.srcdoc).toContain('data-theme="light"');
    expect(frame.srcdoc).toContain("--ld-ink");
    const resize = (source: Window, height: number) => act(() => {
      window.dispatchEvent(new MessageEvent("message", { source, data: { type: "nt-html-size", height } }));
    });
    resize(frame.contentWindow!, 2620.4);
    expect(frame.style.height).toBe("2621px");
    resize(window, 60);
    resize(frame.contentWindow!, Infinity);
    expect(frame.style.height).toBe("2621px");

    act(() => root.render(<HtmlFrame title="Attachment" code="<p>File</p>" file fill />));
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.srcdoc).toContain("default-src 'none'");
    expect(frame.srcdoc).not.toContain("nt-html-size");
    expect(frame.style.height).toBe("100%");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
