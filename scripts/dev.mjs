#!/usr/bin/env node
// pnpm dev            run the server and the web app locally, on local data
// pnpm dev --live     run only the web app locally, against the live server
//                     and its real data (set JOSH_OS_LIVE to its https URL)
//
// Either way, open http://localhost:4401 and edits to the web app show at once.
import { spawn } from "node:child_process";

const live = process.argv.includes("--live");
const liveUrl = process.env.JOSH_OS_LIVE;

if (live && !liveUrl) {
  console.error("pnpm dev --live needs JOSH_OS_LIVE, e.g. JOSH_OS_LIVE=https://your-app.up.railway.app");
  process.exit(1);
}

const jobs = live
  ? [{ name: "web", color: 36, args: ["--filter", "@josh-os/web", "dev"], env: { JOSH_OS_REMOTE: liveUrl } }]
  : [
      { name: "server", color: 35, args: ["--filter", "@josh-os/server", "dev"], env: {} },
      { name: "web", color: 36, args: ["--filter", "@josh-os/web", "dev"], env: {} },
    ];

const children = jobs.map((job) => {
  const child = spawn("pnpm", job.args, {
    env: { ...process.env, ...job.env, FORCE_COLOR: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32",
  });
  const tag = `\x1b[${job.color}m${job.name.padEnd(6)}\x1b[0m `;
  const pipe = (stream, out) => {
    let rest = "";
    stream.on("data", (chunk) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) out.write(`${tag}${line}\n`);
    });
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on("exit", (code) => {
    if (stopping) return;
    console.error(`${tag}exited (${code ?? "signal"}); stopping the rest`);
    stop(code ?? 1);
  });
  return child;
});

let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  setTimeout(() => process.exit(code), 300);
}
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));

console.log(live ? `josh-os dev against ${liveUrl} — http://localhost:4401` : "josh-os dev — http://localhost:4401");
