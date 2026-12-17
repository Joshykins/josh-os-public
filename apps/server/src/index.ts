import { existsSync } from "node:fs";
import path from "node:path";
import { installBrandNote, installMarketingNote } from "./marketing";
import { createApp } from "./app";
import { loadConfig } from "./config";

const config = loadConfig();
const app = createApp(config);
if (config.artworkDir) {
  if (existsSync(path.join(config.artworkDir, "studio-poster.png"))) installMarketingNote(app);
  if (existsSync(path.join(config.artworkDir, "brand/index.html"))) installBrandNote(app);
}

app.http.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EADDRINUSE") {
    console.error(`port ${config.port} is already in use — is another josh-os server running?`);
    process.exit(1);
  }
  throw error;
});

app.http.listen(config.port, config.host, () => {
  console.log(
    `josh-os listening on ${config.host}:${config.port} ` +
      `(db: ${config.dbPath}, build: ${config.build}, ${config.production ? "production" : "dev"})`,
  );
});

function shutdown(): void {
  void app.close().then(() => process.exit(0));
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
