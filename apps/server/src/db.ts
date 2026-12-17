import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { CollectionName, StoredDoc } from "@josh-os/core";

interface DocRow {
  collection: string;
  id: string;
  fields: string;
  rev: number;
  deleted: number;
}

export interface DocWrite {
  collection: CollectionName;
  id: string;
  fields: Record<string, unknown>;
  deleted: boolean;
}

/**
 * One row per document. Every write takes the next change number (`rev`),
 * so "what changed since N" is a single indexed range read.
 */
export class DocStore {
  private readonly db: DatabaseSync;
  private readonly getDoc: StatementSync;
  private readonly putDoc: StatementSync;
  private readonly setMeta: StatementSync;
  private currentRev: number;
  readonly dbId: string;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS docs (
        collection TEXT NOT NULL,
        id TEXT NOT NULL,
        fields TEXT NOT NULL,
        rev INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (collection, id)
      );
      CREATE INDEX IF NOT EXISTS docs_by_rev ON docs (rev);
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    this.getDoc = this.db.prepare("SELECT collection, id, fields, rev, deleted FROM docs WHERE collection = ? AND id = ?");
    this.putDoc = this.db.prepare(`
      INSERT INTO docs (collection, id, fields, rev, deleted) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (collection, id) DO UPDATE SET fields = excluded.fields, rev = excluded.rev, deleted = excluded.deleted
    `);
    this.setMeta = this.db.prepare(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    );

    const readMeta = this.db.prepare("SELECT value FROM meta WHERE key = ?");
    const storedId = readMeta.get("dbId") as { value: string } | undefined;
    this.dbId = storedId?.value ?? randomUUID();
    if (!storedId) this.setMeta.run("dbId", this.dbId);
    const storedRev = readMeta.get("rev") as { value: string } | undefined;
    this.currentRev = storedRev ? Number(storedRev.value) : 0;
  }

  get rev(): number {
    return this.currentRev;
  }

  /**
   * The database itself, for the few server-only tables that sit beside the
   * documents (the file index, identities). Those never sync to devices.
   */
  get database(): DatabaseSync {
    return this.db;
  }

  get(collection: CollectionName, id: string): StoredDoc | null {
    const row = this.getDoc.get(collection, id) as DocRow | undefined;
    return row ? toDoc(row) : null;
  }

  /** Every document in a collection that has not been deleted. */
  list(collection: CollectionName): StoredDoc[] {
    const rows = this.db
      .prepare("SELECT collection, id, fields, rev, deleted FROM docs WHERE collection = ? AND deleted = 0")
      .all(collection) as unknown as DocRow[];
    return rows.map(toDoc);
  }

  /** How many documents this database holds, markers for deleted ones included. */
  count(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM docs").get() as { n: number }).n;
  }

  /** Every document in the given collections that changed after `rev`, oldest change first. */
  since(rev: number, collections: readonly CollectionName[]): StoredDoc[] {
    if (collections.length === 0) return [];
    const marks = collections.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `SELECT collection, id, fields, rev, deleted FROM docs WHERE rev > ? AND collection IN (${marks}) ORDER BY rev`,
      )
      .all(rev, ...collections) as unknown as DocRow[];
    return rows.map(toDoc);
  }

  /** Saves a batch as one all-or-nothing step, giving each document the next change number. */
  write(writes: readonly DocWrite[]): StoredDoc[] {
    if (writes.length === 0) return [];
    const saved: StoredDoc[] = [];
    let rev = this.currentRev;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const write of writes) {
        rev += 1;
        this.putDoc.run(write.collection, write.id, JSON.stringify(write.fields), rev, write.deleted ? 1 : 0);
        saved.push({ ...write, rev });
      }
      this.setMeta.run("rev", String(rev));
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.currentRev = rev;
    return saved;
  }

  close(): void {
    this.db.close();
  }
}

function toDoc(row: DocRow): StoredDoc {
  return {
    collection: row.collection as CollectionName,
    id: row.id,
    fields: JSON.parse(row.fields) as Record<string, unknown>,
    rev: row.rev,
    deleted: row.deleted === 1,
  };
}
