import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { WORKSPACES, workspaceIds, type Scope, type VaultEnvelope, type Workspace } from "@josh-os/core";
import { CheckIcon, CopyIcon, DownloadIcon, LockIcon, NotesIcon, PencilIcon, PlusIcon, SearchIcon, TrashIcon, VaultIcon } from "../ui/icons";
import { VaultError } from "./api";
import { generatePassword } from "./crypto";
import { filteredItems, kinds, newItem, newProject, projectError, splitList, type Contents, type Item, type Project } from "./model";

export function Copy({ value, label }: { value: string; label: string }) {
  const [status, setStatus] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setStatus(""), 2200);
    return () => clearTimeout(timer);
  }, [status]);
  return (
    <button type="button" className="vault-copy" title={`Copy ${label}`} aria-label={`Copy ${label}`} onClick={async () => {
      try {
        await navigator.clipboard.writeText(value);
        setStatus("Copied");
      } catch { setStatus("Copy failed"); }
    }}>
      {status === "Copied" ? <CheckIcon size={17} /> : <CopyIcon size={17} />}
      {status && <span role="status">{status}</span>}
    </button>
  );
}

function backup(envelope: VaultEnvelope) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(envelope)], { type: "application/json" }));
  link.download = `josh-os-vault-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
}

interface Props {
  scope: Scope;
  data: Contents;
  envelope: VaultEnvelope;
  save: (contents: Contents) => Promise<void>;
  lock: () => void;
}

type Editor = { item: Item; editing: boolean } | { project: Project };

export function Library({ scope, data, envelope, save, lock }: Props) {
  const [selection, setSelection] = useState("");
  const [environment, setEnvironment] = useState("");
  const [query, setQuery] = useState("");
  const [editor, setEditor] = useState<Editor>();
  const scopes = scope === "all" ? workspaceIds : [scope];
  const project = data.projects.find(p => p.id === selection);
  const results = filteredItems(data, scope, selection, environment, query);
  function select(id: string) {
    setSelection(id);
    setEnvironment("");
    setQuery("");
  }
  function add() {
    setEditor({ item: newItem(scope, project, environment), editing: true });
  }
  const title = project?.name ?? "All items";
  return (
    <>
      <header className="vault-head">
        <h1>Vault</h1>
        <button className="btn" onClick={() => backup(envelope)} title="Download encrypted backup of all workspaces">
          <DownloadIcon size={17} />Backup
        </button>
        <button className="btn" onClick={lock}><LockIcon size={16} />Lock</button>
        <button className="btn btn-primary" onClick={add}><PlusIcon size={17} />New item</button>
      </header>
      <div className="vault-grid">
        <aside className="vault-side">
          <button aria-pressed={!selection} onClick={() => select("")}><VaultIcon size={18} />All items
            <span className="count">{data.items.filter(i => scopes.includes(i.workspace)).length}</span>
          </button>
          {scopes.map(id => (
            <section key={id}>
              <h2><i className={`workspace-dot ws-${id}`} />{WORKSPACES[id]}
                <button title="Add project" aria-label={`Add project to ${WORKSPACES[id]}`} onClick={() => setEditor({ project: newProject(id) })}>
                  <PlusIcon size={17} />
                </button>
              </h2>
              {data.projects.filter(p => p.workspace === id).map(p => (
                <button key={p.id} aria-pressed={selection === p.id} onClick={() => select(p.id)}>
                  <span>{p.name}</span><span className="count">{data.items.filter(i => i.project === p.id).length}</span>
                </button>
              ))}
            </section>
          ))}
          <button className="vault-add" onClick={() => setEditor({ project: newProject(scope) })}><PlusIcon size={17} />New project</button>
        </aside>
        <section className="glass vault-results">
          <header>
            <div className="vault-line">
              <h2>{title}</h2>
              {project && <button className="btn" onClick={() => setEditor({ project })}><PencilIcon size={16} />Edit project</button>}
            </div>
            {project && <p className="hint">{project.repos.join(" · ") || "No repositories mapped"}</p>}
            <div className="vault-tools">
              <label><SearchIcon size={18} />
                <input type="search" aria-label="Search Vault" placeholder="Search Vault" autoComplete="off" spellCheck={false}
                  value={query} onChange={e => setQuery(e.target.value)} />
              </label>
              {project && project.environments.length > 0 && <select value={environment} aria-label="Filter environment" onChange={e => setEnvironment(e.target.value)}>
                <option value="">All environments</option>
                {project.environments.map(e => <option key={e}>{e}</option>)}
              </select>}
            </div>
          </header>
          {results.map(item => {
            const group = data.projects.find(p => p.id === item.project);
            return (
              <div key={item.id} className="vault-row">
                <button onClick={() => setEditor({ item, editing: false })}>
                  <span className="vault-type">{item.kind === "Secure note" ? <NotesIcon /> : <LockIcon />}</span>
                  <span><strong>{item.name}</strong><small>{[item.kind, item.username].filter(Boolean).join(" · ")}</small></span>
                  <span className="vault-location"><i className={`workspace-dot ws-${item.workspace}`} />
                    {[WORKSPACES[item.workspace], group?.name, item.environment].filter(Boolean).join(" / ")}
                  </span>
                </button>
                <Copy value={item.secret} label={item.name} />
              </div>
            );
          })}
          {!results.length && <div className="vault-empty">
            <VaultIcon size={34} />
            <h3>{query || environment ? "No matching items" : "No items yet"}</h3>
            {query || environment ? <button className="vault-link" onClick={() => select(selection)}>Clear filters</button> :
              <><p>Save a login, API key, or secure note.</p><button className="vault-link" onClick={add}>Add an item</button></>}
          </div>}
        </section>
      </div>
      <p className="hint">Locks when you leave Vault, after 5 minutes idle, or after 30 seconds in the background. Backups include all workspaces.</p>
      {editor && <EditorDialog initial={editor} data={data} close={() => setEditor(undefined)} save={async next => {
        await save(next);
        if ("project" in editor) {
          const updated = next.projects.find(p => p.id === editor.project.id);
          select(updated?.id ?? "");
        } else select(selection && next.items.find(i => i.id === editor.item.id)?.project === selection ? selection : "");
        setEditor(undefined);
      }} />}
    </>
  );
}

function WorkspaceField({ value, change, disabled }: { value: Workspace; change: (id: Workspace) => void; disabled?: boolean }) {
  return <label>Workspace<select value={value} disabled={disabled} onChange={e => change(e.target.value as Workspace)}>
    {workspaceIds.map(id => <option key={id} value={id}>{WORKSPACES[id]}</option>)}
  </select></label>;
}

function EditorDialog({ initial, data, save, close }: { initial: Editor; data: Contents; save: Props["save"]; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [editor, setEditor] = useState(initial);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [visible, setVisible] = useState(false);
  const hadNotes = "item" in initial && !!initial.item.notes;
  const item = "item" in editor ? editor.item : null;
  const project = "project" in editor ? editor.project : null;
  const editing = !("item" in editor) || editor.editing;
  const exists = item ? data.items.some(i => i.id === item.id) : data.projects.some(p => p.id === project?.id);
  const used = project && data.items.some(i => i.project === project.id);
  const kind = project ? "project" : "item";
  const title = deleting ? `Delete ${kind}?` : editing ? `${exists ? "Edit" : "New"} ${kind}` : item!.name;
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    let next: Contents;
    if (item) {
      const items = data.items.filter(i => i.id !== item.id);
      if (!deleting) {
        if (!item.name.trim() || !item.secret) return setError("Enter a name and secret.");
        items.push({ ...item, name: item.name.trim() });
      }
      next = { ...data, items };
    } else if (project) {
      if (deleting && used) return setError("Move the items out of this project first.");
      const projects = data.projects.filter(p => p.id !== project.id);
      if (!deleting) {
        const updated = { ...project, name: project.name.trim(), repos: splitList(String(form.get("repos"))),
          environments: splitList(String(form.get("environments"))) };
        const message = projectError(data, updated);
        if (message) return setError(message);
        projects.push(updated);
      }
      next = { ...data, projects };
    } else return;
    setError("");
    setBusy(true);
    try {
      await save(next);
    } catch (err) {
      setError(err instanceof VaultError ? err.message : "Save not confirmed. Check your connection and reopen Vault.");
      setBusy(false);
    }
  }

  const update = (patch: Partial<Item>) => setEditor({ item: { ...item!, ...patch }, editing: true });
  const group = data.projects.find(p => p.id === item?.project);
  const toggle = <button className="vault-link" type="button" onClick={() => setVisible(!visible)}>{visible ? "Hide" : "Reveal"}</button>;
  return (
    <dialog ref={dialog} className="glass vault-dialog" aria-labelledby="vault-title"
      onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
      <div className="vault-line">
        <h2 id="vault-title">{title}</h2>
        <button type="button" disabled={busy} aria-label="Close" onClick={close}>×</button>
      </div>
      {item && !editing ? (
        <>
          <p className="hint">{[WORKSPACES[item.workspace], group?.name, item.environment, item.kind].filter(Boolean).join(" / ")}</p>
          {item.url && <Detail label="Website or host">{item.url}</Detail>}
          {item.username && <Detail label="Username">{item.username} <Copy label="username" value={item.username} /></Detail>}
          <Detail label="Secret">{visible ? <code>{item.secret}</code> : "••••••••••••"}{toggle}<Copy label="secret" value={item.secret} /></Detail>
          {item.notes && <Detail label="Notes">{visible ? item.notes : "••••••••"}</Detail>}
          <button className="btn btn-primary btn-wide" onClick={() => { setVisible(false); update({}); }}><PencilIcon size={16} />Edit item</button>
        </>
      ) : (
        <form autoComplete="off" spellCheck={false} onSubmit={submit}>
          <fieldset disabled={busy}>
            {deleting ? <p>This permanently removes “{item?.name ?? project?.name}” from Vault on all devices.</p> :
              project ? <>
                <WorkspaceField value={project.workspace} disabled={exists} change={workspace => setEditor({ project: { ...project, workspace } })} />
                <label>Project name<input autoFocus required value={project.name} onChange={e => setEditor({ project: { ...project, name: e.target.value } })} /></label>
                <label>Repositories<textarea name="repos" rows={3} defaultValue={project.repos.join("\n")} placeholder="github.com/company/repo" /></label>
                <p className="hint">One name or Git remote per line. Use full remotes for repos with the same name.</p>
                <label>Environments<input name="environments" defaultValue={project.environments.join(", ")} /></label>
                <p className="hint">Separate names with commas. {used ? "Move all items out before deleting this project." : ""}</p>
              </> : item && <>
                <div className="vault-pair">
                  <label>Name<input required autoFocus value={item.name} onChange={e => update({ name: e.target.value })} /></label>
                  <label>Type<select value={item.kind} onChange={e => update({ kind: e.target.value as Item["kind"] })}>
                    {kinds.map(k => <option key={k}>{k}</option>)}
                  </select></label>
                </div>
                <div className="vault-pair">
                  <WorkspaceField value={item.workspace} change={workspace => update({ workspace, project: "", environment: "" })} />
                  <label>Project<select value={item.project} onChange={e => update({ project: e.target.value, environment: "" })}>
                    <option value="">Workspace-wide</option>
                    {data.projects.filter(p => p.workspace === item.workspace).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select></label>
                </div>
                {group && <label>Environment<select value={item.environment} onChange={e => update({ environment: e.target.value })}>
                  <option value="">All environments</option>
                  {group.environments.map(name => <option key={name}>{name}</option>)}
                </select></label>}
                {item.kind !== "Secure note" && <div className="vault-pair">
                  <label>Username or email<input autoCapitalize="none" value={item.username} onChange={e => update({ username: e.target.value })} /></label>
                  <label>Website or host<input autoCapitalize="none" value={item.url} onChange={e => update({ url: e.target.value })} /></label>
                </div>}
                <div className="vault-line">
                  <label htmlFor="vault-secret">{item.kind === "Login" ? "Password" : "Secret"}</label>
                  {item.kind === "Login" && <button className="vault-link" type="button" onClick={() => {
                    if (!item.secret || window.confirm("Replace the current password in this draft?")) update({ secret: generatePassword() });
                  }}>Generate</button>}
                  {toggle}
                </div>
                {visible ?
                  <textarea id="vault-secret" rows={item.kind === "Login" ? 2 : 4} required autoComplete="off"
                    autoCorrect="off" autoCapitalize="none" value={item.secret} onChange={e => update({ secret: e.target.value })} /> :
                  <input id="vault-secret" type="password" autoComplete="off" autoCapitalize="none"
                    value={item.secret.includes("\n") ? "" : item.secret}
                    placeholder={item.secret.includes("\n") ? "Multiline secret · Reveal to edit" : "Type or paste a secret"}
                    readOnly={item.secret.includes("\n")}
                    onPaste={event => {
                      if (event.currentTarget.readOnly) return;
                      const pasted = event.clipboardData.getData("text/plain");
                      if (/[\r\n]/.test(pasted)) {
                        event.preventDefault();
                        update({ secret: pasted.replace(/\r\n?/g, "\n") });
                      }
                    }}
                    onChange={e => update({ secret: e.target.value })} />}
                {(!hadNotes || visible || !exists) ?
                  <label>Notes<textarea rows={2} value={item.notes} onChange={e => update({ notes: e.target.value })} /></label> :
                  <p className="hint">Reveal to view or edit saved notes.</p>}
              </>}
            {error && <p role="alert" className="error">{error}</p>}
            <footer>
              {exists && !deleting && !used && <button className="btn vault-danger" type="button" onClick={() => { setDeleting(true); setError(""); }}>
                <TrashIcon size={16} />Delete
              </button>}
              <button className="btn" type="button" onClick={close}>Cancel</button>
              <button className={deleting ? "btn vault-delete" : "btn btn-primary"} type="submit">
                {busy ? "Saving…" : deleting ? "Confirm delete" : `Save ${kind}`}
              </button>
            </footer>
          </fieldset>
        </form>
      )}
    </dialog>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return <div className="vault-detail"><h3>{label}</h3><div>{children}</div></div>;
}
