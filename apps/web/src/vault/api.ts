import { VAULT_LIMIT, VaultSnapshotSchema, type VaultSnapshot, type VaultWrite } from "@josh-os/core";
import { encrypt, newWriteToken, writeHash, type Unlocked } from "./crypto";

export class VaultError extends Error {}

async function request(body?: VaultWrite) {
  const response = await fetch("/api/vault", {
    method: body ? "PUT" : "GET",
    headers: { "x-josh-vault": "1", "content-type": "application/json" },
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20_000),
    body: body && JSON.stringify(body),
  });
  if (response.status === 409) throw new VaultError("Another device saved changes. Lock and unlock to load them before editing again.");
  if (response.status === 403) throw new VaultError("Access denied. Reopen Vault and unlock again.");
  if (response.status === 401) throw new VaultError("Sign in to Josh OS again.");
  if (!response.ok) throw new VaultError("Vault unavailable. Check your connection and try again.");
  return response.json();
}

export async function loadVault(): Promise<VaultSnapshot | null> {
  const data = await request();
  if (data === null) return null;
  const result = VaultSnapshotSchema.parse(data);
  if (!result.revision) throw new VaultError("Invalid vault revision.");
  return result;
}

export async function saveVault(current: Unlocked, revision: number, previousToken = current.writeToken) {
  const unlocked = { ...current, writeToken: newWriteToken() };
  const envelope = await encrypt(unlocked);
  if (envelope.data.length > VAULT_LIMIT) throw new VaultError("Vault size limit reached. Shorten the entry and try again.");
  const saved = await request({
    revision, envelope, proof: revision ? previousToken : null, nextHash: await writeHash(unlocked.writeToken),
  });
  if (saved?.revision !== revision + 1) throw new VaultError("Save not confirmed. Lock and unlock to check.");
  return { unlocked, saved: { revision: revision + 1, envelope } };
}
