// Text fields that grow to fit their words.
//
// A field can only be measured by shrinking it and asking the browser how
// tall its words are, and every such question makes the browser lay the
// page out again. An opened task shows a field per step, so the fields are
// measured together: all shrink, the page is laid out once, all are read,
// all are set. One layout for the lot instead of one (or two) per field.

/** Fields waiting to be sized. */
const waiting = new Set<HTMLTextAreaElement>();
let queued = false;

/** How wide each field was when it was last sized: the same width wraps the same way. */
const sized = new WeakMap<HTMLTextAreaElement, number>();

/** Sizes `field` to its words before the screen is next drawn, together with any others waiting. */
export function fitSoon(field: HTMLTextAreaElement): void {
  waiting.add(field);
  if (queued) return;
  queued = true;
  queueMicrotask(fitWaiting);
}

/** Sizes every waiting field now. */
export function fitWaiting(): void {
  queued = false;
  if (waiting.size === 0) return;
  const fields = [...waiting].filter((field) => field.isConnected);
  waiting.clear();
  if (fields.length === 0) return;

  // While a field is shrunk a margin holds its place, so the page keeps its
  // height: a page that got shorter could lose its scrollbar, get wider,
  // and wrap the words differently from how they will finally sit.
  const held = fields.map((field) => (field.style.height ? parseFloat(field.style.height) : field.offsetHeight));
  fields.forEach((field, at) => {
    field.style.height = "0px";
    field.style.marginBottom = `${held[at]}px`;
  });
  const heights = fields.map((field) => field.scrollHeight);
  const widths = fields.map((field) => field.clientWidth);
  fields.forEach((field, at) => {
    field.style.height = `${heights[at]}px`;
    field.style.marginBottom = "";
    sized.set(field, widths[at]!);
  });
}

/** The fields inside each watched box. */
const watched = new Map<Element, Set<HTMLTextAreaElement>>();
let watcher: ResizeObserver | null = null;

function onResize(entries: ResizeObserverEntry[]): void {
  for (const entry of entries) {
    for (const field of watched.get(entry.target) ?? []) {
      // Nothing to do when the field is as wide as when it was sized (as it
      // is the first time a box reports, just after its field was sized).
      if (sized.get(field) !== field.clientWidth) waiting.add(field);
    }
  }
  fitWaiting();
}

/**
 * Keeps `field` sized as the box around it changes width: a narrower
 * screen wraps the words differently. Returns how to stop.
 */
export function watchWidth(field: HTMLTextAreaElement): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  watcher ??= new ResizeObserver(onResize);
  const box = field.parentElement ?? field;
  const inside = watched.get(box);
  if (inside) inside.add(field);
  else {
    watched.set(box, new Set([field]));
    watcher.observe(box);
  }
  return () => {
    waiting.delete(field);
    const fields = watched.get(box);
    if (!fields) return;
    fields.delete(field);
    if (fields.size > 0) return;
    watched.delete(box);
    watcher?.unobserve(box);
  };
}
