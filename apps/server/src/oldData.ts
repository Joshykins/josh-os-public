import { z } from "zod";
import { alignFamilies, OriginSchema, type Focus, type Note, type Task } from "@josh-os/core";
import { alignIdentities, IdentitySchema, type Identity } from "./identities";

// Reads what the old app saved: one big JSON blob holding everything —
// tracks, tasks (under the key "candles"), notes, identities, and the
// session/preset/rule machinery this app no longer has. Saves of any age
// are understood, by the same rules the old app used to read its own
// history. Each record is read on its own, so one bad record is left out
// and named instead of taking the rest down with it.

/** Something the old save held that did not make it across, and why. */
export interface Skipped {
  what: "focus" | "note" | "task" | "identity";
  id: string | null;
  why: string;
}

export interface OldLibrary {
  focuses: Focus[];
  /** Every note that survives, with its text beside its card. */
  notes: { card: Note; markdown: string }[];
  tasks: Task[];
  identities: Identity[];
  skipped: Skipped[];
  /** Links that pointed at something no longer there, and were cleared. */
  repairs: string[];
  /** What the old save held that this app has no place for. */
  dropped: { session: boolean; presets: number; rules: number };
}

// The old themes' metals, as plain colors (the dark theme's, which is the
// only look this app has).
const METAL_COLORS: Record<string, string> = {
  gold: "#D9B052",
  silver: "#B7C3D0",
  iron: "#C8735A",
  mercury: "#62B3C2",
  copper: "#6FBF9C",
  tin: "#8FA8D4",
  lead: "#A893C7",
};

const text = z.string().nullable().default(null);
const stamp = z.number().nullable().default(null);

const OldTrack = z.object({
  id: z.string().min(1),
  name: z.string().default(""),
  metal: text,
  sigil: text,
  color: text,
  sort: z.number().default(0),
  kind: z.string().default("goal"),
  noteId: text,
  archivedAt: stamp,
});

const OldNote = z.object({
  id: z.string().min(1),
  title: z.string(),
  body: z.string().default(""),
  parentId: text,
  icon: text,
  sort: z.number().default(0),
  createdAt: z.number(),
  editedAt: z.number(),
  origin: OriginSchema.nullable().default(null),
  editedBy: text,
});
type OldNote = z.infer<typeof OldNote>;

// The oldest tasks carry `name` for the title and no editedAt. Before
// tasks had pages (neither noteId nor noteIds on the save), `description`
// was the task's whole text and `parentId` pointed into lists that no
// longer exist, so both are left behind; the text is picked up below and
// becomes a note.
const OldTask = z.preprocess(
  (raw) => {
    if (raw === null || typeof raw !== "object") return raw;
    const obj = raw as Record<string, unknown>;
    const prePage = obj.noteId === undefined && obj.noteIds === undefined;
    return {
      ...obj,
      title: obj.title ?? obj.name,
      description: prePage ? undefined : obj.description,
      parentId: prePage ? undefined : obj.parentId,
      editedAt: obj.editedAt ?? obj.createdAt,
    };
  },
  z.object({
    id: z.string().min(1),
    trackId: text,
    title: z.string(),
    description: z.string().default(""),
    parentId: text,
    noteIds: z.array(z.string()).default([]),
    sourceNoteId: text,
    recipe: z.boolean().default(false),
    recipeId: text,
    recipeNoteId: text,
    completedAt: stamp,
    archivedAt: stamp,
    backloggedAt: stamp,
    startedAt: stamp,
    sort: z.number().default(0),
    createdAt: z.number(),
    editedAt: z.number(),
    origin: OriginSchema.nullable().default(null),
    editedBy: text,
  }),
);
type OldTask = z.infer<typeof OldTask>;

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const idOf = (raw: unknown): string | null =>
  raw !== null && typeof raw === "object" && typeof (raw as { id?: unknown }).id === "string"
    ? (raw as { id: string }).id
    : null;
const whyOf = (error: z.ZodError): string => {
  const issue = error.issues[0];
  return `${issue?.path.join(".") || "record"}: ${issue?.message ?? "invalid"}`;
};

/**
 * Turns an old save into this app's documents. `at` stands in for the
 * creation time of a focus nothing else dates (the old app never recorded
 * one). Null when the JSON is not a save at all.
 */
