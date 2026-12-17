import type { VaultEnvelope } from "@josh-os/core";
import { validContents, type Contents } from "./model";

type Header = Pick<VaultEnvelope, "version" | "salt" | "password" | "recovery">;
export interface Unlocked {
  key: CryptoKey;
  header: Header;
  contents: Contents;
  writeToken: string;
}

const utf8 = new TextEncoder();
const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));
function encode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}
function decode(value: string) {
  return Uint8Array.from(atob(value), char => char.charCodeAt(0));
}

function aes(raw: Uint8Array<ArrayBuffer>) {
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function derive(password: string, salt: string) {
  const material = await crypto.subtle.importKey("raw", utf8.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", iterations: 600_000, salt: decode(salt) },
    material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

function params(iv: string, role: string) {
  return { name: "AES-GCM", iv: decode(iv), additionalData: utf8.encode("josh-os/vault/v1/" + role) };
}
async function seal(key: CryptoKey, raw: Uint8Array<ArrayBuffer>, role: string) {
  const iv = encode(random(12));
  const data = await crypto.subtle.encrypt(params(iv, role), key, raw);
  return { iv, data: encode(new Uint8Array(data)) };
}
async function open(key: CryptoKey, box: VaultEnvelope["password"], role: string) {
  return new Uint8Array(await crypto.subtle.decrypt(params(box.iv, role), key, decode(box.data)));
}

// Bind the snapshot to both wrapped keys. Replacing either slot invalidates it.
function binding({ salt, password, recovery }: Header) {
  return ["contents", salt, password.iv, password.data, recovery.iv, recovery.data].join(".");
}

export function newWriteToken() {
  return encode(random(32));
}

export async function writeHash(token: string) {
  const bytes = await crypto.subtle.digest("SHA-256", utf8.encode(token));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
}

export async function encrypt({ key, header, contents, writeToken }: Unlocked): Promise<VaultEnvelope> {
  if (!validContents(contents)) throw new Error("Invalid vault contents");
  const plain = utf8.encode(JSON.stringify({ ...contents, writeToken }));
  try {
    return { ...header, ...await seal(key, plain, binding(header)) };
  } finally {
    plain.fill(0);
  }
}

export async function createVault(password: string, contents: Contents) {
  const salt = encode(random(16));
  const raw = random(32);
  const code = random(32);
  try {
    const header: Header = {
      version: 1, salt,
      password: await seal(await derive(password, salt), raw, "password"),
      recovery: await seal(await aes(code), raw, "recovery"),
    };
    return { unlocked: { key: await aes(raw), header, contents, writeToken: newWriteToken() }, code: encode(code) };
  } finally {
    raw.fill(0);
    code.fill(0);
  }
}

export async function unlock(box: VaultEnvelope, input: string, recovery = false): Promise<Unlocked> {
  const { version, salt, password } = box;
  const header = { version, salt, password, recovery: box.recovery };
  const role = recovery ? "recovery" : "password";
  const wrapping = recovery ? await aes(decode(input.trim())) : await derive(input, salt);
  const raw = await open(wrapping, box[role], role);
  const key = await aes(raw);
  raw.fill(0);
  const plain = await open(key, box, binding(header));
  try {
    const { writeToken, projects, items } = JSON.parse(new TextDecoder().decode(plain));
    const contents: Contents = { projects, items };
    if (typeof writeToken !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(writeToken)) throw new Error("Invalid write token");
    if (!validContents(contents)) throw new Error("Invalid vault contents");
    return { key, header, contents, writeToken };
  } finally {
    plain.fill(0);
  }
}

export function generatePassword(): string {
  return encode(random(24));
}
