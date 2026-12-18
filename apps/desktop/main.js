// Kaizen on the desktop: one window showing the hosted app.
//
// Everything you see comes from the server, so a deploy reaches this app the
// same way it reaches the browser and the phone. This file only makes the
// window behave like an app: it stays signed in, remembers its size, opens
// other sites in the real browser, and shows a small page when offline.

const { app, BrowserWindow, shell, session } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

// Keep existing sessions, local edits and window placement across the rename.
app.setPath("userData", path.join(app.getPath("appData"), "josh-os"));
app.setPath("sessionData", app.getPath("userData"));

// Keep each installation's origin outside the distributed application.
const config = path.join(app.getPath("home"), ".config", "josh-os", "origin");
const SERVER = process.env.JOSH_OS_URL || (fs.existsSync(config) ? fs.readFileSync(config, "utf8").trim() : "");
const target = URL.parse(SERVER);
if (!target || target.protocol !== "https:" || target.origin !== SERVER) {
  require("electron").dialog.showErrorBox("Set up Kaizen",
    "Set JOSH_OS_URL or save your HTTPS origin (such as https://kaizen.example) in " + config + " and reopen Kaizen.");
  app.exit(1);
  return;
}
const ORIGIN = target.origin;
const NIGHT = "#101818"; // Match the launch surface while the page loads.

/** @type {BrowserWindow | null} */
let win = null;

const ours = (url) => {
  try {
    return new URL(url).origin === ORIGIN;
  } catch {
    return false;
  }
};

/** Another site, an email address, a phone number: hand it to the system. */
const openOutside = (url) => {
  try {
    const { protocol } = new URL(url);
    if (["http:", "https:", "mailto:", "tel:"].includes(protocol)) void shell.openExternal(url);
  } catch {
    // Not a link at all.
  }
};

// --- window size and place, kept between runs -------------------------------------

const boundsFile = () => path.join(app.getPath("userData"), "window.json");

function savedBounds() {
  try {
    const saved = JSON.parse(fs.readFileSync(boundsFile(), "utf8"));
    if (Number.isFinite(saved.width) && Number.isFinite(saved.height)) return saved;
  } catch {
    // First run, or the file is unreadable: use the defaults.
  }
  return { width: 1280, height: 820 };
}

function saveBounds() {
  if (!win || win.isDestroyed()) return;
  try {
    fs.writeFileSync(boundsFile(), JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() }));
  } catch {
    // Not worth bothering anyone about.
  }
}

// --- the window -------------------------------------------------------------------

function showOffline(contents, failedUrl) {
  const to = ours(failedUrl) ? failedUrl : SERVER;
  void contents.loadFile(path.join(__dirname, "offline.html"), { query: { to } });
}

/** Rules shared by the main window and any Kaizen page it opens in a window of its own. */
function behave(contents) {
  contents.on("will-navigate", (event, url) => {
    if (ours(url)) return;
    event.preventDefault();
    openOutside(url);
  });

  contents.setWindowOpenHandler(({ url }) => {
    if (ours(url)) {
      return { action: "allow", overrideBrowserWindowOptions: { backgroundColor: NIGHT, autoHideMenuBar: true } };
    }
    openOutside(url);
    return { action: "deny" };
  });

  contents.on("did-create-window", (child) => behave(child.webContents));

  contents.on("did-fail-load", (_event, code, _description, url, isMainFrame) => {
    // -3 is a navigation that was replaced by another one, not a failure.
    if (isMainFrame && code !== -3 && ours(url)) showOffline(contents, url);
  });

  contents.on("render-process-gone", (_event, details) => {
    if (details.reason !== "clean-exit") contents.reload();
  });
}

function open() {
  const bounds = savedBounds();
  win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    minWidth: 420,
    minHeight: 480,
    title: "Kaizen",
    backgroundColor: NIGHT,
    show: false,
    autoHideMenuBar: true, // Windows: the menu stays reachable with Alt
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  if (bounds.maximized) win.maximize();

  behave(win.webContents);
  win.once("ready-to-show", () => win?.show());
  win.on("resize", saveBounds);
  win.on("move", saveBounds);
  win.on("close", saveBounds);
  win.on("closed", () => {
    win = null;
  });

  void win.loadURL(SERVER);
}

// --- the app ----------------------------------------------------------------------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!win) return open();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  app.whenReady().then(() => {
    // Kaizen may notify, read and write the clipboard, use the camera for photos,
    // and go full screen. Nothing else, and nothing for any other site.
    const allowed = new Set(["notifications", "clipboard-read", "clipboard-sanitized-write", "media", "fullscreen"]);
    session.defaultSession.setPermissionRequestHandler((contents, permission, decide) => {
      decide(allowed.has(permission) && ours(contents.getURL()));
    });

    open();

    // macOS: clicking the dock icon brings the window back.
    app.on("activate", () => {
      if (!win) open();
      else win.show();
    });
  });

  // macOS keeps the app in the dock when the window closes, as Mac apps do.
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
