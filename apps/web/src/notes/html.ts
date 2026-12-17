// A complete HTML note can open without parsing or highlighting a possibly
// very large document in the editor. Stop at the FIRST closing fence so we
// never consume neighbouring Markdown, even when it ends in another fence.
export function htmlPage(markdown: string): string | null {
  const text = markdown.trimEnd().replace(/^(?:[ \t]*\r?\n)+/, "");
  const start = /^(`{3,}|~{3,})[ \t]*html[ \t]*\r?\n/i.exec(text);
  if (!start) return null;
  const fence = start[1]!;
  const rest = text.slice(start[0].length);
  const end = new RegExp("^ {0,3}" + fence[0] + "{" + fence.length + ",}[ \\t]*\\r?$", "m").exec(rest);
  if (!end || end.index + end[0].length !== rest.length) return null;
  const code = rest.slice(0, end.index).replace(/\r?\n$/, "");
  return code.trim() ? code : null;
}

export function htmlFile(name: string): boolean {
  return /\.html?$/i.test(name);
}

// Only the stored-file route can supply an attachment. Never turn an arbitrary
// Markdown link into a request for a web page.
export function htmlAttachment(markdown: string): string | null {
  const match = /^\[[^\]\n]*\]\((\/file\/[\w-]+\/[^\s/?#]+\.html?)\)$/i.exec(markdown.trim());
  return match?.[1] ?? null;
}
