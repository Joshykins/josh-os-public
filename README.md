# Kaizen

A self-hosted dashboard for notes, tasks, an encrypted vault and an inbox shared
across your devices. Android notifications, messaging and AI tools are optional.

This repository contains occasional snapshots of Kaizen. Each installation needs
its own server, data and credentials. Start with a fresh database. The Studio and
Work workspace identifiers differ from the original personal deployment.

See [Google Messages](docs/google-messages.md) for shared Texts, new numbers, groups, media and optional Pixel contact sync.

Existing installations keep their server address, `JOSH_OS_*` settings, database
paths and device storage. Update the apps in place to keep your sessions and offline edits.

## Run it

```sh
pnpm install
pnpm dev          # local app + local data → http://localhost:4401  (secret: dev)
pnpm dev --live   # local app on the live data (set JOSH_OS_LIVE to the live URL)
```

```sh
pnpm test         # all tests
pnpm typecheck
pnpm build        # what Railway runs
```

Use Node 22.17+ and pnpm 10. Development listens on loopback with a known
password. Keep it local. For hosting, read [deployment and security](SECURITY.md).

## How it's laid out

| Folder | What it is |
| --- | --- |
| `packages/core` | The shapes of things (notes, tasks, focuses, inbox items) and the sync messages. Shared by both sides. |
| `apps/server` | One small Node server: stores every note and task on its own in SQLite, syncs devices over a WebSocket, serves the app, talks to the phone and the AI tools. |
| `apps/web` | The app. Keeps a copy on the device, so it opens instantly and edits never wait on the network. |
| `apps/desktop` | The Windows and Mac app: one window showing the hosted app. See its README. |
| `apps/android` | The phone app: the hosted app in a WebView, plus the phone's side of the inbox. |
| `docs/` | The contracts: `phone.md` for whoever builds the Android app, `ai.md` for wiring up the AI. |

## How updates reach every device

Deploying a new build updates the hosted web app. Each open app hears the new version number from the
server and reloads itself once (it waits if you're typing).

## How sync works

- Every note, task and focus is its own small document with a version number.
- An edit shows up on screen straight away, is saved on the device, and is sent in the background.
- The server merges field by field — the latest change to a field wins — and tells the other devices.
- Note text is only sent to devices that have that note open.

## Phone and AI

The inbox is where everything else lands: what the phone catches, and what AIs want seen.

- **The phone** reports its notifications and texts, and asks what to do. It is told to buzz
  only for what an AI judged urgent, to send a reply only after it was approved here, and to
  clear what was handled elsewhere. Banking, password and authenticator apps, login codes and
  anything Android marks sensitive are dropped on the phone and never reach the server.
  The contract is in [`docs/phone.md`](docs/phone.md).
- **The AI** does not live here. When something new arrives, the server pokes a T3 Code webhook;
  the agent there reads the inbox through the MCP tools and writes back how much each thing
  matters, a one-line summary, and sometimes a draft reply. It can never send: drafts wait for
  approval. How it behaves is a note titled "Phone rules". Wiring is in
  [`docs/ai.md`](docs/ai.md).

With `JOSH_OS_AI_HOOK` unset, no AI is called.

## Moving the old data over

The old app's database is read, never written. Notes, tasks, focuses, files, share links and AI
tokens come across.

```sh
pnpm --filter @kaizen/server migrate -- --from <old.db> --to <new.db>
node migrate.js --from /data/josh-os.db --to /data/josh-os-v2.db     # in the container
```

Options: `--files-from <dir>` and `--files-to <dir>` (default: a `files` folder beside each
database), and `--force` to write over a target that already holds other documents.

## Workspaces and Vault

Use the top-right switcher in Notes and Vault to see **All workspaces**, **Personal**,
**Studio** or **Work**. The choice is remembered on the device. Home, Tasks,
Inbox and global note search still span the whole account.

- Existing Studio trees stay in Studio. Other unassigned notes and new roots made
  in All workspaces default to Personal. Move a top-level page from its menu to move
  its descendants too. Note workspaces are filters. Sharing and AI access stay the same.
- Open `#/vault` over HTTPS or localhost. Set a separate master password of at least
  15 characters. Save the one-time recovery code outside Kaizen. Either credential
  can unlock all three workspaces. Losing both means losing the data.
- Add projects under each workspace. Personal starts with an editable `kaizen-public` project and repo alias. Use full Git remotes
  to distinguish organizations. Repository mappings are for organization and local
  search. They grant no access to a repository or service.
- Save items at workspace level or choose a project and optionally an environment.
  Use **Reveal** to view a secret or **Copy** to put it on the system clipboard.
  The clipboard may retain copied values after locking.
- Vault needs a connection. It loads on unlock and checks the server revision on every
  save. If another device saved first, lock and unlock to refresh before retrying.
  Leaving Vault, five minutes of inactivity, or 30 seconds in the background locks this
  tab and discards unsaved drafts. Manual locking and key changes also send a lock
  signal to other tabs in the same browser when BroadcastChannel is available.
- **Backup** downloads the open snapshot for every workspace. Restore on the setup
  screen of an empty Vault, using the password or code from when the backup was made.
  Recovery, restoration and password changes generate fresh keys and a new recovery
  code. Old credentials can still open old backups. Make a new backup after changes.

The browser encrypts one JSON snapshot with a random AES-256-GCM key. The password
wraps that key using PBKDF2-HMAC-SHA-256 (600,000 iterations, random 16-byte salt).
An independent random 32-byte recovery code wraps the same key. Each encryption uses
a fresh 12-byte IV. The version and key slots are authenticated with the snapshot.
Each snapshot also contains a random 32-byte write token. The server keeps only its
SHA-256 digest alongside the revision and encrypted envelope in a separate SQLite table.
Updating an existing vault requires the matching revision and token. The server checks
both and replaces the digest atomically. A signed-in session alone can create an empty
installation’s first vault and fetch ciphertext. It cannot overwrite an existing vault.
The encoded ciphertext limit is 4 MiB. The session-cookie API bypasses the service
worker, regular document sync, IndexedDB, share links, global search and MCP.

This protects a stored snapshot. It still requires a trusted client, deployment and
device. A compromised app can capture an unlock, and a server can delete or replay
old snapshots. The [security review](docs/vault-security.md) covers the first release.
There has been no independent security audit. Check company rules before storing work
secrets here.

## Appearance

The header switches between dark and light on each device. In Notes and Vault,
choose Personal, Studio or Work to change the workspace and theme. The workspace
switcher filters a single account. Anyone with owner access can see all workspaces.

## Settings (server)

| Variable | What it does |
| --- | --- |
| `JOSH_OS_TOKEN` | Random owner secret of at least 32 characters. Required when hosted. |
| `JOSH_OS_DB` | Where the database file lives. Hosted: `/data/josh-os-v2.db`. |
| `PORT`, `HOST` | Where the server listens. |
| `JOSH_OS_AI_HOOK` | The T3 Code webhook to poke when something new lands in the inbox. Unset: no AI. |
| `JOSH_OS_AI_HOOK_SECRET` | Signs those pokes so the receiver knows they are from here. |
| `JOSH_OS_ARTWORK` | Optional trusted Studio files outside the web root. |
| `JOSH_OS_PHONE_PUBLIC_KEY` | Optional Ed25519 public PEM for publishing Android updates. |

## License

Original Kaizen code is available under [0BSD](LICENSE). You can use, modify,
sell and redistribute it without attribution. Dependencies and bundled third-party
assets retain their own licenses, including [Phosphor](apps/web/public/phosphor-license.txt)
and [emoji artwork](apps/web/public/emoji-license.txt).
