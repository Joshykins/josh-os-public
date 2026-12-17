// The steps inside a task or a recipe, edited where they sit: tick, rename,
// add, reorder, delete. Steps inside steps show indented. The same list
// serves a task's detail and a recipe card in a note.
import { useState, type FormEvent } from "react";
import type { Task } from "@josh-os/core";
import { useStore } from "../sync/react";
import { CheckIcon, PlusIcon } from "../ui/icons";
import { addStep, liftStep, moveStep, nestStep, removeTask, renameTask, setDone } from "./actions";
import { beginRowDrag } from "./drag";
import { displayTitle, stepsOf, type TaskIndex } from "./model";
import { Text } from "./Text";

/** The step that should take the caret as soon as it shows (one just made, or just moved). */
let wanted: string | null = null;

function takeCaret(id: string): boolean {
  if (wanted !== id) return false;
  wanted = null;
  return true;
}

interface StepsProps {
  index: TaskIndex;
  /** The task or recipe these steps belong to. */
  parentId: string;
  /** Recipes number their steps; tasks tick them. */
  numbered?: boolean;
}

export function Steps({ index, parentId, numbered = false }: StepsProps) {
  const store = useStore();
  const [draft, setDraft] = useState("");

  function add(event?: FormEvent): void {
    event?.preventDefault();
    const title = draft.trim();
    if (!title) return;
    addStep(store, parentId, title);
    setDraft("");
  }

  return (
    <div className={numbered ? "tk-steps numbered" : "tk-steps"}>
      <StepList index={index} parentId={parentId} group={`step:${parentId}`} numbered={numbered} />
      <form className="tk-step tk-step-add" onSubmit={add}>
        <span className="tk-grip" aria-hidden />
        <PlusIcon size={16} className="tk-add-icon" />
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => add()}
          placeholder="Add a step"
          aria-label="Add a step"
          enterKeyHint="enter"
          autoComplete="off"
        />
      </form>
    </div>
  );
}

function StepList({ index, parentId, group, numbered }: { index: TaskIndex; parentId: string; group: string; numbered: boolean }) {
  const steps = stepsOf(index, parentId);
  if (steps.length === 0) return null;
  return (
    <ul className="tk-step-list">
      {steps.map((step, at) => (
        <StepRow key={step.id} step={step} above={steps[at - 1] ?? null} index={index} group={group} numbered={numbered} />
      ))}
    </ul>
  );
}

function StepRow({
  step,
  above,
  index,
  group,
  numbered,
}: {
  step: Task;
  above: Task | null;
  index: TaskIndex;
  group: string;
  numbered: boolean;
}) {
  const store = useStore();
  const [focus] = useState(() => takeCaret(step.id));
  const done = step.completedAt !== null;

  /** The field of the step shown just before this one, to hand the caret to. */
  function fieldBefore(element: HTMLElement): HTMLTextAreaElement | null {
    const fields = [...(element.closest(".tk-steps")?.querySelectorAll<HTMLTextAreaElement>("[data-step-field]") ?? [])];
    return fields[fields.indexOf(element as HTMLTextAreaElement) - 1] ?? null;
  }

  function remove(from: HTMLElement): void {
    const before = fieldBefore(from);
    removeTask(store, step.id);
    before?.focus();
  }

  return (
    <li className={done ? "tk-step-item done" : "tk-step-item"} data-drop-row={step.id} data-drop-group={group}>
      <div className="tk-step" data-drop-head>
        <button
          type="button"
          className="tk-grip"
          tabIndex={-1}
          aria-label={`Move step: ${displayTitle(step)}`}
          onPointerDown={(event) =>
            beginRowDrag(event, {
              id: step.id,
              group,
              label: displayTitle(step),
              handle: true,
              onDrop: (target) => {
                if (target.row !== null) moveStep(store, step.id, target.row, target.side);
              },
            })
          }
        >
          <i />
        </button>
        {numbered ? (
          <span className="tk-num" aria-hidden />
        ) : (
          <button
            type="button"
            className={done ? "tk-tick on" : "tk-tick"}
            role="checkbox"
            aria-checked={done}
            aria-label={displayTitle(step)}
            onClick={() => setDone(store, step.id, !done)}
          >
            <CheckIcon size={12} />
          </button>
        )}
        <Text
          className="tk-step-title"
          value={step.title}
          label="Step"
          placeholder="Step"
          oneLine
          focus={focus}
          marks={{ "data-step-field": step.id }}
          onCommit={(title) => renameTask(store, step.id, title)}
          onEnter={(element) => {
            // Enter on an empty step ends the list; otherwise it starts the next one.
            if (element.value.trim() === "") {
              remove(element);
              return;
            }
            if (step.parentId !== null) wanted = addStep(store, step.parentId, "", step.id);
          }}
          onEmptyBackspace={remove}
          onTab={(back) => {
            // The step is redrawn in its new place; it keeps the caret there.
            if (back) {
              const parent = step.parentId !== null ? index.byId.get(step.parentId) : undefined;
              if (!parent || parent.parentId === null || !index.byId.has(parent.parentId)) return;
              wanted = step.id;
              liftStep(store, step.id);
            } else if (above) {
              wanted = step.id;
              nestStep(store, step.id, above.id);
            }
          }}
        />
        <button type="button" className="tk-step-del" tabIndex={-1} aria-label={`Delete step: ${displayTitle(step)}`} onClick={(event) => remove(event.currentTarget)}>
          <PlusIcon size={15} />
        </button>
      </div>
      <StepList index={index} parentId={step.id} group={group} numbered={numbered} />
    </li>
  );
}
