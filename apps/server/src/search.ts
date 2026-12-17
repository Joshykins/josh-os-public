import type { LibraryView } from "./library";

export interface SearchResult {
  id: string;
  title: string;
  snippet: string;
}

export const SEARCH_LIMIT = 30;
const SNIPPET_CHARS = 160;

interface Indexed {
  id: string;
  title: string;
  titleLower: string;
  body: string;
  bodyLower: string;
  editedAt: number;
}

// Lowercasing every note on every keystroke would be the slow part, so it
// is done once per version of the library and kept until something changes.
const indexes = new WeakMap<LibraryView, Indexed[]>();

function indexOf(view: LibraryView): Indexed[] {
  let index = indexes.get(view);
  if (!index) {
    index = view.notes.map((note) => {
      const body = view.bodyOf(note.id);
      return {
        id: note.id,
        title: note.title,
        titleLower: note.title.toLowerCase(),
        body,
        bodyLower: body.toLowerCase(),
        editedAt: note.editedAt,
      };
    });
    indexes.set(view, index);
  }
  return index;
}

/** A stretch of the text around `at`, on one line, with … where it was cut. */
export function snippetAround(body: string, at: number, length: number): string {
  const start = at < 0 ? 0 : Math.max(0, at - Math.floor(SNIPPET_CHARS / 2) + Math.floor(length / 2));
  const raw = body
    .slice(start, start + SNIPPET_CHARS)
    .replace(/\s+/g, " ")
    .trim();
  return `${start > 0 ? "…" : ""}${raw}${start + SNIPPET_CHARS < body.length ? "…" : ""}`;
}

/**
 * Finds notes by what you type. A title that is the query, starts with
 * it, or contains it ranks above a note that only mentions it in its
 * text; several words that all appear somewhere still count. Ties go to
 * the most recently edited. Case never matters.
 */
export function searchNotes(view: LibraryView, query: string, limit: number = SEARCH_LIMIT): SearchResult[] {
  const q = query.trim().toLowerCase();
  if (q === "") return [];
  const words = q.split(/\s+/);
  const scored: { score: number; note: Indexed; at: number; length: number }[] = [];

  for (const note of indexOf(view)) {
    const inTitle = note.titleLower.indexOf(q);
    const inBody = note.bodyLower.indexOf(q);
    let score = 0;
    if (note.titleLower === q) score = 100;
    else if (inTitle === 0) score = 80;
    else if (inTitle > 0) score = /[\s\-_/([]/.test(note.titleLower[inTitle - 1]!) ? 60 : 50;
    if (inBody >= 0) score += 20;

    let at = inBody;
    let length = q.length;
    if (score === 0 && words.length > 1) {
      // Not the phrase, but every word is in there somewhere.
      if (words.every((word) => note.titleLower.includes(word) || note.bodyLower.includes(word))) {
        score = 10;
        at = Math.min(...words.map((word) => note.bodyLower.indexOf(word)).filter((i) => i >= 0), Infinity);
        if (!Number.isFinite(at)) at = -1;
        length = words[0]!.length;
      }
    }
    if (score > 0) scored.push({ score, note, at, length });
  }

  scored.sort((a, b) => b.score - a.score || b.note.editedAt - a.note.editedAt);
  return scored.slice(0, limit).map(({ note, at, length }) => ({
    id: note.id,
    title: note.title,
    snippet: snippetAround(note.body, at, length),
  }));
}
