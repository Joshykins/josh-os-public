import path from "node:path";
import { formatReport, migrate, MigrationRefused, type MigrateOptions } from "./migration";

// The migration as a command:
//
//   pnpm --filter @josh-os/server migrate -- --from <old.db> --to <new.db>
//   node migrate.js --from /data/josh-os.db --to /data/josh-os-v2.db     (in the container)
//
// Stop the server first. The old database is only read.
const USAGE = `Brings the old josh-os database into this one.

  --from <file>        the old app's database (only ever read)
  --to <file>          this app's database (made if missing)
  --files-from <dir>   where the old files are   (default: "files" beside --from)
  --files-to <dir>     where files should live   (default: "files" beside --to)
  --force              write over a target that already holds other documents

Stop the server before running this. Running it twice is safe: what is
already in the target is left as it is.`;

// pnpm runs a package script from the package's folder; a path typed at
// the prompt is meant from where the command was typed.
const here = process.env.INIT_CWD ?? process.cwd();
const resolve = (value: string): string => path.resolve(here, value);

function readArgs(argv: string[]): MigrateOptions | null {
  const values: Record<string, string> = {};
  let force = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--") continue;
    if (arg === "--force") force = true;
    else if (arg === "--from" || arg === "--to" || arg === "--files-from" || arg === "--files-to") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) return null;
      values[arg] = value;
      i += 1;
    } else return null;
  }
  const from = values["--from"];
  const to = values["--to"];
  if (!from || !to) return null;
  return {
    from: resolve(from),
    to: resolve(to),
    filesFrom: values["--files-from"] ? resolve(values["--files-from"]) : undefined,
    filesTo: values["--files-to"] ? resolve(values["--files-to"]) : undefined,
    force,
  };
}

const options = readArgs(process.argv.slice(2));
if (!options) {
  console.error(USAGE);
  process.exit(2);
}
try {
  console.log(formatReport(migrate(options)));
} catch (error) {
  if (!(error instanceof MigrationRefused)) throw error;
  console.error(`Not migrated: ${error.message}`);
  process.exit(1);
}
