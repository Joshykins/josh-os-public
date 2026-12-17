// One task as a row: a check, its title, how far its steps are, and the
// colour of its focus. Clicking it opens it right where it is. Home and
// the tasks screen both use this row, so a task looks and behaves the same
// wherever it shows.
import { memo, useEffect, useMemo, useState, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import type { Focus, Task } from "@josh-os/core";
import { notePath, showToast } from "../notes/actions";
import { useCollection, useStore } from "../sync/react";
import { reward, type Reward } from "../ui/feedback";
import { Sigil } from "../notes/Sigil";
import { BulletsIcon, CheckIcon, ChevronIcon } from "../ui/icons";
import {
  archiveTask,
  describeTask,
  dropTask,
  openTask,
  parkTask,
  queueTask,
  refocusTask,
  removeTask,
  renameTask,
  restoreTask,
  runRecipe,
  setDone,
  startTask,
  taskPath,
} from "./actions";
import { beginRowDrag, type DropTarget } from "./drag";
import { displayTitle, type Section, type TaskIndex } from "./model";
import { Steps } from "./Steps";
import { Text } from "./Text";
import "./tasks.css";

/** How long a finished row takes to say goodbye before it is really finished. */
const GOODBYE_MS = 460;

/**
 * Rows that show up after the screen has settled (a task just added, one
 * that moved here) ease in; the rows the screen opens with do not.
 */
let settled = false;

/** Call from a screen that shows task rows, so its later arrivals ease in. */
export function useSettling(): void {
  useEffect(() => {
    const timer = setTimeout(() => {
      settled = true;
    }, 500);
    return () => {
      clearTimeout(timer);
      settled = false;
    };
  }, []);
}

export interface TaskRowProps {
  task: Task;
  /** The part of the screen the row is in. */
  section: Section | "recipe";
  /** Steps done, and steps in all. */
  done: number;
  total: number;
  /** The colour of the task's focus, when it is worth showing. */
  color: string | null;
  /** Home's rows lead to the tasks screen instead of opening. */
  link?: boolean;
  /** Whether the row can be dragged to reorder it or move it between parts. */
  drag?: boolean;
  open?: boolean;
  /** Needed only while open: the steps come from here. */
  index?: TaskIndex | null;
  /** Needed only while open: the focuses a task can move to. */
  focuses?: readonly Focus[] | null;
  /** For a recipe: the copy of it that is out right now, if any. */
  runId?: string | null;
  onToggle?(id: string): void;
}

const SECTIONS = new Set<string>(["now", "next", "later", "done", "archived"]);

export const TaskRow = memo(function TaskRow({
  task,
  section,
  done,
  total,
  color,
  link = false,
  drag = false,
  open = false,
  index = null,
  focuses = null,
  runId = null,
  onToggle,
}: TaskRowProps) {
  const store = useStore();
  const [leaving, setLeaving] = useState(false);
  const [arriving] = useState(() => settled);
  const isRecipe = section === "recipe";
  const isDone = section === "done";
  const title = displayTitle(task);

  function tick(button: HTMLElement): void {
    if (leaving) return;
    if (isDone) {
      setDone(store, task.id, false);
      return;
    }
    setLeaving(true);
    reward("complete", button);
    // Let the row play its goodbye, then make it true.
    setTimeout(() => {
      if (open) onToggle?.(task.id);
      setDone(store, task.id, true);
    }, GOODBYE_MS);
  }

  function toggle(): void {
    if (link) openTask(task.id);
    else onToggle?.(task.id);
  }

  function onRowClick(event: MouseEvent): void {
    // The check, the fields and the buttons answer for themselves.
    if ((event.target as Element).closest("button, a, textarea, input")) return;
    toggle();
  }

  function onPointerDown(event: PointerEvent): void {
    if (!drag || isRecipe || leaving) return;
    if ((event.target as Element).closest(".check, .btn, a, textarea, input")) return;
    beginRowDrag(event, {
      id: task.id,
      group: "task",
      label: title,
      onDrop: (target: DropTarget, at) => {
        const to = target.zone;
        if (to === null || !SECTIONS.has(to)) return;
        dropTask(store, task.id, to as Section, target.row !== null ? { id: target.row, side: target.side } : null);
        // Landing in another part of the screen is a decision; shuffling the order is not.
        if (to !== section) reward(to === "done" ? "complete" : "decide", at);
      },
    });
  }

  function use(button: HTMLElement): void {
    if (runId !== null) {
      openTask(runId);
      return;
    }
    if (runRecipe(store, task.id) !== null) reward("decide", button);
  }

  const classes = ["row", "tk-row"];
  if (open) classes.push("open");
  if (leaving) classes.push("leaving");
  if (arriving) classes.push("arrive");
  if (isDone) classes.push("is-done");
  if (section === "archived") classes.push("is-archived");

  // Only the rows of Now, Next and Later take a dropped task between them.
  const ordered = section === "now" || section === "next" || section === "later";

  let lead: ReactNode;
  if (isRecipe) {
    lead = (
      <span className="tk-glyph" aria-hidden>
        <BulletsIcon size={17} />
      </span>
    );
  } else if (section === "archived") {
    lead = <span className="check off" aria-hidden />;
  } else {
    lead = (
      <button
        type="button"
        className={isDone ? "check on" : "check"}
        data-reward={isDone ? undefined : ""}
        aria-label={isDone ? `Reopen: ${title}` : `Complete: ${title}`}
        onClick={(event) => tick(event.currentTarget)}
      >
        <CheckIcon size={15} />
      </button>
    );
  }

  return (
    <li
      className={classes.join(" ")}
      data-task={task.id}
      data-drop-row={task.id}
      data-drop-group={ordered ? "task" : "task-held"}
      data-drop-in={section}
    >
      <div className="row-wrap">
        <div className="row-inner" data-drop-head onClick={onRowClick} onPointerDown={onPointerDown}>
          {lead}
          {open ? (
            <Text
              className="row-title"
              value={task.title}
              label="Title"
              placeholder={isRecipe ? "Name this recipe" : "Untitled"}
              oneLine
              onCommit={(next) => renameTask(store, task.id, next)}
            />
          ) : link ? (
            <a className="row-title" href={taskPath(task.id)} draggable={false}>
              {title}
            </a>
          ) : (
            <button type="button" className="row-title" aria-expanded={false} onClick={toggle}>
              {title}
            </button>
          )}
          {total > 0 ? (
            <span className={!isRecipe && done === total ? "tk-count full" : "tk-count"}>
              {isRecipe ? (total === 1 ? "1 step" : `${total} steps`) : `${done}/${total}`}
            </span>
          ) : null}
          {color ? <i className="tk-dot" style={{ background: color }} aria-hidden /> : null}
          {isRecipe ? (
            <button type="button" className="btn tk-use" data-reward onClick={(event) => use(event.currentTarget)}>
              {runId !== null ? "View run" : "Use"}
            </button>
          ) : null}
          {open ? (
            <button type="button" className="tk-close" aria-label="Close" aria-expanded onClick={toggle}>
              <ChevronIcon size={16} />
            </button>
          ) : null}
        </div>
        {open && index ? (
          <TaskDetail task={task} section={section} index={index} focuses={focuses ?? []} onClose={toggle} />
        ) : null}
      </div>
    </li>
  );
});

/** What a task shows when opened: a line about it, its steps, the notes it links, and what to do with it. */
function TaskDetail({
  task,
  section,
  index,
  focuses,
  onClose,
}: {
  task: Task;
  section: Section | "recipe";
  index: TaskIndex;
  focuses: readonly Focus[];
  onClose(): void;
}) {
  const store = useStore();
  const notes = useCollection("note");
  const linked = useMemo(() => {
    const ids = task.recipe && task.recipeNoteId !== null ? [task.recipeNoteId, ...task.noteIds] : task.noteIds;
    const byId = new Map(notes.map((note) => [note.id, note]));
    return [...new Set(ids)].flatMap((id) => byId.get(id) ?? []);
  }, [notes, task.noteIds, task.recipe, task.recipeNoteId]);

  /** A choice about where the task goes: it answers, the row closes, and the task moves. */
  const choose =
    (kind: Reward, run: () => void) =>
    (event: MouseEvent<HTMLButtonElement>): void => {
      reward(kind, event.currentTarget);
      onClose();
      run();
    };

  function remove(): void {
    const undo = removeTask(store, task.id);
    showToast(`Deleted “${displayTitle(task)}”`, { label: "Undo", run: undo });
  }

  const start = (
    <button type="button" className="btn btn-primary" onClick={choose("decide", () => startTask(store, task.id))}>
      Start
    </button>
  );
  const next = (label: string) => (
    <button type="button" className="btn tk-act" onClick={choose("decide", () => queueTask(store, task.id))}>
      {label}
    </button>
  );
  const later = (
    <button type="button" className="btn tk-act" onClick={choose("decide", () => parkTask(store, task.id))}>
      Later
    </button>
  );
  const archive = (
    <button type="button" className="btn tk-act" onClick={choose("decide", () => archiveTask(store, task.id))}>
      Archive
    </button>
  );
  const erase = (
    <button type="button" className="btn tk-act" onClick={remove}>
      Delete
    </button>
  );

  return (
    <div className="tk-detail">
      <Text
        className="tk-about"
        value={task.description}
        label="Description"
        placeholder="Add a line about it"
        onCommit={(value) => describeTask(store, task.id, value)}
      />
      <Steps index={index} parentId={task.id} numbered={task.recipe} />
      {linked.length > 0 ? (
        <div className="tk-notes">
          {linked.map((note) => (
            <a key={note.id} className="tk-note" href={notePath(note.id)}>
              <Sigil name={note.icon} size={16} />
              <span>{note.title.trim() || "Untitled"}</span>
            </a>
          ))}
        </div>
      ) : null}
      <div className="tk-foot">
        <div className="tk-actions" data-reward>
          {section === "next" && (
            <>
              {start}
              {later}
              {archive}
            </>
          )}
          {section === "now" && (
            <>
              {next("Back to Next")}
              {later}
              {archive}
            </>
          )}
          {section === "later" && (
            <>
              {start}
              {next("Next")}
              {archive}
            </>
          )}
          {section === "done" && archive}
          {section === "archived" && (
            <>
              <button type="button" className="btn tk-act" onClick={choose("decide", () => restoreTask(store, task.id))}>
                Restore
              </button>
              {erase}
            </>
          )}
          {section === "recipe" && erase}
        </div>
        {(section === "now" || section === "next" || section === "later") && focuses.length > 0 ? (
          <div className="tk-focuses" role="group" aria-label="Focus">
            {focuses.map((focus) => (
              <button
                key={focus.id}
                type="button"
                className={focus.id === task.focusId ? "tk-pill on" : "tk-pill"}
                aria-pressed={focus.id === task.focusId}
                onClick={() => refocusTask(store, task.id, focus.id)}
              >
                <i className="tk-dot" style={{ background: focus.color ?? undefined }} aria-hidden />
                {focus.name}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
