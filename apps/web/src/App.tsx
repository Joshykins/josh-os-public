import { lazy, Suspense, useEffect, useMemo, useLayoutEffect, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { MessagesCompanion } from "./inbox/MessagesCompanion";
import { InboxBadge, InboxView } from "./inbox/InboxView";
import { readInboxRoute } from "./inbox/model";
import { QuickFind, ToastView } from "./notes/QuickFind";
import { WorkspaceSwitch } from "./ui/WorkspaceSwitch";
import { brandRoot, noteWorkspaces, workspaceIds, type Scope } from "@josh-os/core";
import { notePath } from "./notes/actions";
import { Wordmark, ThemeSwitch } from "./ui/Brand";
import "@fontsource/barlow-semi-condensed/latin-600.css";
import "./views/studio.css";
import { TasksView } from "./tasks/TasksView";
import { Connection } from "./sync/connection";
import { ConnectionProvider, useStore, useCollection } from "./sync/react";
import { Crash } from "./ui/Crash";
import { installFeedback } from "./ui/feedback";
import { HomeIcon, InboxIcon, NotesIcon, TasksIcon, VaultIcon } from "./ui/icons";
import { SyncPill } from "./ui/SyncPill";
import { BUILD_ID, followBuild } from "./update";
import { Home } from "./views/Home";
import { Login } from "./views/Login";

type View = "home" | "inbox" | "notes" | "tasks" | "vault";
const VIEWS: { id: View; label: string; icon: ReactNode }[] = [
  { id: "home", label: "Home", icon: <HomeIcon /> },
  { id: "inbox", label: "Inbox", icon: <InboxIcon /> },
  { id: "notes", label: "Notes", icon: <NotesIcon /> },
  { id: "tasks", label: "Tasks", icon: <TasksIcon /> },
  { id: "vault", label: "Vault", icon: <VaultIcon /> },
];

/** The notes section arrives on its own, so Home opens without waiting for the editor. */
const loadNotes = () => import("./notes/NotesView");
const NotesView = lazy(loadNotes);
const Vault = lazy(() => import("./vault/Vault"));

/** A piece of an address as it was meant, even when it was mangled on the way. */
function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/**
 * `#/notes/<id>` is a page, `#/tasks/<id>` a task opened in place and
 * `#/inbox/<id>` an inbox item opened in place; `#/inbox/texts` and
 * `#/inbox/texts/<number>` are the texts; `#/<section>` is a section.
 */
function readRoute(hash: string) {
  const [name = "", ...rest] = hash.replace(/^#\/?/, "").split("/");
  // Preserve existing project, marketing and brand bookmarks under Notes.
  const studio = name === "studio";
  const view = studio ? "notes" : VIEWS.find(item => item.id === name)?.id ?? "home";
  const parts = rest.map(decoded);
  const id = parts[0] !== undefined && parts[0] !== "" ? parts[0] : null;
  return {
    view,
    studio,
    marketing: studio && id === "marketing",
    brand: studio && id === "brand",
    noteId: studio ? (id === "notes" ? parts[1] || null : null) : view === "notes" ? id : null,
    taskId: view === "tasks" ? id : null,
    inbox: readInboxRoute(view === "inbox" ? parts : []),
  };
}

const readHash = (): string => location.hash;

function subscribeHash(listener: () => void): () => void {
  addEventListener("hashchange", listener);
  return () => removeEventListener("hashchange", listener);
}

/** Signed in or not is only known for sure after asking the server. */
type Session = "checking" | "in" | "out";

export function App() {
  const store = useStore();
  // A device that has synced before opens straight into its local copy.
  const [session, setSession] = useState<Session>(store.dbId ? "in" : "checking");

  useEffect(installFeedback, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/session", { cache: "no-store" })
      .then((res) => {
        if (!cancelled) setSession(res.ok ? "in" : "out");
      })
      .catch(() => {
        // Offline: carry on with the local copy if there is one.
        if (!cancelled) setSession(store.dbId ? "in" : "out");
      });
    return () => {
      cancelled = true;
    };
  }, [store]);

  const connection = useMemo(
    () => new Connection(store, { onBuild: followBuild, onSignedOut: () => setSession("out") }),
    [store],
  );
  useEffect(() => {
    if (session !== "in") return;
    connection.start();
    return () => connection.stop();
  }, [session, connection]);

  return (
    <>
      {session === "in" && (
        <Crash whole>
          <ConnectionProvider connection={connection}>
            <MessagesCompanion><Shell /></MessagesCompanion>
          </ConnectionProvider>
        </Crash>
      )}
      {session === "out" && <Login onSignedIn={() => setSession("in")} />}
    </>
  );
}

function Shell() {
  const hash = useSyncExternalStore(subscribeHash, readHash);
  const route = readRoute(hash);
  const { view, taskId, inbox } = route;
  const notes = useCollection("note");
  const shortcut = route.brand ? "studioBrand" : route.marketing ? "studioMarketing" : null;
  const noteId = shortcut ? notes.find((n) => n[shortcut])?.id ?? null : route.noteId;
  const [selected, setSelected] = useState<Scope>(() => {
    try {
      const saved = localStorage.getItem("josh-os:workspace");
      return workspaceIds.find(id => id === saved) ?? "all";
    } catch { return "all"; }
  });
  const membership = useMemo(() => noteWorkspaces(notes), [notes]);
  const target = noteId ? membership.get(noteId) : undefined;
  const isNotes = view === "notes";
  const scoped = isNotes || view === "vault";
  // Keep the combined tree while browsing it. Deep links outside a filtered
  // tree follow their page, including old links to Studio.
  const requested = route.studio ? "studio" :
    isNotes && !noteId && selected === "studio" ? "all" : selected;
  const scope = target && requested !== "all" ? target : requested;
  const project = isNotes && scope === "studio";

  useLayoutEffect(() => {
    if (selected !== scope) setSelected(scope);
    try { localStorage.setItem("josh-os:workspace", scope); } catch { /* session only */ }
    if (noteId && (shortcut || route.studio !== project)) {
      history.replaceState(null, "", notePath(noteId, project));
      dispatchEvent(new HashChangeEvent("hashchange"));
    }
  }, [noteId, project, shortcut, route.studio, selected, scope]);

  function selectWorkspace(next: Scope) {
    if (next === scope) return;
    if (isNotes) location.hash = next === "studio" ? "#/studio" : "#/notes";
    setSelected(next);
  }

  // Fetch the notes section while the app is idle, so its first open is instant.
  useEffect(() => {
    const timer = setTimeout(() => void loadNotes(), 1500);
    return () => clearTimeout(timer);
  }, []);

  return (
    <div className="app" data-section={view} data-workspace={scoped ? scope : undefined}
      style={scoped && scope === "studio" ? { "--terrain": `url("${brandRoot(BUILD_ID)}terrain.png")` } as CSSProperties : undefined}>
      <header className="topbar">
        <a className="brand-link" href="#/home" aria-label="Josh OS home"><Wordmark /></a>
        {view !== "vault" && <SyncPill />}
        {scoped && <WorkspaceSwitch scope={scope} select={selectWorkspace} />}
        <ThemeSwitch />
      </header>
      <nav className="rail" aria-label="Sections">
        {VIEWS.map((item) => (
          <a
            key={item.id}
            href={item.id === "notes" && scope === "studio" ? "#/studio" : `#/${item.id}`}
            className={item.id === view ? "rail-item on" : "rail-item"}
            aria-current={item.id === view ? "page" : undefined}
            aria-label={item.label}
            title={item.label}
          >
            {item.icon}
            {item.id === "inbox" ? <InboxBadge /> : null}
            <span className="rail-label">{item.label}</span>
          </a>
        ))}
      </nav>

      <div className="stage">
        <main className="content" key={view}>
          <Crash>
            {view === "home" && <Home />}
            {view === "inbox" && <InboxView {...inbox} />}
            {isNotes && (
              <Suspense fallback={null}>
                <NotesView key={scope} noteId={noteId} scope={scope} />
              </Suspense>
            )}
            {view === "vault" && (
              <Suspense fallback={null}>
                <Vault scope={scope} />
              </Suspense>
            )}
            {view === "tasks" && <TasksView taskId={taskId} />}
          </Crash>
        </main>
      </div>
      {view !== "vault" && <QuickFind scope={isNotes ? scope : "all"} />}
      <ToastView />
    </div>
  );
}