export function readOldSave(raw: unknown, at: number): OldLibrary | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const save = raw as Record<string, unknown>;
  if (!Array.isArray(save.tracks)) return null;
  const skipped: Skipped[] = [];
  const repairs: string[] = [];

  // ---- Notes, first occurrence of an id winning.
  let oldNotes: OldNote[] = [];
  const noteIds = new Set<string>();
  for (const item of list(save.notes)) {
    const parsed = OldNote.safeParse(item);
    if (!parsed.success) skipped.push({ what: "note", id: idOf(item), why: whyOf(parsed.error) });
    else if (noteIds.has(parsed.data.id)) skipped.push({ what: "note", id: parsed.data.id, why: "a second note with the same id" });
    else {
      noteIds.add(parsed.data.id);
      oldNotes.push(parsed.data);
    }
  }

  // ---- Tasks. A task is not a note: it links the notes that ground it.
  // In the era when every task had a page of its own (`noteId` on the
  // save), a page that says something — or shelters other notes — stays
  // and becomes a linked note of its task; a blank one goes. The oldest
  // saves kept the text on the task itself; that text becomes a note
  // carrying the task's id, and is linked.
  const parsedTasks: OldTask[] = [];
  const pageOf = new Map<string, string>();
  for (const item of list(save.candles)) {
    const parsed = OldTask.safeParse(item);
    if (!parsed.success) {
      skipped.push({ what: "task", id: idOf(item), why: whyOf(parsed.error) });
      continue;
    }
    const task = parsed.data;
    const legacy = item as Record<string, unknown>;
    const pageId = typeof legacy.noteId === "string" ? legacy.noteId : legacy.noteIds === undefined ? task.id : null;
    if (pageId !== null) {
      if (!pageOf.has(task.id)) pageOf.set(task.id, pageId);
      if (!oldNotes.some((n) => n.id === pageId)) {
        const inline = typeof legacy.body === "string" ? legacy.body : typeof legacy.description === "string" ? legacy.description : "";
        if (inline.trim() !== "" && pageId === task.id) {
          oldNotes.push({
            id: pageId,
            title: task.title,
            body: inline,
            parentId: null,
            icon: null,
            sort: 0,
            createdAt: task.createdAt,
            editedAt: task.editedAt,
            origin: null,
            editedBy: null,
          });
        }
      }
    }
    parsedTasks.push(task);
  }
  const seenTasks = new Set<string>();
  const oldTasks = parsedTasks.filter((task) => {
    if (seenTasks.has(task.id)) {
      skipped.push({ what: "task", id: task.id, why: "a second task with the same id" });
      return false;
    }
    seenTasks.add(task.id);
    return true;
  });

  const pageIds = new Set(pageOf.values());
  const keeps = (id: string): boolean => {
    const note = oldNotes.find((n) => n.id === id);
    return !!note && (note.body.trim() !== "" || oldNotes.some((n) => n.parentId === id));
  };
  const linked = oldTasks.map((task) => {
    const pageId = pageOf.get(task.id);
    if (pageId === undefined || !keeps(pageId) || task.noteIds.includes(pageId)) return task;
    // A step that shared its parent's page leaves the link to the parent.
    const parent = task.parentId !== null ? oldTasks.find((p) => p.id === task.parentId) : undefined;
    if (parent && pageOf.get(parent.id) === pageId) return task;
    return { ...task, noteIds: [...task.noteIds, pageId] };
  });
  const blankPages = oldNotes.filter((n) => pageIds.has(n.id) && !keeps(n.id));
  if (blankPages.length > 0) repairs.push(`${blankPages.length} blank task pages left behind`);
  oldNotes = oldNotes.filter((n) => !pageIds.has(n.id) || keeps(n.id));

  // ---- Focuses: every track but the "free" one, which only ever meant
  // "no focus" for the timer.
  const liveNotes = new Set(oldNotes.map((n) => n.id));
  const focuses: Focus[] = [];
  for (const item of save.tracks) {
    const parsed = OldTrack.safeParse(item);
    if (!parsed.success) {
      skipped.push({ what: "focus", id: idOf(item), why: whyOf(parsed.error) });
      continue;
    }
    const track = parsed.data;
    if (track.kind === "free") {
      skipped.push({ what: "focus", id: track.id, why: 'the "free" track is not a focus' });
      continue;
    }
    if (focuses.some((f) => f.id === track.id)) {
      skipped.push({ what: "focus", id: track.id, why: "a second track with the same id" });
      continue;
    }
    // A track's own color wins; a metal's name (its own or as the color) becomes that metal's color.
    const named = track.color ?? track.metal;
    const noteId = track.noteId !== null && liveNotes.has(track.noteId) ? track.noteId : null;
    if (track.noteId !== null && noteId === null) repairs.push(`focus ${track.id}: its index note is gone`);
    focuses.push({
      id: track.id,
      name: track.name,
      color: named === null ? null : (METAL_COLORS[named] ?? named),
      // The mark it wore: its own sigil, or its metal's.
      icon: track.sigil ?? track.metal,
      sort: track.sort,
      noteId,
      archivedAt: track.archivedAt,
      createdAt: at,
    });
  }
  const focusIds = new Set(focuses.map((f) => f.id));

  // ---- Tasks onto focuses, with links to things that are gone cleared.
  const taskIds = new Set(linked.map((t) => t.id));
  let unfocused = 0;
  let clearedLinks = 0;
  let orphanedSteps = 0;
  const mapped: Task[] = linked.map((task) => {
    const { trackId, ...rest } = task;
    const focusId = trackId !== null && focusIds.has(trackId) ? trackId : null;
    if (trackId !== null && focusId === null) unfocused += 1;
    const parentId = rest.parentId !== null && taskIds.has(rest.parentId) && rest.parentId !== rest.id ? rest.parentId : null;
    if (rest.parentId !== null && parentId === null) orphanedSteps += 1;
    const noteLinks = rest.noteIds.filter((id) => liveNotes.has(id));
    const sourceNoteId = rest.sourceNoteId !== null && liveNotes.has(rest.sourceNoteId) ? rest.sourceNoteId : null;
    const recipeNoteId = rest.recipeNoteId !== null && liveNotes.has(rest.recipeNoteId) ? rest.recipeNoteId : null;
    clearedLinks +=
      rest.noteIds.length -
      noteLinks.length +
      (rest.sourceNoteId !== sourceNoteId ? 1 : 0) +
      (rest.recipeNoteId !== recipeNoteId ? 1 : 0);
    return { ...rest, focusId, parentId, noteIds: noteLinks, sourceNoteId, recipeNoteId };
  });
  if (unfocused > 0) repairs.push(`${unfocused} tasks were under the free track or a track that is gone; they now have no focus`);
  if (orphanedSteps > 0) repairs.push(`${orphanedSteps} steps pointed at a task that is gone; they are now tasks of their own`);
  if (clearedLinks > 0) repairs.push(`${clearedLinks} task links pointed at notes that are gone`);
  // Every step mirrors its root's focus, parked and archived stamps: the pile belongs to the family.
  const tasks = alignFamilies(mapped);

  // ---- Notes into a card and its text.
  let orphanedNotes = 0;
  const notes = oldNotes.map((old) => {
    const { body, ...card } = old;
    const parentId = card.parentId !== null && liveNotes.has(card.parentId) && card.parentId !== card.id ? card.parentId : null;
    if (card.parentId !== null && parentId === null) orphanedNotes += 1;
    return { card: { ...card, parentId }, markdown: body };
  });
  if (orphanedNotes > 0) repairs.push(`${orphanedNotes} notes were nested under a note that is gone; they now stand alone`);

  // The old app never dated a track. A focus is as old as the oldest thing
  // filed under it: its index note, or its first task.
  for (const focus of focuses) {
    const dates = [
      ...notes.filter((n) => n.card.id === focus.noteId).map((n) => n.card.createdAt),
      ...tasks.filter((t) => t.focusId === focus.id).map((t) => t.createdAt),
    ];
    if (dates.length > 0) focus.createdAt = Math.min(...dates);
  }

  // ---- Identities. A save from before they existed has none; the server
  // then starts with just the owner, as a new one does.
  const identities: Identity[] = [];
  for (const item of list(save.identities)) {
    const parsed = IdentitySchema.safeParse(item);
    if (!parsed.success) skipped.push({ what: "identity", id: idOf(item), why: whyOf(parsed.error) });
    else if (identities.some((i) => i.id === parsed.data.id)) skipped.push({ what: "identity", id: parsed.data.id, why: "a second identity with the same id" });
    else identities.push(parsed.data);
  }

  const presets = list(save.presets);
  return {
    focuses,
    notes,
    tasks,
    identities: alignIdentities(identities),
    skipped,
    repairs,
    dropped: {
      session: save.session !== null && save.session !== undefined,
      presets: presets.length,
      rules: presets.reduce<number>((n, preset) => n + list((preset as { rules?: unknown } | null)?.rules).length, 0),
    },
  };
}
