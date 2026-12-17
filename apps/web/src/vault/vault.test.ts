import { describe, expect, it } from "vitest";
import { VaultEnvelopeSchema } from "@josh-os/core";
import { createVault, encrypt, unlock } from "./crypto";
import { filteredItems, initialContents, newItem, newProject, projectError, validContents } from "./model";

const password = "local test master password";
const project = { ...newProject("work"), name: "Website", repos: ["git@github.com:team/site.git"] };
const login = { ...newItem("all", project, "Production"), name: "Dashboard", secret: "private 🔑\nabcdefg" };
const data = { projects: [project], items: [login, { ...newItem("studio"), name: "Bank", secret: "xyz" }] };

describe("Vault v1", () => {
  it("round trips a backup with either unlock method and fresh IVs", async () => {
    const { unlocked, code } = await createVault(password, data);
    expect(unlocked.key.extractable).toBe(false);
    const serialized = JSON.stringify(await encrypt(unlocked));
    for (const value of [password, code, unlocked.writeToken, "abcdefg", login.name, project.name, project.repos[0]!]) expect(serialized).not.toContain(value);
    const box = VaultEnvelopeSchema.parse(JSON.parse(serialized));
    const again = await encrypt(unlocked);
    expect(again.iv).not.toBe(box.iv);
    expect(again.data).not.toBe(box.data);
    const reopened = await unlock(box, password);
    expect(reopened.contents).toEqual(data);
    expect(reopened.writeToken).toBe(unlocked.writeToken);
    expect((await unlock(box, code, true)).contents).toEqual(data);
  });
  it("rejects an incorrect password, mixed header and corrupted ciphertext", async () => {
    const { unlocked, code } = await createVault(password, data);
    const box = await encrypt(unlocked);
    await expect(unlock(box, "bad")).rejects.toThrow();
    await expect(unlock(box, btoa("x".repeat(32)), true)).rejects.toThrow();
    await expect(unlock({ ...box, salt: btoa("x".repeat(16)) }, code, true)).rejects.toThrow();
    await expect(unlock({ ...box, data: box.data.slice(4) }, code, true)).rejects.toThrow();
  });
  it("invalidates previous recovery and password credentials when rekeyed", async () => {
    const before = await createVault(password, data);
    const after = await createVault(password + "changed", before.unlocked.contents);
    const box = await encrypt(after.unlocked);
    await expect(unlock(box, before.code, true)).rejects.toThrow();
    await expect(unlock(box, password)).rejects.toThrow();
    expect((await unlock(box, after.code, true)).contents).toEqual(data);
  });
});

describe("workspace scopes", () => {
  it("aggregates, filters by repo and environment, and never searches secret values", () => {
    expect(initialContents().projects.map(p => p.workspace)).toEqual(["personal"]);
    expect(filteredItems(data, "all", "", "", "")).toHaveLength(2);
    expect(filteredItems(data, "work", "", "", "team/site")).toEqual([login]);
    expect(filteredItems(data, "studio", project.id, "", "")).toEqual([]);
    expect(filteredItems(data, "all", project.id, "Development", "")).toEqual([]);
    expect(filteredItems(data, "all", "", "", "abcdefg")).toEqual([]);
  });
  it("rejects duplicate mappings, dangling environments and mismatched workspaces", () => {
    const duplicate = { ...newProject("studio"), name: "Site", repos: ["https://github.com/Team/site"] };
    expect(projectError(data, duplicate)).toContain("mapped once");
    expect(projectError(data, { ...project, environments: [] })).toContain("Move items");
    expect(validContents({ ...data, items: [{ ...login, workspace: "personal" }] })).toBe(false);
    expect(validContents({ ...data, projects: [] })).toBe(false);
  });
});
