import { useMemo, useRef, useState, type FormEvent } from "react";
import type { Task } from "@josh-os/core";
import { InboxRow } from "../inbox/InboxRow";
import { useNow } from "../inbox/InboxView";
import { inboxParts, inboxRows } from "../inbox/model";
import { useCollection, useStore } from "../sync/react";
import { addTask } from "../tasks/actions";
import { clearedToday, indexTasks, progressOf, sectionsOf, type Section } from "../tasks/model";
import { TaskRow, useSettling } from "../tasks/TaskRow";
import { reward } from "../ui/feedback";
import { ArrowRightIcon, PlusIcon } from "../ui/icons";

/** How many tasks Home shows before leaving the rest to the tasks screen. */
const SHOWN = 8;
/** How many inbox items Home shows before leaving the rest to the inbox. */
const INBOX_SHOWN = 4;

function greeting(now = new Date()): string {
  const hour = now.getHours();
  if (hour < 5) return "Still up";
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

export function Home() {
  const store = useStore();
  const tasks = useCollection("task");
  const focuses = useCollection("focus");
  const inbox = useCollection("inbox");
  const time = useNow();
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  useSettling();

  const index = useMemo(() => indexTasks(tasks), [tasks]);
  const sections = useMemo(() => sectionsOf(index, focuses, null), [index, focuses]);
  const colors = useMemo(() => new Map(focuses.map((focus) => [focus.id, focus.color])), [focuses]);
  const cleared = useMemo(() => clearedToday(index), [index]);

  // What you are doing comes first, then what is next, up to a handful.
  const now = sections.now.slice(0, SHOWN);
  const next = sections.next.slice(0, SHOWN - now.length);
  const open = sections.now.length + sections.next.length;
  // What reached you from outside and still wants an answer; what the AI called low stays in the inbox.
  const asked = useMemo(() => inboxParts(inboxRows(inbox)).main, [inbox]);
  const waiting = open + asked.length;

  function add(event: FormEvent): void {
    event.preventDefault();
    const title = draft.trim();
    if (!title) return;
    addTask(store, title, null);
    setDraft("");
    if (inputRef.current) reward("decide", inputRef.current.closest("form") ?? inputRef.current);
  }

  const row = (task: Task, section: Section) => {
    const progress = progressOf(index, task.id);
    return (
      <TaskRow
        key={task.id}
        task={task}
        section={section}
        done={progress.done}
        total={progress.total}
        color={task.focusId !== null ? (colors.get(task.focusId) ?? null) : null}
        link
      />
    );
  };

  return (
    <div className="home">
      <section className="hero rise">
        <div className="contours" aria-hidden><i /></div>
        <p className="eyebrow">{new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</p>
        <h1 className="hero-title">{greeting()}</h1>
        <p className="hero-sub">
          {waiting === 0 ? "Nothing is waiting on you." : waiting === 1 ? "1 thing is waiting on you." : `${waiting} things are waiting on you.`}
        </p>

        <form className="capture" onSubmit={add} data-reward>
          <PlusIcon size={18} className="capture-icon" />
          <input
            ref={inputRef}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Add a task"
            aria-label="Add a task"
            enterKeyHint="done"
            autoComplete="off"
          />
          <button type="submit" className="btn btn-primary" disabled={!draft.trim()}>
            Add <ArrowRightIcon size={17} />
          </button>
        </form>
      </section>

      <div className="home-grid">
        <div className="home-main">
          {asked.length > 0 ? (
            <section className="glass panel rise" style={{ animationDelay: "50ms" }}>
              <header className="panel-head">
                <h2>Waiting on you</h2>
                <span className="count">{asked.length}</span>
                <a className="tk-all" href="#/inbox">
                  Inbox
                </a>
              </header>
              <ul className="rows">
                {asked.slice(0, INBOX_SHOWN).map((entry) => (
                  <InboxRow key={entry.item.id} entry={entry} now={time} link />
                ))}
              </ul>
              {asked.length > INBOX_SHOWN ? (
                <a className="tk-more tk-more-link" href="#/inbox">
                  {asked.length - INBOX_SHOWN} more
                </a>
              ) : null}
            </section>
          ) : null}
          <section className="glass panel rise" style={{ animationDelay: "70ms" }}>
            <header className="panel-head">
              <h2>Open</h2>
              <span className="count">{open}</span>
              <a className="tk-all" href="#/tasks">
                All tasks
              </a>
            </header>
            {open === 0 ? (
              <p className="empty">All clear.</p>
            ) : (
              <>
                {now.length > 0 ? (
                  <>
                    <p className="eyebrow tk-sub">Now</p>
                    <ul className="rows">{now.map((task) => row(task, "now"))}</ul>
                  </>
                ) : null}
                {next.length > 0 ? (
                  <>
                    {now.length > 0 ? <p className="eyebrow tk-sub">Next</p> : null}
                    <ul className="rows">{next.map((task) => row(task, "next"))}</ul>
                  </>
                ) : null}
                {open > now.length + next.length ? (
                  <a className="tk-more tk-more-link" href="#/tasks">
                    {open - now.length - next.length} more
                  </a>
                ) : null}
              </>
            )}
          </section>
        </div>

        <section className="glass panel stat rise" style={{ animationDelay: "130ms" }}>
          <p className="eyebrow">Cleared today</p>
          <p className="stat-number">{cleared}</p>
          <div className="pips" aria-hidden>
            {Array.from({ length: Math.min(cleared, 24) }, (_, i) => (
              <i key={i} className="pip" />
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
