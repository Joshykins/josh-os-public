// Build locally. Publish over HTTPS, or update one authorized device via adb.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkVersion, describeApk, isCurrent, remote } from "./phone-release.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const android = join(root, "apps/android");
const config = join(homedir(), ".config/josh-os/origin");
const live = process.env.JOSH_OS_LIVE || (existsSync(config) ? readFileSync(config, "utf8").trim() : "");
const url = process.env.JOSH_OS_URL || live;
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: "utf8" }).trim();
const interactive = (cmd, args, cwd = android) => execFileSync(cmd, args, { cwd, stdio: "inherit" });
const mac = process.platform === "darwin";
const wsl = Boolean(process.env.WSL_DISTRO_NAME);
const sdk = process.env.ANDROID_HOME ||= process.env.ANDROID_SDK_ROOT || join(homedir(), mac ? "Library/Android/sdk" : "Android/Sdk");
const adb = wsl ? "adb.exe" : existsSync(join(sdk, "platform-tools/adb")) ? join(sdk, "platform-tools/adb") : "adb";
const [mode, address, ...extra] = process.argv.slice(2);

function selectPhone() {
  if (mode === "--connect") interactive(adb, ["connect", address]);
  const phones = run(adb, ["devices"]).split(/\r?\n/).filter(line => /\sdevice$/.test(line) && !line.startsWith("emulator-"))
    .map(line => line.split(/\s/)[0]);
  const serial = mode === "--connect" ? address : process.env.ANDROID_SERIAL || (phones.length === 1 && phones[0]);
  if (!serial || !phones.includes(serial)) {
    throw Error(phones.length > 1 ? "Select one phone with ANDROID_SERIAL." :
      "No selected phone connected. Use pnpm phone --publish for internet updates or --connect IP:PORT on trusted Wi-Fi.");
  }
  return serial;
}

function installed(serial) {
  const shell = (...args) => run(adb, ["-s", serial, "shell", ...args]);
  const path = shell("pm", "path", "os.josh.phone").match(/^package:(\/data\/app\/[\w=+./~-]+\/base\.apk)\r?$/m)?.[1];
  if (!path) throw Error("Expected an existing Josh OS installation.");
  const code = Number(shell("dumpsys", "package", "os.josh.phone").match(/\bversionCode=(\d+)/)?.[1]);
  const sha256 = shell("sha256sum", path).split(/\s/)[0];
  return { code, sha256 };
}

function requireMain() {
  run("git", ["fetch", "origin", "main"]);
  if (run("git", ["status", "--porcelain", "--", "apps/android"]) ||
      run("git", ["diff", "--name-only", "origin/main", "HEAD", "--", "apps/android"])) {
    throw Error("Publish only from a clean Android tree matching origin/main.");
  }
}

async function update() {
  if (extra.length || (mode && !["--publish", "--status", "--verify", "--connect", "--pair"].includes(mode)) ||
      (["--connect", "--pair"].includes(mode) ? !address : address)) {
    throw Error("Usage: pnpm phone [--publish | --status | --verify | --pair IP:PORT | --connect IP:PORT]");
  }
  if (mode === "--pair") {
    console.log("Enter the code from Wireless debugging → Pair device with pairing code.");
    return interactive(adb, ["pair", address]);
  }
  const online = ["--publish", "--status", "--verify"].includes(mode);
  if (!url.startsWith("https://") || URL.parse(url)?.origin !== url || (online && url !== live)) {
    throw Error("Set a trusted HTTPS origin in ~/.config/josh-os/origin or JOSH_OS_LIVE. Online updates must use that origin.");
  }
  if (mode === "--status" || mode === "--verify") {
    const { latest, phones } = await remote(url);
    console.log(latest ? `Published ${latest.version} (${latest.code}) SHA-256 ${latest.sha256}` : "No published build.");
    if (!phones.length) console.log("No paired app has reported a build yet.");
    for (const phone of phones) {
      console.log(`${phone.device} • ${phone.version} (${phone.code}) • ${new Date(phone.seen).toISOString()} • automatic ${phone.automatic ? "on" : "off"} • ${isCurrent(phone, latest) ? "verified" : "unverified"}`);
    }
    const target = process.env.JOSH_OS_DEVICE;
    const selected = target ? phones.filter(phone => phone.device === target) : phones;
    if (mode === "--verify" && (selected.length !== 1 || !isCurrent(selected[0], latest))) {
      throw Error("Expected one recent paired phone report matching the published APK.");
    }
    return;
  }
  const serial = online ? null : selectPhone();
  if (online) requireMain();
  if (!process.env.JAVA_HOME) {
    const jdks = join(homedir(), ".gradle/jdks");
    const local = existsSync(jdks) && readdirSync(jdks).find(name => name.includes("-17-") && existsSync(join(jdks, name, "bin/java")));
    if (local) process.env.JAVA_HOME = join(jdks, local);
    else if (mac) process.env.JAVA_HOME = run("/usr/libexec/java_home", ["-v", "17"]);
  }
  interactive("./gradlew", ["testDebugUnitTest", "assembleRelease", "-Pjoshos.url=" + url]);
  const bytes = readFileSync(join(android, "app/build/outputs/apk/release/app-release.apk"));
  const windows = wsl && serial;
  const dir = windows ? run("wslpath", ["-u", run("cmd.exe", ["/d", "/c", "echo %TEMP%"])]) : tmpdir();
  const temp = mkdtempSync(join(dir, "joshos-"));
  try {
    const apk = join(temp, "phone.apk");
    writeFileSync(apk, bytes, { mode: 0o600 });
    const tools = join(sdk, "build-tools", "36.0.0");
    const release = describeApk(run(join(tools, "aapt"), ["dump", "badging", apk]),
      run(join(tools, "apksigner"), ["verify", "--print-certs", apk]), bytes);
    if (online) {
      requireMain();
      const { latest } = await remote(url, release, bytes);
      if (latest.sha256 !== release.sha256 || latest.code !== release.code) throw Error("Release mismatch.");
      console.log(`Published ${latest.version} (${latest.code}) SHA-256 ${latest.sha256}\n${url}/phone-update\nRun pnpm phone --verify after the phone checks in.`);
      return;
    }
    if (checkVersion(installed(serial), release) === "upgrade") {
      interactive(adb, ["-s", serial, "install", "-r", windows ? run("wslpath", ["-w", apk]) : apk]);
    }
    if (checkVersion(installed(serial), release) !== "current") throw Error("Installed APK verification failed.");
    console.log(`Verified ${release.version} (${release.code}) SHA-256 ${release.sha256}`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

try {
  await update();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
