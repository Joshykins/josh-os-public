import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { newId, type Origin } from "@josh-os/core";
import { same } from "./auth";

/**
 * Who writes here: the person, an AI agent writing through the MCP, or a
 * device (the phone) reporting what it sees. Everything made or edited is
 * stamped with one. An agent's or device's token is what it presents as a
 * bearer, and is what ties its writes to it.
 *
 * Identities hold secrets (the tokens), so they live in their own table
 * on the server and are never sent to devices.
 */
export interface Identity {
  id: string;
  name: string;
  kind: "person" | "agent" | "device";
  /** The mark it wears; null means its kind's own. */
  sigil: string | null;
  /** A metal name or a CSS color; null means its kind's own. */
  color: string | null;
  /** The MCP bearer token; null for an identity that never writes from outside. */
  token: string | null;
  /** The identity the owner's own secret writes as. Exactly one. */
  self: boolean;
  createdAt: number;
}

export const IdentitySchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["person", "agent", "device"]),
  sigil: z.string().nullable().default(null),
  color: z.string().nullable().default(null),
  token: z.string().nullable().default(null),
  self: z.boolean().default(false),
  createdAt: z.number().default(0),
}) satisfies z.ZodType<Identity>;

const METALS = ["gold", "silver", "iron", "mercury", "copper", "tin", "lead"];
const KIND_DEFAULTS: Record<Identity["kind"], { sigil: string; metal: string }> = {
  person: { sigil: "star", metal: "gold" },
  agent: { sigil: "quicksilver", metal: "mercury" },
  device: { sigil: "iron", metal: "iron" },
};

/** The sigil an identity wears: its own, or its kind's. */
export function identitySigil(identity: Pick<Identity, "kind" | "sigil">): string {
  return identity.sigil ?? KIND_DEFAULTS[identity.kind].sigil;
}

/** The CSS color an identity paints with: a metal's token, or its own color as given. */
export function identityColorCss(identity: Pick<Identity, "kind" | "color">): string {
  const color = identity.color ?? KIND_DEFAULTS[identity.kind].metal;
  return METALS.includes(color) ? `var(--ld-${color})` : color;
}

/** What an identity stamps on the things it makes, on the named surface. */
export function originOf(identity: Identity, via: string, host: string | null = null): Origin {
  return {
    author: identity.kind === "person" ? identity.name : null,
    agent: identity.kind === "agent" ? identity.name : null,
    // A device is where something came from, not who wrote it.
    host: identity.kind === "device" ? identity.name : host,
    via,
    identityId: identity.id,
  };
}

/** A fresh MCP bearer token: long and unguessable. */
export function newToken(): string {
  return `${newId()}${newId()}`;
}

/**
 * Keeps an identity list sane: exactly one self (the first marked, or the
 * first person, or the first at all), every agent and device with a
 * token, and no two sharing a token.
 */
export function alignIdentities(identities: Identity[]): Identity[] {
  const selfId =
    identities.find((i) => i.self)?.id ?? identities.find((i) => i.kind === "person")?.id ?? identities[0]?.id ?? null;
  const seen = new Set<string>();
  return identities.map((i) => {
    let token = i.token;
    if (i.kind !== "person" && (token === null || seen.has(token))) token = newToken();
    if (token !== null) seen.add(token);
    const self = i.id === selfId;
    return i.self === self && i.token === token ? i : { ...i, self, token };
  });
}

interface Row {
  id: string;
  name: string;
  kind: string;
  sigil: string | null;
  color: string | null;
  token: string | null;
  self: number;
  created_at: number;
}

/** The identities table. Small, so it is held in memory and re-read after a write. */
export class IdentityStore {
  private list: Identity[];

  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS identities (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        sigil TEXT,
        color TEXT,
        token TEXT,
        self INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL DEFAULT 0
      );
    `);
    this.list = this.read();
  }

  all(): Identity[] {
    return this.list;
  }

  byId(id: string | null): Identity | null {
    return id === null ? null : (this.list.find((i) => i.id === id) ?? null);
  }

  /** The identity the owner's own secret writes as; null until one exists. */
  self(): Identity | null {
    return this.list.find((i) => i.self) ?? null;
  }

  /** The identity carrying a token; null for an unknown or empty token. */
  byToken(token: string | null): Identity | null {
    if (token === null || token === "") return null;
    // Check every one, so the time taken says nothing about which matched.
    let found: Identity | null = null;
    for (const identity of this.list) {
      if (identity.token !== null && same(identity.token, token)) found = identity;
    }
    return found;
  }

  /** A brand-new server starts with one identity: the owner. */
  ensureSelf(at: number = Date.now()): void {
    if (this.list.length > 0) return;
    this.replaceAll([
      { id: newId(), name: "Owner", kind: "person", sigil: "star", color: "gold", token: null, self: true, createdAt: at },
    ]);
  }

  /** Adds one identity, or replaces the one with its id. Returns it as saved (token filled in). */
  upsert(identity: Identity): Identity {
    const others = this.list.filter((i) => i.id !== identity.id);
    this.replaceAll([...others, identity]);
    return this.byId(identity.id)!;
  }

  /** Swaps the whole list (kept sane on the way in). */
  replaceAll(identities: Identity[]): void {
    const next = alignIdentities(identities);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.exec("DELETE FROM identities");
      const insert = this.db.prepare(
        "INSERT INTO identities (id, name, kind, sigil, color, token, self, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const i of next) insert.run(i.id, i.name, i.kind, i.sigil, i.color, i.token, i.self ? 1 : 0, i.createdAt);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.list = this.read();
  }

  private read(): Identity[] {
    const rows = this.db
      .prepare("SELECT id, name, kind, sigil, color, token, self, created_at FROM identities ORDER BY created_at, id")
      .all() as unknown as Row[];
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      kind: row.kind === "agent" || row.kind === "device" ? row.kind : "person",
      sigil: row.sigil,
      color: row.color,
      token: row.token,
      self: row.self === 1,
      createdAt: row.created_at,
    }));
  }
}
