# josh-os on the desktop

One window showing josh-os, for Windows and macOS. Like the Android app, everything in it
comes from the server, so a deploy reaches the desktop app on its own. There is nothing to
update here unless this folder changes.

What the window does beyond a browser tab:

- stays signed in, and remembers its size and place,
- opens other sites in your real browser,
- shows a small "can't reach josh-os" page when offline, and comes back when it can,
- only one copy runs; opening it again brings the window forward,
- on macOS, closing the window keeps the app in the dock, as Mac apps do.

Before opening the app, save your server origin (e.g. `https://josh.example`, without a
trailing slash) in `~/.config/josh-os/origin` under your home folder. On Windows use
`%USERPROFILE%\.config\josh-os\origin`. The environment variable `JOSH_OS_URL` takes precedence.
Installers contain no server address.

## Build it yourself

Needs Node 22. This folder is not part of the pnpm workspace; it has its own `npm` lockfile so
Electron stays out of the server build.

```sh
cd apps/desktop
npm install
npm start               # run it
npm run dist:mac        # dist/*.dmg and dist/mac-arm64/josh-os.app
npm run dist:win        # dist/josh-os-setup-*.exe (works from a Mac too)
```

Run `pnpm icons` at the repository root to render `build/icon.png` at 1024px from `apps/web/public/icon.svg`.
