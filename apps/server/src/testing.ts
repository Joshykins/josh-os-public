import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { toOps, type Change } from "@josh-os/core";
import { createApp, type App } from "./app";
import { loadConfig } from "./config";

// Shared by the tests: a whole server on a throwaway database and folder.

export const SECRET = "s3cret";

export interface TestApp {
  app: App;
  base: string;
  /** A temp folder that goes away with the app; files live in `<dir>/files`. */
  dir: string;
  /** Saves documents the way any writer does, through the hub. */
  write(changes: Change[]): void;
  stop(): Promise<void>;
}

export async function startTestApp(env: Record<string, string> = {}): Promise<TestApp> {
  const dir = mkdtempSync(path.join(tmpdir(), "josh-os-test-"));
  const config = loadConfig({
    JOSH_OS_TOKEN: SECRET,
    JOSH_OS_DB: ":memory:",
    JOSH_OS_WEB: path.join(dir, "web"),
    JOSH_OS_FILES: path.join(dir, "files"),
    ...env,
  });
  const app = createApp(config);
  await new Promise<void>((resolve) => app.http.listen(0, "127.0.0.1", resolve));
  return {
    app,
    base: `http://127.0.0.1:${(app.http.address() as AddressInfo).port}`,
    dir,
    write(changes) {
      const outcome = app.hub.apply(toOps(changes));
      if (outcome.nacked.length > 0) throw new Error(`test write refused: ${outcome.nacked[0]!.reason}`);
    },
    async stop() {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** The writes for one note with its text, for seeding a test. */
export function noteChanges(
  id: string,
  title: string,
  markdown = "",
  more: { parentId?: string | null; editedAt?: number; sort?: number } = {},
): Change[] {
  const editedAt = more.editedAt ?? 1;
  return [
    { collection: "note", id, set: { title, parentId: more.parentId ?? null, sort: more.sort ?? 0, createdAt: 1, editedAt } },
    { collection: "noteBody", id, set: { markdown, editedAt } },
  ];
}
