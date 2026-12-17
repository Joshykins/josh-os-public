import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applyOp, type CollectionName, type StoredFile } from "@josh-os/core";
import { filesDirFor } from "./config";
import { DocStore, type DocWrite } from "./db";
import { FileIndex } from "./files";
import { IdentityStore } from "./identities";
import { readOldSave, type Skipped } from "./oldData";

// Carries everything worth keeping out of the old app's database into
// this one's: tracks become focuses, notes become a card and its text,
// tasks stay tasks, identities keep their tokens, and files keep their
// ids so every link inside a note still works. The old database is only
// ever read.
//
// Run it with the server stopped: a running server would not see the new
// documents arrive, and would number its next write as if they had not.

export interface MigrateOptions {
  /** The old app's database file. */
  from: string;
  /** This app's database file; made if it is not there yet. */
  to: string;
  /** Where the old files are; `files` beside the old database unless said. */
  filesFrom?: string;
  /** Where files go; `files` beside the new database unless said. */
  filesTo?: string;
  /** Write over a target that already holds other documents. */
  force?: boolean;
}

/** How one kind of document fared. */
export interface Tally {
  /** Newly written. */
  added: number;
  /** Already in the target, and left exactly as it is. */
  kept: number;
  /** Written over (only with force). */
  replaced: number;
}

export interface MigrateReport {
  from: string;
  to: string;
  /** True when this same old save had already been brought into the target. */
  rerun: boolean;
  focuses: Tally;
  notes: Tally;
  tasks: Tally;
  identities: { carried: number; kept: number };
  files: {
    known: number;
    copied: number;
    /** Already where they need to be (the same folder, or copied earlier). */
    inPlace: number;
    /** Listed in the old database, but with no bytes on disk. */
    missing: { id: string; name: string }[];
    from: string;
    to: string;
  };
  skipped: Skipped[];
  repairs: string[];
  /** What the old database held that this app has no place for. */
  dropped: { session: boolean; presets: number; rules: number; pastSessions: number; ruleHits: number; noteRevisions: number };
}

/** The migration declined to run; the message says why and what to do. */
export class MigrationRefused extends Error {}

const SAFE_ID = /^[A-Za-z0-9_-]+$/;

export function migrate(options: MigrateOptions): MigrateReport {
  const from = path.resolve(options.from);
  const to = path.resolve(options.to);
  if (from === to) throw new MigrationRefused("--from and --to are the same file; the old database is never written to");
  if (!existsSync(from)) throw new MigrationRefused(`there is no database at ${from}`);

  // ---- Read the old database. Nothing is ever written to it.
  let json: string;
  let savedAt: number;
  let fileRows: StoredFile[] = [];
  const leftBehind = { pastSessions: 0, ruleHits: 0, noteRevisions: 0 };
  const old = new DatabaseSync(from, { readOnly: true });
  try {
    const tables = new Set(
      (old.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name),
    );
    if (!tables.has("snapshot")) throw new MigrationRefused(`${from} is not an old josh-os database (it has no saved state)`);
    const row = old.prepare("SELECT json, updated_at FROM snapshot WHERE id = 1").get() as
      | { json: string; updated_at: number }
      | undefined;
    if (!row) throw new MigrationRefused(`${from} holds no saved state yet; there is nothing to bring over`);
    json = row.json;
    savedAt = row.updated_at;
    const count = (table: string): number =>
      tables.has(table) ? (old.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n : 0;
    leftBehind.pastSessions = count("session_history");
    leftBehind.ruleHits = count("rule_hits");
    leftBehind.noteRevisions = count("note_revisions");
    if (tables.has("files")) {
      fileRows = (
        old.prepare("SELECT id, name, mime, size, created_at FROM files ORDER BY created_at, id").all() as unknown as {
          id: string;
          name: string;
          mime: string;
          size: number;
          created_at: number;
        }[]
      ).map((r) => ({ id: r.id, name: r.name, mime: r.mime, size: r.size, createdAt: r.created_at }));
    }
  } finally {
    old.close();
  }

  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new MigrationRefused(`the saved state in ${from} is not readable JSON`);
  }
  // The same old save must always give the same documents, so a focus
  // nothing else dates takes the time of the save itself, not "now".
  const library = readOldSave(raw, savedAt);
  if (!library) throw new MigrationRefused(`the saved state in ${from} is not a josh-os save`);
  // Names this exact old save, so running the same migration again is recognised.
  const fingerprint = createHash("sha256").update(json).digest("hex");

  // ---- The documents to write, each checked against this app's shapes.
  const skipped = [...library.skipped];
  const wanted: { kind: "focuses" | "notes" | "tasks"; write: DocWrite }[] = [];
  const want = (kind: "focuses" | "notes" | "tasks", what: Skipped["what"], collection: CollectionName, doc: { id: string }) => {
    const result = applyOp(collection, null, { id: doc.id, set: doc as Record<string, unknown> });
    if (!result.ok) {
      skipped.push({ what, id: doc.id, why: result.reason });
      return false;
    }
    wanted.push({ kind, write: { collection, id: doc.id, fields: result.fields, deleted: false } });
    return true;
  };
  for (const focus of library.focuses) want("focuses", "focus", "focus", focus);
  for (const note of library.notes) {
    // Every note gets its text document, even an empty one, so opening it never waits on nothing.
    if (want("notes", "note", "note", note.card)) {
      wanted.push({
        kind: "notes",
        write: {
          collection: "noteBody",
          id: note.card.id,
          fields: { id: note.card.id, markdown: note.markdown, editedAt: note.card.editedAt },
          deleted: false,
        },
      });
    }
  }
  for (const task of library.tasks) want("tasks", "task", "task", task);

  // ---- Write the new database.
  const filesFrom = path.resolve(options.filesFrom ?? filesDirFor(from));
  const filesTo = path.resolve(options.filesTo ?? filesDirFor(to));
  const report: MigrateReport = {
    from,
    to,
    rerun: false,
    focuses: { added: 0, kept: 0, replaced: 0 },
    notes: { added: 0, kept: 0, replaced: 0 },
    tasks: { added: 0, kept: 0, replaced: 0 },
    identities: { carried: 0, kept: 0 },
    files: { known: fileRows.length, copied: 0, inPlace: 0, missing: [], from: filesFrom, to: filesTo },
    skipped,
    repairs: library.repairs,
    dropped: { ...library.dropped, ...leftBehind },
  };

  const store = new DocStore(to);
  try {
    const db = store.database;
    const before = store.count();
    const cameFrom = (db.prepare("SELECT value FROM meta WHERE key = 'migratedFrom'").get() as { value: string } | undefined)
      ?.value;
    report.rerun = before > 0 && cameFrom === fingerprint;
    if (before > 0 && !report.rerun && !options.force) {
      throw new MigrationRefused(
        `${to} already holds ${before} documents that did not come from this old database. ` +
          "Nothing was changed. Point --to at a new file, or pass --force to write over what is there.",
      );
    }

    // Identities first, then the mark that says where this data came from,
    // then the documents: stopped halfway, running it again finishes the job.
    const identities = new IdentityStore(db);
    if ((!report.rerun || options.force) && library.identities.length > 0) {
      identities.replaceAll(library.identities);
      report.identities.carried = library.identities.length;
    } else {
      report.identities.kept = identities.all().length;
    }
    db.prepare("INSERT INTO meta (key, value) VALUES ('migratedFrom', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(
      fingerprint,
    );

    // A document already in the target is left alone — it may have been
    // edited, or deleted on purpose, since — unless force says otherwise.
    const writes: DocWrite[] = [];
    for (const { kind, write } of wanted) {
      const existing = store.get(write.collection, write.id);
      const counted = write.collection !== "noteBody";
      if (!existing) {
        writes.push(write);
        if (counted) report[kind].added += 1;
      } else if (options.force && (existing.deleted || JSON.stringify(existing.fields) !== JSON.stringify(write.fields))) {
        writes.push(write);
        if (counted) report[kind].replaced += 1;
      } else if (counted) {
        report[kind].kept += 1;
      }
    }
    store.write(writes);

    // ---- Files: what each one is called, then its bytes.
    const index = new FileIndex(db);
    for (const file of fileRows) {
      if (!SAFE_ID.test(file.id)) {
        report.files.missing.push({ id: file.id, name: file.name });
        continue;
      }
      if (!index.get(file.id)) index.record(file);
      const source = path.join(filesFrom, file.id);
      const target = path.join(filesTo, file.id);
      if (isFile(target) && (filesFrom === filesTo || !isFile(source) || statSync(target).size === statSync(source).size)) {
        report.files.inPlace += 1;
      } else if (isFile(source)) {
        mkdirSync(filesTo, { recursive: true });
        copyFileSync(source, target);
        report.files.copied += 1;
      } else {
        report.files.missing.push({ id: file.id, name: file.name });
      }
    }
  } finally {
    store.close();
  }
  return report;
}

function isFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/** The short summary printed after a migration. */
export function formatReport(report: MigrateReport): string {
  const tally = (t: Tally): string =>
    [t.added > 0 && `${t.added} added`, t.replaced > 0 && `${t.replaced} written over`, t.kept > 0 && `${t.kept} already there`]
      .filter(Boolean)
      .join(", ") || "none";
  const { files, dropped } = report;
  const sameFolder = files.from === files.to;
  const fileWords =
    files.known === 0
      ? "none"
      : [
          `${files.known} known`,
          files.copied > 0 && `${files.copied} copied to ${files.to}`,
          files.inPlace > 0 && `${files.inPlace} ${sameFolder ? `left in place in ${files.to}` : "already copied"}`,
          files.missing.length > 0 && `${files.missing.length} missing`,
        ]
          .filter(Boolean)
          .join(", ");
  const lines = [
    `${report.rerun ? "Already migrated; checked again" : "Migrated"}: ${report.from} -> ${report.to}`,
    `  focuses     ${tally(report.focuses)}`,
    `  notes       ${tally(report.notes)}`,
    `  tasks       ${tally(report.tasks)}`,
    `  identities  ${report.identities.carried > 0 ? `${report.identities.carried} carried over` : `${report.identities.kept} left as they are`}`,
    `  files       ${fileWords}`,
    "Left behind (this app has no place for them): " +
      [
        dropped.session && "1 running session",
        `${dropped.presets} presets`,
        `${dropped.rules} rules`,
        `${dropped.pastSessions} past sessions`,
        `${dropped.ruleHits} rule hits`,
        `${dropped.noteRevisions} note revisions`,
      ]
        .filter(Boolean)
        .join(", "),
  ];
  if (report.skipped.length > 0) {
    lines.push(`Skipped (${report.skipped.length}):`);
    for (const skip of report.skipped) lines.push(`  ${skip.what} ${skip.id ?? "(no id)"}: ${skip.why}`);
  }
  if (report.repairs.length > 0) {
    lines.push("Tidied on the way:");
    for (const repair of report.repairs) lines.push(`  ${repair}`);
  }
  for (const file of files.missing) lines.push(`Missing file: ${file.id} (${file.name}) — listed in the old database, no bytes in ${files.from}`);
  return lines.join("\n");
}
