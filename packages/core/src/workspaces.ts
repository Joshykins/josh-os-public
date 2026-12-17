import type { Note } from "./schema";

export const WORKSPACES = { personal: "Personal", studio: "Studio", work: "Work" } as const;
export type Workspace = keyof typeof WORKSPACES;
export type Scope = Workspace | "all";
export const workspaceIds = Object.keys(WORKSPACES) as Workspace[];

export function rootWorkspace(note: Note): Workspace {
  return note.studio ? "studio" : note.workspace ?? "personal";
}

/** Inherit only down a note tree. Broken or circular ancestry stays visible in Personal. */
export function noteWorkspaces(notes: readonly Note[]): Map<string, Workspace> {
  const children = new Map<string, string[]>();
  const result = new Map<string, Workspace>();
  for (const note of notes) {
    if (note.parentId === null) result.set(note.id, rootWorkspace(note));
    else {
      const siblings = children.get(note.parentId) ?? [];
      siblings.push(note.id);
      children.set(note.parentId, siblings);
    }
  }
  for (const [id, workspace] of result) {
    for (const child of children.get(id) ?? []) result.set(child, workspace);
  }
  for (const note of notes) if (!result.has(note.id)) result.set(note.id, "personal");
  return result;
}

export function inWorkspace(notes: readonly Note[], scope: Scope): readonly Note[] {
  if (scope === "all") return notes;
  const membership = noteWorkspaces(notes);
  return notes.filter(note => membership.get(note.id) === scope);
}
