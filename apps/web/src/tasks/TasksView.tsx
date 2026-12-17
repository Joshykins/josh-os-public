// The tasks screen: one list, top to bottom — what you are doing now, what
// comes next, and, folded away, what is parked, what is done, and the
// recipes. Nothing to set up: it shows what there is.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { openRunOf, rootOf, type Task } from "@josh-os/core";
import { useCollection, useStore } from "../sync/react";
import { reward } from "../ui/feedback";
import { ChevronIcon, PlusIcon } from "../ui/icons";
import { addTask } from "./actions";
import { indexTasks, liveFocuses, progressOf, sectionOf, sectionsOf, type Section } from "./model";
import { TaskRow, useSettling } from "./TaskRow";

/** How many finished tasks show before "Show more". */
const DONE_PAGE = 30;

type FoldName = "later" | "done" | "archived" | "recipes";
type Folds = Partial<Record<FoldName, boolean>>;

/** A small thing the screen remembers on this device, like which focus was showing. */
function useRemembered<T>(key: string, initial: T): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = localStorage.getItem(key);
      return saved === null ? initial : (JSON.parse(saved) as T);
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (next: T) => {
      setValue(next);
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // Private windows may refuse; the choice then lasts until the page closes.
      }
    },
    [key],
  );
  return [value, set];
}

export function TasksView({ taskId }: { taskId: string | null }) {
  const store = useStore();
  const tasks = useCollection("task");
  const allFocuses = useCollection("focus");
  const focuses = useMemo(() => liveFocuses(allFocuses), [allFocuses]);
  const [remembered, setRemembered] = useRemembered<string | null>("josh-os:tasks:focus", null);
  const focusId = remembered !== null && focuses.some((focus) => focus.id === remembered) ? remembered : null;
  const [folds, setFolds] = useRemembered<Folds>("josh-os:tasks:folds", {});
  const [openId, setOpenId] = useState<string | null>(null);
  const [doneShown, setDoneShown] = useState(DONE_PAGE);

  const index = useMemo(() => indexTasks(tasks), [tasks]);
  const sections = useMemo(() => sectionsOf(index, allFocuses, focusId), [index, allFocuses, focusId]);
  const colors = useMemo(() => new Map(allFocuses.map((focus) => [focus.id, focus.color])), [allFocuses]);
  const recipesOpen = folds.recipes === true;
  /** For each recipe on show, the copy of it that is out, if any. */
  const runs = useMemo(
    () => new Map(recipesOpen ? sections.recipes.map((recipe) => [recipe.id, openRunOf(tasks, recipe.id)?.id ?? null]) : []),
    [recipesOpen, sections.recipes, tasks],
  );

  useSettling();

  // `#/tasks/<id>` opens that task where it sits, unfolding and scrolling to it.
  const known = taskId !== null && index.byId.has(taskId);
  useEffect(() => {
    if (taskId === null || !known) return;
    const root = rootOf(store.list("task"), taskId);
    if (!root) return;
    const section = sectionOf(root);
    setOpenId(root.id);
    if (focusId !== null && root.focusId !== focusId) setRemembered(null);
    if (section === "later") setFolds({ ...folds, later: true });
    else if (section === "done") setFolds({ ...folds, done: true });
    else if (section === "archived") setFolds({ ...folds, done: true, archived: true });
    else if (section === "recipe") setFolds({ ...folds, recipes: true });
    if (section === "done") setDoneShown(Number.MAX_SAFE_INTEGER);
    const frame = requestAnimationFrame(() => {
      document.querySelector(`[data-task="${CSS.escape(root.id)}"]`)?.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    });
    return () => cancelAnimationFrame(frame);
    // Only a new address (or the task arriving) does this, not every change to the list.
  }, [taskId, known]);

  const toggle = useCallback((id: string) => {
    setOpenId((current) => (current === id ? null : id));
    // The address named a task to open; once rows are opened by hand it no longer does.
    if (location.hash !== "#/tasks") {
      history.replaceState(null, "", "#/tasks");
      dispatchEvent(new HashChangeEvent("hashchange"));
    }
  }, []);

  const flip = (name: FoldName): void => setFolds({ ...folds, [name]: !folds[name] });

  const row = (task: Task, section: Section | "recipe"): ReactNode => {
    const open = task.id === openId;
    const progress = progressOf(index, task.id);
    return (
      <TaskRow
        key={task.id}
        task={task}
        section={section}
        done={progress.done}
        total={progress.total}
        color={focusId === null && task.focusId !== null ? (colors.get(task.focusId) ?? null) : null}
        drag
        open={open}
        index={open ? index : null}
        focuses={open ? focuses : null}
        runId={section === "recipe" ? (runs.get(task.id) ?? null) : null}
        onToggle={toggle}
      />
    );
  };

  const focus = focusId !== null ? focuses.find((candidate) => candidate.id === focusId) : undefined;

  return (
    <div className="tasks">
      <section className="glass tk-top rise">
        <AddBox focusId={focusId} placeholder={focus ? `Add to ${focus.name}` : "Add a task"} />
        {focuses.length > 0 ? (
          <div className="tk-chips" role="tablist" aria-label="Focus">
            <button type="button" role="tab" aria-selected={focusId === null} className={focusId === null ? "tk-chip on" : "tk-chip"} onClick={() => setRemembered(null)}>
              All
            </button>
            {focuses.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={item.id === focusId}
                className={item.id === focusId ? "tk-chip on" : "tk-chip"}
                onClick={() => setRemembered(item.id)}
              >
                <i className="tk-dot" style={{ background: item.color ?? undefined }} aria-hidden />
                {item.name}
              </button>
            ))}
          </div>
        ) : null}
      </section>

      <section className="glass panel tk-list rise" style={{ animationDelay: "70ms" }}>
        <div className="tk-part" data-drop-zone="now" data-drop-group="task">
          <header className="tk-head">
            <h2 className="tk-name now">Now</h2>
            <span className="count">{sections.now.length}</span>
          </header>
          {sections.now.length > 0 ? <ul className="rows">{sections.now.map((task) => row(task, "now"))}</ul> : <p className="tk-none">Nothing in progress</p>}
        </div>

        <div className="tk-part" data-drop-zone="next" data-drop-group="task">
          <header className="tk-head">
            <h2 className="tk-name">Next</h2>
            <span className="count">{sections.next.length}</span>
          </header>
          {sections.next.length > 0 ? <ul className="rows">{sections.next.map((task) => row(task, "next"))}</ul> : <p className="tk-none">All clear</p>}
        </div>

        <Fold name="Later" count={sections.later.length} open={folds.later === true} onFlip={() => flip("later")} zone="later">
          {sections.later.length > 0 ? <ul className="rows">{sections.later.map((task) => row(task, "later"))}</ul> : <p className="tk-none">Nothing parked</p>}
        </Fold>

        {sections.done.length + sections.archived.length > 0 ? (
          <Fold name="Done" count={sections.done.length} open={folds.done === true} onFlip={() => flip("done")} zone="done">
            {sections.done.length > 0 ? <ul className="rows">{sections.done.slice(0, doneShown).map((task) => row(task, "done"))}</ul> : null}
            {sections.done.length > doneShown ? (
              <button type="button" className="tk-more" onClick={() => setDoneShown(doneShown + DONE_PAGE * 2)}>
                Show more
              </button>
            ) : null}
            {sections.archived.length > 0 ? (
              <Fold name="Archived" count={sections.archived.length} open={folds.archived === true} onFlip={() => flip("archived")} zone="archived" small>
                <ul className="rows">{sections.archived.map((task) => row(task, "archived"))}</ul>
              </Fold>
            ) : null}
          </Fold>
        ) : null}

        {sections.recipes.length > 0 ? (
          <Fold name="Recipes" count={sections.recipes.length} open={recipesOpen} onFlip={() => flip("recipes")}>
            <ul className="rows">{sections.recipes.map((task) => row(task, "recipe"))}</ul>
          </Fold>
        ) : null}
      </section>
    </div>
  );
}

