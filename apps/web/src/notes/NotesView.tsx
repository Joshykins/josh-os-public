// The Notes section: the library down one side, the open page beside it.
// On a phone the library is the first screen, and slides over the page
// when asked for.
import type { Scope } from "@josh-os/core";
import { useEffect, useMemo, useState } from "react";
import { useStore } from "../sync/react";
import { reward } from "../ui/feedback";
import { NotesIcon, PlusIcon } from "../ui/icons";
import { createPage, openNote } from "./actions";
import { lastOpenNote, rememberNote, useLibrary, useMedia } from "./library";
import { byRecent } from "./model";
import { Page } from "./Page";
import { Tree } from "./Tree";
import "./notes.css";

export default function NotesView({ noteId, scope }: { noteId: string | null; scope: Scope }) {
  const studio = scope === "studio";
  const store = useStore();
  const { notes, tree } = useLibrary(scope);
  const phone = useMedia("(max-width: 760px)");
  const [drawer, setDrawer] = useState(false);

  // Resume the last page. A new device starts at the top of a curated
  // project or the most recent general note. Phones start on the list.
  const fallback = useMemo(() => {
    if (noteId !== null || phone) return null;
    const last = lastOpenNote(scope);
    if (last && tree.byId.has(last)) return last;
    return (studio ? tree.children.get("")?.[0] : byRecent(notes)[0])?.id ?? null;
  }, [noteId, phone, tree, notes, studio, scope]);
  const shown = noteId ?? fallback;

  useEffect(() => {
    if (noteId && tree.byId.has(noteId)) rememberNote(noteId, scope);
    setDrawer(false);
    // Only the page changing matters here, not every edit to the library.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteId, scope]);

  const first = (at: Element) => {
    const id = createPage(store, { focusTitle: true, scope });
    reward("decide", at);
    openNote(id, studio);
  };

  let className = "notes";
  if (phone) className += shown ? " phone has-page" : " phone";
  if (drawer) className += " drawer";

  return (
    <div className={className}>
      <aside className="glass notes-side">
        <Tree scope={scope} tree={tree} activeId={shown} onPicked={() => setDrawer(false)} />
      </aside>
      {phone && shown ? <div className="notes-scrim" onClick={() => setDrawer(false)} aria-hidden /> : null}
      <section className="glass notes-page">
        {shown ? (
          <Page studio={studio} key={shown} id={shown} tree={tree} phone={phone} onDrawer={() => setDrawer(true)} />
        ) : (
          <div className="page-gone">
            <span className="soon-icon">
              <NotesIcon size={28} />
            </span>
            <p>Your notes live here.</p>
            <button type="button" className="btn btn-primary" data-reward onClick={(event) => first(event.currentTarget)}>
              <PlusIcon size={18} />
              New page
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
