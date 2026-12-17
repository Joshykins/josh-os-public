import { createHash, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const digest = bytes => createHash("sha256").update(bytes).digest("hex");

export function describeApk(badging, signatures, bytes, certificate = process.env.JOSH_OS_APK_SHA256) {
  if (!/^[a-f0-9]{64}$/.test(certificate ?? "")) throw Error("Set JOSH_OS_APK_SHA256 to the trusted signing certificate digest.");
  const match = /^package: name='os\.josh\.phone' versionCode='(\d+)' versionName='(\d+\.\d+\.\d+)'/.exec(badging);
  const signers = [...signatures.matchAll(/^Signer #\d+ certificate SHA-256 digest: (\w+)/gm)];
  if (!match || /^application-debuggable/m.test(badging)) throw Error("Expected a release APK for os.josh.phone.");
  if (signers.length !== 1 || signers[0][1] !== certificate) throw Error("The APK signer differs from the configured release key.");
  return { code: Number(match[1]), version: match[2], sha256: digest(bytes) };
}

export function checkVersion(installed, release) {
  if (installed.code === release.code && installed.sha256 === release.sha256) return "current";
  if (!Number.isSafeInteger(installed.code) || installed.code >= release.code) {
    throw Error("Cannot replace this version. Sync main and increase versionCode for a new build.");
  }
  return "upgrade";
}

export function isCurrent(phone, latest, now = Date.now()) {
  return !!latest && phone.code === latest.code && phone.version === latest.version &&
    phone.sha256 === latest.sha256 && Math.abs(now - phone.seen) < 5 * 60_000;
}

async function request(url, route, meta, bytes) {
  const method = bytes ? "PUT" : "GET";
  const time = String(Date.now());
  const key = readFileSync(join(homedir(), ".config/josh-os/phone-publisher.pem"));
  const signature = sign(null, Buffer.from(`josh-os/phone/update\n${method}\n${time}\n${meta}`), key);
  const response = await fetch(url + "/api/phone/" + route, {
    method, redirect: "error", signal: AbortSignal.timeout(60000),
    headers: {
      "x-published-at": time, "x-publisher-signature": signature.toString("base64"),
      ...(bytes && { "x-release": meta, "content-type": "application/vnd.android.package-archive" }),
    },
    body: bytes,
  });
  if (response.status === 409) throw Error("A newer or different release already exists. Sync main and increase versionCode.");
  if (!response.ok) throw Error(`Phone update service returned HTTP ${response.status}.`);
  return response;
}

export async function remote(url, release, bytes) {
  const response = await request(url, "update", release ? JSON.stringify(release) : "", bytes);
  const result = await response.json();
  if (release) {
    const route = "update/" + release.sha256 + ".apk";
    const apk = await request(url, route, route);
    if (Number(apk.headers.get("content-length")) !== bytes.length ||
        digest(Buffer.from(await apk.arrayBuffer())) !== release.sha256) {
      throw Error("The downloaded APK differs from the locally verified release.");
    }
  }
  return result;
}