/**
 * Where a new task is typed. It keeps the words being typed to itself, so
 * a keystroke redraws this box and not the whole list under it.
 */
function AddBox({ focusId, placeholder }: { focusId: string | null; placeholder: string }) {
  const store = useStore();
  const [draft, setDraft] = useState("");
  const form = useRef<HTMLFormElement>(null);

  function add(event: FormEvent): void {
    event.preventDefault();
    const title = draft.trim();
    if (!title) return;
    addTask(store, title, focusId);
    setDraft("");
    if (form.current) reward("decide", form.current);
  }

  return (
    <form ref={form} className="capture" onSubmit={add} data-reward>
      <PlusIcon size={18} className="capture-icon" />
      <input
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder={placeholder}
        aria-label="Add a task"
        enterKeyHint="done"
        autoComplete="off"
      />
      <button type="submit" className="btn btn-primary" disabled={!draft.trim()}>
        Add
      </button>
    </form>
  );
}

/** A part of the list that stays folded until asked for. What is inside is only drawn while open. */
function Fold({
  name,
  count,
  open,
  onFlip,
  zone,
  small = false,
  children,
}: {
  name: string;
  count: number;
  open: boolean;
  onFlip(): void;
  /** The part of the screen a task dropped here lands in. */
  zone?: Section;
  small?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={small ? "tk-part tk-part-small" : "tk-part"} data-drop-zone={zone} data-drop-group={zone ? "task" : undefined}>
      <button type="button" className={open ? "tk-head tk-fold open" : "tk-head tk-fold"} aria-expanded={open} onClick={onFlip}>
        <ChevronIcon size={15} className="tk-chevron" />
        <span className="tk-name">{name}</span>
        <span className="count">{count}</span>
      </button>
      {open ? children : null}
    </div>
  );
}
