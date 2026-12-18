import { workspaceIds, type Scope, type Workspace } from "@kaizen/core";

export const kinds = ["Login", "API key", "Token", "SSH key", "Database", "Secure note", "Other"] as const;
export interface Item {
  id: string;
  name: string;
  kind: typeof kinds[number];
  workspace: Workspace;
  project: string;
  environment: string;
  username: string;
  url: string;
  secret: string;
  notes: string;
}

export interface Project {
  id: string;
  workspace: Workspace;
  name: string;
  repos: string[];
  environments: string[];
}

export interface Contents {
  projects: Project[];
  items: Item[];
}

export function newProject(scope: Scope): Project {
  return {
    id: crypto.randomUUID(), name: "", workspace: scope === "all" ? "personal" : scope,
    repos: [], environments: ["Development", "Staging", "Production"],
  };
}

export function initialContents(): Contents {
  return {
    projects: ["kaizen-public"].map(name => ({ ...newProject("personal"), name, repos: [name] })),
    items: [],
  };
}

export function newItem(scope: Scope, project?: Project, environment = ""): Item {
  return {
    id: crypto.randomUUID(), name: "", kind: "Login", secret: "", notes: "", username: "", url: "",
    workspace: project?.workspace ?? (scope === "all" ? "personal" : scope),
    project: project?.id ?? "", environment,
  };
}

export function splitList(text: string): string[] {
  return [...new Set(text.split(/[,\n]/).map(name => name.trim()).filter(Boolean))];
}

// A bare repo name is a local alias, never an implicit match for every org.
export function repoKey(repo: string): string {
  return repo.trim().replace(/^git@([^:]+):/, "$1/").replace(/^https?:\/\//, "")
    .replace(/\/$/, "").replace(/\.git$/, "").toLowerCase();
}

export function projectError(data: Contents, project: Project): string | null {
  if (!project.name.trim()) return "Name this project.";
  const others = data.projects.filter(p => p.id !== project.id);
  if (others.some(p => p.workspace === project.workspace && p.name.toLowerCase() === project.name.trim().toLowerCase()))
    return "A project with this name already exists in this workspace.";
  const keys = project.repos.map(repoKey);
  if (keys.some(key => !key || /[\s@?#:]/.test(key))) return "Use a repository name or remote without credentials or query parameters.";
  if (new Set(keys).size !== keys.length || others.some(p => p.repos.some(repo => keys.includes(repoKey(repo)))))
    return "A repository can only be mapped once. Use the full remote to distinguish organizations.";
  if (data.items.some(i => i.project === project.id && i.environment && !project.environments.includes(i.environment)))
    return "Move items out of an environment before removing or renaming it.";
  return null;
}

export function filteredItems(data: Contents, scope: Scope, project: string, environment: string, query: string) {
  const projects = new Map(data.projects.map(p => [p.id, p]));
  const search = query.trim().toLowerCase();
  return data.items.filter(item => {
    if (scope !== "all" && item.workspace !== scope) return false;
    if (project && item.project !== project) return false;
    if (environment && item.environment !== environment) return false;
    const p = projects.get(item.project);
    return [item.name, item.username, item.kind, item.url, item.environment, item.workspace, p?.name, ...(p?.repos ?? [])]
      .some(value => value?.toLowerCase().includes(search));
  }).sort((a, b) => a.name.localeCompare(b.name));
}

// Only accept authenticated v1 data in the expected shape, including on restore.
export function validContents(data: Contents): boolean {
  const strings = (...fields: unknown[]) => fields.every(field => typeof field === "string");
  const list = (value: unknown) => Array.isArray(value) && value.every(v => typeof v === "string");
  if (!Array.isArray(data?.projects) || !Array.isArray(data.items)) return false;
  const projects = new Map(data.projects.map(p => [p.id, p]));
  return projects.size === data.projects.length && new Set(data.items.map(i => i.id)).size === data.items.length &&
    data.projects.every(p => strings(p.id, p.name) && p.id && p.name.trim() && workspaceIds.includes(p.workspace) &&
      list(p.repos) && list(p.environments)) &&
    data.items.every(i => {
      const p = projects.get(i.project);
      return strings(i.id, i.name, i.username, i.secret, i.url, i.notes, i.project, i.environment) && i.id && i.name.trim() &&
        kinds.includes(i.kind) && workspaceIds.includes(i.workspace) &&
        (i.project ? p?.workspace === i.workspace && (!i.environment || p.environments.includes(i.environment)) : !i.environment);
    });
}
