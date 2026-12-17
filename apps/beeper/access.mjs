// Windows user-bound encryption. Secrets travel via anonymous pipes only.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

export const local = "http://127.0.0.1:23373";
const here = fileURLToPath(new URL(".", import.meta.url));
function protect(bytes, decrypt = false) {
  const script = `$ErrorActionPreference="Stop"; Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd())` +
    `; [Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${decrypt ? "Unprotect" : "Protect"}($b,$null,"CurrentUser")))`;
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script],
    { input: bytes.toString("base64"), windowsHide: true });
  if (result.status || !result.stdout?.length) throw Error("Windows encryption unavailable");
  return Buffer.from(result.stdout.toString().trim(), "base64");
}
const save = (name, value) => writeFileSync(here + name + ".dpapi", protect(Buffer.from(value)));
export const load = name => protect(readFileSync(here + name + ".dpapi"), true).toString();
const random = () => randomBytes(32).toString("base64url");
const sha = s => createHash("sha256").update(s);

async function authorize() {
  const state = random();
  const verifier = random();
  let finish, approval;
  const callback = new Promise(resolve => { finish = resolve; });
  const listener = createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (req.method === "GET" && u.pathname === "/connect" && approval) {
      res.writeHead(302, { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", Location: approval }).end();
      return;
    }
    if (req.method !== "GET" || u.pathname !== "/approved" || u.searchParams.get("state") !== state) {
      res.writeHead(400).end();
      return;
    }
    const code = u.searchParams.get("code");
    res.writeHead(200, { "Content-Type": "text/plain", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    res.end(code ? "Beeper approved the connection. You can close this tab." : "Connection cancelled.");
    finish(code);
  });
  await new Promise(resolve => listener.listen(0, "127.0.0.1", resolve));
  const redirect = "http://127.0.0.1:" + listener.address().port + "/approved";
  const timer = setTimeout(() => finish(null), 600000);
  try {
    const register = await fetch(local + "/oauth/register", { method: "POST", redirect: "error",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        client_name: "Josh OS Messages", redirect_uris: [redirect], token_endpoint_auth_method: "none",
        response_types: ["code"], grant_types: ["authorization_code"], scope: "read write",
      }) });
    if (!register.ok) throw Error("registration");
    const { client_id } = await register.json();
    const params = new URLSearchParams({ response_type: "code", client_id, redirect_uri: redirect, scope: "read write",
      state, code_challenge: sha(verifier).digest("base64url"), code_challenge_method: "S256" });
    approval = local + "/oauth/authorize?" + params;
    const link = redirect.replace("/approved", "/connect");
    console.log("Approval page", link);
    const launched = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Start-Process $env:APPROVAL_URL"],
      { env: { ...process.env, APPROVAL_URL: link }, windowsHide: true });
    if (launched.status) throw Error("launch");
    console.log("Waiting for Beeper approval");
    const code = await callback;
    if (!code) throw Error("cancelled");
    const response = await fetch(local + "/oauth/token", { method: "POST", redirect: "error",
      body: new URLSearchParams({ grant_type: "authorization_code", client_id, code, code_verifier: verifier, redirect_uri: redirect }) });
    if (!response.ok) throw Error("exchange");
    const { access_token } = await response.json();
    if (!access_token) throw Error("empty");
    save("beeper", access_token);
    console.log("Approval saved for this Windows user");
  } finally {
    clearTimeout(timer);
    listener.close();
  }
}

if (process.argv[2] === "authorize") {
  await authorize().catch(e => {
    console.error(["registration", "launch", "cancelled", "exchange", "empty"].includes(e.message) ? e.message : "Beeper authorization unavailable");
    process.exitCode = 1;
  });
} else if (process.argv[2] === "pair") {
  const key = randomBytes(32).toString("hex");
  save("sync", key);
  if (load("sync") !== key) throw Error("Encryption check failed");
  writeFileSync(here + "pair.sha256", sha(key).digest("hex"));
}
