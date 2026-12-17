import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EAGER_COLLECTIONS } from "@josh-os/core";
import { DocStore } from "./db";
import { alignIdentities, identityColorCss, identitySigil, IdentityStore, originOf, type Identity } from "./identities";

const person = (more: Partial<Identity> = {}): Identity => ({
  id: "josh",
  name: "Josh",
  kind: "person",
  sigil: null,
  color: null,
  token: null,
  self: true,
  createdAt: 1,
  ...more,
});
const agent = (more: Partial<Identity> = {}): Identity =>
  person({ id: "claude", name: "Claude", kind: "agent", token: "claude-token", self: false, createdAt: 2, ...more });

describe("identities", () => {
  it("starts a new server with just the owner, once", () => {
    const store = new DocStore(":memory:");
    const identities = new IdentityStore(store.database);
    expect(identities.all()).toEqual([]);
    expect(identities.self()).toBeNull();
    identities.ensureSelf(5);
    expect(identities.all()).toMatchObject([{ name: "Owner", kind: "person", self: true, token: null, createdAt: 5 }]);
    const id = identities.self()!.id;
    identities.ensureSelf(9);
    expect(identities.all()).toHaveLength(1);
    expect(identities.self()!.id).toBe(id);
    store.close();
  });

  it("finds an identity by its token, and never by an empty or missing one", () => {
    const store = new DocStore(":memory:");
    const identities = new IdentityStore(store.database);
    identities.replaceAll([person(), agent()]);
    expect(identities.byToken("claude-token")?.id).toBe("claude");
    expect(identities.byToken("claude-toke")).toBeNull();
    expect(identities.byToken("")).toBeNull();
    expect(identities.byToken(null)).toBeNull();
    expect(identities.byId("josh")?.name).toBe("Josh");
    expect(identities.byId(null)).toBeNull();
    store.close();
  });

  it("keeps them in the database, in a table of their own that devices never receive", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "josh-os-ident-"));
    const file = path.join(dir, "db.sqlite");
    const first = new DocStore(file);
    new IdentityStore(first.database).replaceAll([person(), agent()]);
    // Nothing about them is a document, so sync has nothing to send.
    expect(first.count()).toBe(0);
    expect(first.since(0, EAGER_COLLECTIONS)).toEqual([]);
    first.close();

    const second = new DocStore(file);
    const again = new IdentityStore(second.database);
    expect(again.all().map((i) => i.id)).toEqual(["josh", "claude"]);
    expect(again.byToken("claude-token")?.name).toBe("Claude");
    second.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps the list sane: one self, every agent with a token, no token shared", () => {
    const aligned = alignIdentities([
      person({ self: false }),
      agent({ token: null }),
      agent({ id: "other", token: "same" }),
      agent({ id: "twin", token: "same" }),
    ]);
    expect(aligned.filter((i) => i.self).map((i) => i.id)).toEqual(["josh"]);
    const tokens = aligned.filter((i) => i.kind === "agent").map((i) => i.token);
    expect(tokens.every((token) => typeof token === "string" && token.length > 20 || token === "same")).toBe(true);
    expect(new Set(tokens).size).toBe(3);
    // A list already in line comes back as the same objects.
    const fine = [person(), agent()];
    expect(alignIdentities(fine)[0]).toBe(fine[0]);
  });

  it("stamps what it makes, and wears its kind's mark unless it has its own", () => {
    expect(originOf(person(), "mcp", "host-1")).toEqual({ author: "Josh", agent: null, host: "host-1", via: "mcp", identityId: "josh" });
    expect(originOf(agent(), "pipeline")).toEqual({ author: null, agent: "Claude", host: null, via: "pipeline", identityId: "claude" });
    expect(identitySigil(person())).toBe("star");
    expect(identitySigil(agent())).toBe("quicksilver");
    expect(identitySigil(agent({ sigil: "lodestone" }))).toBe("lodestone");
    expect(identityColorCss(agent())).toBe("var(--ld-mercury)");
    expect(identityColorCss(agent({ color: "#3E7E8B" }))).toBe("#3E7E8B");
  });
});
