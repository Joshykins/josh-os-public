import type { IncomingMessage, ServerResponse } from "node:http";
import { collectReachableNotes, renderFlatMarkdown, renderNoteMarkdown } from "@josh-os/core";
import type { LibraryView } from "./library";

// Shareable notes. /note/<id>.md serves one note's raw Markdown, so a link
// can be handed to a person or pasted into an AI chat. /note/<id>/flat.md
// serves the note plus every note reachable from it — page links and
// children — as one document, so a model with web access needs a single
// call. No sign-in on either: the id is the only secret, like an unlisted
// URL. The flat route does expose children whose ids appear in no body;
// that is the point — children are exactly what should travel with their
// parent.
const NOTE_ROUTE = /^\/note\/([A-Za-z0-9_-]+?)(?:\.md)?$/;
const FLAT_ROUTE = /^\/note\/([A-Za-z0-9_-]+)\/flat\.md$/;

/** Returns true if the request was a /note route (and has been handled). */
export function handleNoteRoutes(req: IncomingMessage, res: ServerResponse, library: () => LibraryView): boolean {
  // Match the pathname, not the raw url, so query strings never 404 a share link.
  const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
  const flatMatch = FLAT_ROUTE.exec(pathname);
  const noteMatch = flatMatch ? null : NOTE_ROUTE.exec(pathname);
  if (!flatMatch && !noteMatch) return false;

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { allow: "GET, HEAD" }).end();
    return true;
  }

  const view = library();
  const markdown = (body: string) => {
    res.writeHead(200, { "content-type": "text/markdown; charset=utf-8", "cache-control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : `${body}\n`);
  };
  const missing = () => res.writeHead(404, { "content-type": "text/plain" }).end("note not found");

  if (flatMatch) {
    const { notes, truncated } = collectReachableNotes(flatMatch[1]!, view.notes, view.bodyOf);
    if (notes.length === 0) missing();
    else markdown(renderFlatMarkdown(notes.map((n) => ({ title: n.title, body: view.bodyOf(n.id) })), truncated));
    return true;
  }

  const note = view.notes.find((n) => n.id === noteMatch![1]);
  if (!note) missing();
  else markdown(renderNoteMarkdown({ title: note.title, body: view.bodyOf(note.id) }));
  return true;
}
